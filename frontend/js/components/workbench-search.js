import { api } from '../api.js';
import { escapeHtml, renderPreviewBtn } from '../utils.js?v=20261126-hc-1';

// 我的工作台全局搜索（2026-12-24，weave.css R37 .gs-*）：五个工作台共用顶部一个搜索框，切换工作台保留搜索词。
//   搜索词不受各工作台自己的版本 / 状态筛选影响：当前列表里命中的内容仍由该工作台渲染成可操作的卡片，
//   其余版本、其他软件的需求 / Bug / 任务 / 用例由 /workbench/search 返回，排成结果行，可预览或跳到所在工作台。
// 工作台接入：registerWorkbench(名称, { list, noun, kind, hits, render })
//   list   卡片容器 id；noun 列表内容的叫法；kind 列表内容对应的结果类别（requirements / bugs / tasks）
//   hits() 当前列表命中的 id 数组；render() 按 searching() 重画列表。列表自行重画后调用 renderSearchFrame(名称)。
// 本模块被多个工作台导入，?v= 必须全部一致，否则会出现两份状态。

const DEBOUNCE_MS = 250;
// 与后端 workbench_search_service._NUMBER 一致：b#33811 / Bug 33811 / r#7561 / 需求7561 / 任务 21311 / u#23449 / #7561
const NUMBER_RE = /^(?:(b(?:ug)?)|(r|s|req|story|需求)|(t|task|任务)|(u|c|case|用例))?\s*[#＃]?\s*(\d+)$/i;
const KINDS = ['requirements', 'bugs', 'tasks', 'cases'];
const KIND_LABEL = { requirements: '需求', bugs: 'Bug', tasks: '任务', cases: '用例' };
const spaced = (kind) => (kind === 'bugs' ? ' Bug' : KIND_LABEL[kind]); // 中文后接英文留空格
const BUG_STATUS = { active: ['激活', 'bad'], resolved: ['已解决', 'ok'], closed: ['已关闭', 'muted'] };
const TASK_STATUS = { wait: ['未开始', 'outline'], doing: ['进行中', 'info'], changed: ['进行中', 'info'], pause: ['已暂停', 'warn'], done: ['已完成', 'ok'], cancel: ['已取消', 'muted'], closed: ['已关闭', 'muted'] };
// 各工作台里最该先看到的结果排在最前
const ORDER = {
  'overall-test': ['bugs', 'requirements', 'tasks', 'cases'],
  task: ['tasks', 'requirements', 'bugs', 'cases'],
  review: ['requirements', 'cases', 'bugs', 'tasks'],
};
const TAB_BUTTON = { demand: 'workbenchDemandBtn', retest: 'workbenchRetestBtn', 'overall-test': 'workbenchOverallTestBtn', task: 'workbenchTaskBtn', review: 'workbenchReviewBtn' };

const benches = {};  // 名称 → 接入配置
let query = null;    // { text, terms, number, kind }；null = 未在搜索
let result = null;   // 当前搜索词的后端结果
let failure = '';
let timer = 0;
let request = null;

const $ = (id) => document.getElementById(id);
const softwareId = () => Number(window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0);
const activeTab = () => window.getWorkbenchVisibleSubtab?.() || 'demand';
const canOpen = (tab) => { const btn = $(TAB_BUTTON[tab]); return !!btn && !btn.classList.contains('hidden'); };

function parse(text) {
  const m = NUMBER_RE.exec(text);
  const kind = m ? ['bugs', 'requirements', 'tasks', 'cases'].find((_, i) => m[i + 1]) : ''; // 与 NUMBER_RE 的分组顺序对应
  return { text, terms: text.toLowerCase().split(/\s+/), number: m ? m[5] : '', kind: kind || '' };
}

// ── 命中判断（各工作台过滤自己的列表用） ─────────────────────
export const searching = () => !!query;

function hit(kind, code, title) {
  if (query.kind && query.kind !== kind) return false;
  if (query.number && String(code || '').includes(query.number)) return true;
  const text = String(title || '').toLowerCase();
  return !query.kind && !!text && query.terms.every((t) => text.includes(t));
}
const returned = (kind, id) => !!result?.[kind].items.some((row) => row.id === id);

/** 需求本身是否命中（编号 / 标题） */
export const requirementHit = (req) => hit('requirements', req.zentao_req_id, req.title) || returned('requirements', req.id);
export const bugHit = (bug) => hit('bugs', bug.bug_id, bug.zentao_bug_title || bug.bug_title) || returned('bugs', bug.id);
export const taskHit = (task) => hit('tasks', task.task_id, task.name) || returned('tasks', task.task_id);
export const caseHit = (item) => hit('cases', item.zentao_case_id, item.title);
/** 需求卡片是否显示：需求本身命中，或卡片内任一 Bug / 用例命中 */
export const cardHit = (req, bugs = [], cases = []) => requirementHit(req) || bugs.some(bugHit) || cases.some(caseHit);

// ── 结果行 ───────────────────────────────────────────────────
function mark(text) {
  const raw = String(text || '');
  const words = query.number ? [query.number] : query.terms;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return raw.split(re).map((part, i) => (i % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part))).join('');
}

