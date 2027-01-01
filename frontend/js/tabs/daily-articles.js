import { api } from '../api.js';
import '../md-lite.js?v=20261229-1';
import '../topic-art.js?v=20261230-8';
import '../push-plan.js?v=20261231-3';

// 每日文章（QA Learn 已复核并发布的译文）：学习中心里的今日与往期、网页提示、管理员的备稿情况。
// 标题和正文来自外部文章与模型译文，一律转义或经 MdLite 渲染。
const { render, esc } = window.MdLite, P = window.PushPlan;
const DIFF = ['', '入门', '初级', '中级', '高级', '专家'];
const STAGE = { ready: ['可发布', 'ok'], review: ['待复核', 'hot'], checking: ['自动检查中', ''], translating: ['翻译中', ''], queued: ['待翻译', ''], blocked: ['检查未通过', 'bad'] };
const CHECK_MS = 10 * 60 * 1000;
const st = { home: null, list: null, items: [], topic: 0, item: null, mode: 'zh', seq: 0, checked: 0, watch: null, timer: 0 };
const $ = (id) => document.getElementById(id);
const json = async (url, opt) => (await api(url, opt)).json();
const link = (u, text) => (/^https:\/\//i.test(u || '') ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text);
const tag = (text, cls = '') => `<span class="dly-tag ${cls}">${esc(text)}</span>`;
const canRead = () => Boolean(window.currentUser) && !$('tabLearningBtn')?.classList.contains('hidden');

/** 服务端给的是北京时间的日期，不经过时区换算。 */
function dayName(day, today) {
  const [y, m, d] = String(day).split('-').map(Number), gap = Math.round((Date.parse(today) - Date.parse(day)) / 864e5);
  return gap === 0 ? '今天' : gap === 1 ? '昨天' : `${String(today).startsWith(`${y}-`) ? '' : `${y}年`}${m}月${d}日`;
}
const meta = (x) => [x.source, x.book && `第 ${Number(x.book.no)} / ${Number(x.book.total)} 节`, `约 ${Number(x.minutes) || 1} 分钟`, DIFF[x.difficulty]].filter(Boolean).join(' · ');
const lvl = (n) => (DIFF[n] ? `<span class="dly-lv"><span class="dots" aria-hidden="true">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>${DIFF[n]}</span>` : '');
const row = (x, today) => `<button type="button" class="dly-row" data-dly="${x.id}"><strong>${esc(x.title)}</strong><span>${esc([dayName(x.day, today), x.topic, meta(x)].join(' · '))}</span>${x.read ? tag('已读', 'ok') : ''}</button>`;

// ── 学习中心首页 ──────────────────────────────────
function drawHome() {
  const el = $('dailyArticles'), d = st.home;
  if (!el) return;
  el.hidden = !d?.configured || (!d.items.length && !d.today_topics?.length && !['waiting', 'rest_day'].includes(d.state));
  if (el.hidden) { el.innerHTML = ''; return; }
  const t = P.today(d), old = d.items.filter((x) => x.day !== d.today).slice(0, 3), first = t.topics.flatMap((y) => y.items).find((x) => !x.read);
  const name = (y) => `<span class="${y.items.length ? '' : 'soon'}">${esc(y.name)}<b>${y.items.length || y.coming}</b></span>`;
  const later = t.coming ? (d.state === 'waiting' ? `${esc(d.publish_at)} 发布` : `还有 ${t.coming} 篇会陆续发布`) : '';
  el.innerHTML = `<div class="lrn-section-head"><h3>每日文章</h3>${d.items.length ? '<button type="button" class="dly-link" data-dly-list>全部往期</button>' : ''}</div>
    ${t.topics.length ? `<div class="dly-sum"><p><b>今天 ${t.count + t.coming} 篇</b><span>${[t.count && `约 ${t.minutes} 分钟`, t.count && (t.left ? (t.left < t.count ? `还有 ${t.left} 篇没读` : '') : '已全部读完'), later].filter(Boolean).join('，')}</span></p><div>${t.topics.map(name).join('')}</div></div>`
      : `<div class="dly-wait"><svg class="ui-ic" aria-hidden="true"><use href="#i-clock"/></svg><b>${esc(P.quiet(d))}</b></div>`}
    ${t.count ? `<div class="dly-board">${t.topics.filter((y) => y.items.length).map((y) => `<section><h4>${esc(y.name)}<span>${y.items.length} 篇${y.coming ? `，还有 ${y.coming} 篇稍后发布` : ''}</span></h4><div class="dly-cards">${y.items.map((x) => cardHtml(x, x === first)).join('')}</div></section>`).join('')}</div>` : ''}
    ${old.length ? `<div class="dly-old">${old.map((x) => row(x, d.today)).join('')}</div>` : ''}`;
  window.TopicArt?.scan(el);
}
/** 画面、配色由主题与编号决定，和手机上同一篇一样。没读过的第一篇用大图。 */
function cardHtml(x, big) {
  const art = x.topic_id >= 1 && x.topic_id <= 6 ? x.topic_id : 0;
  return `<button type="button" class="dly-card ${big ? 'big' : ''} ${x.read ? 'done' : ''}" data-dly="${x.id}" style="${window.TopicArt.ink(art, x.id)}"><span class="art"><canvas data-art="${art}" data-seed="${x.id}" aria-hidden="true"></canvas></span><span class="txt"><strong>${esc(x.title)}</strong>${big && x.reason ? `<span class="why">${esc(x.reason)}</span>` : ''}<small>${lvl(x.difficulty)}${esc([x.source, `约 ${Number(x.minutes) || 1} 分钟`].join(' · '))}</small><em>${x.read ? '再读一遍' : '开始阅读'}</em></span>${x.read ? tag('已读', 'ok') : ''}</button>`;
}
async function loadHome() {
  try { st.home = await json('/daily-articles'); } catch { if (!st.home) st.home = { configured: false, items: [] }; }
  drawHome();
}

// ── 往期与正文 ───────────────────────────────────
const panel = () => $('dailyArticlePanel');
const show = (html) => { panel().innerHTML = `<div class="lrn-back-row"><button type="button" class="secondary lrn-back" data-dly-back>返回</button></div>${html}`; };
async function openList(topic = st.topic, before = 0) {
  const seq = ++st.seq;
  st.item = null; st.watch?.disconnect();
  window.showLearningPanel?.('dailyArticlePanel');
  if (!before) { st.items = []; show('<div class="dly-none">正在加载…</div>'); }
  try {
    const q = new URLSearchParams({ ...(topic ? { topic } : {}), ...(before ? { before } : {}) });
    const d = await json(`/daily-articles${q.size ? `?${q}` : ''}`);
    if (seq !== st.seq) return;
    Object.assign(st, { list: d, topic, items: st.items.concat(d.items) });
    drawList();
  } catch (e) {
    if (seq !== st.seq) return;
    if (before) { drawList(); window.showMessage?.(e.message, 'error'); } else show(`<div class="dly-none">${esc(e.message)}</div>`);
  }
}
function drawList() {
  const d = st.list;
  show(`<h3 class="dly-h">每日文章</h3>${d.stale ? '<p class="muted">暂时连不上文章服务，显示的是最近一次的内容</p>' : ''}
    <div class="dly-topics" role="group" aria-label="主题">${[{ id: 0, name: '全部' }, ...d.topics.filter((t) => t.count)].map((t) => `<button type="button" data-dly-topic="${t.id}" aria-pressed="${t.id === st.topic}">${esc(t.name)}${t.count ? ` ${t.count}` : ''}</button>`).join('')}</div>
    ${st.items.length ? `<div class="dly-list">${st.items.map((x) => row(x, d.today)).join('')}</div>` : '<div class="dly-none">还没有发布过文章</div>'}
    ${d.more ? '<button type="button" class="secondary" data-dly-more>加载更早的</button>' : ''}`);
}
async function openArticle(id) {
  const seq = ++st.seq;
  st.watch?.disconnect();
  window.showLearningPanel?.('dailyArticlePanel');
  show('<div class="dly-none">正在加载…</div>');
  hideNotice();
  try {
    const x = await json(`/daily-articles/${id}`);
    if (seq !== st.seq) return;
    st.item = x; drawArticle();
  } catch (e) { if (seq === st.seq) show(`<div class="dly-none">${esc(e.message)}</div>`); }
}
/** 书的上一节、下一节，只列已经推送的。 */
const turn = (b) => (!b || (!b.prev && !b.next) ? '' : `<nav class="dly-turn" aria-label="翻到相邻的一节">${[['prev', '上一节'], ['next', '下一节']].map(([k, t]) => (b[k] ? `<button type="button" class="${k}" data-dly="${Number(b[k].id)}"><small>${t}</small>${esc(b[k].title)}</button>` : '')).join('')}</nav>`);
function drawArticle() {
  const x = st.item, pair = !x.original && st.mode === 'pair';
  show(`<article class="dly-art"><div>${tag(x.topic, 'hot')}</div><h2>${esc(x.title)}</h2><p class="muted">${esc([x.book?.chapter && !x.title.includes(x.book.chapter) && x.book.chapter, meta(x)].filter(Boolean).join(' · '))}</p>
    ${x.reason ? `<p class="dly-reason"><b>${x.book && x.original ? '这一节讲什么' : x.original && !x.reposted ? '这一课讲什么' : '为什么推荐'}</b>${esc(x.reason)}${x.original && (x.book || !x.reposted) ? '' : '<small>AI 生成</small>'}</p>` : ''}
    ${x.original ? '' : `<div class="dly-topics" role="group" aria-label="显示方式">${[['zh', '译文'], ['pair', '对照原文']].map(([k, t]) => `<button type="button" data-dly-mode="${k}" aria-pressed="${st.mode === k}">${t}</button>`).join('')}</div>`}
    <div class="dly-body ${pair ? 'pair' : ''}">${x.sections.filter((s, i) => !(x.original && !i && s.zh.trim() === `# ${x.title}`)).map((s) => { const same = String(s.en).trim() === String(s.zh).trim(); return `<div class="dly-sec ${same ? 'same' : ''}"><div class="md">${render(s.zh)}</div>${pair && !same ? `<div class="md en" lang="en">${render(s.en)}</div>` : ''}</div>`; }).join('')}</div>
    ${x.term_notes?.length ? `<section class="dly-notes"><h4>术语注释<small>编辑加注，非原文</small></h4><dl>${x.term_notes.map((t) => `<div><dt>${esc(t.zh)}<span lang="en">${esc(t.en)}</span></dt><dd>${esc(t.note)}</dd></div>`).join('')}</dl></section>` : ''}
    <p class="dly-credit">${x.original && !x.reposted ? '团队整理的课程，参考资料和许可见文中说明。' : `原文 ${link(x.url, `<span${x.reposted ? "" : ' lang="en"'}>${esc(x.source_title)}</span>`)}${x.author ? `，作者 ${esc(x.author)}` : ''}，来自 ${esc(x.source)}。${x.reposted ? (x.book ? '本文为书中原文，未作改动。' : '本文为中文原文，未作改动。') : x.reviewed === false ? '本文为机器翻译，已通过自动检查，还没有人工复核，有疑问请对照原文。' : '本文为机器翻译并经人工复核，有改动。'}${x.license ? `许可：${link(x.license_url, esc(x.license))}。` : ''}`}</p>
    <p class="muted" id="dlyRead" role="status">${x.read ? '已读完' : ''}</p>${turn(x.book)}</article>`);
  st.watch?.disconnect();
  st.watch = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { st.watch.disconnect(); markRead(x); } });
  st.watch.observe(panel().querySelector('.dly-credit'));
}
async function markRead(x) {
  if (x.read) return;
  x.read = true;
  try { await api(`/daily-articles/${x.id}/read`, { method: 'POST' }); } catch { x.read = false; return; } // 下次读到末尾会再试
  if (st.item === x && $('dlyRead')) $('dlyRead').textContent = '已读完';
  for (const i of [...(st.home?.items || []), ...st.items]) if (i.id === x.id) i.read = true;
  drawHome(); check(true);
}

// ── 网页提示：角标常驻，右下角提示每天只出现一次 ──────────
const noticeKey = () => `dly-notice:${window.currentUser?.id}`;
const seen = (day) => { try { return localStorage.getItem(noticeKey()) === day; } catch { return false; } };
const setSeen = (day) => { try { localStorage.setItem(noticeKey(), day); } catch { /* 无存储时本页内不再提示 */ } st.noticed = day; };
function hideNotice() { $('dailyNotice')?.remove(); }
function notify(d) {
  const x = d.items.find((i) => !i.read), t = P.today(d);
  if (!x || seen(d.today) || st.noticed === d.today) return;
  setSeen(d.today);
  if ($('tab-learning') && !$('tab-learning').classList.contains('hidden')) return; // 已经在看学习中心
  hideNotice();
  const el = Object.assign(document.createElement('div'), { id: 'dailyNotice', className: 'dly-notice' });
  el.setAttribute('role', 'status');
  el.innerHTML = `<small>今天 ${t.count} 篇 · ${t.topics.filter((y) => y.items.length).map((y) => `${esc(y.name)} ${y.items.length}`).join('，')}</small><strong>${esc(x.title)}</strong><div><button type="button" class="secondary" data-dly-close>稍后再看</button><button type="button" data-dly-go="${x.id}">阅读</button></div>`;
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    hideNotice();
    if (b.dataset.dlyGo) { await window.showTab?.('learning'); openArticle(Number(b.dataset.dlyGo)); }
  });
  document.body.append(el);
}
// ── 管理员：运行异常。同一件严重异常只弹一次，恢复后再出现会重新弹 ──────────
const isAdmin = () => window.currentUser?.role === 'admin';
const alertKey = () => `dly-alerts:${window.currentUser?.id}`;
const known = () => { try { const v = JSON.parse(localStorage.getItem(alertKey())); return Array.isArray(v) ? v : []; } catch { return st.known || []; } };
const setKnown = (v) => { st.known = v; try { localStorage.setItem(alertKey(), JSON.stringify(v)); } catch { /* 无存储时只在本页内记住 */ } };
async function checkHealth() {
  if (!isAdmin()) return;
  let d;
  try { d = await json('/daily-articles/health'); } catch { return; }
  const bad = d.alerts.filter((x) => x.level === 'error'), old = known(), fresh = bad.filter((x) => !old.includes(x.code));
  const lack = (x) => /^gap_/.test(x.code);
  setKnown(bad.map((x) => x.code));
  if (!bad.length) $('opsNotice')?.remove();
  if (!fresh.length || window.OmniQALearningHub?.isOpen('steer')) return;
  $('opsNotice')?.remove();
  const el = Object.assign(document.createElement('div'), { id: 'opsNotice', className: 'dly-notice ops' });
  el.setAttribute('role', 'alert');
  el.innerHTML = `<small>${lack(fresh[0]) ? '推送提醒' : 'QA Learn 运行异常'}</small><strong>${esc(fresh[0].title)}${fresh.length > 1 ? `，另有 ${fresh.length - 1} 项` : ''}</strong><div><button type="button" class="secondary" data-ops-close>知道了</button><button type="button" data-ops-go>查看</button></div>`;
  el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; el.remove(); if ('opsGo' in b.dataset) window.showTab?.('learning-steer'); });
  document.body.append(el);
}
const alertsHtml = (d) => {
  const n = d?.alerts?.length; if (!n) return '';
  // 有需要马上处理的才用醒目样式并展开；只是留意的收成一行
  const err = d.alerts.filter((x) => x.level === 'error'), bad = err.length, gap = bad && err.every((x) => /^gap_/.test(x.code));
  return `<details class="dly-alerts ${bad ? 'bad' : ''}" ${bad ? 'open' : ''}><summary>${gap ? '有板块快到推送时间，还没有文章' : bad ? '运行异常，需要处理' : `有 ${n} 项运行情况可以留意`}</summary><ul>${d.alerts.map((x) => `<li>${tag(...(x.level === 'error' ? ['需要处理', 'bad'] : ['留意', 'hot']))}<div><b>${esc(x.title)}</b><span>${esc(x.detail)}</span>${x.since ? `<small>从 ${esc(time(x.since))} 开始</small>` : ''}</div></li>`).join('')}</ul></details>`;
};

/** 失败时不打扰用户，下次再查。 */
export async function check(force) {
  if (!canRead() || (!force && Date.now() - st.checked < CHECK_MS)) return;
  st.checked = Date.now();
  checkHealth();
  const n = st.asked = (st.asked || 0) + 1;
  let d;
  try { d = await json('/daily-articles/today'); } catch { return; }
  if (n < (st.shown || 0)) return; // 先问的后到，不覆盖更新的数字
  st.shown = n;
  window.OmniQALearningHub?.count('unread', d.unread);
  if (d.unread) notify(d); else hideNotice();
}
export function start() {
  check(true);
  if (st.timer) return;
  st.timer = setInterval(() => { if (!document.hidden) check(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}

// ── 管理员：备稿与来源情况 ─────────────────────────────
const time = (v) => { const d = new Date(v); return Number.isNaN(d.getTime()) || !v ? '还没有同步过' : d.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }); };
export async function plan(el, top) {
  // 两块互不影响：备稿情况取不到时，异常照样显示
  const [d, h] = await Promise.all(['plan', 'health'].map((x) => json(`/daily-articles/${x}`).catch(() => null)));
  top.innerHTML = alertsHtml(h); el.innerHTML = d?.configured ? planHtml(d) : '';
}
function planHtml(d) {
  const n = (k) => d.items.filter((x) => x.stage === k).length, ready = n('ready'), warn = d.enabled && (d.missing ?? d.per_day - ready) > 0;
  const parts = Object.entries(STAGE).filter(([k]) => n(k)).map(([k, [t]]) => `${n(k)} 篇${t}`);
  const ev = d.evaluation || {}, broken = d.sources.filter((s) => s.error || s.gap_at);
  return `<details class="dly-plan ${warn ? 'warn' : ''}"><summary><b>来源与备稿</b><span>${d.enabled ? (parts.join('，') || '没有备稿') : '还没有开启每日发布'}${warn ? `。${d.next_day ? P.name(d.next_day) : '下一次'}的可发布文章不够，请先复核` : ''}${ev.paused ? '。AI 评估已暂停，需要处理' : ''}${broken.length ? `。${broken.length} 个来源同步异常` : ''}</span></summary>
    ${d.items.length ? `<ol>${d.items.map((x) => `<li>${tag(...(STAGE[x.stage] || [x.stage]))}<span>${esc(x.title)}</span><small>${esc(x.topic)} · ${esc(x.source)}</small></li>`).join('')}</ol>` : ''}
    <table><thead><tr><th>来源</th><th>全部文章</th><th>还没拉取</th><th>最近同步</th></tr></thead><tbody>${d.sources.map((s) => `<tr><td>${esc(s.name)}</td><td>${s.total ?? '—'}</td><td>${s.remaining ?? '—'}</td><td>${s.error ? `失败：${esc(s.error)}` : esc(time(s.synced_at))}${s.gap_at ? '，中间可能有遗漏' : ''}</td></tr>`).join('')}</tbody></table>
    <p class="muted">今天 AI 评估 ${ev.used ?? 0} / ${ev.daily_calls ?? 0} 次${ev.enabled ? '' : '（未开启）'}</p></details>`;
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('#tab-learning [data-dly], #tab-learning [data-dly-list], #tab-learning [data-dly-back], #tab-learning [data-dly-topic], #tab-learning [data-dly-more], #tab-learning [data-dly-mode]');
  if (!b) return;
  const d = b.dataset;
  if (d.dly) { st.from = b.closest('#dailyArticles') ? 'home' : 'list'; openArticle(Number(d.dly)); }
  else if ('dlyList' in d) openList(0);
  else if (d.dlyTopic) openList(Number(d.dlyTopic));
  else if ('dlyMore' in d) { b.disabled = true; openList(st.topic, st.items.at(-1).id); }
  else if (d.dlyMode) { st.mode = d.dlyMode; const y = scrollY; drawArticle(); scrollTo(0, y); }
  else if (st.item && st.from === 'list') openList(st.topic);
  else { st.seq++; st.item = null; st.watch?.disconnect(); window.backToLearningHome?.(); }
});

window.OmniQADailyArticles = { loadHome, openArticle, check, start, plan };
