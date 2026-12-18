// 模拟接收机远程控制（2026-12-18）
// 笔记本上的模拟接收机经 remote_agent 接入平台；本页按模拟器上报的 control_schema 自动生成表单，
// 平台只做鉴权 / 占用 / 审计 / 透明转发。模拟器新增功能只需在其 control_schema.json 里加描述，本页不用改。
// 特殊交互（气泡、摇杆）按 group.widget 手写；未知 widget 退回普通表单。样式 weave.css R34 .sim-*。
import { api } from '../api.js';
import { confirmDialog } from '../components/dialog.js?v=20261130-bv-1';

const POLL_MS = 500;
const LIST_MS = 5000;
const LIVE_THROTTLE_MS = 120;
const DRIVE_HEARTBEAT_MS = 100;
const MY_HOST_KEY = 'omniqa.simulator.myHost';
const DEVICE_KEY = 'omniqa.simulator.device';

const S = {
  devices: [],
  agentEnabled: true,
  deviceId: null,
  detail: null,
  schema: null,
  schemaHash: null,
  state: null,
  stateVersion: null,
  receiverId: null,
  me: null,
  dirty: {},          // groupId -> true：用户改过、尚未应用，停止用状态回填
  pollTimer: null,
  listTimer: null,
  polling: false,
  lastListAt: 0,
  renderedKey: '',
  advancedOpen: false,
  // 字段元素 id -> { value, until }：刚发出的值，状态追上（或超时）之前不用旧状态覆盖输入框
  pendingFields: {},
  seq: 0,
};

const PENDING_FIELD_MS = 6000;

// 序号只在本页面内递增，通道名带上页面随机 ID：平台按 (用户, 接收机, 通道) 记住最新序号，
// 旧序号视为被超车的旧值丢弃。不用时钟，避免两台电脑时间不一致或系统时间回拨时误丢指令。
const CLIENT_ID = Math.random().toString(36).slice(2, 10);
function nextSeq() {
  S.seq += 1;
  return S.seq;
}

function markPending(elId, value) {
  if (elId) S.pendingFields[elId] = { value, until: Date.now() + PENDING_FIELD_MS };
}

// 内容没变就不动 DOM：每秒刷新时不打断点击 / 悬停。
function setHtml(el, html) {
  if (!el || el.__simHtml === html) return;
  el.__simHtml = html;
  el.innerHTML = html;
}

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = (msg, type = 'success') => window.showMessage && window.showMessage(msg, type);
const enc = encodeURIComponent;

function tabVisible() {
  const el = $('tab-simulator');
  return !!el && !el.classList.contains('hidden') && document.visibilityState !== 'hidden';
}

function myHost() { try { return localStorage.getItem(MY_HOST_KEY) || ''; } catch { return ''; } }
function setMyHost(host) { try { localStorage.setItem(MY_HOST_KEY, host || ''); } catch {} }

// ── 路径 / 取值 ─────────────────────────────────────────────────────────────

function getPath(obj, path) {
  if (!path) return undefined;
  return String(path).split('.').reduce((cur, key) => (cur == null ? undefined : cur[key]), obj);
}

function setPath(target, path, value) {
  const keys = String(path).split('.');
  let cur = target;
  keys.slice(0, -1).forEach((k) => {
    if (cur[k] == null || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k];
  });
  cur[keys[keys.length - 1]] = value;
}

function deepMerge(target, source) {
  Object.entries(source || {}).forEach(([k, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      deepMerge(target[k], v);
    } else {
      target[k] = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
    }
  });
  return target;
}

// 全部接收机的摘要（列表用）；完整状态只拉当前选中的那台
function receivers() { return (S.detail && S.detail.receivers) || []; }
function currentReceiver() { return ((S.state && S.state.receivers) || []).find((r) => r.id === S.receiverId) || null; }

function stateValue(spec, receiver) {
  if (!receiver || !spec.state) return undefined;
  let value = getPath(receiver, spec.state);
  if (spec.state_minus != null && typeof value === 'number') {
    const minus = getPath(receiver, spec.state_minus);
    if (typeof minus === 'number') value -= minus;
  }
  return value;
}

function fieldId(groupId, index) { return `sim-f-${groupId}-${index}`; }
function fieldKeys(field) { return Array.isArray(field.key) ? field.key : [field.key]; }

function formatNumber(value, decimals) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value == null ? '' : String(value);
  return decimals != null ? value.toFixed(decimals) : String(value);
}

function formatReadout(spec, receiver) {
  let value = stateValue(spec, receiver);
  if (value === undefined || value === null || value === '') return '—';
  if (spec.map) {
    const mapped = spec.map[String(value)];
    if (mapped != null) value = mapped;
  } else if (typeof value === 'number') {
    value = formatNumber(value, spec.decimals);
  }
  let text = String(value);
  if (spec.suffix_state) {
    const suffix = getPath(receiver, spec.suffix_state);
    if (suffix != null) text += (spec.separator || ' ') + suffix;
  }
  if (spec.unit) text += ' ' + spec.unit;
  return text;
}

// ── 数据加载 ─────────────────────────────────────────────────────────────────

async function loadDevices() {
  const res = await api('/api/simulator/devices');
  const data = await res.json();
  S.devices = data.devices || [];
  S.agentEnabled = data.agent_enabled !== false;
  S.lastListAt = Date.now();
  if (!S.deviceId || !S.devices.some((d) => d.device_id === S.deviceId)) {
    let saved = '';
    try { saved = localStorage.getItem(DEVICE_KEY) || ''; } catch {}
    const pick = S.devices.find((d) => d.device_id === saved) || S.devices.find((d) => d.online) || S.devices[0];
    selectDevice(pick ? pick.device_id : null, { load: false });
  }
}

