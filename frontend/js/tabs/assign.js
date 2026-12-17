import { loadAssignProgress, toggleAssignProgressPendingOnly, resetAssignProgressContext } from './assign-progress.js?v=20261217-mo-2';
export { loadAssignProgress, toggleAssignProgressPendingOnly };
import './assign-linked-tasks.js?v=20261217-mo-2';
import { renderOwnerCell, openOwnerPicker, closeOwnerPicker, ownerIdsFor, isOwnerDirty, resetOwnerDrafts, pruneOwnerDrafts, avatarHtml } from './assign-owners.js?v=20261217-mo-2';

import { api } from '../api.js';
import { confirmDialog } from '../components/dialog.js?v=20261130-bv-1';
import { state } from '../state.js';
import { renderPreviewBtn, escapeHtml } from '../utils.js?v=20261126-hc-1';
import { showLoading, hideLoading } from '../components/common.js';

function getUsers() {
  return window.users || state.users || [];
}

let selectedRequirements = new Set();
let boardContext = '';
let loadedContext = '';
let loadSequence = 0;
let boardLoading = false;
let assignBusy = false;
let lastBatchResult = null;
// 需求来源筛选（2026-12-08）：all | new（本版本新增）| earlier（来自之前版本，同一禅道需求在更早的大版本出现过）
let originFilter = 'all';

const isEarlier = (r) => Array.isArray(r.earlier_versions) && r.earlier_versions.length > 0;
function visibleReqs() {
  const rows = Array.isArray(state.assignReqs) ? state.assignReqs : [];
  if (originFilter === 'all') return rows;
  return rows.filter((r) => (originFilter === 'earlier') === isEarlier(r));
}

// 来源标签：最近的那个更早版本；悬停列出全部出现过的版本
function originTag(r, mixed) {
  const list = r.earlier_versions || [];
  if (!list.length) return !mixed ? '' : '<span class="as-origin is-new" title="之前的大版本里没有这个需求">本版本</span>';
  const names = list.map((v) => v.version_no);
  const last = names[names.length - 1];
  const tip = `这个需求在之前的版本出现过：${names.join('、')}`;
  return `<span class="as-origin is-earlier" title="${escapeHtml(tip)}">来自 ${escapeHtml(last)}${names.length > 1 ? `<em>+${names.length - 1}</em>` : ''}</span>`;
}

function renderOriginBar() {
  const bar = document.getElementById('assignOriginBar');
  if (!bar) return;
  const rows = Array.isArray(state.assignReqs) ? state.assignReqs : [];
  const earlier = rows.filter(isEarlier).length;
  if (!rows.length || !earlier) {
    originFilter = 'all';
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  const opts = [['all', '全部', rows.length], ['new', '本版本新增', rows.length - earlier], ['earlier', '来自之前版本', earlier]];
  bar.innerHTML = `<span class="as-origin-k">需求来源</span>${opts.map(([k, label, n]) => `<button type="button" class="as-origin-opt${originFilter === k ? ' is-on' : ''}" data-origin-filter="${k}" aria-pressed="${originFilter === k}">${label}<b>${n}</b></button>`).join('')}<span class="as-origin-hint">同一禅道需求在更早的大版本出现过即算来自之前版本</span>`;
  bar.hidden = false;
}

function applyOriginFilter() {
  const shown = new Set(visibleReqs().map((r) => Number(r.id)));
  document.querySelectorAll('#assignTable tr[data-req-row]').forEach((tr) => { tr.hidden = !shown.has(Number(tr.dataset.reqRow)); });
  // 隐藏的需求不能还留在「已选」里被批量操作
  selectedRequirements = new Set([...selectedRequirements].filter((id) => shown.has(id)));
  document.querySelectorAll('#assignTable [data-assign-id]').forEach((el) => { el.checked = selectedRequirements.has(Number(el.dataset.assignId)); });
  renderOriginBar();
  updateAssignSelectionUI();
}

export function setAssignOriginFilter(value) {
  originFilter = ['new', 'earlier'].includes(value) ? value : 'all';
  applyOriginFilter();
}

document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-origin-filter]');
  if (btn) setAssignOriginFilter(btn.dataset.originFilter);
});

