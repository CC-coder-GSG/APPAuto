package com.omniqa.learning.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.PushDay
import com.omniqa.learning.core.PushedPage
import com.omniqa.learning.core.QuestionForm
import com.omniqa.learning.core.QuestionKind
import com.omniqa.learning.core.QuizMaker
import com.omniqa.learning.core.QuizOrder
import com.omniqa.learning.core.QuizPicks
import com.omniqa.learning.core.QuizSources
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Tab
import com.omniqa.learning.core.Wire
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.letter
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** 推送过的文章：撤下、恢复，或改了再复核一次。 */
@Composable fun PushedList() = SteerGate("推送过的文章") { s ->
    val model = LocalModel.current
    val screen = LocalScreen.current
    val found = kept("found") { Paged<PushedPage.Pushed>(model) }
    var removing by remember { mutableStateOf<PushedPage.Pushed?>(null) }
    suspend fun load(more: Boolean = false) = found.load("all", more, { it.id }) { from -> val r = model.api.get<PushedPage>("/learning-steer/published", if (from > 0) mapOf("offset" to "$from") else emptyMap()); r.total to r.items }
    LaunchedEffect(Unit) { screen.scope.launch { load() } }
    Page("推送过的文章", "有问题的可以撤下或修改。撤下后读者马上看不到，不会自动换一篇补上。", refresh = { load() }) {
        paged(found, "all", "还没有推送过文章", Glyph.Send, { "更早的" }, { load() }, { load(true) }) { items ->
            rows(items, "pushed", { it.id }, 8.dp, { model.reading = emptyList(); model.push(Route.Read(it.articleId)) }) { x ->
                Column(Modifier.weight(1f), Arrangement.spacedBy(7.dp)) {
                    Text(x.title, style = Type.head.copy(textDecoration = if (x.withdrawn) TextDecoration.LineThrough else null), color = if (x.withdrawn) palette.soft else palette.text)
                    Text(listOfNotNull(PushDay.name(x.day), s.topic(x.topicId)?.name, x.source.filled).joinToString("\u00a0· "), style = Type.foot, color = palette.soft)
                    if (x.withdrawn && x.reason.filled != null) Text("${x.withdrawnBy.orEmpty()}：${x.reason}", style = Type.foot, color = palette.soft)
                    if (x.withdrawn || x.revision != null || x.isUnseen) Tags { if (x.withdrawn) Tag("已撤下", palette.bad); if (x.revision != null) Tag("有修改稿", palette.accent); if (x.isUnseen) Tag("没有人工复核") }
                }
                MenuBtn(Glyph.More, "处理：${x.title}", enabled = !model.steerBusy) {
                    x.editing?.let { id -> Choice(if (x.revision != null) "复核修改稿" else if (x.original == true) "查看复核记录" else "修改", Glyph.Pencil) { model.push(Route.Review(id)) } }
                    if (x.canRestore) Choice("恢复", Glyph.Undo) { model.scope.launch { model.steerWrite { model.api.write("POST", "/learning-steer/published/${x.id}/restore"); "已恢复，读者又能看到了" }; load() } }
                    if (!x.withdrawn) Choice("撤下", Glyph.EyeOff, danger = true) { removing = x }
                }
            }
        }
    }
    removing?.let { x ->
        var reason by remember { mutableStateOf("") }
        BottomSheet("撤下这篇文章", { removing = null }) {
            Group(x.title) { Reasons(listOf("译文意思不对", "内容过时", "不适合我们"), reason, false, "也可以自己写原因") { reason = it } }
            Text("读者马上看不到，以后可以恢复。", style = Type.sub, color = palette.soft)
            Btn("确认撤下", Modifier.fillMaxWidth(), Look.Danger, enabled = reason.trim().length >= 2, busy = model.steerBusy) {
                val b = Wire.body("reason" to reason.trim().take(200))
                model.scope.launch { if (model.steerWrite { model.api.write("POST", "/learning-steer/published/${x.id}/withdraw", b); "已撤下，读者看不到了" }) { removing = null; load() } }
            }
        }
    }
}

// MARK: AI 出题