async function loadDetail() {
  if (!S.deviceId) { S.detail = null; return; }
  const qs = new URLSearchParams();
  if (S.stateVersion != null) qs.set('state_version', String(S.stateVersion));
  if (S.schemaHash) qs.set('schema_hash', S.schemaHash);
  if (S.receiverId) qs.set('receiver_id', S.receiverId);
  let res;
  try {
    res = await api(`/api/simulator/devices/${enc(S.deviceId)}?${qs}`);
  } catch (err) {
    if (err.status === 404) { S.detail = null; S.deviceId = null; return; }
    throw err;
  }
  const data = await res.json();
  if ('schema' in data) { S.schema = data.schema; S.schemaHash = data.schema_hash || null; S.renderedKey = ''; }
  if ('state' in data) { S.state = data.state; }
  S.stateVersion = data.state_version;
  S.me = data.me || S.me;
  S.detail = data;
  const before = S.receiverId;
  autoSelectReceiver();
  // 选中的接收机变了（首次加载 / 原实例消失），或状态里还没有它：马上按新接收机再拉一次完整状态
  if (S.receiverId && (S.receiverId !== before || !currentReceiver()) && !S._refetching) {
    S._refetching = true;
    S.stateVersion = null;
    try { await loadDetail(); } finally { S._refetching = false; }
  }
}

function autoSelectReceiver() {
  const list = receivers();
  if (S.receiverId && list.some((r) => r.id === S.receiverId)) return;
  const host = myHost();
  const pick = (host && list.find((r) => r.last_host === host))
    || list.find((r) => r.online) || list[0];
  S.receiverId = pick ? pick.id : null;
  S.dirty = {};
}

function selectDevice(deviceId, { load = true } = {}) {
  if (S.deviceId === deviceId) return;
  S.deviceId = deviceId;
  S.detail = null; S.schema = null; S.schemaHash = null; S.state = null; S.stateVersion = null;
  S.receiverId = null; S.dirty = {}; S.renderedKey = '';
  try { if (deviceId) localStorage.setItem(DEVICE_KEY, deviceId); } catch {}
  if (load) refresh().catch((err) => toast(err.message || '加载失败', 'error'));
}

async function refresh() {
  if (S.polling) return;
  S.polling = true;
  try {
    if (!S.devices.length || Date.now() - S.lastListAt >= LIST_MS) await loadDevices();
    await loadDetail();
    render();
  } finally {
    S.polling = false;
  }
}

function startPolling() {
  stopPolling();
  S.pollTimer = setInterval(() => {
    if (!tabVisible()) { if ($('tab-simulator')?.classList.contains('hidden')) stopPolling(); return; }
    refresh().catch(() => {});
  }, POLL_MS);
}

function stopPolling() {
  if (S.pollTimer) clearInterval(S.pollTimer);
  S.pollTimer = null;
  stopDrive(true);
}

export async function activate() {
  const root = $('simulatorRoot');
  if (root && !root.dataset.ready) {
    root.innerHTML = '<div class="sim-placeholder">正在连接模拟接收机…</div>';
    root.dataset.ready = '1';
  }
  S.lastListAt = 0;
  await refresh();
  startPolling();
}

// ── 指令下发 ─────────────────────────────────────────────────────────────────

let takeoverPrompt = null;

async function send(payload, { wait = true, quiet = false, receiverId = S.receiverId, slot = null } = {}) {
  if (!S.deviceId || !receiverId) { if (!quiet) toast('请先选择接收机', 'error'); return false; }
  try {
    const body = { receiver_ids: [receiverId], payload, wait };
    if (slot) { body.slot = `${CLIENT_ID}/${slot}`.slice(0, 64); body.seq = nextSeq(); }
    const res = await api(`/api/simulator/devices/${enc(S.deviceId)}/commands`, { method: 'POST', body });
    const data = await res.json();
    if (data.ok === false) {
      if (!quiet) toast(`接收机拒绝：${data.error || '执行失败'}`, 'error');
      return false;
    }
    if (wait && data.pending && !quiet) toast('已下发，接收机确认超时，请留意状态是否变化', 'warning');
    if (!slot) { S.lastListAt = 0; setTimeout(() => refresh().catch(() => {}), 150); }
    return true;
  } catch (err) {
    if (err.status === 409 && /正在操作/.test(err.message || '')) {
      if (takeoverPrompt) return false;
      takeoverPrompt = confirmDialog({
        title: '接收机正在被其他人操作', message: `${err.message}\n\n接管后对方的操作会被拦截，确定接管？`,
        okText: '接管', icon: 'i-alert',
      });
      const ok = await takeoverPrompt;
      takeoverPrompt = null;
      if (!ok) return false;
      if (!(await claim(true))) return false;
      return send(payload, { wait, quiet, receiverId, slot });
    }
    if (!quiet) toast(err.message || '下发失败', 'error');
    return false;
  }
}

async function claim(takeover) {
  try {
    const res = await api(`/api/simulator/devices/${enc(S.deviceId)}/claim`, {
      method: 'POST', body: { receiver_ids: [S.receiverId], takeover: !!takeover },
    });
    const data = await res.json();
    if (data.taken_over && data.taken_over.length) toast(`已接管（原操作人：${data.taken_over.map((t) => t.from).join('、')}）`);
    await refresh();
    return true;
  } catch (err) {
    toast(err.message || '占用失败', 'error');
    return false;
  }
}

async function release() {
  try {
    await api(`/api/simulator/devices/${enc(S.deviceId)}/release`, {
      method: 'POST', body: { receiver_ids: [S.receiverId] },
    });
    toast('已释放操作占用');
    await refresh();
  } catch (err) {
    toast(err.message || '释放失败', 'error');
  }
}

// 实时下发（拖动滑块 / 气泡 / 摇杆）：每个通道同一时刻只有一个请求在途，期间只保留最新值。
// 平台处理慢时，并发请求会互相超车、旧值最后生效；串行 + 序号保证接收机最终停在最后一次输入上。
const liveSlots = new Map();
function sendLive(slot, payload, { throttleMs = LIVE_THROTTLE_MS, receiverId = S.receiverId } = {}) {
  let s = liveSlots.get(slot);
  if (!s) { s = { timer: null, pending: null, receiverId: null, inflight: false, last: 0 }; liveSlots.set(slot, s); }
  s.pending = payload;
  s.receiverId = receiverId;
  const pump = () => {
    if (s.inflight || s.timer || !s.pending) return;
    const wait = throttleMs - (Date.now() - s.last);
    if (wait > 0) { s.timer = setTimeout(() => { s.timer = null; pump(); }, wait); return; }
    const body = s.pending; s.pending = null;
    s.inflight = true;
    s.last = Date.now();
    send(body, { wait: false, quiet: true, receiverId: s.receiverId, slot })
      .then((ok) => { if (!ok) refresh().catch(() => {}); })
      .finally(() => { s.inflight = false; pump(); });
  };
  pump();
}

