// Run: node tests/simulator_pages.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// 模拟接收机页：左栏搜索、接收机身份、报文、虚拟接收机管理、旧版代理提示。接口全部打桩。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');

const receiver = (i, online) => ({ id: `R${i}`, label: `手机 192.168.1.${i} · R${i}`, name: 'SA2', serial: `SN${i}`, last_host: `192.168.1.${i}`, online, enabled: true, connections: [] });
const full = (r) => ({ ...r, coordinate: {}, firmware_upgrade: { phase: 'idle', fault: { preset: { scenario: 'normal' } } }, sounder: { traffic: [{ time: '10:00:00', text: '旧' }, { time: '10:00:01', text: '新' }] },
  configuration: { identity_mode: 'model', profile: { firmware_upgrade: { enabled: false, protocol: '100k' } }, messages: {}, features: [], registers: [] } });
const catalog = { firmwares: [{ id: 'p@1', label: '1 · P' }], hardware: [['p@1:A1', 'p@1', 'A1', 'T70', 0], ['p@1:A15', 'p@1', 'A15', 'T80', 1]], sn_policies: [{ value: 'standard', label: '标准', hint: '9 位' }],
  components: [{ prefix: 'gnss', label: 'GNSS', version: 'gnss_version' }], upgrade_options: [], upgrade_phases: { idle: '等待升级' }, upgrade_failures: {}, fault_scenarios: [{ value: 'normal', label: '正常升级', fields: [], trigger_phases: [] }],
  fault_fields: [], functions: {}, function_statuses: {}, default_registers: [], features: {}, messages: { 42: 'BESTPOS' }, domains: { position: '坐标位置', power: '电池与供电' }, associations: { 复制一次: '复制', 持续跟随: '跟随', 共同修改: '共同' } };
