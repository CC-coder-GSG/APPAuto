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
      const base = { 'GET /auth/me': { id: 3, username: 'u', display_name: '小李' + EVIL, role }, 'GET /learning/quizzes': [], 'GET /learning/contents': [], 'GET /daily-articles': { configured: false, items: [] }, 'GET /content-review/items': { configured: true, pending_count: 1, items: [item()] } };
      let r = api[key] ?? base[key];
      if (typeof r === 'function') r = await r();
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
    async '四种题型都能作答并按原文提交'() {
      const questions = [
        { id: 1, position: 1, question_type: 'single_choice', prompt: '单选', score: 2, options: ['A 项', '兼容性测试（更新）'] },
        { id: 2, position: 2, question_type: 'multiple_choice', prompt: '多选', score: 2, options: [EVIL, '第二项', '第四项'] },
        { id: 3, position: 3, question_type: 'fill_blank', prompt: '平台叫 ______', score: 2, options: [] },
        { id: 4, position: 4, question_type: 'short_answer', prompt: '简答', score: 4, options: [] },
      ];
      let done = false;
      const { page, calls } = await open('user', {
        'GET /learning/quizzes/7': () => ({ ...quiz(done ? { my_submission: { id: 1 } } : {}), questions }),
        'POST /learning/quizzes/7/submissions': () => ((done = true), { id: 1 }),
        'GET /learning/quizzes/7/my-result': { released: false, submitted_at: '2026-12-29T00:00:00', answers: [] },
      }, { hash: '#/quiz/7' });
      const next = () => page.click('text=下一题');
      await page.click('.opt >> nth=1'); await next();
      await page.click('.opt >> nth=0'); await page.click('.opt >> nth=2'); await next();
      assert.match(await page.textContent('.q'), /______/);
      await page.fill('#a', 'OmniQA; Omni QA'); await next();
      await page.fill('#a', '检查边界值与兼容性');
      await page.click('text=交卷');
      await page.click('#sheet .btn >> nth=1');
      await page.waitForURL(/#\/result\/7$/);
      assert.deepEqual(JSON.parse(calls.filter((c) => c.key.startsWith('POST')).at(-1).body).answers, [
        { question_id: 1, answer: '兼容性测试（更新）' }, { question_id: 2, answer: [EVIL, '第四项'] }, { question_id: 3, answer: 'OmniQA; Omni QA' }, { question_id: 4, answer: '检查边界值与兼容性' }]);
      await clean(page);
    },
    async '成绩未公布时不露得分和答案，作者能看统计'() {
      const q = { question_id: 71, position: 1, question_type: 'single_choice', prompt: '原题' + EVIL, max_score: 2, score: 2, options: ['选项一', '选项二' + EVIL], answer: '选项二' + EVIL };
      const me = await open('user', { 'GET /learning/quizzes/7': quiz({ my_submission: { id: 1 } }), 'GET /learning/quizzes/7/my-result': { released: false, submitted_at: '2026-12-29T00:00:00', answers: [q] } }, { hash: '#/result/7' });
      await me.page.waitForSelector('.ans .opt');
      assert.deepEqual(await me.page.locator('.ans .opt .x').allTextContents(), [q.options[0], q.options[1] + ' 你选了这项']);
      assert.equal(await me.page.locator('.ans .good, .ans .wrong, .score').count(), 0);
      assert.doesNotMatch(await me.page.textContent('#app'), /参考答案|答对|答错/);
      await clean(me.page);
      const author = await open('user', { 'GET /learning/quizzes/7': quiz({ is_creator: true }), 'GET /learning/quizzes/7/stats': { submitted_count: 1, expected_count: 1, graded_count: 1, pending_count: 0, average_score: 2, questions: [{ ...q, correct_answers: ['选项一'], answered_count: 1, correct_rate: 100, answers: [] }] } }, { hash: '#/stats/7' });
      await author.page.waitForSelector('.ans .opt');
      assert.deepEqual(await author.page.locator('.ans .opt .x').allTextContents(), q.options);
      assert.equal(await author.page.locator('.ans .opt.good').count(), 1);
      assert.ok(await author.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await clean(author.page);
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
    async '运行异常：管理员首页提示并可查看，不拖慢首页，组员看不到'() {
      let release; const gate = new Promise((r) => { release = r; });
      const alerts = [{ code: 'a', level: 'error', title: '翻译程序没有响应' + EVIL, detail: '请看 Mac mini' + EVIL, since: '2026-12-30T01:00:00Z' }, { code: 'b', level: 'warn', title: '来源失败', detail: 'x', since: null }];
      const { page } = await open('admin', { 'GET /daily-articles/health': () => gate.then(() => ({ configured: true, alerts })), 'GET /learning/quizzes': [quiz()] });
      await page.waitForSelector('.row .go'); assert.equal(await page.locator('a[href="#/health"]').count(), 0, '首页先出来');
      release(); await page.waitForSelector('a[href="#/health"]'); assert.match(await page.textContent('a[href="#/health"]'), /共 2 项运行异常/);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/m-home.png` });
      await page.click('a[href="#/health"]'); await page.waitForSelector('.row .lead.bad'); assert.equal(await page.locator('.row').count(), 2); assert.match(await page.textContent('#app'), /请看 Mac mini/);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/m-health.png` });
      await clean(page);
      const u = await open('user', {}, { hash: '#/health' }); await u.page.waitForURL(/#\/home$/); assert.ok(!u.calls.some((c) => c.key.includes('/health')));
    },
    async '每日文章：署名按实际情况写'() {
      const card = (id, day) => ({ id, day, topic_id: 1, topic: '测试设计', title: `文章${id}`, minutes: 6, difficulty: 2, read: false });
      const body = (over) => ({ ...card(9, '2026-12-30'), reason: '好', url: 'https://e.com/a', source_title: 'T', author: '张三', source: 'S', license: 'CC BY 4.0', license_url: 'https://e.com/l', term_notes: [], sections: [{ zh: '正文', en: over.original ? '正文' : 'text' }], ...over });
      for (const [name, over, yes, no] of [['人工复核', {}, '经人工复核', '没有人工'], ['自动通过', { reviewed: false }, '还没有人工复核', '经人工复核'], ['中文转载', { original: true, reposted: true, reviewed: true }, '本文为中文原文，未作改动', '机器翻译'], ['自编课程', { original: true, reviewed: true }, '团队整理的课程', '机器翻译']]) {
        const { page } = await open('user', { 'GET /daily-articles/9': () => body(over) }, { hash: '#/daily/9' }); await page.waitForSelector('.credit'); const t = await page.textContent('.credit'); assert.ok(t.includes(yes) && !t.includes(no), name + t); if (over.reposted) assert.ok(t.includes('张三') && t.includes('CC BY 4.0'));
      }
    },
    async '每日文章：首页提示、按主题翻页、读到末尾才算已读'() {
      const card = (id, day, over = {}) => ({ id, day, topic_id: 1, topic: '测试设计' + EVIL, title: `文章${id}` + EVIL, source: 'S', minutes: 6, difficulty: 2, read: false, ...over });
      let read = false, fail = true;
      const list = () => ({ configured: true, today: '2026-12-30', state: 'published', publish_at: '09:00', topics: [{ id: 1, name: '测试设计', count: 2 }, { id: 2, name: '空', count: 0 }], items: [card(9, '2026-12-30', { read }), card(8, '2026-12-29')], more: true });
      const { page, calls } = await open('user', {
        'GET /daily-articles': list,
        'GET /daily-articles/9': () => ({ ...card(9, '2026-12-30', { read }), reason: EVIL, url: 'javascript:window.pwned=1', source_title: EVIL, author: EVIL, license: 'CC BY 4.0', license_url: 'https://e.com/l', term_notes: [{ en: 'a', zh: EVIL, note: EVIL }], sections: Array.from({ length: 40 }, (_, i) => ({ zh: `第${i}段${EVIL}`, en: `part ${i}` })) }),
        'POST /daily-articles/9/read': () => (fail ? { http: 502, detail: 'x' } : ((read = true), { read: true })),
      });
      await page.waitForSelector('.today');
      assert.equal(await page.locator('#tabbar a:has-text("学习") b').textContent(), '1');
      await page.click('.today');
      await page.waitForSelector('.read .md');
      const posts = () => calls.filter((c) => c.key.startsWith('POST /daily')).length;
      assert.equal(posts(), 0, '刚打开不算已读');
      assert.equal(await page.locator('.read .src').count(), 0);
      await page.click('text=对照原文');
      assert.equal(await page.locator('.read .src').count(), 40);
      assert.equal(await page.locator('a[href^="javascript"]').count(), 0);
      const bottom = () => page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await bottom();
      await page.waitForTimeout(300);
      assert.equal(posts(), 1);
      assert.equal((await page.textContent('#readState')).trim(), '', '没保存成功不能显示已读');
      fail = false;
      await page.reload();
      await page.waitForSelector('.read .md');
      await bottom();
      await page.waitForSelector('#readState:has-text("已读完")');
      await page.goto(`${ORIGIN}/mobile#/daily`);
      await page.waitForSelector('.row');
      assert.equal(await page.locator('.topics button').count(), 2, '没有文章的主题不显示');
      assert.match(await page.textContent('.row >> nth=1'), /昨天/);
      await page.click('[data-act=more]');
      await page.waitForFunction(() => document.querySelectorAll('.row').length === 4);
      await clean(page);
    },
    async '每日文章服务不可用时首页照常显示'() {
      const { page } = await open('user', { 'GET /daily-articles': { http: 502, detail: 'x' }, 'GET /learning/quizzes': [quiz()] });
      await page.waitForSelector('.row .go');
      assert.equal(await page.locator('.today').count(), 0);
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
