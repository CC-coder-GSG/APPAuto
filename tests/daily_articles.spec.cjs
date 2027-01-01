// Run: node tests/daily_articles.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// Loads the real module, markup and learning.js in Chromium with a stub API; never touches application data.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://app.test';
const EVIL = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
const page0 = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/static/css/weave.css"><link rel="stylesheet" href="/static/css/daily-articles.css">
<button id="tabLearningBtn">学习<span id="tabLearningBadge" class="hidden"></span></button><section id="tab-learning" class="hidden"><div id="learningHome"><div id="dailyArticles" hidden></div></div><div id="dailyArticlePanel" class="hidden"></div><div id="learningSteerView" class="hidden"><div id="learningAlerts"></div><div id="learningPlan"></div></div></section>
<style>.hidden{display:none!important}</style><script>window.currentUser={id:3};window.showMessage=(m)=>{window.said=m};
window.showLearningPanel=(id)=>{for(const x of ['learningHome','dailyArticlePanel'])document.getElementById(x).classList.toggle('hidden',x!==id)};
window.backToLearningHome=()=>showLearningPanel('learningHome');window.showTab=async()=>{document.getElementById('tab-learning').classList.remove('hidden')};</script>
<script type="module">import '/static/js/tabs/learning-hub.js';import '/static/js/tabs/daily-articles.js';window.ready=1</script>`;
const card = (id, day, over = {}) => ({ id, day, topic_id: 1, topic: '设计' + EVIL, title: `文章${id}` + EVIL, source: 'S' + EVIL, minutes: 6, difficulty: 2, read: false, ...over });

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  async function open(api, storage = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage(), calls = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript((s) => { for (const [k, v] of Object.entries(s)) if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, storage);
    await page.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url()), key = `${route.request().method()} ${url.pathname}`;
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: page0 });
      if (url.pathname.startsWith('/static/')) {
        const file = path.join(root, 'frontend', url.pathname.slice(8));
        return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(file, 'utf8').replace(/@import[^;]+;/g, '') });
      }
      calls.push(key + url.search);
      let r = api[key];
      if (typeof r === 'function') r = await r(url);
      return r ? route.fulfill({ status: r.http || 200, contentType: 'application/json', body: JSON.stringify(r) }) : route.fulfill({ status: 404, contentType: 'application/json', body: '{"detail":"x"}' });
    });
    await page.goto(ORIGIN);
    await page.waitForFunction(() => window.ready);
    return { page, calls };
  }
  const clean = async (page) => { assert.equal(await page.evaluate(() => window.pwned), undefined, '外部内容被执行'); assert.equal(await page.locator('a[href^="javascript"]').count(), 0); };
  const tests = {
    async '书的一节：显示主题、章名，能翻到相邻的一节'() {
      const near = (id) => ({ id, title: `第${id}节` + EVIL });
      const part = (id) => ({ ...card(id, '2026-12-30'), topic: '书籍 · 入门' + EVIL, source: '《某书》', original: true, reposted: true, reviewed: true, url: 'internal:books/x/1', source_title: 'T', author: '张三', license: '仅供团队内部学习，请勿外传', sections: [{ zh: '正文', en: '正文' }], book: { no: id - 3, total: 60, theme: '入门' + EVIL, title: '某书', chapter: '第2章 边界' + EVIL, prev: near(id - 1), next: id < 7 ? near(id + 1) : null } });
      const list = { configured: true, today: '2026-12-30', state: 'published', topics: [], items: [card(6, '2026-12-30')], more: false };
      const { page } = await open({ 'GET /daily-articles/today': { ...list, unread: 1 }, 'GET /daily-articles': list, 'GET /daily-articles/6': part(6), 'GET /daily-articles/7': part(7), 'POST /daily-articles/6/read': { read: true }, 'POST /daily-articles/7/read': { read: true } });
      await page.evaluate(() => window.OmniQADailyArticles.check(true)); await page.click('[data-dly-go]'); await page.waitForSelector('.dly-turn');
      const t = await page.innerText('.dly-art'); for (const x of ['书籍 · 入门', '第2章 边界', '本文为书中原文，未作改动', '请勿外传', '上一节', '下一节']) assert.ok(t.includes(x), x); await clean(page);
      await page.click('.dly-turn .next'); await page.waitForFunction(() => document.querySelector('.dly-art h2')?.textContent.startsWith('文章7')); assert.equal(await page.locator('.dly-turn button').count(), 1, '后面没推送的不列'); await clean(page);
    },
    async '提示每天一次，失败不打扰，读完角标消失'() {
      let read = false, fail = true;
      const items = () => [card(9, '2026-12-30', { read })];
      const { page, calls } = await open({
        'GET /daily-articles/today': () => (fail ? { http: 502, detail: 'x' } : { configured: true, today: '2026-12-30', unread: read ? 0 : 1, items: items() }),
        'GET /daily-articles': () => ({ configured: true, today: '2026-12-30', state: 'published', topics: [], items: items(), more: false }),
        'GET /daily-articles/9': () => ({ ...card(9, '2026-12-30', { read }), reason: EVIL, url: 'javascript:window.pwned=1', source_title: EVIL, author: EVIL, license: EVIL, license_url: 'data:x', term_notes: [{ en: EVIL, zh: EVIL, note: EVIL }], sections: Array.from({ length: 40 }, (_, i) => ({ zh: `第${i}段${EVIL}`, en: `part ${i}` })) }),
        'POST /daily-articles/9/read': () => ((read = true), { read: true }),
      });
      const check = () => page.evaluate(() => window.OmniQADailyArticles.check(true));
      await check();
      assert.equal(await page.locator('#dailyNotice').count(), 0);
      assert.equal(await page.evaluate(() => window.said), undefined);
      fail = false;
      await check();
      await page.waitForSelector('#dailyNotice');
      assert.equal(await page.textContent('#tabLearningBadge'), '1');
      await page.click('[data-dly-close]');
      await check();
      assert.equal(await page.locator('#dailyNotice').count(), 0, '关掉后当天不再出现');
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await page.waitForFunction(() => window.ready);
      await check();
      await page.click('[data-dly-go]');
      await page.waitForSelector('.dly-sec');
      assert.ok(!calls.some((c) => c.startsWith('POST')), '刚打开不算已读');
      await page.locator('.dly-credit').scrollIntoViewIfNeeded();
      await page.waitForSelector('#dlyRead:has-text("已读完")');
      await page.waitForFunction(() => document.getElementById('tabLearningBadge').classList.contains('hidden'));
      assert.equal(calls.filter((c) => c.startsWith('POST')).length, 1);
      await clean(page);
    },
    async '署名按实际情况写：人工复核、自动通过、中文转载、自编课程'() {
      const body = (over) => ({ ...card(9, '2026-12-30'), reason: '好', url: 'https://e.com/a', source_title: 'T', author: '张三', source: 'S', license: 'CC BY 4.0', license_url: 'https://e.com/l', term_notes: [], sections: [{ zh: '正文', en: over.original ? '正文' : 'text' }], ...over });
      for (const [name, over, yes, no] of [['人工复核', {}, '经人工复核', '没有人工'], ['自动通过', { reviewed: false }, '还没有人工复核', '经人工复核'], ['中文转载', { original: true, reposted: true, reviewed: true }, '本文为中文原文，未作改动', '机器翻译'], ['自编课程', { original: true, reviewed: true }, '团队整理的课程', '机器翻译']]) {
        const { page } = await open({ 'GET /daily-articles/today': () => ({ configured: true, today: '2026-12-30', unread: 1, items: [card(9, '2026-12-30')] }), 'GET /daily-articles': () => ({ configured: true, today: '2026-12-30', state: 'published', topics: [], items: [card(9, '2026-12-30')], more: false }), 'GET /daily-articles/9': () => body(over) });
        await page.evaluate(() => window.OmniQADailyArticles.check(true)); await page.click('[data-dly-go]'); await page.waitForSelector('.dly-credit'); const t = await page.textContent('.dly-credit'); assert.ok(t.includes(yes) && !t.includes(no), name + t); if (over.reposted) assert.ok(t.includes('张三') && t.includes('CC BY 4.0')); assert.equal(await page.locator('[data-dly-mode]').count(), over.original ? 0 : 2);
      }
    },
    async '今天的总览：几个板块各几篇，分栏显示动态画面，休息日说明下次哪天推'() {
      const T = (id, name, count, coming) => ({ id, name: name + EVIL, count, coming }), base = { configured: true, today: '2027-01-04', state: 'published', publish_at: '09:00', topics: [], more: false, rest_name: null, next_day: '2027-01-05' }, D = '2027-01-04';
      const show = async (d) => { const { page } = await open({ 'GET /daily-articles': d }); await page.evaluate(async () => { await showTab(); await window.OmniQADailyArticles.loadHome(); }); await clean(page); return { page, text: (await page.locator('#dailyArticles').innerText()).replace(/\s+/g, ' ') }; };
      let { page, text } = await show({ ...base, today_topics: [T(1, '设计', 2, 1), T(5, '测量', 1, 0), T(6, 'AI', 0, 1)], items: [card(9, D, { read: true }), card(8, D), card(7, D, { topic_id: 5 }), card(3, '2026-12-31')] });
      for (const x of ['今天 5 篇', '约 18 分钟，还有 2 篇没读，还有 2 篇会陆续发布', '还有 1 篇稍后发布']) assert.ok(text.includes(x), x + text);
      assert.deepEqual(await page.locator('.dly-sum b').allTextContents(), ['今天 5 篇', '2', '1', '1']); assert.deepEqual(await page.locator('.dly-board section').evaluateAll((xs) => xs.map((s) => [...s.querySelectorAll('.dly-card')].map((b) => b.dataset.dly + (b.classList.contains('big') ? '大' : '')).join())), ['8大,9', '7']); assert.equal(await page.locator('.dly-old .dly-row').count(), 1);
      assert.ok(await page.locator('.dly-card canvas').evaluateAll((cs) => cs.every((c) => c.getBoundingClientRect().width > 250 && c.getBoundingClientRect().height > 90 && c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[3] > 0)), '画面画出来了');
      for (const w of [420, 760]) { await page.setViewportSize({ width: w, height: 800 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '不横向溢出 ' + w); }
      ({ text } = await show({ ...base, state: 'waiting', today_topics: [T(1, '设计', 0, 2)], items: [] })); assert.ok(text.includes('今天 2 篇') && text.includes('09:00 发布'), text);
      ({ text } = await show({ ...base, state: 'rest_day', rest_name: '元旦', today_topics: [], items: [card(3, '2026-12-31')] })); assert.ok(text.includes('元旦假期，下次 1月5日 周二 推送'), text);
      ({ text } = await show({ ...base, rest_name: undefined, next_day: undefined, today_topics: undefined, items: [card(9, D)] })); assert.ok(text.includes('今天 1 篇'), '旧版 QA Learn 也能用' + text);
    },
    async '往期按主题筛选、翻页；返回后忽略迟到的结果'() {
      let slow = 0;
      const { page, calls } = await open({ 'GET /daily-articles': async (url) => {
        if (slow) await new Promise((r) => setTimeout(r, slow));
        const t = Number(url.searchParams.get('topic')) || 0, b = Number(url.searchParams.get('before')) || 0;
        return { configured: true, today: '2027-01-02', state: 'rest_day', topics: [{ id: 1, name: '甲', count: 3 }, { id: 2, name: '乙', count: 1 }, { id: 3, name: '空', count: 0 }], items: t === 2 ? [card(5, '2026-12-28')] : b ? [card(7, '2026-12-29')] : [card(9, '2027-01-01'), card(8, '2026-12-30')], more: !t && !b };
      } });
      await page.evaluate(async () => { await showTab(); await window.OmniQADailyArticles.loadHome(); });
      assert.match(await page.textContent('#dailyArticles'), /今天休息/);
      await page.click('[data-dly-list]');
      await page.waitForSelector('.dly-list');
      assert.equal(await page.locator('.dly-topics button').count(), 3);
      assert.match(await page.textContent('.dly-list'), /昨天[\s\S]*2026年12月30日/);
      await page.click('[data-dly-more]');
      await page.waitForFunction(() => document.querySelectorAll('.dly-list .dly-row').length === 3);
      assert.ok(calls.includes('GET /daily-articles?before=8'));
      await page.click('[data-dly-topic="2"]');
      await page.waitForFunction(() => document.querySelectorAll('.dly-list .dly-row').length === 1);
      assert.equal(await page.getAttribute('[data-dly-topic="2"]', 'aria-pressed'), 'true');
      slow = 400;
      await page.click('[data-dly-topic="1"]');
      await page.click('[data-dly-back]');
      await page.waitForTimeout(700);
      assert.ok(await page.locator('#learningHome').isVisible(), '返回后，迟到的结果不能把页面拉回去');
      assert.equal(await page.locator('.dly-list').count(), 0);
      await clean(page);
    },
    async '没有配置时不显示；备稿不足时提醒管理员'() {
      const { page } = await open({ 'GET /daily-articles': { configured: false, items: [], topics: [] }, 'GET /daily-articles/plan': { configured: true, enabled: true, per_day: 1, items: [{ title: EVIL, topic: EVIL, source: EVIL, stage: 'review' }], sources: [{ name: EVIL, total: 5, remaining: 3, synced_at: null, gap_at: null, error: EVIL }], evaluation: { enabled: true, daily_calls: 30, used: 4, paused: true } } });
      await page.evaluate(async () => { await showTab(); await window.OmniQADailyArticles.loadHome(); await window.OmniQADailyArticles.plan(document.getElementById('learningPlan'), document.getElementById('learningAlerts')); });
      assert.ok(await page.locator('#dailyArticles').isHidden());
      const text = await page.textContent('.dly-plan.warn summary');
      assert.match(text, /1 篇待复核/); assert.match(text, /请先复核/); assert.match(text, /评估已暂停/); assert.match(text, /1 个来源同步异常/);
      await clean(page);
    },
    async '运行异常：只提示管理员，同一件只弹一次，恢复后再出现会重弹'() {
      const bad = { code: 'silent_backup', level: 'error', title: '没有备份' + EVIL, detail: '去看日志' + EVIL, since: '2026-12-30T01:00:00Z' }, warn = { ...bad, code: 'sync_failed', level: 'warn' };
      let alerts = [bad, warn], hits = 0;
      const { page, calls } = await open({ 'GET /daily-articles/today': { configured: true, today: '2026-12-30', unread: 0, items: [] }, 'GET /daily-articles/health': () => (hits++, { configured: true, alerts }) });
      const check = async () => { const n = hits; await page.evaluate(() => window.OmniQADailyArticles.check(true)); for (let i = 0; i < 40 && hits === n; i++) await page.waitForTimeout(25); await page.waitForTimeout(80); };
      await page.evaluate(() => window.OmniQADailyArticles.check(true)); await page.waitForTimeout(150);
      assert.ok(!calls.some((c) => c.includes('health')), '普通组员不查');
      await page.evaluate(() => { window.currentUser.role = 'admin'; });
      await check(); await page.waitForSelector('#opsNotice'); assert.match(await page.textContent('#opsNotice'), /没有备份/);
      await page.click('[data-ops-close]'); await check(); assert.equal(await page.locator('#opsNotice').count(), 0, '不重复弹');
      alerts = [warn]; await check(); assert.equal(await page.locator('#opsNotice').count(), 0, '一般提醒不弹');
      alerts = [bad]; await check(); assert.equal(await page.locator('#opsNotice').count(), 1, '再次出现');
      alerts = []; await check(); assert.equal(await page.locator('#opsNotice').count(), 0, '恢复后自动收起');
      alerts = [bad, warn]; await page.evaluate(() => window.OmniQADailyArticles.plan(document.getElementById('learningPlan'), document.getElementById('learningAlerts'))); // 备稿接口此时是 404
      assert.equal(await page.locator('.dly-alerts li').count(), 2); assert.match(await page.textContent('.dly-alerts'), /需要处理/); assert.ok(await page.evaluate(() => document.querySelector('.dly-alerts').open));
      alerts = [warn]; await page.evaluate(() => window.OmniQADailyArticles.plan(document.getElementById('learningPlan'), document.getElementById('learningAlerts'))); assert.equal(await page.evaluate(() => document.querySelector('.dly-alerts').open), false, '只是留意的不展开');
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/web-alerts.png` });
      await clean(page);
    },
  };
  try {
    const results = await Promise.allSettled(Object.entries(tests).map(async ([name, run]) => { try { await run(); } catch (e) { throw new Error(`${name}\n${e.message}`); } }));
    const failed = results.filter((r) => r.status === 'rejected');
    failed.forEach((f) => console.error('FAIL', f.reason.message));
    assert.deepEqual(errors, []);
    if (failed.length) process.exitCode = 1; else console.log(`daily articles PASS (${results.length})`);
  } finally { await browser.close(); }
})();
