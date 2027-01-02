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
/** 升级后的 QA Learn：2027-01-01（周五，元旦）起五周，周一、周二推送。 */
const plan = () => {
  const base = data(), T = { ...base.topics[0], recommended: [] }, week = { 1: { 1: 1, 4: 1 }, 2: { 1: 2 } }, q = (id, topic_id, day, minutes) => ({ ...base.queue[1], id, article_id: id, topic_id, day, minutes, title: 'Q' + id });
  const calendar = Array.from({ length: 35 }, (_, i) => { const t = new Date(Date.UTC(2027, 0, 1 + i)), rest = i < 3, work = i === 30; return { day: t.toISOString().slice(0, 10), slots: rest ? {} : week[t.getUTCDay()] || {}, own: false, version: '', set_by: null, name: rest ? '元旦' : work ? '春节调休上班' : null, work, done: {} }; });
  return { ...base, version: '', days: [], per_day: 2, auto: { score: null, marks: 0, set_by: null, pending: [], unseen: 0 }, week, week_version: '17', week_set_by: null, calendar, topics: [base.topics[0], { ...T, id: 3, name: '接口' + EVIL, total: 0, fit: 0 }, { ...T, id: 4, name: '移动端' }, { ...T, id: 5, name: '测量与 RTK' }], queue: [q(31, 1, '2027-01-04', 4), q(32, 1, '2027-01-05', 5), q(33, 4, '2027-01-04', 5), q(34, 5, null, 3)] };
};
/** 一本书连载到哪。 */
const series = (c, over = {}) => ({ key: c.repeat(32), title: '书' + c + EVIL, author: '甲' + EVIL, theme: '主题' + c + EVIL, language: 'zh', translate: false, state: 'active', total: 10, published: 2, review: 0, left: 8, now: false, next: '第三节' + EVIL, next_day: null, ends: null, ...over });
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
      const r = m !== 'GET' ? state.write?.(m, url, body) || { status: 'ok', dropped: 0 } : url.pathname.endsWith('/similar') && state.similar ? state.similar(url) : url.pathname.endsWith('/candidates') ? (state.found || (() => ({ total: 2, items: [art(5), art(6)] })))(url) : /articles\/\d+$/.test(url.pathname) ? state.read(Number(url.pathname.split('/').at(-1))) : state.d;
      return route.fulfill({ status: r.http || 200, contentType: 'application/json', body: JSON.stringify(r) });
    });
    await page.goto(ORIGIN); await page.waitForFunction(() => window.ready); await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.waitForSelector('#strList li, .dly-none');
    return { page, calls, writes: () => calls.filter((c) => c[0] !== 'GET') };
  }
  const clean = async (page) => { assert.equal(await page.evaluate(() => window.pwned), undefined); assert.equal(await page.locator('a[href^="javascript"], #learningSteerRoot img, #strReader img').count(), 0); };
  const side = (id, over = {}) => ({ article_id: id, title: 'T' + id + EVIL, title_zh: '标题' + id + EVIL, summary: '简介' + EVIL, source: 'S' + EVIL, url: 'javascript:window.pwned=1', published_at: '2026-01-02T00:00:00Z', topic_id: 1, level: 1, minutes: 6, issue: null, ...over });
  const pair = (a, b, over = {}) => ({ similarity: 90, decision: null, keep: null, decided_by: null, decided_at: null, version: '', a: side(a), b: side(b), ...over });
  const rule = (over = {}) => ({ enabled: true, threshold: 88, paused: null, pending: 2, stuck: 0, indexed: 670, articles: 670, ...over });
  const tests = {
    async '各板块分开准备：缺稿写清卡在哪，评估篇数合计不超总数，跳过的能补推'() {
      const d = plan(); Object.assign(d, { eval_cap: 30, eval_reserve: 10, gaps: [{ topic_id: 1, day: '2027-01-04', want: 1, ready: 1, reviewing: 0, working: 0, held: 0 }, { topic_id: 4, day: '2027-01-04', want: 2, ready: 0, reviewing: 1, working: 1, held: 0 }, { topic_id: 5, day: '2027-01-05', want: 1, ready: 0, reviewing: 0, working: 0, held: 0 }] });
      d.topics.forEach((t, i) => { t.evaluation = { daily: 5, used: i, waiting: 8 }; }); d.calendar[3].closed = { 4: { want: 1, sent: 0 } }; d.calendar[3].done = { 1: 1 };
      const s = { d }, { page, writes } = await open(s), gaps = (await page.innerText('.str-gaps')).replace(/\s+/g, ' ');
      for (const x of ['1月4日', '已备好', '没有文章', '1 篇等你复核，1 篇在翻译或检查', '去复核', '还没有选出文章', '去选文章']) assert.ok(gaps.includes(x), x + gaps); await clean(page);
      await page.click('[data-goto="5"]'); await page.waitForFunction(() => document.querySelector('.str-head').innerText.includes('测量与 RTK')); assert.ok((await page.innerText('.str-head')).includes('今天评估 3 / 5 篇，还有 8 篇没评估过'));
      await page.click('[data-edit]'); assert.equal(await page.getAttribute('#strEval', 'max'), '15', '其余三个板块各 5 篇'); await page.fill('#strEval', '9'); await page.click('.str-form [type=submit]'); await page.waitForFunction(() => window.said.length === 1); assert.equal(writes()[0][2].eval_daily, 9);
      await page.click('[data-day="2027-01-04"]'); assert.ok((await page.innerText('.str-day')).includes('已跳过：移动端 1 篇')); await page.click('[data-day-again]'); await page.waitForFunction(() => window.said.length === 2);
      assert.deepEqual(writes()[1].slice(0, 2), ['PUT', '/learning-steer/days/2027-01-04']); assert.deepEqual(writes()[1][2], { slots: { 1: 1, 4: 1 }, version: '' }); assert.ok((await page.evaluate(() => window.said[1][0])).includes('补推'));
      delete d.eval_cap; d.topics.forEach((t) => { delete t.evaluation; }); delete d.gaps; await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.waitForSelector('.str-gaps', { state: 'detached' }); await page.click('[data-edit]'); assert.equal(await page.locator('#strEval').count(), 0, '旧版 QA Learn 不显示'); await page.fill('body', '').catch(() => {}); await page.click('.str-form [type=submit]'); await page.waitForFunction(() => window.said.length === 3); assert.ok(!('eval_daily' in writes()[2][2]));
    },
    async '推送过的文章：撤下要写原因，能恢复，修改去复核页，窄屏不溢出'() {
      const row = (id, over = {}) => ({ id, day: '2027-01-04', topic_id: 1, article_id: 100 + id, document_id: 200 + id, title: '推过' + id + EVIL, source: 'S' + EVIL, original: false, reviewed: true, withdrawn: false, can_restore: false, withdrawn_at: null, withdrawn_by: null, reason: null, revision: null, ...over });
      const items = [row(1), row(2, { withdrawn: true, can_restore: true, withdrawn_by: '王敏' + EVIL, reason: '数字不对' + EVIL }), row(3, { revision: { document_id: 300, stage: 'review' }, reviewed: false }), ...Array.from({ length: 22 }, (_, i) => row(i + 4))];
      const s = { d: plan(), found: null }, { page, calls, writes } = await open(s, 390); assert.ok(await page.isHidden('#strSentBox'), '旧版不显示');
      await page.unroute(`${ORIGIN}/**`).catch(() => {}); const log = [];
      await page.route(`${ORIGIN}/learning-steer**`, (r) => { const u = new URL(r.request().url()), m = r.request().method(), o = Number(u.searchParams.get('offset') || 0); if (m !== 'GET') { log.push([m, u.pathname, r.request().postDataJSON()]); const x = items[0]; if (u.pathname.endsWith('withdraw')) Object.assign(x, { withdrawn: true, can_restore: true, withdrawn_by: '王敏', reason: r.request().postDataJSON().reason }); else Object.assign(x, { withdrawn: false, can_restore: false }); } return r.fulfill({ contentType: 'application/json', body: JSON.stringify(m !== 'GET' ? { status: 'ok' } : u.pathname.endsWith('/published') ? { status: 'ok', total: items.length, items: items.slice(o, o + 20) } : u.pathname === '/learning-steer' ? s.d : { total: 0, items: [] }) }); });
      await page.route(`${ORIGIN}/learning-steer/**`, (r) => r.fallback());
      await page.evaluate(() => { window.OmniQADialog = { prompt: async (o) => { window.asked = o; return window.answer; } }; window.went = []; window.OmniQALearningHub = { review: (...a) => window.went.push(a) }; return window.OmniQALearningSteerTab.activate(); });
      await page.waitForSelector('.str-sent li'); const t = (await page.innerText('#strSent')).replace(/\s+/g, ' '); for (const x of ['1月4日', '已撤下', '王敏', '数字不对', '有修改稿', '复核修改稿', '没有人工复核', '恢复']) assert.ok(t.includes(x), x); await clean(page);
      assert.equal(await page.locator('.str-sent li').count(), 6); for (const n of [25]) { await page.click('[data-more-sent]'); await page.waitForFunction((k) => document.querySelectorAll('.str-sent li').length === k, n); }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '窄屏不横向溢出');
      await page.evaluate(() => { window.answer = null; }); await page.click('[data-withdraw="1"]'); await page.evaluate(() => { window.answer = '错'; }); await page.click('[data-withdraw="1"]'); await page.waitForFunction(() => window.said.length === 1); assert.equal(log.length, 0, '取消或原因太短不提交');
      await page.evaluate(() => { window.answer = ' 译文意思不对 '; }); await page.click('[data-withdraw="1"]'); await page.waitForSelector('[data-restore="1"]'); assert.deepEqual(log[0], ['POST', '/learning-steer/published/1/withdraw', { reason: '译文意思不对' }]);
      await page.click('[data-restore="1"]'); await page.waitForSelector('[data-withdraw="1"]'); assert.equal(log[1][1], '/learning-steer/published/1/restore');
    },
    async '疑似重复：两篇并排，留一篇或都留，推送过的不能去掉，不覆盖别人的判断'() {
      const lists = { pending: [pair(1, 2, { similarity: 94.1 }), pair(3, 4, { a: side(3, { issue: 'published' }), b: side(4, { title_zh: null, summary: null, excerpt: 'Start' + EVIL, issue: 'planned' }) })], below: [], decided: [] };
      const s = { d: { ...plan(), similar: rule() }, similar: (u) => ({ status: 'ok', total: lists[u.searchParams.get('view')].length, items: lists[u.searchParams.get('view')], bands: [] }) }, { page, writes } = await open(s), box = async () => (await page.locator('#strSimilar').innerText()).replace(/\s+/g, ' ');
      await page.waitForSelector('.str-pair'); const t = await box(); for (const x of ['相似度 88% 以上的要你判断', '待判断 2', '相似度 94.1%', '相似度 90.0%', '已排期', '推送过', 'Start', '另一篇已经推送过，不能去掉']) assert.ok(t.includes(x), x); await clean(page);
      assert.deepEqual(await page.locator('.str-pair').nth(1).locator('[data-keep]').evaluateAll((xs) => xs.map((x) => x.disabled)), [false, true], '推送过的那篇不能被去掉');
      s.read = (id) => ({ ...art(id), gate: null, sections: [], body: '正文', truncated: false, original: false, author: '', issue: null }); await page.click('.str-pair .str-title >> nth=1'); await page.waitForSelector('#strReader h3'); assert.ok((await page.innerText('#strReader')).includes('2 / 2'), '在这两篇之间切换'); await page.keyboard.press('Escape'); await page.waitForSelector('#strReader h3', { state: 'detached' });
      const done = (n) => page.waitForFunction((k) => window.said.length === k && !document.querySelector('[aria-busy]'), n);
      s.write = () => ({ http: 409, detail: '刚刚有别人改过' }); await page.click('[data-keep="2"]'); await done(1); assert.deepEqual(writes()[0], ['POST', '/learning-steer/similar/decide', { a: 1, b: 2, decision: 'duplicate', keep: 2, version: '' }]); assert.equal(await page.locator('.str-pair').count(), 2, '没成功就还在');
      s.write = () => { const [p] = lists.pending.splice(0, 1); lists.decided.push({ ...p, decision: 'duplicate', keep: 2, decided_by: '王敏' + EVIL, version: '7' }); s.d.similar.pending = 1; return { status: 'ok' }; };
      await page.click('[data-keep="2"]'); await done(2); await page.waitForFunction(() => document.querySelectorAll('.str-pair').length === 1); assert.ok((await box()).includes('待判断 1')); assert.ok((await page.evaluate(() => window.said[1][0])).includes('标题2'));
      await page.click('[data-view=decided]'); await page.waitForSelector('.str-pair .gone'); const g = await box(); for (const x of ['判为重复', '王敏', '保留', '已去掉', '改留这篇']) assert.ok(g.includes(x), x); await clean(page);
      assert.equal(await page.locator('.gone [data-read]').count(), 0, '去掉的不能再打开正文'); s.write = null; await page.click('[data-both]'); await done(3); assert.deepEqual(writes()[2][2], { a: 1, b: 2, decision: 'different', keep: null, version: '7' });
      await page.click('[data-view=below]'); await page.waitForFunction(() => document.getElementById('strPairs').innerText.includes('没有低于门槛的'));
      s.d.similar = rule({ paused: '余额不足或没有权限' + EVIL, stuck: 3 }); await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.waitForSelector('[data-sim-retry]'); assert.ok((await box()).includes('计算已暂停：余额不足')); await clean(page); await page.click('[data-sim-retry]'); await done(4); assert.equal(writes()[3][1], '/learning-steer/similar/retry');
    },
    async '疑似重复的门槛：先看会有几组，别人改过不覆盖；清单分段展开；旧版不显示'() {
      const all = Array.from({ length: 23 }, (_, i) => pair(100 + i * 2, 101 + i * 2)), s = { d: { ...plan(), similar: rule({ threshold: null, pending: 0, indexed: 300 }) }, similar: (u) => { const o = Number(u.searchParams.get('offset') || 0); return { status: 'ok', total: 23, items: all.slice(o, o + 20), bands: [{ from: 85, count: 16 }, { from: 88, count: 4 }, { from: 98, count: 0 }] }; } }, { page, calls, writes } = await open(s);
      await page.waitForSelector('.str-pair'); const n = () => page.locator('.str-pair').count(), text = async () => (await page.locator('#strSimilar').innerText()).replace(/\s+/g, ' ');
      assert.ok((await text()).includes('还没有设门槛') && (await text()).includes('已比对 300 / 670 篇') && (await text()).includes('按相似度排列')); assert.equal(await page.locator('[data-view=below]').count(), 0);
      assert.equal(await n(), 4); await page.click('[data-more-pairs]'); await page.waitForFunction(() => document.querySelectorAll('.str-pair').length === 23); assert.ok(calls.some((c) => c[1].includes('offset=20'))); assert.equal(await page.locator('[data-more-pairs]').count(), 0);
      await page.click('#strRule'); const hint = () => page.innerText('#strRuleForm .str-try'); assert.ok(await page.isDisabled('#strRuleN')); await page.click('#strRuleForm .str-switch'); assert.ok((await hint()).includes('现在有 4 组')); await page.selectOption('#strRuleN', '85'); assert.ok((await hint()).includes('16 组')); await page.selectOption('#strRuleN', '98'); assert.ok((await hint()).includes('没有达到')); await page.selectOption('#strRuleN', '88');
      const done = (k) => page.waitForFunction((x) => window.said.length === x && !document.querySelector('[aria-busy]'), k);
      s.write = () => ({ http: 409, detail: '刚刚有别人改过' }); s.d.similar.threshold = 90; await page.click('#strRuleForm [type=submit]'); await done(1); assert.deepEqual(writes()[0], ['PUT', '/learning-steer/similar/threshold', { threshold: 88, base: null }]); assert.ok((await text()).includes('别人改过门槛')); assert.ok(await page.isDisabled('#strRuleForm [type=submit]'));
      await page.click('[data-rule-reload]'); assert.equal(await page.inputValue('#strRuleN'), '90'); s.write = null; await page.click('#strRuleForm .str-switch'); await page.click('#strRuleForm [type=submit]'); await done(2); assert.deepEqual(writes()[1][2], { threshold: null, base: 90 }); assert.equal(await page.locator('#strRuleForm').count(), 0);
      // 展开后判断一组：剩下的仍能看到；翻页期间清单变短就从头取；留下的那篇在别组去掉后不能再改
      s.d.similar = rule({ pending: 23 }); await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.waitForSelector('[data-view=below]'); await page.click('[data-more-pairs]'); await page.waitForFunction(() => document.querySelectorAll('.str-pair').length === 23); s.similar = ((f) => (u) => ({ ...f(u), total: all.length }))(s.similar);
      s.write = () => { all.splice(22, 1); return { status: 'ok' }; }; await page.click('[data-both="22"]'); await done(3); assert.equal(await n(), 20); assert.ok((await page.innerText('[data-more-pairs]')).includes('2 组')); assert.equal(await page.evaluate(() => [...document.querySelectorAll('.str-pair')].findIndex((x) => x.contains(document.activeElement))), 19, '焦点留在附近那一组');
      all.splice(0, 1); await page.click('[data-more-pairs]'); await page.waitForFunction(() => document.querySelector('.str-pair [data-read]').dataset.read === '102'); assert.equal(await n(), 20);
      all.splice(0, 21, pair(1, 2, { decision: 'duplicate', keep: 1, decided_by: 'x', version: '3', a: side(1, { removed: true }), b: side(2, { removed: true }) })); await page.click('[data-view=decided]'); await page.waitForSelector('.str-pair .gone'); assert.ok((await text()).includes('要换着留先改那一组')); assert.equal(await page.locator('.str-pair .gone').count(), 2); assert.equal(await page.locator('.str-pair [data-keep]').count(), 0); assert.equal(await page.locator('.str-pair [data-both]').count(), 1, '仍可以恢复两篇'); assert.equal(await page.evaluate(() => document.activeElement.dataset.view), 'decided');
      await page.click('[data-view=below]'); s.d.similar = rule({ threshold: null }); const before = calls.length; await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.waitForFunction(() => !document.querySelector('[data-view=below]') && document.querySelector('[data-view=pending].active')); await page.waitForFunction(() => document.querySelector('.str-pair')); assert.ok(calls.slice(before).some((c) => c[1].includes('view=pending')));
      const old = await open({ d: plan() }); assert.equal(await old.page.locator('#strSimilar').count(), 0, '旧版 QA Learn 没有这一项');
    },
    async '每日推送总开关：先说清后果，确认了才拨'() {
      const s = { d: { ...plan(), enabled: false, late: false }, write: (m, u, b) => { if (u.pathname.endsWith('/switch')) s.d.enabled = b.on; } }, { page, writes } = await open(s), sw = page.locator('[data-power]'), ask = () => page.evaluate(() => window.asked.at(-1));
      await page.evaluate(() => { window.asked = []; window.yes = false; window.OmniQADialog = { confirm: async (o) => { window.asked.push(o); return window.yes; } }; });
      assert.equal(await sw.getAttribute('aria-checked'), 'false'); await sw.click(); await page.waitForFunction(() => window.asked.length === 1); let q = await ask(); assert.ok(q.title.includes('打开') && /1月4日 周一 .*开始推，那天安排了 2 篇.*自动选文、翻译/.test(q.message), q.message); assert.equal(writes().length, 0, '没确认不提交');
      await page.evaluate(() => { window.yes = true; }); await sw.click(); await page.waitForSelector('[data-power][aria-checked=true]'); assert.deepEqual(writes()[0].slice(0, 2), ['PUT', '/learning-steer/switch']); assert.deepEqual(writes()[0][2], { name: 'push', on: true });
      await sw.click(); await page.waitForSelector('[data-power][aria-checked=false]'); q = await ask(); assert.ok(q.title.includes('关闭') && q.message.includes('不补推')); assert.equal(writes()[1][2].on, false);
      const P = (d, on) => page.evaluate(([x, y]) => window.PushPlan.power(x, y)[1], [d, on]), day = { day: '2027-01-04', slots: { 1: 2 }, done: {} };
      assert.ok((await P({ publish_at: '09:00', late: true, calendar: [day] }, true)).startsWith('今天安排的 2 篇几分钟内')); assert.ok((await P({ publish_at: '09:00', late: false, calendar: [day] }, true)).startsWith('今天 09:00 开始推')); assert.ok((await P({ calendar: [] }, true)).includes('没有推送日'));
      const old = await open({ d: plan() }); assert.equal(await old.page.locator('[data-power]').count(), 0, '旧版 QA Learn 没有开关');
    },
    async '推送日历：按日期与板块分组，单独改一天，被别人改过时不覆盖'() {
      const s = { d: plan() }, { page, writes } = await open(s), txt = async (q) => (await page.locator(q).innerText()).replace(/\s+/g, ' ');
      const t = await txt('#learningSteerRoot'); for (const x of ['下次 1月4日 周一，2 篇', '元旦', '调休上班', '周一、周二推送', '法定节假日自动不推', '还没有排到日子']) assert.ok(t.includes(x), x);
      const days = (await page.locator('.str-queue').allInnerTexts()).map((x) => x.replace(/\s+/g, ' ')); assert.equal(days.length, 3); assert.ok(/^1月4日 周一 2 篇，约 9 分钟 测试设计.*1 篇.*移动端\s*1 篇/.test(days[0]), days[0]); assert.ok(/^1月5日 周二 1 篇，约 5 分钟，还差 1 篇/.test(days[1]), days[1]); await clean(page);
      assert.equal(await page.locator('.str-cal button').count(), 35); assert.equal(await page.locator('.str-cal .g > i').count(), 4, '从周五开始，前面空四格'); assert.equal(await page.getAttribute('#strD2027-01-04', 'aria-pressed'), 'true', '默认打开最近要推的一天');
      const day = () => txt('.str-day'); assert.ok((await day()).includes('按每周安排') && (await day()).includes('文章已排好')); await page.click('#strD2027-01-01'); assert.ok((await day()).includes('元旦放假，不推') && (await day()).includes('这天不推送'));
      // 加到上限为止；没有文章的板块加不了；取消回到原样
      await page.click('#strD2027-01-04'); const add = (id) => page.locator(`.str-day [data-slot="${id}"][aria-label$="加一篇"]`); assert.ok(await add(3).isDisabled()); for (let i = 0; i < 4; i++) await add(1).click(); assert.ok(await add(1).isDisabled()); assert.ok(await page.evaluate(() => document.activeElement.closest('.str-day li') !== null), '按钮变灰后焦点还在这一行'); assert.ok((await day()).includes('共 6 篇')); await page.click('.str-day [data-day-reset]'); assert.ok((await day()).includes('共 2 篇')); assert.equal(writes().length, 0);
      const done = (n) => page.waitForFunction((k) => window.said.length === k && !document.querySelector('[aria-busy]'), n);
      await add(1).click(); s.write = () => ({ http: 409, detail: '刚刚有别人改过' }); s.d.calendar[3].version = '9'; await page.click('#strDaySave'); await done(1); assert.deepEqual(writes()[0], ['PUT', '/learning-steer/days/2027-01-04', { slots: { 1: 2, 4: 1 }, version: '' }]); assert.ok((await day()).includes('别人改过这一天') && (await day()).includes('共 3 篇'), '填的内容还在'); assert.ok(await page.isDisabled('#strDaySave'));
      await page.click('.str-day .str-warn [data-day-reset]'); s.write = null; await page.click('[data-day-off]'); await done(2); assert.deepEqual(writes()[1][2], { slots: {}, version: '9' });
      Object.assign(s.d.calendar[3], { own: true, set_by: '王敏' + EVIL, version: '10' }); await page.click('#strD2027-01-05'); await page.click('[data-day-off]'); await done(3); await page.click('#strD2027-01-04'); assert.ok((await day()).includes('王敏')); await clean(page); await page.click('[data-day-week]'); await done(4); assert.deepEqual(writes()[3][2], { slots: null, version: '10' });
    },
    async '没保存就切换日期会拦住；换过板块的日子按板块算还差几篇'() {
      const s = { d: plan() }; Object.assign(s.d.calendar[3], { slots: { 1: 1, 4: 2 }, done: { 1: 3 } }); const { page, writes } = await open(s); assert.ok((await page.locator('.str-queue').first().innerText()).replace(/\s+/g, ' ').includes('还差 1 篇'));
      assert.ok((await page.locator('.str-status').innerText()).includes('1月4日'), '已推 3 篇别的板块，不能当成推完'); await page.click('.str-day [data-slot="4"][aria-label$="加一篇"]'); await page.click('#strD2027-01-05'); assert.match(await page.evaluate(() => said.at(-1)[0]), /1月4日 周一改过还没有保存/); assert.equal(await page.getAttribute('#strD2027-01-04', 'aria-pressed'), 'true'); await page.click('#strD2027-01-04'); assert.ok(await page.locator('#strDaySave').isVisible(), '点当前这天不丢');
      await page.click('.str-day [data-day-reset]'); await page.click('#strD2027-01-05'); assert.equal(await page.getAttribute('#strD2027-01-05', 'aria-pressed'), 'true');
      await page.click('#strWeek'); await page.selectOption('#strW6_1', '1'); await page.click('#strWeek'); assert.ok(await page.locator('#strWeekForm').isVisible()); await page.click('#strWeekForm [data-week="drop"]'); assert.equal(await page.locator('#strWeekForm').count(), 0); assert.equal(writes().length, 0); await clean(page);
    },
    async '每周安排：改几格一起保存，超过上限不能存，被别人改过时提醒'() {
      const s = { d: plan() }, { page, writes } = await open(s); await page.click('#strWeek'); const foot = async () => (await page.locator('.str-week tfoot').innerText()).replace(/\s+/g, ' ');
      assert.equal((await foot()).trim(), '合计 2 篇 2 篇 休息 休息 休息 休息 休息'); assert.ok(await page.isDisabled('#strW3_3')); await page.focus('#strW6_1'); await page.selectOption('#strW6_1', '5'); assert.equal(await page.evaluate(() => document.activeElement.id), 'strW6_1'); await page.selectOption('#strW6_4', '5'); await page.selectOption('#strW6_5', '1'); assert.ok(await page.isDisabled('#strWeekForm [type=submit]')); await page.selectOption('#strW6_4', '0'); await page.selectOption('#strW1_4', '0');
      await page.click('#strWeekForm [type=submit]'); await page.waitForFunction(() => window.said.length === 1 && !document.querySelector('[aria-busy]')); assert.deepEqual(writes()[0], ['PUT', '/learning-steer/week', { week: { 1: { 1: 1 }, 2: { 1: 2 }, 6: { 1: 5, 5: 1 } }, version: '17' }]); assert.equal(await page.locator('#strWeekForm').count(), 0);
      await page.click('#strWeek'); await page.selectOption('#strW3_1', '1'); s.d.week_version = '18'; s.d.week = { 5: { 1: 1 } }; await page.click('#strList [data-pin="5"]'); await page.waitForFunction(() => window.said.length === 2 && !document.querySelector('[aria-busy]')); assert.equal(await page.inputValue('#strW3_1'), '1'); assert.ok(await page.isDisabled('#strWeekForm [type=submit]')); await page.click('[data-week-reload]'); assert.equal(await page.inputValue('#strW3_1'), '0'); assert.equal(await page.inputValue('#strW5_1'), '1');
      const old = await open({ d: data() }); assert.equal(await old.page.locator('.str-cal, #strWeek, .str-auto').count(), 0, 'QA Learn 没升级时不显示做不了的操作'); assert.equal(await old.page.locator('.str-queue li').count(), 2);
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
      for (const x of ['09:00 推送', '每天 1 篇', '甲', '待复核', '系统自动选', '难度不限，方向不限', '接下来适合', '1 篇等你复核', '还有 1 篇在排队', '推荐']) assert.ok(t.includes(x), x);
      assert.ok(await page.locator('[data-up="21"]').isDisabled() && await page.locator('[data-down="22"]').isDisabled()); await clean(page);
      await page.click('[data-topic="4"]'); await page.waitForSelector('.str-nothing'); assert.equal(await page.locator('#strList').count(), 0);
      for (const [d, x] of [[{ configured: true, supported: false }, '还没有升级'], [{ http: 502, detail: '暂时连不上' }, '暂时连不上']]) { const o = await open({ d }); assert.ok((await o.page.locator('#learningSteerRoot').innerText()).includes(x)); }
    },
    async '指定、排序、移出：重复点击只发一次，失败时说明原因'() {
      const s = { d: data(), delay: 150 }, { page, writes } = await open(s);
      await page.evaluate(() => { const b = document.querySelector('[data-pin="5"]'); b.click(); b.click(); }); await page.waitForFunction(() => window.said.length === 1 && !document.querySelector('[aria-busy]'));
      assert.deepEqual(writes(), [['POST', '/learning-steer/queue', { article_id: 5 }]]);
      await page.click('[data-down="21"]'); await page.waitForFunction(() => window.said.length === 2 && !document.querySelector('[aria-busy]')); assert.deepEqual(writes()[1], ['PUT', '/learning-steer/queue', { ids: [22, 21], base: [21, 22] }]);
      await page.click('[data-drop="22"]'); await page.waitForFunction(() => window.said.length === 3 && !document.querySelector('[aria-busy]')); assert.equal(writes()[2][1], '/learning-steer/queue/22');
      s.slow = 400; const n = writes().length; await page.evaluate(() => document.querySelector('[data-down="21"]').click()); await page.waitForTimeout(250); await page.evaluate(() => document.querySelector('[data-down="21"]').click()); await page.waitForFunction(() => !document.querySelector('[aria-busy]')); assert.equal(writes().length, n + 1, '刷新完成前不能按旧排期再提交'); s.slow = 0; await page.evaluate(() => { window.said.length = 3; });
      s.write = () => ({ http: 409, detail: '排期刚刚有变化' }); await page.click('[data-up="22"]'); await page.waitForFunction(() => window.said.length === 4); assert.deepEqual(await page.evaluate(() => window.said[3]), ['排期刚刚有变化', 'error']);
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
    async '书籍：先按书分，换书要确认，再看这本书的章节'() {
      const d = plan(), shelf = (now) => [series('a'), series('b', { state: 'paused', translate: true }), series('c', { left: 0, published: 10 })].map((b) => ({ ...b, now: b.key[0] === now, next_day: b.key[0] === now ? '2027-01-04' : null, ends: b.key[0] === now ? '2027-02-01' : null })).sort((x, y) => y.now - x.now);
      d.topics.push({ ...d.topics[1], id: 7, name: '书籍' }); d.books = shelf('a'); d.books_until = '2027-01-11'; d.week[1][7] = 1; [3, 10, 17].forEach((i) => { d.calendar[i].slots = { ...d.calendar[i].slots, 7: 1 }; });
      const s = { d, found: (u) => ({ total: 1, items: [art(u.searchParams.get('book') ? 70 : 5, { topic_id: 7, fits: true, reasons: [] })] }), write: (m, u, b) => { if (u.pathname.endsWith('/book')) s.d.books = shelf(b.key[0]); } }, { page, calls, writes } = await open(s), text = async (q) => (await page.innerText(q)).replace(/\s+/g, ' ');
      await page.evaluate(() => { window.asked = []; window.OmniQADialog = { confirm: async (x) => { window.asked.push(x); return window.yes; } }; });
      assert.ok((await text('#strT7')).includes('3 本书')); await page.click('#strT7'); await page.waitForSelector('.str-books'); await clean(page); let t = await text('.str-main');
      for (const x of ['推送了 2 / 10 节，1月4日推下一节，预计2月1日推完', '正在推', '已暂停', '已推完']) assert.ok(t.includes(x), x + t); assert.equal(await page.locator('[data-book-push]').count(), 1, '推完的和正在推的不能再点');
      await page.click('[data-book-push]'); await page.waitForFunction(() => window.asked.length === 1); const q = await page.evaluate(() => window.asked[0]); assert.ok(q.title.includes('主题b') && /主题a.*会退回.*继续连载.*先翻译、复核/.test(q.message)); assert.equal(writes().length, 0, '没确认不提交');
      await page.evaluate(() => { window.yes = true; }); await page.click('[data-book-push]'); await page.waitForFunction(() => document.querySelector('.str-books .best')?.innerText.includes('书b')); assert.deepEqual(writes()[0], ['PUT', '/learning-steer/book', { key: 'b'.repeat(32) }]);
      await page.click('.str-books .best .str-title'); await page.waitForSelector('#strList li'); assert.ok(calls.at(-1)[1].includes('book=' + 'b'.repeat(32))); t = await text('.str-main'); assert.ok(t.includes('接下来排这节') && t.includes('还有 1 节没排')); assert.equal(await page.locator('#strLevels, [data-level-filter]').count(), 0); await clean(page);
      await page.click('#strShelf'); await page.waitForSelector('.str-books'); for (const [day, x] of [['2027-01-04', '到时按顺序自动排'], ['2027-01-11', '到时按顺序自动排'], ['2027-01-18', '书到那天已经推完']]) { await page.click(`[data-day="${day}"]`); assert.ok((await text('.str-day')).includes(x), day + await text('.str-day')); }
      await page.click('#strEdit'); await page.uncheck('.str-form [name=active]'); await page.click('.str-form [type=submit]'); await page.waitForFunction(() => window.said.length === 2); const w = writes().at(-1); assert.equal(w[1], '/learning-steer/topics/7'); assert.deepEqual([w[2].active, w[2].level_min, w[2].level_max, w[2].allow_code], [false, 1, 5, true], '其余设置原样带回');
      delete s.d.books; await page.evaluate(() => window.OmniQALearningSteerTab.activate()); await page.waitForSelector('.str-books', { state: 'detached' }); assert.equal(await page.locator('[data-book-push]').count(), 0, '旧版 QA Learn 照旧按文章列');
    },
    async '窄屏不横向溢出'() { const { page } = await open({ d: data() }, 390); await page.click('#strEdit'); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); },
  };
  let bad = 0;
  await Promise.all(Object.entries(tests).map(async ([n, f]) => { try { await f(); console.log('ok', n); } catch (e) { bad++; console.log('FAIL', n, e.message.slice(0, 600)); } }));
  await browser.close(); if (errors.length) { bad++; console.log('page errors', errors); } process.exit(bad ? 1 : 0);
})();
