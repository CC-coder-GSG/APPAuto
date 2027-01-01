package com.omniqa.learning.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.Gate
import com.omniqa.learning.core.ReviewItem
import com.omniqa.learning.core.ReviewKind
import com.omniqa.learning.core.ReviewList
import com.omniqa.learning.core.RevisionDraft
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Tab
import com.omniqa.learning.core.When
import com.omniqa.learning.core.Wire
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.points
import com.omniqa.learning.core.webUrl
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

/** 放不下时自动换行的标签。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable fun Tags(content: @Composable () -> Unit) = FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { content() }

private val bad = listOf("blocked", "rejected")
@Composable private fun gateColor(gate: String) = if (gate == "ready") palette.good else if (gate in bad) palette.bad else palette.accent

/** 管理：学习安排入口和内容复核，只对管理员显示；真正的权限判断在服务端。 */
@Composable fun ManagePage() {
    val model = LocalModel.current
    val screen = LocalScreen.current
    val tab = model.reviewTab
    var list by kept("list") { mutableStateOf<Pair<String, ReviewList>?>(null) }
    var error by kept("error") { mutableStateOf<String?>(null) }
    suspend fun load() {
        val t = model.reviewTab
        try { val r = model.api.get<ReviewList>("/content-review/items", mapOf("status" to t)); if (t == model.reviewTab) { list = t to r; error = null; model.pendingReviews = r.pendingCount } }
        catch (e: Exception) { error = model.handle(e, quiet = list == null) }
    }
    LaunchedEffect(tab, model.reviewVersion) { screen.scope.launch { load() } }
    Page("管理", large = true, refresh = { load() }, actions = { SearchBtn() }) {
        block("entries", 16.dp) {
            Rows(
                { i, n -> ListRow(i, n, click = { model.push(Route.Steer) }) { Lead(Glyph.Calendar); RowText("学习安排", modifier = Modifier.weight(1f)); Chevron() } },
                { i, n -> ListRow(i, n, click = { model.push(Route.PlanPage) }) { Lead(Glyph.Library, palette.soft); RowText("来源与备稿", modifier = Modifier.weight(1f)); Chevron() } },
            )
        }
        block("title") { SectionTitle("内容复核") }
        val auto = list?.second?.autoCount
        block("tab", 12.dp) { Segments(listOfNotNull("pending" to "待复核", auto?.let { "auto" to if (it > 0) "自动通过 $it" else "自动通过" }, "done" to "已处理", "all" to "全部"), tab) { model.reviewTab = it } }
        val r = list?.takeIf { it.first == tab }?.second
        if (r == null) { item { if (error != null) Empty(Glyph.Warn, "没有打开", error.orEmpty()) { Btn("重试", Modifier.padding(top = 8.dp)) { screen.scope.launch { load() } } } else Waiting() }; return@Page }
        if (!r.configured) block("off", 0.dp) { Empty(Glyph.Server, "内容复核还没有配置", "需要系统管理员在服务器上设置") }
        else if (r.items.isEmpty()) block("none", 0.dp) {
            Empty(Glyph.Done, when (tab) { "done" -> "还没有处理过的内容"; "auto" -> "没有自动通过的文章"; "all" -> "还没有内容"; else -> "都复核完了" }, when (tab) { "pending" -> "有新的译文需要确认时会显示在这里"; "auto" -> "在学习安排里设定门槛后，达到的译文会出现在这里"; else -> "" })
        } else rows(r.items, "review", { it.documentId }, 14.dp, { model.push(Route.Review(it.documentId)) }) { x ->
            Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) {
                RowText(x.title, detail = when (x.kind) { ReviewKind.Lesson -> "团队自编课程"; ReviewKind.Original -> "原文，不翻译"; else -> x.sourceTitle })
                Tags {
                    if (x.status != "review") Tag(Gate.label(x.status), if (x.gateStatus == "ready") palette.good else if (x.gateStatus in bad) palette.bad else palette.soft)
                    if (x.flagCount > 0) Tag("${x.flagCount} 处要核对", palette.accent)
                    Tag("版本 ${x.translationVersion}")
                }
                x.review?.let { Text("${it.reviewer}，${When.text(it.reviewedAt)}", style = Type.foot, color = palette.soft) }
            }
            Chevron()
        }
    }
}

