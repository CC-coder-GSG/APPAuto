package com.omniqa.learning.ui

import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.ApiError
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.DAY_MAX
import com.omniqa.learning.core.Level5
import com.omniqa.learning.core.Plan
import com.omniqa.learning.core.Power
import com.omniqa.learning.core.PushDay
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.SimilarPage
import com.omniqa.learning.core.SimilarPair
import com.omniqa.learning.core.Slots
import com.omniqa.learning.core.Stage
import com.omniqa.learning.core.BookSeries
import com.omniqa.learning.core.Steer
import com.omniqa.learning.core.SteerArticle
import com.omniqa.learning.core.SteerFound
import com.omniqa.learning.core.SteerItem
import com.omniqa.learning.core.TOPIC_MAX
import com.omniqa.learning.core.Tab
import com.omniqa.learning.core.When
import com.omniqa.learning.core.Wire
import com.omniqa.learning.core.attempt
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.of
import com.omniqa.learning.core.points
import com.omniqa.learning.core.total
import com.omniqa.learning.core.webUrl
import com.omniqa.learning.core.with
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

/** 难度点：五个里亮几个。 */
@Composable fun LevelDots(level: Int?) = Row(Modifier.clearAndSetSemantics { }, Arrangement.spacedBy(3.dp), Alignment.CenterVertically) { Level5.all.forEach { i -> Box(Modifier.size(6.dp).clip(CircleShape).background(if (i <= (level ?: 0)) palette.accent else palette.soft.copy(alpha = 0.28f))) } }
@Composable private fun Level(level: Int?, text: String) = Spread { LevelDots(level); Text(text, style = Type.foot, color = palette.soft) }

@Composable private fun StageTag(stage: String?, auto: Boolean = false) = if (stage == "ready" && auto) Tag("自动通过", palette.good) else Tag(Stage.label(stage), when (stage) { "ready" -> palette.good; "review" -> palette.accent; "blocked" -> palette.bad; else -> palette.soft })

fun Steer.facts(x: SteerItem, withTopic: Boolean = false) = listOfNotNull(Level5.name(x.level), if (withTopic) topic(x.topicId)?.name else null, direction(x), x.source, x.minutes?.let { "约\u00a0${it.toInt()}\u00a0分\u2060钟" }).filter { it.isNotBlank() }.joinToString("\u00a0· ")

/** 学习安排各页的外层：没有数据时先取，不支持时说明原因。 */
@Composable fun SteerGate(title: String, content: @Composable (Steer) -> Unit) {
    val model = LocalModel.current
    val s = model.steer
    val x = loaded("steer", fresh = true) { model.loadSteer(); true }
    if (s == null) Loader(x, title) { Box(Modifier.fillMaxWidth()) }
    else if (!s.supported) Page(title) { block { Empty(Glyph.Server, if (s.configured) "QA Learn 还没有升级到支持学习安排的版本" else "还没有配置 QA Learn") } }
    else content(s)
}
/** 右边带当前值，点开选一个。 */
@Composable fun <T> PickRow(title: String, items: List<Pair<T, String>>, value: T, tip: String? = null, enabled: Boolean = true, i: Int = 0, count: Int = 1, pick: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    ListRow(i, count, click = { open = true }, enabled = enabled) { Head(title, tip, Type.head, palette.text, Modifier.weight(1f)); Text(items.firstOrNull { it.first == value }?.second.orEmpty(), color = palette.accent, maxLines = 1, overflow = TextOverflow.Ellipsis); Glyph(Glyph.Down, 16.dp, palette.accent) }
    if (open) PickSheet(title, items.map { Pick(it.first, it.second, on = it.first == value) }, "", { open = false }, pick = pick)
}
@Composable fun LineRow(title: String, note: String = "", i: Int, n: Int, trailing: @Composable () -> Unit = {}, click: (() -> Unit)?) = ListRow(i, n, click = click) { RowText(title, note, modifier = Modifier.weight(1f)); trailing(); if (click != null) Chevron() }
@Composable private fun Soft(t: String) = Text(t, style = Type.sub, color = palette.soft)

/** 总开关：先说清后果，确认了才拨。 */
@Composable fun PowerRow(title: String, name: String, on: Boolean, power: (Boolean) -> Power, done: suspend () -> Unit = {}) {
    val model = LocalModel.current
    var asking by remember { mutableStateOf(false) }
    ProvideTextStyle(LocalTextStyle.current.semi()) { SwitchRow(title, on, enabled = !model.steerBusy) { asking = true } }
    if (asking) {
        val p = power(!on)
        Ask(p.title, p.text, if (on) "关闭" else "打开", { asking = false }) { model.scope.launch { if (model.turn(name, !on)) done() } }
    }
}

// MARK: 首页

