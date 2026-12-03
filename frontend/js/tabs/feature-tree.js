import { api } from '../api.js';
import { confirmDialog, promptDialog, formDialog } from '../components/dialog.js?v=20261130-bv-1';
import { openDrawer, getDrawer } from '../components/side-drawer.js?v=20261130-bv-5';
import { openBugCreateModal } from '../components/bug-create-modal.js?v=20261130-bv-1';

/**
 * 软件功能树状图谱（Feature Tree）
 *
 * 两种模式：
 *  - design：从顶部"功能图谱"进入。建/改/删分支、富文本功能备注、关联用例。
 *  - test  ：从需求工作台"全量测试树状图"进入（大版本已开最终测试）。在 design 能力之上：
 *            末端分支打"我已测"标记（通过 / 有问题 + 说明 + 关联 Bug），分支分工（指派 / 领用），
 *            右侧进度面板（团队覆盖率、按人统计、只看未测 / 我的分工 / 有问题、对比版本）。
 *
 * 2026-11-30 全量测试升级 + 页面重排：
 *  - 覆盖按团队算：末端分支有任一人标记即算覆盖；上级分支显示「已覆盖 / 末端数」，全部覆盖变绿
 *  - 搜索定位、回收站（删除可恢复，管理员彻底删除）、修改记录
 *  - 对比版本：同软件其它最终测试大版本的标记，以虚线圈显示「上一版已测、本版未测」
 *
 * 布局用 ECharts 径向树（中心向外发散、自动排版、整页、可缩放平移）。
 */

// 与后端 app/services/feature_tree_service.py:MARK_PALETTE 完全一致，保证配色稳定。
const MARK_PALETTE = [
  '#5b8cff', '#8b5cf6', '#d946a0', '#f59e0b', '#10b981', '#0ea5e9',
  '#ef4444', '#14b8a6', '#a855f7', '#f97316', '#22c55e', '#ec4899',
];
const C = {
  root: '#6d6cf5', node: '#b9b8fb', nodeBorder: '#8b8af7',
  covered: '#16a34a', issue: '#dc2626', ref: '#a8a29e', focus: '#f59e0b',
};
const FILTERS = [
  ['all', '全部'], ['untested', '只看未测'], ['mine', '我的分工'], ['issue', '有问题'],
];

const state = {
  mode: 'design',      // 'design' | 'test'
  softwareId: 0,
  versionId: 0,
  compareId: 0,        // 对比版本（同软件其它最终测试大版本）
  compareOptions: [],
  isAdmin: false,
  trashCount: 0,
  data: null,          // 嵌套 root 节点
  flat: new Map(),     // id -> node
  stats: null,         // computeStats() 结果
  filter: 'all',       // test 模式过滤
  panelOpen: true,
  highlightId: 0,      // 搜索定位高亮的节点
  chart: null,
  originTab: 'mine',
  editor: null,        // { nodeId, kind:'note'|'mark', result }
  sseBound: false,
  imgPasteBound: false,
  copyMode: null,      // 复制节点选择态：{ sourceId, sourceName }
  collapsed: new Set(),// 折叠的节点 id：其子树不参与渲染（大图性能 + 聚焦）
  perf: false,         // 精简渲染模式：渲染节点多时自动开，关阴影/动画/hover 联动
  caseCtx: null,       // 关联用例弹窗上下文：{ nodeId }
  users: null,         // 指派负责人下拉
};

// 渲染节点数超过该值进入精简模式：canvas 阴影、整树动画、hover 全图淡出
// 在 ~1000 节点时是主要卡顿来源，精简模式全部关闭。
const PERF_NODE_LIMIT = 300;

function $(id) { return document.getElementById(id); }
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
// rich 标签里 { } | \ 有特殊含义，节点名展示前先净化（完整名仍在 tooltip / 菜单里）
function sanitizeLabel(s) { return String(s || '').replace(/[{}|\\]/g, ' '); }
const isTest = () => state.mode === 'test';
const isLeaf = (n) => !n.is_root && !(n.children || []).length;
const fmtTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// 富文本是否为空：含图片/媒体算有内容；否则剥离标签与 &nbsp;/空白后判断。
// contenteditable 清空后常残留 <br>/<div><br></div>/&nbsp;，需据此判空。
function isBlankHtml(html) {
  if (!html) return true;
  if (/<(img|video|svg|iframe|audio)\b/i.test(html)) return false;
  const text = html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, '').replace(/ /g, '');
  return !text.trim();
}

function getVisibleTabName() {
  const ids = ['assign', 'mine', 'task-board', 'feedback', 'field-test', 'build-records',
    'testcase-center', 'report', 'activity', 'data', 'zentao-ai', 'jenkins',
    'cad-test', 'terminal', 'learning'];
  return ids.find((n) => {
    const el = document.getElementById('tab-' + n);
    return el && !el.classList.contains('hidden');
  }) || 'mine';
}

// ── 数据加载 ──────────────────────────────────────────────
async function fetchTree() {
  const qs = new URLSearchParams({ software_id: String(state.softwareId) });
  if (isTest() && state.versionId) qs.set('version_id', String(state.versionId));
  if (isTest() && state.compareId) qs.set('compare_version_id', String(state.compareId));
  const resp = await api('/feature-tree?' + qs.toString());
  const data = await resp.json();
  state.data = data.tree;
  state.softwareName = data.software_name;
  state.compareOptions = data.compare_options || [];
  state.isAdmin = !!data.is_admin;
  state.trashCount = Number(data.trash_count || 0);
  if (state.compareId && !state.compareOptions.some((o) => Number(o.id) === state.compareId)) state.compareId = 0;
  rebuildFlat();
  computeStats();
  return data;
}

function rebuildFlat() {
  state.flat = new Map();
  const walk = (n, parentPath) => {
    if (!n) return;
    n._path = n.is_root ? '' : (parentPath ? `${parentPath} / ${n.name}` : n.name);
    state.flat.set(n.id, n);
    (n.children || []).forEach((c) => walk(c, n._path));
  };
  walk(state.data, '');
}

// ── 团队覆盖率 / 按人统计（test 模式）─────────────────────
// 末端分支：有任一人（手动）标记即算覆盖；有人标「有问题」算有问题；未关闭的关联 Bug 计数。
// 上级分支：汇总所有末端分支。负责人：最近一级的指派（下级没单独指派时沿用上级）。
function computeStats() {
  const me = currentUserId();
  const people = new Map();
  const person = (id, name, color) => {
    if (!people.has(id)) people.set(id, { id, name, color, tested: 0, issues: 0, assigned: 0, assignedCovered: 0 });
    return people.get(id);
  };
  const st = { leaves: 0, covered: 0, issue: 0, bugs: 0, unassigned: 0, refCovered: 0,
    untested: [], refRisk: [], people };
  const walk = (n, inherited) => {
    const owner = n.assignee || inherited || null;
    n._owner = owner;
    const s = { leaves: 0, covered: 0, issue: 0, bugs: 0, mine: 0, mineLeft: 0, refCovered: 0 };
    if (isLeaf(n)) {
      const manual = (n.marks || []).filter((m) => !m.is_auto);
      const covered = manual.length > 0;
      const issue = manual.some((m) => m.result === 'issue');
      const bugs = (n.bugs || []).filter((b) => !b.closed && !b.deleted).length;
      const ref = (n.ref_marks || []).filter((m) => !m.is_auto);
      Object.assign(s, { leaves: 1, covered: covered ? 1 : 0, issue: issue ? 1 : 0, bugs,
        mine: owner && owner.user_id === me ? 1 : 0, refCovered: ref.length ? 1 : 0 });
      s.mineLeft = s.mine && !covered ? 1 : 0;
      manual.forEach((m) => {
        const p = person(m.user_id, m.display_name, m.color);
        p.tested += 1;
        if (m.result === 'issue') p.issues += 1;
      });
      if (owner) {
        const p = person(owner.user_id, owner.display_name, owner.color);
        p.assigned += 1;
        if (covered) p.assignedCovered += 1;
      } else st.unassigned += 1;
      if (!covered) st.untested.push(n);
      if (!covered && ref.some((m) => m.result === 'issue')) st.refRisk.push(n);
    } else {
      (n.children || []).forEach((c) => {
        const cs = walk(c, owner);
        Object.keys(s).forEach((k) => { s[k] += cs[k]; });
      });
    }
    n._s = s;
    return s;
  };
  if (state.data) {
    const s = walk(state.data, null);
    Object.assign(st, { leaves: s.leaves, covered: s.covered, issue: s.issue, bugs: s.bugs, refCovered: s.refCovered });
  }
  state.stats = st;
}

// ── 打开 / 关闭 ───────────────────────────────────────────
async function open(mode, ctx = {}) {
  state.mode = mode === 'test' ? 'test' : 'design';
  state.softwareId = Number(ctx.softwareId || (window.getCurrentSoftwareId ? window.getCurrentSoftwareId() : 0) || window.currentSoftwareId || 0);
  state.versionId = Number(ctx.versionId || 0);
  state.compareId = 0;
  state.filter = 'all';
  state.highlightId = 0;
  const search = $('ftreeSearch');
  if (search) search.value = '';
  if (!state.softwareId) { window.showMessage && window.showMessage('请先选择软件', 'error'); return; }

  state.originTab = getVisibleTabName();
  loadCollapsed();
  try {
    await fetchTree();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '加载功能图谱失败', 'error');
    return;
  }
  window.showTab && window.showTab('feature-tree');
  updateChrome();
  bindSSE();
  bindSearch();
  // 等待 section 显示获得尺寸后再初始化/重绘（恢复上次视角）
  requestAnimationFrame(() => { renderChart({ view: 'restore' }); });
}

// 从需求工作台进入：解析 test 模式所属的最终测试大版本
function openFromWorkbench() {
  const softwareId = Number(window.currentSoftwareId || (window.getCurrentSoftwareId && window.getCurrentSoftwareId()) || 0);
  const versionId = resolveFinalTestMajorId(softwareId);
  if (!versionId) {
    window.showMessage && window.showMessage('当前软件没有处于最终测试状态的大版本', 'error');
    return;
  }
  open('test', { softwareId, versionId });
}

function resolveFinalTestMajorId(softwareId) {
  const versions = window.versions || [];
  const selected = Number($('mineMajorSelect') ? $('mineMajorSelect').value : 0);
  const sel = versions.find((v) => Number(v.id) === selected);
  if (sel && sel.version_type === 'major' && sel.final_test_enabled) return sel.id;
  const cand = versions.find((v) => v.version_type === 'major' && v.final_test_enabled
    && (!softwareId || Number(v.software_id) === Number(softwareId)));
  return cand ? cand.id : 0;
}

