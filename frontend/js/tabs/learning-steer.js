import { api } from '../api.js';
import '../md-lite.js?v=20261229-1';
import '../push-plan.js?v=20270102-1';
import '../similar-pairs.js?v=20261231-2';
import '../book-plan.js?v=20270102-2';

// 学习安排（仅管理员）：先读再选，排好接下来推哪些、每个板块往哪个方向推。
// 标题、简介和正文来自外部文章与模型，一律转义或经 MdLite 渲染。
const { esc, render } = window.MdLite;
const LEVEL = ['', '入门', '初级', '中级', '高级', '专家'], ALL = [1, 2, 3, 4, 5];
const STAGE = { ready: ['可发布', 'ok'], review: ['待复核', 'hot'], checking: ['自动检查中', ''], translating: ['翻译中', ''], queued: ['待翻译', ''], new: ['未翻译', ''], blocked: ['检查未通过', 'bad'], original: ['中文原文', ''] };
const SCORES = [70, 75, 80, 85, 90, 95], MARKS = [0, 1, 2, 3, 5, 10];
const blank = () => ({ book: '', level: '', direction: '', q: '', fits: false, items: null, total: 0, error: '' });
const st = { d: null, error: '', busy: false, topic: 0, edit: false, draft: null, ver: '', f: blank(), seq: 0, fseq: 0, timer: 0, r: null, rseq: 0, mode: '', auto: null, day: '', dayDraft: null, week: null, s: { view: 'pending', d: null, error: '', seq: 0, show: 4 }, rule: null, sent: { d: null, seq: 0, show: 6 } };
const root = () => document.getElementById('learningSteerRoot');
const json = async (url, opt) => (await api(url, opt)).json();
const send = (method, url, body) => json(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
const say = (m, kind = 'success') => window.showMessage?.(m, kind);
const ic = (n, cls = '') => `<svg class="ui-ic ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const tag = (text, cls = '') => `<span class="dly-tag ${cls}">${esc(text)}</span>`;
const lv = (n) => LEVEL[n] || '未分级';
const meter = (n) => `<span class="str-lv">${`<span class="dots" aria-hidden="true">${ALL.map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`}${lv(n)}</span>`;
const topic = (id) => st.d?.topics.find((t) => t.id === id);
const dir = (tid, id) => topic(tid)?.options.find((o) => o.id === id)?.name;
const label = (x) => x.title_zh || x.title;
const facts = (x) => [dir(x.topic_id, x.direction_id), x.source, x.minutes ? `约 ${Number(x.minutes)} 分钟` : ''].filter(Boolean).map((s) => `<span>${esc(s)}</span>`).join('');
const title = (x) => `<button type="button" class="str-title" data-read="${x.article_id}">${esc(label(x))}</button>${x.title_zh && x.title_zh !== x.title ? `<small class="str-en" lang="en">${esc(x.title)}</small>` : ''}`;
const link = (u, text) => (/^https:\/\//i.test(u || '') ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${text}</a>` : '');

export async function activate() {
  const el = root();
  if (!el.dataset.bound) {
    el.dataset.bound = '1';
    el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('submit', onSubmit); el.addEventListener('input', onInput);
  }
  window.OmniQADailyArticles?.plan(document.getElementById('learningPlan'), document.getElementById('learningAlerts'));
  await Promise.all([load(), st.topic ? find(true) : null, pairs(), sent()]);
}
async function load() {
  const seq = ++st.seq;
  try { const d = await json('/learning-steer'); if (seq !== st.seq) return; st.d = d; st.error = ''; }
  catch (e) { if (seq !== st.seq) return; st.error = e.message; }
  const c = st.d?.calendar;
  // 默认打开最近一个要推送的日子；选中的那天过去了也一样
  if (c && !c.some((x) => x.day === st.day)) { st.day = (c.find((x) => P.left(x)) || c[0]).day; st.dayDraft = null; }
  const first = st.d?.supported && !topic(st.topic);
  if (first) { st.topic = (st.d.topics.find((t) => t.total) || st.d.topics[0]).id; st.f = blank(); }
  draw();
  if (st.r?.x) drawReader(true); // 排期变了，面板里的“第几篇”跟着变
  if (first) await find();
}
/** 写操作：同一时间只发一个，完成后以服务端的结果为准重新显示。 */
async function act(job, done) {
  if (st.busy) return false;
  st.busy = true; root().setAttribute('aria-busy', 'true'); reader()?.setAttribute('aria-busy', 'true');
  let ok = false;
  try { const r = await job(); ok = true; say(done(r)); } catch (e) { say(e.message, 'error'); }
  // 刷新完才放开，避免按旧的排期再提交一次
  try { await Promise.all([load(), find(true), pairs(), sent(), st.r ? read(st.r.id, true) : null]); } finally { st.busy = false; root().removeAttribute('aria-busy'); reader()?.removeAttribute('aria-busy'); }
  return ok;
}

