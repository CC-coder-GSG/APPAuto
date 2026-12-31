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
  };
})(typeof window === "undefined" ? globalThis : window);
