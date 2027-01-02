package com.omniqa.learning.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import java.time.LocalDate
import java.util.UUID
import kotlin.math.max

// 管理功能的数据：学习安排、答卷批阅、历史考核、分享码。规则和文字与 iOS 一致。

// MARK: 学习安排

/** 一天的安排：板块编号到篇数。每个板块最多 5 篇，一天最多 10 篇。 */
typealias Slots = Map<String, Int>
const val TOPIC_MAX = 5
const val DAY_MAX = 10
val Slots.total get() = values.sum()
fun Slots.of(topic: Int) = this["$topic"] ?: 0
fun Slots.with(topic: Int, n: Int): Slots = if (n > 0) this + ("$topic" to n) else this - "$topic"

/** 排期用到的日期：一律是服务端给的北京时间日期，不经过本机时区。 */
object PushDay {
    val week = listOf("一", "二", "三", "四", "五", "六", "日")
    /** weekday：1 是周一，7 是周日。 */
    data class Parts(val month: Int, val day: Int, val weekday: Int)

    fun parts(raw: String): Parts? = runCatching { LocalDate.parse(raw) }.getOrNull()?.let { Parts(it.monthValue, it.dayOfMonth, it.dayOfWeek.value) }
    fun name(raw: String) = parts(raw)?.let { "${it.month}月${it.day}日 周${week[it.weekday - 1]}" } ?: raw

    /** 每周哪几天推：连着三天以上写成“周一到周五”。 */
    fun text(plan: Map<String, Slots>): String {
        val runs = ArrayList<ArrayList<Int>>()
        for (k in 1..7) if ((plan["$k"]?.total ?: 0) > 0) { if (runs.lastOrNull()?.last() == k - 1) runs.last() += k else runs += arrayListOf(k) }
        val s = runs.map { r -> if (r.size > 2) "周${week[r.first() - 1]}到周${week[r.last() - 1]}" else r.joinToString("、") { "周${week[it - 1]}" } }
        return if (s.isEmpty()) "每天都不推" else s.joinToString("、") + "推送"
    }
}

/** 拨总开关前要说清楚的后果。 */
data class Power(val title: String, val text: String)

