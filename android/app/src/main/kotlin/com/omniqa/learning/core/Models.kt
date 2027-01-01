package com.omniqa.learning.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import kotlin.math.abs
import kotlin.math.max

// 字段名与平台接口一致（下划线转驼峰）。可能缺失的字段一律有默认值，避免一个字段变化导致整页打不开。

@Serializable data class User(val id: Int, val username: String, val displayName: String? = null, val role: String = "") {
    val isAdmin get() = role == "admin"
    val name get() = displayName.filled ?: username
}

// MARK: 学习内容与答题

@Serializable data class LearnContent(
    val id: Int, val kind: String, val title: String, val description: String? = null, val body: String? = null, val resourceUrl: String? = null,
    val published: Boolean = false, val creatorId: Int? = null, val creatorName: String = "", val createdAt: String? = null, val files: List<Attachment> = emptyList(),
) {
    val isCourse get() = kind == "course"
}

@Serializable data class Attachment(val id: Int, val originalName: String, val fileSize: Long = 0, val previewKind: String = "none")

@Serializable data class Quiz(
    val id: Int, val title: String, val description: String? = null, val contentId: Int? = null, val status: String, val creatorName: String = "", val isCreator: Boolean = false,
    val questionCount: Int = 0, val totalPoints: Double = 0.0, val resultsReleased: Boolean = false, val mySubmission: Submission? = null, val questions: List<Question>? = null,
    /** 出题人试答过、还没清掉的预览答卷。 */
    val previewSubmissionId: Int? = null,
) {
    @Serializable data class Submission(val submittedAt: String? = null, val totalScore: Double? = null)
    val isTodo get() = status == "open" && !isCreator && mySubmission == null
}

@Serializable data class Question(
    val id: Int, val questionType: String, val prompt: String, val score: Double = 0.0, val options: List<String> = emptyList(),
    val fillGradingMode: String? = null, val matchCount: Int? = null,
    /** 只有出题人能看到。 */
    val correctAnswers: List<String>? = null,
) {
    val kind get() = QuestionKind.of(questionType)
}

enum class QuestionKind(val key: String, val label: String) {
    Single("single_choice", "单选题"), Multiple("multiple_choice", "多选题"), Fill("fill_blank", "填空题"), Short("short_answer", "简答题"),
    /** 只有历史考核用。 */
    Judge("judge", "判断题");

    val isChoice get() = this == Single || this == Multiple

    companion object { fun of(key: String) = entries.firstOrNull { it.key == key } ?: Short }
}

/** 答案可能是一段文字、一组选项或空。 */
@Serializable(Answer.Codec::class)
sealed interface Answer {
    data object None : Answer
    data class Text(val value: String) : Answer
    data class Picks(val values: List<String>) : Answer

    val isAnswered get() = when (this) { None -> false; is Text -> value.isNotBlank(); is Picks -> values.isNotEmpty() }
    val picks: List<String> get() = when (this) { None -> emptyList(); is Text -> listOf(value); is Picks -> values }
    val display get() = if (isAnswered) picks.joinToString("；") else "未作答"
    val json: JsonElement get() = when (this) { None -> JsonNull; is Text -> JsonPrimitive(value); is Picks -> JsonArray(values.map(::JsonPrimitive)) }

    object Codec : KSerializer<Answer> {
        override val descriptor = JsonElement.serializer().descriptor
        override fun serialize(encoder: Encoder, value: Answer) = (encoder as JsonEncoder).encodeJsonElement(value.json)
        override fun deserialize(decoder: Decoder): Answer = when (val x = (decoder as JsonDecoder).decodeJsonElement()) {
            is JsonNull -> None
            is JsonPrimitive -> Text(x.content)
            is JsonArray -> Picks(x.mapNotNull { (it as? JsonPrimitive)?.content })
            else -> None
        }
    }
}
val Answer?.orNone get() = this ?: Answer.None

