/**
 * 主题动态画面：推荐卡片和文章页顶部的背景。
 *
 * - 14 种画面、每个主题 3 套配色，由着色器实时画出，不下载图片。iOS 的 TopicArt.swift 由同一段代码生成
 *   （node ios/tools/topic-art.cjs），改画面只改这里。
 * - 全部画面共用一个 WebGL 上下文，只画看得见的卡片，约 30 帧；页面不可见或系统要求减少动态效果时停住。
 * - 不支持 WebGL 时保留 CSS 里的渐变底色。
 */
(function (root) {
  "use strict";
  // 坐标以宽度为 1，原点在左上角。只用 GLSL 与 Metal 写法相同的函数，便于生成 iOS 版本
  // 颜色由外面传入：a 最深、b 深、c 亮、d 最浅、e 点缀；ramp 按明暗取色
  const BODY = `
struct Ink { vec3 a; vec3 b; vec3 c; vec3 d; vec3 e; };
float hash1(vec2 p){ vec2 q = fract(p * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
float noise1(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash1(i), hash1(i + vec2(1.0, 0.0)), u.x), mix(hash1(i + vec2(0.0, 1.0)), hash1(i + vec2(1.0, 1.0)), u.x), u.y); }
float fbm(vec2 p){ float v = 0.0; float a = 0.5; vec2 q = p;
  for (int i = 0; i < 4; i++) { v += a * noise1(q); q = vec2(q.x * 1.6 + q.y * 1.2, q.y * 1.6 - q.x * 1.2) + 3.7; a *= 0.5; } return v; }
float box(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, vec2(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r; }
vec2 turn(vec2 p, float a){ float c = cos(a); float s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
float wrap(float x, float n){ return x - n * floor(x / n); }
vec3 ramp(Ink k, float x){ return mix(mix(mix(k.a, k.b, smoothstep(0.0, 0.36, x)), k.c, smoothstep(0.30, 0.70, x)), k.d, smoothstep(0.66, 1.0, x)); }

vec3 paper(vec2 p, float t, Ink k){
  vec3 c = mix(k.c, k.d, 0.42) * (1.06 - 0.22 * length(p - vec2(0.72, 0.12)));
  float sun = length(p - vec2(0.70, 0.30 + 0.012 * sin(t * 0.5)));
  c = mix(c, mix(k.d, vec3(1.0, 0.97, 0.90), 0.6), smoothstep(0.172, 0.168, sun));
  c += k.c * 0.20 * smoothstep(0.62, 0.16, sun);
  for (int i = 0; i < 7; i++) { float h = float(i) / 6.0; float n = float(i);
    float y = 0.30 + 0.135 * n + 0.060 * sin(p.x * (3.1 + 0.5 * n) + t * (0.22 + 0.03 * n) + n * 1.9) + 0.026 * sin(p.x * 8.3 - t * 0.31 + n * 2.7);
    float d = p.y - y;
    c *= 1.0 - 0.42 * smoothstep(-0.085, 0.0, d) * step(d, 0.0);
    vec3 l = ramp(k, 0.70 - 0.66 * pow(h, 0.8));
    l += 0.10 * smoothstep(0.010, 0.0, d);
    l *= 0.93 + 0.14 * noise1(p * vec2(9.0, 26.0) + n * 7.0);
    c = mix(c, l, smoothstep(0.0, 0.004, d)); }
  return c; }

vec3 lanes(vec2 p, float t, Ink k){
  vec3 c = mix(mix(k.a, k.b, 0.45), k.a, p.y);
  vec2 q = turn(p - vec2(0.5, 0.5), -0.62);
  for (int i = 0; i < 2; i++) { float s = float(i);
    float rows = mix(6.0, 9.0, s); float y = q.y * rows + s * 0.37; float id = floor(y); float v = 0.10 + 0.13 * hash1(vec2(id, 3.0 + s));
    float dir = hash1(vec2(id, 9.0)) > 0.5 ? 1.0 : -1.0; float x = q.x * rows * 0.36 + dir * t * v + id * 0.61; float cell = floor(x); vec2 f = vec2(fract(x) - 0.5, fract(y) - 0.5);
    float r = hash1(vec2(cell, id + 20.0 * s)); vec2 half_ = vec2(0.16 + 0.25 * r, 0.30); vec2 m = vec2(f.x / 0.36, f.y); vec2 b = vec2(half_.x / 0.36, half_.y);
    float d = box(m, b, 0.30); float sh = box(m - vec2(0.05, 0.16), b, 0.30); float on = step(0.30, r);
    c *= 1.0 - 0.45 * on * smoothstep(0.16, -0.12, sh);
    vec3 a = r > 0.84 ? k.e : r > 0.62 ? k.d * 0.96 : mix(k.b, k.c, fract(r * 7.0));
    a *= 0.80 + 0.45 * smoothstep(0.34, -0.34, f.y); a += 0.20 * smoothstep(0.05, 0.0, abs(d + 0.05)) * smoothstep(0.1, -0.3, f.y);
    c = mix(c, a, on * smoothstep(0.02, -0.02, d) * mix(0.42, 1.0, s)); }
  return c; }

vec3 cables(vec2 p, float t, Ink k){
  vec3 c = mix(mix(k.a, k.b, 0.35), k.a * 0.8, p.y * 0.8);
  c += k.b * 0.45 * smoothstep(0.8, 0.0, length(p - vec2(0.25, 0.25)));
  for (int i = 0; i < 11; i++) { float n = float(i); float w = 0.017 + 0.016 * hash1(vec2(n, 2.0));
    float s1 = 2.1 + 1.3 * hash1(vec2(n, 5.0)); float ph = n * 0.62 + t * 0.12; float a = 0.13 + 0.09 * hash1(vec2(n, 8.0));
    float x = 0.02 + 0.098 * n + a * sin(p.y * s1 * 1.5 + ph); float dx = a * s1 * 1.5 * cos(p.y * s1 * 1.5 + ph);
    float g = sqrt(1.0 + dx * dx); float d = (p.x - x) / g; float sh = (p.x - x - 0.028) / g;
    c *= 1.0 - 0.55 * smoothstep(w * 2.3, w * 0.5, abs(sh));
    float u = clamp(d / w, -1.0, 1.0); float z = sqrt(1.0 - u * u); float r = hash1(vec2(n, 1.0));
    vec3 b = r > 0.72 ? k.e : r > 0.42 ? k.c : mix(k.b, k.c, 0.25);
    vec3 tube = b * (0.24 + 0.78 * max(0.0, z * 0.72 - u * 0.55)) + 0.35 * pow(max(0.0, z * 0.82 - u * 0.55), 18.0);
    float run = fract(p.y * 0.8 - t * (0.10 + 0.10 * hash1(vec2(n, 4.0))) + r); float glow = smoothstep(0.80, 0.95, run) * smoothstep(1.0, 0.95, run);
    tube += (b + 0.45) * glow * z;
    c = mix(c, tube, smoothstep(w, w - 0.004, abs(d))); c += b * glow * 0.30 * smoothstep(w * 4.0, 0.0, abs(d)); }
  return c; }

vec3 screens(vec2 p, float t, Ink k){
  vec3 c = ramp(k, clamp(0.80 - 0.50 * p.y - 0.10 * sin(p.x * 3.0), 0.0, 1.0));
  c += 0.12 * smoothstep(0.6, 0.0, length(p - vec2(0.15, 0.1)));
  for (int i = 0; i < 5; i++) { float n = float(i); float z = 0.62 + 0.13 * n;
    vec2 at = vec2(0.16 + 0.70 * fract(n * 0.618 + 0.10), 0.24 + 0.62 * fract(n * 0.38 + 0.02));
    at += 0.022 * vec2(sin(t * 0.33 + n * 2.0), cos(t * 0.41 + n * 1.3));
    vec2 q = turn(p - at, 0.32 - 0.13 * n + 0.05 * sin(t * 0.25 + n)) / z; vec2 b = vec2(0.150, 0.300);
    float sh = box(q - vec2(-0.03, 0.055), b, 0.045); c *= 1.0 - 0.42 * smoothstep(0.10, -0.06, sh);
    float d = box(q, b, 0.042); vec3 frame = k.a * mix(1.5, 0.7, n / 4.0);
    float h = hash1(vec2(n, 6.0)); vec3 a = mix(k.d, mix(k.d, k.c, 0.35), h); vec3 face = mix(a, a * mix(k.c, vec3(1.0, 1.0, 1.0), 0.55), q.y + 0.5);
    face = mix(face, h > 0.5 ? k.e : mix(k.b, k.c, 0.35), smoothstep(0.004, 0.0, box(q - vec2(0.0, -0.165), vec2(0.115, 0.085), 0.022)));
    for (int j = 0; j < 4; j++) { float m = float(j); float len = 0.050 + 0.062 * hash1(vec2(n, m));
      face = mix(face, k.b, 0.36 * smoothstep(0.004, 0.0, box(q - vec2(len - 0.115, -0.035 + 0.052 * m), vec2(len, 0.011), 0.011))); }
    face = mix(face, h > 0.5 ? k.b : k.e, smoothstep(0.004, 0.0, box(q - vec2(0.0, 0.225), vec2(0.115, 0.030), 0.030)));
    face += 0.10 * smoothstep(0.10, 0.0, abs(q.x + q.y * 0.5 + 0.12 - 0.35 * sin(t * 0.18 + n)));
    c = mix(c, frame, smoothstep(0.004, 0.0, d)); c = mix(c, face, smoothstep(0.004, 0.0, d + 0.011)); }
  return c; }

vec3 terrain(vec2 p, float t, Ink k){
  vec2 q = p * 2.1 + vec2(t * 0.022, t * 0.011); float e = 0.012;
  float h = fbm(q); float hx = fbm(q + vec2(e, 0.0)); float hy = fbm(q + vec2(0.0, e)); vec2 g = vec2(hx - h, hy - h) / e;
  float lit = clamp(0.62 - 0.42 * (g.x * 0.7 + g.y * 0.7), 0.0, 1.3);
  vec3 c = ramp(k, 0.16 + 0.84 * smoothstep(0.25, 0.80, h)); c *= 0.45 + 0.85 * lit; float s = length(g) * 2.1;
  float a = abs(fract(h * 22.0 - 0.5) - 0.5) / 22.0; float b = abs(fract(h * 4.4 - 0.5) - 0.5) / 4.4;
  c = mix(c, vec3(1.0, 0.98, 0.93), 0.34 * smoothstep(0.0032 * s, 0.0008 * s, a)); c = mix(c, vec3(1.0, 0.98, 0.93), 0.55 * smoothstep(0.0055 * s, 0.0020 * s, b));
  for (int i = 0; i < 3; i++) { float n = float(i); vec2 at = vec2(0.24 + 0.27 * n, 0.44 - 0.17 * n + 0.12 * n * n); float d = length(p - at); float w = fract(t * 0.28 + n * 0.33);
    c = mix(c, vec3(1.0, 0.98, 0.94), (1.0 - w) * 0.75 * smoothstep(0.006, 0.0, abs(d - 0.02 - 0.10 * w)));
    c *= 1.0 - 0.35 * smoothstep(0.040, 0.012, length(p - at - vec2(0.004, 0.008)));
    c = mix(c, vec3(1.0, 0.99, 0.96), smoothstep(0.0215, 0.0185, d)); c = mix(c, k.e, smoothstep(0.0145, 0.0115, d)); }
  return c; }

float fold(vec2 p, float t){ return p.x * 0.85 + p.y * 0.50 + 0.20 * sin(p.y * 3.1 + t * 0.23) + 0.13 * sin(p.x * 4.3 - t * 0.19 + 1.4 * sin(p.y * 2.2 + t * 0.11)); }
vec3 silk(vec2 p, float t, Ink k){
  float e = 0.006; float w = fold(p, t); float wx = (fold(p + vec2(e, 0.0), t) - w) / e; float wy = (fold(p + vec2(0.0, e), t) - w) / e;
  float a = w * 34.0 + 2.4 * sin(w * 9.0); float s = cos(a); vec2 g = vec2(wx, wy) * s; float lit = clamp(0.52 + 0.40 * (g.x * 0.85 - g.y * 0.50), 0.0, 1.0);
  vec3 c = ramp(k, 0.96 - 0.90 * smoothstep(0.10, 1.55, w + 0.10 * sin(p.y * 5.0 + t * 0.2)));
  c *= 0.40 + 0.98 * lit; c *= 0.80 + 0.20 * sin(a); c += 0.34 * pow(lit, 7.0) * k.d;
  return c; }

vec3 orbs(vec2 p, float t, Ink k){
  vec3 c = ramp(k, 0.62 - 0.42 * p.y + 0.12 * p.x); c = mix(c, k.d, 0.28 * smoothstep(0.75, 0.0, length(p - vec2(0.2, 0.05))));
  for (int i = 0; i < 9; i++) { float n = float(i); float r = 0.060 + 0.150 * pow(hash1(vec2(n, 3.0)), 1.6) + 0.006 * n;
    vec2 at = vec2(fract(n * 0.618 + 0.13), 0.12 + 1.05 * fract(n * 0.381 + 0.27)); at += vec2(0.030 * sin(t * 0.27 + n * 1.7), 0.045 * sin(t * 0.22 + n * 2.9));
    vec2 q = p - at; float sh = length(q - vec2(r * 0.35, r * 0.70)); c *= 1.0 - 0.40 * smoothstep(r * 1.35, r * 0.40, sh);
    float d = length(q) / r; float z = sqrt(max(0.0, 1.0 - d * d)); vec3 nrm = vec3(q / r, z);
    float l = max(0.0, dot(nrm, vec3(-0.46, -0.62, 0.63))); float h = hash1(vec2(n, 7.0));
    vec3 b = h > 0.74 ? k.e : h > 0.44 ? k.c : h > 0.22 ? k.d : mix(k.b, k.c, 0.2);
    vec3 s = b * (0.26 + 0.86 * l) + k.c * 0.22 * pow(1.0 - z, 2.2); s += 0.75 * pow(clamp(dot(nrm, vec3(-0.36, -0.50, 0.787)), 0.0, 1.0), 42.0);
    s *= 0.96 + 0.08 * smoothstep(0.35, 0.65, fract(nrm.y * 3.0 + nrm.x * 1.6 + n * 0.3));
    c = mix(c, s, smoothstep(1.0, 1.0 - 0.010 / r, d)); }
  return c; }

vec3 cubes(vec2 p, float t, Ink k){
  float m = 6.2; vec2 q = turn(p, 0.06) * m; vec2 r = vec2(1.0, 1.7320508); vec2 h = r * 0.5;
  vec2 a = vec2(wrap(q.x, r.x), wrap(q.y, r.y)) - h; vec2 b = vec2(wrap(q.x - h.x, r.x), wrap(q.y - h.y, r.y)) - h;
  vec2 g = dot(a, a) < dot(b, b) ? a : b; vec2 id = q - g;
  float wv = 0.5 + 0.5 * sin(id.x * 0.80 + id.y * 0.55 + t * 0.55 + 1.6 * sin(id.y * 0.42 - t * 0.21)); float rnd = hash1(floor(id * 2.0 + 0.5));
  float ang = atan2_(g.x, -g.y); float face = ang > 1.0471976 ? 0.0 : ang < -1.0471976 ? 1.0 : 2.0;
  float tone = 0.12 + 0.66 * wv + 0.10 * (rnd - 0.5); vec3 base = ramp(k, tone); if (rnd > 0.93) base = k.e;
  float lit = face > 1.5 ? 1.16 : face > 0.5 ? 0.82 : 0.50; vec3 c = base * lit;
  c *= 0.90 + 0.22 * (face > 1.5 ? -g.y : 0.45 - g.y * 0.6);
  float e1 = abs(g.x); float e2 = abs(g.x * 0.5 + g.y * 0.8660254); float e3 = abs(g.x * 0.5 - g.y * 0.8660254);
  float rim = min(min(face < 0.5 || face > 1.5 ? e2 : 9.0, face > 0.5 ? e3 : 9.0), face < 1.5 ? e1 : 9.0); c += 0.16 * smoothstep(0.030, 0.0, rim);
  float edge = 0.5 - max(e1, max(e2, e3)); c *= 0.80 + 0.20 * smoothstep(0.0, 0.05, edge);
  c *= 0.86 + 0.26 * smoothstep(1.2, 0.0, length(p - vec2(0.75, 0.15)));
  return c; }

vec3 orbit(vec2 p, float t, Ink k){
  vec3 c = mix(mix(k.a, k.b, 0.55), k.a * 0.75, smoothstep(0.0, 1.2, p.y)); vec2 o = vec2(0.62, 0.42);
  float st = hash1(floor(p * 90.0)); c += k.d * step(0.988, st) * (0.35 + 0.45 * sin(t * 1.3 + st * 900.0)) * smoothstep(0.35, 0.0, length(fract(p * 90.0) - 0.5));
  float gl = length(p - o); c += k.c * 0.42 * smoothstep(0.62, 0.10, gl);
  for (int s = 0; s < 2; s++) { float front = float(s);
    if (s == 1) { vec2 q = (p - o) / 0.20; float d = length(q); float z = sqrt(max(0.0, 1.0 - d * d)); vec3 n = vec3(q, z); float l = max(0.0, dot(n, vec3(-0.55, -0.55, 0.63)));
      float band = fbm(vec2(q.x * 1.2 + t * 0.05, q.y * 5.0 + 0.6 * sin(q.x * 2.0 + t * 0.07))); vec3 b = ramp(k, 0.40 + 0.62 * band) * (0.16 + 1.08 * l); b += k.d * 0.35 * pow(1.0 - z, 3.0);
      c = mix(c, b, smoothstep(1.0, 0.975, d)); }
    for (int i = 0; i < 5; i++) { float n = float(i); float R = 0.29 + 0.105 * n; vec2 q = turn(p - o, 0.42 + 0.05 * sin(t * 0.08 + n)); q.y /= 0.30 + 0.018 * n;
      float side = step(0.0, q.y); float d = abs(length(q) - R); float px = 0.0022 * (1.0 + 2.2 * abs(q.x) / R);
      if (abs(side - front) < 0.5) { c = mix(c, k.d, (0.60 - 0.08 * n) * smoothstep(px * 2.4, px * 0.7, d));
        for (int j = 0; j < 2; j++) { float w = t * (0.26 - 0.036 * n) + n * 2.1 + float(j) * 2.7; vec2 at = vec2(cos(w), sin(w)) * R; vec2 e = q - at; e.y *= 0.30 + 0.018 * n; float r = 0.013 + 0.010 * hash1(vec2(n, float(j) + 2.0)); float m = length(e); vec3 b = hash1(vec2(n, float(j))) > 0.45 ? k.e : k.d;
          c += b * 0.30 * smoothstep(r * 4.0, 0.0, m); c = mix(c, b * (0.75 + 0.45 * smoothstep(r, -r, e.x + e.y)), smoothstep(r, r * 0.82, m)); } } } }
  return c; }

vec3 glass(vec2 p, float t, Ink k){
  vec2 q = p * 4.3; vec2 i = floor(q); vec2 f = fract(q); float m1 = 9.0; float m2 = 9.0; vec2 id = vec2(0.0, 0.0); vec2 near = vec2(0.0, 0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(float(x), float(y)); vec2 c0 = i + g; vec2 o = vec2(hash1(c0), hash1(c0 + 17.3)); o = 0.5 + 0.40 * sin(t * 0.30 + 6.2831 * o); vec2 r = g + o - f; float d = dot(r, r);
    if (d < m1) { m2 = m1; m1 = d; id = c0; near = r; } else if (d < m2) { m2 = d; } }
  float edge = sqrt(m2) - sqrt(m1); float h = hash1(id + 3.1); vec2 tilt = vec2(hash1(id + 5.7), hash1(id + 9.2)) - 0.5;
  float light = 0.5 + 0.5 * sin(dot(id, vec2(0.7, 0.9)) * 0.6 + t * 0.25);
  vec3 c = ramp(k, clamp(0.72 - 0.44 * p.y + 0.34 * (h - 0.5) + 0.12 * light, 0.05, 1.0)); if (h > 0.90) c = k.e;
  c *= 0.84 + 0.50 * dot(near, tilt) * 1.6 + 0.16 * light; c += 0.26 * pow(max(0.0, 1.0 - abs(dot(near, normalize(tilt + 0.01)) - 0.25 * sin(t * 0.35 + h * 6.0)) * 7.0), 3.0) * k.d;
  c *= mix(0.42, 1.0, smoothstep(0.018, 0.075, edge)); c += 0.12 * smoothstep(0.13, 0.08, edge) * smoothstep(0.06, 0.09, edge);
  return c; }

vec3 arcs(vec2 p, float t, Ink k){
  vec2 q = p * 3.4 + vec2(0.0, 0.18); vec2 id = floor(q); vec2 f = fract(q); float r0 = hash1(id + 1.7); float spin = floor(r0 * 4.0) + smoothstep(0.35, 0.65, fract(t * 0.05 + r0)) + floor(t * 0.05 + r0);
  f = turn(f - 0.5, spin * 1.5707963) + 0.5; float tone = hash1(id + 8.3); vec3 bg = tone > 0.72 ? k.a : tone > 0.46 ? k.b : tone > 0.24 ? k.c : k.d;
  vec3 c = bg; float d = length(f); float pick = hash1(id + 12.1); vec3 c1 = tone > 0.46 ? k.d : k.b; vec3 c2 = pick > 0.62 ? k.e : (tone > 0.72 || tone < 0.24) ? k.c : k.a;
  float kind = hash1(id + 21.4);
  if (kind < 0.58) { for (int i = 0; i < 4; i++) { float n = float(i); float R = 0.92 - 0.23 * n; vec3 cc = wrap(n, 2.0) < 0.5 ? c1 : (n > 2.5 ? c2 : bg); c *= 1.0 - 0.22 * smoothstep(R + 0.07, R, d) * step(R, d); c = mix(c, cc, smoothstep(R, R - 0.012, d)); } c = mix(c, c2, smoothstep(0.24, 0.228, d)); }
  else if (kind < 0.82) { float e = length(f - 0.5); c *= 1.0 - 0.28 * smoothstep(0.42, 0.28, length(f - vec2(0.54, 0.58))); c = mix(c, c2, smoothstep(0.36, 0.348, e)); c = mix(c, c1, smoothstep(0.17, 0.158, e)); }
  else { float s = f.x + f.y - 1.0; c = mix(c, c1, smoothstep(-0.008, 0.008, s)); float e = length(f - 0.5); c = mix(c, mix(c2, bg, smoothstep(-0.008, 0.008, s)), smoothstep(0.30, 0.288, e)); }
  c *= 0.92 + 0.10 * noise1(p * 120.0); c *= 1.06 - 0.24 * length(p - vec2(0.3, 0.2));
  return c; }

vec3 aurora(vec2 p, float t, Ink k){
  vec3 c = mix(k.a * 0.55, mix(k.a, k.b, 0.75), smoothstep(-0.1, 1.0, p.y));
  float st = hash1(floor(p * 110.0)); c += k.d * step(0.985, st) * (0.30 + 0.35 * sin(t * 1.7 + st * 700.0)) * smoothstep(0.35, 0.05, length(fract(p * 110.0) - 0.5)) * smoothstep(0.75, 0.2, p.y);
  for (int i = 0; i < 4; i++) { float n = float(i); float y = 0.40 + 0.11 * n + 0.13 * sin(p.x * (2.2 + 0.5 * n) + t * (0.16 + 0.04 * n) + n * 2.1) + 0.05 * sin(p.x * 6.1 - t * 0.23 + n); float h = y - p.y;
    float ray = 0.45 + 0.55 * noise1(vec2(p.x * 26.0 + n * 9.0 + 1.5 * sin(t * 0.13 + n), t * 0.25 + n)); float v = smoothstep(-0.015, 0.02, h) * exp(-max(0.0, h) * (5.2 - 0.7 * n)) * ray; vec3 b = mix(k.c, wrap(n, 2.0) < 0.5 ? k.e : k.d, smoothstep(0.0, 0.42, h));
    c += b * v * (0.72 - 0.08 * n); }
  for (int i = 0; i < 3; i++) { float n = float(i); float y = 0.86 + 0.115 * n - 0.17 * fbm(vec2(p.x * (2.6 + n) + n * 5.3, 1.0 + n)) - 0.02; vec3 m = mix(mix(k.b, k.c, 0.25), k.a * 0.55, (n + 0.6) / 2.6); c = mix(c, m * (1.0 + 0.5 * smoothstep(0.02, 0.0, p.y - y)), smoothstep(0.0, 0.004, p.y - y)); }
  return c; }

vec3 petals(vec2 p, float t, Ink k){
  vec2 o = vec2(0.58, 0.40); vec2 q = p - o; float d = length(q); float a = atan2_(q.y, q.x); vec3 c = mix(mix(k.b, k.c, 0.55), k.a, smoothstep(0.1, 1.1, d));
  for (int i = 0; i < 8; i++) { float n = float(i); float R = 0.80 - 0.093 * n; float m = 7.0 + wrap(n, 2.0) * 2.0; float w = a + n * 0.62 + (wrap(n, 2.0) < 0.5 ? 1.0 : -1.0) * t * 0.035;
    float s = abs(sin(w * m * 0.5)); float e = R * (0.80 + 0.20 * sqrt(s)) + 0.008 * sin(t * 0.5 + n); vec2 q2 = q - vec2(0.012, 0.022); float a2 = atan2_(q2.y, q2.x) + n * 0.62 + (wrap(n, 2.0) < 0.5 ? 1.0 : -1.0) * t * 0.035; float e2 = R * (0.80 + 0.20 * sqrt(abs(sin(a2 * m * 0.5))));
    c *= 1.0 - 0.46 * smoothstep(0.050, -0.012, length(q2) - e2);
    vec3 l = ramp(k, 0.10 + 0.118 * n); if (i == 5) l = k.e; l *= 0.80 + 0.26 * s + 0.12 * smoothstep(R * 0.55, R, d); l *= 0.95 + 0.10 * noise1(vec2(a * 30.0, d * 9.0) + n);
    l += 0.12 * smoothstep(0.010, 0.0, e - d); c = mix(c, l, smoothstep(0.0025, -0.0025, d - e)); }
  return c; }

vec3 beads(vec2 p, float t, Ink k){
  vec3 c = mix(k.a * 0.85, mix(k.a, k.b, 0.8), smoothstep(1.3, 0.0, p.y));  c += k.b * 0.35 * smoothstep(0.7, 0.0, length(p - vec2(0.7, 0.2)));
  for (int j = 0; j < 22; j++) { float n = float(j) / 21.0; float z = mix(0.26, 1.35, n * n * 0.55 + n * 0.45); float gap = 0.074 * z; float x0 = (p.x - 0.5) / gap + 0.5 * wrap(float(j), 2.0); 
    for (int s = 0; s < 2; s++) { float id = floor(x0) + float(s) * (fract(x0) > 0.5 ? 1.0 : -1.0); float wx = (id + 0.5 - 0.5 * wrap(float(j), 2.0)) * 0.074; float wz = n * 2.4;
      float h = sin(wx * 5.2 + t * 0.55 + wz * 1.4) * 0.5 + 0.5 * sin(wx * 2.6 - t * 0.38 + wz * 3.1); vec2 at = vec2((id + 0.5 - 0.5 * wrap(float(j), 2.0)) * gap + 0.5, 0.16 + 0.98 * n - 0.085 * z * h);
      float r = gap * (0.24 + 0.15 * h); vec2 q = (p - at) / r; float d = length(q); float up = 0.5 + 0.5 * h; vec3 b = ramp(k, 0.30 + 0.66 * up); if (hash1(vec2(id, float(j))) > 0.95) b = k.e;
      b *= 0.55 + 0.60 * smoothstep(0.9, -0.9, q.x * 0.5 + q.y); b += 0.40 * smoothstep(0.42, 0.0, length(q - vec2(-0.32, -0.38))); c = mix(c, b, smoothstep(1.0, 0.86, d) * smoothstep(0.0, 0.16, n + 0.06)); } }
  return c; }

vec3 topicArt(vec2 p, float t, float scene, Ink k){
  vec3 c;
  if (scene < 0.5) c = paper(p, t, k); else if (scene < 1.5) c = lanes(p, t, k); else if (scene < 2.5) c = cables(p, t, k); else if (scene < 3.5) c = screens(p, t, k);
  else if (scene < 4.5) c = terrain(p, t, k); else if (scene < 5.5) c = silk(p, t, k); else if (scene < 6.5) c = orbs(p, t, k); else if (scene < 7.5) c = cubes(p, t, k);
  else if (scene < 8.5) c = orbit(p, t, k); else if (scene < 9.5) c = glass(p, t, k); else if (scene < 10.5) c = arcs(p, t, k); else if (scene < 11.5) c = aurora(p, t, k);
  else if (scene < 12.5) c = petals(p, t, k); else c = beads(p, t, k);
  return clamp(c + (hash1(p * 431.7 + fract(t)) - 0.5) * 0.022, 0.0, 1.0); }
`;
  /** 每个主题三套配色（最深、深、亮、最浅、点缀）。0 是课程与资料，1–6 是学习主题。 */
  const INKS = [
    ["062a33 17606b 7fc4b8 e8f3e6 f2a65a", "1d2433 4a5a7c a9b8cf f1eee6 e7765a", "2a1f2e 6d4a6b c79ab0 f7e6e1 5fb3a4"],
    ["2b0d08 a83c14 f2934a ffe3bd 2f8f8a", "2a1408 8f5a12 e8b23e fff0c4 c8402c", "300b16 a12a3a f07f6b ffdccb f7b94a"],
    ["03181f 0b5a63 27b3a2 f0dfb8 ff8a3c", "04201a 12684c 57bf7d e8f3c9 f3c04a", "071a2b 155a8a 45b5d9 dff2ee ff9d5c"],
    ["050b22 1f418f 63b0ee e4f0ff ff9f50", "100a2a 4b35a0 9488ee ece6ff ffb45e", "04161f 125a7a 4fb8c9 e3f6f3 f26d4f"],
    ["22060f 9a2b38 f28b6c ffe6d3 2a7f82", "260a26 8d2f7a ec7fae ffe1ea ffb347", "1c0d2b 6a3a9c d68be0 fbe6f5 f6c453"],
    ["07231f 2c6b4c dcb26a fcf1d8 db4a16", "14210c 55702a b9c35c f6f2cf e0662a", "0a1f2c 27617a 8fc0b0 f4ecd2 e2552e"],
    ["0e1030 6d1d4f ec6a5c ffd0a6 7fd1d9", "0a0f2e 3b2f96 b46be0 ffd6f0 ffc46b", "0b1a24 1f5f6e e0788a ffe2d0 f5d061"],
  ];
  const SCENES = 14;
  /**
   * 一篇内容用哪幅画面、哪套配色、哪种版式。只由主题和编号决定：同一篇在列表、文章页和两端都一样；
   * 编号相邻的画面、配色和版式都不同，同一幅画面隔 14 篇才再出现。
   */
  const look = (topic, id) => { const n = Math.abs(Math.trunc(Number(id) || 0)), t = topic >= 1 && topic <= 6 ? Math.trunc(topic) : 0; return { scene: (n * 5 + 3) % SCENES, ink: t * 3 + ((n + Math.trunc(n / 3)) % 3), layout: n % 3 }; };
  const VERT = "attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }";
  const PAINT = /^vec3 (\w+)\(vec2 p, float t, Ink k\)\{[\s\S]*?^  return c; \}$/gm, NAMES = [...BODY.matchAll(PAINT)].map((m) => m[1]);
  /** 只带一种画面的代码：手机上整段编译要卡一下，按用到的画面分别编译就很快。 */
  const frag = (n) => `precision highp float; uniform vec2 size; uniform float time; uniform vec3 ink[5];
float atan2_(float y, float x){ return atan(y, x); }${BODY.slice(0, BODY.indexOf("vec3 topicArt(")).replace(PAINT, (code, name) => (name === NAMES[n] ? code : ""))}
void main(){ vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size.x; Ink k; k.a = ink[0]; k.b = ink[1]; k.c = ink[2]; k.d = ink[3]; k.e = ink[4];
  gl_FragColor = vec4(clamp(${NAMES[n]}(p, time, k) + (hash1(p * 431.7 + fract(time)) - 0.5) * 0.022, 0.0, 1.0), 1.0); }`;
  if (typeof module !== "undefined") { module.exports = { BODY, INKS, SCENES, look }; return; }
  const rgb = INKS.flat().map((s) => new Float32Array(s.split(" ").flatMap((h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255))));

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let gl = null, glCanvas = null, progs = [], dead = false, frame = 0, last = 0;
  const shown = new Set(), all = new Set();
  function setup() {
    if (gl || dead) return !!gl;
    glCanvas = document.createElement("canvas");
    gl = glCanvas.getContext("webgl", { alpha: false, antialias: false, depth: false, powerPreference: "low-power", preserveDrawingBuffer: true });
    if (!gl) { dead = true; return false; }
    progs = [];
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    glCanvas.addEventListener("webglcontextlost", () => { gl = null; }, { once: true }); // 下一帧重建
    return true;
  }
  /** 取一种画面的程序，没有就编译；编译不过的画面不再重试，露出底色。 */
  function program(n) {
    if (progs[n] !== undefined) return progs[n];
    const make = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram(), fs = make(gl.FRAGMENT_SHADER, frag(n));
    gl.attachShader(prog, make(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, fs); gl.bindAttribLocation(prog, 0, "a"); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn("画面没有编译成功", NAMES[n], gl.getShaderInfoLog(fs)); return (progs[n] = null); }
    const at = (name) => gl.getUniformLocation(prog, name);
    return (progs[n] = { prog, size: at("size"), time: at("time"), ink: at("ink") });
  }
  function paint(c, now) {
    const w = c.clientWidth, h = c.clientHeight, v = look(Number(c.dataset.art), c.dataset.seed);
    if (!w || !h || !setup()) return;
    const loc = program(v.scene);
    if (!loc) return;
    // 画面柔和，不需要按屏幕像素画满
    const k = Math.min(devicePixelRatio || 1, 1.6) * Math.min(1, 460 / w), W = Math.round(w * k), H = Math.round(h * k);
    if (glCanvas.width < W || glCanvas.height < H) { glCanvas.width = Math.max(glCanvas.width, W); glCanvas.height = Math.max(glCanvas.height, H); }
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    gl.viewport(0, 0, W, H); gl.useProgram(loc.prog);
    gl.uniform2f(loc.size, W, H); gl.uniform1f(loc.time, 20 + now / 1000 + Number(c.dataset.seed || 0) * 13 % 97); gl.uniform3fv(loc.ink, rgb[v.ink]);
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
    look,
    /** 一篇内容的五种颜色，写进元素的 style：底色、文字面板与画面同一套。 */
    ink: (topic, id) => INKS.flat()[look(topic, id).ink].split(" ").map((h, i) => `--i${i}:#${h}`).join(";"),
    /** 页面重画后调用：接管新出现的 canvas[data-art]，并立刻画第一帧，避免闪一下底色。 */
    scan(el = document) {
      for (const c of all) if (!c.isConnected) drop(c);
      for (const c of el.querySelectorAll("canvas[data-art]")) if (!all.has(c)) { all.add(c); io.observe(c); if (c.getBoundingClientRect().top < innerHeight) paint(c, performance.now()); }
    },
  };
})(typeof window === "undefined" ? globalThis : window);
