import { api } from '../api.js';
import '../md-lite.js?v=20261229-1';
import '../push-plan.js?v=20270102-1';
import '../quiz-maker.js?v=20270102-1';

// AI 出题（仅管理员）：选推送过的文章 → AI 出题 → 逐题看过、选用 → 成为答题活动草稿，照常编辑和开始。
// 标题和题目来自外部文章与模型，一律转义。
const { esc } = window.MdLite, P = window.PushPlan, Q = window.QuizMaker;
const st = { d: null, a: null, x: null, id: '', view: 'list', pick: new Set(), dr: null, edit: null, form: null, name: '', error: '', busy: false, seq: 0, timer: 0 };
const root = () => document.getElementById('learningQuizAiRoot');
const json = async (url, opt) => (await api(url, opt)).json();
const send = (method, url, body) => json(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
const say = (m, kind = 'success') => window.showMessage?.(m, kind);
const ic = (n) => `<svg class="ui-ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const tag = ([text, cls]) => `<span class="dly-tag ${cls}">${esc(text)}</span>`;
const URL0 = '/learning-quiz-ai';

export async function activate() {
  const el = root();
  if (!el.dataset.bound) { el.dataset.bound = '1'; el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('input', onInput); el.addEventListener('submit', onSubmit); }
  await refresh();
}
/** 当前页面的数据；离开后才回来的结果不用。 */
async function refresh() {
  const seq = ++st.seq, id = st.id, view = st.view;
  clearTimeout(st.timer);
  if (!st.d) draw();
  try {
    const [d, x, a] = await Promise.all([json(URL0), view === 'set' ? json(`${URL0}/${id}`) : null, view === 'new' && !st.a ? json(`${URL0}/articles`) : null]);
    if (seq !== st.seq) return;
    st.error = ''; st.d = d;
    if (x) { if (!st.name) st.name = x.title; st.x = x; st.dr ||= keep().load(); }
    if (a) st.a = a;
  } catch (e) { if (seq !== st.seq) return; st.error = e.message; if (view === 'set' && !st.x) { st.view = 'list'; say(e.message, 'error'); } }
  draw();
  // 正在出题时隔一会儿看一次；切走了就停
  if ((st.view === 'set' ? st.x?.waiting : st.d?.items.some((i) => i.waiting)) && !Q.trouble(st.d)) st.timer = setTimeout(function again() { if (st.edit) st.timer = setTimeout(again, 10000); else if (root().offsetParent && !st.busy) refresh(); }, 10000);
}
async function act(job, done) {
  if (st.busy) return false;
  st.busy = true; root().setAttribute('aria-busy', 'true'); root().inert = true;
  let r;
  try { r = await job(); if (done) say(done(r)); } catch (e) { say(e.message, 'error'); } finally { st.busy = false; root().inert = false; root().removeAttribute('aria-busy'); }
  if (!r) await refresh();
  return r;
}
const keep = () => Q.store(window.currentUser?.id, st.id);
const saved = () => { keep().save(st.dr); draw(); };
function go(view, id = '') { st.view = view; st.id = id; st.x = null; st.name = ''; st.dr = null; st.edit = null; draw(); root().scrollIntoView({ block: 'nearest' }); return refresh(); }

// ── 页面 ─────────────────────────────────────
function draw() {
  const el = root(), keep = el.contains(document.activeElement) ? document.activeElement.id : '', d = st.d;
  if (!d) el.innerHTML = `<div class="dly-none">${st.error ? esc(st.error) : '正在加载…'}</div>`;
  else el.innerHTML = `${st.error ? `<p class="qai-warn">${esc(st.error)}，下面是上一次的内容</p>` : ''}${st.view === 'new' ? newHtml(d) : st.view === 'set' ? setHtml() : listHtml(d)}`;
  if (keep) document.getElementById(keep)?.focus({ preventScroll: true });
}
function listHtml(d) {
  const bad = Q.trouble(d);
  return `<header class="qai-top"><div><h3>AI 出题</h3><p>根据推送过的文章出题，你逐题看过、选用后才会变成答题活动。建议等大家读完再开始答题</p></div><div class="btns">${'waiting' in d ? `<button type="button" role="switch" class="str-sw" id="qaiPower" data-power aria-checked="${!!d.enabled}">AI 出题</button>` : ''}${d.supported && d.enabled ? `<button type="button" id="qaiNew" data-new>${ic('plus')}出一份题</button>` : ''}</div></header>
    ${bad ? `<p class="qai-warn">${esc(bad)}${d.paused ? '。处理好以后，在下面没出成的那份里点“重新出题”继续' : ''}</p>` : `<p class="qai-room">今天已调用 AI ${Number(d.used)} / ${Number(d.daily)} 次，每篇文章一次</p>`}
    ${d.items.length ? `<ul class="qai-list">${d.items.map((x) => `<li><button type="button" id="qaiS${x.id}" data-open="${x.id}"><strong>${esc(x.title)}</strong><span>${esc(Q.progress(x))}</span><small>${esc(x.created_by)}，${esc(Q.readers(x))}</small></button>${tag(Q.tag(x))}</li>`).join('')}</ul>` : bad ? '' : '<div class="dly-none">还没有出过题。先选几篇大家学过的文章</div>'}`;
}
const form0 = () => ({ title: Q.title(st.a?.items[0]?.day || new Date().toISOString().slice(0, 10)), per: 3, kinds: ['single_choice', 'multiple_choice'], id: Q.id() });
/** 已推送的书的各章，一次选中整章。 */
function chapters(a) {
  const out = [];
  for (const x of a.items) { if (!x.book?.chapter) continue; let c = out.find((y) => y.title === x.book.title && y.chapter === x.book.chapter); if (!c) out.push(c = { title: x.book.title, theme: x.book.theme, chapter: x.book.chapter, ids: [] }); c.ids.push(x.id); }
  return out.slice(0, 12);
}
function newHtml(d) {
  const a = st.a, back = `<button type="button" class="secondary lrn-back" data-back>返回</button>`;
  if (!a) return `${back}<div class="dly-none">${st.error ? '' : '正在加载…'}</div>`;
  if (!a.items.length) return `${back}<div class="dly-none">还没有推送过文章，推送以后才能出题</div>`;
  const f = st.form ||= form0(), n = st.pick.size, tops = [...new Set(a.items.map((x) => x.day))];
  return `${back}<form class="qai-new"><section><h3>选学过的文章</h3><p>最多 20 篇，每篇单独出题</p>
      ${chapters(a).length ? `<div class="chs" role="group" aria-label="按书的章节选">${chapters(a).map((c, i) => `<button type="button" class="secondary" id="qaiC${i}" data-chapter="${i}" aria-pressed="${c.ids.every((k) => st.pick.has(k))}">${esc(c.theme)}：${esc(c.chapter)}<small>${c.ids.length} 节</small></button>`).join('')}</div>` : ''}
      ${tops.map((day) => `<fieldset><legend>${P.name(day)}</legend>${a.items.filter((x) => x.day === day).map((x) => `<label><input type="checkbox" id="qaiA${x.id}" data-pick="${x.id}" ${st.pick.has(x.id) ? 'checked' : ''}><span><b>${esc(x.title)}</b><small>${x.book ? `${esc(x.book.theme)}，第 ${Number(x.book.no)} 节，` : ''}${Number(x.read_count)} / ${Number(a.members)} 人读完${x.questions ? `，出过 ${Number(x.questions)} 道题` : ''}</small></span></label>`).join('')}</fieldset>`).join('')}
      ${a.items.length < a.total ? '<button type="button" class="secondary" data-more>更早的文章</button>' : ''}</section>
    <aside><h3>怎么出</h3><label>名称<input id="qaiTitle" maxlength="100" required value="${esc(f.title)}"></label>
      <label>每篇出几道<select id="qaiPer">${[1, 2, 3, 4, 5, 6, 8, 10].map((i) => `<option value="${i}" ${i === f.per ? 'selected' : ''}>${i} 道</option>`).join('')}</select></label>
      <div class="kinds" role="group" aria-label="题型">${Object.entries(Q.KINDS).map(([k, t]) => `<label><input type="checkbox" id="qaiK${k}" data-kind="${k}" ${f.kinds.includes(k) ? 'checked' : ''}>${t}</label>`).join('')}</div>
      <p>${n ? `${n} 篇，最多 ${n * f.per} 道题。` : ''}${esc(Q.cost(d, n))}</p><p>每道题都要能在文章里找到依据，找不到的会自动去掉，所以可能比要求的少</p>
      <button type="submit" id="qaiGo" ${n && f.kinds.length && !Q.trouble(d) ? '' : 'disabled'}>开始出题</button></aside></form>`;
}
function setHtml() {
  const x = st.x, back = `<button type="button" class="secondary lrn-back" data-back>返回</button>`;
  if (!x) return `${back}<div class="dly-none">正在加载…</div>`;
  const rows = Q.rows(x, st.dr), on = Q.used(x, st.dr), mine = x.quiz?.creator_id === window.currentUser?.id, bad = Q.trouble(st.d), no = new Map(rows.map((r, i) => [r.key, i + 1]));
  const card = ({ key, q, edited, own }) => {
    if (st.edit?.key === key) return `<li>${editHtml(own ? '修改自己加的题' : `修改第 ${no.get(key)} 题`)}</li>`;
    const off = st.dr.off.includes(key) && !x.quiz;
    return `<li class="${off ? 'off' : ''}"><div class="hd"><label>${x.quiz ? '' : `<input type="checkbox" id="qaiQ${key}" data-use="${key}" ${off ? '' : 'checked'} aria-label="选用第 ${no.get(key)} 题">`}<span class="k">${no.get(key)}. ${Q.KINDS[q.kind] || ''}</span></label>${edited ? tag(['已修改', 'hot']) : ''}${x.quiz ? '' : `<span class="btns">${edited ? `<button type="button" class="dly-link" data-undo="${key}">还原</button>` : ''}${own ? `<button type="button" class="dly-link" data-remove="${key}">删除</button>` : ''}<button type="button" class="dly-link" id="qaiE${key}" data-change="${key}" aria-label="修改第 ${no.get(key)} 题">修改</button></span>`}</div><p class="q">${esc(q.prompt)}</p>
    ${q.options.length ? `<ol type="A">${q.options.map((o) => `<li class="${Q.correct(q, o) ? 'yes' : ''}">${esc(o)}${Q.correct(q, o) ? '<b>正确答案</b>' : ''}</li>`).join('')}</ol>` : `<p class="fill">参考答案：${q.answers.map((o) => `<b>${esc(o)}</b>`).join('、')}</p>`}
    ${own ? '' : `<dl><dt>解析</dt><dd>${esc(q.explanation)}</dd><dt>依据</dt><dd>${esc(q.evidence)}</dd></dl>${edited ? '<p class="note">解析和依据是按 AI 的原题写的</p>' : ''}`}</li>`;
  };
  const by = new Map(rows.map((r) => [r.key, r])), owns = rows.filter((r) => r.own), adding = st.edit && !st.edit.key;
  return `${back}<header class="qai-top"><div><h3>${esc(x.title)}</h3><p>${esc(Q.progress(x))}。${esc(Q.readers(x))}</p></div><div class="btns">${x.failed && !x.quiz && (!bad || st.d.paused) ? '<button type="button" class="secondary" data-retry>重新出题</button>' : ''}${x.quiz ? '' : '<button type="button" class="secondary" data-del>删除</button>'}</div></header>
    ${x.quiz ? `<p class="qai-ok">已导入答题活动“${esc(x.quiz.title)}”${x.quiz.status === 'draft' ? '，还没有开始。' : '。'}${x.quiz.status !== 'draft' ? '' : mine ? `<button type="button" class="dly-link" data-edit="${x.quiz.id}">去编辑和开始</button>` : '只有导入的人能编辑和开始'}。下面是导入前的内容，以答题活动里的为准</p>` : x.used_at ? '<p class="qai-warn">以前导入的那份草稿已经删除，可以重新导入</p>' : ''}
    ${x.parts.map((p) => `<section class="qai-part"><header><h4>${esc(p.title)}</h4><span class="${['failed', 'unknown'].includes(p.status) ? 'bad' : ''}">${esc(Q.part(p))}</span></header>${p.withdrawn ? '<p class="qai-warn">这篇文章已经撤下，题目请谨慎使用</p>' : ''}${p.rejected?.length ? `<details><summary>去掉的原因</summary><p>${p.rejected.map(esc).join('、')}</p></details>` : ''}${p.questions.length ? `<ul>${p.questions.map((q) => card(by.get(String(q.id)))).join('')}</ul>` : ''}</section>`).join('')}
    ${owns.length || adding ? `<section class="qai-part"><header><h4>自己加的题</h4><span>${owns.length} 道</span></header><ul>${owns.map(card).join('')}${adding ? `<li>${editHtml('加一道题')}</li>` : ''}</ul></section>` : ''}${st.edit || x.quiz ? '' : `<button type="button" class="secondary qai-add" id="qaiAdd" data-add>${ic('plus')}加一道题</button>`}
    ${!rows.length || x.quiz ? '' : `<form class="qai-use"><label for="qaiName">答题活动名称</label><input id="qaiName" maxlength="200" required value="${esc(st.name)}"><button type="submit" id="qaiUse" ${on.length && !st.edit ? '' : 'disabled'}>导入为草稿</button><p>${st.edit ? '先保存或取消正在改的题' : on.length ? `选用 ${on.length} 道，每道 10 分，导入后还可以改题目和分值` : '至少选一道题'}</p></form>`}`;
}
/** 改题、加题的编辑框。 */
function editHtml(title) {
  const f = st.edit.f, one = f.kind === 'single_choice';
  return `<form class="qai-edit"><h5>${title}</h5><div class="kinds" role="radiogroup" aria-label="题型">${Object.entries(Q.KINDS).map(([k, t]) => `<label><input type="radio" name="qaiKind" id="qaiF${k}" value="${k}" ${f.kind === k ? 'checked' : ''}>${t}</label>`).join('')}</div>
    <label for="qaiPrompt">题目</label><textarea id="qaiPrompt" rows="3" maxlength="2000">${esc(f.prompt)}</textarea>
    ${f.kind === 'fill_blank' ? `<label for="qaiFill">参考答案，每行一个，答对任意一个就算对</label><textarea id="qaiFill" rows="3" maxlength="4000">${esc(f.fill)}</textarea>`
      : `<div class="cap">选项，勾选${one ? '' : '所有'}正确答案</div>${f.options.map((o, i) => `<div class="opt"><input type="${one ? 'radio' : 'checkbox'}" name="qaiOk" id="qaiOk${i}" data-ok="${i}" ${o.ok ? 'checked' : ''} aria-label="选项 ${'ABCDEFGHIJ'[i]} 是正确答案"><span>${'ABCDEFGHIJ'[i]}</span><input type="text" id="qaiO${i}" data-opt="${i}" maxlength="500" value="${esc(o.text)}" aria-label="选项 ${'ABCDEFGHIJ'[i]}">${f.options.length > 2 ? `<button type="button" class="dly-link" data-cut="${i}" aria-label="去掉选项 ${'ABCDEFGHIJ'[i]}">去掉</button>` : ''}</div>`).join('')}${f.options.length < 10 ? '<button type="button" class="dly-link" id="qaiMore" data-plus>加一个选项</button>' : ''}`}
    <p class="err" role="alert">${esc(st.edit.error || '')}</p><div class="btns"><button type="submit" id="qaiSave">保存这道题</button><button type="button" class="secondary" data-cancel>取消</button></div></form>`;
}

// ── 操作 ─────────────────────────────────────
async function onClick(e) {
  const b = e.target.closest('button');
  if (!b || b.type === 'submit' || st.busy) return;
  const d = b.dataset;
  if ('new' in d) { st.pick = new Set(); st.form = null; st.a = null; await go('new'); }
  else if ('power' in d) {
    const on = !st.d.enabled, [title, message] = Q.power(st.d, on);
    if (await window.OmniQADialog.confirm({ title, message, okText: on ? '打开' : '关闭' })) if (await act(() => send('PUT', '/learning-steer/switch', { name: 'quiz', on }), () => `AI 出题已${on ? '打开' : '关闭'}`)) { await refresh(); document.getElementById('qaiPower')?.focus(); }
  }
  else if ('back' in d) { const id = st.id; await go('list'); document.getElementById(id ? `qaiS${id}` : 'qaiNew')?.focus(); }
  else if (d.open) await go('set', d.open);
  else if ('more' in d) { b.disabled = true; try { const more = await json(`${URL0}/articles?offset=${st.a.items.length}`), had = new Set(st.a.items.map((x) => x.id)); st.a = { ...more, items: st.a.items.concat(more.items.filter((x) => !had.has(x.id))) }; } catch (x) { say(x.message, 'error'); } draw(); }
  else if (d.chapter) { const c = chapters(st.a)[Number(d.chapter)], all = c.ids.every((k) => st.pick.has(k)); if (!all && new Set([...st.pick, ...c.ids]).size > 20) { say('一次最多选 20 篇', 'error'); return; } c.ids.forEach((k) => st.pick[all ? 'delete' : 'add'](k)); draw(); }
  else if ('retry' in d) { if (await window.OmniQADialog.confirm({ title: '重新出题？', message: Q.again(st.x), okText: '重新出题' })) { await act(() => send('POST', `${URL0}/${st.id}/retry`), () => '已重新排队'); await refresh(); } }
  else if ('del' in d) { if (await window.OmniQADialog.confirm({ title: '删除这次出的题？', message: '题目会一起删除，不能恢复。', danger: true })) if (await act(() => send('DELETE', `${URL0}/${st.id}`), () => '已删除')) { keep().drop(); await go('list'); } }
  else if (d.change || 'add' in d) {
    if (st.edit && !(await window.OmniQADialog.confirm({ title: '放弃正在改的题？', message: '还没有保存的内容会丢掉。', okText: '放弃' }))) return;
    st.edit = { key: d.change || '', f: Q.form(d.change ? Q.rows(st.x, st.dr).find((r) => r.key === d.change)?.q : null), error: '' }; draw(); document.getElementById('qaiPrompt')?.focus();
  }
  else if ('cancel' in d) { const k = st.edit.key; st.edit = null; draw(); document.getElementById(k ? `qaiE${k}` : 'qaiAdd')?.focus(); }
  else if ('plus' in d) { st.edit.f.options.push({ text: '', ok: false }); draw(); document.getElementById(`qaiO${st.edit.f.options.length - 1}`)?.focus(); }
  else if (d.cut) { st.edit.f.options.splice(Number(d.cut), 1); draw(); }
  else if (d.undo) { delete st.dr.edits[d.undo]; saved(); say('已还原成 AI 的原题'); }
  else if (d.remove) { if (await window.OmniQADialog.confirm({ title: '删除这道题？', message: '自己加的题删除后不能恢复。', danger: true })) { Q.remove(st.dr, d.remove); saved(); } }
  else if (d.edit) { await window.loadLearningCenter?.(); window.openQuizEditor?.(Number(d.edit)); }
}
function onChange(e) {
  const d = e.target.dataset, on = e.target.checked;
  if (d.pick) { const id = Number(d.pick); if (on && st.pick.size >= 20) { e.target.checked = false; say('一次最多选 20 篇', 'error'); return; } st.pick[on ? 'add' : 'delete'](id); }
  else if (d.kind) st.form.kinds = Object.keys(Q.KINDS).filter((k) => (k === d.kind ? on : st.form.kinds.includes(k)));
  else if (e.target.id === 'qaiPer') st.form.per = Number(e.target.value);
  else if (d.use) { Q.flip(st.dr, d.use); keep().save(st.dr); }
  else if (e.target.name === 'qaiKind') Q.setKind(st.edit.f, e.target.value);
  else if (d.ok) Q.mark(st.edit.f, Number(d.ok));
  else return;
  draw();
}
function onInput(e) { if (e.target.id === 'qaiTitle') st.form.title = e.target.value; else if (e.target.id === 'qaiName') st.name = e.target.value; else if (e.target.id === 'qaiPrompt') st.edit.f.prompt = e.target.value; else if (e.target.id === 'qaiFill') st.edit.f.fill = e.target.value; else if (e.target.dataset.opt) st.edit.f.options[Number(e.target.dataset.opt)].text = e.target.value; }
async function onSubmit(e) {
  e.preventDefault();
  if (st.busy) return;
  if (e.target.classList.contains('qai-new')) {
    const f = st.form, title = f.title.trim();
    if (!title) { say('请填写名称', 'error'); return; }
    // 编号随表单生成：没收到回音再点一次，也不会重复出题
    if (await act(() => send('POST', URL0, { set_id: f.id, title, issues: [...st.pick], per_article: f.per, kinds: f.kinds }), () => '已开始出题，每篇一般一分钟内完成')) { st.form = null; await go('set', f.id); }
    return;
  }
  if (e.target.classList.contains('qai-edit')) {
    const q = Q.check(st.edit.f);
    if (q.error) { st.edit.error = q.error; draw(); return; }
    const k = Q.put(st.x, st.dr, st.edit.key, q); st.edit = null; saved(); document.getElementById(`qaiE${k}`)?.focus(); return;
  }
  if (st.edit) return;
  const title = st.name.trim(), ids = Q.send(st.x, st.dr);
  if (!title) { say('请填写答题活动名称', 'error'); return; }
  if (await act(() => send('POST', `${URL0}/${st.id}/use`, { title, questions: ids }), () => '已导入为草稿，开始之前其他人看不到')) await refresh();
}
window.OmniQALearningQuizAiTab = { activate };
