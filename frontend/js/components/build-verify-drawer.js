// 新包待验证清单（2026-11-30）：右侧抽屉。
// 数据：GET /build-verify/minors/{id}?refresh=1（打开时后端按需刷新禅道状态，60 秒内只刷一次）。
// 四类条目：重点测试项（构建目的）/ Bug（禅道构建关联 ∪ 日志 b#）/ 任务（日志 t#）/ 日志条目（无编号）。
// Bug 的验证结果以禅道状态为准；重点测试项 / 任务在这里领用 → 通过 / 未通过，未通过可直接提禅道 Bug 并关联。
// 日志条目没有管理员指派时是共同确认制（2026-12-07）：每个人都可以确认，有人确认即算已验证，
// 确认人以小标签挂在条目上，分区标题下按人统计确认了几条。
// 入口：测试工作台「待验证清单」、构建记录、企业微信消息链接 #build-verify=<小版本 id>、SSE 提醒。
import { api } from '../api.js';
import { escapeHtml } from '../utils.js';
import { openDrawer, getDrawer } from './side-drawer.js?v=20261130-bv-5';
import { formDialog, confirmDialog } from './dialog.js?v=20261130-bv-1';
import { openBugCreateModal } from './bug-create-modal.js?v=20261130-bv-1';

const KEY = 'build-verify';
const KINDS = [
  ['focus', '重点测试项', 'i-alert'],
  ['bug', 'Bug', 'i-bug'],
  ['task', '任务', 'i-check'],
  ['note', '日志条目', 'i-build'],
];
const STATUS = {
  pending: ['待验证', 'amber'],
  passed: ['已验证', 'green'],
  failed: ['未通过', 'red'],
  unresolved: ['禅道未解决', 'red'],
  wontfix: ['不修复类', 'gray'],
  invalid: ['编号无效', 'gray'],
  merged: ['已归并', 'gray'],
};
const FLAG = {
  not_in_log: ['日志未写', 'gray', '禅道里解决到了本构建，但更新日志没有提到'],
  maybe_not_included: ['可能未进本包', 'red', '解决时间晚于出包开始，修复可能没有打进这个包，验证前先确认'],
  log_only: ['仅日志提及', 'blue', '更新日志写了，但禅道里没有解决到本构建（解决到了别的构建或主干）'],
  logged_but_active: ['日志写了修复但禅道未解决', 'red', '可能是开发忘了在禅道解决，验证后请在禅道处理'],
  invalid_ref: ['编号无效', 'gray', '禅道里查不到这个编号，或已删除'],
  wontfix: ['不修复类', 'gray', '不予解决 / 重复 / 设计如此等，需要关闭但不计入待验证'],
  prev_listed: ['上一包已列', 'gray', '上一个包的清单里已有（更新日志会重复上一包最后一次提交）'],
};
const RESOLUTION = { fixed: '已修复', bydesign: '设计如此', duplicate: '重复', external: '外部原因', notrepro: '无法重现', willnotfix: '不予解决', postponed: '延期', tostory: '转需求' };
// 分区内排序：要处理的在前（禅道未解决 → 未通过 → 待验证），已完成的沉底
const STATUS_ORDER = { unresolved: 0, failed: 1, pending: 2, passed: 3, wontfix: 4, invalid: 5, merged: 6 };
const FILTERS = [['all', '全部'], ['mine', '我的'], ['unclaimed', '待领用'], ['unconfirmed', '待我确认'], ['pending', '待验证'], ['flagged', '有提示']];

const S = { minorId: 0, data: null, filter: 'all', dev: '', users: null, loading: false, showLog: false };

const ic = (id) => `<svg class="ui-ic" aria-hidden="true"><use href="#${id}"/></svg>`;
const fmt = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const me = () => Number(window.currentUser?.id || window.state?.currentUser?.id || 0);

function pill(status) {
  const [label, tone] = STATUS[status] || [status, 'gray'];
  return `<span class="st-pill st-pill--${tone}">${escapeHtml(label)}</span>`;
}

function flagChips(it, byId) {
  const chips = (it.flags || []).map((f) => {
    const [label, tone, tip] = FLAG[f] || [f, 'gray', ''];
    return `<span class="bv-flag bv-flag--${tone}" title="${escapeHtml(tip)}">${escapeHtml(label)}</span>`;
  });
  if (it.dup_hint_id && byId[it.dup_hint_id]) {
    const t = byId[it.dup_hint_id];
    chips.push(`<span class="bv-flag bv-flag--amber" title="相似度 ${Math.round((it.similarity || 0) * 100)}%">可能与 ${escapeHtml(refLabel(t) || '条目')} 重复</span>`);
  }
  return chips.length ? `<div class="bv-flags">${chips.join('')}</div>` : '';
}

function refLabel(it) {
  if (!it.ref_id) return '';
  return `${it.kind === 'task' ? 't' : 'b'}#${it.ref_id}`;
}

