import { api } from '../api.js';
import { confirmDialog } from '../components/dialog.js?v=20261130-bv-1';
import '../md-lite.js?v=20261229-1';

// QA Learn 译文复核（仅管理员）。标题和正文来自外部文章与模型，一律转义或经 MdLite 渲染。
const { render, esc } = window.MdLite;
const GATE = { review: ['待复核', 'hot'], ready: ['已通过', 'ok'], rejected: ['已退回', 'bad'], blocked: ['检查未通过', 'bad'], stale_source: ['原文已更新', ''], audit_required: ['等待检查', ''] };
const REASONS = ['已对照原文，译文准确', '标记处与原文意思一致', '有漏译', '意思与原文不符', '术语不正确', '语气比原文绝对'];
const st = { tab: 'pending', items: null, id: null, item: null, seq: 0, error: '', configured: true, drafts: {} };

const root = () => document.getElementById('contentReviewRoot');
const tag = (text, cls = '') => `<span class="crv-tag ${cls}">${esc(text)}</span>`;
const gate = (x) => tag(...(GATE[x.gate_status] || [x.gate_status]));
const time = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }); };
const json = async (url, opt) => (await api(url, opt)).json();

function setBadge(n) {
  const el = document.getElementById('tabContentReviewBadge');
  if (el) { el.textContent = n > 99 ? '99+' : n; el.classList.toggle('hidden', !n); }
}
export async function refreshBadge() {
  try { setBadge((await json('/content-review/items?status=pending')).pending_count); } catch { setBadge(0); }
}

export async function activate() {
  const el = root();
  if (!el.dataset.bound) { el.dataset.bound = '1'; el.addEventListener('click', onClick); el.addEventListener('input', onInput); }
  await loadList();
}

async function loadList() {
  const seq = ++st.seq;
  st.error = ''; st.items = null; draw();
  try {
    const d = await json(`/content-review/items?status=${st.tab}`);
    if (seq !== st.seq) return;
    st.items = d.items; st.configured = d.configured; setBadge(d.pending_count);
    const keep = d.items.find((x) => x.document_id === st.id) || d.items[0];
    st.id = keep?.document_id ?? null; st.item = null;
  } catch (e) { if (seq !== st.seq) return; st.error = e.message; st.item = null; }
  draw();
  if (st.id && !st.error) await openItem(st.id);
}

async function openItem(id) {
  const seq = ++st.seq;
  st.id = id; st.item = null; draw();
  try { const x = await json(`/content-review/items/${id}`); if (seq === st.seq) { st.item = x; draw(); } }
  catch (e) { if (seq === st.seq) { st.item = { error: e.message }; draw(); } }
}