const chip = (text, tone = '') => (text ? `<span class="mrc-chip${tone ? ` mrc-chip--${tone}` : ''}">${escapeHtml(text)}</span>` : '');
const versionChip = (row) => chip([row.software_id && row.software_id !== softwareId() ? row.software_name : '', row.major_version_name].filter(Boolean).join(' · '), 'info');
const who = (name) => (name && name.toLowerCase() !== 'closed' ? chip(`指派 ${name}`, 'outline') : '');

/** 需求能打开的工作台：优先当前所在的，其次需求工作台、审查工作台（审查不限负责人） */
function requirementTarget(req, tab) {
  if (!req?.major_version_id) return null;
  const able = { demand: req.in_workbench, retest: req.can_retest, review: true };
  const target = [tab, 'demand', 'review'].find((t) => able[t] && canOpen(t));
  return target ? { target, label: { demand: '需求卡片', retest: '复测卡片', review: '审查卡片' }[target] } : null;
}

function row(kind, i, { preview, code, title, meta, acts, req }) {
  return `<li class="gs-row">
    <button type="button" class="gs-main" data-gs="preview-${preview}" data-kind="${kind}" data-i="${i}" title="预览${KIND_LABEL[kind]}内容"><b>${mark(code)}</b><span>${mark(title) || '（未同步到标题）'}</span></button>
    <span class="gs-meta">${meta}</span>
    <span class="gs-acts">${acts.filter(Boolean).map(([action, label, target = '']) => `<button type="button" class="secondary gs-act" data-gs="${action}" data-kind="${kind}" data-i="${i}" data-target="${target}">${label}</button>`).join('')}</span>
    ${req ? `<span class="gs-from">所属需求 ${escapeHtml(req.req_id)} ${escapeHtml(req.title)}${renderPreviewBtn('story', req.zentao_id)}</span>` : ''}
  </li>`;
}

function openRequirementAct(req, tab, prefix = '打开') {
  const to = requirementTarget(req, tab);
  return to && ['open-req', `${prefix}${to.label}`, to.target];
}

const ROWS = {
  requirements: (r, i, tab) => row('requirements', i, {
    preview: 'story', code: r.req_id, title: r.title,
    meta: versionChip(r) + (r.owner_name ? chip(r.owner_name, 'outline') : chip('未分配', 'muted')) + (r.test_completed ? chip('测试已完成', 'ok') : chip('未完成测试', 'warn')),
    acts: [openRequirementAct(r, tab)],
  }),
  bugs: (b, i, tab) => {
    const [label, tone] = b.deleted ? ['禅道已删除', 'bad'] : (BUG_STATUS[b.status] || [b.status, '']);
    return row('bugs', i, {
      preview: 'bug', code: b.bug_id, title: b.title, req: b.requirement,
      meta: versionChip(b) + chip(label, tone) + who(b.assigned_to),
      acts: [
        tab !== 'overall-test' && openRequirementAct(b.requirement, tab, '所属'),
        canOpen('overall-test') && ['open-bug', tab === 'overall-test' ? '在列表中打开' : '在测试工作台查看'],
      ],
    });
  },
  tasks: (t, i, tab) => {
    const [label, tone] = TASK_STATUS[t.status] || [t.status, ''];
    return row('tasks', i, {
      preview: 'task', code: `#${t.id}`, title: t.title, req: t.requirement,
      meta: versionChip(t) + chip(label, tone) + who(t.assigned_to),
      acts: [t.mine && canOpen('task') && ['open-task', '打开任务卡片'], openRequirementAct(t.requirement, tab, '所属')],
    });
  },
  cases: (c, i, tab) => row('cases', i, {
    preview: 'case', code: c.case_id, title: c.title, req: c.requirement,
    meta: versionChip(c), acts: [openRequirementAct(c.requirement, tab, '所属')],
  }),
};