function refChip(it) {
  const label = refLabel(it);
  if (!label) return '';
  return it.zentao_url
    ? `<a class="bv-ref" href="${escapeHtml(it.zentao_url)}" target="_blank" rel="noopener noreferrer" title="在禅道中打开">${escapeHtml(label)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg></a>`
    : `<span class="bv-ref">${escapeHtml(label)}</span>`;
}

// 不离开平台预览 Bug / 任务内容（复用统一预览弹窗 OmniQAPreview，层级在抽屉之上）
const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
function peekBtn(it) {
  if (!it.ref_id || (it.kind !== 'bug' && it.kind !== 'task')) return '';
  if ((it.flags || []).includes('invalid_ref')) return '';
  const what = it.kind === 'task' ? '任务' : 'Bug';
  return `<button type="button" class="bv-peek" data-bv-peek="${it.kind}" data-ref="${Number(it.ref_id)}" title="预览${what}内容，不跳转禅道">${EYE}预览</button>`;
}

const confirmedByMe = (it) => (it.confirmations || []).some((c) => c.id === me());

function whoHtml(it) {
  const parts = [];
  if (it.shared) {
    const n = (it.confirmations || []).length;
    parts.push(`<span class="bv-who is-shared" title="日志条目不用领用，每个人都可以确认；有人确认即算已验证">${ic('i-user')}共同确认${n ? `<em>${n} 人</em>` : ''}</span>`);
  } else if (it.verifier) {
    const mode = { auto: '提单人', claim: '已领用', assign: '指派' }[it.assign_mode] || '';
    parts.push(`<span class="bv-who${it.verifier.id === me() ? ' is-me' : ''}">${ic('i-user')}${escapeHtml(it.verifier.name)}${mode ? `<em>${mode}</em>` : ''}</span>`);
  } else if (it.kind !== 'bug') {
    parts.push(`<span class="bv-who is-open">${ic('i-user')}待领用${it.suggested_verifier ? `<em>推荐 ${escapeHtml(it.suggested_verifier.name)}</em>` : ''}</span>`);
  } else {
    parts.push('<span class="bv-who is-open">未匹配验证人</span>');
  }
  return parts.join('');
}

function metaHtml(it) {
  const m = [];
  if (it.kind === 'bug') {
    if (it.severity) m.push(`严重 ${escapeHtml(it.severity)}`);
    if (it.resolution) m.push(escapeHtml(RESOLUTION[it.resolution] || it.resolution));
    if (it.resolved_by) m.push(`${escapeHtml(it.resolved_by_name || it.resolved_by)} 解决${it.resolved_at ? ` ${fmt(it.resolved_at)}` : ''}`);
    if (it.related_refs) m.push(`关联 ${escapeHtml(it.related_refs)}`);
  } else if (it.kind === 'task' && it.zt_status) {
    m.push(`禅道任务 ${escapeHtml(it.zt_status)}`);
  }
  if (it.shared && it.local_state === 'failed' && it.verified_by) m.push(`${escapeHtml(it.verified_by.name)} 标记未通过 ${fmt(it.verified_at)}`);
  else if (it.verified_by && it.kind !== 'bug' && it.local_state !== 'pending' && !it.shared) m.push(`${escapeHtml(it.verified_by.name)} ${fmt(it.verified_at)}`);
  if (it.verified_by && it.kind === 'bug' && it.status === 'passed') m.push(`${escapeHtml(it.verified_by.name)} 闭环确认${it.verified_at ? ` ${fmt(it.verified_at)}` : ''}`);
  if (it.followup_bug_id) m.push(`已提 <a href="javascript:void(0)" data-bv-bug="${Number(it.followup_bug_id)}">Bug #${Number(it.followup_bug_id)}</a>`);
  return m.length ? `<div class="bv-meta">${m.join('<i>·</i>')}</div>` : '';
}

// 谁改的：Jenkins 构建记录里的 SVN 提交人（悬停看提交版本号与时间）
function devHtml(it) {
  const devs = it.devs || [];
  if (!devs.length) return '';
  const chips = devs.map((d) => {
    const tip = `${d.account} 提交 ${d.revs.map((r) => `r${r}`).join('、')}${d.last ? `，最近 ${fmt(d.last)}` : ''}`;
    return `<span class="bv-dev" title="${escapeHtml(tip)}">${escapeHtml(d.name || d.account)}<em>${d.revs.length > 1 ? `${d.revs.length} 次提交` : `r${escapeHtml(d.revs[0])}`}</em></span>`;
  }).join('');
  return `<div class="bv-devs"><span class="bv-devs-k">研发</span>${chips}</div>`;
}

// 共同确认：谁已确认（小标签，悬停看确认时间）
function confirmsHtml(it) {
  const list = it.confirmations || [];
  if (!list.length) return '';
  const chips = list.map((c) => `<span class="bv-cf${c.id === me() ? ' is-me' : ''}" title="${escapeHtml(`${c.name} 确认于 ${fmt(c.at)}`)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>${escapeHtml(c.name)}</span>`).join('');
  return `<div class="bv-confirms"><span class="bv-devs-k">已确认</span>${chips}</div>`;
}