@Serializable private data class Said(val message: String = "", val documentId: Int? = null)

/** 正在改哪里：标题、第几段、第几条术语注释。 */
private sealed interface Edit { data object Title : Edit; data class Section(val no: Int) : Edit; data class Note(val i: Int) : Edit }

@Composable fun ReviewPage(id: Int) {
    val model = LocalModel.current
    val x = loaded { model.api.get<ReviewItem>("/content-review/items/$id") }
    var draft by kept("draft") { mutableStateOf<RevisionDraft?>(null) }
    val v = x.value
    LaunchedEffect(v) {
        if (v == null) return@LaunchedEffect
        if (!v.isEditable) draft = null else if (draft == null) draft = model.revision(v.auditId.orEmpty())
        if (v.gateStatus == "audit_required") { delay(8000); x.again() } // 自动检查约一分钟，完成后页面自动更新
    }
    Loader(x) { ReviewBody(it, draft ?: RevisionDraft(), { d -> draft = d; it.auditId?.let { a -> model.save(d, a) } }) { x.again() } }
}

@Composable private fun ReviewBody(x: ReviewItem, draft: RevisionDraft, set: (RevisionDraft) -> Unit, again: suspend () -> Unit) {
    val model = LocalModel.current
    val open = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    val list = kept("scroll") { LazyListState() }
    var mode by kept("mode") { mutableStateOf("pair") }
    var cursor by kept("cursor") { mutableIntStateOf(-1) }
    var editing by remember { mutableStateOf<Edit?>(null) }
    var deciding by remember { mutableStateOf<Boolean?>(null) }
    var saving by remember { mutableStateOf(false) }
    var dropping by remember { mutableStateOf(false) }
    val solo = x.kind != ReviewKind.Translation // 只有一份中文正文
    val flagged = x.sections.withIndex().filter { it.value.flags.isNotEmpty() }.map { it.index }
    val terms = x.termNotes.mapIndexed { i, t -> draft.notes[i] ?: t }
    fun save() {
        val audit = x.auditId
        if (audit == null || saving) return
        saving = true
        val body = Wire.body(
            "title" to draft.sections[0], "edits" to draft.sections.filterKeys { it > 0 }.toSortedMap().map { (no, t) -> mapOf("no" to no, "text" to t) },
            "notes" to if (draft.notes.isEmpty()) null else terms.map { mapOf("en" to it.en, "zh" to it.zh, "note" to it.note) },
        )
        model.scope.launch {
            try {
                val r = model.api.post<Said>("/content-review/audits/$audit/revision", body)
                set(RevisionDraft())
                model.toast = r.message
                val next = r.documentId
                if (next != null) { if (model.screen.route == Route.Review(x.documentId)) model.replace(Route.Review(next)) } else again()
                model.refresh(quiet = true)
            } catch (e: Exception) { model.handle(e) }
            saving = false
        }
    }

    Page(draft.sections[0] ?: x.title, headed = true, state = list, actions = {
        if (flagged.isNotEmpty()) Btn("${flagged.size} 处标记", Modifier.padding(end = 6.dp), Look.Soft, Glyph.Flag, small = true) { cursor = (cursor + 1) % flagged.size; val at = flagged[cursor] + if (solo) 1 else 2; scope.launch { list.animateScrollToItem(at) } }
    }, bottom = if (draft.count == 0 && !x.canReject) null else { {
        Spread(Modifier.page().padding(vertical = 10.dp)) {
            if (draft.count > 0) { Btn("放弃", Modifier.weight(1f), Look.Plain, enabled = !saving) { dropping = true }; Btn("保存 ${draft.count} 处修改", Modifier.weight(2f), busy = saving) { save() } }
            else { Btn("退回", Modifier.weight(1f), Look.Danger) { deciding = false }; if (x.isPending) Btn("通过", Modifier.weight(1f)) { deciding = true } }
        }
    } }) {
        block("head", 4.dp) { Column(verticalArrangement = Arrangement.spacedBy(10.dp)) { Header(x, draft, open::openUri) { editing = Edit.Title } } }
        if (!solo) block("mode", 16.dp) { Segments(listOf("pair" to "对照", "zh" to "译文", "en" to "原文"), mode) { mode = it } }
        x.sections.forEach { s ->
            block("s${s.no}", 14.dp) {
                Card(if (s.flags.isEmpty()) Modifier else Modifier.border(BorderStroke(1.5.dp, palette.accent), RoundedCornerShape(24.dp))) {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Tags {
                            Text("${s.no}" + if (s.isSame && !solo) "  与原文一致" else "", style = Type.foot, color = palette.soft)
                            if (s.no in draft.sections) Tag("已修改", palette.good)
                            s.flags.map { it.label }.distinct().sorted().forEach { Tag(it, palette.accent) }
                        }
                        if (solo || mode != "en" || s.isSame) MarkdownText(draft.sections[s.no] ?: s.target, notes = terms)
                        if (!solo && mode != "zh" && !s.isSame) { if (mode == "pair") HorizontalDivider(color = palette.line); MarkdownText(s.source, soft = mode == "pair", notes = terms, english = true) }
                        s.flags.forEach { Text(it.hint, style = Type.foot, color = palette.accent) }
                        if (x.isEditable && (solo || mode != "en") && (x.kind == ReviewKind.Lesson || !(s.isSame && s.isCode))) Btn("修改这一段", look = Look.Soft, icon = Glyph.Pencil, small = true) { editing = Edit.Section(s.no) }
                    }
                }
            }
        }
        if (terms.isNotEmpty()) block("notes") {
            SectionTitle("术语注释", modifier = Modifier.padding(bottom = 12.dp)) { Text("编辑加注，非原文", style = Type.foot, color = palette.soft) }
            terms.forEachIndexed { i, t ->
                ListRow(i, terms.size, click = if (x.isEditable) ({ editing = Edit.Note(i) }) else null) { RowText(t.zh, t.en, t.note.filled ?: "暂无注释", Modifier.weight(1f)); if (i in draft.notes) Tag("已修改", palette.good) else if (t.origin == "ai") Tag("AI 生成") }
            }
        }
    }
    editing?.let { EditSheet(x, it, draft, set) { editing = null } }
    deciding?.let { allow -> DecisionSheet(x, allow, model, again) { deciding = null } }
    if (dropping) Ask("放弃修改？", "没保存的 ${draft.count} 处修改会被清除。", "放弃", { dropping = false }, danger = true) { set(RevisionDraft()) }
}

