package com.omniqa.learning.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.ContentDraft
import com.omniqa.learning.core.LearnContent
import com.omniqa.learning.core.Quiz
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Tab
import com.omniqa.learning.core.When
import com.omniqa.learning.core.Wire
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.webUrl
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable data class NewId(val id: Int)

@Composable fun RowScope.ContentRow(c: LearnContent) {
    val model = LocalModel.current
    val note = listOf(if (c.published) c.creatorName else "草稿，只有你能看到", When.text(c.createdAt), if (c.files.isEmpty()) "" else "${c.files.size} 个附件", if (model.quizzesOf(c.id).isEmpty()) "" else "有随课答题").filter { it.isNotEmpty() }.joinToString("\u00a0· ")
    Lead(if (c.isCourse) Glyph.Book else Glyph.File, palette.soft)
    RowText(c.title, note, c.description, Modifier.weight(1f))
    Chevron()
}

@Composable fun LearnPage() {
    val model = LocalModel.current
    var kind by kept("kind") { mutableStateOf("all") }
    var mine by kept("mine") { mutableStateOf(false) }
    val shown = model.contents.filter { (kind == "all" || it.kind == kind) && (!mine || it.creatorId == model.user?.id) }
    Page("学习", large = true, refresh = { model.refresh() }, actions = {
        SearchBtn()
        MenuBtn(Glyph.Plus, "新建") { Choice("课程", Glyph.Book) { model.push(Route.EditContent(null, "course")) }; Choice("资料", Glyph.File) { model.push(Route.EditContent(null, "material")) } }
    }) {
        if (model.daily.configured) block("daily", 18.dp) { Entry(Glyph.News, "每日文章", if (model.unreadToday.isEmpty()) "" else "今天有新文章") { model.push(Route.Archive) } }
        block("kind", 18.dp) { Segments(listOf("all" to "全部", "course" to "课程", "material" to "资料"), kind) { kind = it } }
        if (model.contents.any { it.creatorId == model.user?.id }) block("mine", 6.dp) { SwitchRow("只看我创建的", mine, modifier = Modifier.padding(horizontal = 6.dp)) { mine = it } }
        if (model.quizzes == null) item { Waiting() }
        else if (shown.isEmpty()) block("none", 0.dp) { Empty(Glyph.Book, "这里还没有内容") }
        else rows(shown, "content", { it.id }, click = { model.push(Route.Content(it.id)) }) { ContentRow(it) }
        block("old", 18.dp) { Entry(Glyph.Archive, "历史主题与考核", tint = palette.soft) { model.push(Route.OldTopics) } }
    }
}

@Composable fun SearchPage() {
    val model = LocalModel.current
    var text by kept("text") { mutableStateOf("") }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (text.isEmpty()) focus.requestFocus() }
    val q = text.trim().lowercase()
    fun hit(vararg s: String?) = s.filterNotNull().joinToString(" ").lowercase().contains(q)
    val daily = model.daily.items.filter { hit(it.title, it.topic, it.source) }
    val contents = model.contents.filter { hit(it.title, it.description, it.creatorName) }
    val quizzes = model.quizzes.orEmpty().filter { hit(it.title) }
    Page("搜索") {
        block("field", 4.dp) { Field(text, { text = it }, "搜索标题、简介或作者", Modifier.focusRequester(focus), color = palette.surface) }
        if (q.isEmpty()) block("hint") { Empty(Glyph.Search, "搜索", "课程、资料、近期文章和考试") }
        else if (daily.isEmpty() && contents.isEmpty() && quizzes.isEmpty()) block("none") { Empty(Glyph.Search, "没有找到“${text.trim()}”") }
        else {
            if (daily.isNotEmpty()) { block("t1") { SectionTitle("文章") }; rows(daily, "daily", { it.id }, click = { model.push(Route.Daily(it.id)) }) { DailyRow(it, model.daily.today) } }
            if (contents.isNotEmpty()) { block("t2") { SectionTitle("课程与资料") }; rows(contents, "content", { it.id }, click = { model.push(Route.Content(it.id)) }) { ContentRow(it) } }
            if (quizzes.isNotEmpty()) { block("t3") { SectionTitle("考试") }; rows(quizzes, "quiz", { it.id }, click = { model.openQuiz(it) }) { QuizRow(it) } }
        }
    }
}

