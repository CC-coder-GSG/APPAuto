/**
 * 学习 App 的管理功能：学习安排、课程与资料、出题与批阅、分享码、历史主题与考核。
 *
 * - 规则和文案与网页端学习中心一致，权限由服务端判断，这里只决定显示什么。
 * - 写操作同一时间只发一个；带版本号的设置被别人先改过时不覆盖，先载入最新。
 * - 填到一半的题目和课程存在本机，保存成功或放弃后清除。
 */
window.MobileManage = function (M) {
  "use strict";
  const { S, $, $$, app, shell, store, esc, ic, num, when, size, ansText, api, getJson, send, post, toast, ask, menu, go, back, route, navbar, tip, segs, empty, skeleton, link, plus, TYPE, DIFF, LETTER, answered, page } = M;
  const uid = () => S.user.id;
  const opts = (items, cur) => items.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? "selected" : ""}>${esc(t)}</option>`).join("");
  const pickRow = (id, label, items, cur, off, hint = "") => `<label class="row pick" for="${id}"><span class="m"><span class="h">${label}${tip(hint)}</span></span><select id="${id}" aria-label="${label}" ${off ? "disabled" : ""}>${opts(items, cur)}</select></label>`;
  /** 开关行。按钮铺满整行，说明图标叠在上面，点图标不会拨动开关。 */
  const flip = (key, on, label, hint = "", act = "flip", off = false) => `<div class="row tipped"><span class="m"><span class="h">${label}${tip(hint)}</span></span><button type="button" role="switch" aria-checked="${!!on}" aria-label="${label}" data-act="${act}" data-k="${key}" ${off ? "disabled" : ""}><span class="switch" aria-hidden="true"></span></button></div>`;
  const tagOf = ([t, c]) => `<span class="tag ${c}">${esc(t)}</span>`;
  /** 提交期间按钮变灰，返回结果；失败时说明原因并恢复按钮。 */
  let busy = false;
  /** 输入框随内容变高。 */
  const grow = (t) => { t.style.height = "auto"; t.style.height = Math.min(320, t.scrollHeight + 2) + "px"; };
  async function run(b, job) {
    if (busy) { toast("上一步还没有完成，请稍等"); return undefined; }
    busy = true; if (b) b.disabled = true;
    try { return await job(); } catch (e) { if (!e.auth) toast(e.message); return undefined; } finally { busy = false; if (b?.isConnected) b.disabled = false; }
  }

  /* ═══ 学习安排 ═══ */
  const LV = (n) => DIFF[n] || "未分级", ALL = [1, 2, 3, 4, 5], P = window.PushPlan, W = window.SimilarPairs;
  const STAGE = { ready: ["可发布", "ok"], review: ["待复核", "hot"], checking: ["自动检查中", ""], translating: ["翻译中", ""], queued: ["待翻译", ""], new: ["未翻译", ""], blocked: ["检查未通过", "bad"], original: ["中文原文", ""] };
  const st = { d: null, topic: 0, f: null, ids: [], from: "", way: null, auto: null, sim: null };
  const topicOf = (id) => st.d?.topics.find((t) => t.id === id);
  /** 书籍板块先按书分，再看一本书的各节。旧版 QA Learn 没有 books，照旧按文章列。 */
  const B = window.BookPlan, shelf = (id) => id === B.HOME && Array.isArray(st.d?.books);
  /** 书籍看有没有书，章节全排完了也能加篇数。 */
  const stocked = (t) => (shelf(t.id) ? st.d.books.length > 0 : t.total > 0);
  const canPick = (t) => (shelf(t.id) ? esc(B.way(st.d, t.active)) : t.total ? `可选 ${Number(t.fit)} 篇` : "还没有文章");
  const dirOf = (tid, id) => topicOf(tid)?.options.find((o) => o.id === id)?.name;
  const label = (x) => x.title_zh || x.title;
  const dots = (n) => `<span class="lv" aria-hidden="true">${ALL.map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</span>`;
  const facts = (x, more = []) => [LV(x.level), ...more, dirOf(x.topic_id, x.direction_id), x.source, x.minutes ? `约 ${Number(x.minutes)} 分钟` : ""].filter(Boolean).map(esc).join(" · ");
  const loadSteer = async () => (st.d = await getJson("/learning-steer"));
  /** 学习安排各页的开头：取数据；不支持或没配置时说明原因并返回 false。 */
  async function need(ctx, title, parent) {
    if (!st.d) { ctx.draw(navbar(title, parent) + skeleton); await loadSteer(); }
    if (!ctx.live()) return false;
    if (st.d.supported) return true;
    ctx.draw(navbar(title, parent) + empty(st.d.configured ? "QA Learn 还没有升级到支持学习安排的版本" : "还没有配置 QA Learn"));
    st.d = null;
    return false;
  }
  /** 写操作后一律以服务端为准重新取排期。 */
  async function steerWrite(b, job, said) {
    let ok = false;
    await run(b, async () => { try { const r = await (await job()).json(); ok = said(r); } finally { await loadSteer().catch(() => {}); } });
    if (ok) toast(ok);
    return !!ok;
  }
  /** 每日推送、AI 出题的总开关：先说清后果，确认了才拨。 */
  async function power(b, name, label, on, [title, text]) {
    if (!(await ask({ title, text, ok: on ? "打开" : "关闭" }))) return false;
    return steerWrite(b, () => send("PUT", "/learning-steer/switch", { name, on }), () => `${label}已${on ? "打开" : "关闭"}`);
  }
  const queueRow = (x, i) => `<div class="row two"><a href="#/steer/read/${x.article_id}"><span class="lead mute n">${i + 1}</span><span class="m"><span class="h">${esc(label(x))}</span><span class="s">${facts(x, st.d.calendar ? [] : [topicOf(x.topic_id)?.name])}</span><span class="tags">${tagOf(x.stage === "ready" && x.auto ? ["自动通过", "ok"] : STAGE[x.stage] || [x.stage, ""])}<span class="tag">${x.picked_by ? `${esc(x.picked_by)} 指定` : "系统自动选"}</span></span></span></a><button class="more" data-act="queue" data-id="${x.id}" aria-label="调整：${esc(label(x))}">${ic("more")}</button></div>`;
  /** 五周日历：每格是日期、当天几篇；点进去按板块加减。 */
  function calendar(d) {
    const cell = (x, i) => { const n = P.total(x.slots); return `<a href="#/steer/day/${x.day}" class="${n ? "" : "off"} ${x.own ? "own" : ""}" aria-label="${P.name(x.day)}，${n ? `${n} 篇` : "不推"}，${esc(P.why(x))}"><b>${P.date(x.day)}</b><span>${n ? `${n} 篇` : x.name && !x.work ? esc(x.name) : "不推"}</span>${!i ? "<i>今天</i>" : P.date(x.day) === 1 ? `<i>${P.month(x.day)}月</i>` : ""}</a>`; };
    return `<div class="cal"><div class="w" aria-hidden="true">${[...P.WEEK].map((w) => `<span>${w}</span>`).join("")}</div><div class="g">${"<i></i>".repeat(P.weekday(d.calendar[0].day) - 1)}${d.calendar.map(cell).join("")}</div></div>`;
  }
  /** 一个板块一行，右边加减篇数。 */
  const slotRow = (t, n, sum, hint) => `<div class="row"><span class="m"><span class="h">${esc(t.name)}</span><span class="s">${hint}</span></span><span class="step"><button data-act="slot" data-id="${t.id}" data-d="-1" ${n ? "" : "disabled"} aria-label="${esc(t.name)}减一篇">−</button><b aria-live="polite">${n}</b><button data-act="slot" data-id="${t.id}" data-d="1" ${n < P.MAX && sum < P.DAY_MAX && (stocked(t) || n) ? "" : "disabled"} aria-label="${esc(t.name)}加一篇">+</button></span></div>`;
  const queueHtml = (d) => (!d.calendar ? `<div class="list">${d.queue.map(queueRow).join("")}</div>` : P.groups(d.queue, d.calendar, d.topics).map((g) => `<div class="day"><b>${g.day ? P.name(g.day) : "还没有排到日子"}</b><span>${g.day ? `${g.count} 篇，约 ${g.sum} 分钟${g.lack ? `，还差 ${g.lack} 篇` : ""}` : "板块最近没有安排"}</span></div><div class="list">${g.topics.map((t) => `<div class="kind">${esc(topicOf(t.id)?.name)}</div>${t.items.map(queueRow).join("")}`).join("")}</div>`).join(""));
  const autoNow = (a) => (a.score === null ? "未开启，每篇都等你复核" : `评分 ${num(a.score)} 以上，自动检查${a.marks ? `最多标出 ${num(a.marks)} 处` : "一处都没有标出"}`);
  function wayText(t) {
    if (!t.active) return "已暂停，系统不会自动选这个板块";
    const only = t.directions.map((i) => dirOf(t.id, i)).filter(Boolean);
    return [t.level_min === 1 && t.level_max === 5 ? "难度不限" : t.level_min === t.level_max ? `只推${LV(t.level_min)}` : `${LV(t.level_min)}到${LV(t.level_max)}`, only.length ? `只推${only.join("、")}` : "方向不限", t.allow_code ? "" : "不要需要懂代码的"].filter(Boolean).join("，");
  }
  async function steer(ctx) {
    if (st.d) paint();
    else if (!(await need(ctx, "学习安排", "/review"))) return;
    function paint() {
      const d = st.d, g = d.grading, n = (...k) => d.queue.filter((x) => k.includes(x.stage)).length, wait = n("review", "blocked"), work = n("checking", "translating", "queued");
      const next = d.calendar?.find((y) => P.left(y));
      ctx.draw(`${navbar("学习安排", "/review", "", d.enabled ? "" : "每日推送还没有开启，可以先排好顺序，系统会照常翻译。")}
        <div class="figures"><div><b>${d.enabled ? esc(d.publish_at) : "未开启"}</b><span>${d.enabled ? (next ? `下次 ${P.month(next.day)}月${P.date(next.day)}日` : "推送时间") : "每日推送"}</span></div><div><b>${n("ready")}</b><span>篇可发布</span></div>${wait ? `<a href="#/review"><b>${wait}</b><span>篇等你复核</span></a>` : `<div><b>${work}</b><span>篇在翻译</span></div>`}</div>
        <div class="list">${"late" in d ? flip("push", d.enabled, "每日推送", "", "power") : ""}${d.calendar ? `<a class="row" href="#/steer/week"><span class="m"><span class="h">每周安排</span><span class="s">${`${P.weekText(d.week)}，节假日不推`}</span></span>${ic("next")}</a>` : ""}${d.auto ? `<a class="row" href="#/steer/auto"><span class="m"><span class="h">自动通过</span><span class="s">${esc(autoNow(d.auto))}</span></span>${ic("next")}</a>` : ""}
          ${d.auto?.unseen ? `<button class="row" data-act="unseen"><span class="m"><span class="h">${Number(d.auto.unseen)} 篇自动通过的还没人看过</span></span>${ic("next")}</button>` : ""}
          ${d.similar ? `<a class="row" href="#/steer/similar"><span class="m"><span class="h">疑似重复</span><span class="s">${esc(W.trouble(d.similar) || W.rule(d.similar))}</span></span>${d.similar.pending ? `<span class="val">${num(d.similar.pending)} 组</span>` : ""}${ic("next")}</a>` : ""}
          ${d.gaps ? `<a class="row" href="#/steer/sent"><span class="m"><span class="h">推送过的文章</span></span>${ic("next")}</a><a class="row" href="#/steer/quiz"><span class="m"><span class="h">AI 出题</span></span>${ic("next")}</a><a class="row" href="#/steer/books"><span class="m"><span class="h">书籍</span></span>${ic("next")}</a>` : ""}
          <div class="row"><span class="m"><span class="h">AI 分级</span><span class="s">${g.paused ? `已暂停：${esc(g.paused)}` : !g.waiting ? "全部完成" : g.enabled ? `还有 ${Number(g.waiting)} 篇在排队` : `还有 ${Number(g.waiting)} 篇，AI 分级未开启`}</span></span><span class="val">${Number(g.graded)} / ${g.graded + g.waiting}</span></div></div>
        ${d.gaps?.length ? `<div class="sec"><h2>各板块准备情况${tip("到推送时还没准备好的板块，当天就不推，其他板块照常。")}</h2></div><div class="list">${d.gaps.map((g) => { const [t, c, why] = P.gap(g); return `<a class="row" href="#${g.reviewing && c === "bad" ? "/review" : `/steer/topic/${Number(g.topic_id)}`}"><span class="m"><span class="h">${esc(topicOf(g.topic_id)?.name)}</span><span class="s">${P.name(g.day)}，${esc(why)}</span></span>${tagOf([t, c])}${ic("next")}</a>`; }).join("")}</div>` : ""}
        ${d.calendar ? `<div class="sec"><h2>推送日历${tip("点某一天可以单独安排。")}</h2></div>${calendar(d)}` : ""}
        <div class="sec"><h2>接下来推送</h2><span>${d.queue.length} 篇</span></div>
        ${d.queue.length ? queueHtml(d) : empty("还没有排任何文章", "从下面的板块里选一篇")}
        <div class="sec"><h2>挑选文章</h2></div>
        <div class="list">${d.topics.map((t) => `<a class="row" href="#/steer/topic/${t.id}"><span class="m"><span class="h">${esc(t.name)}</span><span class="s">${esc(shelf(t.id) ? B.way(d, t.active) : wayText(t))}</span></span><span class="val">${!t.active ? "已暂停" : shelf(t.id) ? `${d.books.length} 本` : t.total ? `${t.fit} 篇` : "暂无"}</span>${ic("next")}</a>`).join("")}</div>`);
    }
    const again = async () => { await loadSteer(); if (ctx.live()) paint(); };
    page({
      sync: again,
      on: {
        unseen: () => { S.reviewTab = "auto"; go("/review"); },
        power: async (b) => { if (await power(b, "push", "每日推送", !st.d.enabled, P.power(st.d, !st.d.enabled)) && ctx.live()) { paint(); $("[data-act=power]")?.focus({ preventScroll: true }); } },
        queue: async (b) => {
          const q = st.d.queue, x = q.find((y) => y.id === Number(b.dataset.id)), mine = q.filter((y) => y.topic_id === x.topic_id).map((y) => y.id), i = mine.indexOf(x.id), last = mine.length - 1;
          const k = await menu(label(x), [i > 0 && ["up", "提前一篇"], i > 0 && ["top", "这个板块里最先推"], i < last && ["down", "推后一篇"], i < last && ["end", "这个板块里最后推"], ["read", "先看全文"], ["drop", "移出", "系统不会再自动选它，需要时可以重新指定", "bad"]]);
          if (!k || !ctx.live()) return;
          if (k === "read") return go(`/steer/read/${x.article_id}`);
          if (k === "drop") await steerWrite(null, () => send("DELETE", `/learning-steer/queue/${x.id}`), () => "已移出，需要时可以重新指定");
          else {
            const next = [...mine]; next.splice(i, 1); next.splice(k === "up" ? i - 1 : k === "down" ? i + 1 : k === "top" ? 0 : next.length, 0, x.id);
            const ids = q.map((y) => (y.topic_id === x.topic_id ? next.shift() : y.id)); // 只动这个板块占的位置，别的板块不变
            await steerWrite(null, () => send("PUT", "/learning-steer/queue", { ids, base: q.map((y) => y.id) }), () => "顺序已更新");
          }
          if (ctx.live()) paint();
        },
      },
    });
    st.ids = []; st.from = "";
    if (st.d) paint();
    await again();
  }
  /** 某一天：各板块几篇。填到一半被别人改过时不覆盖，先载入最新。 */
  async function steerDay(ctx) {
    const day = ctx.args[0];
    if (!(await need(ctx, "", "/steer"))) return;
    const now = () => st.d.calendar?.find((x) => x.day === day);
    if (!now()) return go("/steer", true);
    let e = null;
    const paint = () => {
      const d = st.d, x = now(), slots = e?.slots || x.slots, sum = P.total(slots), dirty = e && !P.same(e.slots, x.slots), moved = e && e.ver !== x.version, done = P.total(x.done), mine = d.queue.filter((q) => q.day === day), skip = dirty ? [] : P.skipped(x, d.topics);
      ctx.draw(`${navbar(P.name(day), "/steer")}<p class="hint" style="margin:4px 0 14px">${esc(P.why(x))}${x.own && x.set_by ? `，${esc(x.set_by)} 设定` : ""}${done ? `。已经推了 ${done} 篇${tip("减少篇数不会撤回已经推送的文章。")}` : ""}</p>
        ${skip.length ? `<div class="notice">${ic("flag")}<div>到推送时间还没准备好，已跳过：${skip.map((t) => `${esc(t.name)} ${t.lack} 篇`).join("、")}</div><button class="btn quiet" data-act="late">现在补推</button></div>` : ""}
        ${moved ? '<p class="err" role="alert">你修改期间，别人改过这一天</p><button class="btn quiet wide" data-act="reset" style="margin:8px 0 14px">载入最新安排</button>' : ""}
        <div class="list">${d.topics.map((t) => { const n = Number(slots[t.id]) || 0, have = mine.filter((q) => q.topic_id === t.id).length + (Number(x.done[t.id]) || 0); return slotRow(t, n, sum, !stocked(t) ? "还没有文章" : x.closed?.[t.id] && !dirty ? `推了 ${Number(x.closed[t.id].sent)} 篇` : n && !dirty ? (have >= n ? "文章已排好" : shelf(t.id) ? B.later(d, x.day) : `已排 ${have} 篇，还差 ${n - have} 篇`) : canPick(t)); }).join("")}</div>
        <p class="hint" style="margin:10px 4px 0">${sum ? `这天共 ${sum} 篇${sum >= P.DAY_MAX ? "，最多 10 篇" : ""}` : "这天不推送"}</p>
        ${dirty ? `<div class="btns"><button class="btn quiet" data-act="reset">取消</button><button class="btn" data-act="save" ${moved ? "disabled" : ""}>保存</button></div>` : `<div class="btns">${x.own ? '<button class="btn quiet" data-act="week">恢复每周安排</button>' : ""}${sum ? '<button class="btn quiet" data-act="off">这天不推</button>' : ""}</div>`}
        ${mine.length ? `<div class="sec"><h2>这天的文章</h2><span>${mine.length} 篇</span></div><div class="list">${mine.map((q) => `<a class="row" href="#/steer/read/${q.article_id}"><span class="m"><span class="h">${esc(label(q))}</span><span class="s">${facts(q, [topicOf(q.topic_id)?.name])}</span></span>${ic("next")}</a>`).join("")}</div>` : ""}`);
    };
    const save = async (b, slots, version, done) => {
      if (await steerWrite(b, () => send("PUT", `/learning-steer/days/${day}`, { slots, version }), () => (done ? done : slots === null ? "已恢复每周安排" : P.total(slots) ? `这天推 ${P.total(slots)} 篇，已保存` : "这天不推送"))) e = null;
      if (ctx.live()) { if (now()) paint(); else go("/steer", true); }
    };
    page({
      sync: async () => { await loadSteer(); if (ctx.live()) { if (now()) paint(); else go("/steer", true); } },
      on: {
        slot: (b) => { if (busy) return; const x = now(), cur = e || { slots: x.slots, ver: x.version }, id = b.dataset.id, d = b.dataset.d; e = { ...cur, slots: P.put(cur.slots, id, (Number(cur.slots[id]) || 0) + Number(d)) }; paint(); $(`[data-act=slot][data-id="${id}"][data-d="${d}"]`)?.focus(); },
        reset: () => { if (busy) return; e = null; paint(); }, save: (b) => save(b, e.slots, e.ver), off: (b) => save(b, {}, now().version), late: (b) => save(b, now().slots, now().version, "几分钟内会补推已准备好的文章"), week: (b) => save(b, null, now().version),
      },
    });
    st.ids = [];
    paint();
  }
  /** 每周安排：先选星期几，再按板块加减。 */
  async function steerWeek(ctx) {
    if (!(await need(ctx, "每周安排", "/steer"))) return;
    if (!st.d.calendar) return go("/steer", true);
    const draft = () => ({ week: structuredClone(st.d.week), ver: st.d.week_version });
    let e = draft(), k = 1;
    const paint = () => {
      const d = st.d, moved = e.ver !== d.week_version, slots = e.week[k] || {}, sum = P.total(slots), dirty = [1, 2, 3, 4, 5, 6, 7].some((i) => !P.same(e.week[i], d.week[i]));
      ctx.draw(`${navbar("每周安排", "/steer", "", `法定节假日自动不推，单独安排过的日子不受影响。${d.week_set_by ? `现在的安排由 ${d.week_set_by} 设定。` : ""}`)}
        ${moved ? '<p class="err" role="alert">你填写期间，别人改过每周安排</p><button class="btn quiet wide" data-act="reset" style="margin:8px 0 14px">载入最新安排</button>' : ""}
        <div class="wk" role="group" aria-label="星期">${[1, 2, 3, 4, 5, 6, 7].map((i) => { const n = P.total(e.week[i]); return `<button data-act="wd" data-k="${i}" aria-pressed="${i === k}" aria-label="周${P.WEEK[i - 1]}，${n ? `${n} 篇` : "不推"}"><span>${P.WEEK[i - 1]}</span><b>${n || "休"}</b></button>`; }).join("")}</div>
        <div class="sec"><h2>周${P.WEEK[k - 1]}</h2><span>${sum ? `共 ${sum} 篇${sum >= P.DAY_MAX ? "，最多 10 篇" : ""}` : "不推送"}</span></div>
        <div class="list">${d.topics.map((t) => slotRow(t, Number(slots[t.id]) || 0, sum, canPick(t))).join("")}</div>
        ${sum ? '<button class="btn quiet wide" data-act="copy" style="margin-top:12px">周一到周五都这样推</button>' : ""}
        <div class="btns"><button class="btn quiet" data-act="reset" ${dirty ? "" : "disabled"}>取消修改</button><button class="btn" data-act="save" ${dirty && !moved ? "" : "disabled"}>保存</button></div>`);
    };
    page({
      sync: async () => {
        const old = st.d.week; // 刷新期间可能又改了，回来后再比
        await loadSteer();
        if (!ctx.live()) return;
        if (!st.d.calendar) return go("/steer", true);
        if ([1, 2, 3, 4, 5, 6, 7].every((i) => P.same(e.week[i], old[i]))) e = draft();
        paint();
      },
      on: {
        wd: (b) => { k = Number(b.dataset.k); paint(); $(`[data-act=wd][data-k="${k}"]`)?.focus(); },
        slot: (b) => { if (busy) return; const { id, d } = b.dataset; e.week[k] = P.put(e.week[k], id, (Number(e.week[k]?.[id]) || 0) + Number(d)); paint(); $(`[data-act=slot][data-id="${id}"][data-d="${d}"]`)?.focus(); },
        copy: () => { if (busy) return; for (const i of [1, 2, 3, 4, 5]) e.week[i] = { ...e.week[k] }; paint(); toast("周一到周五已改成一样，保存后生效"); },
        reset: () => { if (busy) return; e = draft(); paint(); },
        save: async (b) => { if (await steerWrite(b, () => send("PUT", "/learning-steer/week", { week: e.week, version: e.ver }), () => "每周安排已保存")) { if (ctx.live()) go("/steer", true); } else if (ctx.live()) paint(); },
      },
    });
    paint();
  }
  const autoDraft = () => { const a = st.d.auto; return { on: a.score !== null, score: a.score ?? 85, marks: a.marks, ver: String(st.d.version) }; };
  async function steerAuto(ctx) {
    st.d = null;
    if (!(await need(ctx, "自动通过", "/steer"))) return;
    if (!st.d.auto) return go("/steer", true);
    let e = autoDraft();
    const list = (base, v) => [...new Set([...base, v])].sort((a, b) => a - b), line = (x) => `<div class="row"><span class="m"><span class="h">${esc(x.title)}</span><span class="s">评分 ${num(x.score)}，标出 ${num(x.marks)} 处</span></span></div>`;
    function paint() {
      const a = st.d.auto, moved = String(st.d.version) !== e.ver, can = a.pending.filter((x) => !x.why), hit = can.filter((x) => x.score >= e.score && x.marks <= e.marks), miss = can.filter((x) => !hit.includes(x)), rest = a.pending.length - can.length;
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar("自动通过", "/steer", "", "评分评的是文章值不值得读，不代表译得准。自动检查能发现数字、代码、否定词这类差错，发现不了意思译错。\n\n自动通过的文章会向读者注明没有人工复核，你随时可以在内容复核里撤下。")}
        ${moved ? '<div class="notice" role="alert"><div>你填写期间，别人改过门槛。请载入最新设置后再改。</div><button class="btn quiet" data-act="latest">载入</button></div>' : ""}
        <div class="list">${flip("on", e.on, "达到门槛自动通过", `达到门槛的译文不用你复核，直接可以推送。关掉后，还没推送的会回到待复核。${a.unseen ? "已经自动通过、还没推送的，保存后按新门槛重新判断。" : ""}${a.set_by ? `现在的门槛由 ${a.set_by} 设定。` : ""}`)}
        ${pickRow("score", "文章评分", list([70, 75, 80, 85, 90, 95], e.score).map((n) => [n, `${n} 分以上`]), e.score, !e.on)}${pickRow("marks", "自动检查", list([0, 1, 2, 3, 5, 10], e.marks).map((n) => [n, n ? `最多标出 ${n} 处` : "一处都没有标出"]), e.marks, !e.on)}</div>
        <div class="sec"><h2>${!e.on ? "关闭后每篇都等你复核" : hit.length ? `待复核的有 ${hit.length} 篇会直接通过` : "待复核的没有一篇达到"}${tip(rest && e.on ? `另有 ${rest} 篇始终要你复核：自编课程、人工改过的和旧版本的译文。` : "")}</h2></div>
        ${e.on && hit.length ? `<div class="list">${hit.map(line).join("")}</div>` : ""}${e.on && miss.length ? `<details class="fold"><summary>没达到的 ${miss.length} 篇</summary><div class="list">${miss.map(line).join("")}</div></details>` : ""}
        <div class="actions"><div><button class="btn" data-act="save" ${moved ? "disabled" : ""}>保存门槛</button></div></div>`);
    }
    page({
      on: {
        flip: () => { e.on = !e.on; paint(); }, latest: () => { e = autoDraft(); paint(); },
        save: async (b) => { if (await steerWrite(b, () => send("PUT", "/learning-steer/auto", { score: e.on ? e.score : null, marks: e.marks, version: e.ver }), () => (e.on ? "门槛已保存，达到的译文会自动通过" : "已关闭自动通过，每篇都等你复核"))) { S.review = null; if (ctx.live()) back("/steer"); } else if (ctx.live()) paint(); },
      },
      change: (x) => { if (["score", "marks"].includes(x.target.id)) { e[x.target.id] = Number(x.target.value); paint(); } },
    });
    paint();
  }
  /** 疑似重复：两篇一组，留一篇或都留。 */
  async function steerSimilar(ctx) {
    if (!(await need(ctx, "疑似重复", "/steer"))) return;
    if (!st.d.similar) return go("/steer", true);
    S.simTab ||= "pending";
    let d = st.sim?.view === S.simTab ? st.sim : null, error = "", seq = 0;
    const same = (p) => `${p.a.article_id}-${p.b.article_id}`;
    const side = (p, i, { x, kept, gone, ask, can, why }) => {
      const text = x.summary || x.excerpt, inner = `<span class="m"><span class="h ${gone ? "gone" : ""}">${esc(W.name(x))}</span>${x.title_zh && x.title_zh !== x.title ? `<span class="s" lang="en">${esc(x.title)}</span>` : ""}<span class="s">${[x.level ? LV(x.level) : "", topicOf(x.topic_id)?.name, x.source, `约 ${num(x.minutes)} 分钟`, x.published_at ? `${String(x.published_at).slice(0, 10)} 发表` : ""].filter(Boolean).map(esc).join(" · ")}</span>${text ? `<span class="d" ${x.summary ? "" : 'lang="en"'}>${esc(text)}</span>` : ""}${kept || gone || x.issue ? `<span class="tags">${kept ? tagOf(["保留", "ok"]) : gone ? tagOf(["已去掉", "bad"]) : ""}${x.issue === "published" ? tagOf(["推送过", "ok"]) : x.issue === "planned" ? tagOf(["已排期", ""]) : ""}</span>` : ""}</span>`;
      return `${gone ? `<div class="row">${inner}</div>` : `<button class="row" data-act="read" data-i="${i}" data-id="${x.article_id}">${inner}${ic("next")}</button>`}${!ask ? "" : `<div class="pick"><button class="btn quiet" data-act="keep" data-i="${i}" data-id="${x.article_id}" ${can ? "" : "disabled"} aria-label="只留这篇：${esc(W.name(x))}">${gone ? "改留这篇" : "只留这篇"}</button>${why ? `<span class="s">${why}</span>` : ""}</div>`}`;
    };
    const pair = (p, i) => `<div class="list sim"><div class="kind">相似度 ${W.pct(p.similarity)}${p.decision ? `<span>${p.decision === "duplicate" ? "判为重复" : "两篇都留"}，${esc(p.decided_by || "")}</span>` : ""}</div>${W.sides(p).map((x) => side(p, i, x)).join("")}${W.held(p) ? `<div class="pick"><span class="s">${W.held(p)}</span></div>` : ""}${p.decision === "different" ? "" : `<div class="pick"><button class="btn quiet" data-act="both" data-i="${i}">${p.decision ? "恢复，两篇都留" : "不是重复，两篇都留"}</button></div>`}</div>`;
    function paint() {
      const s = st.d.similar, tabs = W.views(s), bad = W.trouble(s), way = W.progress(s);
      if (!tabs.some(([k]) => k === S.simTab)) { S.simTab = "pending"; d = null; load(); }
      const none = { pending: s.threshold === null ? "还没有算出相似的文章" : "没有要判断的", below: "没有低于门槛的", decided: "还没有判断过" }[S.simTab];
      ctx.draw(`${navbar("疑似重复", "/steer", "", "讲同一件事的留一篇就够。判断之前，系统不会把两篇都推出去。")}
        <div class="list"><a class="row" href="#/steer/similar/rule"><span class="m"><span class="h">门槛</span><span class="s">${W.rule(s)}</span></span>${ic("next")}</a>${bad ? `<div class="row"><span class="m"><span class="h">${esc(bad)}</span></span><button class="btn quiet fit" data-act="retry">重新计算</button></div>` : way ? `<div class="row"><span class="m"><span class="s">${way}</span></span></div>` : ""}</div>
        <div style="height:16px"></div>${segs("simTab", tabs.map(([k, t, n]) => [k, t, n || undefined]))}
        ${error ? empty(error) : !d ? skeleton : d.items.length ? `${d.items.map(pair).join("")}${d.items.length < d.total ? `<button class="btn quiet" data-act="more">再看 ${Math.min(20, d.total - d.items.length)} 组</button>` : ""}` : empty(none)}`);
    }
    async function load(more) {
      const my = ++seq, view = S.simTab;
      try {
        const got = await getJson(`/learning-steer/similar?view=${view}${more ? `&offset=${d.items.length}` : ""}`);
        if (my !== seq || view !== S.simTab || !ctx.live()) return;
        if (more && got.total !== d.total) return load(); // 期间清单变过，接着取会漏，从头取
        if (more) { const had = new Set(d.items.map(same)); got.items = d.items.concat(got.items.filter((p) => !had.has(same(p)))); }
        d = st.sim = { ...got, view }; error = "";
      } catch (e) { if (e.auth || my !== seq) return; error = e.message; }
      if (ctx.live()) paint();
    }
    const again = async () => { await Promise.all([loadSteer().catch(() => {}), load()]); if (ctx.live()) paint(); };
    async function judge(b, keep) {
      const p = d.items[Number(b.dataset.i)];
      await steerWrite(b, () => post("/learning-steer/similar/decide", W.body(p, keep)), () => W.said(p, keep));
      await load();
    }
    page({
      sync: again,
      on: {
        seg: (b) => { if (S.simTab === b.dataset.v) return; S.simTab = b.dataset.v; d = null; error = ""; paint(); load(); },
        read: (b) => { const p = d.items[Number(b.dataset.i)]; st.ids = W.sides(p).filter((x) => !x.gone).map((x) => x.x.article_id); st.from = "/steer/similar"; go(`/steer/read/${b.dataset.id}`); },
        keep: (b) => judge(b, Number(b.dataset.id)), both: (b) => judge(b, 0), more: (b) => { b.disabled = true; load(true); },
        retry: async (b) => { await steerWrite(b, () => post("/learning-steer/similar/retry", {}), () => "已放行，几分钟内会重新计算"); if (ctx.live()) paint(); },
      },
    });
    paint(); await again();
  }
  async function steerRule(ctx) {
    st.d = null;
    if (!(await need(ctx, "疑似重复的门槛", "/steer/similar"))) return;
    if (!st.d.similar) return go("/steer", true);
    let bands = null;
    const draft = () => { const n = st.d.similar.threshold; return { on: n !== null, n: n ?? 88, base: n }; };
    let e = draft();
    function paint() {
      const moved = e.base !== st.d.similar.threshold, n = W.count(bands, e.n);
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar("疑似重复的门槛", "/steer/similar", "", "相似不等于重复：同一本手册里不同型号的说明往往也很像。门槛定得低，要判断的就多。")}${moved ? '<div class="notice" role="alert"><div>你填写期间，别人改过门槛。请载入最新设置后再改。</div><button class="btn quiet" data-act="latest">载入</button></div>' : ""}
        <div class="list">${flip("on", e.on, "拦下疑似重复的文章", "已经推过或排上一篇时，另一篇先不自动选，等你判断。你指定的文章不受影响。")}${pickRow("sim", "相似度达到", W.choices(bands, e.n).map((i) => [i, `${i}%`]), e.n, !e.on)}</div>
        <div class="sec"><h2>${!e.on ? "关闭后不再提示，照常选文" : n === null ? "保存后会列出要判断的文章" : n ? `现在有 ${n} 组要你判断` : "现在没有达到这个门槛的"}</h2></div>
        <div class="actions"><div><button class="btn" data-act="save" ${moved ? "disabled" : ""}>保存门槛</button></div></div>`);
    }
    page({
      on: {
        flip: () => { if (busy) return; e.on = !e.on; paint(); }, latest: () => { e = draft(); paint(); },
        save: async (b) => { const n = e.on ? e.n : null; if (await steerWrite(b, () => send("PUT", "/learning-steer/similar/threshold", { threshold: n, base: e.base }), () => (n ? `门槛已设为 ${n}%` : "已关闭，不再拦疑似重复的文章"))) { st.sim = null; S.simTab = "pending"; if (ctx.live()) back("/steer/similar"); } else if (ctx.live()) paint(); },
      },
      change: (x) => { if (x.target.id === "sim") { e.n = Number(x.target.value); paint(); } },
    });
    paint();
    try { bands = (await getJson("/learning-steer/similar")).bands; } catch { /* 没有预览也能保存 */ }
    if (ctx.live()) paint();
  }
  const blank = () => ({ level: "", direction: "", q: "", fits: false, items: null, total: 0 });
  async function steerTopic(ctx) {
    const id = Number(ctx.args[0]);
    if (!(await need(ctx, "", "/steer"))) return;
    if (!topicOf(id)) return go("/steer", true);
    st.from = "";
    const key = ctx.args[1] || "";
    if (shelf(id) && !key) return steerBooks(ctx, id);
    if (st.topic !== (key ? `${id}/book/${key}` : id)) { st.topic = key ? `${id}/book/${key}` : id; st.f = blank(); }
    const f = st.f; let seq = 0, timer = 0;
    const only = key && st.d.books?.find((x) => x.key === key);
    if (key && !only) return go(`/steer/topic/${id}`, true);
    const row = (x, best) => `<div class="row two"><a href="#/steer/read/${x.article_id}"><span class="m"><span class="h">${esc(label(x))}</span><span class="s">${dots(x.level)}${facts(x)}</span>${x.summary ? `<span class="d">${esc(x.summary)}</span>` : ""}<span class="tags">${best ? '<span class="tag hot">推荐</span>' : ""}${x.removed ? '<span class="tag bad">你移出过</span>' : ""}${key ? (x.fits ? '<span class="tag hot">接下来排这节</span>' : "") : x.fits ? "" : '<span class="tag">不符合当前方向</span>'}${(x.reasons || []).slice(0, 3).map((r) => `<span class="tag">${esc(r)}</span>`).join("")}</span></span></a><button class="go ${best ? "" : "quiet"}" data-act="pin" data-id="${x.article_id}" aria-label="推这篇：${esc(label(x))}">推这篇</button></div>`;
    const listHtml = () => {
      if (f.error) return `<div class="empty"><strong>没有加载成功</strong><p>${esc(f.error)}</p></div>`;
      if (!f.items) return skeleton;
      const top = new Set(key ? [] : (topicOf(id).recommended || []).map((x) => x.article_id));
      return f.items.length ? `<p class="hint" style="margin:0 0 10px">${key ? `还有 ${f.total} 节没排，按书里的顺序自动接着排` : `共 ${f.total} 篇，按推荐程度排列`}</p><div class="list">${f.items.map((x) => row(x, top.has(x.article_id))).join("")}</div>${f.items.length < f.total ? '<button class="btn quiet wide" data-act="more" style="margin-top:14px">加载更多</button>' : ""}` : empty(key ? (f.q ? "没有找到这样的章节" : "剩下的章节都排好了") : "没有符合条件的文章");
    };
    const showList = () => { const el = $("#found"); if (ctx.live() && el) el.innerHTML = listHtml(); };
    async function find(more) {
      if (!key && !topicOf(id).total) return;
      const my = ++seq, q = new URLSearchParams({ topic: id, ...(key ? { book: key } : {}), ...(f.level ? { level: f.level } : {}), ...(f.direction ? { direction: f.direction } : {}), ...(f.q ? { q: f.q } : {}), ...(f.fits ? { fits: "true" } : {}), ...(more ? { offset: f.items.length } : {}) });
      try { const d = await getJson(`/learning-steer/candidates?${q}`); if (my !== seq) return; f.items = more ? f.items.concat(d.items) : d.items; f.total = d.total; f.error = ""; } catch (e) { if (my !== seq || e.auth) return; if (more) toast(e.message); else f.error = e.message; }
      showList();
    }
    function paint() {
      const t = topicOf(id);
      if (key) {
        const b = st.d.books.find((x) => x.key === key) || only;
        return ctx.draw(`${navbar("", `/steer/topic/${id}`)}<article class="art"><h1>${esc(b.title)}</h1><p class="by">${esc(B.flow(b))}</p><span class="tags">${tagOf(B.status(b))}</span></article>${B.canPush(b) ? `<button class="btn wide" data-act="push" data-id="${key}" style="margin:14px 0 4px">推这本</button>` : ""}
          <label class="search" style="margin-top:14px">${ic("search")}<input id="sq" type="search" maxlength="100" placeholder="搜索章节" aria-label="搜索章节" value="${esc(f.q)}"></label><div id="found" aria-live="polite">${listHtml()}</div>`);
      }
      const ev = t.evaluation;
      ctx.draw(`${navbar(t.name, "/steer")}<div class="list"><a class="row" href="#/steer/topic/${id}/way"><span class="lead">${ic("steer")}</span><span class="m"><span class="h">调整方向</span><span class="s">${esc(wayText(t))}${t.steered_by ? `，${esc(t.steered_by)} 设定` : ""}</span></span>${ic("next")}</a>${ev ? `<div class="row"><span class="m"><span class="h">今天评估新文章</span><span class="s">${ev.waiting ? `还有 ${num(ev.waiting)} 篇没评估过` : "没有等待评估的"}</span></span><span class="val">${num(ev.used)} / ${num(ev.daily)}</span></div>` : ""}</div>
        ${t.total ? `<div class="levels" role="group" aria-label="按难度筛选">${t.levels.map((l) => `<button data-act="level" data-v="${l.level}" aria-pressed="${String(l.level) === f.level}" ${l.left || String(l.level) === f.level ? "" : "disabled"}><span>${LV(l.level)}</span><b>${l.left}</b><small>${l.published ? `已推 ${l.published}` : l.level === t.next_level ? "接下来" : ""}</small></button>`).join("")}</div>
        <label class="search">${ic("search")}<input id="sq" type="search" maxlength="100" placeholder="搜索标题或简介" aria-label="搜索标题或简介" value="${esc(f.q)}"></label>
        <div class="list" style="margin-bottom:16px">${pickRow("dir", "方向", [["", "全部"], ...t.options.map((o) => [o.id, `${o.name}（${o.left}）`])], f.direction)}${flip("fits", f.fits, "只看符合方向的")}</div><div id="found" aria-live="polite">${listHtml()}</div>` : `<div style="height:14px"></div>${empty("这个板块还没有通过评估的文章", "方向可以先定好，采集到合适的文章后会出现在这里")}`}`);
    }
    page({
      sync: async () => { await loadSteer(); if (ctx.live()) { paint(); await find(); } }, leave: () => { seq++; clearTimeout(timer); st.ids = (f.items || []).map((x) => x.article_id); },
      on: {
        level: (b) => { f.level = f.level === b.dataset.v ? "" : b.dataset.v; $$("[data-act=level]").forEach((x) => x.setAttribute("aria-pressed", x.dataset.v === f.level)); find(); },
        flip: (b) => { f.fits = !f.fits; b.setAttribute("aria-checked", f.fits); find(); },
        push: async (b) => { if (await pushBook(b, key) && ctx.live()) { paint(); await find(); } },
        more: (b) => { b.disabled = true; find(true).finally(() => { if (b.isConnected) b.disabled = false; }); },
        pin: async (b) => { const a = Number(b.dataset.id); if (await steerWrite(b, () => post("/learning-steer/queue", { article_id: a }), () => "已排入。英文的会先翻译，通过后推送")) { f.items = f.items.filter((x) => x.article_id !== a); f.total--; } showList(); },
      },
      input: (e) => { if (e.target.id !== "sq") return; f.q = e.target.value.trim(); clearTimeout(timer); timer = setTimeout(() => find(), 300); },
      change: (e) => { if (e.target.id === "dir") { f.direction = e.target.value; find(); } },
    });
    paint();
    if (!f.items) await find(); // 读完返回时保留原来翻到的位置
  }
  /** 改推一本书；别的书排好没推的会退回。 */
  async function pushBook(b, key, d = st.d) {
    const x = d.books.find((y) => y.key === key), [title, text] = B.swap(d, x);
    if (text && !(await ask({ title, text, ok: "推这本" }))) return false;
    return steerWrite(b, () => send("PUT", "/learning-steer/book", { key }), () => `已改推“${x.theme}”，从还没推的那一节开始排`);
  }
  async function steerBooks(ctx, id) {
    st.topic = id; st.ids = [];
    function paint() {
      const d = st.d, t = topicOf(id), idle = t.active ? B.idle(d) : "";
      const row = (b) => `<div class="row two${B.canPush(b) ? "" : " solo"}"><a href="#/steer/topic/${id}/book/${b.key}"><span class="m"><span class="h">${esc(b.title)}</span><span class="s">${esc(B.flow(b))}</span><span class="bar" aria-hidden="true"><i style="width:${Math.round((Number(b.published) / (Number(b.total) || 1)) * 100)}%"></i></span>${b.left && b.next ? `<span class="s">下一节：${esc(b.next)}</span>` : ""}<span class="tags">${tagOf(B.status(b))}<span class="tag">${esc(b.theme)}</span></span></span></a>${B.canPush(b) ? `<button class="go quiet" data-act="push" data-id="${b.key}" aria-label="推这本：${esc(b.title)}">推这本</button>` : ""}</div>`;
      ctx.draw(`${navbar(t.name, "/steer", "", "每到推送日，按顺序自动推下一节，推完一本接着推下一本。换了书，原来那本以后可以从停下的地方接着推。")}
        <div class="list">${flip("active", t.active, "自动推送书籍", "关掉后系统不再自动排，已指定的不受影响。")}</div>${idle ? `<div class="notice" style="margin-top:14px">${ic("flag")}<div>${esc(idle)}</div>${B.current(d).next_day ? "" : '<a class="btn quiet" href="#/steer/week">去安排</a>'}</div>` : ""}
        ${d.books.length ? `<div class="sec"><h2>选一本来推</h2></div><div class="list">${d.books.map(row).join("")}</div>` : empty("还没有导入过书", "在“书籍”里上传电子书，选好章节导入后会出现在这里")}`);
    }
    page({
      sync: async () => { await loadSteer(); if (ctx.live()) paint(); },
      on: {
        push: async (b) => { await pushBook(b, b.dataset.id); if (ctx.live()) paint(); },
        flip: async (b) => { const t = topicOf(id); await steerWrite(b, () => send("PUT", `/learning-steer/topics/${id}`, { active: !t.active, allow_code: t.allow_code, level_min: t.level_min, level_max: t.level_max, directions: t.directions, ...(t.evaluation ? { eval_daily: t.evaluation.daily } : {}), version: String(t.version) }), () => (t.active ? "已关闭，不再自动排" : "已打开，按顺序自动排")); if (ctx.live()) paint(); },
      },
    });
    paint();
  }
  async function steerWay(ctx) {
    const id = Number(ctx.args[0]), parent = `/steer/topic/${id}`;
    st.d = null;
    if (!(await need(ctx, "调整方向", parent))) return;
    if (!topicOf(id)) return go("/steer", true);
    const draft = () => { const t = topicOf(id); return { active: t.active, allow_code: t.allow_code, level_min: t.level_min, level_max: t.level_max, directions: [...t.directions], ...(t.evaluation ? { eval_daily: t.evaluation.daily } : {}), version: String(t.version) }; };
    const room = () => Math.max(0, st.d.eval_cap - st.d.topics.reduce((s, x) => s + (x.id === id ? 0 : x.evaluation.daily), 0)); // 各板块合计不能超过每天的总次数
    let e = draft();
    function paint() {
      const t = topicOf(id), moved = String(t.version) !== e.version;
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar(`${t.name}的方向`, parent)}${moved ? `<div class="notice" role="alert"><div>你填写期间，这个板块的方向已被改为“${esc(wayText(t))}”。请载入最新设置后再改。</div><button class="btn quiet" data-act="latest">载入</button></div>` : ""}
        <div class="list">${flip("active", e.active, "推送这个板块", "关掉后系统不再自动选这个板块的文章。")}${flip("allow_code", e.allow_code, "可以推需要懂代码的", "关掉后只推不用写代码的文章。")}${pickRow("level_min", "最低难度", ALL.map((i) => [i, LV(i)]), e.level_min)}${pickRow("level_max", "最高难度", ALL.map((i) => [i, LV(i)]), e.level_max)}${t.evaluation ? pickRow("eval_daily", "每天评估新文章", Array.from({ length: Math.max(room(), e.eval_daily) + 1 }, (_, i) => [i, `${i} 篇`]), e.eval_daily, false, `每天总共 ${num(st.d.eval_cap)} 篇，各板块分开算。`) : ""}</div>
        ${t.options.length ? `<div class="sec"><h2>只推这些方向${tip("都不选表示不限。系统自动选的会按新方向调整，你指定的不受影响。")}</h2></div><div class="list">${t.options.map((o) => `<div class="row tipped"><button role="checkbox" aria-checked="${e.directions.includes(o.id)}" aria-label="${esc(o.name)}，${Number(o.left)} 篇" data-act="dir" data-id="${o.id}"><span class="box" aria-hidden="true">${ic("check")}</span></button><span class="m"><span class="h">${esc(o.name)}${tip(o.hint)}</span></span><span class="val">${Number(o.left)} 篇</span></div>`).join("")}</div>` : ""}
        <div class="actions"><div><button class="btn" data-act="save" ${moved ? "disabled" : ""}>保存方向</button></div></div>`);
    }
    page({
      on: {
        flip: (b) => { e[b.dataset.k] = !e[b.dataset.k]; paint(); }, latest: () => { e = draft(); paint(); },
        dir: (b) => { const i = Number(b.dataset.id); e.directions = e.directions.includes(i) ? e.directions.filter((x) => x !== i) : [...e.directions, i]; paint(); },
        save: async (b) => {
          if (e.level_min > e.level_max) return toast("最低难度不能高于最高难度");
          if (await steerWrite(b, () => send("PUT", `/learning-steer/topics/${id}`, e), (r) => `方向已保存${r.dropped ? `，撤下 ${r.dropped} 篇不符合的` : ""}`)) { if (st.f) st.f.items = null; if (ctx.live()) back(parent); } else if (ctx.live()) paint();
        },
      },
      change: (x) => { if (x.target.id.startsWith("level_") || x.target.id === "eval_daily") e[x.target.id] = Number(x.target.value); },
    });
    paint();
  }
  /** 排期前先读：译文、对照或原文，读完直接决定推不推。 */
  async function steerRead(ctx) {
    const id = Number(ctx.args[0]), from = st.from && st.ids.includes(id) ? st.from : st.topic && st.ids.includes(id) ? `/steer/topic/${st.topic}` : "/steer", ids = st.ids.includes(id) ? st.ids : st.d?.queue.map((x) => x.article_id) || [];
    ctx.draw(navbar("", from) + skeleton);
    const [x0] = await Promise.all([getJson(`/learning-steer/articles/${id}`), st.d ? null : loadSteer()]);
    if (!ctx.live()) return;
    let x = x0; const at = ids.indexOf(id);
    S.steerMode ||= "zh";
    function paint() {
      const m = !x.original && x.sections.length, mode = x.original ? "zh" : S.steerMode, pos = st.d.queue.findIndex((q) => q.article_id === id), planned = x.issue?.status === "planned", same = (s) => s.en.trim() === s.zh.trim();
      const state = x.issue?.status === "published" ? "已经推送过" : planned ? `${pos < 0 ? "已排入" : `已排在第 ${pos + 1} 篇`}${x.issue.picked_by ? `，${esc(x.issue.picked_by)} 指定` : "，系统自动选"}` : !x.sections.length ? (x.original ? "不用翻译。排入后复核通过就会推送" : `还没有翻译。排入后先翻译，${st.d.auto?.score ? "复核通过或达到自动通过门槛" : "你复核通过"}才会推送`) : x.gate === "ready" ? (x.auto ? "已自动通过，还没有人看过，排入后可直接推送" : "已通过复核，排入后可直接推送") : x.original ? "直接用原文，复核通过才会推送" : "已译好，复核通过才会推送";
      const body = !x.sections.length ? `<div class="md" ${x.original ? "" : 'lang="en"'}>${MdLite.render(String(x.body || ""))}</div>${x.truncated ? '<p class="hint">文章很长，这里只显示前面一部分，其余请打开网页看</p>' : ""}` : x.sections.map((s) => (mode === "pair" && !same(s) ? `<div class="md">${MdLite.render(s.zh)}</div><div class="src"><div class="md" lang="en">${MdLite.render(s.en)}</div></div>` : `<div class="md" ${mode === "en" ? 'lang="en"' : ""}>${MdLite.render(mode === "en" ? s.en : s.zh)}</div>`)).join("");
      const check = ["review", "blocked"].includes(x.gate) || (x.gate === "ready" && x.auto), pin = !x.issue || (planned && !x.issue.picked_by);
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar(ids.length > 1 && at >= 0 ? `${at + 1} / ${ids.length}` : "", from, ids.length > 1 && at >= 0 ? `<button data-act="step" data-d="-1" aria-label="上一篇" ${at > 0 ? "" : "disabled"}>${ic("up")}</button><button data-act="step" data-d="1" aria-label="下一篇" ${at < ids.length - 1 ? "" : "disabled"}>${ic("down")}</button>` : "")}
        <article class="art"><p class="by">${dots(x.level)}${facts(x, [topicOf(x.topic_id)?.name])}</p><h1>${esc(label(x))}</h1>${x.title_zh && x.title_zh !== x.title ? `<p class="by" lang="en">${esc(x.title)}</p>` : ""}<p class="by">${[x.author ? `作者 ${esc(x.author)}` : "", /^https:/i.test(x.url || "") ? link(x.url, "打开网页") : ""].filter(Boolean).join(" · ")}</p></article>
        <dl class="brief">${x.summary ? `<dt>讲什么</dt><dd>${esc(x.summary)}</dd>` : ""}<dt>难度</dt><dd>${x.level_reason ? esc(x.level_reason) : "AI 还没有分级，这是评估时的难度"}${x.needs_code ? "。需要懂代码" : ""}</dd>${x.prerequisites?.length ? `<dt>先要知道</dt><dd>${x.prerequisites.map(esc).join("、")}</dd>` : ""}</dl>
        <div class="list" style="margin:0 0 16px">${pickRow("level", "更正难度", ALL.map((n) => [n, LV(n)]), x.level, false, "改过之后 AI 不会再动")}${check ? `<a class="row" href="#/review/${Number(x.document_id)}"><span class="m"><span class="h">去复核</span></span>${ic("next")}</a>` : ""}</div>
        ${m ? segs("steerMode", [["zh", "译文"], ["pair", "对照"], ["en", "原文"]]) : ""}<div class="read">${body}</div>
        <div class="actions"><div><p class="state">${state}</p>${planned ? '<button class="btn line fit" data-act="drop">移出</button>' : ""}${pin ? `<button class="btn fit" data-act="pin">${planned ? "改为指定" : "推这篇"}</button>` : ""}</div></div>`);
    }
    const again = async () => { try { x = await getJson(`/learning-steer/articles/${id}`); } catch { /* 保留已打开的正文 */ } if (ctx.live()) paint(); };
    page({
      on: {
        seg: (b) => { S.steerMode = b.dataset.v; paint(); }, step: (b) => { const n = ids[at + Number(b.dataset.d)]; if (n) go(`/steer/read/${n}`, true); },
        pin: async (b) => { if (await steerWrite(b, () => post("/learning-steer/queue", { article_id: id }), () => "已排入。英文的会先翻译，通过后推送") && st.f?.items) st.f.items = null; await again(); },
        drop: async (b) => { await steerWrite(b, () => send("DELETE", `/learning-steer/queue/${x.issue.id}`), () => "已移出，需要时可以重新指定"); await again(); },
      },
      change: async (e) => { if (e.target.id === "level") { await steerWrite(e.target, () => send("PUT", `/learning-steer/articles/${id}/level`, { level: Number(e.target.value) }), () => "难度已更正，AI 不会再改"); await again(); } },
    });
    paint();
  }
  // ── 推送过的文章 ──
  async function steerSent(ctx) {
    if (!(await need(ctx, "推送过的文章", "/steer"))) return;
    let d = st.sent || null, error = "", seq = 0;
    const row = (x) => `<div class="row two"><a href="#/steer/read/${x.article_id}"><span class="m"><span class="h ${x.withdrawn ? "gone" : ""}">${esc(x.title)}</span><span class="s">${[P.name(x.day), topicOf(x.topic_id)?.name, x.source].filter(Boolean).map(esc).join(" · ")}</span>${x.withdrawn && x.reason ? `<span class="s">${esc(x.withdrawn_by || "")}：${esc(x.reason)}</span>` : ""}${x.withdrawn || x.revision || !(x.reviewed || x.original) ? `<span class="tags">${x.withdrawn ? tagOf(["已撤下", "bad"]) : ""}${x.revision ? tagOf(["有修改稿", "hot"]) : ""}${x.reviewed || x.original ? "" : tagOf(["没有人工复核", ""])}</span>` : ""}</span></a><button class="more" data-act="sent" data-id="${x.id}" aria-label="处理：${esc(x.title)}">${ic("more")}</button></div>`;
    const paint = () => ctx.draw(`${navbar("推送过的文章", "/steer", "", "有问题的可以撤下或修改。撤下后读者马上看不到，不会自动换一篇补上。")}
      ${error ? empty(error) : !d ? skeleton : d.items.length ? `<div class="list">${d.items.map(row).join("")}</div>${d.items.length < d.total ? '<button class="btn quiet wide" data-act="more" style="margin-top:14px">更早的</button>' : ""}` : empty("还没有推送过文章")}`);
    async function load(more) {
      const my = ++seq;
      try {
        const got = await getJson(`/learning-steer/published${more ? `?offset=${d.items.length}` : ""}`);
        if (my !== seq) return;
        if (more) { const had = new Set(d.items.map((x) => x.id)); got.items = d.items.concat(got.items.filter((x) => !had.has(x.id))); }
        d = st.sent = { ...got, items: got.items || [] }; error = "";
      } catch (e) { if (e.auth || my !== seq) return; if (d) toast(e.message); else error = e.message; }
      if (ctx.live()) paint();
    }
    page({
      sync: () => load(),
      on: {
        more: (b) => { b.disabled = true; load(true); },
        sent: async (b) => {
          const x = d.items.find((y) => y.id === Number(b.dataset.id));
          const k = await menu(x.title, [x.revision ? ["fix", "复核修改稿", "通过后读者看到的会换成新的一版"] : ["fix", x.original ? "查看复核记录" : "修改"], x.can_restore && ["back", "恢复", "读者又能看到"], !x.withdrawn && ["off", "撤下", "读者马上看不到，以后可以恢复", "bad"]]);
          if (!k || !ctx.live()) return;
          if (k === "fix") return go(`/review/${x.revision?.document_id || x.document_id}`);
          if (k === "off") return go(`/steer/sent/${x.id}`);
          await steerWrite(null, () => post(`/learning-steer/published/${x.id}/restore`, {}), () => "已恢复，读者又能看到了"); await load();
        },
      },
    });
    paint(); await load();
  }
  const WHY_OFF = ["译文意思不对", "内容过时", "不适合我们"];
  async function steerOff(ctx) {
    const id = Number(ctx.args[0]), x = st.sent?.items.find((y) => y.id === id);
    if (!x || x.withdrawn) return go("/steer/sent", true);
    ctx.draw(`${navbar("", "/steer/sent")}<article class="art"><h1>撤下这篇文章</h1><p class="by">${esc(x.title)}</p></article>
      <div class="sec"><h2>原因</h2><span>必填</span></div><div class="chips">${WHY_OFF.map((r) => `<button data-act="chip">${r}</button>`).join("")}</div><textarea class="inp" id="why" rows="3" maxlength="200" aria-label="原因"></textarea>
      <p class="hint">读者马上看不到，以后可以恢复。</p><button class="btn wide bad" data-act="save" disabled>确认撤下</button>`);
    const sync = () => { $("[data-act=save]").disabled = $("#why").value.trim().length < 2; };
    page({ input: sync, on: { chip: (b) => { $("#why").value = b.textContent; sync(); }, save: async (b) => { if (await steerWrite(b, () => post(`/learning-steer/published/${id}/withdraw`, { reason: $("#why").value.trim() }), () => "已撤下，读者看不到了") && ctx.live()) back("/steer/sent"); } } });
  }

  // ── AI 出题 ──
  const Q = window.QuizMaker, AI = "/learning-quiz-ai", qz = { d: null, form: null };
  async function quizSets(ctx) {
    const paint = () => {
      const d = qz.d, bad = d && Q.trouble(d);
      ctx.draw(`${navbar("AI 出题", "/steer", d && d.supported && d.enabled ? `<button data-act="newSet" aria-label="出一份题">${ic("plus")}</button>` : "", "根据推送过的文章出题，每篇文章调用一次 AI。你逐题看过、选用后才会变成答题活动。建议等大家读完再开始答题。")}
        ${!d ? skeleton : `${"waiting" in d ? `<div class="list" style="margin-bottom:14px">${flip("quiz", d.enabled, "AI 出题", "", "power")}</div>` : ""}${bad ? `<div class="notice">${ic("flag")}<div>${esc(bad)}${d.paused ? "。处理好以后，在没出成的那份里点“重新出题”继续" : ""}</div></div>` : `<p class="hint" style="margin:4px 0 10px">今天已调用 AI ${num(d.used)} / ${num(d.daily)} 次</p>`}
        ${d.items.length ? `<div class="list">${d.items.map((x) => `<a class="row" href="#/steer/quiz/${esc(x.id)}"><span class="m"><span class="h">${esc(x.title)}</span><span class="s">${esc(Q.progress(x))}</span><span class="tags">${tagOf(Q.tag(x))}</span></span>${ic("next")}</a>`).join("")}</div>` : bad ? "" : empty("还没有出过题", "点右上角，先选几篇大家学过的文章")}`}`);
    };
    const load = async () => { const d = await getJson(AI); qz.d = d; if (ctx.live()) paint(); };
    page({ sync: load, on: { newSet: () => { qz.form = null; go("/steer/quiz/new"); }, power: async (b) => { if (await power(b, "quiz", "AI 出题", !qz.d.enabled, Q.power(qz.d, !qz.d.enabled))) { await load(); $("[data-act=power]")?.focus({ preventScroll: true }); } } } }); paint(); await load();
  }
  async function quizNew(ctx) {
    ctx.draw(navbar("出一份题", "/steer/quiz") + skeleton);
    let a; [a, qz.d] = await Promise.all([getJson(`${AI}/articles`), getJson(AI)]);
    if (!ctx.live()) return;
    if (!a.items.length) return ctx.draw(navbar("出一份题", "/steer/quiz") + empty("还没有推送过文章", "推送以后才能出题"));
    const f = (qz.form ||= { id: Q.id(), title: Q.title(a.items[0].day), per: 3, kinds: ["single_choice", "multiple_choice"], pick: [] }); // 没收到回音再提交时编号不变，不会重复出题
    const box = (act, id, on, head, sub) => `<button class="row" role="checkbox" aria-checked="${on}" data-act="${act}" data-id="${id}"><span class="box" aria-hidden="true">${ic("check")}</span><span class="m"><span class="h">${head}</span>${sub ? `<span class="s">${sub}</span>` : ""}</span></button>`;
    const paint = () => {
      const n = f.pick.length; app.className = "no-tabs has-actions";
      ctx.draw(`${navbar("出一份题", "/steer/quiz")}<label class="field">名称<input id="q-title" maxlength="100" value="${esc(f.title)}"></label><div class="list">${pickRow("q-per", "每篇出几道", [1, 2, 3, 4, 5, 6, 8, 10].map((i) => [i, `${i} 道`]), f.per)}</div>
        <div class="sec"><h2>题型</h2></div><div class="list">${Object.entries(Q.KINDS).map(([k, t]) => box("kind", k, f.kinds.includes(k), t)).join("")}</div>
        <div class="sec"><h2>学过的文章${tip("每道题都要能在文章里找到依据，找不到的会自动去掉，所以可能比要求的少。")}</h2><span>已选 ${n} 篇，最多 20 篇</span></div><div class="list">${a.items.map((x) => box("pick", x.id, f.pick.includes(x.id), esc(x.title), `${x.book ? `${esc(x.book.theme)} · 第 ${num(x.book.no)} 节 · ` : ""}${P.name(x.day)} · ${num(x.read_count)} / ${num(a.members)} 人读完${x.questions ? ` · 出过 ${num(x.questions)} 道` : ""}`)).join("")}</div>
        ${a.items.length < a.total ? '<button class="btn quiet wide" data-act="more" style="margin-top:14px">更早的文章</button>' : ""}
        <div class="actions"><div><p class="state">${esc(Q.trouble(qz.d) || Q.cost(qz.d, n))}</p><button class="btn fit" data-act="save" ${n && f.kinds.length && !Q.trouble(qz.d) ? "" : "disabled"}>开始出题</button></div></div>`);
    };
    const flipIn = (key, v) => { f[key] = f[key].includes(v) ? f[key].filter((x) => x !== v) : [...f[key], v]; paint(); };
    page({
      input: (e) => { if (e.target.id === "q-title") f.title = e.target.value; }, change: (e) => { if (e.target.id === "q-per") f.per = Number(e.target.value); },
      on: {
        kind: (b) => flipIn("kinds", b.dataset.id),
        pick: (b) => { const id = Number(b.dataset.id); if (!f.pick.includes(id) && f.pick.length >= 20) return toast("一次最多选 20 篇"); flipIn("pick", id); $(`[data-act=pick][data-id="${id}"]`)?.focus({ preventScroll: true }); },
        more: (b) => run(b, async () => { const m = await getJson(`${AI}/articles?offset=${a.items.length}`), had = new Set(a.items.map((x) => x.id)); a = { ...m, items: a.items.concat(m.items.filter((x) => !had.has(x.id))) }; if (ctx.live()) paint(); }),
        save: (b) => run(b, async () => { if (!f.title.trim()) return toast("请填写名称"); await post(AI, { set_id: f.id, title: f.title.trim(), issues: f.pick, per_article: f.per, kinds: Object.keys(Q.KINDS).filter((k) => f.kinds.includes(k)) }); qz.form = null; toast("已开始出题，每篇一般一分钟内完成"); if (ctx.live()) go(`/steer/quiz/${f.id}`, true); }),
      },
    });
    paint();
  }
  async function quizSet(ctx) {
    const id = ctx.args[0], url = `${AI}/${id}`, keep = Q.store(uid(), id), dr = keep.load(), L = "ABCDEFGHIJ"; let x = null, name = "", timer = 0, edit = null;
    ctx.draw(navbar("", "/steer/quiz") + skeleton);
    const card = ({ key, q, edited, own }, i) => {
      if (edit?.key === key) return form(own ? "修改自己加的题" : `修改第 ${i + 1} 题`);
      const off = dr.off.includes(key) && !x.quiz;
      return `<article class="ans ${off ? "off" : ""}"><div class="hd"><span>${i + 1}. ${Q.KINDS[q.kind] || ""}${edited ? ' <span class="tag hot">已修改</span>' : ""}</span>${x.quiz ? "" : `<button class="btn quiet fit" data-act="use" data-id="${key}" aria-pressed="${!off}" aria-label="第 ${i + 1} 题">${off ? "不用" : "选用"}</button>`}</div><div class="p">${esc(q.prompt)}</div>
      ${q.options.length ? `<ol class="opts" type="A">${q.options.map((o) => `<li class="${Q.correct(q, o) ? "yes" : ""}">${esc(o)}${Q.correct(q, o) ? "<b>正确答案</b>" : ""}</li>`).join("")}</ol>` : ""}<dl class="kv">${q.options.length ? "" : `<dt>参考答案</dt><dd>${q.answers.map(esc).join("、")}</dd>`}${own ? "" : `<dt>解析</dt><dd>${esc(q.explanation)}</dd><dt>依据</dt><dd>${esc(q.evidence)}</dd>`}</dl>${edited ? '<p class="hint">解析和依据是按 AI 的原题写的</p>' : ""}
      ${x.quiz || edit ? "" : `<div class="btns"><button class="btn quiet" data-act="change" data-id="${key}" aria-label="修改第 ${i + 1} 题">修改</button>${edited ? `<button class="btn quiet" data-act="undo" data-id="${key}">还原</button>` : ""}${own ? `<button class="btn quiet" data-act="remove" data-id="${key}">删除</button>` : ""}</div>`}</article>`;
    };
    /** 改题、加题的编辑框，保存和取消在底部。 */
    const form = (title) => {
      const f = edit.f, one = f.kind === "single_choice";
      return `<section class="ans" id="q-form"><div class="hd"><span>${title}</span></div><div class="seg" role="group" aria-label="题型" style="margin:10px 0 14px">${Object.entries(Q.KINDS).map(([k, t]) => `<button data-act="qkind" data-v="${k}" aria-pressed="${f.kind === k}">${t}</button>`).join("")}</div>
        <label class="field">题目<textarea class="inp" id="q-prompt" rows="4" maxlength="2000">${esc(f.prompt)}</textarea></label>
        ${f.kind === "fill_blank" ? `<label class="field">参考答案，每行一个，答对任意一个就算对<textarea class="inp" id="q-fill" rows="3" maxlength="4000">${esc(f.fill)}</textarea></label>`
          : `<div class="sec" style="margin-top:8px"><h2>选项</h2><span>${one ? "点圆圈设为正确答案" : "勾选所有正确答案"}</span></div>${f.options.map((o, i) => `<div class="optline"><button class="mark ${one ? "" : "multi"}" role="${one ? "radio" : "checkbox"}" aria-checked="${o.ok}" data-act="right" data-i="${i}" aria-label="${L[i]} 设为正确答案">${o.ok ? ic("check") : L[i]}</button><textarea class="inp" rows="1" maxlength="500" data-o="${i}" aria-label="选项 ${L[i]}">${esc(o.text)}</textarea><button class="more" data-act="cut" data-i="${i}" aria-label="删除选项 ${L[i]}" ${f.options.length > 2 ? "" : "disabled"}>${ic("x")}</button></div>`).join("")}${f.options.length < 10 ? `<button class="btn quiet wide" data-act="plus">${ic("plus")}加一个选项</button>` : ""}`}
        <p class="err" role="alert">${esc(edit.error || "")}</p></section>`;
    };
    const paint = () => {
      const rows = Q.rows(x, dr), n = Q.used(x, dr).length, mine = x.quiz?.creator_id === uid(), owns = rows.filter((r) => r.own), at = new Map(rows.map((r, i) => [r.key, [r, i]])), adding = edit && !edit.key;
      app.className = `no-tabs${edit || (rows.length && !x.quiz) ? " has-actions" : ""}`;
      ctx.draw(`${navbar("", "/steer/quiz", x.quiz ? "" : `<button data-act="tools" aria-label="更多操作">${ic("more")}</button>`)}<article class="art"><h1>${esc(x.title)}</h1><p class="by">${esc(Q.progress(x))}</p><p class="by">${esc(Q.readers(x))}</p></article>
        ${x.quiz ? `<div class="notice ok">${ic("check")}<div>已导入答题活动“${esc(x.quiz.title)}”${x.quiz.status !== "draft" ? "" : mine ? "，还没有开始" : "，只有导入的人能编辑和开始"}。下面是导入前的内容，以答题活动里的为准</div>${x.quiz.status === "draft" && mine ? `<a class="btn quiet" href="#/quiz/${Number(x.quiz.id)}/edit">去编辑</a>` : ""}</div>` : ""}
        ${x.failed && !x.quiz ? `<div class="notice bad">${ic("x")}<div>${num(x.failed)} 篇没有出成</div><button class="btn quiet" data-act="retry">重新出题</button></div>` : ""}
        ${x.parts.map((p) => `<div class="sec"><h2>${esc(p.title)}</h2></div><p class="hint" style="margin:0 0 10px">${esc(Q.part(p))}${p.rejected?.length ? `（${p.rejected.map(esc).join("、")}）` : ""}${p.withdrawn ? "。这篇文章已经撤下，题目请谨慎使用" : ""}</p>${p.questions.map((q) => card(...at.get(String(q.id)))).join("")}`).join("")}
        ${owns.length || adding ? `<div class="sec"><h2>自己加的题</h2><span>${owns.length} 道</span></div>${owns.map((r) => card(...at.get(r.key))).join("")}${adding ? form("加一道题") : ""}` : ""}
        ${x.quiz || edit ? "" : `<button class="btn quiet wide" data-act="add" style="margin-top:14px">${ic("plus")}加一道题</button>`}
        ${edit ? '<div class="actions"><div><button class="btn quiet" data-act="cancel">取消</button><button class="btn" data-act="saveq">保存这道题</button></div></div>' : rows.length && !x.quiz ? `<label class="field" style="margin-top:20px">答题活动名称<input id="q-name" maxlength="200" value="${esc(name)}"></label><div class="actions"><div><p class="state">选用 ${n} 道，每道 10 分</p><button class="btn fit" data-act="import" ${n ? "" : "disabled"}>导入为草稿</button></div></div>` : ""}`);
      $$("#q-form textarea").forEach(grow);
    };
    const start = (key) => { edit = { key, f: Q.form(key ? Q.rows(x, dr).find((r) => r.key === key)?.q : null), error: "" }; paint(); $("#q-form").scrollIntoView({ block: "start" }); };
    const store1 = () => { keep.save(dr); paint(); };
    const load = async () => { clearTimeout(timer); const d = await getJson(url); if (!ctx.live()) return; if (!x) name = d.title; x = d; paint(); if (x.waiting) timer = setTimeout(function again() { if (edit) timer = setTimeout(again, 10000); else if (ctx.live() && !busy) load().catch((e) => !e.auth && toast(e.message)); }, 10000); };
    const redo = async (b) => { if (await ask({ title: "重新出题？", text: Q.again(x), ok: "重新出题" })) { await run(b, () => post(`${url}/retry`, {})); if (ctx.live()) await load(); } };
    page({
      sync: () => (edit ? null : load()), leave: () => clearTimeout(timer),
      input: ({ target: t }) => { if (t.id === "q-name") name = t.value; else if (!edit) return; else if (t.id === "q-prompt") edit.f.prompt = t.value; else if (t.id === "q-fill") edit.f.fill = t.value; else if (t.dataset.o) edit.f.options[Number(t.dataset.o)].text = t.value; else return; if (edit) grow(t); },
      on: {
        retry: redo, use: (b) => { const k = b.dataset.id; Q.flip(dr, k); store1(); $(`[data-act=use][data-id="${k}"]`)?.focus({ preventScroll: true }); },
        change: (b) => start(b.dataset.id), add: () => start(""), cancel: () => { edit = null; paint(); },
        qkind: (b) => { Q.setKind(edit.f, b.dataset.v); paint(); }, right: (b) => { Q.mark(edit.f, Number(b.dataset.i)); paint(); },
        plus: () => { edit.f.options.push({ text: "", ok: false }); paint(); $(`[data-o="${edit.f.options.length - 1}"]`).focus(); }, cut: (b) => { edit.f.options.splice(Number(b.dataset.i), 1); paint(); },
        saveq: () => { const q = Q.check(edit.f); if (q.error) { edit.error = q.error; paint(); $("#q-form .err").scrollIntoView({ block: "center" }); return; } const k = Q.put(x, dr, edit.key, q); edit = null; store1(); $(`[data-act=change][data-id="${k}"]`)?.closest(".ans").scrollIntoView({ block: "center" }); },
        undo: (b) => { delete dr.edits[b.dataset.id]; store1(); toast("已还原成 AI 的原题"); },
        remove: async (b) => { const k = b.dataset.id; if (await ask({ title: "删除这道题？", text: "自己加的题删除后不能恢复。", ok: "删除", danger: true })) { Q.remove(dr, k); store1(); } },
        tools: async () => { if ((await menu(x.title, [["del", "删除这次出的题", "题目会一起删除，不能恢复", "bad"]])) === "del") await run(null, async () => { await send("DELETE", url); keep.drop(); toast("已删除"); if (ctx.live()) go("/steer/quiz", true); }); },
        import: async (b) => { if (!name.trim()) return toast("请填写答题活动名称"); await run(b, async () => { await post(`${url}/use`, { title: name.trim(), questions: Q.send(x, dr) }); toast("已导入为草稿，开始之前其他人看不到"); }); if (ctx.live()) await load(); },
      },
    });
    await load();
  }
  // ── 书籍 ──
  const BOOKS = "/learning-books", bk = { d: null, b: null, f: null, up: null, run: null, dirty: false, timer: 0, saving: null, paint: null };
  const bookWarn = (t) => `<div class="notice">${ic("flag")}<div>${esc(t)}</div></div>`;
  /** 换成服务器上的最新内容。正在填的书籍信息不覆盖。 */
  function takeBook(b) { if (bk.b?.key !== b.key || !bk.f || !B.edited(bk.b, bk.f)) bk.f = B.info(b); bk.b = b; bk.dirty = false; }
  async function loadBook(key) { const [d, b] = await Promise.all([getJson(BOOKS), getJson(`${BOOKS}/${key}`)]); bk.d = d; if (!bk.dirty && !bk.run) takeBook(b); }
  /** 勾选先在页面上生效，停手后一起保存；离开页面时马上保存。返回 false 表示没有存上，已换回服务器上的内容。 */
  function saveSoon() { bk.dirty = true; clearTimeout(bk.timer); bk.timer = setTimeout(flushBook, 700); }
  async function flushBook() {
    clearTimeout(bk.timer);
    while (bk.saving) await bk.saving.catch(() => {});
    if (!bk.dirty || !bk.b) return true;
    const b = bk.b, sent = JSON.stringify(B.plan(b));
    bk.saving = send("PUT", `${BOOKS}/${b.key}/parts`, { version: b.version, parts: B.plan(b) }).then((r) => r.json());
    try { const r = await bk.saving; b.version = r.version; if (JSON.stringify(B.plan(b)) === sent) bk.dirty = false; } catch (e) {
      bk.saving = null; bk.dirty = false; if (!e.auth) toast(e.message);
      if (bk.b === b) await loadBook(b.key).catch(() => {});
      bk.paint?.(); return false;
    } finally { bk.saving = null; }
    return bk.dirty && bk.b === b ? flushBook() : true;
  }
  /** 改动一本书：先存好勾选，成功后换成返回的内容；没成功时以服务器为准。 */
  async function bookWrite(b, job, said) {
    let ok = false;
    await run(b, async () => { if (!(await flushBook())) return; try { const r = await (await job()).json(); if (r.parts) takeBook(r); ok = true; } finally { if (!ok && bk.b) await loadBook(bk.b.key).catch(() => {}); } });
    if (ok && said) toast(said);
    bk.paint?.();
    return ok;
  }
  /** 各页开头：没有这本书的数据就先取；离开页面时存好勾选。 */
  async function needBook(ctx, parent) {
    const key = ctx.args[0];
    if (bk.b?.key !== key || !bk.d) { ctx.draw(navbar("", parent) + skeleton); await flushBook(); await loadBook(key); }
    return ctx.live();
  }
  const bookPageOn = (ctx, paint, more) => { bk.paint = () => { if (ctx.live()) paint(); }; page({ sync: async () => { if (busy || bk.dirty || bk.run) return; await loadBook(ctx.args[0]); bk.paint?.(); }, leave: () => { bk.paint = null; flushBook(); }, ...more }); paint(); };

  async function books(ctx) {
    const paint = () => {
      const d = bk.d, bad = d && B.trouble(d), up = bk.up, given = shell.sharedFile?.() || ""; // 安卓外壳 1.5.0 起能接收微信等应用交来的文件
      ctx.draw(`${navbar("书籍", "/steer", d && !up ? `<button data-act="pickBook" aria-label="上传电子书">${ic("plus")}</button>` : "", "上传有授权的电子书，按章节拆成十分钟左右的文章，按顺序推送给大家学习，也可以出题。同时有几本时，推完一本自动接着推下一本，也可以随时换。\n\n支持没有加密的 EPUB，不超过 100 MB。请只上传允许分发给团队的书，组员登录后才能看。")}<input type="file" id="book" hidden accept=".epub,application/epub+zip">
        ${given && !up ? `<div class="list"><div class="row"><span class="m"><span class="h">${esc(given)}</span><span class="s">从其他应用收到，还没有上传</span></span></div></div><div class="btns" style="margin-bottom:20px"><button class="btn quiet" data-act="dropBook">不上传</button><button class="btn" data-act="pickGiven">上传</button></div>` : ""}${up ? `<div class="up" style="--p:${up.p}"><span>${esc(up.name)}</span><i></i><b role="status">${up.p < 1 ? `正在上传 ${Math.round(up.p * 100)}%` : "正在拆分章节，大书要等一会儿"}</b></div>` : ""}
        ${!d ? skeleton : `${bad ? bookWarn(bad) : ""}${d.items.length ? `<div class="list">${d.items.map((x) => { const t = `<span class="m"><span class="h">${esc(x.title)}</span><span class="s">${esc(B.progress(x))}</span><span class="s">${esc(B.origin(x))}</span><span class="tags">${tagOf(B.tag(x))}</span></span>`; return x.has_file ? `<a class="row" href="#/steer/books/${esc(x.key)}">${t}${ic("next")}</a>` : `<div class="row">${t}</div>`; }).join("")}</div>` : empty("还没有上传过书", "点右上角，从手机里选一本 EPUB 电子书")}`}`);
    };
    const load = async () => { const d = await getJson(BOOKS); bk.d = d; bk.paint?.(); };
    bk.paint = () => { if (ctx.live()) paint(); };
    window.onSharedFile = () => bk.paint?.(); // 已经停在这一页时，外壳收到文件后通知
    page({
      sync: load, leave: () => { bk.paint = null; window.onSharedFile = null; },
      on: {
        pickBook: () => { if (oldShell()) return toast("请先把 App 更新到 1.3.0，才能从手机选文件"); shell.useShared?.(false); $("#book").click(); },
        pickGiven: () => { shell.useShared(true); $("#book").click(); }, // 外壳直接交出收到的文件，不再打开文件选择
        dropBook: () => { shell.dropShared(); paint(); },
      },
      change: async (e) => {
        const file = e.target.id === "book" && e.target.files[0];
        if (!file || bk.up) return;
        e.target.value = "";
        const wrong = B.fileTrouble(file); if (wrong) return toast(wrong);
        bk.up = { name: file.name, p: 0 }; paint();
        try {
          const b = await upload(BOOKS, file, file.name, (p) => { bk.up.p = p / 100; bk.paint?.(); });
          shell.dropShared?.(); await flushBook(); bk.b = null; takeBook(b); toast(`已分成 ${b.parts.length} 节，请核对`);
          if (ctx.live()) go(`/steer/books/${b.key}`);
        } catch (err) { toast(err.message); } finally { bk.up = null; if (bk.paint) { bk.paint(); load().catch(() => {}); } }
      },
    });
    paint(); await load();
  }
  async function bookPage(ctx) {
    if (!(await needBook(ctx, "/steer/books"))) return;
    const key = ctx.args[0], url = `${BOOKS}/${key}`;
    const row = (p) => `<div class="row two part ${p.on ? "" : "off"}"><button class="tick" role="checkbox" aria-checked="${p.on}" data-act="on" data-id="${p.start}" ${p.locked ? "disabled" : ""} aria-label="选用：${esc(p.title)}"><span class="box" aria-hidden="true">${ic("check")}</span></button><a href="#/steer/books/${key}/part/${p.start}"><span class="m"><span class="h">${esc(p.title)}</span><span class="s">${num(p.minutes)} 分钟</span></span>${B.partTag(p) ? tagOf(B.partTag(p)) : ""}</a></div>`;
    const why = (b) => B.trouble(bk.d) || (!b.rights ? "先填写主题名和授权依据" : "");
    function bar(b) {
      const r = bk.run, todo = B.todo(b), no = why(b);
      if (r) return `<div class="actions"><div><p class="state" role="status">正在导入，${r.done} / ${r.total} 节</p></div></div>`;
      if (b.state === "stopped" || (!todo.length && B.sent(b))) return "";
      return `<div class="actions"><div><p class="state">${esc(!todo.length ? "先勾选要学的章节" : no || `选了 ${todo.length} 节，约 ${B.span(todo)}`)}</p>${!b.rights ? `<a class="btn fit" href="#/steer/books/${key}/info">去填写</a>` : `<button class="btn fit" data-act="import" ${no || !todo.length ? "disabled" : ""}>${B.sent(b) ? "继续导入" : "导入"}</button>`}</div></div>`;
    }
    function paint() {
      const b = bk.b, foot = bar(b), none = B.noDay(bk.d);
      app.className = `no-tabs${foot ? " has-actions" : ""}`;
      ctx.draw(`${navbar("", "/steer/books", b.state || !B.used(b) ? `<button data-act="tools" aria-label="更多操作">${ic("more")}</button>` : "")}<article class="art"><h1>${esc(b.title)}</h1><p class="by">${esc(B.facts(b))}</p>${b.state ? `<p class="by">${esc(B.when(b))}</p><span class="tags">${tagOf(B.status(b))}</span>` : ""}</article>
        ${b.notice ? bookWarn(`${b.notice}，推送情况暂时看不到`) : ""}${b.lost_images ? bookWarn(`有 ${num(b.lost_images)} 张图片没能取出，预览时请留意`) : ""}${none ? bookWarn(none) : ""}
        <div class="list" style="margin-top:16px"><a class="row" href="#/steer/books/${key}/info"><span class="m"><span class="h">书籍信息、主题和授权</span><span class="s">${b.rights ? esc([`书籍 · ${b.theme}`, B.LEVEL[b.level], b.ai ? "可以用 AI 出题" : "不交给 AI"].filter(Boolean).join("，")) : "还没有填写，填好才能导入"}</span></span>${b.rights ? "" : tagOf(["请先填写", "hot"])}${ic("next")}</a></div>
        ${B.chapters(b).map((c) => `<div class="sec"><h2>${esc(c.name || "开头")}</h2>${c.free.length ? `<button data-act="all" data-id="${c.parts[0].start}">${c.all ? "全不选" : "全选"}</button>` : ""}</div><div class="list">${c.parts.map(row).join("")}</div>`).join("")}${foot}`);
    }
    const refocus = (b) => $(`[data-act=${b.dataset.act}][data-id="${b.dataset.id}"]`)?.focus({ preventScroll: true });
    async function importAll(b) {
      if (!(await flushBook())) return;
      const book = bk.b, todo = B.todo(book), head = "导入后这些章节的分法和标题不能再改。";
      const way = book.translate ? await ask({ title: `导入 ${todo.length} 节？`, text: `${head}正文会交给 AI 翻译和分级，每节翻译后要复核。`, ok: "导入" }) && "check"
        : await ask({ title: `导入 ${todo.length} 节？`, text: head, ok: "", html: `<div class="list menu"><button class="row" data-pick="check"><span class="m"><span class="h">导入，每节推送前再复核</span><span class="s">还没有逐节看过时选这个</span></span></button><button class="row" data-pick="seen"><span class="m"><span class="h">导入，不用再复核</span><span class="s">选中的章节我都看过，轮到时直接推送</span></span></button></div>` });
      if (!way || bk.b !== book || bk.run) return;
      const r = (bk.run = { done: 0, total: todo.length }); bk.paint?.();
      try { // 离开这一页也接着导；中途断了，下次从没导入的接着来
        for (let left = 1; left > 0;) { left = (await (await post(`${url}/import`, { version: book.version, previewed: way === "seen" })).json()).left; r.done = r.total - left; bk.paint?.(); }
        toast(`已导入 ${r.total} 节，按顺序推送`);
      } catch (e) { if (!e.auth) toast(`${e.message}。已导入 ${r.done} 节，可以接着导入`); }
      bk.run = null; await loadBook(key).catch(() => {}); bk.paint?.();
    }
    bookPageOn(ctx, paint, { on: {
      on: (b) => { if (bk.run) return; const p = bk.b.parts.find((x) => x.start === Number(b.dataset.id)); p.on = !p.on; saveSoon(); paint(); refocus(b); },
      all: (b) => { if (bk.run) return; B.flipChapter(bk.b, Number(b.dataset.id)); saveSoon(); paint(); refocus(b); },
      import: importAll,
      tools: async () => {
        if (bk.run) return toast("正在导入，请稍等");
        const s = bk.b.state, k = await menu(bk.b.title, [s && B.canPush(bk.b) && ["push", "推这本", "按顺序排进接下来的推送日"], s === "active" && ["paused", "暂停连载", "还没推送的章节先不推"], s && s !== "active" && ["active", s === "paused" ? "继续连载" : "恢复使用"], s && s !== "stopped" && ["stopped", "停用", "已经推送的章节，组员也看不到", "bad"], !B.used(bk.b) && ["del", "删除这本书", "上传的文件和分节一起删除", "bad"]]);
        if (k === "del") { if (await ask({ title: "删除这本书？", text: "上传的文件和分节会一起删除，不能恢复。", ok: "删除", danger: true })) await run(null, async () => { clearTimeout(bk.timer); bk.dirty = false; await send("DELETE", url); bk.b = null; toast("已删除"); if (ctx.live()) go("/steer/books", true); }); return; }
        if (k === "push") { if (await flushBook() && await pushBook(null, key, { books: bk.d.items.filter((x) => x.progress).map((x) => ({ ...x.progress, key: x.key, translate: x.key === key && bk.b.translate })) })) { await loadBook(key).catch(() => {}); bk.paint?.(); } return; }
        const [title, text, said] = B.ASK[k] || [];
        if (!said || (title && !(await ask({ title, text, ok: k === "stopped" ? "停用" : "暂停", danger: k === "stopped" })))) return;
        if (await bookWrite(null, () => send("PUT", `${url}/state`, { state: k }), said)) { await loadBook(key).catch(() => {}); bk.paint?.(); }
      },
    } });
  }
  async function bookInfo(ctx) {
    const parent = `/steer/books/${ctx.args[0]}`;
    if (!(await needBook(ctx, parent))) return;
    function paint() {
      const b = bk.b, f = bk.f, zh = b.language === "zh";
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar("书籍信息", parent)}<label class="field">书名<input data-f="title" maxlength="190" value="${esc(f.title)}"></label><label class="field">作者<input data-f="author" maxlength="200" value="${esc(f.author)}"></label>
        <label class="field" for="b-theme">主题名${tip("归在“书籍”板块，大家阅读时看到“书籍 · 主题名”。最多 30 字。")}<input id="b-theme" data-f="theme" maxlength="30" aria-label="主题名" value="${esc(f.theme)}"></label>
        <label class="field" for="b-rights">授权依据${tip("只存在平台服务器上，只有管理员能看到，不会发给 AI。")}<textarea class="inp" id="b-rights" data-f="rights" aria-label="授权依据" rows="3" maxlength="1000" placeholder="例如：2026年12月出版社邮件同意，可在团队内部分发学习">${esc(f.rights)}</textarea></label>
        <div class="list">${pickRow("b-level", "难度", [1, 2, 3, 4, 5].map((i) => [i, `${i} ${B.LEVEL[i]}`]), f.level)}${zh ? "" : pickRow("b-tr", "翻译", [["", "不翻译，直接看原文"], ["1", "用 AI 译成中文"]], f.translate ? "1" : "", false, b.state ? "已经排上或推送的不变，后面的按新的来。" : "翻译后要复核才会推送。")}
          ${flip("ai", f.ai, "授权允许把正文交给外部 AI", `${f.translate ? "翻译必须交给 AI，推送后也可以出题" : "打开后，推送过的章节可以用 AI 出题"}。只发标题、主题名和正文，不发授权依据。`, "ai", f.translate)}</div>
        <p class="err" role="alert"></p><div class="actions"><div><button class="btn" data-act="save" ${B.changed(b, f) ? "" : "disabled"}>保存</button></div></div>`);
      $$("textarea").forEach(grow);
    }
    bookPageOn(ctx, paint, {
      sync: null,
      input: ({ target: t }) => { const k = t.dataset.f; if (!k) return; bk.f[k] = t.value; if (t.tagName === "TEXTAREA") grow(t); $(".err").textContent = ""; $("[data-act=save]").disabled = !B.changed(bk.b, bk.f); },
      change: ({ target: t }) => { if (t.id === "b-level") bk.f.level = Number(t.value); else if (t.id === "b-tr") { bk.f.translate = t.value === "1"; bk.f.ai = bk.f.translate || Boolean(bk.b.ai); } else return; paint(); },
      on: {
        ai: () => { bk.f.ai = !bk.f.ai; paint(); $("[data-act=ai]").focus({ preventScroll: true }); },
        save: async (b) => { const lack = B.lack(bk.f); if (lack) { $(".err").textContent = lack; return; } const f = { ...bk.f }; if (await bookWrite(b, () => send("PUT", `${BOOKS}/${bk.b.key}`, { version: bk.b.version, ...f }), "已保存")) { bk.f = B.info(bk.b); if (ctx.live()) back(parent); } },
      },
    });
  }
  /** 读一节：选用、改名、合并到上一节、从段落之间分开。 */
  async function bookPart(ctx) {
    const key = ctx.args[0], start = Number(ctx.args[1]), parent = `/steer/books/${key}`, url = `${BOOKS}/${key}`; let x = null, end = 0, cutting = false;
    if (!(await needBook(ctx, parent))) return;
    const at = () => bk.b.parts.findIndex((p) => p.start === start), to = (n) => `/steer/books/${key}/part/${n}`;
    if (at() < 0) return go(parent, true);
    function paint() {
      const i = at(); if (i < 0) return go(parent, true);
      const b = bk.b, p = b.parts[i], into = B.before(b, start);
      if (x && end !== p.end) { x = null; read(); }
      app.className = "no-tabs";
      ctx.draw(`${navbar(`${i + 1} / ${b.parts.length}`, parent, `<button data-act="step" data-d="-1" aria-label="上一节" ${i ? "" : "disabled"}>${ic("up")}</button><button data-act="step" data-d="1" aria-label="下一节" ${i < b.parts.length - 1 ? "" : "disabled"}>${ic("down")}</button>`)}
        <article class="art"><p class="by">${esc([p.chapter, `${p.minutes} 分钟`].filter(Boolean).join(" · "))}</p><h1>${esc(p.title)}</h1>${B.partTag(p) ? `<span class="tags">${tagOf(B.partTag(p))}${tip(p.locked ? "已经导入，正文有错请到“复核”里修改。" : "")}</span>` : ""}</article>
        ${p.locked ? "" : `<div class="list" style="margin-top:14px"><button type="button" class="row" role="switch" aria-checked="${p.on}" data-act="on"><span class="m"><span class="h">选用这一节</span></span><span class="switch" aria-hidden="true"></span></button></div>
        <div class="btns"><button class="btn quiet" data-act="name">改名</button>${into ? '<button class="btn quiet" data-act="merge">并到上一节</button>' : ""}<button class="btn quiet" data-act="cutting" aria-pressed="${cutting}">${cutting ? "不分了" : "分开"}</button></div>${cutting ? '<p class="hint" role="status">点段落之间的“从这里分开”，下面的内容会成为新的一节。</p>' : ""}`}
        <div class="read" style="margin-top:18px">${!x ? skeleton : x.error ? empty("没有加载出来", x.error) : x.blocks.map((k, n) => `${n && cutting && !p.locked ? `<button class="cutline ${k.level ? "at" : ""}" data-act="cut" data-id="${k.i}" aria-label="从第 ${n + 1} 段分开">从这里分开</button>` : ""}<div class="md" ${b.language === "zh" ? "" : 'lang="en"'}>${MdLite.render(k.md)}</div>`).join("")}</div>`);
    }
    async function read() {
      const p = bk.b.parts[at()]; end = p.end; let r;
      try { r = await getJson(`${url}/text?start=${p.start}&end=${p.end}`); } catch (e) { if (e.auth) return; r = { blocks: [], error: e.message }; }
      if (ctx.live() && end === p.end) { x = r; paint(); }
    }
    bookPageOn(ctx, paint, { on: {
      step: (b) => { const n = bk.b.parts[at() + Number(b.dataset.d)]; if (n) go(to(n.start), true); },
      on: () => { if (bk.run) return; const p = bk.b.parts[at()]; p.on = !p.on; saveSoon(); paint(); $("[data-act=on]").focus({ preventScroll: true }); },
      cutting: () => { cutting = !cutting; paint(); },
      name: async () => {
        const p = bk.b.parts[at()], title = await ask({ title: "改名", html: `<label class="field" style="margin-top:14px">标题<input id="n" maxlength="200" value="${esc(p.title)}"></label><p class="err" role="alert"></p>`, ok: "保存", read: (box) => { const v = $("#n", box).value.trim(); if (!v) $(".err", box).textContent = "每一节都要有标题"; return v || null; } });
        if (title && title !== p.title) await bookWrite(null, () => send("PUT", `${url}/parts`, { version: bk.b.version, parts: B.plan(bk.b).map((q) => (q.start === start ? { ...q, title } : q)) }), "已改名");
      },
      merge: async () => { const into = B.before(bk.b, start); if (await ask({ title: "并到上一节？", text: `内容会接在“${into.title}”后面。`, ok: "合并" })) { bk.paint = null; if (await bookWrite(null, () => send("PUT", `${url}/parts`, { version: bk.b.version, parts: B.merge(bk.b, start) }), "已合并")) { if (ctx.live()) go(to(into.start), true); } else if (ctx.live()) route(); } },
      cut: async (b) => { const n = Number(b.dataset.id); if (await bookWrite(b, () => send("PUT", `${url}/parts`, { version: bk.b.version, parts: B.cut(bk.b, start, x.blocks, n) }), "已分开，可以给新的一节改名") && ctx.live()) go(to(n), true); },
    } });
    await read();
  }

  async function steerPlan(ctx) {
    ctx.draw(navbar("来源与备稿", "/review") + skeleton);
    const show = async () => {
      const [d, h] = await Promise.all([getJson("/daily-articles/plan"), M.loadHealth().catch(() => null)]);
      if (!d.configured) return ctx.draw(navbar("来源与备稿", "/review") + empty("还没有配置 QA Learn"));
      const ev = d.evaluation || {}, ready = d.items.filter((x) => x.stage === "ready").length;
      ctx.draw(`${navbar("来源与备稿", "/review")}
        ${h?.alerts?.length ? `<a class="notice" href="#/health" style="text-decoration:none">${ic("flag")}<div><strong>${esc(h.alerts[0].title)}</strong><br>${h.alerts.length > 1 ? `共 ${h.alerts.length} 项运行异常，` : ""}点按查看</div></a>` : ""}
        ${d.enabled && (d.missing ?? d.per_day - ready) > 0 ? `<div class="notice">${ic("flag")}<div>${d.next_day ? P.name(d.next_day) : "下一次"}的可发布文章不够，请先复核。</div></div>` : ""}
        <div class="sec" style="margin-top:12px"><h2>备稿</h2><span>${d.enabled ? d.next_day ? `下次 ${P.name(d.next_day)}，${Number(d.per_day)} 篇` : "最近没有安排" : "每日发布未开启"}</span></div>
        ${d.items.length ? `<div class="list">${d.items.map((x) => `<div class="row"><span class="m"><span class="h">${esc(x.title)}</span><span class="s">${esc(x.topic)} · ${esc(x.source)}</span></span>${tagOf(STAGE[x.stage] || [x.stage, ""])}</div>`).join("")}</div>` : empty("没有备稿")}
        <div class="sec"><h2>来源</h2><span>${d.sources.length} 个</span></div>
        <div class="list">${d.sources.map((s) => `<div class="row"><span class="m"><span class="h">${esc(s.name)}</span><span class="s">${s.error ? `<b class="bad">同步失败：${esc(s.error)}</b>` : `最近同步 ${esc(when(s.synced_at) || "还没有")}`}${s.gap_at ? "，中间可能有遗漏" : ""}</span></span><span class="val">${s.total ?? "—"} 篇${s.remaining ? `<small>还有 ${Number(s.remaining)} 篇没拉</small>` : ""}</span></div>`).join("")}</div>
        <p class="hint">今天 AI 评估 ${ev.used ?? 0} / ${ev.daily_calls ?? 0} 次${ev.enabled ? "" : "（未开启）"}${ev.paused ? "，已暂停，需要处理" : ""}</p>`);
    };
    page({ sync: () => (ctx.live() ? show() : null) });
    await show();
  }

  /* ═══ 课程与资料 ═══ */
  const EXTS = "csv doc docx gif jpeg jpg markdown md pdf png ppt pptx txt webp xls xlsx".split(" "), MAX = 100 * 1024 * 1024;
  const oldShell = () => !!window.AndroidApp && !shell.canUpload; // 1.3.0 以前的外壳打不开文件选择
  const cKey = (id) => `cdraft:${uid()}:${id}`;
  const cFields = (c) => ({ kind: c?.kind || "course", title: c?.title || "", description: c?.description || "", body: c?.body || "", resource_url: c?.resource_url || "", published: !!c?.published });
  async function contentForm(ctx) {
    const id = Number(ctx.args[0]) || 0, parent = id ? `/learn/${id}` : "/learn";
    if (!S.contents) { ctx.draw(navbar("", parent) + skeleton); await M.loadAll(); }
    const c = id ? S.contents.find((x) => x.id === id) : { kind: ctx.args[0] === "material" ? "material" : "course" };
    if (!ctx.live()) return;
    if (!c || (id && c.creator_id !== uid())) return ctx.draw(navbar("", "/learn") + empty("内容不存在", "可能已被删除，或者不是你创建的"));
    const key = cKey(id), from = cFields(c), kept = store.get(key);
    let e = { ...from, ...kept };
    const dirty = () => JSON.stringify(e) !== JSON.stringify(from);
    function paint() {
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar(id ? "编辑内容" : "新建内容", parent)}${kept && dirty() ? `<div class="notice"><div>已恢复上次没保存的内容</div><button class="btn quiet" data-act="drop">放弃</button></div>` : ""}
        <div class="seg" role="group">${[["course", "课程"], ["material", "资料"]].map(([k, t]) => `<button data-act="kind" data-v="${k}" aria-pressed="${e.kind === k}">${t}</button>`).join("")}</div>
        <label class="field">标题<input id="f-title" maxlength="200" value="${esc(e.title)}"></label><label class="field">简介<textarea class="inp" id="f-description" rows="2" placeholder="一两句话说明讲什么，会显示在卡片上">${esc(e.description)}</textarea></label>
        <label class="field">正文<textarea class="inp" id="f-body" rows="12" placeholder="支持 Markdown，也可以不写正文只放附件">${esc(e.body)}</textarea></label>
        <label class="field">外部链接<input id="f-resource_url" type="url" inputmode="url" maxlength="1000" placeholder="https://" value="${esc(e.resource_url)}"></label>
        <div class="list">${flip("published", e.published, "发布给团队", "关掉时是草稿，只有你能看到。附件和随课答题在保存后添加。")}</div>
        <p class="err" role="alert"></p><div class="actions"><div><button class="btn" data-act="save">保存</button></div></div>`);
    }
    page({
      input: (x) => { const k = x.target.id.slice(2); if (k in e) { e[k] = x.target.value; store.set(key, e); } },
      on: {
        kind: (b) => { e.kind = b.dataset.v; store.set(key, e); $$("[data-act=kind]").forEach((x) => x.setAttribute("aria-pressed", x === b)); },
        flip: (b) => { e.published = !e.published; store.set(key, e); b.setAttribute("aria-checked", e.published); },
        drop: () => { store.del(key); e = { ...from }; route(); },
        save: async (b) => {
          const t = (v) => v.trim() || null, body = { kind: e.kind, title: e.title.trim(), description: t(e.description), body: t(e.body), resource_url: t(e.resource_url), published: e.published }, err = $(".err");
          err.textContent = !body.title ? "请输入标题" : body.resource_url && !/^https?:\/\//i.test(body.resource_url) ? "外部链接要以 http:// 或 https:// 开头" : "";
          if (err.textContent) return;
          await run(b, async () => {
            const r = await (await send(id ? "PUT" : "POST", id ? `/learning/contents/${id}` : "/learning/contents", body)).json();
            store.del(key); await M.loadAll().catch(() => { S.contents = null; });
            toast(body.published ? "已保存，团队可以看到" : "草稿已保存");
            if (ctx.live()) { if (id) back(parent); else go(`/learn/${r.id}`, true); }
          });
        },
      },
    });
    paint();
  }
  const fileMenuItems = (name, own) => [["open", shell.openAttachment ? "用其他应用打开" : "下载"], ["share", "生成分享码", "手机测量大师“码上来”输入即可导入"], own && ["del", "删除附件", "", "bad"]];
  const contentFiles = (c) => `<div class="btns"><button class="btn quiet" data-act="upload">${ic("plus")}添加附件</button><button class="btn quiet" data-act="fromCode">用分享码获取</button></div><input type="file" id="files" multiple hidden accept="${EXTS.map((x) => "." + x).join(",")}"><div id="ups" aria-live="polite"></div>`;
  const contentOwner = (c) => `<div class="sec"><h2>管理</h2></div><div class="list"><a class="row" href="#/learn/${c.id}/edit"><span class="lead mute">${ic("review")}</span><span class="m"><span class="h">编辑内容</span></span>${ic("next")}</a><button class="row" data-act="publish"><span class="lead mute">${ic(c.published ? "x" : "check")}</span><span class="m"><span class="h">${c.published ? "取消发布" : "发布给团队"}</span><span class="s">${c.published ? "变回草稿，只有你能看到" : "现在是草稿，只有你能看到"}</span></span></button><a class="row" href="#/quiz/new/edit/for/${c.id}"><span class="lead mute">${ic("exam")}</span><span class="m"><span class="h">出一份随课答题</span></span>${ic("next")}</a><button class="row" data-act="linkQuiz"><span class="lead mute">${ic("link")}</span><span class="m"><span class="h">关联已有的答题</span></span>${ic("next")}</button><button class="row bad" data-act="remove"><span class="lead bad">${ic("x")}</span><span class="m"><span class="h">删除</span></span></button></div>`;
  /** 带进度的上传。 */
  function upload(url, file, name, progress) {
    return new Promise((done, fail) => {
      const x = new XMLHttpRequest(), form = new FormData();
      form.append("file", file, name); x.open("POST", url); x.setRequestHeader("Authorization", "Bearer " + S.token);
      x.upload.onprogress = (e) => { if (e.lengthComputable) progress(Math.round((e.loaded / e.total) * 100)); };
      x.onload = async () => { if (x.status >= 200 && x.status < 300) return done(JSON.parse(x.responseText || "{}")); fail(new Error(await M.failText({ status: x.status, json: async () => JSON.parse(x.responseText) }))); };
      x.onerror = () => fail(new Error("网络连接失败，请重试")); x.send(form);
    });
  }
  /** 逐个上传，失败的留着可以重试；allow 为空表示不限类型。 */
  async function uploadAll(url, files, allow, done) {
    const box = $("#ups"); let ok = 0;
    for (const file of files) {
      const ext = file.name.split(".").pop().toLowerCase(), el = document.createElement("div");
      el.className = "up"; el.innerHTML = `<span>${esc(file.name)}</span><i></i><b role="status">等待上传</b>`; box?.append(el);
      const say = $("b", el), bar = $("i", el);
      const once = async () => {
        if (allow && !allow.includes(ext)) { say.textContent = "不支持这种文件"; el.classList.add("bad"); return; }
        if (allow && file.size > MAX) { say.textContent = "超过 100 MB"; el.classList.add("bad"); return; }
        el.classList.remove("bad"); say.textContent = "上传中";
        try { await upload(url, file, file.name, (p) => { bar.style.setProperty("--p", p / 100); say.textContent = p < 100 ? `${p}%` : "正在保存"; }); ok++; el.remove(); }
        catch (e) { el.classList.add("bad"); say.innerHTML = `${esc(e.message)} <button>重试</button>`; $("button", say).onclick = async () => { const n = ok; await once(); if (ok > n) done(); }; }
      };
      await once();
    }
    if (ok) { toast(ok > 1 ? `${ok} 个附件已上传` : "附件已上传"); done(); }
  }
  /** 附件区的共用操作：选文件上传、用分享码取文件。 */
  const uploads = (url, allow, done) => ({
    upload: () => (oldShell() ? toast("请先把 App 更新到 1.3.0，才能从手机选文件") : $("#files").click()),
    fromCode: async () => { const f = await fetchByCode(allow); if (f) await uploadAll(url, [f], allow, done); },
  });
  const pickFiles = (url, allow, done) => async (e) => { if (e.target.id !== "files") return; const list = [...e.target.files]; e.target.value = ""; if (list.length) await uploadAll(url, list, allow, done); };
  function bindContent(ctx, c) {
    const me = c.creator_id === uid(), redraw = async () => { await M.loadAll(); if (ctx.live()) route(); }, url = `/learning/contents/${c.id}/files`;
    if (!me) return page({});
    page({
      change: pickFiles(url, EXTS, redraw),
      on: {
        ...uploads(url, EXTS, redraw),
        publish: (b) => run(b, async () => { await send("PUT", `/learning/contents/${c.id}`, { ...cFields(c), description: c.description, body: c.body, resource_url: c.resource_url, published: !c.published }); toast(c.published ? "已取消发布" : "已发布，团队可以看到"); await redraw(); }),
        linkQuiz: async () => {
          const xs = (S.quizzes || []).filter((q) => q.is_creator), k = xs.length ? await menu("关联答题", xs.map((q) => [q.id, q.title, q.content_id === c.id ? "已关联，点按解除" : q.content_id ? `现在关联“${q.content?.title || "其他内容"}”` : "独立答题"])) : toast("你还没有出过题");
          if (!k) return;
          const q = xs.find((x) => String(x.id) === k), off = q.content_id === c.id;
          await run(null, async () => { await send("PUT", `/learning/quizzes/${q.id}/content`, { content_id: off ? null : c.id }); toast(off ? "已解除关联" : "已关联"); await redraw(); });
        },
        remove: async () => { if (await ask({ title: "删除这份内容？", text: "附件会一起删除，关联的答题会变成独立答题。删除后无法恢复。", ok: "删除", danger: true })) await run(null, async () => { await send("DELETE", `/learning/contents/${c.id}`); store.del(cKey(c.id)); await M.loadAll(); toast("已删除"); if (ctx.live()) back("/learn"); }); },
      },
    });
  }

  /* ═══ 分享码 ═══ */
  const NAME_BAD = /[\\/:*?"<>|\u0000-\u001f]/;
  const nameHtml = (v, hint, about = "") => `<label class="field" for="n" style="margin-top:14px">文件名${tip(about)}<input id="n" aria-label="文件名" maxlength="180" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(v)}"></label>${hint ? `<p class="hint" style="margin-top:-8px">${hint}</p>` : ""}<p class="err" role="alert"></p>`;
  const readName = (allow) => (box) => { const v = $("#n", box).value.trim(), ext = v.includes(".") ? v.split(".").pop().toLowerCase() : "", bad = !v ? "请填写文件名" : NAME_BAD.test(v) ? '文件名不能包含 \\ / : * ? " < > |' : allow && !allow.includes(ext) ? (ext ? `这里不支持 .${ext} 文件` : "文件名缺少后缀") : ""; $(".err", box).textContent = bad; return bad ? null : v; };
  const loadQr = () => (window.qrcode ? Promise.resolve() : new Promise((ok, no) => { const s = Object.assign(document.createElement("script"), { src: "/static/vendor/qrcode.js?v=2.0.4", onload: ok, onerror: no }); document.head.append(s); }));
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { const t = Object.assign(document.createElement("textarea"), { value: text }); t.style.cssText = "position:fixed;opacity:0"; document.body.append(t); t.select(); const ok = document.execCommand("copy"); t.remove(); return ok; }
  }
  async function shareFile(url, name) {
    const as = await ask({ title: "生成分享码", html: nameHtml(name, "", "手机按后缀识别文件类型，后缀不对会导致无法导入。改名不转换内容。"), ok: "生成", read: readName() });
    if (!as) return;
    toast("正在生成分享码");
    await run(null, async () => {
      const blob = await (await api(url)).blob(), form = new FormData();
      if (blob.size > 200e6) throw new Error("文件超过 200 MB，码上分享不支持");
      form.append("file", blob, as);
      const r = await (await api("/api/share-code/shares", { method: "POST", body: form })).json();
      let svg = ""; try { await loadQr(); const q = window.qrcode(0, "M"); q.addData(r.qr_text); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 8, scalable: true }); } catch { /* 没有二维码时仍可输入分享码 */ }
      if (await ask({ title: "分享码", html: `<div class="share"><b>${esc(r.code)}</b>${svg ? `<div class="qr" role="img" aria-label="分享二维码">${svg}</div>` : ""}</div><p>${esc(r.filename)}，${when(r.expires_at, true)} 前有效。拿到码的人都能下载，请勿外传。${tip("手机打开测量大师“码上来”，输入分享码或扫码即可导入。")}</p>`, ok: "复制分享码", cancel: "关闭" })) toast((await copy(r.code)) ? "已复制" : "复制失败，请手动输入");
    });
  }
  /** 输入分享码取回一个文件；取消或失败返回 undefined。 */
  async function fetchByCode(allow) {
    const code = await ask({ title: "用分享码获取文件", html: '<label class="field" for="n" style="margin-top:14px">分享码' + tip("来自手机测量大师“码上分享”，也可以粘贴二维码里的链接。") + '<input id="n" aria-label="分享码" maxlength="300" autocapitalize="none" autocorrect="off" placeholder="例如 0551"></label><p class="err" role="alert"></p>', ok: "查找文件", read: (box) => { const raw = $("#n", box).value.trim(), m = /[?&]code=([0-9A-Za-z]+)/.exec(raw), v = m ? m[1] : raw.replace(/\s+/g, ""); if (/^[0-9A-Za-z]{4,12}$/.test(v)) return v; $(".err", box).textContent = "分享码应为 4 位以上的数字或字母"; return null; } });
    if (!code) return undefined;
    const info = await run(null, () => getJson(`/api/share-code/shares/${encodeURIComponent(code)}`));
    if (!info) return undefined;
    const as = await ask({ title: "找到文件", html: nameHtml(info.filename, `${size(info.size)}${info.expires_at ? `，${when(info.expires_at, true)} 前有效` : ""}`), ok: "获取并添加", read: readName(allow) });
    if (!as) return undefined;
    toast("正在获取");
    return run(null, async () => { const blob = await (await api(`/api/share-code/shares/${encodeURIComponent(info.code)}/download`)).blob(); if (info.size && blob.size !== info.size) throw new Error("文件没有下载完整，请重试"); return new File([blob], as); });
  }

  /* ═══ 出题 ═══ */
  // 出题页内部的题目：t 题型，options 选项（x 内容、ok 是否正确），refs 参考答案，mode 与 n 是填空批改方式
  const MODES = [["exact", "必须一字不差", "与任一参考答案完全一致才得分"], ["contains", "包含答案即可", "连续包含任一参考答案即得分，不区分英文大小写"], ["normalized", "忽略标点和空格", "去掉空白、标点并统一全半角和大小写后，与任一参考答案一致即得分"], ["match_any", "写出任意一个", "可以写多个，用换行、逗号或分号隔开，命中任一参考答案即得分"], ["match_count", "写出指定个数", "可以写多个，用换行、逗号或分号隔开，命中指定数量的不同参考答案才得分"]];
  const KIND = { ...TYPE, judge: "判断题" }, isPick = (q) => q.t === "single_choice" || q.t === "multiple_choice";
  const newQ = (t) => ({ t, prompt: "", score: t === "short_answer" ? 5 : 2, options: [{ x: "", ok: false }, { x: "", ok: false }, { x: "", ok: false }, { x: "", ok: false }], refs: [""], mode: "exact", n: 1, yes: true });
  const fromQuiz = (q) => ({ ...newQ(q.question_type), prompt: q.prompt, score: q.score, ...(q.options?.length ? { options: q.options.map((x) => ({ x, ok: (q.correct_answers || []).includes(x) })) } : {}), refs: q.question_type === "fill_blank" && q.correct_answers?.length ? [...q.correct_answers] : [""], mode: q.fill_grading_mode || "exact", n: q.match_count || 1 });
  const trimmed = (xs) => xs.map((x) => x.trim()).filter(Boolean);
  const toQuiz = (q) => ({ question_type: q.t, prompt: q.prompt.trim(), score: Number(q.score), options: isPick(q) ? trimmed(q.options.map((o) => o.x)) : [], correct_answers: isPick(q) ? trimmed(q.options.filter((o) => o.ok).map((o) => o.x)) : q.t === "fill_blank" ? trimmed(q.refs) : [], fill_grading_mode: q.t === "fill_blank" ? q.mode : null, match_count: q.t === "fill_blank" && q.mode === "match_count" ? Number(q.n) : 1 });
  // 历史考核的题目用字母作选项编号，多一种判断题
  const OLD = { single: "single_choice", multi: "multiple_choice", judge: "judge", blank: "fill_blank", short: "short_answer" }, NEW = Object.fromEntries(Object.entries(OLD).map(([a, b]) => [b, a]));
  const fromOld = (q) => ({ ...newQ(OLD[q.type]), prompt: q.prompt, score: q.score, ...(q.options?.length ? { options: q.options.map((o) => ({ x: o.text, ok: [].concat(q.answer ?? []).includes(o.key) })) } : {}), refs: q.type === "blank" && q.answer?.length ? [...q.answer] : [q.type === "short" ? q.answer || "" : ""], yes: String(q.answer) !== "false" });
  const toOld = (q) => { const o = q.options.filter((x) => x.x.trim()).map((x, i) => ({ key: LETTER[i], text: x.x.trim(), ok: x.ok })), ok = o.filter((x) => x.ok).map((x) => x.key); return { type: NEW[q.t], prompt: q.prompt.trim(), score: Number(q.score), ...(isPick(q) ? { options: o.map(({ key, text }) => ({ key, text })) } : {}), answer: q.t === "single_choice" ? ok[0] : q.t === "multiple_choice" ? ok : q.t === "judge" ? String(q.yes) : q.t === "fill_blank" ? trimmed(q.refs) : q.refs[0].trim() }; };
  /** 一道题还差什么，填完整返回空。 */
  function lack(q, old) {
    const s = Number(q.score), xs = trimmed(q.options.map((o) => o.x)), refs = trimmed(q.refs);
    if (!q.prompt.trim()) return "请填写题干";
    if (!(s > 0 && s <= 10000)) return "分值必须大于 0 且不超过 10000";
    if (old && !Number.isInteger(s)) return "分值要填整数";
    if (isPick(q)) {
      if (xs.length < 2) return "至少要有两个选项";
      if (new Set(xs).size !== xs.length) return "选项内容不能重复";
      const ok = q.options.filter((o) => o.ok), full = ok.filter((o) => o.x.trim());
      if (ok.length !== full.length) return "正确答案的内容还没有填写";
      if (!ok.length) return "请选择正确答案";
      if (q.t === "single_choice" && ok.length > 1) return "单选题只能有一个正确答案";
    }
    if (q.t === "fill_blank") {
      if (!refs.length) return "请填写参考答案";
      if (new Set(refs).size !== refs.length) return "参考答案不能重复";
      if (q.mode === "match_count" && !(Number.isInteger(Number(q.n)) && q.n >= 1 && q.n <= refs.length)) return "匹配数量必须是正整数，且不能超过参考答案数量";
    }
    return "";
  }
  /**
   * 出题。kind 为 quiz（答题活动）或 assess（历史考核）；id 为 0 时新建，content 是要关联的课程。
   * 题目列表和单题是两页，填的内容随写随存在本机。
   */
  let ed = null;
  async function openDraft(kind, id, content) {
    const key = `qdraft:${uid()}:${kind}:${id}`, kept = store.get(key), old = kind === "assess";
    if (ed?.key === key) return ed;
    const src = id ? await getJson(old ? `/learning/assessments/${id}/edit` : `/learning/quizzes/${id}`) : { title: "", description: "", content_id: content || null, questions: [] };
    const base = JSON.stringify([src.title, src.description, src.content_id, src.questions]);
    const clean = { title: src.title || "", description: src.description || "", content_id: src.content_id ?? null, questions: (src.questions || []).map(old ? fromOld : fromQuiz), base };
    return (ed = { key, old, id, src, clean, moved: !!kept && kept.base !== base, v: kept || JSON.parse(JSON.stringify(clean)), kept: !!kept });
  }
  const keep = () => store.set(ed.key, ed.v);
  const forget = () => { store.del(ed.key); ed = null; };
  const editPath = (kind, id) => (kind === "assess" ? `/assess/${id}/edit` : `/quiz/${id || "new"}/edit`);
  async function editList(ctx, kind, id, content) {
    const old = kind === "assess"; let up = old ? "/topics" : id ? `/stats/${id}` : content ? `/learn/${content}` : "/exam"; const here = editPath(kind, id);
    ctx.draw(navbar(old ? "出题" : "答题活动", up) + skeleton);
    // 每次都以服务端的为准核对一遍；从单题页回来不算“恢复”
    const on = ed?.key === `qdraft:${uid()}:${kind}:${id}`; ed = null;
    const e = await openDraft(kind, id, content);
    if (!ctx.live()) return;
    if (on) e.kept = false;
    if (old) up = `/topics/${e.src.topic_id}`;
    if (content && !id) { e.v.content_id = content; }
    if (!old && id && (e.src.status !== "draft" || !e.src.is_creator)) { forget(); return go(`/stats/${id}`, true); }
    if (old && e.src.status && e.src.status !== "drafting") { forget(); return go("/topics", true); }
    if (!old && !S.contents) await M.loadAll();
    const v = () => e.v, mine = (S.contents || []).filter((c) => c.published || c.creator_id === uid());
    function paint() {
      const qs = v().questions, sum = qs.reduce((s, q) => s + (Number(q.score) || 0), 0);
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar(old ? `出题（第 ${Number(e.src.round_no) || 1} 轮）` : id ? "编辑答题" : "新建答题", up)}
        ${e.moved ? '<div class="notice" role="alert"><div>这份题目在别处改过，下面是你本机没保存的内容。继续保存会覆盖那边的修改。</div><button class="btn quiet" data-act="drop">用最新的</button></div>' : e.kept ? '<div class="notice"><div>已恢复上次没保存的内容</div><button class="btn quiet" data-act="drop">放弃</button></div>' : ""}
        ${old ? "" : `<label class="field">标题<input id="t" maxlength="200" value="${esc(v().title)}"></label><label class="field">说明<textarea class="inp" id="d" rows="2" placeholder="答题前显示给大家看，可以不填">${esc(v().description)}</textarea></label><div class="list">${pickRow("content", "关联课程", [["", "不关联"], ...mine.map((c) => [c.id, c.title])], v().content_id ?? "")}</div>`}
        <div class="sec"><h2>题目</h2><span>${qs.length} 题，共 ${num(sum)} 分</span></div>
        ${qs.length ? `<div class="list">${qs.map((q, i) => { const bad = lack(q, old); return `<div class="row two"><a href="#${here}/${i + 1}"><span class="lead mute n">${i + 1}</span><span class="m"><span class="h clamp">${esc(q.prompt.trim() || "还没有填写题干")}</span><span class="s">${KIND[q.t]}，${num(q.score)} 分${bad ? `<b class="bad">，${bad}</b>` : ""}</span></span></a><button class="more" data-act="qmenu" data-i="${i}" aria-label="调整第 ${i + 1} 题">${ic("more")}</button></div>`; }).join("")}</div>` : empty("还没有题目", "点下面的按钮添加第一题")}
        <div class="btns"><button class="btn quiet wide" data-act="add">${ic("plus")}添加题目</button></div>
        <div class="actions"><div>${old ? '<button class="btn quiet" data-act="save">保存草稿</button><button class="btn" data-act="release">发布答题</button>' : '<button class="btn" data-act="save">保存草稿</button>'}</div></div>`);
    }
    async function save(b) {
      const qs = v().questions;
      if (!old && !v().title.trim()) { $("#t").focus(); toast("请填写标题"); return null; }
      if (!qs.length) { toast("请至少添加一道题目"); return null; }
      const i = qs.findIndex((q) => lack(q, old));
      if (i >= 0) { toast(`第 ${i + 1} 题：${lack(qs[i], old)}`); go(`${here}/${i + 1}`); return null; }
      return run(b, async () => {
        if (old) { await send("PUT", `/learning/assessments/${id}/questions`, { questions: qs.map(toOld) }); forget(); return { id }; }
        const r = await (await send(id ? "PUT" : "POST", id ? `/learning/quizzes/${id}` : "/learning/quizzes", { title: v().title.trim(), description: v().description.trim() || null, content_id: v().content_id, questions: qs.map(toQuiz) })).json();
        forget(); S.quizzes = null;
        return r;
      });
    }
    page({
      input: (x) => { if (x.target.id === "t") v().title = x.target.value; else if (x.target.id === "d") v().description = x.target.value; else return; keep(); },
      change: (x) => { if (x.target.id === "content") { v().content_id = Number(x.target.value) || null; keep(); } },
      on: {
        drop: async () => { if (await ask({ title: "放弃本机的修改？", text: "没保存的题目会被清除。", ok: "放弃", danger: true })) { forget(); route(); } },
        add: async () => { const t = await menu("添加题目", Object.entries(KIND).filter(([k]) => old || k !== "judge").map(([k, n]) => [k, n])); if (!t || !ctx.live()) return; v().questions.push(newQ(t)); keep(); go(`${here}/${v().questions.length}`); },
        qmenu: async (b) => {
          const qs = v().questions, i = Number(b.dataset.i), k = await menu(`第 ${i + 1} 题`, [i > 0 && ["up", "上移"], i < qs.length - 1 && ["down", "下移"], ["copy", "复制一份"], ["del", "删除", "", "bad"]]);
          if (!k || !ctx.live()) return;
          const [q] = k === "copy" ? [JSON.parse(JSON.stringify(qs[i]))] : qs.splice(i, 1);
          if (k !== "del") qs.splice(k === "up" ? i - 1 : i + 1, 0, q);
          keep(); paint();
        },
        save: async (b) => { const r = await save(b); if (!r) return; toast("题目已保存，开始前其他人看不到"); if (ctx.live()) { if (id) back(up); else go(`/stats/${r.id}`, true); } },
        release: async (b) => { if (v().questions.some((q) => lack(q, true)) || !v().questions.length) return void save(b); if (!(await ask({ title: "发布答题？", text: "发布后题目不能再改，其余成员会收到答题通知。", ok: "发布" }))) return; if (!(await save(b))) return; if (await run(null, async () => { await post(`/learning/assessments/${id}/publish`, {}); return true; })) toast("已发布，成员可以开始答题"); if (ctx.live()) back(up); },
      },
    });
    paint();
  }
  async function editQuestion(ctx, kind, id, no) {
    const old = kind === "assess", parent = editPath(kind, id);
    ctx.draw(navbar("", parent) + skeleton);
    const e = await openDraft(kind, id), q = e.v.questions[no - 1];
    if (!ctx.live()) return;
    if (!q) return go(parent, true);
    function paint(focus) {
      const one = q.t === "single_choice";
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar(`第 ${no} 题`, parent, `<span class="n">共 ${e.v.questions.length} 题</span>`)}
        <div class="list" style="margin-bottom:16px">${pickRow("type", "题型", Object.entries(KIND).filter(([k]) => old || k !== "judge"), q.t)}<label class="row pick"><span class="m"><span class="h">分值</span></span><input id="score" type="number" inputmode="decimal" min="0.5" step="${old ? 1 : 0.5}" value="${esc(q.score)}"></label></div>
        <label class="field" for="prompt">题干${tip(q.t === "short_answer" && !old ? "简答题交卷后由你批阅。" : "")}<textarea class="inp" id="prompt" aria-label="题干" rows="4">${esc(q.prompt)}</textarea></label>
        ${isPick(q) ? `<div class="sec" style="margin-top:8px"><h2>选项</h2><span>${one ? "点圆圈设为正确答案" : "勾选所有正确答案"}</span></div>${q.options.map((o, i) => `<div class="optline"><button class="mark ${one ? "" : "multi"}" role="${one ? "radio" : "checkbox"}" aria-checked="${o.ok}" data-act="right" data-i="${i}" aria-label="${LETTER[i] || i + 1} 设为正确答案">${o.ok ? ic("check") : LETTER[i] || i + 1}</button><textarea class="inp" rows="1" data-o="${i}" placeholder="选项 ${LETTER[i] || i + 1}" aria-label="选项 ${LETTER[i] || i + 1}">${esc(o.x)}</textarea><button class="more" data-act="delo" data-i="${i}" aria-label="删除选项 ${LETTER[i] || i + 1}" ${q.options.length > 2 ? "" : "disabled"}>${ic("x")}</button></div>`).join("")}<button class="btn quiet wide" data-act="addo">${ic("plus")}添加选项</button>` : ""}
        ${q.t === "judge" ? `<div class="sec" style="margin-top:8px"><h2>正确答案</h2></div><div class="seg">${[[true, "对"], [false, "错"]].map(([v, t]) => `<button data-act="yes" data-v="${v}" aria-pressed="${q.yes === v}">${t}</button>`).join("")}</div>` : ""}
        ${q.t === "fill_blank" ? `<button class="btn quiet" data-act="blank">在题干里插入填空位</button><div class="sec"><h2>参考答案</h2><span>${old ? "写出任意一个即得分" : "每格填一个"}</span></div>${q.refs.map((r, i) => `<div class="optline"><textarea class="inp" rows="1" data-r="${i}" placeholder="参考答案 ${i + 1}" aria-label="参考答案 ${i + 1}">${esc(r)}</textarea><button class="more" data-act="delr" data-i="${i}" aria-label="删除参考答案 ${i + 1}" ${q.refs.length > 1 ? "" : "disabled"}>${ic("x")}</button></div>`).join("")}<button class="btn quiet wide" data-act="addr">${ic("plus")}添加参考答案</button>
          ${old ? "" : `<div class="list" style="margin-top:16px">${pickRow("fill", "批改方式", MODES, q.mode, false, `${MODES.find((m) => m[0] === q.mode)[2]}。多个空位写在同一个答案框里，不逐个计分。`)}${q.mode === "match_count" ? `<label class="row pick"><span class="m"><span class="h">至少写出几个</span></span><input id="n" type="number" inputmode="numeric" min="1" value="${esc(q.n)}"></label>` : ""}</div>`}` : ""}
        ${q.t === "short_answer" ? (old ? `<label class="field">参考答案<textarea class="inp" id="ref" rows="3" placeholder="只给你批改时看，可以不填">${esc(q.refs[0])}</textarea></label>` : "") : ""}
        <p class="err" role="alert"></p><div class="actions"><div>${no < e.v.questions.length ? `<button class="btn quiet" data-act="next">下一题</button>` : `<button class="btn quiet" data-act="again">再加一题</button>`}<button class="btn" data-act="done">完成</button></div></div>`);
      $$("textarea").forEach(grow);
      if (focus) $(focus)?.focus();
    }
    const ready = () => { const bad = lack(q, old); $(".err").textContent = bad; return !bad; };
    page({
      input: (x) => { const t = x.target, d = t.dataset; if (d.o) q.options[d.o].x = t.value; else if (d.r) q.refs[d.r] = t.value; else if (t.id === "prompt") q.prompt = t.value; else if (t.id === "score") q.score = t.value; else if (t.id === "n") q.n = t.value; else if (t.id === "ref") q.refs[0] = t.value; else return; if (t.tagName === "TEXTAREA") grow(t); keep(); $(".err").textContent = ""; },
      change: (x) => { if (x.target.id === "type") { q.t = x.target.value; if (q.t === "single_choice") { let seen = false; for (const o of q.options) { if (o.ok && seen) o.ok = false; seen ||= o.ok; } } } else if (x.target.id === "fill") q.mode = x.target.value; else return; keep(); paint(); },
      on: {
        right: (b) => { const i = Number(b.dataset.i); if (q.t === "single_choice") q.options.forEach((o, k) => { o.ok = k === i; }); else q.options[i].ok = !q.options[i].ok; keep(); paint(); },
        delo: (b) => { q.options.splice(b.dataset.i, 1); keep(); paint(); }, addo: () => { q.options.push({ x: "", ok: false }); keep(); paint(`[data-o="${q.options.length - 1}"]`); },
        delr: (b) => { q.refs.splice(b.dataset.i, 1); keep(); paint(); }, addr: () => { q.refs.push(""); keep(); paint(`[data-r="${q.refs.length - 1}"]`); },
        yes: (b) => { q.yes = b.dataset.v === "true"; keep(); paint(); },
        blank: () => { const t = $("#prompt"); t.setRangeText(" ______ ", t.selectionStart, t.selectionEnd, "end"); q.prompt = t.value; keep(); t.focus(); },
        next: () => ready() && go(`${parent}/${no + 1}`, true), done: () => ready() && back(parent),
        again: () => { if (!ready()) return; e.v.questions.push(newQ(q.t)); keep(); go(`${parent}/${no + 1}`, true); },
      },
    });
    paint(q.prompt ? "" : "#prompt");
  }
  async function preview(ctx) {
    const id = Number(ctx.args[0]), parent = `/stats/${id}`, url = `/learning/quizzes/${id}`;
    ctx.draw(navbar("预览答题", parent) + skeleton);
    const quiz = await getJson(`${url}?preview=true`);
    if (quiz.preview_submission_id) await send("DELETE", `${url}/preview`);
    if (!ctx.live()) return;
    if (!quiz.questions.length) return ctx.draw(navbar("预览答题", parent) + empty("还没有题目"));
    const key = `preview:${uid()}:${id}`; store.del(key);
    M.paper(ctx, { title: `预览：${quiz.title}`, intro: quiz.description, parent, qs: quiz.questions, key, confirm: "这是预览，只用来检查题目和判分，不计入统计。", send: async (ans) => {
      await post(`${url}/submissions`, { answers: quiz.questions.map((q) => ({ question_id: q.id, answer: ans[q.id] })), is_preview: true });
      const mine = (await getJson(`${url}/submissions`)).find((s) => s.is_preview);
      store.del(key); toast("预览答卷已提交"); go(mine ? `/stats/${id}/sub/${mine.id}` : parent, true);
    } });
  }

  /* ═══ 答题管理：进度、统计、批阅、发布 ═══ */
  S.statTab = "stat";
  const subName = (s) => (s.is_preview ? "我的预览" : s.username);
  async function quizAdmin(ctx) {
    const id = Number(ctx.args[0]), url = `/learning/quizzes/${id}`;
    ctx.draw(navbar("", "/exam") + skeleton);
    let quiz, s, subs;
    async function load() {
      quiz = await getJson(url);
      if (!quiz.is_creator) return;
      const draft = quiz.status === "draft", list = !draft && S.statTab === "subs";
      [s, subs] = await Promise.all([draft ? null : getJson(`${url}/stats`), list ? getJson(`${url}/submissions`) : null]);
    }
    const TAG = { draft: ["草稿", ""], open: ["答题中", "hot"], closed: ["已结束", ""] };
    const choice = (q, stat) => (q.options?.length ? q.options.map((o, k) => { const n = stat ? q.answers.filter((a) => [].concat(a.answer ?? []).includes(o)).length : 0; return `<div class="opt ${q.question_type === "multiple_choice" ? "multi" : ""} ${q.correct_answers?.includes(o) ? "good" : ""}"><span class="c">${LETTER[k] || k + 1}</span><span class="x">${esc(o)}</span>${stat && q.answers.length ? `<span class="cnt">${n} 人</span>` : ""}</div>`; }).join("") : q.correct_answers?.length ? `<dl class="kv"><dt>参考答案</dt><dd>${esc(q.correct_answers.join("；"))}</dd></dl>` : "");
    const card = (q, stat) => `<article class="ans"><div class="hd"><span>第 ${q.position} 题，${TYPE[q.question_type] || ""}</span><span>${!stat ? `${num(q.score)} 分` : q.correct_rate === null ? (q.answered_count ? "待批阅" : "无人作答") : `正确率 ${num(q.correct_rate)}%`}</span></div><div class="p">${esc(q.prompt)}</div>${choice(q, stat)}
      ${stat && q.answers.length ? `<details><summary>${q.answers.length} 人的答案</summary>${q.answers.map((a) => `<div class="who"><b>${esc(a.username)}</b><span>${esc(ansText(a.answer))}</span>${a.is_correct === null ? '<span class="tag" style="flex:none">待批</span>' : a.is_correct ? '<span class="tag ok" style="flex:none">对</span>' : '<span class="tag bad" style="flex:none">错</span>'}</div>`).join("")}</details>` : ""}</article>`;
    function paint() {
      if (!quiz.is_creator) return ctx.draw(navbar("", "/exam") + empty("只有出题人能查看"));
      const draft = quiz.status === "draft", closed = quiz.status === "closed", wait = s ? s.submitted_count - s.graded_count : 0;
      const real = subs?.filter((x) => !x.is_preview) || [];
      app.className = "no-tabs has-actions";
      ctx.draw(`${navbar("", "/exam", `<button data-act="quizMenu" aria-label="更多操作">${ic("more")}</button>`)}<article class="art">${tagOf(quiz.results_released ? ["成绩已发布", "ok"] : TAG[quiz.status])}<h1>${esc(quiz.title)}</h1><p class="by">${quiz.question_count} 题，满分 ${num(quiz.total_points)}${quiz.content ? ` · 随课答题：<a href="#/learn/${quiz.content.id}">${esc(quiz.content.title)}</a>` : ""}</p>${quiz.description ? `<p class="lede">${esc(quiz.description)}</p>` : ""}</article>
        ${draft ? quiz.questions.map((q) => card(q)).join("") : `<div class="score"><div class="big">${s.submitted_count}<small> / ${s.expected_count} 人已交卷</small></div><div class="r">已批阅 ${s.graded_count} 份${wait ? `<br>还有 ${wait} 份待批` : ""}</div></div><div class="prog" style="margin-bottom:18px"><i style="width:${s.expected_count ? Math.min(100, (s.submitted_count / s.expected_count) * 100) : 0}%"></i></div>
        ${segs("statTab", [["stat", "题目统计"], ["subs", "答卷", s.submitted_count]])}
        ${S.statTab === "subs" ? (subs?.length ? `<div class="list">${subs.map((x) => `<a class="row" href="#/stats/${id}/sub/${x.id}"><span class="m"><span class="h">${esc(subName(x))}</span><span class="s">${when(x.submitted_at)} 交卷${x.is_preview ? "，不计入统计" : ""}</span></span>${x.status === "graded" ? `<span class="val">${num(x.total_score)} 分</span>` : '<span class="go">批阅</span>'}</a>`).join("")}</div>` : empty("还没有人交卷")) : s.questions.map((q) => card(q, true)).join("")}`}
        <div class="actions"><div>${draft ? `<a class="btn quiet" href="#/quiz/${id}/edit">编辑题目</a><button class="btn" data-act="start">开始答题</button>` : quiz.status === "open" ? '<button class="btn line" data-act="close">结束答题</button>' : quiz.results_released ? '<button class="btn quiet" data-act="release">重新设置成绩公布方式</button>' : wait ? `<button class="btn" data-act="grade">批阅（还有 ${wait} 份）</button>` : '<button class="btn" data-act="release">发布成绩</button>'}</div></div>`);
    }
    const again = async () => { await load(); if (ctx.live()) paint(); };
    const act = (job, said) => run(null, async () => { await job(); toast(said); S.quizzes = null; await again(); M.loadAll().catch(() => {}); return true; });
    const start = async () => { const hidden = quiz.content && !quiz.content.published ? `关联的“${quiz.content.title}”还没有发布：成员能答题，但看不到课程内容。` : ""; if (await ask({ title: "开始答题？", text: `开始后大家都能看到题目，题目不能再改。${hidden}`, ok: "开始" })) act(() => post(`${url}/start`), "答题已开始"); };
    page({
      sync: again,
      on: {
        start, seg: (b) => { S.statTab = b.dataset.v; run(null, again); },
        close: async () => { if (await ask({ title: "结束答题？", text: "结束后没有交卷的人不能再提交。", ok: "结束", danger: true })) act(() => post(`${url}/close`), "答题已结束"); },
        release: async () => { const k = await menu("发布成绩", [["show", "发布成绩并公开参考答案", "每个人能看到自己的得分和正确答案"], ["hide", "只发布成绩", "每个人只能看到自己的得分"]]); if (k) act(() => post(`${url}/release`, { show_answers: k === "show" }), "成绩已发布"); },
        grade: () => run(null, async () => { const x = (await getJson(`${url}/submissions`)).find((y) => !y.is_preview && y.status !== "graded"); if (x) { S.statTab = "subs"; go(`/stats/${id}/sub/${x.id}`); } }),
        quizMenu: async () => {
          const draft = quiz.status === "draft", k = await menu(quiz.title, [quiz.status !== "closed" && ["preview", "预览答题", "试答一遍，检查题目和判分"], ["link", quiz.content_id ? "更换或解除关联的课程" : "关联到课程"], draft && ["del", "删除草稿", "", "bad"]]);
          if (k === "preview") go(`/quiz/${id}/preview`);
          else if (k === "del") { if (await ask({ title: "删除这份草稿？", text: "删除后无法恢复。", ok: "删除", danger: true })) await run(null, async () => { await send("DELETE", url); store.del(`qdraft:${uid()}:quiz:${id}`); S.quizzes = null; toast("已删除"); back("/exam"); }); }
          else if (k === "link") {
            if (!S.contents) await M.loadAll();
            const to = await menu("关联到课程", [quiz.content_id && ["0", "解除关联", "变成独立答题"], ...S.contents.filter((c) => (c.published || c.creator_id === uid()) && c.id !== quiz.content_id).map((c) => [c.id, c.title, c.kind === "course" ? "课程" : "资料"])]);
            if (to) act(() => send("PUT", `${url}/content`, { content_id: Number(to) || null }), to === "0" ? "已解除关联" : "已关联");
          }
        },
      },
    });
    await load();
    if (ctx.live()) paint();
  }
  /** 批阅一份答卷。客观题已自动判分，可以改；每题都要有分才能保存。 */
  async function gradeSub(ctx) {
    const id = Number(ctx.args[0]), sid = Number(ctx.args[1]), parent = `/stats/${id}`, url = `/learning/quizzes/${id}/submissions`;
    ctx.draw(navbar("", parent) + skeleton);
    const subs = await getJson(url), x = subs.find((s) => s.id === sid);
    if (!ctx.live()) return;
    if (!x) return ctx.draw(navbar("", parent) + empty("答卷不存在"));
    const todo = subs.filter((s) => s.id !== sid && !s.is_preview && s.status !== "graded"), key = `grade:${uid()}:${sid}`, kept = store.get(key, {});
    const g = Object.fromEntries(x.answers.map((a) => [a.question_id, { s: a.awarded_score ?? "", c: a.reviewer_comment || "", ...kept[a.question_id] }])), sum = () => x.answers.reduce((n, a) => n + (Number(g[a.question_id].s) || 0), 0), total = x.answers.reduce((n, a) => n + a.max_score, 0);
    app.className = "no-tabs has-actions";
    ctx.draw(`${navbar("", parent)}<article class="art"><h1>${esc(subName(x))}</h1><p class="by">${when(x.submitted_at)} 交卷${x.is_preview ? "，预览答卷不计入统计" : ""}</p></article>
      <div class="score"><div class="big"><span id="sum">${num(sum())}</span><small> / ${num(total)} 分</small></div><div class="r">${x.status === "graded" ? "已批阅" : "待批阅"}</div></div>
      ${x.answers.map((a, i) => `<div class="graded">${M.answerCard({ ...a, reviewer_comment: null }, i, { released: false, show_answers: true, peer: true })}<div class="mark-row"><label>得分<input type="number" inputmode="decimal" min="0" max="${a.max_score}" step="0.5" data-q="${a.question_id}" data-max="${a.max_score}" value="${esc(g[a.question_id].s)}" ${a.question_type === "short_answer" && a.awarded_score === null ? 'class="want"' : ""}></label>${[0, a.max_score / 2, a.max_score].filter((v, k, l) => l.indexOf(v) === k).map((v) => `<button data-act="give" data-q="${a.question_id}" data-v="${v}">${num(v)}</button>`).join("")}</div><input class="inp1" data-c="${a.question_id}" placeholder="批语，可以不填" aria-label="第 ${a.position} 题批语" value="${esc(g[a.question_id].c)}"></div>`).join("")}
      <p class="err" role="alert"></p><div class="actions"><div><button class="btn ${todo.length ? "quiet" : ""}" data-act="save">保存批阅</button>${todo.length ? `<button class="btn" data-act="save" data-next="1">保存并批下一份</button>` : ""}</div></div>`);
    const put = (q, k, v) => { g[q][k] = v; store.set(key, g); $("#sum").textContent = num(sum()); };
    page({
      input: (e) => { const d = e.target.dataset; if (d.q) put(d.q, "s", e.target.value); else if (d.c) put(d.c, "c", e.target.value); $(".err").textContent = ""; },
      on: {
        give: (b) => { const q = b.dataset.q; put(q, "s", b.dataset.v); $(`input[data-q="${q}"]`).value = b.dataset.v; },
        save: async (b) => {
          const bad = x.answers.find((a) => { const v = g[a.question_id].s; return v === "" || !(Number(v) >= 0 && Number(v) <= a.max_score); });
          if (bad) { const v = g[bad.question_id].s; $(".err").textContent = `第 ${bad.position} 题${v === "" ? "还没有给分" : `的得分要在 0 到 ${num(bad.max_score)} 之间`}`; $(`input[data-q="${bad.question_id}"]`).scrollIntoView({ block: "center" }); toast($(".err").textContent); return; }
          await run(b, async () => {
            await send("PUT", `${url}/${sid}/grade`, { grades: x.answers.map((a) => ({ question_id: a.question_id, awarded_score: Number(g[a.question_id].s), reviewer_comment: g[a.question_id].c.trim() || null })) });
            store.del(key); toast("批阅已保存");
            if (ctx.live()) { if (b.dataset.next) go(`/stats/${id}/sub/${todo[0].id}`, true); else back(parent); }
          });
        },
      },
    });
  }

  /* ═══ 历史主题与考核（旧版学习中心） ═══ */
  const OLD_STATE = { drafting: ["出题中", ""], answering: ["答题中", "hot"], grading: ["批改中", "hot"], published: ["已公示", "ok"] };
  const mayEdit = (by) => by === uid() || M.isAdmin();
  async function topics(ctx) {
    ctx.draw(navbar("历史主题与考核", "/learn", "") + skeleton);
    let xs;
    const show = async () => { xs = await getJson("/learning/topics"); ctx.draw(`${navbar("历史主题与考核", "/learn", `<button data-act="newTopic" aria-label="新建主题">${ic("plus")}</button>`)}${xs.length ? `<div class="list">${xs.map((t) => `<a class="row" href="#/topics/${t.id}"><span class="m"><span class="h">${esc(t.title)}</span>${t.description ? `<span class="d">${esc(t.description)}</span>` : ""}<span class="s">${esc(t.created_by_name || "")}，${Number(t.material_count)} 份资料</span></span>${t.latest_assessment ? tagOf(OLD_STATE[t.latest_assessment.status] || [t.latest_assessment.status, ""]) : ""}${ic("next")}</a>`).join("")}</div>` : empty("还没有学习主题")}`); };
    page({ sync: () => (ctx.live() ? show() : null), on: { newTopic: async () => { const v = await ask({ title: "新建学习主题", html: '<label class="field" style="margin-top:14px">标题<input id="n" maxlength="200"></label><label class="field">简介<textarea class="inp" id="m" rows="3"></textarea></label><p class="err" role="alert"></p>', ok: "创建", read: (box) => { const title = $("#n", box).value.trim(); if (title) return { title, description: $("#m", box).value.trim() }; $(".err", box).textContent = "请填写标题"; return null; } }); if (v) await run(null, async () => { const r = await (await post("/learning/topics", v)).json(); toast("主题已创建"); if (r.id) go(`/topics/${r.id}`); else await show(); }); } } });
    await show();
  }
  let mats = [];
  async function topicPage(ctx) {
    const id = Number(ctx.args[0]), url = `/learning/topics/${id}`;
    ctx.draw(navbar("", "/topics") + skeleton);
    let t;
    const aRow = (a) => {
      const me = mayEdit(a.author_id), [href, go_] = a.status === "drafting" ? (me ? [`/assess/${a.id}/edit`, "出题"] : []) : a.status === "published" ? [`/assess/${a.id}/rank`, "看成绩"] : me ? [`/assess/${a.id}/grade`, "批改"] : a.status === "answering" ? [`/assess/${a.id}/paper`, "答题"] : [];
      return `<${href ? `a href="#${href}"` : "div"} class="row"><span class="m"><span class="h">第 ${Number(a.round_no)} 轮</span><span class="s">${esc(a.author_name || "")} 出题，${Number(a.question_count)} 题，${num(a.total_score)} 分</span></span>${go_ ? `<span class="go ${go_ === "看成绩" ? "quiet" : ""}">${go_}</span>` : tagOf(OLD_STATE[a.status] || [a.status, ""])}</${href ? "a" : "div"}>`;
    };
    const show = async () => {
      t = await getJson(url); mats = t.materials || [];
      ctx.draw(`${navbar("", "/topics", `<button data-act="topicMenu" aria-label="更多操作">${ic("more")}</button>`)}<article class="art"><h1>${esc(t.title)}</h1><p class="by">${esc(t.created_by_name || "")} · ${when(new Date(t.created_at).toISOString())}</p>${t.description ? `<p class="lede">${esc(t.description)}</p>` : ""}</article>
        <div class="sec"><h2>资料</h2></div>${mats.length ? `<div class="list">${mats.map((m) => `<div class="row two"><a href="#/mat/${m.id}"><span class="lead mute">${ic("file")}</span><span class="m"><span class="h">${esc(m.original_name)}</span><span class="s">${size(m.file_size)}</span></span></a><button class="more" data-act="matMenu" data-id="${m.id}" aria-label="更多操作：${esc(m.original_name)}">${ic("more")}</button></div>`).join("")}</div>` : empty("还没有资料")}
        <div class="btns"><button class="btn quiet" data-act="upload">${ic("plus")}添加资料</button><button class="btn quiet" data-act="fromCode">用分享码获取</button></div><input type="file" id="files" multiple hidden><div id="ups" aria-live="polite"></div>
        <div class="sec"><h2>考核</h2></div>${t.assessments?.length ? `<div class="list">${t.assessments.map(aRow).join("")}</div>` : empty("还没有考核")}
        ${(t.assessments || []).some((a) => a.status !== "published") ? '<p class="hint">有进行中的考核，公示后才能开始新一轮。</p>' : '<div class="btns"><button class="btn quiet wide" data-act="newRound">我来出题，开始新一轮</button></div>'}`);
    };
    const again = async () => { if (ctx.live()) await show(); };
    page({
      sync: again, change: pickFiles(`${url}/materials`, null, again),
      on: {
        ...uploads(`${url}/materials`, null, again),
        newRound: (b) => run(b, async () => { const r = await (await post(`${url}/assessments`, {})).json(); go(`/assess/${r.id}/edit`); }),
        topicMenu: async () => { const k = await menu(t.title, [["del", "删除主题", "全部资料、题目、作答和成绩会一起删除，无法恢复", "bad"]]); if (k && (await ask({ title: "删除这个主题？", text: "该主题下的全部资料文件、考核题目与成绩记录会一并删除，且无法恢复。", ok: "删除", danger: true }))) await run(null, async () => { await send("DELETE", url); toast("主题已删除"); if (ctx.live()) back("/topics"); }); },
        matMenu: async (b) => {
          const m = mats.find((x) => x.id === Number(b.dataset.id)), at = `/learning/materials/${m.id}/download`, k = await menu(m.original_name, fileMenuItems(m.original_name, true));
          if (k === "open") M.download(at, m.original_name).catch((e) => !e.auth && toast(e.message)); else if (k === "share") shareFile(at, m.original_name);
          else if (k === "del" && (await ask({ title: "删除这份资料？", text: "删除后无法恢复。", ok: "删除", danger: true }))) await run(null, async () => { await send("DELETE", `/learning/materials/${m.id}`); toast("已删除"); await again(); });
        },
      },
    });
    await show();
  }
  async function material(ctx) {
    const id = Number(ctx.args[0]), m = mats.find((x) => x.id === id);
    if (!m) return go("/topics", true);
    page({});
    return M.showFile(ctx, /\.(md|markdown)$/i.test(m.original_name) ? { ...m, preview_kind: "markdown" } : m, `/learning/materials/${id}`, "/topics");
  }
  async function oldPaper(ctx) {
    const id = Number(ctx.args[0]);
    ctx.draw(navbar("", "/topics") + skeleton);
    const p = await getJson(`/learning/assessments/${id}/paper`), parent = `/topics/${p.topic_id}`;
    if (!ctx.live()) return;
    if (p.already_submitted || p.status !== "answering") return ctx.draw(navbar("", parent) + empty(p.already_submitted ? "你已经交过卷" : "这次考核现在不能作答", "成绩公示后可以查看排行和解析"));
    // 旧题目换成通用的作答形式，交卷时再换回选项编号
    const text = (q, o) => (q.options.filter((x) => x.text === o.text).length > 1 ? `${o.text}（${o.key}）` : o.text), key = `old:${uid()}:${id}`;
    const qs = p.questions.map((q) => ({ id: q.id, src: q, prompt: q.prompt, score: q.score, question_type: q.type === "judge" ? "single_choice" : OLD[q.type], options: q.type === "judge" ? ["对", "错"] : (q.options || []).map((o) => text(q, o)) }));
    M.paper(ctx, { title: `第 ${Number(p.round_no)} 轮考核`, parent, qs, key, send: async (ans) => {
      const out = {};
      for (const q of qs) { const v = ans[q.id]; if (!answered(v)) continue; out[q.id] = q.src.type === "judge" ? String(v === "对") : ["single", "multi"].includes(q.src.type) ? (([].concat(v).map((x) => q.src.options.find((o) => text(q.src, o) === x).key)))[q.src.type === "multi" ? "slice" : "at"](0) : v.trim(); }
      await post(`/learning/assessments/${id}/submit`, { answers: out });
      store.del(key); toast("已交卷"); go(parent, true);
    } });
  }
  async function oldGrade(ctx) {
    const id = Number(ctx.args[0]), url = `/learning/assessments/${id}`;
    ctx.draw(navbar("批改", "/topics") + skeleton);
    let d;
    const show = async () => {
      d = await getJson(`${url}/grading-queue`); app.className = "no-tabs has-actions";
      ctx.draw(`${navbar("批改", "/topics", "", "客观题由系统判分，这里只批改简答题。")}<p class="hint" style="margin:8px 0 0">简答题共 ${Number(d.total_short)} 份，还有 ${Number(d.pending_count)} 份没批</p>
        ${d.items?.length ? d.items.map((x) => `<article class="ans"><div class="hd"><span>${esc(x.user_name)}</span><span>${x.graded ? '<span class="tag ok">已批</span>' : '<span class="tag hot">待批</span>'} 满分 ${num(x.max_score)}</span></div><div class="p">${esc(x.question_prompt)}</div><dl class="kv"><dt>答案</dt><dd>${esc(x.response || "未作答")}</dd>${x.reference_answer ? `<dt>参考答案</dt><dd>${esc(x.reference_answer)}</dd>` : ""}</dl><div class="mark-row"><label>得分<input type="number" inputmode="numeric" min="0" max="${x.max_score}" id="g${x.answer_id}" value="${esc(x.graded ? x.current_score ?? 0 : "")}"></label></div><input class="inp1" id="c${x.answer_id}" placeholder="批语，给 0 分时必填" aria-label="批语" value="${esc(x.comment || "")}"><button class="btn quiet" data-act="give" data-id="${x.answer_id}" data-max="${x.max_score}" style="margin-top:10px">保存这一题</button></article>`).join("") : `<div style="height:14px"></div>${empty("没有需要批改的简答题")}`}
        <div class="actions"><div><button class="btn" data-act="publish">完成批改并公示成绩</button></div></div>`);
    };
    page({ on: {
      give: async (b) => { const a = b.dataset.id, raw = $("#g" + a).value, v = Number(raw); if (raw === "" || !Number.isInteger(v) || v < 0 || v > Number(b.dataset.max)) return toast(`得分要填 0 到 ${b.dataset.max} 的整数`); await run(b, async () => { await post(`/learning/answers/${a}/grade`, { score: v, comment: $("#c" + a).value.trim() }); toast("已保存"); if (ctx.live()) await show(); }); },
      publish: async (b) => { if (await ask({ title: "公示成绩？", text: "公示后所有人都能看到排行和逐题解析。", ok: "公示" })) await run(b, async () => { await post(`${url}/finalize`, {}); toast("成绩已公示"); if (ctx.live()) go(`/assess/${id}/rank`, true); }); },
    } });
    await show();
  }
  async function oldRank(ctx) {
    ctx.draw(navbar("考核成绩", "/topics") + skeleton);
    const d = await getJson(`/learning/assessments/${Number(ctx.args[0])}/results`), by = Object.fromEntries((d.questions || []).map((q) => [q.id, q]));
    const say = (q, v) => { const f = (k) => (q?.type === "judge" ? (String(k) === "true" ? "对" : "错") : q?.options?.find((o) => o.key === k) ? `${k}. ${q.options.find((o) => o.key === k).text}` : String(k)); return v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) ? "未作答" : [].concat(v).map(f).join("；"); };
    page({});
    ctx.draw(`${navbar("考核成绩", "/topics")}<div style="height:8px"></div>${d.people?.length ? d.people.map((p, i) => `<details class="ans rank"><summary><b>${i + 1}</b><span>${esc(p.user_name)}<small>客观题 ${num(p.objective_score)}，主观题 ${num(p.subjective_score)}</small></span><em>${num(p.total_score)} 分</em></summary>${p.answers.map((a, k) => { const q = by[a.question_id] || {}; return `<div class="one"><div class="hd"><span>第 ${k + 1} 题，${KIND[OLD[q.type]] || ""}</span><span>${num(a.score)} / ${num(q.score)} 分</span></div><div class="p">${esc(q.prompt)}</div><dl class="kv"><dt>作答</dt><dd>${esc(say(q, a.response))}</dd><dt>正确答案</dt><dd>${esc(say(q, q.answer))}</dd>${a.grader_comment ? `<dt>批语</dt><dd>${esc(a.grader_comment)}</dd>` : ""}</dl></div>`; }).join("")}</details>`).join("") : empty("没有人作答")}
      ${d.absent?.length ? `<p class="hint">没有参加：${d.absent.map((x) => esc(x.user_name)).join("、")}</p>` : ""}`);
  }

  const num1 = (v) => Number(v) || 0;
  return {
    contentFiles, contentOwner, bindContent,
    common: {
      newContent: async () => { const k = await menu("新建", [["course", "课程", "有正文、可以带答题"], ["material", "资料", "课件、清单、参考链接等"]]); if (k) go(`/learn/new/${k}`); },
      fileMenu: async (b) => {
        const id = Number(b.dataset.id), c = S.contents.find((x) => x.files?.some((f) => f.id === id)), f = c.files.find((x) => x.id === id), url = M.contentFile(id), k = await menu(f.original_name, fileMenuItems(f.original_name, c.creator_id === uid()));
        if (k === "open") M.download(url, f.original_name).catch((e) => !e.auth && toast(e.message)); else if (k === "share") shareFile(url, f.original_name);
        else if (k === "del" && (await ask({ title: "删除这个附件？", text: "删除后无法恢复。", ok: "删除", danger: true }))) await run(null, async () => { await send("DELETE", `/learning/content-files/${id}`); toast("附件已删除"); await M.loadAll(); route(); });
      },
    },
    routes: [
      [/^\/steer$/, steer], [/^\/steer\/auto$/, steerAuto], [/^\/steer\/similar$/, steerSimilar], [/^\/steer\/similar\/rule$/, steerRule], [/^\/steer\/week$/, steerWeek], [/^\/steer\/day\/(\d{4}-\d{2}-\d{2})$/, steerDay], [/^\/steer\/plan$/, steerPlan], [/^\/steer\/sent$/, steerSent], [/^\/steer\/sent\/(\d+)$/, steerOff], [/^\/steer\/books$/, books], [/^\/steer\/books\/([0-9a-f]{32})$/, bookPage], [/^\/steer\/books\/([0-9a-f]{32})\/info$/, bookInfo], [/^\/steer\/books\/([0-9a-f]{32})\/part\/(\d+)$/, bookPart], [/^\/steer\/quiz$/, quizSets], [/^\/steer\/quiz\/new$/, quizNew], [/^\/steer\/quiz\/([0-9a-f-]{36})$/, quizSet], [/^\/steer\/topic\/(\d+)$/, steerTopic], [/^\/steer\/topic\/(\d+)\/book\/([0-9a-f]{32})$/, steerTopic], [/^\/steer\/topic\/(\d+)\/way$/, steerWay], [/^\/steer\/read\/(\d+)$/, steerRead],
      [/^\/learn\/new\/(course|material)$/, contentForm], [/^\/learn\/(\d+)\/edit$/, contentForm],
      [/^\/quiz\/(new|\d+)\/edit(?:\/for\/(\d+))?$/, (c) => editList(c, "quiz", num1(c.args[0]), num1(c.args[1]))], [/^\/quiz\/(new|\d+)\/edit\/(\d+)$/, (c) => editQuestion(c, "quiz", num1(c.args[0]), num1(c.args[1]))], [/^\/quiz\/(\d+)\/preview$/, preview],
      [/^\/stats\/(\d+)$/, quizAdmin], [/^\/stats\/(\d+)\/sub\/(\d+)$/, gradeSub],
      [/^\/topics$/, topics], [/^\/topics\/(\d+)$/, topicPage], [/^\/mat\/(\d+)$/, material], [/^\/assess\/(\d+)\/edit$/, (c) => editList(c, "assess", num1(c.args[0]))], [/^\/assess\/(\d+)\/edit\/(\d+)$/, (c) => editQuestion(c, "assess", num1(c.args[0]), num1(c.args[1]))],
      [/^\/assess\/(\d+)\/paper$/, oldPaper], [/^\/assess\/(\d+)\/grade$/, oldGrade], [/^\/assess\/(\d+)\/rank$/, oldRank],
    ],
  };
};