@Composable fun SteerPage() {
    val model = LocalModel.current
    var auto by remember { mutableStateOf(false) }
    SteerGate("学习安排") { s ->
        fun reviews(tab: String = model.reviewTab) { model.reviewTab = tab; model.home(Tab.Manage) }
        val q = s.queue.orEmpty()
        Page("学习安排", if (s.enabled == true) null else "每日推送还没有开启，可以先排好顺序，系统会照常翻译。", refresh = { attemptShow(model) { model.loadSteer() } }) {
            block("figures", 10.dp) {
                fun n(vararg k: String) = q.count { it.stage in k }
                val wait = n("review", "blocked")
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), Arrangement.spacedBy(10.dp)) {
                    val w = Modifier.weight(1f).fillMaxHeight()
                    Figure(if (s.enabled == true) s.publishAt.orEmpty() else "未开启", if (s.enabled == true) s.nextDay?.let { PushDay.parts(it.day) }?.let { "下次 ${it.month}月${it.day}日" } ?: "推送时间" else "每日推送", w)
                    Figure("${n("ready")}", "篇可发布", w)
                    if (wait > 0) Figure("$wait", "篇等你复核", w, palette.accent) { reviews() } else Figure("${n("checking", "translating", "queued")}", "篇在翻译", w)
                }
            }
            block("settings", 18.dp) {
                val a = s.auto
                val x = s.similar
                val g = s.grading
                Rows(
                    if (s.late != null) { i, n -> ListRow(i, n) { PowerRow("每日推送", "push", s.enabled == true, s::power) } } else null,
                    if (a != null && s.week != null) { i, n -> LineRow("每周安排", PushDay.text(s.week) + "，节假日不推", i, n) { model.push(Route.Week) } } else null,
                    if (a != null) { i, n -> LineRow("自动通过", a.now, i, n) { auto = true } } else null,
                    if ((a?.unseen ?: 0) > 0) { i, n -> LineRow("${a?.unseen} 篇自动通过的还没人看过", "", i, n) { reviews("auto") } } else null,
                    if (x != null) { i, n -> LineRow("疑似重复", x.trouble ?: x.rule, i, n, { if (x.pending > 0) Soft("${x.pending} 组") }) { model.push(Route.Similar) } } else null,
                    if (s.gaps != null) { i, n -> LineRow("推送过的文章", "", i, n) { model.push(Route.Pushed) } } else null,
                    if (s.gaps != null) { i, n -> LineRow("AI 出题", "", i, n) { model.push(Route.QuizSets) } } else null,
                    if (s.gaps != null) { i, n -> LineRow("书籍", "", i, n) { model.push(Route.Books) } } else null,
                    if (g != null) { i, n -> LineRow("AI 分级", g.paused?.let { "已暂停：$it" } ?: if (g.waiting == 0) "全部完成" else if (g.enabled) "还有 ${g.waiting} 篇在排队" else "还有 ${g.waiting} 篇，AI 分级未开启", i, n, { Soft("${g.graded} / ${g.graded + g.waiting}") }, null) } else null,
                )
            }
            if (!s.calendar.isNullOrEmpty()) { block("calendar-title") { SectionTitle("推送日历", "点某一天可以单独安排。") }; block("calendar", 12.dp) { PushCalendar(s.calendar) { model.push(Route.Day(it)) } } }
            if (!s.gaps.isNullOrEmpty()) {
                block("gaps") { SectionTitle("各板块准备情况", "到推送时还没准备好的板块，当天就不推，其他板块照常。") }
                rows(s.gaps, "gap", { it.topicId }, click = { if (it.reviewing > 0 && !it.isReady) reviews() else model.push(Route.Topic(it.topicId)) }) { g -> RowText(s.topic(g.topicId)?.name.orEmpty(), "${PushDay.name(g.day)}，${g.why}", modifier = Modifier.weight(1f)); Tag(g.label, if (g.isReady) palette.good else palette.bad); Chevron() }
            }
            block("queue") { SectionTitle("接下来推送") { Soft("${q.size} 篇") } }
            if (q.isEmpty()) block("queue-none", 12.dp) { Card { Empty(Glyph.Calendar, "还没有排任何文章", "从下面的板块里选一篇") } }
            s.batches.forEach { b ->
                if (s.calendar != null) block("day-${b.day}", 16.dp) { Row(Modifier.padding(horizontal = 4.dp), Arrangement.spacedBy(8.dp)) { Text(b.day?.let(PushDay::name) ?: "还没有排到日子", style = Type.sub.semi()); Soft(if (b.day == null) "板块最近没有安排" else "${b.items.size} 篇，约 ${b.minutes} 分钟" + if (b.lack > 0) "，还差 ${b.lack} 篇" else "") } }
                val lines = b.groups.flatMap { g -> g.items.mapIndexed { i, x -> Triple(x, i, if (i == 0) g.name else "") } }
                rows(lines, "queue-${b.day}", { it.first.id ?: 0 }, 10.dp, { model.reading = q.mapNotNull { it.articleId }; model.push(Route.Read(it.first.articleId ?: 0)) }) { (x, i, name) -> Queued(s, x, i, name) }
            }
            block("topics") { SectionTitle("挑选文章") }
            rows(s.topics.orEmpty(), "topic", { it.id }, click = { model.push(Route.Topic(it.id)) }) { t -> RowText(t.name, s.way(t), modifier = Modifier.weight(1f)); Soft(if (!t.active) "已暂停" else if (s.isShelf(t.id)) "${s.books?.size ?: 0} 本" else if (t.total > 0) "${t.fit} 篇" else "暂无"); Chevron() }
        }
        if (auto && s.auto != null) AutoSheet(s, s.auto) { auto = false }
    }
}
private suspend fun attemptShow(model: AppModel, job: suspend () -> Unit) { try { job() } catch (e: Exception) { model.handle(e) } }

@Composable private fun Figure(big: String, small: String, modifier: Modifier, tint: Color? = null, click: (() -> Unit)? = null) = Card(modifier, 14.dp, click = click) {
    Text(big, style = Type.title2, color = tint ?: palette.text, maxLines = 1); Text(small, style = Type.foot, color = tint ?: palette.soft, maxLines = 2)
}

@Composable private fun androidx.compose.foundation.layout.RowScope.Queued(s: Steer, x: SteerItem, at: Int, group: String) {
    val model = LocalModel.current
    Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) {
        if (group.isNotEmpty()) Text(group, style = Type.foot.semi(), color = palette.accent)
        RowText("${at + 1}. ${x.name}", s.facts(x, s.calendar == null))
        Tags { StageTag(x.stage, x.auto == true); Tag(x.pickedBy?.let { "$it 指定" } ?: "系统自动选") }
    }
    val mine = s.mates(x)
    val k = mine.indexOf(x.id ?: 0)
    fun move(to: Int) { val b = Wire.body("ids" to s.moved(x, to), "base" to s.queue.orEmpty().mapNotNull { it.id }); model.scope.launch { model.steerWrite { model.api.write("PUT", "/learning-steer/queue", b); "顺序已更新" } } }
    MenuBtn(Glyph.More, "调整：${x.name}", enabled = !model.steerBusy) {
        if (k > 0) { Choice("提前一篇", Glyph.Up) { move(k - 1) }; if (k > 1) Choice("这个板块里最先推", Glyph.Up) { move(0) } }
        if (k < mine.size - 1) { Choice("推后一篇", Glyph.Down) { move(k + 1) }; if (k < mine.size - 2) Choice("这个板块里最后推", Glyph.Down) { move(mine.size - 1) } }
        Choice("移出", Glyph.Minus, "系统不会再自动选它，需要时可以重新指定", danger = true) { model.scope.launch { model.dropFromQueue(x.id ?: 0) } }
    }
}

// MARK: 推送日历

/** 五周日历：每格是日期和当天几篇，点进去按板块加减。 */
@Composable private fun PushCalendar(days: List<Steer.Day>, open: (String) -> Unit) = Card(pad = 10.dp) {
    val lead = (days.first().let { PushDay.parts(it.day)?.weekday } ?: 1) - 1
    Row(Modifier.clearAndSetSemantics { }.padding(bottom = 6.dp)) { PushDay.week.forEach { Text(it, Modifier.weight(1f), style = Type.foot, color = palette.soft, textAlign = TextAlign.Center) } }
    (List<Steer.Day?>(lead) { null } + days).chunked(7).forEach { row ->
        Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), Arrangement.spacedBy(5.dp)) {
            (row + List(7 - row.size) { null }).forEach { x -> if (x == null) Spacer(Modifier.weight(1f)) else DayCell(x, x == days.first(), Modifier.weight(1f)) { open(x.day) } }
        }
    }
}
@Composable private fun DayCell(x: Steer.Day, first: Boolean, modifier: Modifier, open: () -> Unit) {
    val p = PushDay.parts(x.day)
    val n = x.slots.total
    val shape = RoundedCornerShape(13.dp)
    val tint = if (n > 0) palette.accent else palette.soft
    val say = "${PushDay.name(x.day)}，${if (n > 0) "$n 篇" else "不推"}，${x.why}"
    Column(
        modifier.clip(shape).background(if (n > 0) palette.accent.copy(alpha = 0.12f) else Color.Transparent).then(if (x.own) Modifier.border(1.5.dp, palette.accent, shape) else Modifier).clickable(onClick = open).clearAndSetSemantics { contentDescription = say; role = Role.Button; onClick { open(); true } }.heightIn(min = 52.dp).padding(vertical = 6.dp),
        Arrangement.Center, Alignment.CenterHorizontally,
    ) {
        Text(if (first) "今天" else if (p?.day == 1) "${p.month}月" else "${p?.day ?: ""}", style = if (first || p?.day == 1) Type.foot.bold() else if (n > 0) Type.head.bold() else Type.body, color = tint, maxLines = 1)
        Text(if (n > 0) "$n 篇" else if (x.work) "不推" else x.name ?: "不推", style = Type.small, color = tint, maxLines = 1)
    }
}