@Composable private fun Header(x: ReviewItem, draft: RevisionDraft, open: (String) -> Unit, retitle: () -> Unit) {
    val model = LocalModel.current
    Spread {
        Tag(Gate.label(x.status), gateColor(x.gateStatus))
        if (x.isPassed) Tip("发现问题可以修改，或直接退回，已经推送的会马上撤下。") else if (x.gateStatus == "ready" && x.review != null && x.isEditable) Tip("已经通过的译文也可以再改。改完要重新复核，通过之前读者看到的还是这一版。")
    }
    Text(draft.sections[0] ?: x.title, Modifier.semantics { heading() }, style = Type.title)
    val lesson = x.kind == ReviewKind.Lesson
    Text(if (lesson) "团队自编课程" else if (x.kind == ReviewKind.Original) "原文，未翻译" else x.sourceTitle, style = Type.sub, color = palette.soft)
    Text(listOfNotNull(if (lesson) null else x.sourceAuthor.filled, "版本 ${x.translationVersion}", x.revisedBy?.let { "$it 修改" }).joinToString("\u00a0· "), style = Type.foot, color = palette.soft)
    val url = x.sourceUrl.webUrl
    if (x.isEditable || url != null) Spread { if (x.isEditable) Btn("修改标题", look = Look.Soft, icon = Glyph.Pencil, small = true, onClick = retitle); if (url != null) Btn("查看原文", look = Look.Plain, icon = Glyph.Link, small = true) { runCatching { open(url) } } }
    x.review?.let { r -> Notice(if (r.allowed) Glyph.Done else Glyph.Close, "${r.reviewer} ${if (r.allowed) "已通过" else "已退回"}，${When.text(r.reviewedAt)}\n${r.reason}", if (r.allowed) palette.good else palette.bad) }
    if (x.errors.isNotEmpty()) Notice(Glyph.Warn, "自动检查发现错误，不能直接通过。请修改标出的段落，或退回重新翻译。", palette.bad)
    if (x.gateStatus == "audit_required") Notice(Glyph.Clock, "正在自动检查，约一分钟后可以复核，页面会自动更新。")
    if (x.gateStatus == "stale_source") Notice(Glyph.Refresh, if (x.isStale) "原文已经更新，这份自动通过的旧译文仍可能在读者那里。需要的话可以退回，会马上撤下。" else "原文已经更新，这份译文不再需要复核。")
    val a = x.autoPass
    if (x.isPassed && a != null) Notice(Glyph.Done, "已自动通过，${When.text(a.passedAt)}\n评分 ${(a.score ?: 0.0).points}（门槛 ${(a.minScore ?: 0.0).points}），自动检查标出 ${a.marks ?: 0} 处。还没有人看过。", palette.good)
    x.siblings.orEmpty().forEach { s -> Notice(Glyph.Twins, "同一篇文章还有译文 ${s.translationVersion}（${Gate.label(s.gateStatus)}），两份分别复核，点按查看", palette.soft, Modifier.clickable(role = Role.Button) { model.push(Route.Review(s.documentId)) }) }
    x.supersededBy?.let { next -> Notice(Glyph.Next, "这一版已被修改，点按查看最新版", modifier = Modifier.clickable(role = Role.Button) { model.push(Route.Review(next)) }) }
    (x.errors + x.flags).filter { it.section == null && !(x.kind != ReviewKind.Translation && it.code == "HUMAN_REVIEW") }.forEach { Notice(Glyph.Flag, "${it.label}：${it.hint}") }
}

