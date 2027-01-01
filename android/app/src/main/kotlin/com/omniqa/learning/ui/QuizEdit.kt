package com.omniqa.learning.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.ApiError
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.OldQuestion
import com.omniqa.learning.core.QuestionForm
import com.omniqa.learning.core.QuestionKind
import com.omniqa.learning.core.Quiz
import com.omniqa.learning.core.QuizForm
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Screen
import com.omniqa.learning.core.Tab
import com.omniqa.learning.core.Wire
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.letter
import com.omniqa.learning.core.points
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import java.util.UUID

@Serializable private data class OldPaperEdit(val roundNo: Int? = null, val status: String? = null, val questions: List<OldQuestion> = emptyList())

/** 正在编辑的一份题目。随写随存在本机，保存成功或放弃后清除。 */
private class Editing(val model: AppModel, val route: Route) {
    val quiz = route as? Route.EditQuiz
    val assess = (route as? Route.OldEdit)?.id
    val isOld get() = assess != null
    val key = if (assess != null) "assess:$assess" else "quiz:${quiz?.id ?: 0}"
    var form by mutableStateOf(QuizForm()); private set
    var round = 1
    /** restored 恢复了本机内容；moved 恢复了，但服务端那份也改过。 */
    var note by mutableStateOf<String?>(null)
    /** 正在改的那道题，为空是题目列表。 */
    var at by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    private var clean = QuizForm()

    fun set(f: QuizForm) { form = f; model.keep(f.takeIf { it != clean }, key) }
    fun put(q: QuestionForm) = set(form.copy(questions = form.questions.map { if (it.id == q.id) q else it }))
    fun add(k: QuestionKind) { val q = QuestionForm(k); set(form.copy(questions = form.questions + q)); at = q.id }
    fun drop() { clean.let { form = it; model.keep<QuizForm>(null, key) }; note = null }

    suspend fun load(): Editing {
        var f = QuizForm(contentId = quiz?.content)
        val id = quiz?.id
        if (assess != null) {
            val a = model.api.get<OldPaperEdit>("/learning/assessments/$assess/edit")
            if (a.status != null && a.status != "drafting") throw ApiError(-1, "已经发布的考核不能再编辑")
            round = a.roundNo ?: 1
            f = f.copy(questions = a.questions.map { QuestionForm.of(it) })
        } else if (id != null) {
            val q = model.api.get<Quiz>("/learning/quizzes/$id")
            if (!q.isCreator || q.status != "draft") throw ApiError(-1, "已经开始的答题不能再编辑")
            f = QuizForm(q.title, q.description.orEmpty(), q.contentId, q.questions.orEmpty().map { QuestionForm.of(it) })
        }
        f = f.copy(base = print(f))
        clean = f; form = f
        val old = model.form<QuizForm>(key)
        if (old != null && (old.title != f.title || old.description != f.description || old.contentId != f.contentId || print(old) != f.base)) { form = old; note = if (old.base == f.base) "restored" else "moved" }
        return this
    }
    /** 题目内容的指纹，不含本机的临时编号。 */
    private fun print(f: QuizForm) = f.questions.map { if (isOld) it.oldBody.body else it.body }.toString()

    fun check(): Boolean {
        error = if (!isOld && form.title.isBlank()) "请填写标题" else if (form.questions.isEmpty()) "请至少添加一道题目" else form.questions.withIndex().firstNotNullOfOrNull { (i, q) -> q.lack(isOld)?.let { "第 ${i + 1} 题：$it" } }
        error?.let { model.toast = it }
        return error == null
    }
    suspend fun save(): Int? {
        if (busy || !check()) return null
        busy = true
        try {
            val sent = form
            val id = if (assess != null) { model.api.write("PUT", "/learning/assessments/$assess/questions", Wire.body("questions" to sent.questions.map { it.oldBody.body })); assess }
            else {
                val body = Wire.body("title" to sent.title.trim(), "description" to sent.description.filled?.trim(), "content_id" to sent.contentId, "questions" to sent.questions.map { it.body })
                model.api.decode<NewId>(model.api.write(if (quiz?.id == null) "POST" else "PUT", "/learning/quizzes" + (quiz?.id?.let { "/$it" } ?: ""), body)).id
            }
            clean = sent
            model.keep<QuizForm>(null, key)
            return id
        } catch (e: Exception) { error = model.handle(e); return null } finally { busy = false }
    }
    fun finish(said: String, id: Int) {
        model.toast = said
        if (model.screen.route == route) { if (quiz != null && quiz.id == null) model.open(Route.Stats(id), Tab.Exam) else model.back() }
        model.scope.launch { model.refresh(quiet = true) }
    }
}