// ── 页面 ─────────────────────────────────────
function draw() {
  const el = root(), d = st.d;
  if (!d || !d.supported) {
    el.innerHTML = `<div class="dly-none">${st.error ? esc(st.error) : !d ? '正在加载…' : d.configured ? 'QA Learn 还没有升级到支持学习安排的版本' : '还没有配置 QA Learn'}</div>`;
    return;
  }
  const keep = document.activeElement?.id;
  el.innerHTML = `${st.error ? `<p class="str-warn">${esc(st.error)}，下面是上一次的内容</p>` : ''}${statusHtml(d)}
    ${d.calendar ? `<section class="str-sec"><header><h3>推送日历</h3><p>${d.enabled ? '点某一天，单独加减各板块的篇数' : '每日推送还没有开启，日期都是预计。点某一天可以单独安排'}</p></header>${calendarHtml(d)}${weekHtml(d)}</section>` : ''}
    ${d.gaps?.length ? `<section class="str-sec"><header><h3>各板块准备情况</h3><p>每个板块分开准备。到推送时还没准备好，那个板块当天就不推，其他板块照常</p></header>${gapsHtml(d)}</section>` : ''}
    <section class="str-sec"><header><h3>接下来推送</h3><p>${d.enabled ? '每个板块按顺序推已通过的，没通过的先跳过' : '现在可以先排好，系统会照常翻译，等你复核'}</p></header>${queueHtml(d.queue)}</section>
    <section class="str-sec" id="strSentBox" hidden><header><h3>推送过的文章</h3><p>撤下马上生效；修改后要重新复核，通过才换成新的一版</p></header><div id="strSent" aria-live="polite"></div></section>
    ${d.auto ? `<section class="str-sec"><header><h3>自动通过</h3><p>达到门槛的译文不用你复核，直接可以推送</p></header>${autoHtml(d.auto)}</section>` : ''}
    ${d.similar ? `<section class="str-sec" id="strSimilar"><header><h3>疑似重复</h3><p>讲同一件事的留一篇就够。判断之前，系统不会把两篇都推出去</p></header>${ruleHtml(d.similar)}<div id="strPairs" aria-live="polite"></div></section>` : ''}
    <section class="str-sec"><header><h3>挑选文章</h3><p>点标题先读原文，再决定推不推</p></header>
      <div class="str-pick"><nav class="str-rail" aria-label="板块">${d.topics.map(railHtml).join('')}</nav><div class="str-main">${topicHtml(topic(st.topic))}</div></div></section>`;
  listFind(); listPairs(); listSent();
  if (keep && !document.activeElement?.id) document.getElementById(keep)?.focus();
}
function nextText(d) {
  if (!d.calendar) return d.enabled ? `每天 ${Number(d.per_day)} 篇` : '开启后按下面的顺序推送';
  const x = d.calendar.find((y) => P.left(y));
  return !x ? '最近五周都没有安排' : d.enabled ? `下次 ${P.name(x.day)}，${P.total(x.slots)} 篇` : '开启后按日历推送';
}
function statusHtml(d) {
  const g = d.grading, all = g.graded + g.waiting, n = (...k) => d.queue.filter((x) => k.includes(x.stage)).length, review = n('review', 'blocked');
  const way = g.paused ? `已暂停：${esc(g.paused)}` : !g.waiting ? '全部完成' : g.enabled ? `还有 ${g.waiting} 篇在排队` : `还有 ${g.waiting} 篇，AI 分级未开启`;
  return `<dl class="str-status"><div><dt>每日推送${'late' in d ? `<button type="button" role="switch" class="str-sw" id="strPower" data-power aria-checked="${!!d.enabled}" aria-label="每日推送"></button>` : ''}</dt><dd><b>${d.enabled ? `${esc(d.publish_at)} 推送` : '未开启'}</b><span>${nextText(d)}</span></dd></div>
    <div><dt>已排 ${d.queue.length} 篇</dt><dd><b>${n('ready')} 篇可发布</b><span>${review ? `<button type="button" class="dly-link" data-review>${review} 篇等你复核</button>` : n('checking', 'translating', 'queued') ? `${n('checking', 'translating', 'queued')} 篇在翻译或检查` : '没有等待处理的'}</span></dd></div>
    <div><dt>AI 分级</dt><dd><b>${g.graded} / ${all} 篇</b><span class="${g.paused ? 'bad' : ''}">${way}</span><progress max="${all || 1}" value="${g.graded}" aria-label="AI 分级进度"></progress></dd></div></dl>`;
}
function gapsHtml(d) {
  return `<ul class="str-gaps">${d.gaps.map((g) => { const [t, c, why] = P.gap(g), wait = g.reviewing && c === 'bad'; return `<li><b>${esc(topic(g.topic_id)?.name)}</b><span>${P.name(g.day)}，${Number(g.want)} 篇</span>${tag(t, c)}<span class="why">${esc(why)}</span>${wait ? '<button type="button" class="dly-link" data-review>去复核</button>' : c === 'bad' && !g.working ? `<button type="button" class="dly-link" data-goto="${g.topic_id}">去选文章</button>` : ''}</li>`; }).join('')}</ul>`;
}
// ── 推送日历、某一天的安排、每周安排 ───────────────────────
const P = window.PushPlan, B = window.BookPlan, planned = (x) => P.list(x.slots, st.d.topics);
const dayOf = (day) => st.d.calendar.find((x) => x.day === day);
const stepper = (k, t, n, sum, more) => `<span class="str-step"><button type="button" data-${k}="${t.id}" data-n="${n - 1}" ${n ? '' : 'disabled'} aria-label="${esc(t.name)}减一篇">−</button><output aria-label="${esc(t.name)}">${n}</output><button type="button" data-${k}="${t.id}" data-n="${n + 1}" ${n < P.MAX && sum < P.DAY_MAX && (more || n) ? '' : 'disabled'} aria-label="${esc(t.name)}加一篇">+</button></span>`;
function calendarHtml(d) {
  const first = d.calendar[0].day, lead = P.weekday(first) - 1;
  const cell = (x, i) => {
    const xs = planned(x), off = !xs.length;
    return `<button type="button" id="strD${x.day}" data-day="${x.day}" class="${off ? 'off' : ''} ${x.own ? 'own' : ''}" aria-pressed="${x.day === st.day}" aria-label="${P.name(x.day)}，${off ? '不推' : xs.map((t) => `${esc(t.name)}${t.count}篇`).join('，')}，${esc(P.why(x))}"><span class="d"><b>${!i || P.date(x.day) === 1 ? `${P.month(x.day)}月${P.date(x.day)}日` : P.date(x.day)}</b>${!i ? '<i>今天</i>' : x.name ? `<i class="${x.work ? 'work' : ''}">${x.work ? '调休上班' : esc(x.name)}</i>` : ''}</span>${off ? '<span class="no">不推</span>' : `<span class="ts">${xs.map((t) => `<span>${esc(t.name)}<b>${t.count}</b></span>`).join('')}</span>`}</button>`;
  };
  return `<div class="str-plan"><div class="str-cal"><div class="w" aria-hidden="true">${[...P.WEEK].map((w) => `<span>${w}</span>`).join('')}</div><div class="g">${'<i aria-hidden="true"></i>'.repeat(lead)}${d.calendar.map(cell).join('')}</div></div>${dayHtml(dayOf(st.day))}</div>`;
}
function dayHtml(x) {
  const d = st.d, e = st.dayDraft, slots = e?.slots || x.slots, sum = P.total(slots), dirty = e && !P.same(e.slots, x.slots), moved = e && e.ver !== x.version, done = P.total(x.done), skip = P.skipped(x, d.topics);
  return `<div class="str-day"><header><h4>${P.name(x.day)}</h4><p>${esc(P.why(x))}${x.own && x.set_by ? `，${esc(x.set_by)} 设定` : ''}${done ? `。已经推了 ${done} 篇，减少篇数不会撤回` : ''}</p></header>
    ${skip.length && !dirty ? `<p class="str-warn">到推送时间还没准备好，已跳过：${skip.map((t) => `${esc(t.name)} ${t.lack} 篇`).join('、')}。准备好以后可以补推 <button type="button" class="dly-link" data-day-again>现在补推</button></p>` : ''}
    ${moved ? '<p class="str-warn" role="alert">你修改期间，别人改过这一天 <button type="button" class="dly-link" data-day-reset>载入最新安排</button></p>' : ''}
    <ul>${d.topics.map((t) => { const n = Number(slots[t.id]) || 0, have = d.queue.filter((q) => q.day === x.day && q.topic_id === t.id).length + (Number(x.done[t.id]) || 0); return `<li class="${n ? 'on' : ''}"><span>${esc(t.name)}<small>${!stocked(t) ? '还没有文章' : x.closed?.[t.id] && !dirty ? `推了 ${Number(x.closed[t.id].sent)} 篇` : n && !dirty ? (have >= n ? '文章已排好' : shelf(t.id) ? B.later(d, x.day) : `已排 ${have} 篇，还差 ${n - have} 篇`) : shelf(t.id) ? esc(B.way(d, t.active)) : `可选 ${Number(t.fit)} 篇`}</small></span>${stepper('slot', t, n, sum, t.total)}</li>`; }).join('')}</ul>
    <footer><p>${sum ? `共 ${sum} 篇${sum >= P.DAY_MAX ? '，一天最多 10 篇' : ''}` : '这天不推送'}</p>${dirty ? `<button type="button" class="secondary" data-day-reset>取消</button><button type="button" id="strDaySave" data-day-save ${moved ? 'disabled' : ''}>保存这一天</button>` : `${x.own ? '<button type="button" class="secondary" data-day-week>恢复每周安排</button>' : ''}${sum ? '<button type="button" class="secondary" data-day-off>这天不推</button>' : ''}`}</footer></div>`;
}
function weekHtml(d) {
  const e = st.week, days = [1, 2, 3, 4, 5, 6, 7];
  const head = `<div class="str-auto"><div><b>${P.weekText(d.week)}</b><small>法定节假日自动不推${d.week_set_by ? `，${esc(d.week_set_by)} 设定` : ''}</small></div><button type="button" class="secondary" id="strWeek" data-week aria-expanded="${!!e}">${ic('edit')}${e ? '收起' : '每周安排'}</button></div>`;
  if (!e) return head;
  const moved = e.ver !== d.week_version, over = days.some((k) => P.total(e.week[k]) > P.DAY_MAX);
  return `${head}<form class="str-form" id="strWeekForm">${moved ? '<p class="str-warn" role="alert">你填写期间，别人改过每周安排 <button type="button" class="dly-link" data-week-reload>载入最新安排</button></p>' : ''}
    <div class="str-week"><table><thead><tr><th scope="col">板块</th>${days.map((k) => `<th scope="col">周${P.WEEK[k - 1]}</th>`).join('')}</tr></thead>
      <tbody>${d.topics.map((t) => `<tr><th scope="row">${esc(t.name)}${stocked(t) ? '' : '<small>还没有文章</small>'}</th>${days.map((k) => { const n = Number(e.week[k]?.[t.id]) || 0; return `<td><select data-week-day="${k}" data-week-topic="${t.id}" id="strW${k}_${t.id}" class="${n ? 'on' : ''}" ${stocked(t) || n ? '' : 'disabled'} aria-label="周${P.WEEK[k - 1]}${esc(t.name)}">${[0, 1, 2, 3, 4, 5].map((i) => `<option value="${i}" ${i === n ? 'selected' : ''}>${i || '不推'}${i ? ' 篇' : ''}</option>`).join('')}</select></td>`; }).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row">合计</th>${days.map((k) => { const n = P.total(e.week[k]); return `<td class="${n > P.DAY_MAX ? 'bad' : ''}">${n ? `${n} 篇` : '休息'}</td>`; }).join('')}</tr></tfoot></table></div>
    <footer><p>${over ? '一天最多推 10 篇，请减少后再保存' : '单独安排过的日子不受影响。改动后系统会按新的数量备稿、翻译'}</p><button type="button" class="secondary" data-week="drop">取消</button><button type="submit" ${moved || over ? 'disabled' : ''}>保存每周安排</button></footer></form>`;
}
// ── 推送过的文章 ─────────────────────────────────
/** 旧版 QA Learn 没有这个功能，整块不显示。 */
async function sent(more) {
  const s = st.sent, seq = ++s.seq;
  try {
    const d = await json(`/learning-steer/published${more ? `?offset=${s.d.items.length}` : ''}`);
    if (seq !== s.seq || !Array.isArray(d.items)) return;
    if (more) { const had = new Set(s.d.items.map((x) => x.id)); d.items = s.d.items.concat(d.items.filter((x) => !had.has(x.id))); }
    s.d = d;
  } catch { if (seq !== s.seq) return; if (more) say('没有加载成功，请再试一次', 'error'); }
  listSent();
}
function listSent() {
  const box = document.getElementById('strSentBox'), el = document.getElementById('strSent'), d = st.sent.d;
  if (!el) return;
  box.hidden = !d?.items.length;
  if (box.hidden) return;
  const at = el.contains(document.activeElement) ? document.activeElement.id : '', n = Math.min(st.sent.show, d.items.length);
  const row = (x) => `<li class="${x.withdrawn ? 'gone' : ''}"><div class="who"><button type="button" class="str-title" data-read="${x.article_id}">${esc(x.title)}</button><div class="str-facts">${[P.name(x.day), topic(x.topic_id)?.name, x.source, x.reviewed || x.original ? '' : '没有人工复核'].filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join('')}</div>${x.withdrawn ? `<p>${tag('已撤下', 'bad')}${x.reason ? `${esc(x.withdrawn_by || '')}：${esc(x.reason)}` : '复核时退回'}</p>` : ''}${x.revision ? `<p>${tag('有修改稿', 'hot')}通过后读者看到的会换成新的一版</p>` : ''}</div>
    <div class="act">${x.revision ? `<button type="button" class="secondary" id="strV${x.id}" data-revise="${x.revision.document_id}" data-tab="pending">复核修改稿</button>` : `<button type="button" class="secondary" id="strV${x.id}" data-revise="${x.document_id}" data-tab="all">${x.original ? '查看' : '修改'}</button>`}${x.can_restore ? `<button type="button" class="secondary" id="strW${x.id}" data-restore="${x.id}">恢复</button>` : x.withdrawn ? '' : `<button type="button" class="secondary" id="strW${x.id}" data-withdraw="${x.id}">撤下</button>`}</div></li>`;
  el.innerHTML = `<ul class="str-list str-sent">${d.items.slice(0, n).map(row).join('')}</ul>${n < d.total ? '<button type="button" class="secondary str-more" data-more-sent>再看一些</button>' : ''}`;
  if (at) document.getElementById(at)?.focus();
}
async function withdraw(id) {
  const x = st.sent.d.items.find((y) => y.id === id), reason = await window.OmniQADialog.prompt({ title: '撤下这篇文章', message: `“${x.title}”撤下后读者马上看不到，不会自动换一篇补上。以后可以恢复。`, label: '原因', placeholder: '例如：译文意思不对', required: true, maxlength: 200, okText: '撤下', danger: true, icon: 'i-ban' });
  if (reason === null) return;
  if (reason.trim().length < 2) { say('请写明撤下的原因', 'error'); return; }
  act(() => send('POST', `/learning-steer/published/${id}/withdraw`, { reason: reason.trim() }), () => '已撤下，读者看不到了');
}
function autoHtml(a) {
  const e = st.auto, on = a.score !== null;
  const now = on ? `评分 ${Number(a.score)} 以上，自动检查${a.marks ? `最多标出 ${Number(a.marks)} 处` : '一处都没有标出'}` : '未开启，每篇都等你复核';
  const head = `<div class="str-auto"><div><b>${now}</b>${on && a.set_by ? `<small>${esc(a.set_by)} 设定</small>` : ''}${a.unseen ? `<span><button type="button" class="dly-link" data-unseen>${Number(a.unseen)} 篇自动通过的还没人看过</button></span>` : ''}</div><button type="button" class="secondary" id="strAuto" data-auto aria-expanded="${!!e}">${ic('edit')}${e ? '收起' : '设定门槛'}</button></div>`;
  if (!e) return head;
  const moved = String(st.d.version) !== e.ver, pick = (list, v) => [...new Set([...list, v])].sort((x, y) => x - y);
  const sel = (id, list, v, text, name) => `<select id="${id}" name="${id}" aria-label="${name}" ${e.on ? '' : 'disabled'}>${pick(list, v).map((n) => `<option value="${n}" ${n === v ? 'selected' : ''}>${text(n)}</option>`).join('')}</select>`;
  const can = a.pending.filter((x) => !x.why), hit = can.filter((x) => x.score >= e.score && x.marks <= e.marks), rest = a.pending.length - can.length;
  return `${head}<form class="str-form" id="strAutoForm">${moved ? '<p class="str-warn" role="alert">你填写期间，别人改过门槛。请载入最新设置后再改 <button type="button" class="dly-link" data-auto-reload>载入最新设置</button></p>' : ''}
    <label class="str-switch"><input type="checkbox" id="strAutoOn" ${e.on ? 'checked' : ''}><i aria-hidden="true"></i><span>让达到门槛的译文自动通过<small>关掉后，还没推送的会回到待复核</small></span></label>
    <div class="range"><span>文章评分</span>${sel('strScore', SCORES, e.score, (n) => `${n} 分以上`, '最低评分')}<span>，自动检查</span>${sel('strMarks', MARKS, e.marks, (n) => (n ? `最多标出 ${n} 处` : '一处都没有标出'), '最多标出几处')}</div>
    <div class="str-try" aria-live="polite">${!e.on ? '<p>关闭后每篇都等你复核</p>' : `<p><b>${hit.length ? `现在待复核的有 ${hit.length} 篇会直接通过` : '现在待复核的没有一篇达到这个门槛'}</b></p>${hit.length ? `<ul>${hit.map((x) => `<li>${esc(x.title)}<small>评分 ${Number(x.score)}，标出 ${Number(x.marks)} 处</small></li>`).join('')}</ul>` : ''}`}
      ${can.length > hit.length && e.on ? `<details><summary>没达到的 ${can.length - hit.length} 篇</summary><ul>${can.filter((x) => !hit.includes(x)).map((x) => `<li>${esc(x.title)}<small>评分 ${Number(x.score)}，标出 ${Number(x.marks)} 处</small></li>`).join('')}</ul></details>` : ''}${a.unseen && e.on ? `<p>已经自动通过、还没推送的，保存后按新门槛重新判断</p>` : ''}${rest ? `<p>另有 ${rest} 篇始终要你复核：自编课程、人工改过的和旧版本的译文</p>` : ''}</div>
    <p class="str-know">评分评的是文章值不值得读，不代表译得准。自动检查能发现数字、代码、否定词这类差错，发现不了意思译错。自动通过的文章会向读者注明没有人工复核，你随时可以在“内容复核”里撤下。</p>
    <footer><p></p><button type="button" class="secondary" data-auto>取消</button><button type="submit" ${moved ? 'disabled' : ''}>保存门槛</button></footer></form>`;
}
// ── 疑似重复 ───────────────────────────────────
const W = window.SimilarPairs;
const ruleDraft = () => { const n = st.d.similar.threshold; return { on: n !== null, n: n ?? 88, base: n }; };
function ruleHtml(s) {
  const e = st.rule, bad = W.trouble(s), way = W.progress(s), bands = st.s.d?.bands;
  const head = `<div class="str-auto"><div><b>${W.rule(s)}</b>${way ? `<small>${way}</small>` : ''}${bad ? `<span class="bad">${esc(bad)} <button type="button" class="dly-link" data-sim-retry>重新计算</button></span>` : ''}</div><button type="button" class="secondary" id="strRule" data-rule aria-expanded="${!!e}">${ic('edit')}${e ? '收起' : '设定门槛'}</button></div>`;
  if (!e) return head;
  const moved = e.base !== s.threshold, n = W.count(bands, e.n);
  return `${head}<form class="str-form" id="strRuleForm">${moved ? '<p class="str-warn" role="alert">你填写期间，别人改过门槛 <button type="button" class="dly-link" data-rule-reload>载入最新设置</button></p>' : ''}
    <label class="str-switch"><input type="checkbox" id="strRuleOn" ${e.on ? 'checked' : ''}><i aria-hidden="true"></i><span>拦下疑似重复的文章<small>已经推过或排上一篇时，另一篇先不自动选，等你判断</small></span></label>
    <div class="range"><span>相似度达到</span><select id="strRuleN" aria-label="相似度门槛" ${e.on ? '' : 'disabled'}>${W.choices(bands, e.n).map((i) => `<option value="${i}" ${i === e.n ? 'selected' : ''}>${i}%</option>`).join('')}</select><span>就要我判断</span></div>
    <div class="str-try" aria-live="polite"><p><b>${!e.on ? '关闭后不再提示，系统按推荐顺序照常选' : n === null ? '保存后会列出要判断的文章' : n ? `现在有 ${n} 组要你判断` : '现在没有达到这个门槛的'}</b></p></div>
    <p class="str-know">相似不等于重复：同一本手册里不同型号的说明往往也很像。门槛定得低，要判断的就多。你指定的文章不受影响。</p>
    <footer><p></p><button type="button" class="secondary" data-rule="drop">取消</button><button type="submit" ${moved ? 'disabled' : ''}>保存门槛</button></footer></form>`;
}
/** 取一页；more 时接在后面。写操作后会重取第一页，判断过的那组随之消失。 */
async function pairs(more) {
  const s = st.s, seq = ++s.seq, view = s.view;
  try {
    const d = await json(`/learning-steer/similar?view=${view}${more ? `&offset=${s.d.items.length}` : ''}`);
    if (seq !== s.seq) return;
    if (more && d.total !== s.d.total) return pairs(); // 期间清单变过，接着取会漏，从头取
    if (more) { const had = new Set(s.d.items.map((p) => `${p.a.article_id}-${p.b.article_id}`)); d.items = s.d.items.concat(d.items.filter((p) => !had.has(`${p.a.article_id}-${p.b.article_id}`))); }
    s.d = d; s.error = '';
  } catch (e) { if (seq !== s.seq) return; s.error = e.message; }
  if (st.rule && st.d?.similar && document.getElementById('strRuleForm')) draw(); else listPairs();
}
function sideHtml(p, i, { x, kept, gone, ask, can, why }) {
  const name = esc(W.name(x)), text = x.summary || x.excerpt;
  return `<div class="side ${gone ? 'gone' : ''}">${gone ? `<b class="str-title">${name}</b>` : `<button type="button" class="str-title" data-read="${x.article_id}">${name}</button>`}${x.title_zh && x.title_zh !== x.title ? `<small class="str-en" lang="en">${esc(x.title)}</small>` : ''}
    <div class="str-facts">${x.level ? meter(x.level) : ''}${[topic(x.topic_id)?.name, x.source, `约 ${Number(x.minutes)} 分钟`, x.published_at ? `${String(x.published_at).slice(0, 10)} 发表` : ''].filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join('')}</div>
    ${text ? `<p ${x.summary ? '' : 'lang="en"'}>${esc(text)}${x.summary ? '' : '…'}</p>` : ''}
    <footer>${kept ? tag('保留', 'ok') : gone ? tag('已去掉', 'bad') : ''}${x.issue === 'published' ? tag('推送过', 'ok') : x.issue === 'planned' ? tag('已排期') : ''}${link(x.url, `打开网页${ic('external')}`)}${!ask ? '' : `<button type="button" class="secondary" data-keep="${x.article_id}" data-pair="${i}" ${can ? '' : 'disabled'} title="${why}" aria-label="只留这篇：${name}">${gone ? '改留这篇' : '只留这篇'}</button>`}</footer>${why ? `<small class="why">${why}</small>` : ''}</div>`;
}
function listPairs() {
  const el = document.getElementById('strPairs'), s = st.s;
  if (!el) return;
  const all = st.d.similar, tabs = W.views(all);
  if (!tabs.some(([k]) => k === s.view)) { Object.assign(s, { view: 'pending', show: 4, d: null, error: '' }); pairs(); } // 门槛被关掉后没有“门槛以下”
  const d = s.d;
  const at = el.contains(document.activeElement) ? document.activeElement.dataset : null, n = d ? Math.min(s.show, d.items.length) : 0;
  const nav = `<div class="workbench-subnav" role="group" aria-label="疑似重复">${tabs.map(([k, t, n]) => `<button type="button" data-view="${k}" class="${s.view === k ? 'active' : ''}" aria-pressed="${s.view === k}">${t}${n ? ` ${n}` : ''}</button>`).join('')}</div>`;
  const none = { pending: all.threshold === null ? '还没有算出相似的文章' : '没有要判断的', below: '没有低于门槛的', decided: '还没有判断过' }[s.view];
  const row = (p, i) => `<li class="str-pair"><header><b>相似度 ${W.pct(p.similarity)}</b><span>${p.decision ? `${p.decision === 'duplicate' ? '判为重复' : '两篇都留'}，${esc(p.decided_by || '')}` : ''}${W.held(p) ? `。${W.held(p)}` : ''}</span>${p.decision === 'different' ? '' : `<button type="button" class="secondary" data-both="${i}">${p.decision ? '恢复，两篇都留' : '两篇都留'}</button>`}</header><div class="two">${W.sides(p).map((x) => sideHtml(p, i, x)).join('')}</div></li>`;
  el.innerHTML = nav + (s.error ? `<div class="dly-none">${esc(s.error)}</div>` : !d ? '<div class="str-skel" aria-label="正在加载"><i></i></div>' : d.items.length ? `<ul class="str-pairs">${d.items.slice(0, s.show).map(row).join('')}</ul>${n < d.total ? `<button type="button" class="secondary str-more" data-more-pairs>再看 ${Math.min(20, d.total - n)} 组</button>` : ''}` : `<div class="dly-none">${none}</div>`);
  if (at) (at.view ? el.querySelector(`[data-view="${s.view}"]`) : at.read ? el.querySelector(`[data-read="${at.read}"]`) : 'morePairs' in at ? el.querySelectorAll('.str-pair')[n - 1]?.querySelector('button') : null)?.focus({ preventScroll: true });
}
function decide(i, keep) {
  const p = st.s.d.items[i];
  act(() => send('POST', '/learning-steer/similar/decide', W.body(p, keep)), () => W.said(p, keep)).then(() => { const rows = root().querySelectorAll('#strPairs .str-pair'); (rows[Math.min(i, rows.length - 1)]?.querySelector('[data-both], [data-keep]:not(:disabled), [data-read]') || root().querySelector('#strPairs [aria-pressed=true]'))?.focus(); });
}
function queueHtml(q) {
  if (!q.length) return '<div class="dly-none">还没有排任何文章，从下面选一篇</div>';
  const btn = (x, attr, icon, text, off) => `<button type="button" class="str-icon" id="str${attr[0]}${x.id}" ${attr[1]} ${off ? 'disabled' : ''} title="${text}" aria-label="${text}：${esc(label(x))}">${icon}</button>`;
  const row = (x, i, xs) => `<li><span class="n">${i + 1}</span><div class="who">${title(x)}<div class="str-facts">${meter(x.level)}${st.d.calendar ? '' : `<span>${esc(topic(x.topic_id)?.name)}</span>`}${facts(x)}</div></div>
    <div class="how">${x.stage === 'ready' && x.auto ? tag('自动通过', 'ok') : tag(...(STAGE[x.stage] || [x.stage]))}<small>${x.picked_by ? `${esc(x.picked_by)} 指定` : '系统自动选'}</small></div>
    <div class="act">${btn(x, ['Up', `data-up="${x.id}"`], ic('chevron-down', 'up'), '提前', !P.move(q, x.id, -1))}${btn(x, ['Down', `data-down="${x.id}"`], ic('chevron-down'), '推后', !P.move(q, x.id, 1))}${btn(x, ['Drop', `data-drop="${x.id}"`], X, '移出')}</div></li>`;
  if (!st.d.calendar) return `<ol class="str-queue">${q.map(row).join('')}</ol>`;
  return P.groups(q, st.d.calendar, st.d.topics).map((g) => `<div class="str-queue"><div class="day"><b>${g.day ? P.name(g.day) : '还没有排到日子'}</b><span>${g.day ? `${g.count} 篇，约 ${g.sum} 分钟${g.lack ? `，还差 ${g.lack} 篇` : ''}` : '这些文章的板块最近没有安排，在日历或每周安排里加上就会排进去'}</span></div>${g.topics.map((t) => `<div class="tp"><h5>${esc(topic(t.id)?.name)}<span>${t.items.length} 篇</span></h5><ol>${t.items.map(row).join('')}</ol></div>`).join('')}</div>`).join('');
}
const X = '<svg class="ui-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
function wayText(t) {
  if (!t.active) return '已暂停，系统不会自动选这个板块';
  const only = t.directions.map((i) => dir(t.id, i)).filter(Boolean);
  return [t.level_min === 1 && t.level_max === 5 ? '难度不限' : t.level_min === t.level_max ? `只推${lv(t.level_min)}` : `${lv(t.level_min)}到${lv(t.level_max)}`, only.length ? `只推${only.join('、')}` : '方向不限', t.allow_code ? '' : '不要需要懂代码的'].filter(Boolean).join('，');
}
const evalText = (t) => { const e = t.evaluation; return !t.active ? '已暂停，不评估新文章' : !e.daily ? '没有安排评估，不会有新文章' : `今天评估 ${Number(e.used)} / ${Number(e.daily)} 篇，${e.waiting ? `还有 ${Number(e.waiting)} 篇没评估过` : '没有等待评估的'}${t.fit >= Number(st.d.eval_reserve) && e.waiting ? `。可选文章已够 ${Number(st.d.eval_reserve)} 篇，只评新发表的` : ''}`; };
const railHtml = (t) => `<button type="button" id="strT${t.id}" class="${t.total ? '' : 'none'}" data-topic="${t.id}" aria-current="${t.id === st.topic}"><b>${esc(t.name)}</b><small>${!t.active ? '已暂停' : shelf(t.id) ? `${st.d.books.length} 本书` : t.total ? `${t.fit} 篇符合方向` : '还没有文章'}</small></button>`;
/** 书籍板块先按书分，再看一本书的各节。旧版 QA Learn 没有 books，照旧按文章列。 */
const shelf = (id) => id === B.HOME && Array.isArray(st.d?.books), bookOf = (key) => st.d?.books?.find((b) => b.key === key);
/** 能不能给这个板块加篇数：书籍看有没有书，章节全排完了也算有。 */
const stocked = (t) => (shelf(t.id) ? st.d.books.length > 0 : t.total > 0);
function booksHtml(t) {
  const d = st.d, f = st.f, one = bookOf(f.book), idle = t.active ? B.idle(d) : '';
  const push = (b) => (B.canPush(b) ? `<button type="button" class="${one ? '' : 'secondary'}" data-book-push="${b.key}" aria-label="推这本：${esc(b.title)}">推这本</button>` : '');
  const facts2 = (b) => [`主题“${b.theme}”`, b.author, b.language === 'zh' ? '' : b.translate ? '译成中文' : '看原文'].filter(Boolean).map((s) => `<span>${esc(s)}</span>`).join('');
  const flow = (b) => `<div class="str-flow"><progress max="${Number(b.total) || 1}" value="${Number(b.published)}" aria-label="推送进度"></progress><span>${esc(B.flow(b))}</span></div>`;
  const head = `<header class="str-head"><div><h4>${esc(t.name)}</h4><p>${esc(B.way(d, t.active))}</p></div><button type="button" class="secondary" id="strEdit" data-edit aria-expanded="${st.edit}">${ic('edit')}${st.edit ? '收起' : '设置'}</button></header>${st.edit ? formHtml(t) : ''}${idle ? `<p class="str-warn">${esc(idle)}</p>` : ''}`;
  if (!d.books.length) return `${head}<div class="str-nothing">${ic('book')}<b>还没有导入过书</b><span>在“书籍”里上传电子书，选好章节导入后会出现在这里</span><button type="button" class="secondary" data-to-books>去上传</button></div>`;
  if (!one) return `${head}<ul class="str-list str-books">${d.books.map((b) => `<li class="${b.now ? 'best' : ''}"><div class="who"><button type="button" class="str-title" id="strK${b.key}" data-book="${b.key}">《${esc(b.title)}》</button><div class="str-facts">${facts2(b)}</div>${flow(b)}${b.left && b.next ? `<p>下一节：${esc(b.next)}</p>` : ''}</div><div class="act">${tag(...B.status(b))}${push(b)}<button type="button" class="secondary" data-book="${b.key}" aria-label="看章节：${esc(b.title)}">看章节</button></div></li>`).join('')}</ul>`;
  return `${head}<div class="str-one"><button type="button" class="secondary" id="strShelf" data-book="">全部书籍</button><div><b>《${esc(one.title)}》</b>${tag(...B.status(one))}${flow(one)}</div>${push(one)}</div>
    <div class="str-filter"><label class="q">${ic('search')}<input type="search" id="strQ" placeholder="搜索章节" aria-label="搜索章节" maxlength="100" value="${esc(f.q)}"></label></div><div id="strList" aria-live="polite"></div>`;
}
async function power() {
  const on = !st.d.enabled, [title, message] = P.power(st.d, on);
  if (!(await window.OmniQADialog.confirm({ title, message, okText: on ? '打开' : '关闭' }))) return;
  await act(() => send('PUT', '/learning-steer/switch', { name: 'push', on }), () => `每日推送已${on ? '打开' : '关闭'}`);
}
async function pushBook(key) {
  const b = bookOf(key), [title, message] = B.swap(st.d, b);
  if (message && !(await window.OmniQADialog.confirm({ title, message, okText: '推这本' }))) return;
  if (await act(() => send('PUT', '/learning-steer/book', { key }), () => `已改推“${b.theme}”，从还没推的那一节开始排`)) document.getElementById(st.f.book ? 'strShelf' : `strK${key}`)?.focus();
}
function topicHtml(t) {
  if (shelf(t.id)) return booksHtml(t);
  const f = st.f, max = Math.max(1, ...t.levels.map((l) => l.left)), opt = (v, text, cur) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(text)}</option>`;
  const head = `<header class="str-head"><div><h4>${esc(t.name)}</h4><p>${esc(wayText(t))}${t.steered_by ? `<small>${esc(t.steered_by)} 设定</small>` : ''}</p>${t.evaluation ? `<p class="ev">${evalText(t)}</p>` : ''}</div><button type="button" class="secondary" id="strEdit" data-edit aria-expanded="${st.edit}">${ic('edit')}${st.edit ? '收起' : '调整方向'}</button></header>${st.edit ? formHtml(t) : ''}`;
  if (!t.total) return `${head}<div class="str-nothing">${ic('book')}<b>这个板块还没有通过评估的文章</b><span>方向可以先定好，采集到合适的文章后会出现在这里</span></div>`;
  return `${head}<div class="str-levels" role="group" aria-label="按难度筛选">${t.levels.map((l) => `<button type="button" id="strL${l.level}" data-level-filter="${l.level}" aria-pressed="${String(l.level) === String(f.level)}" class="${l.level >= t.level_min && l.level <= t.level_max ? '' : 'out'}" ${l.left || String(l.level) === String(f.level) ? '' : 'disabled'}><span>${lv(l.level)}</span><b>${l.left}</b><i><i style="width:${Math.round((l.left / max) * 100)}%"></i></i><small>${l.published ? `已推 ${l.published} 篇` : l.level === t.next_level ? '接下来适合' : ''}</small></button>`).join('')}</div>
    <div class="str-filter"><label class="q">${ic('search')}<input type="search" id="strQ" placeholder="搜索标题或简介" aria-label="搜索标题或简介" maxlength="100" value="${esc(f.q)}"></label>
      <select id="strDir" data-f="direction" aria-label="方向">${opt('', '全部方向', f.direction)}${t.options.map((o) => opt(o.id, `${o.name}（${o.left}）`, f.direction)).join('')}</select><label class="ck"><input type="checkbox" id="strFits" data-f="fits" ${f.fits ? 'checked' : ''}>只看符合方向的</label></div>
    <div id="strList" aria-live="polite"></div>`;
}
/** 各板块合计不能超过每天的总次数。 */
const evalMax = (t) => Math.max(0, Number(st.d.eval_cap) - st.d.topics.reduce((s, x) => s + (x.id === t.id ? 0 : Number(x.evaluation.daily)), 0));
function formHtml(t0) {
  const t = { ...t0, ...st.draft };
  const sel = (k, v, text) => `<select name="${k}" aria-label="${text}">${ALL.map((i) => `<option value="${i}" ${i === v ? 'selected' : ''}>${lv(i)}</option>`).join('')}</select>`;
  const sw = (k, on, text, hint) => `<label class="str-switch"><input type="checkbox" name="${k}" ${on ? 'checked' : ''}><i aria-hidden="true"></i><span>${text}<small>${hint}</small></span></label>`;
  const moved = String(t0.version) !== st.ver;
  // 书籍不看难度和方向，只有推不推；其余设置原样带回
  if (shelf(t0.id)) return `<form class="str-form">${moved ? '<p class="str-warn" role="alert">你填写期间，别人改过这里的设置 <button type="button" class="dly-link" data-reload>载入最新设置</button></p>' : ''}${sw('active', t.active, '自动推送书籍', '关掉后系统不再自动排，已指定的不受影响')}${['level_min', 'level_max', 'eval_daily'].map((k) => `<input type="hidden" name="${k}" value="${Number(t0[k] ?? t0.evaluation?.daily)}">`).join('')}${t0.allow_code ? '<input type="hidden" name="allow_code" value="1">' : ''}
    <footer><p></p><button type="button" class="secondary" data-edit>取消</button><button type="submit" ${moved ? 'disabled' : ''}>保存</button></footer></form>`;
  return `<form class="str-form">${moved ? `<p class="str-warn" role="alert">你填写期间，这个板块的方向已被改为“${esc(wayText(t0))}”。为免覆盖，请载入最新设置后再改 <button type="button" class="dly-link" data-reload>载入最新设置</button></p>` : ''}<div class="two">${sw('active', t.active, '推送这个板块', '关掉后系统不再自动选')}${sw('allow_code', t.allow_code, '可以推需要懂代码的', '关掉后只推不用写代码的')}</div>
    <div class="range"><span>难度从</span>${sel('level_min', t.level_min, '最低难度')}<span>到</span>${sel('level_max', t.level_max, '最高难度')}</div>
    ${t0.evaluation ? `<div class="range"><label for="strEval">每天评估</label><input type="number" id="strEval" name="eval_daily" min="0" max="${evalMax(t0)}" step="1" required value="${esc(t.eval_daily ?? t0.evaluation.daily)}"><span>篇新文章。每天总共 ${Number(st.d.eval_cap)} 篇，其他板块已分去 ${Number(st.d.eval_cap) - evalMax(t0)} 篇</span></div>` : ''}
    <fieldset><legend>只推这些方向<small>都不选表示不限</small></legend>${t.options.map((o) => `<label class="str-chip" title="${esc(o.hint)}"><input type="checkbox" name="directions" value="${o.id}" ${t.directions.includes(o.id) ? 'checked' : ''}><span>${esc(o.name)}<small>${Number(o.left)}</small></span></label>`).join('')}</fieldset>
    <footer><p>系统自动选的会按新方向调整，你指定的不受影响</p><button type="button" class="secondary" data-edit>取消</button><button type="submit" ${moved ? 'disabled' : ''}>保存方向</button></footer></form>`;
}

// ── 候选列表 ───────────────────────────────────
async function find(keep, more) {
  const f = st.f, seq = ++st.fseq;
  if (!st.topic || (shelf(st.topic) ? !f.book : topic(st.topic) && !topic(st.topic).total)) return;
  const q = new URLSearchParams({ topic: st.topic, ...(f.book ? { book: f.book } : {}), ...(f.level ? { level: f.level } : {}), ...(f.direction ? { direction: f.direction } : {}), ...(f.q ? { q: f.q } : {}), ...(f.fits ? { fits: 'true' } : {}), ...(more ? { offset: f.items.length } : {}) });
  if (!keep && !more) { f.items = null; listFind(); }
  try { const d = await json(`/learning-steer/candidates?${q}`); if (seq !== st.fseq || st.f !== f) return; f.items = more ? f.items.concat(d.items) : d.items; f.total = d.total; f.error = ''; }
  catch (e) { if (seq !== st.fseq || st.f !== f) return; f.error = e.message; }
  listFind();
}
function listFind() {
  const f = st.f, el = document.getElementById('strList');
  if (!el) return;
  if (f.error) { el.innerHTML = `<div class="dly-none">${esc(f.error)}</div>`; return; }
  if (!f.items) { el.innerHTML = '<div class="str-skel" aria-label="正在加载">' + '<i></i>'.repeat(3) + '</div>'; return; }
  const top = new Set(f.book ? [] : (topic(st.topic)?.recommended || []).map((x) => x.article_id));
  el.innerHTML = f.items.length ? `<p class="str-count">${f.book ? `还有 ${f.total} 节没排，按书里的顺序自动接着排。想提前推某一节，点“推这篇”` : `共 ${f.total} 篇，按推荐程度排列`}</p><ul class="str-list">${f.items.map((x) => itemHtml(x, top.has(x.article_id))).join('')}</ul>${f.items.length < f.total ? '<button type="button" class="secondary str-more" data-more>加载更多</button>' : ''}` : `<div class="dly-none">${f.book ? (f.q ? '没有找到这样的章节' : '剩下的章节都排好了') : '没有符合条件的文章'}</div>`;
}
const itemHtml = (x, best) => `<li class="${best ? 'best' : ''}"><div class="who">${title(x)}<div class="str-facts">${meter(x.level)}${facts(x)}</div>${x.summary ? `<p>${esc(x.summary)}</p>` : ''}
  <div class="str-why">${best ? tag('推荐', 'hot') : ''}${x.removed ? tag('你移出过', 'bad') : ''}${st.f.book ? (x.fits ? tag('接下来排这节', 'hot') : '') : x.fits ? '' : tag('不符合当前方向')}<span>${x.reasons.map(esc).join('，')}</span></div></div>
  <div class="act"><button type="button" class="secondary" data-read="${x.article_id}" aria-label="${x.stage && x.stage !== 'new' ? '看全文' : '看原文'}：${esc(label(x))}">${ic('book')}${x.stage && x.stage !== 'new' ? '看全文' : '看原文'}</button><button type="button" class="${best ? '' : 'secondary'}" data-pin="${x.article_id}" aria-label="推这篇：${esc(label(x))}">推这篇</button></div></li>`;

// ── 阅读面板 ───────────────────────────────────
const reader = () => document.getElementById('strReader');
function openReader(id, ids, from) {
  let el = reader();
  st.r = { id, ids, x: null, error: '', from: st.r?.from || from, first: st.r?.first || id };
  if (!el) {
    el = Object.assign(document.createElement('div'), { id: 'strReader' });
    el.addEventListener('click', onReader); el.addEventListener('change', onChange); el.addEventListener('keydown', onKey);
    document.body.append(el); document.documentElement.classList.add('str-lock');
  }
  drawReader(); el.querySelector('.box').focus();
  read(id);
}
function closeReader() {
  const r = st.r; st.r = null; st.rseq++;
  reader()?.remove(); document.documentElement.classList.remove('str-lock');
  // 回到打开它的那个按钮；列表重画过就回到同一篇的标题，已不在列表里则回到板块
  (r?.from?.isConnected ? r.from : root().querySelector(`.str-title[data-read="${r?.first}"]`) || root().querySelector('[data-topic][aria-current=true]'))?.focus();
}
async function read(id, keep) {
  const seq = ++st.rseq, r = st.r;
  try { const x = await json(`/learning-steer/articles/${id}`); if (seq !== st.rseq || st.r !== r) return; r.x = x; r.error = ''; }
  catch (e) { if (seq !== st.rseq || st.r !== r) return; if (keep && r.x) return; r.error = e.message; }
  drawReader(keep);
}
const modes = (x) => (x.original || !x.sections.length ? [] : [['zh', '译文'], ['pair', '对照'], ['en', '原文']]);
function bodyHtml(x) {
  if (!x.sections.length) return `<div class="md" ${x.original ? '' : 'lang="en"'}>${render(String(x.body || ''))}</div>${x.truncated ? '<p class="str-note">文章很长，这里只显示前面一部分，其余请打开网页看</p>' : ''}`;
  const mode = x.original ? 'zh' : st.mode || 'zh';
  return x.sections.map((s) => { const same = s.en.trim() === s.zh.trim(); return mode === 'pair' && !same ? `<div class="pair"><div class="md" lang="en">${render(s.en)}</div><div class="md">${render(s.zh)}</div></div>` : `<div class="md" ${mode === 'en' ? 'lang="en"' : ''}>${render(mode === 'en' ? s.en : s.zh)}</div>`; }).join('');
}
function drawReader(keep) {
  const el = reader(), r = st.r, x = r.x, i = r.ids.indexOf(r.id), y = keep ? el.querySelector('.text')?.scrollTop : 0, foc = el.contains(document.activeElement) ? document.activeElement.dataset : null;
  const step = (n, text) => `<button type="button" class="str-icon" data-step="${n}" ${r.ids[i + n] ? '' : 'disabled'} title="${text}" aria-label="${text}">${ic('chevron-down', n < 0 ? 'up' : '')}</button>`;
  const top = `<div class="bar"><span>${r.ids.length > 1 ? `${i + 1} / ${r.ids.length}` : ''}</span>${step(-1, '上一篇')}${step(1, '下一篇')}<button type="button" class="str-icon" data-close title="关闭（Esc）" aria-label="关闭">${X}</button></div>`;
  const refocus = () => { if (foc) { const k = ['mode', 'pin', 'drop', 'step', 'level'].find((n) => n in foc); (k && el.querySelector(`[data-${k}="${foc[k]}"]:not(:disabled)`) || el.querySelector('.box')).focus(); } }; // 重画后焦点留在面板里，Esc 才一直有效
  const wrap = (html, foot = '') => { el.innerHTML = `<div class="back" data-close></div><div class="box ${st.mode === 'pair' && x && modes(x).length ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${x ? esc(label(x)) : '阅读文章'}" tabindex="-1">${top}<div class="text" tabindex="0">${html}</div>${foot}</div>`; };
  if (!x) { wrap(r.error ? `<div class="dly-none">${esc(r.error)}</div>` : '<div class="str-skel" aria-label="正在加载"><i></i><i></i><i></i></div>'); refocus(); return; }
  const m = modes(x), pos = st.d?.queue.findIndex((q) => q.article_id === x.article_id) ?? -1, planned = x.issue?.status === 'planned';
  const state = x.issue?.status === 'published' ? '已经推送过' : planned ? `${pos < 0 ? '已排入' : `已排在第 ${pos + 1} 篇`}${x.issue.picked_by ? `，${esc(x.issue.picked_by)} 指定` : '，系统自动选'}` : !x.sections.length ? (x.original ? '不用翻译。排入后复核通过就会推送' : `还没有翻译。排入后先翻译，${st.d?.auto?.score ? '复核通过或达到自动通过门槛' : '你复核通过'}才会推送`) : x.gate === 'ready' ? (x.auto ? '已自动通过，还没有人看过，排入后可直接推送' : '已通过复核，排入后可直接推送') : x.original ? '直接用原文，复核通过才会推送' : '已译好，复核通过才会推送';
  wrap(`<div class="top"><div class="str-facts">${meter(x.level)}<span>${esc(topic(x.topic_id)?.name)}</span>${facts(x)}</div><h3>${esc(label(x))}</h3>${x.title_zh && x.title_zh !== x.title ? `<p class="str-en" lang="en">${esc(x.title)}</p>` : ''}
      <dl class="brief">${x.summary ? `<div><dt>讲什么</dt><dd>${esc(x.summary)}</dd></div>` : ''}<div><dt>难度</dt><dd>${x.level_reason ? esc(x.level_reason) : 'AI 还没有分级，这是评估时的难度'}${x.needs_code ? '。需要懂代码' : ''}</dd></div>${x.prerequisites.length ? `<div><dt>先要知道</dt><dd>${x.prerequisites.map(esc).join('、')}</dd></div>` : ''}</dl>
      <div class="line">${m.length ? `<div class="workbench-subnav" role="group" aria-label="显示方式">${m.map(([k, t]) => `<button type="button" data-mode="${k}" class="${(st.mode || 'zh') === k ? 'active' : ''}" aria-pressed="${(st.mode || 'zh') === k}">${t}</button>`).join('')}</div>` : ''}<span>${x.author ? `作者 ${esc(x.author)}` : ''}</span>${link(x.url, `打开网页${ic('external')}`)}</div></div>
    <article class="body">${bodyHtml(x)}</article>`,
  `<footer><label>难度<select data-level="${x.article_id}" aria-label="更正难度">${ALL.map((n) => `<option value="${n}" ${n === x.level ? 'selected' : ''}>${lv(n)}</option>`).join('')}</select></label><p>${state}</p>
    ${['review', 'blocked'].includes(x.gate) || (x.gate === 'ready' && x.auto) ? `<button type="button" class="secondary" data-review="${x.document_id}">去复核</button>` : ''}${planned ? `<button type="button" class="secondary" data-drop="${x.issue.id}">移出</button>` : ''}${!x.issue || (planned && !x.issue.picked_by) ? `<button type="button" data-pin="${x.article_id}">${planned ? '改为指定' : '推这篇'}</button>` : ''}</footer>`);
  if (y) el.querySelector('.text').scrollTop = y;
  refocus();
}
function goReview(id, tab) { if (st.r) closeReader(); window.OmniQAContentReviewTab?.focus?.(id, tab); window.OmniQALearningHub?.show('review'); }
function onReader(e) {
  const b = e.target.closest('[data-close],[data-step],[data-mode],[data-pin],[data-drop],[data-review]');
  if (!b || st.busy) return;
  const d = b.dataset;
  if ('close' in d) closeReader();
  else if (d.step) { const r = st.r, id = r.ids[r.ids.indexOf(r.id) + Number(d.step)]; if (id) openReader(id, r.ids); }
  else if (d.mode) { st.mode = d.mode; drawReader(true); }
  else if (d.review) goReview(Number(d.review));
  else common(d);
}
function onKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); if (!st.busy) closeReader(); return; }
  if (e.key !== 'Tab') return;
  const all = [...reader().querySelectorAll('button:not(:disabled), select, a[href], .text')], a = all[0], z = all.at(-1);
  if (e.shiftKey && (document.activeElement === a || document.activeElement === reader().querySelector('.box'))) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
}