@Composable fun ContentPage(id: Int) {
    val model = LocalModel.current
    val c = model.contents.firstOrNull { it.id == id } ?: return Page("") { block { if (model.quizzes == null) Waiting() else Empty(Glyph.Folder, "内容不存在", "可能已被删除或取消发布") } }
    val open = LocalUriHandler.current
    val mine = c.creatorId == model.user?.id
    val quizzes = model.quizzesOf(id)
    var busy by remember { mutableStateOf(false) }
    var linking by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    fun act(said: String, leave: Boolean = false, job: suspend () -> Unit) {
        if (busy) return
        busy = true
        model.scope.launch { if (model.act(said) { job(); model.refresh() } && leave) model.close(Route.Content(id)); busy = false }
    }
    ArtPage(0, c.id, (if (c.isCourse) "课程" else "资料") + (if (c.published) "" else "，草稿"), c.title, listOf(c.creatorName, When.text(c.createdAt)).filter { it.isNotEmpty() }.joinToString("\u00a0· ")) {
        c.description.filled?.let { block("about", 8.dp) { Text(it, color = palette.soft) } }
        c.body.filled?.let { block("body", 20.dp) { Card { MarkdownText(it) } } }
        val url = c.resourceUrl.webUrl
        if (mine || c.files.isNotEmpty() || url != null) block("files") {
            SectionTitle("附件与链接", modifier = Modifier.padding(bottom = 12.dp))
            if (url != null) Entry(Glyph.Link, "外部资源", url, palette.soft, Modifier.padding(bottom = 12.dp)) { runCatching { open.openUri(url) } }
            FileList(c.files.map(::FileRef), if (mine) "/learning/contents/${c.id}/files" else null) { model.refresh() }
        }
        if (quizzes.isNotEmpty()) { block("quiz") { SectionTitle("随课答题") }; rows(quizzes, "quiz", { it.id }, click = { model.openQuiz(it) }) { QuizRow(it) } }
        if (mine) block("owner") {
            SectionTitle("管理", modifier = Modifier.padding(bottom = 12.dp))
            @Composable fun row(i: Int, g: Glyph, title: String, note: String = "", bad: Boolean = false, click: () -> Unit) = ListRow(i, 5, click = click, enabled = !busy) { Lead(g, if (bad) palette.bad else palette.soft); if (bad) Text(title, Modifier.weight(1f), style = Type.head, color = palette.bad) else { RowText(title, note, modifier = Modifier.weight(1f)); Chevron() } }
            row(0, Glyph.Pencil, "编辑内容") { model.push(Route.EditContent(c.id, c.kind)) }
            row(1, if (c.published) Glyph.EyeOff else Glyph.Send, if (c.published) "取消发布" else "发布给团队", if (c.published) "变回草稿，只有你能看到" else "现在是草稿，只有你能看到") {
                act(if (c.published) "已取消发布" else "已发布，团队可以看到") { model.api.write("PUT", "/learning/contents/${c.id}", ContentDraft(c).copy(published = !c.published).json) }
            }
            row(2, Glyph.Exam, "出一份随课答题") { model.push(Route.EditQuiz(null, c.id)) }
            row(3, Glyph.Link, "关联已有的答题") { linking = true }
            row(4, Glyph.Trash, "删除", bad = true) { deleting = true }
        }
    }
    if (linking) {
        val own = model.quizzes.orEmpty().filter { it.isCreator }
        PickSheet("关联已有的答题", own.map { q -> Pick(q.id, q.title, if (q.contentId == c.id) "已关联，点按解除" else q.contentId?.let { k -> "现在关联“${model.contents.firstOrNull { it.id == k }?.title ?: "其他内容"}”" } ?: "独立答题", q.contentId == c.id) }, "你还没有出过题", { linking = false }) { k ->
            val off = own.firstOrNull { it.id == k }?.contentId == c.id
            act(if (off) "已解除关联" else "已关联") { model.api.write("PUT", "/learning/quizzes/$k/content", Wire.body("content_id" to if (off) null else c.id)) }
        }
    }
    if (deleting) Ask("删除这份内容？", "附件会一起删除，关联的答题会变成独立答题。删除后无法恢复。", "删除", { deleting = false }, danger = true) { act("已删除", leave = true) { model.api.write("DELETE", "/learning/contents/${c.id}") } }
}