// ── 渲染：外框 ───────────────────────────────────────────────────────────────

function render() {
  const root = $('simulatorRoot');
  if (!root) return;
  if (!S.agentEnabled && !S.devices.length) {
    root.innerHTML = emptyHtml('模拟接收机接入未启用',
      '管理员需要在平台服务器的 .env 里设置 APP_SIMULATOR_AGENT_TOKEN 并重启平台，然后在笔记本上用同一个密钥启动 start_remote_agent.cmd。');
    S.renderedKey = '';
    return;
  }
  if (!S.devices.length) {
    root.innerHTML = emptyHtml('还没有模拟接收机接入',
      '在装有模拟接收机的笔记本上运行 start_remote_agent.cmd（首次需带 --platform 平台地址 --token 接入密钥 --save-config），连上后这里会自动出现。');
    S.renderedKey = '';
    return;
  }
  const device = S.detail || S.devices.find((d) => d.device_id === S.deviceId) || {};
  const rec = currentReceiver();
  const key = [S.deviceId, S.receiverId, S.schemaHash, device.online && device.service_online ? 1 : 0, !!rec].join('|');
  if (key !== S.renderedKey || !root.querySelector('.sim-shell')) {
    root.innerHTML = shellHtml();
    if (!root.dataset.bound) { bindRoot(root); root.dataset.bound = '1'; }
    bindShell(root);
    S.renderedKey = key;
  }
  updateLive();
}

function emptyHtml(title, desc) {
  return `<div class="sim-empty"><svg class="sim-empty-ic"><use href="#i-radar"/></svg><h3>${esc(title)}</h3><p>${esc(desc)}</p></div>`;
}

function shellHtml() {
  const device = S.detail || {};
  const deviceOptions = S.devices.map((d) => `<option value="${esc(d.device_id)}" ${d.device_id === S.deviceId ? 'selected' : ''}>${esc(d.name)}${d.online ? '' : '（离线）'}</option>`).join('');
  const usable = device.online && device.service_online;
  const groups = (S.schema && S.schema.groups) || [];
  const rec = currentReceiver();
  let main;
  if (!device.online) {
    main = emptyHtml('远程代理已离线', `笔记本上的代理窗口没有运行，或笔记本与平台网络不通。最后同步：${device.last_seen || '无'}`);
  } else if (!device.service_online) {
    main = emptyHtml('模拟接收机服务未启动', `${device.service_error || ''}\n请在笔记本的模拟接收机界面点击「启动服务」。`);
  } else if (!S.schema) {
    main = emptyHtml('等待控制项描述', '代理已连接，正在上报控制项描述文件…');
  } else if (!rec && receivers().length) {
    main = '<div class="sim-placeholder">正在读取接收机状态…</div>';
  } else if (!rec) {
    main = emptyHtml('没有接收机实例', '模拟器里还没有虚拟接收机。手机连上 192.168.1.8 后会自动出现。');
  } else {
    main = `
      <div class="sim-claimbar" id="simClaimBar"></div>
      <div class="sim-readouts" id="simReadouts"></div>
      <div class="sim-groups">${groups.map(groupHtml).join('')}</div>
      <details class="sim-card sim-advanced" id="simAdvanced" ${S.advancedOpen ? 'open' : ''}>
        <summary><svg class="ui-ic"><use href="#i-code"/></svg>高级：直接发送控制 JSON / 查看完整状态</summary>
        <p class="sim-hint">新功能还没写进描述文件时，可在这里直接发送控制对象（与模拟器 stdin 协议相同，receiver_ids 由平台自动填写）。</p>
        <textarea id="simRawJson" class="sim-raw" spellcheck="false" placeholder='{"battery_a": 80}'></textarea>
        <div class="sim-actions"><button id="simRawSend"><svg class="ui-ic"><use href="#i-send"/></svg>发送</button></div>
        <pre class="sim-state" id="simStateJson"></pre>
      </details>`;
  }
  return `
    <div class="sim-shell">
      <div class="sim-topbar">
        ${S.devices.length > 1 ? `<select id="simDeviceSelect" class="sim-device-select">${deviceOptions}</select>` : `<strong class="sim-device-name">${esc(device.name || S.deviceId || '')}</strong>`}
        <div class="sim-chips" id="simChips"></div>
        ${S.me && S.me.is_admin && !device.online ? '<button class="secondary" id="simRemoveDevice">移除此设备</button>' : ''}
      </div>
      <div class="sim-layout ${usable && S.schema ? '' : 'is-single'}">
        ${usable && S.schema ? '<aside class="sim-card sim-receivers"><div class="sim-card-head"><h3>虚拟接收机</h3><span class="sim-hint">按手机 IP 区分，每台独立</span></div><div id="simReceiverList"></div></aside>' : ''}
        <main class="sim-main">${main}</main>
      </div>
      <section class="sim-card sim-log"><div class="sim-card-head"><h3>操作记录</h3><span class="sim-hint">平台重启后清空；非连续操作同时写入审计日志</span></div><div id="simLog"></div></section>
    </div>`;
}