@Composable private fun EditSheet(x: ReviewItem, target: Edit, draft: RevisionDraft, set: (RevisionDraft) -> Unit, dismiss: () -> Unit) {
    val note = (target as? Edit.Note)?.let { x.termNotes[it.i] }
    val section = (target as? Edit.Section)?.let { t -> x.sections.firstOrNull { it.no == t.no } }
    val now = (target as? Edit.Note)?.let { draft.notes[it.i] ?: note }
    var text by remember { mutableStateOf(when (target) { Edit.Title -> draft.sections[0] ?: x.title; is Edit.Section -> draft.sections[target.no] ?: section?.target?.trimEnd().orEmpty(); is Edit.Note -> now?.note.orEmpty() }) }
    var term by remember { mutableStateOf(now?.zh.orEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }
    fun keep() {
        fun <K, V> Map<K, V>.put(k: K, v: V?) = if (v == null) this - k else this + (k to v)
        when (target) {
            is Edit.Note -> {
                val zh = term.trim()
                val t = text.trim()
                if (zh.isEmpty()) { error = "译法不能为空"; return }
                if (zh.length > 40 || t.length > 300) { error = "译法最多 40 字，注释最多 300 字"; return }
                set(draft.copy(notes = draft.notes.put(target.i, note!!.copy(zh = zh, note = t).takeIf { it != note })))
            }
            Edit.Title -> {
                val t = text.trim().replace(Regex("\\s+"), " ")
                if (t.isEmpty() || t.length > 300) { error = if (t.isEmpty()) "标题不能为空" else "标题最多 300 字"; return }
                set(draft.copy(sections = draft.sections.put(0, t.takeIf { it != x.title })))
            }
            is Edit.Section -> {
                val t = text.trimEnd()
                if (t.isBlank()) { error = "译文不能为空"; return }
                set(draft.copy(sections = draft.sections.put(target.no, t.takeIf { it != section?.target?.trimEnd() })))
            }
        }
        dismiss()
    }
    BottomSheet(if (note != null) "修改术语注释" else if (section != null) "修改第 ${section.no} 段" else "修改标题", dismiss) {
        if (note != null) Group(note.en, "改译法不会自动替换正文，正文里的词要逐段修改。", error) { Field(term, { term = it }, "译法"); Field(text, { text = it }, "注释", lines = 4..10) }
        else {
            if (x.kind == ReviewKind.Translation) Group("原文") { MarkdownText(section?.source ?: x.sourceTitle, soft = true, style = Type.sub) }
            Group(if (x.kind == ReviewKind.Translation) "译文" else "正文", if (section == null) null else "星号、反引号和方括号是排版标记，请保留原有的数量和链接地址。", error) { Field(text, { text = it }, "译文", lines = 4..18) }
        }
        Spread { Btn("取消", Modifier.weight(1f), Look.Plain, onClick = dismiss); Btn("完成", Modifier.weight(1f)) { keep() } }
    }
}

/** 常用理由可以点选，也可以自己写。 */
@Composable fun ColumnScope.Reasons(common: List<String>, reason: String, many: Boolean, hint: String, change: (String) -> Unit) {
    val parts = reason.split("；").filter { it.isNotBlank() }
    common.forEach { t ->
        val on = t in parts
        Spread(Modifier.fillMaxWidth().clickable(role = Role.Checkbox) { change(if (!many) t else (if (on) parts - t else parts + t).joinToString("；")) }.semantics { selected = on }.padding(vertical = 5.dp, horizontal = 4.dp)) { Glyph(if (on) Glyph.Done else Glyph.Circle, 21.dp, if (on) palette.accent else palette.soft); Text(t) }
    }
    Field(reason, change, hint, Modifier.testTag("reason"), lines = 2..6)
}

@Composable private fun DecisionSheet(x: ReviewItem, allow: Boolean, model: AppModel, again: suspend () -> Unit, dismiss: () -> Unit) {
    var reason by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var sending by remember { mutableStateOf(false) }
    val common = when (x.kind) {
        ReviewKind.Lesson -> if (allow) listOf("内容准确，适合当前基础", "例子贴近我们的工作") else listOf("难度不合适", "例子需要修改", "有内容写错")
        ReviewKind.Original -> if (allow) listOf("内容准确，适合推送", "适合当前基础") else listOf("难度不合适", "内容过时", "有内容写错")
        ReviewKind.Translation -> if (allow) listOf("已对照原文，译文准确", "标记处与原文意思一致", "用词与团队习惯一致") else listOf("有漏译", "意思与原文不符", "术语不正确", "语句不通顺", "语气比原文绝对")
    }
    BottomSheet((if (allow) "通过" else "退回") + x.kind.thing, dismiss, locked = sending) {
        Group(if (allow) "通过的依据（必填）" else "退回的原因（必填）", error = error) { Reasons(common, reason, true, "也可以自己写") { reason = it } }
        Text((if (allow) "通过后进入每日文章的排期，到时会发布给团队。" else "退回后${x.kind.thing}不会被使用${if (x.autoPass == null) "" else "，已经推送的会马上撤下"}。") + "结论保存后不能修改。", style = Type.sub, color = palette.soft)
        Btn(if (allow) "确认通过" else "确认退回", Modifier.fillMaxWidth(), if (allow) Look.Strong else Look.Danger, enabled = reason.trim().length >= 2, busy = sending) {
            sending = true; error = null
            model.scope.launch {
                try {
                    val r = model.api.post<Said>("/content-review/audits/${x.auditId}/decision", Wire.body("decision" to if (allow) "allow" else "reject", "reason" to reason.trim().take(1000)))
                    again() // 先更新页面再收起，避免又看到“通过”按钮
                    model.toast = r.message
                    dismiss()
                    model.refresh(quiet = true)
                } catch (e: Exception) { error = model.handle(e, quiet = true) }
                sending = false
            }
        }
    }
}
