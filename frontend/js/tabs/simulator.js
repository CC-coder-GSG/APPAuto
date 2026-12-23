// 模拟接收机远程控制（2026-12-18 首版，2026-12-21 交互 v2）
// 笔记本上的模拟接收机经 remote_agent 接入平台；本页按模拟器上报的 control_schema 渲染，
// 平台只做鉴权 / 占用 / 审计 / 透明转发。模拟器新增功能只需在其 control_schema.json 里加描述，本页不用改。
//
// 交互 v2 的组织方式：
//   设备态势（顶部）：解类型大标签 + 关键读数，点读数跳到对应分区；常用场景一键切换；最近一次修改可撤销。
//   分区标签：定位 / 姿态 / 运动 / 电源与差分 / 惯导标定 / 高级，一次只看一类任务；不常用参数收进「更多参数」。
//   即时生效为主：单个值改完立即下发；只有必须成组提交的（坐标）才出现「应用」。
//   每个控件就地反馈：发送中 / 已同步 / 被拒绝；当前阶段不能执行的动作直接置灰（enabled_if）。
// 2026-12-23：从笔记本 GUI 移植「接收机身份」「报文输出」分区和「虚拟接收机」管理视图（simulator-*.js），
//   它们的目录、校验和预览经只读查询（/query）由笔记本给出；海洋测量是普通的描述文件分区。
//   同日补齐「卫星」「素材与视频」「运行监控」、场景、折返航点、度分秒坐标、松键保持与 Shift 加速。
// 特殊交互（气泡、摇杆）按 group.widget 手写；未知 widget / display 退回普通表单。样式 weave.css R34 .sim-*。
import { api } from '../api.js';
import { confirmDialog, formDialog, promptDialog } from '../components/dialog.js?v=20261130-bv-1';
import { createIdentity } from './simulator-identity.js?v=20261223-2';
import { createMedia } from './simulator-media.js?v=20261223-2';
import { createMessages } from './simulator-messages.js?v=20261223-2';
import { createMonitor } from './simulator-monitor.js?v=20261223-2';
import { createReceivers } from './simulator-receivers.js?v=20261223-2';
import { createSatellites } from './simulator-satellites.js?v=20261223-2';

const POLL_MS = 500;
const LIST_MS = 5000;
const LIVE_THROTTLE_MS = 120;
const DRIVE_HEARTBEAT_MS = 100;
const PENDING_FIELD_MS = 6000;
const UNDO_MS = 20000;
const MY_HOST_KEY = 'omniqa.simulator.myHost';
const DEVICE_KEY = 'omniqa.simulator.device';
const SECTION_KEY = 'omniqa.simulator.section';
const ADVANCED = 'advanced';
const IDENTITY = 'identity';
const MESSAGES = 'messages';
const SATELLITES = 'satellites';
const MEDIA = 'media';
const MONITOR = 'monitor';
const SEARCH_FROM = 6; // 接收机不少于这么多台时显示搜索框
const UPDATE_NOTICE = '笔记本上的模拟接收机版本过旧，不支持此功能。请更新代码，并重启模拟接收机服务和远程代理。';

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
  section: readStored(SECTION_KEY) || '',
  view: 'console',     // console 操作台 | manage 虚拟接收机管理
  search: '',          // 左栏接收机搜索
  showOffline: false,  // 左栏是否展开未连接的接收机
  catalog: null,       // 笔记本给出的型号目录与名称表，每台设备取一次
  dirty: {},           // groupId -> true：成组提交的表单改过、尚未应用
  pendingFields: {},   // 字段元素 id -> { value, until }：刚发出的值，状态追上前不用旧状态覆盖
  groupErrors: {},     // groupId -> { message, until }
  lastChange: null,    // { key, label, revert, receiverId, at }：最近一次修改，可撤销
  pollTimer: null,
  polling: false,
  lastListAt: 0,
  renderedKey: '',
  seq: 0,
};

// 序号只在本页面内递增，通道名带上页面随机 ID：平台按 (用户, 接收机, 通道) 记住最新序号，
// 旧序号视为被超车的旧值丢弃。不用时钟，避免两台电脑时间不一致或系统时间回拨时误丢指令。
const CLIENT_ID = Math.random().toString(36).slice(2, 10);
function nextSeq() { S.seq += 1; return S.seq; }

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toast = (msg, type = 'success') => window.showMessage && window.showMessage(msg, type);
const enc = encodeURIComponent;
const clone = (v) => JSON.parse(JSON.stringify(v));

function readStored(key) { try { return localStorage.getItem(key) || ''; } catch { return ''; } }
function writeStored(key, value) { try { localStorage.setItem(key, value || ''); } catch {} }
function myHost() { return readStored(MY_HOST_KEY); }

// 内容没变就不动 DOM：每半秒刷新时不打断点击 / 悬停 / 焦点。
function setHtml(el, html) {
  if (!el || el.__simHtml === html) return;
  el.__simHtml = html;
  el.innerHTML = html;
}

function tabVisible() {
  const el = $('tab-simulator');
  return !!el && !el.classList.contains('hidden') && document.visibilityState !== 'hidden';
}

