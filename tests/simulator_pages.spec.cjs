// Run: node tests/simulator_pages.spec.cjs (requires playwright, or PLAYWRIGHT_MODULE).
// 模拟接收机页：左栏搜索、接收机身份、报文、卫星、素材与视频、运行监控、虚拟接收机与场景管理、旧版代理提示。接口全部打桩。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..', 'frontend');

const receiver = (i, online) => ({ id: `R${i}`, label: `手机 192.168.1.${i} · R${i}`, name: 'SA2', serial: `SN${i}`, last_host: `192.168.1.${i}`, online, enabled: true, connections: [] });
const sat = (prn, azimuth, elevation) => ({ system: 'GPS', receiver_prn: prn, display_id: `G0${prn}`, name: '', azimuth, elevation, enabled: true, signal_strengths: [40, 38, 0, 0, 0, 0], signal_flags: [1, 1, 0, 0, 0, 0] });
const full = (r) => ({ ...r, coordinate: { latitude: 31, longitude: 121, ellipsoid_height: 10, undulation: 0, position_type: 50 }, cameras: { bottom_enabled: true }, connections: [{ role: 'main', host: r.last_host, port: 25001 }, { role: 'camera-bottom', host: r.last_host, port: 25002 }],
  host_camera: { state: 'off', detail: '使用手机采集或视频文件', name: '' }, video_sources: { bottom: {}, side: { active: true, width: 640, height: 480, fps: 15 } }, firmware_upgrade: { phase: 'idle', fault: { preset: { scenario: 'normal' } } }, sounder: { traffic: [{ time: '10:00:00', text: '旧' }, { time: '10:00:01', text: '新' }] },
  configuration: { identity_mode: 'model', profile: { firmware_upgrade: { enabled: false, protocol: '100k' } }, messages: {}, features: [], registers: [], satellites: [sat(1, 10, 45), sat(2, 200, 60)], motion: { mode: 'static', limits: {} },
    replay: { source: '', pure: false }, video: { bottom: null, side: null, share_live_video: true, live_rotations: { 1: 0, 2: 90 }, host_camera: null } } });
const catalog = { firmwares: [{ id: 'p@1', label: '1 · P' }], hardware: [['p@1:A1', 'p@1', 'A1', 'T70', 0], ['p@1:A15', 'p@1', 'A15', 'T80', 1]], sn_policies: [{ value: 'standard', label: '标准', hint: '9 位' }],
  components: [{ prefix: 'gnss', label: 'GNSS', version: 'gnss_version' }], upgrade_options: [], upgrade_phases: { idle: '等待升级' }, upgrade_failures: {}, fault_scenarios: [{ value: 'normal', label: '正常升级', fields: [], trigger_phases: [] }],
  fault_fields: [], functions: {}, function_statuses: {}, default_registers: [], features: {}, messages: { 42: 'BESTPOS' }, domains: { position: '坐标位置', power: '电池与供电' }, associations: { 复制一次: '复制', 持续跟随: '跟随', 共同修改: '共同' } };