// ── 结果区：插在当前工作台列表的前后 ─────────────────────────
function frameOf(list) {
  const beside = (cls, where) => {
    let el = list.parentElement.querySelector(`:scope > .${cls}`);
    if (!el) { el = document.createElement('div'); el.className = cls; list[where](el); }
    return el;
  };
  return { head: beside('gs-head', 'before'), more: beside('gs-more', 'after') };
}

const listHead = (title, count, note = '') => `<h3 class="gs-h">${escapeHtml(title)}<span class="n">${count}</span>${note ? `<small>${escapeHtml(note)}</small>` : ''}</h3>`;

export function renderSearchFrame(name) {
  const bench = benches[name];
  const list = bench && $(bench.list);
  if (!list) return;
  const panel = list.parentElement;
  if (!query) {
    if (!panel.classList.contains('is-searching')) return;
    panel.classList.remove('is-searching');
    list.classList.remove('gs-none');
    const { head, more } = frameOf(list);
    head.remove();
    more.remove();
    window.scheduleWorkbenchViewportResize?.();
    return;
  }
  const { head, more } = frameOf(list);
  const shown = new Set(bench.hits());
  panel.classList.add('is-searching');
  list.classList.toggle('gs-none', !shown.size);

  const groups = Object.fromEntries(KINDS.map((kind) => {
    const all = result?.[kind].items || [];
    const rows = all.map((item, i) => [item, i]).filter(([item]) => kind !== bench.kind || !shown.has(item.id));
    const others = result ? Math.max(result[kind].total - (all.length - rows.length), rows.length) : 0;
    // 列表里的卡片可能因其中的 Bug / 用例命中，不在后端的同类结果里，所以总数 = 列表命中 + 其余
    return [kind, { rows, others, total: others + (kind === bench.kind ? shown.size : 0) }];
  }));
  const order = ORDER[name] || KINDS;
  const total = order.reduce((n, kind) => n + groups[kind].total, 0);
  const status = failure
    ? `<span class="gs-fail">其他版本搜索失败：${escapeHtml(failure)}</span><button type="button" class="secondary gs-act" data-gs="retry">重试</button>`
    : !result ? '<span class="gs-spin" aria-hidden="true"></span>正在搜索全部版本…'
      : total ? `<span>找到</span>${order.filter((kind) => groups[kind].total).map((kind) => `<button type="button" class="gs-jump" data-gs="jump" data-kind="${kind}"><b>${groups[kind].total}</b> 个${spaced(kind)}</button>`).join('')}`
        : '没有找到匹配的需求、Bug、任务或用例';
  head.innerHTML = `<div class="gs-status"><span role="status">${status}</span>
      <button type="button" class="secondary gs-act" data-gs="clear">退出搜索</button></div>
    ${shown.size ? listHead(`当前列表中的${bench.noun}`, shown.size, '可直接操作') : ''}`;
  more.innerHTML = !result ? '' : total ? order.filter((kind) => groups[kind].rows.length).map((kind) => {
    const { rows, others } = groups[kind];
    const title = kind === bench.kind && shown.size ? `其他${spaced(kind)}` : KIND_LABEL[kind];
    return `<section data-gs-kind="${kind}">${listHead(title, others, others > rows.length ? `仅显示最相关的 ${rows.length} 条，补充关键词可缩小范围` : '')}
      <ul class="gs-list">${rows.map(([item, i]) => ROWS[kind](item, i, name)).join('')}</ul></section>`;
  }).join('') : '<div class="gs-empty">可以换用编号（如 7561、b#33811），或减少关键词再试。刚在禅道新建的内容需要先同步到本平台。</div>';
  window.scheduleWorkbenchViewportResize?.();
}

function refresh(name) {
  if (!benches[name]) return;
  benches[name].render();
  renderSearchFrame(name); // 列表正在加载、未重画时也要更新结果区
}

export function registerWorkbench(name, bench) {
  benches[name] = bench;
}

/** 切换工作台后，把同一搜索词套用到新的工作台 */
function onSubtab(name) {
  if (query) refresh(name);
}