// ── 空状态 / 加载骨架（2026-11-24 排版 v2）：进入页面不再只剩一行表头 ──
const AS_ICON = {
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.5 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
};
function renderAssignState(kind, message = '') {
  const originBar = document.getElementById('assignOriginBar');
  if (originBar && kind !== 'loading') originBar.hidden = true;
  const table = document.getElementById('assignTable');
  if (!table) return;
  if (kind === 'loading') {
    table.innerHTML = Array.from({ length: 4 }, () => `<tr class="as-skel-row" aria-hidden="true">
      <td><span class="as-skel as-skel--box"></span></td>
      <td><span class="as-skel" style="width:${55 + Math.round(Math.random() * 35)}%"></span></td>
      <td><span class="as-skel as-skel--select"></span></td>
      <td><span class="as-skel" style="width:70%"></span></td></tr>`).join('');
    return;
  }
  const states = {
    idle: ['users', '选择一个大版本开始分配', '在上方选择大版本后点「加载」，即可为需求分配负责人并创建禅道测试子任务。', ''],
    empty: ['inbox', '该版本还没有需求', '可以点「同步禅道需求」从禅道拉取，或在下方「关联版本需求」从其他版本复制。',
      '<button type="button" class="secondary" onclick="syncAssignRequirementsFromZentao().then(() => loadAssignBoard({ skipSync: true }))">同步禅道需求</button>'],
    error: ['alert', '需求加载失败', message || '请稍后重试。', '<button type="button" class="secondary" onclick="loadAssignBoard()">重试</button>'],
  };
  const [icon, title, desc, action] = states[kind] || states.idle;
  table.innerHTML = `<tr class="as-state-row"><td colspan="4"><div class="as-state${kind === 'error' ? ' is-error' : ''}">
    <svg class="as-state-icon" viewBox="0 0 24 24" aria-hidden="true">${AS_ICON[icon]}</svg>
    <strong>${escapeHtml(title)}</strong><span>${escapeHtml(desc)}</span>${action}</div></td></tr>`;
}

// 进入页面自动加载：只读本地数据（skipSync），不在进入时就去禅道同步；
// 「全部版本」可能很大，不自动加载；版本列表还没就绪时稍等片刻。
let activating = null;
export function activateAssignTab() {
  if (activating) return activating;
  activating = (async () => {
    const select = document.getElementById('assignMajorSelect');
    for (let i = 0; i < 40 && select && !select.options.length; i++) await new Promise(r => setTimeout(r, 150));
    const majorId = Number(select?.value || 0);
    if (!majorId) {
      if (!(state.assignReqs || []).length || loadedContext !== currentAssignContext()) renderAssignState('idle');
      return;
    }
    if (boardLoading || assignBusy || loadedContext === currentAssignContext()) return;
    await loadAssignBoard({ skipSync: true });
  })().finally(() => { activating = null; });
  return activating;
}

function currentAssignContext() {
  return `${Number(window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0)}:${Number(document.getElementById('assignMajorSelect')?.value || 0)}`;
}

function updateAssignSelectionUI() {
  const rows = visibleReqs();
  const ready = !assignBusy && !boardLoading && loadedContext === currentAssignContext()
    && !!Number(document.getElementById('assignMajorSelect')?.value || 0);
  const all = document.getElementById('assignSelectAll');
  if (all) {
    all.disabled = !ready || !rows.length;
    all.checked = rows.length > 0 && selectedRequirements.size === rows.length;
    all.indeterminate = selectedRequirements.size > 0 && selectedRequirements.size < rows.length;
  }
  const count = document.getElementById('assignSelectionCount');
  if (count) count.textContent = boardLoading ? '正在加载需求…' : `已选 ${selectedRequirements.size} / ${rows.length} 个需求${ready ? '' : '（当前不可操作）'}`;
  document.querySelectorAll('[data-assign-action]').forEach(el => { el.disabled = !ready || !selectedRequirements.size; });
  document.querySelectorAll('#assignTable input[type="checkbox"], #assignTable select, #assignTable button').forEach(el => { el.disabled = !ready; });
  document.querySelectorAll('[data-assign-lock], #assignMajorSelect, #assignTaskStartDate, #assignTaskDeadline').forEach(el => { el.disabled = assignBusy; });
}

export function toggleAssignSelectAll(checked) {
  if (assignBusy || boardLoading || loadedContext !== currentAssignContext()) return;
  selectedRequirements = new Set(checked ? visibleReqs().map(r => Number(r.id)) : []);
  document.querySelectorAll('#assignTable [data-assign-id]').forEach(el => { el.checked = selectedRequirements.has(Number(el.dataset.assignId)); });
  updateAssignSelectionUI();
}

export function toggleAssignRequirement(id, checked) {
  if (assignBusy || boardLoading || loadedContext !== currentAssignContext()) return;
  if (checked) selectedRequirements.add(Number(id)); else selectedRequirements.delete(Number(id));
  updateAssignSelectionUI();
}