// 工作台入口按钮可见性：选了最终测试大版本，或处于"查看所有待测试需求"
function refreshWorkbenchEntry() {
  const btn = $('featureTreeTestBtn');
  if (!btn) return;
  const softwareId = Number(window.currentSoftwareId || 0);
  const mode = $('mineDisplayMode') ? $('mineDisplayMode').value : 'version';
  const eligible = !!resolveFinalTestMajorId(softwareId) && (mode === 'all_pending' || (() => {
    const versions = window.versions || [];
    const selected = Number($('mineMajorSelect') ? $('mineMajorSelect').value : 0);
    const sel = versions.find((v) => Number(v.id) === selected);
    return !!(sel && sel.final_test_enabled);
  })());
  btn.classList.toggle('hidden', !eligible);
}

function close() {
  cancelCopy();
  hideSearch();
  hideMenu();
  window.showTab && window.showTab(state.originTab || 'mine');
}

function versionName(id) {
  const v = (window.versions || []).find((x) => Number(x.id) === Number(id));
  return v ? v.version_no : `版本${id}`;
}

function updateChrome() {
  const titleEl = $('ftreeTitleText');
  const badge = $('ftreeModeBadge');
  if (titleEl) titleEl.textContent = `${state.softwareName || '功能图谱'}`;
  if (badge) {
    badge.textContent = isTest() ? `全量测试 · ${versionName(state.versionId)}` : '图谱编辑';
    badge.className = isTest() ? 'ftree-mode-badge ftree-mode-badge--test' : 'ftree-mode-badge';
  }
  const sec = $('tab-feature-tree');
  if (sec) {
    sec.classList.toggle('ftree--test', isTest());
    sec.classList.toggle('ftree--panel', isTest() && state.panelOpen);
  }
  const trash = $('ftreeTrashCount');
  if (trash) { trash.textContent = state.trashCount ? String(state.trashCount) : ''; trash.hidden = !state.trashCount; }
  const toggle = $('ftreePanelToggle');
  if (toggle) toggle.setAttribute('aria-pressed', String(isTest() && state.panelOpen));
  renderKey();
  renderPanel();
}

// 画布左下角图例：说明各种标记的含义
function renderKey() {
  const el = $('ftreeKey');
  if (!el) return;
  const items = isTest()
    ? [
      ['<i class="ftree-k-dot" style="background:#5b8cff"></i>', '已测（颜色 = 测试人）'],
      ['<i class="ftree-k-dot ftree-k-dot--issue"></i>', '有问题'],
      ['<i class="ftree-k-dot" style="background:#16a34a"></i>', '分支全部覆盖'],
      ['<b class="ftree-k-txt">3/8</b>', '已覆盖 / 末端数'],
      ['🐞', '未关闭 Bug'],
      ['<b class="ftree-k-txt ftree-k-txt--who">@</b>', '负责人'],
      ...(state.compareId ? [['<i class="ftree-k-dot ftree-k-dot--ref"></i>', '对比版本已测、本版未测']] : []),
    ]
    : [['📝', '功能备注'], ['🧪', '关联用例'], ['▸', '已折叠']];
  el.innerHTML = items.map(([sym, label]) => `<span class="ftree-k-item">${sym}<span>${label}</span></span>`).join('')
    + '<span class="ftree-k-tip">点击节点打开菜单 · 双击折叠 / 展开 · 拖动平移 · 滚轮缩放</span>';
}

// ── 右侧进度面板（test 模式）──────────────────────────────
function renderPanel() {
  const el = $('ftreePanel');
  if (!el) return;
  if (!isTest() || !state.stats) { el.innerHTML = ''; return; }
  const s = state.stats;
  const pct = s.leaves ? Math.round((s.covered * 100) / s.leaves) : 0;
  const me = currentUserId();
  const mine = [...s.people.values()].find((p) => p.id === me);
  const filterBtns = FILTERS.map(([k, label]) => {
    const n = k === 'untested' ? s.leaves - s.covered : k === 'mine' ? (state.data?._s?.mineLeft || 0) : k === 'issue' ? s.issue : 0;
    return `<button type="button" class="ftree-seg-btn${state.filter === k ? ' is-on' : ''}" data-ft-filter="${k}">${label}${k !== 'all' ? `<em>${n}</em>` : ''}</button>`;
  }).join('');
  const people = [...s.people.values()].sort((a, b) => b.tested - a.tested || b.assigned - a.assigned);
  const peopleHtml = people.length ? people.map((p) => {
    const share = p.assigned ? Math.round((p.assignedCovered * 100) / p.assigned) : 0;
    return `<div class="ftree-person${p.id === me ? ' is-me' : ''}">
      <i class="ftree-person-dot" style="background:${p.color}"></i>
      <span class="ftree-person-name">${escapeHtml(p.name)}</span>
      <span class="ftree-person-num" title="标记过的末端分支">已测 <b>${p.tested}</b>${p.issues ? ` <em class="is-bad">${p.issues} 有问题</em>` : ''}</span>
      ${p.assigned ? `<span class="ftree-person-share" title="负责的末端分支里已被覆盖的比例"><i style="width:${share}%"></i></span><span class="ftree-person-cnt">负责 ${p.assignedCovered}/${p.assigned}</span>` : '<span class="ftree-person-cnt is-muted">未分工</span>'}
    </div>`;
  }).join('') : '<div class="ftree-empty">还没有人标记，点击末端分支「标记我已测」开始</div>';

  const compareSel = state.compareOptions.length
    ? `<select id="ftreeCompareSel" class="ftree-select"><option value="0">不对比</option>${state.compareOptions.map((o) =>
      `<option value="${o.id}"${Number(o.id) === state.compareId ? ' selected' : ''}>${escapeHtml(o.version_no)}（${o.marks} 处标记）</option>`).join('')}</select>`
    : '<div class="ftree-empty">还没有其它版本的全量测试记录</div>';
  let compareInfo = '';
  if (state.compareId) {
    const refPct = s.leaves ? Math.round((s.refCovered * 100) / s.leaves) : 0;
    compareInfo = `<div class="ftree-compare-sum"><span>${escapeHtml(versionName(state.compareId))} 覆盖 <b>${refPct}%</b></span><span>本版 <b>${pct}%</b></span></div>`
      + (s.refRisk.length ? `<div class="ftree-sub-head ftree-sub-head--bad">上一版有问题、本版还没测（${s.refRisk.length}）</div>${nodeList(s.refRisk, 8)}` : '');
  }

  const list = state.filter === 'mine'
    ? s.untested.filter((n) => n._owner && n._owner.user_id === me)
    : s.untested;
  el.innerHTML = `
    <div class="ftree-panel-sec ftree-progress">
      <div class="ftree-progress-head">
        <span class="ftree-progress-pct">${pct}<small>%</small></span>
        <span class="ftree-progress-cap">团队已覆盖 <b>${s.covered}</b> / ${s.leaves} 个功能点</span>
      </div>
      <div class="ftree-bar"><i style="width:${pct}%"></i></div>
      <div class="ftree-progress-chips">
        <span class="ftree-chip${s.issue ? ' is-bad' : ''}">有问题 <b>${s.issue}</b></span>
        <span class="ftree-chip${s.bugs ? ' is-warn' : ''}">未关闭 Bug <b>${s.bugs}</b></span>
        <span class="ftree-chip">未分工 <b>${s.unassigned}</b></span>
        ${mine && mine.assigned ? `<span class="ftree-chip is-me">我负责 <b>${mine.assignedCovered}/${mine.assigned}</b></span>` : ''}
      </div>
    </div>
    <div class="ftree-panel-sec">
      <div class="ftree-seg" role="tablist" aria-label="显示范围">${filterBtns}</div>
    </div>
    <div class="ftree-panel-sec">
      <div class="ftree-sec-title">测试人员</div>
      ${peopleHtml}
    </div>
    <div class="ftree-panel-sec">
      <div class="ftree-sec-title">对比版本</div>
      ${compareSel}
      ${compareInfo}
    </div>
    <div class="ftree-panel-sec ftree-panel-sec--grow">
      <div class="ftree-sec-title">${state.filter === 'mine' ? '我负责、还没测的功能' : '还没测的功能'}<em>${list.length}</em></div>
      ${list.length ? nodeList(list, 60) : '<div class="ftree-empty">都测过了 🎉</div>'}
    </div>`;
}

function nodeList(nodes, max) {
  const rows = nodes.slice(0, max).map((n) => {
    const parent = n._path.includes(' / ') ? n._path.slice(0, n._path.lastIndexOf(' / ')) : '';
    return `<button type="button" class="ftree-node-row" data-ft-locate="${n.id}" title="${escapeHtml(n._path)}">
      <span class="ftree-node-row-name">${escapeHtml(n.name)}</span>
      ${parent ? `<span class="ftree-node-row-path">${escapeHtml(parent)}</span>` : ''}
      ${n._owner ? `<span class="ftree-node-row-who" style="--c:${n._owner.color}">@${escapeHtml(n._owner.display_name)}</span>` : ''}
    </button>`;
  }).join('');
  return `<div class="ftree-node-list">${rows}${nodes.length > max ? `<div class="ftree-empty">还有 ${nodes.length - max} 个…</div>` : ''}</div>`;
}

function setFilter(k) {
  state.filter = FILTERS.some(([x]) => x === k) ? k : 'all';
  renderPanel();
  renderChart({ view: 'keep' });
}

function togglePanel() {
  state.panelOpen = !state.panelOpen;
  try { localStorage.setItem('ftreePanelOpen', state.panelOpen ? '1' : '0'); } catch (e) { /* 忽略 */ }
  updateChrome();
  setTimeout(resize, 260);
}

async function setCompare(id) {
  state.compareId = Number(id) || 0;
  await reload({ force: true });
}

// ── 折叠（子树不渲染）────────────────────────────────────
function collapsedStorageKey() { return `ftreeCollapsed:${state.softwareId}`; }
function loadCollapsed() {
  try {
    const arr = JSON.parse(localStorage.getItem(collapsedStorageKey()) || '[]');
    state.collapsed = new Set(Array.isArray(arr) ? arr.map(Number) : []);
  } catch (e) { state.collapsed = new Set(); }
  try { state.panelOpen = localStorage.getItem('ftreePanelOpen') !== '0'; } catch (e) { state.panelOpen = true; }
}
function persistCollapsed() {
  try { localStorage.setItem(collapsedStorageKey(), JSON.stringify([...state.collapsed])); } catch (e) { /* 忽略 */ }
}
function descendantCount(n) {
  let c = 0;
  (n.children || []).forEach((ch) => { c += 1 + descendantCount(ch); });
  return c;
}
function isCollapsed(n) {
  return !!(n && (n.children || []).length && state.collapsed.has(n.id));
}
// 过滤（test 模式）：只保留含「未测 / 我负责且未测 / 有问题」末端分支的分支
function passFilter(n) {
  if (!isTest() || state.filter === 'all' || !n._s) return true;
  if (state.filter === 'untested') return n._s.leaves > n._s.covered;
  if (state.filter === 'mine') return n._s.mineLeft > 0;
  if (state.filter === 'issue') return n._s.issue > 0 || n._s.bugs > 0;
  return true;
}
function visibleChildren(n) {
  if (isCollapsed(n)) return [];
  return (n.children || []).filter(passFilter);
}
function countRendered(n) {
  if (!n) return 0;
  return 1 + visibleChildren(n).reduce((s, c) => s + countRendered(c), 0);
}
function toggleCollapse(node) {
  if (state.collapsed.has(node.id)) state.collapsed.delete(node.id);
  else state.collapsed.add(node.id);
  persistCollapsed();
  renderChart({ view: 'keep' });
}
function collapseAll() {
  // 只保留 根 + 一级 + 二级：把深度 ≥2 且有子分支的节点全部折叠
  state.collapsed = new Set();
  const walk = (n, depth) => {
    (n.children || []).forEach((c) => walk(c, depth + 1));
    if (depth >= 2 && (n.children || []).length) state.collapsed.add(n.id);
  };
  if (state.data) walk(state.data, 0);
  persistCollapsed();
  renderChart({ view: 'keep' });
}
function expandAll() {
  state.collapsed = new Set();
  persistCollapsed();
  renderChart({ view: 'keep' });
}

