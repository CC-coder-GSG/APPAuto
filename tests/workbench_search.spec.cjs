// Run: node tests/workbench_search.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// 我的工作台全局搜索：真实模块 + index.html 真实标记 + 桩接口；覆盖五个工作台。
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
    const cut = (from, to) => index.slice(index.indexOf(from), index.indexOf(to, index.indexOf(from)));
    const shell = cut('<div class="workbench-shell">', '<div id="mineTestExecModal"');
    const retest = cut('<section id="tab-retest"', '</section>') + '</section>';
    const overall = cut('<section id="tab-overall-test"', '</section>') + '</section>';
    const versionOf = (name) => new RegExp(`tabs/${name}\\.js\\?v=[\\w-]+`).exec(fs.readFileSync(path.join(root, 'js/app.js'), 'utf8'))[0];
    const none = { total: 0, items: [] };
    const reply4 = (over) => ({ requirements: none, bugs: none, tasks: none, cases: none, limit: 30, ...over });
    const searches = [];
    let reply = null;
    const task = (id, name, extra = {}) => ({ task_id: id, name, status: 'closed', children: [], can_operate: true, ...extra });
    const myTasks = [task(501, '图层 任务'), task(502, '别的任务', { status: 'doing' })];
    const reviewRows = [req(1, '图层 管理'), req(2, '坐标', { test_cases: [{ zentao_case_id: 'u#880', title: '图层 用例', reviews: [] }] }), req(3, '放样')];
    await page.route('http://omniqa.test/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/') {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><link rel="stylesheet" href="/static/css/main.css"><link rel="stylesheet" href="/static/css/weave.css">
          <section id="tab-mine" class="card">${shell}</section>
          <script>window.currentSoftwareId=1;window.tab='demand';window.getWorkbenchVisibleSubtab=()=>tab;window.isWorkbenchSubtabActive=(n)=>n===tab;window.showMessage=(m)=>{(window.toasts||=[]).push(m)};
          workbenchRetestMount.innerHTML=${JSON.stringify(retest)};workbenchOverallTestMount.innerHTML=${JSON.stringify(overall)};
          window.switchWorkbenchSubtab=async(n)=>{tab=n;OmniQAWorkbenchSearch.onSubtab(n)};</script>
          <script type="module">${['mine', 'retest', 'overall-test', 'task-workbench', 'review-workbench'].map((n) => `import '/static/js/${versionOf(n)}';`).join('')}
          import { state } from '/static/js/state.js'; window.state = state; window.mine = window.OmniQAMineTab;
          window.realJump = OmniQATaskWorkbenchTab.jumpToLinkedRequirement; OmniQATaskWorkbenchTab.jumpToLinkedRequirement = async (...a) => { window.jump = a; return null; };
          window.ready = true;</script>` });
      }
      if (url.pathname.startsWith('/static/')) {
        return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, url.pathname.slice(8)), 'utf8') });
      }
      if (url.pathname === '/workbench/tasks') return route.fulfill({ json: { tasks: myTasks } });
      if (url.pathname === '/workbench/review') return route.fulfill({ json: reviewRows });
      if (url.pathname === '/workbench/retest') return route.fulfill({ json: [req(71, '图层 复测'), req(72, '别的')] });
      if (url.pathname === '/final-test/status') return route.fulfill({ json: { enabled: false } });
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
    const head = async () => (await page.textContent('.gs-head')).replace(/\s+/g, ' ').trim();

    // 「/」聚焦；当前列表立即过滤，其余版本返回后补上；不受「指派给我的」影响
    const found = { requirements: { total: 3, items: [row(1, '图层 管理'), row(41, '图层 <b>导出'), row(42, '图层', { software_id: 2, software_name: 'WoSense', in_workbench: false })] },
      tasks: none, cases: none,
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
    assert.match(await head(), /找到4 个需求80 个 Bug/);
    assert.ok(await page.evaluate(() => document.querySelector('.mine-req-card[data-req-id="3"]').open)); // 结果返回不打断展开的卡片
    assert.deepEqual(await page.$$eval('.gs-row .gs-main b', (els) => els.map((e) => e.textContent)), ['r#41', 'r#42', 'b#905']);
    assert.deepEqual(await page.$$eval('[data-gs="open-req"]', (els) => els.map((e) => e.textContent)), ['打开需求卡片', '打开审查卡片', '所属需求卡片']); // 不在本人需求工作台里的改到审查工作台看
    assert.match(await page.locator('.gs-row').nth(1).textContent(), /WoSense · V2/);
    assert.match(await page.locator('.gs-row').first().textContent(), /<b>导出/);
    assert.equal(await page.locator('.gs-row mark').count(), 3);
    assert.match(await page.textContent('.gs-more'), /仅显示最相关的 1 条/);

    // 打开需求：清空搜索后跳转
    await page.locator('[data-gs="open-req"]').first().click();
    await page.waitForFunction(() => window.jump);
    assert.deepEqual(await page.evaluate(() => jump.slice(0, 2)), [41, 2]);
    assert.equal(await page.inputValue('#workbenchSearchInput'), '');
    assert.equal(await page.locator('.gs-row').count(), 0);
    assert.deepEqual(await cards(), [1, 2, 3]);

    // 连续输入只查最后一次；先发后到的旧结果不会覆盖新结果
    searches.length = 0;
    const empty = reply4({});
    let old;
    reply = (q) => (q === '旧词' ? new Promise((r) => { old = () => r({ json: found }); }) : { json: empty });
    await page.fill('#workbenchSearchInput', '旧词');
    while (!old) await page.waitForTimeout(20);
    await page.fill('#workbenchSearchInput', '新');
    await page.fill('#workbenchSearchInput', '新词');
    await page.waitForFunction(() => document.querySelector('.gs-head')?.textContent.includes('没有找到'));
    old();
    await page.waitForTimeout(80);
    assert.match(await head(), /没有找到/);
    assert.deepEqual(searches, ['旧词', '新词']);

    // 失败可重试，当前列表的命中仍在
    reply = () => ({ status: 500, json: { detail: '数据库忙' } });
    await page.fill('#workbenchSearchInput', '坐标');
    await page.waitForSelector('.gs-fail');
    assert.match(await head(), /数据库忙/);
    assert.deepEqual(await cards(), [2]);
    reply = () => ({ json: empty });
    await page.click('[data-gs="retry"]');
    await page.waitForFunction(() => document.querySelector('.gs-head')?.textContent.includes('找到1 个需求'));

    // 带前缀的编号只找对应类型；Esc 退出
    await page.fill('#workbenchSearchInput', 'b#900');
    assert.deepEqual(await cards(), [3]);
    await page.fill('#workbenchSearchInput', 'r#1');
    assert.deepEqual(await cards(), [1]);
    await page.focus('#workbenchSearchInput');
    await page.keyboard.press('Escape');
    assert.deepEqual(await cards(), [1, 2, 3]);

    // ── 其余四个工作台：同一个搜索框，切换后沿用搜索词 ──
    await page.evaluate(async () => {
      for (const id of ['mineMajorSelect', 'retestMajorSelect', 's5MajorSelect', 'reviewMajorSelect']) document.getElementById(id).innerHTML = '<option value="1">V1</option><option value="2">V2</option>';
      state.overallTestRows = [{ id: 5, bug_id: 'b#905', zentao_bug_id: '905', zentao_bug_title: '图层丢失', zentao_live_status: 'active' }, { id: 6, bug_id: 'b#906', zentao_bug_id: '906', zentao_bug_title: '别的', zentao_live_status: 'active' }];
      s5TableContainer.classList.remove('hidden'); s5FilterBar.classList.remove('hidden'); OmniQAOverallTestTab.renderS5();
      await OmniQARetestTab.loadRetest(); await OmniQATaskWorkbenchTab.loadTaskWorkbench(); await OmniQAReviewTab.loadReviewWorkbench();
    });
    reply = () => ({ json: reply4({
      requirements: { total: 2, items: [row(71, '图层 复测', { can_retest: true }), row(73, '图层 旧版', { can_retest: true, in_workbench: false })] },
      bugs: { total: 2, items: [{ id: 5, bug_id: 'b#905', zentao_id: '905', title: '图层丢失', status: 'active', assigned_to: '', major_version_id: 1, major_version_name: 'V1', software_id: 1, requirement: null }, { id: 9, bug_id: 'b#909', zentao_id: '909', title: '图层错位', status: 'active', assigned_to: '', major_version_id: 2, major_version_name: 'V2', software_id: 1, requirement: null }] },
      tasks: { total: 2, items: [{ id: 501, title: '图层 任务', status: 'closed', mine: true, assigned_to: '我', major_version_name: 'V1', requirement: null }, { id: 600, title: '图层 他人任务', status: 'doing', mine: false, assigned_to: '张三', major_version_name: 'V2', requirement: row(73, '图层 旧版') }] },
      cases: { total: 1, items: [{ id: 8, case_id: 'u#881', zentao_id: 881, title: '图层 用例二', major_version_name: 'V2', requirement: row(73, '图层 旧版') }] },
    }) });
    const view = (tab) => page.evaluate((name) => {
      const panel = document.querySelector(`[data-workbench-panel="${name}"] .is-searching`);
      return panel && { head: panel.querySelector('.gs-status [role=status]').textContent.trim(), cards: [...panel.querySelectorAll('.retest-req-card, .task-card, .review-req-card, .overall-test-row-card')].map((e) => Number(e.dataset.reqId || e.dataset.taskId || e.dataset.bugId)),
        kinds: [...panel.querySelectorAll('[data-gs-kind]')].map((e) => e.dataset.gsKind), codes: [...panel.querySelectorAll('.gs-row .gs-main b')].map((e) => e.textContent), acts: [...panel.querySelectorAll('.gs-act[data-kind]')].map((e) => `${e.dataset.gs}:${e.dataset.target}`) };
    }, tab);
    const go = async (tab) => { await page.evaluate((n) => switchWorkbenchSubtab(n), tab); return view(tab); };
    await page.evaluate(() => { tab = 'retest'; });
    await page.fill('#workbenchSearchInput', '图层');
    await page.waitForFunction(() => document.querySelector('[data-workbench-panel="retest"] .gs-row'));
    let v = await view('retest');
    assert.deepEqual([v.cards, v.kinds, v.codes[0]], [[71], ['requirements', 'bugs', 'tasks', 'cases'], 'r#73']);
    assert.equal(v.acts[0], 'open-req:retest');
    assert.match(v.head, /2 个需求2 个 Bug2 个任务1 个用例/);

    v = await go('overall-test');
    assert.deepEqual([v.cards, v.kinds[0], v.codes[0], v.acts[0]], [[5], 'bugs', 'b#909', 'open-bug:']);
    assert.match(await page.textContent('#s5PagerSummary'), /共 1 条/);
    v = await go('task');
    assert.deepEqual([v.cards, v.kinds[0], v.codes[0]], [[501], 'tasks', '#600']);
    v = await go('review'); // 需求 2 因用例标题命中
    assert.deepEqual([v.cards, v.kinds.slice(0, 2)], [[1, 2], ['requirements', 'cases']]);
    assert.ok(v.acts.every((a) => !a.startsWith('open-req') || a === 'open-req:review'));

    // 从任务工作台打开结果：清空搜索，所有去过的工作台恢复原样，并定位到目标卡片
    await go('task');
    assert.equal(searches.filter((q) => q === '图层').length, 1); // 切换工作台不重复请求
    await page.locator('[data-workbench-panel="review"] [data-gs="open-req"]').first().evaluate((el) => el.click());
    await page.waitForFunction(() => tab === 'review' && reviewMajorSelect.value === '2' && !document.querySelector('.is-searching'));
    assert.equal(await page.locator('.gs-head, .gs-more').count(), 0);
    assert.equal(await page.locator('.review-req-card').count(), 3);
    assert.equal(await page.locator('.task-card').count(), 2);
    assert.match(await page.textContent('#s5PagerSummary'), /共 2 条/);

    // 任务编号前缀；搜不到时任务列表不报错
    await page.evaluate(() => switchWorkbenchSubtab('task'));
    reply = () => ({ json: empty });
    await page.fill('#workbenchSearchInput', '任务 502');
    await page.waitForFunction(() => document.querySelector('[data-workbench-panel="task"] .gs-status')?.textContent.includes('1 个任务'));
    assert.deepEqual((await view('task')).cards, [502]);
    await page.fill('#workbenchSearchInput', '没有的');
    await page.waitForFunction(() => document.querySelector('[data-workbench-panel="task"] .gs-status')?.textContent.includes('没有找到'));
    assert.deepEqual(errors, []);
    console.log('workbench search: ok');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
