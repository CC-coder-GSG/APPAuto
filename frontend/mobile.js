/**
 * OmniQA 学习 App 页面（/mobile，安卓外壳与手机浏览器共用）。
 *
 * - 地址栏 #/… 即页面，安卓返回键按浏览历史逐级返回。
 * - 所有数据先转义再拼 HTML；正文一律走 MdLite。
 * - 复核入口只对管理员显示，真正的权限判断在服务端。
 */
(function () {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const app = $("#app"), tabbar = $("#tabbar"), sheet = $("#sheet"), toastEl = $("#toast");
  const esc = MdLite.esc;
  const ic = (n, c = "") => `<svg class="ic ${c}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const store = {
    get(k, d = null) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存储已满或被禁用 */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* 同上 */ } },
  };
  const S = { token: null, user: null, quizzes: null, contents: null, review: null, daily: null, reviewTab: "pending", readMode: "zh", dailyTopic: 0, learnTab: "all", learnQ: "", examTab: "todo", mode: "pair" };
  try { S.token = localStorage.getItem("mobile_token"); } catch { /* 无存储时每次登录 */ }
  const isAdmin = () => S.user?.role === "admin";
  const TYPE = { single_choice: "单选题", multiple_choice: "多选题", fill_blank: "填空题", short_answer: "简答题" };

  /* ── 基础 ───────────────────────────────────────────── */
  let toastTimer;
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove("on"), 2600); }

  async function api(url, opt = {}) {
    let r;
    const token = S.token;
    try { r = await fetch(url, { ...opt, headers: { ...opt.headers, Authorization: "Bearer " + token } }); }
    catch { throw new Error("网络连接失败，请检查网络后重试"); }
    if (r.status === 401) { if (token === S.token) signOut("登录已过期，请重新登录"); throw Object.assign(new Error("登录已过期"), { auth: true }); }
    if (!r.ok) throw Object.assign(new Error(await failText(r)), { status: r.status });
    return r;
  }
  async function failText(r) {
    try {
      const d = (await r.json()).detail;
      if (typeof d === "string") return d;
      if (Array.isArray(d) && d[0]?.msg) return String(d[0].msg).replace(/^Value error, /, "");
    } catch { /* 非 JSON 响应 */ }
    return `操作失败（${r.status}）`;
  }
  const getJson = async (u) => (await api(u)).json();
  const post = (u, body) => api(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  // 服务端时间为 UTC，部分字段不带时区标记
  function when(v, full) {
    if (!v) return "";
    const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(v) ? v : v + "Z");
    if (isNaN(d)) return "";
    const day = 864e5, start = new Date().setHours(0, 0, 0, 0), t = d.getTime();
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    if (!full && t >= start && t < start + day) return "今天 " + hm;
    if (!full && t >= start - day && t < start) return "昨天 " + hm;
    const md = `${d.getMonth() + 1}月${d.getDate()}日`;
    return (d.getFullYear() === new Date().getFullYear() ? "" : d.getFullYear() + "年") + md + (full ? " " + hm : "");
  }
  const num = (n) => String(Math.round(Number(n || 0) * 100) / 100);
  const ansText = (v) => (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) ? "未作答" : Array.isArray(v) ? v.join("；") : String(v));

  function ask({ title, text = "", html = "", ok = "确定", cancel = "取消", danger = false }) {
    return new Promise((done) => {
      const before = document.activeElement;
      sheet.innerHTML = `<div class="box" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ""}${html}<div class="bs"><button class="btn quiet" data-r="0">${esc(cancel)}</button>${ok ? `<button class="btn ${danger ? "bad" : ""}" data-r="1">${esc(ok)}</button>` : ""}</div></div>`;
      sheet.hidden = false;
      $(".bs button:last-child", sheet).focus({ preventScroll: true });
      const close = (v) => { sheet.hidden = true; sheet.innerHTML = ""; sheet.onclick = null; closeSheet = null; before?.focus?.({ preventScroll: true }); done(v); };
      closeSheet = () => close(false);
      sheet.onclick = (e) => {
        if (e.target === sheet) return close(false);
        const b = e.target.closest("[data-r]"), j = e.target.closest("[data-pick]");
        if (b) close(b.dataset.r === "1"); else if (j) close(j.dataset.pick);
      };
    });
  }
  let closeSheet = null;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet?.(); });

  /* ── 路由 ───────────────────────────────────────────── */
  const routes = [
    [/^\/home$/, home, "home"], [/^\/learn$/, learn, "learn"], [/^\/exam$/, exam, "exam"], [/^\/review$/, review, "review"], [/^\/me$/, me, "me"],
    [/^\/health$/, health], [/^\/daily$/, daily], [/^\/daily\/(\d+)$/, dailyItem],
    [/^\/learn\/(\d+)$/, article], [/^\/file\/(\d+)$/, file], [/^\/quiz\/(\d+)$/, take], [/^\/result\/(\d+)$/, result], [/^\/stats\/(\d+)$/, stats],
    [/^\/review\/(\d+)$/, reviewItem], [/^\/review\/(\d+)\/(allow|reject)$/, decide], [/^\/review\/(\d+)\/(edit|note)\/(\d+)$/, editPart],
  ];
  const scrolls = {};
  let seq = 0, current = "", depth = 0, cleanup = null, replacing = false;
  const path = () => location.hash.slice(1) || "/home";
  function go(p, replace) { if (replace) { replacing = true; location.replace("#" + p); } else location.hash = p; }
  function back(parent) { if (depth > 0) history.back(); else go(parent, true); }

  function route() {
    closeSheet?.();
    cleanup?.(); cleanup = null;
    if (!S.token || !S.user) return login();
    const p = path(), hit = routes.map(([re, fn, tab]) => { const m = re.exec(p); return m && { fn, tab, args: m.slice(1) }; }).find(Boolean);
    if (!hit || (/^\/(review|health)/.test(p) && !isAdmin())) return go("/home", true);
    current = p;
    const id = ++seq;
    app.className = hit.tab ? "" : "no-tabs";
    drawTabs(hit.tab);
    const live = () => id === seq;
    app.innerHTML = "";
    Promise.resolve(hit.fn({ live, args: hit.args, draw: (html) => { if (!live()) return false; const y = scrollY; app.innerHTML = html; const first = app.dataset.k !== p; if (!html.includes('class="skel"')) app.dataset.k = p; scrollTo(0, first ? scrolls[p] || 0 : y); return true; } }))
      .catch((e) => { if (live() && !e.auth) app.innerHTML = `${hit.tab ? "" : navbar("", parentOf(p))}<div class="empty" style="margin-top:24px"><strong>没有加载成功</strong><p>${esc(e.message)}</p><button class="btn quiet" data-act="reload">重新加载</button></div>`; });
  }
  const parentOf = (p) => (/^\/daily\/\d/.test(p) ? "/daily" : p.startsWith("/daily") || p.startsWith("/learn") || p.startsWith("/file") ? "/learn" : p.startsWith("/review") ? "/review" : p === "/health" ? "/home" : "/exam");
  addEventListener("scroll", () => { if (current && app.dataset.k === current) scrolls[current] = scrollY; $(".nav")?.classList.toggle("line", scrollY > 4); }, { passive: true });
  addEventListener("hashchange", () => { app.dataset.k = ""; route(); });
  addEventListener("popstate", (e) => {
    // history.state 记录在应用内走了多少步，决定“返回”是后退还是去上级页面
    if (e.state && typeof e.state.d === "number") depth = e.state.d;
    else { if (!replacing) depth++; history.replaceState({ d: depth }, ""); if (!replacing) scrolls[path()] = 0; }
    replacing = false;
  });
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";

  function drawTabs(active) {
    tabbar.hidden = !active;
    if (!active) return;
    const tabs = [["home", "首页", "home"], ["learn", "学习", "book"], ["exam", "考试", "exam"], ...(isAdmin() ? [["review", "复核", "review"]] : []), ["me", "我的", "me"]];
    const n = { learn: unreadToday().length, exam: todoQuizzes().length, review: S.review?.pending_count || 0 };
    tabbar.innerHTML = tabs.map(([k, t, i]) => `<a href="#/${k}" ${k === active ? 'aria-current="page"' : ""}>${ic(i)}${t}${n[k] ? `<b aria-label="${n[k]} 项待处理">${n[k] > 99 ? "99+" : n[k]}</b>` : ""}</a>`).join("");
  }
  const activeTab = () => routes.find(([re]) => re.test(path()))?.[2];
  const navbar = (title, parent, right = "") => `<div class="nav"><button data-act="back" data-to="${parent}" aria-label="返回">${ic("back")}</button><span class="t">${esc(title)}</span>${right}</div>`;
  const skeleton = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
  const empty = (t, d = "") => `<div class="empty"><strong>${esc(t)}</strong>${d ? `<p>${esc(d)}</p>` : ""}</div>`;

  /* ── 数据 ───────────────────────────────────────────── */
  async function loadAll() {
    const [q, c, r, d] = await Promise.all([
      getJson("/learning/quizzes"), getJson("/learning/contents"),
      // 复核服务不可用时不影响学习和考试
      isAdmin() ? getJson("/content-review/items?status=pending").catch((e) => { if (e.auth) throw e; return { configured: true, pending_count: 0, items: [], error: e.message }; }) : null,
      getJson("/daily-articles").catch((e) => { if (e.auth) throw e; return { configured: false, items: [] }; }),
    ]);
    S.daily = d; S.quizzes = q; S.contents = c.filter((x) => x.published); S.review = r;
  }
  const todoQuizzes = () => (S.quizzes || []).filter((q) => q.status === "open" && !q.is_creator && !q.my_submission);
  const seenKey = () => `seen:${S.user.id}`;
  const newResults = () => { const seen = store.get(seenKey(), []); return (S.quizzes || []).filter((q) => q.my_submission && q.results_released && !seen.includes(q.id)); };
  /** 先用缓存画一遍，再拉最新数据重画。 */
  async function fresh(ctx, view) {
    ctx.draw(S.quizzes ? view() : skeleton);
    const cached = !!S.quizzes;
    try { await loadAll(); } catch (e) { if (e.auth || !cached) throw e; if (ctx.live()) toast(e.message); return; }
    if (ctx.live()) { ctx.draw(view()); drawTabs(activeTab()); }
  }

  /* ── 登录 ───────────────────────────────────────────── */
  function login(msg = "") {
    seq++; current = ""; app.className = "no-tabs"; tabbar.hidden = true; app.dataset.k = "";
    app.innerHTML = `<form class="login" id="loginForm"><svg class="brand" viewBox="0 0 563 398" aria-hidden="true"><use href="#i-brand"/></svg>
      <h1>登录</h1><p>使用测试管理平台的账号</p>
      <label class="field">用户名<input id="u" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
      <label class="field">密码<input id="p" type="password" autocomplete="current-password" required></label>
      <p class="err" role="alert">${esc(msg)}</p><button class="btn wide">登录</button>
      ${window.AndroidApp ? '<button type="button" class="btn text wide" data-act="server">更换服务器地址</button>' : ""}</form>`;
    $("#loginForm").onsubmit = async (e) => {
      e.preventDefault();
      const err = $(".err"), btn = $("button.btn", e.target);
      err.textContent = ""; btn.disabled = true; btn.textContent = "正在登录";
      try {
        const r = await fetch("/auth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Client-Type": "mobile" }, body: new URLSearchParams({ username: $("#u").value.trim(), password: $("#p").value }) }).catch(() => { throw new Error("网络连接失败，请检查网络后重试"); });
        if (!r.ok) throw new Error(r.status < 500 ? await failText(r) : "服务器暂时不可用，请稍后重试");
        S.token = (await r.json()).access_token;
        try { localStorage.setItem("mobile_token", S.token); } catch { /* 本次会话仍可用 */ }
        await boot();
      } catch (x) { if (err.isConnected) { err.textContent = x.message; btn.disabled = false; btn.textContent = "登录"; } }
    };
  }
  function signOut(msg) {
    S.token = S.user = S.quizzes = S.contents = S.review = S.daily = S.health = null;
    try { localStorage.removeItem("mobile_token"); } catch { /* 无存储 */ }
    cleanup?.(); cleanup = null; closeSheet?.();
    login(msg);
  }
  async function boot() {
    if (!S.token) return login();
    app.className = "no-tabs"; app.innerHTML = `<div style="padding-top:80px">${skeleton}</div>`;
    try { S.user = await getJson("/auth/me"); } catch (e) {
      if (!e.auth) app.innerHTML = `<div class="empty" style="margin-top:80px"><strong>连接不上服务器</strong><p>${esc(e.message)}</p><button class="btn quiet" data-act="boot">重试</button></div>`;
      return;
    }
    if (history.state?.d === undefined) history.replaceState({ d: 0 }, ""); else depth = history.state.d;
    route();
  }

  /* ── 首页 ───────────────────────────────────────────── */
  /** 运行异常单独加载：QA Learn 连不上时要等几秒，不能拖住首页。 */
  async function loadHealth() { try { S.health = await getJson("/daily-articles/health"); } catch (e) { if (e.auth) throw e; } return S.health; }
  function health(ctx) {
    const view = (d) => navbar("运行异常", "/home") + (!d ? skeleton : d.alerts.length ? `<div class="list">${d.alerts.map((x) => `<div class="row"><span class="lead ${x.level === "error" ? "bad" : ""}">${ic("flag")}</span><span class="m"><span class="h">${esc(x.title)}</span><span class="s">${esc(x.detail)}</span>${x.since ? `<span class="s">从 ${esc(new Date(x.since).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" }))} 开始</span>` : ""}</span></div>`).join("")}</div>` : empty("一切正常", "采集、评估、翻译和备份都在运行"));
    ctx.draw(view(S.health));
    return loadHealth().then((d) => { if (!d) throw new Error("暂时查不到运行情况，请稍后重试"); ctx.draw(view(d)); });
  }
  function home(ctx) {
    const view = () => {
      const d = new Date(), todo = todoQuizzes(), results = newResults(), n = S.review?.pending_count || 0, bad = isAdmin() ? S.health?.alerts || [] : [], urgent = bad.some((x) => x.level === "error");
      const rows = [
        ...(bad.length ? [`<a class="row" href="#/health"><span class="lead ${urgent ? "bad" : ""}">${ic("flag")}</span><span class="m"><span class="h">${esc(bad[0].title)}</span><span class="s">${bad.length > 1 ? `共 ${bad.length} 项运行异常` : "运行异常"}</span></span><span class="go ${urgent ? "" : "quiet"}">查看</span></a>`] : []),
        ...todo.map((q) => `<a class="row" href="#/quiz/${q.id}"><span class="lead">${ic("exam")}</span><span class="m"><span class="h">${esc(q.title)}</span><span class="s">${q.question_count} 题，满分 ${num(q.total_points)}${draftOf(q.id) ? "，已答一部分" : ""}</span></span><span class="go">${draftOf(q.id) ? "继续" : "答题"}</span></a>`),
        ...(n ? [`<a class="row" href="#/review"><span class="lead">${ic("review")}</span><span class="m"><span class="h">${n} 篇译文等你复核</span><span class="s">通过后才能发布给团队</span></span><span class="go">去复核</span></a>`] : []),
        ...results.map((q) => `<a class="row" href="#/result/${q.id}"><span class="lead ok">${ic("check")}</span><span class="m"><span class="h">${esc(q.title)}</span><span class="s">成绩已发布</span></span><span class="go quiet">看成绩</span></a>`),
      ];
      const total = todo.length + (n ? 1 : 0) + results.length + (urgent ? 1 : 0);
      return `<header class="top"><div class="eyebrow">${d.getMonth() + 1}月${d.getDate()}日 星期${"日一二三四五六"[d.getDay()]}</div><h1>${esc(S.user.display_name || S.user.username)}，${total ? `有 ${total} 件事待办` : "今天没有待办"}</h1></header>
        ${rows.length ? `<div class="list">${rows.join("")}</div>` : ""}${dailyToday()}
        <div class="sec"><h2>最近更新</h2>${S.contents.length > 5 ? '<a href="#/learn">全部内容</a>' : ""}</div>
        ${S.contents.length ? `<div class="list">${S.contents.slice(0, 5).map(contentRow).join("")}</div>` : empty("还没有学习内容", "有人在网页端发布课程或资料后，会显示在这里")}`;
    };
    if (isAdmin()) loadHealth().then(() => { if (ctx.live() && S.quizzes) ctx.draw(view()); }).catch(() => {});
    return fresh(ctx, view);
  }

  /* ── 每日文章 ───────────────────────────────────────── */
  const todayItems = () => (S.daily?.items || []).filter((x) => x.day === S.daily.today);
  const unreadToday = () => todayItems().filter((x) => !x.read);
  const DIFF = ["", "入门", "初级", "中级", "高级", "专家"];
  /** 服务端给的是北京时间的日期，不经过时区换算。 */
  function dayName(day, today) {
    const [y, m, d] = String(day).split("-").map(Number), gap = Math.round((Date.parse(today) - Date.parse(day)) / 864e5);
    return gap === 0 ? "今天" : gap === 1 ? "昨天" : `${today && String(today).startsWith(y + "-") ? "" : y + "年"}${m}月${d}日`;
  }
  const dailyMeta = (x) => [x.source, `约 ${Number(x.minutes) || 1} 分钟`, DIFF[x.difficulty]].filter(Boolean).join(" · ");
  function dailyToday() {
    const d = S.daily;
    if (!d?.configured) return "";
    const xs = todayItems(), more = d.items.length ? '<a href="#/daily">往期文章</a>' : "";
    if (xs.length) return `<div class="sec"><h2>今日文章</h2>${more}</div>${xs.map((x) => `<a class="today ${x.read ? "done" : ""}" href="#/daily/${x.id}"><span class="tags"><span class="tag hot">${esc(x.topic)}</span>${x.read ? '<span class="tag ok">已读</span>' : ""}</span><strong>${esc(x.title)}</strong><span class="s">${esc(dailyMeta(x))}</span></a>`).join("")}`;
    const note = d.state === "waiting" ? `今日文章 ${esc(d.publish_at)} 发布` : d.state === "rest_day" ? "今天休息，可以看看往期文章" : "";
    return note || more ? `<div class="sec"><h2>今日文章</h2>${more}</div>${note ? `<p class="hint">${note}</p>` : ""}` : "";
  }
  const dailyRow = (x, today) => `<a class="row" href="#/daily/${x.id}"><span class="m"><span class="h">${esc(x.title)}</span><span class="s">${esc([dayName(x.day, today), x.topic, dailyMeta(x)].join(" · "))}</span></span>${x.read ? '<span class="tag ok">已读</span>' : ""}${ic("next")}</a>`;
  async function daily(ctx) {
    ctx.draw(navbar("每日文章", "/learn") + skeleton);
    let items = [], d = null, busy = false;
    const url = (before) => "/daily-articles" + (S.dailyTopic || before ? "?" : "") + [S.dailyTopic ? `topic=${S.dailyTopic}` : "", before ? `before=${before}` : ""].filter(Boolean).join("&");
    const paint = () => ctx.draw(`${navbar("每日文章", "/learn")}${d.stale ? '<p class="hint">暂时连不上文章服务，显示的是最近一次的内容</p>' : ""}
      <div class="chips topics"><button data-act="topic" data-id="0" aria-pressed="${!S.dailyTopic}">全部</button>${d.topics.filter((t) => t.count).map((t) => `<button data-act="topic" data-id="${t.id}" aria-pressed="${S.dailyTopic === t.id}">${esc(t.name)} ${t.count}</button>`).join("")}</div>
      ${items.length ? `<div class="list">${items.map((x) => dailyRow(x, d.today)).join("")}</div>` : empty(d.configured ? "还没有发布过文章" : "每日文章还没有配置", d.configured ? "文章复核通过后，工作日早上会发布在这里" : "")}${d.more ? '<button class="btn quiet wide" data-act="more" style="margin-top:16px">加载更早的</button>' : ""}`);
    const load = async (before) => { const got = await getJson(url(before)); if (!ctx.live()) return; d = got; items = before ? items.concat(got.items) : got.items; paint(); };
    acts = {
      topic: (b) => { S.dailyTopic = Number(b.dataset.id); load().catch((e) => !e.auth && toast(e.message)); },
      more: (b) => { if (busy) return; busy = b.disabled = true; load(items.at(-1).id).catch((e) => { if (!e.auth) toast(e.message); b.disabled = false; }).finally(() => { busy = false; }); },
    };
    cleanup = () => { acts = {}; };
    await load();
  }
  const link = (u, text) => (/^https:\/\//i.test(u || "") ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text);
  async function dailyItem(ctx) {
    const id = Number(ctx.args[0]);
    ctx.draw(navbar("", "/daily") + skeleton);
    const x = await getJson(`/daily-articles/${id}`);
    if (!ctx.live()) return;
    let watch = null;
    const markRead = async () => {
      if (x.read) return;
      x.read = true;
      try { await post(`/daily-articles/${id}/read`, {}); } catch (e) { x.read = false; return; }
      const row = S.daily?.items.find((i) => i.id === id);
      if (row) row.read = true;
      if (ctx.live()) $("#readState").textContent = "已读完";
    };
    const paint = () => {
      ctx.draw(`${navbar("", "/daily")}<article class="art"><span class="tag hot">${esc(x.topic)}</span><h1>${esc(x.title)}</h1><p class="by">${esc(dailyMeta(x))}</p>
        ${x.reason ? `<details class="why-read"><summary>${x.original && !x.reposted ? "这一课讲什么" : "为什么推荐这篇<small>AI 生成</small>"}</summary><p>${esc(x.reason)}</p></details>` : ""}</article>
        ${x.original ? "" : segs("readMode", [["zh", "译文"], ["pair", "对照原文"]])}
        <div class="body-card read">${x.sections.filter((s, i) => !(x.original && !i && s.zh.trim() === `# ${x.title}`)).map((s) => { const same = String(s.en).trim() === String(s.zh).trim(); return `<div class="md">${MdLite.render(s.zh)}</div>${!x.original && S.readMode === "pair" && !same ? `<div class="src"><div class="md" lang="en">${MdLite.render(s.en)}</div></div>` : ""}`; }).join("")}</div>
        ${x.term_notes?.length ? `<div class="sec"><h2>术语注释</h2><span>编辑加注，非原文</span></div><div class="list">${x.term_notes.map((t) => `<div class="row term"><span class="m"><span class="h">${esc(t.zh)}<small lang="en">${esc(t.en)}</small></span>${t.note ? `<span class="s">${esc(t.note)}</span>` : ""}</span></div>`).join("")}</div>` : ""}
        <p class="credit">${x.original && !x.reposted ? "团队整理的课程，参考资料和许可见文中说明。" : `原文 ${link(x.url, `<span${x.reposted ? "" : ' lang="en"'}>${esc(x.source_title)}</span>`)}${x.author ? `，作者 ${esc(x.author)}` : ""}，来自 ${esc(x.source)}。<br>${x.reposted ? "本文为中文原文，未作改动。" : x.reviewed === false ? "本文为机器翻译，已通过自动检查，还没有人工复核，有疑问请对照原文。" : "本文为机器翻译并经人工复核，有改动。"}${x.license ? `许可：${link(x.license_url, esc(x.license))}。` : ""}`}</p>
        <p class="hint" id="readState" role="status">${x.read ? "已读完" : ""}</p>`);
      watch?.disconnect();
      watch = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { watch.disconnect(); markRead(); } });
      watch.observe($(".credit"));
    };
    acts = { seg: (b) => { S.readMode = b.dataset.v; paint(); } };
    cleanup = () => { acts = {}; watch?.disconnect(); };
    paint();
  }

  /* ── 学习 ───────────────────────────────────────────── */
  const quizzesOf = (id) => (S.quizzes || []).filter((q) => q.content_id === id);
  function contentRow(c) {
    const k = quizzesOf(c.id).length, meta = [c.creator_name, when(c.created_at), c.files?.length ? `${c.files.length} 个附件` : "", k ? "有随课答题" : ""].filter(Boolean);
    return `<a class="row" href="#/learn/${c.id}"><span class="lead mute">${ic(c.kind === "course" ? "book" : "file")}</span><span class="m"><span class="h">${esc(c.title)}</span>${c.description ? `<span class="d">${esc(c.description)}</span>` : ""}<span class="s">${esc(meta.join(" · "))}</span></span>${ic("next")}</a>`;
  }
  function learn(ctx) {
    const listHtml = () => {
      const q = S.learnQ.trim().toLowerCase();
      const xs = S.contents.filter((c) => (S.learnTab === "all" || c.kind === S.learnTab) && (!q || `${c.title} ${c.description || ""} ${c.creator_name}`.toLowerCase().includes(q)));
      return xs.length ? `<div class="list">${xs.map(contentRow).join("")}</div>` : q ? empty("没有找到相关内容", "换个关键词试试") : empty("这里还没有内容");
    };
    const count = (k) => S.contents.filter((c) => k === "all" || c.kind === k).length;
    cleanup = () => { app.oninput = null; };
    app.oninput = (e) => { if (e.target.id === "q") { S.learnQ = e.target.value; $("#results").innerHTML = listHtml(); } };
    let typed = false;
    const view = () => `<header class="top"><h1>学习</h1></header><label class="search">${ic("search")}<input id="q" type="search" placeholder="搜索标题、简介或作者" aria-label="搜索学习内容" value="${esc(S.learnQ)}"></label>
      ${S.daily?.configured ? `<div class="list" style="margin-bottom:16px"><a class="row" href="#/daily"><span class="lead">${ic("book")}</span><span class="m"><span class="h">每日文章</span><span class="s">${unreadToday().length ? "今天有新文章" : "按主题查看往期"}</span></span>${ic("next")}</a></div>` : ""}
      ${segs("learnTab", [["all", "全部", count("all")], ["course", "课程", count("course")], ["material", "资料", count("material")]])}<div id="results">${listHtml()}</div>`;
    return fresh({ ...ctx, draw: (h) => { typed = document.activeElement?.id === "q"; const ok = ctx.draw(h); if (ok && typed) { const i = $("#q"); i.focus({ preventScroll: true }); i.setSelectionRange(i.value.length, i.value.length); } return ok; } }, view);
  }
  const segs = (key, items) => `<div class="seg" role="group">${items.map(([k, t, n]) => `<button data-act="seg" data-key="${key}" data-v="${k}" aria-pressed="${S[key] === k}">${t}${n === undefined ? "" : `<i>${n}</i>`}</button>`).join("")}</div>`;

  async function article(ctx) {
    const id = Number(ctx.args[0]);
    if (!S.contents) { ctx.draw(navbar("", "/learn") + skeleton); await loadAll(); }
    const c = S.contents.find((x) => x.id === id);
    if (!c) return ctx.draw(navbar("", "/learn") + empty("内容不存在", "可能已被删除或取消发布"));
    const size = (n) => (n > 1048576 ? `${num(n / 1048576)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
    ctx.draw(`${navbar("", "/learn")}<article class="art"><span class="tag">${c.kind === "course" ? "课程" : "资料"}</span><h1>${esc(c.title)}</h1>
      <p class="by">${esc(c.creator_name)} · ${when(c.created_at)}</p>${c.description ? `<p class="lede">${esc(c.description)}</p>` : ""}
      ${c.body ? `<div class="body-card md">${MdLite.render(c.body, { breaks: true })}</div>` : ""}</article>
      ${c.files?.length || c.resource_url ? `<div class="sec"><h2>附件与链接</h2></div><div class="list">${(c.files || []).map((f) => `<${f.previewable ? `a href="#/file/${f.id}"` : `button data-act="download" data-id="${f.id}" data-name="${esc(f.original_name)}"`} class="row"><span class="lead mute">${ic("file")}</span><span class="m"><span class="h">${esc(f.original_name)}</span><span class="s">${size(f.file_size)}，${f.previewable ? "点按预览" : "点按下载"}</span></span>${ic("next")}</${f.previewable ? "a" : "button"}>`).join("")}${c.resource_url && /^https?:\/\//i.test(c.resource_url) ? `<a class="row" href="${esc(c.resource_url)}" target="_blank" rel="noopener noreferrer"><span class="lead mute">${ic("link")}</span><span class="m"><span class="h">外部资源</span><span class="s">${esc(c.resource_url)}</span></span>${ic("next")}</a>` : ""}</div>` : ""}
      ${quizzesOf(id).length ? `<div class="sec"><h2>随课答题</h2></div><div class="list">${quizzesOf(id).map(quizRow).join("")}</div>` : ""}`);
  }
  async function download(id, name) {
    if (window.AndroidApp) {
      // WebView 不处理网页下载，由外壳交给系统；1.1.0 以前的外壳没有这个能力
      if (!AndroidApp.downloadAttachment) return toast("请安装新版 App 后下载，或在网页端下载");
      return toast(AndroidApp.downloadAttachment(Number(id), name || "", S.token) ? "已开始下载，完成后在通知栏打开" : "下载没有开始，请在网页端下载");
    }
    toast("正在下载");
    const url = URL.createObjectURL(await (await api(`/learning/content-files/${id}/download`)).blob());
    const a = Object.assign(document.createElement("a"), { href: url, download: name || "附件" });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  async function file(ctx) {
    const id = Number(ctx.args[0]);
    if (!S.contents) { ctx.draw(navbar("", "/learn") + skeleton); await loadAll(); }
    const f = S.contents.flatMap((c) => c.files || []).find((x) => x.id === id);
    if (!f) return ctx.draw(navbar("", "/learn") + empty("附件不存在"));
    const bar = navbar(f.original_name, "/learn", `<button data-act="download" data-id="${id}" data-name="${esc(f.original_name)}" style="padding:0 12px;font-size:15px;color:var(--accent-ink)">下载</button>`);
    if (window.AndroidApp && f.preview_kind !== "markdown") return ctx.draw(`${bar}<div class="empty"><strong>${esc(f.original_name)}</strong><p>App 内不能直接显示这类文件，下载后用手机上的阅读软件打开。</p><button class="btn" data-act="download" data-id="${id}" data-name="${esc(f.original_name)}">下载</button></div>`);
    ctx.draw(bar + skeleton);
    const r = await api(`/learning/content-files/${id}/preview`);
    if (f.preview_kind === "markdown") return ctx.draw(`${bar}<div class="body-card md">${MdLite.render(await r.text())}</div>`);
    const url = URL.createObjectURL(await r.blob());
    if (!ctx.live()) return URL.revokeObjectURL(url);
    cleanup = () => URL.revokeObjectURL(url);
    ctx.draw(`${bar}<div class="viewer"><iframe src="${url}" title="${esc(f.original_name)}"></iframe></div>`);
  }

  /* ── 考试 ───────────────────────────────────────────── */
  function quizRow(q) {
    const meta = `${q.question_count} 题，满分 ${num(q.total_points)}`;
    let href = "", right = "", note = "";
    if (q.is_creator) { if (q.status === "draft") note = "草稿，请在网页端编辑和开始"; else { href = `#/stats/${q.id}`; right = '<span class="go quiet">看统计</span>'; note = q.status === "open" ? "答题中" : q.results_released ? "成绩已发布" : "已结束，等待批阅或发布"; } }
    else if (q.my_submission) { href = `#/result/${q.id}`; if (q.results_released) { right = `<span class="val">${num(q.my_submission.total_score)} 分</span>`; note = `${when(q.my_submission.submitted_at)} 交卷`; } else note = `${when(q.my_submission.submitted_at)} 交卷，等待成绩`; }
    else if (q.status === "open") { href = `#/quiz/${q.id}`; right = `<span class="go">${draftOf(q.id) ? "继续" : "答题"}</span>`; note = `出题人 ${q.creator_name}`; }
    else note = "已结束，未参加";
    const tag = href ? `a href="${href}"` : "div";
    return `<${tag} class="row"><span class="m"><span class="h">${esc(q.title)}</span><span class="s">${meta} · ${esc(note)}</span></span>${right || (href ? ic("next") : "")}</${href ? "a" : "div"}>`;
  }
  function exam(ctx) {
    return fresh(ctx, () => {
      const g = { todo: todoQuizzes(), done: S.quizzes.filter((q) => !q.is_creator && (q.my_submission || q.status === "closed")), mine: S.quizzes.filter((q) => q.is_creator) };
      const none = { todo: ["没有待完成的考试", "新的答题活动开始后会显示在这里"], done: ["还没有参加过考试", ""], mine: ["你还没有出过题", "出题请使用网页端的学习中心"] }[S.examTab];
      return `<header class="top"><h1>考试</h1></header>${segs("examTab", [["todo", "待完成", g.todo.length], ["done", "已结束", g.done.length], ["mine", "我出的", g.mine.length]])}${g[S.examTab].length ? `<div class="list">${g[S.examTab].map(quizRow).join("")}</div>` : empty(...none)}`;
    });
  }

  const draftKey = (id) => `draft:${S.user.id}:${id}`;
  const draftOf = (id) => store.get(draftKey(id));
  const answered = (v) => (Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && String(v).trim() !== "");
  const LETTER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

  async function take(ctx) {
    const id = Number(ctx.args[0]);
    ctx.draw(navbar("", "/exam") + skeleton);
    const quiz = await getJson(`/learning/quizzes/${id}`);
    if (!ctx.live()) return;
    if (quiz.my_submission) return go(`/result/${id}`, true);
    if (quiz.status !== "open" || quiz.is_creator || !quiz.questions.length) return ctx.draw(navbar("", "/exam") + empty(quiz.is_creator ? "出题人不能参加自己的考试" : "这场考试现在不能作答", quiz.is_creator ? "预览答题请使用网页端" : ""));
    const saved = draftOf(id) || {}, qs = quiz.questions, ans = {};
    // 题目以服务端为准，草稿里已不存在的选项丢弃
    for (const q of qs) {
      const v = saved.answers?.[q.id];
      if (q.question_type === "single_choice") ans[q.id] = q.options.includes(v) ? v : null;
      else if (q.question_type === "multiple_choice") ans[q.id] = Array.isArray(v) ? v.filter((x) => q.options.includes(x)) : [];
      else ans[q.id] = typeof v === "string" ? v : "";
    }
    let at = Math.min(Math.max(0, saved.at | 0), qs.length - 1), sending = false;
    const save = () => store.set(draftKey(id), { at, answers: ans });
    const missing = () => qs.filter((q) => !answered(ans[q.id]));
    const fillHint = (q) => ({ match_any: "写出任意一个答案即可", match_count: `至少写出 ${q.match_count} 项，用逗号或换行隔开`, exact: "需与答案完全一致" }[q.fill_grading_mode] || "");
    function paint(top) {
      const q = qs[at], v = ans[q.id], multi = q.question_type === "multiple_choice", choice = multi || q.question_type === "single_choice";
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar(quiz.title, "/exam", `<span class="n">${at + 1} / ${qs.length}</span>`)}<div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="${qs.length}" aria-valuenow="${qs.length - missing().length}" aria-label="已作答"><i style="width:${((qs.length - missing().length) / qs.length) * 100}%"></i></div>
        ${at === 0 && quiz.description ? `<p class="hint" style="margin-top:14px;white-space:pre-wrap">${esc(quiz.description)}</p>` : ""}
        <section class="q"><div class="k">${TYPE[q.question_type] || ""}，${num(q.score)} 分</div><div class="p">${esc(q.prompt)}</div>
        ${choice ? `<div role="${multi ? "group" : "radiogroup"}">${q.options.map((o, i) => { const on = multi ? v.includes(o) : v === o; return `<button class="opt ${multi ? "multi" : ""}" role="${multi ? "checkbox" : "radio"}" aria-checked="${on}" data-act="opt" data-i="${i}"><span class="c">${LETTER[i] || i + 1}</span><span class="x">${esc(o)}</span></button>`; }).join("")}</div>${multi ? '<p class="hint">可选多项，全部选对才得分</p>' : ""}`
        : `<textarea class="inp" id="a" rows="${q.question_type === "short_answer" ? 7 : 3}" placeholder="在这里作答" aria-label="答案">${esc(v)}</textarea><p class="hint">${esc(q.question_type === "short_answer" ? "由出题人批阅" : fillHint(q))}</p>`}</section>
        <div class="actions"><div><button class="btn quiet fit" data-act="prev" ${at ? "" : "disabled"}>上一题</button><button class="btn quiet fit" data-act="sheet">答题卡</button>${at < qs.length - 1 ? '<button class="btn" data-act="nextq">下一题</button>' : '<button class="btn" data-act="submit">交卷</button>'}</div></div>`);
      if (top) scrollTo(0, 0);
    }
    const jump = (i) => { at = i; save(); paint(true); };
    async function submit() {
      if (sending) return;
      const m = missing();
      if (!(await ask({ title: "确认交卷？", text: m.length ? `还有 ${m.length} 题没有作答。每人只能交卷一次，交卷后不能修改。` : "每人只能交卷一次，交卷后不能修改。", ok: "交卷", cancel: m.length ? "去补答" : "再看看" }))) { if (m.length && ctx.live()) jump(qs.indexOf(m[0])); return; }
      sending = true;
      try {
        await post(`/learning/quizzes/${id}/submissions`, { answers: qs.map((q) => ({ question_id: q.id, answer: ans[q.id] })), is_preview: false });
      } catch (e) {
        sending = false;
        // 已在别处交卷，或上次交卷成功但没收到回应
        if (e.status === 409) { const now = await getJson(`/learning/quizzes/${id}`).catch(() => null); if (now?.my_submission) { store.del(draftKey(id)); toast("答卷已经提交过"); return go(`/result/${id}`, true); } }
        if (!e.auth) toast(e.message + (e.status ? "" : "。答案已保存在本机"));
        return;
      }
      store.del(draftKey(id)); S.quizzes = null; toast("已交卷"); go(`/result/${id}`, true);
    }
    app.oninput = (e) => { if (e.target.id === "a") { ans[qs[at].id] = e.target.value; save(); } };
    acts = {
      opt: (b) => { const q = qs[at], o = q.options[b.dataset.i]; if (q.question_type === "multiple_choice") { const set = new Set(ans[q.id]); if (!set.delete(o)) set.add(o); ans[q.id] = q.options.filter((x) => set.has(x)); } else ans[q.id] = o; save(); paint(); $$(".opt")[b.dataset.i]?.focus({ preventScroll: true }); },
      prev: () => jump(at - 1), nextq: () => jump(at + 1), submit,
      sheet: async () => { const r = await ask({ title: "答题卡", text: `已答 ${qs.length - missing().length} 题，共 ${qs.length} 题`, ok: "交卷", cancel: "关闭", html: `<div class="grid">${qs.map((q, i) => `<button data-pick="${i}" class="${answered(ans[q.id]) ? "on" : ""} ${i === at ? "cur" : ""}" aria-label="第 ${i + 1} 题${answered(ans[q.id]) ? "，已答" : "，未答"}">${i + 1}</button>`).join("")}</div>` }); if (!ctx.live()) return; if (r === true) submit(); else if (r) jump(Number(r)); },
    };
    cleanup = () => { acts = {}; app.oninput = null; };
    paint();
  }

  function answerCard(a, i, r) {
    const mine = Array.isArray(a.answer) ? a.answer : [a.answer], right = r.show_answers ? a.correct_answers || [] : null, opts = a.options || [];
    const state = !r.released ? "" : a.is_correct === true ? '<span class="tag ok">答对</span>' : a.is_correct === false && a.awarded_score > 0 ? '<span class="tag hot">部分得分</span>' : a.is_correct === false ? '<span class="tag bad">答错</span>' : "";
    return `<article class="ans"><div class="hd"><span>第 ${a.position ?? i + 1} 题，${TYPE[a.question_type] || ""}</span><span>${state} ${r.released ? `${num(a.awarded_score)} / ` : ""}${num(a.max_score)} 分</span></div><div class="p">${esc(a.prompt)}</div>
      ${opts.length ? opts.map((o, k) => { const on = mine.includes(o), good = right?.includes(o), bad = on && (right ? !good : r.released && a.question_type === "single_choice" && a.is_correct === false); const mark = good ? "good" : bad ? "wrong" : ""; return `<div class="opt ${a.question_type === "multiple_choice" ? "multi" : ""} ${mark}" ${on && !mark ? 'aria-checked="true"' : ""}><span class="c">${LETTER[k] || k + 1}</span><span class="x">${esc(o)}${on ? '<span class="hint"> 你选了这项</span>' : ""}</span></div>`; }).join("") + (answered(a.answer) ? "" : '<p class="hint">未作答</p>')
      : `<dl class="kv"><dt>你的答案</dt><dd>${esc(ansText(a.answer))}</dd>${right?.length ? `<dt>参考答案</dt><dd>${esc(right.join("；"))}</dd>` : ""}</dl>`}
      ${a.reviewer_comment ? `<dl class="kv"><dt>批语</dt><dd>${esc(a.reviewer_comment)}</dd></dl>` : ""}</article>`;
  }
  async function result(ctx) {
    const id = Number(ctx.args[0]);
    ctx.draw(navbar("", "/exam") + skeleton);
    const [r, quiz] = await Promise.all([getJson(`/learning/quizzes/${id}/my-result`), getJson(`/learning/quizzes/${id}`)]);
    if (r.released) store.set(seenKey(), [...new Set([...store.get(seenKey(), []), id])].slice(-300));
    const ok = r.answers.filter((a) => a.is_correct === true).length;
    ctx.draw(`${navbar("", "/exam")}<article class="art"><h1>${esc(quiz.title)}</h1></article>${r.released
      ? `<div class="score"><div class="big">${num(r.score)}<small> / ${num(r.total_points)} 分</small></div><div class="r">${r.answers.length} 题答对 ${ok} 题</div></div><div class="prog"><i style="width:${r.total_points ? Math.min(100, (r.score / r.total_points) * 100) : 0}%"></i></div>${r.show_answers ? "" : '<p class="hint">出题人没有公开参考答案</p>'}`
      : `<div class="notice">${ic("check")}<div>答卷已于 ${when(r.submitted_at)} 提交，成绩发布后会出现在首页。</div></div>`}${r.answers.map((a, i) => answerCard(a, i, r)).join("")}`);
  }
  async function stats(ctx) {
    const id = Number(ctx.args[0]);
    ctx.draw(navbar("", "/exam") + skeleton);
    const [s, quiz] = await Promise.all([getJson(`/learning/quizzes/${id}/stats`), getJson(`/learning/quizzes/${id}`)]);
    ctx.draw(`${navbar("", "/exam")}<article class="art"><h1>${esc(quiz.title)}</h1></article><div class="score"><div class="big">${s.submitted_count}<small> / ${s.expected_count} 人已交卷</small></div><div class="r">已批阅 ${s.graded_count} 份</div></div><div class="prog"><i style="width:${s.expected_count ? Math.min(100, (s.submitted_count / s.expected_count) * 100) : 0}%"></i></div>
      <p class="hint">批阅简答题和发布成绩请使用网页端</p>${s.questions.map((q) => `<article class="ans"><div class="hd"><span>第 ${q.position} 题，${TYPE[q.question_type] || ""}</span><span>${q.correct_rate === null ? (q.answered_count ? "待批阅" : "无人作答") : `正确率 ${num(q.correct_rate)}%`}</span></div><div class="p">${esc(q.prompt)}</div>${q.options?.length ? q.options.map((o, k) => `<div class="opt ${q.question_type === "multiple_choice" ? "multi" : ""} ${q.correct_answers?.includes(o) ? "good" : ""}"><span class="c">${LETTER[k] || k + 1}</span><span class="x">${esc(o)}</span></div>`).join("") : q.correct_answers?.length ? `<dl class="kv"><dt>参考答案</dt><dd>${esc(q.correct_answers.join("；"))}</dd></dl>` : ""}
      ${q.answers.length ? `<details><summary>${q.answers.length} 人的答案</summary>${q.answers.map((a) => `<div class="who"><b>${esc(a.username)}</b><span>${esc(ansText(a.answer))}</span>${a.is_correct === null ? '<span class="tag" style="flex:none">待批</span>' : a.is_correct ? `<span class="tag ok" style="flex:none">对</span>` : `<span class="tag bad" style="flex:none">错</span>`}</div>`).join("")}</details>` : ""}</article>`).join("")}`);
  }

  /* ── 复核（管理员） ─────────────────────────────────── */
  const GATE = { review: ["待复核", "hot"], ready: ["已通过", "ok"], rejected: ["已退回", "bad"], blocked: ["检查未通过", "bad"], stale_source: ["原文已更新", ""], audit_required: ["正在自动检查", ""], superseded: ["已被修改版取代", ""] };
  const ORIGIN = { ai: "AI 生成", editor: "复核时修改" };
  const flagCount = (x) => x.flags.filter((f) => f.section).length;
  // 修改草稿存在本机，保存成功或放弃后清除。0 号为标题
  const revKey = (x) => `rev:${S.user.id}:${x.audit_id}`;
  const revOf = (x) => ({ secs: {}, notes: {}, ...store.get(revKey(x), {}) });
  const revCount = (r) => Object.keys(r.secs).length + Object.keys(r.notes).length;
  const editable = (x) => ["review", "blocked"].includes(x.gate_status) && x.audit_id;
  const gateTag = (x) => { const [t, c] = GATE[x.gate_status] || [x.gate_status, ""]; return `<span class="tag ${c}">${esc(t)}</span>`; };
  async function review(ctx) {
    const view = (d) => `<header class="top"><h1>复核</h1></header>${segs("reviewTab", [["pending", "待复核", S.review?.pending_count], ["done", "已处理"]])}${d === null ? skeleton : !d.configured ? empty("内容复核还没有配置", "需要系统管理员在服务器上设置 QA Learn 的地址和密钥") : d.items.length ? `<div class="list">${d.items.map((x) => `<a class="row" href="#/review/${x.document_id}"><span class="m"><span class="h">${esc(x.title)}</span><span class="d">${esc(x.source_title)}</span><span class="tags">${S.reviewTab === "done" ? gateTag(x) : ""}${S.reviewTab === "pending" && x.gate_status !== "review" ? gateTag(x) : ""}${flagCount(x) ? `<span class="tag hot">${ic("flag")}${flagCount(x)} 处要核对</span>` : ""}<span class="tag">译文 ${esc(x.translation_version)}</span>${S.reviewTab === "done" && x.review ? `<span class="tag">${esc(x.review.reviewer)}，${when(x.review.reviewed_at)}</span>` : ""}</span></span>${ic("next")}</a>`).join("")}</div>` : S.reviewTab === "done" ? empty("还没有处理过的内容") : empty("都复核完了", "有新的译文需要确认时会显示在这里")}`;
    ctx.draw(view(null));
    const tab = S.reviewTab, d = await getJson(`/content-review/items?status=${tab}`);
    if (!ctx.live()) return;
    S.review = { ...d, items: [] };
    ctx.draw(view(d)); drawTabs("review");
  }
  const cache = {};
  async function loadItem(id) { return (cache[id] = await getJson(`/content-review/items/${id}`)); }
  async function reviewItem(ctx) {
    const id = Number(ctx.args[0]);
    ctx.draw(navbar("", "/review") + skeleton);
    const x = await loadItem(id);
    if (!ctx.live()) return;
    const flagged = x.sections.filter((s) => s.flags.length).map((s) => s.no), loose = [...x.errors, ...x.flags].filter((f) => !f.section);
    let cursor = -1, timer = 0;
    const pending = x.gate_status === "review" && x.audit_id, can = editable(x);
    const rev = can ? revOf(x) : { secs: {}, notes: {} }, n = revCount(rev);
    const pair = (s) => {
      const same = s.source.trim() === s.target.trim(), hot = s.flags.length;
      const zh = `<div class="md">${MdLite.render(rev.secs[s.no] ?? s.target)}</div>`, en = `<div class="md" lang="en">${MdLite.render(s.source)}</div>`;
      return `<section class="pair ${hot ? "flagged" : ""}" id="s${s.no}"><div class="no">${s.no}${same ? "<span>与原文一致</span>" : ""}${rev.secs[s.no] !== undefined ? '<span class="tag ok">已修改</span>' : ""}${hot ? `<span class="tag hot">${ic("flag")}${esc(s.flags.map((f) => f.label).join("、"))}</span>` : ""}</div>
        ${same || S.mode === "zh" ? zh : S.mode === "en" ? en : `${zh}<div class="src">${en}</div>`}${hot ? `<p class="why">${s.flags.map((f) => esc(f.hint)).join("<br>")}</p>` : ""}${can && S.mode !== "en" && !(same && /^\s*(```|~~~)/.test(s.source)) ? `<a class="fix" href="#/review/${id}/edit/${s.no}">修改这一段</a>` : ""}</section>`;
    };
    const url = /^https?:\/\//i.test(x.source_url || "") ? x.source_url : "";
    const paint = () => {
      app.className = "no-tabs" + (pending || n ? " has-actions" : "");
      ctx.draw(`${navbar("", "/review", flagged.length ? `<button data-act="flag" style="display:flex;align-items:center;gap:4px;padding:0 12px;color:var(--accent-ink);font-size:15px">${ic("flag")}${flagged.length} 处标记</button>` : "")}
        <article class="art">${gateTag(x)}<h1>${esc(rev.secs[0] ?? x.title)}</h1>${can ? `<a class="fix" href="#/review/${id}/edit/0">修改标题</a>` : ""}<p class="by" lang="en">${esc(x.source_title)}</p><p class="by">${esc([x.source_author, when(x.published_at), `译文 ${x.translation_version}`].filter(Boolean).join(" · "))}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看原文</a>` : ""}</p></article>
        ${x.review ? `<div class="notice ${x.review.decision === "allow" ? "ok" : "bad"}">${ic(x.review.decision === "allow" ? "check" : "x")}<div><strong>${esc(x.review.reviewer)} ${x.review.decision === "allow" ? "已通过" : "已退回"}</strong>，${when(x.review.reviewed_at)}<br>${esc(x.review.reason)}</div></div>` : ""}
        ${x.gate_status === "stale_source" ? `<div class="notice">${ic("flag")}<div>原文已经更新，这份译文不再需要复核。</div></div>` : ""}
        ${x.errors.length ? `<div class="notice bad">${ic("x")}<div>自动检查发现错误，不能直接通过。请修改标出的段落，或在网页端处理。</div></div>` : ""}
        ${x.gate_status === "audit_required" ? `<div class="notice">${ic("review")}<div>正在自动检查，约一分钟后可以复核，页面会自动更新。</div></div>` : ""}
        ${x.revised_by ? `<p class="hint">${esc(x.revised_by)} 在上一版基础上修改</p>` : ""}
        ${x.superseded_by ? `<div class="notice">${ic("flag")}<div>这一版已被修改。</div><a class="btn quiet" href="#/review/${x.superseded_by}">看最新版</a></div>` : ""}
        ${loose.length ? `<div class="notice">${ic("flag")}<div>${loose.map((f) => `<strong>${esc(f.label)}</strong>：${esc(f.hint)}`).join("<br>")}</div></div>` : ""}
        ${(x.siblings || []).map((s) => `<div class="notice" style="background:var(--sunken);color:var(--soft)"><div>同一篇文章还有译文 ${esc(s.translation_version)}（${esc((GATE[s.gate_status] || [s.gate_status])[0])}），两份分别复核。</div><a class="btn quiet" style="background:var(--surface)" href="#/review/${s.document_id}">查看</a></div>`).join("")}
        <div style="height:6px"></div>${segs("mode", [["pair", "对照"], ["zh", "只看译文"], ["en", "只看原文"]])}<div>${x.sections.map(pair).join("")}</div>
        ${x.term_notes?.length ? `<div class="sec"><h2>术语注释</h2><span>编辑加注，非原文</span></div><div class="list">${x.term_notes.map((t, i) => { const v = { ...t, ...rev.notes[i] }, inner = `<span class="m"><span class="h">${esc(v.zh)}<small lang="en">${esc(t.en)}</small></span><span class="s">${esc(v.note) || "暂无注释"}</span>${rev.notes[i] ? '<span class="tags"><span class="tag ok">已修改</span></span>' : ORIGIN[t.origin] ? `<span class="tags"><span class="tag">${ORIGIN[t.origin]}</span></span>` : ""}</span>`; return can ? `<a class="row term" href="#/review/${id}/note/${i}">${inner}${ic("next")}</a>` : `<div class="row term">${inner}</div>`; }).join("")}</div>` : ""}
        ${n ? `<div class="actions"><div><button class="btn line" data-act="drop">放弃修改</button><button class="btn" data-act="saveRev">保存 ${n} 处修改</button></div></div>` : pending ? `<div class="actions"><div><a class="btn line" href="#/review/${id}/reject">退回</a><a class="btn" href="#/review/${id}/allow">通过</a></div></div>` : ""}`);
    };
    acts = {
      flag: () => { cursor = (cursor + 1) % flagged.length; $("#s" + flagged[cursor])?.scrollIntoView({ block: "start" }); },
      seg: (b) => { S.mode = b.dataset.v; paint(); },
      drop: async () => { if (await ask({ title: "放弃修改？", text: `${n} 处修改将被清除。`, ok: "放弃", danger: true })) { store.del(revKey(x)); route(); } },
      saveRev: async (b) => {
        b.disabled = true;
        const body = { edits: Object.entries(rev.secs).filter(([no]) => no !== "0").map(([no, text]) => ({ no: Number(no), text })) };
        if (rev.secs[0]) body.title = rev.secs[0];
        if (Object.keys(rev.notes).length) body.notes = x.term_notes.map((t, i) => ({ en: t.en, zh: t.zh, note: t.note, ...rev.notes[i] }));
        try {
          const r = await (await post(`/content-review/audits/${x.audit_id}/revision`, body)).json();
          store.del(revKey(x)); delete cache[id]; toast(r.message);
          if (r.document_id) go(`/review/${r.document_id}`, true); else route();
        } catch (e) { if (!e.auth) { toast(e.message); b.disabled = false; } }
      },
    };
    cleanup = () => { acts = {}; clearTimeout(timer); };
    paint();
    if (x.gate_status === "audit_required") timer = setTimeout(() => ctx.live() && route(), 8000);
  }
  /** 修改一段译文、标题（0 号）或一条术语注释。只存本机草稿，回到详情页统一保存。 */
  async function editPart(ctx) {
    const id = Number(ctx.args[0]), note = ctx.args[1] === "note", no = Number(ctx.args[2]), parent = `/review/${id}`;
    const x = cache[id] || (ctx.draw(navbar("", parent) + skeleton), await loadItem(id));
    if (!ctx.live()) return;
    const s = x.sections[no - 1], t = x.term_notes?.[no];
    if (!editable(x) || (note ? !t : no && !s)) return go(parent, true);
    const rev = revOf(x), old = note ? { ...t, ...rev.notes[no] } : rev.secs[no] ?? (no ? s.target.trimEnd() : x.title);
    ctx.draw(`${navbar(note ? "修改术语注释" : no ? `修改第 ${no} 段` : "修改标题", parent)}
      ${note ? `<p class="by" lang="en" style="margin:10px 0 16px">${esc(t.en)}</p><label class="field">译法<input id="zh" maxlength="40" value="${esc(old.zh)}"></label><label class="field">注释<textarea class="inp" id="txt" rows="5" maxlength="300">${esc(old.note)}</textarea></label><p class="hint">改译法不会自动替换正文，正文里的词要逐段修改。</p>`
      : `<div class="body-card md peek" lang="en" tabindex="0" aria-label="原文">${no ? MdLite.render(s.source) : esc(x.source_title)}</div><textarea class="inp" id="txt" rows="${no ? 9 : 3}" maxlength="${no ? 40000 : 300}" aria-label="译文">${esc(old)}</textarea>${no ? '<p class="hint">星号、反引号和方括号是排版标记，请保留原有的数量和链接地址。</p>' : ""}`}
      <p class="err" role="alert"></p><button class="btn wide" data-act="keep" style="margin-top:16px">完成</button>`);
    acts = {
      keep: () => {
        const v = $("#txt").value, now = revOf(x);
        if (note) {
          const zh = $("#zh").value.trim(), n = v.trim();
          if (!zh) { $(".err").textContent = "译法不能为空"; return; }
          if (zh === t.zh && n === t.note) delete now.notes[no]; else now.notes[no] = { zh, note: n };
        } else {
          if (!v.trim()) { $(".err").textContent = "译文不能为空"; return; }
          const text = no ? v.trimEnd() : v.replace(/\s+/g, " ").trim();
          if (text === (no ? s.target.trimEnd() : x.title)) delete now.secs[no]; else now.secs[no] = text;
        }
        store.set(revKey(x), now); back(parent);
      },
    };
    cleanup = () => { acts = {}; };
  }
  const REASONS = {
    allow: ["已对照原文，译文准确", "标记处与原文意思一致", "用词与团队习惯一致"],
    reject: ["有漏译", "意思与原文不符", "术语不正确", "语句不通顺", "语气比原文绝对"],
  };
  async function decide(ctx) {
    const id = Number(ctx.args[0]), kind = ctx.args[1], allow = kind === "allow";
    const x = cache[id] || (ctx.draw(navbar("", `/review/${id}`) + skeleton), await loadItem(id));
    if (!ctx.live()) return;
    if (x.gate_status !== "review" || !x.audit_id) return go(`/review/${id}`, true);
    let sending = false;
    ctx.draw(`${navbar("", `/review/${id}`)}<article class="art"><h1>${allow ? "通过这份译文" : "退回这份译文"}</h1><p class="by">${esc(x.title)}，译文 ${esc(x.translation_version)}</p></article>
      <div class="sec"><h2>${allow ? "通过的依据" : "退回的原因"}</h2><span>必填</span></div><div class="chips">${REASONS[kind].map((r) => `<button data-act="chip" aria-pressed="false">${r}</button>`).join("")}</div>
      <textarea class="inp" id="why" rows="4" maxlength="1000" placeholder="可以点选上面的常用说法，也可以自己写" aria-label="理由"></textarea>
      <p class="hint">${allow ? "通过后进入每日文章的排期，到时会发布给团队。" : "退回后这份译文不会被使用。"}结论保存后不能修改。</p><p class="err" role="alert"></p>
      <button class="btn wide ${allow ? "" : "bad"}" data-act="save" disabled>${allow ? "确认通过" : "确认退回"}</button>`);
    const why = $("#why"), save = $("[data-act=save]"), err = $(".err");
    const sync = () => { save.disabled = sending || why.value.trim().length < 2; $$(".chips button").forEach((b) => b.setAttribute("aria-pressed", why.value.split("；").includes(b.textContent))); };
    app.oninput = sync;
    acts = {
      chip: (b) => { const t = b.textContent, parts = why.value.split("；").filter((s) => s.trim()); why.value = (parts.includes(t) ? parts.filter((p) => p !== t) : [...parts, t]).join("；"); sync(); },
      save: async () => {
        if (sending) return;
        sending = true; err.textContent = ""; sync();
        try { toast((await (await post(`/content-review/audits/${x.audit_id}/decision`, { decision: kind, reason: why.value.trim() })).json()).message); }
        catch (e) {
          sending = false;
          if (!e.auth && ctx.live()) { err.textContent = e.message; sync(); }
          if (e.status === 409) delete cache[id];
          return;
        }
        delete cache[id]; S.review = null;
        if (ctx.live()) back(`/review/${id}`);
      },
    };
    cleanup = () => { acts = {}; app.oninput = null; };
  }

  /* ── 我的 ───────────────────────────────────────────── */
  function me(ctx) {
    return fresh(ctx, () => {
      const done = S.quizzes.filter((q) => q.my_submission), scored = done.filter((q) => q.results_released && q.total_points > 0);
      const avg = scored.length ? Math.round((scored.reduce((s, q) => s + q.my_submission.total_score / q.total_points, 0) / scored.length) * 100) : null;
      const name = S.user.display_name || S.user.username;
      return `<header class="top"><h1>${esc(name)}</h1><div class="eyebrow">${name !== S.user.username ? esc(S.user.username) + "，" : ""}${isAdmin() ? "管理员" : "组员"}</div></header>
        <div class="list"><div class="row"><span class="m"><span class="h">参加过的考试</span></span><span class="val">${done.length} 场</span></div><div class="row"><span class="m"><span class="h">平均得分率</span></span><span class="val">${avg === null ? "暂无成绩" : avg + "%"}</span></div></div>
        <div class="sec"><h2>设置</h2></div><div class="list">${window.AndroidApp ? `<button class="row" data-act="server"><span class="lead mute">${ic("server")}</span><span class="m"><span class="h">服务器地址</span><span class="s">${esc(location.host)}</span></span>${ic("next")}</button>` : ""}<button class="row" data-act="logout"><span class="lead mute">${ic("exit")}</span><span class="m"><span class="h">退出登录</span></span></button></div>`;
    });
  }

  /* ── 点击分发 ───────────────────────────────────────── */
  let acts = {};
  const common = {
    back: (b) => back(b.dataset.to), reload: () => route(), boot: () => boot(), server: () => window.AndroidApp?.openSettings(),
    seg: (b) => { S[b.dataset.key] = b.dataset.v; app.dataset.k = path(); if (b.dataset.key === "learnTab" || b.dataset.key === "examTab" || b.dataset.key === "reviewTab") route(); },
    download: (b) => download(b.dataset.id, b.dataset.name).catch((e) => { if (!e.auth) toast(e.message); }),
    // 只清本机登录：/auth/logout 会连网页端会话一起注销
    logout: async () => { if (await ask({ title: "退出登录？", text: "没有交卷的答案会保留在这台手机上。", ok: "退出", danger: true })) signOut(); },
  };
  app.addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b && !b.disabled) (acts[b.dataset.act] || common[b.dataset.act])?.(b); });
  // 软键盘弹出时外壳不一定会缩小页面，把输入框移到上半屏
  app.addEventListener("focusin", (e) => { if (e.target.matches("textarea")) setTimeout(() => e.target.isConnected && e.target.getBoundingClientRect().top > innerHeight * 0.4 && scrollBy(0, e.target.getBoundingClientRect().top - innerHeight * 0.25), 250); });

  boot();
})();