/** 出过的题。没看过、没选用之前，其他人都看不到。 */
@Composable fun QuizSetsPage() {
    val model = LocalModel.current
    val x = loaded(fresh = true) { model.api.get<QuizMaker>("/learning-quiz-ai") }
    var creating by remember { mutableStateOf(false) }
    val m = x.value
    Page("AI 出题", "根据推送过的文章出题，每篇文章调用一次 AI。你逐题看过、选用后才会变成答题活动。建议等大家读完再开始答题。", refresh = { x.again() }, actions = { if (m?.supported == true && m.enabled == true) IconBtn(Glyph.Plus, "出一份题") { creating = true } }) {
        state(x)
        if (m == null) return@Page
        val bad = m.trouble
        if (m.waiting != null) block("power", 8.dp) { Group { PowerRow("AI 出题", "quiz", m.enabled == true, m::power) { x.again() } } }
        block("used", 8.dp) { if (bad != null) Notice(Glyph.Warn, bad + if (m.paused == null) "" else "。处理好以后，在没出成的那份里点“重新出题”继续") else Text("今天已调用 AI ${m.used ?: 0} / ${m.daily ?: 0} 次", Modifier.padding(horizontal = 4.dp), style = Type.foot, color = palette.soft) }
        val xs = m.items.orEmpty()
        if (xs.isNotEmpty()) rows(xs, "set", { it.id }, 14.dp, { model.push(Route.QuizSet(it.id)) }) { b -> Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) { RowText(b.title, b.progress); b.state.let { Tag(it.first, it.second.color) } }; Chevron() }
        else if (bad == null) block("none", 14.dp) { Empty(Glyph.Exam, "还没有出过题", "点右上角，先选几篇大家学过的文章") }
    }
    if (creating && m != null) OrderSheet(m) { creating = false }
}