// ── 操作 ─────────────────────────────────────
function common(d) {
  if (d.pin) act(() => send('POST', '/learning-steer/queue', { article_id: Number(d.pin) }), () => '已排入。英文的会先翻译，通过后推送');
  else if (d.drop) act(() => send('DELETE', `/learning-steer/queue/${d.drop}`), () => '已移出，系统不会再自动选它，需要时可以重新指定');
  else return false;
  return true;
}
function onClick(e) {
  const b = e.target.closest('button');
  if (!b || b.type === 'submit' || st.busy) return;
  const d = b.dataset, q = st.d?.queue || [];
  if (d.read) { const id = Number(d.read), two = b.closest('.str-pair'), list = b.closest('.str-sent') ? st.sent.d.items.slice(0, st.sent.show).map((x) => x.article_id) : two ? [...two.querySelectorAll('[data-read]')].map((x) => Number(x.dataset.read)) : (b.closest('.str-queue') ? q : st.f.items || []).map((x) => x.article_id); openReader(id, list.includes(id) ? list : [id], b); }
  else if ('review' in d) goReview();
  else if ('unseen' in d) goReview(0, 'auto');
  else if ('toBooks' in d) window.OmniQALearningHub?.show('books');
  else if (d.bookPush) pushBook(d.bookPush);
  else if ('power' in d) power();
  else if ('book' in d) { const was = st.f.book; st.f = { ...blank(), book: d.book }; redraw(d.book ? '#strShelf' : `#strK${was}`); find(); }
  else if ('auto' in d) { st.auto = st.auto ? null : autoDraft(); draw(); }
  else if ('autoReload' in d) { st.auto = autoDraft(); draw(); document.getElementById('strAuto').focus(); }
  else if (d.day) {
    if (d.day === st.day) return;
    if (st.dayDraft && !P.same(st.dayDraft.slots, dayOf(st.day).slots)) { say(`${P.name(st.day)}改过还没有保存，请先保存或取消`, 'error'); return; }
    st.day = d.day; st.dayDraft = null; draw(); }
  else if (d.slot) { const x = dayOf(st.day), e = st.dayDraft || { slots: x.slots, ver: x.version }; st.dayDraft = { ...e, slots: P.put(e.slots, d.slot, Number(d.n)) }; redraw(`[data-slot="${d.slot}"][data-n="${Number(d.n) + (Number(d.n) > (Number(e.slots[d.slot]) || 0) ? 1 : -1)}"]`); }
  else if (d.goto) { st.topic = Number(d.goto); st.edit = false; st.draft = null; st.f = blank(); draw(); find(); document.getElementById(`strT${d.goto}`).scrollIntoView({ block: 'center' }); document.getElementById(`strT${d.goto}`).focus({ preventScroll: true }); }
  else if (d.withdraw) withdraw(Number(d.withdraw));
  else if (d.restore) act(() => send('POST', `/learning-steer/published/${d.restore}/restore`), () => '已恢复，读者又能看到了');
  else if (d.revise) goReview(Number(d.revise), d.tab);
  else if ('moreSent' in d) { st.sent.show += 20; if (st.sent.show > st.sent.d.items.length && st.sent.d.items.length < st.sent.d.total) { b.disabled = true; sent(true); } else listSent(); }
  else if ('dayAgain' in d) saveDay(dayOf(st.day).slots, dayOf(st.day).version, '几分钟内会补推已准备好的文章');
  else if ('dayReset' in d) { st.dayDraft = null; redraw(`#strD${st.day}`); }
  else if ('daySave' in d) saveDay(st.dayDraft.slots, st.dayDraft.ver);
  else if ('dayOff' in d) saveDay({}, dayOf(st.day).version);
  else if ('dayWeek' in d) saveDay(null, dayOf(st.day).version);
  else if ('week' in d) {
    if (st.week && !d.week && ALL7.some((k) => !P.same(st.week.week[k], st.d.week[k]))) { say('每周安排改过还没有保存，请先保存或取消', 'error'); return; }
    st.week = st.week ? null : weekDraft(); redraw('#strWeek'); }
  else if ('weekReload' in d) { st.week = weekDraft(); redraw('#strWeek'); }
  else if ('rule' in d) { st.rule = st.rule ? null : ruleDraft(); redraw('#strRule'); }
  else if ('ruleReload' in d) { st.rule = ruleDraft(); redraw('#strRule'); }
  else if ('simRetry' in d) act(() => send('POST', '/learning-steer/similar/retry'), () => '已放行，几分钟内会重新计算');
  else if (d.view) { if (d.view !== st.s.view) { st.s.view = d.view; st.s.show = 4; st.s.d = null; st.s.error = ''; listPairs(); root().querySelector(`[data-view="${d.view}"]`)?.focus(); pairs(); } }
  else if ('morePairs' in d) { st.s.show = Math.min(st.s.show, st.s.d.items.length) + 20; if (st.s.show > st.s.d.items.length && st.s.d.items.length < st.s.d.total) { b.disabled = true; pairs(true); } else listPairs(); }
  else if (d.keep) decide(Number(d.pair), Number(d.keep));
  else if (d.both) decide(Number(d.both), 0);
  else if (d.up || d.down) {
    const ids = P.move(q, Number(d.up || d.down), d.up ? -1 : 1);
    act(() => send('PUT', '/learning-steer/queue', { ids, base: q.map((x) => x.id) }), () => '顺序已更新');
  } else if (d.topic) { if (Number(d.topic) !== st.topic) { st.topic = Number(d.topic); st.edit = false; st.draft = null; st.f = blank(); draw(); find(); } }
  else if ('edit' in d) { st.edit = !st.edit; st.draft = null; st.ver = String(topic(st.topic).version); draw(); }
  else if ('reload' in d) { st.draft = null; st.ver = String(topic(st.topic).version); draw(); document.getElementById('strEdit').focus(); }
  else if (d.levelFilter) { st.f.level = st.f.level === d.levelFilter ? '' : d.levelFilter; root().querySelectorAll('[data-level-filter]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.levelFilter === st.f.level)); find(); }
  else if ('more' in d) { b.disabled = true; find(true, true); }
  else common(d);
}
/** 重画后把焦点放回刚才操作的地方；那个按钮不能再点时放到同一行的另一个上。 */
function redraw(sel) { draw(); const b = root().querySelector(sel); (b?.disabled ? b.parentElement.querySelector('button:not(:disabled)') : b)?.focus(); }
const ALL7 = [1, 2, 3, 4, 5, 6, 7];
const weekDraft = () => ({ week: structuredClone(st.d.week), ver: st.d.week_version });
/** slots 是空对象表示这天不推，null 表示恢复每周安排。失败时填的内容还在。 */
function saveDay(slots, version, done) {
  const day = st.day;
  act(() => send('PUT', `/learning-steer/days/${day}`, { slots, version }), () => { st.dayDraft = null; if (done) return done; return slots === null ? `${P.name(day)} 已恢复每周安排` : P.total(slots) ? `${P.name(day)} 推 ${P.total(slots)} 篇，已保存` : `${P.name(day)} 不推送`; }).then(() => root().querySelector(`#strD${day}`)?.focus());
}
const autoDraft = () => { const a = st.d.auto; return { on: a.score !== null, score: a.score ?? 85, marks: a.marks, ver: String(st.d.version) }; };
const values = (form) => { const f = new FormData(form); return { active: f.has('active'), allow_code: f.has('allow_code'), level_min: Number(f.get('level_min')), level_max: Number(f.get('level_max')), directions: f.getAll('directions').map(Number), ...(f.get('eval_daily') ? { eval_daily: Number(f.get('eval_daily')) } : {}) }; };
function onSubmit(e) {
  e.preventDefault();
  if (e.target.id === 'strAutoForm') {
    const a = st.auto, body = { score: a.on ? a.score : null, marks: a.marks, version: a.ver };
    act(() => send('PUT', '/learning-steer/auto', body), () => { st.auto = null; return a.on ? '门槛已保存，达到的译文会自动通过' : '已关闭自动通过，每篇都等你复核'; });
    return;
  }
  if (e.target.id === 'strRuleForm') { const r = st.rule, n = r.on ? r.n : null; act(() => send('PUT', '/learning-steer/similar/threshold', { threshold: n, base: r.base }), () => { st.rule = null; st.s.view = 'pending'; st.s.show = 4; return n ? `门槛已设为 ${n}%` : '已关闭，不再拦疑似重复的文章'; }); return; }
  if (e.target.id === 'strWeekForm') { act(() => send('PUT', '/learning-steer/week', { week: st.week.week, version: st.week.ver }), () => { st.week = null; return '每周安排已保存'; }); return; }
  const id = st.topic, body = { ...values(e.target), version: st.ver };
  if (body.level_min > body.level_max) { say('最低难度不能高于最高难度', 'error'); return; }
  // 先收起表单再刷新，否则会把自己刚保存的当成别人改的
  act(() => send('PUT', `/learning-steer/topics/${id}`, body), (r) => { st.edit = false; st.draft = null; return `方向已保存${r.dropped ? `，撤下 ${r.dropped} 篇不符合的` : ''}`; });
}
function onChange(e) {
  const d = e.target.dataset, k = { strAutoOn: 'on', strScore: 'score', strMarks: 'marks' }[e.target.id];
  if (k) { st.auto[k] = k === 'on' ? e.target.checked : Number(e.target.value); draw(); return; }
  if (e.target.id === 'strRuleOn' || e.target.id === 'strRuleN') { if (e.target.id === 'strRuleOn') st.rule.on = e.target.checked; else st.rule.n = Number(e.target.value); draw(); return; }
  if (d.weekDay) { st.week.week[d.weekDay] = P.put(st.week.week[d.weekDay], d.weekTopic, Number(e.target.value)); draw(); return; }
  if (d.level) act(() => send('PUT', `/learning-steer/articles/${d.level}/level`, { level: Number(e.target.value) }), () => '难度已更正，AI 不会再改').then((ok) => { if (!ok && st.r) drawReader(true); });
  else if (d.f) { st.f[d.f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; find(); }
}
function onInput(e) {
  const form = e.target.closest('.str-form');
  if (['strAutoForm', 'strWeekForm', 'strRuleForm'].includes(form?.id)) return;
  if (form) { st.draft = values(form); return; } // 页面重画或保存失败时，填到一半的内容还在
  if (e.target.id !== 'strQ') return;
  st.f.q = e.target.value.trim(); clearTimeout(st.timer); st.timer = setTimeout(() => find(), 300);
}
window.OmniQALearningSteerTab = { activate };
