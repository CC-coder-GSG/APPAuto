// Run: node tests/learning_books.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..'), ORIGIN = 'http://app.test', EVIL = '<img src=x onerror="window.pwned=1">', KEY = 'a'.repeat(32);
const page0 = `<!doctype html><meta charset="utf-8">${['weave', 'daily-articles', 'learning-books'].map((n) => `<link rel="stylesheet" href="/static/css/${n}.css">`).join('')}
<style>.hidden,[hidden]{display:none!important}</style><section id="tab-learning" class="card"><div id="learningBooksRoot"></div></section>
<script>window.currentUser={id:3,role:'admin'};window.said=[];window.asked=[];window.showMessage=(m,k)=>said.push([m,k]);window.OmniQADialog={confirm:async(o)=>{asked.push(o);return window.yes}};</script><script type="module">import '/static/js/tabs/learning-books.js';window.ready=1</script>`;
const TOPICS = [{ id: 1, name: '测试设计与方法', weekly: 5 }, { id: 7, name: '书籍连载' + EVIL, weekly: 0 }];
const item = (over = {}) => ({ key: KEY, title: '测试之道' + EVIL, author: '作者' + EVIL, language: 'zh', created_by: 'boss', created_at: '2027-01-01T01:00:00+00:00', has_file: true, parts: 4, chosen: 3, sent: 0, progress: null, ...over });
const part = (start, end, title, chapter, over = {}) => ({ start, end, title: title + EVIL, chapter, on: true, sent: false, locked: false, minutes: 8, stage: null, day: null, ...over });
const book = (over = {}) => ({ key: KEY, version: 1, title: '测试之道' + EVIL, author: '作者', publisher: '出版社', language: 'zh', rights: '', theme: '', level: 2, ai: false, translate: false, file_name: 'a.epub', images: 3, lost_images: 1, state: null, notice: null,
  parts: [part(0, 3, '前言', '第一章', { on: false }), part(3, 6, '目的', '第一章'), part(6, 9, '成本', '第一章'), part(9, 12, '概念', '第二章')], ...over });
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true }), errors = [];
  async function open(s, width = 1280) {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage(), writes = [];
    s.d ||= { configured: true, supported: true, topics: TOPICS, items: [item()] };
    page.setDefaultTimeout(8000); page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${ORIGIN}/**`, async (route) => {
      const q = route.request(), u = new URL(q.url()), m = q.method();
      if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: page0 });
      if (u.pathname.startsWith('/static/')) return route.fulfill({ contentType: u.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, 'frontend', u.pathname.slice(8)), 'utf8').replace(/@import[^;]+;/g, '') });
      let r;
      if (m !== 'GET') {
        const body = (q.headers()['content-type'] || '').includes('json') ? q.postDataJSON() : q.postData(); writes.push([m, u.pathname.replace(KEY, 'K'), body]); r = s.write?.(m, u, body);
        if (!r && u.pathname.endsWith('/parts')) { const b = s.b; b.version++; b.parts = body.parts.map((p, i) => { const was = b.parts.find((x) => x.start <= p.start && x.end > p.start); return { ...was, ...p, end: body.parts[i + 1]?.start ?? 12, minutes: 8 }; }); r = b; }
        if (!r && m === 'PUT' && u.pathname.endsWith(KEY)) { Object.assign(s.b, body, { version: body.version + 1 }); r = s.b; }
        r ||= { status: 'ok' };
      } else if (u.pathname.endsWith('/text')) { const a = Number(u.searchParams.get('start')), z = Number(u.searchParams.get('end')); r = { blocks: Array.from({ length: z - a }, (_, k) => ({ i: a + k, md: k === 2 ? `## 小标题${a + k}` : `正文${a + k}${EVIL}`, level: k === 2 ? 2 : 0 })) }; } else r = u.pathname === '/learning-books' ? s.d : s.b || { http: 404, detail: '这本书不存在' };
      return route.fulfill({ status: r.http || 200, contentType: 'application/json', body: JSON.stringify(r) });
    });
    await page.goto(ORIGIN); await page.waitForFunction(() => window.ready); await page.evaluate(() => window.OmniQALearningBooksTab.activate());
    const text = async () => (await page.innerText('#learningBooksRoot')).replace(/\s+/g, ' ');
    const clean = async () => { assert.equal(await page.evaluate(() => window.pwned), undefined); assert.equal(await page.locator('#learningBooksRoot img').count(), 0); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '不横向溢出'); };
    const enter = async () => { await page.click(`[data-open="${KEY}"]`); await page.waitForSelector('.bk-toc'); };
    const said = (t) => page.waitForFunction((x) => window.said.some((m) => m[0].includes(x)), t);
    return { page, writes, text, clean, enter, said };
  }
  const tests = {
    async '列表：空、没升级、连载进度'() {
      const s = { d: { configured: true, supported: false, topics: [], items: [] } }, { page, text, clean } = await open(s);
      let t = await text(); assert.ok(t.includes('还没有上传过书') && t.includes('还没有升级到支持书籍')); assert.equal(await page.locator('#bkFile').count(), 1);
      s.d = { configured: true, supported: true, topics: TOPICS, items: [item({ sent: 2, progress: { state: 'active', total: 2, published: 1, waiting: 0, review: 1, next: '目的' + EVIL } }), item({ key: 'b'.repeat(32), has_file: false, progress: { state: 'stopped', total: 5, published: 5, review: 0 } }), item({ key: 'c'.repeat(32) })] };
      await page.evaluate(() => window.OmniQALearningBooksTab.activate()); t = await text();
      for (const x of ['连载中', '导入 2 节，推送了 1 节，还有 1 节没导入，1 节待复核，下一节：目的', '已停用', '本机没有这本书的文件', '分成 4 节，选了 3 节，还没有导入', '草稿']) assert.ok(t.includes(x), x);
      assert.ok(await page.isDisabled(`[data-open="${'b'.repeat(32)}"]`)); await clean();
    },
    async '上传：格式不对不发，失败说明原因，成功后直接打开'() {
      const s = { b: book() }, { page, writes, said, text, clean } = await open(s);
      await page.setInputFiles('#bkFile', { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') }); await said('只支持 EPUB'); assert.equal(writes.length, 0);
      const f = { name: 'a.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('PKx') }; s.write = () => ({ http: 400, detail: '这本书有加密' }); await page.setInputFiles('#bkFile', f); await said('这本书有加密'); await page.waitForSelector('#bkFile:not([disabled])');
      s.write = () => s.b; await page.setInputFiles('#bkFile', f); await page.waitForSelector('.bk-toc'); assert.ok(writes[1][2].includes('filename="a.epub"')); await said('已分成 4 节'); const t = await text(); assert.ok(t.includes('请先填写') && t.includes('1 张图片没能取出') && t.includes('先填写并保存主题名和授权依据')); assert.ok(await page.isDisabled('#bkGo')); await clean();
    },
    async '填授权：没有推送日要提醒，保存后才能导入'() {
      const s = { b: book() }, { page, writes, text, enter, said } = await open(s); await enter(); assert.ok((await text()).includes('还没有推送日'));
      assert.equal(await page.inputValue('#bkTheme'), ('测试之道' + EVIL).slice(0, 30), '主题名先用书名'); await page.fill('#bkRights', '出版社邮件同意'); await page.fill('#bkTheme', '测试入门'); await page.selectOption('#bkLevel', '2'); assert.equal(await page.inputValue('#bkRights'), '出版社邮件同意', '换难度不丢已填内容'); assert.ok((await text()).includes('书籍 · 测试入门') && (await text()).includes('不会发给 AI')); assert.equal(await page.locator('[name=bkTr]').count(), 0, '中文书不问翻译'); await page.check('#bkAi'); await page.click('#bkSave'); await said('已保存');
      const { title, ...rest } = writes[0][2]; assert.deepEqual(rest, { version: 1, author: '作者', rights: '出版社邮件同意', theme: '测试入门', level: 2, ai: true, translate: false }); assert.ok(!(await page.isDisabled('#bkGo'))); assert.equal(await page.locator('.bk-info[open]').count(), 0);
      await page.click('.bk-info summary'); await page.fill('#bkAuthor', '别人'); assert.ok(await page.isDisabled('#bkGo'), '改过没保存不能导入');
    },
    async '勾选合并成一次保存；合并、分开、改名'() {
      const s = { b: book({ rights: '有' }) }, { page, writes, text, enter, said, clean } = await open(s); await enter();
      await page.check('#bkP0'); await page.uncheck('#bkP3'); await page.uncheck('#bkP6'); await page.waitForTimeout(1000); for (let i = 0; i < 40 && s.b.parts[2].on; i++) await page.waitForTimeout(100); assert.ok(writes.length >= 1 && writes.length <= 3); assert.deepEqual(writes.at(-1)[2].parts.map((p) => p.on), [true, false, false, true]); const before = writes.length;
      await page.click('[data-all="0"]'); assert.ok((await text()).includes('选了 4 节')); await page.click('#bkT3'); await page.waitForSelector('.bk-text .md'); await clean(); assert.ok((await text()).includes('正文3')); assert.ok(writes.length <= before + 1, '切换章节不触发别的写入');
      await page.click('[data-cut="5"]'); await said('已分开'); const w = writes.filter((x) => x[1].endsWith('/parts')).at(-1)[2].parts; assert.deepEqual(w.map((p) => p.start), [0, 3, 5, 6, 9]); assert.equal(w[2].title, '小标题5'); assert.ok(w.every((p) => p.on)); await page.waitForFunction(() => document.getElementById('bkName')?.value === '小标题5');
      await page.fill('#bkName', '新名字'); await page.click('.bk-name button'); await said('已改名'); assert.equal(s.b.parts[2].title, '新名字');
      await page.click('[data-merge="5"]'); await said('已合并'); assert.deepEqual(s.b.parts.map((p) => p.start), [0, 3, 6, 9]); await page.waitForFunction(() => document.querySelector('.bk-toc .now button')?.id === 'bkT3');
    },
    async '别人改过：提示并换成最新的'() {
      const s = { b: book({ rights: '有' }) }, { page, enter, said, text } = await open(s); await enter(); s.write = () => ({ http: 409, detail: '刚刚有别人改过' }); s.b = book({ rights: '有', version: 5, parts: [part(0, 12, '合成一节', '第一章')] }); await page.check('#bkP0'); await said('刚刚有别人改过'); await page.waitForFunction(() => document.querySelectorAll('.bk-toc li').length === 1); assert.ok((await text()).includes('合成一节'));
    },
    async '导入：先确认，分批进行，中断后可以接着来'() {
      const s = { b: book({ rights: '有', theme: '入门' }) }, { page, writes, enter, said, text } = await open(s); await enter(); await page.click('#bkGo'); await page.waitForFunction(() => window.asked.length === 1); assert.equal(writes.length, 0); assert.ok((await page.evaluate(() => window.asked[0].message)).includes('还要复核'));
      await page.evaluate(() => { window.yes = true; }); await page.check('#bkSeen'); let n = 0; s.write = () => (++n === 1 ? { sent: 2, left: 1 } : ((s.b.parts[1].sent = s.b.parts[1].locked = s.b.parts[2].sent = s.b.parts[2].locked = s.b.parts[3].locked = true), { http: 502, detail: '暂时连不上' })); await page.click('#bkGo'); await said('已导入 2 节，可以接着导入');
      assert.deepEqual(writes[0], ['POST', '/learning-books/K/import', { version: 1, previewed: true }]); await page.waitForFunction(() => document.getElementById('bkGo')?.textContent.includes('继续导入 1 节')); assert.ok(await page.isDisabled('#bkP3'));
      s.write = () => { s.b.parts[3].sent = true; s.b.state = 'active'; return { sent: 1, left: 0 }; }; await page.click('#bkGo'); await said('按顺序推送'); await page.waitForFunction(() => !document.getElementById('bkGo')); assert.ok((await text()).includes('连载中')); assert.equal(await page.locator('[data-del]').count(), 0);
    },
    async '外文书翻不翻译自己选，翻译要允许 AI'() {
      const s = { b: book({ language: 'en', rights: '有', theme: '入门' }) }, { page, writes, enter, text, said } = await open(s); await enter(); await page.click('.bk-info summary'); assert.ok(await page.isChecked('#bkTr0') && !(await page.isChecked('#bkAi'))); let t = await text(); assert.ok(t.includes('外文，不翻译') && t.includes('不用再逐节复核'));
      await page.check('#bkTr1'); assert.ok(await page.isChecked('#bkAi') && await page.isDisabled('#bkAi')); await page.click('#bkSave'); await said('已保存'); assert.deepEqual([writes[0][2].ai, writes[0][2].translate], [true, true]); t = await text(); assert.ok(t.includes('外文，译成中文') && t.includes('每节翻译后要在“内容复核”里通过')); assert.equal(await page.locator('#bkSeen').count(), 0);
      await page.click('.bk-info summary'); await page.check('#bkTr0'); assert.ok(!(await page.isDisabled('#bkAi'))); await page.click('#bkSave'); await page.waitForFunction(() => window.said.length === 2); assert.equal(writes[1][2].translate, false);
    },
    async '连载中可暂停、停用，已导入的不能改'() {
      const parts = [part(0, 6, 'Why', 'One', { sent: true, locked: true, stage: 'published', day: '2027-01-04' }), part(6, 12, 'How', 'One', { sent: true, locked: true, stage: 'review' })];
      const s = { b: book({ language: 'en', rights: '有', theme: '入门', ai: true, translate: true, state: 'active', parts }) }, { page, writes, enter, said, text, clean } = await open(s, 390); await enter(); await clean(); let t = await text(); for (const x of ['1月4日推送', '待复核', '连载中']) assert.ok(t.includes(x), x); await page.click('.bk-info summary'); assert.ok(await page.isDisabled('#bkAi')); assert.ok((await text()).includes('后面的按新的来'));
      await page.click('#bkT6'); await page.waitForSelector('.bk-text .md'); assert.equal(await page.locator('[data-cut], [data-merge], .bk-name button').count(), 0); assert.ok(await page.isDisabled('#bkName')); await clean();
      await page.click('[data-state=stopped]'); await page.waitForFunction(() => window.asked.length === 1); assert.equal(writes.length, 0); await page.evaluate(() => { window.yes = true; }); s.write = () => { s.b.state = 'stopped'; return null; }; await page.click('[data-state=stopped]'); await said('已停用'); assert.deepEqual(writes[0], ['PUT', '/learning-books/K/state', { state: 'stopped' }]); await page.waitForSelector('[data-state=active]'); assert.equal(await page.locator('[data-state=stopped]').count(), 0);
    },
  };
  const only = process.argv[2]; let bad = 0;
  await Promise.all(Object.entries(tests).filter(([n]) => !only || n.includes(only)).map(async ([n, f]) => { try { await f(); console.log('ok', n); } catch (e) { bad++; console.error('FAIL', n, e.message.slice(0, 700)); } }));
  if (errors.length) { bad++; console.error('page errors', errors); }
  await browser.close(); process.exit(bad ? 1 : 0);
})();