@Serializable data class QuizResult(
    val released: Boolean = false, val submittedAt: String? = null, val score: Double? = null, val totalPoints: Double? = null, val showAnswers: Boolean? = null, val answers: List<Item> = emptyList(),
) {
    @Serializable data class Item(
        val questionId: Int, val position: Int? = null, val questionType: String, val prompt: String, val options: List<String>? = null, val maxScore: Double = 0.0, val answer: Answer? = null,
        val isCorrect: Boolean? = null, val awardedScore: Double? = null, val correctAnswers: List<String>? = null, val reviewerComment: String? = null,
    )
}

@Serializable data class QuizStats(val expectedCount: Int = 0, val submittedCount: Int = 0, val gradedCount: Int? = null, val questions: List<Item> = emptyList()) {
    @Serializable data class Item(
        val id: Int, val position: Int? = null, val questionType: String, val prompt: String, val options: List<String>? = null, val correctAnswers: List<String>? = null,
        val answeredCount: Int = 0, val correctRate: Double? = null, val answers: List<Row> = emptyList(),
    )
    @Serializable data class Row(val username: String, val answer: Answer? = null, val isCorrect: Boolean? = null)
}

// MARK: 每日文章

@Serializable data class DailyList(
    val configured: Boolean = false, val stale: Boolean? = null, val today: String? = null, val state: String = "off", val publishAt: String? = null, val topics: List<Topic>? = null,
    val items: List<DailyCard> = emptyList(), val more: Boolean? = null, val restName: String? = null, val nextDay: String? = null, val todayTopics: List<Topic>? = null,
) {
    @Serializable data class Topic(val id: Int, val name: String, val count: Int = 0, val coming: Int? = null)

    val todayItems get() = items.filter { it.day == today }

    /** 今天的一个板块：已推的文章和稍后还会推几篇。 */
    data class Shelf(val id: Int, val name: String, val coming: Int, val items: List<DailyCard>) { val isRead get() = items.all { it.read } }

    /** 今天各板块几篇，没读的排前面。旧版服务端没给安排时按文章本身统计。 */
    val shelves: List<Shelf> get() {
        if (!configured) return emptyList()
        val out = LinkedHashMap<Int, Shelf>()
        todayTopics.orEmpty().forEach { out[it.id] = Shelf(it.id, it.name, it.coming ?: 0, emptyList()) }
        todayItems.forEach { x -> val k = x.topicId ?: 0; val s = out[k] ?: Shelf(k, x.topic, 0, emptyList()); out[k] = s.copy(items = s.items + x) }
        return out.values.filter { it.items.isNotEmpty() || it.coming > 0 }.map { s -> s.copy(items = s.items.sortedBy { it.read }) }.sortedBy { it.isRead }
    }

    /** 今天没有文章时的说明。 */
    val quiet: String? get() {
        if (!configured || todayItems.isNotEmpty()) return null
        val next = nextDay?.let { "，下次 ${PushDay.name(it)} 推送" }.orEmpty()
        return when (state) {
            "waiting" -> "今天的文章 ${publishAt.orEmpty()} 发布"
            "rest_day" -> (restName?.let { "${it}假期" } ?: "今天休息") + next.ifEmpty { "，可以看看往期文章" }
            else -> if (next.isEmpty()) null else "今天没有新文章$next"
        }
    }
}

@Serializable data class DailyCard(
    val id: Int, val day: String = "", val topicId: Int? = null, val topic: String = "", val title: String, val source: String = "", val minutes: Int? = null, val difficulty: Int? = null,
    val reason: String? = null, val read: Boolean = false,
) {
    /** 时长和难度里加了不换行的标记，免得“初级”拆成两行。 */
    val meta get() = listOf(source, "约\u00a0${max(1, minutes ?: 1)}\u00a0分\u2060钟", LEVELS.getOrNull(difficulty ?: 0).orEmpty().toList().joinToString("\u2060")).filter { it.isNotEmpty() }.joinToString("\u00a0· ")

    companion object { val LEVELS = listOf("", "入门", "初级", "中级", "高级", "专家") }
}

