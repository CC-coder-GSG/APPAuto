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
  const card = (id, day, over = {}) => ({ id, day, topic_id: 1, topic: '测试设计', title: `文章${id}` + EVIL, source: 'S', minutes: 6, difficulty: 2, read: false, reason: '简介' + EVIL, ...over });
  const list = (items) => ({ configured: true, today: '2026-12-30', state: 'published', publish_at: '09:00', topics: [{ id: 1, name: '测试设计', count: items.length }], items, more: false });
  async function open(role, api, { hash = '', native = false, insets = null } = {}) {
    const page = await (await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })).newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => errors.push(e.message));
    const calls = [];
    await page.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url()), key = `${req.method()} ${url.pathname}`;
      if (url.origin !== ORIGIN) return route.abort();
      const file = url.pathname === '/mobile' ? 'mobile.html' : url.pathname.startsWith('/static/') ? url.pathname.slice(8) : null;
      if (typeof api.raw?.[key] === 'function') return api.raw[key](route);
      if (file) return fs.existsSync(path.join(root, file)) ? route.fulfill({ contentType: TYPES[path.extname(file)], body: fs.readFileSync(path.join(root, file)) }) : route.fulfill({ status: 404 });
      calls.push({ key, body: req.postData() });
      const base = { 'GET /auth/me': { id: 3, username: 'u', display_name: '小李' + EVIL, role }, 'GET /learning/quizzes': [], 'GET /learning/contents': [], 'GET /daily-articles': { configured: false, items: [] }, 'GET /content-review/items': { configured: true, pending_count: 1, items: [item()] } };
      let r = api[key] ?? base[key];
      if (typeof r === 'function') r = await r();
      if (r === undefined) return route.fulfill({ status: 404, json: { detail: 'unexpected ' + key } });
      if (r === 'offline') return route.abort('internetdisconnected');
      return route.fulfill({ status: r.http || 200, json: r.http ? { detail: r.detail } : r });
    });
    await page.addInitScript(([n, i]) => { localStorage.setItem('mobile_token', 'tok'); if (n) { window.saved = []; window.AndroidApp = { openSettings() {}, downloadAttachment: (...a) => { window.saved.push(a); return true; } }; if (i) window.AndroidApp.insets = () => i; } }, [native, insets]);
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
      await page.click('a[href="#/health"]'); await page.waitForURL(/#\/health$/); await page.waitForFunction(() => !document.querySelector('a[href="#/health"]')); await page.waitForSelector('.row .lead.bad'); assert.equal(await page.locator('.row').count(), 2); assert.match(await page.textContent('#app'), /请看 Mac mini/);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/m-health.png` });
      await clean(page);
      const u = await open('user', {}, { hash: '#/health' }); await u.page.waitForURL(/#\/home$/); assert.ok(!u.calls.some((c) => c.key.includes('/health')));
    },
    async '书的一节：显示主题、章名，能翻到相邻的一节'() {
      const near = (id) => ({ id, title: `第${id}节` + EVIL });
      const part = (id) => ({ id, day: '2026-12-30', topic_id: 7, topic: '书籍 · 入门', title: `文章${id}`, minutes: 6, difficulty: 2, read: true, source: '《某书》', original: true, reposted: true, reviewed: true, url: 'internal:books/x/1', source_title: 'T', author: '张三', license: '仅供团队内部学习，请勿外传', term_notes: [], sections: [{ zh: '正文', en: '正文' }], book: { no: id - 3, total: 60, theme: '入门' + EVIL, title: '某书', chapter: '第2章 边界' + EVIL, prev: near(id - 1), next: id < 7 ? near(id + 1) : null } });
      const { page } = await open('user', { 'GET /daily-articles/6': part(6), 'GET /daily-articles/7': part(7) }, { hash: '#/daily/6' }); await page.waitForSelector('[data-turn=next]'); const t = await page.innerText('#app'); for (const x of ['书籍', '第2章 边界', '第 3 / 60 节', '本文为书中原文，未作改动', '请勿外传']) assert.ok(t.includes(x), x + t); await clean(page);
      await page.click('[data-turn=next]'); await page.waitForURL(/#\/daily\/7$/); await page.waitForFunction(() => document.querySelectorAll('[data-turn]').length === 1); await clean(page);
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
      await page.waitForSelector('.hero-card');
      assert.equal(await page.locator('#tabbar a:has-text("学习") b').textContent(), '1');
      await page.click('.hero-card');
      await page.waitForSelector('.read .md');
      const posts = () => calls.filter((c) => c.key.startsWith('POST /daily')).length;
      assert.equal(posts(), 0, '刚打开不算已读');
      assert.equal(await page.locator('.read .src').count(), 0);
      await page.click('text=对照原文');
      assert.equal(await page.locator('.read .src').count(), 40);
      assert.equal(await page.locator('a[href^="javascript"]').count(), 0);
      const bottom = () => page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await bottom();
      for (let i = 0; i < 50 && !posts(); i++) await page.waitForTimeout(100); // 机器忙时会慢，等到发出为止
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
      assert.equal(await page.locator('.hero-card').count(), 0);
    },
    async '打不开的附件类型交给手机上的其他应用'() {
      const file = { id: 5, original_name: '讲义.pptx', file_size: 10, previewable: false, preview_kind: 'none' };
      const { page, calls } = await open('user', { 'GET /learning/contents': [{ id: 1, kind: 'course', title: '课', published: true, creator_name: 'a', files: [file] }] }, { hash: '#/file/5', native: true });
      await page.click('.empty .btn');
      assert.deepEqual(await page.evaluate(() => window.saved), [[5, '讲义.pptx', 'tok']]);
      assert.ok(!calls.some((c) => c.key.includes('content-files')));
    },
    async '推荐卡片：没读的放大图，都没有时推荐往期或最新课程'() {
      const course = { id: 4, kind: 'course', title: '课程' + EVIL, description: '说明', published: true, creator_name: 'a', files: [] };
      const cases = [
        [[card(9, '2026-12-30', { read: true }), card(8, '2026-12-30')], ['#/daily/8', '#/daily/9'], '今日文章'],
        [[card(7, '2026-12-29', { read: true }), card(6, '2026-12-28')], ['#/daily/6'], '往期推荐'],
        [[card(7, '2026-12-29', { read: true })], ['#/learn/4'], '最新内容'],
      ];
      for (const [items, want, tag] of cases) {
        const { page } = await open('user', { 'GET /daily-articles': list(items), 'GET /learning/contents': [course] });
        await page.waitForSelector('.hero-card');
        assert.deepEqual(await page.locator('.hero-card').evaluateAll((xs) => xs.map((x) => x.getAttribute('href'))), want);
        assert.match(await page.textContent('.hero-card >> nth=0'), new RegExp(tag));
        assert.equal(await page.locator('.hero-card:not(.small)').count(), 1);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await clean(page);
      }
    },
    async '术语注释：正文里点词弹气泡，每段只标第一次，代码和链接里不标'() {
      const notes = [{ en: 'test case', zh: '用例', note: '短的' }, { en: 'boundary value', zh: '测试用例', note: '长的优先' + EVIL }, { en: 'x', zh: '无注释词', note: '' }];
      const { page } = await open('user', {
        'GET /daily-articles': list([card(9, '2026-12-30')]),
        'GET /daily-articles/9': { ...card(9, '2026-12-30'), url: 'https://e.com', source_title: 'T', term_notes: notes, sections: [
          { zh: '写测试用例，再写测试用例，最后改用例。`测试用例` [测试用例](https://e.com/a) 无注释词\n\n```\n测试用例\n```', en: 'Boundary Values matter; subtest cases do not. A test case runs.' }, { zh: '# 测试用例\n\n又一段测试用例\n\n![图](https://e.com/broken.png)', en: 'none' }] },
      }, { hash: '#/daily/9' });
      await page.waitForSelector('.tm');
      assert.deepEqual(await page.locator('.md.zh .tm').allTextContents(), ['测试用例', '用例', '测试用例']);
      assert.equal(await page.locator('code .tm, a .tm, h1 .tm').count(), 0);
      await page.waitForSelector('a.noimg'); assert.equal(await page.locator('.md img').count(), 0, '加载失败的图片换成可点的说明');
      await page.click('.md.zh .tm >> nth=0');
      assert.match(await page.textContent('#pop'), /长的优先/);
      const box = await page.locator('#pop').boundingBox();
      assert.ok(box.x >= 15 && box.x + box.width <= 346, '气泡不能出屏');
      await clean(page);
      await page.click('.md.zh .tm >> nth=1');
      assert.match(await page.textContent('#pop'), /短的/); assert.equal(await page.locator('#pop').count(), 1);
      await page.click('.md.zh .tm >> nth=1'); assert.equal(await page.locator('#pop').count(), 0, '再点一次收起');
      await page.click('.md.zh .tm >> nth=0'); await page.mouse.click(180, 700); assert.equal(await page.locator('#pop').count(), 0, '点别处收起');
      await page.click('text=对照原文');
      assert.deepEqual(await page.locator('.md.en .tm').allTextContents(), ['Boundary Value', 'test case'], '英文按整词匹配，允许复数');
    },
    async '今天的总览：几个板块各几篇，点板块跳过去，休息日说明原因'() {
      const D = '2026-12-30', T = (id, name, count, coming) => ({ id, name: name + EVIL, count, coming }), more = { rest_name: null, next_day: '2027-01-04' };
      const { page } = await open('user', { 'GET /daily-articles': { ...list([card(9, D, { read: true }), card(8, D), card(7, D, { topic_id: 5, topic: '测量' }), card(6, D, { topic_id: 5, topic: '测量' }), card(3, '2026-12-29')]), ...more, today_topics: [T(1, '设计', 2, 0), T(5, '测量', 2, 0), T(6, 'AI', 0, 1)] } });
      await page.waitForSelector('.today'); await clean(page); const t = (await page.locator('.today').innerText()).replace(/\s+/g, ' '); assert.ok(t.includes('今天 5 篇 约 24 分钟，还有 3 篇没读，还有 1 篇会陆续发布'), t); assert.deepEqual(await page.locator('.today b').allTextContents(), ['2', '2', '1']);
      assert.deepEqual(await page.locator('.hero-card').evaluateAll((xs) => xs.map((x) => x.hash + (x.classList.contains('small') ? '' : '大'))), ['#/daily/8大', '#/daily/9', '#/daily/7', '#/daily/6']); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.click('.today button >> nth=1'); await page.waitForFunction(() => { const y = document.querySelector('#topic5').getBoundingClientRect().top; return y > 0 && y < 200; });
      const rest = await open('user', { 'GET /daily-articles': { ...list([card(3, '2026-12-29')]), ...more, state: 'rest_day', rest_name: '元旦', today_topics: [] } }); await rest.page.waitForSelector('.hint:has-text("元旦假期，下次 1月4日 周一 推送")');
    },
    async '新内容自动出现：不用切换页面，正在输入时不打断'() {
      let items = [card(8, '2026-12-29')], pending = 1, down = false;
      const more = () => (down ? { http: 502, detail: 'x' } : { configured: true, pending_count: pending, items: Array.from({ length: pending }, (_, i) => item({ document_id: 8 + i })) });
      const { page, calls } = await open('admin', { 'GET /daily-articles': () => list(items), 'GET /content-review/items': more, 'GET /learning/contents': [{ id: 1, kind: 'course', title: '课', published: true, creator_name: 'a', files: [] }] });
      const wake = () => page.evaluate(() => { const real = Date.now; Date.now = () => real() + 60000; document.dispatchEvent(new Event('visibilitychange')); Date.now = real; });
      await page.waitForSelector('a[href="#/daily/8"]');
      const before = calls.length; await wake(); await page.waitForTimeout(300);
      assert.ok(calls.length > before, '回到前台时会取一次');
      items = [card(9, '2026-12-30'), ...items]; pending = 3; await wake();
      await page.waitForSelector('.hero-card[href="#/daily/9"]');
      await page.waitForSelector('#toast.on:has-text("今日文章到了")');
      assert.equal(await page.textContent('#tabbar a:has-text("管理") b'), '3');
      await page.click('#tabbar a:has-text("管理")'); await page.waitForFunction(() => document.querySelectorAll('a[href^="#/review/"]').length === 3);
      pending = 4; await wake(); await page.waitForFunction(() => document.querySelectorAll('a[href^="#/review/"]').length === 4);
      down = true; await wake(); await page.waitForTimeout(300);
      assert.equal(await page.locator('a[href^="#/review/"]').count(), 4, '服务断开时保留现有内容'); down = false;
      await page.click('#tabbar a:has-text("学习")'); await page.waitForSelector('#q'); await page.waitForTimeout(200); await page.fill('#q', '课');
      items = [card(10, '2026-12-30'), ...items]; await wake(); await page.waitForFunction(() => document.querySelector('#tabbar a:nth-child(2) b')?.textContent === '2');
      assert.equal(await page.inputValue('#q'), '课'); assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
      await clean(page);
    },
    async 'PPT 和 PDF 在 App 内逐页显示，坏文件给出去处'() {
      const pdf = (pages) => { const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages}/Kids[${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(' ')}]>>`, ...Array.from({ length: pages }, () => '<</Type/Page/Parent 2 0 R/MediaBox[0 0 320 180]>>')]; let out = '%PDF-1.4\n'; const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return p; }); const x = out.length; return Buffer.from(`${out}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`); };
      const file = (id, name, kind) => ({ id, original_name: name, file_size: 2048, previewable: kind !== 'none', preview_kind: kind });
      const { page, calls } = await open('user', {
        'GET /learning/contents': [{ id: 1, kind: 'course', title: '课', published: true, creator_name: 'a', files: [file(5, '课件.pptx', 'pdf'), file(6, '坏.pdf', 'pdf'), file(7, '转不了.ppt', 'pdf'), file(8, '表.csv', 'none')] }],
        'GET /learning/content-files/7/preview': { http: 409, detail: '这个文件暂时不能在线预览，请下载查看' },
        raw: { 'GET /learning/content-files/5/preview': (r) => r.fulfill({ contentType: 'application/pdf', body: pdf(12) }), 'GET /learning/content-files/6/preview': (r) => r.fulfill({ contentType: 'application/pdf', body: 'broken' }), 'GET /learning/content-files/8/download': (r) => r.fulfill({ contentType: 'text/csv', body: `a,b\n${EVIL}` }) },
      }, { hash: '#/learn/1', native: true });
      await page.click('.row:has-text("课件.pptx")'); await page.waitForSelector('.pg canvas');
      assert.equal(await page.locator('.pg').count(), 12);
      assert.ok(await page.locator('.pg canvas').count() < 12, '只画附近几页');
      assert.equal((await page.textContent('#pageNo')).trim(), '1 / 12');
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight)); await page.waitForFunction(() => document.querySelector('#pageNo').textContent.startsWith('12'));
      const w = () => page.locator('.pg >> nth=0').evaluate((x) => x.clientWidth), was = await w(); await page.click('[aria-label="放大"]'); assert.ok(await w() > was * 1.2);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '放大后页面本身不横向滚动');
      for (const [id, text] of [[6, /损坏或加了密码/], [7, /暂时不能在线预览/]]) { await page.goto(`${ORIGIN}/mobile#/file/${id}`); await page.waitForSelector('.empty .btn'); assert.match(await page.textContent('.empty'), text); }
      await page.goto(`${ORIGIN}/mobile#/file/8`); await page.waitForSelector('.plain'); assert.match(await page.textContent('.plain'), /a,b/);
      assert.ok(!calls.some((c) => c.key === 'GET /learning/content-files/8/preview'));
      await clean(page);
    },
    async '外壳安全区：新外壳按实际尺寸避让，旧外壳不重复留边'() {
      for (const [insets, want] of [['38.50,0.00,16.00,0.00', '38.5px'], [null, '0px']]) {
        const { page } = await open('user', { 'GET /daily-articles': list([card(9, '2026-12-30')]) }, { native: true, insets });
        await page.waitForSelector('.hero-card');
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#veil')).height), want);
      }
    },
    async '卡片样式：同主题连续 14 篇画面都不同，没有新文章时每天换一篇往期推荐'() {
      const { page } = await open('user', { 'GET /daily-articles': list(Array.from({ length: 6 }, (_, i) => card(20 + i, '2026-12-2' + (9 - i)))) });
      await page.waitForSelector('.hero-card');
      const got = await page.evaluate(() => ({ known: [[0, 1], [1, 435], [3, 8], [6, 10], [9, -3]].map(([t, id]) => { const l = TopicArt.look(t, id); return [l.scene, l.ink, l.layout]; }), scenes: new Set(Array.from({ length: 14 }, (_, i) => TopicArt.look(1, 100 + i).scene)).size }));
      assert.deepEqual(got, { known: [[8, 1, 1], [8, 4, 0], [1, 10, 2], [11, 19, 1], [4, 1, 0]], scenes: 14 });
      const seen = new Set();
      for (let d = 0; d < 3; d++) { seen.add(await page.evaluate((n) => { const real = Date.now; Date.now = () => real() + n * 864e5; dispatchEvent(new HashChangeEvent('hashchange')); return new Promise((r) => setTimeout(() => { Date.now = real; r(document.querySelector('.hero-card').getAttribute('href')); }, 250)); }, d)); }
      assert.equal(seen.size, 3, '三天推荐三篇不同的');
    },
    async '学习安排：组员进不去，管理员能排序，忙时不重复提交'() {
      const u = await open('user', {}, { hash: '#/steer' }); await u.page.waitForURL(/#\/home$/); assert.ok(!u.calls.some((c) => c.key.includes('steer')));
      let queue = [1, 2, 3], per = 1, release; const names = { 1: '甲' + EVIL, 2: '乙', 3: '丙' };
      const steer = () => ({ configured: true, supported: true, enabled: false, publish_at: '09:00', per_day: per, version: 'v1', auto: { score: null, marks: 0, set_by: null, unseen: 0, pending: [] }, days: null, grading: { graded: 5, waiting: 0, enabled: true, paused: null },
        queue: queue.map((id) => ({ id, article_id: id * 10, topic_id: 1, direction_id: 5, title: names[id], level: 2, minutes: 6, source: 'S' + EVIL, stage: 'ready', auto: false, picked_by: null })),
        topics: [{ id: 1, name: '测试设计' + EVIL, active: true, total: 3, fit: 3, next_level: 2, level_min: 1, level_max: 5, allow_code: true, directions: [], version: 't1', steered_by: null, levels: [1, 2, 3, 4, 5].map((level) => ({ level, left: 1, published: 0 })), options: [{ id: 5, name: '用例设计' + EVIL, hint: '', left: 3 }], recommended: [] }] });
      const { page, calls } = await open('admin', { 'GET /learning-steer': steer,
        'PUT /learning-steer/queue': () => new Promise((r) => { release = () => { queue = [2, 1, 3]; r({}); }; }) }, { hash: '#/steer' });
      await page.waitForSelector('[data-act=queue]'); assert.equal(await page.locator('.cal, a[href="#/steer/week"]').count(), 0, 'QA Learn 没升级时不显示做不了的操作'); await clean(page);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const order = () => page.locator('.row.two .h').allTextContents();
      await page.locator('[data-act=queue]').nth(1).click(); await page.click('#sheet [data-pick=up]');
      await page.locator('[data-act=queue]').nth(0).click({ force: true }).catch(() => {});
      await page.waitForTimeout(150); if (await page.locator('#sheet [data-pick=down]').count()) await page.click('#sheet [data-pick=down]');
      await page.waitForTimeout(150); assert.equal(calls.filter((c) => c.key === 'PUT /learning-steer/queue').length, 1, '上一步没完成时不再发');
      release(); await page.waitForSelector('#toast.on:has-text("顺序已更新")');
      assert.deepEqual(JSON.parse(calls.find((c) => c.key === 'PUT /learning-steer/queue').body), { ids: [2, 1, 3], base: [1, 2, 3] });
      assert.match((await order())[0], /乙/);
      await clean(page);
    },
    async '疑似重复：留一篇或都留，推送过的不能去掉；门槛带预览且不覆盖别人的设置'() {
      const side = (id, over = {}) => ({ article_id: id, title: 'T' + id + EVIL, title_zh: '标题' + id + EVIL, summary: '简介' + EVIL, source: 'S' + EVIL, url: 'javascript:window.pwned=1', published_at: '2026-01-02', topic_id: 1, level: 1, minutes: 6, issue: null, ...over });
      const d = { configured: true, supported: true, enabled: true, per_day: 1, version: 'v', queue: [], topics: [], grading: { graded: 5, waiting: 0, enabled: true, paused: null }, auto: { score: null, marks: 0, set_by: null, unseen: 0, pending: [] }, similar: { enabled: true, threshold: 88, paused: null, pending: 2, stuck: 0, indexed: 5, articles: 5 } };
      let items = [{ similarity: 94.1, decision: null, keep: null, decided_by: null, version: '', a: side(1), b: side(2) }, { similarity: 90, decision: null, keep: null, decided_by: null, version: '', a: side(3, { issue: 'published' }), b: side(4, { summary: null, excerpt: 'Start' + EVIL }) }], reply = { http: 409, detail: '刚刚有别人改过' };
      const { page, calls } = await open('admin', { 'GET /learning-steer': () => d, 'GET /learning-steer/similar': () => ({ total: items.length, items, bands: [{ from: 85, count: 16 }, { from: 88, count: 2 }] }), 'POST /learning-steer/similar/decide': () => reply, 'PUT /learning-steer/similar/threshold': () => reply }, { hash: '#/steer' }), last = () => JSON.parse(calls.filter((c) => !c.key.startsWith('GET')).at(-1).body);
      const row = page.locator('a[href="#/steer/similar"]'); await row.waitFor(); assert.ok((await row.innerText()).includes('2 组')); await row.click(); await page.waitForSelector('.list.sim');
      const t = (await page.innerText('#app')).replace(/\s+/g, ' '); for (const x of ['相似度 94.1%', '标题1', 'Start', '推送过', '不能去掉', '待判断']) assert.ok(t.includes(x), x); await clean(page); assert.ok(await page.isDisabled('[data-act=keep][data-id="4"]')); assert.ok(await page.isEnabled('[data-act=keep][data-id="3"]'));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '不能横向溢出');
      const sent = (k) => page.waitForFunction(() => !document.querySelector('[disabled][data-act=both]')).then(() => { assert.equal(calls.filter((c) => !c.key.startsWith('GET')).length, k); });
      await page.click('[data-act=keep][data-id="2"]'); await page.waitForTimeout(400); await sent(1); assert.deepEqual(last(), { a: 1, b: 2, decision: 'duplicate', keep: 2, version: '' }); assert.equal(await page.locator('.list.sim').count(), 2, '没成功就还在');
      reply = {}; items = items.slice(1); d.similar = { ...d.similar, pending: 1 }; await page.click('[data-act=both][data-i="1"]'); await page.waitForFunction(() => document.querySelectorAll('.list.sim').length === 1); await sent(2); assert.deepEqual(last(), { a: 3, b: 4, decision: 'different', keep: null, version: '' });
      items = [{ ...items[0], decision: 'duplicate', keep: 3, decided_by: '王敏' + EVIL, version: '7' }]; await page.click('[data-v=decided]'); await page.waitForSelector('.sim .gone'); const g = (await page.innerText('#app')).replace(/\s+/g, ' '); for (const x of ['判为重复', '王敏', '已去掉', '恢复，两篇都留']) assert.ok(g.includes(x), x); await clean(page); assert.equal(await page.locator('.sim [data-act=read]').count(), 1, '去掉的不能再打开正文');
      await page.click('a[href="#/steer/similar/rule"]'); await page.waitForSelector('#sim'); await page.waitForFunction(() => document.querySelector('.sec h2').textContent.includes('现在有 2 组')); await page.selectOption('#sim', '85'); assert.ok((await page.innerText('.sec h2')).includes('16 组'));
      reply = { http: 409, detail: '刚刚有别人改过' }; d.similar = { ...d.similar, threshold: 90 }; await page.click('[data-act=save]'); await page.waitForSelector('[data-act=latest]'); assert.deepEqual(last(), { threshold: 85, base: 88 }); assert.ok(await page.isDisabled('[data-act=save]')); await page.click('[data-act=latest]'); assert.equal(await page.inputValue('#sim'), '90');
      reply = {}; await page.click('[data-act=flip]'); await page.click('[data-act=save]'); await page.waitForURL(/similar$/); assert.deepEqual(last(), { threshold: null, base: 90 });
    },
    async '推送日历：按天加减、恢复；每周安排；两边都不覆盖别人的改动'() {
      const week0 = { 1: { 1: 1, 5: 1 }, 2: { 1: 2 } }, topic = (id, name, total = 3) => ({ id, name: name + EVIL, active: true, total, fit: total, next_level: 2, level_min: 1, level_max: 5, allow_code: true, directions: [], version: 't', steered_by: null, levels: [], options: [], recommended: [] });
      const art = (id, topic_id, day) => ({ id, article_id: id * 10, topic_id, title: 'Q' + id + EVIL, level: 2, minutes: 6, source: 'S', stage: 'ready', auto: false, picked_by: null, day });
      const cal = Array.from({ length: 35 }, (_, i) => { const t = new Date(Date.UTC(2027, 0, 1 + i)); return { day: t.toISOString().slice(0, 10), slots: i < 3 ? {} : week0[t.getUTCDay()] || {}, own: false, version: '', set_by: null, name: i < 3 ? '元旦' : null, work: false, done: {} }; });
      const d = { configured: true, supported: true, enabled: true, publish_at: '09:00', per_day: 2, version: 'v1', auto: { score: null, marks: 0, set_by: null, unseen: 0, pending: [] }, grading: { graded: 5, waiting: 0, enabled: true, paused: null }, week: week0, week_version: '7', week_set_by: '王敏' + EVIL, calendar: cal, queue: [art(1, 1, '2027-01-04'), art(2, 1, '2027-01-05'), art(3, 5, '2027-01-04'), art(4, 3, null)], topics: [topic(1, '测试设计'), topic(3, '接口'), topic(4, '移动端', 0), topic(5, '测量')] };
      let reply = {}; const { page, calls } = await open('admin', { 'GET /learning-steer': () => d, 'PUT /learning-steer/days/2027-01-04': () => reply, 'PUT /learning-steer/week': () => reply, 'PUT /learning-steer/queue': {} }, { hash: '#/steer' }), body = () => JSON.parse(calls.filter((c) => c.key.startsWith('PUT')).at(-1).body);
      await page.waitForSelector('.cal'); await clean(page); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert.equal(await page.locator('.cal a').count(), 35);
      const main = (await page.locator('#app').innerText()).replace(/\s+/g, ' '); for (const x of ['下次 1月4日', '周一、周二推送，节假日不推', '元旦', '1月4日 周一 2 篇，约 12 分钟', '1月5日 周二 1 篇，约 6 分钟，还差 1 篇', '还没有排到日子']) assert.ok(main.includes(x), x + main);
      await page.locator('[data-act=queue][data-id="2"]').click(); await page.click('#sheet [data-pick=up]'); await page.waitForSelector('#toast.on:has-text("顺序已更新")'); assert.deepEqual(body(), { ids: [2, 1, 3, 4], base: [1, 2, 3, 4] }, '只在本板块里换');
      await page.click('.cal a[href="#/steer/day/2027-01-04"]'); await page.waitForSelector('[data-act=slot]'); await clean(page); const step = (id, n) => page.locator(`[data-act=slot][data-id="${id}"][data-d="${n}"]`);
      assert.ok(await step(4, 1).isDisabled(), '没有文章的板块加不了'); await step(1, 1).click(); await step(5, -1).click(); assert.equal(calls.filter((c) => c.key.includes('/days/')).length, 0, '没点保存不提交');
      reply = { http: 409, detail: '刚刚有别人改过' }; cal[3].version = '9'; await page.click('[data-act=save]'); await page.waitForSelector('.err:has-text("别人改过这一天")'); assert.deepEqual(body(), { slots: { 1: 2 }, version: '' }); assert.ok(await page.locator('[data-act=save]').isDisabled());
      await page.click('[data-act=reset]'); reply = {}; await page.click('[data-act=off]'); await page.waitForSelector('#toast.on:has-text("这天不推送")'); assert.deepEqual(body(), { slots: {}, version: '9' });
      Object.assign(cal[3], { own: true, slots: {}, version: '10', set_by: '王敏' + EVIL }); await page.goBack(); await page.waitForSelector('.cal'); await page.click('.cal a[href="#/steer/day/2027-01-04"]'); await page.click('[data-act=week]'); await page.waitForSelector('#toast.on:has-text("恢复每周安排")'); assert.deepEqual(body(), { slots: null, version: '10' }); await clean(page);
      await page.goBack(); await page.click('a[href="#/steer/week"]'); await page.waitForSelector('.wk'); await clean(page); await page.click('[data-act=wd][data-k="2"]'); await step(1, -1).click(); await step(1, -1).click(); await page.click('[data-act=wd][data-k="1"]'); await step(3, 1).click(); await page.click('[data-act=copy]'); assert.deepEqual(await page.locator('.wk b').allTextContents(), ['3', '3', '3', '3', '3', '休', '休']); await page.click('[data-act=wd][data-k="6"]'); await step(1, 1).click();
      const w = { 1: 1, 3: 1, 5: 1 }; await page.click('[data-act=save]'); await page.waitForSelector('#toast.on:has-text("每周安排已保存")'); assert.deepEqual(body(), { week: { 1: w, 2: w, 3: w, 4: w, 5: w, 6: { 1: 1 } }, version: '7' }); await page.waitForSelector('.cal');
    },
    async '说明图标：点开才显示，再点或点别处收起，不拨动开关，也不抢输入框的焦点'() {
      const alerts = [{ code: 'a', level: 'warn', title: '难度分级失败', detail: '不影响选文' + EVIL, since: null }, { code: 'b', level: 'error', title: '翻译失败', detail: '请检查工作流', since: null }];
      const { page } = await open('admin', { 'GET /daily-articles/health': { configured: true, alerts }, 'GET /learning-steer': () => ({ configured: true, supported: true, enabled: false, per_day: 1, version: 'v1', queue: [], topics: [], auto: { score: 85, marks: 1, set_by: '王敏' + EVIL, unseen: 0, pending: [] } }) }, { hash: '#/health' });
      await page.waitForSelector('.row .tip'); assert.equal(await page.locator('.row .tip').count(), 1, '错误的处理办法直接显示，不收起来');
      let text = await page.innerText('#app'); assert.ok(text.includes('请检查工作流') && !text.includes('不影响选文'));
      const box = await page.locator('.row').first().boundingBox(); assert.ok(box.height <= 66, '图标不撑高所在的行');
      await page.click('.tip'); assert.match(await page.innerText('#pop'), /不影响选文<img/); await clean(page);
      await page.click('.tip'); assert.equal(await page.locator('#pop').count(), 0); await page.click('.tip'); await page.mouse.click(200, 700); assert.equal(await page.locator('#pop').count(), 0);
      await page.focus('.tip'); await page.keyboard.press('Enter'); assert.equal(await page.locator('#pop').count(), 1); await page.keyboard.press('Escape'); assert.equal(await page.locator('#pop').count(), 0);
      await page.evaluate(() => { location.hash = '#/steer/auto'; }); await page.waitForSelector('#score'); const sw = page.locator('[data-act=flip]'), size = await sw.locator('.switch').boundingBox(); assert.deepEqual([size.width, size.height], [50, 30]);
      assert.equal(await page.locator('.hint').count(), 0); await page.click('.nav .tip'); assert.match(await page.innerText('#pop'), /不代表译得准/); await page.keyboard.press('Escape');
      await page.click('.tipped .tip'); assert.match(await page.innerText('#pop'), /由 王敏<img/); assert.equal(await sw.getAttribute('aria-checked'), 'true', '看说明不拨动开关'); await page.keyboard.press('Escape');
      const at = await page.locator('.tipped .h').boundingBox(); await page.mouse.click(at.x + 4, at.y + 8); assert.equal(await sw.getAttribute('aria-checked'), 'false', '点标题仍能拨动开关'); await clean(page);
      assert.deepEqual(await page.$$eval('label', (a) => a.filter((l) => l.control?.matches('.tip')).length), 0, '点标题不会点到图标');
      await page.close();
    },
    async '自动通过：关闭时明确提交空分数，别人改过时不覆盖'() {
      let version = 'v1';
      const { page, calls } = await open('admin', { 'GET /learning-steer': () => ({ configured: true, supported: true, enabled: false, per_day: 1, version, queue: [], topics: [], auto: { score: 85, marks: 1, set_by: '王敏' + EVIL, unseen: 0, pending: [{ title: '够分' + EVIL, score: 90, marks: 0, why: null, document_id: 1 }, { title: '自编', score: 99, marks: 0, why: 'lesson', document_id: 2 }] } }),
        'PUT /learning-steer/auto': () => ({}) }, { hash: '#/steer/auto' });
      await page.waitForSelector('#score'); await clean(page);
      assert.match(await page.textContent('#app'), /待复核的有 1 篇会直接通过/); assert.match(await page.getAttribute('.sec [data-tip]', 'data-tip'), /^另有 1 篇始终要你复核/);
      await page.click('[data-act=flip]');
      await page.click('[data-act=save]'); await page.waitForSelector('#toast.on:has-text("已关闭自动通过")');
      const sent = JSON.parse(calls.find((c) => c.key === 'PUT /learning-steer/auto').body); assert.equal(sent.score, null); assert.equal(sent.version, 'v1');
    },
    async '出题：缺内容时说明，草稿留在本机，保存的格式与网页端一致'() {
      const { page, calls } = await open('user', { 'POST /learning/quizzes': () => ({ id: 30 }), 'GET /learning/quizzes/30': quiz({ id: 30, is_creator: true, status: 'draft' }) }, { hash: '#/quiz/new/edit' });
      await page.waitForSelector('#t'); await page.fill('#t', '新答题');
      const add = async (k) => { await page.click('[data-act=add]'); await page.click(`#sheet [data-pick=${k}]`); await page.waitForSelector('#prompt'); };
      await add('single_choice'); await page.click('[data-act=done]'); assert.match(await page.textContent('.err'), /请填写题干/);
      await page.fill('#prompt', '题' + EVIL); await page.fill('[data-o="0"]', '甲'); await page.fill('[data-o="1"]', '乙' + EVIL); await page.locator('[data-act=right]').nth(1).click();
      await page.reload(); await page.waitForSelector('#prompt'); assert.equal(await page.inputValue('#prompt'), '题' + EVIL, '刷新后草稿还在'); await page.click('[data-act=done]'); await page.waitForSelector('#t'); assert.equal(await page.inputValue('#t'), '新答题');
      await add('fill_blank'); await page.fill('#prompt', '空 ______'); await page.fill('[data-r="0"]', '401'); await page.selectOption('#fill', 'contains'); await page.click('[data-act=done]'); await page.waitForSelector('#t');
      await clean(page); await page.click('[data-act=save]'); await page.waitForURL(/#\/stats\/30$/);
      const sent = JSON.parse(calls.find((c) => c.key === 'POST /learning/quizzes').body);
      assert.equal(sent.title, '新答题'); assert.deepEqual(sent.questions.map((q) => [q.question_type, q.options, q.correct_answers]), [['single_choice', ['甲', '乙' + EVIL], ['乙' + EVIL]], ['fill_blank', [], ['401']]]);
      assert.equal(sent.questions[1].fill_grading_mode, 'contains');
      assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => localStorage.getItem(k)?.includes('新答题')).length), 0, '保存后清掉草稿');
      await clean(page);
    },
    async '批阅：没给分不能保存，超出满分被拦下'() {
      const sheet = { id: 5, username: '小王' + EVIL, status: 'submitted', submitted_at: '2026-12-29T00:00:00', total_score: null, is_preview: false, answers: [{ question_id: 72, position: 1, question_type: 'short_answer', prompt: '说明' + EVIL, max_score: 3, options: [], answer: '我的' + EVIL, awarded_score: null, reviewer_comment: null, is_correct: null }] };
      const { page, calls } = await open('user', { 'GET /learning/quizzes/7': quiz({ is_creator: true, status: 'closed' }), 'GET /learning/quizzes/7/submissions': [sheet], 'GET /learning/quizzes/7/stats': { submitted_count: 1, expected_count: 1, graded_count: 0, questions: [] }, 'PUT /learning/quizzes/7/submissions/5/grade': {} }, { hash: '#/stats/7/sub/5' });
      await page.waitForSelector('#sum'); await clean(page);
      await page.locator('[data-act=save]').last().click(); assert.match(await page.textContent('.err'), /还没有给分/);
      await page.fill('.mark-row input', '4'); await page.locator('[data-act=save]').last().click(); assert.match(await page.textContent('.err'), /0 到 3/);
      assert.ok(!calls.some((c) => c.key.startsWith('PUT')));
      await page.fill('.mark-row input', '2.5'); await page.locator('[data-act=save]').last().click(); await page.waitForSelector('#toast.on:has-text("批阅已保存")');
      const g = JSON.parse(calls.find((c) => c.key.startsWith('PUT')).body).grades[0]; assert.equal(g.question_id, 72); assert.equal(g.awarded_score, 2.5);
    },
    async '各板块准备情况、评估篇数、补推、撤下与恢复'() {
      const topic = (id, name) => ({ id, name: name + EVIL, active: true, total: 3, fit: 3, next_level: 2, level_min: 1, level_max: 5, allow_code: true, directions: [], version: 't', steered_by: null, levels: [], options: [], recommended: [], evaluation: { daily: 10, used: 4, waiting: 8 } });
      const cal = Array.from({ length: 35 }, (_, i) => ({ day: new Date(Date.UTC(2027, 0, 4 + i)).toISOString().slice(0, 10), slots: i ? {} : { 1: 1, 5: 1 }, own: false, version: '', set_by: null, name: null, work: false, done: i ? {} : { 1: 1 }, closed: i ? {} : { 1: { want: 1, sent: 1 }, 5: { want: 1, sent: 0 } } }));
      const d = { configured: true, supported: true, enabled: false, publish_at: '09:00', per_day: 2, version: 'v1', eval_cap: 30, eval_reserve: 10, gaps: [{ topic_id: 1, day: '2027-01-05', want: 1, ready: 1, reviewing: 0, working: 0, held: 0 }, { topic_id: 5, day: '2027-01-05', want: 2, ready: 0, reviewing: 1, working: 0, held: 2 }], auto: { score: null, marks: 0, set_by: null, unseen: 0, pending: [] }, grading: { graded: 5, waiting: 0, enabled: true, paused: null }, week: {}, week_version: '', week_set_by: null, calendar: cal, queue: [], topics: [topic(1, '测试设计'), topic(5, '测量')] };
      const old = { id: 3, day: '2027-01-04', topic_id: 1, article_id: 30, document_id: 40, title: '推过' + EVIL, source: 'S' + EVIL, original: false, reviewed: true, withdrawn: false, can_restore: false, withdrawn_by: null, reason: null, revision: null }, off = () => Object.assign(old, { withdrawn: true, can_restore: true, withdrawn_by: '王敏' + EVIL, reason: '内容过时' + EVIL });
      const { page, calls } = await open('admin', { 'GET /learning-steer': () => d, 'PUT /learning-steer/days/2027-01-04': {}, 'PUT /learning-steer/topics/5': {}, 'GET /learning-steer/candidates': { total: 0, items: [] }, 'GET /learning-steer/published': () => ({ total: 1, items: [old] }), 'POST /learning-steer/published/3/withdraw': () => (off(), {}), 'POST /learning-steer/published/3/restore': () => (Object.assign(old, { withdrawn: false, can_restore: false }), {}) }, { hash: '#/steer' });
      const body = () => JSON.parse(calls.filter((c) => /^(PUT|POST)/.test(c.key)).at(-1).body), text = async () => (await page.locator('#app').innerText()).replace(/\s+/g, ' ');
      await page.waitForSelector('.cal'); let t = await text(); for (const x of ['各板块准备情况', '已备好', '没有文章', '1 篇等你复核，2 篇等你判断是否重复']) assert.ok(t.includes(x), x + t); await clean(page);
      await page.click('.cal a[href="#/steer/day/2027-01-04"]'); await page.waitForSelector('[data-act=late]'); assert.ok((await text()).includes('已跳过：测量')); await page.click('[data-act=late]'); await page.waitForSelector('#toast.on:has-text("补推")'); assert.deepEqual(body(), { slots: { 1: 1, 5: 1 }, version: '' });
      await page.goBack(); await page.click('.list > a[href="#/steer/topic/5"]:last-child'); await page.waitForSelector('a[href="#/steer/topic/5/way"]'); assert.ok((await text()).includes('还有 8 篇没评估过 4 / 10')); await page.click('a[href="#/steer/topic/5/way"]'); await page.waitForSelector('#eval_daily'); assert.equal(await page.locator('#eval_daily option').count(), 21, '另一个板块占了 10 篇');
      await page.selectOption('#eval_daily', '15'); await page.click('[data-act=save]'); await page.waitForSelector('#toast.on:has-text("方向已保存")'); assert.equal(body().eval_daily, 15);
      await page.goto(`${ORIGIN}/mobile#/steer/sent`); await page.waitForSelector('[data-act=sent]'); await clean(page); await page.click('[data-act=sent]'); await page.click('#sheet [data-pick=off]'); await page.waitForSelector('#why'); assert.ok(await page.isDisabled('[data-act=save]')); await page.click('.chips button >> nth=1'); await page.click('[data-act=save]');
      await page.waitForSelector('.h.gone'); assert.deepEqual(body(), { reason: '内容过时' }); t = await text(); assert.ok(t.includes('已撤下') && t.includes('王敏')); await clean(page); await page.click('[data-act=sent]'); await page.click('#sheet [data-pick=back]'); await page.waitForSelector('.h.gone', { state: 'detached' }); assert.ok(calls.some((c) => c.key === 'POST /learning-steer/published/3/restore'));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
    async 'AI 出题：选文章、逐题挑选、导入为草稿'() {
      const base = { configured: true, supported: true, enabled: true, publish_at: '09:00', per_day: 1, version: 'v', gaps: [], auto: null, grading: { graded: 1, waiting: 0, enabled: true, paused: null }, queue: [], topics: [] };
      const q = (id, over = {}) => ({ id, kind: 'single_choice', prompt: '题干' + id + EVIL, options: ['甲' + EVIL, '乙'], answers: ['乙'], explanation: '解析' + EVIL, evidence: '依据' + EVIL, ...over });
      let sid = '', used = null, fail = true; const set = () => ({ id: sid, title: '第一周' + EVIL, articles: 1, waiting: 0, failed: 0, questions: 2, members: 6, finished: 6, created_by: '王敏', quiz: used, parts: [{ call_id: 1, title: '甲' + EVIL, status: 'done', rejected: ['重复'], questions: [q(11), q(12, { kind: 'fill_blank', options: [], answers: ['边界值' + EVIL] })] }] });
      const api = { 'GET /learning-steer': base, 'GET /learning-quiz-ai': () => ({ supported: true, enabled: true, paused: null, daily: 20, used: 1, total: sid ? 1 : 0, items: sid ? [set()] : [] }), 'GET /learning-quiz-ai/articles': { members: 6, total: 2, items: [{ id: 1, day: '2027-01-05', topic_id: 1, title: '甲' + EVIL, questions: 0, read_count: 6 }, { id: 2, day: '2027-01-04', topic_id: 1, title: '乙' + EVIL, questions: 4, read_count: 2 }] }, 'POST /learning-quiz-ai': () => (fail ? { http: 502, detail: '没有收到回音' } : {}) };
      const { page, calls } = await open('admin', api, { hash: '#/steer' }), posts = () => calls.filter((c) => c.key.startsWith('POST')).map((c) => JSON.parse(c.body)), text = async () => (await page.locator('#app').innerText()).replace(/\s+/g, ' ');
      await page.click('a[href="#/steer/quiz"]'); await page.click('[data-act=newSet]'); await page.waitForSelector('#q-title'); assert.equal(await page.inputValue('#q-title'), '1月5日测验'); await clean(page); assert.ok(await page.isDisabled('[data-act=save]')); assert.ok((await text()).includes('出过 4 道'));
      await page.click('[data-act=pick][data-id="1"]'); await page.click('[data-act=kind][data-id=multiple_choice]'); await page.selectOption('#q-per', '2'); await page.fill('#q-title', '第一周'); assert.ok((await text()).includes('调用 AI 1 次，今天还能用 19 次'));
      await page.click('[data-act=save]'); await page.waitForSelector('#toast.on:has-text("没有收到回音")'); sid = posts()[0].set_id; api[`GET /learning-quiz-ai/${sid}`] = set; api[`POST /learning-quiz-ai/${sid}/use`] = () => { used = { id: 9, title: '第一周', status: 'draft', creator_id: 3 }; return { quiz_id: 9 }; }; fail = false;
      await page.click('[data-act=save]'); await page.waitForSelector('.ans'); assert.deepEqual(posts()[0], posts()[1], '重试用同一个编号'); assert.deepEqual({ ...posts()[1], set_id: 0 }, { set_id: 0, title: '第一周', issues: [1], per_article: 2, kinds: ['single_choice'] });
      await clean(page); const t = await text(); for (const x of ['6 人都读完了', '正确答案', '边界值', '另有 1 道不合格', '选用 2 道']) assert.ok(t.includes(x), x + t); await page.fill('#q-name', '小测'); await page.click('[data-act=use][data-id="12"]'); assert.ok((await text()).includes('选用 1 道'));
      await page.click('[data-act=change][data-id="11"]'); await page.fill('#q-prompt', '改后' + EVIL); await page.fill('[data-o="1"]', '甲' + EVIL); await page.click('[data-act=saveq]'); assert.ok((await text()).includes('有两个选项一样')); await page.fill('[data-o="1"]', '乙二'); await clean(page); await page.click('[data-act=saveq]'); assert.ok((await text()).includes('已修改'));
      await page.click('[data-act=add]'); await page.click('[data-act=qkind][data-v=fill_blank]'); await page.fill('#q-prompt', '填空'); await page.fill('#q-fill', '甲\n\n乙 '); await page.click('[data-act=saveq]'); assert.ok((await text()).includes('自己加的题 1 道')); assert.ok((await text()).includes('选用 2 道')); assert.equal(await page.inputValue('#q-name'), '小测'); await clean(page); await page.click('[data-act=import]');
      await page.waitForSelector('a[href="#/quiz/9/edit"]'); assert.deepEqual(posts()[2], { title: '小测', questions: [{ id: 11, kind: 'single_choice', prompt: '改后' + EVIL, options: ['甲' + EVIL, '乙二'], answers: ['乙二'] }, { kind: 'fill_blank', prompt: '填空', options: [], answers: ['甲', '乙'] }] }); assert.equal(await page.locator('[data-act=import], [data-act=use]').count(), 0); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
    async '总开关：每日推送、AI 出题'() {
      const d = { configured: true, supported: true, enabled: false, late: true, publish_at: '09:00', per_day: 1, version: 'v', gaps: [], auto: null, grading: { graded: 1, waiting: 0, enabled: true, paused: null }, week: { 1: { 1: 1 } }, week_version: '1', calendar: [{ day: '2027-01-04', slots: { 1: 1 }, own: false, name: null, work: false, version: '', done: {} }], queue: [], topics: [] };
      const z = { supported: true, enabled: false, paused: null, daily: 20, used: 0, total: 0, waiting: 0, items: [] };
      const { page, calls } = await open('admin', { 'GET /learning-steer': () => d, 'GET /learning-quiz-ai': () => z, 'PUT /learning-steer/switch': () => { const b = body(); (b.name === 'push' ? d : z).enabled = b.on; return { status: 'ok', dropped: 0 }; } }, { hash: '#/steer' });
      const body = () => JSON.parse(calls.filter((c) => c.key.startsWith('PUT')).at(-1).body), sheet = () => page.locator('#sheet').innerText(), sw = (on) => page.waitForSelector(`[data-act=power][aria-checked=${on}]`);
      await sw(false); await page.click('[data-act=power]'); await page.waitForSelector('#sheet [data-r="1"]'); assert.ok((await sheet()).includes('今天安排的 1 篇几分钟内就会推给大家')); await page.click('#sheet [data-r="0"]'); assert.ok(!calls.some((c) => c.key.startsWith('PUT')), '没确认不提交');
      await page.click('[data-act=power]'); await page.click('#sheet [data-r="1"]'); await sw(true); assert.deepEqual(body(), { name: 'push', on: true }); await page.click('[data-act=power]'); await page.click('#sheet [data-r="1"]'); await sw(false); assert.equal(body().on, false);
      await page.click('a[href="#/steer/quiz"]'); await page.waitForSelector('[data-k=quiz]'); assert.equal(await page.locator('[data-act=newSet]').count(), 0); await page.click('[data-act=power]'); assert.ok((await sheet()).includes('计费，每天最多 20 次')); await page.click('#sheet [data-r="1"]'); await sw(true); await page.waitForSelector('[data-act=newSet]'); assert.deepEqual(body(), { name: 'quiz', on: true });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
    async '书籍连载：按书看，换一本推，开关自动推送'() {
      const series = (c, now, over = {}) => ({ key: c.repeat(32), title: '书' + c + EVIL, author: null, theme: '主题' + c + EVIL, language: 'zh', translate: false, state: 'active', total: 10, published: 2, review: 0, left: 8, now, next: '第三节' + EVIL, next_day: now ? '2027-01-04' : null, ends: now ? '2027-02-01' : null, ...over });
      const t7 = { id: 7, name: '书籍', active: true, total: 0, fit: 0, next_level: 1, level_min: 1, level_max: 5, allow_code: true, directions: [], version: 't', steered_by: null, levels: [], options: [], recommended: [], evaluation: { daily: 0, used: 0, waiting: 0 } };
      const d = { configured: true, supported: true, enabled: false, publish_at: '09:00', per_day: 1, version: 'v', auto: { score: null, marks: 0, set_by: null, unseen: 0, pending: [] }, grading: { graded: 1, waiting: 0, enabled: true, paused: null }, days: null, week: { 1: { 7: 1 } }, week_version: '1', calendar: [{ day: '2027-01-04', slots: { 7: 1 }, own: false, version: '', set_by: null, name: null, work: false, done: {} }], queue: [], topics: [t7], books: [series('a', true), series('b', false)], books_until: null };
      const { page, calls } = await open('admin', { 'GET /learning-steer': () => d, 'GET /learning-steer/candidates': () => ({ total: 1, items: [{ article_id: 70, topic_id: 7, title: '一节' + EVIL, level: 1, minutes: 5, source: 'S', fits: true, reasons: [] }] }), 'PUT /learning-steer/book': () => { d.books = [series('b', true), series('a', false)]; return { status: 'ok' }; }, 'GET /learning-books': () => ({ configured: true, supported: true, topics: [], items: d.books.map((b) => ({ key: b.key, title: b.title, language: 'en', has_file: true, parts: 1, chosen: 1, sent: 1, progress: b })) }), [`GET /learning-books/${'a'.repeat(32)}`]: () => ({ ...d.books.find((b) => b.key[0] === 'a'), version: 1, language: 'en', translate: true, rights: 'x', level: 2, ai: true, images: 0, lost_images: 0, notice: null, parts: [{ start: 0, end: 3, title: 'A', chapter: 'C', on: true, sent: true, locked: true, minutes: 8, stage: 'waiting' }] }),
        'PUT /learning-steer/topics/7': () => { t7.active = !t7.active; return { status: 'ok', dropped: 0 }; } }, { hash: '#/steer' });
      const text = async () => (await page.locator('#app').innerText()).replace(/\s+/g, ' '), body = () => JSON.parse(calls.filter((c) => c.key.startsWith('PUT')).at(-1).body);
      const row = page.locator('a[href="#/steer/topic/7"]').last(); await row.waitFor(); assert.ok((await row.innerText()).includes('2 本')); await row.click(); await page.waitForSelector('[data-act=push]'); await clean(page); const t = await text();
      for (const x of ['推送了 2 / 10 节，1月4日推下一节，预计2月1日推完', '正在推', '排在后面', '每日推送还没有开启']) assert.ok(t.includes(x), x + t); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.click('[data-act=push]'); await page.click('#sheet [data-r="0"]'); assert.ok(!calls.some((c) => c.key.startsWith('PUT')), '没确认不提交'); await page.click('[data-act=push]'); await page.click('#sheet [data-r="1"]'); await page.waitForSelector('#toast.on:has-text("已改推")'); assert.deepEqual(body(), { key: 'b'.repeat(32) });
      await page.click('.row.two a >> nth=0'); await page.waitForSelector('#found .row'); assert.ok((await text()).includes('接下来排这节')); assert.equal(await page.locator('[data-act=push]').count(), 0); await clean(page);
      await page.goBack(); await page.waitForSelector('[data-act=flip]'); await page.click('[data-act=flip]'); await page.waitForSelector('#toast.on:has-text("已关闭")'); assert.equal(body().active, false); assert.equal(body().level_max, 5);
      await page.evaluate(() => { location.hash = '#/steer/day/2027-01-04'; }); await page.waitForSelector('[data-act=slot]'); assert.ok((await text()).includes('到时按顺序自动排')); assert.ok(!await page.locator('[data-act=slot][data-d="1"]').isDisabled(), '章节全排完了也能加篇数');
      await page.evaluate((k) => { location.hash = '#/steer/books/' + k; }, 'a'.repeat(32)); await page.waitForSelector('.part'); await clean(page); await page.click('[data-act=tools]'); await page.click('#sheet [data-pick=push]'); await page.waitForSelector('#sheet h2:has-text("改推“主题a")'); const q = await page.innerText('#sheet');
      assert.ok(/主题b.*会退回/.test(q) && q.includes('先翻译、复核'), q); await page.click('#sheet [data-r="1"]'); await page.waitForSelector('#toast.on:has-text("已改推“主题a")'); assert.deepEqual(body(), { key: 'a'.repeat(32) });
    },
    async '书籍：上传、填授权、勾选、改名合并分开、导入'() {
      const K = 'a'.repeat(32), base = { configured: true, supported: true, enabled: true, publish_at: '09:00', per_day: 1, version: 'v', gaps: [], auto: null, grading: { graded: 1, waiting: 0, enabled: true, paused: null }, queue: [], topics: [] };
      const part = (start, end, title, chapter, over = {}) => ({ start, end, title: title + EVIL, chapter, on: true, sent: false, locked: false, minutes: 8, stage: null, day: null, ...over });
      const book = { key: K, version: 1, title: '测试之道（第2版）' + EVIL, author: '作者', publisher: '出版社', language: 'en', rights: '', theme: '', level: 2, ai: false, translate: false, images: 3, lost_images: 1, state: null, notice: null, parts: [part(0, 3, '前言', '第一章', { on: false }), part(3, 6, '目的', '第一章'), part(6, 9, '成本', '第一章'), part(9, 12, '概念', '第二章')] };
      let fail = '', made = false; const copy = () => JSON.parse(JSON.stringify(book)), body = () => JSON.parse(calls.at(-1).body);
      const api = {
        'GET /learning-steer': base, 'GET /learning-books': () => ({ configured: true, supported: true, topics: [{ id: 7, name: '书籍', weekly: 0 }], items: made ? [{ key: K, title: book.title, author: '作者' + EVIL, language: 'en', created_by: 'boss', created_at: '2027-01-01T01:00:00+00:00', has_file: true, parts: 4, chosen: 3, sent: 0, progress: null }] : [] }),
        'POST /learning-books': () => (fail ? { http: 400, detail: fail } : ((made = true), copy())), [`GET /learning-books/${K}`]: copy,
        [`GET /learning-books/${K}/text`]: { blocks: [3, 4, 5].map((i) => ({ i, md: i === 5 ? '## 小标题`x`' : `正文${i}${EVIL}`, level: i === 5 ? 2 : 0 })) },
        [`PUT /learning-books/${K}`]: () => { const { version, ...d } = body(); Object.assign(book, d, { version: version + 1 }); return copy(); },
        [`PUT /learning-books/${K}/parts`]: () => { if (fail) return { http: 409, detail: fail }; const b = body(); book.version++; book.parts = b.parts.map((p, i) => ({ ...book.parts.find((x) => x.start <= p.start && x.end > p.start), ...p, end: b.parts[i + 1]?.start ?? 12 })); return copy(); },
        [`POST /learning-books/${K}/import`]: () => { const p = book.parts.find((x) => x.on && !x.sent); Object.assign(p, { sent: true, locked: true, stage: 'waiting' }); book.state = 'active'; return { sent: 1, left: book.parts.filter((x) => x.on && !x.sent).length }; },
        [`PUT /learning-books/${K}/state`]: () => { book.state = body().state; return { status: 'ok' }; },
      };
      const { page, calls } = await open('admin', api, { hash: '#/steer' }), text = async () => (await page.locator('#app').innerText()).replace(/\s+/g, ' '), writes = () => calls.filter((c) => !c.key.startsWith('GET')), puts = () => calls.filter((c) => c.key.endsWith('/parts')).length, said = (t) => page.waitForSelector(`#toast.on:has-text("${t}")`), fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.click('a[href="#/steer/books"]'); await page.waitForSelector('text=还没有上传过书');
      await page.setInputFiles('#book', { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') }); await said('只支持 EPUB'); assert.equal(writes().length, 0);
      const f = { name: 'a.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('PK') }; fail = '这本书有加密'; await page.setInputFiles('#book', f); await said('这本书有加密'); fail = '';
      await page.waitForSelector('[data-act=pickBook]'); await page.setInputFiles('#book', f); await page.waitForSelector('.part'); let t = await text(); for (const x of ['请先填写', '1 张图片没能取出', '还没有推送日', '先填写主题名和授权依据']) assert.ok(t.includes(x), x + t); assert.equal(await page.locator('[data-act=import]').count(), 0); await clean(page); await fits();
      await page.click('.actions a'); await page.waitForSelector('[data-f=rights]'); assert.equal(await page.inputValue('[data-f=theme]'), '测试之道'); await page.click('[data-act=save]'); assert.ok((await page.innerText('.err')).includes('授权依据')); await page.fill('[data-f=rights]', '出版社同意'); await page.fill('[data-f=theme]', '入门'); await page.selectOption('#b-tr', '1'); assert.ok(await page.isDisabled('[data-act=ai]')); assert.equal(await page.inputValue('[data-f=rights]'), '出版社同意'); await page.selectOption('#b-tr', ''); await page.selectOption('#b-level', '3'); await fits(); await page.click('[data-act=save]');
      await page.waitForSelector('.part'); assert.deepEqual(JSON.parse(writes().at(-1).body), { version: 1, title: book.title, author: '作者', rights: '出版社同意', theme: '入门', level: 3, ai: false, translate: false }); assert.ok((await text()).includes('选了 3 节，约 24 分钟'));
      await page.click('[data-act=on][data-id="0"]'); await page.click('[data-act=on][data-id="9"]'); assert.equal(puts(), 0); await page.waitForFunction(() => true); await page.waitForTimeout(900); assert.equal(puts(), 1, '几次勾选合成一次保存'); assert.deepEqual(body().parts.map((p) => p.on), [true, true, true, false]);
      await page.click('[data-act=all][data-id="0"]'); await page.click(`a[href="#/steer/books/${K}/part/3"]`); await page.waitForSelector('.read .md'); assert.equal(puts(), 2, '离开前先存'); assert.deepEqual(book.parts.map((p) => p.on), [false, false, false, false]); await clean(page);
      await page.click('[data-act=on]'); await page.click('[data-act=name]'); await page.fill('#sheet #n', ' '); await page.click('#sheet [data-r="1"]'); assert.ok((await page.innerText('#sheet .err')).includes('要有标题')); await page.fill('#sheet #n', '新名字'); await page.click('#sheet [data-r="1"]'); await said('已改名'); assert.ok(book.parts[1].title === '新名字' && book.parts[1].on, '改名不丢刚才的勾选');
      assert.equal(await page.locator('.cutline').count(), 0); await page.click('[data-act=cutting]'); assert.equal(await page.locator('.cutline').count(), 2); await fits(); await page.click('.cutline.at'); await page.waitForSelector('h1:has-text("小标题x")'); assert.deepEqual(book.parts.map((p) => p.start), [0, 3, 5, 6, 9]); assert.ok((await text()).includes('3 / 5'));
      await page.click('[data-act=merge]'); await page.click('#sheet [data-r="1"]'); await page.waitForSelector('h1:has-text("新名字")'); assert.deepEqual(book.parts.map((p) => p.start), [0, 3, 6, 9]);
      fail = '刚刚有别人改过'; await page.click('[data-act=on]'); await said('刚刚有别人改过'); await page.waitForSelector('[data-act=on][aria-checked=true]'); fail = '';
      await page.click('[data-act=step][data-d="1"]'); await page.waitForSelector('h1:has-text("成本")'); await page.click('[data-act=on]'); await page.goBack(); await page.waitForSelector('.part'); assert.ok((await text()).includes('选了 2 节'));
      await page.click('[data-act=import]'); await clean(page); await page.click('#sheet [data-pick=seen]'); await said('已导入 2 节'); const sent = writes().filter((c) => c.key.endsWith('/import')); assert.equal(sent.length, 2, '分批导完'); assert.deepEqual(JSON.parse(sent[0].body), { version: book.version, previewed: true }); await page.waitForSelector('[data-act=on][data-id="3"]:disabled'); assert.ok((await text()).includes('连载中'));
      await page.click('[data-act=tools]'); assert.equal(await page.locator('#sheet [data-pick=del]').count(), 0, '导入过的不能删'); await page.click('#sheet [data-pick=stopped]'); await page.click('#sheet [data-r="1"]'); await said('已停用'); await page.waitForSelector('.tag:has-text("已停用")'); assert.equal(await page.locator('.actions').count(), 0); await clean(page); await fits();
    },
    async '安卓：从微信等应用收到电子书，确认后再上传'() {
      const K = 'b'.repeat(32), book = { key: K, version: 1, title: 'T', author: '', publisher: '', language: 'zh', rights: '', theme: '', level: 2, ai: false, translate: false, images: 0, lost_images: 0, state: null, notice: null, parts: [{ start: 0, end: 3, title: 'A', chapter: 'C', on: true, sent: false, locked: false, minutes: 8 }] };
      let fail = '不是有效的 EPUB';
      const { page, calls } = await open('admin', { 'GET /learning-books': { configured: true, supported: true, topics: [], items: [] }, [`GET /learning-books/${K}`]: book, 'POST /learning-books': () => (fail ? { http: 400, detail: fail } : book) }, { hash: '#/me' });
      const posts = () => calls.filter((c) => c.key === 'POST /learning-books').length, said = (t) => page.waitForSelector(`#toast.on:has-text("${t}")`);
      await page.addInitScript((name) => { window.log = []; window.held = name; window.AndroidApp = { openSettings() {}, canUpload: () => true, sharedFile: () => window.held, useShared: (on) => window.log.push(on), dropShared: () => { window.held = ''; } }; }, '书' + EVIL + '.epub');
      await page.evaluate(() => { location.hash = '#/steer/books'; }); await page.reload(); await page.waitForSelector('text=从其他应用收到'); await clean(page); assert.equal(posts(), 0, '先问再传');
      const give = async () => { const [c] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-act=pickGiven]')]); await c.setFiles({ name: 'a.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('PK') }); };
      await give(); await said('不是有效的 EPUB'); assert.deepEqual(await page.evaluate(() => window.log), [true]); await page.waitForSelector('[data-act=pickGiven]'); fail = '';
      await give(); await page.waitForSelector('.part'); assert.equal(await page.evaluate(() => window.held), '', '传完不再留着');
      await page.goBack(); await page.waitForSelector('[data-act=pickBook]'); assert.equal(await page.locator('[data-act=pickGiven]').count(), 0);
      await page.evaluate(() => { window.held = '第二本.epub'; window.onSharedFile(); }); await page.waitForSelector('text=第二本.epub'); await page.click('[data-act=dropBook]'); await page.waitForSelector('text=第二本.epub', { state: 'detached' }); assert.equal(posts(), 2);
      const [c] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-act=pickBook]')]); assert.ok(c); assert.equal(await page.evaluate(() => window.log.at(-1)), false, '自己选文件时不用收到的那份');
    },
    async '人工通过的译文可以再改；已有更新的版本时去新版改'() {
      let x = item({ gate_status: 'ready', flags: [], review: { decision: 'allow', reviewer: '王敏', reviewed_at: '2026-12-30T10:00:00Z', reason: '准确' } });
      const { page } = await open('admin', { 'GET /content-review/items/8': () => x }, { hash: '#/review/8' }); await page.waitForSelector('a[href="#/review/8/edit/1"]'); assert.match(await page.getAttribute('.art [data-tip]', 'data-tip'), /^已经通过的译文也可以再改/); assert.equal(await page.locator('.actions').count(), 0, '不能再点通过');
      x = { ...x, siblings: [{ document_id: 9, translation_version: '1.0.1-r1', gate_status: 'review' }] }; await page.reload(); await page.waitForSelector('a[href="#/review/9"]'); assert.equal(await page.locator('a.fix').count(), 0); await clean(page);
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
