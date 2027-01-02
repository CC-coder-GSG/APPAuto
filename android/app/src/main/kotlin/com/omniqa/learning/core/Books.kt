package com.omniqa.learning.core

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import java.io.File
import kotlin.math.roundToInt

// 书籍：上传有授权的电子书，拆成小节，挑好后导入，按顺序推送。规则和文字与网页端的 book-plan.js、iOS 一致。

/** 一本书连载到哪。left、now、nextDay、ends 只有新版 QA Learn 才给；有推送日时才有日期。 */
interface Serial {
    val state: BookState?
    val left: Int?
    val now: Boolean?
    val nextDay: String?
    val ends: String?
    /** 状态名，以及要不要用醒目的颜色。 */
    val mark: Pair<String, Boolean>? get() { val s = state ?: return null; return if (s == BookState.stopped) s.label to false else if (left == 0) "已推完" to false else if (s == BookState.paused) s.label to false else if (now == true) "正在推" to true else if (now == false) "排在后面" to false else s.label to true }
    /** 能不能改推这一本。 */
    val canPush get() = now == false && (left ?: 0) > 0 && state != BookState.stopped
    /** 正在推的那本：下一节哪天推、预计哪天推完。 */
    val flowing: String? get() = if (now == true) nextDay?.let(Book::day)?.let { "${it}推下一节" + ends?.let(Book::day)?.let { e -> "，预计${e}推完" }.orEmpty() } else null
    /** 换书前说清楚后果；没有要说的返回空。 */
    fun swap(from: String?, translate: Boolean) = listOfNotNull(from?.let { "“$it”排好还没推的会退回，以后换回来时从那里接着推。" }, if (state == BookState.paused) "这本书会继续连载。" else null, if (translate) "每节要先翻译、复核，才会推送。" else null).joinToString("")
}

/** “学习安排”里的一本书。 */
@Serializable data class BookSeries(
    val key: String, val title: String, val author: String? = null, val theme: String = "", val translate: Boolean = false, override val state: BookState = BookState.active, val total: Int = 0, val published: Int = 0, val review: Int = 0,
    override val left: Int? = null, override val now: Boolean? = null, val next: String? = null, override val nextDay: String? = null, override val ends: String? = null,
) : Serial {
    val flow get() = listOfNotNull("推送了 $published / $total 节", if (review > 0) "$review 节待复核" else null, flowing).joinToString("，")
    val upNext get() = if ((left ?: 0) > 0) next.filled?.let { "下一节：$it" } else null
}

@Serializable data class BookShelf(val configured: Boolean = false, val supported: Boolean = false, val topics: List<Topic> = emptyList(), val items: List<Item> = emptyList()) {
    @Serializable data class Topic(val id: Int, val name: String, val weekly: Int? = null)

    /** 现在不能导入的原因。 */
    val trouble get() = if (!configured) "还没有配置 QA Learn，请联系系统管理员" else if (!supported) "QA Learn 还没有升级到支持书籍的版本，可以先上传和分节，升级后再导入" else null
    /** “书籍”板块还没有推送日时提醒。 */
    val noDay get() = topics.firstOrNull { it.id == 7 && (it.weekly ?: 0) == 0 }?.let { "“${it.name}”在“学习安排”里还没有推送日，导入后要先安排，才会开始推送" }

    @Serializable data class Item(
        val key: String, val title: String, val author: String? = null, val createdBy: String? = null, val createdAt: String? = null, val hasFile: Boolean = false,
        val parts: Int = 0, val chosen: Int = 0, val sent: Int = 0, val progress: Progress? = null,
    ) {
        @Serializable data class Progress(override val state: BookState = BookState.active, val total: Int = 0, val published: Int = 0, val review: Int? = null, val next: String? = null, val theme: String? = null,
            override val left: Int? = null, override val now: Boolean? = null, override val nextDay: String? = null, override val ends: String? = null) : Serial

        val said: String get() {
            val p = progress ?: return if (chosen > 0) "分成 $parts 节，选了 $chosen 节，还没有导入" else "分成 $parts 节，还没有选"
            val left = if (hasFile) chosen - sent else 0
            val next = if (p.state == BookState.active) p.next.filled else null
            return listOfNotNull("导入 ${p.total} 节，推送了 ${p.published} 节", p.flowing, if (left > 0) "还有 $left 节没导入" else null, if ((p.review ?: 0) > 0) "${p.review} 节待复核" else null, next?.let { "下一节：$it" }).joinToString("，")
        }
        val origin get() = listOfNotNull(progress?.theme.filled?.let { "主题“$it”" }, author.filled, "${createdBy.orEmpty()} ${createdAt?.let(Book::day).orEmpty()}上传", if (hasFile) null else "本机没有这本书的文件").joinToString("，")
    }
}