function syncLinkSourceMajorOptions() {
  const assignMajorEl = document.getElementById('assignMajorSelect');
  const sourceEl = document.getElementById('linkSourceMajorSelect');
  if (!assignMajorEl || !sourceEl) return;
  const currentTarget = Number(assignMajorEl.value || 0);
  const allMajors = (window.versions || state.versions || []).filter((v) => v.version_type === 'major');
  sourceEl.innerHTML = allMajors
    .filter((v) => Number(v.id) !== currentTarget)
    .map((v) => `<option value="${v.id}">${v.version_no}</option>`)
    .join('');
}

export async function syncAssignRequirementsFromZentao(options = {}) {
  const { silent = false } = options;
  const majorId = Number(document.getElementById('assignMajorSelect')?.value || 0);
  if (!majorId) {
    if (!silent) window.showMessage && window.showMessage('请先选择一个具体大版本再同步需求', 'error');
    return null;
  }
  try {
    const res = await api(`/requirements/admin/sync-zentao?major_version_id=${majorId}`, { method: 'POST' });
    const data = await res.json();
    if (!silent) {
      window.showMessage && window.showMessage(`禅道需求同步完成：远端 ${data.remote_total || 0} 条，新增 ${data.created || 0} 条，更新 ${data.updated || 0} 条`, 'success');
    }
    return data;
  } catch (err) {
    if (!silent) window.showMessage && window.showMessage(err.message || '同步禅道需求失败', 'error');
    return null;
  }
}

const TASK_STATUS = { wait: '未开始', doing: '进行中', changed: '进行中', pause: '已暂停', done: '已完成', closed: '已关闭', cancel: '已取消' };
const taskTone = (s) => (['done', 'closed'].includes(s) ? 'done' : ['doing', 'changed'].includes(s) ? 'active' : s === 'pause' ? 'paused' : s === 'cancel' ? 'muted' : 'idle');
const shortDate = (d) => (d ? String(d).slice(5) : '');

// 禅道子任务列：单人一行（任务号 · 起止）；多人负责时每人一行，各自任务号/状态/起止
function taskCellHtml(r) {
  const edit = `<button type="button" class="as-task-edit" title="查看并分别修改每条关联任务" aria-label="查看并修改关联任务" onclick="openAssignLinkedTasks(${Number(r.id)})"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span>${(r.owners || []).length > 1 ? '管理' : '修改'}</span></button>`;
  const owners = r.owners || [];
  if (owners.length <= 1) {
    const dates = r.task_dates_synced === false
      ? '<span class="as-task-pending">日期待同步</span>'
      : `<span class="as-task-dates">${escapeHtml(r.task_start_date || '未设置')} → ${escapeHtml(r.task_deadline || '未设置')}</span>`;
    const task = r.zentao_task_id
      ? `<span class="as-task-id">#${Number(r.zentao_task_id)}</span>${dates}`
      : '<span class="as-task-none">未创建子任务</span>';
    return `<div class="as-task">${task}${edit}</div>`;
  }
  const lines = owners.map((o) => {
    const st = o.task_status;
    const task = o.task_id
      ? `<span class="as-task-id">#${Number(o.task_id)}</span><span class="as-tl-st" data-tone="${taskTone(st)}">${escapeHtml(TASK_STATUS[st] || (o.task_synced ? '未知' : '待同步'))}</span>${o.task_start_date || o.task_deadline ? `<span class="as-tl-dates">${escapeHtml(shortDate(o.task_start_date) || '?')}→${escapeHtml(shortDate(o.task_deadline) || '?')}</span>` : ''}`
      : '<span class="as-tl-none">待创建</span>';
    const tip = `${o.name}${o.is_primary ? '（主负责人）' : ''}${o.task_id ? ` · 任务 #${o.task_id}` : ' · 尚未创建禅道子任务'}${o.task_assigned_to ? ` · 当前指派 ${o.task_assigned_to}` : ''}${o.task_start_date ? ` · ${o.task_start_date} → ${o.task_deadline || ''}` : ''}`;
    return `<div class="as-tl${o.is_primary ? ' is-lead' : ''}" title="${escapeHtml(tip)}">${avatarHtml(o.user_id)}<span class="as-tl-name">${escapeHtml(o.name)}</span>${task}</div>`;
  }).join('');
  return `<div class="as-task is-multi"><div class="as-tl-list">${lines}</div>${edit}</div>`;
}