function devAccounts(it) {
  const set = new Set((it.devs || []).map((d) => d.account));
  if (it.kind === 'bug' && it.resolved_by) set.add(it.resolved_by);
  return set;
}

function actionsHtml(it, d) {
  const mine = it.verifier && it.verifier.id === me();
  const btn = (act, label, cls = 'secondary') => `<button type="button" class="${cls} bv-act" data-act="${act}" data-id="${it.id}">${label}</button>`;
  const out = [];
  if (it.shared && it.status !== 'merged') {
    // 日志条目共同确认：每个人都能确认 / 撤销自己的确认；未通过由标记人或管理员撤销
    if (it.local_state === 'failed') {
      if (d.is_admin || it.verified_by?.id === me()) out.push(btn('undo', '撤销未通过'));
    } else {
      out.push(confirmedByMe(it) ? btn('unconfirm', '撤销我的确认') : btn('confirm', '确认', 'bv-act--ok'));
      out.push(btn('fail', '未通过', 'secondary bv-act--bad'));
    }
    out.push(btn('comment', it.comment ? '改备注' : '备注'));
  } else if (it.kind !== 'bug' && it.status !== 'merged') {
    if (!it.verifier) out.push(btn('claim', '领用'));
    if (mine || (d.is_admin && it.verifier)) {
      if (it.local_state === 'pending') {
        out.push(btn('pass', '通过', 'bv-act--ok'));
        out.push(btn('fail', '未通过', 'secondary bv-act--bad'));
      } else {
        out.push(btn('undo', '撤销结果'));
      }
      out.push(btn('comment', it.comment ? '改备注' : '备注'));
    }
    if (mine && it.local_state === 'pending') out.push(btn('release', '放弃'));
  } else if (it.kind === 'bug' && it.ref_id && !(it.flags || []).includes('invalid_ref')) {
    // Bug：验证通过 = 测试工作台闭环确认（关闭禅道 Bug）；未通过 / 取消验证 = 禅道重新激活
    if (!it.verifier) out.push(btn('claim', '领用'));
    if (mine || (d.is_admin && it.verifier)) {
      if (it.status === 'pending') {
        out.push(btn('bug-close', '验证通过', 'bv-act--ok'));
        out.push(btn('bug-fail', '未通过', 'secondary bv-act--bad'));
      } else if (it.status === 'passed') {
        out.push(btn('bug-reopen', '取消验证'));
      }
      out.push(btn('comment', it.comment ? '改备注' : '备注'));
    }
  }
  if (it.kind === 'note' && it.dup_hint_id) out.push(btn('merge', '确认重复'));
  if (d.is_admin) out.push(`<button type="button" class="secondary bv-act bv-assign" data-act="assign" data-id="${it.id}" title="指派验证人">${ic('i-user')}指派</button>`);
  return out.length ? `<div class="bv-actions">${out.join('')}</div>` : '';
}

function itemHtml(it, d, byId, merged) {
  const title = it.text || it.zt_title || '';
  const sub = it.text && it.zt_title && it.zt_title !== it.text ? `<div class="bv-sub">禅道：${escapeHtml(it.zt_title)}</div>` : '';
  const children = (merged[it.id] || []).map((m) => `
      <div class="bv-merged">${ic('i-build')}<span>已归并日志：${escapeHtml(m.text || '')}${m.similarity ? `<em>${Math.round(m.similarity * 100)}%</em>` : ''}${(m.devs || []).length ? `<em>${escapeHtml(m.devs.map((x) => x.name || x.account).join('、'))}</em>` : ''}</span>
        <button type="button" class="secondary bv-act" data-act="split" data-id="${m.id}">拆开</button></div>`).join('');
  return `
    <div class="bv-item bv-item--${escapeHtml(it.status)}" data-item="${it.id}">
      <div class="bv-state">${pill(it.status)}</div>
      <div class="bv-main">
        <div class="bv-line">${refChip(it)}${peekBtn(it)}<span class="bv-text">${escapeHtml(title)}</span></div>
        ${sub}
        ${flagChips(it, byId)}
        ${devHtml(it)}
        ${confirmsHtml(it)}
        ${metaHtml(it)}
        ${it.comment ? `<div class="bv-comment">${ic('i-edit')}${escapeHtml(it.comment)}</div>` : ''}
        ${children}
      </div>
      <div class="bv-side">${whoHtml(it)}${actionsHtml(it, d)}</div>
    </div>`;
}

function passFilter(it) {
  if (S.dev && !devAccounts(it).has(S.dev)) return false;
  switch (S.filter) {
    case 'mine': return it.verifier && it.verifier.id === me();
    case 'unclaimed': return !it.shared && !it.verifier && it.status === 'pending';
    case 'unconfirmed': return it.shared && it.local_state !== 'failed' && !confirmedByMe(it);
    case 'pending': return it.status === 'pending' || it.status === 'unresolved';
    case 'flagged': return (it.flags || []).some((f) => f !== 'prev_listed') || !!it.dup_hint_id;
    default: return true;
  }
}

