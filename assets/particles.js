/* ============================================================
   觀複資本 · 首页 Stage 粒子形态系统
   WebGL2 双缓冲（ping-pong FBO）GPU 粒子反馈引擎
   形态：缓旋循环之球
        · 球面均匀分布（Fibonacci 球，等面积）
        · 壳层半径 0.90–1.06，避免过于规整
        · 着色器内绕 Y 轴 0.16 rad/s 自转 + 0.38 rad 倾斜
        · 透视 1/(1 - z*0.26)，近处放大、远处压缩
   反馈：径向弹性回归 + 缓慢呼吸，速度逐帧积分
   降级：无 WebGL2 / 浮点渲染目标 / 减少动态偏好 → 静默不渲染
   ============================================================ */
(function () {
  'use strict';

  var canvas = document.getElementById('hero-particles');
  if (!canvas) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  var gl = canvas.getContext('webgl2', {
    alpha: true, antialias: false, depth: false, stencil: false,
    premultipliedAlpha: false, powerPreference: 'low-power'
  });
  if (!gl) return;
  if (!gl.getExtension('EXT_color_buffer_float')) return;

  /* ---------- 常量 ---------- */
  var COLOR = [0xf2 / 255, 0xf0 / 255, 0xeb / 255];  // 象牙白 #f2f0eb
  var TEX_W = 512;
  var SHELL_MIN = 0.90;      // 壳层内径
  var SHELL_SPAN = 0.16;     // 壳层厚度（0.90–1.06）
  var SPIN = 0.16;           // 绕 Y 轴自转 rad/s
  var TILT = 0.38;           // 倾斜 rad
  var PERSP = 0.26;          // 透视强度 1/(1 - z*PERSP)
  var RADIUS = 0.44;         // 球半径（NDC 纵向）
  var ASSEMBLE = 3.4;        // 聚合时长（秒）

  var area = window.innerWidth * window.innerHeight;
  var COUNT = Math.min(area < 560000 ? 15000 : 34000, 80000);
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

  // 反馈更新：状态 (xyz = 当前三维位置, w = 径向速度)
  var FS_UPDATE = [
    '#version 300 es',
    'precision highp float;',
    'precision highp sampler2D;',
    'uniform sampler2D uState;',
    'uniform sampler2D uAnchor;',
    'uniform float uTime;',
    'uniform float uAssemble;',
    'out vec4 outState;',
    'void main(){',
    '  ivec2 p = ivec2(gl_FragCoord.xy);',
    '  vec4 S = texelFetch(uState, p, 0);',
    '  vec4 A = texelFetch(uAnchor, p, 0);',
    '  vec3 dir = normalize(A.xyz + vec3(1e-6));',
    '  float seed = A.w;',
    '  float base = length(A.xyz);',
    '  float r = length(S.xyz);',
    '  float v = S.w;',
    // 逐粒子错峰聚合
    '  float prog = clamp((uAssemble - seed * 0.35) / 0.65, 0.0, 1.0);',
    '  prog = prog * prog * (3.0 - 2.0 * prog);',
    // 缓慢呼吸：壳层半径 ±3%
    '  float breathe = sin(uTime * 0.42 + seed * 6.2831853) * 0.030;',
    '  float rTgt = base * (1.0 + breathe * prog) + (1.0 - prog) * (1.5 + seed * 2.6);',
    // 弹簧 + 阻尼
    '  v = v * 0.905 + (rTgt - r) * 0.030;',
    '  r += v;',
    '  outState = vec4(dir * r, v);',
    '}'
  ].join('\n');

  var VS_POINTS = [
    '#version 300 es',
    'precision highp float;',
    'precision highp sampler2D;',
    'uniform sampler2D uState;',
    'uniform sampler2D uAnchor;',
    'uniform int uTexW;',
    'uniform float uDpr;',
    'uniform float uTime;',
    'uniform float uRadius;',
    'uniform float uAspect;',
    'uniform float uYaw;',
    'uniform float uPitch;',
    'out float vAlpha;',
    'void main(){',
    '  ivec2 c = ivec2(gl_VertexID % uTexW, gl_VertexID / uTexW);',
    '  vec3 q = texelFetch(uState, c, 0).xyz;',
    '  float seed = texelFetch(uAnchor, c, 0).w;',
    // 绕 Y 轴缓旋
    '  float ay = uTime * ' + SPIN.toFixed(3) + ' + uYaw;',
    '  float cy = cos(ay), sy = sin(ay);',
    '  q = vec3(q.x * cy - q.z * sy, q.y, q.x * sy + q.z * cy);',
    // 倾斜
    '  float ax = ' + TILT.toFixed(3) + ' + uPitch;',
    '  float cb = cos(ax), sb = sin(ax);',
    '  q = vec3(q.x, q.y * cb - q.z * sb, q.y * sb + q.z * cb);',
    // 透视
    '  float persp = 1.0 / (1.0 - q.z * ' + PERSP.toFixed(3) + ');',
    '  vec2 ndc = vec2(q.x * persp / uAspect, q.y * persp) * uRadius;',
    '  gl_Position = vec4(ndc, 0.0, 1.0);',
    '  float depth = clamp(q.z * 0.5 + 0.5, 0.0, 1.0);',
    '  gl_PointSize = (1.2 + seed * 2.4) * uDpr * persp;',
    '  vAlpha = (0.10 + 0.55 * pow(depth, 2.0)) * (0.60 + 0.40 * seed);',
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
    '  float a = (1.0 - smoothstep(0.12, 0.5, r)) * vAlpha;',
    '  fragColor = vec4(uColor, a);',
    '}'
  ].join('\n');

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      if (window.console) console.warn('[particles] ' + gl.getShaderInfoLog(s));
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
      if (window.console) console.warn('[particles] ' + gl.getProgramInfoLog(p));
      return null;
    }
    return p;
  }

  var progUpdate = program(VS_QUAD, FS_UPDATE);
  var progPoints = program(VS_POINTS, FS_POINTS);
  if (!progUpdate || !progPoints) return;

  var uUpd = {
    state: gl.getUniformLocation(progUpdate, 'uState'),
    anchor: gl.getUniformLocation(progUpdate, 'uAnchor'),
    time: gl.getUniformLocation(progUpdate, 'uTime'),
    assemble: gl.getUniformLocation(progUpdate, 'uAssemble')
  };
  var uPts = {
    state: gl.getUniformLocation(progPoints, 'uState'),
    anchor: gl.getUniformLocation(progPoints, 'uAnchor'),
    texW: gl.getUniformLocation(progPoints, 'uTexW'),
    dpr: gl.getUniformLocation(progPoints, 'uDpr'),
    time: gl.getUniformLocation(progPoints, 'uTime'),
    radius: gl.getUniformLocation(progPoints, 'uRadius'),
    aspect: gl.getUniformLocation(progPoints, 'uAspect'),
    yaw: gl.getUniformLocation(progPoints, 'uYaw'),
    pitch: gl.getUniformLocation(progPoints, 'uPitch'),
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

  /* ---------- 球面锚点（Fibonacci 等面积分布 + 壳层抖动） ---------- */
  var anchorData = new Float32Array(TEXELS * 4);
  var GOLDEN = Math.PI * (3 - Math.sqrt(5));
  for (var i = 0; i < COUNT; i++) {
    var k = i * 4;
    var y = 1 - ((i + 0.5) / COUNT) * 2;
    var ring = Math.sqrt(Math.max(0, 1 - y * y));
    var th = i * GOLDEN;
    var shell = SHELL_MIN + Math.random() * SHELL_SPAN;
    anchorData[k] = Math.cos(th) * ring * shell;
    anchorData[k + 1] = y * shell;
    anchorData[k + 2] = Math.sin(th) * ring * shell;
    anchorData[k + 3] = Math.random();               // 每粒子随机种子
  }
  var anchorTex = makeTex(TEX_W, TEX_H, anchorData);

  // 初始状态：沿同方向散落在远处，靠反馈引擎聚合
  var initState = new Float32Array(TEXELS * 4);
  for (var j = 0; j < COUNT; j++) {
    var kk = j * 4;
    var s = 1.9 + Math.random() * 2.3;
    initState[kk] = anchorData[kk] * s;
    initState[kk + 1] = anchorData[kk + 1] * s;
    initState[kk + 2] = anchorData[kk + 2] * s;
    initState[kk + 3] = 0;
  }

  var stateTexA = makeTex(TEX_W, TEX_H, initState);
  var stateTexB = makeTex(TEX_W, TEX_H, null);
  var fboA = makeFbo(stateTexA);
  var fboB = makeFbo(stateTexB);
  if (!fboA || !fboB) return;

  var srcTex = stateTexA;
  var dstFbo = fboB;

  /* ---------- 尺寸 ---------- */
  function resize() {
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  /* ---------- 指针视差 ---------- */
  var pointer = { x: 0, y: 0 };
  var yaw = 0, pitch = 0;

  function setPointer(clientX, clientY) {
    var r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    pointer.x = ((clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -(((clientY - r.top) / r.height) * 2 - 1);
  }

  window.addEventListener('pointermove', function (e) { setPointer(e.clientX, e.clientY); }, { passive: true });
  window.addEventListener('pointerdown', function (e) { setPointer(e.clientX, e.clientY); }, { passive: true });
  document.addEventListener('pointerleave', function () { pointer.x = 0; pointer.y = 0; });

  /* ---------- 主循环 ---------- */
  var start = performance.now();
  var running = false;
  var visible = true;

  function ease(x) { return x < 0.5 ? 2 * x * x : -1 + (4 - 2 * x) * x; }

  function frame(now) {
    if (!visible) { running = false; return; }

    var t = (now - start) / 1000;
    var raw = t / ASSEMBLE;
    var assemble = raw >= 1 ? 1 : ease(raw);

    yaw += (pointer.x * 0.30 - yaw) * 0.045;
    pitch += (pointer.y * 0.18 - pitch) * 0.045;

    // 反馈更新
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    gl.viewport(0, 0, TEX_W, TEX_H);
    gl.disable(gl.BLEND);
    gl.useProgram(progUpdate);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(uUpd.state, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, anchorTex);
    gl.uniform1i(uUpd.anchor, 1);
    gl.uniform1f(uUpd.time, t);
    gl.uniform1f(uUpd.assemble, assemble);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    var tmp = fboA;
    fboA = dstFbo;
    dstFbo = tmp;
    srcTex = (srcTex === stateTexA) ? stateTexB : stateTexA;

    // 绘制
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.useProgram(progPoints);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(uPts.state, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, anchorTex);
    gl.uniform1i(uPts.anchor, 1);
    gl.uniform1i(uPts.texW, TEX_W);
    gl.uniform1f(uPts.dpr, dpr);
    gl.uniform1f(uPts.time, t);
    gl.uniform1f(uPts.radius, RADIUS);
    gl.uniform1f(uPts.aspect, canvas.width / Math.max(canvas.height, 1));
    gl.uniform1f(uPts.yaw, yaw);
    gl.uniform1f(uPts.pitch, pitch);
    gl.uniform3f(uPts.color, COLOR[0], COLOR[1], COLOR[2]);
    gl.drawArrays(gl.POINTS, 0, COUNT);

    requestAnimationFrame(frame);
  }

  function play() {
    if (running) return;
    running = true;
    requestAnimationFrame(frame);
  }

  /* ---------- 启动 ---------- */
  resize();

  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible) play();
    }, { threshold: 0.01 });
    io.observe(canvas);
  } else {
    play();
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 200);
  });
})();
