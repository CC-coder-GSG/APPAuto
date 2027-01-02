/**
 * 书籍的公共文字和分节规则：网页端与手机 App 共用。只返回数据和纯文字，不生成 HTML。
 */
(function (root) {
  "use strict";
  const STATE = { active: ["连载中", "ok"], paused: ["已暂停", ""], stopped: ["已停用", ""] };
  const STAGE = { published: ["已推送", "ok"], ready: ["已排好", "ok"], review: ["待复核", "hot"], preparing: ["准备中", ""], waiting: ["等待中", ""], rejected: ["已退回", ""], removed: ["已移出", ""], withdrawn: ["已撤下", ""] };
  const KEYS = ["title", "author", "rights", "theme", "level", "ai", "translate"];
  const B = root.BookPlan = {
    HOME: 7, // 板块“书籍”
    STATE, LEVEL: ["", "入门", "初级", "中级", "高级", "专家"],
    MAX: 100 * 1024 * 1024,
    day: (s) => { const [, m, d] = /^\d{4}-(\d\d)-(\d\d)/.exec(s || "") || []; return m ? `${Number(m)}月${Number(d)}日` : ""; },
    fileTrouble: (f) => (!/\.epub$/i.test(f.name) ? "目前只支持 EPUB 格式的电子书" : f.size > B.MAX ? "电子书不能超过 100 MB" : ""),
    /** 现在能不能导入；能就返回空。 */
    trouble: (d) => (!d.configured ? "还没有配置 QA Learn，请联系系统管理员" : !d.supported ? "QA Learn 还没有升级到支持书籍的版本，可以先上传和分节，升级后再导入" : ""),
    /** “书籍”板块还没有推送日时提醒。 */
    noDay: (d) => { const t = d.topics.find((x) => x.id === B.HOME); return t && !t.weekly ? `“${t.name}”在“学习安排”里还没有推送日，导入后要先安排，才会开始推送` : ""; },
    progress(x) {
      const p = x.progress;
      if (!p) return x.chosen ? `分成 ${x.parts} 节，选了 ${x.chosen} 节，还没有导入` : `分成 ${x.parts} 节，还没有选`;
      const left = x.has_file ? x.chosen - x.sent : 0;
      return [`导入 ${p.total} 节，推送了 ${p.published} 节`, B.when(p), left > 0 && `还有 ${left} 节没导入`, p.review && `${p.review} 节待复核`, p.state === "active" && p.next && `下一节：${p.next}`].filter(Boolean).join("，");
    },
    /** 列表里的补充说明。 */
    origin: (x) => [x.progress?.theme && `主题“${x.progress.theme}”`, x.author, `${x.created_by} ${B.day(x.created_at)}上传`, !x.has_file && "本机没有这本书的文件"].filter(Boolean).join("，"),
    tag: (x) => (x.progress ? B.status(x.progress) : ["草稿", ""]),

    // ── 连载 ── now、left 等字段只有新版 QA Learn 才给
    status: (x) => (x.state === "stopped" ? STATE.stopped : x.left === 0 ? ["已推完", ""] : x.state === "paused" ? STATE.paused : x.now ? ["正在推", "ok"] : x.now === false ? ["排在后面", ""] : STATE.active),
    /** 能不能改推这一本。 */
    canPush: (x) => x.now === false && x.left > 0 && x.state !== "stopped",
    /** 正在推的那本：下一节哪天推、预计哪天推完。 */
    when: (x) => (!x.now || !x.next_day ? "" : `${B.day(x.next_day)}推下一节${x.ends ? `，预计${B.day(x.ends)}推完` : ""}`),
    flow: (x) => [`推送了 ${x.published} / ${x.total} 节`, x.review && `${x.review} 节待复核`, B.when(x)].filter(Boolean).join("，"),
    current: (d) => d?.books?.find((x) => x.now),
    /** 有书要推，却没有安排日子，或者推送总开关还关着。 */
    idle: (d) => (!B.current(d) ? "" : !B.current(d).next_day ? "“书籍”还没有推送日，在“每周安排”里加上以后，每到那天自动推下一节" : d.enabled ? "" : "每日推送还没有开启，章节会先按日期排好，开启后才推给大家"),
    /** 板块里的一句话。 */
    way: (d, active) => { const x = B.current(d); return !active ? "已暂停，系统不会自动排书籍" : !d.books.length ? "还没有导入过书" : x ? `正在推“${x.theme}”，按顺序自动排` : "没有要推的书了"; },
    /** 日历里某一天的书籍还没排到时，说清楚会不会自动排。 */
    later: (d, day) => (!d.books?.some((x) => x.state === "active" && x.left) ? "书都推完了" : !d.books_until || day <= d.books_until ? "到时按顺序自动排" : "书到那天已经推完"),
    /** 换书前的确认：[标题, 说明]。 */
    swap(d, x) {
      const now = B.current(d);
      return [`改推“${x.theme}”？`, [now && `“${now.theme}”排好还没推的会退回，以后换回来时从那里接着推。`, x.state === "paused" && "这本书会继续连载。", x.translate && "每节要先翻译、复核，才会推送。"].filter(Boolean).join("")];
    },
    facts: (b) => [b.author, b.publisher, b.language === "zh" ? "中文" : b.translate ? "外文，译成中文" : "外文，不翻译", `${b.parts.length} 节`, b.images && `${b.images} 张图`].filter(Boolean).join("，"),

    // ── 书籍信息 ──
    /** 主题名先用书名里冒号、括号前面的部分。 */
    shortName: (t) => String(t || "").split(/[:：(（\[【—]/)[0].trim().slice(0, 30),
    info: (b) => ({ title: b.title || "", author: b.author || "", rights: b.rights || "", theme: b.theme || B.shortName(b.title), level: b.level || 2, ai: Boolean(b.ai), translate: Boolean(b.translate) }),
    edited: (b, f) => { const o = B.info(b); return KEYS.some((k) => f[k] !== o[k]); },
    changed: (b, f) => !b.rights || B.edited(b, f),
    lack: (f) => (!f.title.trim() ? "请填写书名" : !f.theme.trim() ? "请给这本书起一个主题名" : !f.rights.trim() ? "请写明授权依据" : ""),

    // ── 分节 ──
    partTag: (p) => (p.stage && STAGE[p.stage] ? (p.stage === "published" && p.day ? [`${B.day(p.day)}推送`, "ok"] : STAGE[p.stage]) : p.locked ? ["已导入", ""] : null),
    plan: (b) => b.parts.map((p) => ({ start: p.start, title: p.title, on: p.on })),
    chapters(b) {
      const out = [];
      for (const p of b.parts) { if (out.at(-1)?.name !== p.chapter) out.push({ name: p.chapter, parts: [] }); out.at(-1).parts.push(p); }
      for (const c of out) { c.free = c.parts.filter((p) => !p.locked); c.all = c.free.every((p) => p.on); }
      return out;
    },
    /** 整章选上或去掉，start 是这一章第一节。 */
    flipChapter(b, start) { const c = B.chapters(b).find((x) => x.parts[0].start === start); c?.free.forEach((p) => { p.on = !c.all; }); },
    /** 能不能并到上一节；能就返回上一节。 */
    before(b, start) { const i = b.parts.findIndex((p) => p.start === start), a = b.parts[i - 1]; return a && !a.locked && !b.parts[i].locked ? a : null; },
    merge(b, start) { const i = b.parts.findIndex((p) => p.start === start), parts = B.plan(b); parts[i - 1].on ||= parts[i].on; parts.splice(i, 1); return parts; },
    /** 把 start 这一节从 at 段分开。那一段是小标题就用它当名字。 */
    cut(b, start, blocks, at) {
      const i = b.parts.findIndex((p) => p.start === start), parts = B.plan(b), head = blocks.find((k) => k.i === at);
      const title = head?.level ? head.md.replace(/^#+\s*/, "").replace(/[*`]/g, "").slice(0, 200).trim() : "";
      parts.splice(i + 1, 0, { start: at, title: title || `${parts[i].title}（续）`.slice(-200), on: parts[i].on });
      return parts;
    },
    todo: (b) => b.parts.filter((p) => p.on && !p.sent),
    sent: (b) => b.parts.filter((p) => p.sent).length,
    span(parts) { const m = parts.reduce((n, p) => n + p.minutes, 0); return m >= 90 ? `${Math.round(m / 6) / 10} 小时` : `${m} 分钟`; },
    /** 删除只限没有导入过的。 */
    used: (b) => b.parts.some((p) => p.locked),
    /** 改状态前要说清楚的话：[标题, 说明, 完成后的提示]；不用问的没有标题。 */
    ASK: { paused: ["暂停连载？", "还没推送的章节先不推，已经推送的不受影响。", "已暂停"], stopped: ["停用这本书？", "已经推送的章节，组员也会马上看不到。以后可以恢复。", "已停用"], active: ["", "", "已继续"] },
  };
})(typeof window === "undefined" ? globalThis : window);