function groupHtml(group) {
  const fields = (group.fields || []).map((f, i) => fieldHtml(group, f, i)).join('');
  const widget = group.widget === 'attitude' ? attitudeHtml(group)
    : group.widget === 'joystick' ? joystickHtml(group) : '';
  const actions = (group.actions || []).map((a, i) => `<button type="button" class="${a.tone === 'danger' ? 'danger' : 'secondary'}" data-sim-action="${esc(group.id)}:${i}">${esc(a.label)}</button>`).join('');
  const applyBar = group.mode === 'apply' && (group.fields || []).length
    ? `<div class="sim-actions sim-apply"><button type="button" data-sim-apply="${esc(group.id)}">${esc(group.submit_label || '应用')}</button><button type="button" class="secondary" data-sim-revert="${esc(group.id)}">还原</button><span class="sim-dirty-tip" data-sim-dirty="${esc(group.id)}">有未应用的修改</span></div>`
    : '';
  return `
    <section class="sim-card sim-group sim-group--${esc(group.widget || 'form')}" data-sim-group="${esc(group.id)}">
      <div class="sim-card-head"><h3>${esc(group.title || group.id)}</h3>${group.mode === 'live' ? '<span class="sim-live-tag">实时生效</span>' : ''}</div>
      ${group.description ? `<p class="sim-hint">${esc(group.description)}</p>` : ''}
      ${widget}
      ${fields ? `<div class="sim-fields">${fields}</div>` : ''}
      ${applyBar}
      ${actions ? `<div class="sim-actions">${actions}</div>` : ''}
    </section>`;
}

function fieldHtml(group, field, index) {
  const id = fieldId(group.id, index);
  const label = `${esc(field.label || fieldKeys(field).join(', '))}${field.unit ? `<em>${esc(field.unit)}</em>` : ''}`;
  const attrs = `id="${id}" data-sim-field="${esc(group.id)}:${index}"`;
  let control;
  if (field.type === 'bool') {
    control = `<label class="sim-switch"><input type="checkbox" ${attrs}><span></span></label>`;
  } else if (field.type === 'select') {
    control = `<select ${attrs}>${(field.options || []).map((o, i) => `<option value="${i}">${esc(o.label != null ? o.label : o.value)}</option>`).join('')}</select>`;
  } else if (field.type === 'number' || field.type === 'int') {
    const step = field.type === 'int' ? 1 : (field.step || 'any');
    const minmax = `${field.min != null ? `min="${field.min}"` : ''} ${field.max != null ? `max="${field.max}"` : ''}`;
    const number = `<input type="number" step="${step}" ${minmax} ${attrs}>`;
    if (field.slider) {
      const smax = field.slider_max != null ? field.slider_max : field.max;
      control = `<div class="sim-slider"><input type="range" step="${step}" min="${field.min != null ? field.min : 0}" max="${smax != null ? smax : 100}" data-sim-range="${id}">${number}</div>`;
    } else {
      control = number;
    }
  } else {
    control = `<input type="text" ${attrs}>`;
  }
  return `<div class="sim-field ${field.type === 'bool' ? 'is-bool' : ''}" data-sim-wrap="${id}"><label for="${id}">${label}</label>${control}</div>`;
}

function attitudeHtml() {
  return `<div class="sim-attitude"><svg viewBox="0 0 220 220" class="sim-attitude-pad" id="simAttitudePad">
      <circle cx="110" cy="110" r="104" class="sim-ring"/>
      <circle cx="110" cy="110" r="80" class="sim-disc"/>
      <circle cx="110" cy="110" r="40" class="sim-grid"/>
      <line x1="30" y1="110" x2="190" y2="110" class="sim-grid"/><line x1="110" y1="30" x2="110" y2="190" class="sim-grid"/>
      <line x1="110" y1="110" x2="110" y2="14" class="sim-heading-line" id="simHeadingLine"/>
      <circle cx="110" cy="14" r="7" class="sim-heading-knob" id="simHeadingKnob"/>
      <circle cx="110" cy="110" r="10" class="sim-bubble" id="simBubble"/>
    </svg><div class="sim-attitude-meta" id="simAttitudeMeta"></div></div>`;
}

function joystickHtml() {
  return `<div class="sim-joystick">
      <svg viewBox="0 0 200 200" class="sim-joy-pad" id="simJoyPad">
        <circle cx="100" cy="100" r="92" class="sim-ring"/>
        <line x1="20" y1="100" x2="180" y2="100" class="sim-grid"/><line x1="100" y1="20" x2="100" y2="180" class="sim-grid"/>
        <text x="100" y="16" class="sim-joy-label">前进</text><text x="100" y="194" class="sim-joy-label">后退</text>
        <circle cx="100" cy="100" r="22" class="sim-joy-knob" id="simJoyKnob"/>
      </svg>
      <div class="sim-joy-side">
        <label class="sim-joy-climb">升降<input type="range" min="-1" max="1" step="0.05" value="0" id="simJoyClimb"></label>
        <label class="sim-check"><input type="checkbox" id="simJoyOmni">全向模式（东西 / 南北）</label>
        <div class="sim-joy-readout" id="simJoyReadout">松手自动回中</div>
      </div>
    </div>`;
}

// ── 渲染：实时刷新（不重建表单，保留焦点）──────────────────────────────────

function updateLive() {
  const device = S.detail || {};
  const chips = $('simChips');
  if (chips) {
    const c = [];
    c.push(device.online ? '<span class="sim-chip is-ok">代理在线</span>' : '<span class="sim-chip is-off">代理离线</span>');
    if (device.online) c.push(device.service_online ? '<span class="sim-chip is-ok">服务运行中</span>' : '<span class="sim-chip is-warn">服务未启动</span>');
    if (device.hostname) c.push(`<span class="sim-chip">${esc(device.hostname)}${device.remote_addr ? ' · ' + esc(device.remote_addr) : ''}</span>`);
    if (device.last_seen_seconds != null) c.push(`<span class="sim-chip">${device.last_seen_seconds < 3 ? '刚刚同步' : esc(device.last_seen_seconds) + ' 秒前同步'}</span>`);
    setHtml(chips, c.join(''));
  }
  renderReceiverList();
  renderClaimBar();
  renderReadouts();
  syncFields();
  renderAttitude();
  renderLog();
  const stateEl = $('simStateJson');
  if (stateEl && S.advancedOpen) stateEl.textContent = JSON.stringify(currentReceiver(), null, 2);
}

