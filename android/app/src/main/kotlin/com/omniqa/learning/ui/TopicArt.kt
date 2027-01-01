// 由 android/tools/topic-art.cjs 从 frontend/js/topic-art.js 生成，不要直接修改
package com.omniqa.learning.ui

/** 主题画面的着色器，每种画面单独编译，只带用得到的代码。 */
internal object TopicArt {
    /** 每个主题三套配色，依次为最深、深、亮、最浅、点缀。0–2 是课程与资料，之后每三套对应学习主题 1–6。 */
    val inks = listOf(
        intArrayOf(0x062A33, 0x17606B, 0x7FC4B8, 0xE8F3E6, 0xF2A65A),
        intArrayOf(0x1D2433, 0x4A5A7C, 0xA9B8CF, 0xF1EEE6, 0xE7765A),
        intArrayOf(0x2A1F2E, 0x6D4A6B, 0xC79AB0, 0xF7E6E1, 0x5FB3A4),
        intArrayOf(0x2B0D08, 0xA83C14, 0xF2934A, 0xFFE3BD, 0x2F8F8A),
        intArrayOf(0x2A1408, 0x8F5A12, 0xE8B23E, 0xFFF0C4, 0xC8402C),
        intArrayOf(0x300B16, 0xA12A3A, 0xF07F6B, 0xFFDCCB, 0xF7B94A),
        intArrayOf(0x03181F, 0x0B5A63, 0x27B3A2, 0xF0DFB8, 0xFF8A3C),
        intArrayOf(0x04201A, 0x12684C, 0x57BF7D, 0xE8F3C9, 0xF3C04A),
        intArrayOf(0x071A2B, 0x155A8A, 0x45B5D9, 0xDFF2EE, 0xFF9D5C),
        intArrayOf(0x050B22, 0x1F418F, 0x63B0EE, 0xE4F0FF, 0xFF9F50),
        intArrayOf(0x100A2A, 0x4B35A0, 0x9488EE, 0xECE6FF, 0xFFB45E),
        intArrayOf(0x04161F, 0x125A7A, 0x4FB8C9, 0xE3F6F3, 0xF26D4F),
        intArrayOf(0x22060F, 0x9A2B38, 0xF28B6C, 0xFFE6D3, 0x2A7F82),
        intArrayOf(0x260A26, 0x8D2F7A, 0xEC7FAE, 0xFFE1EA, 0xFFB347),
        intArrayOf(0x1C0D2B, 0x6A3A9C, 0xD68BE0, 0xFBE6F5, 0xF6C453),
        intArrayOf(0x07231F, 0x2C6B4C, 0xDCB26A, 0xFCF1D8, 0xDB4A16),
        intArrayOf(0x14210C, 0x55702A, 0xB9C35C, 0xF6F2CF, 0xE0662A),
        intArrayOf(0x0A1F2C, 0x27617A, 0x8FC0B0, 0xF4ECD2, 0xE2552E),
        intArrayOf(0x0E1030, 0x6D1D4F, 0xEC6A5C, 0xFFD0A6, 0x7FD1D9),
        intArrayOf(0x0A0F2E, 0x3B2F96, 0xB46BE0, 0xFFD6F0, 0xFFC46B),
        intArrayOf(0x0B1A24, 0x1F5F6E, 0xE0788A, 0xFFE2D0, 0xF5D061),
    )
    const val VERTEX = "attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }"

    fun fragment(scene: Int): String { val (name, code) = scenes[scene]; return """precision highp float; uniform vec2 size; uniform float time; uniform vec3 ink[5];
float atan2_(float y, float x){ return atan(y, x); }
$COMMON
$code
void main(){ vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size.x; Ink k; k.a = ink[0]; k.b = ink[1]; k.c = ink[2]; k.d = ink[3]; k.e = ink[4];
  gl_FragColor = vec4(clamp($name(p, time, k) + (hash1(p * 431.7 + fract(time)) - 0.5) * 0.022, 0.0, 1.0), 1.0); }""" }