function rowHtml(r, mixed) {
  const sid = String(r.zentao_req_id || '').replace(/\D/g, '');
  const idHtml = sid
    ? `<span class="qa-story-id-nohref" data-zt-story-id="${sid}">${escapeHtml(r.zentao_req_id)}</span>`
    : escapeHtml(r.zentao_req_id || '');
  const ztSlot = sid ? `<span class="zt-story-slot" data-zt-story-id="${sid}"></span>` : '';
  const aiSlot = sid ? `<span class="ai-result-slot" data-story-id="${sid}"></span>` : '';
  return `
      <tr data-req-row="${Number(r.id)}"${(r.owners || []).length > 1 ? ' class="is-multi-owner"' : ''}>
        <td><input type="checkbox" data-assign-id="${r.id}" aria-label="选择需求 ${escapeHtml(r.zentao_req_id || r.id)}" ${selectedRequirements.has(Number(r.id)) ? 'checked' : ''} onchange="toggleAssignRequirement(${r.id}, this.checked)"></td>
        <td><div class="as-req"><span class="as-req-id">${idHtml}</span>${originTag(r, mixed)}<span class="as-req-title" title="${escapeHtml(r.title || '')}">${escapeHtml(r.title || '')}</span>${ztSlot}${renderPreviewBtn('story', sid)}${aiSlot}</div></td>
        <td class="as-owner-cell">${renderOwnerCell(r)}</td>
        <td class="assign-task-dates">${taskCellHtml(r)}</td>
      </tr>`;
}

// 负责人草稿变化后只重绘负责人单元格，不打断浮层和其他行
function refreshOwnerCells(ids) {
  for (const id of ids) {
    const r = (state.assignReqs || []).find((x) => Number(x.id) === Number(id));
    const cell = document.querySelector(`#assignTable tr[data-req-row="${Number(id)}"] td.as-owner-cell`);
    if (r && cell) cell.innerHTML = renderOwnerCell(r);
  }
  updateAssignSelectionUI();
}

document.addEventListener('click', (ev) => {
  const btn = ev.target.closest('#assignTable .as-owners');
  if (!btn || btn.disabled) return;
  if (assignBusy || boardLoading || loadedContext !== currentAssignContext()) return;
  openOwnerPicker(btn, [Number(btn.dataset.ownerReq)], refreshOwnerCells);
});

export function openAssignBatchOwners(anchor) {
  if (assignBusy || boardLoading || loadedContext !== currentAssignContext() || !selectedRequirements.size) return;
  openOwnerPicker(anchor || document.getElementById('assignBatchOwnersBtn'), [...selectedRequirements], refreshOwnerCells);
}

export async function loadAssignBoard(options = {}) {
  if (assignBusy && !options.afterAction) return;
  const sequence = ++loadSequence;
  const majorId = Number(document.getElementById('assignMajorSelect')?.value || 0);
  const sid = Number(window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0);
  const context = currentAssignContext();
  resetAssignProgressContext();
  const sameContext = boardContext === context;
  closeOwnerPicker();
  if (!sameContext) {
    document.getElementById('assignLinkedTasksDialog')?.close();
    resetOwnerDrafts();
    selectedRequirements.clear();
    originFilter = 'all';
    boardContext = context;
    const result = document.getElementById('assignBatchResult');
    if (result) result.hidden = true;
  }
  boardLoading = true;
  updateAssignSelectionUI();
  if (!sameContext || !document.querySelector('#assignTable [data-assign-id]')) renderAssignState('loading');
  try {
    syncLinkSourceMajorOptions();

    if (majorId && !options.skipSync) {
      await syncAssignRequirementsFromZentao({ silent: true });
    }

    if (getUsers().length === 0 && typeof window.loadUsers === 'function') {
      await window.loadUsers();
    }

    let reqUrl = '/requirements/admin/list';
    const reqParams = [];
    if (majorId) reqParams.push('major_version_id=' + majorId);
    if (sid) reqParams.push('software_id=' + sid);
    if (reqParams.length) reqUrl += '?' + reqParams.join('&');

    const reqs = await (await api(reqUrl)).json();
    if (sequence !== loadSequence || currentAssignContext() !== context) return;
    if (!Array.isArray(reqs)) throw new Error('需求列表返回格式错误，请重新加载');
    state.assignReqs = reqs;
    pruneOwnerDrafts(reqs);
    loadedContext = context;
    selectedRequirements = new Set(reqs.filter(r => selectedRequirements.has(Number(r.id))).map(r => Number(r.id)));
    window.assignReqs = state.assignReqs;

    const countEl = document.getElementById('assignReqCount');
    if (countEl) {
      const total = Array.isArray(state.assignReqs) ? state.assignReqs.length : 0;
      const earlier = (state.assignReqs || []).filter(isEarlier).length;
      countEl.textContent = (majorId ? `共 ${total} 个需求` : `全部版本共 ${total} 个需求`) + (earlier ? ` · 来自之前版本 ${earlier}` : '');
    }

    const assignTable = document.getElementById('assignTable');
    if (!assignTable) return;
    // 只有一部分需求来自之前版本时才给「本版本」打标签，全是新需求的版本不加噪音
    const mixed = state.assignReqs.some(isEarlier);
    if (!state.assignReqs.length) renderAssignState('empty');
    else assignTable.innerHTML = state.assignReqs.map((r) => rowHtml(r, mixed)).join('');
    applyOriginFilter();
    window.OmniQAStoryAI?.refreshSlots?.(assignTable);
    window.OmniQAZentao?.hydrateContainer?.(assignTable);

    await loadAssignProgress();
    await loadLinkCandidates();
    await refreshFinalTestState();
  } catch (err) {
    if (sequence === loadSequence) {
      loadedContext = '';
      if (!document.querySelector('#assignTable [data-assign-id]')) renderAssignState('error', err.message);
      window.showMessage?.(err.message || '需求加载失败，请重试', 'error');
    }
  } finally {
    if (sequence === loadSequence) {
      boardLoading = false;
      updateAssignSelectionUI();
    }
  }
}

