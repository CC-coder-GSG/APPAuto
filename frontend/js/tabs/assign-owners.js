// 任务分配台 · 多人负责（2026-12-17）
// 负责人单元格 + 多选浮层：可选多人，第一位为主负责人；发布后每位负责人各自生成一条禅道子任务。
// 草稿（未发布的负责人修改）保存在 drafts 里，由 assign.js 读取组装发布请求。
import { escapeHtml } from '../utils.js?v=20261126-hc-1';

const h = (v) => escapeHtml(String(v ?? ''));
const drafts = new Map(); // reqId -> number[]
let picker = null;        // { el, reqIds, ids, anchor, onChange }

const users = () => window.users || window.OmniQAState?.users || [];
const userById = (id) => users().find((u) => Number(u.id) === Number(id));
const nameOf = (id) => {
  const u = userById(id);
  return u ? (u.display_name || u.username) : `账号 #${id}`;
};
const initial = (id) => (nameOf(id) || '?').trim().slice(0, 1).toUpperCase();
// 头像底色按 id 稳定取色，便于在多行里认人
const TONES = ['#4f46e5', '#0e7490', '#b45309', '#be185d', '#15803d', '#7c3aed', '#0369a1', '#a16207'];
const tone = (id) => TONES[Math.abs(Number(id) || 0) % TONES.length];

export function avatarHtml(id, extra = '') {
  return `<span class="as-av${extra}" style="--av:${tone(id)}" aria-hidden="true">${h(initial(id))}</span>`;
}

const sameList = (a, b) => a.length === b.length && a.every((v, i) => Number(v) === Number(b[i]));

export function savedOwnerIds(req) {
  if (Array.isArray(req?.owner_ids)) return req.owner_ids.map(Number);
  return req?.owner_id ? [Number(req.owner_id)] : [];
}

export function ownerIdsFor(req) {
  const d = drafts.get(Number(req.id));
  return d ? [...d] : savedOwnerIds(req);
}

export function isOwnerDirty(req) {
  const d = drafts.get(Number(req.id));
  return !!d && !sameList(d, savedOwnerIds(req));
}

export function resetOwnerDrafts() {
  drafts.clear();
  closeOwnerPicker();
}

// 重新加载后丢掉已与服务端一致的草稿、以及已不存在的需求的草稿
export function pruneOwnerDrafts(reqs) {
  const byId = new Map((reqs || []).map((r) => [Number(r.id), r]));
  for (const [id, ids] of drafts) {
    const r = byId.get(id);
    if (!r || sameList(ids, savedOwnerIds(r))) drafts.delete(id);
  }
}

function setDraft(req, ids) {
  if (sameList(ids, savedOwnerIds(req))) drafts.delete(Number(req.id));
  else drafts.set(Number(req.id), [...ids]);
}

export function renderOwnerCell(req) {
  const ids = ownerIdsFor(req);
  const dirty = isOwnerDirty(req);
  const label = `负责人：${ids.length ? ids.map(nameOf).join('、') : '未分配'}${dirty ? '（未发布）' : ''}`;
  let body;
  if (!ids.length) {
    body = '<span class="as-owners-empty"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>分配负责人</span>';
  } else if (ids.length === 1) {
    body = `${avatarHtml(ids[0])}<span class="as-owners-name">${h(nameOf(ids[0]))}</span>`;
  } else {
    const stack = ids.slice(0, 3).map((id, i) => avatarHtml(id, i === 0 ? ' is-lead' : '')).join('');
    body = `<span class="as-av-stack">${stack}</span><span class="as-owners-name">${h(nameOf(ids[0]))}<em>等 ${ids.length} 人</em></span>`;
  }
  return `<button type="button" class="as-owners${dirty ? ' is-dirty' : ''}${ids.length ? '' : ' is-empty'}" data-owner-req="${Number(req.id)}" aria-haspopup="dialog" aria-label="${h(label)}" title="${h(label)}">${body}${dirty ? '<i class="as-owners-dot" aria-hidden="true"></i>' : ''}<svg class="as-owners-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m5 6 3 3 3-3"/></svg></button>`;
}