// 分区与常用小图标（24×24 线条，颜色随 currentColor）
const ICONS = {
  position: '<path d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/>',
  attitude: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h5M15.5 12h5"/><circle cx="12" cy="12" r="2.4"/>',
  motion: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3"/>',
  power: '<rect x="3" y="7" width="16" height="10" rx="2"/><path d="M21 10.5v3"/><path d="M10.5 9l-2 3h3l-2 3"/>',
  ins: '<path d="M12 3l7 4v5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V7z"/><path d="M9 12l2 2 4-4"/>',
  advanced: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  sounder: '<path d="M3 7c2 0 2 1.5 4.5 1.5S10 7 12 7s2 1.5 4.5 1.5S19 7 21 7"/><path d="M12 11v4"/><path d="M8.5 14.5a5 5 0 0 0 7 0"/><path d="M6 17.5a8.5 8.5 0 0 0 12 0"/>',
  identity: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="11" r="2"/><path d="M5.5 16c.6-1.6 1.7-2.4 3-2.4s2.4.8 3 2.4M14.5 10h4M14.5 14h4"/>',
  messages: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>',
  satellites: '<path d="m8.5 11.5 4 4 3-3-4-4z"/><path d="m10 10-4-4-3 3 4 4M14 14l4 4 3-3-4-4"/><path d="M14.5 9.5 17 7M4 17a3 3 0 0 0 3 3"/>',
  media: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10.5 6-3v9l-6-3z"/>',
  monitor: '<path d="M3 12h4l2.5-6 4.5 12 2.5-6H21"/>',
  misc: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h1M10.5 10h1M14.5 10h1M8 14h8"/>',
  radar: '<path d="M4 10a7.31 7.31 0 0 0 10 10Z"/><path d="m9 15 3-3"/><path d="M17 13a6 6 0 0 0-6-6"/><path d="M21 13A10 10 0 0 0 11 3"/>',
};
const icon = (name, cls = 'sim-ic') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.misc}</svg>`;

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

function hasPath(obj, path) {
  const keys = String(path).split('.');
  let cur = obj;
  for (const k of keys) {
    if (cur == null || typeof cur !== 'object' || !(k in cur)) return false;
    cur = cur[k];
  }
  return true;
}

function deepMerge(target, source) {
  Object.entries(source || {}).forEach(([k, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      deepMerge(target[k], v);
    } else {
      target[k] = (v && typeof v === 'object') ? clone(v) : v;
    }
  });
  return target;
}

// 全部接收机的摘要（列表用）；完整状态只拉当前选中的那台
function receivers() { return (S.detail && S.detail.receivers) || []; }
// 自动标签里的 IP 会单独显示，这里只留自定义名称和编号
function receiverName(r) {
  const label = r.label || r.id;
  return [`手机 ${r.last_host} · ${r.id}`, `模拟接收机 ${r.id}`, r.id].includes(label) ? r.id : `${label} · ${r.id}`;
}
function matchReceiver(r, query) {
  const text = [r.id, r.label, r.last_host, r.name, r.serial].filter(Boolean).join(' ').toLowerCase();
  return String(query || '').toLowerCase().split(/\s+/).every((word) => text.includes(word));
}
// 在线的在前，再按 IP 数值排
function sortReceivers(list) {
  const ip = (r) => (r.last_host ? r.last_host.split('.').reduce((n, part) => n * 256 + (Number(part) || 0), 0) : Infinity);
  return [...list].sort((a, b) => (b.online - a.online) || (ip(a) === ip(b) ? 0 : ip(a) - ip(b)) || String(a.id).localeCompare(String(b.id)));
}
function currentReceiver() { return ((S.state && S.state.receivers) || []).find((r) => r.id === S.receiverId) || null; }

function stateValue(spec, receiver) {
  if (!receiver || !spec || !spec.state) return undefined;
  let value = getPath(receiver, spec.state);
  if (spec.state_minus != null && typeof value === 'number') {
    const minus = getPath(receiver, spec.state_minus);
    if (typeof minus === 'number') value -= minus;
  }
  return value;
}

function formatNumber(value, decimals) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value == null ? '' : String(value);
  return decimals != null ? value.toFixed(decimals) : String(value);
}

// 条件：[{state, in | not_in}]，全部满足才算满足；接收机状态未知时视为不满足
function conditionsMet(conds, receiver) {
  if (!conds) return true;
  const list = Array.isArray(conds) ? conds : [conds];
  if (!receiver) return false;
  return list.every((c) => {
    const value = String(getPath(receiver, c.state));
    if (Array.isArray(c.in)) return c.in.map(String).includes(value);
    if (Array.isArray(c.not_in)) return !c.not_in.map(String).includes(value);
    return true;
  });
}

function readoutText(spec, receiver) {
  if (Array.isArray(spec.lines)) {
    return spec.lines.map((line) => {
      const v = stateValue(line, receiver);
      if (v === undefined || v === null) return '—';
      return `${line.prefix || ''}${typeof v === 'number' ? formatNumber(v, line.decimals) : v}${line.unit ? ' ' + line.unit : ''}`;
    });
  }
  let value = stateValue(spec, receiver);
  if (value === undefined || value === null || value === '') return ['—'];
  if (spec.map && spec.map[String(value)] != null) value = spec.map[String(value)];
  else if (typeof value === 'number') value = formatNumber(value, spec.decimals);
  let text = String(value);
  if (spec.unit) text += ' ' + spec.unit;
  if (spec.suffix_state) {
    let suffix = getPath(receiver, spec.suffix_state);
    if (suffix != null) {
      if (typeof suffix === 'number') suffix = formatNumber(suffix, spec.suffix_decimals);
      text += (spec.separator || ' ') + suffix + (spec.suffix_unit ? ' ' + spec.suffix_unit : '');
    }
  }
  return [text];
}

function readoutTone(spec, receiver) {
  const value = stateValue(spec, receiver);
  if (value === undefined || value === null) return '';
  if (spec.tone && spec.tone[String(value)] != null) return spec.tone[String(value)];
  if (Array.isArray(spec.thresholds) && typeof value === 'number') {
    const hit = spec.thresholds.find((t) => value < t.lt);
    if (hit) return hit.tone;
  }
  return spec.default_tone || '';
}

// ── 描述文件 ─────────────────────────────────────────────────────────────────

function groups() { return (S.schema && S.schema.groups) || []; }
function findGroup(groupId) { return groups().find((g) => g.id === groupId); }
function fieldId(groupId, index) { return `sim-f-${groupId}-${index}`; }
function fieldKeys(field) { return Array.isArray(field.key) ? field.key : [field.key]; }
function fieldEl(group, index) { return $(fieldId(group.id, index)); }
function fieldWrap(elId) { return document.querySelector(`[data-sim-wrap="${elId}"]`); }

// 旧版描述文件没有 sections：全部放进一个「控制」分区
function sections() {
  const declared = (S.schema && Array.isArray(S.schema.sections)) ? S.schema.sections : [];
  const ids = new Set(declared.map((s) => s.id));
  const list = declared.filter((s) => groups().some((g) => g.section === s.id));
  if (groups().some((g) => !g.section || !ids.has(g.section))) {
    list.push({ id: 'misc', title: declared.length ? '其他' : '控制', icon: 'misc' });
  }
  list.push({ id: SATELLITES, title: '卫星', icon: 'satellites' });
  list.push({ id: MEDIA, title: '素材与视频', icon: 'media' });
  list.push({ id: MESSAGES, title: '报文输出', icon: 'messages' });
  list.push({ id: IDENTITY, title: '接收机身份', icon: 'identity' });
  list.push({ id: MONITOR, title: '运行监控', icon: 'monitor' });
  list.push({ id: ADVANCED, title: '高级', icon: 'advanced' });
  return list;
}

function groupsOf(sectionId) {
  const ids = new Set(((S.schema && S.schema.sections) || []).map((s) => s.id));
  return groups().filter((g) => (sectionId === 'misc' ? !g.section || !ids.has(g.section) : g.section === sectionId));
}

function activeSection() {
  const list = sections();
  return list.some((s) => s.id === S.section) ? S.section : (list[0] && list[0].id);
}

// 所有带 state 的字段：撤销 / 场景高亮都靠它把控制字段映射回状态
function stateFields() {
  const out = [];
  groups().forEach((g) => (g.fields || []).forEach((f) => { if (f.state) out.push(f); }));
  return out;
}

function sameValue(field, a, b) {
  if (typeof a === 'number' && typeof b === 'number') {
    const tolerance = field && field.decimals != null ? 0.5 * 10 ** -field.decimals : 1e-6;
    let diff = Math.abs(a - b);
    if (field && fieldKeys(field).includes('heading')) diff = Math.min(diff, 360 - diff);
    return diff <= tolerance + 1e-9;
  }
  return String(a) === String(b);
}

// 场景是否就是当前状态：载荷里每个能映射回状态的字段都相等
function presetActive(preset, receiver) {
  if (!receiver) return false;
  let compared = 0;
  for (const field of stateFields()) {
    for (const key of fieldKeys(field)) {
      if (!hasPath(preset.payload, key)) continue;
      compared += 1;
      if (!sameValue(field, getPath(preset.payload, key), stateValue(field, receiver))) return false;
    }
  }
  return compared > 0;
}

// ── 只读查询（目录、身份表单校验）──────────────────────────────────────────

function supports(feature) { return ((S.detail && S.detail.features) || []).includes(feature); }
function supportsQuery() { return supports('query'); }

async function query(name, args = {}) {
  try {
    const res = await api(`/api/simulator/devices/${enc(S.deviceId)}/query`, { method: 'POST', body: { name, args } });
    const data = await res.json();
    if (data.ok) return { ok: true, data: data.data };
    // 代理更新了、模拟接收机服务还是旧的
    return { ok: false, error: /^unknown query/.test(data.error || '') ? UPDATE_NOTICE : data.error || '读取失败' };
  } catch (err) {
    return { ok: false, error: err.message || '读取失败' };
  }
}

let catalogLoading = null;
let catalogRetryAt = 0;
function loadCatalog() {
  if (S.catalog) return Promise.resolve(true);
  if (catalogLoading) return catalogLoading;
  if (!supportsQuery() || Date.now() < catalogRetryAt) return Promise.resolve(false);
  const deviceId = S.deviceId;
  catalogLoading = query('identity_catalog').then((res) => {
    if (deviceId !== S.deviceId) return false;
    if (res.ok) S.catalog = res.data; else catalogRetryAt = Date.now() + 3000;
    return res.ok;
  }).finally(() => { catalogLoading = null; });
  return catalogLoading;
}

// ── 数据加载 ─────────────────────────────────────────────────────────────────

async function loadDevices() {
  const res = await api('/api/simulator/devices');
  const data = await res.json();
  S.devices = data.devices || [];
  S.agentEnabled = data.agent_enabled !== false;
  S.lastListAt = Date.now();
  if (!S.deviceId || !S.devices.some((d) => d.device_id === S.deviceId)) {
    const saved = readStored(DEVICE_KEY);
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
  if ('state' in data) S.state = data.state;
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
  const pick = (host && list.find((r) => r.last_host === host)) || list.find((r) => r.online) || list[0];
  S.receiverId = pick ? pick.id : null;
  resetReceiverUi();
}

function resetReceiverUi() {
  S.dirty = {}; S.pendingFields = {}; S.groupErrors = {}; S.lastChange = null; S.renderedKey = '';
  [identity, satellites, media].forEach((page) => page.reset());
}

function selectDevice(deviceId, { load = true } = {}) {
  if (S.deviceId === deviceId) return;
  S.deviceId = deviceId;
  S.detail = null; S.schema = null; S.schemaHash = null; S.state = null; S.stateVersion = null;
  S.receiverId = null;
  S.catalog = null; S.search = ''; S.view = 'console';
  resetReceiverUi();
  if (deviceId) writeStored(DEVICE_KEY, deviceId);
  if (load) refresh().catch((err) => toast(err.message || '加载失败', 'error'));
}

// 有没应用的成组修改时先确认，避免切换分区 / 接收机时悄悄丢掉
async function confirmDiscardDrafts(groupIds = null) {
  const dirty = groups().filter((g) => S.dirty[g.id] && (!groupIds || groupIds.includes(g.id)));
  // 身份、卫星、视频文件的草稿在切换分区时保留，只有换接收机才会丢
  const names = [...dirty.map((g) => g.title || g.id), ...(groupIds ? [] : [identity, satellites, media].flatMap((page) => page.dirtyNames()))];
  if (!names.length) return true;
  const ok = await confirmDialog({
    title: '有未应用的修改',
    message: `「${names.join('」「')}」里的修改还没有应用，离开后会丢失。确定离开？`,
    okText: '放弃修改并离开',
  });
  if (ok) dirty.forEach((g) => { S.dirty[g.id] = false; });
  return ok;
}

async function selectReceiver(receiverId) {
  if (!receiverId || receiverId === S.receiverId) return;
  if (!(await confirmDiscardDrafts())) return;
  stopDrive(true);
  S.receiverId = receiverId;
  resetReceiverUi();
  S.stateVersion = null;
  render();
  refresh().catch(() => {});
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

// 返回 { ok, error }；ok=null 表示已排队、接收机还没回执
async function send(payload, { wait = true, quiet = false, receiverId = S.receiverId, slot = null } = {}) {
  if (!S.deviceId || !receiverId) {
    if (!quiet) toast('请先选择接收机', 'error');
    return { ok: false, error: '请先选择接收机' };
  }
  try {
    const body = { receiver_ids: [receiverId], payload, wait };
    if (slot) { body.slot = `${CLIENT_ID}/${slot}`.slice(0, 64); body.seq = nextSeq(); }
    const res = await api(`/api/simulator/devices/${enc(S.deviceId)}/commands`, { method: 'POST', body });
    const data = await res.json();
    if (data.ok === false) {
      if (!quiet) toast(`接收机拒绝：${data.error || '执行失败'}`, 'error');
      return { ok: false, error: data.error || '执行失败' };
    }
    if (!slot) { S.lastListAt = 0; setTimeout(() => refresh().catch(() => {}), 150); }
    return { ok: data.ok === true ? true : null };
  } catch (err) {
    if (err.status === 409 && /正在操作/.test(err.message || '')) {
      if (takeoverPrompt) return { ok: false, error: err.message };
      takeoverPrompt = confirmDialog({
        title: '接收机正在被其他人操作', message: `${err.message}\n\n接管后对方的操作会被拦截，确定接管？`,
        okText: '接管', icon: 'i-alert',
      });
      const ok = await takeoverPrompt;
      takeoverPrompt = null;
      if (!ok || !(await claim(true))) return { ok: false, error: '未接管，修改未下发' };
      return send(payload, { wait, quiet, receiverId, slot });
    }
    if (!quiet) toast(err.message || '下发失败', 'error');
    return { ok: false, error: err.message || '下发失败' };
  }
}

async function claim(takeover, receiverIds = [S.receiverId]) {
  try {
    const res = await api(`/api/simulator/devices/${enc(S.deviceId)}/claim`, {
      method: 'POST', body: { receiver_ids: receiverIds, takeover: !!takeover },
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

// 虚拟接收机管理操作（新建 / 删除 / 关联…）：涉及哪些接收机由平台按操作内容判断
async function manage(operation, retried = false) {
  try {
    const res = await api(`/api/simulator/devices/${enc(S.deviceId)}/commands`, { method: 'POST', body: { receiver_ids: [], payload: { receivers: operation }, wait: true } });
    const data = await res.json();
    if (data.ok === false) return { ok: false, error: data.error || '执行失败' };
    S.lastListAt = 0;
    S.stateVersion = null;
    setTimeout(() => refresh().catch(() => {}), 150);
    return { ok: data.ok === true ? true : null };
  } catch (err) {
    if (err.status !== 409 || !/正在操作/.test(err.message || '') || retried) return { ok: false, error: err.message || '执行失败' };
    const ids = operationTargets(operation);
    const ok = await confirmDialog({
      title: '接收机正在被其他人操作', message: `${err.message}\n\n接管后对方的操作会被拦截，确定接管并继续？`, okText: '接管并继续', icon: 'i-alert',
    });
    if (!ok || !ids.length || !(await claim(true, ids))) return { ok: false, error: '未接管，操作未执行' };
    return manage(operation, true);
  }
}

function operationTargets(op) {
  if (op.operation === 'load_scene') return receivers().map((r) => r.id);
  if (op.operation === 'ungroup') return getPath(S.state, 'groups')?.[op.name]?.members || [];
  return op.targets || op.members || [op.id || op.target].filter(Boolean);
}

async function release() {
  try {
    await api(`/api/simulator/devices/${enc(S.deviceId)}/release`, { method: 'POST', body: { receiver_ids: [S.receiverId] } });
    toast('已释放，其他人可以操作这台接收机了');
    await refresh();
  } catch (err) {
    toast(err.message || '释放失败', 'error');
  }
}

// 连续控制（拖动滑块 / 气泡 / 摇杆）：每个通道同一时刻只有一个请求在途，期间只保留最新值。
// 平台处理慢时，并发请求会互相超车、旧值最后生效；串行 + 序号保证接收机最终停在最后一次输入上。
// 字段等接收机回执再发下一条（wait），既能就地显示拒绝原因，网络慢时也自然限流；摇杆帧只排队不等回执。
const liveSlots = new Map();
function sendLive(slot, payload, { throttleMs = LIVE_THROTTLE_MS, receiverId = S.receiverId, wait = true, onResult = null } = {}) {
  let s = liveSlots.get(slot);
  if (!s) { s = { timer: null, pending: null, inflight: false, last: 0 }; liveSlots.set(slot, s); }
  s.pending = payload;
  s.receiverId = receiverId;
  s.onResult = onResult;
  s.wait = wait;
  const pump = () => {
    if (s.inflight || s.timer || !s.pending) return;
    const delay = throttleMs - (Date.now() - s.last);
    if (delay > 0) { s.timer = setTimeout(() => { s.timer = null; pump(); }, delay); return; }
    const body = s.pending; const callback = s.onResult;
    s.pending = null;
    s.inflight = true;
    s.last = Date.now();
    send(body, { wait: s.wait, quiet: true, receiverId: s.receiverId, slot })
      .then((res) => { if (callback) callback(res); if (res.ok === false) refresh().catch(() => {}); })
      .finally(() => { s.inflight = false; pump(); });
  };
  pump();
}

// ── 从笔记本 GUI 移植的三个页面 ─────────────────────────────────────────────

const pageContext = {
  S, esc, setHtml, icon, toast, query, send, manage, confirmDialog, formDialog, promptDialog, getPath,
  currentReceiver, receivers, receiverName, matchReceiver, sortReceivers, supports, supportsQuery, loadCatalog,
  catalog: () => S.catalog, updateNotice: UPDATE_NOTICE,
  openConsole: async (receiverId) => {
    if (receiverId !== S.receiverId) await selectReceiver(receiverId);
    if (receiverId === S.receiverId) switchView('console');
  },
};
const identity = createIdentity(pageContext);
const messages = createMessages(pageContext);
const manager = createReceivers(pageContext);
const satellites = createSatellites(pageContext);
const media = createMedia(pageContext);
const monitor = createMonitor(pageContext);
// 特殊分区：页面模块和它需要的代理能力
const PAGES = { [IDENTITY]: [identity, 'query'], [MESSAGES]: [messages, 'query'], [SATELLITES]: [satellites, 'services'], [MEDIA]: [media, 'services'], [MONITOR]: [monitor, 'services'] };
// 当前显示的那个页面：事件先交给它，没处理的再走通用逻辑
function activePage() {
  if (S.view === 'manage') return manager;
  const [page, feature] = PAGES[activeSection()] || [];
  return page && supports(feature) ? page : null;
}

async function switchView(view) {
  if (S.view === view) return;
  if (S.view === 'console' && !(await confirmDiscardDrafts(groupsOf(activeSection()).map((g) => g.id)))) return;
  stopDrive(true);
  S.view = view;
  render();
}

// ── 反馈：字段状态 / 组错误 / 撤销 ──────────────────────────────────────────

function markPending(elId, value) {
  if (!elId) return;
  S.pendingFields[elId] = { value, until: Date.now() + PENDING_FIELD_MS };
  setFieldStatus(elId, 'pending');
}

function setFieldStatus(elId, status, message = '') {
  const wrap = fieldWrap(elId);
  if (!wrap) return;
  wrap.classList.toggle('is-pending', status === 'pending');
  wrap.classList.toggle('is-error', status === 'error');
  wrap.classList.remove('is-synced');
  if (status === 'synced') {
    void wrap.offsetWidth; // 重新触发闪烁动画
    wrap.classList.add('is-synced');
    clearTimeout(wrap.__simSynced);
    wrap.__simSynced = setTimeout(() => wrap.classList.remove('is-synced'), 1400);
  }
  const note = wrap.querySelector('.sim-field-note');
  if (note) note.textContent = status === 'error' ? message : '';
}

function setGroupError(groupId, message) {
  if (message) S.groupErrors[groupId] = { message, until: Date.now() + 8000 };
  else delete S.groupErrors[groupId];
  renderGroupErrors();
}

function renderGroupErrors() {
  document.querySelectorAll('[data-sim-gerror]').forEach((el) => {
    const err = S.groupErrors[el.dataset.simGerror];
    const text = err && err.until > Date.now() ? `接收机拒绝：${err.message}` : '';
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  });
}

// 撤销：按「控制字段 ↔ 状态路径」把这次改动涉及的字段还原成改动前的状态值。
// 同一控件连续拖动算一次改动，撤销回到拖动之前。
function recordChange(key, label, payload) {
  const rec = currentReceiver();
  if (!rec) return;
  const now = Date.now();
  if (S.lastChange && S.lastChange.key === key && S.lastChange.receiverId === S.receiverId && now - S.lastChange.at < 4000) {
    S.lastChange.label = label;
    S.lastChange.at = now;
    renderUndo();
    return;
  }
  const revert = {};
  for (const field of stateFields()) {
    const before = stateValue(field, rec);
    if (before === undefined) continue;
    fieldKeys(field).forEach((k) => { if (hasPath(payload, k)) setPath(revert, k, before); });
  }
  S.lastChange = Object.keys(revert).length ? { key, label, revert, receiverId: S.receiverId, at: now } : null;
  renderUndo();
}

async function undoLastChange() {
  const change = S.lastChange;
  if (!change || change.receiverId !== S.receiverId) return;
  S.lastChange = null;
  renderUndo();
  const res = await send(change.revert);
  if (res.ok !== false) {
    markPayloadPending(change.revert);
    toast(`已撤销：${change.label}`);
  }
}

function markPayloadPending(payload) {
  groups().forEach((group) => (group.fields || []).forEach((field, i) => {
    const key = fieldKeys(field).find((k) => hasPath(payload, k));
    if (!key) return;
    const el = fieldEl(group, i);
    if (!el) return;
    writeControl(field, el, getPath(payload, key), true);
    markPending(el.id, getPath(payload, key));
  }));
}

function displayValue(field, value) {
  if (field.type === 'bool') return value ? '开' : '关';
  if (field.type === 'select') {
    const opt = (field.options || []).find((o) => String(o.value) === String(value));
    return opt ? opt.label : String(value);
  }
  if (typeof value === 'number') return `${formatNumber(value, field.type === 'int' ? 0 : field.decimals)}${field.unit ? ' ' + field.unit : ''}`;
  return String(value);
}

function renderUndo() {
  const bar = $('simUndo');
  if (!bar) return;
  const change = S.lastChange;
  const live = change && change.receiverId === S.receiverId && Date.now() - change.at < UNDO_MS;
  setHtml(bar, live
    ? `<span class="sim-undo-text">刚刚：${esc(change.label)}</span><button type="button" class="sim-undo-btn" data-sim-undo="1">${icon('undo')}撤销</button>`
    : '');
  bar.hidden = !live;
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
  const device = S.detail || {};
  const rec = currentReceiver();
  const usable = !!(device.online && device.service_online && S.schema);
  const key = [S.deviceId, S.receiverId, S.schemaHash, device.online ? 1 : 0, device.service_online ? 1 : 0, rec ? 1 : 0, activeSection(), S.view, supportsQuery() ? 1 : 0, supports('services') ? 1 : 0].join('|');
  if (key !== S.renderedKey || !root.querySelector('.sim-shell')) {
    root.innerHTML = shellHtml(usable);
    if (!root.dataset.bound) { bindRoot(root); root.dataset.bound = '1'; }
    bindShell(root);
    S.renderedKey = key;
  }
  updateLive();
}

function emptyHtml(title, desc) {
  return `<div class="sim-empty">${icon('radar', 'sim-empty-ic')}<h3>${esc(title)}</h3><p>${esc(desc)}</p></div>`;
}

function shellHtml(usable) {
  const device = S.detail || {};
  const rec = currentReceiver();
  const deviceOptions = S.devices.map((d) => `<option value="${esc(d.device_id)}" ${d.device_id === S.deviceId ? 'selected' : ''}>${esc(d.name)}${d.online ? '' : '（离线）'}</option>`).join('');
  let main;
  if (!device.online) {
    main = emptyHtml('远程代理已离线', `笔记本上的代理窗口没有运行，或笔记本与平台网络不通。最后同步：${device.last_seen || '无'}`);
  } else if (!device.service_online) {
    main = emptyHtml('模拟接收机服务未启动', `${device.service_error || ''}\n请在笔记本的模拟接收机界面点击「启动服务」。`);
  } else if (!S.schema) {
    main = emptyHtml('等待控制项描述', '代理已连接，正在上报控制项描述文件…');
  } else if (S.view === 'manage') {
    main = manager.html();
  } else if (!rec && receivers().length) {
    main = '<div class="sim-placeholder">正在读取接收机状态…</div>';
  } else if (!rec) {
    main = emptyHtml('没有接收机实例', '模拟器里还没有虚拟接收机。手机连上 192.168.1.8 后会自动出现。');
  } else {
    main = `${heroHtml()}${sectionNavHtml()}<div class="sim-panel" role="tabpanel">${sectionPanelHtml(activeSection())}</div>`;
  }
  return `
    <div class="sim-shell">
      <div class="sim-topbar">
        ${S.devices.length > 1
          ? `<select id="simDeviceSelect" class="sim-device-select" aria-label="选择模拟接收机设备">${deviceOptions}</select>`
          : `<strong class="sim-device-name">${esc(device.name || S.deviceId || '')}</strong>`}
        ${usable ? `<div class="sim-choice is-segmented sim-view" role="radiogroup" aria-label="视图">${[['console', '操作台'], ['manage', '虚拟接收机']].map(([v, l]) => `<button type="button" role="radio" aria-checked="${S.view === v}" data-sim-view="${v}">${l}</button>`).join('')}</div>` : ''}
        <div class="sim-chips" id="simChips"></div>
        ${S.me && S.me.is_admin && !device.online ? '<button type="button" class="secondary" id="simRemoveDevice">移除此设备</button>' : ''}
      </div>
      <div class="sim-layout ${usable && S.view === 'console' ? '' : 'is-single'}">
        ${usable && S.view === 'console' ? `
        <aside class="sim-rail">
          <section class="sim-card sim-rail-card">
            <div class="sim-rail-head"><h3>接收机</h3><span id="simRcvCount"></span></div>
            <input type="text" class="sim-search" id="simRcvSearch" placeholder="搜索 IP 末段、名称、型号" aria-label="搜索接收机" autocomplete="off" value="${esc(S.search)}" hidden>
            <div id="simReceiverList" class="sim-rcv-list" role="listbox" aria-label="虚拟接收机"></div>
          </section>
          <section class="sim-card sim-rail-card">
            <div class="sim-rail-head"><h3>最近操作</h3><span>所有人</span></div>
            <ol id="simLog" class="sim-log"></ol>
          </section>
        </aside>` : ''}
        <main class="sim-main">${main}</main>
      </div>
    </div>`;
}

function heroHtml() {
  const quick = groups().filter((g) => g.quick && Array.isArray(g.presets) && g.presets.length);
  return `
    <section class="sim-hero" aria-label="设备态势">
      <div class="sim-hero-head">
        <div class="sim-hero-id" id="simHeroId"></div>
        <div class="sim-claim" id="simClaim"></div>
      </div>
      <div class="sim-tiles" id="simTiles"></div>
      ${quick.map((g) => `
        <div class="sim-quick" data-sim-quick="${esc(g.id)}">
          <span class="sim-quick-label">${esc(g.presets_title || g.title || '快捷场景')}</span>
          <div class="sim-quick-list">${presetButtons(g)}</div>
        </div>`).join('')}
      <div class="sim-undo" id="simUndo" hidden></div>
    </section>`;
}

function presetButtons(group) {
  return (group.presets || []).map((p, i) => `
    <button type="button" class="sim-preset tone-${esc(p.tone || 'none')}" data-sim-preset="${esc(group.id)}:${i}" aria-pressed="false" ${p.description ? `title="${esc(p.description)}"` : ''}>
      <span class="sim-preset-dot"></span>${esc(p.label)}
    </button>`).join('');
}

function sectionNavHtml() {
  const current = activeSection();
  return `<nav class="sim-tabs" role="tablist" aria-label="控制分区">${sections().map((s) => `
    <button type="button" role="tab" class="sim-tab ${s.id === current ? 'is-active' : ''}" aria-selected="${s.id === current}" data-sim-section="${esc(s.id)}">
      ${icon(s.icon || s.id)}<span>${esc(s.title)}</span>
    </button>`).join('')}</nav>`;
}

function sectionPanelHtml(sectionId) {
  if (PAGES[sectionId]) {
    const [page, feature] = PAGES[sectionId];
    return supports(feature) ? page.html() : emptyHtml('需要更新笔记本上的模拟接收机', UPDATE_NOTICE);
  }
  if (sectionId === ADVANCED) {
    return `
      <div class="sim-cards">
        <section class="sim-card sim-group">
          <header class="sim-group-head"><h3>直接发送控制 JSON</h3></header>
          <p class="sim-hint">新功能还没写进描述文件时，可在这里直接发送控制对象（与模拟器 stdin 协议相同，receiver_ids 由平台自动填写）。</p>
          <textarea id="simRawJson" class="sim-raw" spellcheck="false" placeholder='{"battery_a": 80}' aria-label="控制 JSON"></textarea>
          <div class="sim-actions"><button type="button" id="simRawSend">发送</button></div>
        </section>
        <section class="sim-card sim-group sim-group--wide">
          <header class="sim-group-head"><h3>接收机完整状态</h3><span class="sim-hint">每半秒刷新</span></header>
          <pre class="sim-state" id="simStateJson"></pre>
        </section>
      </div>`;
  }
  return `<div class="sim-cards">${groupsOf(sectionId).map(groupHtml).join('')}</div>`;
}

function groupHtml(group) {
  const fields = group.fields || [];
  const main = fields.map((f, i) => (f.advanced ? '' : fieldHtml(group, f, i))).join('');
  const more = fields.map((f, i) => (f.advanced ? fieldHtml(group, f, i) : '')).join('');
  const widget = group.widget === 'attitude' ? attitudeHtml()
    : group.widget === 'joystick' ? joystickHtml()
      : group.widget === 'log' && group.log ? `<div class="sim-tablewrap is-tall" data-sim-grouplog="${esc(group.id)}"></div>` : '';
  const presets = !group.quick && (group.presets || []).length
    ? `<div class="sim-presets">${presetButtons(group)}</div>` : '';
  const readouts = (group.readouts || []).length ? `<div class="sim-mini" data-sim-greadouts="${esc(group.id)}"></div>` : '';
  const isApply = group.mode === 'apply' && fields.length;
  const applyBar = isApply ? `
    <div class="sim-applybar ${group.submit_label ? 'is-primary' : ''}" data-sim-applybar="${esc(group.id)}">
      <span class="sim-applybar-tip" data-sim-dirty="${esc(group.id)}">有未应用的修改</span>
      <button type="button" class="secondary" data-sim-revert="${esc(group.id)}">放弃修改</button>
      <button type="button" data-sim-apply="${esc(group.id)}">${esc(group.submit_label || '应用')}</button>
    </div>` : '';
  const actionGroups = [];
  (group.actions || []).forEach((a, i) => {
    const name = a.group || '';
    let bucket = actionGroups.find((b) => b.name === name);
    if (!bucket) { bucket = { name, items: [] }; actionGroups.push(bucket); }
    bucket.items.push(`<button type="button" class="${a.tone === 'danger' ? 'sim-btn-danger' : 'secondary'}" data-sim-action="${esc(group.id)}:${i}">${esc(a.label)}</button>`);
  });
  const actions = actionGroups.map((b) => `
    <div class="sim-actions">${b.name ? `<span class="sim-actions-label">${esc(b.name)}</span>` : ''}<div class="sim-actions-btns">${b.items.join('')}</div></div>`).join('');
  const liveTag = group.mode === 'live' && fields.length ? '<span class="sim-mode-tag" title="修改后立即下发到接收机">即时生效</span>' : '';
  const body = `
    ${group.description ? `<p class="sim-hint">${esc(group.description)}</p>` : ''}
    ${readouts}${widget}${presets}
    ${main ? `<div class="sim-fields">${main}</div>` : ''}
    ${more ? `<details class="sim-more"><summary>更多参数</summary><div class="sim-fields">${more}</div></details>` : ''}
    ${applyBar}${actions}
    <p class="sim-group-error" data-sim-gerror="${esc(group.id)}" role="alert" hidden></p>`;
  const cls = `sim-card sim-group sim-group--${esc(group.widget || 'form')}${group.widget ? ' sim-group--widget' : ''}`;
  if (group.collapsed) {
    return `<details class="${cls} sim-group--collapsible" data-sim-group="${esc(group.id)}">
      <summary class="sim-group-head"><h3>${esc(group.title || group.id)}</h3>${liveTag}</summary>${body}</details>`;
  }
  return `<section class="${cls}" data-sim-group="${esc(group.id)}">
    <header class="sim-group-head"><h3>${esc(group.title || group.id)}</h3>${liveTag}</header>${body}</section>`;
}

function fieldHtml(group, field, index) {
  const id = fieldId(group.id, index);
  const attrs = `id="${id}" data-sim-field="${esc(group.id)}:${index}"`;
  const label = `<span class="sim-field-label">${esc(field.label || fieldKeys(field).join(', '))}${field.unit && field.type !== 'bool' ? `<em>${esc(field.unit)}</em>` : ''}</span><span class="sim-field-dot" aria-hidden="true"></span>`;
  let control;
  let wide = false;
  if (field.type === 'bool') {
    return `<label class="sim-field is-bool" data-sim-wrap="${id}">${label}<span class="sim-switch"><input type="checkbox" role="switch" ${attrs}><span></span></span><span class="sim-field-note" role="status"></span></label>`;
  }
  if (field.type === 'select' && (field.display === 'segmented' || field.display === 'chips')) {
    wide = true;
    control = `<div class="sim-choice ${field.display === 'chips' ? 'is-chips' : 'is-segmented'}" role="radiogroup" aria-label="${esc(field.label || '')}" ${attrs} data-value="">
      ${(field.options || []).map((o, i) => `<button type="button" role="radio" aria-checked="false" data-sim-opt="${i}">${esc(o.label != null ? o.label : o.value)}</button>`).join('')}
    </div>`;
  } else if (field.type === 'select') {
    control = `<select ${attrs}>${(field.options || []).map((o, i) => `<option value="${i}">${esc(o.label != null ? o.label : o.value)}</option>`).join('')}</select>`;
  } else if (field.angle) {
    control = `<input type="text" autocomplete="off" spellcheck="false" ${attrs}>`;
  } else if (field.multiline) {
    wide = true;
    control = `<textarea rows="3" spellcheck="false" ${attrs}></textarea>`;
  } else if (field.type === 'number' || field.type === 'int') {
    const step = field.type === 'int' ? 1 : (field.step || 'any');
    const minmax = `${field.min != null ? `min="${field.min}"` : ''} ${field.max != null ? `max="${field.max}"` : ''}`;
    const number = `<input type="number" inputmode="decimal" step="${step}" ${minmax} ${attrs}>`;
    if (field.slider) {
      wide = true;
      const smax = field.slider_max != null ? field.slider_max : field.max;
      control = `<div class="sim-slider"><input type="range" step="${step}" min="${field.min != null ? field.min : 0}" max="${smax != null ? smax : 100}" data-sim-range="${id}" aria-label="${esc(field.label || '')}">${number}</div>`;
    } else {
      control = number;
    }
  } else {
    control = `<input type="text" autocomplete="off" spellcheck="false" ${attrs}>`;
  }
  if (field.type !== 'select' && (field.presets || []).length) {
    control += `<div class="sim-steps">${field.presets.map((p, i) => `<button type="button" data-sim-fpreset="${esc(group.id)}:${index}:${i}">${esc(p.label)}</button>`).join('')}</div>`;
    wide = true;
  }
  return `<div class="sim-field ${wide ? 'is-wide' : ''}" data-sim-wrap="${id}"><label class="sim-field-top" for="${id}">${label}</label>${control}<span class="sim-field-note" role="status"></span></div>`;
}

function attitudeHtml() {
  return `<div class="sim-attitude">
    <svg viewBox="0 0 240 240" class="sim-attitude-pad" id="simAttitudePad" role="slider" tabindex="0" aria-label="姿态气泡：拖动调俯仰和横滚，拖外圈调方位">
      <circle cx="120" cy="120" r="114" class="sim-ring"/>
      <g class="sim-ticks">${Array.from({ length: 12 }, (_, i) => {
        const a = (i * 30 * Math.PI) / 180;
        return `<line x1="${120 + 108 * Math.sin(a)}" y1="${120 - 108 * Math.cos(a)}" x2="${120 + 114 * Math.sin(a)}" y2="${120 - 114 * Math.cos(a)}"/>`;
      }).join('')}</g>
      <text x="120" y="20" class="sim-dial-label">N</text>
      <circle cx="120" cy="120" r="88" class="sim-disc"/>
      <circle cx="120" cy="120" r="44" class="sim-grid"/>
      <line x1="32" y1="120" x2="208" y2="120" class="sim-grid"/><line x1="120" y1="32" x2="120" y2="208" class="sim-grid"/>
      <line x1="120" y1="120" x2="120" y2="12" class="sim-heading-line" id="simHeadingLine"/>
      <circle cx="120" cy="12" r="8" class="sim-heading-knob" id="simHeadingKnob"/>
      <circle cx="120" cy="120" r="12" class="sim-bubble" id="simBubble"/>
    </svg>
    <div class="sim-attitude-meta" id="simAttitudeMeta"></div>
  </div>`;
}

function joystickHtml() {
  return `<div class="sim-joystick">
    <svg viewBox="0 0 200 200" class="sim-joy-pad" id="simJoyPad" tabindex="0" role="application"
         aria-label="摇杆：拖动或用 W A S D / 方向键驾驶，Q E 升降，空格急停">
      <circle cx="100" cy="100" r="92" class="sim-ring"/>
      <circle cx="100" cy="100" r="46" class="sim-grid"/>
      <line x1="20" y1="100" x2="180" y2="100" class="sim-grid"/><line x1="100" y1="20" x2="100" y2="180" class="sim-grid"/>
      <text x="100" y="27" class="sim-dial-label">前进</text><text x="100" y="181" class="sim-dial-label">后退</text>
      <circle cx="100" cy="100" r="22" class="sim-joy-knob" id="simJoyKnob"/>
    </svg>
    <div class="sim-joy-side">
      <div class="sim-joy-readout" id="simJoyReadout" aria-live="polite">松手自动缓停</div>
      <div class="sim-joy-climb">
        <span class="sim-joy-climb-head">爬升率 <em>m/s</em><b id="simClimbNow"></b></span>
        <div class="sim-choice is-segmented sim-climb" id="simClimb" role="radiogroup" aria-label="爬升率">
          ${CLIMB_STEPS.map((v, i) => `<button type="button" role="radio" aria-checked="${v === 0}" data-sim-climb="${i}">${v === 0 ? '0 保持' : (v > 0 ? '+' : '') + v.toFixed(1)}</button>`).join('')}
        </div>
        <small>选定后一直保持（松开摇杆也继续升降），选 0 即保持高度；急停或离开页面会自动归 0。</small>
      </div>
      <label class="sim-check"><input type="checkbox" id="simJoyOmni">全向模式（东西 / 南北）</label>
      <label class="sim-check"><input type="checkbox" id="simJoyHold">松开 W / S 后保持油门</label>
      <p class="sim-kbd-hint">${icon('keyboard')}点一下摇杆后可用 <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> 或方向键驾驶，<kbd>Q</kbd><kbd>E</kbd> 按住临时升降，<kbd>Shift</kbd> 按住时速度上限翻倍，<kbd>空格</kbd> 急停；点到别处等于松开所有按键</p>
    </div>
  </div>`;
}

// ── 渲染：实时刷新（不重建表单，保留焦点）──────────────────────────────────

function updateLive() {
  renderChips();
  renderReceiverList();
  renderLog();
  renderHero();
  renderGroupReadouts();
  renderGroupLogs();
  syncFields();
  renderActions();
  renderPresetsActive();
  renderAttitude();
  renderClimb();
  renderGroupErrors();
  renderUndo();
  const page = activePage();
  if (page) page.update();
  const stateEl = $('simStateJson');
  if (stateEl) setHtml(stateEl, esc(JSON.stringify(currentReceiver(), null, 2)));
}

function renderChips() {
  const chips = $('simChips');
  if (!chips) return;
  const device = S.detail || {};
  const c = [];
  c.push(device.online ? '<span class="sim-chip is-ok">代理在线</span>' : '<span class="sim-chip is-off">代理离线</span>');
  if (device.online) c.push(device.service_online ? '<span class="sim-chip is-ok">服务运行中</span>' : '<span class="sim-chip is-warn">服务未启动</span>');
  if (device.hostname) c.push(`<span class="sim-chip">${esc(device.hostname)}${device.remote_addr ? ' · ' + esc(device.remote_addr) : ''}</span>`);
  if (device.last_seen_seconds != null) {
    c.push(`<span class="sim-chip">${device.last_seen_seconds < 3 ? '实时同步中' : esc(Math.round(device.last_seen_seconds)) + ' 秒前同步'}</span>`);
  }
  setHtml(chips, c.join(''));
}

function renderReceiverList() {
  const box = $('simReceiverList');
  if (!box) return;
  const claims = (S.detail && S.detail.claims) || {};
  const host = myHost();
  const all = receivers();
  const online = all.filter((r) => r.online).length;
  setHtml($('simRcvCount'), `在线 ${online} / 共 ${all.length} 台`);
  const searchBox = $('simRcvSearch');
  if (searchBox) searchBox.hidden = all.length < SEARCH_FROM && !S.search;
  const searching = !!S.search.trim();
  const list = sortReceivers(all.filter((r) => matchReceiver(r, S.search)));
  // 未连接的默认收成一行，只留当前选中的和设为“我的手机”的；台数少时没必要收
  const folded = searching || S.showOffline || !online || all.length < SEARCH_FROM ? [] : list.filter((r) => !r.online && r.id !== S.receiverId && !(host && r.last_host === host));
  const offlineCount = list.filter((r) => !r.online).length;
  const fold = !searching && online && all.length >= SEARCH_FROM && offlineCount && (folded.length || S.showOffline)
    ? `<button type="button" class="sim-linkbtn sim-rcv-fold" data-sim-offline="1">${folded.length ? `显示未连接的 ${folded.length} 台` : '收起未连接的'}</button>` : '';
  const rows = list.filter((r) => !folded.includes(r));
  setHtml(box, rows.map((r) => {
    const claim = claims[r.id];
    const mine = !!host && r.last_host === host;
    const byMe = claim && S.me && claim.user_id === S.me.id;
    const holder = claim ? (byMe ? '你在操作' : `${claim.user_name} 在操作`) : '';
    const active = r.id === S.receiverId;
    return `<div class="sim-rcv ${active ? 'is-active' : ''}" role="option" aria-selected="${active}" tabindex="0" data-sim-receiver="${esc(r.id)}">
        <span class="sim-dot ${r.online ? 'is-on' : ''}" title="${r.online ? '手机已连接' : '手机未连接'}"></span>
        <span class="sim-rcv-main">
          <strong>${esc(r.last_host || receiverName(r))}</strong>
          <small>${r.last_host ? `${esc(receiverName(r))} · ` : ''}${esc(r.name || '')}${r.serial ? ' · ' + esc(r.serial) : ''}</small>
          ${holder ? `<i class="sim-tag ${byMe ? 'is-me' : 'is-busy'}">${esc(holder)}</i>` : ''}
        </span>
        ${r.last_host ? `<button type="button" class="sim-star ${mine ? 'is-on' : ''}" data-sim-star="${esc(r.last_host)}"
          title="${mine ? '取消“我的手机”' : `把 ${esc(r.last_host)} 设为我的手机，下次打开自动选中`}" aria-pressed="${mine}">${icon('star')}</button>` : ''}
      </div>`;
  }).join('') + fold || `<div class="sim-hint">${searching ? '没有匹配的接收机' : '暂无接收机'}</div>`);
}

function renderLog() {
  const box = $('simLog');
  if (!box) return;
  const log = (S.detail && S.detail.log) || [];
  setHtml(box, log.length ? log.slice(0, 30).map((e) => `
    <li class="${e.ok === false ? 'is-error' : ''}" title="${esc(`${e.at || ''} ${e.user} · ${(e.receiver_ids || []).join(', ')}\n${e.action}${e.error ? '\n' + e.error : ''}`)}">
      <time>${esc(String(e.at || '').slice(11, 19))}</time>
      <b>${esc(e.user)}</b>
      <span>${esc(e.action)}${e.count > 1 ? ` <i>×${e.count}</i>` : ''}</span>
    </li>`).join('') : '<li class="sim-log-empty">还没有人操作过</li>');
}

function renderHero() {
  const rec = currentReceiver();
  const idBox = $('simHeroId');
  if (!idBox || !rec) return;
  setHtml(idBox, `
    <div class="sim-hero-title"><h3>${esc(rec.label || rec.id)}</h3>
      <span class="sim-link ${rec.online ? 'is-on' : ''}">${rec.online ? '手机已连接' : '手机未连接'}</span></div>
    <p class="sim-hero-sub">${esc(rec.name || '')}${rec.serial ? ` · SN ${esc(rec.serial)}` : ''}${rec.last_host ? ` · 手机 ${esc(rec.last_host)}` : ''}</p>
    ${rec.online ? '' : '<p class="sim-hero-warn">手机未连接：修改会保存为这台接收机的配置，手机下次连接时生效。</p>'}`);
  const claim = ((S.detail && S.detail.claims) || {})[S.receiverId];
  const ttl = Math.round(((S.detail && S.detail.claim_ttl_seconds) || 300) / 60);
  let html;
  if (!claim) {
    html = `<span class="sim-claim-state">空闲</span><span class="sim-claim-hint">操作时自动占用，${ttl} 分钟无操作释放</span>`;
  } else if (S.me && claim.user_id === S.me.id) {
    html = `<span class="sim-claim-state is-me">你正在操作</span><span class="sim-claim-hint">${Math.max(0, Math.round(claim.expires_in))} 秒后无操作自动释放</span><button type="button" class="secondary" id="simRelease">释放</button>`;
  } else {
    html = `<span class="sim-claim-state is-busy">${esc(claim.user_name)} 正在操作</span><span class="sim-claim-hint">已闲置 ${Math.round(claim.idle_seconds)} 秒</span><button type="button" id="simTakeover">接管</button>`;
  }
  setHtml($('simClaim'), html);
  const tiles = $('simTiles');
  const specs = (S.schema && S.schema.readouts) || [];
  const ordered = [...specs.filter((s) => s.role === 'primary'), ...specs.filter((s) => s.role !== 'primary')];
  setHtml(tiles, ordered.map((spec) => tileHtml(spec, rec, true)).join(''));
}

function tileHtml(spec, rec, navigable) {
  const lines = readoutText(spec, rec);
  const tone = readoutTone(spec, rec);
  const raw = stateValue(spec, rec);
  const gauge = spec.gauge && typeof raw === 'number'
    ? `<span class="sim-gauge"><span style="width:${Math.max(0, Math.min(100, ((raw - spec.gauge.min) / ((spec.gauge.max - spec.gauge.min) || 1)) * 100))}%"></span></span>` : '';
  const goto = navigable && spec.section && sections().some((s) => s.id === spec.section)
    ? `data-sim-goto="${esc(spec.section)}" role="button" tabindex="0" title="去「${esc((sections().find((s) => s.id === spec.section) || {}).title || '')}」调整"` : '';
  const copy = spec.copy ? `<button type="button" class="sim-copy" data-sim-copy="${esc(lines.join(' '))}" title="复制">${icon('copy')}</button>` : '';
  const cls = ['sim-tile', spec.role === 'primary' ? 'is-primary' : '', spec.wide ? 'is-wide' : '', tone ? `tone-${tone}` : '', goto ? 'is-link' : ''].join(' ');
  return `<div class="${cls}" ${goto}>
      <span class="sim-tile-label">${esc(spec.label)}${copy}</span>
      <span class="sim-tile-value">${lines.map((l) => `<b>${esc(l)}</b>`).join('')}</span>${gauge}
    </div>`;
}

function renderGroupReadouts() {
  const rec = currentReceiver();
  document.querySelectorAll('[data-sim-greadouts]').forEach((box) => {
    const group = findGroup(box.dataset.simGreadouts);
    setHtml(box, ((group && group.readouts) || []).map((spec) => tileHtml(spec, rec, false)).join(''));
  });
}

function renderGroupLogs() {
  const rec = currentReceiver();
  document.querySelectorAll('[data-sim-grouplog]').forEach((box) => {
    const spec = (findGroup(box.dataset.simGrouplog) || {}).log;
    if (!spec) return;
    const items = getPath(rec, spec.state);
    const rows = Array.isArray(items) ? [...items] : [];
    if (spec.newest_first) rows.reverse();
    const cell = (item, c) => {
      const value = item == null ? undefined : item[c.key];
      const text = value == null ? '' : (c.map && c.map[String(value)] != null ? c.map[String(value)] : String(value));
      const tone = (c.tone && c.tone[String(value)]) || '';
      return `<td class="${c.mono ? 'is-mono' : ''} ${tone ? `tone-${esc(tone)}` : ''}">${esc(text)}</td>`;
    };
    setHtml(box, rows.length
      ? `<table class="sim-table"><thead><tr>${spec.columns.map((c) => `<th>${esc(c.label || c.key)}</th>`).join('')}</tr></thead><tbody>${rows.map((item) => `<tr>${spec.columns.map((c) => cell(item, c)).join('')}</tr>`).join('')}</tbody></table>`
      : `<p class="sim-hint">${esc(spec.empty || '暂无记录')}</p>`);
  });
}

function renderActions() {
  const rec = currentReceiver();
  document.querySelectorAll('[data-sim-action]').forEach((btn) => {
    const [groupId, index] = btn.dataset.simAction.split(':');
    const spec = ((findGroup(groupId) || {}).actions || [])[Number(index)];
    if (!spec || btn.dataset.busy) return;
    const ok = conditionsMet(spec.enabled_if, rec);
    btn.disabled = !ok;
    btn.title = ok ? '' : '当前阶段不能执行';
  });
}

function renderPresetsActive() {
  const rec = currentReceiver();
  document.querySelectorAll('[data-sim-preset]').forEach((btn) => {
    const [groupId, index] = btn.dataset.simPreset.split(':');
    const preset = ((findGroup(groupId) || {}).presets || [])[Number(index)];
    const active = !!preset && presetActive(preset, rec);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

// ── 表单读写 ─────────────────────────────────────────────────────────────────

// 十进制度或度分秒（31°21'00"N、121 17 33.6 E、北纬31度21分）；认不出返回 NaN。规则同笔记本 GUI
function parseAngle(raw, axis) {
  let text = String(raw).trim().toUpperCase().replace(/北纬/g, 'N').replace(/南纬/g, 'S').replace(/东经/g, 'E').replace(/西经/g, 'W');
  const marks = text.match(/[NSEW]/g) || [];
  if (marks.length > 1 || (marks[0] && !(axis === 'latitude' ? 'NS' : 'EW').includes(marks[0]))) return NaN;
  text = text.replace(/[NSEW]/g, '').trim();
  const parts = text.split(/[°º度'′’分"″”秒\s,:]+/).filter(Boolean);
  if (!parts.length || parts.length > 3 || !parts.every((p, i) => (i ? /^\d+(\.\d*)?$/ : /^[+-]?(\d+\.?\d*|\.\d+)$/).test(p))) return NaN;
  const [d, m = 0, s = 0] = parts.map(Number);
  const negative = text.startsWith('-');
  if (m >= 60 || s >= 60 || (parts.length > 1 && !Number.isInteger(d)) || (negative && 'NE'.includes(marks[0] || '-'))) return NaN;
  return (Math.abs(d) + m / 60 + s / 3600) * (negative || 'SW'.includes(marks[0] || '-') ? -1 : 1);
}

function readControl(field, el) {
  if (!el) return undefined;
  if (field.type === 'bool') return el.checked;
  if (field.type === 'select') {
    const raw = el.classList.contains('sim-choice') ? el.dataset.value : el.value;
    const opt = (field.options || [])[Number(raw)];
    return raw === '' || raw == null || !opt ? undefined : opt.value;
  }
  if (field.type === 'number' || field.type === 'int') {
    if (el.value.trim() === '') return undefined;
    if (field.angle) return parseAngle(el.value, field.angle);
    const n = Number(el.value);
    return Number.isFinite(n) ? n : NaN;
  }
  return el.value;
}

// force：程序设值（场景 / 档位 / 撤销）时即使控件有焦点也写
function writeControl(field, el, value, force = false) {
  if (!el || value === undefined || (!force && document.activeElement === el)) return;
  if (field.type === 'bool') { el.checked = !!value; return; }
  if (field.type === 'select') {
    const idx = (field.options || []).findIndex((o) => String(o.value) === String(value));
    if (el.classList.contains('sim-choice')) {
      el.dataset.value = idx >= 0 ? String(idx) : '';
      el.querySelectorAll('[data-sim-opt]').forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.simOpt) === idx)));
    } else if (idx >= 0) {
      el.value = String(idx);
    }
    return;
  }
  if (field.type === 'number' || field.type === 'int') {
    el.value = typeof value === 'number' ? formatNumber(value, field.type === 'int' ? 0 : field.decimals) : value;
    const range = document.querySelector(`[data-sim-range="${el.id}"]`);
    if (range && (force || document.activeElement !== range)) range.value = el.value;
    return;
  }
  el.value = value == null ? '' : value;
}

function syncFields() {
  const rec = currentReceiver();
  groups().forEach((group) => {
    const dirty = !!S.dirty[group.id];
    const bar = document.querySelector(`[data-sim-applybar="${group.id}"]`);
    if (bar) bar.classList.toggle('is-dirty', dirty);
    (group.fields || []).forEach((field, i) => {
      const el = fieldEl(group, i);
      if (!el) return;
      if (!el.dataset.init) {
        const initial = stateValue(field, rec);
        writeControl(field, el, initial !== undefined ? initial : field.default, true);
        el.dataset.init = '1';
        return;
      }
      if (dirty || !field.state) return;
      const value = stateValue(field, rec);
      const pending = S.pendingFields[el.id];
      if (pending) {
        if (sameValue(field, pending.value, value)) {
          delete S.pendingFields[el.id];
          setFieldStatus(el.id, 'synced');
        } else if (Date.now() < pending.until) {
          return;
        } else {
          delete S.pendingFields[el.id];
          setFieldStatus(el.id, '');
        }
      }
      writeControl(field, el, value);
    });
    applyVisibility(group);
  });
}

function applyVisibility(group) {
  (group.fields || []).forEach((field, i) => {
    if (!field.visible_if) return;
    const wrap = fieldWrap(fieldId(group.id, i));
    if (!wrap) return;
    const refIndex = (group.fields || []).findIndex((f) => fieldKeys(f).includes(field.visible_if.key));
    const refField = group.fields[refIndex];
    const value = refField ? readControl(refField, fieldEl(group, refIndex)) : undefined;
    wrap.hidden = !(field.visible_if.in || []).some((v) => String(v) === String(value));
  });
}

function validateValue(field, value) {
  if (field.type === 'number' || field.type === 'int') {
    if (value === undefined) return `${field.label}不能为空`;
    if (Number.isNaN(value)) return field.angle ? `${field.label}格式不对，可填十进制度或度分秒` : `${field.label}必须是数字`;
    if (field.type === 'int' && !Number.isInteger(value)) return `${field.label}必须是整数`;
    if (field.min != null && value < field.min) return `${field.label}不能小于 ${field.min}`;
    if (field.max != null && value > field.max) return `${field.label}不能大于 ${field.max}`;
  }
  if (field.type === 'select' && value === undefined) return `请选择${field.label}`;
  return '';
}

// 相关字段联动：参与解算数不能超过跟踪总数（max_from），超出时一并调整并下发
function clampDependents(group, changedIndex) {
  const changed = (group.fields || [])[changedIndex];
  const touched = [];
  (group.fields || []).forEach((field, i) => {
    if (!field.max_from) return;
    const refIndex = (group.fields || []).findIndex((f) => fieldKeys(f).includes(field.max_from));
    if (refIndex < 0 || (i !== changedIndex && refIndex !== changedIndex)) return;
    const limit = readControl(group.fields[refIndex], fieldEl(group, refIndex));
    const el = fieldEl(group, i);
    const value = readControl(field, el);
    if (typeof limit === 'number' && typeof value === 'number' && value > limit) {
      writeControl(field, el, limit, true);
      touched.push(i);
    }
  });
  return changed ? touched : [];
}

function buildPayload(group, indices = null) {
  const payload = deepMerge({}, group.base_payload || {});
  const fields = group.fields || [];
  for (let i = 0; i < fields.length; i += 1) {
    if (indices && !indices.includes(i)) continue;
    const field = fields[i];
    const wrap = fieldWrap(fieldId(group.id, i));
    if (wrap && wrap.hidden) continue;
    const value = readControl(field, fieldEl(group, i));
    const problem = validateValue(field, value);
    if (problem) return { error: problem, index: i };
    fieldKeys(field).forEach((key) => setPath(payload, key, value));
  }
  return { payload };
}

// ── 下发动作 ─────────────────────────────────────────────────────────────────

function liveField(group, index) {
  const touched = clampDependents(group, index);
  applyVisibility(group);
  const indices = group.atomic ? null : [index, ...touched];
  const { payload, error, index: badIndex } = buildPayload(group, indices);
  const target = fieldEl(group, badIndex != null ? badIndex : index);
  if (error) { setFieldStatus(target && target.id, 'error', error); return; }
  const sent = group.atomic ? (group.fields || []).map((_, i) => i) : indices;
  sent.forEach((i) => {
    const el = fieldEl(group, i);
    if (el && group.fields[i].state) markPending(el.id, readControl(group.fields[i], el));
  });
  const field = group.fields[index];
  recordChange(`field:${group.id}:${index}`, `${field.label} → ${displayValue(field, readControl(field, fieldEl(group, index)))}`, payload);
  setGroupError(group.id, '');
  sendLive(group.atomic ? group.id : `${group.id}:${index}`, payload, {
    onResult: (res) => {
      if (res.ok !== false) return;
      sent.forEach((i) => {
        const el = fieldEl(group, i);
        if (el) { delete S.pendingFields[el.id]; setFieldStatus(el.id, 'error', res.error); }
      });
      setGroupError(group.id, res.error);
    },
  });
  if (group.widget === 'attitude') renderAttitude();
}

// 用户改了字段：即时组立刻下发，成组提交的标记为未应用
function fieldChanged(group, index) {
  if (group.mode === 'live') { liveField(group, index); return; }
  clampDependents(group, index);
  S.dirty[group.id] = true;
  applyVisibility(group);
  syncFields();
}

async function applyGroup(group, button) {
  const { payload, error, index } = buildPayload(group);
  if (error) {
    const el = fieldEl(group, index);
    setFieldStatus(el && el.id, 'error', error);
    return;
  }
  button.disabled = true;
  try {
    recordChange(`apply:${group.id}`, group.submit_label ? `${group.submit_label}` : `${group.title || '设置'}已应用`, payload);
    const res = await send(payload, { quiet: true });
    if (res.ok === false) { setGroupError(group.id, res.error); return; }
    setGroupError(group.id, '');
    S.dirty[group.id] = false;
    (group.fields || []).forEach((f, i) => {
      const el = fieldEl(group, i);
      if (el && f.state) markPending(el.id, readControl(f, el));
    });
    if (!(group.fields || []).some((f) => f.state)) toast(`${group.submit_label || group.title || '设置'}：已执行`);
    syncFields();
  } finally {
    button.disabled = false;
  }
}

async function applyPreset(group, preset, button) {
  const payload = clone(preset.payload || {});
  button.disabled = true;
  try {
    recordChange(`preset:${group.id}`, `切换到「${preset.label}」`, payload);
    markPayloadPending(payload);
    const res = await send(payload, { quiet: true });
    if (res.ok === false) { setGroupError(group.id, res.error); toast(`「${preset.label}」未生效：${res.error}`, 'error'); }
  } finally {
    button.disabled = false;
  }
}

async function runAction(group, spec, button) {
  if (spec.confirm && !(await confirmDialog({ title: spec.label, message: spec.confirm, okText: '确定' }))) return;
  button.disabled = true;
  button.dataset.busy = '1';
  try {
    const res = await send(clone(spec.payload || {}), { quiet: true });
    if (res.ok === false) { setGroupError(group.id, res.error); toast(`${spec.label}未执行：${res.error}`, 'error'); }
    else { setGroupError(group.id, ''); toast(`${spec.label}：已执行`); }
  } finally {
    delete button.dataset.busy;
    renderActions();
  }
}

// ── 事件 ─────────────────────────────────────────────────────────────────────

function bindRoot(root) {
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onKeydown);
  root.addEventListener('toggle', (e) => { const page = activePage(); if (page && page.onToggle) page.onToggle(e); }, true);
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
  bindAttitude(root);
  bindJoystick(root);
}

async function switchSection(sectionId) {
  if (!sectionId || sectionId === activeSection()) return;
  if (!(await confirmDiscardDrafts(groupsOf(activeSection()).map((g) => g.id)))) return;
  stopDrive(true);
  S.section = sectionId;
  writeStored(SECTION_KEY, sectionId);
  render();
}

function parseRef(value, n) { const parts = String(value).split(':'); return parts.slice(0, n); }

async function onClick(e) {
  const t = e.target;
  const view = t.closest('[data-sim-view]');
  if (view) { switchView(view.dataset.simView); return; }
  if (t.closest('[data-sim-offline]')) { S.showOffline = !S.showOffline; updateLive(); return; }
  const page = activePage();
  if (page && await page.onClick(e)) return;
  const star = t.closest('[data-sim-star]');
  if (star) {
    e.stopPropagation();
    writeStored(MY_HOST_KEY, star.dataset.simStar === myHost() ? '' : star.dataset.simStar);
    updateLive();
    return;
  }
  const rcv = t.closest('[data-sim-receiver]');
  if (rcv) { selectReceiver(rcv.dataset.simReceiver); return; }
  const tab = t.closest('[data-sim-section]');
  if (tab) { switchSection(tab.dataset.simSection); return; }
  const copy = t.closest('[data-sim-copy]');
  if (copy) {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(copy.dataset.simCopy); toast('已复制'); } catch { toast('复制失败，请手动选择', 'error'); }
    return;
  }
  const goto = t.closest('[data-sim-goto]');
  if (goto) { switchSection(goto.dataset.simGoto); return; }
  if (t.closest('[data-sim-undo]')) { undoLastChange(); return; }
  const climbStep = t.closest('[data-sim-climb]');
  if (climbStep) { setClimb(CLIMB_STEPS[Number(climbStep.dataset.simClimb)]); return; }
  if (t.closest('#simRelease')) { release(); return; }
  if (t.closest('#simTakeover')) {
    if (await confirmDialog({ title: '接管接收机', message: '接管后对方的操作会被拦截，确定接管？', okText: '接管' })) claim(true);
    return;
  }
  const opt = t.closest('[data-sim-opt]');
  if (opt) {
    const box = opt.closest('[data-sim-field]');
    const [groupId, index] = parseRef(box.dataset.simField, 2);
    const group = findGroup(groupId);
    const field = group && group.fields[Number(index)];
    if (!field) return;
    if (box.dataset.value === opt.dataset.simOpt && group.mode === 'live') return;
    writeControl(field, box, field.options[Number(opt.dataset.simOpt)].value, true);
    fieldChanged(group, Number(index));
    return;
  }
  const fpreset = t.closest('[data-sim-fpreset]');
  if (fpreset) {
    const [groupId, index, pi] = parseRef(fpreset.dataset.simFpreset, 3);
    const group = findGroup(groupId);
    const field = group && group.fields[Number(index)];
    const preset = field && (field.presets || [])[Number(pi)];
    if (!preset) return;
    writeControl(field, fieldEl(group, Number(index)), preset.value, true);
    fieldChanged(group, Number(index));
    return;
  }
  const preset = t.closest('[data-sim-preset]');
  if (preset) {
    const [groupId, index] = parseRef(preset.dataset.simPreset, 2);
    const group = findGroup(groupId);
    const spec = group && (group.presets || [])[Number(index)];
    if (spec) applyPreset(group, spec, preset);
    return;
  }
  const apply = t.closest('[data-sim-apply]');
  if (apply) { const group = findGroup(apply.dataset.simApply); if (group) applyGroup(group, apply); return; }
  const revert = t.closest('[data-sim-revert]');
  if (revert) {
    const group = findGroup(revert.dataset.simRevert);
    if (!group) return;
    S.dirty[group.id] = false;
    (group.fields || []).forEach((f, i) => { const el = fieldEl(group, i); if (el) { delete el.dataset.init; setFieldStatus(el.id, ''); } });
    syncFields();
    return;
  }
  const action = t.closest('[data-sim-action]');
  if (action) {
    const [groupId, index] = parseRef(action.dataset.simAction, 2);
    const group = findGroup(groupId);
    const spec = group && (group.actions || [])[Number(index)];
    if (spec && !action.disabled) runAction(group, spec, action);
    return;
  }
  if (t.closest('#simRawSend')) {
    const text = ($('simRawJson')?.value || '').trim();
    let payload;
    try { payload = JSON.parse(text); } catch { toast('不是合法的 JSON', 'error'); return; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) { toast('请输入 JSON 对象', 'error'); return; }
    const res = await send(payload);
    if (res.ok !== false) toast('已执行');
  }
}

function fieldFromEl(el) {
  const ref = el && el.dataset && el.dataset.simField;
  if (!ref) return null;
  const [groupId, index] = parseRef(ref, 2);
  const group = findGroup(groupId);
  return group && group.fields[Number(index)] ? { group, index: Number(index) } : null;
}

function onInput(e) {
  const t = e.target;
  if (t.id === 'simRcvSearch') { S.search = t.value; renderReceiverList(); return; }
  const page = activePage();
  if (page && page.onInput && page.onInput(e)) return;
  if (t.dataset.simRange) {
    // 滑块：同步到数字框；即时组拖动中连续下发
    const number = $(t.dataset.simRange);
    if (!number) return;
    number.value = t.value;
    const hit = fieldFromEl(number);
    if (hit) fieldChanged(hit.group, hit.index);
    return;
  }
  const hit = fieldFromEl(t);
  if (!hit) return;
  const range = document.querySelector(`[data-sim-range="${t.id}"]`);
  if (range && t.type === 'number') range.value = t.value;
  // 即时组的数字框 / 文本框在提交（回车 / 失焦）时再发，避免把输入到一半的值发出去
  if (hit.group.mode === 'live') return;
  fieldChanged(hit.group, hit.index);
}

function onChange(e) {
  const t = e.target;
  t.__simCommitted = t.value;
  const page = activePage();
  if (page && page.onChange(e)) return;
  if (t.dataset.simRange) return;
  const hit = fieldFromEl(t);
  if (!hit) return;
  if (hit.group.mode === 'live') fieldChanged(hit.group, hit.index);
}

function onKeydown(e) {
  const t = e.target;
  if (t.id === 'simRcvSearch' && (e.key === 'Enter' || e.key === 'Escape')) {
    // 回车选中第一个匹配；Esc 清空
    const first = e.key === 'Enter' && S.search.trim() && document.querySelector('#simReceiverList [data-sim-receiver]');
    if (e.key === 'Escape' || first) { S.search = ''; t.value = ''; }
    if (first) selectReceiver(first.dataset.simReceiver);
    renderReceiverList();
    return;
  }
  if ((e.key === 'Enter' || e.key === ' ') && t.matches && t.matches('[data-sim-receiver], [data-sim-goto]')) {
    e.preventDefault();
    t.click();
  }
}

// ── 姿态气泡 ─────────────────────────────────────────────────────────────────

const ATT = { center: 120, radius: 88, ring: 108, range: 45 };

function attitudeGroup() { return groups().find((g) => g.widget === 'attitude'); }
function attitudeIndex(group, key) { return (group.fields || []).findIndex((f) => fieldKeys(f).includes(key)); }

function attitudeValues() {
  const group = attitudeGroup();
  if (!group) return null;
  const read = (key) => {
    const i = attitudeIndex(group, key);
    const v = i >= 0 ? Number((fieldEl(group, i) || {}).value) : NaN;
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
  if (meta) meta.innerHTML = `倾斜 <b>${tilt.toFixed(2)}°</b><span>方位 <b>${v.heading.toFixed(1)}°</b></span>`;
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
    const group = attitudeGroup();
    const i = attitudeIndex(group, key);
    const el = i >= 0 ? fieldEl(group, i) : null;
    if (el) { el.value = value; markPending(el.id, Number(value)); }
  };
  const move = (evt) => {
    const group = attitudeGroup();
    const p = svgPoint(pad, evt);
    const dx = p.x - ATT.center; const dy = p.y - ATT.center;
    if (mode === 'heading') {
      let heading = (Math.atan2(dx, -dy) * 180) / Math.PI;
      if (heading < 0) heading += 360;
      heading = Number(heading.toFixed(1));
      setField('heading', heading.toFixed(1));
      recordChange('attitude:heading', `方位 → ${heading.toFixed(1)}°`, { heading });
      sendLive('attitude:heading', { heading });
    } else {
      let x = dx; let y = dy;
      const r = Math.hypot(x, y);
      if (r > ATT.radius) { x *= ATT.radius / r; y *= ATT.radius / r; }
      const roll = Number(((x / ATT.radius) * ATT.range).toFixed(2));
      const pitch = Number(((y / ATT.radius) * ATT.range).toFixed(2));
      setField('roll', roll.toFixed(2)); setField('pitch', pitch.toFixed(2));
      recordChange('attitude:bubble', `姿态 → 俯仰 ${pitch.toFixed(2)}° 横滚 ${roll.toFixed(2)}°`, { pitch, roll });
      sendLive('attitude:bubble', { pitch, roll });
    }
    if (group) renderAttitude();
  };
  pad.addEventListener('pointerdown', (evt) => {
    const p = svgPoint(pad, evt);
    mode = Math.hypot(p.x - ATT.center, p.y - ATT.center) > ATT.radius + 6 ? 'heading' : 'bubble';
    pad.setPointerCapture(evt.pointerId);
    pad.classList.add('is-dragging');
    move(evt);
  });
  pad.addEventListener('pointermove', (evt) => { if (mode) move(evt); });
  const end = () => { mode = null; pad.classList.remove('is-dragging'); };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  // 键盘微调：方向键 0.5°，Shift 加大到 5°
  pad.addEventListener('keydown', (evt) => {
    const step = evt.shiftKey ? 5 : 0.5;
    const v = attitudeValues();
    if (!v) return;
    let pitch = v.pitch; let roll = v.roll;
    if (evt.key === 'ArrowUp') pitch -= step;
    else if (evt.key === 'ArrowDown') pitch += step;
    else if (evt.key === 'ArrowLeft') roll -= step;
    else if (evt.key === 'ArrowRight') roll += step;
    else return;
    evt.preventDefault();
    pitch = Number(Math.max(-90, Math.min(90, pitch)).toFixed(2));
    roll = Number(Math.max(-90, Math.min(90, roll)).toFixed(2));
    setField('pitch', pitch.toFixed(2)); setField('roll', roll.toFixed(2));
    recordChange('attitude:bubble', `姿态 → 俯仰 ${pitch.toFixed(2)}° 横滚 ${roll.toFixed(2)}°`, { pitch, roll });
    sendLive('attitude:bubble', { pitch, roll });
    renderAttitude();
  });
}

// ── 摇杆 ─────────────────────────────────────────────────────────────────────

// 爬升率档位（爬升率上限的比例）：滑块很难正好停在 0，残余的小数会让高程一直漂，改成精确档位。
const CLIMB_STEPS = [-1, -0.5, -0.2, 0, 0.2, 0.5, 1];
// climbSetting：选定的爬升率，一直保持；keyClimb：按住 Q / E 时的临时升降，优先于选定值
const JOY = { center: 100, radius: 70, vector: null, climbSetting: 0, keyClimb: 0, coast: 0, timer: null, receiverId: null, keys: new Set(), staticSentAt: 0 };

function climbValue() { return JOY.keyClimb || JOY.climbSetting; }

function renderClimb() {
  const box = $('simClimb');
  if (!box) return;
  const motion = getPath(currentReceiver(), 'configuration.motion') || {};
  const limit = Number(getPath(motion, 'limits.climb_mps')) || 1;
  box.querySelectorAll('[data-sim-climb]').forEach((button) => {
    const v = CLIMB_STEPS[Number(button.dataset.simClimb)];
    const label = v === 0 ? '0 保持' : `${v > 0 ? '+' : '−'}${Math.abs(v * limit).toFixed(1)}`;
    if (button.textContent !== label) button.textContent = label;
    button.setAttribute('aria-checked', String(v === JOY.climbSetting));
  });
  const now = $('simClimbNow');
  if (now) {
    const actual = Number(motion.climb_mps) || 0;
    const text = `当前 ${actual >= 0 ? '+' : '−'}${Math.abs(actual).toFixed(2)}`;
    if (now.textContent !== text) now.textContent = text;
  }
}

function setClimb(value) {
  JOY.climbSetting = value;
  renderClimb();
  if (driveActive()) startDrive();
}

function driveFrame() {
  const omni = !!$('simJoyOmni')?.checked;
  const drive = { climb: Number(climbValue().toFixed(2)) };
  const [forward, lateral] = JOY.vector || [0, 0];
  if (omni) Object.assign(drive, { north: Number(forward.toFixed(3)), east: Number(lateral.toFixed(3)), omni: true });
  else Object.assign(drive, { forward: Number(forward.toFixed(3)), turn: Number(lateral.toFixed(3)) });
  if (JOY.keys.has('boost')) drive.boost = true;
  return drive;
}

function driveActive() { return !!JOY.vector || Math.abs(climbValue()) > 0.001; }

function drawKnob() {
  const knob = $('simJoyKnob');
  if (!knob) return;
  const [f, l] = JOY.vector || [0, 0];
  knob.setAttribute('cx', String(JOY.center + l * JOY.radius));
  knob.setAttribute('cy', String(JOY.center - f * JOY.radius));
}

async function startDrive() {
  if (JOY.timer) return;
  if (staticTimer) { clearTimeout(staticTimer); staticTimer = null; }
  JOY.receiverId = S.receiverId;
  $('simJoyPad')?.classList.add('is-driving');
  // 等通道里的回中 / 切静止指令送达，再切回摇杆模式，避免它们晚到把模式又切回静止
  const slot = liveSlots.get('motion_drive');
  for (let i = 0; slot && (slot.inflight || slot.pending) && i < 50; i += 1) await new Promise((r) => setTimeout(r, 20));
  const mode = getPath(currentReceiver(), 'configuration.motion.mode');
  if (mode !== 'joystick' || Date.now() - (JOY.staticSentAt || 0) < 5000) {
    const res = await send({ motion: { mode: 'joystick' } }, { quiet: true, receiverId: JOY.receiverId });
    if (res.ok === false) {
      toast(`摇杆不可用：${res.error}`, 'error');
      stopDrive(false);
      return;
    }
    JOY.staticSentAt = 0;
  }
  if (!driveActive() || JOY.timer) return;
  const beat = () => {
    if (!driveActive()) { stopDrive(true); return; }
    const frame = driveFrame();
    const readout = $('simJoyReadout');
    if (readout) {
      readout.textContent = frame.omni
        ? `北 ${frame.north.toFixed(2)} · 东 ${frame.east.toFixed(2)} · 升降 ${frame.climb.toFixed(2)}`
        : `油门 ${frame.forward.toFixed(2)} · 转向 ${frame.turn.toFixed(2)} · 升降 ${frame.climb.toFixed(2)}`;
    }
    sendLive('motion_drive', { motion_drive: frame }, { throttleMs: DRIVE_HEARTBEAT_MS, receiverId: JOY.receiverId, wait: false });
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
    if (getPath(rec, 'configuration.motion.mode') !== 'joystick') return;
    const speed = Math.abs(Number(getPath(rec, 'configuration.motion.speed_mps')) || 0);
    const climb = Math.abs(Number(getPath(rec, 'configuration.motion.climb_mps')) || 0);
    if ((speed < 0.02 && climb < 0.02) || Date.now() > deadline) {
      JOY.staticSentAt = Date.now();
      sendLive('motion_drive', { motion: { mode: 'static' } }, { throttleMs: 0, receiverId, wait: false });
      return;
    }
    staticTimer = setTimeout(check, 300);
  };
  staticTimer = setTimeout(check, 600);
}

// 停止驾驶：选定的爬升率也一并归 0（离开页面 / 切换接收机 / 急停时不能在看不到的地方继续升降）
function stopDrive(sendNeutral) {
  const wasActive = !!JOY.timer;
  if (JOY.timer) clearInterval(JOY.timer);
  JOY.timer = null;
  JOY.vector = null;
  JOY.keyClimb = 0;
  JOY.climbSetting = 0;
  JOY.coast = 0;
  JOY.keys.clear();
  drawKnob();
  renderClimb();
  $('simJoyPad')?.classList.remove('is-driving');
  const readout = $('simJoyReadout');
  if (readout) readout.textContent = '松手自动缓停';
  if (sendNeutral && wasActive && JOY.receiverId) {
    // 与油门帧同一通道：保证回中帧排在最后一帧油门之后
    sendLive('motion_drive', { motion_drive: { forward: 0, turn: 0, climb: 0, east: 0, north: 0 } },
      { throttleMs: 0, receiverId: JOY.receiverId, wait: false });
    returnToStaticWhenStopped(JOY.receiverId);
  }
}

function emergencyStop() {
  stopDrive(false);
  if (staticTimer) { clearTimeout(staticTimer); staticTimer = null; }
  JOY.staticSentAt = Date.now();
  sendLive('motion_drive', { motion: { mode: 'static' } }, { throttleMs: 0, wait: false });
  const readout = $('simJoyReadout');
  if (readout) readout.textContent = '已急停';
}

const DRIVE_KEYS = {
  w: 'f', arrowup: 'f', s: 'b', arrowdown: 'b', a: 'l', arrowleft: 'l', d: 'r', arrowright: 'r', q: 'up', e: 'down', shift: 'boost',
};

function keyVector() {
  const k = JOY.keys;
  const pressed = k.has('f') || k.has('b');
  // 松键保持：没按 W / S 时沿用上一次的油门
  if (pressed || !$('simJoyHold')?.checked) JOY.coast = (k.has('f') ? 1 : 0) - (k.has('b') ? 1 : 0);
  const forward = JOY.coast;
  const lateral = (k.has('r') ? 1 : 0) - (k.has('l') ? 1 : 0);
  const n = Math.hypot(forward, lateral) || 1;
  JOY.vector = forward || lateral ? [forward / n, lateral / n] : null;
  JOY.keyClimb = (k.has('up') ? 1 : 0) - (k.has('down') ? 1 : 0);
  drawKnob();
}

function bindJoystick(root) {
  const pad = root.querySelector('#simJoyPad');
  if (!pad) return;
  let dragging = false;
  const move = (evt) => {
    const p = svgPoint(pad, evt);
    let dx = p.x - JOY.center; let dy = JOY.center - p.y;
    const r = Math.hypot(dx, dy);
    if (r > JOY.radius) { dx *= JOY.radius / r; dy *= JOY.radius / r; }
    JOY.vector = [dy / JOY.radius, dx / JOY.radius];
    drawKnob();
  };
  pad.addEventListener('pointerdown', (evt) => {
    dragging = true;
    pad.focus({ preventScroll: true });
    pad.setPointerCapture(evt.pointerId);
    move(evt);
    startDrive();
  });
  pad.addEventListener('pointermove', (evt) => { if (dragging) move(evt); });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    JOY.vector = null;
    drawKnob();
    if (!driveActive()) stopDrive(true);
  };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', end);
  pad.addEventListener('keydown', (evt) => {
    const key = evt.key.toLowerCase();
    if (key === ' ' || key === 'spacebar') { evt.preventDefault(); emergencyStop(); return; }
    const dir = DRIVE_KEYS[key];
    if (!dir) return;
    evt.preventDefault();
    if (evt.repeat) return;
    JOY.keys.add(dir);
    keyVector();
    if (driveActive()) startDrive();
  });
  pad.addEventListener('keyup', (evt) => {
    const dir = DRIVE_KEYS[evt.key.toLowerCase()];
    if (!dir) return;
    JOY.keys.delete(dir);
    keyVector();
    if (!driveActive()) stopDrive(true);
  });
  pad.addEventListener('blur', () => {
    // 失焦时松开所有按键；选定的爬升率保持
    if (!JOY.keys.size && !JOY.coast) return;
    JOY.keys.clear();
    JOY.coast = 0;
    keyVector();
    if (!driveActive()) stopDrive(true);
  });
  renderClimb();
}

// 切走页签 / 关页面时把油门回中，避免坐标继续跑
window.addEventListener('pagehide', () => stopDrive(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopDrive(true); });

window.OmniQASimulatorTab = { activate, refresh, stop: stopPolling };