// ── 节点外观 ─────────────────────────────────────────────
function toEchartNode(n) {
  const isRoot = !!n.is_root;
  let color = isRoot ? C.root : C.node;
  let borderColor = isRoot ? '#fff' : C.nodeBorder;
  let borderWidth = isRoot ? 3 : 1.5;
  let borderType = 'solid';
  let shadowBlur = isRoot ? 24 : 0;
  let shadowColor = 'rgba(109,108,245,0.55)';
  const s = n._s;
  if (isTest() && s && !isRoot) {
    const manual = (n.marks || []).filter((m) => !m.is_auto);
    if (isLeaf(n) && manual.length) {
      // 已测末端：节点本体换成第一位测试人的颜色（白描边 + 同色辉光）
      color = manual[0].color; borderColor = '#ffffff'; borderWidth = 3; shadowBlur = 12; shadowColor = color;
    } else if (!isLeaf(n) && s.leaves && s.covered === s.leaves) {
      color = C.covered; borderColor = '#ffffff'; borderWidth = 3; shadowBlur = 10; shadowColor = 'rgba(22,163,74,0.5)';
    } else if (state.compareId && s.refCovered && s.covered < s.leaves && isLeaf(n)) {
      borderColor = C.ref; borderType = 'dashed'; borderWidth = 2.5;   // 对比版本测过、本版未测
    }
    if (s.issue || s.bugs) { borderColor = C.issue; borderWidth = 3; borderType = 'solid'; }
  } else if (!isTest() && (n.marks || []).length) {
    color = n.marks[0].color; borderColor = '#fff'; borderWidth = 3;
  }
  if (n.id === state.highlightId) {
    borderColor = C.focus; borderWidth = 4; shadowBlur = 22; shadowColor = 'rgba(245,158,11,0.75)';
  }
  // 精简模式：canvas 阴影按节点数放大重绘成本，是大图最贵的一项，全部去掉
  if (state.perf && n.id !== state.highlightId) shadowBlur = 0;
  return {
    name: n.name,
    value: n.id,
    _meta: n,
    itemStyle: { color, borderColor, borderWidth, borderType, shadowBlur, shadowColor },
    children: visibleChildren(n).map(toEchartNode),
  };
}

function buildRich() {
  const chip = (color, bg) => ({ fontSize: 11, color, fontWeight: 700, padding: [1, 5], backgroundColor: bg, borderRadius: 6 });
  const rich = {
    nm: { fontSize: 13, color: '#1c1917', fontWeight: 600, padding: [3, 7], backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 8, borderColor: 'rgba(28,25,23,0.10)', borderWidth: 1 },
    hl: { fontSize: 13, color: '#1c1917', fontWeight: 700, padding: [3, 7], backgroundColor: '#fef3c7', borderRadius: 8, borderColor: '#f59e0b', borderWidth: 1.5 },
    note: { fontSize: 13, padding: [0, 2] },
    case: chip('#0e7490', 'rgba(207,250,254,0.95)'),
    col: chip('#7c7cf2', 'rgba(232,232,253,0.95)'),
    prog: chip('#57534e', 'rgba(245,245,244,0.95)'),
    done: chip('#15803d', 'rgba(220,252,231,0.95)'),
    bad: chip('#b91c1c', 'rgba(254,226,226,0.95)'),
    who: chip('#4338ca', 'rgba(224,231,255,0.95)'),
    ref: chip('#78716c', 'rgba(245,245,244,0.95)'),
    more: { fontSize: 11, color: '#a8a29e', padding: [0, 2] },
  };
  MARK_PALETTE.forEach((c, i) => { rich['c' + i] = { color: c, fontSize: 17, padding: [0, 1] }; });
  return rich;
}

function labelFormatter(params) {
  const m = params.data && params.data._meta;
  if (!m) return '';
  let s = `{${m.id === state.highlightId ? 'hl' : 'nm'}|${sanitizeLabel(m.name)}}`;
  const badges = [];
  if (m.has_note) badges.push('{note|📝}');
  if ((m.cases || []).length) badges.push(`{case|🧪${m.cases.length}}`);
  if (isCollapsed(m)) badges.push(`{col|▸${descendantCount(m)}}`);
  if (isTest() && m._s && !m.is_root) {
    const st = m._s;
    if (!isLeaf(m) && st.leaves) badges.push(st.covered === st.leaves ? `{done|✓${st.leaves}}` : `{prog|${st.covered}/${st.leaves}}`);
    if (st.bugs) badges.push(`{bad|🐞${st.bugs}}`);
    else if (isLeaf(m) && st.issue) badges.push('{bad|⚠ 有问题}');
    if (m.assignee) badges.push(`{who|@${sanitizeLabel(m.assignee.display_name)}}`);
    if (state.compareId && isLeaf(m) && st.refCovered && !st.covered) badges.push('{ref|上版已测}');
  }
  const marks = (m.marks || []).filter((mk) => !isTest() || isLeaf(m) || !mk.is_auto);
  if (isLeaf(m) || !isTest()) {
    marks.slice(0, 8).forEach((mk) => {
      const idx = MARK_PALETTE.indexOf(mk.color);
      badges.push(`{c${idx >= 0 ? idx : 0}|●}`);
    });
    if (marks.length > 8) badges.push(`{more|+${marks.length - 8}}`);
  }
  if (badges.length) s += '\n' + badges.join('');
  return s;
}

function tooltipFormatter(params) {
  const m = params.data && params.data._meta;
  if (!m) return '';
  let h = `<div class="ftree-tip-name">${escapeHtml(m.name)}</div>`;
  if (m._path && m._path !== m.name) h += `<div class="ftree-tip-path">${escapeHtml(m._path)}</div>`;
  if (isTest() && m._s && !isLeaf(m) && m._s.leaves) {
    h += `<div class="ftree-tip-prog">团队已覆盖 <b>${m._s.covered}</b> / ${m._s.leaves} 个功能点${m._s.issue ? `，<span class="is-bad">${m._s.issue} 个有问题</span>` : ''}</div>`;
  }
  if (isTest() && m._owner) {
    h += `<div class="ftree-tip-owner"><span class="ftree-tip-dot" style="background:${m._owner.color}"></span>负责人 <b>${escapeHtml(m._owner.display_name)}</b>${m.assignee ? '' : '（沿用上级）'}</div>`;
  }
  if (m.has_note && m.note_html) h += `<div class="ftree-tip-note">${m.note_html}</div>`;
  if (isCollapsed(m)) h += `<div class="ftree-tip-collapsed">▸ 已折叠 ${descendantCount(m)} 个子分支（双击展开）</div>`;
  const cases = m.cases || [];
  if (cases.length) {
    h += `<div class="ftree-tip-cases"><div class="ftree-tip-cases-head">🧪 关联用例（${cases.length}）</div>`;
    cases.forEach((c) => {
      h += `<div class="ftree-tip-case${c.deleted ? ' ftree-tip-case--deleted' : ''}">`
        + `<span class="ftree-tip-case-id">${escapeHtml(c.case_id || '')}</span>`
        + `<span class="ftree-tip-case-title" title="${escapeHtml(c.title || '')}">${escapeHtml(c.title || '')}</span>`
        + `<span class="ftree-tip-case-acts">`
        + `<button onclick="window.OmniQAFeatureTreeTab.caseAction(${m.id},${c.case_numeric_id},'preview')" title="预览用例详情">预览</button>`
        + (c.url ? `<button onclick="window.OmniQAFeatureTreeTab.caseAction(${m.id},${c.case_numeric_id},'jump')" title="在禅道中打开">跳转</button>` : '')
        + `<button class="ftree-tip-case-del" onclick="window.OmniQAFeatureTreeTab.caseAction(${m.id},${c.case_numeric_id},'unlink')" title="解除关联">删除</button>`
        + `</span></div>`;
    });
    h += `</div>`;
  }
  const bugs = m.bugs || [];
  if (bugs.length) {
    h += `<div class="ftree-tip-cases"><div class="ftree-tip-cases-head ftree-tip-cases-head--bug">🐞 关联 Bug（${bugs.length}）</div>`;
    bugs.forEach((b) => {
      h += `<div class="ftree-tip-case${b.closed ? ' ftree-tip-case--deleted' : ''}">`
        + `<span class="ftree-tip-case-id">b#${b.zentao_bug_id}</span>`
        + `<span class="ftree-tip-case-title">${escapeHtml(b.title || '（平台尚未同步标题）')}</span>`
        + `<span class="ftree-tip-case-acts"><button onclick="window.OmniQAPreview && window.OmniQAPreview.openBug(${b.zentao_bug_id})">预览</button></span></div>`;
    });
    h += `</div>`;
  }
  (m.marks || []).forEach((mk) => {
    if (isTest() && !isLeaf(m) && mk.is_auto) return;   // 上级分支看团队覆盖，不再逐人列自动汇总
    h += `<div class="ftree-tip-mark"><span class="ftree-tip-dot" style="background:${mk.color}"></span>`
      + `<b>${escapeHtml(mk.display_name)}</b> ${mk.result === 'issue' ? '<span class="is-bad">有问题</span>' : '已测'}`
      + (mk.is_auto ? `<span class="ftree-tip-auto">（自动：子分支均已标记）</span>` : '')
      + (mk.updated_at ? `<span class="ftree-tip-time">${fmtTime(mk.updated_at)}</span>` : '')
      + (mk.comment_html ? `<div class="ftree-tip-markbody">${mk.comment_html}</div>` : '')
      + `</div>`;
  });
  if (state.compareId && (m.ref_marks || []).length && isLeaf(m)) {
    h += `<div class="ftree-tip-ref">${escapeHtml(versionName(state.compareId))}：`
      + m.ref_marks.filter((r) => !r.is_auto).map((r) => `${escapeHtml(r.display_name)}${r.result === 'issue' ? '（有问题）' : ''}`).join('、')
      + ' 测过</div>';
  }
  return h;
}