// ── 浮层 ──
function candidates(keepIds) {
  const keep = new Set(keepIds.map(Number));
  return users()
    .filter((u) => u.is_active !== false || keep.has(Number(u.id)))
    .filter((u) => !u.left_at || keep.has(Number(u.id)))
    .sort((a, b) => (Number(!!b.is_team_member) - Number(!!a.is_team_member))
      || String(a.display_name || a.username).localeCompare(String(b.display_name || b.username), 'zh-Hans-CN'));
}

function renderPicker() {
  if (!picker) return;
  const { el, ids, reqIds } = picker;
  const batch = reqIds.length > 1;
  const query = (el.querySelector('.as-op-search')?.value || '').trim().toLowerCase();
  const chosen = new Set(ids);
  const list = candidates(ids).filter((u) => !query
    || `${u.display_name || ''} ${u.username || ''} ${u.zentao_account || ''}`.toLowerCase().includes(query));
  el.querySelector('.as-op-sub').textContent = batch
    ? `批量设置所选 ${reqIds.length} 个需求 · 第一位为主负责人`
    : '可多选 · 第一位为主负责人';
  el.querySelector('.as-op-selected').innerHTML = ids.length ? ids.map((id, i) => `
    <span class="as-op-chip${i === 0 ? ' is-lead' : ''}">
      ${avatarHtml(id)}<span class="as-op-chip-name">${h(nameOf(id))}</span>
      ${i === 0 ? '<b class="as-op-lead">主负责</b>' : `<button type="button" class="as-op-mini" data-op-lead="${id}" title="设为主负责人" aria-label="把 ${h(nameOf(id))} 设为主负责人"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/></svg></button>`}
      <button type="button" class="as-op-mini" data-op-remove="${id}" title="移除" aria-label="移除 ${h(nameOf(id))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
    </span>`).join('') : '<span class="as-op-none">尚未选择负责人，发布后需求为「未分配」</span>';
  el.querySelector('.as-op-list').innerHTML = list.length ? list.map((u) => {
    const on = chosen.has(Number(u.id));
    const order = ids.indexOf(Number(u.id));
    return `<button type="button" role="option" class="as-op-opt${on ? ' is-on' : ''}" aria-selected="${on}" data-op-user="${Number(u.id)}">
      <span class="as-op-check" aria-hidden="true">${on ? (order === 0 ? '主' : order + 1) : ''}</span>
      ${avatarHtml(u.id)}
      <span class="as-op-opt-name">${h(window.userPickLabel ? window.userPickLabel(u) : (u.display_name || u.username))}</span>
      ${u.zentao_account ? `<span class="as-op-opt-acc">${h(u.zentao_account)}</span>` : '<span class="as-op-opt-warn" title="未绑定禅道账号，无法为其创建禅道子任务">未绑禅道</span>'}
    </button>`;
  }).join('') : '<div class="as-op-empty">没有匹配的人员</div>';
  el.querySelector('[data-op-count]').textContent = ids.length > 1 ? `${ids.length} 人负责，将各自生成禅道子任务` : '每位负责人发布后各自生成禅道子任务';
}

