/* ============================================================
   觀複資本 · 首页 Stage 粒子形态系统
   WebGL2 双缓冲（ping-pong FBO）GPU 粒子反馈引擎
   形态循环：香港天际线 → 学位帽与书 → 循环之球
   行为：散乱星尘聚合、持续呼吸、指针扰动回流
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
  var SPHERE_R = 0.42;          // 球体半径（NDC 纵向）
  var SKYLINE_W = 1.94;         // 天际线宽度（NDC）
  var SKYLINE_BASE = -0.86;     // 天际线基线（NDC 纵向）
  var CAP_H = 0.62;             // 学位帽形态高度（NDC）
  var ASSEMBLE_DELAY = 0.45;
  var ASSEMBLE_TIME = 3.0;
  var FORM_PERIOD = 8.8;        // 每种形态总时长（含过渡）
  var FORM_HOLD = 7.0;          // 其中静止占比
  var FORM_COUNT = 3;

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

  var FS_UPDATE = [
    '#version 300 es',
    'precision highp float;',
    'uniform sampler2D uState;',
    'uniform sampler2D uTA;',
    'uniform sampler2D uTB;',
    'uniform float uModeA;',
    'uniform float uModeB;',
    'uniform float uMorph;',
    'uniform float uTime;',
    'uniform float uAssemble;',
    'uniform vec2  uPointer;',
    'uniform float uPointerInfluence;',
    'uniform float uAspect;',
    'out vec4 outState;',
    '',
    'vec2 toNDC(vec4 T, float mode){',
    '  if (mode < 0.5) return T.xy;',
    '  vec3 q = T.xyz;',
    '  float ay = uTime * 0.16;',
    '  float cy = cos(ay), sy = sin(ay);',
    '  q = vec3(q.x * cy - q.z * sy, q.y, q.x * sy + q.z * cy);',
    '  float cb = cos(0.38), sb = sin(0.38);',
    '  q = vec3(q.x, q.y * cb - q.z * sb, q.y * sb + q.z * cb);',
    '  float persp = 1.0 / (1.0 - q.z * 0.26);',
    '  return vec2(q.x * persp * ' + SPHERE_R.toFixed(3) + ' / uAspect, q.y * persp * ' + SPHERE_R.toFixed(3) + ');',
    '}',
    '',
    'void main(){',
    '  ivec2 p = ivec2(gl_FragCoord.xy);',
    '  vec4 S = texelFetch(uState, p, 0);',
    '  vec4 TA = texelFetch(uTA, p, 0);',
    '  vec4 TB = texelFetch(uTB, p, 0);',
    '  vec2 pos = S.xy;',
    '  vec2 vel = S.zw;',
    '  float delay = TA.w;',
    '  float seed  = fract(sin(dot(vec2(p), vec2(12.9898, 78.233))) * 43758.5453);',
    '',
    '  vec2 tgt = mix(toNDC(TA, uModeA), toNDC(TB, uModeB), uMorph);',
    '',
    '  float prog = clamp((uAssemble - delay) / 0.42, 0.0, 1.0);',
    '  prog = prog * prog * (3.0 - 2.0 * prog);',
    '',
    '  float t = uTime;',
    '  vec2 n = vec2(',
    '    sin(pos.y * 4.2 + t * 0.70 + seed * 6.2832) + 0.6 * sin(pos.y * 9.1 - t * 1.10),',
    '    cos(pos.x * 3.8 - t * 0.60 + seed * 6.2832) + 0.6 * cos(pos.x * 8.3 + t * 0.90)',
    '  );',
    '  vel += n * 0.00028 * (1.0 - 0.85 * prog);',
    '',
    '  vec2  toT  = tgt - pos;',
    '  float dist = length(toT);',
    '  vel += toT * (0.020 * prog);',
    '',
    '  vec2 dir = dist > 0.0001 ? toT / dist : vec2(0.0);',
    '  vel += dir * sin(t * 0.85 - seed * 0.6) * 0.0012 * prog;',
    '',
    '  vec2  d  = pos - uPointer;',
    '  float pd = length(d);',
    '  float infl = (1.0 - smoothstep(0.0, 0.30, pd)) * uPointerInfluence;',
    '  vel += (pd > 0.0001 ? d / pd : vec2(0.0)) * infl * 0.018;',
    '',
    '  vel *= 0.930;',
    '  pos += vel;',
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
    '  int id = gl.VertexID_PLACEHOLDER;',
    '  ivec2 c = ivec2(id % uTexW, id / uTexW);',
    '  vec4 S = texelFetch(uState, c, 0);',
    '  gl_Position = vec4(S.xy, 0.0, 1.0);',
    '  float speed = length(S.zw);',
    '  float seed  = fract(float(id) * 0.6180339887);',
    '  gl_PointSize = (1.2 + seed * 1.8) * uDpr;',
    '  vAlpha = 0.34 + 0.22 * seed + 0.40 * clamp(speed * 6.0, 0.0, 1.0);',
    '}'
  ].join('\n').replace('gl.VertexID_PLACEHOLDER', 'gl_VertexID');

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
    ta: gl.getUniformLocation(progUpdate, 'uTA'),
    tb: gl.getUniformLocation(progUpdate, 'uTB'),
    modeA: gl.getUniformLocation(progUpdate, 'uModeA'),
    modeB: gl.getUniformLocation(progUpdate, 'uModeB'),
    morph: gl.getUniformLocation(progUpdate, 'uMorph'),
    time: gl.getUniformLocation(progUpdate, 'uTime'),
    assemble: gl.getUniformLocation(progUpdate, 'uAssemble'),
    pointer: gl.getUniformLocation(progUpdate, 'uPointer'),
    pointerInfluence: gl.getUniformLocation(progUpdate, 'uPointerInfluence'),
    aspect: gl.getUniformLocation(progUpdate, 'uAspect')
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

  function initialState() {
    var data = new Float32Array(TEXELS * 4);
    for (var i = 0; i < COUNT; i++) {
      var k = i * 4;
      var ang = Math.random() * Math.PI * 2;
      var rad = 1.35 + Math.random() * 1.1;
      data[k] = Math.cos(ang) * rad * 1.7;
      data[k + 1] = Math.sin(ang) * rad;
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

  /* ---------- 形态构建 ---------- */
  // 共用延迟表，保证多形态之间粒子身份一致
  var delays = new Float32Array(TEXELS);
  for (var di = 0; di < COUNT; di++) delays[di] = Math.random() * 0.62;

  function aspectOf() {
    return canvas.clientWidth / Math.max(canvas.clientHeight, 1);
  }

  // 从 2D 画布（黑底白字/白底黑形均可）采样轮廓点，映射为 NDC
  function sampleCanvas(cv, mapFn, edgeRatio) {
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    var W = cv.width, H = cv.height;
    var img = ctx.getImageData(0, 0, W, H).data;
    var ink = new Uint8Array(W * H);
    var x, y, idx;
    for (y = 0; y < H; y++) {
      for (x = 0; x < W; x++) {
        idx = y * W + x;
        var r = img[idx * 4], g = img[idx * 4 + 1], b = img[idx * 4 + 2], a = img[idx * 4 + 3];
        var lum = (r * 299 + g * 587 + b * 114) / 1000;
        ink[idx] = (a > 40 && lum < 200) ? 1 : 0;
      }
    }
    var edge = [], inner = [];
    for (y = 1; y < H - 1; y++) {
      for (x = 1; x < W - 1; x++) {
        idx = y * W + x;
        if (!ink[idx]) continue;
        if (!ink[idx - 1] || !ink[idx + 1] || !ink[idx - W] || !ink[idx + W]) edge.push(x, y);
        else inner.push(x, y);
      }
    }
    if (edge.length / 2 + inner.length / 2 < 400) return null;
    var edgeN = edge.length / 2, innerN = inner.length / 2;
    if (innerN === 0) edgeRatio = 1;
    var data = new Float32Array(TEXELS * 4);
    for (var i = 0; i < COUNT; i++) {
      var px, py;
      if (Math.random() < edgeRatio) {
        var ei = (Math.random() * edgeN) | 0;
        px = edge[ei * 2] + (Math.random() - 0.5) * 0.8;
        py = edge[ei * 2 + 1] + (Math.random() - 0.5) * 0.8;
      } else {
        var ii = (Math.random() * innerN) | 0;
        px = inner[ii * 2] + (Math.random() - 0.5) * 1.6;
        py = inner[ii * 2 + 1] + (Math.random() - 0.5) * 1.6;
      }
      var ndc = mapFn(px, py, W, H);
      var k = i * 4;
      data[k] = ndc[0];
      data[k + 1] = ndc[1];
      data[k + 2] = 0;
      data[k + 3] = delays[i];
    }
    return data;
  }

  // 香港天际线：宽幅铺满，基线贴底
  function buildSkyline(img) {
    var W = 1400;
    var H = Math.round(W * img.height / img.width);
    var cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);

    // 自动裁掉上方空白，只留建筑带
    var px = ctx.getImageData(0, 0, W, H).data;
    var top = H, bottom = 0;
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x += 4) {
        var i = (y * W + x) * 4;
        var lum = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
        if (lum < 200) { if (y < top) top = y; if (y > bottom) bottom = y; break; }
      }
    }
    if (bottom <= top) { top = 0; bottom = H - 1; }
    var bandH = Math.max(Math.round((bottom - top + 1) * 0.94), 40);

    // 按列取最上方墨点 → 屋顶轮廓线；再按轮廓线分布粒子（保证天际线可辨认）
    var profile = new Int32Array(W);
    for (var cx = 0; cx < W; cx++) {
      profile[cx] = -1;
      for (var cy = top; cy < top + bandH; cy++) {
        var ii = (cy * W + cx) * 4;
        var lm = (px[ii] * 299 + px[ii + 1] * 587 + px[ii + 2] * 114) / 1000;
        if (lm < 150) { profile[cx] = cy - top; break; }
      }
    }

    var aspect = aspectOf();
    var hNdc = 0.44;
    var wNdc = Math.max(SKYLINE_W, hNdc * (W / bandH) / aspect);

    var data = new Float32Array(TEXELS * 4);
    for (var i = 0; i < COUNT; i++) {
      var col = (Math.random() * (W - 1)) | 0;
      var yTop = profile[col];
      if (yTop < 0) yTop = bandH;
      var ry;
      if (Math.random() < 0.72) {
        ry = yTop + (Math.random() - 0.5) * 2.4;                 // 屋顶轮廓
      } else {
        ry = yTop + Math.random() * (bandH * 0.42);              // 楼体填充
      }
      var k = i * 4;
      data[k] = (col / W - 0.5) * wNdc;
      data[k + 1] = SKYLINE_BASE + (1 - ry / bandH) * hNdc;
      data[k + 2] = 0;
      data[k + 3] = delays[i];
    }
    return data;
  }

  // 学位帽 + 打开的书：育人符号
  function buildCap() {
    var W = 760, H = 540;
    var cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#000';
    ctx.strokeStyle = '#000';

    var cx = W / 2;

    // 帽顶菱形
    ctx.beginPath();
    ctx.moveTo(cx, 96);
    ctx.lineTo(cx + 190, 168);
    ctx.lineTo(cx, 240);
    ctx.lineTo(cx - 190, 168);
    ctx.closePath();
    ctx.fill();

    // 帽身
    ctx.beginPath();
    ctx.moveTo(cx - 96, 206);
    ctx.lineTo(cx - 96, 268);
    ctx.quadraticCurveTo(cx, 306, cx + 96, 268);
    ctx.lineTo(cx + 96, 206);
    ctx.closePath();
    ctx.fill();

    // 流苏
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(cx + 186, 170);
    ctx.lineTo(cx + 196, 274);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 196, 282, 14, 0, Math.PI * 2);
    ctx.fill();

    // 打开的书
    ctx.beginPath();
    ctx.moveTo(cx, 356);
    ctx.quadraticCurveTo(cx - 130, 322, cx - 250, 350);
    ctx.lineTo(cx - 250, 452);
    ctx.quadraticCurveTo(cx - 130, 424, cx, 458);
    ctx.quadraticCurveTo(cx + 130, 424, cx + 250, 452);
    ctx.lineTo(cx + 250, 350);
    ctx.quadraticCurveTo(cx + 130, 322, cx, 356);
    ctx.closePath();
    ctx.fill();

    var aspect = aspectOf();
    var hNdc = CAP_H;
    var wNdc = hNdc * (W / H) / aspect;

    return sampleCanvas(cv, function (px, py, w, h) {
      return [
        (px / w - 0.5) * wNdc,
        -0.02 + (0.5 - py / h) * hNdc
      ];
    }, 0.82);
  }

  // 循环之球：单位球面点位（着色器内旋转投影）
  function buildSphere() {
    var data = new Float32Array(TEXELS * 4);
    for (var i = 0; i < COUNT; i++) {
      var k = i * 4;
      var u = Math.random() * 2 - 1;
      var th = Math.random() * Math.PI * 2;
      var sr = Math.sqrt(1 - u * u);
      var shell = 0.90 + Math.random() * 0.16;
      data[k] = sr * Math.cos(th) * shell;
      data[k + 1] = u * shell;
      data[k + 2] = sr * Math.sin(th) * shell;
      data[k + 3] = delays[i];
    }
    return data;
  }

  var targetTex = [];      // 0 天际线 / 1 学位帽 / 2 球体
  var targetMode = [0, 0, 1];

  function rebuildTargets() {
    if (targetTex.length) {
      for (var i = 0; i < targetTex.length; i++) gl.deleteTexture(targetTex[i]);
      targetTex = [];
    }
    var sky = skylineImg ? buildSkyline(skylineImg) : null;
    var cap = buildCap();
    var sph = buildSphere();
    var list = [sky, cap, sph];
    for (var j = 0; j < list.length; j++) {
      targetTex.push(makeTex(TEX_W, TEX_H, list[j] || sph));
    }
  }

  /* ---------- 尺寸 ---------- */
  function resize() {
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  /* ---------- 指针 ---------- */
  var pointer = { x: 0, y: 0, influence: 0, target: 0 };

  function setPointer(clientX, clientY) {
    var r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    pointer.x = ((clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -(((clientY - r.top) / r.height) * 2 - 1);
    pointer.target = 1;
  }

  window.addEventListener('pointermove', function (e) { setPointer(e.clientX, e.clientY); }, { passive: true });
  window.addEventListener('pointerdown', function (e) { setPointer(e.clientX, e.clientY); }, { passive: true });
  document.addEventListener('pointerleave', function () { pointer.target = 0; });
  window.addEventListener('blur', function () { pointer.target = 0; });

  /* ---------- 主循环 ---------- */
  var start = performance.now();
  var running = false;
  var visible = true;

  function ease(x) { return x < 0.5 ? 2 * x * x : -1 + (4 - 2 * x) * x; }

  function frame(now) {
    if (!visible) { running = false; return; }

    var t = (now - start) / 1000;
    var raw = (t - ASSEMBLE_DELAY) / ASSEMBLE_TIME;
    var assemble = raw <= 0 ? 0 : raw >= 1 ? 1 : ease(raw);
    pointer.influence += (pointer.target - pointer.influence) * 0.08;

    // 形态时间线
    var cycle = t % (FORM_PERIOD * FORM_COUNT);
    var idx = Math.floor(cycle / FORM_PERIOD) % FORM_COUNT;
    var next = (idx + 1) % FORM_COUNT;
    var local = cycle - Math.floor(cycle / FORM_PERIOD) * FORM_PERIOD;
    var morph = local > FORM_HOLD ? ease((local - FORM_HOLD) / (FORM_PERIOD - FORM_HOLD)) : 0;

    // 反馈更新
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    gl.viewport(0, 0, TEX_W, TEX_H);
    gl.disable(gl.BLEND);
    gl.useProgram(progUpdate);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(uUpd.state, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, targetTex[idx]);
    gl.uniform1i(uUpd.ta, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, targetTex[next]);
    gl.uniform1i(uUpd.tb, 2);
    gl.uniform1f(uUpd.modeA, targetMode[idx]);
    gl.uniform1f(uUpd.modeB, targetMode[next]);
    gl.uniform1f(uUpd.morph, morph);
    gl.uniform1f(uUpd.time, t);
    gl.uniform1f(uUpd.assemble, assemble);
    gl.uniform2f(uUpd.pointer, pointer.x, pointer.y);
    gl.uniform1f(uUpd.pointerInfluence, pointer.influence);
    gl.uniform1f(uUpd.aspect, canvas.width / Math.max(canvas.height, 1));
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

  /* ---------- 启动 ---------- */
  var skylineImg = null;
  var tmpImg = new Image();
  tmpImg.onload = function () {
    skylineImg = tmpImg;
    resize();
    rebuildTargets();
    observe();
  };
  tmpImg.onerror = function () {
    resize();
    rebuildTargets();
    observe();
  };
  tmpImg.src = 'assets/hk-skyline-src.jpg';

  var observed = false;
  function observe() {
    if (observed) return;
    observed = true;
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) play();
      }, { threshold: 0.01 });
      io.observe(canvas);
    } else {
      play();
    }
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resize();
      rebuildTargets();
    }, 220);
  });
})();
