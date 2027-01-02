package com.omniqa.learning.core

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

enum class Tab { Today, Learn, Exam, Manage }

sealed interface Route {
    data class Home(val tab: Tab) : Route
    data object Search : Route
    data object Me : Route
    data class Daily(val id: Int) : Route
    data object Archive : Route
    data object Alerts : Route
    data class Content(val id: Int) : Route
    /** 新建或编辑课程、资料；id 为空是新建。 */
    data class EditContent(val id: Int?, val kind: String) : Route
    data class File(val name: String, val kind: String, val path: String) : Route
    data class Take(val id: Int) : Route
    data class Result(val id: Int) : Route
    data class Stats(val id: Int) : Route
    data class Grade(val quiz: Int, val id: Int) : Route
    data class EditQuiz(val id: Int?, val content: Int?) : Route
    data class TryQuiz(val id: Int) : Route
    data class Review(val id: Int) : Route
    data object Steer : Route
    data object Week : Route
    data class Day(val day: String) : Route
    data object Similar : Route
    /** book 不为空时只看这一本书的章节。 */
    data class Topic(val id: Int, val book: String? = null) : Route
    data class Read(val id: Int) : Route
    data object Pushed : Route
    data object QuizSets : Route
    data class QuizSet(val id: String) : Route
    data object Books : Route
    data class BookPage(val key: String) : Route
    data class BookPart(val key: String, val start: Int) : Route
    data object PlanPage : Route
    data object OldTopics : Route
    data class OldTopicPage(val id: Int) : Route
    data class OldTake(val topic: Int, val id: Int) : Route
    data class OldEdit(val topic: Int, val id: Int) : Route
    data class OldGrade(val id: Int) : Route
    data class OldRank(val id: Int) : Route

    /** 一级页面才显示底部导航，其余页面把地方让给内容和自己的操作条。 */
    val isRoot get() = this is Home
}

/** 打开着的一页。数据、滚动位置和没填完的表单都记在这里，往里走再退回来、转屏都还在；退出这页时一起清掉。 */
class Screen(val route: Route) {
    val kept = HashMap<String, Any?>()
    /** 只用来取数据。提交、上传等写操作用 AppModel.scope，离开页面也要做完。 */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    fun close() { scope.cancel(); kept.clear() }
}

class AppModel(private val context: Context) {
    sealed interface Phase {
        data object Launching : Phase
        data class SignedOut(val message: String?) : Phase
        data class Offline(val message: String) : Phase
        data object Ready : Phase
    }

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val store = Store(context)
    val files = File(context.cacheDir, "attachments")
    val books = BookDesk(this, context.cacheDir)

    var phase by mutableStateOf<Phase>(Phase.Launching); private set
    var user by mutableStateOf<User?>(null); private set
    var quizzes by mutableStateOf<List<Quiz>?>(null); private set
    var contents by mutableStateOf<List<LearnContent>>(emptyList()); private set
    var daily by mutableStateOf(DailyList()); private set
    var pendingReviews by mutableStateOf(0)
    var alerts by mutableStateOf<List<Health.Alert>>(emptyList()); private set
    /** 复核列表有变化时加一，正在看的列表据此重新加载。 */
    var reviewVersion by mutableStateOf(0); private set
    private var reviewSeen: ReviewList? = null
    /** 复核列表停在哪个分组，学习安排里会直接跳到“自动通过”。 */
    var reviewTab by mutableStateOf("pending")
    private var syncing = false
    var seenResults by mutableStateOf<Set<Int>>(emptySet()); private set
    var draftIds by mutableStateOf<Set<Int>>(emptySet()); private set
    var steer by mutableStateOf<Steer?>(null); private set
    var steerBusy by mutableStateOf(false); private set
    /** 学习安排里从哪个列表点进来的，阅读页据此上一篇、下一篇。 */
    var reading: List<Int> = emptyList()
    /** 点通知打开、还没看到的文章：登录过期时，重新登录后接着打开。 */
    var wanted by mutableStateOf<Int?>(null)

    var toast by mutableStateOf<String?>(null)

