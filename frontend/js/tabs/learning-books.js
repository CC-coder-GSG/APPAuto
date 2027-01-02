import { api } from '../api.js';
import '../md-lite.js?v=20261229-1';
import '../book-plan.js?v=20270102-2';

// 书籍（仅管理员）：上传有授权的电子书 → 自动分节 → 预览、调整、勾选 → 导入后按顺序连载。
// 书名、目录和正文来自外部文件，一律转义。
const { esc, render } = window.MdLite, B = window.BookPlan, { LEVEL } = B;
const URL0 = '/learning-books';
const st = { d: null, b: null, key: '', info: null, at: null, text: null, previewed: false, up: null, error: '', busy: false, seq: 0, tseq: 0, timer: 0, dirty: false, saving: null, run: null };
const root = () => document.getElementById('learningBooksRoot'), $ = (id) => document.getElementById(id);
const json = async (url, opt) => (await api(url, opt)).json();
const send = (method, url, body) => json(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
const say = (m, kind = 'success') => window.showMessage?.(m, kind);
const ic = (n) => `<svg class="ui-ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const tag = ([text, cls]) => `<span class="dly-tag ${cls}">${esc(text)}</span>`;

export async function activate() {
  const el = root();
  if (!el.dataset.bound) { el.dataset.bound = '1'; for (const [n, f] of [['click', onClick], ['change', onChange], ['input', onInput], ['submit', onSubmit], ['toggle', onToggle, true]]) el.addEventListener(n, f, n === 'toggle'); }
  await flush(); await refresh();
}
async function refresh() {
  const seq = ++st.seq, key = st.key;
  if (!st.d) draw();
  try {
    const [d, b] = await Promise.all([json(URL0), key ? json(`${URL0}/${key}`) : null]);
    if (seq !== st.seq || st.dirty) return;
    st.error = ''; st.d = d;
    if (b) take(b);
  } catch (e) { if (seq !== st.seq) return; st.error = e.message; if (key && !st.b) { st.key = ''; say(e.message, 'error'); } }
  draw();
}
/** 服务器上的最新内容。正在填的书籍信息不覆盖。 */
function take(b) {
  const same = st.b?.key === b.key, edited = same && st.info && B.edited(st.b, st.info);
  st.b = b; st.dirty = false;
  if (!edited) st.info = B.info(b);
  const p = same && st.at !== null && b.parts.find((x) => x.start === st.at);
  if (!p) { st.at = null; st.text = null; } else if (st.text && st.text.end !== p.end) openPart(p.start);
}
async function act(job, done) {
  if (st.busy) return null;
  st.busy = true; root().setAttribute('aria-busy', 'true'); root().inert = true;
  let r = null;
  try { r = await job(); if (done) say(done); } catch (e) { say(e.message, 'error'); st.dirty = false; } finally { st.busy = false; root().inert = false; root().removeAttribute('aria-busy'); }
  if (!r) await refresh();
  return r;
}
function go(key = '') { Object.assign(st, { key, b: null, info: null, at: null, text: null, previewed: false, dirty: false, run: null }); draw(); root().scrollIntoView({ block: 'nearest' }); return refresh(); }

// ── 页面 ─────────────────────────────────────
function draw() {
  const el = root(), keep = el.contains(document.activeElement) ? document.activeElement.id : '', top = el.querySelector('.bk-toc')?.scrollTop || 0;
  if (!st.d) el.innerHTML = `<div class="dly-none">${st.error ? esc(st.error) : '正在加载…'}</div>`;
  else el.innerHTML = `${st.error ? `<p class="bk-warn">${esc(st.error)}，下面是上一次的内容</p>` : ''}${st.key ? bookHtml() : listHtml()}`;
  if (el.querySelector('.bk-toc')) el.querySelector('.bk-toc').scrollTop = top;
  if (keep) $(keep)?.focus({ preventScroll: true });
}
function listHtml() {
  const bad = B.trouble(st.d), up = st.up;
  return `<header class="bk-top"><div><h3>书籍</h3><p>上传有授权的电子书，按章节拆成十分钟左右的文章，按顺序推送给大家学习，也可以出题</p></div>
      <label class="bk-file ${up ? 'off' : ''}">${ic('upload')}${up ? esc(up) : '上传电子书'}<input type="file" id="bkFile" accept=".epub,application/epub+zip" ${up ? 'disabled' : ''}></label></header>
    ${bad ? `<p class="bk-warn">${esc(bad)}</p>` : ''}<p class="bk-hint">目前支持没有加密的 EPUB，不超过 100 MB。请只上传允许分发给团队的书，组员登录后才能看。同时有几本时，推完一本自动接着推下一本，也可以随时换。</p>
    ${st.d.items.length ? `<ul class="bk-list">${st.d.items.map((x) => `<li><button type="button" id="bkB${x.key}" data-open="${x.key}" ${x.has_file ? '' : 'disabled'}><strong>《${esc(x.title)}》</strong><span>${esc(B.progress(x))}</span><small>${esc(B.origin(x))}</small></button>${tag(B.tag(x))}</li>`).join('')}</ul>` : '<div class="dly-none">还没有上传过书</div>'}`;
}
function bookHtml() {
  const b = st.b, back = '<button type="button" class="secondary lrn-back" data-back>返回</button>';
  if (!b) return `${back}<div class="dly-none">正在加载…</div>`;
  const s = b.state;
  const btn = (to, text, cls = 'secondary') => `<button type="button" class="${cls}" data-state="${to}">${text}</button>`;
  return `${back}<header class="bk-top"><div><h3>《${esc(b.title)}》</h3><p>${esc([B.facts(b), B.when(b)].filter(Boolean).join('。'))}</p></div>
      <div class="btns">${s ? tag(B.status(b)) : ''}${s && B.canPush(b) ? '<button type="button" data-push>推这本</button>' : ''}${s === 'active' ? btn('paused', '暂停连载') : s ? btn('active', s === 'paused' ? '继续连载' : '恢复使用') : ''}${s && s !== 'stopped' ? btn('stopped', '停用') : ''}${B.used(b) ? '' : '<button type="button" class="secondary" data-del>删除</button>'}</div></header>
    ${b.notice ? `<p class="bk-warn">${esc(b.notice)}，推送情况暂时看不到</p>` : ''}${b.lost_images ? `<p class="bk-warn">有 ${Number(b.lost_images)} 张图片没能取出，预览时请留意</p>` : ''}
    ${infoHtml(b)}
    <div class="bk-two"><section class="bk-toc" aria-label="分节">${tocHtml(b)}</section><section class="bk-read" aria-label="预览" tabindex="-1">${readHtml(b)}</section></div>
    ${s === 'stopped' ? '' : barHtml(b)}`;
}
function infoHtml(b) {
  const f = st.info, zh = b.language === 'zh', none = B.noDay(st.d);
  return `<details class="bk-info" data-info ${st.open ?? !b.rights ? 'open' : ''}><summary>书籍信息、主题和授权${b.rights ? '' : '<b>请先填写</b>'}</summary><form>
      <label>书名<input id="bkTitle" maxlength="190" required value="${esc(f.title)}"></label><label>作者<input id="bkAuthor" maxlength="200" value="${esc(f.author)}"></label>
      <label>主题名<input id="bkTheme" maxlength="30" required value="${esc(f.theme)}"><small>归在“书籍”板块，大家阅读时看到“书籍 · ${esc(f.theme || '主题名')}”</small></label>
      <label>难度<select id="bkLevel">${[1, 2, 3, 4, 5].map((i) => `<option value="${i}" ${i === Number(f.level) ? 'selected' : ''}>${i} ${LEVEL[i]}</option>`).join('')}</select></label>
      <label class="wide">授权依据<textarea id="bkRights" rows="2" maxlength="1000" required placeholder="例如：2026年12月出版社邮件同意，可在团队内部分发学习">${esc(f.rights)}</textarea><small>只存在平台服务器上，只有管理员能看到，不会发给 AI</small></label>
      ${zh ? '' : `<fieldset class="wide"><legend>要翻译吗</legend><label><input type="radio" name="bkTr" id="bkTr0" value="" ${f.translate ? '' : 'checked'}><span>不翻译，直接看原文</span></label><label><input type="radio" name="bkTr" id="bkTr1" value="1" ${f.translate ? 'checked' : ''}><span>用 AI 译成中文，复核后推送</span></label>${b.state ? '<small>改了以后，已经排上或推送的不变，后面的按新的来</small>' : ''}</fieldset>`}
      <label class="check wide"><input type="checkbox" id="bkAi" ${f.ai ? 'checked' : ''} ${f.translate ? 'disabled' : ''}><span>授权允许把正文交给外部 AI<small>${f.translate ? '翻译必须交给 AI，推送后也可以出题' : '勾选后，推送过的章节可以用 AI 出题。不勾选就不能出题'}。只发标题、主题名和正文，不发授权依据</small></span></label>
      ${none ? `<p class="bk-warn wide">${esc(none)}</p>` : ''}
      <button type="submit" id="bkSave" ${changed() ? '' : 'disabled'}>保存</button></form></details>`;
}
const changed = () => st.b && B.changed(st.b, st.info);
function tocHtml(b) {
  return B.chapters(b).map((g) => `<div class="bk-ch"><header><h4>${esc(g.name || '开头')}</h4>${g.free.length ? `<button type="button" class="dly-link" data-all="${g.parts[0].start}">${g.all ? '全不选' : '全选'}</button>` : ''}</header>
      <ul>${g.parts.map((p) => `<li class="${p.start === st.at ? 'now' : ''} ${p.on ? '' : 'off'}"><input type="checkbox" id="bkP${p.start}" data-on="${p.start}" ${p.on ? 'checked' : ''} ${p.locked ? 'disabled' : ''} aria-label="选用：${esc(p.title)}"><button type="button" id="bkT${p.start}" data-part="${p.start}" ${p.start === st.at ? 'aria-current="true"' : ''}><span>${esc(p.title)}</span><small>${Number(p.minutes)} 分钟</small></button>${B.partTag(p) ? tag(B.partTag(p)) : ''}</li>`).join('')}</ul></div>`).join('');
}
function readHtml(b) {
  const i = b.parts.findIndex((p) => p.start === st.at), p = b.parts[i];
  if (!p) return '<div class="dly-none">点左边任意一节查看内容</div>';
  const prev = b.parts[i - 1], into = B.before(b, p.start), x = st.text;
  return `<header><form class="bk-name"><label for="bkName">标题</label><input id="bkName" maxlength="200" required value="${esc(p.title)}" ${p.locked ? 'disabled' : ''}>${p.locked ? '' : '<button type="submit" class="secondary">改名</button>'}</form>
      <p>${Number(p.minutes)} 分钟。${p.locked ? '已经导入，正文有错请到“内容复核”里修改' : '鼠标移到段落之间可以从那里分开'}</p>
      ${into ? `<button type="button" class="dly-link" data-merge="${p.start}">合并到上一节“${esc(into.title)}”</button>` : ''}</header>
    <div class="bk-text">${!x ? '<div class="dly-none">正在加载…</div>' : x.error ? `<div class="dly-none">${esc(x.error)}</div>` : x.blocks.map((k, n) => `${n && !p.locked ? `<div class="cut ${k.level ? 'at' : ''}"><button type="button" data-cut="${k.i}" aria-label="从第 ${n + 1} 段分开">从这里分开</button></div>` : ''}<div class="md">${render(k.md)}</div>`).join('')}</div>
    <footer>${prev ? `<button type="button" class="secondary" data-part="${prev.start}">上一节</button>` : '<span></span>'}${b.parts[i + 1] ? `<button type="button" class="secondary" data-part="${b.parts[i + 1].start}">下一节</button>` : ''}</footer>`;
}
function barHtml(b) {
  const todo = B.todo(b), sent = B.sent(b), zh = !b.translate, bad = B.trouble(st.d), r = st.run;
  if (r) return `<div class="bk-bar"><progress max="${r.total}" value="${r.done}" aria-label="导入进度"></progress><p role="status">正在导入，${r.done} / ${r.total} 节。可以离开这一页，没导完的下次接着导</p></div>`;
  if (!todo.length) return sent ? '' : '<div class="bk-bar"><p>先勾选要学的章节</p></div>';
  const why = bad || (!b.rights ? '先填写并保存主题名和授权依据' : changed() ? '书籍信息改过，请先保存' : '');
  return `<form class="bk-bar" data-import>${zh ? `<label><input type="checkbox" id="bkSeen" ${st.previewed ? 'checked' : ''}><span>选中的章节我都看过，不用再逐节复核</span></label>` : ''}<p>${why ? esc(why) : `选了 ${todo.length} 节，共约 ${B.span(todo)}。${zh ? (st.previewed ? '' : '不勾选的话，每节推送前要在“内容复核”里通过') : '每节翻译后要在“内容复核”里通过，翻译按现有的每日额度进行'}`}</p><button type="submit" id="bkGo" ${why ? 'disabled' : ''}>${sent ? '继续导入' : '导入'} ${todo.length} 节</button></form>`;
}

// ── 分节 ─────────────────────────────────────
const plan = () => B.plan(st.b);
/** 勾选先在页面上生效，停手后一起保存。 */
function saveSoon() { st.dirty = true; clearTimeout(st.timer); st.timer = setTimeout(flush, 700); }
async function flush() {
  clearTimeout(st.timer);
  while (st.saving) await st.saving;
  if (!st.dirty || !st.b) return true;
  const b = st.b, sentPlan = JSON.stringify(plan());
  st.saving = send('PUT', `${URL0}/${b.key}/parts`, { version: b.version, parts: plan() });
  try {
    const r = await st.saving;
    if (st.b === b) { b.version = r.version; if (JSON.stringify(plan()) === sentPlan) st.dirty = false; }
  } catch (e) { st.dirty = false; say(e.message, 'error'); st.saving = null; if (st.b === b) await refresh(); return false; } finally { st.saving = null; }
  return st.dirty && st.b === b ? flush() : true;
}
async function setParts(parts, done) {
  if (!(await flush())) return;
  const b = await act(() => send('PUT', `${URL0}/${st.key}/parts`, { version: st.b.version, parts }), done);
  if (b) { take(b); draw(); }
}
async function openPart(start, focus) {
  const p = st.b.parts.find((x) => x.start === start), seq = ++st.tseq;
  if (!p) return;
  st.at = start; st.text = null; draw();
  if (focus) { const el = root().querySelector('.bk-read'); el.scrollTop = 0; el.focus({ preventScroll: true }); if (el.getBoundingClientRect().top > innerHeight || el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' }); root().querySelector('.bk-toc .now')?.scrollIntoView({ block: 'nearest' }); }
  let x;
  try { x = await json(`${URL0}/${st.key}/text?start=${p.start}&end=${p.end}`); } catch (e) { x = { blocks: [], error: e.message }; }
  if (seq !== st.tseq || st.at !== start) return;
  st.text = { ...x, end: p.end }; draw();
}

// ── 操作 ─────────────────────────────────────
async function upload(file) {
  const wrong = B.fileTrouble(file);
  if (wrong) { say(wrong, 'error'); return; }
  st.up = '正在上传和分节…'; draw();
  let b;
  try { const form = new FormData(); form.append('file', file); b = await json(URL0, { method: 'POST', body: form }); } catch (e) { say(e.message, 'error'); } finally { st.up = null; }
  if (b && !st.key) { say(`已分成 ${b.parts.length} 节，请核对`); st.open = undefined; await go(b.key); } else await refresh();
}
async function importAll() {
  if (!(await flush())) return;
  const b = st.b, todo = B.todo(b), zh = !b.translate;
  if (!(await window.OmniQADialog.confirm({ title: `导入 ${todo.length} 节？`, message: `导入后这些章节的分法和标题不能再改。${zh ? (st.previewed ? '你确认已经逐节看过，轮到时会直接推送。' : '每节推送前还要复核。') : '正文会交给 AI 翻译和分级。'}`, okText: '导入' })) || st.b !== b) return;
  st.run = { done: 0, total: todo.length }; draw();
  const run = st.run;
  try {
    for (let left = 1; left > 0;) {
      const r = await send('POST', `${URL0}/${b.key}/import`, { version: b.version, previewed: zh && st.previewed });
      left = r.left; run.done = run.total - left;
      if (st.run !== run) return; // 已经离开，停在这一批
      draw();
    }
    say(`已导入 ${run.total} 节，按顺序推送`);
  } catch (e) { say(`${e.message}。已导入 ${run.done} 节，可以接着导入`, 'error'); }
  if (st.run === run) { st.run = null; await refresh(); }
}
async function onClick(e) {
  const el = e.target.closest('button');
  if (!el || el.type === 'submit' || st.busy) return;
  const d = el.dataset;
  if (d.open) { st.open = undefined; await go(d.open); }
  else if ('back' in d) { if (!(await flush())) return; const key = st.key; await go(); $(`bkB${key}`)?.focus(); }
  else if (d.part) await openPart(Number(d.part), true);
  else if (d.all) { B.flipChapter(st.b, Number(d.all)); saveSoon(); draw(); }
  else if (d.merge) { const at = Number(d.merge), prev = B.before(st.b, at), parts = B.merge(st.b, at); st.at = prev.start; st.text = null; await setParts(parts, '已合并'); await openPart(prev.start, true); }
  else if (d.cut) {
    const at = Number(d.cut);
    await setParts(B.cut(st.b, st.at, st.text.blocks, at), '已分开，可以给新的一节改名');
    if (st.b.parts.some((p) => p.start === at)) await openPart(at, true);
  } else if ('del' in d) { if (await window.OmniQADialog.confirm({ title: '删除这本书？', message: '上传的文件和分节会一起删除，不能恢复。', danger: true })) if (await act(() => send('DELETE', `${URL0}/${st.key}`), '已删除')) await go(); }
  else if ('push' in d) {
    const books = st.d.items.filter((x) => x.progress).map((x) => x.progress), [title, message] = B.swap({ books }, st.b);
    if (message && !(await window.OmniQADialog.confirm({ title, message, okText: '推这本' }))) return;
    if (!(await flush())) return;
    if (await act(() => send('PUT', '/learning-steer/book', { key: st.key }), `已改推“${st.b.theme}”，从还没推的那一节开始排`)) await refresh();
  } else if (d.state) {
    const text = B.ASK[d.state];
    if (text[0] && !(await window.OmniQADialog.confirm({ title: text[0], message: text[1], danger: d.state === 'stopped' }))) return;
    if (!(await flush())) return;
    if (await act(() => send('PUT', `${URL0}/${st.key}/state`, { state: d.state }), text[2])) await refresh();
  }
}
function onToggle(e) { if (e.target.dataset?.info !== undefined) st.open = e.target.open; }
function onChange(e) {
  const el = e.target, d = el.dataset;
  if (el.id === 'bkFile') { const f = el.files[0]; if (f) upload(f); return; }
  if (d.on) { st.b.parts.find((p) => p.start === Number(d.on)).on = el.checked; saveSoon(); draw(); } else if (el.id === 'bkSeen') { st.previewed = el.checked; draw(); } else if (el.name === 'bkTr') { st.info.translate = el.value === '1'; st.info.ai = st.info.translate || Boolean(st.b.ai); st.open = true; draw(); } else if (el.id === 'bkLevel' || el.id === 'bkAi') { st.info[el.id === 'bkAi' ? 'ai' : 'level'] = el.id === 'bkAi' ? el.checked : Number(el.value); st.open = true; draw(); }
}
function onInput(e) {
  const k = { bkTitle: 'title', bkAuthor: 'author', bkRights: 'rights', bkTheme: 'theme' }[e.target.id];
  if (k) { st.info[k] = e.target.value; $('bkSave').disabled = !changed(); if ($('bkGo')) $('bkGo').disabled = true; }
}
async function onSubmit(e) {
  e.preventDefault();
  if (st.busy || st.run) return;
  const f = e.target;
  if ('import' in f.dataset) { await importAll(); return; }
  if (f.classList.contains('bk-name')) { const title = $('bkName').value.trim(), parts = plan(), p = parts.find((x) => x.start === st.at); if (!title || title === p.title) return; p.title = title; await setParts(parts, '已改名'); return; }
  const lack = B.lack(st.info);
  if (lack) { say(lack, 'error'); return; }
  if (!(await flush())) return;
  const b = await act(() => send('PUT', `${URL0}/${st.key}`, { version: st.b.version, ...st.info }), '已保存');
  if (b) { st.info = null; st.open = false; take(b); draw(); }
}
window.OmniQALearningBooksTab = { activate };
