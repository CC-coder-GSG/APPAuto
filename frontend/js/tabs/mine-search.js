import { api } from '../api.js';
import { escapeHtml, renderPreviewBtn } from '../utils.js?v=20261126-hc-1';

// 需求工作台的全局搜索（2026-12-24，weave.css R37 .gs-*）。
//   搜索词不受「查看 / 大版本 / 指派给我的」影响：当前列表里命中的需求仍是可操作的卡片（mine.js 渲染），
//   其余版本、其他软件和全部 Bug 由 /workbench/search 返回，排成结果行，可预览或跳到所在位置。
//   initMineSearch({ render, currentIds }) 由 mine.js 调用；render(preserve) 重画卡片区。

const DEBOUNCE_MS = 250;
// 与后端 workbench_search_service._NUMBER 一致：b#33811 / Bug 33811 / r#7561 / 需求7561 / #7561
const NUMBER_RE = /^(?:(b(?:ug)?)|(r|s|req|story|需求))?\s*[#＃]?\s*(\d+)$/i;
const BUG_STATUS = { active: ['激活', 'bad'], resolved: ['已解决', 'ok'], closed: ['已关闭', 'muted'] };

let hooks = null;
let query = null;    // { text, terms, number, kind }；null = 未在搜索
let result = null;   // 当前搜索词的后端结果
let failure = '';
let timer = 0;
let request = null;

const $ = (id) => document.getElementById(id);
const softwareId = () => Number(window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0);

function parse(text) {
  const m = NUMBER_RE.exec(text);
  return { text, terms: text.toLowerCase().split(/\s+/), number: m ? m[3] : '', kind: m?.[1] ? 'bug' : m?.[2] ? 'story' : '' };
}

export const searching = () => !!query;

/** 需求本身是否命中（编号 / 标题） */
export function requirementHit(req) {
  if (!query || query.kind === 'bug') return false;
  if (result?.requirements.items.some((r) => r.id === req.id)) return true;
  if (query.number && String(req.zentao_req_id || '').includes(query.number)) return true;
  const title = String(req.title || '').toLowerCase();
  return !query.kind && query.terms.every((t) => title.includes(t));
}

/** 需求卡片是否显示：需求本身命中，或卡片内任一 Bug 命中 */
export function cardHit(req, bugs) {
  if (requirementHit(req)) return true;
  if (query.kind === 'story') return false;
  return bugs.some((b) => {
    if (query.number && String(b.bug_id || '').includes(query.number)) return true;
    const title = String(b.zentao_bug_title || '').toLowerCase();
    return !query.kind && !!title && query.terms.every((t) => title.includes(t));
  });
}

// ── 渲染 ─────────────────────────────────────────────────────
function mark(text) {
  const raw = String(text || '');
  const words = query.number ? [query.number] : query.terms;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return raw.split(re).map((part, i) => (i % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part))).join('');
}

const chip = (text, tone = '') => (text ? `<span class="mrc-chip${tone ? ` mrc-chip--${tone}` : ''}">${escapeHtml(text)}</span>` : '');
const versionChip = (row) => chip([row.software_id !== softwareId() ? row.software_name : '', row.major_version_name].filter(Boolean).join(' · '), 'info');
const act = (action, index, text) => `<button type="button" class="secondary gs-act" data-gs="${action}" data-i="${index}">${text}</button>`;
const canOpenTestWorkbench = () => { const btn = $('workbenchOverallTestBtn'); return !!btn && !btn.classList.contains('hidden'); };

function requirementRow(r, i) {
  return `<li class="gs-row">
    <button type="button" class="gs-main" data-gs="preview-story" data-i="${i}" title="预览需求内容"><b>${mark(r.req_id)}</b><span>${mark(r.title)}</span></button>
    <span class="gs-meta">${versionChip(r)}${r.owner_name ? chip(r.owner_name, 'outline') : chip('未分配', 'muted')}${r.test_completed ? chip('测试已完成', 'ok') : chip('未完成测试', 'warn')}</span>
    <span class="gs-acts">${r.in_workbench ? act('open-req', i, '打开需求卡片') : ''}</span>
  </li>`;
}