export async function refreshFinalTestState() {
  const captured = currentAssignContext();
  const majorId = Number(document.getElementById('assignMajorSelect')?.value || 0);
  const btn = document.getElementById('finalTestToggleBtn');
  if (!btn) return;

  if (!majorId) {
    btn.style.display = 'none';
    return;
  }
  btn.style.display = '';

  let enabled = false;
  try {
    const status = await (await api(`/final-test/status?major_version_id=${majorId}`)).json();
    enabled = !!status.enabled;
  } catch {
    enabled = false;
  }
  if (captured !== currentAssignContext()) return;

  btn.textContent = enabled ? '关闭最终测试' : '进入最终测试';
  btn.className = enabled ? 'as-final is-on' : 'secondary as-final';
  btn.title = enabled ? '该版本处于最终测试阶段：所有人都能看到全部需求并各自勾选' : '让该版本进入最终测试阶段';
}

export async function toggleFinalTest() {
  const captured = currentAssignContext();
  const majorId = Number(document.getElementById('assignMajorSelect')?.value || 0);
  if (!majorId) {
    window.showMessage && window.showMessage('请先选择一个具体大版本', 'error');
    return;
  }
  let currentlyEnabled = false;
  try {
    const status = await (await api(`/final-test/status?major_version_id=${majorId}`)).json();
    currentlyEnabled = !!status.enabled;
  } catch {
    currentlyEnabled = false;
  }
  const nextEnabled = !currentlyEnabled;
  const ok = await confirmDialog(nextEnabled ? {
    icon: 'i-play', tone: 'green', title: '进入最终测试阶段',
    message: '进入后，所有人在「我的工作台」选择该版本时都能看到全部需求，并各自独立勾选（不影响原有分配与勾选状态）。',
    okText: '进入最终测试',
  } : {
    icon: 'i-pause', title: '关闭最终测试阶段',
    message: '关闭后恢复原有分配视图。最终测试数据会被保留，再次开启时会延续。',
    okText: '关闭最终测试',
  });
  if (!ok) return;

  try {
    await api('/final-test/toggle', {
      method: 'POST',
      headers: window.H,
      body: { major_version_id: majorId, enabled: nextEnabled },
    });
    window.showMessage && window.showMessage(nextEnabled ? '已进入最终测试阶段' : '已关闭最终测试阶段', 'success');
    if (captured !== currentAssignContext()) return;
    await loadAssignProgress();
    await refreshFinalTestState();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '操作失败', 'error');
  }
}

export async function publishAssign() {
  await runAssignAction('publish');
}

// 仅在禅道创建/改派任务，不发企微、不改本地负责人。用于「发布」后创建失败时单独重试。
export async function createZentaoTasks() {
  await runAssignAction('create');
}

export async function updateZentaoTaskDates() {
  await runAssignAction('dates');
}

function selectedAssignPayload() {
  if (assignBusy || boardLoading || loadedContext !== currentAssignContext()) {
    throw new Error('需求仍在加载或操作中，请稍候');
  }
  const majorId = Number(document.getElementById('assignMajorSelect')?.value || 0);
  if (!majorId) throw new Error('“全部版本”仅用于查看；请先选择一个具体大版本');
  const selected = (state.assignReqs || []).filter(r => selectedRequirements.has(Number(r.id)));
  if (!selected.length) throw new Error('请至少勾选一个需求');
  const taskStart = document.getElementById('assignTaskStartDate')?.value || '';
  const taskDeadline = document.getElementById('assignTaskDeadline')?.value || '';
  const validDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && !value.startsWith('0000');
  };
  if (!taskStart || !taskDeadline) throw new Error('请设置完整的禅道任务预计开始和预计结束日期');
  if (!validDate(taskStart) || !validDate(taskDeadline)) throw new Error('禅道任务日期非法，请重新设置');
  if (taskStart > taskDeadline) throw new Error('预计开始日期不能晚于预计结束日期');
  return {
    major_version_id: majorId,
    assignments: selected.map((r) => {
      const ids = ownerIdsFor(r);
      return { requirement_id: r.id, owner_id: ids[0] || null, owner_ids: ids };
    }),
    task_start_date: taskStart,
    task_deadline: taskDeadline,
  };
}