@Composable fun EditQuizPage(route: Route) {
    val model = LocalModel.current
    Loader(loaded { Editing(model, route).load() }, "编辑答题") { e ->
        val i = e.form.questions.indexOfFirst { it.id == e.at }
        GuardBack(e.busy) { model.toast = "正在保存，请稍等" }
        if (i >= 0) QuestionPage(e.form.questions[i], e.isOld, i + 1, e.form.questions.size, change = e::put, back = { e.at = null }) { next ->
            if (!next) e.at = null else if (i + 1 < e.form.questions.size) e.at = e.form.questions[i + 1].id else e.add(e.form.questions[i].kind)
        } else Outline(e)
    }
}

@Composable private fun Outline(e: Editing) {
    val model = LocalModel.current
    val f = e.form
    var dropping by remember { mutableStateOf(false) }
    var linking by remember { mutableStateOf(false) }
    var releasing by remember { mutableStateOf(false) }
    fun save() = model.scope.launch { e.save()?.let { e.finish("题目已保存，开始前其他人看不到", it) } }
    Page(if (e.isOld) "出题（第 ${e.round} 轮）" else if (e.quiz?.id == null) "新建答题" else "编辑答题", close = true, actions = { Btn("保存", Modifier.padding(end = 8.dp), small = true, busy = e.busy) { save() } }, bottom = if (!e.isOld) null else { {
        Btn("发布答题", Modifier.page().padding(vertical = 10.dp), busy = e.busy) { if (e.check()) releasing = true }
    } }) {
        e.note?.let { n -> block("note", 8.dp) { if (n == "moved") Restored("这份题目在别处改过，下面是你本机没保存的内容。继续保存会覆盖那边的修改。", true, "用最新的") { dropping = true } else Restored("已恢复上次没保存的内容") { dropping = true } } }
        if (!e.isOld) block("main", 12.dp) {
            Group(error = e.error) {
                Field(f.title, { e.set(f.copy(title = it)) }, "标题")
                Field(f.description, { e.set(f.copy(description = it)) }, "说明，答题前显示给大家看", lines = 2..5)
                Spread(Modifier.fillMaxWidth().clickable(role = Role.Button) { linking = true }.padding(vertical = 6.dp, horizontal = 4.dp)) { Text("关联课程"); Text(model.contents.firstOrNull { it.id == f.contentId }?.title ?: "不关联", Modifier.weight(1f), color = palette.soft, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.End); Chevron() }
            }
        } else e.error?.let { block("error", 8.dp) { Text(it, style = Type.sub, color = palette.bad) } }
        block("count", 22.dp) { SectionTitle("${f.questions.size} 题，共 ${f.total.points} 分") }
        rows(f.questions, "q", { it.id }, click = { e.at = it.id }) { q ->
            val i = f.questions.indexOf(q)
            val lack = q.lack(e.isOld)
            Text("${i + 1}", Modifier.widthIn(min = 20.dp), style = Type.head, color = palette.soft)
            Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
                Text(q.prompt.filled ?: "还没有填写题干", maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("${q.kind.label}，${(q.points ?: 0.0).points} 分" + (lack?.let { "，$it" } ?: ""), style = Type.foot, color = if (lack == null) palette.soft else palette.bad)
            }
            MenuBtn(Glyph.More, "第 ${i + 1} 题的操作") {
                fun move(to: Int) = e.set(f.copy(questions = f.questions.toMutableList().apply { add(to, removeAt(i)) }))
                if (i > 0) Choice("上移", Glyph.Up) { move(i - 1) }
                if (i < f.questions.size - 1) Choice("下移", Glyph.Down) { move(i + 1) }
                Choice("复制一份", Glyph.Copy) { e.set(f.copy(questions = f.questions.toMutableList().apply { add(i + 1, q.copy(id = UUID.randomUUID().toString())) })) }
                Choice("删除", Glyph.Trash, danger = true) { e.set(f.copy(questions = f.questions - q)) }
            }
        }
        block("add", 14.dp) {
            var open by remember { mutableStateOf(false) }
            Btn("添加题目", Modifier.fillMaxWidth(), Look.Soft, Glyph.Plus) { open = true }
            Menu(open, { open = false }) { QuestionKind.entries.filter { e.isOld || it != QuestionKind.Judge }.forEach { k -> Choice(k.label) { e.add(k) } } }
        }
    }
    if (dropping) Ask("放弃本机的修改？", "没保存的题目会被清除。", "放弃", { dropping = false }, danger = true) { e.drop() }
    if (linking) PickSheet("关联课程", listOf(Pick<Int?>(null, "不关联", on = f.contentId == null)) + model.contents.map { Pick<Int?>(it.id, it.title, on = it.id == f.contentId) }, "", { linking = false }) { e.set(f.copy(contentId = it)) }
    if (releasing) Ask("发布答题？", "发布后题目不能再改，其余成员会收到答题通知。", "发布", { releasing = false }) {
        model.scope.launch { val a = e.save() ?: return@launch; if (model.act(null) { model.api.write("POST", "/learning/assessments/$a/publish") }) e.finish("已发布，成员可以开始答题", a) }
    }
}