const schema = { version: 2, sections: [{ id: 'sounder', title: '海洋测量', icon: 'sounder' }], readouts: [], groups: [
  { id: 'inject', section: 'sounder', title: '注入', mode: 'apply', submit_label: '注入一行', fields: [{ key: 'sounder.inject', label: '内容', type: 'text', default: 'A', presets: [{ label: '南方', value: '@SIC' }] }] },
  { id: 'log', section: 'sounder', title: '记录', widget: 'log', log: { state: 'sounder.traffic', newest_first: true, columns: [{ key: 'time', label: '时间' }, { key: 'text', label: '内容' }] } }] };

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const open = async ({ features = ['query'], admin = true, busy = false } = {}) => {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      const sent = [];
      let conflict = busy;
      const list = [receiver(20, true), receiver(3, true), ...Array.from({ length: 8 }, (_, i) => receiver(100 + i, false))];
      const form = (draft) => {
        const selection = { mode: 'model', key: 'p@1:A1', serial_number: 'AAA', sn_policy: 'standard', runtime: {}, firmware: {}, firmware_upgrade: { target: {}, protocol: '100k' }, ...(draft || {}) };
        selection.serial_number = selection.serial_number.toUpperCase();
        const error = selection.serial_number === 'BAD' ? 'SN 格式错误' : '';
        return { current: { mode: 'model', name: 'T70', hardware_id: 'A1', serial: 'AAA' }, capture_file: '', selection, runtime_groups: [], preview: ['预览'], error, reconnect: true, unchanged: false,
          payload: error ? null : { hardware: selection.key, serial_number: selection.serial_number } };
      };
      await page.route('http://omniqa.test/**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<link rel="stylesheet" href="/static/css/main.css"><link rel="stylesheet" href="/static/css/weave.css"><section id="tab-simulator" class="tab-content active"><div id="simulatorRoot"></div></section><script type="module">window.showMessage = () => {}; import '/static/js/tabs/simulator.js'; OmniQASimulatorTab.activate();</script>` });
        if (url.pathname.startsWith('/static/')) return route.fulfill({ contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(path.join(root, url.pathname.slice(8)), 'utf8') });
        if (url.pathname === '/api/simulator/devices') return route.fulfill({ json: { agent_enabled: true, devices: [{ device_id: 'D', name: '笔记本', online: true }] } });
        const body = req.method() === 'POST' ? req.postDataJSON() : null;
        if (url.pathname.endsWith('/query')) { await new Promise((r) => setTimeout(r, 60)); return route.fulfill({ json: { ok: true, data: body.name === 'identity_catalog' ? catalog : form(body.args.draft) } }); }
        if (url.pathname.endsWith('/claim')) { conflict = false; sent.push({ claim: body.receiver_ids, takeover: body.takeover }); return route.fulfill({ json: {} }); }
        if (url.pathname.endsWith('/commands')) {
          if (conflict) return route.fulfill({ status: 409, json: { detail: '小王 正在操作「R3」，可接管后再操作' } });
          sent.push(body); return route.fulfill({ json: { ok: true } });
        }
        const current = list.find((r) => r.id === url.searchParams.get('receiver_id'));
        return route.fulfill({ json: { device_id: 'D', name: '笔记本', online: true, service_online: true, features, ...(url.searchParams.get('schema_hash') === 'h' ? {} : { schema }), schema_hash: 'h', state_version: 1, state: { receivers: current ? [full(current)] : [], links: [], groups: {}, pending_auxiliary: {} }, receivers: list, claims: {}, log: [], me: { id: 1, is_admin: admin } } });
      });
      await page.goto('http://omniqa.test/');
      await page.waitForSelector('.sim-tabs');
      return { page, sent };
    };
    const ok = (page) => page.click('#taskOpDialog [data-tod-ok], #taskOpDialog button:has-text("应用"), #taskOpDialog button:has-text("接管")');

    const { page, sent } = await open();
    // 左栏：在线在前、按 IP 数值排，未连接的收成一行；搜索时全部参与，回车选中
    const hosts = () => page.$$eval('#simReceiverList [data-sim-receiver] strong', (els) => els.map((el) => el.textContent));
    assert.deepEqual(await hosts(), ['192.168.1.3', '192.168.1.20']);
    assert.ok(await page.isVisible('text=显示未连接的 8 台'));
    // 行数超过列表高度时滚动，不能把每行压扁（IP 和名称会叠在一起）
    await page.click('[data-sim-offline]');
    const squashed = await page.$$eval('#simReceiverList .sim-rcv', (rows) => rows.filter((row) => {
      const [ip, name] = ['strong', 'small'].map((tag) => row.querySelector(tag).getBoundingClientRect());
      return ip.bottom > name.top + 0.5 || name.bottom > row.getBoundingClientRect().bottom + 0.5;
    }).length);
    assert.equal(squashed, 0);
    assert.ok(await page.$eval('#simReceiverList', (el) => el.scrollHeight > el.clientHeight + 50));
    await page.click('[data-sim-offline]');
    await page.fill('#simRcvSearch', '105');
    assert.deepEqual(await hosts(), ['192.168.1.105']);
    await page.fill('#simRcvSearch', '1.3');
    await page.press('#simRcvSearch', 'Enter');
    await page.waitForFunction(() => document.querySelector('#simHeroId')?.textContent.includes('192.168.1.3 '));

    // 海洋测量：文本预设、注入、记录新的在上
    await page.click('button:has-text("南方")');
    await page.click('button:has-text("注入一行")');
    await page.waitForFunction(() => document.querySelector('[data-sim-grouplog] tbody td:nth-child(2)').textContent === '新');
    assert.deepEqual(sent.at(-1).payload, { sounder: { inject: '@SIC' } });

    // 身份：搜索型号；校验不过不能应用；没失焦直接点应用时用最新输入；切分区不丢草稿
    await page.click('[data-sim-section="identity"]');
    await page.fill('#simIdSearch', 't80');
    await page.click('.sim-hits > button');
    await page.waitForFunction(() => document.querySelector('#simIdHw')?.value === 'p@1:A15');
    await page.fill('#simIdSn', 'bad');
    await page.press('#simIdSn', 'Enter');
    await page.waitForSelector('#simIdBar.is-error');
    assert.equal(await page.inputValue('#simIdSn'), 'BAD');
    await page.click('[data-sim-section="messages"]');
    await page.click('[data-sim-section="identity"]');
    assert.equal(await page.inputValue('#simIdSn'), 'BAD');
    const count = sent.length;
    await page.fill('#simIdSn', 'abc');
    await page.click('#simIdApply');
    await ok(page);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#simIdBar')) && !document.querySelector('#simIdBar').classList.contains('is-dirty'));
    assert.deepEqual(sent.slice(count).map((s) => s.payload), [{ hardware: 'p@1:A15', serial_number: 'ABC' }]);

    // 报文：一行合成完整设置
    await page.click('[data-sim-section="messages"]');
    await page.selectOption('[data-sim-msgf="42:enabled"]', 'false');
    await page.waitForTimeout(150);
    assert.deepEqual(sent.at(-1).payload, { message_policy: { id: '42', options: { enabled: false } } });

    // 管理：被占用时确认接管，只接管受影响的接收机，然后重试原操作
    const busy = await open({ busy: true });
    await busy.page.click('[data-sim-view="manage"]');
    await busy.page.selectOption('#simMgSource', 'R20');
    await busy.page.click('[data-sim-mg="target"][data-value="R3"]');
    await busy.page.click('[data-sim-mg="field"][data-value="power"]');
    await busy.page.click('[data-sim-mg="associate"]');
    await ok(busy.page);
    await busy.page.waitForFunction(() => !document.querySelector('[data-sim-mg="target"][aria-checked="true"]'));
    assert.deepEqual(busy.sent, [{ claim: ['R3'], takeover: true }, { receiver_ids: [], payload: { receivers: { operation: 'copy', source: 'R20', targets: ['R3'], fields: ['power'] } }, wait: true }]);

    // 普通成员也能新建和删除，只有独立端口限管理员；旧版代理给出更新提示
    const member = await open({ admin: false, features: [] });
    await member.page.click('[data-sim-section="identity"]');
    assert.ok(await member.page.isVisible('text=需要更新笔记本上的模拟接收机'));
    await member.page.click('[data-sim-view="manage"]');
    assert.ok(await member.page.isDisabled('[data-sim-mg="endpoint"][data-id="R3"]'));
    await member.page.click('[data-sim-mg="toggle-offline"]');
    await member.page.click('[data-sim-mg="delete"][data-id="R100"]');
    await member.page.click('#taskOpDialog button:has-text("删除")');
    await member.page.waitForTimeout(150);
    await member.page.click('[data-sim-mg="create"]');
    await member.page.click('#taskOpDialog button:has-text("创建")');
    await member.page.waitForTimeout(150);
    assert.deepEqual(member.sent.map((s) => s.payload.receivers.operation), ['delete', 'create']);
    console.log('simulator pages: ok');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error(err); process.exit(1); });