@Serializable data class Steer(
    val configured: Boolean = false, val supported: Boolean = false, val enabled: Boolean? = null, val publishAt: String? = null, val perDay: Int? = null, val version: String? = null, val auto: Auto? = null,
    val week: Map<String, Slots>? = null, val weekVersion: String? = null, val weekSetBy: String? = null, val calendar: List<Day>? = null, val queue: List<SteerItem>? = null, val topics: List<Topic>? = null,
    val grading: Grading? = null, val similar: Similar? = null,
    /** 每天评估的总次数，和不再继续评估旧文章的库存线。 */
    val evalCap: Int? = null, val evalReserve: Int? = null, val gaps: List<Gap>? = null,
    /** 书籍板块先按书分，再看一本书的各节；旧版 QA Learn 没有，照旧按文章列。booksUntil 是在排的书能推到哪天，为空表示还排不到头。 */
    val books: List<BookSeries>? = null, val booksUntil: String? = null,
    /** 今天的推送时间已经过了；旧版 QA Learn 没有，也就不能在 App 里开关。 */
    val late: Boolean? = null,
) {
    fun power(on: Boolean): Power {
        if (!on) return Power("关闭每日推送？", "到了推送日也不会推给大家，以后打开也不补推关着的这些天。推送过的不受影响，排好的留着。")
        val x = nextDay
        val today = x != null && x.day == calendar?.firstOrNull()?.day
        val first = if (x == null) "最近五周都没有推送日，要先在“每周安排”里加上。" else if (today && late == true) "今天安排的 ${x.left()} 篇几分钟内就会推给大家。" else "${if (today) "今天" else PushDay.name(x.day)} ${publishAt.orEmpty()} 开始推，那天安排了 ${x.left()} 篇。"
        return Power("打开每日推送？", first + "没有指定文章的板块，系统会自动选文、翻译。")
    }
    fun isShelf(id: Int) = id == 7 && books != null
    val pushing get() = books?.firstOrNull { it.now == true }
    /** 有书要推，却没有安排日子，或者推送总开关还关着。 */
    val bookIdle get() = pushing?.let { if (it.nextDay == null) "“书籍”还没有推送日，在“每周安排”里加上以后，每到那天自动推下一节" else if (enabled == true) null else "每日推送还没有开启，章节会先按日期排好，开启后才推给大家" }
    fun way(t: Topic) = if (!isShelf(t.id)) t.way else if (!t.active) "已暂停，系统不会自动排书籍" else if (books.isNullOrEmpty()) "还没有导入过书" else pushing?.let { "正在推“${it.theme}”，按顺序自动排" } ?: "没有要推的书了"
    /** 日历里某一天还没排到书时，说清楚会不会自动排。 */
    fun later(day: String) = if (books.orEmpty().none { it.state == BookState.active && (it.left ?: 0) > 0 }) "书都推完了" else if (booksUntil == null || day <= booksUntil) "到时按顺序自动排" else "书到那天已经推完"
    /** 能不能给这个板块加篇数：书籍看有没有书，章节全排完了也算有。 */
    fun stocked(t: Topic) = if (isShelf(t.id)) !books.isNullOrEmpty() else t.total > 0
    fun stock(t: Topic) = if (isShelf(t.id)) way(t) else "可选 ${t.fit} 篇"

    @Serializable data class Auto(val score: Int? = null, val marks: Int = 0, val setBy: String? = null, val unseen: Int? = null, val pending: List<Waiting> = emptyList()) {
        @Serializable data class Waiting(val title: String, val score: Double? = null, val marks: Int? = null, val why: String? = null, val documentId: Int? = null)
        val now get() = score?.let { "评分 $it 以上，自动检查${if (marks > 0) "最多标出 $marks 处" else "一处都没有标出"}" } ?: "未开启，每篇都等你复核"
    }

    /** 一个板块下次推送准备得怎么样。 */
    @Serializable data class Gap(val topicId: Int, val day: String, val want: Int = 0, val ready: Int = 0, val reviewing: Int = 0, val working: Int = 0, val held: Int = 0) {
        val isReady get() = ready >= want
        val label get() = if (isReady) "已备好" else if (ready > 0) "缺 ${want - ready} 篇" else "没有文章"
        val why: String get() {
            if (isReady) return "$want 篇可以推"
            val at = listOf(if (reviewing > 0) "$reviewing 篇等你复核" else "", if (held > 0) "$held 篇等你判断是否重复" else "", if (working > 0) "$working 篇在翻译或检查" else "").filter { it.isNotEmpty() }
            return if (at.isEmpty()) "还没有选出文章，指定一篇或调整方向" else at.joinToString("，")
        }
    }

    /** 未来五周里的一天：各板块几篇、为什么是这个安排、已经推了几篇。 */
    @Serializable data class Day(
        val day: String, val slots: Slots = emptyMap(), val own: Boolean = false, val version: String = "", val setBy: String? = null, val name: String? = null, val work: Boolean = false, val done: Slots = emptyMap(),
        /** 到点后每个板块结算一次；没准备好的跳过，不再自动补。 */
        val closed: Map<String, Closed>? = null,
    ) {
        @Serializable data class Closed(val want: Int = 0, val sent: Int = 0)
        fun skipped(topics: List<Topic>) = topics.mapNotNull { t -> closed?.get("${t.id}")?.takeIf { it.want > it.sent }?.let { "${t.name} ${it.want - it.sent} 篇" } }
        /** 这天还要推几篇：逐个板块算，换过板块的日子已推的不能抵别的板块。 */
        fun left(queued: List<SteerItem> = emptyList()) = slots.entries.sumOf { (k, n) -> if (closed?.containsKey(k) == true) 0 else max(0, n - (done[k] ?: 0) - queued.count { "${it.topicId ?: 0}" == k }) }
        val why: String get() {
            if (own) return if (slots.total > 0) "单独安排" else "单独设为不推"
            if (name != null && !work) return "${name}放假，不推"
            return (if (work) "${name ?: "调休上班"}，" else "") + "按每周安排" + if (slots.total > 0) "" else "不推"
        }
    }

    /** 疑似重复：门槛、待判断几组、计算到哪。门槛为空表示不拦。 */
    @Serializable data class Similar(val enabled: Boolean = false, val threshold: Int? = null, val paused: String? = null, val pending: Int = 0, val stuck: Int = 0, val indexed: Int = 0, val articles: Int = 0) {
        val rule get() = threshold?.let { "相似度 $it% 以上的要你判断" } ?: "还没有设门槛，系统不会拦"
        val trouble get() = paused?.let { "计算已暂停：$it" } ?: if (stuck > 0) "$stuck 篇没有算出结果" else null
        val progress get() = if (enabled && indexed < articles) "已比对 $indexed / $articles 篇" else null
        val views get() = if (threshold == null) listOf("pending" to "按相似度排列", "decided" to "已判断") else listOf("pending" to if (pending > 0) "待判断 $pending" else "待判断", "below" to "门槛以下", "decided" to "已判断")
        fun none(view: String) = when { view == "decided" -> "还没有判断过"; view == "below" -> "没有低于门槛的"; threshold == null -> "还没有算出相似的文章"; else -> "没有要判断的" }
    }

    @Serializable data class Grading(val graded: Int = 0, val waiting: Int = 0, val enabled: Boolean = false, val paused: String? = null)

    @Serializable data class Topic(
        val id: Int, val name: String, val active: Boolean = true, val total: Int = 0, val fit: Int = 0, val nextLevel: Int? = null, val levelMin: Int = 1, val levelMax: Int = 5, val allowCode: Boolean = true,
        val directions: List<Int> = emptyList(), val version: String = "", val steeredBy: String? = null, val levels: List<Level> = emptyList(), val options: List<Option> = emptyList(),
        val recommended: List<SteerItem>? = null, val evaluation: Evaluation? = null,
    ) {
        @Serializable data class Evaluation(val daily: Int = 0, val used: Int = 0, val waiting: Int = 0)
        @Serializable data class Level(val level: Int, val left: Int = 0, val published: Int = 0)
        @Serializable data class Option(val id: Int, val name: String, val hint: String? = null, val left: Int = 0)

        val way: String get() {
            if (!active) return "已暂停，系统不会自动选这个板块"
            val only = directions.mapNotNull { d -> options.firstOrNull { it.id == d }?.name }
            val level = if (levelMin == 1 && levelMax == 5) "难度不限" else if (levelMin == levelMax) "只推${Level5.name(levelMin)}" else "${Level5.name(levelMin)}到${Level5.name(levelMax)}"
            return listOf(level, if (only.isEmpty()) "方向不限" else "只推" + only.joinToString("、"), if (allowCode) "" else "不要需要懂代码的").filter { it.isNotEmpty() }.joinToString("，")
        }
    }

    /** 排期按日期、再按板块分组；还排不到日子的放最后。lack 是这天还差几篇。 */
    data class Batch(val day: String?, val groups: List<Group>, val lack: Int) {
        data class Group(val id: Int, val name: String, val items: List<SteerItem>)
        val items get() = groups.flatMap { it.items }
        val minutes get() = items.sumOf { it.minutes ?: 0.0 }.toInt()
    }
    val batches: List<Batch> get() {
        val q = queue.orEmpty()
        val order = topics.orEmpty().map { it.id }
        if (calendar == null) return if (q.isEmpty()) emptyList() else listOf(Batch(null, listOf(Batch.Group(0, "", q)), 0))
        return q.map { it.day.orEmpty() }.distinct().sortedBy { it.ifEmpty { "9" } }.map { day ->
            val xs = q.filter { it.day.orEmpty() == day }
            val kinds = xs.map { it.topicId ?: 0 }.distinct().sortedBy { k -> order.indexOf(k).let { if (it < 0) 99 else it } }
            Batch(day.filled, kinds.map { k -> Batch.Group(k, topic(k)?.name.orEmpty(), xs.filter { (it.topicId ?: 0) == k }) }, calendar.firstOrNull { it.day == day }?.left(xs) ?: 0)
        }
    }
    /** 同一板块里的顺序；挪动只在板块内进行，别的板块占的位置不变。 */
    fun mates(x: SteerItem) = queue.orEmpty().filter { it.topicId == x.topicId }.mapNotNull { it.id }
    fun moved(x: SteerItem, to: Int): List<Int> {
        val mine = mates(x).toMutableList()
        val from = mine.indexOf(x.id ?: 0)
        if (from < 0 || to !in mine.indices) return queue.orEmpty().mapNotNull { it.id }
        mine.add(to, mine.removeAt(from))
        val next = mine.iterator()
        return queue.orEmpty().mapNotNull { if (it.topicId == x.topicId) next.next() else it.id }
    }
    val nextDay get() = calendar?.firstOrNull { it.left() > 0 }
    /** 这个板块每天最多能评估几篇：各板块合计不能超过总次数。 */
    fun evalRoom(id: Int) = max(0, (evalCap ?: 0) - topics.orEmpty().sumOf { if (it.id == id) 0 else it.evaluation?.daily ?: 0 })
    fun topic(id: Int?) = topics?.firstOrNull { it.id == id }
    fun direction(x: SteerItem) = topic(x.topicId)?.options?.firstOrNull { it.id == x.directionId }?.name
}