// ── 搜索流程 ─────────────────────────────────────────────────
async function fetchResult() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const own = query;
  failure = '';
  try {
    const params = new URLSearchParams({ q: own.text });
    if (softwareId()) params.set('software_id', softwareId());
    const data = await (await api(`/workbench/search?${params}`, { signal: controller.signal })).json();
    if (query !== own || controller.signal.aborted) return;
    result = data;
  } catch (err) {
    if (query !== own || controller.signal.aborted) return;
    failure = err?.message || '未知错误';
  }
  refresh(activeTab());
}

function run() {
  const text = $('workbenchSearchInput').value.trim();
  $('workbenchSearchClear').hidden = !text;
  if (text === (query?.text || '')) return;
  clearTimeout(timer);
  request?.abort();
  query = text ? parse(text) : null;
  result = null;
  failure = '';
  // 退出搜索时，搜索期间去过的工作台都要恢复原样
  if (query) refresh(activeTab());
  else Object.keys(benches).filter((name) => $(benches[name].list)?.parentElement.classList.contains('is-searching')).forEach(refresh);
  if (query) timer = setTimeout(fetchResult, DEBOUNCE_MS);
}

export function clearSearch() {
  const input = $('workbenchSearchInput');
  if (!input || (!input.value && !query)) return;
  input.value = '';
  run();
}

// ── 跳转 ─────────────────────────────────────────────────────
/** 滚动到刚加载出来的内容。工作台容器高度有过渡、卡片还在补数据，只滚一次会落空：
 *  反复对准直到位置稳定；用户自己开始滚动或操作就停。 */
export function scrollToWhenSettled(el) {
  const abort = new AbortController();
  ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((type) => window.addEventListener(type, () => abort.abort(), { passive: true, signal: abort.signal }));
  const deadline = Date.now() + 3500;
  let calm = 0;
  const step = () => {
    if (abort.signal.aborted || !el.isConnected) return;
    const tall = el.offsetHeight > window.innerHeight * 0.6; // 高卡片对齐标题，留出吸顶标题栏
    const before = el.getBoundingClientRect().top;
    el.style.scrollMarginTop = '200px';
    el.scrollIntoView({ behavior: 'instant', block: tall ? 'start' : 'center' });
    el.style.scrollMarginTop = '';
    calm = Math.abs(el.getBoundingClientRect().top - before) < 2 ? calm + 1 : 0;
    if (calm < 6 && Date.now() < deadline) setTimeout(step, 100);
    else abort.abort();
  };
  step();
}

async function useSoftware(item) {
  if (!item.software_id || item.software_id === softwareId()) return;
  const select = $('softwareSwitch');
  select.value = String(item.software_id);
  if (Number(select.value) !== item.software_id) {
    select.value = String(softwareId());
    throw new Error(`软件「${item.software_name}」当前不可选`);
  }
  await window.onSoftwareChange();
  window.showMessage?.(`已切换到软件「${item.software_name}」`, 'success');
}

function selectMajor(id, item) {
  const select = $(id);
  if (![...select.options].some((o) => Number(o.value) === item.major_version_id)) throw new Error(`版本 ${item.major_version_name} 当前不可选`);
  select.value = String(item.major_version_id);
}

/** 定位到卡片并闪一下边框 */
function reveal(card, missing) {
  if (!card) { window.showMessage?.(missing, 'info'); return; }
  card.open = true;
  scrollToWhenSettled(card);
  window.OmniQASSE?.pulseBoundaryGlow?.(card, 'blue');
}

const OPENERS = {
  async demand(req, bugNumber) {
    const mine = $('mineAssignedToMe');
    if (mine) mine.checked = false;
    window.updateFinalTagFilter?.('reset');
    const bugSelector = bugNumber ? `.mrc-bug:has(.zt-bug-slot[data-zt-bug-id="${bugNumber}"])` : '';
    const el = await window.OmniQATaskWorkbenchTab.jumpToLinkedRequirement(req.id, req.major_version_id, bugSelector);
    if (el?.classList.contains('mrc-bug')) {
      el.classList.add('gs-found');
      setTimeout(() => el.classList.remove('gs-found'), 3200);
    }
  },
  async retest(req) {
    await window.switchWorkbenchSubtab('retest', { load: false });
    $('retestDisplayMode').value = 'version';
    selectMajor('retestMajorSelect', req);
    window.OmniQARetestTab.setRetestFilter('all');
    await window.OmniQARetestTab.loadRetest();
    reveal(document.querySelector(`.retest-req-card[data-req-id="${req.id}"]`), '该需求当前不在你的复测列表中');
  },
  async review(req) {
    await window.switchWorkbenchSubtab('review', { load: false });
    selectMajor('reviewMajorSelect', req);
    $('reviewSearchInput').value = '';
    await window.OmniQAReviewTab.loadReviewWorkbench();
    reveal(document.querySelector(`.review-req-card[data-req-id="${req.id}"]`), '该需求当前不在审查列表中');
  },
};