function renderReceiverList() {
  const box = $('simReceiverList');
  if (!box) return;
  const claims = (S.detail && S.detail.claims) || {};
  const host = myHost();
  const list = [...receivers()].sort((a, b) => (b.online - a.online) || String(a.id).localeCompare(String(b.id)));
  let html = list.map((r) => {
    const claim = claims[r.id];
    const mine = host && r.last_host === host;
    const holder = claim ? (S.me && claim.user_id === S.me.id ? '你在操作' : `${claim.user_name} 在操作`) : '';
    return `<button type="button" class="sim-rcv ${r.id === S.receiverId ? 'is-active' : ''}" data-sim-receiver="${esc(r.id)}">
        <span class="sim-dot ${r.online ? 'is-on' : ''}"></span>
        <span class="sim-rcv-main"><strong>${esc(r.label || r.id)}</strong><small>${esc(r.name || '')}${r.serial ? ' · SN ' + esc(r.serial) : ''}</small></span>
        <span class="sim-rcv-tags">${mine ? '<i class="sim-tag is-mine">我的手机</i>' : ''}${holder ? `<i class="sim-tag ${claim && S.me && claim.user_id === S.me.id ? 'is-me' : 'is-busy'}">${esc(holder)}</i>` : ''}</span>
      </button>`;
  }).join('') || '<div class="sim-hint">暂无接收机</div>';
  const rec = currentReceiver();
  if (rec && rec.last_host) {
    const isMine = rec.last_host === host;
    html += `<button type="button" class="secondary sim-mine-btn" id="simMarkMine">${isMine ? '取消“我的手机”标记' : `把 ${esc(rec.last_host)} 设为我的手机`}</button>`;
  }
  setHtml(box, html);
}

function renderClaimBar() {
  const bar = $('simClaimBar');
  if (!bar) return;
  const claim = ((S.detail && S.detail.claims) || {})[S.receiverId];
  const rec = currentReceiver();
  const online = rec && rec.online;
  const status = online ? '' : '<span class="sim-claim-warn">该接收机的手机未连接，修改会保存为离线配置，下次连接时生效</span>';
  let html;
  if (!claim) {
    html = `<span class="sim-claim-free">空闲 · 操作时自动占用，${Math.round((S.detail?.claim_ttl_seconds || 300) / 60)} 分钟无操作自动释放</span>`;
  } else if (S.me && claim.user_id === S.me.id) {
    html = `<span class="sim-claim-me">你正在操作 · ${Math.round(claim.expires_in)} 秒后无操作自动释放</span><button type="button" class="secondary" id="simRelease">释放</button>`;
  } else {
    html = `<span class="sim-claim-busy">${esc(claim.user_name)} 正在操作（已闲置 ${Math.round(claim.idle_seconds)} 秒）</span><button type="button" id="simTakeover">接管</button>`;
  }
  setHtml(bar, html + status);
  bar.classList.toggle('is-busy', !!claim && !(S.me && claim.user_id === S.me.id));
}

function renderReadouts() {
  const box = $('simReadouts');
  if (!box) return;
  const rec = currentReceiver();
  const specs = (S.schema && S.schema.readouts) || [];
  setHtml(box, specs.map((spec) => `<div class="sim-readout"><span>${esc(spec.label)}</span><b>${esc(formatReadout(spec, rec))}</b></div>`).join(''));
}

function findGroup(groupId) { return ((S.schema && S.schema.groups) || []).find((g) => g.id === groupId); }

function readControl(field, el) {
  if (!el) return undefined;
  if (field.type === 'bool') return el.checked;
  if (field.type === 'select') { const opt = (field.options || [])[Number(el.value)]; return opt ? opt.value : undefined; }
  if (field.type === 'number' || field.type === 'int') {
    if (el.value === '') return undefined;
    const n = Number(el.value);
    return Number.isFinite(n) ? n : NaN;
  }
  return el.value;
}

function writeControl(field, el, value) {
  if (!el || value === undefined || document.activeElement === el) return;
  if (field.type === 'bool') { el.checked = !!value; return; }
  if (field.type === 'select') {
    const idx = (field.options || []).findIndex((o) => String(o.value) === String(value));
    if (idx >= 0) el.value = String(idx);
    return;
  }
  if (field.type === 'number' || field.type === 'int') {
    el.value = typeof value === 'number' ? formatNumber(value, field.type === 'int' ? 0 : field.decimals) : value;
    const range = document.querySelector(`[data-sim-range="${el.id}"]`);
    if (range && document.activeElement !== range) range.value = el.value;
    return;
  }
  el.value = value == null ? '' : value;
}

function syncFields() {
  const rec = currentReceiver();
  ((S.schema && S.schema.groups) || []).forEach((group) => {
    const dirty = !!S.dirty[group.id];
    const tip = document.querySelector(`[data-sim-dirty="${group.id}"]`);
    if (tip) tip.classList.toggle('is-on', dirty);
    (group.fields || []).forEach((field, i) => {
      const el = $(fieldId(group.id, i));
      if (!el) return;
      if (!el.dataset.init) {
        const initial = stateValue(field, rec);
        writeControl(field, el, initial !== undefined ? initial : field.default);
        el.dataset.init = '1';
      } else if (!dirty && field.state) {
        const value = stateValue(field, rec);
        const pending = S.pendingFields[el.id];
        if (pending) {
          if (!sameValue(field, pending.value, value) && Date.now() < pending.until) return;
          delete S.pendingFields[el.id];
        }
        writeControl(field, el, value);
      }
    });
    applyVisibility(group);
  });
}

function sameValue(field, a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    const tolerance = field.decimals != null ? 0.5 * 10 ** -field.decimals : 1e-6;
    let diff = Math.abs(a - b);
    if (fieldKeys(field).includes('heading')) diff = Math.min(diff, 360 - diff);
    return diff <= tolerance + 1e-9;
  }
  return String(a) === String(b);
}

function applyVisibility(group) {
  (group.fields || []).forEach((field, i) => {
    if (!field.visible_if) return;
    const wrap = document.querySelector(`[data-sim-wrap="${fieldId(group.id, i)}"]`);
    if (!wrap) return;
    const refIndex = (group.fields || []).findIndex((f) => fieldKeys(f).includes(field.visible_if.key));
    const refField = group.fields[refIndex];
    const value = refField ? readControl(refField, $(fieldId(group.id, refIndex))) : undefined;
    wrap.hidden = !(field.visible_if.in || []).some((v) => String(v) === String(value));
  });
}

