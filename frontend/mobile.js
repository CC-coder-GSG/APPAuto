/**
 * OmniQA 学习 App 页面（/mobile，安卓外壳与手机浏览器共用）。
 *
 * - 地址栏 #/… 即页面，安卓返回键按浏览历史逐级返回。
 * - 所有数据先转义再拼 HTML；正文一律走 MdLite。
 * - 复核入口只对管理员显示，真正的权限判断在服务端。
 * - 页面一直铺到状态栏、挖孔和手势条下面，安全距离见 mobile.css 的 --safe-*。
 * - 停在前台时每 30 秒、从后台回来时立刻取一次最新内容，有变化才重画。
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
  const S = { token: null, user: null, quizzes: null, contents: null, review: null, daily: null, reviewTab: "pending", readMode: "zh", dailyTopic: 0, learnTab: "all", learnQ: "", learnMine: false, examTab: "todo", mode: "pair" };
  S.fs = Math.min(4, Math.max(0, store.get("fs", 1) | 0));
  try { S.token = localStorage.getItem("mobile_token"); } catch { /* 无存储时每次登录 */ }
  const still = matchMedia("(prefers-reduced-motion: reduce)"), dark = matchMedia("(prefers-color-scheme: dark)");
  const shell = window.AndroidApp || {}; // 旧版外壳缺少的能力按没有处理
  /** 外壳告知状态栏、挖孔和手势条占的尺寸（上、右、下、左）。旧外壳已经自己让开，按 0 处理。 */
  window.onInsets = (v) => String(v).split(",").forEach((n, i) => document.documentElement.style.setProperty(["--sat", "--sar", "--sab", "--sal"][i], (parseFloat(n) || 0) + "px"));
  if (window.AndroidApp) window.onInsets(shell.insets ? shell.insets() : "0,0,0,0");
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
  const post = (u, body) => send("POST", u, body);
  const send = (method, u, body) => api(u, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });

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

  /** 弹层。点选 data-pick 返回它的值；有输入框时用 read 在关闭前取值，返回 null 表示还不能关。 */
  function ask({ title, text = "", html = "", ok = "确定", cancel = "取消", danger = false, read = null }) {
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
        if (b && b.dataset.r === "1" && read) { const v = read(sheet); if (v !== null) close(v); } else if (b) close(b.dataset.r === "1"); else if (j) close(j.dataset.pick);
      };
    });
  }
  let closeSheet = null;
  /** 从下面弹出的操作列表，返回所选的键，没选返回 false。items：[键, 名称, 说明, 样式] */
  const menu = (title, items) => ask({ title, ok: "", cancel: "关闭", html: `<div class="list menu">${items.filter(Boolean).map(([k, t, hint, cls]) => `<button class="row ${cls || ""}" data-pick="${k}"><span class="m"><span class="h">${esc(t)}</span>${hint ? `<span class="s">${esc(hint)}</span>` : ""}</span></button>`).join("")}</div>` });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#pop") ? closePop() : closeSheet?.(); });

  /** 顶部是深色画面时状态栏用浅色图标。 */
  let bars = null;
  function setBars() {
    const over = $(".nav.over"), art = !!$(".backdrop") || (!!over && !over.classList.contains("solid"));
    document.body.classList.toggle("art-top", art);
    const light = art || dark.matches;
    if (light !== bars) { bars = light; shell.setBars?.(light); }
    $("meta[name=theme-color]").content = dark.matches ? "#161311" : "#f4f3f1";
  }
  dark.addEventListener?.("change", setBars);

  /* ── 术语注释 ───────────────────────────────────────── */
  /** 在正文里给有注释的词加点线。每一段只标第一次出现，代码、链接和标题里不标。 */
  function markTerms(el, notes, key) {
    const words = notes.map((t, i) => [String(t[key] || "").trim(), i]).filter(([w, i]) => w.length > 1 && String(notes[i].note || "").trim()).sort((a, b) => b[0].length - a[0].length);
    if (!words.length) return;
    const same = key === "en" ? (w) => w.toLowerCase() : (w) => w, index = new Map(words.map(([w, i]) => [same(w), i]));
    const body = words.map(([w]) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), re = new RegExp(key === "en" ? `(^|[^\\w-])(${body})(?=s?(?![\\w-]))` : `()(${body})`, key === "en" ? "gi" : "g");
    const used = new Set(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest("code,pre,a,h1,h2,h3,h4,h5,h6,.tm") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const nodes = []; while (walk.nextNode()) nodes.push(walk.currentNode);
    for (const node of nodes) {
      const text = node.data, out = document.createDocumentFragment(); let at = 0;
      for (const m of text.matchAll(re)) {
        const i = index.get(same(m[2])), start = m.index + m[1].length;
        if (used.has(i)) continue;
        used.add(i);
        const b = document.createElement("span");
        Object.assign(b, { className: "tm", tabIndex: 0, textContent: m[2] });
        b.setAttribute("role", "button"); b.setAttribute("aria-haspopup", "dialog"); b.dataset.act = "term"; b.dataset.i = i;
        out.append(text.slice(at, start), b); at = start + m[2].length;
      }
      if (at) { out.append(text.slice(at)); node.replaceWith(out); }
    }
  }
  let closePop = () => {};
  const showTerm = (el, t) => t && bubble(el, t.zh, `<strong>${esc(t.zh)}</strong>${t.en && t.en !== t.zh ? `<small lang="en">${esc(t.en)}</small>` : ""}<p>${esc(t.note)}</p><em>编辑加注，非原文</em>`);
  /** 说明收进一个小图标，点开才显示。讲“这是什么、怎么运作”的固定说明用它；状态、错误和操作后果仍直接写在页面上。 */
  const tip = (text) => (text ? `<button type="button" class="tip" data-tip="${esc(text)}" aria-label="说明" aria-haspopup="dialog">${ic("info")}</button>` : "");
  document.addEventListener("click", (e) => { const b = e.target.closest?.("[data-tip]"); if (b) { e.preventDefault(); bubble(b, "说明", `<p>${esc(b.dataset.tip)}</p>`); } });
  function bubble(el, label, html) {
    const again = el.classList.contains("on");
    closePop();
    if (again) return;
    const pop = document.createElement("div"), r = el.getClientRects()[0];
    pop.id = "pop"; pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", label); pop.innerHTML = html;
    document.body.append(pop); el.classList.add("on");
    const w = pop.offsetWidth, h = pop.offsetHeight, mid = r.left + r.width / 2, x = Math.min(Math.max(16, mid - w / 2), innerWidth - w - 16), below = r.top - h - 14 < 64;
    pop.style.left = x + "px"; pop.style.top = scrollY + (below ? r.bottom + 12 : r.top - h - 12) + "px";
    pop.classList.toggle("below", below); pop.style.setProperty("--ax", Math.min(Math.max(20, mid - x), w - 20) + "px"); pop.style.setProperty("--ay", below ? "0%" : "100%");
    const away = (e) => { if (!pop.contains(e.target) && !el.contains(e.target)) closePop(); };
    document.addEventListener("pointerdown", away, true);
    closePop = () => { pop.remove(); el.classList.remove("on"); document.removeEventListener("pointerdown", away, true); closePop = () => {}; };
  }
  // 正文图片在外部网站，加载不出来时给一个能点开的说明，不显示破图标
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (img.tagName !== "IMG" || !img.closest(".md")) return;
    const p = document.createElement(img.closest("a") ? "span" : "a");
    p.className = "noimg"; p.textContent = "图片没有加载，点按查看原图";
    if (p.tagName === "A") Object.assign(p, { href: img.src, target: "_blank", rel: "noopener noreferrer" });
    img.replaceWith(p);
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); else if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".tm")) { e.preventDefault(); e.target.click(); } });

  /* ── 路由 ───────────────────────────────────────────── */
  const routes = [
    [/^\/home$/, home, "home"], [/^\/learn$/, learn, "learn"], [/^\/exam$/, exam, "exam"], [/^\/review$/, review, "review"], [/^\/me$/, me, "me"],
    [/^\/health$/, health], [/^\/daily$/, daily], [/^\/daily\/(\d+)$/, dailyItem],
    [/^\/learn\/(\d+)$/, article], [/^\/file\/(\d+)$/, file], [/^\/quiz\/(\d+)$/, take], [/^\/result\/(\d+)$/, result],
    [/^\/review\/(\d+)$/, reviewItem], [/^\/review\/(\d+)\/(allow|reject)$/, decide], [/^\/review\/(\d+)\/(edit|note)\/(\d+)$/, editPart],
  ];
  const scrolls = {};
  let seq = 0, current = "", depth = 0, cleanup = null, replacing = false;
  const path = () => location.hash.slice(1) || "/home";
  function go(p, replace) { if (replace) { replacing = true; location.replace("#" + p); } else location.hash = p; }
  function back(parent) { if (depth > 0) history.back(); else go(parent, true); }

  function route() {
    closeSheet?.(); closePop(); onSync = null;
    cleanup?.(); cleanup = null;
    if (!S.token || !S.user) return login();
    const p = path(), hit = routes.map(([re, fn, tab]) => { const m = re.exec(p); return m && { fn, tab, args: m.slice(1) }; }).find(Boolean);
    if (!hit || (/^\/(review|health|steer)/.test(p) && !isAdmin())) return go("/home", true);
    current = p;
    const id = ++seq;
    app.className = hit.tab ? "" : "no-tabs";
    drawTabs(hit.tab);
    const live = () => id === seq;
    app.innerHTML = "";
    Promise.resolve(hit.fn({ live, args: hit.args, draw: (html) => { if (!live()) return false; const y = scrollY; closePop(); app.innerHTML = html; const first = app.dataset.k !== p; if (!html.includes('class="skel"')) app.dataset.k = p; scrollTo(0, first ? scrolls[p] || 0 : y); TopicArt.scan(app); onScroll(); return true; } }))
      .catch((e) => { if (live() && !e.auth) app.innerHTML = `${hit.tab ? "" : navbar("", parentOf(p))}<div class="empty" style="margin-top:24px"><strong>没有加载成功</strong><p>${esc(e.message)}</p><button class="btn quiet" data-act="reload">重新加载</button></div>`; });
  }
  const parentOf = (p) => (/^\/daily\/\d/.test(p) ? "/daily" : p.startsWith("/daily") || p.startsWith("/learn") || p.startsWith("/file") ? "/learn" : p.startsWith("/review") || p === "/steer" ? "/review" : p.startsWith("/steer") ? "/steer" : /^\/(topics|assess|mat)/.test(p) ? "/topics" : p === "/health" ? "/home" : "/exam");
  function onScroll() {
    if (current && app.dataset.k === current) scrolls[current] = scrollY;
    const nav = $(".nav");
    if (nav?.classList.contains("over")) {
      const hero = $(".hero"), room = document.documentElement.scrollHeight - innerHeight;
      nav.classList.toggle("solid", scrollY > hero.offsetHeight - nav.offsetHeight - 26);
      nav.style.setProperty("--p", room > 0 ? Math.min(1, scrollY / room).toFixed(3) : 1);
    } else nav?.classList.toggle("line", scrollY > 4);
    setBars();
  }
  addEventListener("scroll", onScroll, { passive: true });
  /** 从推荐卡片进出文章时，卡片展开成文章页的顶部画面。不支持的系统直接切换。 */
  const heroOf = (p) => /^\/(daily|learn)\/\d+$/.exec(p)?.[0];
  addEventListener("hashchange", () => {
    const from = current, to = path(), run = () => { app.dataset.k = ""; route(); };
    const key = heroOf(to) || heroOf(from), find = () => key && $$("[data-hero]").find((x) => x.dataset.hero === key);
    const before = find(), box = before?.getBoundingClientRect();
    if (!before || still.matches || !document.startViewTransition || box.bottom < 0 || box.top > innerHeight) return run();
    before.style.viewTransitionName = "hero";
    document.startViewTransition(() => { run(); const el = find(); if (el) el.style.viewTransitionName = "hero"; })
      .finished.finally(() => { for (const x of $$("[data-hero]")) x.style.viewTransitionName = ""; });
  });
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
    const tabs = [["home", "今日", "home"], ["learn", "学习", "book"], ["exam", "考试", "exam"], ...(isAdmin() ? [["review", "管理", "review"]] : []), ["me", "我的", "me"]];
    const n = { learn: unreadToday().length, exam: todoQuizzes().length, review: S.review?.pending_count || 0 };
    tabbar.innerHTML = tabs.map(([k, t, i]) => `<a href="#/${k}" ${k === active ? 'aria-current="page"' : ""}>${ic(i)}${t}${n[k] ? `<b aria-label="${n[k]} 项待处理">${n[k] > 99 ? "99+" : n[k]}</b>` : ""}</a>`).join("");
  }
  const activeTab = () => routes.find(([re]) => re.test(path()))?.[2];
  const heroNav = (title, parent) => `<div class="nav over"><button data-act="back" data-to="${parent}" aria-label="返回">${ic("back")}</button><span class="t">${esc(title)}</span></div>`;
  const navbar = (title, parent, right = "", about = "") => `<div class="nav"><button data-act="back" data-to="${parent}" aria-label="返回">${ic("back")}</button><span class="t">${esc(title)}</span>${tip(about)}${right}</div>`;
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
    if (!S.user) return;
    S.daily = d; S.quizzes = q; S.contents = c; S.review = r;
    synced = Date.now();
  }
  /** 后台取一次最新内容，有变化才更新角标和当前页面；正在输入、看弹层或读文章时只更新角标。 */
  const EVERY = 30000;
  let synced = 0, syncing = null, onSync = null;
  const snapshot = () => JSON.stringify([S.quizzes, S.contents, S.daily, S.review && [S.review.pending_count, S.review.items]]);
  const arrivals = () => ({ day: unreadToday().map((x) => x.id), review: S.review?.pending_count || 0 });
  /** all 为真时（下拉刷新）没有变化也重取当前页面自己的数据。 */
  function sync(all) {
    if (syncing) return syncing;
    if (!S.user || !S.quizzes) return Promise.resolve();
    const user = S.user, before = snapshot(), had = arrivals();
    return (syncing = loadAll().then(async () => {
      if (S.user !== user || (!all && snapshot() === before)) return;
      const now = arrivals(), fresh_ = now.day.filter((x) => !had.day.includes(x)).length;
      if (fresh_) toast(fresh_ > 1 ? `新到 ${fresh_} 篇今日文章` : "今日文章到了"); else if (now.review > had.review) toast(`新到 ${now.review - had.review} 篇译文待复核`);
      if (activeTab()) drawTabs(activeTab());
      if (onSync && !closeSheet && !document.activeElement?.matches("input,textarea,select")) await onSync();
    }).finally(() => { syncing = null; }));
  }
  const autoSync = () => { if (!document.hidden && Date.now() - synced > EVERY - 500) sync().catch(() => { /* 断网时保留现有内容，下次再试 */ }); };
  setInterval(autoSync, EVERY);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - synced > 3000) sync().catch(() => {}); });
  addEventListener("online", () => sync().catch(() => {}));

  /* 下拉刷新：只在能自动刷新的页面顶部生效 */
  const pull = document.createElement("div"); pull.id = "pull"; pull.innerHTML = ic("refresh"); document.body.append(pull);
  let from = null, dist = 0;
  addEventListener("touchstart", (e) => { from = scrollY <= 0 && onSync && !closeSheet && !pull.className && e.touches.length === 1 && !e.target.closest("input,textarea,select,#pop") ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; dist = 0; }, { passive: true });
  addEventListener("touchmove", (e) => {
    if (!from) return;
    const dy = e.touches[0].clientY - from.y;
    if (scrollY > 0 || dy < 0 || Math.abs(e.touches[0].clientX - from.x) > Math.max(24, dy)) { from = null; pull.style = ""; return; }
    dist = Math.min(96, dy * 0.45); pull.style.opacity = Math.min(1, dist / 50); pull.style.transform = `translateY(${dist}px) rotate(${dist * 4}deg)`;
  }, { passive: true });
  const release = async () => {
    if (!from) return;
    from = null;
    if (dist < 56) { pull.style = ""; return; }
    pull.className = "busy"; pull.style.transform = "translateY(60px)";
    try { await Promise.all([sync(true), new Promise((r) => setTimeout(r, 450))]); } catch (e) { if (!e.auth) toast(e.message); }
    pull.className = ""; pull.style = "";
  };
  addEventListener("touchend", release); addEventListener("touchcancel", () => { from = null; pull.style = ""; });
  const todoQuizzes = () => (S.quizzes || []).filter((q) => q.status === "open" && !q.is_creator && !q.my_submission);
  const seenKey = () => `seen:${S.user.id}`;
  const newResults = () => { const seen = store.get(seenKey(), []); return (S.quizzes || []).filter((q) => q.my_submission && q.results_released && !seen.includes(q.id)); };
  /** 先用缓存画一遍，再拉最新数据重画。 */
  async function fresh(ctx, view) {
    ctx.draw(S.quizzes ? view() : skeleton);
    const cached = !!S.quizzes;
    try { await loadAll(); } catch (e) { if (e.auth || !cached) throw e; if (ctx.live()) toast(e.message); return; }
    if (ctx.live()) { ctx.draw(view()); drawTabs(activeTab()); onSync = () => { if (ctx.live()) ctx.draw(view()); }; }
  }

  /* ── 登录 ───────────────────────────────────────────── */
  function login(msg = "") {
    seq++; current = ""; app.className = "no-tabs"; tabbar.hidden = true; app.dataset.k = "";
    app.innerHTML = `<div class="backdrop"><canvas data-art="1" data-seed="36"></canvas></div><form class="login" id="loginForm"><svg class="brand" viewBox="0 0 563 398" aria-hidden="true"><use href="#i-brand"/></svg>
      <h1>QA 学习</h1><p>使用测试管理平台的账号登录</p>
      <label class="field">用户名<input id="u" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
      <label class="field">密码<input id="p" type="password" autocomplete="current-password" required></label>
      <p class="err" role="alert">${esc(msg)}</p><button class="btn wide">登录</button>
      ${window.AndroidApp ? `<button type="button" class="btn text wide" data-act="server">${ic("server")}${esc(location.host)}</button>` : ""}</form>`;
    TopicArt.scan(app); setBars();
    $("#loginForm").onsubmit = async (e) => {
      e.preventDefault();
      const err = $(".err"), btn = $("button.btn", e.target);
      err.textContent = ""; btn.disabled = true; btn.textContent = "正在登录";
      try {
        const r = await fetch("/auth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Client-Type": "mobile" }, body: new URLSearchParams({ username: $("#u").value.trim(), password: $("#p").value }) }).catch(() => { throw new Error("网络连接失败，请检查网络后重试"); });
        if (!r.ok) throw new Error(r.status < 500 ? await failText(r) : "服务器暂时不可用，请稍后重试");
        S.token = (await r.json()).access_token;
        try { localStorage.setItem("mobile_token", S.token); } catch { /* 本次会话仍可用 */ }
        shell.session?.(S.token);
        await boot();
      } catch (x) { if (err.isConnected) { err.textContent = x.message; btn.disabled = false; btn.textContent = "登录"; } }
    };
  }
  function signOut(msg) {
    S.token = S.user = S.quizzes = S.contents = S.review = S.daily = S.health = null;
    try { localStorage.removeItem("mobile_token"); } catch { /* 无存储 */ }
    shell.session?.("");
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
    shell.session?.(S.token);
    route();
  }

  /* ── 首页 ───────────────────────────────────────────── */
  /** 运行异常单独加载：QA Learn 连不上时要等几秒，不能拖住首页。 */
  async function loadHealth() { try { S.health = await getJson("/daily-articles/health"); } catch (e) { if (e.auth) throw e; } return S.health; }
  function health(ctx) {
    const view = (d) => navbar("运行异常", "/home") + (!d ? skeleton : d.alerts.length ? `<div class="list">${d.alerts.map((x) => `<div class="row"><span class="lead ${x.level === "error" ? "bad" : ""}">${ic("flag")}</span><span class="m"><span class="h">${esc(x.title)}</span>${x.level === "error" ? `<span class="s">${esc(x.detail)}</span>` : ""}${x.since ? `<span class="s">从 ${esc(new Date(x.since).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" }))} 开始</span>` : ""}</span>${x.level === "error" ? "" : tip(x.detail)}</div>`).join("")}</div>` : empty("一切正常", "采集、评估、翻译和备份都在运行"));
    ctx.draw(view(S.health));
    return loadHealth().then((d) => { if (!d) throw new Error("暂时查不到运行情况，请稍后重试"); ctx.draw(view(d)); });
  }
  function home(ctx) {
    const view = () => {
      const d = new Date(), todo = todoQuizzes(), results = newResults(), n = S.review?.pending_count || 0, bad = isAdmin() ? S.health?.alerts || [] : [], urgent = bad.some((x) => x.level === "error");
      const rows = [
        ...(bad.length ? [`<a class="row" href="#/health"><span class="lead ${urgent ? "bad" : ""}">${ic("flag")}</span><span class="m"><span class="h">${esc(bad[0].title)}</span><span class="s">${bad.length > 1 ? `共 ${bad.length} 项运行异常` : "运行异常"}</span></span><span class="go ${urgent ? "" : "quiet"}">查看</span></a>`] : []),
        ...todo.map((q) => `<a class="row" href="#/quiz/${q.id}"><span class="lead">${ic("exam")}</span><span class="m"><span class="h">${esc(q.title)}</span><span class="s">${q.question_count} 题，满分 ${num(q.total_points)}${draftOf(q.id) ? "，已答一部分" : ""}</span></span><span class="go">${draftOf(q.id) ? "继续" : "答题"}</span></a>`),
        ...(n ? [`<a class="row" href="#/review"><span class="lead">${ic("review")}</span><span class="m"><span class="h">${n} 篇译文等你复核</span></span><span class="go">去复核</span></a>`] : []),
        ...results.map((q) => `<a class="row" href="#/result/${q.id}"><span class="lead ok">${ic("check")}</span><span class="m"><span class="h">${esc(q.title)}</span><span class="s">成绩已发布</span></span><span class="go quiet">看成绩</span></a>`),
      ];
      const name = S.user.display_name || S.user.username;
      return `<header class="top"><div class="eyebrow">${d.getMonth() + 1}月${d.getDate()}日 星期${"日一二三四五六"[d.getDay()]}</div><h1>今日</h1><a class="avatar" href="#/me" aria-label="我的">${esc([...name][0] || "")}</a></header>
        ${featured()}${rows.length ? `<div class="sec"><h2>待办</h2></div><div class="list">${rows.join("")}</div>` : ""}
        <div class="sec"><h2>最近更新</h2>${pub().length > 5 ? '<a href="#/learn">全部内容</a>' : ""}</div>
        ${pub().length ? `<div class="list">${pub().slice(0, 5).map(contentRow).join("")}</div>` : empty("还没有学习内容", "在“学习”里可以新建课程或资料")}`;
    };
    if (isAdmin()) loadHealth().then(() => { if (ctx.live() && S.quizzes) ctx.draw(view()); }).catch(() => {});
    return fresh(ctx, view);
  }

  /* ── 每日文章 ───────────────────────────────────────── */
  const todayItems = () => (S.daily?.items || []).filter((x) => x.day === S.daily.today);
  const unreadToday = () => todayItems().filter((x) => !x.read);
  const FS = [0.88, 1, 1.12, 1.26, 1.42];
  const DIFF = ["", "入门", "初级", "中级", "高级", "专家"];
  /** 服务端给的是北京时间的日期，不经过时区换算。 */
  function dayName(day, today) {
    const [y, m, d] = String(day).split("-").map(Number), gap = Math.round((Date.parse(today) - Date.parse(day)) / 864e5);
    return gap === 0 ? "今天" : gap === 1 ? "昨天" : `${today && String(today).startsWith(y + "-") ? "" : y + "年"}${m}月${d}日`;
  }
  const dailyMeta = (x) => [x.source, `约 ${Number(x.minutes) || 1} 分钟`, DIFF[x.difficulty]].filter(Boolean).join(" · ");
  /** 画面、配色和版式由主题与编号决定，同一篇在哪里看都一样，相邻的几篇都不同。小卡片只用一种版式。 */
  const heroCard = (x) => `<a class="hero-card l${x.small ? 0 : TopicArt.look(x.art, x.id).layout} ${x.small ? "small" : ""}" style="${TopicArt.ink(x.art, x.id)}" href="#${x.to}" data-hero="${x.to}"><canvas data-art="${x.art}" data-seed="${x.id}" aria-hidden="true"></canvas><span class="hc-tag"><span>${esc(x.tag)}</span>${x.read ? "<span>已读</span>" : ""}</span>
    <span class="hc-text"><span class="k">${esc(x.kind)}</span><strong>${esc(x.title)}</strong>${x.intro ? `<span class="intro">${esc(x.intro)}</span>` : ""}<span class="hc-foot"><span>${esc(x.meta)}</span><i>${x.read ? "再读" : "阅读"}</i></span></span></a>`;
  const artOf = (topic) => (topic >= 1 && topic <= 6 ? topic : 0);
  const dailyCard = (x, tag) => ({ id: x.id, art: artOf(x.topic_id), to: `/daily/${x.id}`, tag, kind: x.topic, title: x.title, intro: x.reason, meta: dailyMeta(x), read: x.read });
  const contentCard = (c, tag) => ({ id: c.id, art: 0, to: `/learn/${c.id}`, tag, kind: c.kind === "course" ? "课程" : "资料", title: c.title, intro: c.description, meta: [c.creator_name, c.files?.length ? `${c.files.length} 个附件` : ""].filter(Boolean).join(" · ") });
  /** 今天的总览：一共几篇、哪些板块各几篇。点板块跳到它的那一组。 */
  function todayBar(d, t) {
    const later = t.coming ? (d.state === "waiting" ? `${esc(d.publish_at)} 发布` : `还有 ${t.coming} 篇会陆续发布`) : "";
    const said = [t.count && `约 ${t.minutes} 分钟`, t.count && (t.left ? (t.left < t.count ? `还有 ${t.left} 篇没读` : "") : "已全部读完"), later].filter(Boolean).join("，");
    return `<section class="today"><h2>今天 ${t.count + t.coming} 篇</h2>${said ? `<p>${said}</p>` : ""}<div>${t.topics.map((y) => (y.items.length ? `<button data-act="topicGo" data-id="${y.id}">${esc(y.name)}<b>${y.items.length}</b></button>` : `<span>${esc(y.name)}<b>${y.coming}</b></span>`)).join("")}</div></section>`;
  }
  /** 首页的推荐：今天的文章按板块分组，没读的第一篇放大图；没有时推荐往期没读过的，再没有就推荐最新的课程或资料。 */
  function featured() {
    const d = S.daily, on = d?.configured, t = on ? PushPlan.today(d) : null, more = on && d.items.length ? '<div class="sec"><h2>更多文章</h2><a href="#/daily">按主题看往期</a></div>' : "";
    const old = (skip) => (on && d.items.some((x) => x.day !== d.today) ? `<div class="list">${d.items.filter((x) => x.day !== d.today && x.id !== skip).slice(0, 3).map((x) => dailyRow(x, d.today)).join("")}</div>` : "");
    if (t?.count) {
      const first = t.topics.flatMap((y) => y.items).find((x) => !x.read);
      return todayBar(d, t) + t.topics.filter((y) => y.items.length).map((y) => `<div class="sec" id="topic${Number(y.id)}"><h2>${esc(y.name)}</h2><span>${y.items.length} 篇${y.coming ? `，还有 ${y.coming} 篇稍后发布` : ""}</span></div>${y.items.map((x) => heroCard({ ...dailyCard(x, "今日文章"), small: x !== first })).join("")}`).join("") + more + old();
    }
    // 没有新文章的日子每天换一篇推荐，不会一直是同一张
    const day = Math.floor((Date.now() + 288e5) / 864e5), pick = (list) => list[day % (list.length || 1)];
    const past = on && pick(d.items.filter((x) => !x.read)), c = pick(pub()), card = past ? dailyCard(past, "往期推荐") : c ? contentCard(c, "最新内容") : null;
    const note = !on ? "" : t.topics.length ? todayBar(d, t) : ["waiting", "rest_day"].includes(d.state) || d.next_day ? `<p class="hint" style="margin:0 0 12px">${esc(PushPlan.quiet(d))}</p>` : "";
    return `${note}${card ? heroCard(card) : ""}${more}${more ? old(past?.id) : ""}`;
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
    onSync = () => (items.length <= 20 && ctx.live() ? load() : null);
  }
  const link = (u, text) => (/^https:\/\//i.test(u || "") ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text);
  async function dailyItem(ctx) {
    const id = Number(ctx.args[0]), key = `/daily/${id}`;
    app.className = "no-tabs reader";
    const top = (x) => `${heroNav(x.title, "/daily")}<div class="hero" style="${TopicArt.ink(artOf(x.topic_id), id)}" data-hero="${key}"><canvas data-art="${artOf(x.topic_id)}" data-seed="${id}" aria-hidden="true"></canvas><div><span class="k">${esc(x.topic)}</span><h1>${esc(x.title)}</h1><p>${esc([x.book?.chapter && !x.title.includes(x.book.chapter) && x.book.chapter, dailyMeta(x)].filter(Boolean).join(" · "))}</p></div></div>`;
    const known = S.daily?.items.find((i) => i.id === id);
    ctx.draw((known ? top(known) + '<div class="leaf">' : navbar("", "/daily") + "<div>") + skeleton + "</div>");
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
      const next = S.daily?.items.find((i) => !i.read && i.id !== id);
      ctx.draw(`${top(x)}<div class="leaf">
        ${x.reason ? `<details class="why-read"><summary>${x.book && x.original ? "这一节讲什么" : x.original && !x.reposted ? "这一课讲什么" : "为什么推荐这篇<small>AI 生成</small>"}</summary><p>${esc(x.reason)}</p></details>` : ""}
        <div class="read" style="--fs:${FS[S.fs]}">${x.sections.filter((s, i) => !(x.original && !i && s.zh.trim() === `# ${x.title}`)).map((s) => { const same = String(s.en).trim() === String(s.zh).trim(); return `<div class="md zh">${MdLite.render(s.zh)}</div>${!x.original && S.readMode === "pair" && !same ? `<div class="src"><div class="md en" lang="en">${MdLite.render(s.en)}</div></div>` : ""}`; }).join("")}</div>
        ${x.term_notes?.length ? `<div class="sec"><h2>术语注释</h2><span>编辑加注，非原文</span></div><div class="list">${x.term_notes.map((t) => `<div class="row term"><span class="m"><span class="h">${esc(t.zh)}<small lang="en">${esc(t.en)}</small></span>${t.note ? `<span class="s">${esc(t.note)}</span>` : ""}</span></div>`).join("")}</div>` : ""}
        <p class="credit">${x.original && !x.reposted ? "团队整理的课程，参考资料和许可见文中说明。" : `原文 ${link(x.url, `<span${x.reposted ? "" : ' lang="en"'}>${esc(x.source_title)}</span>`)}${x.author ? `，作者 ${esc(x.author)}` : ""}，来自 ${esc(x.source)}${x.book ? `，第 ${Number(x.book.no)} / ${Number(x.book.total)} 节` : ""}。<br>${x.reposted ? (x.book ? "本文为书中原文，未作改动。" : "本文为中文原文，未作改动。") : x.reviewed === false ? "本文为机器翻译，已通过自动检查，还没有人工复核，有疑问请对照原文。" : "本文为机器翻译并经人工复核，有改动。"}${x.license ? `许可：${link(x.license_url, esc(x.license))}。` : ""}`}</p>
        <p class="hint" id="readState" role="status">${x.read ? "已读完" : ""}</p>
        ${x.book && (x.book.prev || x.book.next) ? `<div class="sec"><h2>${esc(x.book.theme)}</h2><span>第 ${Number(x.book.no)} / ${Number(x.book.total)} 节</span></div><div class="list">${[["next", "下一节"], ["prev", "上一节"]].map(([k, t]) => (x.book[k] ? `<a class="row" data-turn="${k}" href="#/daily/${Number(x.book[k].id)}"><span class="m"><span class="s">${t}</span><span class="h">${esc(x.book[k].title)}</span></span>${ic("next")}</a>` : "")).join("")}</div>` : ""}
        ${next && ![x.book?.next?.id, x.book?.prev?.id].includes(next.id) ? `<div class="sec"><h2>接着看</h2></div>${heroCard({ ...dailyCard(next, dayName(next.day, S.daily.today)), small: true })}` : ""}</div>
        <div class="dock" role="group" aria-label="阅读设置">${x.original ? "" : `<button data-act="pair" aria-pressed="${S.readMode === "pair"}">对照原文</button>`}<button data-act="size" data-d="-1" aria-label="缩小文字" ${S.fs ? "" : "disabled"}>A−</button><button data-act="size" data-d="1" aria-label="放大文字" ${S.fs < FS.length - 1 ? "" : "disabled"}>A+</button></div>`);
      if (x.term_notes?.length) for (const el of $$(".read .md")) markTerms(el, x.term_notes, el.classList.contains("en") ? "en" : "zh");
      watch?.disconnect();
      watch = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { watch.disconnect(); markRead(); } });
      watch.observe($(".credit"));
    };
    acts = {
      pair: () => { S.readMode = S.readMode === "pair" ? "zh" : "pair"; paint(); },
      size: (b) => { S.fs = Math.min(FS.length - 1, Math.max(0, S.fs + Number(b.dataset.d))); store.set("fs", S.fs); $(".read").style.setProperty("--fs", FS[S.fs]); $$("[data-act=size]").forEach((x) => { x.disabled = x.dataset.d < 0 ? !S.fs : S.fs === FS.length - 1; }); },
      term: (b) => showTerm(b, x.term_notes[b.dataset.i]),
    };
    cleanup = () => { acts = {}; watch?.disconnect(); };
    paint();
  }

  /* ── 学习 ───────────────────────────────────────────── */
  const pub = () => (S.contents || []).filter((c) => c.published);
  const quizzesOf = (id) => (S.quizzes || []).filter((q) => q.content_id === id);
  function contentRow(c) {
    const k = quizzesOf(c.id).length, meta = [c.published ? "" : "草稿，只有你能看到", c.creator_name, when(c.created_at), c.files?.length ? `${c.files.length} 个附件` : "", k ? "有随课答题" : ""].filter(Boolean);
    return `<a class="row" href="#/learn/${c.id}"><span class="lead mute">${ic(c.kind === "course" ? "book" : "file")}</span><span class="m"><span class="h">${esc(c.title)}</span>${c.description ? `<span class="d">${esc(c.description)}</span>` : ""}<span class="s">${esc(meta.join(" · "))}</span></span>${ic("next")}</a>`;
  }
  function learn(ctx) {
    const listHtml = () => {
      const q = S.learnQ.trim().toLowerCase();
      const xs = S.contents.filter((c) => (S.learnTab === "all" || c.kind === S.learnTab) && (!S.learnMine || c.creator_id === S.user.id) && (!q || `${c.title} ${c.description || ""} ${c.creator_name}`.toLowerCase().includes(q)));
      return xs.length ? `<div class="list">${xs.map(contentRow).join("")}</div>` : q ? empty("没有找到相关内容", "换个关键词试试") : S.learnMine ? empty("你还没有创建过内容", "点右上角的加号新建课程或资料") : empty("这里还没有内容", "点右上角的加号新建课程或资料");
    };
    const count = (k) => S.contents.filter((c) => (k === "all" || c.kind === k) && (!S.learnMine || c.creator_id === S.user.id)).length;
    cleanup = () => { app.oninput = null; };
    app.oninput = (e) => { if (e.target.id === "q") { S.learnQ = e.target.value; $("#results").innerHTML = listHtml(); } };
    let typed = false;
    const view = () => `<header class="top"><h1>学习</h1>${plus("newContent", "新建课程或资料")}</header><label class="search">${ic("search")}<input id="q" type="search" placeholder="搜索标题、简介或作者" aria-label="搜索学习内容" value="${esc(S.learnQ)}"></label>
      ${S.daily?.configured ? `<div class="list" style="margin-bottom:16px"><a class="row" href="#/daily"><span class="lead">${ic("book")}</span><span class="m"><span class="h">每日文章</span>${unreadToday().length ? '<span class="s">今天有新文章</span>' : ""}</span>${ic("next")}</a></div>` : ""}
      ${segs("learnTab", [["all", "全部", count("all")], ["course", "课程", count("course")], ["material", "资料", count("material")]])}<button class="check" role="checkbox" aria-checked="${S.learnMine}" data-act="mine">只看我创建的</button><div id="results">${listHtml()}</div>
      <div class="list" style="margin-top:22px"><a class="row" href="#/topics"><span class="lead mute">${ic("book")}</span><span class="m"><span class="h">历史主题与考核</span></span>${ic("next")}</a></div>`;
    return fresh({ ...ctx, draw: (h) => { typed = document.activeElement?.id === "q"; const ok = ctx.draw(h); if (ok && typed) { const i = $("#q"); i.focus({ preventScroll: true }); i.setSelectionRange(i.value.length, i.value.length); } return ok; } }, view);
  }
  const plus = (act, label) => `<button class="add" data-act="${act}" aria-label="${label}">${ic("plus")}</button>`;
  const segs = (key, items) => `<div class="seg" role="group">${items.map(([k, t, n]) => `<button data-act="seg" data-key="${key}" data-v="${k}" aria-pressed="${S[key] === k}">${t}${n === undefined ? "" : `<i>${n}</i>`}</button>`).join("")}</div>`;

  /** 附件怎么看：服务端能给 PDF 或 Markdown 的在线看，图片和文本直接看，其余交给手机上的其他应用。 */
  const viewOf = (f) => (f.preview_kind && f.preview_kind !== "none" ? f.preview_kind : /\.(png|jpe?g|gif|webp)$/i.test(f.original_name) ? "image" : /\.(txt|csv)$/i.test(f.original_name) ? "text" : "none");
  async function article(ctx) {
    const id = Number(ctx.args[0]);
    if (!S.contents) { ctx.draw(navbar("", "/learn") + skeleton); await loadAll(); }
    const c = S.contents.find((x) => x.id === id);
    if (!c) return ctx.draw(navbar("", "/learn") + empty("内容不存在", "可能已被删除或取消发布"));
    app.className = "no-tabs reader";
    ctx.draw(`${heroNav(c.title, "/learn")}<div class="hero" style="${TopicArt.ink(0, id)}" data-hero="/learn/${id}"><canvas data-art="0" data-seed="${id}" aria-hidden="true"></canvas><div><span class="k">${c.kind === "course" ? "课程" : "资料"}${c.published ? "" : "，草稿"}</span><h1>${esc(c.title)}</h1><p>${esc(c.creator_name)} · ${when(c.created_at)}</p></div></div>
      <div class="leaf">${c.description ? `<p class="lede" style="margin:0">${esc(c.description)}</p>` : ""}${c.body ? `<div class="body-card md">${MdLite.render(c.body, { breaks: true })}</div>` : ""}
      ${c.files?.length || c.resource_url || mine(c) ? `<div class="sec"><h2>附件与链接</h2></div>${c.files?.length || c.resource_url ? `<div class="list">${(c.files || []).map(fileRow).join("")}${c.resource_url && /^https?:\/\//i.test(c.resource_url) ? `<a class="row" href="${esc(c.resource_url)}" target="_blank" rel="noopener noreferrer"><span class="lead mute">${ic("link")}</span><span class="m"><span class="h">外部资源</span><span class="s">${esc(c.resource_url)}</span></span>${ic("next")}</a>` : ""}</div>` : ""}` : ""}${mine(c) ? manage.contentFiles(c) : ""}
      ${quizzesOf(id).length ? `<div class="sec"><h2>随课答题</h2></div><div class="list">${quizzesOf(id).map(quizRow).join("")}</div>` : ""}${mine(c) ? manage.contentOwner(c) : ""}</div>`);
    manage.bindContent(ctx, c);
  }
  const mine = (c) => c.creator_id === S.user.id;
  const size = (n) => (n > 1048576 ? `${num(n / 1048576)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  /** 一个附件：点左边查看，点右边的按钮下载、生成分享码或删除。 */
  const fileRow = (f) => { const v = viewOf(f) !== "none", inner = `<span class="lead mute">${ic("file")}</span><span class="m"><span class="h">${esc(f.original_name)}</span><span class="s">${size(f.file_size)}，${v ? "点按查看" : shell.openAttachment ? "用其他应用打开" : "点按下载"}</span></span>`; return `<div class="row two">${v ? `<a href="#/file/${f.id}">${inner}</a>` : `<button data-act="download" data-id="${f.id}" data-name="${esc(f.original_name)}">${inner}</button>`}<button class="more" data-act="fileMenu" data-id="${f.id}" aria-label="更多操作：${esc(f.original_name)}">${ic("more")}</button></div>`; };
  const contentFile = (id) => `/learning/content-files/${Number(id)}/download`;
  async function download(url, name) {
    if (window.AndroidApp) {
      const id = Number(/^\/learning\/content-files\/(\d+)\/download$/.exec(url)?.[1]);
      if (shell.openFile) return toast(shell.openFile(url, name || "", S.token) ? "正在下载，完成后自动打开" : "没有下载成功，请稍后重试");
      if (id && shell.openAttachment) return toast(shell.openAttachment(id, name, S.token) ? "正在下载，完成后自动打开" : "没有下载成功，请稍后重试");
      // WebView 不处理网页下载，由外壳交给系统；1.1.0 以前的外壳没有这个能力
      if (!id || !AndroidApp.downloadAttachment) return toast("请先更新 App 再下载");
      return toast(AndroidApp.downloadAttachment(id, name || "", S.token) ? "已开始下载，完成后在通知栏打开" : "下载没有开始，请稍后重试");
    }
    toast("正在下载");
    const href = URL.createObjectURL(await (await api(url)).blob());
    const a = Object.assign(document.createElement("a"), { href, download: name || "附件" });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(href), 60000);
  }
  async function file(ctx) {
    const id = Number(ctx.args[0]);
    if (!S.contents) { ctx.draw(navbar("", "/learn") + skeleton); await loadAll(); }
    const f = S.contents.flatMap((c) => c.files || []).find((x) => x.id === id);
    if (!f) return ctx.draw(navbar("", "/learn") + empty("附件不存在"));
    return showFile(ctx, f, `/learning/content-files/${id}`, "/learn");
  }
  async function showFile(ctx, f, base, parent) {
    const kind = viewOf(f), get = (what) => api(`${base}/${what}`), office = /\.(pptx?|docx?|xlsx?)$/i.test(f.original_name), attr = `data-act="download" data-url="${base}/download" data-name="${esc(f.original_name)}"`;
    const bar = navbar(f.original_name, parent, `<button ${attr} class="txt">${shell.openAttachment ? "其他应用" : "下载"}</button>`);
    const other = (why) => ctx.draw(`${bar}<div class="empty"><strong>${esc(f.original_name)}</strong><p>${esc(why)}</p><button class="btn" ${attr}>${shell.openAttachment ? "用其他应用打开" : "下载"}</button></div>`);
    if (kind === "none") return other("这类文件不能直接显示，可以用手机上的阅读软件打开。");
    app.className = "no-tabs";
    ctx.draw(`${bar}<p class="hint" role="status">${office ? "正在打开。第一次查看要先转换格式，可能需要半分钟。" : "正在打开"}</p>${skeleton}`);
    try {
      if (kind === "markdown") return void ctx.draw(`${bar}<div class="body-card md">${MdLite.render(await (await get("preview")).text())}</div>`);
      if (kind === "text") return void ctx.draw(`${bar}<div class="body-card"><pre class="plain">${esc((await (await get("download")).text()).slice(0, 500000))}</pre></div>`);
      if (kind === "image") {
        const url = URL.createObjectURL(await (await get("download")).blob());
        if (!ctx.live()) return URL.revokeObjectURL(url);
        cleanup = () => URL.revokeObjectURL(url);
        return void ctx.draw(`${bar}<img class="shot" src="${url}" alt="${esc(f.original_name)}">`);
      }
      await pdf(ctx, bar, await (await get("preview")).arrayBuffer());
    } catch (e) {
      if (e.auth || !ctx.live()) return;
      if (!e.status && !e.pdf) throw e; // 断网时给“重新加载”
      other(e.pdf ? "文件损坏或加了密码，不能直接显示。" : e.message);
    }
  }
  /** PDF 逐页画，只保留附近几页的画面；双指或按钮缩放，双击放大。 */
  async function pdf(ctx, bar, data) {
    const at = "/static/vendor/pdfjs/", lib = await import(at + "pdf.min.js");
    lib.GlobalWorkerOptions.workerSrc = at + "pdf.worker.min.js";
    const task = lib.getDocument({ data, cMapUrl: at + "cmaps/", cMapPacked: true, standardFontDataUrl: at + "standard_fonts/", isEvalSupported: false });
    let doc, z = 1, timer = 0;
    try { doc = await task.promise; } catch { throw Object.assign(new Error("PDF"), { pdf: true }); }
    if (!ctx.live()) return task.destroy();
    const first = (await doc.getPage(1)).getViewport({ scale: 1 });
    if (!ctx.live()) return task.destroy();
    ctx.draw(`${bar}<div class="pdf"><div>${Array.from({ length: doc.numPages }, (_, i) => `<div class="pg" data-n="${i + 1}" role="img" aria-label="第 ${i + 1} 页" style="aspect-ratio:${first.width}/${first.height}"></div>`).join("")}</div></div>
      <div class="dock" role="group" aria-label="页码与缩放"><span id="pageNo" role="status">1 / ${doc.numPages}</span><button data-act="zoom" data-k="0.8" aria-label="缩小">−</button><button data-act="zoom" data-k="1.25" aria-label="放大">＋</button></div>`);
    app.className = "no-tabs reader";
    const box = $(".pdf"), inner = box.firstElementChild, near = new Set(), done = new Map();
    async function render(el) {
      const n = Number(el.dataset.n), w = Math.min(2600, Math.round(el.clientWidth * Math.min(devicePixelRatio || 1, 2.5)));
      if (!w || Math.abs((done.get(n) || 0) - w) < 8) return;
      done.set(n, w);
      try {
        const page = await doc.getPage(n), base = page.getViewport({ scale: 1 }), v = page.getViewport({ scale: w / base.width });
        if (!near.has(el) || !el.isConnected) return done.delete(n);
        el.style.aspectRatio = `${base.width}/${base.height}`;
        const c = document.createElement("canvas"); c.width = Math.round(v.width); c.height = Math.round(v.height);
        await page.render({ canvasContext: c.getContext("2d"), viewport: v }).promise;
        if (near.has(el) && done.get(n) === w) el.replaceChildren(c); else c.width = 0;
      } catch { done.delete(n); }
    }
    const io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { near.add(e.target); render(e.target); } else { near.delete(e.target); done.delete(Number(e.target.dataset.n)); for (const c of $$("canvas", e.target)) c.width = 0; e.target.replaceChildren(); } }, { rootMargin: "900px 600px" });
    $$(".pg", box).forEach((el) => io.observe(el));
    const count = () => { const mid = innerHeight / 2, all = $$(".pg", box), end = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 4, el = end ? all.at(-1) : all.find((p) => p.getBoundingClientRect().bottom > mid); if (el) $("#pageNo").textContent = `${el.dataset.n} / ${doc.numPages}`; };
    /** 以 (x, y) 为中心缩放，手指下的内容不跑。 */
    function zoom(next, x = innerWidth / 2, y = innerHeight / 2) {
      next = Math.min(5, Math.max(1, next));
      const r = inner.getBoundingClientRect(), k = next / z, dx = x - r.left, dy = y - r.top;
      z = next; inner.style.setProperty("--z", z);
      const top = inner.getBoundingClientRect().top;
      box.scrollLeft += dx * (k - 1); scrollBy(0, dy * (k - 1) + (top - r.top));
      clearTimeout(timer); timer = setTimeout(() => near.forEach(render), 180);
    }
    let pinch = null, tap = 0;
    const span = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    box.addEventListener("touchstart", (e) => { if (e.touches.length === 2) pinch = { d: span(e), z }; }, { passive: true });
    box.addEventListener("touchmove", (e) => { if (!pinch || e.touches.length !== 2) return; e.preventDefault(); zoom((pinch.z * span(e)) / pinch.d, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2); }, { passive: false });
    box.addEventListener("touchend", (e) => { if (e.touches.length < 2) pinch = null; });
    box.addEventListener("click", (e) => { if (e.timeStamp - tap < 300) { zoom(z > 1.05 ? 1 : 2.2, e.clientX, e.clientY); tap = 0; } else tap = e.timeStamp; });
    const turned = () => { clearTimeout(timer); timer = setTimeout(() => near.forEach(render), 200); }; // 横竖屏切换后按新宽度重画
    addEventListener("resize", turned);
    addEventListener("scroll", count, { passive: true });
    acts = { zoom: (b) => zoom(z * Number(b.dataset.k)) };
    cleanup = () => { acts = {}; clearTimeout(timer); io.disconnect(); removeEventListener("scroll", count); removeEventListener("resize", turned); task.destroy(); };
  }

  /* ── 考试 ───────────────────────────────────────────── */
  function quizRow(q) {
    const meta = `${q.question_count} 题，满分 ${num(q.total_points)}`;
    let href = "", right = "", note = "";
    if (q.is_creator) { href = `#/stats/${q.id}`; right = `<span class="go quiet">${q.status === "draft" ? "编辑" : q.status === "open" ? "看进度" : q.results_released ? "看统计" : "去批阅"}</span>`; note = q.status === "draft" ? "草稿，只有你能看到" : q.status === "open" ? "答题中" : q.results_released ? "成绩已发布" : "已结束，等待批阅或发布"; }
    else if (q.my_submission) { href = `#/result/${q.id}`; if (q.results_released) { right = `<span class="val">${num(q.my_submission.total_score)} 分</span>`; note = `${when(q.my_submission.submitted_at)} 交卷`; } else note = `${when(q.my_submission.submitted_at)} 交卷，等待成绩`; }
    else if (q.status === "open") { href = `#/quiz/${q.id}`; right = `<span class="go">${draftOf(q.id) ? "继续" : "答题"}</span>`; note = `出题人 ${q.creator_name}`; }
    else note = "已结束，未参加";
    const tag = href ? `a href="${href}"` : "div";
    return `<${tag} class="row"><span class="m"><span class="h">${esc(q.title)}</span><span class="s">${meta} · ${esc(note)}</span></span>${right || (href ? ic("next") : "")}</${href ? "a" : "div"}>`;
  }
  function exam(ctx) {
    return fresh(ctx, () => {
      const g = { todo: todoQuizzes(), done: S.quizzes.filter((q) => !q.is_creator && (q.my_submission || q.status === "closed")), mine: S.quizzes.filter((q) => q.is_creator) };
      const none = { todo: ["没有待完成的考试", "新的答题活动开始后会显示在这里"], done: ["还没有参加过考试", ""], mine: ["你还没有出过题", "点右上角的加号开始出题"] }[S.examTab];
      return `<header class="top"><h1>考试</h1><a class="add" href="#/quiz/new/edit" aria-label="出题">${ic("plus")}</a></header>${segs("examTab", [["todo", "待完成", g.todo.length], ["done", "已结束", g.done.length], ["mine", "我出的", g.mine.length]])}${g[S.examTab].length ? `<div class="list">${g[S.examTab].map(quizRow).join("")}</div>` : empty(...none)}`;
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
    if (quiz.status !== "open" || quiz.is_creator || !quiz.questions.length) return ctx.draw(navbar("", "/exam") + (quiz.is_creator ? `<div class="empty"><strong>出题人不能参加自己的考试</strong><a class="btn quiet" href="#/quiz/${id}/preview">预览答题</a></div>` : empty("这场考试现在不能作答")));
    paper(ctx, { title: quiz.title, intro: quiz.description, parent: "/exam", qs: quiz.questions, key: draftKey(id), send: async (ans) => {
      const done = (msg) => { store.del(draftKey(id)); S.quizzes = null; toast(msg); go(`/result/${id}`, true); };
      try { await post(`/learning/quizzes/${id}/submissions`, { answers: quiz.questions.map((q) => ({ question_id: q.id, answer: ans[q.id] })), is_preview: false }); }
      catch (e) {
        // 已在别处交卷，或上次交卷成功但没收到回应
        if (e.status === 409 && (await getJson(`/learning/quizzes/${id}`).catch(() => null))?.my_submission) return done("答卷已经提交过");
        throw e;
      }
      done("已交卷");
    } });
  }
  /** 逐题作答：正式答题、出题人预览和历史考核共用。答案随写随存在本机，send 成功后自己负责跳转。 */
  function paper(ctx, { title, intro, parent, qs, key, send, confirm = "每人只能交卷一次，交卷后不能修改。" }) {
    const saved = store.get(key) || {}, ans = {};
    // 题目以服务端为准，草稿里已不存在的选项丢弃
    for (const q of qs) {
      const v = saved.answers?.[q.id];
      if (q.question_type === "single_choice") ans[q.id] = q.options.includes(v) ? v : null;
      else if (q.question_type === "multiple_choice") ans[q.id] = Array.isArray(v) ? v.filter((x) => q.options.includes(x)) : [];
      else ans[q.id] = typeof v === "string" ? v : "";
    }
    let at = Math.min(Math.max(0, saved.at | 0), qs.length - 1), sending = false;
    const save = () => store.set(key, { at, answers: ans });
    const missing = () => qs.filter((q) => !answered(ans[q.id]));
    const fillHint = (q) => ({ match_any: "写出任意一个答案即可", match_count: `至少写出 ${q.match_count} 项，用逗号或换行隔开`, exact: "需与答案完全一致" }[q.fill_grading_mode] || "");
    function paint(top) {
      const q = qs[at], v = ans[q.id], multi = q.question_type === "multiple_choice", choice = multi || q.question_type === "single_choice";
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar(title, parent, `<span class="n">${at + 1} / ${qs.length}</span>`)}<div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="${qs.length}" aria-valuenow="${qs.length - missing().length}" aria-label="已作答"><i style="width:${((qs.length - missing().length) / qs.length) * 100}%"></i></div>
        ${at === 0 && intro ? `<p class="hint" style="margin-top:14px;white-space:pre-wrap">${esc(intro)}</p>` : ""}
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
      if (!(await ask({ title: "确认交卷？", text: `${m.length ? `还有 ${m.length} 题没有作答。` : ""}${confirm}`, ok: "交卷", cancel: m.length ? "去补答" : "再看看" }))) { if (m.length && ctx.live()) jump(qs.indexOf(m[0])); return; }
      sending = true;
      try { await send(ans); } catch (e) { sending = false; if (!e.auth) toast(e.message + (e.status ? "" : "。答案已保存在本机")); }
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
      ${opts.length ? opts.map((o, k) => { const on = mine.includes(o), good = right?.includes(o), bad = on && (right ? !good : r.released && a.question_type === "single_choice" && a.is_correct === false); const mark = good ? "good" : bad ? "wrong" : ""; return `<div class="opt ${a.question_type === "multiple_choice" ? "multi" : ""} ${mark}" ${on && !mark ? 'aria-checked="true"' : ""}><span class="c">${LETTER[k] || k + 1}</span><span class="x">${esc(o)}${on ? `<span class="hint"> ${r.peer ? "选了这项" : "你选了这项"}</span>` : ""}</span></div>`; }).join("") + (answered(a.answer) ? "" : '<p class="hint">未作答</p>')
      : `<dl class="kv"><dt>${r.peer ? "答案" : "你的答案"}</dt><dd>${esc(ansText(a.answer))}</dd>${right?.length ? `<dt>参考答案</dt><dd>${esc(right.join("；"))}</dd>` : ""}</dl>`}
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

  /* ── 复核（管理员） ─────────────────────────────────── */
  const GATE = { review: ["待复核", "hot"], ready: ["已通过", "ok"], rejected: ["已退回", "bad"], blocked: ["检查未通过", "bad"], stale_source: ["原文已更新", ""], audit_required: ["正在自动检查", ""], superseded: ["已被修改版取代", ""] };
  const ORIGIN = { ai: "AI 生成", editor: "复核时修改" };
  const flagCount = (x) => x.flags.filter((f) => f.section).length;
  // 修改草稿存在本机，保存成功或放弃后清除。0 号为标题
  const revKey = (x) => `rev:${S.user.id}:${x.audit_id}`;
  const revOf = (x) => ({ secs: {}, notes: {}, ...store.get(revKey(x), {}) });
  const revCount = (r) => Object.keys(r.secs).length + Object.keys(r.notes).length;
  const own = (x) => /^internal:lessons\//.test(x.source_url || ""); // 团队自编课程：没有外文原文
  const zhOnly = (x) => own(x) || !!x.original; // 中文原文：只有一份正文，没有译文
  const passed = (x) => x.gate_status === "ready" && x.auto_pass; // 自动通过、还没有人看过：可以确认、修改或撤下
  const stale = (x) => x.gate_status === "stale_source" && x.auto_pass; // 原文已更新、旧译文还在读者那里：只能撤下
  const newer = (x) => (x.siblings || []).some((s) => s.document_id > x.document_id && ["audit_required", "review", "blocked", "ready"].includes(s.gate_status)); // 改过的新版本：要改就改它
  const editable = (x) => ["review", "blocked", "ready"].includes(x.gate_status) && !(x.gate_status === "ready" && newer(x)) && x.audit_id && (own(x) || !zhOnly(x));
  const gateTag = (x) => { const [t, c] = passed(x) ? ["自动通过", "ok"] : GATE[x.gate_status] || [x.gate_status, ""]; return `<span class="tag ${c}">${esc(t)}</span>`; };
  async function review(ctx) {
    const tabs = () => [["pending", "待复核", S.review?.pending_count], ...(S.review?.auto_count == null ? [] : [["auto", "自动通过", S.review.auto_count || undefined]]), ["done", "已处理"], ["all", "全部"]];
    const none = { pending: ["都复核完了", "有新的译文需要确认时会显示在这里"], auto: ["没有自动通过的文章", "在学习安排里设定门槛后，达到的译文会出现在这里"], done: ["还没有处理过的内容"], all: ["还没有内容"] };
    const item = (x) => `<a class="row" href="#/review/${x.document_id}"><span class="m"><span class="h">${esc(x.title)}</span><span class="d">${own(x) ? "团队自编课程" : zhOnly(x) ? "原文，不翻译" : esc(x.source_title)}</span><span class="tags">${S.reviewTab === "pending" && x.gate_status === "review" ? "" : gateTag(x)}${flagCount(x) ? `<span class="tag hot">${ic("flag")}${flagCount(x)} 处要核对</span>` : ""}<span class="tag">版本 ${esc(x.translation_version)}</span>${S.reviewTab !== "pending" && x.review ? `<span class="tag">${esc(x.review.reviewer)}，${when(x.review.reviewed_at)}</span>` : ""}</span></span>${ic("next")}</a>`;
    const view = (d) => `<header class="top"><h1>管理</h1></header>
      <div class="list"><a class="row" href="#/steer"><span class="lead">${ic("steer")}</span><span class="m"><span class="h">学习安排</span></span>${ic("next")}</a><a class="row" href="#/steer/plan"><span class="lead mute">${ic("server")}</span><span class="m"><span class="h">来源与备稿</span></span>${ic("next")}</a></div>
      <div class="sec"><h2>内容复核</h2></div>${segs("reviewTab", tabs())}${d === null ? skeleton : !d.configured ? empty("内容复核还没有配置", "需要系统管理员在服务器上设置 QA Learn 的地址和密钥") : d.items.length ? `<div class="list">${d.items.map(item).join("")}</div>` : empty(...none[S.reviewTab])}`;
    const tab = S.reviewTab, old = lists[S.user.id + tab];
    ctx.draw(view(old || null)); // 先显示上次的，取到新的再换
    await new Promise((r) => setTimeout(r, old || asking ? 150 : 0)); // 连续切换时只取最后停下的那一栏
    if (!ctx.live()) return;
    asking++;
    let d;
    try { d = lists[S.user.id + tab] = await getJson(`/content-review/items?status=${tab}`); } finally { asking--; }
    if (!ctx.live()) return;
    S.review = { ...S.review, ...d, items: tab === "pending" ? d.items : S.review?.items || [] };
    ctx.draw(view(d)); drawTabs("review");
    // 待复核的列表 sync 时已经取到，直接用；“已处理”再取一次
    onSync = async () => { const now = tab === "pending" ? S.review : await getJson(`/content-review/items?status=${tab}`); if (ctx.live() && now && !now.error) ctx.draw(view(now)); };
  }
  const cache = {};
  let lists = {}, asking = 0; // 复核各栏上次的内容，处理过一篇后清空
  async function loadItem(id) { return (cache[id] = await getJson(`/content-review/items/${id}`)); }
  async function reviewItem(ctx) {
    const id = Number(ctx.args[0]);
    ctx.draw(navbar("", "/review") + skeleton);
    const x = await loadItem(id);
    if (!ctx.live()) return;
    const flagged = x.sections.filter((s) => s.flags.length).map((s) => s.no), loose = [...x.errors, ...x.flags].filter((f) => !f.section && !(zhOnly(x) && f.code === "HUMAN_REVIEW"));
    let cursor = -1, timer = 0;
    const pending = (x.gate_status === "review" || passed(x) || stale(x)) && x.audit_id, can = editable(x), solo = zhOnly(x), word = own(x) ? "正文" : "译文";
    const rev = can ? revOf(x) : { secs: {}, notes: {} }, n = revCount(rev);
    const pair = (s) => {
      const same = solo || s.source.trim() === s.target.trim(), hot = s.flags.length;
      const zh = `<div class="md">${MdLite.render(rev.secs[s.no] ?? s.target)}</div>`, en = `<div class="md" lang="en">${MdLite.render(s.source)}</div>`;
      return `<section class="pair ${hot ? "flagged" : ""}" id="s${s.no}"><div class="no">${s.no}${same && !solo ? "<span>与原文一致</span>" : ""}${rev.secs[s.no] !== undefined ? '<span class="tag ok">已修改</span>' : ""}${hot ? `<span class="tag hot">${ic("flag")}${esc(s.flags.map((f) => f.label).join("、"))}</span>` : ""}</div>
        ${same || S.mode === "zh" ? zh : S.mode === "en" ? en : `${zh}<div class="src">${en}</div>`}${hot ? `<p class="why">${s.flags.map((f) => esc(f.hint)).join("<br>")}</p>` : ""}${can && (solo || S.mode !== "en") && (own(x) || !(same && /^\s*(```|~~~)/.test(s.source))) ? `<a class="fix" href="#/review/${id}/edit/${s.no}">修改这一段</a>` : ""}</section>`;
    };
    const url = /^https?:\/\//i.test(x.source_url || "") ? x.source_url : "";
    const paint = () => {
      app.className = "no-tabs" + (pending || n ? " has-actions" : "");
      ctx.draw(`${navbar("", "/review", flagged.length ? `<button data-act="flag" style="display:flex;align-items:center;gap:4px;padding:0 12px;color:var(--accent-ink);font-size:15px">${ic("flag")}${flagged.length} 处标记</button>` : "")}
        <article class="art">${gateTag(x)}${tip(passed(x) ? "发现问题可以修改，或直接退回，已经推送的会马上撤下。" : x.gate_status === "ready" && x.review && can ? "已经通过的译文也可以再改。改完要重新复核，通过之前读者看到的还是这一版。" : "")}<h1>${esc(rev.secs[0] ?? x.title)}</h1>${can ? `<a class="fix" href="#/review/${id}/edit/0">修改标题</a>` : ""}${solo ? `<p class="by">${own(x) ? "团队自编课程" : "原文，未翻译"}</p>` : `<p class="by" lang="en">${esc(x.source_title)}</p>`}<p class="by">${esc([own(x) ? "" : x.source_author, when(x.published_at), `版本 ${x.translation_version}`].filter(Boolean).join(" · "))}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看原文</a>` : ""}</p></article>
        ${x.review ? `<div class="notice ${x.review.decision === "allow" ? "ok" : "bad"}">${ic(x.review.decision === "allow" ? "check" : "x")}<div><strong>${esc(x.review.reviewer)} ${x.review.decision === "allow" ? "已通过" : "已退回"}</strong>，${when(x.review.reviewed_at)}<br>${esc(x.review.reason)}</div></div>` : ""}
        ${passed(x) ? `<div class="notice ok">${ic("check")}<div><strong>已自动通过</strong>，${when(x.auto_pass.passed_at)}<br>评分 ${num(x.auto_pass.score)}（门槛 ${num(x.auto_pass.min_score)}），自动检查标出 ${num(x.auto_pass.marks)} 处。还没有人看过。</div></div>` : ""}
        ${x.gate_status === "stale_source" ? `<div class="notice">${ic("flag")}<div>${stale(x) ? "原文已经更新，这份自动通过的旧译文仍可能在读者那里。需要的话可以退回，会马上撤下。" : "原文已经更新，这份译文不再需要复核。"}</div></div>` : ""}
        ${x.errors.length ? `<div class="notice bad">${ic("x")}<div>自动检查发现错误，不能直接通过。请修改标出的段落，或退回重新翻译。</div></div>` : ""}
        ${x.gate_status === "audit_required" ? `<div class="notice">${ic("review")}<div>正在自动检查，约一分钟后可以复核，页面会自动更新。</div></div>` : ""}
        ${x.revised_by ? `<p class="hint">${esc(x.revised_by)} 在上一版基础上修改</p>` : ""}
        ${x.superseded_by ? `<div class="notice">${ic("flag")}<div>这一版已被修改。</div><a class="btn quiet" href="#/review/${x.superseded_by}">看最新版</a></div>` : ""}
        ${loose.length ? `<div class="notice">${ic("flag")}<div>${loose.map((f) => `<strong>${esc(f.label)}</strong>：${esc(f.hint)}`).join("<br>")}</div></div>` : ""}
        ${(x.siblings || []).map((s) => `<div class="notice" style="background:var(--sunken);color:var(--soft)"><div>同一篇文章还有译文 ${esc(s.translation_version)}（${esc((GATE[s.gate_status] || [s.gate_status])[0])}），两份分别复核。</div><a class="btn quiet" style="background:var(--surface)" href="#/review/${s.document_id}">查看</a></div>`).join("")}
        <div style="height:6px"></div>${solo ? "" : segs("mode", [["pair", "对照"], ["zh", "只看译文"], ["en", "只看原文"]])}<div>${x.sections.map(pair).join("")}</div>
        ${x.term_notes?.length ? `<div class="sec"><h2>术语注释</h2><span>编辑加注，非原文</span></div><div class="list">${x.term_notes.map((t, i) => { const v = { ...t, ...rev.notes[i] }, inner = `<span class="m"><span class="h">${esc(v.zh)}<small lang="en">${esc(t.en)}</small></span><span class="s">${esc(v.note) || "暂无注释"}</span>${rev.notes[i] ? '<span class="tags"><span class="tag ok">已修改</span></span>' : ORIGIN[t.origin] ? `<span class="tags"><span class="tag">${ORIGIN[t.origin]}</span></span>` : ""}</span>`; return can ? `<a class="row term" href="#/review/${id}/note/${i}">${inner}${ic("next")}</a>` : `<div class="row term">${inner}</div>`; }).join("")}</div>` : ""}
        ${n ? `<div class="actions"><div><button class="btn line" data-act="drop">放弃修改</button><button class="btn" data-act="saveRev">保存 ${n} 处修改</button></div></div>` : pending ? `<div class="actions"><div><a class="btn line" href="#/review/${id}/reject">退回</a>${stale(x) ? "" : `<a class="btn" href="#/review/${id}/allow">通过</a>`}</div></div>` : ""}`);
      if (x.term_notes?.length) { const notes = x.term_notes.map((t, i) => ({ ...t, ...rev.notes[i] })); for (const el of $$(".pair .md")) markTerms(el, notes, el.lang === "en" ? "en" : "zh"); }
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
    acts.term = (b) => showTerm(b, { ...x.term_notes[b.dataset.i], ...rev.notes[b.dataset.i] });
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
    ctx.draw(`${navbar(note ? "修改术语注释" : no ? `修改第 ${no} 段` : "修改标题", parent, "", note ? "改译法不会自动替换正文，正文里的词要逐段修改。" : no ? "星号、反引号和方括号是排版标记，请保留原有的数量和链接地址。" : "")}
      ${note ? `<p class="by" lang="en" style="margin:10px 0 16px">${esc(t.en)}</p><label class="field">译法<input id="zh" maxlength="40" value="${esc(old.zh)}"></label><label class="field">注释<textarea class="inp" id="txt" rows="5" maxlength="300">${esc(old.note)}</textarea></label>`
      : `${own(x) ? "" : `<div class="body-card md peek" lang="en" tabindex="0" aria-label="原文">${no ? MdLite.render(s.source) : esc(x.source_title)}</div>`}<textarea class="inp" id="txt" rows="${no ? 9 : 3}" maxlength="${no ? 40000 : 300}" aria-label="译文">${esc(old)}</textarea>`}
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
  const OWN_REASONS = { allow: ["内容准确，适合当前基础", "例子贴近我们的工作"], reject: ["难度不合适", "例子需要修改", "有内容写错"] };
  const ZH_REASONS = { allow: ["内容准确，适合推送", "适合当前基础"], reject: ["难度不合适", "内容过时", "有内容写错"] };
  async function decide(ctx) {
    const id = Number(ctx.args[0]), kind = ctx.args[1], allow = kind === "allow";
    const x = cache[id] || (ctx.draw(navbar("", `/review/${id}`) + skeleton), await loadItem(id));
    if (!ctx.live()) return;
    if (!(x.gate_status === "review" || passed(x) || (stale(x) && !allow)) || !x.audit_id) return go(`/review/${id}`, true);
    let sending = false;
    const thing = zhOnly(x) ? "这篇文章" : "这份译文", reasons = (own(x) ? OWN_REASONS : zhOnly(x) ? ZH_REASONS : REASONS)[kind];
    ctx.draw(`${navbar("", `/review/${id}`)}<article class="art"><h1>${allow ? "通过" : "退回"}${thing}</h1><p class="by">${esc(x.title)}，版本 ${esc(x.translation_version)}</p></article>
      <div class="sec"><h2>${allow ? "通过的依据" : "退回的原因"}</h2><span>必填</span></div><div class="chips">${reasons.map((r) => `<button data-act="chip" aria-pressed="false">${r}</button>`).join("")}</div>
      <textarea class="inp" id="why" rows="4" maxlength="1000" placeholder="可以点选上面的常用说法，也可以自己写" aria-label="理由"></textarea>
      <p class="hint">${allow ? "通过后进入每日文章的排期，到时会发布给团队。" : `退回后${thing}不会被使用${x.auto_pass ? "，已经推送的会马上撤下" : ""}。`}结论保存后不能修改。</p><p class="err" role="alert"></p>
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
        delete cache[id]; S.review = null; lists = {};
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
        <div class="sec"><h2>设置</h2></div><div class="list">${shell.setReminder ? `<div class="row tipped"><span class="lead mute">${ic("bell")}</span><span class="m"><span class="h">每日文章提醒${tip(`有新文章时在本机提醒，每天最多一次。${isAdmin() ? "有需要处理的告警时也会提醒。" : ""}`)}</span></span><button role="switch" aria-checked="${!!shell.reminderOn()}" aria-label="每日文章提醒" data-act="remind"><span class="switch" aria-hidden="true"></span></button></div>` : ""}${window.AndroidApp ? `<button class="row" data-act="server"><span class="lead mute">${ic("server")}</span><span class="m"><span class="h">服务器地址</span><span class="s">${esc(location.host)}</span></span>${ic("next")}</button>` : ""}<button class="row" data-act="logout"><span class="lead mute">${ic("exit")}</span><span class="m"><span class="h">退出登录</span></span></button></div>${shell.version ? `<p class="hint" style="text-align:center;margin-top:20px">版本 ${esc(shell.version())}</p>` : ""}`;
    });
  }

  /* ── 点击分发 ───────────────────────────────────────── */
  let acts = {};
  const common = {
    topicGo: (b) => $(`#topic${b.dataset.id}`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }),
    back: (b) => back(b.dataset.to), reload: () => route(),
    remind: (b) => { const on = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", on); shell.setReminder(on, S.token); }, boot: () => boot(), server: () => window.AndroidApp?.openSettings(),
    seg: (b) => { S[b.dataset.key] = b.dataset.v; app.dataset.k = path(); route(); },
    mine: () => { S.learnMine = !S.learnMine; app.dataset.k = path(); route(); },
    download: (b) => download(b.dataset.url || contentFile(b.dataset.id), b.dataset.name).catch((e) => { if (!e.auth) toast(e.message); }),
    // 只清本机登录：/auth/logout 会连网页端会话一起注销
    logout: async () => { if (await ask({ title: "退出登录？", text: "没有交卷的答案会保留在这台手机上。", ok: "退出", danger: true })) signOut(); },
  };
  app.addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (b && !b.disabled) (acts[b.dataset.act] || common[b.dataset.act])?.(b); });
  // 软键盘弹出时外壳不一定会缩小页面，把输入框移到上半屏
  app.addEventListener("focusin", (e) => { if (e.target.matches("textarea")) setTimeout(() => e.target.isConnected && e.target.getBoundingClientRect().top > innerHeight * 0.4 && scrollBy(0, e.target.getBoundingClientRect().top - innerHeight * 0.25), 250); });

  /** 外壳回报通知权限的结果。 */
  window.onReminder = (on) => { $("[data-act=remind]")?.setAttribute("aria-checked", !!on); toast(on ? "有新文章时会提醒你" : "通知权限没有打开，请在系统设置里允许"); };

  /* ── 管理功能在 mobile-manage.js，用这里的基础能力，登记自己的页面 ── */
  const manage = window.MobileManage({
    S, $, $$, app, shell, store, esc, ic, num, when, size, ansText, api, getJson, send, post, failText, toast, ask, menu, go, back, route, navbar, tip, segs, empty, skeleton, link, plus,
    TYPE, DIFF, LETTER, answered, isAdmin, loadAll, loadHealth, quizRow, quizzesOf, answerCard, showFile, viewOf, download, contentFile, paper, redrawTabs: () => activeTab() && drawTabs(activeTab()),
    /** 登记当前页面的点击、输入处理和离开时的清理；sync 在有新内容或下拉刷新时调用。 */
    page({ on = {}, input = null, change = null, leave = null, sync: again = null }) { acts = on; app.oninput = input; app.onchange = change; onSync = again; cleanup = () => { acts = {}; app.oninput = app.onchange = null; leave?.(); }; },
  });
  routes.push(...manage.routes);
  Object.assign(common, manage.common);
  boot();
})();