const data = {
  satellite_catalog: { systems: [{ name: 'GPS', prefix: 'G', start: 1, slots: 32 }, { name: 'BDS', prefix: 'C', start: 141, slots: 63 }], defaults: [sat(5, 0, 30)] },
  media_files: { folder: 'D:\\media', files: [{ path: 'D:\\media\\a.h264', name: 'a.h264', folder: 'video', kind: 'video', size: 2048 }, { path: 'D:\\media\\b.smtr', name: 'b.smtr', folder: '', kind: 'position', size: 10 }] },
  camera_devices: { cameras: [{ backend: 'dshow', identifier: 'cam-1', name: 'USB 摄像头' }] },
  scene_list: { scenes: [{ name: '旧场景', size: 1, modified: 1 }] },
};
const logLines = [{ seq: 1, at: 100, source: 'receiver', text: '[R3] [main] connected' }, { seq: 2, at: 101, source: 'software', text: '[R3] [main] RX from app: <b>log version</b>' }, { seq: 3, at: 102, source: 'receiver', text: '[R20] [main] other' }];
const schema = { version: 2, sections: [{ id: 'sounder', title: '海洋测量', icon: 'sounder' }, { id: 'motion', title: '运动', icon: 'motion' }], readouts: [], groups: [
  { id: 'coord', section: 'motion', title: '坐标', mode: 'apply', submit_label: '应用坐标', fields: [{ key: 'latitude', label: '纬度', type: 'number', angle: 'latitude', min: -90, max: 90, decimals: 9, state: 'coordinate.latitude' }] },
  { id: 'path', section: 'motion', title: '路径', mode: 'apply', submit_label: '开始路径', fields: [{ key: 'motion_path.params.legs', label: '航点', type: 'text', multiline: true, default: '1 1 1 0' }] },
  { id: 'joy', section: 'motion', title: '摇杆', widget: 'joystick' },
  { id: 'inject', section: 'sounder', title: '注入', mode: 'apply', submit_label: '注入一行', fields: [{ key: 'sounder.inject', label: '内容', type: 'text', default: 'A', presets: [{ label: '南方', value: '@SIC' }] }] },
  { id: 'log', section: 'sounder', title: '记录', widget: 'log', log: { state: 'sounder.traffic', newest_first: true, columns: [{ key: 'time', label: '时间' }, { key: 'text', label: '内容' }] } },
  { id: 'biglog', section: 'sounder', title: '通信', widget: 'log', wide: true, log: { state: 'sounder.traffic', query: 'sounder_log', newest_first: true, columns: [{ key: 'direction', label: '方向', map: { p: '软件 → 接收机', r: '接收机 → 软件' } }, { key: 'text', label: '内容', mono: true }],
    filters: [{ key: 'sender', label: '发送方', options: [{ value: 'phone', label: '软件' }, { value: 'receiver', label: '接收机' }] }, { key: 'kind', label: '内容', options: [{ value: 'depth', label: '水深' }, { value: 'link', label: '供电' }] }] } }] };
