// Run: node tests/bug_edit_modal.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE; SHOTS=dir 时保存截图).
// 修改禅道 Bug：预览入口、只提交改动字段、归属联动、冲突处理、附件、关闭保护。真实组件 + 桩接口，不访问禅道。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const items = (o) => Object.entries(o).map(([value, text]) => ({ value, text }));
const users = items({ alice: 'A:爱丽丝', bob: 'B:鲍勃', carol: 'C:卡罗' });
const field = (label, list = [], extra = {}) => ({ label, items: list, multiple: false, disabled: false, ...extra });
const STEPS = '<p style="font-size:14px;font-family:宋体">[步骤]</p><p><img src="/zentao/file-read-7.png" alt="">&nbsp;</p><video src="/zentao/file-read-8.mp4" controls="controls"></video>';
const makeForm = () => ({
  id: 77, status: 'active', last_edited_by: '鲍勃', last_edited_date: '2026-12-20 10:00:00', required: ['title', 'openedBuild'], danger_types: 'php,html',
  fields: {
    product: field('所属产品', items({ 15: '测量大师', 16: '林业大师' })), project: field('所属项目', items({ 134: '项目甲' })), execution: field('所属执行', items({ 1: 's4050', 2: 's4060' })),
    module: field('所属模块', items({ 3: '/放样', 4: '/点库' })), openedBuild: field('影响版本', items({ 100: '4.0.5.0', 101: '4.0.5.1' }), { multiple: true }),
    type: field('Bug类型', items({ codeerror: '代码错误', interface: '界面优化' })), severity: field('严重程度'), pri: field('优先级'),
    assignedTo: field('指派给', users.slice(0, 2)), mailto: field('抄送给', users, { multiple: true }), deadline: field('截止日期'), color: field('标题颜色'),
    resolution: field('解决方案', items({ fixed: '已解决', duplicate: '重复Bug' })), resolvedBy: field('解决者', users), resolvedDate: field('解决日期'), resolvedBuild: field('解决版本', items({ 101: '4.0.5.1' })),
    duplicateBug: field('重复Bug'), closedBy: field('关闭者', users), closedDate: field('关闭日期'), story: field('相关需求', items({ 9: '9:需求九' })), task: field('相关任务', items({ 5: '5:任务五' })),
    case: field('相关用例', items({ 88: '88:用例' })), plan: field('所属计划'), testtask: field('测试单'), os: field('操作系统', items({ android: 'Android' }), { multiple: true }),
    browser: field('浏览器', [], { multiple: true }), injection: field('注入环节'), identify: field('发现环节'),
  },
  values: {
    title: '退出后无法恢复 "A" & B', steps: STEPS, color: '', product: '15', project: '134', execution: '1', module: '3', openedBuild: ['99'], type: 'codeerror', severity: '3', pri: '2',
    assignedTo: 'alice', mailto: [], deadline: '', resolution: '', resolvedBy: '', resolvedDate: '', resolvedBuild: '', duplicateBug: '', closedBy: '', closedDate: '', story: '9', task: '5',
    case: '88', plan: '', testtask: '', os: ['android'], browser: [], injection: '', identify: '', keywords: '恢复', feedbackBy: '', notifyEmail: '',
  },
  tokens: { title: 't1', pri: 'p1' }, files: [{ id: 21, title: '日志.txt', extension: 'txt', size: 2048, url: '/zentao/files/21' }, { id: 22, title: '录屏.mp4', extension: 'mp4', size: 4096, url: '/zentao/files/22' }],
});
const bug = { id: 77, title: '旧标题', status: 'active', status_zh: '激活', severity: 3, pri: 2, steps: '<p>步骤</p>', files: [], actions: [] };

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    const posts = [];
    const metas = [];
    let form = makeForm();
    let formError = null;
    let metaDenied = false;
    let reply = null;
    let gate = null;
    let imageDown = false;
    await page.route('http://omniqa.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><link rel="stylesheet" href="/static/style.css"><link rel="stylesheet" href="/static/css/main.css"><link rel="stylesheet" href="/static/css/weave.css">
        <script type="module">window.toasts = []; window.updates = []; window.showMessage = (m, t) => toasts.push([m, t]);
          document.addEventListener('zentao-bug-updated', (e) => updates.push(e.detail));
          await import('/static/js/api.js'); await import('/static/js/components/share-code.js'); await import('/static/js/components/entity-preview-modal.js'); await import('/static/js/components/bug-edit-modal.js'); window.ready = true;</script>` });
      }
      if (url.pathname.startsWith('/static/')) {
        const name = path.join(root, url.pathname.slice(8));
        return route.fulfill({ contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(name, 'utf8') });
      }
      if (url.pathname === '/zentao/bugs/77/preview') return route.fulfill({ json: bug });
      if (url.pathname === '/zentao/bugs/77/edit-form') return formError ? route.fulfill(formError) : route.fulfill({ json: form });
      if (url.pathname === '/zentao/bugs/create-meta') {
        metas.push(url.search);
        if (metaDenied) return route.fulfill({ json: { form: null, create_access: { ok: false, message: '无权访问该产品' } } });
        const product = url.searchParams.get('product_id');
        return route.fulfill({ json: { create_access: { ok: true }, form: { fields: product === '16'
          ? { product: { items: form.fields.product.items }, project: { items: items({ 200: '林业项目' }), default: '200' }, execution: { items: items({ 300: '林业迭代' }), default: '300' }, module: { items: items({ 30: '/林业' }) }, openedBuild: { items: items({ 400: '林业 1.0' }) }, story: { items: [] }, task: { items: [] }, plan: { items: [] }, assignedTo: { items: users } }
          : { product: { items: form.fields.product.items }, project: { items: form.fields.project.items }, execution: { items: form.fields.execution.items, default: '2' }, module: { items: items({ 4: '/点库' }) }, openedBuild: { items: items({ 102: '4.0.6.0' }) }, story: { items: [] }, task: { items: items({ 6: '6:任务六' }) }, plan: { items: [] }, assignedTo: { items: users.slice(0, 1) } } } } });
      }
      if (url.pathname === '/zentao/bugs/search-options') return route.fulfill({ json: { items: [{ value: '66', text: '66:同样的问题' }] } });
      if (url.pathname === '/zentao/bugs/upload-inline-image') return route.fulfill({ json: { zentao_url: '/zentao/file-read-55.png', file_id: 55 } });
      if (url.pathname.startsWith('/zentao/files/') && imageDown) return route.fulfill({ status: 502, json: { detail: '附件读取失败' } });
      if (url.pathname.startsWith('/zentao/files/')) return route.fulfill({ contentType: 'image/png', body: PNG });
      if (url.pathname === '/zentao/bugs/77/edit') {
        const raw = route.request().postDataBuffer().toString('utf8');
        posts.push({ raw, payload: JSON.parse(raw.match(/name="payload"\r\n\r\n([\s\S]*?)\r\n--/)[1]) });
        if (gate) await gate;
        return route.fulfill(reply || { json: { message: 'Bug #77 已保存到禅道', warning: false, status: 'active' } });
      }
      return route.fulfill({ status: 404, json: { detail: `not found ${url.pathname}` } });
    });
    const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `edit-${name}.png`) }) : null);
    const M = '#zentaoBugEditModal';
    const opened = () => page.waitForSelector(`${M} [data-role="body"]:not([hidden])`);
    const open = async () => { await page.evaluate(() => OmniQABugEdit.open(77)); await opened(); };
    // 选择器在页面滚动时会收起：先滚到位再点开
    const openPicker = async (name) => {
      const box = page.locator(`${M} [data-picker="${name}"] .ztp-box`);
      await box.scrollIntoViewIfNeeded();
      await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
      await box.click();
      await page.waitForSelector('.ztp-pop');
    };
    const pickOne = async (name, text) => { await openPicker(name); await page.click(`.ztp-pop .ztp-opt:has-text("${text}")`); };
    const pick = async (name, text) => { await pickOne(name, text); await page.keyboard.press('Escape'); }; // 多选弹层手动收起
    const shown = (name) => page.$eval(`${M} [data-picker="${name}"] .ztp-val`, (el) => el.innerText.replace(/\s*×/g, '').trim());
    const hint = (re) => page.waitForFunction(([s, r]) => new RegExp(r).test(document.querySelector(s).textContent), [`${M} [data-role="hint"]`, re.source], { timeout: 4000 })
      .catch(async () => { throw new Error(`提示应匹配 ${re}，实际为「${await page.textContent(`${M} [data-role="hint"]`)}」`); });
    const canSave = () => page.isEnabled(`${M} [data-act="save"]`);
    const closed = () => page.waitForSelector(M, { state: 'hidden' });
    await page.goto('http://omniqa.test/');
    await page.waitForFunction(() => window.ready);

    // 从预览进入；打开后没有改动，不能保存
    await page.evaluate(() => OmniQAPreview.openBug(77));
    await page.click('#entityPreviewEdit');
    await opened();
    await hint(/还没有修改/);
    assert.equal(await canSave(), false);
    assert.equal(await page.inputValue('#zeTitle'), '退出后无法恢复 "A" & B');
    assert.equal(await shown('openedBuild'), '99'); // 已不在选项里的旧版本照样保留
    assert.match(await page.textContent(`${M} [data-role="crumb"]`), /#77激活最后修改：鲍勃 2026-12-20 10:00/);
    assert.equal(await page.isVisible(`${M} [data-field="duplicateBug"]`), false);
    await page.waitForFunction((s) => document.querySelector(`${s} .rte-area img`).src.startsWith('blob:'), M);
    await shot('open');

    // Esc 只关修改弹窗，预览还在；选择器打开时 Esc 只收起选择器
    await openPicker('type');
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible(M), true);
    await page.keyboard.press('Escape');
    await closed();
    assert.equal(await page.isVisible('#entityPreviewModal'), true);

    // 只提交改动过的字段（正文图片读取失败只给提示，不算修改）；保存期间不能重复提交；保存后预览刷新
    imageDown = true;
    await page.click('#entityPreviewEdit');
    await opened();
    await page.waitForSelector(`${M} .ze-img-fail`);
    assert.equal(await page.isVisible(`${M} [data-role="imgNote"]`), true);
    await page.fill('#zeTitle', '新标题');
    await page.click(`${M} [data-seg="pri"][data-v="1"]`);
    await pick('mailto', '卡罗');
    await page.fill('#zeComment', '补充说明');
    await hint(/已修改：Bug 标题、优先级、抄送给、备注|已修改：.*抄送给.*备注/);
    assert.equal(await page.isVisible(M), true);
    bug.title = '新标题';
    let release;
    gate = new Promise((r) => { release = r; });
    await page.keyboard.press('Control+Enter');
    await page.waitForFunction((s) => /正在保存/.test(document.querySelector(s).textContent), `${M} [data-act="save"]`);
    await page.keyboard.press('Control+Enter');
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible(M), true);
    release();
    gate = null;
    await closed();
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].payload, { changes: { title: '新标题', pri: '1', mailto: ['carol'] }, tokens: form.tokens, comment: '补充说明', delete_files: [], rename_files: {} });
    imageDown = false;
    await page.waitForFunction(() => document.getElementById('entityPreviewTitle').textContent === '新标题');
    assert.deepEqual(await page.evaluate(() => updates), [{ bugId: 77, status: 'active' }]);
    await page.evaluate(() => OmniQAPreview.close());

    // 步骤：改一处文字，原有字体、图片地址、视频都不丢
    await open();
    await page.evaluate((s) => { const p = document.querySelector(`${s} .rte-area p`); p.append('补充'); p.dispatchEvent(new InputEvent('input', { bubbles: true })); }, M);
    await hint(/重现步骤/);
    await page.click(`${M} [data-act="save"]`);
    await closed();
    const steps = posts.at(-1).payload.changes.steps;
    assert.deepEqual(Object.keys(posts.at(-1).payload.changes), ['steps']);
    assert.match(steps, /font-size: ?14px/);
    assert.match(steps, /宋体/);
    assert.match(steps, /补充/);
    assert.match(steps, /<img[^>]*src="\/zentao\/file-read-7\.png"/);
    assert.match(steps, /<video[^>]*src="\/zentao\/file-read-8\.mp4"/);
    assert.ok(!/blob:|data-submit-src|data-file-id/.test(steps));

    // 附件：新增、改名、删除、撤销；危险类型拦下
    await open();
    await page.setInputFiles('#zeFileInput', [{ name: 'a.php', mimeType: 'text/plain', buffer: Buffer.from('x') }, { name: 'new.log', mimeType: 'text/plain', buffer: Buffer.from('log') }]);
    assert.match(await page.evaluate(() => toasts.at(-1)[0]), /a\.php/);
    await page.click(`${M} [data-file-act="rename"][data-id="21"]`);
    await page.fill('#taskOpDialog input', '崩溃日志.txt');
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${M} .is-renamed`);
    assert.equal(await page.isVisible(M), true);
    await page.click(`${M} [data-file-act="delete"][data-id="22"]`);
    await page.click(`${M} [data-file-act="undo"][data-id="22"]`);
    await page.click(`${M} [data-file-act="delete"][data-id="22"]`);
    await shot('files');
    await page.click(`${M} [data-act="save"]`);
    await closed();
    assert.deepEqual([posts.at(-1).payload.delete_files, posts.at(-1).payload.rename_files, posts.at(-1).payload.changes], [[22], { 21: '崩溃日志.txt' }, {}]);
    assert.ok(posts.at(-1).raw.includes('filename="new.log"'));

    // 同产品换执行：任务清空，版本 / 模块 / 需求保留；换回来恢复原样
    await open();
    await pickOne('execution', 's4060');
    await hint(/所属执行、相关任务|相关任务/);
    assert.equal(metas.at(-1), '?product_id=15&project_id=134&execution_id=2');
    assert.deepEqual([await shown('execution'), await shown('module'), await shown('openedBuild'), await shown('assignedTo')], ['s4060', '/放样', '99', 'A:爱丽丝']);
    await pickOne('execution', 's4050');
    await hint(/还没有修改/);
    // 换产品：下级归属清空，影响版本必须重选
    await pickOne('product', '林业大师');
    await hint(/所属产品/);
    assert.equal(metas.at(-1), '?product_id=16');
    assert.deepEqual([await shown('project'), await shown('execution'), await shown('openedBuild')], ['未选择项目', '未选择执行（迭代）', '选择影响版本，可多选']);
    const count = posts.length;
    await page.click(`${M} [data-act="save"]`);
    assert.match(await page.textContent(`${M} [data-role="error"]`), /请填写：影响版本/);
    assert.equal(posts.length, count);
    // 无权访问的产品：退回原来的归属
    metaDenied = true;
    await pickOne('product', '测量大师');
    await hint(/还没有修改/);
    await pickOne('product', '林业大师');
    await page.waitForFunction(() => /无权访问该产品/.test(toasts.at(-1)[0]));
    assert.equal(await shown('product'), '测量大师');
    metaDenied = false;

    // 解决方案选「重复」才出现重复 Bug，且必填
    await page.click(`${M} [data-role="resolve"] summary`);
    await pickOne('resolution', '重复Bug');
    assert.equal(await page.isVisible(`${M} [data-field="duplicateBug"]`), true);
    await page.click(`${M} [data-act="save"]`);
    assert.match(await page.textContent(`${M} [data-role="error"]`), /重复Bug/);
    await openPicker('duplicateBug');
    await page.click('.ztp-pop .ztp-opt:has-text("同样的问题")');
    await page.fill(`${M} [data-input="resolvedDate"]`, '2026-12-28T09:30');
    await page.click(`${M} [data-act="save"]`);
    await closed();
    assert.deepEqual(posts.at(-1).payload.changes, { resolution: 'duplicate', duplicateBug: '66', resolvedDate: '2026-12-28 09:30:00' });

    // 冲突：保留我的修改 → 用最新标记重新提交，别人改的字段按最新显示
    await open();
    await page.fill('#zeTitle', '我的标题');
    reply = { status: 409, json: { detail: '打开修改窗口之后，禅道上的Bug标题已被改动（鲍勃 2026-12-29 09:00），请先载入最新内容再保存' } };
    await page.click(`${M} [data-act="save"]`);
    await page.waitForSelector(`${M} [data-role="banner"]:not([hidden])`);
    assert.equal(await canSave(), false);
    await shot('conflict');
    form = makeForm();
    Object.assign(form.values, { title: '鲍勃的标题', pri: '4' });
    form.tokens = { title: 't2', pri: 'p2' };
    reply = null;
    await page.click(`${M} [data-role="banner"] [data-act="reload"]`);
    await page.waitForFunction((s) => !document.querySelector(s).disabled, `${M} [data-act="save"]`);
    assert.equal(await page.inputValue('#zeTitle'), '我的标题');
    assert.equal(await page.getAttribute(`${M} [data-seg="pri"][data-v="4"]`, 'aria-checked'), 'true');
    await page.click(`${M} [data-act="save"]`);
    await closed();
    assert.deepEqual([posts.at(-1).payload.changes, posts.at(-1).payload.tokens], [{ title: '我的标题' }, form.tokens]);

    // 结果不明：先核对才能再提交；被拒绝则显示原因、内容保留
    await open();
    await page.fill('#zeTitle', '又改');
    reply = { status: 422, json: { detail: '禅道未保存：没有权限' } };
    await page.click(`${M} [data-act="save"]`);
    await page.waitForFunction((s) => /没有权限/.test(document.querySelector(s).textContent), `${M} [data-role="error"]`);
    assert.equal(await canSave(), true);
    reply = { status: 502, headers: { 'X-Operation-Outcome': 'unknown' }, json: { detail: '没有收到禅道的保存结果' } };
    await page.click(`${M} [data-act="save"]`);
    await page.waitForSelector(`${M} [data-role="banner"]:not([hidden])`);
    assert.equal(await canSave(), false);
    form.values.title = '又改'; // 其实已经保存了
    await page.click(`${M} [data-role="banner"] [data-act="reload"]`);
    await hint(/还没有修改/);
    reply = null;

    // 有未保存内容时关闭要确认
    await page.fill('#zeTitle', '不想要了');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#taskOpDialog:not(.hidden)');
    assert.match(await page.textContent('#taskOpDialog'), /Bug 标题/);
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible(M), true);
    await page.click(`${M} .zb-foot [data-act="close"]`);
    await page.click('#taskOpDialog [data-act="ok"]');
    await closed();
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('zb-scroll-lock')), false);

    // 已关闭：指派人锁定，解决与关闭默认展开；读取失败可重试
    form = makeForm();
    form.status = 'closed';
    Object.assign(form.values, { assignedTo: 'closed', resolution: 'fixed', closedBy: 'bob', closedDate: '2026-12-20 10:00:00' });
    form.fields.assignedTo.disabled = true;
    formError = { status: 502, json: { detail: '读取禅道编辑页失败，请稍后重试' } };
    await page.evaluate(() => OmniQABugEdit.open(77));
    await page.waitForSelector(`${M} .ze-state-err`);
    formError = null;
    await page.click(`${M} [data-role="state"] [data-act="reload"]`);
    await opened();
    await hint(/还没有修改/);
    assert.deepEqual([await shown('assignedTo'), await page.isVisible(`${M} [data-act="all-users"]`), await page.isVisible(`${M} [data-role="assignNote"]`)], ['Closed', false, true]);
    assert.equal(await page.isVisible(`${M} [data-field="resolvedBuild"]`), true);
    assert.equal(await page.isVisible(`${M} [data-field="duplicateBug"]`), false);
    assert.equal(await page.inputValue(`${M} [data-input="closedDate"]`), '2026-12-20T10:00');
    await shot('closed');

    // 手机宽度不横向溢出
    await page.setViewportSize({ width: 390, height: 800 });
    assert.ok(await page.evaluate((s) => { const el = document.querySelector(`${s} .zb-body`); return el.scrollWidth <= el.clientWidth + 1; }, M));
    await shot('mobile');

    // 禅道已删除的 Bug 没有修改入口
    bug.deleted = true;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    await page.waitForFunction(() => window.ready);
    await page.evaluate(() => OmniQAPreview.openBug(77));
    await page.waitForSelector('#entityPreviewBody .epv-section');
    assert.equal(await page.isVisible('#entityPreviewEdit'), false);
    assert.deepEqual(errors, []);
    console.log('bug edit modal: ok');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