function buildOption(seriesData, viewState) {
  return {
    backgroundColor: 'transparent',
    // className：操作菜单打开期间用 CSS 把悬停提示压掉（见 weave.css body.ftree-menu-open）
    tooltip: { trigger: 'item', enterable: true, appendToBody: true, confine: true, className: 'ftree-echarts-tip',
      extraCssText: 'max-width:360px;white-space:normal;', borderColor: 'rgba(28,25,23,0.12)',
      formatter: tooltipFormatter },
    series: [{
      type: 'tree',
      data: seriesData,
      layout: 'radial',
      roam: true,
      // 漫游状态随 option 重建带回：ECharts 的 pan/zoom 通过 treeRoam action 写在
      // series option 的 center/zoom 上，notMerge 重建会丢，这里显式塞回
      center: (viewState && viewState.center) || null,
      zoom: (viewState && viewState.zoom) || 1,
      initialTreeDepth: -1,
      expandAndCollapse: false,
      symbol: 'circle',
      symbolSize: (v, p) => {
        const m = p.data._meta;
        if (m && m.is_root) return 22;
        return m && m.id === state.highlightId ? 18 : 12;
      },
      edgeShape: 'curve',
      lineStyle: { color: 'rgba(139,138,247,0.45)', width: 1.4, curveness: 0.5 },
      label: { formatter: labelFormatter, rich: buildRich() },
      // 精简模式：focus:'descendant' 会在每次 hover 时给全图其余节点加淡出效果，
      // 上千节点等于每次 hover 全量重绘，是 hover 卡顿的主因，故关闭。
      emphasis: state.perf
        ? { focus: 'none', itemStyle: { borderWidth: 3 } }
        : { focus: 'descendant', itemStyle: { shadowBlur: 18, shadowColor: 'rgba(109,108,245,0.6)' } },
      animation: !state.perf,
      animationDuration: state.perf ? 0 : 500,
      animationDurationUpdate: state.perf ? 0 : 450,
      animationEasing: 'cubicOut',
    }],
  };
}

// view: 'keep'（数据更新，merge 保留缩放/平移）| 'restore'（首次/刷新，恢复上次视角）
//       | 'reset'（居中按钮，回全图）
function renderChart({ view = 'restore' } = {}) {
  const dom = $('ftreeCanvas');
  if (!dom || !window.echarts) return;
  let firstInit = false;
  if (!state.chart || (state.chart.isDisposed && state.chart.isDisposed())) {
    // useDirtyRect：hover/tooltip 等局部变化只重绘脏矩形，大图收益显著
    state.chart = window.echarts.getInstanceByDom(dom) || window.echarts.init(dom, null, { useDirtyRect: true });
    state.chart.on('click', onNodeClick);
    state.chart.on('dblclick', onNodeDoubleClick);
    // 每帧绘制后：补丁平移判定 + 让操作菜单跟着节点走（平移/缩放/展开动画都会触发）
    state.chart.on('rendered', onChartRendered);
    window.addEventListener('resize', resize);
    bindRoamPersist();
    firstInit = true;
  }
  const prevPerf = state.perf;
  state.perf = countRendered(state.data) > PERF_NODE_LIMIT;
  // 渲染结构签名：折叠 / 过滤裁剪后实际参与渲染的节点 id 集。结构变化（折叠/展开/增删分支/切过滤）
  // 时 ECharts tree 的 diff 更新会在移除节点时访问已销毁父图元的 __edge 而崩
  // （notMerge 也复用旧 view 走同一 diff），必须先 chart.clear() 销毁旧 view 再全量重建。
  const structSig = (function ids(n) {
    if (!n) return '';
    return n.id + '(' + visibleChildren(n).map(ids).join(',') + ')';
  })(state.data);
  const structChanged = structSig !== state.lastStructSig;
  state.lastStructSig = structSig;
  const keep = (!firstInit && view === 'keep') ? captureView() : null; // clear() 前先存视角
  if (!firstInit && structChanged) {
    try { state.chart.clear(); } catch (e) { /* 忽略 */ }
  }
  // 结构变化 / 精简模式切换（series 级 emphasis/animation 配置，merge 不生效）：
  // 整体重建，并保留当前缩放/平移
  if (!firstInit && view === 'keep' && (structChanged || prevPerf !== state.perf)) {
    state.chart.setOption(buildOption([toEchartNode(state.data)], keep), { notMerge: true });
    state.rendered = true;
    resize();
    return;
  }
  const seriesData = [toEchartNode(state.data)];
  if (view === 'keep' && state.rendered && !firstInit) {
    // 结构未变的纯内容更新（改名/备注/标记/用例徽标）：merge 更新数据，不动坐标系
    state.chart.setOption({ series: [{ data: seriesData }] });
  } else {
    if (view === 'reset') clearPersistedView();
    const saved = view === 'restore' ? loadPersistedView() : null;
    state.chart.setOption(buildOption(seriesData, saved), { notMerge: true });
  }
  state.rendered = true;
  resize();
}

function resize() {
  if (state.chart && !(state.chart.isDisposed && state.chart.isDisposed())) state.chart.resize();
  positionMenu();
}

// ECharts 树图只在「整棵树的包围框」内按下才允许平移/缩放（TreeView._updateController 的
// pointerChecker），从画布边缘或两簇分支间的大片空白拖动会没反应。每次渲染都会重设该判定，
// 所以在 rendered 里换成"画布任意位置都可以"。
const roamAnywhere = () => true;
function patchRoamAnywhere() {
  try {
    const series = state.chart.getModel().getSeriesByIndex(0);
    const view = series && state.chart.getViewOfSeriesModel && state.chart.getViewOfSeriesModel(series);
    const ctrl = view && view._controller;
    if (ctrl && ctrl.pointerChecker !== roamAnywhere) ctrl.setPointerChecker(roamAnywhere);
  } catch (e) { /* 内部结构变化时退回 ECharts 默认行为 */ }
}
function onChartRendered() {
  patchRoamAnywhere();
  if (menuAnchor.nodeId) positionMenu();
}
function fit() { renderChart({ view: 'reset' }); }

// ── 视角（缩放/平移）持久化：让操作/刷新后停留在原位 ────────
function viewStorageKey() {
  return `ftreeView:${state.softwareId}:${state.mode}:${state.versionId || 0}`;
}
// 视角 = tree 系列的 center/zoom。ECharts 的 pan/zoom 会派发 treeRoam action，
// 把结果写回 series option（setCenter/setZoom），所以用公开的 getOption() 就能拿到
// 当前视角，重建时塞回 buildOption 即可恢复。
function captureView() {
  try {
    const opt = state.chart && state.chart.getOption();
    const s = opt && opt.series && opt.series[0];
    if (!s || (!s.center && (s.zoom == null || s.zoom === 1))) return null; // 从未漫游过
    return { center: s.center || null, zoom: s.zoom || 1 };
  } catch (e) { return null; }
}
function persistView() {
  const t = captureView();
  if (!t) return;
  try { localStorage.setItem(viewStorageKey(), JSON.stringify(t)); } catch (e) { /* 忽略 */ }
}
function clearPersistedView() {
  try { localStorage.removeItem(viewStorageKey()); } catch (e) { /* 忽略 */ }
}
function loadPersistedView() {
  try {
    const t = JSON.parse(localStorage.getItem(viewStorageKey()) || 'null');
    return (t && (t.center || t.zoom)) ? t : null;
  } catch (e) { return null; }
}
let _roamPersistBound = false;
function bindRoamPersist() {
  if (_roamPersistBound || !state.chart) return;
  _roamPersistBound = true;
  let timer = null;
  const save = () => { clearTimeout(timer); timer = setTimeout(persistView, 300); };
  try {
    const zr = state.chart.getZr();
    zr.on('mouseup', save);
    zr.on('mousewheel', save);
    // 点空白处取消搜索高亮
    zr.on('click', (e) => { if (!e.target && state.highlightId) { state.highlightId = 0; renderChart({ view: 'keep' }); } });
  } catch (e) { /* 忽略 */ }
}

// 内容指纹：用于跳过"无变化"的重绘，避免自己刚改完被自己的广播再重绘一次。
function treeSignature(node) {
  const parts = [];
  const walk = (n) => {
    if (!n) return;
    parts.push(`${n.id}:${n.name}:${n.note_updated_at || ''}:${(n.marks || []).map((m) => `${m.user_id}@${m.updated_at || ''}${m.result || ''}`).join(',')}`
      + `:${(n.cases || []).map((c) => c.case_numeric_id).join(',')}:${(n.bugs || []).map((b) => b.zentao_bug_id + b.status).join(',')}`
      + `:${n.assignee ? n.assignee.user_id : ''}:${(n.ref_marks || []).length}`);
    (n.children || []).forEach(walk);
  };
  walk(node);
  return parts.join('|') + `#${state.trashCount}#${state.compareId}`;
}

async function reload({ force = false } = {}) {
  try {
    await fetchTree();
    const sig = treeSignature(state.data);
    if (!force && sig === state.lastSig) return; // 内容无变化，不重绘
    state.lastSig = sig;
    updateChrome();
    renderChart({ view: 'keep' }); // 数据更新保留当前缩放/平移
  } catch (err) { window.showMessage && window.showMessage(err.message || '刷新失败', 'error'); }
}