function bugRow(b, i) {
  const [label, tone] = b.deleted ? ['禅道已删除', 'bad'] : (BUG_STATUS[b.status] || [b.status, '']);
  const req = b.requirement;
  return `<li class="gs-row">
    <button type="button" class="gs-main" data-gs="preview-bug" data-i="${i}" title="预览 Bug 内容"><b>${mark(b.bug_id)}</b><span>${mark(b.title) || '（未同步到标题）'}</span></button>
    <span class="gs-meta">${versionChip(b)}${chip(label, tone)}${b.assigned_to && b.assigned_to.toLowerCase() !== 'closed' ? chip(`指派 ${b.assigned_to}`, 'outline') : ''}</span>
    <span class="gs-acts">${req?.in_workbench ? act('open-bug-req', i, '打开所属需求') : ''}${canOpenTestWorkbench() ? act('open-bug', i, '在测试工作台查看') : ''}</span>
    ${req ? `<span class="gs-from">所属需求 ${escapeHtml(req.req_id)} ${escapeHtml(req.title)}${renderPreviewBtn('story', req.zentao_id)}</span>` : ''}
  </li>`;
}

const listHead = (title, count, note = '') => `<h3 class="gs-h">${escapeHtml(title)}<span class="n">${count}</span>${note ? `<small>${escapeHtml(note)}</small>` : ''}</h3>`;
const limitNote = (part) => (part.total > part.items.length ? `仅显示最相关的 ${part.items.length} 条，补充关键词可缩小范围` : '');

/** 搜索结果的头部和结果行；cards = 卡片区当前命中的数量 */
export function renderSearchFrame(cards) {
  const panel = $('mineCards')?.parentElement;
  const head = $('mineSearchHead');
  const more = $('mineSearchMore');
  if (!head || !more) return;
  panel.classList.toggle('is-searching', !!query);
  panel.classList.toggle('no-cards', !!query && !cards);
  if (!query) { head.innerHTML = ''; more.innerHTML = ''; return; }
  const inView = hooks.currentIds();
  const reqs = result ? result.requirements.items.map((r, i) => [r, i]).filter(([r]) => !inView.has(r.id)) : [];
  const bugs = result?.bugs.items || [];
  const bugTotal = result?.bugs.total || 0;
  const otherReqTotal = result ? Math.max(result.requirements.total - (result.requirements.items.length - reqs.length), reqs.length) : 0;
  const reqTotal = cards + otherReqTotal; // 卡片可能因其中的 Bug 命中，不在后端的需求结果里
  const status = failure
    ? `<span class="gs-fail">其他版本搜索失败：${escapeHtml(failure)}</span><button type="button" class="secondary gs-act" data-gs="retry">重试</button>`
    : !result ? '<span class="gs-spin" aria-hidden="true"></span>正在搜索全部版本…'
      : reqTotal + bugTotal ? `找到 <b>${reqTotal}</b> 个需求、<b>${bugTotal}</b> 个 Bug` : '没有找到匹配的需求或 Bug';
  head.innerHTML = `<div class="gs-status"><span role="status">${status}</span>
      <button type="button" class="secondary gs-act" data-gs="clear">退出搜索</button></div>
    ${cards ? listHead('当前列表中的需求', cards, '可直接展开操作') : ''}`;
  more.innerHTML = result ? `
    ${reqs.length ? `${listHead(cards ? '其他版本的需求' : '需求', otherReqTotal, limitNote(result.requirements))}<ul class="gs-list">${reqs.map(([r, i]) => requirementRow(r, i)).join('')}</ul>` : ''}
    ${bugs.length ? `${listHead('Bug', bugTotal, limitNote(result.bugs))}<ul class="gs-list">${bugs.map(bugRow).join('')}</ul>` : ''}
    ${!reqTotal && !bugTotal ? '<div class="gs-empty">可以换用编号（如 7561、b#33811），或减少关键词再试。刚在禅道新建的内容需要先同步到本平台。</div>' : ''}` : '';
  window.scheduleWorkbenchViewportResize?.();
}

// ── 搜索流程 ─────────────────────────────────────────────────
async function fetchResult() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const own = query;
  failure = '';
  try {
    const data = await (await api(`/workbench/search?q=${encodeURIComponent(own.text)}&software_id=${softwareId() || ''}`.replace(/&software_id=$/, ''), { signal: controller.signal })).json();
    if (query !== own || controller.signal.aborted) return;
    result = data;
  } catch (err) {
    if (query !== own || controller.signal.aborted) return;
    failure = err?.message || '未知错误';
  }
  hooks.render(true); // 只增减卡片，不打断正在展开的卡片
}