function position() {
  if (!picker) return;
  const { el, anchor } = picker;
  const r = anchor.getBoundingClientRect();
  if (r.bottom < 0 || r.top > window.innerHeight) { closeOwnerPicker(); return; }
  const width = Math.min(340, window.innerWidth - 24);
  el.style.width = `${width}px`;
  el.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - width - 12))}px`;
  // 上下哪边空间大放哪边，并把高度限制在可用空间内，保证底部「完成」按钮始终可见
  const spaceBelow = window.innerHeight - r.bottom - 18;
  const spaceAbove = r.top - 18;
  el.style.maxHeight = '';
  const natural = el.offsetHeight;
  const up = natural > spaceBelow && spaceAbove > spaceBelow;
  const room = Math.max(200, up ? spaceAbove : spaceBelow);
  el.style.maxHeight = `${Math.min(460, room)}px`;
  const height = el.offsetHeight;
  el.style.top = `${up ? r.top - height - 6 : r.bottom + 6}px`;
  el.classList.toggle('is-up', up);
}

function commit() {
  if (!picker) return;
  const reqs = (window.assignReqs || []).filter((r) => picker.reqIds.includes(Number(r.id)));
  reqs.forEach((r) => setDraft(r, picker.ids));
  picker.onChange?.(picker.reqIds);
  // 行重绘会替换掉触发按钮，重新找回锚点，浮层才能继续跟随
  if (picker && !picker.anchor.isConnected) {
    const fresh = document.querySelector(picker.anchorSelector);
    if (fresh) { picker.anchor = fresh; fresh.setAttribute('aria-expanded', 'true'); }
  }
}

export function closeOwnerPicker() {
  if (!picker) return;
  const { el, anchor } = picker;
  picker = null;
  el.remove();
  anchor?.setAttribute?.('aria-expanded', 'false');
}

/**
 * 打开负责人浮层。reqIds 为单个需求或批量（所选需求），onChange(reqIds) 在每次修改后回调用于重绘行。
 */
export function openOwnerPicker(anchor, reqIds, onChange) {
  closeOwnerPicker();
  const reqs = (window.assignReqs || []).filter((r) => reqIds.includes(Number(r.id)));
  if (!reqs.length) return;
  // 批量时：所选需求负责人一致就以它为起点，否则从空开始
  const first = ownerIdsFor(reqs[0]);
  const ids = reqs.every((r) => sameList(ownerIdsFor(r), first)) ? first : [];
  const el = document.createElement('div');
  el.className = 'as-op';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', '设置负责人');
  el.innerHTML = `
    <div class="as-op-head"><strong>负责人</strong><span class="as-op-sub"></span></div>
    <div class="as-op-selected"></div>
    <div class="as-op-search-wrap"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" class="as-op-search x-native" placeholder="搜索姓名 / 账号" aria-label="搜索负责人"></div>
    <div class="as-op-list" role="listbox" aria-multiselectable="true" aria-label="可选人员"></div>
    <div class="as-op-foot"><span class="as-op-hint" data-op-count></span><button type="button" class="secondary" data-op-clear>清空</button><button type="button" data-op-done>完成</button></div>`;
  document.body.appendChild(el);
  const anchorSelector = anchor.id ? `#${anchor.id}` : `.as-owners[data-owner-req="${reqs[0].id}"]`;
  picker = { el, reqIds: reqs.map((r) => Number(r.id)), ids, anchor, anchorSelector, onChange };
  anchor.setAttribute('aria-expanded', 'true');
  renderPicker();
  position();
  el.querySelector('.as-op-search').focus();

  const update = (next) => { picker.ids = next; renderPicker(); commit(); position(); };
  // 点选人员时不让焦点离开搜索框，连续选人更顺手
  el.addEventListener('mousedown', (ev) => { if (ev.target.closest('button')) ev.preventDefault(); });
  el.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-op-user],[data-op-lead],[data-op-remove],[data-op-clear],[data-op-done]');
    if (!t || !picker) return;
    const cur = picker.ids;
    if (t.dataset.opUser) {
      const id = Number(t.dataset.opUser);
      update(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
    } else if (t.dataset.opLead) {
      const id = Number(t.dataset.opLead);
      update([id, ...cur.filter((x) => x !== id)]);
    } else if (t.dataset.opRemove) {
      update(cur.filter((x) => x !== Number(t.dataset.opRemove)));
    } else if ('opClear' in t.dataset) {
      update([]);
    } else if ('opDone' in t.dataset) {
      const a = picker.anchor;
      closeOwnerPicker();
      a?.focus?.();
    }
  });
  el.querySelector('.as-op-search').addEventListener('input', () => { renderPicker(); position(); });
  el.querySelector('.as-op-search').addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    el.querySelector('.as-op-opt')?.click();
  });
}

document.addEventListener('mousedown', (ev) => {
  if (picker && !picker.el.contains(ev.target) && !picker.anchor.contains(ev.target)) closeOwnerPicker();
}, true);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && picker) {
    const a = picker.anchor;
    closeOwnerPicker();
    a?.focus?.();
  }
});
window.addEventListener('resize', position);
document.addEventListener('scroll', (ev) => {
  if (picker && !picker.el.contains(ev.target)) position();
}, true);