// 按研发筛选：提交人 + Bug 解决人，括号里是该研发还待验证的条数
function devFilterHtml(d) {
  const map = new Map();
  d.items.forEach((it) => {
    if (it.merged_into_id) return;
    const names = {};
    (it.devs || []).forEach((x) => { names[x.account] = x.name || x.account; });
    if (it.kind === 'bug' && it.resolved_by) names[it.resolved_by] = names[it.resolved_by] || it.resolved_by_name || it.resolved_by;
    Object.entries(names).forEach(([acc, name]) => {
      const e = map.get(acc) || { name, pending: 0, total: 0 };
      e.total += 1;
      if (it.status === 'pending' || it.status === 'unresolved') e.pending += 1;
      map.set(acc, e);
    });
  });
  if (!map.size) return '';
  if (S.dev && !map.has(S.dev)) S.dev = '';
  const opts = [...map.entries()].sort((a, b) => b[1].pending - a[1].pending || a[1].name.localeCompare(b[1].name, 'zh'))
    .map(([acc, e]) => `<option value="${escapeHtml(acc)}"${S.dev === acc ? ' selected' : ''}>${escapeHtml(e.name)}（${e.pending} 待验证 / ${e.total}）</option>`).join('');
  return `<label class="bv-devpick"><span>研发</span><select data-dev-filter><option value="">全部研发</option>${opts}</select></label>`;
}

function logHtml(d, byId) {
  const log = d.record?.change_log || '';
  if (!log.trim()) return '';
  const byLine = {};
  d.items.forEach((it) => {
    if (it.line_no && it.kind !== 'focus') (byLine[it.line_no] ||= []).push(it);
  });
  const rows = log.replace(/\r\n?/g, '\n').split('\n').map((line, i) => {
    const hits = byLine[i + 1] || [];
    const tag = hits.map((h) => {
      const target = h.merged_into_id ? byId[h.merged_into_id] : null;
      return `<span class="bv-log-tag">${target ? `归并到 ${escapeHtml(refLabel(target) || '条目')}` : escapeHtml((STATUS[h.status] || [h.status])[0])}</span>`;
    }).join('');
    return `<div class="bv-log-row${line.trim() ? '' : ' is-blank'}${hits.length ? ' is-hit' : ''}"><span class="bv-log-no">${i + 1}</span><span class="bv-log-text">${escapeHtml(line) || '&nbsp;'}</span>${tag}</div>`;
  }).join('');
  return `
    <section class="sd-sec bv-log">
      <button type="button" class="bv-log-toggle" data-act="toggle-log" aria-expanded="${S.showLog}">${ic('i-build')}更新日志原文对照<span class="bv-log-hint">每行归到了哪条，核对解析是否正确</span><svg class="bv-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
      <div class="bv-log-body"${S.showLog ? '' : ' hidden'}>${rows}</div>
    </section>`;
}

// 日志条目按人统计：条目只要有人确认就算已验证，这里另看每个人确认了几条
function confirmStatsHtml(d) {
  const cs = d.confirm_stats;
  if (!cs || !cs.total) return '';
  const users = cs.users || [];
  const meIn = users.some((u) => u.id === me());
  const chips = users.map((u) => `<span class="bv-cstat${u.id === me() ? ' is-me' : ''}" title="${escapeHtml(`${u.name} 确认了 ${u.confirmed} / ${cs.total} 条${u.last_at ? `，最近 ${fmt(u.last_at)}` : ''}`)}">${escapeHtml(u.name)}<b>${u.confirmed}</b>/${cs.total}</span>`);
  if (!meIn) chips.push(`<span class="bv-cstat is-me is-zero">我<b>0</b>/${cs.total}</span>`);
  return `<div class="bv-cstats"><span class="bv-devs-k">共同确认 ${cs.confirmed}/${cs.total}${cs.failed ? `，未通过 ${cs.failed}` : ''}</span>${chips.join('')}</div>`;
}