const bigLog = Array.from({ length: 700 }, (_, i) => ({ seq: i + 1, time: '10:00:00.000', direction: i % 100 ? 'r' : 'p', sender: i % 100 ? 'receiver' : 'phone', kind: i % 100 ? 'depth' : 'link', text: i % 100 ? `水深 ${i + 1}` : `<b>供电 ${i + 1}</b>` }));

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const open = async ({ features = ['query', 'services'], admin = true, busy = false } = {}) => {
      const page = await browser.newPage();
      page.setDefaultTimeout(5000);
      const sent = [];
      let onlinePolls = 0;
      const soundersLog = ({ after, epoch }) => { const all = [...bigLog, ...page.__extra || []].filter((r) => epoch !== 'e' || r.seq > after); const records = all.slice(0, 400); return { epoch: 'e', last: records.length ? records.at(-1).seq : after, more: all.length > 400, capacity: 5000, records }; };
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
        if (url.pathname.endsWith('/query')) { await new Promise((r) => setTimeout(r, 60));
          const answer = body.name === 'identity_catalog' ? catalog : body.name === 'sounder_log' ? soundersLog(body.args) : body.name === 'service_log' ? { last: 3, lines: logLines.filter((l) => l.seq > body.args.after) }
            : body.name === 'satellite_online' ? (onlinePolls++ < 1 ? { pending: true } : { satellites: [sat(7, 5, 5)], missing: ['QZSS'], stale: [], errors: [] }) : data[body.name] || form(body.args.draft);
          return route.fulfill({ json: { ok: true, data: answer } }); }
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

    // 通信记录：完整记录分页读完；按发送方、内容、文字筛选；翻看旧记录时不跳；暂停、清空、恢复
    const log = '[data-sim-logtools="biglog"]';
    const texts = () => page.$$eval(`${log} tbody td:nth-child(2)`, (els) => els.map((el) => el.textContent));
    const note = (text) => page.waitForFunction(([sel, want]) => document.querySelector(`${sel} [data-sim-lognote]`).textContent.includes(want), [log, text]);
    await note('符合 700 条，共 700 条');
    assert.deepEqual([(await texts()).length, (await texts())[0]], [300, '水深 700']);
    await page.click(`${log} [data-sim-logop="more"]`);
    assert.equal((await texts()).length, 600);
    await page.click(`${log} button:has-text("软件 7")`);
    await note('符合 7 条');
    assert.equal((await texts())[0], '<b>供电 601</b>');
    await page.click(`${log} button:has-text("水深 693")`);
    await page.waitForSelector(`${log} >> text=没有符合条件的记录`);
    await page.click(`${log} button:has-text("软件 7")`);
    await page.fill(`${log} [data-sim-logsearch]`, '接收机 69');
    await note('符合 17 条');
    await page.fill(`${log} [data-sim-logsearch]`, '');
    await page.click(`${log} [data-sim-logchip="kind"][data-value=""]`);
    const box = page.locator(`${log} [data-sim-grouplog]`);
    const topRow = () => box.evaluate((el) => { const y = el.getBoundingClientRect().top + el.querySelector('thead').offsetHeight; return [...el.querySelectorAll('tbody tr')].find((tr) => tr.getBoundingClientRect().bottom > y + 1).dataset.seq; });
    await box.evaluate((el) => { el.scrollTop = 2000; });
    const anchored = await topRow();
    page.__extra = [{ seq: 701, direction: 'p', sender: 'phone', kind: 'link', text: '新到' }];
    await note('共 701 条');
    assert.equal(await topRow(), anchored);
    await page.click(`${log} [data-sim-logop="pause"]`);
    page.__extra.push({ seq: 702, direction: 'p', sender: 'phone', kind: 'link', text: '暂停后' });
    await note('已暂停，新到 1 条');
    assert.equal((await texts())[0], '新到');
    await page.click(`${log} [data-sim-logop="pause"]`);
    assert.equal((await texts())[0], '暂停后');
    await page.click(`${log} [data-sim-logop="clear"]`);
    await page.waitForSelector(`${log} >> text=已清空显示`);
    await page.click(`${log} [data-sim-logop="clear"]`);
    assert.equal((await texts())[0], '暂停后');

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

    // 度分秒坐标、多行航点
    await page.click('[data-sim-section="motion"]');
    const typeLatitude = async (text) => { const n = sent.length; await page.fill('#sim-f-coord-0', text); await page.click('[data-sim-apply="coord"]'); await page.waitForTimeout(150); return sent.slice(n).map((s) => s.payload.latitude); };
    assert.deepEqual(await typeLatitude('31°21\'00"N'), [31.35]);
    assert.deepEqual(await typeLatitude('南纬31度30分'), [-31.5]);
    for (const bad of ['31 60 0', '121E', '-31N', '1 2 3 4', '3x', '95']) assert.deepEqual(await typeLatitude(bad), [], bad);
    await page.click('[data-sim-revert="coord"]');
    await page.fill('#sim-f-path-0', '50 0 1.5 2\n0 -50 1.5 0');
    await page.click('[data-sim-apply="path"]');
    await page.waitForTimeout(150);
    assert.deepEqual(sent.at(-1).payload, { motion_path: { params: { legs: '50 0 1.5 2\n0 -50 1.5 0' } } });

    // 摇杆：松键保持油门、Shift 加速、空格急停、点别处停下
    const drives = () => sent.map((s) => s.payload.motion_drive).filter(Boolean);
    await page.check('#simJoyHold');
    await page.focus('#simJoyPad');
    await page.keyboard.press('Shift');
    await page.waitForTimeout(200);
    assert.equal(drives().length, 0);
    await page.keyboard.down('Shift'); await page.keyboard.down('w'); await page.waitForTimeout(400);
    assert.ok(drives().at(-1).forward === 1 && drives().at(-1).boost === true);
    await page.keyboard.up('w'); await page.keyboard.up('Shift'); await page.waitForTimeout(400);
    assert.ok(drives().at(-1).forward === 1 && !drives().at(-1).boost);
    await page.keyboard.press('Space'); await page.waitForTimeout(400);
    const stopped = drives().length;
    await page.waitForTimeout(300);
    assert.equal(drives().length, stopped);
    await page.keyboard.down('w'); await page.keyboard.up('w'); await page.waitForTimeout(300);
    assert.equal(drives().at(-1).forward, 1);
    await page.focus('#simJoyHold'); await page.waitForTimeout(400);
    assert.equal(drives().at(-1).forward, 0);

    // 卫星：编辑是草稿，应用才整体下发；校验、在线轨道轮询、导入
    await page.click('[data-sim-section="satellites"]');
    await page.waitForSelector('#simSatTable tbody tr:nth-child(2)');
    const before = sent.length;
    await page.click('#simSatSky [data-value="2"]');
    assert.equal(await page.inputValue('#simSat-slot'), '2');
    await page.fill('#simSat-azimuth', '360');
    await page.click('[data-sim-sat="upsert"]');
    assert.ok(await page.isVisible('#simSatFormError'));
    await page.fill('#simSat-azimuth', '90');
    await page.click('[data-sim-sat="upsert"]');
    await page.uncheck('[data-sim-saton="1"]');
    await page.click('[data-sim-section="motion"]');
    await page.click('[data-sim-section="satellites"]');
    assert.equal(sent.length, before);
    await page.click('[data-sim-sat="apply"]');
    await page.waitForTimeout(150);
    assert.deepEqual(sent.at(-1).payload.satellites.map((s) => [s.receiver_prn, s.azimuth, s.enabled]).sort(), [[1, 10, false], [2, 90, true]]);
    await page.click('[data-sim-sat="online"]');
    await page.waitForSelector('#simSatNotice:has-text("QZSS")');
    assert.ok(await page.isVisible('#simSatTable :text("G07")'));
    const upload = (value) => page.setInputFiles('#simSatFile', { name: 's.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
    await upload({ satellites: [{ system: 'GPS', receiver_prn: 99, azimuth: 1, elevation: 1, signal_strengths: [1, 0, 0, 0, 0, 0] }] });
    await page.waitForSelector('#simSatNotice:has-text("第 1 颗")');
    await upload({ schema: 'surveymaster-satellite-scene/v1', satellites: [sat(9, 1, 1)] });
    await page.click('#taskOpDialog button:has-text("替换")');
    await page.waitForSelector('#simSatTable :text("G09")');
    await page.click('[data-sim-sat="revert"]');

    // 素材与视频：只能选列表里的文件；摄像头检测后应用
    await page.click('[data-sim-section="media"]');
    await page.waitForSelector('#simMdPos option:nth-child(2)', { state: 'attached' });
    assert.ok(await page.isDisabled('[data-sim-md="source"]'));
    await page.selectOption('#simMdPos', 'D:\\media\\b.smtr');
    await page.click('[data-sim-md="source"]');
    await page.waitForTimeout(150);
    assert.deepEqual(sent.at(-1).payload, { position_source_file: 'D:\\media\\b.smtr' });
    await page.selectOption('#simMd-bottom', 'D:\\media\\a.h264');
    await page.fill('#simMd-fps', '25');
    await page.click('[data-sim-md="video-apply"]');
    await page.waitForTimeout(150);
    assert.deepEqual([sent.at(-1).payload.video.bottom.fps, sent.at(-1).payload.video.bottom.rotation, sent.at(-1).payload.video.side], [25, 270, null]);
    await page.selectOption('#simMd-side-live', '180');
    await page.waitForTimeout(150);
    assert.deepEqual(sent.at(-1).payload, { side_live_rotation: 180 });
    await page.click('[data-sim-md="host-mode"][data-value="1"]');
    await page.waitForSelector('#simMdCam option:has-text("USB")', { state: 'attached' });
    await page.click('[data-sim-md="host-apply"]');
    await page.waitForTimeout(150);
    assert.deepEqual(sent.at(-1).payload, { video: { host_camera: data.camera_devices.cameras[0] } });

    // 监控：链路、借用另一路画面、日志按接收机和来源筛选，内容按文本显示
    await page.click('[data-sim-section="monitor"]');
    await page.waitForFunction(() => document.querySelectorAll('#simMonLog > div').length === 2);
    assert.ok((await page.textContent('#simMonLinks')).includes('已连接 192.168.1.3:25001'));
    assert.ok((await page.textContent('#simMonVideo')).includes('手机采集（借用侧面画面）'));
    assert.equal(await page.locator('#simMonLog span b').count(), 0);
    await page.uncheck('[data-sim-mon="mine"]');
    assert.equal(await page.locator('#simMonLog > div').count(), 3);
    await page.uncheck('[data-sim-mon="receiver"]');
    assert.equal(await page.locator('#simMonLog > div').count(), 1);
    await page.check('[data-sim-mon="receiver"]');
    await page.click('[data-sim-monop="clear"]');
    assert.equal(await page.locator('#simMonLog > div').count(), 0);

    // 场景：管理员可覆盖和载入
    await page.click('[data-sim-view="manage"]');
    await page.click('[data-sim-mg="scene-load"]');
    await page.click('#taskOpDialog button:has-text("载入")');
    await page.waitForTimeout(150);
    assert.deepEqual(sent.at(-1).payload, { receivers: { operation: 'load_scene', name: '旧场景' } });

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
    await member.page.click('[data-sim-section="satellites"]');
    assert.ok(await member.page.isVisible('text=需要更新笔记本上的模拟接收机'));
    await member.page.click('[data-sim-view="manage"]');
    assert.equal(await member.page.locator('[data-sim-mg="scene-save"]').count(), 0);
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