/** 新建或编辑课程、资料。填到一半的内容存在本机。 */
@Composable fun EditContentPage(route: Route.EditContent) {
    val model = LocalModel.current
    val old = route.id?.let { id -> model.contents.firstOrNull { it.id == id } }
    val key = "content:${route.id ?: 0}"
    val clean = kept("clean") { old?.let { ContentDraft(it) } ?: ContentDraft(route.kind) }
    val saved = kept("saved") { model.form<ContentDraft>(key)?.takeIf { it != clean } }
    var form by kept("form") { mutableStateOf(saved ?: clean) }
    var restored by kept("restored") { mutableStateOf(saved != null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    fun set(x: ContentDraft) { form = x; model.keep(x.takeIf { it != clean }, key) }
    fun save() {
        val url = form.resourceUrl.filled?.trim()
        error = if (form.title.isBlank()) "请输入标题" else if (url != null && url.webUrl == null) "外部链接要以 http:// 或 https:// 开头" else null
        if (error != null || busy) return
        busy = true
        val sent = form
        model.scope.launch {
            try {
                val r = model.api.decode<NewId>(model.api.write(if (route.id == null) "POST" else "PUT", "/learning/contents" + (route.id?.let { "/$it" } ?: ""), sent.json))
                model.keep<ContentDraft>(null, key)
                model.refresh()
                model.toast = if (sent.published) "已保存，团队可以看到" else "草稿已保存"
                if (route.id == null) { if (model.screen.route == route) model.open(Route.Content(r.id), Tab.Learn) } else model.close(route)
            } catch (e: Exception) { error = model.handle(e, quiet = true) }
            busy = false
        }
    }
    GuardBack(busy) { model.toast = "正在保存，请稍等" }
    Page(if (route.id == null) "新建内容" else "编辑内容", close = true, actions = { Btn("保存", Modifier.padding(end = 8.dp), small = true, busy = busy) { save() } }) {
        if (restored) block("restored", 8.dp) { Restored("已恢复上次没保存的内容") { set(clean); restored = false } }
        block("main", 12.dp) {
            Group(error = error) {
                Segments(listOf("course" to "课程", "material" to "资料"), form.kind) { set(form.copy(kind = it)) }
                Field(form.title, { set(form.copy(title = it)) }, "标题")
                Field(form.description.orEmpty(), { set(form.copy(description = it.ifEmpty { null })) }, "简介，会显示在卡片上", lines = 2..5)
            }
        }
        block("body", 20.dp) { Group("正文") { Field(form.body.orEmpty(), { set(form.copy(body = it.ifEmpty { null })) }, "支持 Markdown，也可以不写正文只放附件", lines = 8..24) } }
        block("url", 20.dp) { Group("外部链接") { Field(form.resourceUrl.orEmpty(), { set(form.copy(resourceUrl = it.ifEmpty { null })) }, "https://", keyboard = urlKeyboard) } }
        block("publish", 20.dp) { Group { SwitchRow("发布给团队", form.published, "关掉时是草稿，只有你能看到。附件和随课答题在保存后添加。") { set(form.copy(published = it)) } } }
    }
}

/** 恢复了本机没保存的内容。 */
@Composable fun Restored(text: String, bad: Boolean = false, action: String = "放弃", drop: () -> Unit) = Notice(Glyph.Undo, text, if (bad) palette.bad else palette.accent) { Act(action, tint = if (bad) palette.bad else palette.accent, onClick = drop) }

class Pick<T>(val id: T, val title: String, val note: String = "", val on: Boolean = false, val enabled: Boolean = true)
/** 从一列里选一个。 */
@Composable fun <T> PickSheet(title: String, items: List<Pick<T>>, none: String, dismiss: () -> Unit, tip: String? = null, pick: (T) -> Unit) = BottomSheet(title, dismiss, tip) {
    if (items.isEmpty()) Text(none, Modifier.padding(vertical = 18.dp), color = palette.soft)
    Column { items.forEachIndexed { i, x -> ListRow(i, items.size, click = { dismiss(); pick(x.id) }, enabled = x.enabled) { RowText(x.title, x.note, modifier = Modifier.weight(1f)); if (x.on) Glyph(Glyph.Check, 20.dp, palette.accent, label = "已选") } } }
}
@Composable fun Spread(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) = Row(modifier, Arrangement.spacedBy(12.dp), Alignment.CenterVertically, content)
