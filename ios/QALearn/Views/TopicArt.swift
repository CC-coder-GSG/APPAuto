// 由 ios/tools/topic-art.cjs 从 frontend/js/topic-art.js 生成，不要直接修改

/// 画面的 Metal 代码，App 首次用到时编译，编译工程不需要另装 Metal 组件。
enum TopicArt {
    static let source = #"""
#include <metal_stdlib>
using namespace metal;
struct Frame { float2 size; float time; float scene; };

static float hash1(float2 p){ float2 q = fract(p * float2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
static float noise1(float2 p){ float2 i = floor(p); float2 f = fract(p); float2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash1(i), hash1(i + float2(1.0, 0.0)), u.x), mix(hash1(i + float2(0.0, 1.0)), hash1(i + float2(1.0, 1.0)), u.x), u.y); }
static float fbm(float2 p){ float v = 0.0; float a = 0.5; float2 q = p;
  for (int i = 0; i < 4; i++) { v += a * noise1(q); q = float2(q.x * 1.6 + q.y * 1.2, q.y * 1.6 - q.x * 1.2) + 3.7; a *= 0.5; } return v; }
static float box(float2 p, float2 b, float r){ float2 q = abs(p) - b + r; return length(max(q, float2(0.0, 0.0))) + min(max(q.x, q.y), 0.0) - r; }
static float2 turn(float2 p, float a){ float c = cos(a); float s = sin(a); return float2(c * p.x - s * p.y, s * p.x + c * p.y); }

static float3 paper(float2 p, float t, float3 back, float3 hi, float3 lo){
  float3 c = back * (1.08 - 0.25 * length(p - float2(0.72, 0.12)));
  float sun = length(p - float2(0.70, 0.30 + 0.012 * sin(t * 0.5)));
  c = mix(c, mix(hi, float3(1.0, 0.95, 0.84), 0.72), smoothstep(0.172, 0.168, sun));
  c += hi * 0.22 * smoothstep(0.62, 0.16, sun);
  for (int i = 0; i < 7; i++) { float k = float(i) / 6.0; float n = float(i);
    float y = 0.30 + 0.135 * n + 0.060 * sin(p.x * (3.1 + 0.5 * n) + t * (0.22 + 0.03 * n) + n * 1.9) + 0.026 * sin(p.x * 8.3 - t * 0.31 + n * 2.7);
    float d = p.y - y;
    c *= 1.0 - 0.42 * smoothstep(-0.085, 0.0, d) * step(d, 0.0);
    float3 l = mix(hi, lo, pow(k, 0.8));
    l += 0.10 * smoothstep(0.010, 0.0, d);
    l *= 0.93 + 0.14 * noise1(p * float2(9.0, 26.0) + n * 7.0);
    c = mix(c, l, smoothstep(0.0, 0.004, d)); }
  return c; }

static float3 lanes(float2 p, float t){
  float3 c = mix(float3(0.03, 0.17, 0.22), float3(0.01, 0.07, 0.12), p.y);
  float2 q = turn(p - float2(0.5, 0.5), -0.62);
  for (int i = 0; i < 2; i++) { float s = float(i);
    float rows = mix(6.0, 9.0, s); float y = q.y * rows + s * 0.37; float id = floor(y); float v = 0.10 + 0.13 * hash1(float2(id, 3.0 + s));
    float dir = hash1(float2(id, 9.0)) > 0.5 ? 1.0 : -1.0; float x = q.x * rows * 0.36 + dir * t * v + id * 0.61; float cell = floor(x); float2 f = float2(fract(x) - 0.5, fract(y) - 0.5);
    float r = hash1(float2(cell, id + 20.0 * s)); float2 half_ = float2(0.16 + 0.25 * r, 0.30); float2 m = float2(f.x / 0.36, f.y); float2 b = float2(half_.x / 0.36, half_.y);
    float d = box(m, b, 0.30); float sh = box(m - float2(0.05, 0.16), b, 0.30); float on = step(0.30, r);
    c *= 1.0 - 0.45 * on * smoothstep(0.16, -0.12, sh);
    float3 a = r > 0.86 ? float3(1.0, 0.55, 0.22) : r > 0.62 ? float3(0.95, 0.86, 0.68) : mix(float3(0.05, 0.42, 0.45), float3(0.16, 0.66, 0.62), fract(r * 7.0));
    a *= 0.80 + 0.45 * smoothstep(0.34, -0.34, f.y); a += 0.20 * smoothstep(0.05, 0.0, abs(d + 0.05)) * smoothstep(0.1, -0.3, f.y);
    c = mix(c, a, on * smoothstep(0.02, -0.02, d) * mix(0.42, 1.0, s)); }
  return c; }

static float3 cables(float2 p, float t){
  float3 c = mix(float3(0.06, 0.12, 0.30), float3(0.02, 0.04, 0.13), p.y * 0.8);
  c += float3(0.05, 0.16, 0.34) * smoothstep(0.8, 0.0, length(p - float2(0.25, 0.25)));
  for (int i = 0; i < 11; i++) { float n = float(i); float w = 0.017 + 0.016 * hash1(float2(n, 2.0));
    float s1 = 2.1 + 1.3 * hash1(float2(n, 5.0)); float ph = n * 0.62 + t * 0.12; float a = 0.13 + 0.09 * hash1(float2(n, 8.0));
    float x = 0.02 + 0.098 * n + a * sin(p.y * s1 * 1.5 + ph); float dx = a * s1 * 1.5 * cos(p.y * s1 * 1.5 + ph);
    float g = sqrt(1.0 + dx * dx); float d = (p.x - x) / g; float sh = (p.x - x - 0.028) / g;
    c *= 1.0 - 0.55 * smoothstep(w * 2.3, w * 0.5, abs(sh));
    float k = clamp(d / w, -1.0, 1.0); float z = sqrt(1.0 - k * k); float r = hash1(float2(n, 1.0));
    float3 b = r > 0.72 ? float3(0.98, 0.62, 0.30) : r > 0.45 ? float3(0.42, 0.72, 0.95) : float3(0.13, 0.28, 0.62);
    float3 tube = b * (0.22 + 0.78 * max(0.0, z * 0.72 - k * 0.55)) + 0.35 * pow(max(0.0, z * 0.82 - k * 0.55), 18.0);
    float run = fract(p.y * 0.8 - t * (0.10 + 0.10 * hash1(float2(n, 4.0))) + r); float glow = smoothstep(0.80, 0.95, run) * smoothstep(1.0, 0.95, run);
    tube += (b + 0.45) * glow * z;
    c = mix(c, tube, smoothstep(w, w - 0.004, abs(d))); c += b * glow * 0.30 * smoothstep(w * 4.0, 0.0, abs(d)); }
  return c; }

static float3 screens(float2 p, float t){
  float3 c = mix(float3(0.98, 0.74, 0.55), float3(0.72, 0.24, 0.27), clamp(p.y * 0.85 + 0.15 * sin(p.x * 3.0), 0.0, 1.0));
  c += 0.16 * smoothstep(0.6, 0.0, length(p - float2(0.15, 0.1)));
  for (int i = 0; i < 5; i++) { float n = float(i); float z = 0.62 + 0.13 * n;
    float2 at = float2(0.16 + 0.70 * fract(n * 0.618 + 0.10), 0.24 + 0.62 * fract(n * 0.38 + 0.02));
    at += 0.022 * float2(sin(t * 0.33 + n * 2.0), cos(t * 0.41 + n * 1.3));
    float2 q = turn(p - at, 0.32 - 0.13 * n + 0.05 * sin(t * 0.25 + n)) / z; float2 b = float2(0.150, 0.300);
    float sh = box(q - float2(-0.03, 0.055), b, 0.045); c *= 1.0 - 0.42 * smoothstep(0.10, -0.06, sh);
    float d = box(q, b, 0.042); float3 frame = mix(float3(0.30, 0.10, 0.14), float3(0.10, 0.04, 0.08), n / 4.0);
    float h = hash1(float2(n, 6.0)); float3 a = mix(float3(1.0, 0.95, 0.89), float3(1.0, 0.82, 0.62), h); float3 face = mix(a, a * float3(0.95, 0.74, 0.70), q.y + 0.5);
    face = mix(face, float3(0.86, 0.30, 0.20), smoothstep(0.004, 0.0, box(q - float2(0.0, -0.165), float2(0.115, 0.085), 0.022)));
    for (int j = 0; j < 4; j++) { float m = float(j); float len = 0.050 + 0.062 * hash1(float2(n, m));
      face = mix(face, float3(0.50, 0.20, 0.20), 0.40 * smoothstep(0.004, 0.0, box(q - float2(len - 0.115, -0.035 + 0.052 * m), float2(len, 0.011), 0.011))); }
    face = mix(face, float3(0.15, 0.40, 0.42), smoothstep(0.004, 0.0, box(q - float2(0.0, 0.225), float2(0.115, 0.030), 0.030)));
    face += 0.10 * smoothstep(0.10, 0.0, abs(q.x + q.y * 0.5 + 0.12 - 0.35 * sin(t * 0.18 + n)));
    c = mix(c, frame, smoothstep(0.004, 0.0, d)); c = mix(c, face, smoothstep(0.004, 0.0, d + 0.011)); }
  return c; }

static float3 terrain(float2 p, float t){
  float2 q = p * 2.1 + float2(t * 0.022, t * 0.011); float e = 0.012;
  float h = fbm(q); float hx = fbm(q + float2(e, 0.0)); float hy = fbm(q + float2(0.0, e)); float2 g = float2(hx - h, hy - h) / e;
  float lit = clamp(0.62 - 0.42 * (g.x * 0.7 + g.y * 0.7), 0.0, 1.3); float k = smoothstep(0.25, 0.78, h);
  float3 c = mix(float3(0.05, 0.27, 0.27), float3(0.24, 0.47, 0.32), smoothstep(0.0, 0.42, k)); c = mix(c, float3(0.88, 0.70, 0.42), smoothstep(0.36, 0.72, k)); c = mix(c, float3(0.99, 0.94, 0.84), smoothstep(0.72, 1.0, k));
  c *= 0.45 + 0.85 * lit; float s = length(g) * 2.1;
  float a = abs(fract(h * 22.0 - 0.5) - 0.5) / 22.0; float b = abs(fract(h * 4.4 - 0.5) - 0.5) / 4.4;
  c = mix(c, float3(1.0, 0.97, 0.90), 0.34 * smoothstep(0.0032 * s, 0.0008 * s, a)); c = mix(c, float3(1.0, 0.97, 0.90), 0.55 * smoothstep(0.0055 * s, 0.0020 * s, b));
  for (int i = 0; i < 3; i++) { float n = float(i); float2 at = float2(0.24 + 0.27 * n, 0.44 - 0.17 * n + 0.12 * n * n); float d = length(p - at); float w = fract(t * 0.28 + n * 0.33);
    c = mix(c, float3(1.0, 0.98, 0.94), (1.0 - w) * 0.75 * smoothstep(0.006, 0.0, abs(d - 0.02 - 0.10 * w)));
    c *= 1.0 - 0.35 * smoothstep(0.040, 0.012, length(p - at - float2(0.004, 0.008)));
    c = mix(c, float3(1.0, 0.99, 0.96), smoothstep(0.0215, 0.0185, d)); c = mix(c, float3(0.86, 0.28, 0.08), smoothstep(0.0145, 0.0115, d)); }
  return c; }

static float fold(float2 p, float t){ return p.x * 0.85 + p.y * 0.50 + 0.20 * sin(p.y * 3.1 + t * 0.23) + 0.13 * sin(p.x * 4.3 - t * 0.19 + 1.4 * sin(p.y * 2.2 + t * 0.11)); }
static float3 silk(float2 p, float t){
  float e = 0.006; float w = fold(p, t); float wx = (fold(p + float2(e, 0.0), t) - w) / e; float wy = (fold(p + float2(0.0, e), t) - w) / e;
  float a = w * 34.0 + 2.4 * sin(w * 9.0); float s = cos(a); float2 g = float2(wx, wy) * s; float lit = clamp(0.52 + 0.40 * (g.x * 0.85 - g.y * 0.50), 0.0, 1.0);
  float k = smoothstep(0.10, 1.55, w + 0.10 * sin(p.y * 5.0 + t * 0.2));
  float3 c = mix(float3(0.99, 0.72, 0.50), float3(0.90, 0.30, 0.34), smoothstep(0.0, 0.42, k)); c = mix(c, float3(0.42, 0.10, 0.26), smoothstep(0.34, 0.68, k)); c = mix(c, float3(0.06, 0.09, 0.22), smoothstep(0.58, 0.95, k));
  c *= 0.40 + 0.98 * lit; c *= 0.80 + 0.20 * sin(a); c += 0.34 * pow(lit, 7.0) * float3(1.0, 0.88, 0.80);
  return c; }

static float3 topicArt(float2 p, float t, float scene){
  float3 c;
  if (scene < 0.5) c = paper(p, t, float3(0.60, 0.80, 0.80), float3(0.62, 0.82, 0.74), float3(0.03, 0.20, 0.28));
  else if (scene < 1.5) c = paper(p, t, float3(0.96, 0.58, 0.28), float3(0.95, 0.52, 0.20), float3(0.26, 0.07, 0.06));
  else if (scene < 2.5) c = lanes(p, t);
  else if (scene < 3.5) c = cables(p, t);
  else if (scene < 4.5) c = screens(p, t);
  else if (scene < 5.5) c = terrain(p, t);
  else c = silk(p, t);
  return clamp(c + (hash1(p * 431.7 + fract(t)) - 0.5) * 0.022, 0.0, 1.0); }

vertex float4 artVertex(uint i [[vertex_id]]) { return float4(i == 1 ? 3.0 : -1.0, i == 2 ? 3.0 : -1.0, 0.0, 1.0); }
fragment float4 artFragment(float4 at [[position]], constant Frame &f [[buffer(0)]]) { return float4(topicArt(at.xy / f.size.x, f.time, f.scene), 1.0); }
"""#
}
