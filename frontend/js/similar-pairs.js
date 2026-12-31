/**
 * 疑似重复：网页与手机共用的判断规则和文案。这里不拼界面，返回的标题来自外部文章，显示前必须转义。
 */
(function (root) {
  "use strict";
  const name = (x) => x.title_zh || x.title;
  root.SimilarPairs = {
    name,
    pct: (n) => `${Number(n).toFixed(1)}%`,
    /** 门槛的一句话说明。s 是学习安排里的 similar。 */
    rule: (s) => (s.threshold === null ? "还没有设门槛，系统不会拦" : `相似度 ${Number(s.threshold)}% 以上的要你判断`),
    /** 计算进度或异常；一切正常时为空。 */
    trouble: (s) => (s.paused ? `计算已暂停：${s.paused}` : s.stuck ? `${Number(s.stuck)} 篇没有算出结果` : ""),
    progress: (s) => (s.enabled && s.indexed < s.articles ? `已比对 ${Number(s.indexed)} / ${Number(s.articles)} 篇` : ""),
    views: (s) => (s.threshold === null ? [["pending", "按相似度排列"], ["decided", "已判断"]] : [["pending", "待判断", Number(s.pending)], ["below", "门槛以下"], ["decided", "已判断"]]),
    /** 设成 n 时有几组要判断；服务端没给这一档时为 null。 */
    count: (bands, n) => bands?.find((b) => b.from === n)?.count ?? null,
    choices: (bands, now) => [...new Set([...(bands || []).map((b) => b.from), now])].sort((a, b) => a - b),
    /** 一组里的两篇：能不能只留这篇，不能时说明原因。 */
    sides(p) {
      const dup = p.decision === "duplicate", held = !!this.held(p);
      return [[p.a, p.b], [p.b, p.a]].map(([x, other]) => {
        const kept = dup && p.keep === x.article_id, gone = dup ? !kept || !!x.removed : !!x.removed;
        return { x, kept: kept && !gone, gone, ask: !held && !kept, can: !held && !kept && other.issue !== "published", why: !held && !kept && other.issue === "published" ? "另一篇已经推送过，不能去掉" : "" };
      });
    },
    /** 有一篇在别的组里已去掉时，这一组不能换着留（两篇都留仍可以）；返回说明，否则为空。 */
    held: (p) => ([p.a, p.b].some((x) => x.removed && !(p.decision === "duplicate" && p.keep !== x.article_id)) ? "有一篇在另一组里去掉了，要换着留先改那一组" : ""),
    /** 提交内容；keep 为空表示两篇都留。 */
    body: (p, keep) => ({ a: p.a.article_id, b: p.b.article_id, decision: keep ? "duplicate" : "different", keep: keep || null, version: p.version }),
    said: (p, keep) => (keep ? `只留《${name(p.a.article_id === keep ? p.a : p.b)}》，另一篇不会再推` : "两篇都留，以后不再提示"),
  };
})(window);