async function runAssignAction(kind) {
  let payload;
  try { payload = selectedAssignPayload(); }
  catch (err) { window.showMessage?.(err.message, 'error'); return; }
  if (kind === 'create') {
    // 「更新禅道任务」不改本地负责人；负责人改了没发布时先发布，避免禅道与平台负责人对不上
    const dirty = (state.assignReqs || []).filter((r) => selectedRequirements.has(Number(r.id)) && isOwnerDirty(r));
    if (dirty.length) {
      window.showMessage?.(`所选需求中有 ${dirty.length} 个负责人修改尚未发布，请先点「一键发布」保存负责人`, 'error');
      return;
    }
  }
  if (kind === 'publish' && !(window.confirmPush && await window.confirmPush())) return;
  const selected = (state.assignReqs || []).filter(r => selectedRequirements.has(Number(r.id)));
  const context = currentAssignContext();
  const majorName = document.getElementById('assignMajorSelect')?.selectedOptions[0]?.textContent || '';
  const urls = { publish: '/requirements/assign-and-publish', create: '/requirements/create-zentao-tasks', dates: '/requirements/update-zentao-task-dates' };
  const body = kind === 'dates' ? {
    major_version_id: payload.major_version_id,
    requirement_ids: payload.assignments.map(a => a.requirement_id),
    task_start_date: payload.task_start_date,
    task_deadline: payload.task_deadline,
  } : payload;
  assignBusy = true;
  updateAssignSelectionUI();
  showLoading(kind === 'dates' ? '正在更新所选子任务的预计起止日期…' : '正在处理所选需求的分配及禅道任务…');
  try {
    const data = await (await api(urls[kind], { method: 'POST', headers: window.H, body })).json();
    if (kind === 'dates') showDatesResult(data, majorName, context);
    else showPublishResult(data.zentao, { taskOnly: kind === 'create', selected, payload, majorName, context, orphaned: data.orphaned_tasks || [] });
    await loadAssignBoard({ skipSync: true, afterAction: true });
  } catch (err) {
    window.showMessage?.(err.message || '操作失败，请检查后重试', 'error');
  } finally {
    assignBusy = false;
    updateAssignSelectionUI();
    hideLoading();
  }
}

function showBatchResult(title, summary, details, context) {
  lastBatchResult = { title, summary, details };
  const area = document.getElementById('assignBatchResult');
  if (area && currentAssignContext() === context) {
    area.hidden = false;
    area.innerHTML = `<span>${escapeHtml(summary)}</span> <button class="secondary" onclick="openAssignBatchResult()">查看处理结果</button>`;
  }
  openAssignBatchResult();
}

export function openAssignBatchResult() {
  if (!lastBatchResult) return;
  let dialog = document.getElementById('assignResultDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'assignResultDialog';
    dialog.className = 'assign-result-modal';
    dialog.setAttribute('aria-labelledby', 'assignResultTitle');
    document.body.appendChild(dialog);
  }
  const { title, summary, details } = lastBatchResult;
  dialog.innerHTML = `<div class="assign-result-heading"><h3 id="assignResultTitle">${escapeHtml(title)}</h3><button class="secondary" aria-label="关闭处理结果" onclick="document.getElementById('assignResultDialog').close()">关闭</button></div><p>${escapeHtml(summary)}</p><div class="assign-result-content">${details}</div>`;
  if (!dialog.open) dialog.showModal();
}

function showDatesResult(data, majorName, context) {
  const counts = data.counts || {};
  const labels = { updated: '已更新', unchanged: '无需修改', skipped: '已跳过', failed: '失败', unverified: '待核实' };
  const summary = `所选 ${data.total || 0} 个需求：更新 ${counts.updated || 0}，日期一致 ${counts.unchanged || 0}，跳过 ${counts.skipped || 0}，失败 ${counts.failed || 0}，待核实 ${counts.unverified || 0}`;
  const details = `<p class="muted">${escapeHtml(majorName)} · ${escapeHtml(data.task_start_date)} 至 ${escapeHtml(data.task_deadline)}</p><table><thead><tr><th>需求 / 子任务</th><th>结果</th><th>说明</th></tr></thead><tbody>${(data.results || []).map(row => `<tr><td>${escapeHtml(row.zentao_req_id || '#' + row.requirement_id)} ${escapeHtml(row.title)}<small>${row.task_id ? '任务 #' + Number(row.task_id) : '未创建子任务'}</small></td><td><span class="assign-result-status ${escapeHtml(row.status)}">${labels[row.status] || '未知'}</span></td><td>${escapeHtml(row.reason)}${row.warning ? `<small class="assign-result-warning">${escapeHtml(row.warning)}</small>` : ''}</td></tr>`).join('')}</tbody></table>`;
  showBatchResult('预计起止时间更新结果', summary, details, context);
}