// ── 搜索定位 ─────────────────────────────────────────────
let searchSel = 0;
function bindSearch() {
  const input = $('ftreeSearch');
  if (!input || input._bound) return;
  input._bound = true;
  input.addEventListener('input', () => { searchSel = 0; renderSearch(); });
  input.addEventListener('focus', () => { if (input.value.trim()) renderSearch(); });
  input.addEventListener('keydown', (e) => {
    const rows = [...document.querySelectorAll('#ftreeSearchPop [data-ft-locate]')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      searchSel = (searchSel + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      rows.forEach((r, i) => r.classList.toggle('is-active', i === searchSel));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = rows[searchSel] || rows[0];
      if (r) { locate(Number(r.dataset.ftLocate)); hideSearch(); input.blur(); }
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      hideSearch(); input.blur();
    }
  });
}
function renderSearch() {
  const input = $('ftreeSearch');
  const pop = $('ftreeSearchPop');
  if (!input || !pop) return;
  const q = input.value.trim().toLowerCase();
  if (!q) { hideSearch(); return; }
  const hits = [...state.flat.values()].filter((n) => !n.is_root && n.name.toLowerCase().includes(q));
  hits.sort((a, b) => (a.name.toLowerCase().indexOf(q) - b.name.toLowerCase().indexOf(q)) || a._path.length - b._path.length);
  pop.innerHTML = hits.length
    ? hits.slice(0, 12).map((n, i) => {
      const parent = n._path.includes(' / ') ? n._path.slice(0, n._path.lastIndexOf(' / ')) : '一级分支';
      const st = isTest() && n._s ? (isLeaf(n) ? (n._s.covered ? (n._s.issue ? '<em class="is-bad">有问题</em>' : '<em class="is-ok">已测</em>') : '<em>未测</em>') : `<em>${n._s.covered}/${n._s.leaves}</em>`) : '';
      return `<button type="button" class="ftree-search-row${i === searchSel ? ' is-active' : ''}" data-ft-locate="${n.id}">
        <span class="ftree-search-name">${highlightText(n.name, q)}</span>${st}
        <span class="ftree-search-path">${escapeHtml(parent)}</span></button>`;
    }).join('') + (hits.length > 12 ? `<div class="ftree-search-more">共 ${hits.length} 个匹配，再输入几个字缩小范围</div>` : '')
    : '<div class="ftree-search-more">没有匹配的分支</div>';
  pop.hidden = false;
}
function highlightText(name, q) {
  const i = name.toLowerCase().indexOf(q);
  if (i < 0) return escapeHtml(name);
  return `${escapeHtml(name.slice(0, i))}<mark>${escapeHtml(name.slice(i, i + q.length))}</mark>${escapeHtml(name.slice(i + q.length))}`;
}
function hideSearch() { const pop = $('ftreeSearchPop'); if (pop) pop.hidden = true; }

// 定位：展开祖先、必要时切回「全部」、高亮并把视角移到该节点
function locate(id) {
  const n = state.flat.get(Number(id));
  if (!n) { window.showMessage && window.showMessage('该分支已不在图谱中（可能在回收站）', 'error'); return; }
  let changed = false;
  let p = state.flat.get(n.parent_id);
  while (p) { if (state.collapsed.delete(p.id)) changed = true; p = state.flat.get(p.parent_id); }
  if (changed) persistCollapsed();
  if (isTest() && state.filter !== 'all') {
    let cur = n; let ok = true;
    while (cur && !cur.is_root) { if (!passFilter(cur)) { ok = false; break; } cur = state.flat.get(cur.parent_id); }
    if (!ok) { state.filter = 'all'; renderPanel(); }
  }
  state.highlightId = n.id;
  renderChart({ view: 'keep' });
  setTimeout(() => focusNode(n.id), state.perf ? 30 : 520);
}
function focusNode(id) {
  try {
    const series = state.chart.getModel().getSeriesByIndex(0);
    const data = series.getData();
    let idx = -1;
    for (let i = 0; i < data.count(); i++) {
      const raw = data.getRawDataItem(i);
      if (raw && Number(raw.value) === Number(id)) { idx = i; break; }
    }
    if (idx < 0) return;
    const layout = data.getItemLayout(idx);
    if (layout) {
      const zoom = Math.max(Number(series.get('zoom')) || 1, 1.4);
      state.chart.setOption({ series: [{ center: [layout.x, layout.y], zoom }] });
      persistView();
    }
    setTimeout(() => state.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: idx }), 60);
  } catch (e) { /* 定位失败不影响高亮 */ }
}

// ── 节点点击 → 操作浮层 ───────────────────────────────────
// 单击立即开菜单（菜单错开点击点摆放，不会挡住双击的第二下）；双击的第二下先被
// 「点菜单外即收起」关掉、再被 onNodeClick 的同节点判定吞掉，最后由这里折叠/展开。
function onNodeDoubleClick(params) {
  hideMenu();
  const node = params.data && params.data._meta;
  if (!node || state.copyMode || !(node.children || []).length) return;
  const wasCollapsed = isCollapsed(node);
  // 重置全部后代为折叠，确保再次展开只露出直接子节点。
  const fold = (x) => {
    if (!(x.children || []).length) return;
    state.collapsed.add(x.id);
    x.children.forEach(fold);
  };
  fold(node);
  if (wasCollapsed) state.collapsed.delete(node.id);
  persistCollapsed();
  renderChart({ view: 'keep' });
}

function onNodeClick(params) {
  const m = params.data && params.data._meta;
  if (!m) return;
  // 复制选择态：点击节点 = 选定目标，而非打开操作菜单
  if (state.copyMode) { chooseCopyTarget(m); return; }
  const ev = params.event && params.event.event;
  const x = ev ? ev.clientX : window.innerWidth / 2;
  const y = ev ? ev.clientY : window.innerHeight / 2;
  // 正是这一下刚把同一节点的菜单收起（再点一次 = 收起 / 双击的第二下）：不再重开
  const cb = menuClosedBy;
  if (cb.nodeId === m.id && performance.now() - cb.t < 400 && Math.hypot(x - cb.x, y - cb.y) <= 5) return;
  openMenu(m, x, y);
}

// ── 复制节点（子树深拷贝到另一节点下，仅节点+备注，不含测试状态）─────
function startCopy(node) {
  state.copyMode = { sourceId: node.id, sourceName: node.name };
  const banner = $('ftreeCopyBanner');
  if (banner) {
    banner.querySelector('.ftree-copy-banner-text').innerHTML = `正在复制「<b>${escapeHtml(node.name)}</b>」：点击目标节点，复制到它下面`;
    banner.classList.remove('hidden');
  }
  const sec = $('tab-feature-tree');
  if (sec) sec.classList.add('ftree-copying');
}

function cancelCopy() {
  state.copyMode = null;
  const banner = $('ftreeCopyBanner');
  if (banner) banner.classList.add('hidden');
  const sec = $('tab-feature-tree');
  if (sec) sec.classList.remove('ftree-copying');
}

function isDescendant(ancestorId, nodeId) {
  let cur = state.flat.get(nodeId);
  while (cur && cur.parent_id) {
    if (cur.parent_id === ancestorId) return true;
    cur = state.flat.get(cur.parent_id);
  }
  return false;
}

async function chooseCopyTarget(target) {
  const { sourceId, sourceName } = state.copyMode;
  if (target.id === sourceId) { window.showMessage && window.showMessage('不能复制到自身，请选择其他节点', 'error'); return; }
  if (isDescendant(sourceId, target.id)) { window.showMessage && window.showMessage('不能复制到它自己的子分支下', 'error'); return; }
  const ok = await confirmDialog({
    icon: 'i-copy', title: '复制分支',
    sub: `「${sourceName}」→「${target.name}」`,
    message: '复制该分支的结构、名称和功能备注到目标节点下，测试标记不会复制（新分支为未测）。',
    okText: '复制',
  });
  if (!ok) return;
  await doCopy(sourceId, target.id);
}

async function doCopy(sourceId, targetId) {
  try {
    await api(`/feature-tree/nodes/${sourceId}/copy`, { method: 'POST', body: { target_id: targetId } });
    cancelCopy();
    state.collapsed.delete(targetId);
    persistCollapsed();
    await reload({ force: true });
    window.showMessage && window.showMessage('已复制分支');
  } catch (err) { window.showMessage && window.showMessage(err.message || '复制失败', 'error'); }
}

// 悬停提示框挂在 body 上、层级很高：开菜单 / 弹窗前先收起，免得盖在上面
function hideTip() {
  try { state.chart && state.chart.dispatchAction({ type: 'hideTip' }); } catch (e) { /* 忽略 */ }
}

function openMenu(node, x, y) {
  const menu = $('ftreeMenu');
  if (!menu) return;
  hideTip();
  const groups = [];
  const g = (title) => { const items = []; groups.push({ title, items }); return items; };

  if (isTest()) {
    const t = g('全量测试');
    const mine = (node.marks || []).find((mk) => Number(mk.user_id) === Number(currentUserId()) && !mk.is_auto);
    if (isLeaf(node)) {
      t.push({ icon: mine ? '✏️' : '✅', label: mine ? '编辑我的测试结果' : '标记我已测', act: () => openEditor(node, 'mark') });
      if (mine) t.push({ icon: '↩️', label: '取消我的标记', act: () => removeMark(node) });
      t.push({ icon: '🐞', label: (node.bugs || []).length ? `关联的 Bug（${node.bugs.length}）` : '提 Bug / 关联 Bug', act: () => openEditor(node, 'mark', { bugsOnly: !mine }) });
    } else if (node._s && node._s.leaves) {
      t.push({ icon: '🧩', label: `团队已覆盖 ${node._s.covered}/${node._s.leaves}（末端全部标记后自动汇总）`, disabled: true, act: () => {} });
    }
    const owner = node._owner;
    const direct = node.assignee;
    const me = currentUserId();
    if (state.isAdmin) {
      t.push({ icon: '👤', label: direct ? `改派负责人（当前 ${direct.display_name}）` : (owner ? `指派负责人（沿用 ${owner.display_name}）` : '指派负责人'), act: () => assignNode(node) });
      if (direct) t.push({ icon: '🚫', label: '清除该分支的负责人', act: () => setAssignee(node, null) });
    } else if (direct && direct.user_id === me) {
      t.push({ icon: '🚫', label: '取消我的负责', act: () => setAssignee(node, null) });
    } else if (!direct) {
      t.push({ icon: '🙋', label: owner && owner.user_id === me ? '由我负责（已沿用上级）' : '我来负责这个分支', disabled: !!(owner && owner.user_id === me), act: () => setAssignee(node, me) });
    } else {
      t.push({ icon: '👤', label: `负责人：${direct.display_name}`, disabled: true, act: () => {} });
    }
  }

  const s = g('图谱结构');
  s.push({ icon: '➕', label: '添加子分支', act: () => addBranch(node) });
  if (!node.is_root) s.push({ icon: '✏️', label: '重命名', act: () => renameNode(node) });
  if (!node.is_root) s.push({ icon: '📋', label: '复制到…', act: () => startCopy(node) });
  s.push({ icon: '📝', label: node.has_note ? '编辑备注' : '添加备注', act: () => openEditor(node, 'note') });
  const caseCount = (node.cases || []).length;
  s.push({ icon: '🧪', label: caseCount ? `关联用例（已关联 ${caseCount}）` : '关联用例', act: () => openCaseModal(node) });
  if ((node.children || []).length) {
    const collapsed = state.collapsed.has(node.id);
    s.push({ icon: collapsed ? '▸' : '▾', label: collapsed ? `展开子分支（${descendantCount(node)}）` : '折叠子分支', act: () => toggleCollapse(node) });
  }
  if (!node.is_root) g('').push({ icon: '🗑️', label: '删除到回收站', danger: true, act: () => deleteNode(node) });

  const flat = [];
  menu.innerHTML = `<div class="ftree-menu-title" title="${escapeHtml(node._path || node.name)}">${escapeHtml(node.name)}${node._path && node._path !== node.name ? `<small>${escapeHtml(node._path)}</small>` : ''}</div>`
    + groups.filter((grp) => grp.items.length).map((grp) => `<div class="ftree-menu-group">${grp.title ? `<div class="ftree-menu-group-title">${grp.title}</div>` : ''}`
      + grp.items.map((it) => {
        const i = flat.push(it) - 1;
        return `<button class="ftree-menu-item${it.danger ? ' danger' : ''}${it.disabled ? ' ftree-menu-item--hint' : ''}" data-i="${i}"${it.disabled ? ' disabled' : ''}><span class="ftree-menu-icon">${it.icon}</span><span class="ftree-menu-label">${escapeHtml(it.label)}</span></button>`;
      }).join('') + '</div>').join('');
  menu.querySelectorAll('.ftree-menu-item:not([disabled])').forEach((btn) => {
    btn.onclick = () => { hideMenu(); flat[Number(btn.dataset.i)].act(); };
  });
  // 锚定到节点：记下点击点相对节点的偏移，之后平移/缩放时按节点的新位置重新摆放
  menu.classList.remove('hidden', 'is-offscreen');
  document.body.classList.add('ftree-menu-open');
  menuAnchor.nodeId = node.id;
  menuAnchor.idx = -1;
  const p = nodeClientPos(node.id);
  menuAnchor.dx = p && p !== 'pending' ? x - p.x : 0;
  menuAnchor.dy = p && p !== 'pending' ? y - p.y : 0;
  menuAnchor.fallback = { x, y };
  menuAnchor.side = null;   // 首次摆放时按空间决定朝向（见 positionMenu）
  positionMenu();
}