object Level5 { val all = listOf(1, 2, 3, 4, 5); fun name(n: Int?) = DailyCard.LEVELS.getOrNull(n ?: 0).filled ?: "未分级" }

/** 排期、候选列表和阅读页共用；各处带的字段不同。 */
@Serializable data class SteerItem(
    val id: Int? = null, val articleId: Int? = null, val topicId: Int? = null, val directionId: Int? = null, val documentId: Int? = null, val level: Int? = null, val minutes: Double? = null,
    val title: String, val titleZh: String? = null, val source: String? = null, val summary: String? = null, val stage: String? = null, val auto: Boolean? = null, val pickedBy: String? = null,
    val day: String? = null, val fits: Boolean? = null, val removed: Boolean? = null, val reasons: List<String>? = null,
) { val name get() = titleZh.filled ?: title }

@Serializable data class SteerFound(val total: Int = 0, val items: List<SteerItem> = emptyList())

@Serializable data class SteerArticle(
    val title: String, val titleZh: String? = null, val author: String? = null, val url: String? = null, val source: String? = null, val summary: String? = null, val topicId: Int? = null, val directionId: Int? = null,
    val level: Int? = null, val minutes: Double? = null, val levelReason: String? = null, val needsCode: Boolean? = null, val prerequisites: List<String>? = null, val original: Boolean? = null,
    val sections: List<DailyArticle.Section> = emptyList(), val body: String? = null, val truncated: Boolean? = null, val gate: String? = null, val auto: Boolean? = null, val documentId: Int? = null, val issue: Issue? = null,
) {
    @Serializable data class Issue(val id: Int, val status: String, val pickedBy: String? = null)
    val name get() = titleZh.filled ?: title
    val item get() = SteerItem(topicId = topicId, directionId = directionId, documentId = documentId, level = level, minutes = minutes, title = title, titleZh = titleZh, source = source, auto = auto)

    /** 现在推到哪一步，读完据此决定。at 为排期里的位置（从 0 起）。 */
    fun state(at: Int?, autoOn: Boolean): String = when {
        issue?.status == "published" -> "已经推送过"
        issue?.status == "planned" -> (at?.let { "已排在第 ${it + 1} 篇" } ?: "已排入") + (issue.pickedBy?.let { "，$it 指定" } ?: "，系统自动选")
        sections.isEmpty() -> if (original == true) "中文文章，不用翻译。排入后复核通过就会推送" else "还没有翻译。排入后先翻译，${if (autoOn) "复核通过或达到自动通过门槛" else "你复核通过"}才会推送"
        gate == "ready" -> if (auto == true) "已自动通过，还没有人看过，排入后可直接推送" else "已通过复核，排入后可直接推送"
        else -> if (original == true) "直接用原文，复核通过才会推送" else "已译好，复核通过才会推送"
    }
}