/** 各板块加减篇数。没有文章的板块加不了。 */
@Composable private fun SlotRows(s: Steer, slots: Slots, enabled: Boolean, hint: (Steer.Topic, Int) -> String, set: (Slots) -> Unit) = Column {
    val topics = s.topics.orEmpty()
    topics.forEachIndexed { i, t ->
        val n = slots.of(t.id)
        val any = s.stocked(t)
        ListRow(i, topics.size) {
            RowText(t.name, if (any) hint(t, n) else "还没有文章", modifier = Modifier.weight(1f))
            Stepper(n, 0..if (slots.total < DAY_MAX && (any || n > 0)) TOPIC_MAX else n, t.name, Modifier.semantics { contentDescription = "${t.name} $n 篇" }, enabled) { set(slots.with(t.id, it)) }
        }
    }
}
@Composable private fun Moved(text: String, load: () -> Unit) = Notice(Glyph.Warn, text, palette.bad) { Act("载入最新安排", tint = palette.bad, onClick = load) }
@Composable private fun Discard(on: Boolean, drop: () -> Unit) {
    var asking by remember { mutableStateOf(false) }
    val model = LocalModel.current
    GuardBack(on) { asking = true }
    if (asking) Ask("放弃修改？", "改动还没有保存。", "放弃", { asking = false }, danger = true) { drop(); model.back() }
}

/** 某一天：各板块几篇。改到一半被别人改过时不覆盖，先载入最新。 */
@Composable fun DayPage(day: String) = SteerGate(PushDay.name(day)) { s ->
    val model = LocalModel.current
    val x = s.calendar?.firstOrNull { it.day == day }
    if (x == null) Page(PushDay.name(day)) { block { Empty(Glyph.Calendar, "这一天不在日历里") } } else {
        var draft by kept("draft") { mutableStateOf<Slots?>(null) }
        var version by kept("version") { mutableStateOf("") }
        val slots = draft ?: x.slots
        val dirty = draft != null && draft != x.slots
        val moved = draft != null && version != x.version
        val mine = s.queue.orEmpty().filter { it.day == day }
        /** slots 为空表示恢复每周安排，没有内容表示这天不推。失败时改到一半的内容还在。 */
        fun save(n: Slots?, v: String, said: String? = null) { model.scope.launch { if (model.steerWrite { model.api.write("PUT", "/learning-steer/days/$day", Wire.body("slots" to n, "version" to v)); said ?: if (n == null) "已恢复每周安排" else if (n.total > 0) "这天推 ${n.total} 篇，已保存" else "这天不推送" }) draft = null } }
        Discard(dirty) { draft = null }
        Page(PushDay.name(day), refresh = { attemptShow(model) { model.loadSteer() } }, bottom = if (!dirty) null else { { Spread(Modifier.page().padding(vertical = 10.dp)) { Btn("取消", Modifier.weight(1f), Look.Plain, enabled = !model.steerBusy) { draft = null }; Btn("保存", Modifier.weight(1.6f), enabled = !moved, busy = model.steerBusy) { save(slots, version) } } } }) {
            block("why", 4.dp) { Head(x.why + (if (x.own) x.setBy?.let { "，$it 设定" }.orEmpty() else "") + if (x.done.total > 0) "。已经推了 ${x.done.total} 篇" else "", if (x.done.total > 0) "减少篇数不会撤回已经推送的文章。" else null, Type.sub, modifier = Modifier.padding(horizontal = 4.dp)) }
            val skipped = if (dirty) emptyList() else x.skipped(s.topics.orEmpty())
            if (skipped.isNotEmpty()) block("skipped", 12.dp) { Notice(Glyph.Calendar, "到推送时间还没准备好，已跳过：${skipped.joinToString("、")}。准备好以后可以补推。") { Btn("现在补推", look = Look.Soft, small = true, enabled = !model.steerBusy) { save(x.slots, x.version, "几分钟内会补推已准备好的文章") } } }
            if (moved) block("moved", 12.dp) { Moved("你修改期间，别人改过这一天") { draft = null } }
            block("slots", 14.dp) {
                SlotRows(s, slots, !model.steerBusy, { t, n ->
                    val have = mine.count { it.topicId == t.id } + x.done.of(t.id)
                    val closed = x.closed?.get("${t.id}")
                    if (closed != null && !dirty) "推了 ${closed.sent} 篇" else if (n > 0 && !dirty) (if (have >= n) "文章已排好" else if (s.isShelf(t.id)) s.later(day) else "已排 $have 篇，还差 ${n - have} 篇") else s.stock(t)
                }) { if (draft == null) version = x.version; draft = it }
                Text(if (slots.total == 0) "这天不推送" else "这天共 ${slots.total} 篇" + if (slots.total >= DAY_MAX) "，最多 $DAY_MAX 篇" else "", Modifier.padding(start = 4.dp, top = 12.dp), style = Type.sub, color = palette.soft)
            }
            if (!dirty && (x.own || slots.total > 0)) block("quick", 14.dp) { Spread { if (x.own) Btn("恢复每周安排", Modifier.weight(1f), Look.Plain, enabled = !model.steerBusy) { save(null, x.version) }; if (slots.total > 0) Btn("这天不推", Modifier.weight(1f), Look.Plain, enabled = !model.steerBusy) { save(emptyMap(), x.version) } } }
            if (mine.isNotEmpty()) { block("mine") { SectionTitle("这天的文章") { Soft("${mine.size} 篇") } }; rows(mine, "q", { it.id ?: 0 }, click = { model.reading = mine.mapNotNull { m -> m.articleId }; model.push(Route.Read(it.articleId ?: 0)) }) { RowText(it.name, s.facts(it, true), modifier = Modifier.weight(1f)); Chevron() } }
        }
    }
}

