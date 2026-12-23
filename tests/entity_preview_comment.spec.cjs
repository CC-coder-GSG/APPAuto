// Run: node tests/entity_preview_comment.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE; SHOTS=dir 时保存截图).
// 预览弹窗：任务完整详情、历史记录、添加备注（附件 / 粘贴 / 草稿 / 失败）。真实组件 + 桩接口，不访问禅道。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const file = (id, title, image = false) => ({ id, title, url: `/zentao/files/${id}`, extension: title.split('.').pop(), is_image: image, size: 2048 });
const actions = [
  { id: 1, date: '2026-12-08 10:18:44', actor: '陈文博', action: 'assigned', action_zh: '指派给 张超', comment: '', files: [], changes: [{ label: '指派给', old: '陈文博', new: '张超' }, { label: '重现步骤', old: '旧内容', new: '<b>新</b>内容', long: true }] },
  { id: 2, date: '2026-12-09 15:09:28', actor: '张超', action: 'commented', action_zh: '备注', comment: '<p>请看附件</p><script>window.xss=1</script>', files: [file(21, '测试报告.pdf'), file(22, '截图.png', true)], changes: [] },
];
const task = {
  id: 42, name: '[测试]CADX 新增实景放样功能', type: 'test', type_zh: '测试', status: 'doing', pri: 3, execution: 's4050', opened_by: '陈文博', opened_date: '2026-12-08T10:18:43',
  assigned_to: '张超', estimate: '4.00', consumed: '1.45', left: '2.55', desc: '<p>任务说明</p>', parent: 9, parent_name: 'V4.0.5.0 测试任务', story: 7, url: 'http://z.invalid/task-view-42.html',
  story_detail: { id: 7, title: 'CADX 新增实景放样功能', status: 'active', status_zh: '激活', version: '1', spec: '<p>期望将图纸叠加在画面上</p>'.repeat(30), verify: '<p>可以切换显示模式</p>', files: [file(31, '规格清单.xlsx')] },
  files: [file(41, '真机演示.zip'), file(43, '效果.png', true)], children: [{ id: 50, name: '子任务甲', status: 'wait', assigned_to: '张超' }], linked_bugs: [{ id: 77, title: '退出后无法恢复' }],
  actions, history_unavailable: false,
};
const bug = { id: 77, title: '退出后无法恢复', status: 'active', status_zh: '激活', severity: 2, pri: 1, steps: '<p>步骤</p>', files: [], actions: [actions[0]], zentao_url: 'http://z.invalid/bug-view-77.html' };

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(8000);
    const posts = [];
    let reply = null; // 下一次提交的响应；null 为成功
    let gate = null;
    let detail = task;
    await page.route('http://omniqa.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><link rel="stylesheet" href="/static/style.css"><link rel="stylesheet" href="/static/css/main.css"><link rel="stylesheet" href="/static/css/weave.css">
        <script type="module">window.toasts = []; window.showMessage = (m, t) => toasts.push([m, t]);
          await import('/static/js/api.js'); await import('/static/js/components/share-code.js'); await import('/static/js/components/entity-preview-modal.js'); window.ready = true;</script>` });
      }
      if (url.pathname.startsWith('/static/')) {
        const name = path.join(root, url.pathname.slice(8));
        return route.fulfill({ contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(name, 'utf8') });
      }
      if (url.pathname === '/zentao/task/42/detail') return route.fulfill({ json: detail });
      if (url.pathname === '/zentao/bugs/77/preview') return route.fulfill({ json: bug });
      if (url.pathname === '/zentao/story/7/detail') return route.fulfill({ json: { id: 7, title: '需求七', spec: 'x' } });
      if (url.pathname.startsWith('/zentao/files/')) return route.fulfill({ contentType: 'image/png', body: PNG });
      if (url.pathname.endsWith('/comments')) {
        posts.push([url.pathname, route.request().postDataBuffer().toString('utf8')]);
        if (gate) await gate;
        if (reply) return route.fulfill(reply);
        const added = { id: 3, date: '2026-12-23 16:00:00', actor: '陈文博', action: 'commented', action_zh: '备注', comment: '<p>新备注</p>', files: [file(60, '日志.txt')], changes: [] };
        return route.fulfill({ json: { message: '备注已添加到禅道', warning: false, action_id: 3, actions: [...actions, added] } });
      }
      return route.fulfill({ status: 404, json: { detail: 'not found' } });
    });
    const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }) : null);
    await page.goto('http://omniqa.test/');
    await page.waitForFunction(() => window.ready);
    await page.evaluate(() => OmniQAPreview.openTask(42));
    await page.waitForSelector('.epv-timeline');

    // 内容齐全，且脚本不会执行
    const titles = await page.$$eval('.epv-section-head > span:first-of-type', (els) => els.map((el) => el.textContent));
    assert.deepEqual(titles, ['任务描述', '相关研发需求', '附件', '子任务', '关联 Bug', '历史记录']);
    assert.equal(await page.evaluate(() => window.xss), undefined);
    assert.equal(await page.textContent('.epv-tl-changes summary'), '修改了 指派给、重现步骤');
    assert.equal(await page.$eval('.epv-tl-changes li.is-long ins', (el) => el.textContent), '<b>新</b>内容');
    await shot('task-top');

    // 长需求先收起，可展开
    assert.ok(await page.$('.epv-clamp.is-clamped'));
    await page.click('[data-epv-more]');
    assert.equal(await page.$('.epv-clamp.is-clamped'), null);

    // 每个文件（正文 / 需求 / 备注；图片与非图片）都能下载并生成分享码
    const shares = await page.$$eval('#entityPreviewBody [data-sc-share]', (els) => els.map((el) => el.dataset.scName).sort());
    assert.deepEqual(shares, ['规格清单.xlsx', '真机演示.zip', '效果.png', '测试报告.pdf', '截图.png'].sort());
    for (const [selector, name] of [['.epv-tl-files a.epv-file', '测试报告.pdf'], ['.epv-tl-files a.epv-dl', '截图.png']]) {
      const [download] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
      assert.equal(download.suggestedFilename(), name);
    }

    // 点开关联需求后可返回任务
    await page.click('[data-epv-open="story:7"]');
    await page.waitForFunction(() => document.getElementById('entityPreviewTitle').textContent === '需求七');
    assert.equal(await page.isVisible('#entityPreviewNote'), false);
    await page.click('#entityPreviewBack');
    await page.waitForSelector('.epv-timeline');
    assert.equal(await page.isVisible('#entityPreviewBack'), false);

    // 空备注不提交；危险类型被拦下
    await page.click('#entityPreviewNote');
    await page.click('[data-epc-submit]');
    assert.match(await page.textContent('.epc-error'), /请填写/);
    await page.setInputFiles('#epvCommentFiles', [{ name: 'a.php', mimeType: 'text/plain', buffer: Buffer.from('x') }, { name: '日志.txt', mimeType: 'text/plain', buffer: Buffer.from('log') }]);
    assert.match(await page.textContent('.epc-error'), /a\.php/);
    assert.equal(await page.$$eval('.epc-files li', (els) => els.length), 1);

    // 粘贴截图成为附件；关闭再打开草稿还在
    await page.fill('#epvCommentText', '新备注');
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' }));
      document.getElementById('epvCommentText').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    assert.match(await page.$eval('.epc-files li:nth-child(2) span', (el) => el.textContent), /^截图_\d{8}_\d{6}\.png$/);
    await shot('comment-open');
    await page.keyboard.press('Escape');
    await page.evaluate(() => OmniQAPreview.openTask(42));
    assert.equal(await page.inputValue('#epvCommentText'), '新备注');
    assert.ok(await page.$('[data-sc-pick="#epvCommentFiles"]'));

    // 失败保留草稿；结果不明时提醒先核对
    reply = { status: 422, json: { detail: '禅道未保存备注：没有权限' } };
    await page.click('[data-epc-submit]');
    await page.waitForFunction(() => /没有权限/.test(document.querySelector('.epc-error')?.textContent));
    assert.equal(await page.inputValue('#epvCommentText'), '新备注');
    reply = { status: 504, body: 'gateway' };
    await page.click('[data-epc-submit]');
    await page.waitForFunction(() => /不要直接重复提交/.test(document.querySelector('.epc-error')?.textContent));

    // 成功：只提交一次，新备注带附件出现在历史里，编辑框收起
    reply = null;
    let release;
    gate = new Promise((resolve) => { release = resolve; });
    const before = posts.length;
    await page.click('[data-epc-submit]');
    assert.equal(await page.isDisabled('[data-epc-submit]'), true);
    release();
    await page.waitForSelector('[data-action-id="3"]');
    assert.equal(posts.length, before + 1);
    assert.equal(posts.at(-1)[0], '/zentao/tasks/42/comments');
    assert.ok(posts.at(-1)[1].includes('新备注') && posts.at(-1)[1].includes('filename="日志.txt"') && posts.at(-1)[1].includes('filename="截图_'));
    assert.equal(await page.isVisible('#epvCommentText'), false);
    assert.ok(await page.$('[data-action-id="3"] [data-sc-name="日志.txt"]'));
    assert.deepEqual(await page.evaluate(() => toasts), [['备注已添加到禅道', 'success']]);
    await shot('comment-saved');
    await page.evaluate(() => { OmniQAPreview.close(); return OmniQAPreview.openTask(42); });
    assert.ok(await page.$('[data-action-id="3"]')); // 缓存里也是最新历史

    // Bug 同样可备注；已删除的不可以
    await page.evaluate(() => OmniQAPreview.openBug(77));
    await page.waitForSelector('#epvCommentHost', { state: 'attached' });
    await page.click('#entityPreviewNote');
    await page.fill('#epvCommentText', 'Bug 备注');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('[data-action-id="3"]');
    assert.equal(posts.at(-1)[0], '/zentao/bugs/77/comments');
    bug.deleted = true;
    await page.reload();
    await page.waitForFunction(() => window.ready);
    await page.evaluate(() => OmniQAPreview.openBug(77));
    await page.waitForSelector('.epv-timeline');
    assert.equal(await page.isVisible('#entityPreviewNote'), false);

    // 手机宽度不横向溢出
    await page.setViewportSize({ width: 390, height: 800 });
    await page.evaluate(() => OmniQAPreview.openTask(42));
    await page.waitForSelector('.epv-timeline');
    await page.click('#entityPreviewNote');
    assert.ok(await page.evaluate(() => { const el = document.querySelector('.epv-panel'); return el.scrollWidth <= el.clientWidth + 1; }));
    await shot('mobile');
    assert.deepEqual(errors, []);
    console.log('entity preview comment: ok');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