// MARK: 推送过的文章

@Serializable data class PushedPage(val total: Int = 0, val items: List<Pushed> = emptyList()) {
    @Serializable data class Pushed(
        val id: Int, val day: String, val topicId: Int? = null, val articleId: Int = 0, val documentId: Int? = null, val title: String, val source: String? = null, val original: Boolean? = null, val reviewed: Boolean? = null,
        val withdrawn: Boolean = false, val canRestore: Boolean = false, val withdrawnBy: String? = null, val reason: String? = null, val revision: Revision? = null,
    ) {
        @Serializable data class Revision(val documentId: Int)
        /** 要改就改最新的一版。 */
        val editing get() = revision?.documentId ?: documentId
        val isUnseen get() = reviewed != true && original != true
    }
}

// MARK: AI 出题

enum class Tone { Plain, Hot, Good, Bad }

@Serializable data class QuizMaker(
    val supported: Boolean = false, val enabled: Boolean? = null, val paused: String? = null, val daily: Int? = null, val used: Int? = null, val total: Int? = null, val items: List<Batch>? = null,
    /** 排着队还没发给 AI 的篇数；旧版 QA Learn 没有，也就不能在 App 里开关。 */
    val waiting: Int? = null,
) {
    fun power(on: Boolean): Power {
        val n = waiting ?: 0
        return if (on) Power("打开 AI 出题？", "每次出题会把选中文章的正文发给 DeepSeek 并计费，每天最多 ${daily ?: 0} 次。" + if (n > 0) "之前排着队的 $n 篇会马上开始出题。" else "打开本身不会出题。")
        else Power("关闭 AI 出题？", "不能再出新题。" + (if (n > 0) "排着队的 $n 篇先停下，重新打开后继续。" else "") + "已经出好的题不受影响。")
    }
    /** 现在不能出题的原因。 */
    val trouble get() = if (!supported) "QA Learn 还没有升级到支持 AI 出题的版本" else if (enabled != true) "AI 出题还没有开启" else paused?.let { "已暂停：$it" }
    val room get() = max(0, (daily ?: 0) - (used ?: 0))
    fun cost(n: Int) = if (n == 0) "先选文章" else "调用 AI $n 次，" + if (n > room) "今天只剩 $room 次，其余的明天继续" else "今天还能用 $room 次"

    @Serializable data class Batch(
        val id: String, val title: String, val createdBy: String? = null, val articles: Int = 0, val waiting: Int = 0, val failed: Int = 0, val questions: Int = 0, val members: Int? = null, val finished: Int? = null,
        val usedAt: String? = null, val quiz: Used? = null, val parts: List<Part>? = null,
    ) {
        @Serializable data class Used(val id: Int, val title: String = "", val status: String = "", val creatorId: Int? = null)
        val state: Pair<String, Tone> get() = when {
            quiz != null -> when (quiz.status) { "draft" -> "已导入，未开始" to Tone.Hot; "open" -> "答题中" to Tone.Good; else -> "已结束" to Tone.Plain }
            waiting > 0 -> "出题中" to Tone.Plain
            questions > 0 -> "等你挑选" to Tone.Hot
            else -> "没有出成" to Tone.Bad
        }
        val progress get() = listOf("$articles 篇文章", "$questions 道题", if (waiting > 0) "还有 $waiting 篇在出题" else "", if (failed > 0) "$failed 篇没有出成" else "").filter { it.isNotEmpty() }.joinToString("，")
        /** 学完再发布题目：告诉管理员还差几个人。 */
        val readers: String? get() { val m = members ?: return null; if (m <= 0) return null; val n = finished ?: 0; return if (n >= m) "$m 人都读完了" else "$m 人里 $n 人读完，建议都读完再开始答题" }
        val all get() = parts.orEmpty().flatMap { it.questions }
    }

    @Serializable data class Part(val callId: String, val title: String, val status: String, val error: String? = null, val rejected: List<String>? = null, val withdrawn: Boolean? = null, val questions: List<Question> = emptyList()) {
        val isBad get() = status == "failed" || status == "unknown"
        val said get() = when (status) {
            "waiting" -> "排队中"
            "sent" -> "正在出题，一般一分钟内完成"
            "unknown" -> "发出后没有收到结果，可能已经计费"
            "failed" -> mapOf("NO_VALID_QUESTION" to "出的题都不合格，没有采用", "WITHDRAWN" to "文章已经撤下", "HTTP_402" to "DeepSeek 余额不足", "HTTP_401" to "DeepSeek 密钥无效", "HTTP_429" to "DeepSeek 暂时限流")[error] ?: "没有出成"
            else -> "${questions.size} 道" + if (rejected.isNullOrEmpty()) "" else "，另有 ${rejected.size} 道不合格已去掉"
        }
    }
    @Serializable data class Question(val id: Int, val kind: String, val prompt: String, val options: List<String> = emptyList(), val answers: List<String> = emptyList(), val explanation: String? = null, val evidence: String? = null)

    companion object {
        val kinds = listOf("single_choice" to "单选题", "multiple_choice" to "多选题", "fill_blank" to "填空题")
        fun kind(k: String) = kinds.firstOrNull { it.first == k }?.second.orEmpty()
        fun title(day: String) = PushDay.parts(day)?.let { "${it.month}月${it.day}日测验" } ?: "测验"
    }
}