@Composable private fun OrderSheet(maker: QuizMaker, dismiss: () -> Unit) {
    val model = LocalModel.current
    var order by remember { mutableStateOf(QuizOrder()) }
    var from by remember { mutableStateOf<QuizSources?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    suspend fun load() {
        if (loading) return
        loading = true
        try {
            val old = from?.items.orEmpty()
            val r = model.api.get<QuizSources>("/learning-quiz-ai/articles", mapOf("offset" to "${old.size}"))
            if (from == null) r.items.firstOrNull()?.let { if (order.title.isEmpty()) order = order.copy(title = QuizMaker.title(it.day)) }
            val had = old.map { it.id }.toSet()
            from = r.copy(items = old + r.items.filter { it.id !in had }); error = null
        } catch (e: Exception) { error = model.handle(e, quiet = true) }
        loading = false
    }
    LaunchedEffect(Unit) { load() }
    BottomSheet("出一份题", dismiss, locked = sending) {
        Group { Field(order.title, { order = order.copy(title = it) }, "名称") }
        PickRow("每篇出几道", listOf(1, 2, 3, 4, 5, 6, 8, 10).map { it to "$it 道" }, order.perArticle) { order = order.copy(perArticle = it) }
        Group("题型") { QuizMaker.kinds.forEach { (k, name) -> CheckRow(name, k in order.kinds) { order = order.copy(kinds = if (k in order.kinds) order.kinds - k else order.kinds + k) } } }
        Group("学过的文章", "每道题都要能在文章里找到依据，找不到的会自动去掉，所以可能比要求的少。", error) {
            val s = from
            if (s == null) { if (error == null) Waiting(90.dp) else Act("重试") { model.scope.launch { load() } } } else {
                if (s.items.isEmpty()) Text("还没有推送过文章，推送以后才能出题", color = palette.soft)
                s.items.forEach { a ->
                    val on = a.id in order.issues
                    CheckRow(a.title, on, "${PushDay.name(a.day)} · ${a.readCount ?: 0} / ${s.members} 人读完" + if ((a.questions ?: 0) > 0) " · 出过 ${a.questions} 道" else "") {
                        if (!on && order.issues.size >= 20) model.toast = "一次最多选 20 篇" else order = order.copy(issues = if (on) order.issues - a.id else order.issues + a.id)
                    }
                }
                if (s.items.size < s.total) Act("更早的文章", enabled = !loading) { model.scope.launch { load() } }
            }
        }
        Text(maker.trouble ?: maker.cost(order.issues.size), style = Type.sub, color = palette.soft)
        Btn("开始出题", Modifier.fillMaxWidth(), enabled = order.issues.isNotEmpty() && order.kinds.isNotEmpty() && order.title.isNotBlank() && maker.trouble == null, busy = sending) {
            sending = true; error = null
            val o = order.copy(title = order.title.trim().take(100), kinds = QuizMaker.kinds.map { it.first }.filter { it in order.kinds })
            model.scope.launch {
                try {
                    model.api.write("POST", "/learning-quiz-ai", o.body)
                    model.toast = "已开始出题，每篇一般一分钟内完成"
                    dismiss()
                    if (model.screen.route == Route.QuizSets) model.push(Route.QuizSet(o.setId))
                } catch (e: Exception) { error = model.handle(e, quiet = true) }
                sending = false
            }
        }
    }
}

/** 正在改的题；source 为空是自己加的，no 为 0 是新加。 */
private data class Fixing(val form: QuestionForm, val source: QuizMaker.Question?, val no: Int, val before: QuestionForm = form)

/** 逐题看：题干、选项、答案、解析和原文依据，勾选后导入为答题草稿。 */
@Composable fun QuizSetPage(id: String) {
    val model = LocalModel.current
    val screen = LocalScreen.current
    val key = "quizpicks:$id"
    val path = "/learning-quiz-ai/$id"
    var name by kept("name") { mutableStateOf("") }
    val x = loaded(fresh = true) { model.api.get<QuizMaker.Batch>(path).also { if (name.isEmpty()) name = it.title } }
    var picks by kept("picks") { mutableStateOf(model.form<QuizPicks>(key) ?: QuizPicks()) }
    var fixing by kept("fixing") { mutableStateOf<Fixing?>(null) }
    var busy by kept("busy") { mutableStateOf(false) }
    var retrying by remember { mutableStateOf(false) }
    var dropping by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    fun put(p: QuizPicks) { picks = p; model.keep(p.takeIf { it != QuizPicks() }, key) }
    fun act(said: String, job: suspend () -> Unit, done: suspend (Boolean) -> Unit) { if (busy) return; busy = true; model.scope.launch { val ok = model.act(said, job); busy = false; done(ok) } }
    val b = x.value
    LaunchedEffect(b) { if ((b?.waiting ?: 0) > 0) { delay(10_000); x.again() } } // 正在出题时隔一会儿看一次
    val f = fixing
    if (f != null) {
        val leave = { if (f.form == f.before) fixing = null else leaving = true }
        QuestionPage(f.form, false, f.no, f.no, own = true, change = { fixing = f.copy(form = it) }, back = leave) { put(picks.put(f.form, f.source)); fixing = null }
        if (leaving) Ask("放弃修改？", "这道题的改动还没有保存。", "放弃", { leaving = false }, danger = true) { fixing = null }
        return
    }
    if (b == null) return Loader(x) {}
    val open = b.quiz == null
    val all = b.all
    val rows = picks.rows(all)
    val no = rows.withIndex().associate { (i, r) -> r.id to i + 1 }
    val n = picks.used(all).size
    Page(b.title, headed = true, state = kept("scroll") { LazyListState() }, refresh = { x.again() }, actions = { if (open) MenuBtn(Glyph.More, "更多") { Choice("删除这次出的题", Glyph.Trash, danger = true) { dropping = true } } }, bottom = if (!open || rows.isEmpty()) null else { {
        Column(Modifier.page().padding(vertical = 10.dp), Arrangement.spacedBy(8.dp)) {
            Text("选用 $n 道，每道 10 分", Modifier.padding(horizontal = 4.dp), style = Type.foot, color = palette.soft)
            Btn("导入为草稿", Modifier.fillMaxWidth(), enabled = n > 0 && name.isNotBlank(), busy = busy) { act("已导入为草稿，开始之前其他人看不到", { model.api.write("POST", "$path/use", Wire.body("title" to name.trim().take(200), "questions" to picks.items(all))) }) { x.again(); model.refresh(quiet = true) } }
        }
    } }) {
        block("head", 4.dp) {
            Text(b.title, Modifier.semantics { heading() }, style = Type.title)
            Text(listOfNotNull(b.progress, b.readers).joinToString("\n"), Modifier.padding(top = 8.dp), style = Type.sub, color = palette.soft)
        }
        val q = b.quiz
        if (q != null) block("quiz", 14.dp) {
            val mine = q.creatorId == model.user?.id
            val draft = q.status == "draft"
            Notice(Glyph.Done, "已导入答题活动“${q.title}”" + (if (!draft) "" else if (mine) "，还没有开始" else "，只有导入的人能编辑和开始") + "。下面是导入前的内容，以答题活动里的为准", palette.good) { if (draft && mine) Btn("去编辑和开始", look = Look.Soft, small = true) { model.push(Route.EditQuiz(q.id, null)) } }
        } else if (b.failed > 0) block("failed", 14.dp) { Notice(Glyph.Warn, "${b.failed} 篇没有出成", palette.bad) { Btn("重新出题", look = Look.Soft, small = true, enabled = !busy) { retrying = true } } }
        @Composable fun card(r: QuizPicks.Row) = PickedCard(r, no[r.id] ?: 0, r.id !in picks.off, open, { put(picks.flip(r.id)) }, { fixing = Fixing(r.form, r.source, no[r.id] ?: 0) }, { put(picks.copy(edits = picks.edits - r.id)) }, { put(picks.remove(r.id)) })
        b.parts.orEmpty().forEach { p ->
            block("part-${p.callId}", 26.dp) {
                Column(Modifier.padding(horizontal = 4.dp), Arrangement.spacedBy(4.dp)) {
                    Text(p.title, style = Type.title3)
                    Text(p.said + if (p.rejected.isNullOrEmpty()) "" else "（${p.rejected.joinToString("、")}）", style = Type.foot, color = if (p.isBad) palette.bad else palette.soft)
                    if (p.withdrawn == true) Text("这篇文章已经撤下，题目请谨慎使用", style = Type.foot, color = palette.bad)
                }
            }
            p.questions.forEach { k -> rows.firstOrNull { it.id == "${k.id}" }?.let { r -> block("q-${r.id}", 12.dp) { card(r) } } }
        }
        val own = rows.filter { it.source == null }
        if (own.isNotEmpty()) block("own") { SectionTitle("自己加的题") }
        own.forEach { r -> block("q-${r.id}", 12.dp) { card(r) } }
        if (open) block("add", 16.dp) { Btn("加一道题", Modifier.fillMaxWidth(), Look.Soft, Glyph.Plus) { fixing = Fixing(QuestionForm(QuestionKind.Single), null, 0) } }
        if (open && rows.isNotEmpty()) block("name", 16.dp) { Group("答题活动名称") { Field(name, { name = it }, "名称") } }
    }
    if (retrying) Ask("重新出题？", "没有出成的 ${b.failed} 篇会重新出题，每篇再调用一次 AI。", "重新出题", { retrying = false }) { act("已重新排队", { model.api.write("POST", "$path/retry") }) { x.again() } }
    if (dropping) Ask("删除这次出的题？", "题目会一起删除，不能恢复。", "删除", { dropping = false }, danger = true) { act("已删除", { model.api.write("DELETE", path) }) { ok -> if (ok) { model.keep<QuizPicks>(null, key); model.close(screen.route) } } }
}

@Composable private fun PickedCard(r: QuizPicks.Row, no: Int, on: Boolean, open: Boolean, flip: () -> Unit, edit: () -> Unit, undo: () -> Unit, drop: () -> Unit) = Card {
    val q = r.form
    val choice = q.kind.isChoice
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Spread {
            Text("$no. ${q.kind.label}" + if (r.edited) "，已修改" else "", Modifier.weight(1f), style = Type.foot, color = palette.soft)
            if (open) Spread(Modifier.clickable(role = Role.Checkbox, onClick = flip).semantics(true) { contentDescription = "第 $no 题，${if (on) "已选用" else "不用"}" }.padding(4.dp)) { val t = if (on) palette.accent else palette.soft; Glyph(if (on) Glyph.Done else Glyph.Circle, 20.dp, t); Text(if (on) "已选用" else "不用", style = Type.sub, color = t) }
        }
        Column(Modifier.alpha(if (on || !open) 1f else 0.45f), Arrangement.spacedBy(10.dp)) {
            Text(q.prompt.trim(), style = Type.head)
            if (choice) q.filledOptions.forEachIndexed { i, o ->
                val t = if (o.right) palette.good else palette.text
                Spread { Text(letter(i), color = if (o.right) t else palette.soft); Text(o.text, Modifier.weight(1f), color = t, style = if (o.right) Type.body.semi() else Type.body); if (o.right) Glyph(Glyph.Check, 18.dp, t) }
            } else Labeled("参考答案", q.filledRefs.joinToString("、"))
            r.source?.explanation.filled?.let { Labeled("解析", it) }
            r.source?.evidence.filled?.let { Labeled("依据", it) }
            if (r.edited) Text("解析和依据是按 AI 的原题写的", style = Type.foot, color = palette.soft)
        }
        if (open) Spread { Act("修改", Modifier.semantics { contentDescription = "修改第 $no 题" }, onClick = edit); if (r.edited) Act("还原", onClick = undo); if (r.source == null) Act("删除", tint = palette.bad, onClick = drop) }
    }
}