function render({ keepScroll = true } = {}) {
  const d = S.data;
  if (!d) return;
  const byId = Object.fromEntries(d.items.map((it) => [it.id, it]));
  const merged = {};
  d.items.forEach((it) => { if (it.merged_into_id) (merged[it.merged_into_id] ||= []).push(it); });
  const s = d.summary;
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
  const rec = d.record || {};
  const subParts = [];
  if (rec.build_number) subParts.push(`#${escapeHtml(rec.build_number)}`);
  if (rec.svn_revision) subParts.push(`SVN r${escapeHtml(rec.svn_revision)}`);
  if (rec.build_started_at) subParts.push(`出包开始 ${fmt(rec.build_started_at)}`);
  if (rec.verify_generated_at) subParts.push(`清单生成 ${fmt(rec.verify_generated_at)}`);

  const warn = [d.refresh_error, rec.verify_status && !['ok', 'empty'].includes(rec.verify_status) ? rec.verify_message : '']
    .filter(Boolean).map((w) => `<div class="bv-warn">${ic('i-alert')}<span>${escapeHtml(w)}</span></div>`).join('');

  const kindStats = KINDS.map(([k, label]) => {
    const b = s.by_kind?.[k];
    if (!b) return '';
    return `<span class="bv-kstat"><b>${b.pending}</b>/${b.total} ${label}待验证${b.wontfix ? `<em>不修复类 ${b.wontfix}</em>` : ''}</span>`;
  }).join('');

  const sections = KINDS.map(([k, label, icon]) => {
    const all = d.items.filter((it) => it.kind === k && !it.merged_into_id)
      .sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || (a.line_no || 1e6) - (b.line_no || 1e6) || a.id - b.id);
    if (!all.length) return '';
    const shown = all.filter(passFilter);
    if (!shown.length && (S.dev || S.filter !== 'all')) return '';   // 筛选时不显示空分区
    const b = s.by_kind?.[k] || { pending: 0, total: 0 };
    return `
      <section class="sd-sec bv-sec">
        <h4 class="sd-sec-title">${ic(icon)}${label}<span class="sd-count">${b.pending}/${b.total}</span></h4>
        ${k === 'note' ? confirmStatsHtml(d) : ''}
        ${shown.length ? `<div class="bv-list">${shown.map((it) => itemHtml(it, d, byId, merged)).join('')}</div>` : '<span class="sd-empty">当前筛选下没有条目</span>'}
      </section>`;
  }).join('');

  const empty = !d.items.length ? `
    <section class="sd-sec bv-empty">
      <p>这个小版本还没有待验证清单。</p>
      <p class="sd-empty">新包到达时会自动生成；已经到达的包可以手动生成（读取禅道构建关联的 Bug 与更新日志）。</p>
      <button type="button" data-act="generate">${ic('i-refresh')}生成清单</button>
    </section>` : '';

  openDrawer({
    key: KEY,
    size: 'lg',
    keepScroll,
    head: `
      <div class="sd-eyebrow"><span class="bv-eyebrow">${ic('i-build')}待验证清单</span><span>${escapeHtml(d.minor.major_version_no || '')}</span></div>
      <h3 class="sd-title">${escapeHtml(rec.version_name || d.minor.version_no)}</h3>
      <div class="sd-sub">${subParts.join(' · ') || '没有对应的构建记录（只按禅道构建关联生成）'}</div>`,
    tools: `
      <button type="button" class="secondary sd-tool" data-act="refresh" title="重新读取禅道状态与更新日志">${ic('i-refresh')}刷新</button>
      ${d.is_admin && d.items.length ? `<button type="button" class="secondary sd-tool" data-act="notify" title="把清单汇总推送到企业微信群">${ic('i-send')}推送企微</button>` : ''}`,
    body: `
      ${warn}
      ${d.items.length ? `
      <section class="bv-overview">
        <div class="bv-ring" style="--p:${pct}"><b>${s.pending}</b><span>待验证</span></div>
        <div class="bv-ov-main">
          <div class="bv-bar"><i style="width:${pct}%"></i></div>
          <div class="bv-ov-line"><span>已完成 <b>${s.done}</b> / ${s.total}</span><span class="bv-ov-mine">我的待验证 <b>${s.mine_pending}</b></span>${s.unclaimed ? `<span class="bv-ov-open">待领用 <b>${s.unclaimed}</b></span>` : ''}</div>
          <div class="bv-kstats">${kindStats}</div>
        </div>
      </section>
      <div class="bv-filterbar">
        <div class="bv-filters" role="tablist">${FILTERS.map(([k, l]) => `<button type="button" role="tab" class="bv-filter${S.filter === k ? ' is-on' : ''}" data-filter="${k}" aria-selected="${S.filter === k}">${l}</button>`).join('')}</div>
        ${devFilterHtml(d)}
      </div>
      ${sections || '<section class="sd-sec"><span class="sd-empty">当前筛选下没有条目</span></section>'}
      ${logHtml(d, byId)}` : empty}`,
    onClose: () => { S.minorId = 0; S.data = null; },
  });
  bind();
}

let bound = null;
function bind() {
  const dr = getDrawer(KEY);
  if (!dr || bound === dr.root) return;
  bound = dr.root;
  dr.root.addEventListener('click', onClick);
  dr.root.addEventListener('change', (ev) => {
    const sel = ev.target.closest('[data-dev-filter]');
    if (sel) { S.dev = sel.value; render(); }
  });
}