/** 每周安排：先选星期几，再按板块加减。 */
@Composable fun WeekPage() = SteerGate("每周安排") { s ->
    val model = LocalModel.current
    val saved = s.week.orEmpty()
    var draft by kept("draft") { mutableStateOf<Map<String, Slots>?>(null) }
    var version by kept("version") { mutableStateOf("") }
    var day by kept("day") { mutableIntStateOf(1) }
    val week = draft ?: saved
    val slots = week["$day"].orEmpty()
    fun real(w: Map<String, Slots>) = w.filterValues { it.total > 0 }
    val dirty = real(week) != real(saved)
    val moved = draft != null && version != s.weekVersion
    fun put(w: Map<String, Slots>) { if (draft == null) version = s.weekVersion.orEmpty(); draft = w }
    Discard(dirty) { draft = null }
    Page("每周安排", "法定节假日自动不推，单独安排过的日子不受影响。" + s.weekSetBy?.let { "现在的安排由 $it 设定。" }.orEmpty(), bottom = if (!dirty) null else { {
        Spread(Modifier.page().padding(vertical = 10.dp)) {
            Btn("取消", Modifier.weight(1f), Look.Plain, enabled = !model.steerBusy) { draft = null }
            Btn("保存", Modifier.weight(1.6f), enabled = !moved, busy = model.steerBusy) { model.scope.launch { if (model.steerWrite { model.api.write("PUT", "/learning-steer/week", Wire.body("week" to week, "version" to version)); "每周安排已保存" }) { draft = null; model.close(Route.Week) } } }
        }
    } }) {
        if (moved) block("moved", 8.dp) { Moved("你填写期间，别人改过每周安排") { draft = null } }
        block("days", 10.dp) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp)) {
                (1..7).forEach { k ->
                    val n = week["$k"]?.total ?: 0
                    val on = k == day
                    Cell(on, "周${PushDay.week[k - 1]}，${if (n > 0) "$n 篇" else "不推"}", Modifier.weight(1f), click = { day = k }) { Text(PushDay.week[k - 1], style = Type.sub, color = if (on) palette.accent else palette.soft); Text(if (n > 0) "$n" else "休", style = Type.title3) }
                }
            }
        }
        block("title", 20.dp) { SectionTitle("周${PushDay.week[day - 1]}") { Soft(if (slots.total == 0) "不推送" else "共 ${slots.total} 篇" + if (slots.total >= DAY_MAX) "，最多 $DAY_MAX 篇" else "") } }
        block("slots", 12.dp) { SlotRows(s, slots, !model.steerBusy, { t, _ -> s.stock(t) }) { put(week + ("$day" to it)) } }
        if (slots.total > 0) block("same", 14.dp) { Btn("周一到周五都这样推", Modifier.fillMaxWidth(), Look.Plain, enabled = !model.steerBusy) { put(week + (1..5).associate { "$it" to slots }); model.toast = "周一到周五已改成一样，保存后生效" } }
    }
}
@Composable private fun Cell(on: Boolean, say: String, modifier: Modifier, enabled: Boolean = true, click: () -> Unit, content: @Composable () -> Unit) {
    val shape = RoundedCornerShape(16.dp)
    Column(modifier.clip(shape).background(if (on) palette.accent.copy(alpha = 0.14f) else palette.surface).then(if (on) Modifier.border(2.dp, palette.accent, shape) else Modifier).clickable(enabled, onClick = click).clearAndSetSemantics { contentDescription = say; selected = on; role = Role.Tab; onClick { if (enabled) click(); enabled } }.heightIn(min = 66.dp).padding(vertical = 8.dp), Arrangement.Center, Alignment.CenterHorizontally) { content() }
}

// MARK: 自动通过

@Composable private fun AutoSheet(s: Steer, a: Steer.Auto, dismiss: () -> Unit) {
    val model = LocalModel.current
    var on by remember { mutableStateOf(a.score != null) }
    var score by remember { mutableIntStateOf(a.score ?: 85) }
    var marks by remember { mutableIntStateOf(a.marks) }
    var version by remember { mutableStateOf(s.version) }
    val moved = s.version != version
    val can = a.pending.filter { it.why == null }
    val hit = can.filter { (it.score ?: 0.0) >= score && (it.marks ?: 0) <= marks }
    val miss = can - hit.toSet()
    val rest = a.pending.size - can.size
    BottomSheet("自动通过", dismiss, "评分评的是文章值不值得读，不代表译得准。自动检查能发现数字、代码、否定词这类差错，发现不了意思译错。\n\n自动通过的文章会向读者注明没有人工复核，你随时可以在内容复核里撤下。") {
        if (moved) Moved("你填写期间，别人改过门槛。请载入最新设置后再改。") { on = a.score != null; score = a.score ?: 85; marks = a.marks; version = s.version }
        Group { SwitchRow("达到门槛自动通过", on, "达到门槛的译文不用你复核，直接可以推送。关掉后，还没推送的会回到待复核。" + a.setBy?.let { "现在的门槛由 $it 设定。" }.orEmpty()) { on = it } }
        Column {
            PickRow("文章评分", (listOf(70, 75, 80, 85, 90, 95) + score).distinct().sorted().map { it to "$it 分以上" }, score, enabled = on, i = 0, count = 2) { score = it }
            PickRow("自动检查", (listOf(0, 1, 2, 3, 5, 10) + marks).distinct().sorted().map { it to if (it == 0) "一处都没有标出" else "最多标出 $it 处" }, marks, enabled = on, i = 1, count = 2) { marks = it }
        }
        Head(if (!on) "关闭后每篇都等你复核" else if (hit.isEmpty()) "待复核的没有一篇达到" else "待复核的有 ${hit.size} 篇会直接通过", if (on && rest > 0) "另有 $rest 篇始终要你复核：自编课程、人工改过的和旧版本的译文。" else null, Type.sub)
        @Composable fun line(x: Steer.Auto.Waiting) = RowText(x.title, "评分 ${(x.score ?: 0.0).points}，标出 ${x.marks ?: 0} 处")
        if (on && (hit.isNotEmpty() || miss.isNotEmpty())) Card { Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { hit.forEach { line(it) }; if (miss.isNotEmpty()) Fold("没达到的 ${miss.size} 篇") { miss.forEach { line(it) } } } }
        Btn("保存", Modifier.fillMaxWidth(), enabled = !moved, busy = model.steerBusy) { model.scope.launch { if (model.steerWrite { model.api.write("PUT", "/learning-steer/auto", Wire.body("score" to if (on) score else null, "marks" to marks, "version" to version)); if (on) "门槛已保存，达到的译文会自动通过" else "已关闭自动通过，每篇都等你复核" }) dismiss() } }
    }
}

// MARK: 疑似重复

