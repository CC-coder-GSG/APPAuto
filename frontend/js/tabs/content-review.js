import { api } from '../api.js';
import { confirmDialog } from '../components/dialog.js?v=20261130-bv-1';
import '../md-lite.js?v=20261229-1';

// QA Learn 译文复核（仅管理员）。标题和正文来自外部文章与模型，一律转义或经 MdLite 渲染。
const { render, esc } = window.MdLite;
const GATE = { review: ['待复核', 'hot'], ready: ['已通过', 'ok'], rejected: ['已退回', 'bad'], blocked: ['检查未通过', 'bad'], stale_source: ['原文已更新', ''], audit_required: ['正在自动检查', ''], superseded: ['已被修改版取代', ''] };
const ORIGIN = { ai: 'AI 生成', editor: '复核时修改', glossary: '团队术语' };
const REASONS = ['已对照原文，译文准确', '标记处与原文意思一致', '有漏译', '意思与原文不符', '术语不正确', '语气比原文绝对'];
const OWN_REASONS = ['内容准确，适合当前基础', '例子贴近我们的工作', '难度不合适', '例子需要修改', '有内容写错'];
const own = (x) => /^internal:lessons\//.test(x?.source_url || ''); // 团队自编课程：没有外文原文，也不是机器翻译
const zh = (x) => own(x) || !!x?.original; // 中文原文：只有一份正文，没有译文
const ZH_REASONS = ['内容准确，适合推送', '适合当前基础', '难度不合适', '内容过时', '有内容写错'];
const passed = (x) => x?.gate_status === 'ready' && x.auto_pass; // 自动通过、还没有人看过：可以确认、修改或撤下
const st = { tab: 'pending', items: null, id: null, item: null, seq: 0, error: '', configured: true, drafts: {}, edit: null, timer: 0, busy: false, auto: null, want: 0, wantTab: '', asked: 0, shown: 0 };

const root = () => document.getElementById('contentReviewRoot');
const tag = (text, cls = '') => `<span class="crv-tag ${cls}">${esc(text)}</span>`;
const gate = (x) => tag(...(GATE[x.gate_status] || [x.gate_status]));
const time = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }); };
const json = async (url, opt) => (await api(url, opt)).json();

function setBadge(n) {
  const el = document.getElementById('tabContentReviewBadge');
  if (el) { el.textContent = n > 99 ? '99+' : n; el.classList.toggle('hidden', !n); }
  window.OmniQALearningHub?.count('review', n);
}
/** 先问的后到时不覆盖更新的数字。 */
const late = (n, count) => { if (n > st.shown) { st.shown = n; setBadge(count); } };
export async function refreshBadge() {
  const n = ++st.asked;
  try { late(n, (await json('/content-review/items?status=pending')).pending_count); } catch { /* 查不到时保留上次的数字 */ }
}

export async function activate() {
  const el = root();
  if (!el.dataset.bound) { el.dataset.bound = '1'; el.addEventListener('click', onClick); el.addEventListener('input', onInput); }
  const want = st.want, tab = st.wantTab; st.want = 0; st.wantTab = '';
  if (st.busy) return;
  if (want && want !== st.id && !(await leaveEdit())) return; // 选择继续修改
  if (changed()?.count) return; // 正在修改时切换页签回来，保留未保存的内容
  st.edit = null;
  if (want || tab) st.tab = tab || 'pending';
  await loadList(want);
}

/** want：指定要看的译文。它已经处理过、不在列表里时照样打开它，不能换成别的。 */
async function loadList(want) {
  const seq = ++st.seq, n = ++st.asked;
  st.error = ''; st.items = null; draw();
  try {
    const d = await json(`/content-review/items?status=${st.tab}`);
    if (seq !== st.seq) return;
    st.items = d.items; st.configured = d.configured; st.auto = d.auto_count ?? null; late(n, d.pending_count);
    const keep = want ? { document_id: want } : d.items.find((x) => x.document_id === st.id) || d.items[0];
    st.id = keep?.document_id ?? null; st.item = null;
  } catch (e) { if (seq !== st.seq) return; st.error = e.message; st.item = null; }
  draw();
  if (st.id && !st.error) await openItem(st.id, true);
}