@Serializable data class DailyArticle(
    val id: Int, val topicId: Int? = null, val topic: String = "", val title: String, val sourceTitle: String? = null, val author: String? = null, val url: String? = null, val source: String = "",
    val license: String? = null, val licenseUrl: String? = null, val reason: String? = null, val minutes: Int? = null, val difficulty: Int? = null, val sections: List<Section> = emptyList(),
    val termNotes: List<TermNote> = emptyList(), val original: Boolean? = null, val reposted: Boolean? = null, val reviewed: Boolean? = null,
    /** 书籍连载：这是第几节、共几节。 */
    val book: BookPart? = null, val read: Boolean = false,
) {
    @Serializable data class BookPart(val no: Int, val total: Int, val theme: String? = null, val chapter: String? = null, val prev: Near? = null, val next: Near? = null)
    @Serializable data class Near(val id: Int, val title: String)
    @Serializable data class Section(val zh: String, val en: String = "") { val isSame get() = zh.trim() == en.trim() }

    /** 中文书的一节：简介取自正文开头，不是 AI 写的。 */
    val isBookText get() = book != null && original == true
    /** 团队自己写的课程，没有外部原文。 */
    val isLesson get() = original == true && reposted != true
    val card get() = DailyCard(id, "", topicId, topic, title, source, minutes, difficulty, reason, read)

    /** 署名说明：转载、机器翻译、是否经过人工复核要如实区分。 */
    val statement get() = when {
        isLesson -> "团队整理的课程，参考资料和许可见文中说明。"
        reposted == true -> if (book != null) "本文为书中原文，未作改动。" else "本文为中文原文，未作改动。"
        reviewed == false -> "本文为机器翻译，已通过自动检查，还没有人工复核，有疑问请对照原文。"
        else -> "本文为机器翻译并经人工复核，有改动。"
    }
    /** 课程第一段如果只是标题，页面顶部已经有了，不重复显示。 */
    val shownSections get() = if (original == true && sections.firstOrNull()?.zh?.trim() == "# $title") sections.drop(1) else sections
}

@Serializable data class TermNote(val en: String = "", val zh: String = "", val note: String = "", val origin: String? = null)

// MARK: 运行异常

@Serializable data class Health(val alerts: List<Alert> = emptyList()) {
    @Serializable data class Alert(val level: String? = null, val code: String? = null, val title: String, val detail: String? = null, val since: String? = null) {
        val isError get() = level == "error"
        val key get() = code ?: title
    }
}

// MARK: 内容复核

@Serializable data class ReviewList(val configured: Boolean = false, val pendingCount: Int = 0, val autoCount: Int? = null, val items: List<ReviewCard> = emptyList())

@Serializable data class ReviewFlag(val code: String = "", val section: Int? = null, val label: String = "", val hint: String = "")

@Serializable data class ReviewDecision(val decision: String, val reason: String = "", val reviewer: String = "", val reviewedAt: String? = null) { val allowed get() = decision == "allow" }

@Serializable data class ReviewCard(
    val documentId: Int, val title: String, val sourceTitle: String = "", val translationVersion: String = "", val gateStatus: String, val flags: List<ReviewFlag> = emptyList(),
    val review: ReviewDecision? = null, val sourceUrl: String? = null, val original: Boolean? = null, val autoPass: AutoPass? = null,
) {
    val kind get() = ReviewKind.of(sourceUrl, original)
    val status get() = if (gateStatus == "ready" && autoPass != null) "auto" else gateStatus
    val flagCount get() = flags.count { it.section != null }
}

