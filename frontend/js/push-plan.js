/**
 * 推送排期的公共计算：网页端学习安排、学习中心首页和手机 App 共用。
 * 日期一律是服务端给的北京时间日期字符串，不经过本机时区。只返回数据和纯文字，不生成 HTML。
 */
(function (root) {
  "use strict";
  const MAX = 5, DAY_MAX = 10, WEEK = "一二三四五六日";
  const parts = (day) => String(day).split("-").map(Number);
  /** 星期几：1 是周一，7 是周日。 */
  const weekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
  const total = (slots) => Object.values(slots || {}).reduce((s, n) => s + Number(n), 0);
  root.PushPlan = {
    MAX, DAY_MAX, WEEK, weekday, total,
    /** 这天还要推几篇：逐个板块算，换过板块的日子已推的不能抵别的板块。queued 是各板块已排好的篇数。 */
    left(x, queued = {}) { return Object.entries(x?.slots || {}).reduce((s, [id, n]) => s + (x.closed?.[id] ? 0 : Math.max(0, Number(n) - (Number(x.done?.[id]) || 0) - (queued[id] || 0))), 0); },
    /** 这天到点时因为没有准备好而少推的板块。 */
    skipped: (x, topics) => topics.filter((t) => x?.closed?.[t.id] && x.closed[t.id].want > x.closed[t.id].sent).map((t) => ({ id: t.id, name: t.name, lack: x.closed[t.id].want - x.closed[t.id].sent })),
    /** 一个板块下次推送准备得怎么样：[标签, 样式, 说明]。 */
    gap(g) {
      if (g.ready >= g.want) return ["已备好", "ok", `${g.want} 篇可以推`];
      const at = [g.reviewing && `${g.reviewing} 篇等你复核`, g.held && `${g.held} 篇等你判断是否重复`, g.working && `${g.working} 篇在翻译或检查`].filter(Boolean).join("，") || "还没有选出文章，指定一篇或调整方向";
      return [g.ready ? `缺 ${g.want - g.ready} 篇` : "没有文章", "bad", at];
    },
    /** 打开或关闭每日推送前要说清楚的后果：[标题, 说明]。 */
    power(d, on) {
      if (!on) return ["关闭每日推送？", "到了推送日也不会推给大家，以后打开也不补推关着的这些天。推送过的不受影响，排好的留着。"];
      const P = root.PushPlan, x = d.calendar?.find((y) => P.left(y)), today = x && x === d.calendar[0];
      const first = !x ? "最近五周都没有推送日，要先在“每周安排”里加上。" : today && d.late ? `今天安排的 ${P.left(x)} 篇几分钟内就会推给大家。` : `${today ? "今天" : P.name(x.day)} ${d.publish_at} 开始推，那天安排了 ${P.left(x)} 篇。`;
      return ["打开每日推送？", `${first}没有指定文章的板块，系统会自动选文、翻译。`];
    },
    /** 1月4日 周一 */
    name: (day) => `${parts(day)[1]}月${parts(day)[2]}日 周${WEEK[weekday(day) - 1]}`,
    date: (day) => parts(day)[2],
    month: (day) => parts(day)[1],
    /** 某板块改成 n 篇后的安排；0 篇的板块不留。 */
    put(slots, id, n) { const out = { ...slots }; if (n > 0) out[id] = n; else delete out[id]; return out; },
    same(a, b) { const f = (x) => JSON.stringify(Object.entries(x || {}).map(([k, v]) => [k, Number(v)]).sort()); return f(a) === f(b); },
    /** 每周哪几天推：连着三天以上写成“周一到周五”。 */
    weekText(week) {
      const on = [1, 2, 3, 4, 5, 6, 7].filter((k) => total(week[k])), runs = [];
      for (const k of on) { const r = runs.at(-1); if (r && r.at(-1) === k - 1) r.push(k); else runs.push([k]); }
      return on.length ? `${runs.map((r) => (r.length > 2 ? `周${WEEK[r[0] - 1]}到周${WEEK[r.at(-1) - 1]}` : r.map((k) => `周${WEEK[k - 1]}`).join("、"))).join("、")}推送` : "每天都不推";
    },
    /** 按板块的固定顺序列出一天的安排。 */
    list: (slots, topics) => topics.filter((t) => slots?.[t.id]).map((t) => ({ id: t.id, name: t.name, count: Number(slots[t.id]) })),
    /** 这天为什么是现在这个安排。 */
    why(x) {
      if (x.own) return total(x.slots) ? "单独安排" : "单独设为不推";
      if (x.name && !x.work) return `${x.name}放假，不推`;
      return `${x.work ? `${x.name}，` : ""}按每周安排${total(x.slots) ? "" : "不推"}`;
    },
    /**
     * 排期按日期、再按板块分组；还排不到日子的放最后。
     * plan 是当天安排的总篇数，比已排的多就说明还差几篇。
     */
    groups(queue, calendar, topics) {
      const days = new Map(), at = new Map(topics.map((t, i) => [t.id, i]));
      for (const x of queue) { const k = x.day || ""; if (!days.has(k)) days.set(k, []); days.get(k).push(x); }
      return [...days].sort(([a], [b]) => (a || "9").localeCompare(b || "9")).map(([day, xs]) => {
        const c = calendar?.find((y) => y.day === day), queued = {};
        for (const x of xs) queued[x.topic_id] = (queued[x.topic_id] || 0) + 1;
        const kinds = [...new Set(xs.map((x) => x.topic_id))].sort((a, b) => (at.get(a) ?? 99) - (at.get(b) ?? 99));
        return { day, count: xs.length, sum: xs.reduce((s, x) => s + (Number(x.minutes) || 0), 0), lack: root.PushPlan.left(c, queued), topics: kinds.map((id) => ({ id, items: xs.filter((x) => x.topic_id === id) })) };
      });
    },
    /** 同一板块里往前（-1）或往后（1）挪一位，返回整个排期的新顺序；挪不动返回 null。 */
    move(queue, id, step) {
      const ids = queue.map((x) => x.id), me = queue.find((x) => x.id === id), mine = queue.filter((x) => x.topic_id === me?.topic_id).map((x) => x.id), other = mine[mine.indexOf(id) + step];
      if (!me || !other) return null;
      const a = ids.indexOf(id), b = ids.indexOf(other);
      [ids[a], ids[b]] = [ids[b], ids[a]];
      return ids;
    },
    /** 读者看到的今天：各板块已推和还会推几篇。旧版服务端没给安排时按文章本身统计。 */
    today(d) {
      const xs = d.items.filter((x) => x.day === d.today), topics = new Map((d.today_topics || []).map((t) => [t.id, { id: t.id, name: t.name, coming: Number(t.coming) || 0, items: [] }]));
      for (const x of xs) { if (!topics.has(x.topic_id)) topics.set(x.topic_id, { id: x.topic_id, name: x.topic, coming: 0, items: [] }); topics.get(x.topic_id).items.push(x); }
      // 没读的排前面：先看板块里还有没有没读的，再看每一篇
      const all = [...topics.values()].filter((t) => t.items.length || t.coming).sort((a, b) => a.items.every((x) => x.read) - b.items.every((x) => x.read));
      for (const t of all) t.items.sort((a, b) => !!a.read - !!b.read);
      return { topics: all, count: xs.length, left: xs.filter((x) => !x.read).length, coming: all.reduce((s, t) => s + t.coming, 0), minutes: xs.reduce((s, x) => s + (Number(x.minutes) || 1), 0) };
    },
    /** 今天没有文章时的说明。 */
    quiet(d) {
      const next = d.next_day ? `，下次 ${root.PushPlan.name(d.next_day)} 推送` : "";
      if (d.state === "waiting") return `今天的文章 ${d.publish_at} 发布`;
      if (d.state === "rest_day") return `${d.rest_name ? `${d.rest_name}假期` : "今天休息"}${next || "，可以看看往期文章"}`;
      return `今天没有新文章${next}`;
    },
  };
})(typeof window === "undefined" ? globalThis : window);