async function openRequirement(req, target, bugNumber) {
  clearSearch(); // 留着搜索词会把目标以外的卡片都过滤掉，看不到上下文
  await useSoftware(req);
  await OPENERS[target](req, bugNumber);
}

async function openTask(task) {
  clearSearch();
  await window.switchWorkbenchSubtab('task', { load: false });
  window.OmniQATaskWorkbenchTab.taskWorkbenchHideClosedChanged(false);
  window.OmniQATaskWorkbenchTab.taskWorkbenchFilterChanged('all');
  await window.OmniQATaskWorkbenchTab.loadTaskWorkbench();
  reveal(document.querySelector(`.task-card[data-task-id="${task.id}"]`), '该任务当前不在你的任务列表中');
}

async function openInTestWorkbench(bug) {
  clearSearch();
  await useSoftware(bug);
  await window.switchWorkbenchSubtab('overall-test', { load: false });
  selectMajor('s5MajorSelect', bug);
  window.fillMinorSelectByMajor?.('s5MajorSelect', 's5MinorSelect');
  document.querySelectorAll('#s5FilterBar input[type="checkbox"]').forEach((box) => { box.checked = false; });
  $('s5FilterStatusDeleted').checked = bug.deleted;
  $('s5FilterKeyword').value = bug.bug_id;
  await window.applyS5Filters();
}

function onAction(btn) {
  const { gs, kind, i, target } = btn.dataset;
  const item = result?.[kind]?.items[i];
  switch (gs) {
    case 'clear': clearSearch(); $('workbenchSearchInput').focus(); return null;
    case 'retry': failure = ''; renderSearchFrame(activeTab()); return fetchResult();
    case 'jump': {
      const bench = benches[activeTab()];
      const list = $(bench.list);
      const inList = kind === bench.kind && !list.classList.contains('gs-none');
      return scrollToWhenSettled(inList ? list.parentElement.querySelector(':scope > .gs-head .gs-h') : list.parentElement.querySelector(`[data-gs-kind="${kind}"] .gs-h`));
    }
    case 'preview-story': return window.OmniQAPreview?.openStory(item.zentao_id);
    case 'preview-bug': return window.OmniQAPreview?.openBug(item.zentao_id);
    case 'preview-task': return window.OmniQAPreview?.openTask(item.id);
    case 'preview-case': return window.OmniQAPreview?.openTestcase(item.zentao_id);
    case 'open-req': return openRequirement(kind === 'requirements' ? item : item.requirement, target, kind === 'bugs' ? item.zentao_id : '');
    case 'open-bug': return openInTestWorkbench(item);
    case 'open-task': return openTask(item);
    default: return null;
  }
}

const input = $('workbenchSearchInput');
if (input) {
  input.addEventListener('input', (e) => { if (!e.isComposing) run(); });
  input.addEventListener('compositionend', run); // 拼音选词过程中不搜索
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && input.value) { e.preventDefault(); clearSearch(); }
  });
  $('workbenchSearchClear').addEventListener('click', () => { clearSearch(); input.focus(); });
  $('tab-mine').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-gs]');
    if (btn) Promise.resolve(onAction(btn)).catch((err) => window.showMessage?.(err?.message || '跳转失败', 'error'));
  });
  // 「/」聚焦搜索框；正在输入或有弹窗时不拦截
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if ($('tab-mine').classList.contains('hidden')) return;
    if ([...document.querySelectorAll('[aria-modal="true"]')].some((el) => el.getClientRects().length)) return;
    e.preventDefault();
    input.focus({ preventScroll: true });
    input.select();
    input.scrollIntoView({ block: 'nearest' });
  });
}

window.OmniQAWorkbenchSearch = { clearSearch, onSubtab };