@Serializable data class ReviewItem(
    val documentId: Int, val auditId: String? = null, val title: String, val sourceTitle: String = "", val sourceAuthor: String? = null, val sourceUrl: String? = null, val translationVersion: String = "",
    val gateStatus: String, val flags: List<ReviewFlag> = emptyList(), val errors: List<ReviewFlag> = emptyList(), val review: ReviewDecision? = null, val revisedBy: String? = null, val supersededBy: Int? = null,
    val termNotes: List<TermNote> = emptyList(), val sections: List<Section> = emptyList(), val original: Boolean? = null, val autoPass: AutoPass? = null, val siblings: List<Sibling>? = null,
) {
    @Serializable data class Sibling(val documentId: Int, val translationVersion: String = "", val gateStatus: String = "")
    @Serializable data class Section(val no: Int, val source: String, val target: String, val flags: List<ReviewFlag> = emptyList()) {
        val isSame get() = source.trim() == target.trim()
        val isCode get() = source.trim().let { it.startsWith("```") || it.startsWith("~~~") }
    }

    val kind get() = ReviewKind.of(sourceUrl, original)
    /** 自动通过、还没有人看过：可以确认、修改或撤下。 */
    val isPassed get() = gateStatus == "ready" && autoPass != null
    /** 原文已更新、自动通过的旧译文还在读者那里：只能撤下。 */
    val isStale get() = gateStatus == "stale_source" && autoPass != null
    val isPending get() = auditId != null && (gateStatus == "review" || isPassed)
    val canReject get() = isPending || (isStale && auditId != null)
    /** 通过之后又改过的新版本：还要改就改新版。 */
    val isRevised get() = siblings.orEmpty().any { it.documentId > documentId && it.gateStatus in listOf("audit_required", "review", "blocked", "ready") }
    val isEditable get() = auditId != null && gateStatus in listOf("review", "blocked", "ready") && !(gateStatus == "ready" && isRevised) && kind != ReviewKind.Original
    val status get() = if (isPassed) "auto" else gateStatus
}

/** 自动通过时的依据。 */
@Serializable data class AutoPass(val passedAt: String? = null, val score: Double? = null, val minScore: Double? = null, val marks: Int? = null)

/** 复核的内容：外文译文、团队自编课程（没有外文原文）、中文原文（没有译文，不能改）。 */
enum class ReviewKind {
    Translation, Lesson, Original;

    val thing get() = if (this == Translation) "这份译文" else "这篇文章"

    companion object { fun of(url: String?, original: Boolean?) = if (url?.startsWith("internal:lessons/") == true) Lesson else if (original == true) Original else Translation }
}

object Gate {
    private val names = mapOf("review" to "待复核", "auto" to "自动通过", "ready" to "已通过", "rejected" to "已退回", "blocked" to "检查未通过", "stale_source" to "原文已更新", "audit_required" to "正在自动检查", "superseded" to "已被修改版取代")
    fun label(s: String) = names[s] ?: s
}

// MARK: 首页推荐与封面

/** 一篇内容用哪幅画面、哪套配色、哪种版式，规则与网页端的 look()、iOS 的 ArtLook 相同：编号相邻的都不一样，同一幅画面隔 14 篇才再出现。 */
data class ArtLook(val scene: Int, val ink: Int, val layout: Int) {
    companion object {
        const val SCENES = 14
        fun of(topic: Int?, id: Int): ArtLook { val n = abs(id); val t = topic?.takeIf { it in 1..6 } ?: 0; return ArtLook((n * 5 + 3) % SCENES, t * 3 + (n + n / 3) % 3, n % 3) }
    }
}

/** 首页推荐卡片的内容，来自文章或课程。 */
data class Feature(val route: Route, val topic: Int, val artId: Int, val tag: String, val kind: String, val title: String, val intro: String?, val meta: String, val read: Boolean = false) {
    constructor(x: DailyCard, tag: String) : this(Route.Daily(x.id), x.topicId ?: 0, x.id, tag, x.topic, x.title, x.reason, x.meta, x.read)
    constructor(c: LearnContent, tag: String) : this(
        Route.Content(c.id), 0, c.id, tag, if (c.isCourse) "课程" else "资料", c.title, c.description,
        listOf(c.creatorName, if (c.files.isEmpty()) "" else "${c.files.size} 个附件").filter { it.isNotEmpty() }.joinToString("\u00a0· "),
    )