// ── 操作菜单的锚定与跟随 ─────────────────────────────────
const menuAnchor = { nodeId: 0, dx: 0, dy: 0, idx: -1, data: null, fallback: null, side: null };
const menuClosedBy = { nodeId: 0, t: 0, x: 0, y: 0 };   // 最近一次「点菜单外收起」：节点 + 点击位置

// 节点当前在视口中的坐标；节点已不在图上（被折叠/删除）返回 null，图元尚未建好返回 'pending'
function nodeClientPos(nodeId) {
  const dom = $('ftreeCanvas');
  if (!state.chart || !dom) return 'pending';
  try {
    const data = state.chart.getModel().getSeriesByIndex(0).getData();
    let idx = menuAnchor.data === data ? menuAnchor.idx : -1;
    const cached = idx >= 0 ? data.getRawDataItem(idx) : null;
    if (!cached || Number(cached.value) !== Number(nodeId)) {
      idx = -1;
      for (let i = 0; i < data.count(); i++) {
        const raw = data.getRawDataItem(i);
        if (raw && Number(raw.value) === Number(nodeId)) { idx = i; break; }
      }
      menuAnchor.data = data;
      menuAnchor.idx = idx;
    }
    if (idx < 0) return null;
    const el = data.getItemGraphicEl(idx);
    if (!el) return 'pending';
    const t = el.getComputedTransform();
    const r = dom.getBoundingClientRect();
    return { x: r.left + (t ? t[4] : el.x), y: r.top + (t ? t[5] : el.y), rect: r };
  } catch (e) { return 'pending'; }
}

function positionMenu() {
  const menu = $('ftreeMenu');
  if (!menu || menu.classList.contains('hidden') || !menuAnchor.nodeId) return;
  const p = nodeClientPos(menuAnchor.nodeId);
  if (p === null) { hideMenu(); return; }   // 节点被折叠 / 删除：菜单随之收起
  let ax, ay;
  if (p === 'pending') {
    if (!menuAnchor.fallback) return;
    ax = menuAnchor.fallback.x; ay = menuAnchor.fallback.y;
  } else {
    ax = p.x + menuAnchor.dx; ay = p.y + menuAnchor.dy;
    // 节点被拖出画布：菜单先隐身，拖回来再出现
    const r = p.rect;
    menu.classList.toggle('is-offscreen', p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom);
  }
  // offsetWidth 不受弹出动画 scale 影响；错开点击点摆放，避免挡住双击的第二下。
  // 朝向带"粘性"：当前一侧放不下、另一侧放得下才换边，跟随拖动时不会左右来回跳
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const fit = {
    right: ax + 14 + w <= window.innerWidth - 8, left: ax - 14 - w >= 8,
    down: ay + 10 + h <= window.innerHeight - 8, up: ay - 10 - h >= 8,
  };
  const side = menuAnchor.side || (menuAnchor.side = { left: !fit.right, up: !fit.down });
  if (side.left ? (!fit.left && fit.right) : (!fit.right && fit.left)) side.left = !side.left;
  if (side.up ? (!fit.up && fit.down) : (!fit.down && fit.up)) side.up = !side.up;
  const left = menuAnchor.side.left ? ax - 14 - w : ax + 14;
  const top = menuAnchor.side.up ? ay - 10 - h : ay + 10;
  const clamp = (v, max) => Math.round(Math.max(8, Math.min(v, max)));
  menu.style.left = clamp(left, window.innerWidth - w - 8) + 'px';
  menu.style.top = clamp(top, window.innerHeight - h - 8) + 'px';
}

function hideMenu() {
  const m = $('ftreeMenu');
  if (m) m.classList.add('hidden');
  menuAnchor.nodeId = 0;
  menuAnchor.fallback = null;
  document.body.classList.remove('ftree-menu-open');
}

function currentUserId() { return Number((window.currentUser && window.currentUser.id) || 0); }

// ── 写操作 ────────────────────────────────────────────────
async function addBranch(node) {
  const name = await promptDialog({ icon: 'i-plus', title: '新建分支', sub: `上级：${node.name}`, label: '分支名称', okText: '创建' });
  if (name == null) return;
  try {
    await api('/feature-tree/nodes', { method: 'POST', body: { software_id: state.softwareId, parent_id: node.id, name: name.trim() } });
    state.collapsed.delete(node.id);
    persistCollapsed();
    await reload();
  } catch (err) { window.showMessage && window.showMessage(err.message || '创建失败', 'error'); }
}

async function renameNode(node) {
  const name = await promptDialog({ title: '重命名分支', label: '分支名称', value: node.name, okText: '保存' });
  if (name == null) return;
  try {
    await api(`/feature-tree/nodes/${node.id}`, { method: 'PUT', body: { name: name.trim() } });
    await reload();
  } catch (err) { window.showMessage && window.showMessage(err.message || '重命名失败', 'error'); }
}

async function deleteNode(node) {
  const n = descendantCount(node);
  const ok = await confirmDialog({
    icon: 'i-trash', tone: 'red', title: '删除到回收站', sub: node._path || node.name,
    message: `${n ? `这个分支和它下面的 ${n} 个子分支` : '这个分支'}会移到回收站。测试标记、关联用例和 Bug 都会保留，可以在「回收站」里恢复。`,
    okText: '删除到回收站',
  });
  if (!ok) return;
  try {
    await api(`/feature-tree/nodes/${node.id}`, { method: 'DELETE' });
    await reload({ force: true });
    window.showMessage && window.showMessage('已移到回收站，可在「回收站」恢复');
  } catch (err) { window.showMessage && window.showMessage(err.message || '删除失败', 'error'); }
}

async function removeMark(node) {
  try {
    await api(`/feature-tree/nodes/${node.id}/mark?version_id=${state.versionId}`, { method: 'DELETE' });
    await reload();
  } catch (err) { window.showMessage && window.showMessage(err.message || '取消标记失败', 'error'); }
}

// ── 分工 ─────────────────────────────────────────────────
async function assignNode(node) {
  try {
    if (!state.users) state.users = (await (await api('/build-verify/users')).json()).items || [];
  } catch (err) { window.showMessage && window.showMessage(err.message || '读取人员失败', 'error'); return; }
  const options = [{ value: '', label: '（不单独指派，沿用上级）' }, ...state.users.map((u) => ({ value: String(u.id), label: u.name }))];
  const v = await formDialog({
    icon: 'i-user', title: '指派负责人', sub: node._path || node.name,
    message: '负责这个分支及其下面没有单独指派的子分支。',
    fields: [{ name: 'u', label: '负责人', type: 'select', options, required: false, value: node.assignee ? String(node.assignee.user_id) : '' }],
  });
  if (v === null) return;
  await setAssignee(node, v.u ? Number(v.u) : null);
}

async function setAssignee(node, userId) {
  try {
    await api(`/feature-tree/nodes/${node.id}/assign`, { method: 'PUT', body: { version_id: state.versionId, user_id: userId } });
    await reload({ force: true });
  } catch (err) { window.showMessage && window.showMessage(err.message || '分工失败', 'error'); }
}

// ── 回收站 / 修改记录（右侧抽屉）─────────────────────────
async function openTrash() {
  let items = [];
  try {
    items = (await (await api(`/feature-tree/trash?software_id=${state.softwareId}`)).json()).items || [];
  } catch (err) { window.showMessage && window.showMessage(err.message || '读取回收站失败', 'error'); return; }
  const body = items.length ? `<div class="ftree-dr-list">${items.map((t) => `
    <div class="ftree-dr-item">
      <div class="ftree-dr-main">
        <div class="ftree-dr-name">${escapeHtml(t.name)}${t.children ? `<em>+${t.children} 个子分支</em>` : ''}</div>
        <div class="ftree-dr-path">${escapeHtml(t.path)}</div>
        <div class="ftree-dr-meta">${escapeHtml(t.deleted_by || '有人')} 删除于 ${fmtTime(t.deleted_at)}${t.marks ? ` · 含 ${t.marks} 个测试标记` : ''}</div>
      </div>
      <div class="ftree-dr-acts">
        <button type="button" class="secondary" data-ft-restore="${t.id}" ${t.restorable ? '' : 'disabled title="上级分支也在回收站，请先恢复上级"'}>恢复</button>
        ${state.isAdmin ? `<button type="button" class="secondary ftree-dr-danger" data-ft-purge="${t.id}" data-name="${escapeHtml(t.name)}">彻底删除</button>` : ''}
      </div>
    </div>`).join('')}</div>`
    : '<div class="ftree-dr-empty">回收站是空的</div>';
  const d = openDrawer({
    key: 'ftree-trash', size: 'md',
    head: `<h3 class="sd-title">回收站</h3><p class="sd-sub">删除的分支会保留在这里，可以连同测试标记一起恢复${state.isAdmin ? '；彻底删除后无法恢复' : '；只有管理员可以彻底删除'}</p>`,
    body,
  });
  d.body.onclick = async (ev) => {
    const r = ev.target.closest('[data-ft-restore]');
    const p = ev.target.closest('[data-ft-purge]');
    if (r && !r.disabled) {
      r.disabled = true;
      try {
        await api(`/feature-tree/nodes/${r.dataset.ftRestore}/restore`, { method: 'POST' });
        await reload({ force: true });
        window.showMessage && window.showMessage('已恢复');
        openTrash();
      } catch (err) { r.disabled = false; window.showMessage && window.showMessage(err.message || '恢复失败', 'error'); }
    } else if (p) {
      const ok = await confirmDialog({ danger: true, title: '彻底删除', sub: p.dataset.name, message: '分支、子分支以及所有版本的测试标记、关联用例和 Bug 都会永久删除，无法恢复。', okText: '彻底删除' });
      if (!ok) return;
      try {
        await api(`/feature-tree/trash/${p.dataset.ftPurge}`, { method: 'DELETE' });
        await reload({ force: true });
        openTrash();
      } catch (err) { window.showMessage && window.showMessage(err.message || '删除失败', 'error'); }
    }
  };
}