async function openItem(id, quiet) {
  if (!quiet && !(await leaveEdit())) return;
  const seq = ++st.seq;
  clearTimeout(st.timer);
  st.id = id; if (!quiet) { st.item = null; draw(); }
  try { const x = await json(`/content-review/items/${id}`); if (seq === st.seq) { st.item = x; st.items = st.items?.map((i) => (i.document_id === id ? { ...i, gate_status: x.gate_status, flags: x.flags } : i)); draw(); if (x.gate_status === 'audit_required') st.timer = setTimeout(() => { if (st.id === id && root().offsetParent) openItem(id, true); }, 8000); } }
  catch (e) { if (seq === st.seq) { st.item = { error: e.message }; draw(); } }
}

// ── 修改译文：在页面上改好后一次保存，QA Learn 另存为新版本并重新自动检查 ──
const stale = (x) => x?.gate_status === 'stale_source' && x.auto_pass; // 原文已更新、旧译文还在读者那里：只能撤下
/** 通过后又改过、还没有结论或已经通过的新版本：要改就改它。 */
const newer = (x) => (x?.siblings || []).find((s) => s.document_id > x.document_id && ['audit_required', 'review', 'blocked', 'ready'].includes(s.gate_status));
const editable = (x) => ['review', 'blocked', 'ready'].includes(x?.gate_status) && !(x.gate_status === 'ready' && newer(x)) && x.audit_id && (own(x) || !zh(x)); // 转载的中文文章不改原文
const changed = () => {
  const e = st.edit, x = st.item;
  if (!e) return null;
  const out = { edits: Object.entries(e.secs).filter(([no, t]) => t.trim() && t.trimEnd() !== x.sections[no - 1].target.trimEnd()).map(([no, text]) => ({ no: Number(no), text })) };
  if (e.title.trim() && e.title.trim() !== x.title) out.title = e.title.trim();
  if (JSON.stringify(e.notes) !== JSON.stringify(x.term_notes)) out.notes = e.notes.filter((n) => n.zh.trim()).map(({ en, zh, note }) => ({ en, zh: zh.trim(), note: note.trim() }));
  out.count = out.edits.length + (out.title ? 1 : 0) + (out.notes ? 1 : 0);
  return out;
};
async function leaveEdit() {
  if (!changed()?.count) { st.edit = null; return true; }
  if (!(await confirmDialog({ title: '放弃修改？', message: '还有没保存的修改，离开后会丢失。', okText: '放弃修改', danger: true, icon: 'i-alert' }))) return false;
  st.edit = null;
  return true;
}
/** 提交期间整页不可操作：迟到的结果不会清掉另一篇的修改，也不会重复提交。 */
async function locked(job) {
  if (st.busy) return;
  st.busy = true; root().inert = true; root().setAttribute('aria-busy', 'true');
  try { await job(); } finally { st.busy = false; root().inert = false; root().removeAttribute('aria-busy'); }
}
async function saveEdit() {
  const x = st.item, { count, ...body } = changed(), msg = document.getElementById('crvMsg'), btn = root().querySelector('[data-edit=save]');
  if (!count) return;
  btn.disabled = true;
  try {
    const r = await json(`/content-review/audits/${x.audit_id}/revision`, { method: 'POST', body });
    window.showMessage?.(r.message, 'success');
    st.edit = null;
    if (r.document_id) { st.id = r.document_id; await loadList(); }
  } catch (e) { msg.textContent = e.message; msg.className = 'err'; btn.disabled = false; }
}
function syncEdit() {
  const c = changed(), b = root().querySelector('[data-edit=save]'), m = document.getElementById('crvMsg');
  if (b) b.disabled = !c.count;
  if (m) { m.className = ''; m.textContent = c.count ? `已修改 ${c.count} 处，保存后生成新版本，原版本保留` : `修改标题、${own(st.item) ? '正文' : '译文'}或注释后保存`; }
}
const notesHtml = (x) => {
  const list = st.edit ? st.edit.notes : x.term_notes;
  if (!list.length) return '';
  return `<div class="crv-notes"><h4>术语注释<small>编辑加注，不是原文内容</small></h4><dl>${list.map((n, i) => (st.edit
    ? `<div><dt><input data-note="${i}" data-k="zh" maxlength="40" value="${esc(n.zh)}" aria-label="${esc(n.en)} 的译法"><span lang="en">${esc(n.en)}</span></dt><dd><textarea data-note="${i}" data-k="note" rows="2" maxlength="300" aria-label="${esc(n.en)} 的注释">${esc(n.note)}</textarea></dd></div>`
    : `<div><dt>${esc(n.zh)}<span lang="en">${esc(n.en)}</span></dt><dd>${esc(n.note) || '暂无注释'}${n.origin === 'glossary' ? '' : ` ${tag(ORIGIN[n.origin] || n.origin)}`}</dd></div>`)).join('')}</dl></div>`;
};