    var server by mutableStateOf(store.prefs.getString("server", null)?.let(Api::normalize) ?: DEFAULT_SERVER); private set
    private var token: String? = store.token
    val api get() = Api(server, token)

    init { scope.launch(Dispatchers.IO) { runCatching { files.deleteRecursively() } } } // 上次下载的附件不留存

    // MARK: 登录状态

    suspend fun start() {
        if (token == null) { phase = Phase.SignedOut(null); return }
        if (phase != Phase.Ready) phase = Phase.Launching
        try { adopt(api.get("/auth/me")) } catch (e: CancellationException) { throw e } catch (e: ApiError) { if (e.isAuth) signOut(Api.EXPIRED) else phase = Phase.Offline(e.message) }
    }

    suspend fun signIn(username: String, password: String) {
        val t = Api(server, null).login(username.trim(), password)
        val u: User = Api(server, t).get("/auth/me")
        token = t
        withContext(Dispatchers.IO) { store.token = t }
        adopt(u)
    }

    private fun adopt(u: User) {
        user = u
        seenResults = store.get<Set<Int>>("seen:${u.id}") ?: emptySet()
        readIds = emptySet()
        phase = Phase.Ready
        Reminder.schedule(context)
        wanted?.let(::openDaily)
        showIncoming()
    }

    /** 只清本机登录。服务端的退出接口会把网页会话一起注销，因此不调用。 */
    fun signOut(message: String? = null) {
        if (message == null) { wanted = null; books.discard() }
        token = null
        store.token = null
        Reminder.forget(store)
        user = null; quizzes = null; contents = emptyList(); daily = DailyList(); pendingReviews = 0; alerts = emptyList(); reviewSeen = null; steer = null; reading = emptyList(); books.forget()
        draftIds = emptySet()
        stacks.values.flatten().forEach { it.close() }
        stacks.clear(); tab = Tab.Today
        phase = Phase.SignedOut(message)
    }

    /** 界面测试用：回到刚装好的样子。 */
    fun reset(to: String?) { store.prefs.edit().clear().apply(); server = to?.let(Api::normalize) ?: DEFAULT_SERVER; store.prefs.edit().putString("server", server).apply(); signOut() }

    fun changeServer(url: String) {
        if (url == server) return
        store.prefs.edit().putString("server", url).apply()
        server = url
        signOut()
    }

    /** 所有页面共用：登录过期统一回到登录页，返回值为需要显示的错误。 */
    fun handle(error: Throwable, quiet: Boolean = false): String? {
        if (error is CancellationException) return null
        if (error is ApiError && error.isAuth) { if (phase == Phase.Ready) signOut(Api.EXPIRED); return null }
        val text = (error as? ApiError)?.message ?: "出错了，请重试"
        if (!quiet) toast = text
        return text
    }

    // MARK: 数据

    /** 后台取一次最新内容：断网时不打扰，保留现有内容；有新文章或新译文时提示一句。 */
    suspend fun sync() {
        if (phase != Phase.Ready || quizzes == null || syncing) return
        val had = unreadToday.map { it.id }.toSet()
        val reviews = pendingReviews
        refresh(quiet = true)
        if (phase != Phase.Ready) return
        val fresh = unreadToday.count { it.id !in had }
        if (fresh > 0) toast = if (fresh > 1) "新到 $fresh 篇今日文章" else "今日文章到了"
        else if (pendingReviews > reviews) toast = "新到 ${pendingReviews - reviews} 篇译文待复核"
    }

    /** 单独加载：文章服务连不上时要等几秒，不能拖住首页。 */
    suspend fun loadHealth() {
        if (user?.isAdmin != true) return
        val h = attempt { api.get<Health>("/daily-articles/health") } ?: return
        if (user == null) return
        alerts = h.alerts
        Reminder.fresh(store, h.alerts).firstOrNull()?.let { toast = it.title }
    }

