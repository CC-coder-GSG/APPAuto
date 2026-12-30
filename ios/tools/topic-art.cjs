// 由网页的画面代码生成 iOS 版本：node ios/tools/topic-art.cjs [--check]
const fs = require('fs'), path = require('path');
const { BODY, INKS, SCENES } = require('../../frontend/js/topic-art.js');
const out = path.join(__dirname, '../QALearn/Views/TopicArt.swift');
const body = BODY.replace(/\bvec([234])\b/g, 'float$1').replace(/^(float|float2|float3) (\w+)\(/gm, 'static $1 $2(').trim();
const text = `// 由 ios/tools/topic-art.cjs 从 frontend/js/topic-art.js 生成，不要直接修改

/// 画面的 Metal 代码，App 首次用到时编译，编译工程不需要另装 Metal 组件。
enum TopicArt {
    static let scenes = ${SCENES}
    /// 每个主题三套配色，依次为最深、深、亮、最浅、点缀。0–2 是课程与资料，之后每三套对应学习主题 1–6。
    static let inks: [[Int]] = [
${INKS.flat().map((s) => `        [${s.split(' ').map((h) => '0x' + h.toUpperCase()).join(', ')}],`).join('\n')}
    ]
    static let source = #"""
#include <metal_stdlib>
using namespace metal;
constant float SCENE [[function_constant(0)]]; // 每种画面单独生成管线，只留下用得到的代码
struct Frame { float2 size; float time; float4 ink[5]; };
static float atan2_(float y, float x) { return atan2(y, x); }

${body}

vertex float4 artVertex(uint i [[vertex_id]]) { return float4(i == 1 ? 3.0 : -1.0, i == 2 ? 3.0 : -1.0, 0.0, 1.0); }
fragment float4 artFragment(float4 at [[position]], constant Frame &f [[buffer(0)]]) {
  Ink k; k.a = f.ink[0].rgb; k.b = f.ink[1].rgb; k.c = f.ink[2].rgb; k.d = f.ink[3].rgb; k.e = f.ink[4].rgb;
  return float4(topicArt(at.xy / f.size.x, f.time, SCENE, k), 1.0); }
"""#
}
`;
if (process.argv.includes('--check')) { if (fs.readFileSync(out, 'utf8').replace(/\r/g, '') !== text) { console.error('TopicArt.swift 与网页画面不一致，请重新生成'); process.exit(1); } console.log('一致'); } else fs.writeFileSync(out, text);
