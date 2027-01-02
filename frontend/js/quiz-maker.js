/**
 * AI 出题的公共文字和判断：网页端与手机 App 共用。只返回数据和纯文字，不生成 HTML。
 */
(function (root) {
  "use strict";
  const KINDS = { single_choice: "单选题", multiple_choice: "多选题", fill_blank: "填空题" };
  const WHY = { NO_VALID_QUESTION: "出的题都不合格，没有采用", WITHDRAWN: "文章已经撤下", HTTP_402: "DeepSeek 余额不足", HTTP_401: "DeepSeek 密钥无效", HTTP_429: "DeepSeek 暂时限流" };
  const Q = root.QuizMaker = {
    KINDS,
    /** 内网用 http 打开时没有 crypto.randomUUID。 */
    id() {
      const b = root.crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
      const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
      return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
    },
    title: (day) => { const [, m, d] = String(day).split("-").map(Number); return `${m}月${d}日测验`; },
    /** 现在能不能出题；能就返回空。 */
    trouble: (d) => (!d.supported ? "QA Learn 还没有升级到支持 AI 出题的版本" : !d.enabled ? "AI 出题还没有开启" : d.paused ? `已暂停：${d.paused}` : ""),
    /** 打开或关闭 AI 出题前要说清楚的后果：[标题, 说明]。 */
    power: (d, on) => (on
      ? ["打开 AI 出题？", `每次出题会把选中文章的正文发给 DeepSeek 并计费，每天最多 ${Number(d.daily)} 次。${d.waiting ? `之前排着队的 ${Number(d.waiting)} 篇会马上开始出题。` : "打开本身不会出题。"}`]
      : ["关闭 AI 出题？", `不能再出新题。${d.waiting ? `排着队的 ${Number(d.waiting)} 篇先停下，重新打开后继续。` : ""}已经出好的题不受影响。`]),
    room: (d) => Math.max(0, Number(d.daily) - Number(d.used)),
    /** 选了 n 篇会怎样。 */
    cost: (d, n) => (!n ? "先选文章" : `调用 AI ${n} 次，${n > Q.room(d) ? `今天只剩 ${Q.room(d)} 次，其余的明天继续` : `今天还能用 ${Q.room(d)} 次`}`),
    /** [文字, 样式] */
    tag(x) {
      if (x.quiz) return { draft: ["已导入，未开始", "hot"], open: ["答题中", "ok"], closed: ["已结束", ""] }[x.quiz.status] || ["已导入", "ok"];
      return x.waiting ? ["出题中", ""] : x.questions ? ["等你挑选", "hot"] : ["没有出成", "bad"];
    },
    progress: (x) => [`${x.articles} 篇文章`, `${x.questions} 道题`, x.waiting && `还有 ${x.waiting} 篇在出题`, x.failed && `${x.failed} 篇没有出成`].filter(Boolean).join("，"),
    /** 大家学完没有。用户要求学完再发布题目。 */
    readers: (x) => (!x.members ? "" : x.finished >= x.members ? `${x.members} 人都读完了` : `${x.members} 人里 ${x.finished} 人读完，建议都读完再开始答题`),
    part(p) {
      if (p.status === "waiting") return "排队中";
      if (p.status === "sent") return "正在出题，一般一分钟内完成";
      if (p.status === "unknown") return "发出后没有收到结果，可能已经计费";
      if (p.status === "failed") return WHY[p.error] || "没有出成";
      return p.rejected?.length ? `${p.questions.length} 道，另有 ${p.rejected.length} 道不合格已去掉` : `${p.questions.length} 道`;
    },
    /** 重试前要说清楚会再花钱。 */
    again: (x) => `没有出成的 ${x.failed} 篇会重新出题，每篇再调用一次 AI。`,
    all: (x) => x.parts.flatMap((p) => p.questions),
    correct: (q, o) => q.answers.includes(o),

    // ── 导入前改题、加题 ──
    /** 改动只存在这台设备上，删除这份题时清掉；导入后留着，草稿删掉了还能重新导入。d = { off: [不用的], edits: { 题号: 改后的题 }, added: [{ key, ...题 }] } */
    store: (uid, id) => {
      const k = `quiz-edit:${uid}:${id}`;
      return {
        load() { try { const d = JSON.parse(root.localStorage.getItem(k)); if (Array.isArray(d.off) && Array.isArray(d.added) && d.edits) return d; } catch { /* 没有或坏了就重新开始 */ } return { off: [], edits: {}, added: [] }; },
        save(d) { try { root.localStorage.setItem(k, JSON.stringify(d)); } catch { /* 存不下也不影响这次导入 */ } },
        drop() { try { root.localStorage.removeItem(k); } catch { /* 同上 */ } },
      };
    },
    /** 合成要显示的题：{ key, q, edited, own }。AI 的题 key 是题号，自己加的是 n1、n2… */
    rows: (x, d) => [...Q.all(x).map((q) => ({ key: String(q.id), q: { ...q, ...d.edits[q.id] }, edited: !!d.edits[q.id], own: false })), ...d.added.map((q) => ({ key: q.key, q, edited: false, own: true }))],
    used: (x, d) => Q.rows(x, d).filter((r) => !d.off.includes(r.key)),
    flip(d, key) { d.off = d.off.includes(key) ? d.off.filter((k) => k !== key) : [...d.off, key]; },
    send: (x, d) => Q.used(x, d).map(({ key, q, edited, own }) => (edited || own ? { ...(own ? {} : { id: Number(key) }), kind: q.kind, prompt: q.prompt, options: q.options, answers: q.answers } : Number(key))),
    /** 编辑框里的内容。 */
    form(q) {
      const f = { kind: q?.kind || "single_choice", prompt: q?.prompt || "", options: (q?.options || []).map((text) => ({ text, ok: q.answers.includes(text) })), fill: q?.kind === "fill_blank" ? q.answers.join("\n") : "" };
      while (f.options.length < (q?.options?.length ? 2 : 4)) f.options.push({ text: "", ok: false });
      return f;
    },
    setKind(f, kind) { f.kind = kind; if (kind === "single_choice") { const i = f.options.findIndex((o) => o.ok); f.options.forEach((o, j) => { o.ok = j === i; }); } },
    mark(f, i) { f.options.forEach((o, j) => { o.ok = f.kind === "single_choice" ? j === i : j === i ? !o.ok : o.ok; }); },
    /** 返回题目；不合格时返回 { error }。 */
    check(f) {
      const prompt = f.prompt.trim(), q = { kind: f.kind, prompt, options: [], answers: [] };
      if (!prompt) return { error: "请填写题目" };
      if (f.kind === "fill_blank") {
        q.answers = [...new Set(f.fill.split("\n").map((s) => s.trim()).filter(Boolean))];
        return q.answers.length ? q.answers.length > 20 ? { error: "参考答案最多 20 个" } : q : { error: "请至少写一个参考答案" };
      }
      if (f.options.some((o) => o.ok && !o.text.trim())) return { error: "标为正确答案的选项还没有填写" };
      const list = f.options.map((o) => ({ text: o.text.trim(), ok: o.ok })).filter((o) => o.text);
      q.options = list.map((o) => o.text); q.answers = list.filter((o) => o.ok).map((o) => o.text);
      if (list.length < 2) return { error: "至少要有两个选项" };
      if (new Set(q.options).size !== list.length) return { error: "有两个选项一样" };
      if (!q.answers.length) return { error: "请标出正确答案" };
      if (f.kind === "multiple_choice" && q.answers.length < 2) return { error: "多选题至少要有两个正确答案，只有一个请改成单选题" };
      return q;
    },
    /** 存下编辑结果。改回和原题一样就算没改过。 */
    put(x, d, key, q) {
      const old = Q.all(x).find((o) => String(o.id) === key), same = (a, b) => JSON.stringify([a.kind, a.prompt, a.options, a.kind === "fill_blank" ? a.answers : [...a.answers].sort()]) === JSON.stringify([b.kind, b.prompt, b.options, b.kind === "fill_blank" ? b.answers : [...b.answers].sort()]);
      if (old) { if (same(old, q)) delete d.edits[key]; else d.edits[key] = q; return key; }
      const i = d.added.findIndex((o) => o.key === key);
      if (i >= 0) { d.added[i] = { ...q, key }; return key; }
      const n = `n${1 + Math.max(0, ...d.added.map((o) => Number(o.key.slice(1)) || 0))}`;
      d.added.push({ ...q, key: n }); return n;
    },
    remove(d, key) { d.added = d.added.filter((o) => o.key !== key); d.off = d.off.filter((k) => k !== key); },
  };
})(typeof window === "undefined" ? globalThis : window);