function run() {
  const text = $('mineSearchInput').value.trim();
  $('mineSearchClear').hidden = !text;
  if (text === (query?.text || '')) return;
  clearTimeout(timer);
  request?.abort();
  query = text ? parse(text) : null;
  result = null;
  failure = '';
  hooks.render(false);
  if (query) timer = setTimeout(fetchResult, DEBOUNCE_MS);
}

export function clearMineSearch() {
  const input = $('mineSearchInput');
  if (!input || !input.value && !query) return;
  input.value = '';
  run();
}

// ── 跳转 ─────────────────────────────────────────────────────
async function useSoftware(row) {
  if (!row.software_id || row.software_id === softwareId()) return;
  const select = $('softwareSwitch');
  select.value = String(row.software_id);
  if (Number(select.value) !== row.software_id) throw new Error(`软件「${row.software_name}」当前不可选`);
  await window.onSoftwareChange();
  window.showMessage?.(`已切换到软件「${row.software_name}」`, 'success');
}

async function openRequirement(req, bugNumber = '') {
  clearMineSearch();
  const mine = $('mineAssignedToMe');
  if (mine) mine.checked = false;
  window.updateFinalTagFilter?.('reset');
  await useSoftware(req);
  const bugSelector = bugNumber ? `.mrc-bug:has(.zt-bug-slot[data-zt-bug-id="${bugNumber}"])` : '';
  const bug = await window.OmniQATaskWorkbenchTab.jumpToLinkedRequirement(req.id, req.major_version_id, bugSelector);
  if (bug?.classList.contains('mrc-bug')) {
    bug.classList.add('gs-found');
    setTimeout(() => bug.classList.remove('gs-found'), 3200);
  }
}

async function openInTestWorkbench(bug) {
  clearMineSearch();
  await useSoftware(bug);
  await window.switchWorkbenchSubtab('overall-test', { load: false });
  const major = $('s5MajorSelect');
  major.value = String(bug.major_version_id);
  window.fillMinorSelectByMajor?.('s5MajorSelect', 's5MinorSelect');
  document.querySelectorAll('#s5FilterBar input[type="checkbox"]').forEach((box) => { box.checked = false; });
  $('s5FilterStatusDeleted').checked = bug.deleted;
  $('s5FilterKeyword').value = bug.bug_id;
  await window.applyS5Filters();
}

function onAction(btn) {
  const { gs, i } = btn.dataset;
  const req = result?.requirements.items[i];
  const bug = result?.bugs.items[i];
  switch (gs) {
    case 'clear': clearMineSearch(); $('mineSearchInput').focus(); return null;
    case 'retry': failure = ''; renderSearchFrame(hooks.count()); return fetchResult();
    case 'preview-story': return window.OmniQAPreview?.openStory(req.zentao_id);
    case 'preview-bug': return window.OmniQAPreview?.openBug(bug.zentao_id);
    case 'open-req': return openRequirement(req);
    case 'open-bug-req': return openRequirement(bug.requirement, bug.zentao_id);
    case 'open-bug': return openInTestWorkbench(bug);
    default: return null;
  }
}

export function initMineSearch(options) {
  hooks = options;
  const input = $('mineSearchInput');
  if (!input) return;
  input.addEventListener('input', (e) => { if (!e.isComposing) run(); });
  input.addEventListener('compositionend', run); // 拼音选词过程中不搜索
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing && input.value) { e.preventDefault(); clearMineSearch(); }
  });
  $('mineSearchClear').addEventListener('click', () => { clearMineSearch(); input.focus(); });
  input.closest('.workbench-panel-inner').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-gs]');
    if (btn) Promise.resolve(onAction(btn)).catch((err) => window.showMessage?.(err?.message || '跳转失败', 'error'));
  });
  // 「/」聚焦搜索框；正在输入或有弹窗时不拦截
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (!window.isWorkbenchSubtabActive?.('demand')) return;
    if ([...document.querySelectorAll('[aria-modal="true"]')].some((el) => el.getClientRects().length)) return;
    e.preventDefault();
    input.focus();
    input.select();
  });
}
