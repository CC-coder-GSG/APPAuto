// Run: node tests/mine_search.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// 需求工作台全局搜索：真实模块 + index.html 真实标记 + 桩接口。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');
const req = (id, title, extra = {}) => ({ id, zentao_req_id: `r#${id}`, title, test_cases: [], free_bugs: [], story_tasks: [], ...extra });
const row = (id, title, extra = {}) => ({ id, req_id: `r#${id}`, zentao_id: id, title, owner_name: '张三', test_completed: false, in_workbench: true, major_version_id: 2, major_version_name: 'V2', software_id: 1, software_name: '测量大师', ...extra });

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const from = index.indexOf('<div class="gs" role="search">');
    const tail = '<div id="mineSearchMore"></div>';
    const markup = index.slice(from, index.indexOf(tail, from) + tail.length);
    const searches = [];
    let reply = null;
    await page.route('http://omniqa.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><link rel="stylesheet" href="/static/css/main.css"><link rel="stylesheet" href="/static/css/weave.css">
          <main id="tab-mine"><section class="card"><div class="workbench-panel-inner">${markup}</div></section></main>
          <script>window.currentSoftwareId=1;window.isWorkbenchSubtabActive=()=>true;window.OmniQATaskWorkbenchTab={jumpToLinkedRequirement:async(...a)=>{window.jump=a;return null}};</script>
          <script type="module">import '/static/js/tabs/mine.js?v=${/tabs\/mine\.js\?v=([\w-]+)/.exec(fs.readFileSync(path.join(root, 'js/app.js'), 'utf8'))[1]}';
          import { state } from '/static/js/state.js'; window.state = state; window.mine = window.OmniQAMineTab; window.ready = true;</script>` });
      }
      if (url.pathname.startsWith('/static/')) {
        return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, url.pathname.slice(8)), 'utf8') });
      }
      if (url.pathname === '/workbench/search') {
        searches.push(url.searchParams.get('q'));
        return route.fulfill(await reply(url.searchParams.get('q')));
      }
      return route.fulfill({ json: {} });
    });
    await page.goto('http://omniqa.test/');
    await page.waitForFunction(() => window.ready);
    await page.evaluate((data) => { state.currentUser = { id: 1 }; state.currentMineData = data; mineDisplayMode.value = 'version'; mineAssignedToMe.checked = true; mine.renderMineCards(); },
      [req(1, '图层 管理'), req(2, '坐标'), req(3, '放样', { free_bugs: [{ id: 9, bug_id: 'b#900', zentao_bug_title: '图层 崩溃' }] })]);
    const cards = () => page.$$eval('.mine-req-card', (els) => els.map((e) => Number(e.dataset.reqId)));
    const head = async () => (await page.textContent('#mineSearchHead')).replace(/\s+/g, ' ').trim();

    // 「/」聚焦；当前列表立即过滤，其余版本返回后补上；不受「指派给我的」影响
    const found = { requirements: { total: 3, items: [row(1, '图层 管理'), row(41, '图层 <b>导出'), row(42, '图层', { software_id: 2, software_name: 'WoSense', in_workbench: false })] },
      bugs: { total: 80, items: [{ id: 5, bug_id: 'b#905', zentao_id: '905', title: '图层丢失', status: 'closed', deleted: false, assigned_to: 'Closed', major_version_id: 2, major_version_name: 'V2', software_id: 1, requirement: row(41, '图层 <b>导出') }] }, limit: 30 };
    let release;
    reply = () => new Promise((r) => { release = () => r({ json: found }); });
    await page.keyboard.press('/');
    await page.keyboard.type('图层');
    assert.deepEqual(await cards(), [1, 3]);
    assert.match(await head(), /正在搜索全部版本/);
    await page.evaluate(() => { document.querySelector('.mine-req-card[data-req-id="3"]').open = true; });
    while (!release) await page.waitForTimeout(20);
    release();
    await page.waitForSelector('.gs-row');
    assert.match(await head(), /找到 4 个需求、80 个 Bug/);
    assert.ok(await page.evaluate(() => document.querySelector('.mine-req-card[data-req-id="3"]').open)); // 结果返回不打断展开的卡片
    assert.deepEqual(await page.$$eval('.gs-row .gs-main b', (els) => els.map((e) => e.textContent)), ['r#41', 'r#42', 'b#905']);
    assert.equal(await page.locator('[data-gs="open-req"]').count(), 1); // 不在本人工作台里的只能预览
    assert.match(await page.locator('.gs-row').nth(1).textContent(), /WoSense · V2/);
    assert.match(await page.locator('.gs-row').first().textContent(), /<b>导出/);
    assert.equal(await page.locator('.gs-row mark').count(), 3);
    assert.match(await page.textContent('#mineSearchMore'), /仅显示最相关的 1 条/);

    // 打开需求：清空搜索后跳转
    await page.click('[data-gs="open-req"]');
    await page.waitForFunction(() => window.jump);
    assert.deepEqual(await page.evaluate(() => jump.slice(0, 2)), [41, 2]);
    assert.equal(await page.inputValue('#mineSearchInput'), '');
    assert.equal(await page.locator('.gs-row').count(), 0);
    assert.deepEqual(await cards(), [1, 2, 3]);

    // 连续输入只查最后一次；先发后到的旧结果不会覆盖新结果
    searches.length = 0;
    const empty = { requirements: { total: 0, items: [] }, bugs: { total: 0, items: [] }, limit: 30 };
    let old;
    reply = (q) => (q === '旧词' ? new Promise((r) => { old = () => r({ json: found }); }) : { json: empty });
    await page.fill('#mineSearchInput', '旧词');
    while (!old) await page.waitForTimeout(20);
    await page.fill('#mineSearchInput', '新');
    await page.fill('#mineSearchInput', '新词');
    await page.waitForFunction(() => mineSearchHead.textContent.includes('没有找到'));
    old();
    await page.waitForTimeout(80);
    assert.match(await head(), /没有找到/);
    assert.deepEqual(searches, ['旧词', '新词']);

    // 失败可重试，当前列表的命中仍在
    reply = () => ({ status: 500, json: { detail: '数据库忙' } });
    await page.fill('#mineSearchInput', '坐标');
    await page.waitForSelector('.gs-fail');
    assert.match(await head(), /数据库忙/);
    assert.deepEqual(await cards(), [2]);
    reply = () => ({ json: empty });
    await page.click('[data-gs="retry"]');
    await page.waitForFunction(() => mineSearchHead.textContent.includes('找到 1 个需求'));

    // 带前缀的编号只找对应类型；Esc 退出
    await page.fill('#mineSearchInput', 'b#900');
    assert.deepEqual(await cards(), [3]);
    await page.fill('#mineSearchInput', 'r#1');
    assert.deepEqual(await cards(), [1]);
    await page.focus('#mineSearchInput');
    await page.keyboard.press('Escape');
    assert.deepEqual(await cards(), [1, 2, 3]);
    assert.deepEqual(errors, []);
    console.log('mine search: ok');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