function drawItem(x) {
  if (!x) return '<div class="crv-empty">正在加载…</div>';
  if (x.error) return `<div class="crv-empty">${esc(x.error)}</div>`;
  const url = /^https?:\/\//i.test(x.source_url || '') ? x.source_url : '';
  const flagged = x.sections.filter((s) => s.flags.length);
  const loose = [...x.errors, ...x.flags].filter((f) => !f.section && !(zh(x) && f.code === 'HUMAN_REVIEW')), one = zh(x) || x.sections.every((s) => s.source.trim() === s.target.trim());
  const pending = (x.gate_status === 'review' || passed(x) || stale(x)) && x.audit_id, ed = st.edit;
  const pair = (s) => {
    const same = zh(x) || s.source.trim() === s.target.trim(); // 自编课程只有一份正文；译文里照搬原文的段落（代码等）不改
    const box = () => `<textarea class="crv-edit" data-sec="${s.no}" rows="${Math.min(24, Math.max(3, Math.ceil(s.target.length / 34) + s.target.split('\n').length - 1))}" aria-label="第 ${s.no} 段${own(x) ? '正文' : '译文'}">${esc(ed.secs[s.no] ?? s.target.trimEnd())}</textarea>`;
    return `<div class="crv-pair ${s.flags.length ? 'flagged' : ''}" id="crv-s${s.no}"><div class="no">${s.no}</div>${same ? ed && own(x) ? `<div class="same">${box()}</div>` : `<div class="same md">${render(s.target)}</div>` : `<div class="en md" lang="en">${render(s.source)}</div>${ed ? `<div>${box()}</div>` : `<div class="md">${render(s.target)}</div>`}`}${s.flags.length ? `<div class="why">${s.flags.map((f) => `<strong>${esc(f.label)}</strong>：${esc(f.hint)}`).join('<br>')}</div>` : ''}</div>`;
  };
  return `<div class="crv-head">${passed(x) ? tag('自动通过', 'ok') : gate(x)}${editable(x) && !ed ? `<button type="button" class="crv-editbtn" data-edit="start"><svg class="ui-ic" aria-hidden="true"><use href="#i-edit"/></svg>${own(x) ? '修改正文' : '修改译文'}</button>` : ''}${ed ? `<input class="crv-title" data-title maxlength="300" value="${esc(ed.title)}" aria-label="标题">` : `<h3>${esc(x.title)}</h3>`}<p>${own(x) ? '团队自编课程' : zh(x) ? `中文原文，未翻译 · ${esc(x.source_author || '作者不详')}` : `<span lang="en">${esc(x.source_title)}</span> · ${esc(x.source_author || '作者不详')}`} · 版本 ${esc(x.translation_version)}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看原文</a>` : ''}</p></div>
    ${x.review ? `<div class="crv-note ${x.review.decision === 'allow' ? 'ok' : 'bad'}"><strong>${esc(x.review.reviewer)} ${x.review.decision === 'allow' ? '已通过' : '已退回'}</strong>，${time(x.review.reviewed_at)}<br>${esc(x.review.reason)}</div>` : ''}
    ${passed(x) ? `<div class="crv-note ok"><strong>已自动通过</strong>，${time(x.auto_pass.passed_at)}<br>评分 ${Number(x.auto_pass.score)}（门槛 ${Number(x.auto_pass.min_score)}），自动检查标出 ${Number(x.auto_pass.marks)} 处。还没有人看过；发现问题可以修改，或直接退回，已经推送的会马上撤下。</div>` : ''}
    ${stale(x) ? '<div class="crv-note hot">原文已经更新，这份自动通过的旧译文仍可能在读者那里。需要的话可以退回，会马上撤下。</div>' : ''}
    ${x.errors.length ? '<div class="crv-note bad">自动检查发现错误，不能直接通过。请修改标出的段落，或退回重新翻译。</div>' : ''}
    ${x.gate_status === 'audit_required' ? '<div class="crv-note">正在自动检查，约一分钟后可以复核，页面会自动更新。</div>' : ''}
    ${x.revised_by ? `<div class="crv-note">${esc(x.revised_by)} 在上一版译文基础上修改。</div>` : ''}
    ${x.gate_status === 'ready' && x.review ? `<div class="crv-note">已经通过的译文也可以再改。改完要重新复核，通过之前读者看到的还是这一版。</div>` : ''}
    ${x.superseded_by ? `<div class="crv-note">这一版已被修改，<a href="#" data-open="${x.superseded_by}">查看最新版</a></div>` : ''}
    ${loose.length ? `<div class="crv-note hot">${loose.map((f) => `<strong>${esc(f.label)}</strong>：${esc(f.hint)}`).join('<br>')}</div>` : ''}
    ${flagged.length ? `<div class="crv-note hot">要重点核对：${flagged.map((s) => `<a href="#crv-s${s.no}" data-jump="${s.no}">第 ${s.no} 段</a>`).join('、')}</div>` : ''}
    ${(x.siblings || []).map((s) => `<div class="crv-note">同一篇文章还有译文 ${esc(s.translation_version)}（${esc((GATE[s.gate_status] || [s.gate_status])[0])}），两份分别复核。<a href="#" data-open="${s.document_id}">查看</a></div>`).join('')}
    <div class="crv-table"><div class="crv-pair crv-th"><div class="no"></div>${one ? '<div class="same">正文</div>' : '<div>原文</div><div>译文</div>'}</div>${x.sections.map(pair).join('')}</div>
    ${notesHtml(x)}
    ${ed ? `<div class="crv-act"><div class="foot"><span id="crvMsg">修改标题、${own(x) ? '正文' : '译文'}或注释后保存</span><button type="button" class="crv-reject" data-edit="cancel">放弃</button><button type="button" data-edit="save" disabled>保存为新版本</button></div></div>` : pending ? `<div class="crv-act"><div class="crv-chips">${(own(x) ? OWN_REASONS : zh(x) ? ZH_REASONS : REASONS).map((r) => `<button type="button" data-reason="${r}" aria-pressed="${(st.drafts[x.audit_id] || '').split('；').includes(r)}">${r}</button>`).join('')}</div>
      <div class="foot"><textarea id="crvReason" rows="1" maxlength="1000" placeholder="复核理由（必填），可点选上面的常用说法" aria-label="复核理由">${esc(st.drafts[x.audit_id] || '')}</textarea><button type="button" class="crv-reject" data-decide="reject">退回</button>${stale(x) ? '' : '<button type="button" data-decide="allow">通过</button>'}</div><p id="crvMsg">${HINT}</p></div>` : ''}`;
}

function draw() {
  const side = `<div class="crv-side"><div class="crv-seg" role="group" aria-label="复核状态">${[['pending', '待复核'], ...(st.auto === null ? [] : [['auto', `自动通过${st.auto ? ` ${st.auto}` : ''}`]]), ['done', '已处理'], ['all', '全部']].map(([k, t]) => `<button type="button" data-tab="${k}" aria-pressed="${st.tab === k}">${t}</button>`).join('')}</div>
    <div class="crv-list" ${st.items?.length ? '' : 'hidden'}>${(st.items || []).map((x) => `<button type="button" class="crv-item" data-open="${x.document_id}" aria-current="${x.document_id === st.id}"><strong>${esc(x.title)}</strong><small>${own(x) ? '团队自编课程' : zh(x) ? '中文原文' : esc(x.source_title)}</small><span class="crv-tags">${st.tab === 'pending' && x.gate_status === 'review' ? '' : passed(x) ? tag('自动通过', 'ok') : gate(x)}${x.flags.some((f) => f.section) ? tag(`${x.flags.filter((f) => f.section).length} 处要核对`, 'hot') : ''}</span></button>`).join('')}</div></div>`;
  const main = st.error ? `<div class="crv-empty">${esc(st.error)}</div>`
    : st.items === null ? '<div class="crv-empty">正在加载…</div>'
    : !st.configured ? '<div class="crv-empty">还没有配置 QA Learn 的地址和密钥。请在服务器环境变量中设置 APP_QA_LEARN_REVIEW_URL 和 APP_QA_LEARN_API_KEY 后重启服务。</div>'
    : !st.items.length && !st.id ? `<div class="crv-empty">${st.tab === 'pending' ? '都复核完了，有新的译文需要确认时会显示在这里。' : st.tab === 'auto' ? '没有自动通过、还没人看过的文章。门槛在“学习安排”里设定。' : '没有内容。'}</div>`
    : drawItem(st.item);
  root().innerHTML = side + `<div class="crv-main">${main}</div>`;
}

const HINT = '结论保存后不能修改。通过后进入每日文章的排期，到时会发布给团队。';
function syncReason() {
  const box = document.getElementById('crvReason'), msg = document.getElementById('crvMsg');
  st.drafts[st.item.audit_id] = box.value;
  const parts = box.value.split('；');
  root().querySelectorAll('[data-reason]').forEach((b) => b.setAttribute('aria-pressed', parts.includes(b.dataset.reason)));
  if (box.value.trim() && msg) { msg.textContent = HINT; msg.className = ''; }
}
function onInput(e) {
  const d = e.target.dataset;
  if (e.target.id === 'crvReason' && st.item) syncReason();
  if (!st.edit) return;
  if (d.sec) st.edit.secs[d.sec] = e.target.value;
  else if (d.note) st.edit.notes[d.note][d.k] = e.target.value;
  else if ('title' in d) st.edit.title = e.target.value;
  else return;
  syncEdit();
}

async function onClick(e) {
  const b = e.target.closest('[data-edit],[data-tab],[data-open],[data-jump],[data-reason],[data-decide]');
  if (!b || st.busy) return;
  if (b.tagName === 'A') e.preventDefault();
  const d = b.dataset;
  if (d.edit === 'start') { st.edit = { title: st.item.title, secs: {}, notes: st.item.term_notes.map((n) => ({ ...n })) }; draw(); }
  else if (d.edit === 'cancel') { if (await leaveEdit()) draw(); }
  else if (d.edit === 'save') await locked(saveEdit);
  else if (d.tab) { if (await leaveEdit()) { st.tab = d.tab; await loadList(); } }
  else if (d.open) { await openItem(Number(d.open)); root().querySelector('.crv-main')?.scrollIntoView({ block: 'nearest' }); }
  else if (d.jump) document.getElementById('crv-s' + d.jump)?.scrollIntoView({ block: 'center' });
  else if (d.reason) {
    const box = document.getElementById('crvReason'), parts = box.value.split('；').filter((s) => s.trim());
    box.value = (parts.includes(d.reason) ? parts.filter((p) => p !== d.reason) : [...parts, d.reason]).join('；');
    syncReason();
  } else if (d.decide) await decide(d.decide);
}

async function decide(decision) {
  const x = st.item, reason = (document.getElementById('crvReason')?.value || '').trim(), msg = document.getElementById('crvMsg');
  const say = (t) => { const m = document.getElementById('crvMsg'); if (m) { m.textContent = t; m.className = 'err'; } };
  if (reason.length < 2) { say('请先填写复核理由'); document.getElementById('crvReason')?.focus(); return; }
  const word = decision === 'allow' ? '通过' : '退回';
  if (!(await confirmDialog({ title: `${word}这份${own(x) ? '课程' : zh(x) ? '文章' : '译文'}？`, message: `${x.title}（版本 ${x.translation_version}）。${(passed(x) || stale(x)) && decision === 'reject' ? '已经推送的会马上撤下。' : ''}结论保存后不能修改。`, okText: `确认${word}`, danger: decision === 'reject', icon: decision === 'reject' ? 'i-x-circle' : 'i-check' }))) return;
  if (msg) { msg.textContent = '正在保存…'; msg.className = ''; }
  await locked(async () => { try {
    const r = await json(`/content-review/audits/${x.audit_id}/decision`, { method: 'POST', body: { decision, reason } });
    delete st.drafts[x.audit_id];
    window.showMessage?.(r.message, 'success');
    await loadList();
  } catch (e) { say(e.message); } });
}

/** 从学习安排点“去复核”：下次打开时定位到这份译文。正在修改别的译文时先问要不要放弃。 */
function focus(id, tab) { st.want = id || 0; st.wantTab = tab || ''; }
window.OmniQAContentReviewTab = { activate, refreshBadge, focus };