function validateValue(field, value) {
  if (field.type === 'number' || field.type === 'int') {
    if (value === undefined) return `${field.label}不能为空`;
    if (Number.isNaN(value)) return `${field.label}必须是数字`;
    if (field.type === 'int' && !Number.isInteger(value)) return `${field.label}必须是整数`;
    if (field.min != null && value < field.min) return `${field.label}不能小于 ${field.min}`;
    if (field.max != null && value > field.max) return `${field.label}不能大于 ${field.max}`;
  }
  return '';
}

function buildPayload(group, onlyIndex = null) {
  const payload = deepMerge({}, group.base_payload || {});
  const fields = group.fields || [];
  for (let i = 0; i < fields.length; i += 1) {
    if (onlyIndex != null && i !== onlyIndex) continue;
    const field = fields[i];
    const wrap = document.querySelector(`[data-sim-wrap="${fieldId(group.id, i)}"]`);
    if (wrap && wrap.hidden) continue;
    const value = readControl(field, $(fieldId(group.id, i)));
    const problem = validateValue(field, value);
    if (problem) return { error: problem };
    fieldKeys(field).forEach((key) => setPath(payload, key, value));
  }
  return { payload };
}

function renderLog() {
  const box = $('simLog');
  if (!box) return;
  const log = (S.detail && S.detail.log) || [];
  if (!log.length) { setHtml(box, '<div class="sim-hint">暂无操作</div>'); return; }
  setHtml(box, `<ol class="sim-log-list">${log.slice(0, 40).map((e) => `
      <li class="${e.ok === false ? 'is-error' : ''}">
        <time>${esc(String(e.at || '').replace('T', ' ').slice(5, 19))}</time>
        <b>${esc(e.user)}</b>
        <span class="sim-log-target">${esc((e.receiver_ids || []).join(', '))}</span>
        <span class="sim-log-action">${esc(e.action)}${e.count > 1 ? ` <i>×${e.count}</i>` : ''}</span>
        ${e.ok === false && e.error ? `<span class="sim-log-error">${esc(e.error)}</span>` : ''}
      </li>`).join('')}</ol>`);
}

// ── 事件 ─────────────────────────────────────────────────────────────────────

function bindRoot(root) {
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
}

function bindShell(root) {
  root.querySelector('#simDeviceSelect')?.addEventListener('change', (e) => selectDevice(e.target.value));
  root.querySelector('#simRemoveDevice')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: '移除离线设备', message: '只从列表中移除；代理重新上线后会自动再出现。', okText: '移除' }))) return;
    try {
      await api(`/api/simulator/devices/${enc(S.deviceId)}`, { method: 'DELETE' });
      S.deviceId = null; S.lastListAt = 0; await refresh();
    } catch (err) { toast(err.message || '移除失败', 'error'); }
  });
  const adv = root.querySelector('#simAdvanced');
  adv?.addEventListener('toggle', () => { S.advancedOpen = adv.open; updateLive(); });
  bindAttitude(root);
  bindJoystick(root);
}

async function onClick(e) {
  const rcv = e.target.closest('[data-sim-receiver]');
  if (rcv) {
    if (rcv.dataset.simReceiver !== S.receiverId) {
      stopDrive(true);
      S.receiverId = rcv.dataset.simReceiver; S.dirty = {}; S.pendingFields = {}; S.renderedKey = '';
      S.stateVersion = null;
      render();
      refresh().catch(() => {});
    }
    return;
  }
  if (e.target.closest('#simMarkMine')) {
    const rec = currentReceiver();
    setMyHost(rec && rec.last_host !== myHost() ? rec.last_host : '');
    updateLive();
    return;
  }
  if (e.target.closest('#simRelease')) { release(); return; }
  if (e.target.closest('#simTakeover')) {
    if (await confirmDialog({ title: '接管接收机', message: '接管后对方的操作会被拦截，确定接管？', okText: '接管' })) claim(true);
    return;
  }
  const apply = e.target.closest('[data-sim-apply]');
  if (apply) {
    const group = findGroup(apply.dataset.simApply);
    if (!group) return;
    const { payload, error } = buildPayload(group);
    if (error) { toast(error, 'error'); return; }
    apply.disabled = true;
    try {
      if (await send(payload)) {
        S.dirty[group.id] = false;
        (group.fields || []).forEach((f, i) => {
          const el = $(fieldId(group.id, i));
          if (el && f.state) markPending(el.id, readControl(f, el));
        });
        toast(`${group.title || '设置'}已应用`);
        syncFields();
      }
    } finally { apply.disabled = false; }
    return;
  }
  const revert = e.target.closest('[data-sim-revert]');
  if (revert) {
    const group = findGroup(revert.dataset.simRevert);
    if (!group) return;
    S.dirty[group.id] = false;
    (group.fields || []).forEach((f, i) => { const el = $(fieldId(group.id, i)); if (el) delete el.dataset.init; });
    syncFields();
    return;
  }
  const action = e.target.closest('[data-sim-action]');
  if (action) {
    const [groupId, index] = action.dataset.simAction.split(':');
    const spec = (findGroup(groupId)?.actions || [])[Number(index)];
    if (!spec) return;
    if (spec.confirm && !(await confirmDialog({ title: spec.label, message: spec.confirm, okText: '确定' }))) return;
    action.disabled = true;
    try { if (await send(JSON.parse(JSON.stringify(spec.payload || {})))) toast(`${spec.label}：已执行`); }
    finally { action.disabled = false; }
    return;
  }
  if (e.target.closest('#simRawSend')) {
    const text = ($('simRawJson')?.value || '').trim();
    let payload;
    try { payload = JSON.parse(text); } catch { toast('不是合法的 JSON', 'error'); return; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) { toast('请输入 JSON 对象', 'error'); return; }
    if (await send(payload)) toast('已执行');
  }
}

function fieldFromEvent(target) {
  const ref = target.dataset.simField;
  if (!ref) return null;
  const [groupId, index] = ref.split(':');
  const group = findGroup(groupId);
  const field = group && (group.fields || [])[Number(index)];
  return field ? { group, field, index: Number(index) } : null;
}

