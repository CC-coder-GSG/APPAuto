// Run: node tests/learning_steer.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ORIGIN = 'http://app.test';
const EVIL = '<img src=x onerror="window.pwned=1">';
const page0 = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/static/css/weave.css"><link rel="stylesheet" href="/static/css/daily-articles.css"><link rel="stylesheet" href="/static/css/learning-steer.css">
<style>.hidden,[hidden]{display:none!important}</style><section id="tab-learning" class="card"><div id="learningSteerRoot"></div></section>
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
      const r = m !== 'GET' ? state.write?.(m, url, body) || { status: 'ok', dropped: 0 } : url.pathname.endsWith('/candidates') ? (state.found || (() => ({ total: 2, items: [art(5), art(6)] })))(url) : /articles\/\d+$/.test(url.pathname) ? state.read(Number(url.pathname.split('/').at(-1))) : state.d;
      return route.fulfill({ status: r.http || 200, contentType: 'application/json', body: JSON.stringify(r) });
    });
    await page.goto(ORIGIN); await page.waitForFunction(() => window.ready); await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.waitForSelector('#strList li, .dly-none');
    return { page, calls, writes: () => calls.filter((c) => c[0] !== 'GET') };
  }
  const clean = async (page) => { assert.equal(await page.evaluate(() => window.pwned), undefined); assert.equal(await page.locator('a[href^="javascript"], #learningSteerRoot img, #strReader img').count(), 0); };
  const tests = {
    async '每天几篇：按天分组估算时间，改篇数带上原值，失败恢复原样'() {
      const q = (n, minutes, over = {}) => ({ ...data().queue[1], id: 30 + n, article_id: 30 + n, title: 'Q' + n, minutes, ...over }), full = () => ({ ...data(), version: '', auto: { score: null, marks: 0, set_by: null, pending: [], unseen: 0 }, days: [{ day: '2027-01-04', room: 1 }, { day: '2027-01-05', room: 2 }], per_day: 2, queue: [q(1, 4), q(2, 5), q(3, 30, { stage: 'ready', auto: true }), q(4, 2)] });
      const s = { d: full() }, { page, writes } = await open(s), days = async () => (await page.locator('.str-queue .day').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')); 
      assert.deepEqual(await days(), ['1月4日 周一 1 篇，约 4 分钟 内容偏少', '1月5日 周二 2 篇，约 35 分钟', '第 3 天 1 篇，约 2 分钟']); assert.ok((await page.locator('.str-queue').innerText()).includes('自动通过'));
      await page.selectOption('#strPace', '3'); await page.waitForFunction(() => window.said.length && !document.querySelector('[aria-busy]')); assert.deepEqual(writes()[0], ['PUT', '/learning-steer/pace', { per_day: 3, base: 2 }]); assert.ok((await page.evaluate(() => said[0][0])).includes('多备'));
      s.write = () => ({ http: 409, detail: '刚刚有别人改过' }); await page.selectOption('#strPace', '5'); await page.waitForFunction(() => window.said.at(-1)[1] === 'error' && !document.querySelector('[aria-busy]')); assert.equal(await page.inputValue('#strPace'), '2');
      const old = await open({ d: data() }); assert.equal(await old.page.locator('#strPace, .str-auto, .day').count(), 0, 'QA Learn 没升级时不显示做不了的操作');
    },
    async '自动通过：先预览再保存，被别人改过时不覆盖，抽查入口'() {
      const pend = [{ title: '好' + EVIL, score: 89, marks: 0, why: null }, { title: '中', score: 87, marks: 2, why: null }, { title: '课', score: 80, marks: 0, why: 'lesson' }], full = (over) => ({ ...data(), version: '', days: [], auto: { score: null, marks: 0, set_by: null, pending: pend, unseen: 0, ...over } });
      const s = { d: full() }, { page, writes } = await open(s), t = () => page.locator('#strAutoForm').innerText(); assert.ok((await page.locator('.str-auto').innerText()).includes('未开启')); await page.click('#strAuto'); assert.ok(await page.isDisabled('#strScore')); assert.ok(!(await t()).includes('会直接通过'));
      await page.check('#strAutoOn', { force: true }); assert.ok((await t()).includes('有 1 篇会直接通过')); assert.ok((await t()).includes('另有 1 篇始终要你复核')); await page.selectOption('#strMarks', '2'); assert.ok((await t()).includes('有 2 篇会直接通过')); await page.selectOption('#strScore', '95'); assert.ok((await t()).includes('没有一篇达到')); await page.selectOption('#strScore', '85'); await clean(page);
      // 填写期间别人改过：提示并禁止保存，载入后才能继续
      s.d = { ...full({ score: 90, set_by: 'z' }), version: '99' }; await page.click('#strList [data-pin="5"]'); await page.waitForFunction(() => window.said.length === 1 && !document.querySelector('[aria-busy]')); assert.ok(await page.isDisabled('#strAutoForm [type=submit]')); assert.equal(await page.inputValue('#strScore'), '85'); await page.click('[data-auto-reload]'); assert.equal(await page.inputValue('#strScore'), '90');
      await page.selectOption('#strMarks', '1'); await page.click('#strAutoForm [type=submit]'); await page.waitForFunction(() => window.said.length === 2 && !document.querySelector('[aria-busy]')); assert.deepEqual(writes().at(-1), ['PUT', '/learning-steer/auto', { score: 90, marks: 1, version: '99' }]); assert.equal(await page.locator('#strAutoForm').count(), 0);
      s.write = () => ({ http: 502, detail: 'x' }); await page.click('#strAuto'); await page.uncheck('#strAutoOn', { force: true }); await page.click('#strAutoForm [type=submit]'); await page.waitForFunction(() => window.said.length === 3 && !document.querySelector('[aria-busy]')); assert.deepEqual([writes().at(-1)[2].score, await page.isChecked('#strAutoOn')], [null, false], '保存失败时填的内容还在');
      s.d = full({ score: 90, unseen: 3 }); await page.click('#strAuto'); await page.evaluate(() => { window.went = []; window.OmniQAContentReviewTab = { focus: (...a) => went.push(a) }; window.OmniQALearningHub = { show: (v) => went.push(v) }; }); await page.click('#strList [data-pin="5"]'); await page.waitForSelector('[data-unseen]'); await page.waitForFunction(() => !document.querySelector('[aria-busy]')); await page.click('[data-unseen]'); assert.deepEqual(await page.evaluate(() => went), [[0, 'auto'], 'review']);
    },
    async '排期、推荐、板块状况'() {
      const { page } = await open({ d: data() }), t = await page.locator('#learningSteerRoot').innerText();
      for (const x of ['工作日 09:00', '每天 1 篇', '甲', '待复核', '系统自动选', '难度不限，方向不限', '接下来适合', '1 篇等你复核', '还有 1 篇在排队', '推荐']) assert.ok(t.includes(x), x);
      assert.ok(await page.locator('[data-up="0"]').isDisabled() && await page.locator('[data-down="1"]').isDisabled()); await clean(page);
      await page.click('[data-topic="4"]'); await page.waitForSelector('.str-nothing'); assert.equal(await page.locator('#strList').count(), 0);
      for (const [d, x] of [[{ configured: true, supported: false }, '还没有升级'], [{ http: 502, detail: '暂时连不上' }, '暂时连不上']]) { const o = await open({ d }); assert.ok((await o.page.locator('#learningSteerRoot').innerText()).includes(x)); }
    },
    async '指定、排序、移出：重复点击只发一次，失败时说明原因'() {
      const s = { d: data(), delay: 150 }, { page, writes } = await open(s);
      await page.evaluate(() => { const b = document.querySelector('[data-pin="5"]'); b.click(); b.click(); }); await page.waitForFunction(() => window.said.length === 1 && !document.querySelector('[aria-busy]'));
      assert.deepEqual(writes(), [['POST', '/learning-steer/queue', { article_id: 5 }]]);
      await page.click('[data-down="0"]'); await page.waitForFunction(() => window.said.length === 2 && !document.querySelector('[aria-busy]')); assert.deepEqual(writes()[1], ['PUT', '/learning-steer/queue', { ids: [22, 21], base: [21, 22] }]);
      await page.click('[data-drop="22"]'); await page.waitForFunction(() => window.said.length === 3 && !document.querySelector('[aria-busy]')); assert.equal(writes()[2][1], '/learning-steer/queue/22');
      s.slow = 400; const n = writes().length; await page.evaluate(() => document.querySelector('[data-down="0"]').click()); await page.waitForTimeout(250); await page.evaluate(() => document.querySelector('[data-down="0"]').click()); await page.waitForFunction(() => !document.querySelector('[aria-busy]')); assert.equal(writes().length, n + 1, '刷新完成前不能按旧排期再提交'); s.slow = 0; await page.evaluate(() => { window.said.length = 3; });
      s.write = () => ({ http: 409, detail: '排期刚刚有变化' }); await page.click('[data-up="1"]'); await page.waitForFunction(() => window.said.length === 4); assert.deepEqual(await page.evaluate(() => window.said[3]), ['排期刚刚有变化', 'error']);
    },
    async '调整方向：提交完整设置，非法范围不提交，失败保留表单'() {
      const s = { d: data() }, { page, writes } = await open(s);
      await page.click('#strEdit'); await page.selectOption('[name=level_min]', '3'); await page.selectOption('[name=level_max]', '2'); await page.click('.str-form [type=submit]'); assert.equal(writes().length, 0);
      await page.selectOption('[name=level_min]', '1'); await page.check('[value="12"]'); await page.uncheck('[name=allow_code]'); s.write = () => ({ status: 'ok', dropped: 2 }); await page.click('.str-form [type=submit]'); await page.waitForFunction(() => window.said.at(-1)?.[0].includes('撤下 2 篇'));
      assert.deepEqual(writes()[0], ['PUT', '/learning-steer/topics/1', { active: true, allow_code: false, level_min: 1, level_max: 2, directions: [12], version: '17' }]); await page.waitForFunction(() => !document.querySelector('.str-form')); // 先提示，刷新完才收起
      s.write = () => ({ http: 502, detail: 'x' }); await page.click('#strEdit'); await page.selectOption('[name=level_max]', '3'); await page.check('[value="11"]'); await page.uncheck('[name=allow_code]'); await page.click('.str-form [type=submit]'); await page.waitForFunction(() => window.said.at(-1)?.[0] === 'x' && !document.querySelector('[aria-busy]')); assert.deepEqual([await page.inputValue('[name=level_max]'), await page.isChecked('[value="11"]'), await page.isChecked('[name=allow_code]')], ['3', true, false]);
    },
    async '全部文章：筛选、搜索、翻页、更正难度'() {
      const all = Array.from({ length: 23 }, (_, i) => art(100 + i, { fits: i !== 1, removed: i === 1 })), s = { d: data(), found: (u) => { const o = Number(u.searchParams.get('offset') || 0); return { total: 23, items: all.slice(o, o + 20) }; } };
      const { page, calls, writes } = await open(s), last = () => calls.filter((c) => c[1].includes('candidates')).at(-1)[1];
      await page.click('[data-more]'); await page.waitForFunction(() => document.querySelectorAll('#strList li').length === 23); assert.ok(last().includes('offset=20'));
      const t = await page.locator('#strList').innerText(); for (const x of ['你移出过', '不符合当前方向', '共 23 篇']) assert.ok(t.includes(x), x); await clean(page);
      await page.fill('#strQ', '边界'); await page.waitForFunction(() => document.querySelectorAll('#strList li').length === 20); assert.ok(decodeURIComponent(last()).includes('q=边界')); assert.equal(await page.evaluate(() => document.activeElement.id), 'strQ');
      await page.click('[data-level-filter="2"]'); await page.waitForTimeout(100); assert.ok(last().includes('level=2') && last().includes('topic=1')); assert.equal(await page.getAttribute('[data-level-filter="2"]', 'aria-pressed'), 'true'); await page.click('[data-level-filter="2"]'); await page.waitForTimeout(100); assert.ok(!last().includes('level=')); assert.equal(await page.inputValue('#strQ'), '边界'); await page.waitForFunction(() => !document.querySelector('[aria-busy]')); const n = calls.length; await page.evaluate(() => window.OmniQALearningSteerTab.activate()); assert.ok(calls.slice(n).some((c) => c[1].includes('candidates')), '手动刷新时候选也重新取');
    },
    async '先读再选：译文、对照、原文，上一篇下一篇，在面板里推和改难度'() {
      const doc = (id, over = {}) => ({ ...art(id), gate: null, sections: [], body: `# 原文${id}${EVIL}\n\n[x](javascript:window.pwned=1)`, truncated: false, original: false, author: EVIL, issue: null, ...over });
      const zh = [{ en: 'Hello world', zh: '你好' + EVIL }, { en: '`code`', zh: '`code`' }], s = { d: data(), read: (id) => (id === 5 ? doc(5) : doc(6, { gate: 'review', document_id: 77, body: null, sections: zh, issue: { id: 22, status: 'planned', picked_by: null } })) };
      const { page, writes } = await open(s), text = () => page.locator('#strReader').innerText();
      await page.click('#strList [data-read="5"]'); await page.waitForSelector('#strReader .body'); let t = await text(); for (const x of ['原文5', '1 / 2', '讲什么', '先要知道', '边界值', '还没有翻译']) assert.ok(t.includes(x), x); assert.equal(await page.locator('[data-mode]').count(), 0); await clean(page);
      assert.ok(await page.locator('[data-step="-1"]').isDisabled());
      await page.click('#strReader [data-pin="5"]'); await page.waitForFunction(() => window.said.length === 1 && !document.querySelector('[aria-busy]')); assert.deepEqual(writes()[0], ['POST', '/learning-steer/queue', { article_id: 5 }]);
      await page.selectOption('#strReader [data-level="5"]', '3'); await page.waitForFunction(() => window.said.length === 2 && !document.querySelector('[aria-busy]')); assert.deepEqual(writes()[1], ['PUT', '/learning-steer/articles/5/level', { level: 3 }]);
      s.write = () => ({ http: 502, detail: 'x' }); await page.selectOption('#strReader [data-level="5"]', '4'); await page.waitForFunction(() => window.said.length === 3 && !document.querySelector('[aria-busy]')); assert.equal(await page.inputValue('#strReader [data-level="5"]'), '1', '没保存成功要显示真实难度'); s.write = null;
      await page.click('[data-step="1"]'); await page.waitForFunction(() => document.querySelector('#strReader .body')?.innerText.includes('你好')); assert.ok(!(await page.locator('#strReader .body').innerText()).includes('Hello')); await page.click('[data-mode=pair]'); t = await page.locator('#strReader .body').innerText(); assert.ok(t.includes('Hello world') && t.includes('你好')); assert.equal(t.split('code').length, 2, '相同的段落只显示一次');
      await page.click('[data-mode=en]'); assert.ok(!(await page.locator('#strReader .body').innerText()).includes('你好')); await clean(page); assert.ok((await text()).includes('去复核'));
      await page.evaluate(() => { window.went = []; window.OmniQAContentReviewTab = { focus: (id) => went.push(id) }; window.OmniQALearningHub = { show: (v) => went.push(v) }; }); await page.click('#strReader [data-review]'); assert.deepEqual(await page.evaluate(() => went), [77, 'review']); assert.equal(await page.locator('#strReader').count(), 0);
      // 键盘：焦点留在面板内，Esc 关闭并回到原来的标题；关掉后迟到的正文不会再弹出来
      await page.focus('#strList [data-read="5"]'); await page.keyboard.press('Enter'); await page.waitForSelector('#strReader .body'); for (let i = 0; i < 12; i++) await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => document.getElementById('strReader').contains(document.activeElement)));
      await page.keyboard.press('Escape'); assert.equal(await page.locator('#strReader').count(), 0); assert.equal(await page.evaluate(() => document.activeElement.dataset.read), '5');
      s.read = () => ({ http: 503, detail: '还没有升级' }); await page.click('#strList [data-read="5"]'); await page.waitForFunction(() => document.getElementById('strReader').innerText.includes('还没有升级')); await page.click('.box [data-close]');
    },
    async '方向填到一半时推了别的文章，填的内容还在'() {
      const { page } = await open({ d: data() }); await page.click('#strEdit'); await page.selectOption('[name=level_max]', '2'); await page.check('[value="11"]'); await page.click('#strList [data-pin="5"]'); await page.waitForFunction(() => window.said.length && !document.querySelector('[aria-busy]'));
      assert.deepEqual([await page.inputValue('[name=level_max]'), await page.isChecked('[value="11"]')], ['2', true]);
    },
    async '正文加载完马上按 Esc 能关；排入后面板里的名次正确'() {
      const doc = (issue) => ({ ...art(5), gate: null, sections: [], body: '正文', truncated: false, original: false, author: '', issue }), s = { d: data(), read: () => doc(null) }, { page } = await open(s);
      await page.click('#strList [data-read="5"]'); await page.waitForSelector('#strReader .body'); await page.keyboard.press('Escape'); assert.equal(await page.locator('#strReader').count(), 0);
      await page.click('#strList [data-read="5"]'); await page.waitForSelector('#strReader .body'); s.write = () => { s.slow = 200; s.d = data(); s.d.queue.push({ ...s.d.queue[0], id: 30, article_id: 5 }); s.read = () => doc({ id: 30, status: 'planned', picked_by: 'x' }); return { status: 'ok' }; };
      await page.click('#strReader [data-pin="5"]'); await page.waitForFunction(() => window.said.length && !document.querySelector('[aria-busy]')); assert.ok((await page.locator('#strReader footer').innerText()).includes(`已排在第 ${s.d.queue.length} 篇`));
    },
    async '填写期间别人改了方向：不带新版本号覆盖，载入最新后才能保存'() {
      const s = { d: data() }, { page, writes } = await open(s); await page.click('#strEdit'); await page.selectOption('[name=level_max]', '2');
      s.d = data(); s.d.topics[0].version = '99'; s.d.topics[0].level_min = 3; s.write = () => ({ http: 409, detail: '刚刚被别人改过' }); await page.click('.str-form [type=submit]'); await page.waitForFunction(() => window.said.length && !document.querySelector('[aria-busy]')); assert.equal(writes()[0][2].version, '17');
      assert.ok(await page.locator('.str-form [type=submit]').isDisabled()); assert.equal(await page.inputValue('[name=level_max]'), '2'); s.write = null; await page.click('[data-reload]'); assert.equal(await page.inputValue('[name=level_min]'), '3'); await page.click('.str-form [type=submit]'); await page.waitForFunction(() => window.said.length === 2); assert.equal(writes()[1][2].version, '99');
    },
    async '筛到的难度被选空后仍能取消；关闭面板回到打开它的按钮'() {
      const s = { d: data(), read: (id) => ({ ...art(id), gate: null, sections: [], body: '正文', truncated: false, original: false, author: '', issue: null }) }, { page } = await open(s);
      await page.click('#strList .act [data-read="5"]'); await page.waitForSelector('#strReader .body'); await page.click('[data-step="1"]'); await page.waitForSelector('#strReader .body'); await page.keyboard.press('Escape'); assert.ok(await page.evaluate(() => document.activeElement.matches('.act [data-read="5"]')));
      await page.click('[data-level-filter="2"]'); s.d = data(); s.d.topics[0].levels[1].left = 0; await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.click('[data-level-filter="2"]'); assert.equal(await page.getAttribute('[data-level-filter="2"]', 'aria-pressed'), 'false');
    },
    async '窄屏不横向溢出'() { const { page } = await open({ d: data() }, 390); await page.click('#strEdit'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); },
  };
  let bad = 0;
  await Promise.all(Object.entries(tests).map(async ([n, f]) => { try { await f(); console.log('ok', n); } catch (e) { bad++; console.log('FAIL', n, e.message.slice(0, 600)); } }));
  await browser.close(); if (errors.length) { bad++; console.log('page errors', errors); } process.exit(bad ? 1 : 0);
})();