/** 两篇一组，留一篇或都留。 */
@Composable fun SimilarList() = SteerGate("疑似重复") { s ->
    val model = LocalModel.current
    val screen = LocalScreen.current
    val x = s.similar
    var view by kept("view") { mutableStateOf("pending") }
    val found = kept("found") { Paged<SimilarPair>(model) }
    var editing by remember { mutableStateOf(false) }
    suspend fun load(more: Boolean = false) { val v = view; found.load(v, more, { it.id }) { from -> val r = model.api.get<SimilarPage>("/learning-steer/similar", mapOf("view" to v, "offset" to "$from")); r.total to r.items } }
    LaunchedEffect(view, x?.threshold) { if (x != null && x.views.none { it.first == view }) view = "pending"; screen.scope.launch { load() } }
    fun write(job: suspend () -> String) { model.scope.launch { model.steerWrite(job); load() } }
    fun judge(p: SimilarPair, keep: SimilarPair.Side?) = write { model.api.write("POST", "/learning-steer/similar/decide", p.verdict(keep)); p.said(keep) }
    Page("疑似重复", "讲同一件事的留一篇就够。判断之前，系统不会把两篇都推出去。", refresh = { attemptShow(model) { model.loadSteer() }; load() }) {
        if (x == null) { block { Empty(Glyph.Twins, "QA Learn 还没有升级到支持查重的版本") }; return@Page }
        block("rule", 8.dp) {
            val bad = x.trouble
            val n = if (bad != null || x.progress != null) 2 else 1
            LineRow("门槛", x.rule, 0, n) { editing = true }
            if (bad != null) ListRow(1, 2) { Text(bad, Modifier.weight(1f)); Btn("重新计算", look = Look.Soft, small = true, enabled = !model.steerBusy) { write { model.api.write("POST", "/learning-steer/similar/retry"); "已放行，几分钟内会重新计算" } } } else x.progress?.let { ListRow(1, 2) { Soft(it) } }
        }
        block("view", 14.dp) { Segments(x.views, view) { view = it } }
        paged(found, view, x.none(view), Glyph.Twins, { "再看 ${minOf(20, it)} 组" }, { load() }, { load(true) }) { items ->
            items.forEach { p -> block("p-${p.id}", 14.dp) { Pair_(s, p, ::judge) } }
        }
    }
    if (editing && x != null) SimilarSheet(x, { editing = false }) { view = "pending"; screen.scope.launch { load() } }
}

@Composable private fun Pair_(s: Steer, p: SimilarPair, judge: (SimilarPair, SimilarPair.Side?) -> Unit) = Card(pad = 16.dp) {
    val model = LocalModel.current
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Spread { Text("相似度 ${"%.1f".format(p.similarity)}%", Modifier.weight(1f), style = Type.sub.semi(), color = palette.accent); if (p.decision != null) Text((if (p.isDuplicate) "判为重复" else "两篇都留") + p.decidedBy?.let { "，$it" }.orEmpty(), style = Type.foot, color = palette.soft) }
        listOf(p.a, p.b).forEachIndexed { i, x ->
            val gone = p.isGone(x)
            if (i == 1) HorizontalDivider(color = palette.line)
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Spread(if (gone) Modifier else Modifier.clickable(role = Role.Button) { model.reading = listOf(p.a, p.b).filter { !p.isGone(it) }.map { it.articleId }; model.push(Route.Read(x.articleId)) }) {
                    Column(Modifier.weight(1f), Arrangement.spacedBy(5.dp)) {
                        Text(x.name, style = Type.head.copy(textDecoration = if (gone) TextDecoration.LineThrough else null), color = if (gone) palette.soft else palette.text)
                        if (x.titleZh.filled != null && x.titleZh != x.title) Text(x.title, style = Type.foot, color = palette.soft)
                        Text(listOfNotNull(x.level?.let { Level5.name(it) }, s.topic(x.topicId)?.name, x.source, x.minutes?.let { "约 ${it.toInt()} 分钟" }, x.publishedAt?.let { "${it.take(10)} 发表" }).filter { it.isNotBlank() }.joinToString("\u00a0· "), style = Type.foot, color = palette.soft)
                        (x.summary.filled ?: x.excerpt.filled)?.let { Text(it, style = Type.sub, color = palette.soft, maxLines = 4, overflow = TextOverflow.Ellipsis) }
                    }
                    if (!gone) Chevron()
                }
                if (p.isDuplicate || gone || x.issue != null) Tags { if (p.isKept(x)) Tag("保留", palette.good) else if (gone) Tag("已去掉", palette.bad); if (x.issue == "published") Tag("推送过", palette.good) else if (x.issue == "planned") Tag("已排期") }
                if (p.asks(x)) {
                    Btn(if (gone) "改留这篇" else "只留这篇", Modifier.fillMaxWidth().semantics { contentDescription = "只留这篇：${x.name}" }, Look.Soft, enabled = p.canKeep(x) && !model.steerBusy) { judge(p, x) }
                    if (p.other(x).issue == "published") Text("另一篇已经推送过，不能去掉", style = Type.foot, color = palette.soft)
                }
            }
        }
        if (p.isHeld) Text("有一篇在另一组里去掉了，要换着留先改那一组", style = Type.foot, color = palette.soft)
        if (p.decision != "different") { HorizontalDivider(color = palette.line); Btn(if (p.decision == null) "不是重复，两篇都留" else "恢复，两篇都留", Modifier.fillMaxWidth(), Look.Plain, enabled = !model.steerBusy) { judge(p, null) } }
    }
}

@Composable private fun SimilarSheet(x: Steer.Similar, dismiss: () -> Unit, saved: () -> Unit) {
    val model = LocalModel.current
    var on by remember { mutableStateOf(x.threshold != null) }
    var level by remember { mutableIntStateOf(x.threshold ?: 88) }
    var base by remember { mutableStateOf(x.threshold) }
    val page by produceState<SimilarPage?>(null) { value = attempt { model.api.get<SimilarPage>("/learning-steer/similar") } } // 没有预览也能保存
    val moved = x.threshold != base
    BottomSheet("疑似重复的门槛", dismiss, "相似不等于重复：同一本手册里不同型号的说明往往也很像。门槛定得低，要判断的就多。") {
        if (moved) Moved("你填写期间，别人改过门槛。请载入最新设置后再改。") { on = x.threshold != null; level = x.threshold ?: 88; base = x.threshold }
        Group { SwitchRow("拦下疑似重复的文章", on, "已经推过或排上一篇时，另一篇先不自动选，等你判断。你指定的文章不受影响。") { on = it } }
        PickRow("相似度达到", (page?.bands.orEmpty().map { it.from } + level).distinct().sorted().map { it to "$it%" }, level, enabled = on) { level = it }
        Soft(if (!on) "关闭后不再提示，照常选文" else page?.count(level)?.let { if (it > 0) "现在有 $it 组要你判断" else "现在没有达到这个门槛的" } ?: "保存后会列出要判断的文章")
        Btn("保存", Modifier.fillMaxWidth(), enabled = !moved, busy = model.steerBusy) { val n = if (on) level else null; model.scope.launch { if (model.steerWrite { model.api.write("PUT", "/learning-steer/similar/threshold", Wire.body("threshold" to n, "base" to base)); n?.let { "门槛已设为 $it%" } ?: "已关闭，不再拦疑似重复的文章" }) { saved(); dismiss() } } }
    }
}

// MARK: 分页列表