function onInput(e) {
  const t = e.target;
  let hit;
  if (t.dataset.simRange) {
    // 滑块：同步到数字框；实时组拖动中连续下发
    const number = $(t.dataset.simRange);
    if (!number) return;
    number.value = t.value;
    hit = fieldFromEvent(number);
    if (!hit) return;
    if (hit.group.mode === 'live') { liveField(hit); return; }
  } else {
    hit = fieldFromEvent(t);
    if (!hit) return;
    const range = document.querySelector(`[data-sim-range="${t.id}"]`);
    if (range && t.type === 'number') range.value = t.value;
    // 实时组的数字框 / 文本框等提交（change）时再发，避免把输入到一半的值发出去
    if (hit.group.mode === 'live') return;
  }
  S.dirty[hit.group.id] = true;
  syncFields();
}

function onChange(e) {
  if (e.target.dataset.simRange) return;
  const hit = fieldFromEvent(e.target);
  if (!hit) return;
  if (hit.group.mode === 'live') liveField(hit);
  else { S.dirty[hit.group.id] = true; applyVisibility(hit.group); syncFields(); }
}

function liveField({ group, field, index }) {
  const { payload, error } = buildPayload(group, index);
  if (error) { toast(error, 'error'); return; }
  const el = $(fieldId(group.id, index));
  markPending(el && el.id, readControl(field, el));
  sendLive(`${group.id}:${index}`, payload);
  if (group.widget === 'attitude') renderAttitude();
}

// ── 姿态气泡 ─────────────────────────────────────────────────────────────────

const ATT = { center: 110, radius: 80, ring: 96, range: 45 };

function attitudeFieldIndex(group, key) { return (group.fields || []).findIndex((f) => fieldKeys(f).includes(key)); }

function attitudeValues() {
  const group = ((S.schema && S.schema.groups) || []).find((g) => g.widget === 'attitude');
  if (!group) return null;
  const read = (key) => {
    const i = attitudeFieldIndex(group, key);
    const el = i >= 0 ? $(fieldId(group.id, i)) : null;
    const v = el ? Number(el.value) : NaN;
    return Number.isFinite(v) ? v : 0;
  };
  return { group, pitch: read('pitch'), roll: read('roll'), heading: read('heading') };
}

function renderAttitude() {
  const bubble = $('simBubble');
  if (!bubble) return;
  const v = attitudeValues();
  if (!v) return;
  let dx = (v.roll / ATT.range) * ATT.radius;
  let dy = (v.pitch / ATT.range) * ATT.radius;
  const r = Math.hypot(dx, dy);
  if (r > ATT.radius) { dx *= ATT.radius / r; dy *= ATT.radius / r; }
  bubble.setAttribute('cx', String(ATT.center + dx));
  bubble.setAttribute('cy', String(ATT.center + dy));
  const rad = (v.heading * Math.PI) / 180;
  const hx = ATT.center + ATT.ring * Math.sin(rad);
  const hy = ATT.center - ATT.ring * Math.cos(rad);
  $('simHeadingLine')?.setAttribute('x2', String(hx));
  $('simHeadingLine')?.setAttribute('y2', String(hy));
  $('simHeadingKnob')?.setAttribute('cx', String(hx));
  $('simHeadingKnob')?.setAttribute('cy', String(hy));
  const tilt = (Math.acos(Math.max(-1, Math.min(1, Math.cos(v.pitch * Math.PI / 180) * Math.cos(v.roll * Math.PI / 180)))) * 180) / Math.PI;
  const meta = $('simAttitudeMeta');
  if (meta) meta.textContent = `倾斜角 ${tilt.toFixed(2)}° · 方位 ${v.heading.toFixed(1)}°`;
}

function svgPoint(svg, evt) {
  const rect = svg.getBoundingClientRect();
  const scale = svg.viewBox.baseVal.width / rect.width;
  return { x: (evt.clientX - rect.left) * scale, y: (evt.clientY - rect.top) * scale };
}

function bindAttitude(root) {
  const pad = root.querySelector('#simAttitudePad');
  if (!pad) return;
  let mode = null;
  const setField = (key, value) => {
    const v = attitudeValues();
    const i = attitudeFieldIndex(v.group, key);
    const el = i >= 0 ? $(fieldId(v.group.id, i)) : null;
    if (el) { el.value = value; markPending(el.id, Number(value)); }
  };
  const move = (evt) => {
    const p = svgPoint(pad, evt);
    const dx = p.x - ATT.center; const dy = p.y - ATT.center;
    const v = attitudeValues();
    if (mode === 'heading') {
      let heading = (Math.atan2(dx, -dy) * 180) / Math.PI;
      if (heading < 0) heading += 360;
      setField('heading', heading.toFixed(1));
      sendLive('attitude:heading', { heading: Number(heading.toFixed(1)) });
    } else {
      let x = dx; let y = dy;
      const r = Math.hypot(x, y);
      if (r > ATT.radius) { x *= ATT.radius / r; y *= ATT.radius / r; }
      const roll = Number(((x / ATT.radius) * ATT.range).toFixed(2));
      const pitch = Number(((y / ATT.radius) * ATT.range).toFixed(2));
      setField('roll', roll); setField('pitch', pitch);
      sendLive('attitude:bubble', { pitch, roll });
    }
    if (v) renderAttitude();
  };
  pad.addEventListener('pointerdown', (evt) => {
    const p = svgPoint(pad, evt);
    const r = Math.hypot(p.x - ATT.center, p.y - ATT.center);
    mode = r > ATT.radius + 6 ? 'heading' : 'bubble';
    pad.setPointerCapture(evt.pointerId);
    pad.classList.add('is-dragging');
    move(evt);
  });
  pad.addEventListener('pointermove', (evt) => { if (mode) move(evt); });
  const end = () => { mode = null; pad.classList.remove('is-dragging'); };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
}

// ── 摇杆 ─────────────────────────────────────────────────────────────────────

const JOY = { center: 100, radius: 70, vector: null, climb: 0, timer: null, receiverId: null };