function drawItem(x) {
  if (!x) return '<div class="crv-empty">正在加载…</div>';
  if (x.error) return `<div class="crv-empty">${esc(x.error)}</div>`;
  const url = /^https?:\/\//i.test(x.source_url || '') ? x.source_url : '';
  const flagged = x.sections.filter((s) => s.flags.length);
  const loose = [...x.errors, ...x.flags].filter((f) => !f.section);
  const pending = x.gate_status === 'review' && x.audit_id;
  const pair = (s) => {
    const same = s.source.trim() === s.target.trim();
    return `<div class="crv-pair ${s.flags.length ? 'flagged' : ''}" id="crv-s${s.no}"><div class="no">${s.no}</div>${same ? `<div class="same md">${render(s.source)}</div>` : `<div class="en md" lang="en">${render(s.source)}</div><div class="md">${render(s.target)}</div>`}${s.flags.length ? `<div class="why">${s.flags.map((f) => `<strong>${esc(f.label)}</strong>：${esc(f.hint)}`).join('<br>')}</div>` : ''}</div>`;
  };
  return `<div class="crv-head">${gate(x)}<h3>${esc(x.title)}</h3><p>${esc(x.source_title)} · ${esc(x.source_author || '作者不详')} · 译文 ${esc(x.translation_version)}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看原文</a>` : ''}</p></div>
    ${x.review ? `<div class="crv-note ${x.review.decision === 'allow' ? 'ok' : 'bad'}"><strong>${esc(x.review.reviewer)} ${x.review.decision === 'allow' ? '已通过' : '已退回'}</strong>，${time(x.review.reviewed_at)}<br>${esc(x.review.reason)}</div>` : ''}
    ${x.errors.length ? '<div class="crv-note bad">自动检查发现错误，不能人工通过，需要重新翻译。</div>' : ''}
    ${loose.length ? `<div class="crv-note hot">${loose.map((f) => `<strong>${esc(f.label)}</strong>：${esc(f.hint)}`).join('<br>')}</div>` : ''}
    ${flagged.length ? `<div class="crv-note hot">要重点核对：${flagged.map((s) => `<a href="#crv-s${s.no}" data-jump="${s.no}">第 ${s.no} 段</a>`).join('、')}</div>` : ''}
    ${(x.siblings || []).map((s) => `<div class="crv-note">同一篇文章还有译文 ${esc(s.translation_version)}（${esc((GATE[s.gate_status] || [s.gate_status])[0])}），两份分别复核。<a href="#" data-open="${s.document_id}">查看</a></div>`).join('')}
    <div class="crv-table"><div class="crv-pair crv-th"><div class="no"></div><div>原文</div><div>译文</div></div>${x.sections.map(pair).join('')}</div>
    ${pending ? `<div class="crv-act"><div class="crv-chips">${REASONS.map((r) => `<button type="button" data-reason="${r}" aria-pressed="${(st.drafts[x.audit_id] || '').split('；').includes(r)}">${r}</button>`).join('')}</div>
      <textarea id="crvReason" rows="2" maxlength="1000" placeholder="复核理由（必填），可点选上面的常用说法" aria-label="复核理由">${esc(st.drafts[x.audit_id] || '')}</textarea>
      <div class="foot"><span id="crvMsg">${HINT}</span><button type="button" class="crv-reject" data-decide="reject">退回</button><button type="button" data-decide="allow">通过</button></div></div>` : ''}`;
}

function draw() {
  const side = `<div class="crv-side"><div class="crv-seg" role="group" aria-label="复核状态">${[['pending', '待复核'], ['done', '已处理'], ['all', '全部']].map(([k, t]) => `<button type="button" data-tab="${k}" aria-pressed="${st.tab === k}">${t}</button>`).join('')}</div>
    <div class="crv-list">${(st.items || []).map((x) => `<button type="button" class="crv-item" data-open="${x.document_id}" aria-current="${x.document_id === st.id}"><strong>${esc(x.title)}</strong><small>${esc(x.source_title)}</small><span class="crv-tags">${gate(x)}${x.flags.length ? tag(`${x.flags.length} 处要核对`, 'hot') : ''}${tag('译文 ' + x.translation_version)}</span></button>`).join('')}</div></div>`;
  const main = st.error ? `<div class="crv-empty">${esc(st.error)}</div>`
    : st.items === null ? '<div class="crv-empty">正在加载…</div>'
    : !st.configured ? '<div class="crv-empty">还没有配置 QA Learn 的地址和密钥。请在服务器环境变量中设置 APP_QA_LEARN_REVIEW_URL 和 APP_QA_LEARN_API_KEY 后重启服务。</div>'
    : !st.items.length ? `<div class="crv-empty">${st.tab === 'pending' ? '都复核完了，有新的译文需要确认时会显示在这里。' : '没有内容。'}</div>`
    : drawItem(st.item);
  root().innerHTML = side + `<div class="crv-main">${main}</div>`;
}

const HINT = '结论保存后不能修改。通过只表示可以进入后续加工，不会直接发布。';
function syncReason() {
  const box = document.getElementById('crvReason'), msg = document.getElementById('crvMsg');
  st.drafts[st.item.audit_id] = box.value;
  const parts = box.value.split('；');
  root().querySelectorAll('[data-reason]').forEach((b) => b.setAttribute('aria-pressed', parts.includes(b.dataset.reason)));
  if (box.value.trim() && msg) { msg.textContent = HINT; msg.className = ''; }
}
function onInput(e) { if (e.target.id === 'crvReason' && st.item) syncReason(); }

async function onClick(e) {
  const b = e.target.closest('[data-tab],[data-open],[data-jump],[data-reason],[data-decide]');
  if (!b) return;
  if (b.tagName === 'A') e.preventDefault();
  const d = b.dataset;
  if (d.tab) { st.tab = d.tab; await loadList(); }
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
  if (!(await confirmDialog({ title: `${word}这份译文？`, message: `${x.title}（译文 ${x.translation_version}）。结论保存后不能修改。`, okText: `确认${word}`, danger: decision === 'reject', icon: decision === 'reject' ? 'i-x-circle' : 'i-check' }))) return;
  const buttons = [...root().querySelectorAll('[data-decide]')];
  buttons.forEach((b) => { b.disabled = true; });
  if (msg) { msg.textContent = '正在保存…'; msg.className = ''; }
  try {
    const r = await json(`/content-review/audits/${x.audit_id}/decision`, { method: 'POST', body: { decision, reason } });
    delete st.drafts[x.audit_id];
    window.showMessage?.(r.message, 'success');
    await loadList();
  } catch (e) { say(e.message); buttons.forEach((b) => { b.disabled = false; }); }
}

window.OmniQAContentReviewTab = { activate, refreshBadge };