/** 分批取的列表：只认最后一次请求的结果；期间清单变过就从头取，免得漏。 */
class Paged<T>(private val model: AppModel) {
    var key by mutableStateOf(""); private set
    var total by mutableIntStateOf(0)
    var items by mutableStateOf<List<T>?>(null)
    var error by mutableStateOf<String?>(null); private set
    var more by mutableStateOf(false); private set
    private var turn = 0
    suspend fun load(k: String, next: Boolean, id: (T) -> Any, strict: Boolean = true, get: suspend (Int) -> Pair<Int, List<T>>) {
        val mine = ++turn
        if (k != key) { key = k; items = null; error = null }
        val old = if (next) items.orEmpty() else emptyList()
        more = next
        try {
            val (n, xs) = get(old.size)
            if (mine != turn) return
            if (next && strict && n != total) return load(k, false, id, strict, get)
            val had = old.map(id).toSet()
            items = old + xs.filter { id(it) !in had }; total = n; error = null
        } catch (e: Exception) { if (mine == turn) { val said = model.handle(e, quiet = items == null); if (items == null) error = said } } finally { if (mine == turn) more = false }
    }
}
fun <T> LazyListScope.paged(x: Paged<T>, key: String, none: String, icon: Glyph, older: (Int) -> String, retry: suspend () -> Unit, next: suspend () -> Unit, content: LazyListScope.(List<T>) -> Unit) {
    val items = x.items.takeIf { x.key == key }
    if (items == null) { item(key = "loading") { val scope = LocalScreen.current.scope; if (x.error != null) Empty(Glyph.Warn, "没有加载出来", x.error.orEmpty()) { Btn("重试", Modifier.padding(top = 8.dp)) { scope.launch { retry() } } } else Waiting() }; return }
    if (items.isEmpty()) block("none", 0.dp) { Empty(icon, none) } else content(items)
    if (items.size < x.total) block("older", 16.dp) { val scope = LocalScreen.current.scope; Btn(older(x.total - items.size), Modifier.fillMaxWidth(), Look.Soft, busy = x.more) { scope.launch { next() } } }
}

// MARK: 一个板块

private data class Query(val level: Int? = null, val direction: Int = 0, val text: String = "", val fits: Boolean = false)

@Composable fun TopicPage(id: Int, book: String? = null) = SteerGate("板块") { s ->
    if (book == null && s.isShelf(id)) { s.topic(id)?.let { ShelfPage(s, it) }; return@SteerGate }
    val b = book?.let { k -> s.books?.firstOrNull { it.key == k } }
    var swapping by remember { mutableStateOf(false) }
    val model = LocalModel.current
    val screen = LocalScreen.current
    val t = s.topic(id)
    var q by kept("query") { mutableStateOf(Query()) }
    val found = kept("found") { Paged<SteerItem>(model) }
    var editing by remember { mutableStateOf(false) }
    suspend fun find(more: Boolean = false) {
        val p = q.copy(text = q.text.trim())
        val ask = buildMap { put("topic", "$id"); book?.let { put("book", it) }; p.level?.let { put("level", "$it") }; if (p.direction != 0) put("direction", "${p.direction}"); if (p.text.isNotEmpty()) put("q", p.text.take(100)); if (p.fits) put("fits", "true") }
        found.load(p.toString(), more, { it.articleId ?: 0 }, strict = false) { from -> val r = model.api.get<SteerFound>("/learning-steer/candidates", if (from > 0) ask + ("offset" to "$from") else ask); r.total to r.items }
    }
    val key = q.copy(text = q.text.trim()).toString()
    LaunchedEffect(key) { if (found.key != key || found.items == null) { if (q.text.isNotBlank()) delay(300); screen.scope.launch { find() } } }
    if (t == null || book != null && b == null) Page("") { block { Empty(Glyph.Folder, if (book == null) "没有这个板块" else "没有这本书") } } else Page(b?.title ?: t.name, headed = b != null, refresh = { attemptShow(model) { model.loadSteer() }; find() }) {
        if (b != null) {
            block("book", 4.dp) { Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { Text(b.title, Modifier.semantics { heading() }, style = Type.title); Text(b.flow, style = Type.sub, color = palette.soft); b.mark?.let { Tag(it.first, if (it.second) palette.good else palette.soft) } } }
            if (b.canPush) block("push", 14.dp) { Btn("推这本", Modifier.fillMaxWidth(), busy = model.steerBusy) { swapping = true } }
            block("search", 14.dp) { Field(q.text, { q = q.copy(text = it) }, "搜索章节", color = palette.surface) }
        } else {
        block("way", 8.dp) { Entry(Glyph.Compass, "调整方向", t.way + t.steeredBy?.let { "，$it 设定" }.orEmpty()) { editing = true } }
        t.evaluation?.let { e -> block("eval", 12.dp) { ListRow(0, 1) { RowText("今天评估新文章", if (e.waiting > 0) "还有 ${e.waiting} 篇没评估过" else "没有等待评估的", modifier = Modifier.weight(1f)); Soft("${e.used} / ${e.daily}") } } }
        if (t.total == 0) { block("none") { Empty(Glyph.Folder, "这个板块还没有通过评估的文章", "方向可以先定好，采集到合适的文章后会出现在这里") }; return@Page }
        block("levels", 16.dp) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
                t.levels.forEach { l ->
                    val on = q.level == l.level
                    val can = l.left > 0 || on
                    Cell(on, "${Level5.name(l.level)}，${l.left} 篇", Modifier.weight(1f), can, { q = q.copy(level = if (on) null else l.level) }) {
                        val dim = if (can) 1f else 0.45f
                        Text(Level5.name(l.level), style = Type.foot, color = palette.soft.copy(alpha = dim)); Text("${l.left}", style = Type.title3, color = palette.text.copy(alpha = dim)); Text(if (l.published > 0) "已推 ${l.published}" else if (l.level == t.nextLevel) "接下来" else "", style = Type.small, color = palette.accent, maxLines = 1)
                    }
                }
            }
        }
        block("filter", 12.dp) {
            PickRow("方向", listOf(0 to "全部") + t.options.map { it.id to "${it.name}（${it.left}）" }, q.direction, i = 0, count = 2) { q = q.copy(direction = it) }
            ListRow(1, 2) { SwitchRow("只看符合方向的", q.fits) { q = q.copy(fits = it) } }
            Field(q.text, { q = q.copy(text = it) }, "搜索标题或简介", Modifier.padding(top = 12.dp), color = palette.surface)
        }
        }
        val best = (if (b == null) t.recommended.orEmpty() else emptyList()).mapNotNull { it.articleId }.toSet()
        val queued = s.queue.orEmpty().mapNotNull { it.articleId }.toSet()
        paged(found, key, if (b == null) "没有符合条件的文章" else if (q.text.isBlank()) "剩下的章节都排好了" else "没有找到这样的章节", Glyph.Search, { "加载更多" }, { find() }, { find(true) }) { all ->
            block("total", 16.dp) { Text(if (b == null) "共 ${found.total} 篇，按推荐程度排列" else "还有 ${found.total} 节没排，按书里的顺序自动接着排", Modifier.padding(horizontal = 4.dp), style = Type.foot, color = palette.soft) }
            rows(all.filter { it.articleId !in queued }, "a", { it.articleId ?: 0 }, click = { model.reading = all.mapNotNull { x -> x.articleId }; model.push(Route.Read(it.articleId ?: 0)) }) { x ->
                val top = x.articleId in best
                Column(Modifier.weight(1f), Arrangement.spacedBy(7.dp)) {
                    Text(x.name, style = Type.head)
                    Level(x.level, s.facts(x))
                    x.summary.filled?.let { Text(it, style = Type.sub, color = palette.soft, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                    Spread { Box(Modifier.weight(1f)) { Tags { if (top) Tag("推荐", palette.accent); if (x.removed == true) Tag("你移出过", palette.bad); if (b != null) { if (x.fits == true) Tag("接下来排这节", palette.accent) } else if (x.fits == false) Tag("不符合当前方向"); x.reasons.orEmpty().take(3).forEach { Tag(it) } } }; Btn("推这篇", Modifier.semantics { contentDescription = "推这篇：${x.name}" }, if (top) Look.Strong else Look.Soft, small = true, enabled = !model.steerBusy) { model.scope.launch { if (model.pin(x.articleId ?: 0)) { found.items = found.items?.filter { it.articleId != x.articleId }; found.total -= 1 } } } }
                }
            }
        }
    }
    if (editing && t != null) WaySheet(s, t, { editing = false }) { screen.scope.launch { find() } }
    if (swapping && b != null) Swap(s, b, { swapping = false }) { find() }
}