async function onClick(ev) {
  const f = ev.target.closest('[data-filter]');
  if (f) { S.filter = f.dataset.filter; render(); return; }
  const bugLink = ev.target.closest('[data-bv-bug]');
  if (bugLink) { window.OmniQAPreview?.openBug?.(Number(bugLink.dataset.bvBug)); return; }
  const peek = ev.target.closest('[data-bv-peek]');
  if (peek) {
    const id = Number(peek.dataset.ref);
    if (peek.dataset.bvPeek === 'task') window.OmniQAPreview?.openTask?.(id);
    else window.OmniQAPreview?.openBug?.(id);
    return;
  }
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  const id = Number(el.dataset.id || 0);
  if (act === 'toggle-log') { S.showLog = !S.showLog; render(); return; }
  if (act === 'refresh') return load(S.minorId, { refresh: true, force: true });
  if (act === 'generate') return generate();
  if (act === 'notify') return notify();
  const it = S.data?.items.find((x) => x.id === id);
  if (!it) return;
  try {
    el.disabled = true;
    if (act === 'claim') await post(`/build-verify/items/${id}/claim`);
    else if (act === 'release') await post(`/build-verify/items/${id}/claim?release=true`);
    else if (act === 'pass') await post(`/build-verify/items/${id}/verify`, { state: 'passed' });
    else if (act === 'confirm') await post(`/build-verify/items/${id}/confirm`);
    else if (act === 'unconfirm') await post(`/build-verify/items/${id}/confirm?undo=true`);
    else if (act === 'undo') await post(`/build-verify/items/${id}/verify`, { state: 'pending' });
    else if (act === 'fail') await fail(it);
    else if (act === 'comment') await comment(it);
    else if (act === 'bug-close') await closeBug(it);
    else if (act === 'bug-fail') await reactivateBug(it, 'fail');
    else if (act === 'bug-reopen') await reactivateBug(it, 'reopen');
    else if (act === 'merge') await post(`/build-verify/items/${id}/merge`, { target_id: it.dup_hint_id });
    else if (act === 'split') await post(`/build-verify/items/${id}/merge`, { target_id: null });
    else if (act === 'assign') await assign(it);
    else return;
    await load(S.minorId, { quiet: true });
  } catch (err) {
    if (err?.cancelled) return;
    window.showMessage?.(err.message || String(err), 'error');
  } finally {
    el.disabled = false;
  }
}

async function post(url, body) {
  return (await api(url, { method: 'POST', body: body || {} })).json();
}

const cancelled = () => Object.assign(new Error('cancel'), { cancelled: true });

async function comment(it) {
  const isBug = it.kind === 'bug';
  const v = await formDialog({
    title: isBug ? '验证备注 / 闭环说明' : '验证备注', sub: it.text || it.zt_title || '',
    message: isBug ? '与测试工作台的「闭环说明」是同一份内容；已关闭的 Bug 只改平台记录，禅道里的关闭备注不会变。' : '',
    fields: [{ name: 'c', label: '备注', type: 'textarea', value: it.comment || '', rows: 3, maxlength: 2000, required: false }],
  });
  if (v === null) throw cancelled();
  await post(`/build-verify/items/${it.id}/comment`, { comment: v.c || '' });
}

// 测试工作台在当前页签时，清单里的操作完成后顺手刷新它（其它浏览器窗口靠 SSE overall_bug_status）
function refreshWorkbench() {
  if (window.isWorkbenchSubtabActive?.('overall-test')) window.loadOverallTest?.({ syncBeforeLoad: false, showSuccess: false })?.catch?.(() => {});
}

// Bug 验证通过 = 测试工作台「我的闭环确认」：关闭禅道 Bug，闭环说明写进禅道关闭备注，工作台记为我已闭环（验证子版本 = 本包）
async function closeBug(it) {
  const ver = S.data?.minor?.version_no || '';
  const v = await formDialog({
    icon: 'i-check', title: '验证通过并关闭禅道 Bug', sub: `${refLabel(it)} · ${it.zt_title || it.text || ''}`,
    message: `会在禅道关闭这个 Bug，测试工作台同步记为「我的闭环确认」（验证子版本 ${ver}）。`,
    okText: '验证通过并关闭',
    fields: [{ name: 'c', label: '闭环说明', type: 'textarea', value: it.comment || (ver ? `${ver} 已确认修复` : '已确认修复'), rows: 3, maxlength: 2000, required: false, hint: '会写入禅道关闭备注' }],
  });
  if (v === null) throw cancelled();
  window.showLoading?.(`正在关闭禅道 Bug ${refLabel(it)}…`);
  try {
    await post(`/build-verify/items/${it.id}/close`, { comment: v.c || '' });
  } finally {
    window.hideLoading?.();
  }
  window.showMessage?.(`${refLabel(it)} 已验证通过，禅道已关闭`, 'success');
  refreshWorkbench();
}

// 未通过 / 取消验证 = 禅道重新激活：复用测试工作台的激活弹窗（要选指派人，默认解决人）
async function reactivateBug(it, mode) {
  // 各页签模块启动时依次加载；从企业微信链接直接打开清单时测试工作台可能还没加载完，先等一下
  if (typeof window.OmniQAOverallTestTab?.openS5ReactivateModalAsync !== 'function') await window.OmniQABootReady;
  const open = window.OmniQAOverallTestTab?.openS5ReactivateModalAsync;
  if (typeof open !== 'function') throw new Error('重新激活组件加载失败，请刷新页面后重试');
  if (mode === 'reopen') {
    const ok = await confirmDialog({
      icon: 'i-rotate', tone: 'red', title: '取消验证通过', sub: `${refLabel(it)} · ${it.zt_title || it.text || ''}`,
      message: '取消后会在禅道重新激活这个 Bug，并取消测试工作台里所有人对它的闭环确认。下一步需要选择指派人（默认是解决人）。',
      okText: '继续，重新激活', danger: true,
    });
    if (!ok) throw cancelled();
  }
  const waiting = open(Number(it.bug_tracking_id || 0), Number(it.ref_id));
  // 激活备注预填原因，可改
  const ta = document.getElementById('s5ReactivateComment');
  const ver = S.data?.minor?.version_no || '';
  if (ta && !ta.value) ta.value = mode === 'reopen' ? `${ver} 取消验证通过，重新激活` : `${ver} 验证未通过${it.comment ? `：${it.comment}` : ''}`;
  const done = await waiting;
  if (!done) throw cancelled();
  window.showMessage?.(`${refLabel(it)} 已在禅道重新激活`, 'success');
  refreshWorkbench();
}

