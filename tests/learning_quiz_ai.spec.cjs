// Run: node tests/learning_quiz_ai.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ORIGIN = 'http://app.test', EVIL = '<img src=x onerror="window.pwned=1">';
const page0 = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/static/css/weave.css"><link rel="stylesheet" href="/static/css/daily-articles.css"><link rel="stylesheet" href="/static/css/learning-quiz-ai.css">
<style>.hidden,[hidden]{display:none!important}</style><section id="tab-learning" class="card"><div id="learningQuizAiRoot"></div></section>
<script>window.currentUser={id:3,role:'admin'};window.said=[];window.asked=[];window.edited=[];window.showMessage=(m,k)=>said.push([m,k]);window.OmniQADialog={confirm:async(o)=>{asked.push(o);return window.yes}};window.loadLearningCenter=async()=>{};window.openQuizEditor=(id)=>edited.push(id)</script><script type="module">import '/static/js/tabs/learning-quiz-ai.js';window.ready=1</script>`;
const set = (id, over = {}) => ({ id, title: '第一周' + EVIL, per_article: 3, kinds: ['single_choice'], created_by: '王敏' + EVIL, created_at: '2027-01-08T01:00:00Z', articles: 2, waiting: 0, failed: 0, questions: 3, issues: [1, 2], used_ref: null, used_at: null, members: 6, finished: 4, quiz: null, ...over });
const q = (id, kind = 'single_choice', over = {}) => ({ id, kind, prompt: `题干${id}` + EVIL, options: kind === 'fill_blank' ? [] : ['甲' + EVIL, '乙', '丙', '丁'], answers: kind === 'fill_blank' ? ['边界值' + EVIL] : kind === 'multiple_choice' ? ['甲' + EVIL, '丙'] : ['乙'], explanation: '解析' + EVIL, evidence: '依据' + EVIL, ...over });
const part = (call_id, over = {}) => ({ call_id, issue_id: call_id, title: '文章' + call_id + EVIL, topic_id: 1, status: 'done', error: null, rejected: [], withdrawn: false, read_count: 4, questions: [], ...over });
const base = (over = {}) => ({ supported: true, enabled: true, paused: null, daily: 20, used: 3, total: 1, items: [], ...over });
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true }), errors = [];
  async function open(s, width = 1280) {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage(), writes = [];
    page.setDefaultTimeout(8000); page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${ORIGIN}/**`, async (route) => {
      const u = new URL(route.request().url()), m = route.request().method();
      if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: page0 });
      if (u.pathname.startsWith('/static/')) return route.fulfill({ contentType: u.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, 'frontend', u.pathname.slice(8)), 'utf8').replace(/@import[^;]+;/g, '') });
      let r;
      if (m !== 'GET') { writes.push([m, u.pathname, route.request().postDataJSON()]); r = s.write?.(m, u, route.request().postDataJSON()) || { status: 'ok' }; }
      else if (u.pathname.endsWith('/articles')) { const o = Number(u.searchParams.get('offset') || 0); r = { members: 6, total: s.arts.length, items: s.arts.slice(o, o + 50) }; }
      else r = u.pathname === '/learning-quiz-ai' ? s.d : s.x || { http: 404, detail: '已经删除' };
      return route.fulfill({ status: r.http || 200, contentType: 'application/json', body: JSON.stringify(r) });
    });
    await page.goto(ORIGIN); await page.waitForFunction(() => window.ready); await page.evaluate(() => window.OmniQALearningQuizAiTab.activate());
    const text = async () => (await page.innerText('#learningQuizAiRoot')).replace(/\s+/g, ' ');
    const clean = async () => { assert.equal(await page.evaluate(() => window.pwned), undefined); assert.equal(await page.locator('#learningQuizAiRoot img').count(), 0); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '不横向溢出'); };
    return { page, writes, text, clean };
  }
  const tests = {
    async '没开启、旧版、暂停时说明原因，不能出题'() {
      const s = { d: base({ enabled: false }), arts: [] }, { page, text } = await open(s); assert.ok((await text()).includes('AI 出题还没有开启')); assert.equal(await page.locator('[data-new]').count(), 0);
      s.d = { supported: false, enabled: false, items: [], daily: 0, used: 0, paused: null }; await page.evaluate(() => window.OmniQALearningQuizAiTab.activate()); assert.ok((await text()).includes('还没有升级'));
      s.d = base({ paused: '余额不足' + EVIL, items: [set('a', { failed: 1, questions: 0 })] }); await page.evaluate(() => window.OmniQALearningQuizAiTab.activate()); const t = await text(); assert.ok(t.includes('已暂停：余额不足') && t.includes('没有出成')); assert.equal(await page.evaluate(() => window.pwned), undefined);
    },
    async '总开关：打开前说明计费，关闭前说明排队的会停下'() {
      const s = { d: base({ enabled: false, waiting: 0 }), arts: [], write: (m, u, b) => { if (u.pathname === '/learning-steer/switch') s.d = { ...s.d, enabled: b.on, waiting: 2 }; } }, { page, writes } = await open(s), sw = page.locator('#qaiPower'), ask = () => page.evaluate(() => window.asked.at(-1));
      assert.equal(await sw.getAttribute('aria-checked'), 'false'); await sw.click(); await page.waitForFunction(() => window.asked.length === 1); assert.ok(/DeepSeek 并计费，每天最多 20 次.*打开本身不会出题/.test((await ask()).message)); assert.equal(writes.length, 0, '没确认不提交');
      await page.evaluate(() => { window.yes = true; }); await sw.click(); await page.waitForSelector('#qaiPower[aria-checked=true]'); await page.waitForSelector('#qaiNew'); assert.deepEqual(writes[0], ['PUT', '/learning-steer/switch', { name: 'quiz', on: true }]);
      await sw.click(); await page.waitForSelector('#qaiPower[aria-checked=false]'); assert.ok((await ask()).message.includes('排着队的 2 篇先停下')); assert.equal(await page.locator('#qaiNew').count(), 0);
      const old = await open({ d: base(), arts: [] }); assert.equal(await old.page.locator('#qaiPower').count(), 0, '旧版 QA Learn 没有开关');
    },
    async '选文章出题：说清调用几次；没收到回音再点，用同一个编号'() {
      const s = { d: base({ daily: 4 }), arts: Array.from({ length: 53 }, (_, i) => ({ id: i + 1, day: i < 2 ? '2027-01-05' : '2027-01-04', topic_id: 1, title: '文章' + (i + 1) + EVIL, questions: i ? 0 : 2, read_count: 3 })) }, { page, writes, text, clean } = await open(s);
      await page.click('[data-new]'); await page.waitForSelector('.qai-new'); let t = await text(); for (const x of ['1月5日', '3 / 6 人读完，出过 2 道题', '先选文章']) assert.ok(t.includes(x), x); await clean(); assert.equal(await page.inputValue('#qaiTitle'), '1月5日测验'); assert.ok(await page.isDisabled('#qaiGo'));
      await page.click('[data-more]'); await page.waitForSelector('#qaiA53'); await page.check('#qaiA1'); await page.check('#qaiA53'); assert.ok((await text()).includes('2 篇，最多 6 道题。调用 AI 2 次，今天只剩 1 次，其余的明天继续'));
      for (const k of ['single_choice', 'multiple_choice']) await page.uncheck('#qaiK' + k); assert.ok(await page.isDisabled('#qaiGo'), '至少一种题型'); await page.check('#qaiKfill_blank'); await page.selectOption('#qaiPer', '2'); await page.fill('#qaiTitle', '第一周');
      s.write = () => ({ http: 502, detail: '没有收到回音' }); await page.click('#qaiGo'); await page.waitForFunction(() => window.said.length === 1); assert.equal(await page.inputValue('#qaiTitle'), '第一周', '填的内容还在');
      s.write = null; s.x = { ...set('x', { waiting: 2, questions: 0 }), parts: [part(1, { status: 'waiting' }), part(2, { status: 'sent' })] }; await page.click('#qaiGo'); await page.waitForSelector('.qai-part');
      assert.equal(writes.length, 2); assert.deepEqual(writes[0], writes[1]); assert.deepEqual({ ...writes[1][2], set_id: 0 }, { set_id: 0, title: '第一周', issues: [1, 53], per_article: 2, kinds: ['fill_blank'] }); assert.match(writes[1][2].set_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      t = await text(); assert.ok(t.includes('排队中') && t.includes('正在出题')); assert.equal(await page.locator('#qaiUse').count(), 0);
    },
    async '书的章节：写明主题和第几节，一次选中整章，不超过 20 篇'() {
      const part = (id, chapter) => ({ id, day: '2027-01-05', topic_id: 7, title: '节' + id, questions: 0, read_count: 1, book: { no: id, total: 60, theme: '入门' + EVIL, title: '某书', chapter: chapter + EVIL } });
      const s = { d: base(), arts: [...[1, 2, 3].map((i) => part(i, '第1章')), ...Array.from({ length: 21 }, (_, i) => part(i + 4, '第2章')), { id: 40, day: '2027-01-04', topic_id: 1, title: '普通文章', questions: 0, read_count: 1 }] }, { page, text, clean } = await open(s, 390);
      await page.click('[data-new]'); await page.waitForSelector('.chs'); assert.equal(await page.locator('[data-chapter]').count(), 2); assert.ok((await text()).includes('第 3 节，1 / 6 人读完')); await clean();
      await page.click('[data-chapter="0"]'); assert.ok((await text()).includes('3 篇，最多 9 道题')); assert.ok(await page.isChecked('#qaiA2')); assert.equal(await page.getAttribute('[data-chapter="0"]', 'aria-pressed'), 'true');
      await page.click('[data-chapter="1"]'); assert.ok((await page.evaluate(() => window.said.at(-1)[0])).includes('最多选 20 篇')); assert.ok(!(await page.isChecked('#qaiA4'))); await page.click('[data-chapter="0"]'); assert.ok((await text()).includes('先选文章'));
    },
    async '逐题挑选后导入草稿；重试说明会再花钱；导入后不能再动'() {
      const s = { d: base({ items: [set('s1', { failed: 1 })] }), x: { ...set('s1', { failed: 1 }), parts: [part(1, { questions: [q(11), q(12, 'multiple_choice'), q(13, 'fill_blank')], rejected: ['依据不在原文' + EVIL], withdrawn: true }), part(2, { status: 'unknown' })] } }, { page, writes, text, clean } = await open(s, 390);
      await clean(); assert.ok((await text()).includes('6 人里 4 人读完，建议都读完再开始答题')); await page.click('[data-open=s1]'); await page.waitForSelector('.qai-part'); const t = await text(); for (const x of ['3 道，另有 1 道不合格已去掉', '已经撤下', '可能已经计费', '参考答案：边界值', '选用 3 道，每道 10 分']) assert.ok(t.includes(x), x); await clean();
      assert.deepEqual(await page.locator('.qai-part ol').evaluateAll((os) => os.map((o) => [...o.children].map((x) => x.className))), [['', 'yes', '', ''], ['yes', '', 'yes', '']]);
      await page.click('[data-retry]'); await page.waitForFunction(() => window.asked.length === 1); assert.equal(writes.length, 0, '没确认不重试'); assert.ok((await page.evaluate(() => window.asked[0].message)).includes('再调用一次 AI')); await page.evaluate(() => { window.yes = true; }); await page.click('[data-retry]'); await page.waitForFunction(() => window.said.length === 1); assert.deepEqual(writes[0].slice(0, 2), ['POST', '/learning-quiz-ai/s1/retry']);
      await page.fill('#qaiName', '第一周测验'); await page.uncheck('#qaiQ12'); assert.equal(await page.inputValue('#qaiName'), '第一周测验'); assert.ok((await text()).includes('选用 2 道'));
      s.write = () => { s.x = { ...s.x, used_ref: 9, quiz: { id: 9, title: '第一周测验' + EVIL, status: 'draft', creator_id: 3 } }; return { quiz_id: 9 }; }; await page.click('#qaiUse'); await page.waitForSelector('.qai-ok'); assert.deepEqual(writes[1], ['POST', '/learning-quiz-ai/s1/use', { title: '第一周测验', questions: [11, 13] }]);
      await clean(); assert.equal(await page.locator('#qaiUse, [data-use], [data-del], [data-retry]').count(), 0); await page.click('[data-edit]'); assert.deepEqual(await page.evaluate(() => window.edited), [9]);
      s.x.quiz.creator_id = 8; await page.evaluate(() => window.OmniQALearningQuizAiTab.activate()); assert.equal(await page.locator('[data-edit]').count(), 0); assert.ok((await text()).includes('只有导入的人能编辑'));
      s.x = null; await page.evaluate(() => window.OmniQALearningQuizAiTab.activate()); await page.click('[data-back]'); await page.waitForSelector('.qai-list'); await page.click('[data-open=s1]'); await page.waitForFunction(() => window.said.some((x) => x[0].includes('已经删除'))); await page.waitForSelector('.qai-list');
    },
    async '改题、加题：刷新不丢，不合格说明原因，导入时一起提交'() {
      const s = { d: base({ items: [set('s1')] }), x: { ...set('s1'), parts: [part(1, { questions: [q(11), q(12, 'fill_blank')] })] } }, { page, writes, text, clean } = await open(s, 390); await page.click('[data-open=s1]'); await page.waitForSelector('.qai-part');
      await page.click('#qaiE11'); assert.equal(await page.inputValue('#qaiPrompt'), '题干11' + EVIL); assert.ok(await page.isDisabled('#qaiUse'), '改到一半不能导入'); await clean();
      await page.fill('#qaiPrompt', '改后的题'); await page.click('[data-cut="3"]'); await page.fill('#qaiO0', '乙'); await page.click('#qaiSave'); assert.ok((await text()).includes('有两个选项一样')); await page.fill('#qaiO0', '甲二'); await page.check('#qaiOk0'); await page.click('#qaiSave');
      let t = await text(); for (const x of ['已修改', '改后的题', '按 AI 的原题写的']) assert.ok(t.includes(x), x);
      await page.click('#qaiAdd'); await page.check('#qaiFmultiple_choice'); await page.fill('#qaiPrompt', '自己的题' + EVIL); for (const [i, v] of ['一', '二', '三'].entries()) await page.fill('#qaiO' + i, v); await page.check('#qaiOk0'); await page.click('#qaiSave'); assert.ok((await text()).includes('至少要有两个正确答案')); await page.check('#qaiOk2'); await page.click('#qaiSave'); t = await text(); assert.ok(t.includes('自己加的题 1 道') && t.includes('选用 3 道')); await clean();
      await page.uncheck('#qaiQ12'); await page.reload(); await page.waitForFunction(() => window.ready); await page.evaluate(() => window.OmniQALearningQuizAiTab.activate()); await page.click('[data-open=s1]'); await page.waitForSelector('.qai-part'); t = await text(); assert.ok(t.includes('改后的题') && t.includes('自己的题') && t.includes('选用 2 道'), '刷新后还在');
      await page.click('#qaiE11'); await page.fill('#qaiPrompt', '不要了'); await page.click('[data-cancel]'); assert.ok((await text()).includes('改后的题'));
      await page.click('#qaiUse'); await page.waitForFunction(() => window.said.some((x) => x[0].includes('已导入'))); assert.deepEqual(writes[0][2].questions, [{ id: 11, kind: 'single_choice', prompt: '改后的题', options: ['甲二', '乙', '丙'], answers: ['甲二'] }, { kind: 'multiple_choice', prompt: '自己的题' + EVIL, options: ['一', '二', '三'], answers: ['一', '三'] }]);
      s.x = { ...s.x, quiz: { id: 9, title: '小测', status: 'draft', creator_id: 1 } }; await page.click('[data-back]'); await page.click('[data-open=s1]'); await page.waitForSelector('.qai-ok'); t = await text(); assert.ok(t.includes('自己的题') && t.includes('改后的题')); assert.equal(await page.locator('[data-change], [data-undo], [data-remove], [data-add]').count(), 0, '导入后不能在这里改');
      s.x = { ...s.x, quiz: null }; await page.click('[data-back]'); await page.click('[data-open=s1]'); await page.waitForSelector('#qaiUse');
      await page.click('[data-undo="11"]'); assert.ok(!(await text()).includes('改后的题')); await page.evaluate(() => { window.yes = true; }); await page.click('[data-remove=n1]'); await page.waitForFunction(() => !document.querySelector('[data-remove]')); await page.click('[data-del]'); await page.waitForSelector('.qai-list'); assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('quiz-edit')).length), 0);
    },
  };
  const only = process.argv[2]; let bad = 0;
  await Promise.all(Object.entries(tests).filter(([n]) => !only || n.includes(only)).map(async ([n, f]) => { try { await f(); console.log('ok', n); } catch (e) { bad++; console.error('FAIL', n, e.message.slice(0, 700)); } }));
  if (errors.length) { bad++; console.error('page errors', errors); }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