async function openLogs() {
  let items = [];
  try {
    items = (await (await api(`/feature-tree/logs?software_id=${state.softwareId}&limit=300`)).json()).items || [];
  } catch (err) { window.showMessage && window.showMessage(err.message || '读取修改记录失败', 'error'); return; }
  const tone = { delete: 'red', purge: 'red', restore: 'green', create: 'blue', copy: 'blue' };
  let lastDay = '';
  const rows = items.map((l) => {
    const d = l.at ? new Date(l.at) : null;
    const day = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
    const head = day !== lastDay ? `<div class="ftree-log-day">${day}</div>` : '';
    lastDay = day;
    const alive = l.node_id && state.flat.has(l.node_id);
    return `${head}<div class="ftree-log-row">
      <span class="ftree-log-time">${d ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : ''}</span>
      <span class="ftree-log-act ftree-log-act--${tone[l.action] || 'gray'}">${escapeHtml(l.action_label)}</span>
      <span class="ftree-log-body">${alive ? `<a href="javascript:void(0)" data-ft-locate="${l.node_id}">${escapeHtml(l.path)}</a>` : `<span>${escapeHtml(l.path)}</span>`}${l.detail ? `<em>${escapeHtml(l.detail)}</em>` : ''}</span>
      <span class="ftree-log-user">${escapeHtml(l.user || '')}</span>
    </div>`;
  }).join('');
  const d = openDrawer({
    key: 'ftree-logs', size: 'md',
    head: '<h3 class="sd-title">修改记录</h3><p class="sd-sub">图谱结构、分工、关联用例 / Bug 的改动（最近 300 条）；测试标记不在这里记录</p>',
    body: items.length ? `<div class="ftree-log">${rows}</div>` : '<div class="ftree-dr-empty">还没有修改记录</div>',
  });
  d.body.onclick = (ev) => {
    const a = ev.target.closest('[data-ft-locate]');
    if (a) { d.close?.(); locate(Number(a.dataset.ftLocate)); }
  };
}

// ── 关联用例 ─────────────────────────────────────────────
let caseSearchTimer = null;
let caseSearchSeq = 0;

function openCaseModal(node) {
  hideTip();
  state.caseCtx = { nodeId: node.id };
  const modal = $('ftreeCaseModal');
  const input = $('ftreeCaseSearch');
  if (!modal || !input) return;
  const titleEl = $('ftreeCaseTitle');
  if (titleEl) titleEl.textContent = `关联用例 · ${node.name}`;
  input.value = '';
  bindCaseModal();
  renderLinkedCases();
  modal.classList.remove('hidden');
  input.focus();
  runCaseSearch(''); // 空关键字 = 展示最近更新的用例，便于直接挑选
}

function closeCaseModal() {
  const modal = $('ftreeCaseModal');
  if (modal) modal.classList.add('hidden');
  state.caseCtx = null;
  clearTimeout(caseSearchTimer);
}

function bindCaseModal() {
  const modal = $('ftreeCaseModal');
  if (!modal || modal._bound) return;
  modal._bound = true;
  modal.addEventListener('click', (e) => { if (e.target === modal) closeCaseModal(); });
  const input = $('ftreeCaseSearch');
  input.addEventListener('input', () => {
    clearTimeout(caseSearchTimer);
    caseSearchTimer = setTimeout(() => runCaseSearch(input.value.trim()), 300);
  });
}

function renderLinkedCases() {
  const box = $('ftreeCaseLinked');
  if (!box || !state.caseCtx) return;
  const node = state.flat.get(state.caseCtx.nodeId);
  const cases = (node && node.cases) || [];
  if (!cases.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="ftree-case-linked-head">已关联（${cases.length}）</div>`
    + cases.map((c) =>
      `<span class="ftree-case-chip${c.deleted ? ' ftree-case-chip--deleted' : ''}" title="${escapeHtml(c.title || '')}">`
      + `${escapeHtml(c.case_id || '')} ${escapeHtml((c.title || '').slice(0, 18))}`
      + `<button class="ftree-case-chip-x" onclick="window.OmniQAFeatureTreeTab.caseAction(${node.id},${c.case_numeric_id},'unlink')" title="解除关联">✕</button></span>`
    ).join('');
}

async function runCaseSearch(keyword) {
  const box = $('ftreeCaseResults');
  if (!box || !state.caseCtx) return;
  const seq = ++caseSearchSeq;
  box.innerHTML = '<div class="ftree-case-empty">搜索中…</div>';
  let items = [];
  try {
    const qs = new URLSearchParams({ software_id: String(state.softwareId), keyword });
    const data = await (await api('/feature-tree/case-search?' + qs.toString())).json();
    items = data.items || [];
  } catch (err) {
    if (seq === caseSearchSeq) box.innerHTML = `<div class="ftree-case-empty">${escapeHtml(err.message || '搜索失败')}</div>`;
    return;
  }
  if (seq !== caseSearchSeq || !state.caseCtx) return; // 已有更新的搜索/弹窗已关
  if (!items.length) { box.innerHTML = '<div class="ftree-case-empty">没有匹配的用例</div>'; return; }
  const node = state.flat.get(state.caseCtx.nodeId);
  const linked = new Set(((node && node.cases) || []).map((c) => Number(c.case_numeric_id)));
  box.innerHTML = items.map((c) => {
    const done = linked.has(Number(c.case_numeric_id));
    return `<div class="ftree-case-row" data-cnid="${c.case_numeric_id}">`
      + `<span class="ftree-case-row-id">${escapeHtml(c.case_id || '')}</span>`
      + `<span class="ftree-case-row-title" title="${escapeHtml(c.title || '')}">${escapeHtml(c.title || '')}</span>`
      + (c.status ? `<span class="ftree-case-row-status">${escapeHtml(c.status)}</span>` : '')
      + `<button class="ftree-case-row-link" ${done ? 'disabled' : ''}>${done ? '✓ 已关联' : '关联'}</button>`
      + `</div>`;
  }).join('');
  box.querySelectorAll('.ftree-case-row-link:not([disabled])').forEach((btn) => {
    btn.onclick = () => linkCase(Number(btn.closest('.ftree-case-row').dataset.cnid), btn);
  });
}

async function linkCase(caseNumericId, btn) {
  if (!state.caseCtx) return;
  const nodeId = state.caseCtx.nodeId;
  if (btn) { btn.disabled = true; btn.textContent = '关联中…'; }
  try {
    await api(`/feature-tree/nodes/${nodeId}/cases`, { method: 'POST', body: { case_numeric_id: caseNumericId } });
    await reload({ force: true });
    if (btn) btn.textContent = '✓ 已关联';
    renderLinkedCases();
    window.showMessage && window.showMessage('已关联用例');
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = '关联'; }
    window.showMessage && window.showMessage(err.message || '关联失败', 'error');
  }
}

// tooltip / 弹窗里的用例操作：预览（复用用例中心详情弹窗）、跳转禅道、解除关联
async function caseAction(nodeId, caseNumericId, action) {
  const node = state.flat.get(Number(nodeId));
  const c = node && (node.cases || []).find((x) => Number(x.case_numeric_id) === Number(caseNumericId));
  if (action === 'jump') {
    if (c && c.url) window.open(c.url, '_blank', 'noopener');
    else window.showMessage && window.showMessage('该用例没有禅道链接', 'error');
    return;
  }
  if (action === 'preview') {
    try {
      const detail = await (await api(`/feature-tree/cases/${caseNumericId}?software_id=${state.softwareId}`)).json();
      const tc = window.OmniQATestcaseCenterTab;
      if (tc && tc.showTestcaseDetailModal) tc.showTestcaseDetailModal(detail);
    } catch (err) { window.showMessage && window.showMessage(err.message || '加载用例详情失败', 'error'); }
    return;
  }
  if (action === 'unlink') {
    const label = c ? `用例 ${c.case_id}` : '该用例';
    if (!(await confirmDialog({
      icon: 'i-unlink', title: '解除用例关联', sub: `${(node && node.name) || '节点'} · ${label}`,
      message: '只解除功能树节点与用例的关联，不会删除禅道用例本身。', okText: '解除关联',
    }))) return;
    try {
      await api(`/feature-tree/nodes/${nodeId}/cases/${caseNumericId}`, { method: 'DELETE' });
      await reload({ force: true });
      renderLinkedCases();
      window.showMessage && window.showMessage('已解除关联');
    } catch (err) { window.showMessage && window.showMessage(err.message || '解除关联失败', 'error'); }
  }
}

// ── 富文本编辑弹窗（功能备注 / 测试结果）─────────────────
function openEditor(node, kind, opts = {}) {
  const mine = (node.marks || []).find((mk) => Number(mk.user_id) === Number(currentUserId()) && !mk.is_auto);
  hideTip();
  state.editor = { nodeId: node.id, kind, result: (mine && mine.result) || 'pass', bugsOnly: !!opts.bugsOnly };
  const modal = $('ftreeEditorModal');
  const titleEl = $('ftreeEditorTitle');
  const subEl = $('ftreeEditorSub');
  const ed = $('ftreeEditor');
  if (!modal || !ed) return;
  if (subEl) subEl.textContent = node._path || node.name;
  modal.classList.toggle('ftree-editor--mark', kind === 'mark');
  if (kind === 'note') {
    titleEl.textContent = '功能备注';
    ed.innerHTML = node.note_html || '';
    ed.dataset.placeholder = '这个功能是做什么的、测试时要注意什么（支持加粗 / 列表 / 粘贴图片）';
  } else {
    titleEl.textContent = mine ? '我的测试结果' : '标记我已测';
    ed.innerHTML = (mine && mine.comment_html) || '';
    ed.dataset.placeholder = '测了哪些场景、发现了什么（可留空，支持粘贴截图）';
  }
  renderMarkExtras();
  bindEditorTools();
  modal.classList.remove('hidden');
  ed.focus();
}

function renderMarkExtras() {
  const seg = $('ftreeResultSeg');
  const bugsBox = $('ftreeMarkBugs');
  if (!state.editor || state.editor.kind !== 'mark') return;
  if (seg) seg.querySelectorAll('[data-result]').forEach((b) => b.classList.toggle('is-on', b.dataset.result === state.editor.result));
  if (!bugsBox) return;
  const node = state.flat.get(state.editor.nodeId);
  const bugs = (node && node.bugs) || [];
  bugsBox.innerHTML = `
    <div class="ftree-mb-head">关联 Bug<small>发现问题时可直接提禅道 Bug，或填已有编号</small></div>
    ${bugs.length ? `<div class="ftree-mb-list">${bugs.map((b) => `
      <div class="ftree-mb-row${b.closed ? ' is-closed' : ''}">
        <a href="javascript:void(0)" data-ft-bug-preview="${b.zentao_bug_id}">b#${b.zentao_bug_id}</a>
        <span class="ftree-mb-title">${escapeHtml(b.title || '（平台尚未同步标题）')}</span>
        <span class="ftree-mb-status">${b.closed ? '已关闭' : escapeHtml({ active: '激活', resolved: '已解决' }[b.status] || b.status || '—')}</span>
        <button type="button" class="ftree-mb-x" data-ft-bug-unlink="${b.zentao_bug_id}" title="解除关联">✕</button>
      </div>`).join('')}</div>` : ''}
    <div class="ftree-mb-add">
      <button type="button" class="ftree-mb-new" data-ft-bug-new>＋ 提禅道 Bug</button>
      <input id="ftreeBugIdInput" type="text" inputmode="numeric" placeholder="已有 Bug 编号，如 34500" autocomplete="off">
      <button type="button" class="secondary" data-ft-bug-link>关联</button>
    </div>`;
}

async function bugAction(ev) {
  if (!state.editor) return;
  const node = state.flat.get(state.editor.nodeId);
  if (!node) return;
  const pv = ev.target.closest('[data-ft-bug-preview]');
  if (pv) { window.OmniQAPreview && window.OmniQAPreview.openBug(Number(pv.dataset.ftBugPreview)); return; }
  const un = ev.target.closest('[data-ft-bug-unlink]');
  if (un) {
    try {
      await api(`/feature-tree/nodes/${node.id}/bugs/${un.dataset.ftBugUnlink}?version_id=${state.versionId}`, { method: 'DELETE' });
      await reload({ force: true }); renderMarkExtras();
    } catch (err) { window.showMessage && window.showMessage(err.message || '解除失败', 'error'); }
    return;
  }
  if (ev.target.closest('[data-ft-bug-link]')) {
    const input = $('ftreeBugIdInput');
    const id = Number(String(input?.value || '').replace(/[^\d]/g, ''));
    if (!id) { window.showMessage && window.showMessage('请输入 Bug 编号', 'error'); return; }
    await linkBug(node, id);
    return;
  }
  if (ev.target.closest('[data-ft-bug-new]')) {
    const ed = $('ftreeEditor');
    const desc = ed && !isBlankHtml(ed.innerHTML) ? ed.innerHTML : '';
    const steps = `<p>[步骤]</p><p>功能：${escapeHtml(node._path || node.name)}</p>${desc}<p><br></p><p>[结果]</p><p><br></p><p>[期望]</p><p><br></p>`;
    openBugCreateModal({
      majorId: state.versionId,
      prefill: { title: `【${node._path || node.name}】`.slice(0, 180), stepsHtml: steps },
      onCreated: async (created) => {
        const zt = Number(created?.zentao_bug_id || 0);
        if (!zt) return;
        await linkBug(node, zt, { quiet: true });
        if (state.editor && state.editor.nodeId === node.id) { state.editor.result = 'issue'; renderMarkExtras(); }
      },
    });
  }
}

async function linkBug(node, zentaoBugId, { quiet = false } = {}) {
  try {
    await api(`/feature-tree/nodes/${node.id}/bugs`, { method: 'POST', body: { version_id: state.versionId, zentao_bug_id: zentaoBugId } });
    await reload({ force: true });
    if (state.editor && state.editor.nodeId === node.id) {
      if (state.editor.result !== 'issue') state.editor.result = 'issue';
      renderMarkExtras();
    }
    if (!quiet) window.showMessage && window.showMessage(`已关联 b#${zentaoBugId}`);
  } catch (err) { window.showMessage && window.showMessage(err.message || '关联失败', 'error'); }
}