@Suppress("EnumEntryName")
@Serializable enum class BookState(val label: String) { active("连载中"), paused("已暂停"), stopped("已停用") }

@Serializable data class Book(
    val key: String, val version: Int = 0, val title: String, val author: String? = null, val publisher: String? = null, val language: String = "", val rights: String? = null, val theme: String? = null, val level: Int? = null,
    val ai: Boolean? = null, val translate: Boolean? = null, val images: Int? = null, val lostImages: Int? = null, override val state: BookState? = null, val notice: String? = null, val parts: List<Part> = emptyList(),
    override val left: Int? = null, override val now: Boolean? = null, override val nextDay: String? = null, override val ends: String? = null,
) : Serial {
    @Serializable data class Part(
        val start: Int, val end: Int, val title: String, val chapter: String = "", val on: Boolean = false, val sent: Boolean = false, val locked: Boolean = false, val minutes: Int = 0, val stage: String? = null, val day: String? = null,
    ) {
        val tag: Pair<String, Tone>? get() = when (stage) {
            "published" -> (day?.let(::day)?.let { "${it}推送" } ?: "已推送") to Tone.Good
            "ready" -> "已排好" to Tone.Good
            "review" -> "待复核" to Tone.Hot
            "preparing" -> "准备中" to Tone.Plain
            "waiting" -> "等待中" to Tone.Plain
            "rejected" -> "已退回" to Tone.Plain
            "removed" -> "已移出" to Tone.Plain
            "withdrawn" -> "已撤下" to Tone.Plain
            else -> if (locked) "已导入" to Tone.Plain else null
        }
    }

    val isChinese get() = language == "zh"
    val facts get() = listOfNotNull(author.filled, publisher.filled, if (isChinese) "中文" else if (translate == true) "外文，译成中文" else "外文，不翻译", "${parts.size} 节", if ((images ?: 0) > 0) "$images 张图" else null).joinToString("，")
    val hasRights get() = rights.filled != null
    /** 导入过的书不能删，只能停用。 */
    val used get() = parts.any { it.locked }
    val todo get() = parts.filter { it.on && !it.sent }

    // 分节

    data class Chapter(val id: Int, val name: String, val parts: List<Part>) { val free get() = parts.filter { !it.locked }; val allOn get() = free.all { it.on } }
    val chapters: List<Chapter> get() {
        val out = ArrayList<Chapter>()
        for (p in parts) { val c = out.lastOrNull(); if (c != null && c.name == p.chapter) out[out.lastIndex] = c.copy(parts = c.parts + p) else out += Chapter(p.start, p.chapter, listOf(p)) }
        return out
    }
    fun flip(c: Chapter): Book { val ids = c.free.map { it.start }.toSet(); val on = !c.allOn; return copy(parts = parts.map { if (it.start in ids) it.copy(on = on) else it }) }
    fun flip(start: Int) = copy(parts = parts.map { if (it.start == start) it.copy(on = !it.on) else it })

    data class Cut(val start: Int, val title: String, val on: Boolean) { val body get() = Wire.body("start" to start, "title" to title, "on" to on) }
    val plan get() = parts.map { Cut(it.start, it.title, it.on) }
    private fun index(start: Int) = parts.indexOfFirst { it.start == start }
    /** 能并进去的上一节。 */
    fun before(start: Int): Part? { val i = index(start); return if (i <= 0 || parts[i].locked || parts[i - 1].locked) null else parts[i - 1] }
    fun merged(start: Int): List<Cut> { val i = index(start); val p = plan; return if (i <= 0) p else p.take(i - 1) + p[i - 1].copy(on = p[i - 1].on || p[i].on) + p.drop(i + 1) }
    fun renamed(start: Int, title: String) = plan.map { if (it.start == start) it.copy(title = title) else it }
    /** 从 at 段分开。那一段是小标题就用它当名字。 */
    fun cut(start: Int, at: Int, blocks: List<Text>): List<Cut> {
        val i = index(start)
        val p = plan
        if (i < 0) return p
        val head = blocks.firstOrNull { it.i == at && it.level > 0 }?.md?.trimStart('#')?.filter { it != '*' && it != '`' }?.trim()?.take(200)
        return p.take(i + 1) + Cut(at, head.filled ?: "${p[i].title}（续）".takeLast(200), p[i].on) + p.drop(i + 1)
    }
    @Serializable data class Text(val i: Int, val md: String, val level: Int = 0)

    companion object {
        fun day(s: String): String? = s.take(10).split("-").mapNotNull { it.toIntOrNull() }.takeIf { it.size == 3 }?.let { "${it[1]}月${it[2]}日" }
        fun span(xs: List<Part>): String { val m = xs.sumOf { it.minutes }; return if (m >= 90) "${((m / 60.0 * 10).roundToInt() / 10.0).points} 小时" else "$m 分钟" }
    }
}