/** 换书前确认：别的书排好没推的会退回。 */
@Composable private fun Swap(s: Steer, b: BookSeries, dismiss: () -> Unit, done: suspend () -> Unit = {}) {
    val model = LocalModel.current
    Ask("改推“${b.theme}”？", b.swap(s.pushing?.theme, b.translate), "推这本", dismiss) { model.scope.launch { if (model.push(b)) done() } }
}

/** 书籍板块：选一本来推，系统按顺序排进每个推送日。 */
@Composable private fun ShelfPage(s: Steer, t: Steer.Topic) {
    val model = LocalModel.current
    var picked by remember { mutableStateOf<BookSeries?>(null) }
    Page(t.name, "每到推送日，按顺序自动推下一节，推完一本接着推下一本。换了书，原来那本以后可以从停下的地方接着推。", refresh = { attemptShow(model) { model.loadSteer() } }) {
        block("auto", 8.dp) {
            ListRow(0, 1) { SwitchRow("自动推送书籍", t.active, "关掉后系统不再自动排，已指定的不受影响。", enabled = !model.steerBusy) { on -> model.scope.launch { model.steerWrite { model.api.write("PUT", "/learning-steer/topics/${t.id}", Way(t).copy(active = on).json); if (on) "已打开，按顺序自动排" else "已关闭，不再自动排" } } } }
        }
        if (t.active) s.bookIdle?.let { block("idle", 12.dp) { Notice(Glyph.Calendar, it) } }
        val xs = s.books.orEmpty()
        if (xs.isEmpty()) { block("none") { Empty(Glyph.Library, "还没有导入过书", "在“书籍”里上传电子书，选好章节导入后会出现在这里") }; return@Page }
        block("pick") { SectionTitle("选一本来推") }
        rows(xs, "book", { it.key }, click = { model.push(Route.Topic(t.id, it.key)) }) { b ->
            Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) {
                Text(b.title, style = Type.head)
                Text(b.flow, style = Type.foot, color = palette.soft)
                Bar(b.published / maxOf(1, b.total).toFloat())
                b.upNext?.let { Text(it, style = Type.foot, color = palette.soft, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                Tags { b.mark?.let { Tag(it.first, if (it.second) palette.good else palette.soft) }; Tag(b.theme) }
            }
            if (b.canPush) Btn("推这本", Modifier.semantics { contentDescription = "推这本：${b.title}" }, Look.Soft, small = true, enabled = !model.steerBusy) { picked = b }
        }
    }
    picked?.let { b -> Swap(s, b, { picked = null }) }
}

private data class Way(val active: Boolean, val code: Boolean, val min: Int, val max: Int, val directions: List<Int>, val daily: Int?, val version: String) {
    constructor(t: Steer.Topic) : this(t.active, t.allowCode, t.levelMin, t.levelMax, t.directions, t.evaluation?.daily, t.version)
    val json get() = Wire.body("active" to active, "allow_code" to code, "level_min" to min, "level_max" to max, "directions" to directions, "eval_daily" to daily, "version" to version)
}
@Serializable private data class Dropped(val dropped: Int? = null)

@Composable private fun WaySheet(s: Steer, t: Steer.Topic, dismiss: () -> Unit, saved: () -> Unit) {
    val model = LocalModel.current
    var f by remember { mutableStateOf(Way(t)) }
    var error by remember { mutableStateOf<String?>(null) }
    val moved = t.version != f.version
    BottomSheet("${t.name}的方向", dismiss) {
        if (moved) Moved("你填写期间，这个板块的方向已被改为“${t.way}”。请载入最新设置后再改。") { f = Way(t) }
        Group(error = error) { SwitchRow("推送这个板块", f.active) { f = f.copy(active = it) }; SwitchRow("可以推需要懂代码的", f.code) { f = f.copy(code = it) } }
        Column { val all = Level5.all.map { it to Level5.name(it) }; PickRow("最低难度", all, f.min, i = 0, count = 2) { f = f.copy(min = it) }; PickRow("最高难度", all, f.max, i = 1, count = 2) { f = f.copy(max = it) } }
        f.daily?.let { n -> Group("评估", "每天总共 ${s.evalCap ?: 0} 篇，各板块分开算，这个板块最多 ${s.evalRoom(t.id)} 篇。") { Spread { Text("每天评估新文章", Modifier.weight(1f)); Stepper(n, 0..maxOf(n, s.evalRoom(t.id)), "评估篇数") { f = f.copy(daily = it) } } } }
        if (t.options.isNotEmpty()) Group("只推这些方向", "都不选表示不限。系统自动选的会按新方向调整，你指定的不受影响。") {
            t.options.forEach { o -> CheckRow(o.name, on = o.id in f.directions, note = "", trailing = { o.hint.filled?.let { Tip(it) }; Text("${o.left} 篇", style = Type.foot, color = palette.soft) }) { f = f.copy(directions = if (o.id in f.directions) f.directions - o.id else f.directions + o.id) } }
        }
        Btn("保存", Modifier.fillMaxWidth(), enabled = !moved, busy = model.steerBusy) {
            error = if (f.min > f.max) "最低难度不能高于最高难度" else null
            if (error == null) model.scope.launch { if (model.steerWrite { val n = model.api.decode<Dropped>(model.api.write("PUT", "/learning-steer/topics/${t.id}", f.json)).dropped ?: 0; "方向已保存" + if (n > 0) "，撤下 $n 篇不符合的" else "" }) { dismiss(); saved() } }
        }
    }
}
/** 可以勾选的一行。 */
@Composable fun CheckRow(title: String, on: Boolean, note: String = "", trailing: @Composable () -> Unit = {}, click: () -> Unit) =
    Spread(Modifier.fillMaxWidth().clickable(role = Role.Checkbox, onClick = click).semantics { selected = on }.padding(vertical = 6.dp, horizontal = 2.dp)) { Glyph(if (on) Glyph.Done else Glyph.Circle, 22.dp, if (on) palette.accent else palette.soft); Column(Modifier.weight(1f)) { Text(title); if (note.isNotEmpty()) Text(note, style = Type.foot, color = palette.soft) }; trailing() }

// MARK: 先读再决定

@Composable fun ReadPage(id: Int) = SteerGate("") { s ->
    val model = LocalModel.current
    val open = LocalUriHandler.current
    val x = loaded("article") { model.api.get<SteerArticle>("/learning-steer/articles/$id") }
    var mode by remember { mutableStateOf(model.store.prefs.getString("steerMode", "zh") ?: "zh") }
    val list = model.reading
    val at = list.indexOf(id)
    val a = x.value
    fun then(job: suspend () -> Unit) { model.scope.launch { job(); x.again() } }
    Page(if (at >= 0 && list.size > 1) "${at + 1} / ${list.size}" else "", refresh = { x.again() }, actions = {
        if (at >= 0 && list.size > 1) { IconBtn(Glyph.Up, "上一篇", enabled = at > 0) { model.replace(Route.Read(list[at - 1])) }; IconBtn(Glyph.Down, "下一篇", enabled = at < list.size - 1) { model.replace(Route.Read(list[at + 1])) } }
    }, bottom = if (a == null) null else { {
        val planned = a.issue?.status == "planned"
        val pos = s.queue.orEmpty().indexOfFirst { it.articleId == id }.takeIf { it >= 0 }
        Spread(Modifier.page().padding(vertical = 10.dp)) {
            Text(a.state(pos, s.auto?.score != null), Modifier.weight(1f), style = Type.foot, color = palette.soft)
            if (planned) Btn("移出", look = Look.Danger, enabled = !model.steerBusy) { a.issue?.id?.let { n -> then { model.dropFromQueue(n) } } }
            if (a.issue == null || (planned && a.issue.pickedBy == null)) Btn(if (planned) "改为指定" else "推这篇", enabled = !model.steerBusy) { then { model.pin(id) } }
        }
    } }, state = kept("scroll") { LazyListState() }) {
        state(x)
        if (a == null) return@Page
        val both = a.original != true && a.sections.isNotEmpty()
        block("head", 4.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Level(a.level, s.facts(a.item, true))
                Text(a.name, Modifier.semantics { heading() }, style = Type.title)
                if (a.titleZh != null && a.titleZh != a.title) Soft(a.title)
                val url = a.url.webUrl
                if (a.author.filled != null || url != null) Spread { a.author.filled?.let { Soft("作者 $it") }; if (url != null) Act("打开网页") { runCatching { open.openUri(url) } } }
            }
        }
        block("about", 14.dp) {
            Card(pad = 16.dp, color = palette.sunken) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    a.summary.filled?.let { Labeled("讲什么", it) }
                    Labeled("难度", (a.levelReason.filled ?: "AI 还没有分级，这是评估时的难度") + if (a.needsCode == true) "。需要懂代码" else "")
                    a.prerequisites?.takeIf { it.isNotEmpty() }?.let { Labeled("先要知道", it.joinToString("、")) }
                }
            }
        }
        block("level", 14.dp) {
            val review = (a.gate in listOf("review", "blocked") || (a.gate == "ready" && a.auto == true)) && a.documentId != null
            PickRow("更正难度", Level5.all.map { it to Level5.name(it) }, a.level ?: 1, "改过之后 AI 不会再动。", !model.steerBusy, 0, if (review) 2 else 1) { n -> if (n != a.level) then { model.steerWrite { model.api.write("PUT", "/learning-steer/articles/$id/level", Wire.body("level" to n)); "难度已更正，AI 不会再改" } } }
            if (review) LineRow("去复核", "", 1, 2) { model.push(Route.Review(a.documentId ?: 0)) }
        }
        if (both) block("mode", 16.dp) { Segments(listOf("zh" to "译文", "pair" to "对照", "en" to "原文"), mode) { mode = it; model.store.prefs.edit().putString("steerMode", it).apply() } }
        if (a.sections.isEmpty()) block("body", 18.dp) { MarkdownText(a.body.orEmpty(), english = a.original != true); if (a.truncated == true) Text("文章很长，这里只显示前面一部分，其余请打开网页看", Modifier.padding(top = 12.dp), style = Type.foot, color = palette.soft) }
        a.sections.forEachIndexed { i, t ->
            block("s$i", 16.dp) {
                if (!both || mode != "en") MarkdownText(t.zh)
                if (both && (mode == "en" || (mode == "pair" && !t.isSame))) MarkdownText(t.en, if (mode == "pair") Modifier.padding(top = 10.dp) else Modifier, soft = mode == "pair", english = true)
            }
        }
    }
}