function closeEditor() {
  const m = $('ftreeEditorModal');
  if (m) m.classList.add('hidden');
  state.editor = null;
  // 编辑期间若有别人推来的更新被挂起，关闭后补刷一次
  if (state.pendingRemote) { state.pendingRemote = false; scheduleRemoteReload(); }
}

async function saveEditor() {
  if (!state.editor) return;
  const ed = $('ftreeEditor');
  let html = ed ? ed.innerHTML.trim() : '';
  if (isBlankHtml(html)) html = ''; // 空内容（仅残留 <br>/&nbsp;）统一存空串
  const { nodeId, kind, result } = state.editor;
  try {
    if (kind === 'note') {
      await api(`/feature-tree/nodes/${nodeId}`, { method: 'PUT', body: { note_html: html } });
    } else {
      await api(`/feature-tree/nodes/${nodeId}/mark`, { method: 'PUT', body: { version_id: state.versionId, comment_html: html, result } });
    }
    closeEditor();
    await reload();
  } catch (err) { window.showMessage && window.showMessage(err.message || '保存失败', 'error'); }
}

function bindEditorTools() {
  const modal = $('ftreeEditorModal');
  if (!modal || modal._toolsBound) return;
  modal._toolsBound = true;
  // 点遮罩（弹窗内容之外）关闭编辑弹窗
  modal.addEventListener('click', (e) => { if (e.target === modal) closeEditor(); });
  modal.querySelectorAll('.ftree-editor-toolbar [data-cmd]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => { e.preventDefault(); document.execCommand(btn.dataset.cmd, false, null); });
  });
  const seg = $('ftreeResultSeg');
  if (seg) seg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-result]');
    if (b && state.editor) { state.editor.result = b.dataset.result; renderMarkExtras(); }
  });
  const bugsBox = $('ftreeMarkBugs');
  if (bugsBox) {
    bugsBox.addEventListener('click', bugAction);
    bugsBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.id === 'ftreeBugIdInput') { e.preventDefault(); bugsBox.querySelector('[data-ft-bug-link]')?.click(); }
    });
  }
  const imgBtn = $('ftreeEditorImageBtn');
  const imgInput = $('ftreeEditorImageInput');
  if (imgBtn && imgInput) {
    imgBtn.addEventListener('click', () => imgInput.click());
    imgInput.addEventListener('change', async () => {
      const f = imgInput.files && imgInput.files[0];
      if (f) await uploadAndInsert(f);
      imgInput.value = '';
    });
  }
  const ed = $('ftreeEditor');
  if (ed && !state.imgPasteBound) {
    state.imgPasteBound = true;
    ed.addEventListener('paste', async (event) => {
      const cd = event.clipboardData;
      if (!cd) return;
      const imgs = Array.from(cd.items || []).filter((it) => it.kind === 'file' && (it.type || '').startsWith('image/'));
      if (!imgs.length) return;
      event.preventDefault();
      for (const it of imgs) { const f = it.getAsFile(); if (f) await uploadAndInsert(f); }
    });
  }
}

async function uploadAndInsert(file) {
  try {
    const form = new FormData();
    form.append('file', file, file.name || `paste-${Date.now()}.png`);
    const resp = await api('/feature-tree/upload-image', { method: 'POST', body: form });
    const data = await resp.json();
    if (data && data.url) {
      document.execCommand('insertHTML', false, `<img src="${data.url}" style="max-width:100%;">`);
    }
  } catch (err) { window.showMessage && window.showMessage(err.message || '图片上传失败', 'error'); }
}

// ── SSE 实时刷新 ─────────────────────────────────────────
let remoteReloadTimer = null;
// 远端更新（别人加分支/备注/打标记）：防抖合并连发；正在编辑富文本时先挂起，
// 等关闭弹窗再刷新，避免在用户编辑途中把树重绘、视图被重置。
function scheduleRemoteReload() {
  const sec = $('tab-feature-tree');
  if (!sec || sec.classList.contains('hidden')) return;
  if (state.editor) { state.pendingRemote = true; return; }
  clearTimeout(remoteReloadTimer);
  remoteReloadTimer = setTimeout(() => reload(), 400);
}
function bindSSE() {
  if (state.sseBound || !window.OmniQASSE || typeof window.OmniQASSE.subscribe !== 'function') return;
  state.sseBound = true;
  window.OmniQASSE.subscribe('feature_tree_updated', ({ payload }) => {
    if (Number(payload && payload.software_id) !== Number(state.softwareId)) return;
    scheduleRemoteReload();
  });
}

// 面板 / 搜索结果里的点击（事件委托）
document.addEventListener('click', (e) => {
  const sec = $('tab-feature-tree');
  if (!sec || sec.classList.contains('hidden')) return;
  const f = e.target.closest('[data-ft-filter]');
  if (f) { setFilter(f.dataset.ftFilter); return; }
  const loc = e.target.closest('#tab-feature-tree [data-ft-locate]');
  if (loc) { locate(Number(loc.dataset.ftLocate)); hideSearch(); return; }
  if (!e.target.closest('.ftree-search')) hideSearch();
});
document.addEventListener('change', (e) => {
  if (e.target && e.target.id === 'ftreeCompareSel') setCompare(e.target.value);
});

// 关闭操作菜单：在菜单外「点一下」（按下到松开位移很小）就收起；按住拖动是平移视角，
// 菜单保持打开并跟着节点走。松开在 click 之前触发，所以点到别的节点时先收起、再由
// onNodeClick 打开新的；点同一节点则由 menuClosedBy 判定为收起。
let menuPress = null;
document.addEventListener('pointerdown', (e) => {
  const menu = $('ftreeMenu');
  menuPress = (menu && !menu.classList.contains('hidden') && !menu.contains(e.target))
    ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
}, true);
document.addEventListener('pointerup', (e) => {
  const press = menuPress;
  menuPress = null;
  if (!press || press.id !== e.pointerId || !menuAnchor.nodeId) return;
  if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) return;   // 拖动：保留菜单
  menuClosedBy.nodeId = menuAnchor.nodeId;
  menuClosedBy.t = performance.now();
  menuClosedBy.x = e.clientX;
  menuClosedBy.y = e.clientY;
  hideMenu();
}, true);
document.addEventListener('pointercancel', () => { menuPress = null; }, true);

// ESC：优先关编辑弹窗，否则关操作菜单；「/」聚焦搜索
document.addEventListener('keydown', (e) => {
  const sec = $('tab-feature-tree');
  const visible = sec && !sec.classList.contains('hidden');
  if (e.key === '/' && visible && !e.target.closest?.('input, textarea, select, [contenteditable="true"]')
      && !document.querySelector('.ftree-modal-overlay:not(.hidden), .sd-root:not([hidden])')) {
    e.preventDefault();
    $('ftreeSearch')?.focus();
    return;
  }
  if (e.key !== 'Escape') return;
  if (document.querySelector('#taskOpDialog:not(.hidden)')) return;   // 先让上层确认框处理
  const modal = $('ftreeEditorModal');
  if (modal && !modal.classList.contains('hidden')) {
    const bugModal = document.getElementById('s5CreateZentaoBugModal');   // 新建 Bug 弹窗在上层时由它自己处理 Esc
    if (bugModal && !bugModal.classList.contains('hidden') && bugModal.style.display !== 'none') return;
    closeEditor(); return;
  }
  const caseModal = $('ftreeCaseModal');
  if (caseModal && !caseModal.classList.contains('hidden')) { closeCaseModal(); return; }
  if (state.copyMode) { cancelCopy(); return; }
  const menu = $('ftreeMenu');
  if (menu && !menu.classList.contains('hidden')) hideMenu();
});

// 需求工作台里改"显示模式 / 大版本"时，实时刷新"全量测试树状图"入口按钮的显隐。
// 用事件委托，不依赖元素渲染时机，也不覆盖下拉框已有的内联 onchange。
document.addEventListener('change', (e) => {
  const id = e.target && e.target.id;
  if (id === 'mineDisplayMode' || id === 'mineMajorSelect') refreshWorkbenchEntry();
});

window.OmniQAFeatureTreeTab = {
  open, openFromWorkbench, refreshWorkbenchEntry, close, fit,
  reload: () => reload({ force: true }), // 手动"刷新"按钮：强制重绘
  closeEditor, saveEditor, cancelCopy,
  closeCaseModal, caseAction,
  collapseAll, expandAll,
  openTrash, openLogs, togglePanel, locate, setFilter,
};