/** 正在填的书籍信息。只留在内存里：授权依据不存手机。 */
data class BookInfo(val title: String, val author: String, val rights: String, val theme: String, val level: Int, val ai: Boolean, val translate: Boolean) {
    constructor(b: Book) : this(b.title, b.author.orEmpty(), b.rights.orEmpty(), b.theme.filled ?: short(b.title), b.level ?: 2, b.ai == true, b.translate == true)

    val lack get() = when {
        title.isBlank() -> "请填写书名"
        theme.isBlank() -> "请给这本书起一个主题名"
        rights.isBlank() -> "请写明授权依据"
        title.trim().length > 190 -> "书名最多 190 字"
        theme.trim().length > 30 -> "主题名最多 30 字"
        author.trim().length > 200 -> "作者最多 200 字"
        rights.trim().length > 1000 -> "授权依据最多 1000 字"
        else -> null
    }
    fun body(version: Int) = Wire.body("version" to version, "title" to title, "author" to author, "rights" to rights, "theme" to theme, "level" to level, "ai" to ai, "translate" to translate)

    companion object {
        /** 主题名先用书名里冒号、括号前面的部分。 */
        fun short(t: String) = t.split(':', '：', '(', '（', '[', '【', '—').first().trim().take(30)
    }
}

/** 书籍各页共用的数据。勾选先在页面上生效，停手后一起保存；导入在离开页面后继续。 */
class BookDesk(private val model: AppModel, private val cache: File) {
    var shelf by mutableStateOf<BookShelf?>(null); private set
    var book by mutableStateOf<Book?>(null); private set
    var sending by mutableStateOf<Upload?>(null); private set
    /** 从微信、企业微信等应用交来、还没有上传的书。 */
    var incoming by mutableStateOf<File?>(null); private set
    var run by mutableStateOf<Run?>(null); private set
    var busy by mutableStateOf(false); private set
    data class Upload(val name: String, val done: Float = 0f)
    data class Run(val done: Int, val total: Int)

    private var dirty = false
    private var timer: Job? = null
    private var saving: Deferred<Boolean>? = null
    private val api get() = model.api

    suspend fun loadShelf() { shelf = api.get(PATH) }
    suspend fun open(key: String) {
        if (book?.key != key) flush()
        val (b, s) = coroutineScope { val s = async { api.get<BookShelf>(PATH) }; api.get<Book>("$PATH/$key") to s.await() } // 两个一起取
        shelf = s
        if (!dirty && (run == null || book?.key != key)) book = b
    }
    private suspend fun reload() {
        val key = book?.key ?: return
        dirty = false
        val b = attempt { api.get<Book>("$PATH/$key") } ?: return
        if (book?.key == key) book = b
    }

    /** 收下其他应用交来的文件：先存到自己的缓存目录，因为读取权限离开那个页面就没了。只保留最近一份。 */
    suspend fun receive(file: LocalFile): Boolean {
        if (!Rules.isBook(file.name)) { model.toast = "目前只支持 EPUB 格式的电子书"; return false }
        if (sending != null) { model.toast = "上一本还在上传，完成后再打开这一本"; return false }
        val dir = File(cache, "incoming")
        incoming = null
        val to = withContext(Dispatchers.IO) {
            runCatching {
                dir.listFiles()?.forEach { it.delete() }
                dir.mkdirs()
                val to = File(dir, Rules.fileName(file.name))
                file.open().use { from -> to.outputStream().use { out -> copyUpTo(from, out, Rules.LIMIT + 1) } }
                to
            }.getOrNull()
        }
        if (to == null) { model.toast = "没能读取这个文件，请重新打开一次"; return false }
        incoming = to
        return true
    }
    private fun copyUpTo(from: java.io.InputStream, to: java.io.OutputStream, limit: Long) {
        val b = ByteArray(64 * 1024)
        var n = 0L
        while (n < limit) { val k = from.read(b); if (k < 0) break; to.write(b, 0, k); n += k }
    }
    fun discard() { incoming?.delete(); incoming = null }

    /** 返回新书的编号。 */
    suspend fun upload(file: LocalFile): String? {
        if (sending != null) return null
        if (!Rules.isBook(file.name)) { model.toast = "目前只支持 EPUB 格式的电子书"; return null }
        if (file.size > Rules.LIMIT) { model.toast = "电子书不能超过 100 MB"; return null }
        sending = Upload(file.name)
        try {
            val b: Book = api.decode(api.upload(PATH, file) { p -> model.scope.launch { sending = sending?.copy(done = p) } })
            flush()
            book = b; dirty = false
            if (file.name == incoming?.name) discard()
            model.toast = "已分成 ${b.parts.size} 节，请核对"
            return b.key
        } catch (e: Exception) { model.handle(e); return null } finally { sending = null }
    }