/** 改一道题。own 是 AI 出题导入前改题：没有分值和批改方式，这些导入后再定。done 为真是下一题（最后一题时再加一题）。 */
@Composable fun QuestionPage(f: QuestionForm, old: Boolean, no: Int, count: Int, own: Boolean = false, change: (QuestionForm) -> Unit, back: () -> Unit, done: (Boolean) -> Unit) {
    var error by remember(f.id) { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    val scroll = remember(f.id) { LazyListState() }
    fun finish(next: Boolean) { error = if (own) f.lackOwn else f.lack(old); if (error == null) done(next) }
    LaunchedEffect(f.id) { if (f.prompt.isEmpty()) runCatching { focus.requestFocus() } }
    LaunchedEffect(error) { if (error != null) scroll.animateScrollToItem(0) }
    androidx.activity.compose.BackHandler { back() }
    Page(if (own && no == 0) "加一道题" else "第 $no 题" + if (own) "" else "，共 $count 题", onBack = back, state = scroll, bottom = {
        Spread(Modifier.page().padding(vertical = 10.dp)) {
            if (!own) Btn(if (no < count) "下一题" else "再加一题", Modifier.weight(1f), Look.Plain) { finish(true) }
            Btn(if (own) "保存这道题" else "完成", Modifier.weight(1f)) { finish(false) }
        }
    }) {
        error?.let { block("error", 6.dp) { Text(it, Modifier.testTag("error"), style = Type.sub, color = palette.bad) } }
        block("kind", 10.dp) {
            Group {
                val kinds = listOf(QuestionKind.Single, QuestionKind.Multiple, QuestionKind.Fill) + (if (own) emptyList() else listOf(QuestionKind.Short)) + (if (old) listOf(QuestionKind.Judge) else emptyList())
                Segments(kinds.map { it to it.label.removeSuffix("题") }, f.kind) { change(f.change(it)) }
                if (!own) Spread { Text("分值", Modifier.weight(1f).padding(start = 4.dp)); Field(f.score, { change(f.copy(score = it)) }, "分值", Modifier.width(110.dp), keyboard = numberKeyboard) }
            }
        }
        block("prompt", 20.dp) {
            Group("题干", if (f.kind == QuestionKind.Short && !old) "简答题交卷后由你批阅。" else null) {
                Field(f.prompt, { change(f.copy(prompt = it)) }, "题干", Modifier.focusRequester(focus), lines = 3..12)
                if (f.kind == QuestionKind.Fill) Act("在题干里加一个填空位") { change(f.copy(prompt = f.prompt + " ______ ")) }
            }
        }
        if (f.kind.isChoice) block("options", 20.dp) {
            val one = f.kind == QuestionKind.Single
            Group(if (one) "选项，点圆圈设为正确答案" else "选项，勾选所有正确答案", "没写内容的选项不会保存。") {
                f.options.forEachIndexed { i, o ->
                    Spread {
                        IconBtn(if (o.right) Glyph.Done else if (one) Glyph.Circle else Glyph.Square, "${letter(i)} 设为正确答案", Modifier.semantics { selected = o.right }, tint = if (o.right) palette.good else palette.soft) { change(f.setRight(o.id)) }
                        Field(o.text, { t -> change(f.copy(options = f.options.map { if (it.id == o.id) it.copy(text = t) else it })) }, "选项 ${letter(i)}", Modifier.weight(1f), lines = 1..6)
                        if (f.options.size > 2) IconBtn(Glyph.Close, "删除选项 ${letter(i)}", tint = palette.soft, size = 18.dp) { change(f.copy(options = f.options - o)) }
                    }
                }
                Act("添加选项") { change(f.copy(options = f.options + QuestionForm.Option())) }
            }
        }
        if (f.kind == QuestionKind.Judge) block("judge", 20.dp) { Group("正确答案") { Segments(listOf(true to "对", false to "错"), f.yes) { change(f.copy(yes = it)) } } }
        if (f.kind == QuestionKind.Fill) {
            block("refs", 20.dp) {
                Group("参考答案", if (old || own) "写出任意一个即得分。" else null) {
                    f.refs.forEach { r ->
                        Spread { Field(r.text, { t -> change(f.copy(refs = f.refs.map { if (it.id == r.id) it.copy(text = t) else it })) }, "参考答案", Modifier.weight(1f), lines = 1..4); if (f.refs.size > 1) IconBtn(Glyph.Close, "删除参考答案", tint = palette.soft, size = 18.dp) { change(f.copy(refs = f.refs - r)) } }
                    }
                    Act("添加参考答案") { change(f.copy(refs = f.refs + QuestionForm.Ref())) }
                }
            }
            if (!old && !own) block("mode", 20.dp) {
                Group("批改", "多个空位写在同一个答案框里，不逐个计分。") {
                    QuestionForm.modes.forEach { (k, name, hint) ->
                        Spread(Modifier.fillMaxWidth().clickable(role = Role.RadioButton) { change(f.copy(mode = k)) }.semantics { selected = f.mode == k }.padding(vertical = 4.dp)) { Glyph(if (f.mode == k) Glyph.Done else Glyph.Circle, 21.dp, if (f.mode == k) palette.accent else palette.soft); RowText(name, if (f.mode == k) hint else "", modifier = Modifier.weight(1f)) }
                    }
                    if (f.mode == "match_count") Spread { Text("至少写出几个", Modifier.weight(1f)); Field(f.count, { change(f.copy(count = it)) }, "个数", Modifier.width(90.dp), keyboard = numberKeyboard) }
                }
            }
        }
        if (f.kind == QuestionKind.Short && old) block("short", 20.dp) { Group("参考答案") { Field(f.refs.firstOrNull()?.text.orEmpty(), { change(f.copy(refs = listOf(QuestionForm.Ref(it)))) }, "只给你批改时看，可以不填", lines = 2..8) } }
    }
}