/** 导入前的挑选和改动，只存在本机：不用的题、改过的题、自己加的题。规则与网页端一致。 */
@Serializable data class QuizPicks(val off: Set<String> = emptySet(), val edits: Map<String, QuestionForm> = emptyMap(), val added: List<QuestionForm> = emptyList()) {
    data class Row(val id: String, val form: QuestionForm, val source: QuizMaker.Question?, val edited: Boolean)

    fun rows(all: List<QuizMaker.Question>) = all.map { q -> val k = "${q.id}"; Row(k, edits[k] ?: QuestionForm.of(q), q, k in edits) } + added.map { Row(it.id, it, null, false) }
    fun used(all: List<QuizMaker.Question>) = rows(all).filter { it.id !in off }
    fun flip(id: String) = copy(off = if (id in off) off - id else off + id)
    /** 存下编辑结果；改回和原题一样就算没改过。 */
    fun put(f: QuestionForm, source: QuizMaker.Question?): QuizPicks = when {
        source != null -> copy(edits = if (f.own() == QuestionForm.of(source).own()) edits - "${source.id}" else edits + ("${source.id}" to f))
        added.any { it.id == f.id } -> copy(added = added.map { if (it.id == f.id) f else it })
        else -> copy(added = added + f)
    }
    fun remove(id: String) = copy(added = added.filter { it.id != id }, off = off - id)
    /** 没改的只提交题号，改过的和自己加的提交全文。 */
    fun items(all: List<QuizMaker.Question>): List<JsonElement> = used(all).map { r -> if (r.source != null && !r.edited) JsonPrimitive(r.source.id) else r.form.own(r.source?.id) }
}

