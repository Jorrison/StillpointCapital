/* ============================================================
   觀複資本 · 首页 Stage 核心粒子形态系统
   WebGL2 双缓冲（ping-pong FBO）GPU 粒子反馈引擎
   行为：散乱星尘 → 聚合为「觀復」→ 持续呼吸；指针扰动回流
   降级：不支持 WebGL2 / 浮点渲染目标 / 减少动态偏好 → 静默不渲染
   ============================================================ */
(function () {
  'use strict';

  var canvas = document.getElementById('hero-particles');
  if (!canvas) return;

  /* ---------- 前置条件判断 ---------- */
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  var gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: 'low-power'
  });
  if (!gl) return;

  // 反馈模拟需要可渲染的浮点纹理
  if (!gl.getExtension('EXT_color_buffer_float')) return;

  /* ---------- 常量 ---------- */
  var COLOR = [0xf2 / 255, 0xf0 / 255, 0xeb / 255]; // 象牙白 #f2f0eb（深底反白）
  var TEX_W = 512;
  var FONT = '"Songti TC","Songti SC","STSong","SimSun","Microsoft JhengHei",' +
             '"PingFang TC","PingFang SC","Noto Serif CJK TC","Noto Sans CJK TC",serif';
  var ASSEMBLE_DELAY = 0.45;   // 开场滞留于混沌的秒数
  var ASSEMBLE_TIME = 3.0;     // 聚合总时长

  var area = window.innerWidth * window.innerHeight;
  var COUNT = area < 560000 ? 22000 : 60000;
  COUNT = Math.min(COUNT, 90000);
  var TEX_H = Math.ceil(COUNT / TEX_W);
  var TEXELS = TEX_W * TEX_H;

  var dpr = Math.min(window.devicePixelRatio || 1, 2);

  /* ---------- 着色器 ---------- */
  var VS_QUAD = [
    '#version 300 es',
    'void main(){',
    '  vec2 p = vec2(float((gl_VertexID & 1) * 4 - 1), float((gl_VertexID >> 1) * 4 - 1));',
    '  gl_Position = vec4(p, 0.0, 1.0);',
    '}'
  ].join('\n');

  // 反馈更新：读取上一帧状态纹理，写入下一帧
  var FS_UPDATE = [
    '#version 300 es',
    'precision highp float;',
    'uniform sampler2D uState;',
    'uniform sampler2D uTarget;',
    'uniform float uTime;',
    'uniform float uAssemble;',
    'uniform vec2  uPointer;',
    'uniform float uPointerInfluence;',
    'out vec4 outState;',
    'void main(){',
    '  ivec2 p = ivec2(gl_FragCoord.xy);',
    '  vec4 S = texelFetch(uState, p, 0);',
    '  vec4 T = texelFetch(uTarget, p, 0);',
    '  vec2 pos = S.xy;',
    '  vec2 vel = S.zw;',
    '  vec2 tgt = T.xy;',
    '  float delay = T.z;',
    '  float seed  = T.w;',
    '',
    '  float prog = clamp((uAssemble - delay) / 0.42, 0.0, 1.0);',
    '  prog = prog * prog * (3.0 - 2.0 * prog);',
    '',
    '  // 流场：自由漂移的气流',
    '  float t = uTime;',
    '  vec2 n = vec2(',
    '    sin(pos.y * 4.2 + t * 0.70 + seed * 6.2832) + 0.6 * sin(pos.y * 9.1 - t * 1.10),',
    '    cos(pos.x * 3.8 - t * 0.60 + seed * 6.2832) + 0.6 * cos(pos.x * 8.3 + t * 0.90)',
    '  );',
    '  vel += n * 0.00028 * (1.0 - 0.85 * prog);',
    '',
    '  // 弹簧力：吸附目标形态',
    '  vec2  toT  = tgt - pos;',
    '  float dist = length(toT);',
    '  vel += toT * (0.020 * prog);',
    '',
    '  // 呼吸：沿径向周期性伸缩',
    '  vec2 dir = dist > 0.0001 ? toT / dist : vec2(0.0);',
    '  vel += dir * sin(t * 0.85 - seed * 0.6) * 0.0012 * prog;',
    '',
    '  // 指针力场：推开后回流',
    '  vec2  d  = pos - uPointer;',
    '  float pd = length(d);',
    '  float infl = (1.0 - smoothstep(0.0, 0.30, pd)) * uPointerInfluence;',
    '  vel += (pd > 0.0001 ? d / pd : vec2(0.0)) * infl * 0.018;',
    '',
    '  vel *= 0.930;',
    '  pos += vel;',
    '',
    '  outState = vec4(pos, vel);',
    '}'
  ].join('\n');

  var VS_POINTS = [
    '#version 300 es',
    'precision highp float;',
    'uniform sampler2D uState;',
    'uniform int uTexW;',
    'uniform float uDpr;',
    'out float vAlpha;',
    'void main(){',
    '  int id = gl_VertexID;',
    '  ivec2 c = ivec2(id % uTexW, id / uTexW);',
    '  vec4 S = texelFetch(uState, c, 0);',
    '  gl_Position = vec4(S.xy, 0.0, 1.0);',
    '  float speed = length(S.zw);',
    '  float seed  = fract(float(id) * 0.6180339887);',
    '  gl_PointSize = (1.2 + seed * 1.8) * uDpr;',
    '  vAlpha = 0.28 + 0.16 * seed + 0.45 * clamp(speed * 6.0, 0.0, 1.0);',
    '}'
  ].join('\n');

  var FS_POINTS = [
    '#version 300 es',
    'precision highp float;',
    'uniform vec3 uColor;',
    'in float vAlpha;',
    'out vec4 fragColor;',
    'void main(){',
    '  float r = length(gl_PointCoord - vec2(0.5));',
    '  if (r > 0.5) discard;',
    '  float a = (1.0 - smoothstep(0.15, 0.5, r)) * vAlpha;',
    '  fragColor = vec4(uColor, a);',
    '}'
  ].join('\n');

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      if (window.console) console.warn('[particles] shader: ' + gl.getShaderInfoLog(s));
      gl.deleteShader(s);
      return null;
    }
    return s;
  }

  function program(vsSrc, fsSrc) {
    var vs = compile(gl.VERTEX_SHADER, vsSrc);
    var fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    var p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      if (window.console) console.warn('[particles] link: ' + gl.getProgramInfoLog(p));
      return null;
    }
    return p;
  }

  var progUpdate = program(VS_QUAD, FS_UPDATE);
  var progPoints = program(VS_POINTS, FS_POINTS);
  if (!progUpdate || !progPoints) return;

  var uUpd = {
    state: gl.getUniformLocation(progUpdate, 'uState'),
    target: gl.getUniformLocation(progUpdate, 'uTarget'),
    time: gl.getUniformLocation(progUpdate, 'uTime'),
    assemble: gl.getUniformLocation(progUpdate, 'uAssemble'),
    pointer: gl.getUniformLocation(progUpdate, 'uPointer'),
    pointerInfluence: gl.getUniformLocation(progUpdate, 'uPointerInfluence')
  };
  var uPts = {
    state: gl.getUniformLocation(progPoints, 'uState'),
    texW: gl.getUniformLocation(progPoints, 'uTexW'),
    dpr: gl.getUniformLocation(progPoints, 'uDpr'),
    color: gl.getUniformLocation(progPoints, 'uColor')
  };

  gl.bindVertexArray(gl.createVertexArray());

  /* ---------- 纹理与帧缓冲 ---------- */
  function makeTex(w, h, data) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data || null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  function makeFbo(tex) {
    var fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    var ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return ok ? fbo : null;
  }

  // 初始状态：粒子散布在视口之外，向中心汇入
  function initialState() {
    var data = new Float32Array(TEXELS * 4);
    for (var i = 0; i < COUNT; i++) {
      var k = i * 4;
      var ang = Math.random() * Math.PI * 2;
      var rad = 1.35 + Math.random() * 1.1;
      data[k] = Math.cos(ang) * rad * 1.7;
      data[k + 1] = Math.sin(ang) * rad;
      data[k + 2] = 0;
      data[k + 3] = 0;
    }
    return data;
  }

  var stateTexA = makeTex(TEX_W, TEX_H, initialState());
  var stateTexB = makeTex(TEX_W, TEX_H, null);
  var fboA = makeFbo(stateTexA);
  var fboB = makeFbo(stateTexB);
  if (!fboA || !fboB) return;

  var srcTex = stateTexA;
  var dstFbo = fboB;

  /* ---------- 目标形态：采样「觀復」字形 ---------- */
  var targetTex = null;

  function sampleGlyphs() {
    var W = 960;
    var H = 480;
    var c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000';

    var text = '觀復';
    var size = H * 0.74;
    ctx.font = '700 ' + size + 'px ' + FONT;
    var measured = ctx.measureText(text).width;
    var maxW = W * 0.86;
    if (measured > maxW) {
      size = size * maxW / measured;
    }
    ctx.font = '700 ' + size + 'px ' + FONT;
    ctx.clearRect(0, 0, W, H);
    ctx.fillText(text, W / 2, H / 2);

    var img = ctx.getImageData(0, 0, W, H).data;
    var edge = [];
    var inner = [];

    for (var y = 1; y < H - 1; y++) {
      for (var x = 1; x < W - 1; x++) {
        var a = img[(y * W + x) * 4 + 3];
        if (a < 128) continue;
        var up = img[((y - 1) * W + x) * 4 + 3];
        var dn = img[((y + 1) * W + x) * 4 + 3];
        var lf = img[(y * W + x - 1) * 4 + 3];
        var rt = img[(y * W + x + 1) * 4 + 3];
        if (up < 128 || dn < 128 || lf < 128 || rt < 128) edge.push(x, y);
        else inner.push(x, y);
      }
    }

    if (edge.length / 2 + inner.length / 2 < 1200) return null;

    // 视口适配：保持字形比例，不超出安全区
    var aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
    var halfH = 0.40;
    var halfW = halfH * (W / H) / aspect;
    if (halfW > 0.90) {
      var s = 0.90 / halfW;
      halfW *= s;
      halfH *= s;
    }

    var data = new Float32Array(TEXELS * 4);
    var edgeCount = edge.length / 2;
    var innerCount = inner.length / 2;

    for (var i = 0; i < COUNT; i++) {
      var px, py;
      if (Math.random() < 0.85 || innerCount === 0) {
        var ei = (Math.random() * edgeCount) | 0;
        px = edge[ei * 2] + (Math.random() - 0.5) * 0.4;
        py = edge[ei * 2 + 1] + (Math.random() - 0.5) * 0.4;
      } else {
        var ii = (Math.random() * innerCount) | 0;
        px = inner[ii * 2] + (Math.random() - 0.5) * 1.2;
        py = inner[ii * 2 + 1] + (Math.random() - 0.5) * 1.2;
      }
      var k = i * 4;
      data[k] = ((px / W) * 2 - 1) * halfW;
      data[k + 1] = -((py / H) * 2 - 1) * halfH;
      data[k + 2] = Math.random() * 0.62;   // 聚合延迟，形成错落感
      data[k + 3] = Math.random();          // 个体种子
    }
    return data;
  }

  function buildTarget() {
    var data = sampleGlyphs();
    if (!data) {
      canvas.style.display = 'none';
      return false;
    }
    if (targetTex) gl.deleteTexture(targetTex);
    targetTex = makeTex(TEX_W, TEX_H, data);
    return true;
  }

  /* ---------- 尺寸 ---------- */
  function resize() {
    var w = canvas.clientWidth;
    var h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  resize();
  if (!buildTarget()) return;

  /* ---------- 指针 ---------- */
  var pointer = { x: 0, y: 0, influence: 0, target: 0 };

  function setPointer(clientX, clientY) {
    var r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    pointer.x = ((clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -(((clientY - r.top) / r.height) * 2 - 1);
    pointer.target = 1;
  }

  window.addEventListener('pointermove', function (e) {
    setPointer(e.clientX, e.clientY);
  }, { passive: true });

  window.addEventListener('pointerdown', function (e) {
    setPointer(e.clientX, e.clientY);
  }, { passive: true });

  canvas.addEventListener('pointerleave', function () {
    pointer.target = 0;
  });

  document.addEventListener('pointerleave', function () {
    pointer.target = 0;
  });

  window.addEventListener('blur', function () {
    pointer.target = 0;
  });

  /* ---------- 主循环 ---------- */
  var start = performance.now();
  var running = false;
  var visible = true;


  function ease(t) {
    return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
  }

  function frame(now) {
    if (!visible) { running = false; return; }

    var t = (now - start) / 1000;
    var raw = (t - ASSEMBLE_DELAY) / ASSEMBLE_TIME;
    var assemble = raw <= 0 ? 0 : raw >= 1 ? 1 : ease(raw);
    pointer.influence += (pointer.target - pointer.influence) * 0.08;


    // 反馈更新：写入另一张状态纹理
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    gl.viewport(0, 0, TEX_W, TEX_H);
    gl.disable(gl.BLEND);
    gl.useProgram(progUpdate);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(uUpd.state, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, targetTex);
    gl.uniform1i(uUpd.target, 1);
    gl.uniform1f(uUpd.time, t);
    gl.uniform1f(uUpd.assemble, assemble);
    gl.uniform2f(uUpd.pointer, pointer.x, pointer.y);
    gl.uniform1f(uUpd.pointerInfluence, pointer.influence);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 交换缓冲
    var tmpFbo = fboA;
    fboA = dstFbo;
    dstFbo = tmpFbo;
    srcTex = (srcTex === stateTexA) ? stateTexB : stateTexA;

    // 绘制粒子
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(progPoints);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(uPts.state, 0);
    gl.uniform1i(uPts.texW, TEX_W);
    gl.uniform1f(uPts.dpr, dpr);
    gl.uniform3f(uPts.color, COLOR[0], COLOR[1], COLOR[2]);
    gl.drawArrays(gl.POINTS, 0, COUNT);

    requestAnimationFrame(frame);
  }

  function play() {
    if (running) return;
    running = true;
    requestAnimationFrame(frame);
  }

  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible) play();
    }, { threshold: 0.01 });
    io.observe(canvas);
  } else {
    play();
  }

  /* ---------- 尺寸变化 ---------- */
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resize();
      buildTarget();
    }, 220);
  });
})();