function driveFrame() {
  const omni = !!$('simJoyOmni')?.checked;
  const drive = { climb: Number(JOY.climb.toFixed(2)) };
  const [forward, lateral] = JOY.vector || [0, 0];
  if (omni) Object.assign(drive, { north: Number(forward.toFixed(3)), east: Number(lateral.toFixed(3)), omni: true });
  else Object.assign(drive, { forward: Number(forward.toFixed(3)), turn: Number(lateral.toFixed(3)) });
  return drive;
}

function driveActive() { return !!JOY.vector || Math.abs(JOY.climb) > 0.001; }

async function startDrive() {
  if (JOY.timer) return;
  if (staticTimer) { clearTimeout(staticTimer); staticTimer = null; }
  JOY.receiverId = S.receiverId;
  // 等通道里的回中 / 切静止指令送达，再切回摇杆模式，避免它们晚到把模式又切回静止
  const slot = liveSlots.get('motion_drive');
  for (let i = 0; slot && (slot.inflight || slot.pending) && i < 50; i += 1) await new Promise((r) => setTimeout(r, 20));
  const mode = getPath(currentReceiver(), 'configuration.motion.mode');
  if (mode !== 'joystick' || Date.now() - (JOY.staticSentAt || 0) < 5000) {
    const ok = await send({ motion: { mode: 'joystick' } }, { wait: true, quiet: false, receiverId: JOY.receiverId });
    if (!ok) { stopDrive(false); return; }
  }
  if (!driveActive()) return;
  const beat = () => {
    if (!driveActive()) { stopDrive(true); return; }
    const frame = driveFrame();
    const readout = $('simJoyReadout');
    if (readout) readout.textContent = frame.omni
      ? `北 ${frame.north.toFixed(2)} · 东 ${frame.east.toFixed(2)} · 升降 ${frame.climb.toFixed(2)}`
      : `油门 ${frame.forward.toFixed(2)} · 转向 ${frame.turn.toFixed(2)} · 升降 ${frame.climb.toFixed(2)}`;
    sendLive('motion_drive', { motion_drive: frame }, { throttleMs: DRIVE_HEARTBEAT_MS, receiverId: JOY.receiverId });
  };
  beat();
  JOY.timer = setInterval(beat, DRIVE_HEARTBEAT_MS);
}

// 松手后等引擎缓停到 0 再切回静止：摇杆模式下方位角归运动引擎所有，
// 不切回去的话，之后在姿态里设的方位只会变成「目标航向」慢慢转，看起来像设置没生效。
let staticTimer = null;
function returnToStaticWhenStopped(receiverId) {
  if (staticTimer) clearTimeout(staticTimer);
  const deadline = Date.now() + 8000;
  const check = () => {
    staticTimer = null;
    if (JOY.timer || S.receiverId !== receiverId) return;
    const rec = currentReceiver();
    const mode = getPath(rec, 'configuration.motion.mode');
    if (mode !== 'joystick') return;
    const speed = Math.abs(Number(getPath(rec, 'configuration.motion.speed_mps')) || 0);
    const climb = Math.abs(Number(getPath(rec, 'configuration.motion.climb_mps')) || 0);
    if ((speed < 0.02 && climb < 0.02) || Date.now() > deadline) {
      JOY.staticSentAt = Date.now();
      sendLive('motion_drive', { motion: { mode: 'static' } }, { throttleMs: 0, receiverId });
      return;
    }
    staticTimer = setTimeout(check, 300);
  };
  staticTimer = setTimeout(check, 600);
}

function stopDrive(sendNeutral) {
  const wasActive = !!JOY.timer;
  if (JOY.timer) clearInterval(JOY.timer);
  JOY.timer = null;
  JOY.vector = null;
  JOY.climb = 0;
  const knob = $('simJoyKnob');
  if (knob) { knob.setAttribute('cx', String(JOY.center)); knob.setAttribute('cy', String(JOY.center)); }
  const climb = $('simJoyClimb');
  if (climb) climb.value = '0';
  const readout = $('simJoyReadout');
  if (readout) readout.textContent = '松手自动回中';
  if (sendNeutral && wasActive && JOY.receiverId) {
    // 与油门帧同一通道：保证回中帧排在最后一帧油门之后
    sendLive('motion_drive', { motion_drive: { forward: 0, turn: 0, climb: 0, east: 0, north: 0 } },
      { throttleMs: 0, receiverId: JOY.receiverId });
    returnToStaticWhenStopped(JOY.receiverId);
  }
}

function bindJoystick(root) {
  const pad = root.querySelector('#simJoyPad');
  if (!pad) return;
  const knob = root.querySelector('#simJoyKnob');
  let dragging = false;
  const move = (evt) => {
    const p = svgPoint(pad, evt);
    let dx = p.x - JOY.center; let dy = JOY.center - p.y;
    const r = Math.hypot(dx, dy);
    if (r > JOY.radius) { dx *= JOY.radius / r; dy *= JOY.radius / r; }
    JOY.vector = [dy / JOY.radius, dx / JOY.radius];
    knob.setAttribute('cx', String(JOY.center + dx));
    knob.setAttribute('cy', String(JOY.center - dy));
  };
  pad.addEventListener('pointerdown', (evt) => {
    dragging = true;
    pad.setPointerCapture(evt.pointerId);
    pad.classList.add('is-dragging');
    move(evt);
    startDrive();
  });
  pad.addEventListener('pointermove', (evt) => { if (dragging) move(evt); });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    pad.classList.remove('is-dragging');
    JOY.vector = null;
    knob.setAttribute('cx', String(JOY.center)); knob.setAttribute('cy', String(JOY.center));
    if (!driveActive()) stopDrive(true);
  };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  const climb = root.querySelector('#simJoyClimb');
  climb?.addEventListener('input', () => { JOY.climb = Number(climb.value) || 0; if (driveActive()) startDrive(); });
  const climbEnd = () => { JOY.climb = 0; climb.value = '0'; if (!driveActive()) stopDrive(true); };
  climb?.addEventListener('pointerup', climbEnd);
  climb?.addEventListener('change', climbEnd);
}

// 切走页签 / 关页面时把油门回中，避免坐标继续跑
window.addEventListener('pagehide', () => stopDrive(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopDrive(true); });

window.OmniQASimulatorTab = { activate, refresh, stop: stopPolling };