    private const val COMMON = """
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
float fold(vec2 p, float t){ return p.x * 0.85 + p.y * 0.50 + 0.20 * sin(p.y * 3.1 + t * 0.23) + 0.13 * sin(p.x * 4.3 - t * 0.19 + 1.4 * sin(p.y * 2.2 + t * 0.11)); }
"""
    private val scenes = listOf(
        "paper" to """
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
""",
        "lanes" to """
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
""",
        "cables" to """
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
""",
        "screens" to """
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
""",
        "terrain" to """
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
""",
        "silk" to """
vec3 silk(vec2 p, float t, Ink k){
  float e = 0.006; float w = fold(p, t); float wx = (fold(p + vec2(e, 0.0), t) - w) / e; float wy = (fold(p + vec2(0.0, e), t) - w) / e;
  float a = w * 34.0 + 2.4 * sin(w * 9.0); float s = cos(a); vec2 g = vec2(wx, wy) * s; float lit = clamp(0.52 + 0.40 * (g.x * 0.85 - g.y * 0.50), 0.0, 1.0);
  vec3 c = ramp(k, 0.96 - 0.90 * smoothstep(0.10, 1.55, w + 0.10 * sin(p.y * 5.0 + t * 0.2)));
  c *= 0.40 + 0.98 * lit; c *= 0.80 + 0.20 * sin(a); c += 0.34 * pow(lit, 7.0) * k.d;
  return c; }
""",
        "orbs" to """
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
""",
        "cubes" to """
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
""",
        "orbit" to """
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
""",
        "glass" to """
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
""",
        "arcs" to """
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
""",
        "aurora" to """
vec3 aurora(vec2 p, float t, Ink k){
  vec3 c = mix(k.a * 0.55, mix(k.a, k.b, 0.75), smoothstep(-0.1, 1.0, p.y));
  float st = hash1(floor(p * 110.0)); c += k.d * step(0.985, st) * (0.30 + 0.35 * sin(t * 1.7 + st * 700.0)) * smoothstep(0.35, 0.05, length(fract(p * 110.0) - 0.5)) * smoothstep(0.75, 0.2, p.y);
  for (int i = 0; i < 4; i++) { float n = float(i); float y = 0.40 + 0.11 * n + 0.13 * sin(p.x * (2.2 + 0.5 * n) + t * (0.16 + 0.04 * n) + n * 2.1) + 0.05 * sin(p.x * 6.1 - t * 0.23 + n); float h = y - p.y;
    float ray = 0.45 + 0.55 * noise1(vec2(p.x * 26.0 + n * 9.0 + 1.5 * sin(t * 0.13 + n), t * 0.25 + n)); float v = smoothstep(-0.015, 0.02, h) * exp(-max(0.0, h) * (5.2 - 0.7 * n)) * ray; vec3 b = mix(k.c, wrap(n, 2.0) < 0.5 ? k.e : k.d, smoothstep(0.0, 0.42, h));
    c += b * v * (0.72 - 0.08 * n); }
  for (int i = 0; i < 3; i++) { float n = float(i); float y = 0.86 + 0.115 * n - 0.17 * fbm(vec2(p.x * (2.6 + n) + n * 5.3, 1.0 + n)) - 0.02; vec3 m = mix(mix(k.b, k.c, 0.25), k.a * 0.55, (n + 0.6) / 2.6); c = mix(c, m * (1.0 + 0.5 * smoothstep(0.02, 0.0, p.y - y)), smoothstep(0.0, 0.004, p.y - y)); }
  return c; }
""",
        "petals" to """
vec3 petals(vec2 p, float t, Ink k){
  vec2 o = vec2(0.58, 0.40); vec2 q = p - o; float d = length(q); float a = atan2_(q.y, q.x); vec3 c = mix(mix(k.b, k.c, 0.55), k.a, smoothstep(0.1, 1.1, d));
  for (int i = 0; i < 8; i++) { float n = float(i); float R = 0.80 - 0.093 * n; float m = 7.0 + wrap(n, 2.0) * 2.0; float w = a + n * 0.62 + (wrap(n, 2.0) < 0.5 ? 1.0 : -1.0) * t * 0.035;
    float s = abs(sin(w * m * 0.5)); float e = R * (0.80 + 0.20 * sqrt(s)) + 0.008 * sin(t * 0.5 + n); vec2 q2 = q - vec2(0.012, 0.022); float a2 = atan2_(q2.y, q2.x) + n * 0.62 + (wrap(n, 2.0) < 0.5 ? 1.0 : -1.0) * t * 0.035; float e2 = R * (0.80 + 0.20 * sqrt(abs(sin(a2 * m * 0.5))));
    c *= 1.0 - 0.46 * smoothstep(0.050, -0.012, length(q2) - e2);
    vec3 l = ramp(k, 0.10 + 0.118 * n); if (i == 5) l = k.e; l *= 0.80 + 0.26 * s + 0.12 * smoothstep(R * 0.55, R, d); l *= 0.95 + 0.10 * noise1(vec2(a * 30.0, d * 9.0) + n);
    l += 0.12 * smoothstep(0.010, 0.0, e - d); c = mix(c, l, smoothstep(0.0025, -0.0025, d - e)); }
  return c; }
""",
        "beads" to """
vec3 beads(vec2 p, float t, Ink k){
  vec3 c = mix(k.a * 0.85, mix(k.a, k.b, 0.8), smoothstep(1.3, 0.0, p.y));  c += k.b * 0.35 * smoothstep(0.7, 0.0, length(p - vec2(0.7, 0.2)));
  for (int j = 0; j < 22; j++) { float n = float(j) / 21.0; float z = mix(0.26, 1.35, n * n * 0.55 + n * 0.45); float gap = 0.074 * z; float x0 = (p.x - 0.5) / gap + 0.5 * wrap(float(j), 2.0); 
    for (int s = 0; s < 2; s++) { float id = floor(x0) + float(s) * (fract(x0) > 0.5 ? 1.0 : -1.0); float wx = (id + 0.5 - 0.5 * wrap(float(j), 2.0)) * 0.074; float wz = n * 2.4;
      float h = sin(wx * 5.2 + t * 0.55 + wz * 1.4) * 0.5 + 0.5 * sin(wx * 2.6 - t * 0.38 + wz * 3.1); vec2 at = vec2((id + 0.5 - 0.5 * wrap(float(j), 2.0)) * gap + 0.5, 0.16 + 0.98 * n - 0.085 * z * h);
      float r = gap * (0.24 + 0.15 * h); vec2 q = (p - at) / r; float d = length(q); float up = 0.5 + 0.5 * h; vec3 b = ramp(k, 0.30 + 0.66 * up); if (hash1(vec2(id, float(j))) > 0.95) b = k.e;
      b *= 0.55 + 0.60 * smoothstep(0.9, -0.9, q.x * 0.5 + q.y); b += 0.40 * smoothstep(0.42, 0.0, length(q - vec2(-0.32, -0.38))); c = mix(c, b, smoothstep(1.0, 0.86, d) * smoothstep(0.0, 0.16, n + 0.06)); } }
  return c; }
""",
    )
}
