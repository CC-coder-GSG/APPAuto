/**
 * 主题动态画面：推荐卡片和文章页顶部的背景。
 *
 * - 每个学习主题一幅，由着色器实时画出，不下载图片。iOS 的 TopicArt.swift 由同一段代码生成
 *   （node ios/tools/topic-art.cjs），改画面只改这里。
 * - 全部画面共用一个 WebGL 上下文，只画看得见的卡片，约 30 帧；页面不可见或系统要求减少动态效果时停住。
 * - 不支持 WebGL 时保留 CSS 里的渐变底色。
 */
(function (root) {
  "use strict";
  // 坐标以宽度为 1，原点在左上角。只用 GLSL 与 Metal 写法相同的函数，便于生成 iOS 版本
  const BODY = `
float hash1(vec2 p){ vec2 q = fract(p * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
float noise1(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash1(i), hash1(i + vec2(1.0, 0.0)), u.x), mix(hash1(i + vec2(0.0, 1.0)), hash1(i + vec2(1.0, 1.0)), u.x), u.y); }
float fbm(vec2 p){ float v = 0.0; float a = 0.5; vec2 q = p;
  for (int i = 0; i < 4; i++) { v += a * noise1(q); q = vec2(q.x * 1.6 + q.y * 1.2, q.y * 1.6 - q.x * 1.2) + 3.7; a *= 0.5; } return v; }
float box(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, vec2(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r; }
vec2 turn(vec2 p, float a){ float c = cos(a); float s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }

vec3 paper(vec2 p, float t, vec3 back, vec3 hi, vec3 lo){
  vec3 c = back * (1.08 - 0.25 * length(p - vec2(0.72, 0.12)));
  float sun = length(p - vec2(0.70, 0.30 + 0.012 * sin(t * 0.5)));
  c = mix(c, mix(hi, vec3(1.0, 0.95, 0.84), 0.72), smoothstep(0.172, 0.168, sun));
  c += hi * 0.22 * smoothstep(0.62, 0.16, sun);
  for (int i = 0; i < 7; i++) { float k = float(i) / 6.0; float n = float(i);
    float y = 0.30 + 0.135 * n + 0.060 * sin(p.x * (3.1 + 0.5 * n) + t * (0.22 + 0.03 * n) + n * 1.9) + 0.026 * sin(p.x * 8.3 - t * 0.31 + n * 2.7);
    float d = p.y - y;
    c *= 1.0 - 0.42 * smoothstep(-0.085, 0.0, d) * step(d, 0.0);
    vec3 l = mix(hi, lo, pow(k, 0.8));
    l += 0.10 * smoothstep(0.010, 0.0, d);
    l *= 0.93 + 0.14 * noise1(p * vec2(9.0, 26.0) + n * 7.0);
    c = mix(c, l, smoothstep(0.0, 0.004, d)); }
  return c; }

vec3 lanes(vec2 p, float t){
  vec3 c = mix(vec3(0.03, 0.17, 0.22), vec3(0.01, 0.07, 0.12), p.y);
  vec2 q = turn(p - vec2(0.5, 0.5), -0.62);
  for (int i = 0; i < 2; i++) { float s = float(i);
    float rows = mix(6.0, 9.0, s); float y = q.y * rows + s * 0.37; float id = floor(y); float v = 0.10 + 0.13 * hash1(vec2(id, 3.0 + s));
    float dir = hash1(vec2(id, 9.0)) > 0.5 ? 1.0 : -1.0; float x = q.x * rows * 0.36 + dir * t * v + id * 0.61; float cell = floor(x); vec2 f = vec2(fract(x) - 0.5, fract(y) - 0.5);
    float r = hash1(vec2(cell, id + 20.0 * s)); vec2 half_ = vec2(0.16 + 0.25 * r, 0.30); vec2 m = vec2(f.x / 0.36, f.y); vec2 b = vec2(half_.x / 0.36, half_.y);
    float d = box(m, b, 0.30); float sh = box(m - vec2(0.05, 0.16), b, 0.30); float on = step(0.30, r);
    c *= 1.0 - 0.45 * on * smoothstep(0.16, -0.12, sh);
    vec3 a = r > 0.86 ? vec3(1.0, 0.55, 0.22) : r > 0.62 ? vec3(0.95, 0.86, 0.68) : mix(vec3(0.05, 0.42, 0.45), vec3(0.16, 0.66, 0.62), fract(r * 7.0));
    a *= 0.80 + 0.45 * smoothstep(0.34, -0.34, f.y); a += 0.20 * smoothstep(0.05, 0.0, abs(d + 0.05)) * smoothstep(0.1, -0.3, f.y);
    c = mix(c, a, on * smoothstep(0.02, -0.02, d) * mix(0.42, 1.0, s)); }
  return c; }

vec3 cables(vec2 p, float t){
  vec3 c = mix(vec3(0.06, 0.12, 0.30), vec3(0.02, 0.04, 0.13), p.y * 0.8);
  c += vec3(0.05, 0.16, 0.34) * smoothstep(0.8, 0.0, length(p - vec2(0.25, 0.25)));
  for (int i = 0; i < 11; i++) { float n = float(i); float w = 0.017 + 0.016 * hash1(vec2(n, 2.0));
    float s1 = 2.1 + 1.3 * hash1(vec2(n, 5.0)); float ph = n * 0.62 + t * 0.12; float a = 0.13 + 0.09 * hash1(vec2(n, 8.0));
    float x = 0.02 + 0.098 * n + a * sin(p.y * s1 * 1.5 + ph); float dx = a * s1 * 1.5 * cos(p.y * s1 * 1.5 + ph);
    float g = sqrt(1.0 + dx * dx); float d = (p.x - x) / g; float sh = (p.x - x - 0.028) / g;
    c *= 1.0 - 0.55 * smoothstep(w * 2.3, w * 0.5, abs(sh));
    float k = clamp(d / w, -1.0, 1.0); float z = sqrt(1.0 - k * k); float r = hash1(vec2(n, 1.0));
    vec3 b = r > 0.72 ? vec3(0.98, 0.62, 0.30) : r > 0.45 ? vec3(0.42, 0.72, 0.95) : vec3(0.13, 0.28, 0.62);
    vec3 tube = b * (0.22 + 0.78 * max(0.0, z * 0.72 - k * 0.55)) + 0.35 * pow(max(0.0, z * 0.82 - k * 0.55), 18.0);
    float run = fract(p.y * 0.8 - t * (0.10 + 0.10 * hash1(vec2(n, 4.0))) + r); float glow = smoothstep(0.80, 0.95, run) * smoothstep(1.0, 0.95, run);
    tube += (b + 0.45) * glow * z;
    c = mix(c, tube, smoothstep(w, w - 0.004, abs(d))); c += b * glow * 0.30 * smoothstep(w * 4.0, 0.0, abs(d)); }
  return c; }

vec3 screens(vec2 p, float t){
  vec3 c = mix(vec3(0.98, 0.74, 0.55), vec3(0.72, 0.24, 0.27), clamp(p.y * 0.85 + 0.15 * sin(p.x * 3.0), 0.0, 1.0));
  c += 0.16 * smoothstep(0.6, 0.0, length(p - vec2(0.15, 0.1)));
  for (int i = 0; i < 5; i++) { float n = float(i); float z = 0.62 + 0.13 * n;
    vec2 at = vec2(0.16 + 0.70 * fract(n * 0.618 + 0.10), 0.24 + 0.62 * fract(n * 0.38 + 0.02));
    at += 0.022 * vec2(sin(t * 0.33 + n * 2.0), cos(t * 0.41 + n * 1.3));
    vec2 q = turn(p - at, 0.32 - 0.13 * n + 0.05 * sin(t * 0.25 + n)) / z; vec2 b = vec2(0.150, 0.300);
    float sh = box(q - vec2(-0.03, 0.055), b, 0.045); c *= 1.0 - 0.42 * smoothstep(0.10, -0.06, sh);
    float d = box(q, b, 0.042); vec3 frame = mix(vec3(0.30, 0.10, 0.14), vec3(0.10, 0.04, 0.08), n / 4.0);
    float h = hash1(vec2(n, 6.0)); vec3 a = mix(vec3(1.0, 0.95, 0.89), vec3(1.0, 0.82, 0.62), h); vec3 face = mix(a, a * vec3(0.95, 0.74, 0.70), q.y + 0.5);
    face = mix(face, vec3(0.86, 0.30, 0.20), smoothstep(0.004, 0.0, box(q - vec2(0.0, -0.165), vec2(0.115, 0.085), 0.022)));
    for (int j = 0; j < 4; j++) { float m = float(j); float len = 0.050 + 0.062 * hash1(vec2(n, m));
      face = mix(face, vec3(0.50, 0.20, 0.20), 0.40 * smoothstep(0.004, 0.0, box(q - vec2(len - 0.115, -0.035 + 0.052 * m), vec2(len, 0.011), 0.011))); }
    face = mix(face, vec3(0.15, 0.40, 0.42), smoothstep(0.004, 0.0, box(q - vec2(0.0, 0.225), vec2(0.115, 0.030), 0.030)));
    face += 0.10 * smoothstep(0.10, 0.0, abs(q.x + q.y * 0.5 + 0.12 - 0.35 * sin(t * 0.18 + n)));
    c = mix(c, frame, smoothstep(0.004, 0.0, d)); c = mix(c, face, smoothstep(0.004, 0.0, d + 0.011)); }
  return c; }

vec3 terrain(vec2 p, float t){
  vec2 q = p * 2.1 + vec2(t * 0.022, t * 0.011); float e = 0.012;
  float h = fbm(q); float hx = fbm(q + vec2(e, 0.0)); float hy = fbm(q + vec2(0.0, e)); vec2 g = vec2(hx - h, hy - h) / e;
  float lit = clamp(0.62 - 0.42 * (g.x * 0.7 + g.y * 0.7), 0.0, 1.3); float k = smoothstep(0.25, 0.78, h);
  vec3 c = mix(vec3(0.05, 0.27, 0.27), vec3(0.24, 0.47, 0.32), smoothstep(0.0, 0.42, k)); c = mix(c, vec3(0.88, 0.70, 0.42), smoothstep(0.36, 0.72, k)); c = mix(c, vec3(0.99, 0.94, 0.84), smoothstep(0.72, 1.0, k));
  c *= 0.45 + 0.85 * lit; float s = length(g) * 2.1;
  float a = abs(fract(h * 22.0 - 0.5) - 0.5) / 22.0; float b = abs(fract(h * 4.4 - 0.5) - 0.5) / 4.4;
  c = mix(c, vec3(1.0, 0.97, 0.90), 0.34 * smoothstep(0.0032 * s, 0.0008 * s, a)); c = mix(c, vec3(1.0, 0.97, 0.90), 0.55 * smoothstep(0.0055 * s, 0.0020 * s, b));
  for (int i = 0; i < 3; i++) { float n = float(i); vec2 at = vec2(0.24 + 0.27 * n, 0.44 - 0.17 * n + 0.12 * n * n); float d = length(p - at); float w = fract(t * 0.28 + n * 0.33);
    c = mix(c, vec3(1.0, 0.98, 0.94), (1.0 - w) * 0.75 * smoothstep(0.006, 0.0, abs(d - 0.02 - 0.10 * w)));
    c *= 1.0 - 0.35 * smoothstep(0.040, 0.012, length(p - at - vec2(0.004, 0.008)));
    c = mix(c, vec3(1.0, 0.99, 0.96), smoothstep(0.0215, 0.0185, d)); c = mix(c, vec3(0.86, 0.28, 0.08), smoothstep(0.0145, 0.0115, d)); }
  return c; }

float fold(vec2 p, float t){ return p.x * 0.85 + p.y * 0.50 + 0.20 * sin(p.y * 3.1 + t * 0.23) + 0.13 * sin(p.x * 4.3 - t * 0.19 + 1.4 * sin(p.y * 2.2 + t * 0.11)); }
vec3 silk(vec2 p, float t){
  float e = 0.006; float w = fold(p, t); float wx = (fold(p + vec2(e, 0.0), t) - w) / e; float wy = (fold(p + vec2(0.0, e), t) - w) / e;
  float a = w * 34.0 + 2.4 * sin(w * 9.0); float s = cos(a); vec2 g = vec2(wx, wy) * s; float lit = clamp(0.52 + 0.40 * (g.x * 0.85 - g.y * 0.50), 0.0, 1.0);
  float k = smoothstep(0.10, 1.55, w + 0.10 * sin(p.y * 5.0 + t * 0.2));
  vec3 c = mix(vec3(0.99, 0.72, 0.50), vec3(0.90, 0.30, 0.34), smoothstep(0.0, 0.42, k)); c = mix(c, vec3(0.42, 0.10, 0.26), smoothstep(0.34, 0.68, k)); c = mix(c, vec3(0.06, 0.09, 0.22), smoothstep(0.58, 0.95, k));
  c *= 0.40 + 0.98 * lit; c *= 0.80 + 0.20 * sin(a); c += 0.34 * pow(lit, 7.0) * vec3(1.0, 0.88, 0.80);
  return c; }

vec3 topicArt(vec2 p, float t, float scene){
  vec3 c;
  if (scene < 0.5) c = paper(p, t, vec3(0.60, 0.80, 0.80), vec3(0.62, 0.82, 0.74), vec3(0.03, 0.20, 0.28));
  else if (scene < 1.5) c = paper(p, t, vec3(0.96, 0.58, 0.28), vec3(0.95, 0.52, 0.20), vec3(0.26, 0.07, 0.06));
  else if (scene < 2.5) c = lanes(p, t);
  else if (scene < 3.5) c = cables(p, t);
  else if (scene < 4.5) c = screens(p, t);
  else if (scene < 5.5) c = terrain(p, t);
  else c = silk(p, t);
  return clamp(c + (hash1(p * 431.7 + fract(t)) - 0.5) * 0.022, 0.0, 1.0); }
`;
  const VERT = "attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }";
  const FRAG = `precision highp float; uniform vec2 size; uniform float time; uniform float scene;${BODY}
void main(){ vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size.x; gl_FragColor = vec4(topicArt(p, time, scene), 1.0); }`;
  if (typeof module !== "undefined") { module.exports = { BODY }; return; }

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let gl = null, glCanvas = null, loc = null, dead = false, frame = 0, last = 0;
  const shown = new Set(), all = new Set();
  function setup() {
    if (gl || dead) return !!gl;
    glCanvas = document.createElement("canvas");
    gl = glCanvas.getContext("webgl", { alpha: false, antialias: false, depth: false, powerPreference: "low-power", preserveDrawingBuffer: true });
    if (!gl) { dead = true; return false; }
    const make = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, make(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, make(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { dead = true; gl = null; return false; }
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.bindAttribLocation(prog, 0, "a"); gl.vertexAttribPointer(gl.getAttribLocation(prog, "a"), 2, gl.FLOAT, false, 0, 0);
    loc = { size: gl.getUniformLocation(prog, "size"), time: gl.getUniformLocation(prog, "time"), scene: gl.getUniformLocation(prog, "scene") };
    glCanvas.addEventListener("webglcontextlost", () => { gl = null; }); // 下一帧重建
    return true;
  }
  function paint(c, now) {
    const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h || !setup()) return;
    // 画面柔和，不需要按屏幕像素画满
    const k = Math.min(devicePixelRatio || 1, 1.6) * Math.min(1, 460 / w), W = Math.round(w * k), H = Math.round(h * k);
    if (glCanvas.width < W || glCanvas.height < H) { glCanvas.width = Math.max(glCanvas.width, W); glCanvas.height = Math.max(glCanvas.height, H); }
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    gl.viewport(0, 0, W, H);
    gl.uniform2f(loc.size, W, H); gl.uniform1f(loc.time, 20 + now / 1000 + Number(c.dataset.seed || 0) % 97); gl.uniform1f(loc.scene, Number(c.dataset.art) || 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    c.getContext("2d").drawImage(glCanvas, 0, glCanvas.height - H, W, H, 0, 0, W, H);
    c.classList.add("on");
  }
  function tick(now) {
    frame = 0;
    if (document.hidden) return;
    if (now - last > 31) { last = now; for (const c of shown) c.isConnected ? paint(c, now) : drop(c); }
    if (shown.size && !still.matches && !dead) frame = requestAnimationFrame(tick);
  }
  const wake = () => { if (!frame && shown.size) frame = requestAnimationFrame(tick); };
  const drop = (c) => { shown.delete(c); all.delete(c); io.unobserve(c); };
  const io = new IntersectionObserver((es) => { for (const e of es) e.isIntersecting && e.target.isConnected ? shown.add(e.target) : shown.delete(e.target); wake(); }, { rootMargin: "80px" });
  document.addEventListener("visibilitychange", wake);
  still.addEventListener?.("change", wake);
  addEventListener("resize", () => { last = 0; wake(); });

  root.TopicArt = {
    /** 页面重画后调用：接管新出现的 canvas[data-art]，并立刻画第一帧，避免闪一下底色。 */
    scan(el = document) {
      for (const c of all) if (!c.isConnected) drop(c);
      for (const c of el.querySelectorAll("canvas[data-art]")) if (!all.has(c)) { all.add(c); io.observe(c); if (c.getBoundingClientRect().top < innerHeight) paint(c, performance.now()); }
    },
  };
})(typeof window === "undefined" ? globalThis : window);