@Serializable data class QuizSources(val members: Int = 0, val total: Int = 0, val items: List<Item> = emptyList()) {
    @Serializable data class Item(val id: Int, val day: String, val topicId: Int? = null, val title: String, val questions: Int? = null, val readCount: Int? = null)
}

/** 出一份题的要求。编号随表单生成：没收到回音再提交一次，也不会重复出题。 */
data class QuizOrder(val setId: String = UUID.randomUUID().toString(), val title: String = "", val issues: List<Int> = emptyList(), val perArticle: Int = 3, val kinds: List<String> = listOf("single_choice", "multiple_choice")) {
    val body get() = Wire.body("set_id" to setId, "title" to title, "issues" to issues, "per_article" to perArticle, "kinds" to kinds)
}

// MARK: 疑似重复

@Serializable data class SimilarPage(val total: Int = 0, val items: List<SimilarPair> = emptyList(), val bands: List<Band>? = null) {
    @Serializable data class Band(val from: Int, val count: Int = 0)
    fun count(n: Int) = bands?.firstOrNull { it.from == n }?.count
}

/** 内容可能重复的两篇。标题和简介来自外部文章，只当文字显示。 */
@Serializable data class SimilarPair(val similarity: Double, val decision: String? = null, val keep: Int? = null, val decidedBy: String? = null, val version: String = "", val a: Side, val b: Side) {
    @Serializable data class Side(
        val articleId: Int, val title: String, val titleZh: String? = null, val summary: String? = null, val excerpt: String? = null, val source: String? = null, val url: String? = null, val publishedAt: String? = null,
        val topicId: Int? = null, val level: Int? = null, val minutes: Double? = null, val issue: String? = null, val removed: Boolean? = null,
    ) { val name get() = titleZh.filled ?: title }

    val id get() = "${a.articleId}-${b.articleId}"
    val isDuplicate get() = decision == "duplicate"
    fun other(x: Side) = if (x.articleId == a.articleId) b else a
    private fun chosen(x: Side) = isDuplicate && keep == x.articleId
    fun isGone(x: Side) = isDuplicate && !chosen(x) || x.removed == true
    fun isKept(x: Side) = chosen(x) && !isGone(x)
    /** 有一篇在别的组里已去掉，这一组不能换着留（两篇都留仍可以）。 */
    val isHeld get() = listOf(a, b).any { it.removed == true && !(isDuplicate && keep != it.articleId) }
    /** 要不要给“只留这篇”按钮。 */
    fun asks(x: Side) = !isHeld && !chosen(x)
    /** 另一篇已经推送过就不能去掉，只能留它或两篇都留。 */
    fun canKeep(x: Side) = asks(x) && other(x).issue != "published"
    fun verdict(keep: Side?) = Wire.body("a" to a.articleId, "b" to b.articleId, "decision" to if (keep == null) "different" else "duplicate", "keep" to keep?.articleId, "version" to version)
    fun said(keep: Side?) = keep?.let { "只留《${it.name}》，另一篇不会再推" } ?: "两篇都留，以后不再提示"
}

