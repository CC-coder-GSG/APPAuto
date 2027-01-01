// 由网页的画面代码生成安卓版本：node android/tools/topic-art.cjs [--check]
const fs = require('fs'), path = require('path');
const { BODY, INKS, SCENES } = require('../../frontend/js/topic-art.js');
const out = path.join(__dirname, '../app/src/main/kotlin/com/omniqa/learning/ui/TopicArt.kt');
const PAINT = /^vec3 (\w+)\(vec2 p, float t, Ink k\)\{[\s\S]*?^  return c; \}$/gm;
const paints = [...BODY.matchAll(PAINT)].map((m) => [m[1], m[0]]);
if (paints.length !== SCENES) throw new Error(`画面数量不对：${paints.length}`);
const common = BODY.slice(0, BODY.indexOf('vec3 topicArt(')).replace(PAINT, '').replace(/\n{2,}/g, '\n').trim();
if (/[$"]{3}|\$/.test(BODY)) throw new Error('画面代码里有 Kotlin 需要转义的字符');
const text = `// 由 android/tools/topic-art.cjs 从 frontend/js/topic-art.js 生成，不要直接修改
package com.omniqa.learning.ui

/** 主题画面的着色器，每种画面单独编译，只带用得到的代码。 */
internal object TopicArt {
    /** 每个主题三套配色，依次为最深、深、亮、最浅、点缀。0–2 是课程与资料，之后每三套对应学习主题 1–6。 */
    val inks = listOf(
${INKS.flat().map((s) => `        intArrayOf(${s.split(' ').map((h) => '0x' + h.toUpperCase()).join(', ')}),`).join('\n')}
    )
    const val VERTEX = "attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }"

    fun fragment(scene: Int): String { val (name, code) = scenes[scene]; return """precision highp float; uniform vec2 size; uniform float time; uniform vec3 ink[5];
float atan2_(float y, float x){ return atan(y, x); }
$COMMON
$code
void main(){ vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size.x; Ink k; k.a = ink[0]; k.b = ink[1]; k.c = ink[2]; k.d = ink[3]; k.e = ink[4];
  gl_FragColor = vec4(clamp($name(p, time, k) + (hash1(p * 431.7 + fract(time)) - 0.5) * 0.022, 0.0, 1.0), 1.0); }""" }

    private const val COMMON = """
${common}
"""
    private val scenes = listOf(
${paints.map(([name, code]) => `        "${name}" to """\n${code}\n""",`).join('\n')}
    )
}
`;
if (process.argv.includes('--check')) { if (fs.readFileSync(out, 'utf8').replace(/\r/g, '') !== text) { console.error('TopicArt.kt 与网页画面不一致，请重新生成'); process.exit(1); } console.log('一致'); } else fs.writeFileSync(out, text);