function showPublishResult(zentao, opts = {}) {
  const lead = opts.taskOnly ? '禅道任务处理完成' : '分配发布完成';
  if (!zentao) {
    showBatchResult(lead, '本地分配已更新，未执行禅道任务联动', '', opts.context);
    return;
  }
  const adoptedIds = new Set(zentao.adopted_tasks || []);
  const created = (zentao.created_tasks || []).filter(id => !adoptedIds.has(id)).length;
  const reassigned = (zentao.reassigned_tasks || []).length;
  const retainedClosed = (zentao.retained_closed_tasks || []).length;
  const unassigned = zentao.unassigned || [];
  const errors = zentao.errors || [];
  const parts = [`所选 ${opts.selected.length} 个需求`];
  if (created) parts.push(`禅道新建子任务 ${created} 个`);
  if (adoptedIds.size) parts.push(`认领已有子任务 ${adoptedIds.size} 个（未重复创建）`);
  if (reassigned) parts.push(`改派 ${reassigned} 个`);
  if (retainedClosed) parts.push(`已存在关闭任务 ${retainedClosed} 个（未重复创建）`);
  if (unassigned.length) {
    const names = unassigned.map((u) => u.owner_name).filter(Boolean).join('、');
    parts.push(`未能指派（缺禅道账号）：${names}`);
  }
  const noOwner = opts.payload.assignments.filter(a => !a.owner_id).map(a => opts.selected.find(r => r.id === a.requirement_id));
  if (noOwner.length) parts.push(`未设置负责人 ${noOwner.length} 个，已跳过禅道建任务`);
  if (errors.length) parts.push(`禅道异常 ${errors.length} 条`);
  const orphaned = opts.orphaned || [];
  if (orphaned.length) parts.push(`移出负责人后保留的禅道任务 ${orphaned.length} 条`);
  const details = `<p class="muted">${escapeHtml(opts.majorName)} · ${escapeHtml(opts.payload.task_start_date)} 至 ${escapeHtml(opts.payload.task_deadline)}</p>${!opts.taskOnly ? '<p>本地分配已更新并发布通知；禅道处理结果如下。</p>' : ''}<ul>${[
    ...errors.map(e => `<li class="assign-result-warning">${escapeHtml(e)}</li>`),
    ...unassigned.map(u => `<li>需求 #${Number(u.requirement_id)}：${escapeHtml(u.owner_name)} 缺少可用禅道账号，无法指派</li>`),
    ...noOwner.map(r => `<li>${escapeHtml(r.zentao_req_id)} ${escapeHtml(r.title)}：未设置负责人，跳过禅道任务创建</li>`),
    ...orphaned.map(o => `<li class="assign-result-warning">${escapeHtml(o.zentao_req_id)} ${escapeHtml(o.title)}：${escapeHtml(o.owner_name)} 已不再负责，其禅道任务 #${Number(o.task_id)} 仍保留；如不再需要，请到禅道取消该任务（否则会计入需求的完成进度）</li>`),
  ].join('')}</ul>`;
  showBatchResult(lead, parts.join('；'), details, opts.context);
}

export async function loadLinkCandidates() {
  const targetMajorId = Number(document.getElementById('assignMajorSelect')?.value || 0);
  const sourceMajorId = Number(document.getElementById('linkSourceMajorSelect')?.value || 0);
  const area = document.getElementById('linkCandidatesArea');
  if (!area) return;

  const allEl = document.getElementById('linkSelectAll');
  if (allEl) allEl.checked = false;

  if (!targetMajorId) {
    area.innerHTML = '<div class="as-link-empty">当前处于「全部版本」模式，请先选择一个目标大版本再做关联</div>';
    return;
  }
  if (!sourceMajorId) {
    area.innerHTML = '<div class="as-link-empty">请选择来源大版本</div>';
    return;
  }
  if (targetMajorId === sourceMajorId) {
    area.innerHTML = '<div class="as-link-empty">来源大版本不能与目标大版本相同</div>';
    return;
  }
  area.innerHTML = '<div class="as-link-empty">正在加载来源需求…</div>';
  try {
    const data = await (await api(`/requirements/admin/link-options?source_major_version_id=${sourceMajorId}&target_major_version_id=${targetMajorId}`)).json();
    if (!data || data.length === 0) {
      area.innerHTML = '<div class="as-link-empty">来源版本暂无可关联需求</div>';
      return;
    }
    const canLinkCount = data.filter((x) => !x.already_linked).length;
    if (canLinkCount === 0) {
      area.innerHTML = '<div class="as-link-empty">来源版本需求均已存在于当前目标版本，无需重复关联</div>';
      return;
    }

    area.innerHTML = data.map((r) => {
      const sid = String(r.zentao_req_id || '').replace(/\D/g, '');
      const aiSlot = sid ? ` <span class="ai-result-slot" data-story-id="${sid}"></span>` : '';
      return `
      <label class="as-link-row${r.already_linked ? ' is-linked' : ''}">
        <input type="checkbox" class="link-req-check" value="${r.id}" ${r.already_linked ? 'disabled' : ''}>
        <span class="as-req-id">${escapeHtml(r.zentao_req_id || '')}</span>
        <span class="as-link-title">${escapeHtml(r.title || '')}${aiSlot}</span>
        <span class="as-link-meta">负责人 ${escapeHtml(r.owner_name || '未分配')} · 用例 ${Number(r.case_count || 0)}</span>
        ${r.already_linked ? '<span class="as-link-tag">已在目标版本</span>' : ''}
      </label>`;
    }).join('');
    window.OmniQAStoryAI?.refreshSlots?.(area);
  } catch (err) {
    area.innerHTML = '<div class="as-link-empty is-error">来源需求加载失败</div>';
    window.showMessage && window.showMessage(err.message || '来源需求加载失败', 'error');
  }
}

export function toggleLinkSelectAll(checked) {
  const items = document.querySelectorAll('.link-req-check');
  items.forEach((el) => {
    if (!el.disabled) el.checked = !!checked;
  });
}

export async function confirmLinkRequirements() {
  const targetMajorId = Number(document.getElementById('assignMajorSelect')?.value || 0);
  const sourceMajorId = Number(document.getElementById('linkSourceMajorSelect')?.value || 0);
  const copyStatus = !!document.getElementById('linkCopyStatus')?.checked;
  if (!targetMajorId) {
    window.showMessage && window.showMessage('请先选择目标大版本', 'error');
    return;
  }
  if (!sourceMajorId) {
    window.showMessage && window.showMessage('请先选择来源大版本', 'error');
    return;
  }

  const ids = Array.from(document.querySelectorAll('.link-req-check'))
    .filter((el) => el.checked && !el.disabled)
    .map((el) => Number(el.value));
  if (!ids.length) {
    window.showMessage && window.showMessage('请至少勾选一条需求', 'error');
    return;
  }

  try {
    const res = await api('/requirements/admin/link-major', {
      method: 'POST',
      headers: window.H,
      body: {
        target_major_version_id: targetMajorId,
        source_major_version_id: sourceMajorId,
        source_requirement_ids: ids,
        copy_status: copyStatus,
      },
    });
    const data = await res.json();
    const created = Number(data?.created_count || 0);
    const skipped = Number(data?.skipped_count || 0);
    const backendMsg = data?.message || '';
    if (created > 0) {
      window.showMessage && window.showMessage(backendMsg || `关联成功：新增 ${created} 条，跳过 ${skipped} 条重复需求`, 'success');
    } else {
      window.showMessage && window.showMessage(backendMsg || `未新增需求：所选需求均已存在（跳过 ${skipped} 条）`, 'error');
    }
    await loadAssignBoard();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '关联失败', 'error');
  }
}

window.OmniQAAssignTab = {
  activate: activateAssignTab,
  loadAssignBoard,
  loadAssignProgress,
  toggleAssignProgressPendingOnly,
  publishAssign,
  createZentaoTasks,
  updateZentaoTaskDates,
  toggleAssignSelectAll,
  toggleAssignRequirement,
  openAssignBatchOwners,
  setAssignOriginFilter,
  openAssignBatchResult,
  syncAssignRequirementsFromZentao,
  loadLinkCandidates,
  toggleLinkSelectAll,
  confirmLinkRequirements,
  toggleFinalTest,
  refreshFinalTestState,
};
window.toggleAssignProgressPendingOnly = toggleAssignProgressPendingOnly;
window.syncAssignRequirementsFromZentao = syncAssignRequirementsFromZentao;
window.toggleFinalTest = toggleFinalTest;
window.updateZentaoTaskDates = updateZentaoTaskDates;
window.toggleAssignSelectAll = toggleAssignSelectAll;
window.toggleAssignRequirement = toggleAssignRequirement;
window.openAssignBatchResult = openAssignBatchResult;
window.openAssignBatchOwners = openAssignBatchOwners;
