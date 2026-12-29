// Run: node tests/md_lite.spec.cjs （纯 Node，无需浏览器）
const assert = require('node:assert/strict');
const { render } = require('../frontend/js/md-lite.js');
const eq = (md, html, opt) => assert.equal(render(md, opt), html, md);

eq('一段 **粗** 和 *斜* `a<b>`', '<p>一段 <strong>粗</strong> 和 <em>斜</em> <code>a&lt;b&gt;</code></p>');
eq('# 标题\n\n正文', '<h1>标题</h1><p>正文</p>');
eq('- a\n  - b\n- c', '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
eq('- a\n\n- b', '<ul><li>a</li><li>b</li></ul>');
eq('  - 只有缩进的片段\n', '<ul><li>只有缩进的片段</li></ul>');
eq('3. x\n4. y', '<ol start="3"><li>x</li><li>y</li></ol>');
eq('```cpp\nint a = *p;\n<b>\n```', '<pre data-lang="cpp"><code>int a = *p;\n&lt;b&gt;</code></pre>');
eq('> 引用\n> 二', '<blockquote><p>引用\n二</p></blockquote>');
eq('|a|b|\n|-|-|\n|1|`x\\|y`|', '<div class="md-table"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td><code>x|y</code></td></tr></tbody></table></div>');
eq('不是 snake_case_name 斜体，2 * 3 * 4', '<p>不是 snake_case_name 斜体，2 * 3 * 4</p>');
eq('转义 \\*星\\*', '<p>转义 *星*</p>');
eq('一\n二', '<p>一<br>二</p>', { breaks: true });
assert.match(render('见 https://a.b/c。后文'), /href="https:\/\/a\.b\/c"[^>]*>https:\/\/a\.b\/c<\/a>。后文/);
assert.match(render('[维基](https://en.wikipedia.org/wiki/A_(b))'), /href="https:\/\/en\.wikipedia\.org\/wiki\/A_\(b\)"/);
assert.match(render('[**粗链接**](http://x.y)'), /<strong>粗链接<\/strong><\/a>/);

// 不可信输入：任何情况下都不能产生可执行内容
const evil = [
  '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '[a](javascript:alert(1))', '![a](javascript:alert(1))',
  '[a](data:text/html,x)', '[a](https://x.y/"onmouseover="alert(1))', '![" onerror="alert(1)](https://x.y/a.png)',
  '<https://x.y/"onclick=alert(1)>', 'https://x.y/"onclick="alert(1)', '```"><script>\nx\n```', '`<script>`', '**<svg/onload=alert(1)>**',
  '[a](JaVaScRiPt:alert(1))', '[a](java\nscript:alert(1))', '|<script>|b|\n|-|-|\n|<img onerror=x>|2|', '[x](https://a.b "\\" onclick=")',
];
for (const s of evil) {
  const h = render(s);
  const tags = h.match(/<[^>]*>/g) || [];
  for (const t of tags) {
    assert.match(t, /^<\/?(p|a|strong|em|del|code|pre|img|ul|ol|li|h[1-6]|hr|br|blockquote|div|table|thead|tbody|tr|th|td)(\s+(href|src)="https?:\/\/[^"]*"|\s+(target|rel|alt|loading|referrerpolicy|class|start|data-lang)="[^"]*")*>$/, `${s} -> ${t}`);
  }
}
// 病态输入不能卡死
for (const s of ['['.repeat(20000), '*'.repeat(20000), '`'.repeat(20000), '**a '.repeat(8000), '[a]('.repeat(8000), '_a '.repeat(8000), '> '.repeat(3000), '- '.repeat(3000), 'https://' + 'a('.repeat(5000), '|'.repeat(20000) + '\n' + '|-'.repeat(10000)]) {
  const t = Date.now();
  render(s);
  assert.ok(Date.now() - t < 1500, `slow: ${s.slice(0, 12)} ${Date.now() - t}ms`);
}
console.log('md-lite PASS');
