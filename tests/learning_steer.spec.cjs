// Run: node tests/learning_steer.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE). SHOT=dir DATA=file.json for screenshots with other data.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ORIGIN = 'http://app.test';
const EVIL = '<img src=x onerror="window.pwned=1">';
const page0 = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/static/css/weave.css"><link rel="stylesheet" href="/static/css/daily-articles.css"><link rel="stylesheet" href="/static/css/learning-steer.css">
<style>.hidden,[hidden]{display:none!important}</style><section id="tab-learning-steer" class="card"><div id="learningSteerRoot"></div></section>
<script>window.currentUser={id:3,role:'admin'};window.said=[];window.showMessage=(m,k)=>said.push([m,k])</script><script type="module">import '/static/js/tabs/learning-steer.js';window.ready=1</script>`;
const art = (id, over = {}) => ({ article_id: id, topic_id: 1, title: `Title ${id}` + EVIL, title_zh: `标题${id}` + EVIL, summary: '简介' + EVIL, source: 'S' + EVIL, url: 'javascript:window.pwned=1', minutes: 6, level: 1, level_reason: '"' + EVIL, graded: true, needs_code: false, direction_id: 12, prerequisites: ['边界值' + EVIL], reasons: ['难度正好接上'], fits: true, removed: false, ...over });
const data = () => ({
  configured: true, supported: true, enabled: true, per_day: 1, publish_at: '09:00', grading: { enabled: true, paused: null, graded: 3, waiting: 1 },
  topics: [1, 4].map((id) => ({ id, name: ['', '测试设计', '', '', '移动端'][id], active: true, level_min: 1, level_max: 5, directions: [], allow_code: true, version: '17', steered_by: null, next_level: 1, fit: 2, total: id === 1 ? 2 : 0, levels: [1, 2, 3, 4, 5].map((level) => ({ level, left: level, published: 0 })), options: id === 1 ? [{ id: 11, name: '测试基础', hint: '目的', left: 1 }, { id: 12, name: '用例设计', hint: '方法', left: 2 }] : [], recommended: id === 1 ? [art(5), art(6, { level: 2 })] : [] })),
  queue: [{ id: 21, article_id: 1, topic_id: 1, title: 'A', title_zh: '甲' + EVIL, source: 'S', level: 1, needs_code: true, direction_id: 12, picked_by: 'boss' + EVIL, stage: 'review' }, { id: 22, article_id: 2, topic_id: 1, title: 'B', title_zh: null, source: 'S', level: 2, picked_by: null, stage: 'queued' }],
});
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true }), errors = [];
  async function open(state, width = 1280) {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage(), calls = [];
    page.setDefaultTimeout(8000); page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url()), m = route.request().method();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: page0 });
      if (url.pathname.startsWith('/static/')) return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, 'frontend', url.pathname.slice(8)), 'utf8').replace(/@import[^;]+;/g, '') });
      const body = route.request().postDataJSON(); calls.push([m, url.pathname + url.search, body]);
      if (state.delay && m !== 'GET') await new Promise((f) => setTimeout(f, state.delay));
      if (state.slow && url.pathname === '/learning-steer') await new Promise((f) => setTimeout(f, state.slow));
      const r = m !== 'GET' ? state.write?.(m, url, body) || { status: 'ok', dropped: 0 } : url.pathname.endsWith('/candidates') ? state.found(url) : state.d;
      return route.fulfill({ status: r.http || 200, contentType: 'application/json', body: JSON.stringify(r) });
    });
    await page.goto(ORIGIN); await page.waitForFunction(() => window.ready); await page.evaluate(() => window.OmniQALearningSteerTab.activate());
    return { page, calls, writes: () => calls.filter((c) => c[0] !== 'GET') };
  }
  const clean = async (page) => { assert.equal(await page.evaluate(() => window.pwned), undefined); assert.equal(await page.locator('a[href^="javascript"], #learningSteerRoot img').count(), 0); };
  const tests = {
    async '排期、推荐、板块状况'() {
      const { page } = await open({ d: data() }), t = await page.locator('#learningSteerRoot').innerText();
      for (const x of ['每个工作日 09:00 推送 1 篇', '甲', '待复核', '系统选的', '难度不限，方向不限', '接下来适合入门', '还没有通过评估的文章', '还有 1 篇在排队']) assert.ok(t.includes(x), x);
      assert.ok(await page.locator('[data-up="0"]').isDisabled() && await page.locator('[data-down="1"]').isDisabled()); await clean(page);
      for (const [d, x] of [[{ configured: true, supported: false }, '还没有升级'], [{ http: 502, detail: '暂时连不上' }, '暂时连不上']]) { const o = await open({ d }); assert.ok((await o.page.locator('#learningSteerRoot').innerText()).includes(x)); }
    },
    async '指定、排序、移出：重复点击只发一次，失败时说明原因'() {
      const s = { d: data(), delay: 150 }, { page, writes } = await open(s);
      await page.evaluate(() => { const b = document.querySelector('[data-pin="5"]'); b.click(); b.click(); }); await page.waitForFunction(() => window.said.length === 1);
      assert.deepEqual(writes(), [['POST', '/learning-steer/queue', { article_id: 5 }]]);
      await page.click('[data-down="0"]'); await page.waitForFunction(() => window.said.length === 2); assert.deepEqual(writes()[1], ['PUT', '/learning-steer/queue', { ids: [22, 21], base: [21, 22] }]);
      await page.click('[data-drop="22"]'); await page.waitForFunction(() => window.said.length === 3); assert.equal(writes()[2][1], '/learning-steer/queue/22');
      s.slow = 400; const n = writes().length; await page.evaluate(() => document.querySelector('[data-down="0"]').click()); await page.waitForTimeout(250); await page.evaluate(() => document.querySelector('[data-down="0"]').click()); await page.waitForFunction(() => !document.querySelector('[aria-busy]')); assert.equal(writes().length, n + 1, '刷新完成前不能按旧排期再提交'); s.slow = 0; await page.evaluate(() => { window.said.length = 3; });
      s.write = () => ({ http: 409, detail: '排期刚刚有变化' }); await page.click('[data-up="1"]'); await page.waitForFunction(() => window.said.length === 4); assert.deepEqual(await page.evaluate(() => window.said[3]), ['排期刚刚有变化', 'error']);
    },
    async '调整方向：提交完整设置，非法范围不提交，失败保留表单'() {
      const s = { d: data() }, { page, writes } = await open(s);
      await page.click('#strEdit1'); await page.selectOption('[name=level_min]', '3'); await page.selectOption('[name=level_max]', '2'); await page.click('.str-form button'); assert.equal(writes().length, 0);
      await page.selectOption('[name=level_min]', '1'); await page.check('[value="12"]'); await page.uncheck('[name=allow_code]'); s.write = () => ({ status: 'ok', dropped: 2 }); await page.click('.str-form button'); await page.waitForFunction(() => window.said.at(-1)?.[0].includes('撤下 2 篇'));
      assert.deepEqual(writes()[0], ['PUT', '/learning-steer/topics/1', { active: true, allow_code: false, level_min: 1, level_max: 2, directions: [12], version: '17' }]); assert.equal(await page.locator('.str-form').count(), 0);
      s.write = () => ({ http: 502, detail: 'x' }); await page.click('#strEdit1'); await page.selectOption('[name=level_max]', '3'); await page.check('[value="11"]'); await page.uncheck('[name=allow_code]'); await page.click('.str-form button'); await page.waitForFunction(() => window.said.at(-1)?.[0] === 'x' && !document.querySelector('[aria-busy]')); assert.deepEqual([await page.inputValue('[name=level_max]'), await page.isChecked('[value="11"]'), await page.isChecked('[name=allow_code]')], ['3', true, false]);
    },
    async '全部文章：筛选、搜索、翻页、更正难度'() {
      const all = Array.from({ length: 23 }, (_, i) => art(100 + i, { fits: i !== 1, removed: i === 1 })), s = { d: data(), found: (u) => { const o = Number(u.searchParams.get('offset') || 0); return { total: 23, items: all.slice(o, o + 20) }; } };
      const { page, calls, writes } = await open(s), last = () => calls.filter((c) => c[1].includes('candidates')).at(-1)[1];
      await page.click('[data-find="1"]'); await page.waitForSelector('#strList li'); await page.click('[data-more]'); await page.waitForFunction(() => document.querySelectorAll('#strList li').length === 23); assert.ok(last().includes('offset=20'));
      const t = await page.locator('#strList').innerText(); for (const x of ['你移出过', '不符合当前方向', '最好先知道']) assert.ok(t.includes(x), x); await clean(page);
      await page.fill('#strQ', '边界'); await page.waitForFunction(() => document.querySelectorAll('#strList li').length === 20); assert.ok(decodeURIComponent(last()).includes('q=边界')); assert.equal(await page.evaluate(() => document.activeElement.id), 'strQ');
      await page.selectOption('[data-f=level]', '2'); await page.waitForTimeout(100); assert.ok(last().includes('level=2') && last().includes('topic=1'));
      await page.selectOption('[data-level="100"]', '3'); await page.waitForFunction(() => window.said.length); assert.deepEqual(writes()[0], ['PUT', '/learning-steer/articles/100/level', { level: 3 }]); assert.equal(await page.inputValue('#strQ'), '边界'); await page.waitForFunction(() => !document.querySelector('[aria-busy]')); const n = calls.length; await page.evaluate(() => window.OmniQALearningSteerTab.activate()); assert.ok(calls.slice(n).some((c) => c[1].includes('candidates')), '手动刷新时候选也重新取');
    },
    async '窄屏不横向溢出'() { const { page } = await open({ d: data() }, 390); await page.click('#strEdit1'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); },
  };
  let bad = 0;
  if (process.env.SHOT) {
    const real = JSON.parse(fs.readFileSync(process.env.DATA, 'utf8'));
    const s = { d: { configured: true, supported: true, ...real.get }, found: () => real.found };
    for (const w of [1280, 390]) { const { page } = await open(s, w); await page.click('#strEdit1'); await page.screenshot({ path: path.join(process.env.SHOT, `steer-${w}.png`), fullPage: true }); }
    const { page } = await open(s); await page.click('[data-find="1"]'); await page.waitForSelector('#strList li'); await page.locator('#strFind').screenshot({ path: path.join(process.env.SHOT, 'steer-find.png') });
  } else for (const [n, f] of Object.entries(tests)) { try { await f(); console.log('ok', n); } catch (e) { bad++; console.log('FAIL', n, e.message.slice(0, 600)); } }
  await browser.close(); if (errors.length) { bad++; console.log('page errors', errors); } process.exit(bad ? 1 : 0);
})();