    suspend fun refresh(quiet: Boolean = false) {
        val me = user ?: return
        syncing = true
        scope.launch { loadHealth() }
        try {
            coroutineScope {
                val q = async { api.get<List<Quiz>>("/learning/quizzes") }
                val c = async { api.get<List<LearnContent>>("/learning/contents") }
                // 每日文章和复核出问题时不影响其他内容
                val d = async { attempt { api.get<DailyList>("/daily-articles") } }
                val r = async { if (me.isAdmin) attempt { api.get<ReviewList>("/content-review/items", mapOf("status" to "pending")) } else null }
                val nq = q.await()
                val nc = c.await()
                if (user != me) return@coroutineScope // 等待期间退出或换了账号
                quizzes = nq
                contents = nc.filter { it.published || it.creatorId == me.id } // 本人的草稿也列出来
                draftIds = nq.filter { it.isTodo && store.prefs.contains(draftKey(it.id)) }.map { it.id }.toSet()
                val nd = d.await()
                if (nd != null && user == me) {
                    // 请求发出后刚读完的，不要被旧数据改回未读
                    val read = daily.items.filter { it.read }.map { it.id }.toSet() + readIds
                    daily = nd.copy(items = nd.items.map { if (it.id in read) it.copy(read = true) else it })
                }
                val nr = r.await()
                if (nr != null && user == me) {
                    pendingReviews = nr.pendingCount
                    if (reviewSeen != null && reviewSeen != nr) reviewVersion++
                    reviewSeen = nr
                }
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            handle(e, quiet)
            if (quizzes == null && phase == Phase.Ready) quizzes = emptyList()
        } finally { syncing = false }
    }

    val todo get() = quizzes.orEmpty().filter { it.isTodo }
    val newResults get() = quizzes.orEmpty().filter { it.mySubmission != null && it.resultsReleased && it.id !in seenResults }
    val unreadToday get() = daily.todayItems.filter { !it.read }
    fun quizzesOf(content: Int) = quizzes.orEmpty().filter { it.contentId == content }

    fun markSeen(id: Int) {
        val u = user ?: return
        if (id in seenResults) return
        seenResults = seenResults + id
        store.set("seen:${u.id}", seenResults)
    }

    /** 这次打开后读完的。各处列表的数据取得早晚不同，都按它补上已读。 */
    var readIds by mutableStateOf(emptySet<Int>()); private set
    suspend fun markRead(id: Int): Boolean = try {
        api.write("POST", "/daily-articles/$id/read")
        readIds = readIds + id
        daily = daily.copy(items = daily.items.map { if (it.id == id) it.copy(read = true) else it })
        true
    } catch (e: Exception) { handle(e, quiet = true); false }

    /** 写操作：离开页面也会做完；出错时提示，返回是否成功。 */
    suspend fun act(said: String?, job: suspend () -> Unit): Boolean = scope.async {
        try { job(); if (said != null) toast = said; true } catch (e: Exception) { handle(e); false }
    }.await()

    // MARK: 学习安排

    suspend fun loadSteer() { steer = api.get("/learning-steer") }

    /** 写操作同一时间只发一个；不管成败，都以服务端为准重新取一次再放开。返回是否成功。 */
    suspend fun steerWrite(job: suspend () -> String): Boolean = scope.async {
        if (steerBusy) { toast = "上一步还没有完成，请稍等"; return@async false }
        steerBusy = true
        try {
            val said = try { job() } catch (e: Exception) { handle(e); null }
            if (user != null) attempt { loadSteer() }
            if (said != null) toast = said
            said != null
        } finally { steerBusy = false }
    }.await()
    suspend fun pin(article: Int) = steerWrite { api.write("POST", "/learning-steer/queue", Wire.body("article_id" to article)); "已排入。英文的会先翻译，通过后推送" }
    /** 每日推送（push）、AI 出题（quiz）的总开关。 */
    suspend fun turn(name: String, on: Boolean) = steerWrite { api.write("PUT", "/learning-steer/switch", Wire.body("name" to name, "on" to on)); (if (name == "push") "每日推送" else "AI 出题") + if (on) "已打开" else "已关闭" }
    /** 改推这一本书；别的书排好没推的会退回。 */
    suspend fun push(b: BookSeries) = steerWrite { api.write("PUT", "/learning-steer/book", Wire.body("key" to b.key)); "已改推“${b.theme}”，从还没推的那一节开始排" }
    suspend fun dropFromQueue(issue: Int) = steerWrite { api.write("DELETE", "/learning-steer/queue/$issue"); "已移出，需要时可以重新指定" }

    // MARK: 草稿

    /** 编辑中的课程和题目，按用户存在本机。 */
    fun formKey(key: String) = "form:${user?.id ?: 0}:$key"
    inline fun <reified T> form(key: String): T? = store.get(formKey(key))
    inline fun <reified T> keep(value: T?, key: String) = store.set(formKey(key), value)

    private fun draftKey(id: Int) = "draft:${user?.id ?: 0}:$id"
    fun draft(id: Int) = store.get<QuizDraft>(draftKey(id)) ?: QuizDraft()
    fun save(draft: QuizDraft?, id: Int) { store.set(draftKey(id), draft); draftIds = if (draft == null) draftIds - id else draftIds + id }
    private fun revisionKey(audit: String) = "rev:${user?.id ?: 0}:$audit"
    fun revision(audit: String) = store.get<RevisionDraft>(revisionKey(audit)) ?: RevisionDraft()
    fun save(r: RevisionDraft, audit: String) = store.set(revisionKey(audit), r.takeIf { it.count > 0 })

    // MARK: 导航

    var tab by mutableStateOf(Tab.Today); private set
    private val stacks = mutableStateMapOf<Tab, List<Screen>>()
    private val roots = Tab.entries.associateWith { Screen(Route.Home(it)) }
    fun stack(t: Tab) = listOf(roots.getValue(t)) + stacks[t].orEmpty()
    val screen get() = stack(tab).last()
    fun routes(t: Tab) = stacks[t].orEmpty().map { it.route }

    fun push(route: Route) {
        if (screen.route == route) return // 连点两下不重复打开
        stacks[tab] = stacks[tab].orEmpty() + Screen(route)
    }
    fun back(): Boolean {
        val s = stacks[tab].orEmpty()
        if (s.isEmpty()) return false
        s.last().close()
        stacks[tab] = s.dropLast(1)
        return true
    }
    /** 只在这页还开着时关掉它：提交完成后调用，期间用户可能已经自己退出去了。 */
    fun close(route: Route) { if (screen.route == route) back() }
    fun replace(route: Route) { val s = stacks[tab].orEmpty(); s.lastOrNull()?.close(); stacks[tab] = s.dropLast(1) + Screen(route) }
    fun open(route: Route, t: Tab) { stacks[t].orEmpty().forEach { it.close() }; stacks[t] = listOf(Screen(route)); tab = t }
    /** 再点一次当前标签回到最上层。 */
    fun select(t: Tab) { if (t == tab) { stacks[t].orEmpty().forEach { it.close() }; stacks.remove(t) } else tab = t }

    /** 回到某个一级页面。 */
    fun home(t: Tab) { stacks[t].orEmpty().forEach { it.close() }; stacks.remove(t); tab = t }

    fun openHealth() = open(Route.Alerts, Tab.Today)
    fun openDaily(id: Int) { wanted = id; if (phase == Phase.Ready) open(Route.Daily(id), Tab.Today) }

    /** 其他应用用“用其他应用打开”交来的文件。没登录时先留着，登录后再问要不要上传。 */
    fun receive(file: LocalFile) {
        scope.launch {
            if (!books.receive(file)) return@launch
            if (phase == Phase.Ready) showIncoming() else if (phase is Phase.SignedOut) toast = "登录后就可以上传这本书"
        }
    }
    private fun showIncoming() {
        if (books.incoming == null) return
        if (user?.isAdmin != true) { books.discard(); toast = "只有管理员可以上传书籍"; return }
        if (tab != Tab.Manage || routes(Tab.Manage) != listOf(Route.Books)) open(Route.Books, Tab.Manage)
    }

    companion object { const val DEFAULT_SERVER = "https://qa.geonest.site" }
}

/** 取不到就算了的请求：出错返回空，但不吞掉取消。 */
suspend inline fun <T> attempt(job: suspend () -> T): T? = try { job() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