async function fail(it) {
  const v = await formDialog({
    title: '验证未通过', sub: it.text || '', okText: '记录并提禅道 Bug', cancelText: '取消',
    fields: [{ name: 'c', label: '问题描述', type: 'textarea', value: it.comment || '', rows: 3, maxlength: 2000, required: false, placeholder: '哪里不对、怎么复现（会带进新建 Bug 的步骤里）' }],
  });
  if (v === null) throw Object.assign(new Error('cancel'), { cancelled: true });
  await post(`/build-verify/items/${it.id}/verify`, { state: 'failed', comment: v.c || '' });
  const d = S.data;
  const esc = (t) => escapeHtml(t || '');
  const steps = `<p>[步骤]</p><p>${esc(it.text)}${it.ref_id ? `（${esc(refLabel(it))}）` : ''}</p><p>${esc(v.c)}</p><p><br></p><p>[结果]</p><p><br></p><p>[期望]</p><p><br></p>`;
  openBugCreateModal({
    majorId: d.minor.major_id || 0,
    minorId: d.minor.id,
    prefill: { title: `【${d.minor.version_no}】${it.text || ''}`.slice(0, 180), stepsHtml: steps },
    onCreated: async (created) => {
      const zt = Number(created?.zentao_bug_id || 0);
      if (!zt) return;
      try { await post(`/build-verify/items/${it.id}/followup`, { zentao_bug_id: zt }); } catch { /* 关联失败不影响建单 */ }
      if (S.minorId === d.minor.id) load(S.minorId, { quiet: true });
    },
  });
}

async function assign(it) {
  if (!S.users) S.users = (await (await api('/build-verify/users')).json()).items || [];
  const options = [{ value: '', label: '（清空，回到待领用）' }, ...S.users.map((u) => ({ value: String(u.id), label: u.name }))];
  const v = await formDialog({
    title: '指派验证人', sub: it.text || refLabel(it),
    fields: [{ name: 'u', label: '验证人', type: 'select', options, required: false, value: it.verifier ? String(it.verifier.id) : '' }],
  });
  if (v === null) throw Object.assign(new Error('cancel'), { cancelled: true });
  await post('/build-verify/items/assign', { item_ids: [it.id], verifier_id: v.u ? Number(v.u) : null });
}

async function generate() {
  window.showLoading?.('正在读取禅道构建与更新日志，生成清单…');
  try {
    const res = await post(`/build-verify/minors/${S.minorId}/generate`);
    S.data = res.checklist;
    const w = res.result?.warnings || [];
    window.showMessage?.(w.length ? `清单已生成：${w.join('；')}` : '清单已生成', w.length ? 'warning' : 'success');
    render({ keepScroll: false });
  } catch (err) {
    window.showMessage?.(err.message || String(err), 'error');
  } finally {
    window.hideLoading?.();
  }
}

async function notify() {
  const ok = await confirmDialog({ title: '推送到企业微信', message: '把这份清单的待验证汇总推送到企业微信群？' });
  if (!ok) return;
  try {
    await post(`/build-verify/minors/${S.minorId}/notify`);
    window.showMessage?.('已推送到企业微信', 'success');
  } catch (err) {
    window.showMessage?.(err.message || String(err), 'error');
  }
}

async function load(minorId, { refresh = false, quiet = false, force = false } = {}) {
  if (!minorId) return;
  if (S.loading && !force) return;
  S.loading = true;
  const first = S.minorId !== minorId || !S.data;
  S.minorId = minorId;
  if (first) {
    S.filter = 'all';
    S.dev = '';
    openDrawer({ key: KEY, size: 'lg', head: '<h3 class="sd-title">待验证清单</h3>', body: '<div class="bv-loading"><span class="bv-spin"></span>正在读取清单与禅道状态…</div>' });
  }
  try {
    const res = await api(`/build-verify/minors/${minorId}${refresh ? '?refresh=1' : ''}`);
    if (S.minorId !== minorId) return;
    S.data = await res.json();
    if (sessionStorage.getItem('omniqa.pendingHash') === `#build-verify=${minorId}`) sessionStorage.removeItem('omniqa.pendingHash');
    render({ keepScroll: !first });
    if (!quiet && force) window.showMessage?.('已刷新', 'success');
  } catch (err) {
    // 清单 / 小版本已不存在：丢掉暂存的链接，免得这个标签页每次刷新都再试
    if (err?.status === 404 && sessionStorage.getItem('omniqa.pendingHash') === `#build-verify=${minorId}`) sessionStorage.removeItem('omniqa.pendingHash');
    window.showMessage?.(err.message || String(err), 'error');
    if (first) openDrawer({ key: KEY, size: 'lg', head: '<h3 class="sd-title">待验证清单</h3>', body: `<div class="bv-warn">${ic('i-alert')}<span>${escapeHtml(err.message || String(err))}</span></div>` });
  } finally {
    S.loading = false;
  }
}