    // 勾选

    fun change(edit: (Book) -> Book) {
        val b = book ?: return
        if (run != null) return
        book = edit(b); dirty = true
        timer?.cancel()
        timer = model.scope.launch { delay(700); model.scope.launch { flush() } } // 另起一个，免得下一次勾选把保存请求取消掉
    }
    /** 存好还没保存的勾选。没有存上时换回服务器上的内容，返回 false。 */
    suspend fun flush(): Boolean {
        timer?.cancel()
        while (true) { (saving ?: break).await() }
        val b = book
        if (!dirty || b == null) return true
        val job = model.scope.async {
            try {
                val r: Book = api.decode(api.write("PUT", "$PATH/${b.key}/parts", Wire.body("version" to b.version, "parts" to b.plan.map { it.body })))
                val now = book
                if (now?.key == b.key) { book = now.copy(version = r.version); if (now.plan == b.plan) dirty = false } else dirty = false
                true
            } catch (e: Exception) { dirty = false; model.handle(e); reload(); false }
        }
        saving = job
        val ok = try { job.await() } finally { saving = null }
        return if (ok && dirty) flush() else ok
    }

    // 修改

    private suspend fun write(said: String, job: suspend (Book) -> Unit): Boolean {
        if (busy || run != null) { model.toast = "上一步还没有完成，请稍等"; return false }
        busy = true
        try {
            if (!flush()) return false
            val b = book ?: return false
            return try { job(b); model.toast = said; true } catch (e: Exception) { model.handle(e); reload(); false }
        } finally { busy = false }
    }
    private suspend fun take(text: String) { book = api.decode(text); dirty = false }

    suspend fun save(info: BookInfo) = write("已保存") { b -> take(api.write("PUT", "$PATH/${b.key}", info.body(b.version))) }
    suspend fun setParts(said: String, plan: (Book) -> List<Book.Cut>) = write(said) { b -> take(api.write("PUT", "$PATH/${b.key}/parts", Wire.body("version" to b.version, "parts" to plan(b).map { it.body }))) }
    suspend fun set(state: BookState) {
        val said = when (state) { BookState.active -> "已继续"; BookState.paused -> "已暂停"; BookState.stopped -> "已停用" }
        if (write(said) { b -> api.write("PUT", "$PATH/${b.key}/state", Wire.body("state" to state.name)) }) reload()
    }
    /** 改推这一本。 */
    suspend fun push() { if (write("已改推“${book?.theme.orEmpty()}”，从还没推的那一节开始排") { b -> api.write("PUT", "/learning-steer/book", Wire.body("key" to b.key)) }) book?.key?.let { attempt { open(it) } } }
    /** 现在正在推的另一本。 */
    val pushing get() = shelf?.items?.firstOrNull { it.progress?.now == true && it.key != book?.key }?.progress?.theme
    suspend fun drop(): Boolean {
        timer?.cancel(); dirty = false
        if (!write("已删除") { b -> api.write("DELETE", "$PATH/${b.key}") }) return false
        book = null
        return true
    }
    suspend fun text(p: Book.Part, key: String): List<Book.Text> = api.get<Texts>("$PATH/$key/text", mapOf("start" to "${p.start}", "end" to "${p.end}")).blocks
    @Serializable private data class Texts(val blocks: List<Book.Text> = emptyList())
    @Serializable private data class Left(val left: Int = 0)

    /** 分批导入，直到选中的都登记完。中途断了，下次从没导入的接着来。 */
    suspend fun send(previewed: Boolean) {
        if (run != null || busy || !flush()) return
        val b = book ?: return
        val total = b.todo.size
        if (total == 0) return
        var left = total
        run = Run(0, total)
        try {
            while (left > 0) {
                val next = api.post<Left>("$PATH/${b.key}/import", Wire.body("version" to b.version, "previewed" to previewed)).left
                if (next >= left) throw ApiError(-1, "服务器没有继续导入") // 没有进展就停，不反复提交
                left = next
                run = Run(total - left, total)
            }
            model.toast = "已导入 $total 节，按顺序推送"
        } catch (e: Exception) { model.handle(e, quiet = true)?.let { model.toast = "$it。已导入 ${total - left} 节，可以接着导入" } }
        run = null
        reload()
    }
    fun forget() { timer?.cancel(); dirty = false; shelf = null; book = null }

    private companion object { const val PATH = "/learning-books" }
}
