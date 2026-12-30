import { api } from '../api.js';
import '../md-lite.js?v=20261229-1';

// 学习安排（仅管理员）：接下来推哪些、每个板块往哪个方向推、系统推荐。
// 标题和简介来自外部文章与模型，一律转义。
const { esc } = window.MdLite;
const LEVEL = ['', '入门', '初级', '中级', '高级', '专家'];
const STAGE = { ready: ['可发布', 'ok'], review: ['待复核', 'hot'], checking: ['自动检查中', ''], translating: ['翻译中', ''], queued: ['待翻译', ''], new: ['未翻译', ''], blocked: ['检查未通过', 'bad'] };
const st = { d: null, error: '', busy: false, edit: 0, draft: null, find: null, seq: 0, fseq: 0, timer: 0 };
const root = () => document.getElementById('learningSteerRoot');
const json = async (url, opt) => (await api(url, opt)).json();
const send = (method, url, body) => json(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
const say = (m, kind = 'success') => window.showMessage?.(m, kind);
const tag = (text, cls = '') => `<span class="dly-tag ${cls}">${esc(text)}</span>`;
const lv = (n) => LEVEL[n] || '未分级';
const topic = (id) => st.d.topics.find((t) => t.id === id);
const dir = (tid, id) => topic(tid)?.options.find((o) => o.id === id)?.name;
const name = (x) => `<strong>${esc(x.title_zh || x.title)}</strong>${x.title_zh && x.title_zh !== x.title ? `<small lang="en">${esc(x.title)}</small>` : ''}`;
const facts = (x) => [lv(x.level), dir(x.topic_id, x.direction_id), x.needs_code ? '需要懂代码' : '', x.source].filter(Boolean).map(esc).join(' · ');

export async function activate() {
  const el = root();
  if (!el.dataset.bound) {
    el.dataset.bound = '1';
    el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('submit', onSubmit); el.addEventListener('input', onInput);
  }
  await Promise.all([load(), st.find ? find(true) : null]);
}
async function load() {
  const seq = ++st.seq;
  try { const d = await json('/learning-steer'); if (seq !== st.seq) return; st.d = d; st.error = ''; }
  catch (e) { if (seq !== st.seq) return; st.error = e.message; }
  draw();
}
/** 写操作：同一时间只发一个，完成后以服务端的结果为准重新显示。 */
async function act(job, done) {
  if (st.busy) return false;
  st.busy = true; root().setAttribute('aria-busy', 'true');
  let ok = false;
  try { const r = await job(); ok = true; say(done(r)); } catch (e) { say(e.message, 'error'); }
  // 刷新完才放开，避免按旧的排期再提交一次
  try { if (ok) st.draft = null; await Promise.all([load(), st.find ? find(true) : null]); } finally { st.busy = false; root().removeAttribute('aria-busy'); }
  return ok;
}

function draw() {
  const el = root(), d = st.d;
  if (!d || !d.supported) {
    el.innerHTML = `<div class="dly-none">${st.error ? esc(st.error) : !d ? '正在加载…' : d.configured ? 'QA Learn 还没有升级到支持学习安排的版本' : '还没有配置 QA Learn'}</div>`;
    return;
  }
  const g = d.grading, keep = document.activeElement?.id;
  el.innerHTML = `${st.error ? `<p class="str-warn">${esc(st.error)}，下面是上一次的内容</p>` : ''}
    <section class="str-box"><header><h3>接下来推送</h3><p>${d.enabled ? `每个工作日 ${esc(d.publish_at)} 推送 ${Number(d.per_day)} 篇，按顺序取第一篇通过复核的` : '每日推送还没有开启。可以先排好，系统会照常翻译，等你复核'}</p></header>${queueHtml(d.queue)}</section>
    <section><header class="str-h"><h3>各板块的方向和推荐</h3><p>${gradeText(g)}</p></header><div class="str-grid">${d.topics.map(cardHtml).join('')}</div></section>
    <section id="strFind" class="str-box" ${st.find ? '' : 'hidden'}></section>`;
  if (st.find) drawFind();
  if (keep && !document.activeElement?.id) document.getElementById(keep)?.focus();
}
function gradeText(g) {
  if (g.paused) return `AI 分级已暂停：${esc(g.paused)}。没有分级的文章暂用评估时的难度`;
  if (!g.waiting) return `可选的 ${g.graded} 篇都已由 AI 分级`;
  return `AI 已分级 ${g.graded} 篇，还有 ${g.waiting} 篇${g.enabled ? '在排队' : '没有分级（AI 分级还没有开启）'}，暂用评估时的难度`;
}
function queueHtml(q) {
  if (!q.length) return '<div class="dly-none">还没有排任何文章，从下面的推荐里选一篇</div>';
  return `<ol class="str-queue">${q.map((x, i) => `<li><span class="n">${i + 1}</span><div>${name(x)}<span class="str-meta">${esc(topic(x.topic_id)?.name)} · ${facts(x)}</span></div>
    <div class="str-tags">${tag(...(STAGE[x.stage] || [x.stage]))}${x.picked_by ? tag(`${x.picked_by} 指定`, 'hot') : tag('系统选的')}</div>
    <div class="str-act"><button type="button" class="secondary" id="strUp${x.id}" data-up="${i}" ${i ? '' : 'disabled'} aria-label="上移：${esc(x.title_zh || x.title)}">上移</button><button type="button" class="secondary" id="strDown${x.id}" data-down="${i}" ${i < q.length - 1 ? '' : 'disabled'} aria-label="下移：${esc(x.title_zh || x.title)}">下移</button><button type="button" class="secondary" data-drop="${x.id}" aria-label="移出：${esc(x.title_zh || x.title)}">移出</button></div></li>`).join('')}</ol>`;
}
function wayText(t) {
  if (!t.active) return '已暂停，系统不会自动选这个板块';
  const only = t.directions.map((i) => dir(t.id, i)).filter(Boolean);
  return [t.level_min === 1 && t.level_max === 5 ? '难度不限' : t.level_min === t.level_max ? `只推${lv(t.level_min)}` : `${lv(t.level_min)}到${lv(t.level_max)}`, only.length ? `只推${only.join('、')}` : '方向不限', t.allow_code ? '' : '不要需要懂代码的'].filter(Boolean).join('，');
}
function cardHtml(t) {
  const max = Math.max(1, ...t.levels.map((l) => l.left));
  return `<article class="str-card ${t.active ? '' : 'off'}"><header><h4>${esc(t.name)}</h4><button type="button" class="secondary" id="strEdit${t.id}" data-edit="${t.id}" aria-expanded="${st.edit === t.id}">${st.edit === t.id ? '收起' : '调整方向'}</button></header>
    <p class="str-way">${esc(wayText(t))}${t.steered_by ? `<small>${esc(t.steered_by)} 设定</small>` : ''}</p>
    ${st.edit === t.id ? formHtml(t) : ''}
    <div class="str-levels" role="img" aria-label="${esc(t.levels.map((l) => `${lv(l.level)}可选 ${l.left} 篇，已推 ${l.published} 篇`).join('；'))}">${t.levels.map((l) => `<div class="${l.level >= t.level_min && l.level <= t.level_max ? '' : 'out'}"><i style="height:${l.left ? Math.max(3, Math.round((l.left / max) * 30)) : 0}px"></i><b>${l.left}</b><span>${lv(l.level)}</span></div>`).join('')}</div>
    ${!t.total ? '<p class="str-empty">这个板块还没有通过评估的文章</p>' : `<h5>系统推荐${t.next_level ? `<small>接下来适合${lv(t.next_level)}</small>` : ''}</h5>
      ${t.recommended.length ? `<ul class="str-rec">${t.recommended.map(recHtml).join('')}</ul>` : `<p class="str-empty">没有符合当前方向的文章${t.directions.length && st.d.grading.waiting ? '。限定方向后，只有 AI 分级过的文章才能对上' : ''}</p>`}
      <button type="button" class="dly-link" data-find="${t.id}">查看全部 ${t.total} 篇</button>`}</article>`;
}
const recHtml = (x) => `<li><div>${name(x)}<span class="str-meta">${facts(x)} · 约 ${Number(x.minutes)} 分钟</span>${x.summary ? `<p>${esc(x.summary)}</p>` : ''}<span class="str-why">${x.reasons.map((r) => tag(r)).join('')}</span></div>${pinBtn(x)}</li>`;
const pinBtn = (x) => `<button type="button" data-pin="${x.article_id}" aria-label="推这篇：${esc(x.title_zh || x.title)}">推这篇</button>`;
function formHtml(t0) {
  const t = st.draft ? { ...t0, ...st.draft } : t0; // 保存失败时保留刚才填的内容
  const sel = (k, v) => `<select name="${k}">${[1, 2, 3, 4, 5].map((i) => `<option value="${i}" ${i === v ? 'selected' : ''}>${lv(i)}</option>`).join('')}</select>`;
  return `<form class="str-form" data-topic="${t.id}"><label class="ck"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}>推送这个板块</label>
    <div class="two"><label>最低难度${sel('level_min', t.level_min)}</label><label>最高难度${sel('level_max', t.level_max)}</label></div>
    <fieldset><legend>只推这些方向（都不选表示不限）</legend>${t.options.map((o) => `<label class="ck"><input type="checkbox" name="directions" value="${o.id}" ${t.directions.includes(o.id) ? 'checked' : ''}><span>${esc(o.name)}<small>${esc(o.hint)}，可选 ${Number(o.left)} 篇</small></span></label>`).join('')}</fieldset>
    <label class="ck"><input type="checkbox" name="allow_code" ${t.allow_code ? 'checked' : ''}>可以推需要懂代码的文章</label>
    <p class="str-meta">保存后，系统自动选的文章会按新方向调整；你指定的文章不受影响。</p><button type="submit">保存方向</button></form>`;
}

// ── 全部候选 ───────────────────────────────────
function openFind(t) { st.find = { topic: t, level: '', direction: '', q: '', fits: false, items: null, total: 0 }; draw(); find(); document.getElementById('strFind').scrollIntoView({ block: 'start' }); }
async function find(keep, more) {
  const f = st.find, seq = ++st.fseq;
  const q = new URLSearchParams({ topic: f.topic, ...(f.level ? { level: f.level } : {}), ...(f.direction ? { direction: f.direction } : {}), ...(f.q ? { q: f.q } : {}), ...(f.fits ? { fits: 'true' } : {}), ...(more ? { offset: f.items.length } : {}) });
  if (!keep && !more) { f.items = null; listFind(); }
  try { const d = await json(`/learning-steer/candidates?${q}`); if (seq !== st.fseq || st.find !== f) return; f.items = more ? f.items.concat(d.items) : d.items; f.total = d.total; f.error = ''; }
  catch (e) { if (seq !== st.fseq || st.find !== f) return; f.error = e.message; }
  listFind();
}
function drawFind() {
  const f = st.find, t = topic(f.topic), opt = (v, text, cur) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(text)}</option>`;
  document.getElementById('strFind').innerHTML = `<header><h3>${esc(t.name)}：全部可选文章</h3><button type="button" class="secondary" data-close-find>关闭</button></header>
    <div class="str-filter"><input type="search" id="strQ" placeholder="搜索标题或简介" aria-label="搜索标题或简介" maxlength="100" value="${esc(f.q)}"><select data-f="level" aria-label="难度">${opt('', '全部难度', f.level)}${[1, 2, 3, 4, 5].map((i) => opt(i, lv(i), f.level)).join('')}</select>
    <select data-f="direction" aria-label="方向">${opt('', '全部方向', f.direction)}${t.options.map((o) => opt(o.id, o.name, f.direction)).join('')}</select><label class="ck"><input type="checkbox" data-f="fits" ${f.fits ? 'checked' : ''}>只看符合当前方向的</label></div><div id="strList" aria-live="polite"></div>`;
  listFind();
}
function listFind() {
  const f = st.find, el = document.getElementById('strList');
  if (!el || !f) return;
  if (f.error) { el.innerHTML = `<div class="dly-none">${esc(f.error)}</div>`; return; }
  if (!f.items) { el.innerHTML = '<div class="dly-none">正在加载…</div>'; return; }
  el.innerHTML = f.items.length ? `<p class="str-meta">共 ${f.total} 篇，按推荐程度排列</p><ul class="str-rec wide">${f.items.map((x) => `<li><div>${name(x)}<span class="str-meta">${facts(x)} · 约 ${Number(x.minutes)} 分钟${/^https:\/\//i.test(x.url) ? ` · <a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">看原文</a>` : ''}</span>
    ${x.summary ? `<p>${esc(x.summary)}</p>` : ''}${x.prerequisites.length ? `<p class="str-meta">最好先知道：${x.prerequisites.map(esc).join('、')}</p>` : ''}<span class="str-why">${x.removed ? tag('你移出过', 'bad') : ''}${x.fits ? '' : tag('不符合当前方向', 'hot')}${x.reasons.map((r) => tag(r)).join('')}</span></div>
    <div class="str-side">${pinBtn(x)}<label>难度<select data-level="${x.article_id}" title="${esc(x.level_reason || 'AI 还没有分级，这是评估时的难度')}">${[1, 2, 3, 4, 5].map((i) => opt2(i, x.level)).join('')}</select></label></div></li>`).join('')}</ul>${f.items.length < f.total ? '<button type="button" class="secondary" data-more>加载更多</button>' : ''}` : '<div class="dly-none">没有符合条件的文章</div>';
}
const opt2 = (i, cur) => `<option value="${i}" ${i === cur ? 'selected' : ''}>${lv(i)}</option>`;

// ── 操作 ─────────────────────────────────────
function onClick(e) {
  const b = e.target.closest('button');
  if (!b || b.type === 'submit') return;
  const d = b.dataset, q = st.d?.queue || [];
  if (st.busy) return;
  if (d.pin) act(() => send('POST', '/learning-steer/queue', { article_id: Number(d.pin) }), () => '已排入。还没翻译的会先翻译，你复核通过后推送');
  else if (d.drop) act(() => send('DELETE', `/learning-steer/queue/${d.drop}`), () => '已移出，系统不会再自动选它，需要时可以重新指定');
  else if (d.up || d.down) {
    const i = Number(d.up ?? d.down), j = d.up ? i - 1 : i + 1, ids = q.map((x) => x.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    act(() => send('PUT', '/learning-steer/queue', { ids, base: q.map((x) => x.id) }), () => '顺序已更新');
  } else if (d.edit) { st.edit = st.edit === Number(d.edit) ? 0 : Number(d.edit); st.draft = null; draw(); }
  else if (d.find) openFind(Number(d.find));
  else if ('closeFind' in d) { st.find = null; draw(); }
  else if ('more' in d) { b.disabled = true; find(true, true); }
}
async function onSubmit(e) {
  e.preventDefault();
  const f = new FormData(e.target), id = Number(e.target.dataset.topic);
  const body = { active: f.has('active'), allow_code: f.has('allow_code'), level_min: Number(f.get('level_min')), level_max: Number(f.get('level_max')), directions: f.getAll('directions').map(Number), version: topic(id).version };
  if (body.level_min > body.level_max) { say('最低难度不能高于最高难度', 'error'); return; }
  const { version, ...draft } = body; st.draft = draft;
  if (await act(() => send('PUT', `/learning-steer/topics/${id}`, body), (r) => `方向已保存${r.dropped ? `，撤下 ${r.dropped} 篇不符合的` : ''}`)) { st.edit = 0; draw(); }
}
function onChange(e) {
  const d = e.target.dataset;
  if (d.level) act(() => send('PUT', `/learning-steer/articles/${d.level}/level`, { level: Number(e.target.value) }), () => '难度已更正，AI 不会再改');
  else if (d.f) { st.find[d.f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; find(); }
}
function onInput(e) {
  if (e.target.id !== 'strQ') return;
  st.find.q = e.target.value.trim(); clearTimeout(st.timer); st.timer = setTimeout(() => st.find && find(), 300);
}
window.OmniQALearningSteerTab = { activate };