export function openBuildVerify(minorId) {
  return load(Number(minorId), { refresh: true });
}

// ── 测试工作台：「本包待验证」筛选时的提示条 ───────────────────────────
export async function renderWorkbenchBanner(minorId, host) {
  if (!host) return;
  if (!minorId) { host.hidden = true; host.innerHTML = ''; return; }
  try {
    const d = await (await api(`/build-verify/minors/${minorId}`)).json();
    const s = d.summary;
    if (!d.items.length) {
      host.innerHTML = `${ic('i-build')}<span>当前验证子版本还没有待验证清单。</span><button type="button" class="secondary" data-bv-open="${minorId}">打开清单</button>`;
    } else {
      const other = ['focus', 'task', 'note'].reduce((n, k) => n + (s.by_kind?.[k]?.pending || 0), 0);
      const bug = s.by_kind?.bug || { pending: 0, total: 0 };
      host.innerHTML = `${ic('i-build')}<span>本包清单：Bug 待验证 <b>${bug.pending}</b> / ${bug.total}${other ? `，另有 <b>${other}</b> 条重点测试项 / 任务 / 日志条目待验证（不在 Bug 列表里）` : ''}${s.mine_pending ? `，其中我的 <b>${s.mine_pending}</b> 条` : ''}</span><button type="button" class="secondary" data-bv-open="${minorId}">打开清单</button>`;
    }
    host.hidden = false;
  } catch {
    host.hidden = true;
  }
}

document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-bv-open]');
  if (b) { ev.preventDefault(); openBuildVerify(Number(b.dataset.bvOpen)); }
});

// ── 实时：生成 / 有人改动 → 刷新打开着的清单；轮到我验证 → 提醒 ─────────
let refreshTimer = null;
function bindSSE() {
  const sse = window.OmniQASSE;
  if (!sse?.subscribe) { setTimeout(bindSSE, 1500); return; }
  sse.subscribe('build_verify_updated', ({ payload }) => {
    if (!S.minorId || Number(payload?.minor_id) !== S.minorId) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => load(S.minorId, { quiet: true }), 600);
  });
  // 提醒用常驻卡片（toast 3 秒就消失，且不能点）：点「查看」打开对应清单
  const remind = (text, minorId) => {
    const wrap = document.getElementById('toastWrap') || document.body;
    const card = document.createElement('div');
    card.className = 'bv-remind';
    card.setAttribute('role', 'status');
    card.innerHTML = `${ic('i-build')}<span>${escapeHtml(text)}</span><button type="button" data-bv-open="${Number(minorId)}">查看</button><button type="button" class="bv-remind-x" aria-label="关闭">×</button>`;
    card.addEventListener('click', (ev) => { if (ev.target.closest('button')) card.remove(); });
    wrap.appendChild(card);
    setTimeout(() => card.remove(), 30000);
  };
  sse.subscribe('build_verify_ready', ({ payload }) => {
    remind(`新包 ${payload.version_no} 已到达，你有 ${payload.count} 条待验证`, Number(payload.minor_id));
  });
  sse.subscribe('build_verify_assigned', ({ payload }) => {
    remind(`${payload.by} 给你指派了 ${payload.version_no} 的 ${payload.count} 条待验证`, Number(payload.minor_id));
  });
}
bindSSE();

// ── 企业微信消息链接：/#build-verify=<小版本 id> ─────────────────────
function openFromHash() {
  if (!localStorage.getItem('token')) return;
  // 未登录时点的链接：跳登录页前暂存在本标签页（index.html / api.js），登录回来后在这里接上
  // 暂存的链接在清单真正加载成功后才清除（load()）：登录已过期时这里先 401 跳登录页，回来还要接着打开
  const pending = sessionStorage.getItem('omniqa.pendingHash') || '';
  const m = /build-verify=(\d+)/.exec(location.hash || '') || /^#build-verify=(\d+)$/.exec(pending);
  if (!m) return;
  const id = Number(m[1]);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  setTimeout(() => openBuildVerify(id), 800);
}
window.addEventListener('hashchange', openFromHash);
openFromHash();

window.OmniQABuildVerify = {
  open: openBuildVerify,
  openForWorkbench() {
    const id = Number(document.getElementById('s5MinorSelect')?.value || 0);
    if (!id) { window.showMessage?.('请先在「当前验证子版本」选择一个小版本', 'warning'); return; }
    openBuildVerify(id);
  },
  renderWorkbenchBanner,
};
