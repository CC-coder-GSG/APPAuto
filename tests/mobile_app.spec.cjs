// Run: node tests/mobile_app.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// 用 Chrome 打开真实的 mobile.html / mobile.js，接口全部为桩，不接触任何业务数据。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');
const ORIGIN = 'https://omniqa.test';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const EVIL = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';

const quiz = (over = {}) => ({
  id: 7, title: '小测' + EVIL, description: EVIL, status: 'open', is_creator: false, creator_name: EVIL, question_count: 2, total_points: 5,
  results_released: false, my_submission: null, content_id: null, ...over,
  questions: [
    { id: 71, position: 1, question_type: 'single_choice', prompt: '题' + EVIL, score: 2, options: ['甲' + EVIL, '乙'] },
    { id: 72, position: 2, question_type: 'short_answer', prompt: '说明', score: 3, options: [] },
  ],
});
const item = (over = {}) => ({
  document_id: 8, audit_id: '4112db4e-01dc-48a8-8e49-4ac8b99b5878', title: '译文' + EVIL, source_title: EVIL, source_author: EVIL, source_url: 'javascript:window.pwned=1',
  translation_version: '1.0.1', gate_status: 'review', errors: [], flags: [{ code: 'NEGATION', section: 2, label: '否定可能丢失', hint: '请确认' }], review: null, siblings: [],
  sections: [{ no: 1, source: 'A', target: '甲' + EVIL, flags: [] }, { no: 2, source: 'not', target: '是', flags: [{ code: 'NEGATION', section: 2, label: '否定可能丢失', hint: '请确认' }] }], ...over,
});

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  async function open(role, api, { hash = '', native = false } = {}) {
    const page = await (await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })).newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => errors.push(e.message));
    const calls = [];
    await page.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url()), key = `${req.method()} ${url.pathname}`;
      if (url.origin !== ORIGIN) return route.abort();
      const file = url.pathname === '/mobile' ? 'mobile.html' : url.pathname.startsWith('/static/') ? url.pathname.slice(8) : null;
      if (file) return fs.existsSync(path.join(root, file)) ? route.fulfill({ contentType: TYPES[path.extname(file)], body: fs.readFileSync(path.join(root, file)) }) : route.fulfill({ status: 404 });
      calls.push({ key, body: req.postData() });
      const base = { 'GET /auth/me': { id: 3, username: 'u', display_name: '小李' + EVIL, role }, 'GET /learning/quizzes': [], 'GET /learning/contents': [], 'GET /content-review/items': { configured: true, pending_count: 1, items: [item()] } };
      let r = api[key] ?? base[key];
      if (typeof r === 'function') r = r();
      if (r === undefined) return route.fulfill({ status: 404, json: { detail: 'unexpected ' + key } });
      if (r === 'offline') return route.abort('internetdisconnected');
      return route.fulfill({ status: r.http || 200, json: r.http ? { detail: r.detail } : r });
    });
    await page.addInitScript(([n]) => { localStorage.setItem('mobile_token', 'tok'); if (n) { window.saved = []; window.AndroidApp = { openSettings() {}, downloadAttachment: (...a) => { window.saved.push(a); return true; } }; } }, [native]);
    await page.goto(`${ORIGIN}/mobile${hash}`);
    return { page, calls };
  }
  const clean = async (page) => assert.equal(await page.evaluate(() => window.pwned), undefined, '执行了不可信内容');
  const tests = {
    async '组员看不到复核，直接输入地址也不会请求'() {
      const { page, calls } = await open('user', {}, { hash: '#/review/8' });
      await page.waitForSelector('#tabbar a');
      assert.equal(await page.locator('#tabbar a').count(), 4);
      await page.waitForURL(/#\/home$/);
      assert.ok(!calls.some((c) => c.key.includes('content-review')));
      await clean(page);
    },
    async '断网交卷保留答案，已在别处交卷时转到结果'() {
      let state = 'offline', submitted = false;
      const { page, calls } = await open('user', {
        'GET /learning/quizzes/7': () => quiz(submitted ? { my_submission: { id: 1 } } : {}),
        'POST /learning/quizzes/7/submissions': () => state,
        'GET /learning/quizzes/7/my-result': { released: false, submitted_at: '2026-12-29T00:00:00', answers: [] },
      }, { hash: '#/quiz/7' });
      await page.click('.opt >> nth=0');
      await page.click('text=下一题');
      await page.fill('#a', '需要回归');
      await page.click('text=交卷');
      await page.click('#sheet .btn >> nth=1');
      await page.waitForSelector('#toast.on:has-text("答案已保存在本机")');
      await page.reload();
      assert.equal(await page.inputValue('#a'), '需要回归');
      await clean(page);
      state = { http: 409, detail: '你已经提交过' }; submitted = true;
      await page.click('text=交卷');
      await page.click('#sheet .btn >> nth=1');
      await page.waitForURL(/#\/result\/7$/);
      assert.equal(await page.evaluate(() => localStorage.getItem('draft:3:7')), null);
      const sent = JSON.parse(calls.filter((c) => c.key.startsWith('POST')).at(-1).body);
      assert.equal(sent.answers[0].answer, '甲' + EVIL);
      assert.equal(sent.answers[1].answer, '需要回归');
    },
    async '复核：不可信内容不执行，冲突时说明原因且不重复提交'() {
      let hits = 0;
      const { page, calls } = await open('admin', {
        'GET /content-review/items/8': item(),
        'POST /content-review/audits/4112db4e-01dc-48a8-8e49-4ac8b99b5878/decision': () => { hits++; return { http: 409, detail: '李四 已将此内容标为“退回”' }; },
      }, { hash: '#/review/8' });
      await page.waitForSelector('.pair.flagged');
      assert.equal(await page.locator('a[href^="javascript"]').count(), 0);
      await clean(page);
      await page.click('.actions >> text=通过');
      assert.ok(await page.locator('[data-act=save]').isDisabled());
      await page.fill('#why', '可以');
      await page.click('[data-act=save]');
      await page.waitForSelector('.err:has-text("李四")');
      assert.equal(hits, 1);
      assert.deepEqual(JSON.parse(calls.at(-1).body), { decision: 'allow', reason: '可以' });
    },
    async '修改译文：草稿留在本机，只提交改过的部分'() {
      const notes = [{ en: 'arid node', zh: '贫瘠节点', note: '注' + EVIL, origin: 'ai' }, { en: 'mutant', zh: '变异体', note: '', origin: 'glossary' }];
      let reply = { http: 409, detail: '这份译文已被处理或修改过' };
      const { page, calls } = await open('admin', {
        'GET /content-review/items/8': item({ term_notes: notes }),
        'GET /content-review/items/9': item({ document_id: 9, gate_status: 'audit_required', audit_id: null, term_notes: notes, flags: [], sections: [{ no: 1, source: 'A', target: '甲', flags: [] }] }),
        'POST /content-review/audits/4112db4e-01dc-48a8-8e49-4ac8b99b5878/revision': () => reply,
      }, { hash: '#/review/8' });
      await page.click('.pair.flagged .fix');
      await page.fill('#txt', '   ');
      await page.click('[data-act=keep]');
      await page.waitForSelector('.err:has-text("不能为空")');
      await page.fill('#txt', '不是' + EVIL);
      await page.click('[data-act=keep]');
      await page.click('.term >> nth=0');
      await page.fill('#zh', '荒芜节点');
      await page.click('[data-act=keep]');
      await page.waitForSelector('text=保存 2 处修改');
      await page.reload();
      await page.click('text=保存 2 处修改');
      await page.waitForSelector('#toast.on:has-text("已被处理")');
      assert.equal(await page.locator('text=保存 2 处修改').count(), 1, '保存失败时草稿保留');
      reply = { status: 'revised', document_id: 9, message: '已保存' };
      await page.click('text=保存 2 处修改');
      await page.waitForURL(/#\/review\/9$/);
      await page.waitForSelector('text=正在自动检查，');
      const sent = JSON.parse(calls.filter((c) => c.key.endsWith('/revision')).at(-1).body);
      assert.deepEqual(sent.edits, [{ no: 2, text: '不是' + EVIL }]);
      assert.deepEqual(sent.notes.map((n) => n.zh), ['荒芜节点', '变异体']);
      assert.ok(!('title' in sent));
      assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('rev:')).length), 0);
      await clean(page);
    },
    async '复核服务不可用时首页照常显示'() {
      const { page } = await open('admin', { 'GET /content-review/items': { http: 502, detail: 'x' }, 'GET /learning/quizzes': [quiz()] });
      await page.waitForSelector('.row .go');
      await clean(page);
    },
    async '安卓外壳内附件交给系统下载'() {
      const file = { id: 5, original_name: '讲义.pdf', file_size: 10, previewable: true, preview_kind: 'pdf' };
      const { page, calls } = await open('user', { 'GET /learning/contents': [{ id: 1, kind: 'course', title: '课', published: true, creator_name: 'a', files: [file] }] }, { hash: '#/file/5', native: true });
      await page.click('.empty .btn');
      assert.deepEqual(await page.evaluate(() => window.saved), [[5, '讲义.pdf', 'tok']]);
      assert.ok(!calls.some((c) => c.key.includes('content-files')));
    },
    async '登录过期回到登录页'() {
      const { page } = await open('user', { 'GET /auth/me': { http: 401, detail: 'x' } });
      await page.waitForSelector('#u');
      assert.match(await page.textContent('.err'), /已过期/);
      assert.equal(await page.evaluate(() => localStorage.getItem('mobile_token')), null);
    },
  };
  try {
    const results = await Promise.allSettled(Object.entries(tests).map(async ([name, run]) => { try { await run(); } catch (e) { throw new Error(`${name}\n${e.message}`); } }));
    const failed = results.filter((r) => r.status === 'rejected');
    failed.forEach((f) => console.error('FAIL', f.reason.message));
    assert.deepEqual(errors, []);
    if (failed.length) process.exitCode = 1; else console.log(`mobile app PASS (${results.length})`);
  } finally { await browser.close(); }
})();