    companion object {
        /** 今天的文章优先（没读的在前）；没有时推荐往期没读过的，再没有就推荐课程或资料，每天换一篇。 */
        fun pick(daily: DailyList, contents: List<LearnContent>, now: Instant = Instant.now()): List<Feature> {
            val day = ((now.epochSecond + 8 * 3600) / 86400).toInt()
            val old = if (daily.configured) daily.items.filter { !it.read } else emptyList()
            val shown = contents.filter { it.published }
            if (daily.configured && daily.todayItems.isNotEmpty()) return daily.shelves.flatMap { it.items }.map { Feature(it, "今日文章") }
            if (old.isNotEmpty()) return listOf(Feature(old[day % old.size], "往期推荐"))
            return if (shown.isEmpty()) emptyList() else listOf(Feature(shown[day % shown.size], "最新内容"))
        }
    }
}

// MARK: 小工具

val String?.filled: String? get() = this?.takeIf { it.isNotBlank() }

/** 外部数据里的网址只接受 http(s)。 */
val String?.webUrl: String? get() {
    val s = this?.trim() ?: return null
    if (!Regex("^https?://[^\\s/?#]+\\S*$", RegexOption.IGNORE_CASE).matches(s)) return null
    return s
}

/** 分数：最多两位小数，去掉多余的零。 */
val Double.points: String get() = java.math.BigDecimal(this).setScale(2, java.math.RoundingMode.HALF_EVEN).stripTrailingZeros().toPlainString()

val Long.fileSize: String get() = when {
    this < 1000 -> "$this 字节"
    this < 1_000_000 -> "${(this / 1000.0).let { if (it < 10) (it * 10).toLong() / 10.0 else it }.points.substringBefore('.').ifEmpty { "1" }} KB"
    this < 1_000_000_000 -> "${((this / 100_000) / 10.0).points} MB"
    else -> "${((this / 10_000_000) / 100.0).points} GB"
}

object When {
    private val zoned = Regex("(Z|[+-]\\d\\d:?\\d\\d)$")

    /** 服务端时间为 UTC，部分字段不带时区标记。 */
    fun date(raw: String?): Instant? {
        val s = raw.filled?.trim()?.replace(' ', 'T') ?: return null
        return runCatching { if (zoned.containsMatchIn(s)) OffsetDateTime.parse(s.replace(Regex("([+-]\\d\\d)(\\d\\d)$"), "$1:$2")).toInstant() else LocalDateTime.parse(s).toInstant(ZoneOffset.UTC) }.getOrNull()
    }

    fun text(raw: String?, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): String {
        val d = date(raw)?.atZone(zone) ?: return ""
        val today = now.atZone(zone).toLocalDate()
        val time = "%02d:%02d".format(d.hour, d.minute)
        return when (d.toLocalDate()) {
            today -> "今天 $time"
            today.minusDays(1) -> "昨天 $time"
            else -> (if (d.year == today.year) "" else "${d.year}年") + "${d.monthValue}月${d.dayOfMonth}日"
        }
    }

    /** 每日文章的日期是北京时间的日历日，只比较日期，不换算时区。 */
    fun day(day: String, today: String?): String {
        val d = runCatching { LocalDate.parse(day) }.getOrNull() ?: return day
        val t = today?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        if (t != null) when (ChronoUnit.DAYS.between(d, t)) { 0L -> return "今天"; 1L -> return "昨天" }
        return (if (t?.year == d.year) "" else "${d.year}年") + "${d.monthValue}月${d.dayOfMonth}日"
    }
}