@Serializable data class Plan(
    val configured: Boolean = false, val enabled: Boolean? = null, val perDay: Int? = null, val missing: Int? = null, val nextDay: String? = null, val items: List<Item>? = null, val sources: List<Source>? = null, val evaluation: Evaluation? = null,
) {
    @Serializable data class Item(val id: Int, val title: String, val topic: String = "", val source: String = "", val stage: String = "")
    @Serializable data class Source(val name: String, val error: String? = null, val total: Int? = null, val remaining: Int? = null, val gapAt: String? = null, val syncedAt: String? = null)
    /** paused 有时是原因文字，有时是真假。 */
    @Serializable data class Evaluation(val used: Int? = null, val dailyCalls: Int? = null, val enabled: Boolean? = null, val paused: JsonElement? = null) {
        val isPaused get() = (paused as? JsonPrimitive)?.let { it.booleanOrNull ?: !it.contentOrNull.isNullOrEmpty() } ?: false
    }
}

object Stage {
    private val names = mapOf("ready" to "可发布", "review" to "待复核", "checking" to "自动检查中", "translating" to "翻译中", "queued" to "待翻译", "new" to "未翻译", "blocked" to "检查未通过", "original" to "中文原文")
    fun label(s: String?) = names[s] ?: s.orEmpty()
}

// MARK: 批阅

@Serializable data class Sheet(val id: Int, val username: String = "", val status: String = "", val submittedAt: String? = null, val totalScore: Double? = null, val isPreview: Boolean? = null, val answers: List<QuizResult.Item> = emptyList()) {
    val isGraded get() = status == "graded"
    val name get() = if (isPreview == true) "我的预览" else username
}

@Serializable data class GradeForm(val items: Map<Int, Item> = emptyMap()) {
    @Serializable data class Item(val score: String = "", val comment: String = "")
}

// MARK: 历史主题与考核

@Serializable data class OldTopic(
    val id: Int, val title: String, val description: String? = null, val createdByName: String? = null, val createdAt: String? = null, val materialCount: Int? = null, val latestAssessment: Brief? = null,
    val materials: List<Material>? = null, val assessments: List<Assessment>? = null,
) {
    @Serializable data class Brief(val id: Int, val status: String)
    @Serializable data class Material(val id: Int, val originalName: String, val fileSize: Long = 0, val previewKind: String? = null)
    @Serializable data class Assessment(val id: Int, val roundNo: Int = 1, val status: String, val authorName: String? = null, val authorId: Int? = null, val totalScore: Double? = null, val questionCount: Int? = null)
    companion object { fun label(s: String) = mapOf("drafting" to "出题中", "answering" to "答题中", "grading" to "批改中", "published" to "已公示")[s] ?: s }
}
@Serializable data class OldPaper(val topicId: Int? = null, val roundNo: Int? = null, val status: String, val alreadySubmitted: Boolean? = null, val questions: List<OldQuestion> = emptyList())
@Serializable data class OldQueue(val items: List<Item> = emptyList(), val pendingCount: Int = 0, val totalShort: Int = 0) {
    @Serializable data class Item(
        val answerId: Int, val userName: String = "", val questionPrompt: String = "", val maxScore: Double = 0.0, val referenceAnswer: Answer? = null, val response: Answer? = null, val currentScore: Double? = null,
        val graded: Boolean = false, val comment: String? = null,
    )
}
@Serializable data class OldResults(val questions: List<OldQuestion> = emptyList(), val people: List<Person> = emptyList(), val absent: List<Absent>? = null) {
    @Serializable data class Person(val userId: Int? = null, val userName: String = "", val totalScore: Double? = null, val objectiveScore: Double? = null, val subjectiveScore: Double? = null, val answers: List<Row> = emptyList())
    @Serializable data class Row(val questionId: Int, val response: Answer? = null, val score: Double? = null, val graderComment: String? = null)
    @Serializable data class Absent(val userName: String = "")
}

// MARK: 分享码

@Serializable data class ShareCode(val code: String, val filename: String = "", val size: Long? = null, val expiresAt: String? = null, val qrText: String? = null)
