// Run: node tests/learning_center.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// Loads the real dashboard page with a stub API: the three learning views, permissions, badge and the review page.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../frontend'), EVIL = '<img src=x onerror="window.pwned=1">';
const doc = (id, over = {}) => ({ document_id: id, audit_id: `a${id}`, title: `译文${id}${EVIL}`, source_title: `Source ${id}${EVIL}`, source_author: 'A', source_url: 'https://e.test/x', translation_version: '1.0.0', gate_status: 'review', errors: [], flags: [{ code: 'HUMAN_REVIEW', section: null, label: '机器译文', hint: '需要通读' }, { code: 'NUMBER', section: 2, label: '数字不一致', hint: '核对' }], term_notes: [], siblings: [], sections: [{ no: 1, source: 'Hello', target: '你好', flags: [] }, { no: 2, source: '1' + EVIL, target: '2' + EVIL, flags: [{ label: '数字不一致', hint: '核对' }] }], ...over });
const lesson = doc(8, { title: '第 1 课', source_title: '第 1 课', source_url: 'internal:lessons/1', sections: [{ no: 1, source: '正文', target: '正文', flags: [] }] });
const steer = { configured: true, supported: true, enabled: false, per_day: 1, publish_at: '09:00', grading: { enabled: true, paused: null, graded: 0, waiting: 0 }, queue: [{ id: 1, article_id: 3, topic_id: 1, title: 'A', title_zh: '甲', source: 'S', level: 2, stage: 'review', picked_by: null }], topics: [{ id: 1, name: '设计', active: true, level_min: 1, level_max: 5, directions: [], allow_code: true, version: '', next_level: 1, fit: 0, total: 0, levels: [1, 2, 3, 4, 5].map((level) => ({ level, left: 0, published: 0 })), options: [], recommended: [] }] };
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true }), errors = [];
  async function open(role, width = 1440, over = {}) {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage(), calls = [];
    page.setDefaultTimeout(15000); page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => { for (const k of ['token', 'access_token', 'omniqa_token']) localStorage.setItem(k, 'x'); });
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url()), n = u.pathname, m = route.request().method(); if (u.host !== 'app.test') return route.abort();
      if (n === '/dashboard') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'index.html'), 'utf8') });
      if (n.startsWith('/static/')) { const f = path.join(root, n.slice(8)); return fs.existsSync(f) ? route.fulfill({ contentType: f.endsWith('.css') ? 'text/css' : /\.m?js$/.test(f) ? 'text/javascript' : 'application/octet-stream', body: fs.readFileSync(f) }) : route.fulfill({ status: 404, body: '' }); }
      calls.push([m, n, route.request().postDataJSON()]);
      const o = over[`${m} ${n}`]; if (o) { const r = await o(route.request().postDataJSON()); if (r) return route.fulfill({ status: r.http || 200, contentType: 'application/json', body: JSON.stringify(r.http ? { detail: r.detail } : r) }); }
      const j = n === '/auth/me' ? { id: 3, username: 'u', display_name: '小李', role, account_type: 'internal', allowed_tabs: ['learning', 'mine'] }
        : n === '/learning-steer' ? steer : n === '/learning-steer/articles/3' ? { article_id: 3, topic_id: 1, title: 'A', title_zh: '甲', level: 2, minutes: 3, source: 'S', url: '', summary: '', prerequisites: [], sections: [{ en: 'Hi', zh: '嗨' }], gate: 'review', document_id: 7, issue: { id: 1, status: 'planned' } }
        : n === '/content-review/items' ? { configured: true, pending_count: 2, items: [lesson, doc(7)] } : n === '/content-review/items/7' ? doc(7) : n === '/content-review/items/8' ? lesson : m === 'POST' && n.startsWith('/content-review/') ? { status: 'saved', message: '已通过' }
        : n === '/daily-articles/today' ? { configured: true, today: '2026-12-30', unread: 1, items: [] } : n === '/daily-articles' ? { configured: true, today: '2026-12-30', state: 'waiting', publish_at: '09:00', topics: [], items: [] } : n === '/daily-articles/health' ? { alerts: [] } : { items: [], total: 0 };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(/version|^\/learning\//.test(n) ? [] : j) });
    });
    await page.goto('http://app.test/dashboard'); await page.waitForFunction(() => window.currentUser && window.OmniQALearningHub && window.OmniQALearningSteerTab); await page.evaluate(async () => { await window.OmniQABootReady; applyTabVisibility(); });
    return { page, calls };
  }
  const seen = (page, id) => page.locator('#' + id).isVisible();
  const tests = {
    async '普通组员看不到管理分页，旧入口也进不去'() {
      const { page, calls } = await open('user'); await page.evaluate(() => showTab('learning')); await page.waitForSelector('.dly-wait'); assert.ok(!(await seen(page, 'learningTabs')));
      await page.evaluate(() => showTab('learning-steer')); await page.evaluate(() => window.OmniQALearningHub.show('review')); await page.waitForTimeout(150);
      assert.ok(!(await seen(page, 'learningSteerView')) && !(await seen(page, 'learningReviewView'))); assert.ok(!calls.some((c) => /steer|review|health/.test(c[1])));
    },
    async '分页切换、角标、没填完的题目不丢'() {
      const { page } = await open('admin'); await page.waitForFunction(() => document.getElementById('tabLearningBadge').textContent === '3'); assert.equal(await page.getAttribute('#tabLearningBadge', 'title'), '1 篇文章未读，2 篇译文待复核');
      assert.equal(await page.locator('#tabContentReviewBtn, #tabLearningSteerBtn').count(), 0);
      await page.evaluate(() => showTab('learning-steer')); await page.waitForSelector('.str-queue'); assert.ok(await page.locator('#tabLearningBtn.active-tab').count()); assert.ok(!(await page.getByText('创建答题活动').first().isVisible()));
      await page.click('[data-hub=home]'); assert.ok(await seen(page, 'learningHome')); await page.evaluate(() => openQuizEditor()); await page.fill('#quizTitle', '没写完');
      await page.click('[data-hub=review]'); await page.waitForSelector('.crv-item'); await page.click('[data-hub=home]'); assert.ok(await seen(page, 'quizEditor')); await page.click('[data-hub=home]'); assert.equal(await page.inputValue('#quizTitle'), '没写完'); assert.ok(await seen(page, 'quizEditor'));
      await page.focus('[data-hub=home]'); await page.keyboard.press('ArrowRight'); await page.waitForSelector('#learningSteerView:not(.hidden)');
    },
    async '从原文面板去复核，直接定位到那一份'() {
      const { page } = await open('admin'); await page.evaluate(() => showTab('learning-steer')); await page.click('.str-queue [data-read]'); await page.click('#strReader [data-review]'); await page.waitForSelector('.crv-pair.flagged');
      assert.equal(await page.getAttribute('.crv-item[aria-current=true]', 'data-open'), '7'); assert.equal(await page.evaluate(() => window.pwned), undefined);
      const cut = await page.evaluate(() => [...document.querySelectorAll('.crv-item')].filter((x) => x.scrollHeight > x.clientHeight + 1).length); assert.equal(cut, 0, '列表项内容不能被裁掉');
    },
    async '复核：自编课程不按机器译文提示；通过时带理由'() {
      const { page, calls } = await open('admin'); await page.evaluate(() => showTab('content-review')); await page.waitForSelector('.crv-pair'); const t = await page.locator('.crv-main').innerText();
      assert.ok(t.includes('团队自编课程') && !t.includes('机器译文') && !t.includes('译文准确')); await page.click('[data-open="7"]'); await page.waitForSelector('.crv-pair.flagged'); assert.ok((await page.locator('.crv-main').innerText()).includes('机器译文'));
      await page.click('[data-decide=allow]'); assert.ok((await page.locator('#crvMsg').innerText()).includes('请先填写')); await page.click('[data-reason]'); await page.click('[data-decide=allow]'); await page.getByText('确认通过').click(); await page.waitForTimeout(200);
      assert.deepEqual(calls.filter((c) => c[0] === 'POST' && c[1].includes('decision')), [['POST', '/content-review/audits/a7/decision', { decision: 'allow', reason: '已对照原文，译文准确' }]]);
    },
    async '去复核的那份已处理过：打开它本身，不换成列表第一篇'() {
      const { page } = await open('admin', 1440, { 'GET /content-review/items': () => ({ configured: true, pending_count: 1, items: [lesson] }), 'GET /content-review/items/7': () => doc(7, { gate_status: 'ready' }) });
      await page.evaluate(() => { window.OmniQAContentReviewTab.focus(7); return showTab('content-review'); }); await page.waitForSelector('.crv-head h3'); assert.ok((await page.locator('.crv-head h3').innerText()).startsWith('译文7')); assert.equal(await page.locator('[data-decide]').count(), 0); assert.equal(await page.locator('.crv-item[aria-current=true]').count(), 0);
    },
    async '有未保存的修改时去复核别的：先问，选继续修改就留下'() {
      const { page } = await open('admin'); await page.evaluate(() => showTab('content-review')); await page.waitForSelector('.crv-pair'); await page.click('[data-edit=start]'); await page.fill('[data-sec="1"]', '改过的正文');
      await page.evaluate(() => { window.OmniQAContentReviewTab.focus(7); window.OmniQALearningHub.show('review'); }); await page.getByText('放弃修改？').waitFor(); await page.keyboard.press('Escape'); await page.waitForTimeout(200); assert.equal(await page.inputValue('[data-sec="1"]'), '改过的正文');
      await page.evaluate(() => { window.OmniQAContentReviewTab.focus(7); window.OmniQALearningHub.show('review'); }); await page.getByRole('button', { name: '放弃修改' }).click(); await page.waitForSelector('.crv-pair.flagged'); assert.ok((await page.locator('.crv-head h3').innerText()).startsWith('译文7'));
    },
    async '自编课程能改正文；保存期间不能重复提交或切到别的'() {
      let free; const gate = new Promise((r) => { free = r; }), { page, calls } = await open('admin', 1440, { 'POST /content-review/audits/a8/revision': async () => { await gate; return { http: 502, detail: '没连上' }; } });
      await page.evaluate(() => showTab('content-review')); await page.waitForSelector('.crv-pair'); await page.click('[data-edit=start]'); await page.fill('[data-sec="1"]', '改过的正文'); await page.click('[data-edit=save]');
      await page.evaluate(() => { document.querySelector('[data-edit=save]').disabled = false; document.querySelector('[data-edit=save]').click(); document.querySelector('[data-open="7"]').click(); }); assert.ok(await page.evaluate(() => document.getElementById('contentReviewRoot').inert)); free();
      await page.waitForFunction(() => document.getElementById('crvMsg').textContent === '没连上'); assert.equal(await page.inputValue('[data-sec="1"]'), '改过的正文'); assert.ok(!(await page.evaluate(() => document.getElementById('contentReviewRoot').inert)));
      assert.deepEqual(calls.filter((c) => c[1].includes('revision') || c[1].endsWith('/7')), [['POST', '/content-review/audits/a8/revision', { edits: [{ no: 1, text: '改过的正文' }] }]]);
    },
    async '自动通过的：能单独列出、确认、修改、撤下；转载的中文文章不给改'() {
      const auto = doc(7, { gate_status: 'ready', auto_pass: { score: 89, marks: 0, min_score: 85, passed_at: '2026-12-30T10:00:00Z' } }), zh = doc(9, { title: '中文好文', original: true, source_title: '中文好文', flags: [{ code: 'HUMAN_REVIEW', section: null, label: '机器译文', hint: '需要通读' }], sections: [{ no: 1, source: '正文', target: '正文', flags: [] }] });
      const { page, calls } = await open('admin', 1440, { 'GET /content-review/items': () => ({ configured: true, pending_count: 1, auto_count: 1, items: [auto, zh] }), 'GET /content-review/items/7': () => auto, 'GET /content-review/items/9': () => zh });
      await page.evaluate(() => { window.OmniQAContentReviewTab.focus(0, 'auto'); return showTab('content-review'); }); await page.waitForSelector('.crv-pair'); assert.equal(await page.getAttribute('[data-tab=auto]', 'aria-pressed'), 'true'); const t = await page.locator('.crv-main').innerText();
      for (const x of ['已自动通过', '评分 89（门槛 85）', '修改译文', '退回']) assert.ok(t.includes(x), x); await page.fill('#crvReason', '意思反了'); await page.click('[data-decide=reject]'); await page.getByText('已经推送的会马上撤下。结论').waitFor(); await page.getByText('确认退回').click(); await page.waitForTimeout(200);
      assert.deepEqual(calls.filter((c) => c[0] === 'POST' && c[1].includes('decision')).map((c) => c[2]), [{ decision: 'reject', reason: '意思反了' }]);
      await page.click('[data-open="9"]'); await page.waitForFunction(() => document.querySelector('.crv-head h3')?.textContent === '中文好文'); const z = await page.locator('.crv-main').innerText(); assert.ok(z.includes('中文原文，未翻译') && z.includes('内容准确，适合推送') && !z.includes('机器译文') && !z.includes('已对照原文')); assert.equal(await page.locator('[data-edit]').count(), 0);
      const gone = doc(7, { gate_status: 'stale_source', auto_pass: auto.auto_pass }), g = await open('admin', 1440, { 'GET /content-review/items': () => ({ configured: true, pending_count: 0, auto_count: 1, items: [gone] }), 'GET /content-review/items/7': () => gone }); await g.page.evaluate(() => showTab('content-review')); await g.page.waitForSelector('[data-decide=reject]'); assert.equal(await g.page.locator('[data-decide=allow], [data-edit]').count(), 0);
      const old = await open('admin'); await old.page.evaluate(() => showTab('content-review')); await old.page.waitForSelector('.crv-item'); assert.equal(await old.page.locator('[data-tab=auto]').count(), 0);
    },
    async '角标：查询失败保留原数字，先问后到的不覆盖'() {
      let mode = 'ok', free; const { page } = await open('admin', 1440, { 'GET /content-review/items': async () => { if (mode === 'fail') return { http: 502, detail: 'x' }; if (mode === 'slow') { mode = 'ok'; await new Promise((r) => { free = r; }); return { configured: true, pending_count: 9, items: [] }; } return null; } });
      const badge = () => page.textContent('#tabLearningBadge'); await page.waitForFunction(() => document.getElementById('tabLearningBadge').textContent === '3'); mode = 'fail'; await page.evaluate(() => window.OmniQAContentReviewTab.refreshBadge()); assert.equal(await badge(), '3');
      mode = 'slow'; await page.evaluate(() => { window.OmniQAContentReviewTab.refreshBadge(); }); while (!free) await page.waitForTimeout(20); await page.evaluate(() => window.OmniQAContentReviewTab.refreshBadge()); free(); await page.waitForTimeout(150); assert.equal(await badge(), '3');
    },
    async '人工通过的译文可以再改；已有新版本时去新版改'() {
      let x = doc(7, { gate_status: 'ready', audit_id: 'a7', review: { decision: 'allow', reviewer: '王敏', reviewed_at: '2026-12-30T10:00:00Z', reason: '准确' } }); const { page, calls } = await open('admin', 1440, { 'GET /content-review/items': () => ({ configured: true, pending_count: 0, items: [x] }), 'GET /content-review/items/7': () => x });
      await page.evaluate(() => { window.OmniQAContentReviewTab.focus(7, 'all'); return showTab('content-review'); }); await page.waitForSelector('[data-edit=start]'); assert.ok((await page.innerText('.crv-main')).includes('已经通过的译文也可以再改')); assert.equal(await page.locator('[data-decide=allow]').count(), 0); await page.click('[data-edit=start]'); await page.fill('[data-sec="1"]', '改过的正文'); await page.click('[data-edit=save]'); await page.waitForTimeout(200); assert.ok(calls.some((c) => c[0] === 'POST' && c[1].endsWith('/revision')));
      x = { ...x, siblings: [{ document_id: 9, translation_version: '1.0.1-r1', gate_status: 'review' }] }; const b = await open('admin', 1440, { 'GET /content-review/items': () => ({ configured: true, pending_count: 0, items: [x] }), 'GET /content-review/items/7': () => x }); await b.page.evaluate(() => { window.OmniQAContentReviewTab.focus(7, 'all'); return showTab('content-review'); }); await b.page.waitForSelector('.crv-pair'); assert.equal(await b.page.locator('[data-edit=start]').count(), 0);
    },
    async 'AI 出题分页：只有管理员看得到，窄屏不溢出'() {
      const { page } = await open('admin', 390, { 'GET /learning-quiz-ai': () => ({ supported: true, enabled: true, paused: null, daily: 20, used: 0, total: 0, items: [] }) }); await page.evaluate(() => showTab('learning')); await page.click('[data-hub=quiz]'); await page.waitForSelector('#learningQuizAiRoot [data-new]'); assert.ok(await page.isHidden('#learningHome')); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const u = await open('user'); await u.page.evaluate(() => showTab('learning')); assert.ok(await u.page.isHidden('[data-hub=quiz]'));
    },
    async '窄屏三个分页都不横向溢出'() { const { page } = await open('admin', 390); for (const v of ['learning', 'learning-steer', 'content-review']) { await page.evaluate((x) => showTab(x), v); await page.waitForTimeout(300); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), v); } },
  };
  let bad = 0;
  await Promise.all(Object.entries(tests).map(async ([n, f]) => { try { await f(); console.log('ok', n); } catch (e) { bad++; console.log('FAIL', n, e.message.slice(0, 700)); } }));
  await browser.close(); if (errors.length) { bad++; console.log('page errors', errors); } process.exit(bad ? 1 : 0);
})();