// MARK: 来源与备稿

@Composable fun SourcesPage() {
    val model = LocalModel.current
    val x = loaded { model.api.get<Plan>("/daily-articles/plan") }
    Page("来源与备稿", refresh = { x.again(); model.loadHealth() }) {
        state(x)
        val d = x.value ?: return@Page
        if (!d.configured) { block { Empty(Glyph.Server, "还没有配置 QA Learn") }; return@Page }
        val items = d.items.orEmpty()
        model.alerts.firstOrNull()?.let { a -> block("alert", 8.dp) { Notice(Glyph.Flag, a.title + if (model.alerts.size > 1) "，共 ${model.alerts.size} 项运行异常" else "", if (model.alerts.any { it.isError }) palette.bad else palette.accent, Modifier.clickable(role = Role.Button) { model.push(Route.Alerts) }) } }
        if (d.enabled == true && (d.missing ?: ((d.perDay ?: 1) - items.count { it.stage == "ready" })) > 0) block("lack", 10.dp) { Notice(Glyph.Flag, "${d.nextDay?.let(PushDay::name) ?: "下一次"}的可发布文章不够，请先复核。") }
        block("items", 20.dp) { SectionTitle("备稿") { Soft(if (d.enabled != true) "每日发布未开启" else d.nextDay?.let { "下次 ${PushDay.name(it)}，${d.perDay ?: 0} 篇" } ?: "最近没有安排") } }
        if (items.isEmpty()) block("none", 12.dp) { Card { Empty(Glyph.Folder, "没有备稿") } } else rows(items, "item", { it.id }) { RowText(it.title, "${it.topic} · ${it.source}", modifier = Modifier.weight(1f)); StageTag(it.stage) }
        block("sources") { SectionTitle("来源") { Soft("${d.sources.orEmpty().size} 个") } }
        rows(d.sources.orEmpty(), "source", { it.name }) { s ->
            Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) { Text(s.name, style = Type.head); Text(s.error.filled?.let { "同步失败：$it" } ?: ("最近同步 ${When.text(s.syncedAt).filled ?: "还没有"}" + if (s.gapAt == null) "" else "，中间可能有遗漏"), style = Type.foot, color = if (s.error.filled == null) palette.soft else palette.bad) }
            Column(horizontalAlignment = Alignment.End) { Soft("${s.total ?: 0} 篇"); if ((s.remaining ?: 0) > 0) Text("还有 ${s.remaining} 篇没拉", style = Type.small, color = palette.soft) }
        }
        d.evaluation?.let { e -> block("eval", 16.dp) { Text("今天 AI 评估 ${e.used ?: 0} / ${e.dailyCalls ?: 0} 次" + (if (e.enabled == true) "" else "（未开启）") + if (e.isPaused) "，已暂停，需要处理" else "", Modifier.padding(horizontal = 4.dp), style = Type.foot, color = palette.soft) } }
    }
}
