package com.omniqa.learning.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.omniqa.learning.core.Answer
import com.omniqa.learning.core.ApiError
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.GradeForm
import com.omniqa.learning.core.Question
import com.omniqa.learning.core.QuestionKind
import com.omniqa.learning.core.Quiz
import com.omniqa.learning.core.QuizDraft
import com.omniqa.learning.core.QuizForm
import com.omniqa.learning.core.QuizResult
import com.omniqa.learning.core.QuizStats
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Sheet
import com.omniqa.learning.core.Tab
import com.omniqa.learning.core.When
import com.omniqa.learning.core.Wire
import com.omniqa.learning.core.attempt
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.letter
import com.omniqa.learning.core.orNone
import com.omniqa.learning.core.points
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** 自己出的进管理，交过卷的看成绩，其余的去作答。 */
fun AppModel.openQuiz(q: Quiz) = when {
    q.isCreator -> push(Route.Stats(q.id))
    q.mySubmission != null -> push(Route.Result(q.id))
    q.status == "open" -> push(Route.Take(q.id))
    else -> toast = "这场考试已经结束"
}

@Composable fun RowScope.QuizRow(q: Quiz, icon: Boolean = false) {
    val model = LocalModel.current
    val base = "${q.questionCount} 题，满分 ${q.totalPoints.points}"
    val mine = q.mySubmission
    if (icon) Lead(if (mine == null) Glyph.Exam else Glyph.Medal, if (mine == null) palette.accent else palette.good)
    @Composable fun text(note: String) = RowText(q.title, "$base · $note", modifier = Modifier.weight(1f))
    when {
        q.isCreator -> { text(if (q.status == "draft") "草稿，还没有开始" else if (q.status == "open") "答题中" else if (q.resultsReleased) "成绩已发布" else "已结束，等待批阅或发布"); Chip(if (q.status == "draft") "编辑" else "管理") }
        mine != null -> { text(if (q.resultsReleased) "成绩已发布" else "${When.text(mine.submittedAt)} 交卷，等待成绩"); val got = mine.totalScore; if (q.resultsReleased && got != null) Text("${got.points} 分", style = Type.head) else Chevron() }
        q.status == "open" -> { text("出题人 ${q.creatorName}"); Chip(if (q.id in model.draftIds) "继续" else "答题", true) }
        else -> text("已结束，未参加")
    }
}
@Composable fun Chip(text: String, strong: Boolean = false) = Text(text, Modifier.clip(CircleShape).background(if (strong) palette.accent else palette.accent.copy(alpha = 0.13f)).padding(horizontal = 15.dp, vertical = 7.dp), style = Type.sub.semi(), color = if (strong) palette.onAccent else palette.accent)

@Composable fun ExamPage() {
    val model = LocalModel.current
    var group by kept("group") { mutableIntStateOf(0) }
    val all = model.quizzes
    val shown = when (group) { 0 -> model.todo; 1 -> all.orEmpty().filter { !it.isCreator && (it.mySubmission != null || it.status == "closed") }; else -> all.orEmpty().filter { it.isCreator } }
    Page("考试", large = true, refresh = { model.refresh() }, actions = { SearchBtn(); IconBtn(Glyph.Plus, "出一份答题") { model.push(Route.EditQuiz(null, null)) } }) {
        block("group", 18.dp) { Segments(listOf(0 to "待完成", 1 to "已结束", 2 to "我出的"), group) { group = it } }
        if (all == null) item { Waiting() }
        else if (shown.isEmpty()) block("none", 0.dp) { Empty(Glyph.Exam, listOf("没有待完成的考试", "还没有参加过考试", "你还没有出过题")[group], listOf("新的答题活动开始后会显示在这里", "", "点右上角的加号出一份")[group]) }
        else rows(shown, "quiz", { it.id }, 18.dp, { model.openQuiz(it) }) { QuizRow(it) }
    }
}

// MARK: 作答

suspend fun AppModel.submit(q: Quiz, answers: Map<Int, Answer>, preview: Boolean) {
    api.write("POST", "/learning/quizzes/${q.id}/submissions", Wire.body("answers" to q.questions.orEmpty().map { mapOf("question_id" to it.id, "answer" to answers[it.id].orNone) }, "is_preview" to preview))
}

@Composable fun TakePage(id: Int) {
    val model = LocalModel.current
    val title = model.quizzes?.firstOrNull { it.id == id }?.title.orEmpty()
    Loader(loaded { model.api.get<Quiz>("/learning/quizzes/$id") }, title) { q ->
        val qs = q.questions.orEmpty()
        if (q.isTodo && qs.isNotEmpty()) Paper(q.title, q.description, qs, { model.draft(id) }, { model.save(it, id) }) { answers ->
            val said = try { model.submit(q, answers, false); "已交卷" } catch (e: ApiError) {
                // 已在别处交卷，或上次交卷成功但没收到回应
                if (e.status != 409 || attempt { model.api.get<Quiz>("/learning/quizzes/$id") }?.mySubmission == null) throw e
                "答卷已经提交过"
            }
            model.save(null, id)
            model.toast = said
            if (model.screen.route == Route.Take(id)) model.open(Route.Result(id), Tab.Exam)
            model.scope.launch { model.refresh(quiet = true) }
        } else {
            LaunchedEffect(Unit) { model.scope.launch { model.refresh(quiet = true) } }
            Page(q.title, close = true) { block { Empty(Glyph.Medal, if (q.mySubmission != null) "答卷已经提交过" else "这场考试现在不能作答") } }
        }
    }
}

/** 出题人试答一遍，检查题目和判分，不计入统计。 */
@Composable fun TryQuizPage(id: Int) {
    val model = LocalModel.current
    Loader(loaded {
        val q = model.api.get<Quiz>("/learning/quizzes/$id", mapOf("preview" to "true"))
        if (q.previewSubmissionId != null) model.api.write("DELETE", "/learning/quizzes/$id/preview")
        q
    }, "预览答题") { q ->
        val qs = q.questions.orEmpty()
        if (qs.isEmpty()) Page("预览答题", close = true) { block { Empty(Glyph.Exam, "还没有题目") } }
        else Paper("预览答题", q.description, qs, { QuizDraft() }, {}, "这是预览，只用来检查题目和判分，不计入统计。") { model.submit(q, it, true); model.toast = "预览答卷已提交，可以在答卷里检查判分"; model.close(Route.TryQuiz(id)) }
    }
}

/** 一屏一题，答题、出题人预览和历史考核共用。答案随时交给 keep 保存；send 成功后由调用方清掉草稿并离开。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable fun Paper(title: String, intro: String?, questions: List<Question>, start: () -> QuizDraft, keep: (QuizDraft) -> Unit, warning: String = "每人只能交卷一次，交卷后不能修改。", send: suspend (Map<Int, Answer>) -> Unit) {
    val model = LocalModel.current
    val focus = LocalFocusManager.current
    var draft by kept("draft") { mutableStateOf(start().fitted(questions)) }
    var sending by kept("sending") { mutableStateOf(false) }
    var card by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    val scroll = kept("scroll") { LazyListState() }
    val q = questions[draft.at]
    val missing = questions.indices.filter { !draft.answers[questions[it].id].orNone.isAnswered }
    val last = draft.at == questions.size - 1
    fun set(d: QuizDraft) { if (!sending) { draft = d; keep(d) } }
    fun go(i: Int) { if (i in questions.indices) { focus.clearFocus(); set(draft.copy(at = i)) } }
    fun answer(a: Answer) = set(draft.copy(answers = draft.answers + (q.id to a)))
    LaunchedEffect(draft.at) { scroll.scrollToItem(0) }
    GuardBack(sending) { model.toast = "正在交卷，请稍等" }
    fun submit() {
        if (sending) return
        sending = true
        model.scope.launch {
            try { send(draft.answers) } catch (e: Exception) { sending = false; keep(draft); if (e is ApiError && e.status == 0) model.toast = e.message + "。答案已保存在本机" else model.handle(e) }
        }
    }

    Page(title, close = true, state = scroll, actions = { IconBtn(Glyph.Grid, "答题卡") { focus.clearFocus(); card = true } }, bottom = {
        Spread(Modifier.page().padding(vertical = 10.dp)) {
            Btn("上一题", Modifier.weight(1f), Look.Plain, enabled = draft.at > 0 && !sending) { go(draft.at - 1) }
            Btn(if (last) "交卷" else "下一题", Modifier.weight(1.6f), busy = sending) { if (last) { focus.clearFocus(); confirming = true } else go(draft.at + 1) }
        }
    }) {
        block("progress", 6.dp) {
            Text("第 ${draft.at + 1} 题，共 ${questions.size} 题", style = Type.sub, color = palette.soft)
            LinearProgressIndicator({ (questions.size - missing.size) / questions.size.toFloat() }, Modifier.fillMaxWidth().padding(top = 8.dp).semantics { contentDescription = "已作答 ${questions.size - missing.size} 题，共 ${questions.size} 题" }, trackColor = palette.sunken, gapSize = 0.dp, drawStopIndicator = {})
        }
        if (draft.at == 0) intro.filled?.let { block("intro", 16.dp) { Text(it, style = Type.sub, color = palette.soft) } }
        block("q${q.id}", 20.dp) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Tag(q.kind.label, palette.accent); Tag("${q.score.points} 分") }
            Select { Text(q.prompt, Modifier.padding(top = 14.dp, bottom = 18.dp).semantics { heading() }, style = Type.title3) }
            val picks = draft.answers[q.id].orNone.picks
            if (q.kind.isChoice) {
                val multi = q.kind == QuestionKind.Multiple
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    q.options.forEachIndexed { i, o ->
                        val on = o in picks
                        Option(i, o, if (on) Mark.Picked else Mark.None, multi, modifier = Modifier.selectable(on, role = if (multi) Role.Checkbox else Role.RadioButton) { answer(if (multi) Answer.Picks(q.options.filter { (it == o) != (it in picks) }) else Answer.Text(o)) })
                    }
                }
                if (multi) Text("可选多项，全部选对才得分", Modifier.padding(top = 12.dp), style = Type.foot, color = palette.soft)
            } else {
                Field(picks.firstOrNull().orEmpty(), { answer(Answer.Text(it)) }, "在这里作答", lines = if (q.kind == QuestionKind.Short) 7..14 else 2..8, color = palette.surface)
                val hint = if (q.kind == QuestionKind.Short) "由出题人批阅" else when (q.fillGradingMode) { "match_any" -> "写出任意一个答案即可"; "match_count" -> "至少写出 ${q.matchCount ?: 1} 项，用逗号或换行隔开"; "exact" -> "需与答案完全一致"; else -> "" }
                if (hint.isNotEmpty()) Text(hint, Modifier.padding(top = 12.dp), style = Type.foot, color = palette.soft)
            }
        }
    }
    if (confirming) Ask("确认交卷？", (if (missing.isEmpty()) "" else "还有 ${missing.size} 题没有作答。") + warning, "交卷", { confirming = false }, if (missing.isEmpty()) "再看看" else "去补答", onNo = { missing.firstOrNull()?.let(::go) }) { submit() }
    if (card) BottomSheet("已答 ${questions.size - missing.size} / ${questions.size}", { card = false }) {
        FlowRow(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Arrangement.spacedBy(12.dp)) {
            questions.indices.forEach { i ->
                val done = i !in missing
                val shape = RoundedCornerShape(16.dp)
                Box(Modifier.size(54.dp).clip(shape).background(if (done) palette.accent else palette.sunken).then(if (i == draft.at) Modifier.border(2.dp, palette.text, shape) else Modifier).clickable(role = Role.Button) { card = false; go(i) }.semantics { contentDescription = "第 ${i + 1} 题，${if (done) "已答" else "未答"}" }, Alignment.Center) {
                    Text("${i + 1}", style = Type.head, color = if (done) palette.onAccent else palette.text)
                }
            }
        }
    }
}

enum class Mark { None, Picked, Right, Wrong }

@Composable fun Option(i: Int, text: String, mark: Mark = Mark.None, multi: Boolean = false, note: String = "", base: Color = palette.surface, modifier: Modifier = Modifier) {
    val tint = when (mark) { Mark.None -> palette.soft; Mark.Picked -> palette.accent; Mark.Right -> palette.good; Mark.Wrong -> palette.bad }
    val shape = RoundedCornerShape(20.dp)
    Row(Modifier.fillMaxWidth().clip(shape).background(if (mark == Mark.None) base else tint.copy(alpha = 0.12f)).then(if (mark == Mark.None) Modifier else Modifier.border(1.5.dp, tint, shape)).then(modifier).padding(15.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        Box(Modifier.size(30.dp).clip(RoundedCornerShape(if (multi) 9.dp else 15.dp)).background(if (mark == Mark.None) tint.copy(alpha = 0.13f) else tint), Alignment.Center) { Text(letter(i), style = Type.sub.bold(), color = if (mark == Mark.None) tint else palette.surface) }
        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) { Text(text); if (note.isNotEmpty()) Text(note, style = Type.foot, color = tint) }
    }
}

// MARK: 成绩

@Composable private fun Big(a: String, b: String) = Text(buildAnnotatedString { withStyle(SpanStyle(fontSize = 40.sp, fontWeight = FontWeight.Bold)) { append(a) }; append(" / $b") })

@Composable fun ResultPage(id: Int) {
    val model = LocalModel.current
    val x = loaded { model.api.get<QuizResult>("/learning/quizzes/$id/my-result") }
    LaunchedEffect(x.value) { if (x.value?.released == true) model.markSeen(id) }
    Page(model.quizzes?.firstOrNull { it.id == id }?.title ?: "成绩", refresh = { x.again() }) {
        state(x)
        val r = x.value ?: return@Page
        block("score", 8.dp) {
            if (!r.released) Notice(Glyph.Clock, "答卷已于${When.text(r.submittedAt)} 提交，成绩发布后会出现在“今日”。")
            else Card(pad = 20.dp) {
                val total = r.totalPoints ?: 0.0
                val got = r.score ?: 0.0
                Row(horizontalArrangement = Arrangement.spacedBy(22.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (total > 0) Box(Modifier.size(84.dp), Alignment.Center) { CircularProgressIndicator({ (got / total).toFloat().coerceIn(0f, 1f) }, Modifier.size(84.dp), strokeWidth = 9.dp, trackColor = palette.sunken, gapSize = 0.dp); Text("${(got / total * 100).roundToInt()}%", style = Type.head) }
                    Column { Big(got.points, "${total.points} 分"); Text("${r.answers.size} 题答对 ${r.answers.count { it.isCorrect == true }} 题" + if (r.showAnswers == true) "" else "，参考答案未公开", style = Type.sub, color = palette.soft) }
                }
            }
        }
        r.answers.forEachIndexed { i, a -> block("a$i", 14.dp) { AnswerCard(a, i, r.released, r.showAnswers == true) } }
    }
}

/** 一道题的作答情况。peer 为真时是批阅别人的答卷。 */
@Composable fun AnswerCard(a: QuizResult.Item, i: Int, released: Boolean, showRight: Boolean, peer: Boolean = false, extra: @Composable () -> Unit = {}) {
    val kind = QuestionKind.of(a.questionType)
    val mine = a.answer.orNone.picks
    val right = if (showRight) a.correctAnswers else null
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Spread {
                Text("第 ${a.position ?: (i + 1)} 题，${kind.label}", Modifier.weight(1f), style = Type.foot, color = palette.soft)
                val got = a.awardedScore ?: 0.0
                if (released) { if (a.isCorrect == true) Tag("答对", palette.good) else if (a.isCorrect == false) Tag(if (got > 0) "部分得分" else "答错", if (got > 0) palette.accent else palette.bad) }
                Text(if (released) "${got.points} / ${a.maxScore.points} 分" else "${a.maxScore.points} 分", style = Type.foot, color = palette.soft)
            }
            Text(a.prompt, style = Type.head)
            val options = a.options.orEmpty()
            if (options.isNotEmpty()) {
                options.forEachIndexed { k, o ->
                    val on = o in mine
                    val ok = right?.contains(o) == true
                    val wrong = on && !ok && (right != null || (released && kind == QuestionKind.Single && a.isCorrect == false))
                    Option(k, o, if (ok) Mark.Right else if (wrong) Mark.Wrong else if (on) Mark.Picked else Mark.None, kind == QuestionKind.Multiple, if (on) (if (peer) "选了这项" else "你选了这项") else if (ok) "参考答案" else "", palette.sunken.copy(alpha = 0.55f))
                }
                if (mine.isEmpty()) Text("未作答", style = Type.sub, color = palette.soft)
            } else { Labeled(if (peer) "答案" else "你的答案", a.answer.orNone.display); if (!right.isNullOrEmpty()) Labeled("参考答案", right.joinToString("；")) }
            if (!peer) a.reviewerComment.filled?.let { Labeled("批语", it) }
            extra()
        }
    }
}

// MARK: 出题人

private class Board(val quiz: Quiz, val stats: QuizStats?, val sheets: List<Sheet>)

/** 草稿时检查题目，开始后看进度、统计和答卷，结束后批阅、发布成绩。 */
@Composable fun StatsPage(id: Int) {
    val model = LocalModel.current
    val x = loaded(fresh = true) {
        coroutineScope {
            val q = model.api.get<Quiz>("/learning/quizzes/$id")
            if (!q.isCreator || q.status == "draft") return@coroutineScope Board(q, null, emptyList())
            val s = async { model.api.get<QuizStats>("/learning/quizzes/$id/stats") }
            Board(q, s.await(), model.api.get("/learning/quizzes/$id/submissions"))
        }
    }
    var tab by kept("tab") { mutableIntStateOf(0) }
    var asking by remember { mutableStateOf<String?>(null) }
    var linking by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    fun act(said: String, leave: Boolean = false, job: suspend () -> Unit) {
        if (busy) return
        busy = true
        model.scope.launch { if (model.act(said, job)) { if (leave) model.close(Route.Stats(id)) else x.again(); model.refresh(quiet = true) }; busy = false }
    }
    fun post(op: String, vararg body: Pair<String, Any?>): suspend () -> Unit = { model.api.write("POST", "/learning/quizzes/$id/$op", Wire.body(*body)) }
    val b = x.value
    val q = b?.quiz
    if (q != null && !q.isCreator) return Page(q.title) { block { Empty(Glyph.EyeOff, "只有出题人能查看") } }
    val wait = b?.sheets.orEmpty().filter { it.isPreview != true && !it.isGraded }
    Page(q?.title.orEmpty(), refresh = { x.again() }, actions = {
        if (q != null) MenuBtn(Glyph.More, "更多操作", enabled = !busy) {
            if (q.status == "draft") Choice("编辑题目", Glyph.Pencil) { model.push(Route.EditQuiz(id, null)) }
            if (q.status != "closed") Choice("预览答题", Glyph.Eye) { model.push(Route.TryQuiz(id)) }
            Choice("关联课程", Glyph.Link) { linking = true }
            if (q.status == "draft") Choice("删除草稿", Glyph.Trash, danger = true) { asking = "delete" }
        }
    }, bottom = if (q == null) null else { {
        Spread(Modifier.page().padding(vertical = 10.dp)) {
            val w = Modifier.weight(1f)
            when {
                q.status == "draft" -> { Btn("编辑题目", w, Look.Plain, enabled = !busy) { model.push(Route.EditQuiz(id, null)) }; Btn("开始答题", w, busy = busy) { asking = "start" } }
                q.status == "open" -> Btn("结束答题", w, Look.Danger, busy = busy) { asking = "close" }
                !q.resultsReleased && wait.isNotEmpty() -> Btn("批阅（还有 ${wait.size} 份）", w) { model.push(Route.Grade(id, wait[0].id)) }
                else -> Btn(if (q.resultsReleased) "重新设置成绩公布方式" else "发布成绩", w, if (q.resultsReleased) Look.Plain else Look.Strong, busy = busy) { asking = "release" }
            }
        }
    } }) {
        state(x)
        if (q == null) return@Page
        block("head", 6.dp) {
            Row { Tag(if (q.resultsReleased) "成绩已发布" else when (q.status) { "draft" -> "草稿"; "open" -> "答题中"; else -> "已结束" }, if (q.resultsReleased) palette.good else if (q.status == "open") palette.accent else palette.soft) }
            Text(q.title, Modifier.padding(top = 8.dp).semantics { heading() }, style = Type.title)
            Text("${q.questionCount} 题，满分 ${q.totalPoints.points}" + (model.contents.firstOrNull { it.id == q.contentId }?.let { " · 随课答题：${it.title}" } ?: ""), Modifier.padding(top = 4.dp), style = Type.sub, color = palette.soft)
            q.description.filled?.let { Text(it, Modifier.padding(top = 8.dp), color = palette.soft) }
        }
        val s = b.stats
        if (q.status == "draft") q.questions.orEmpty().forEachIndexed { i, a -> block("q$i", 14.dp) { QuestionCard(i + 1, a.questionType, a.prompt, "${a.score.points} 分", a.options, a.correctAnswers) } }
        else if (s != null) {
            block("progress", 18.dp) {
                Card(pad = 20.dp) {
                    val left = s.submittedCount - (s.gradedCount ?: 0)
                    Big("${s.submittedCount}", "${s.expectedCount} 人已交卷")
                    LinearProgressIndicator({ (s.submittedCount.toFloat() / maxOf(1, s.expectedCount)).coerceIn(0f, 1f) }, Modifier.fillMaxWidth().padding(vertical = 10.dp), trackColor = palette.sunken, gapSize = 0.dp, drawStopIndicator = {})
                    Text("已批阅 ${s.gradedCount ?: 0} 份" + if (left > 0) "，还有 $left 份待批" else "", style = Type.foot, color = palette.soft)
                }
            }
            block("tab", 16.dp) { Segments(listOf(0 to "题目统计", 1 to "答卷 ${s.submittedCount}"), tab) { tab = it } }
            if (tab == 1) {
                if (b.sheets.isEmpty()) block("none", 14.dp) { Card { Empty(Glyph.Exam, "还没有人交卷") } }
                else rows(b.sheets, "sheet", { it.id }, 14.dp, { model.push(Route.Grade(id, it.id)) }) { p ->
                    RowText(p.name, "${When.text(p.submittedAt)} 交卷" + if (p.isPreview == true) "，不计入统计" else "", modifier = Modifier.weight(1f))
                    if (p.isGraded) { Text("${(p.totalScore ?: 0.0).points} 分", style = Type.head); Chevron() } else Chip("批阅", true)
                }
            } else s.questions.forEachIndexed { i, a -> block("s$i", 14.dp) { QuestionCard(a.position ?: (i + 1), a.questionType, a.prompt, a.correctRate?.let { "正确率 ${it.points}%" } ?: if (a.answeredCount > 0) "待批阅" else "无人作答", a.options.orEmpty(), a.correctAnswers, a.answers) } }
        }
    }
    if (linking && q != null) PickSheet("关联课程", listOf(Pick<Int?>(null, "不关联", on = q.contentId == null)) + model.contents.map { Pick<Int?>(it.id, it.title, on = it.id == q.contentId) }, "", { linking = false }) { to ->
        if (to != q.contentId) act(if (to == null) "已解除关联" else "已关联") { model.api.write("PUT", "/learning/quizzes/$id/content", Wire.body("content_id" to to)) }
    }
    val no = { asking = null }
    when (asking) {
        "start" -> Ask("开始答题？", "开始后大家都能看到题目，题目不能再改。" + (model.contents.firstOrNull { it.id == q?.contentId && !it.published }?.let { "关联的“${it.title}”还没有发布：成员能答题，但看不到课程内容。" } ?: ""), "开始", no) { act("答题已开始", job = post("start")) }
        "close" -> Ask("结束答题？", "结束后没有交卷的人不能再提交。", "结束", no, danger = true) { act("答题已结束", job = post("close")) }
        "release" -> { var show by remember { mutableStateOf(true) }; Ask("发布成绩", "发布后每个人能看到自己的得分。", "发布", no, extra = { SwitchRow("同时公开参考答案", show) { show = it } }) { act("成绩已发布", job = post("release", "show_answers" to show)) } }
        "delete" -> Ask("删除这份草稿？", "删除后无法恢复。", "删除", no, danger = true) { act("已删除", leave = true) { model.api.write("DELETE", "/learning/quizzes/$id"); model.keep<QuizForm>(null, "quiz:$id") } }
    }
}

@Composable private fun QuestionCard(no: Int, type: String, prompt: String, note: String, options: List<String>, right: List<String>?, answers: List<QuizStats.Row> = emptyList()) {
    val kind = QuestionKind.of(type)
    Card {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Spread { Text("第 $no 题，${kind.label}", Modifier.weight(1f), style = Type.foot, color = palette.soft); Text(note, style = Type.foot, color = palette.soft) }
            Text(prompt, style = Type.head)
            if (options.isNotEmpty()) options.forEachIndexed { k, o -> Option(k, o, if (right?.contains(o) == true) Mark.Right else Mark.None, kind == QuestionKind.Multiple, if (answers.isEmpty()) "" else "${answers.count { o in it.answer.orNone.picks }} 人选", palette.sunken.copy(alpha = 0.55f)) }
            else if (!right.isNullOrEmpty()) Labeled("参考答案", right.joinToString("；"))
            if (answers.isNotEmpty()) Fold("${answers.size} 人的答案") {
                answers.forEach { a -> Spread { Text(a.username, style = Type.sub.semi()); Text(a.answer.orNone.display, Modifier.weight(1f), style = Type.sub); Tag(if (a.isCorrect == null) "待批" else if (a.isCorrect) "对" else "错", if (a.isCorrect == null) palette.soft else if (a.isCorrect) palette.good else palette.bad) } }
            }
        }
    }
}

/** 点开才展开的一段。 */
@Composable fun Fold(title: String, open: Boolean = false, content: @Composable () -> Unit) {
    var shown by remember { mutableStateOf(open) }
    Column {
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(role = Role.Button) { shown = !shown }.padding(vertical = 8.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) { Text(title, style = Type.sub.medium()); Glyph(if (shown) Glyph.Up else Glyph.Down, 17.dp, palette.soft) }
        AnimatedVisibility(shown) { Column(Modifier.padding(top = 6.dp), Arrangement.spacedBy(10.dp)) { content() } }
    }
}

/** 批阅一份答卷。客观题已自动判分，可以改；每题都要有分才能保存。 */
@Composable fun GradePage(route: Route.Grade) {
    val model = LocalModel.current
    val (quiz, id) = route
    val key = "grade:$id"
    var form by kept("form") { mutableStateOf(GradeForm()) }
    val x = loaded {
        val xs = model.api.get<List<Sheet>>("/learning/quizzes/$quiz/submissions")
        val old = model.form<GradeForm>(key)
        form = GradeForm(xs.firstOrNull { it.id == id }?.answers.orEmpty().associate { it.questionId to (old?.items?.get(it.questionId) ?: GradeForm.Item(it.awardedScore?.points ?: "", it.reviewerComment.orEmpty())) })
        xs
    }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val sheet = x.value?.firstOrNull { it.id == id }
    val next = x.value?.firstOrNull { it.id != id && it.isPreview != true && !it.isGraded }
    fun points(a: QuizResult.Item) = form.items[a.questionId]?.score?.trim()?.replace(',', '.')?.toDoubleOrNull()
    fun save(then: Int?) {
        val s = sheet ?: return
        error = s.answers.firstNotNullOfOrNull { a -> val p = points(a); if (p != null && p >= 0 && p <= a.maxScore) null else "第 ${a.position ?: 0} 题" + if (form.items[a.questionId]?.score.isNullOrBlank()) "还没有给分" else "的得分要在 0 到 ${a.maxScore.points} 之间" }
        if (error != null || busy) return
        busy = true
        model.scope.launch {
            try {
                model.api.write("PUT", "/learning/quizzes/$quiz/submissions/$id/grade", Wire.body("grades" to s.answers.map { mapOf("question_id" to it.questionId, "awarded_score" to (points(it) ?: 0.0), "reviewer_comment" to form.items[it.questionId]?.comment.filled?.trim()) }))
                model.keep<GradeForm>(null, key)
                model.toast = "批阅已保存"
                if (model.screen.route == route) { if (then != null) model.replace(Route.Grade(quiz, then)) else model.back() }
            } catch (e: Exception) { error = model.handle(e, quiet = true) }
            busy = false
        }
    }
    Page(sheet?.name.orEmpty(), bottom = if (sheet == null) null else { {
        Column(Modifier.page().padding(vertical = 10.dp), Arrangement.spacedBy(8.dp)) {
            error?.let { Text(it, style = Type.foot, color = palette.bad) }
            Spread { Btn("保存批阅", Modifier.weight(1f), if (next == null) Look.Strong else Look.Plain, busy = busy) { save(null) }; if (next != null) Btn("保存并批下一份", Modifier.weight(1.3f), busy = busy) { save(next.id) } }
        }
    } }) {
        state(x)
        if (x.value != null && sheet == null) block { Empty(Glyph.Folder, "答卷不存在") }
        if (sheet == null) return@Page
        block("head", 6.dp) {
            Text("${When.text(sheet.submittedAt)} 交卷" + if (sheet.isPreview == true) "，预览答卷不计入统计" else if (sheet.isGraded) "，已批阅" else "，待批阅", style = Type.sub, color = palette.soft)
            Big(sheet.answers.sumOf { points(it) ?: 0.0 }.points, "${sheet.answers.sumOf { it.maxScore }.points} 分")
        }
        sheet.answers.forEachIndexed { i, a ->
            block("a$i", 14.dp) {
                AnswerCard(a, i, false, true, peer = true) {
                    val f = form.items[a.questionId] ?: GradeForm.Item()
                    fun set(n: GradeForm.Item) { form = GradeForm(form.items + (a.questionId to n)); model.keep(form, key); error = null }
                    Spread {
                        Text("得分", style = Type.sub, color = palette.soft)
                        Field(f.score, { set(f.copy(score = it)) }, "第 ${a.position ?: (i + 1)} 题得分", Modifier.weight(1f), keyboard = numberKeyboard, style = Type.head)
                        listOf(0.0, a.maxScore / 2, a.maxScore).distinct().forEach { v -> Box(Modifier.clip(CircleShape).background(palette.accent.copy(alpha = 0.13f)).clickable(role = Role.Button) { set(f.copy(score = v.points)) }.semantics { contentDescription = "给 ${v.points} 分" }.padding(horizontal = 14.dp, vertical = 9.dp)) { Text(v.points, style = Type.sub.semi(), color = palette.accent) } }
                    }
                    Field(f.comment, { set(f.copy(comment = it)) }, "批语，可以不填", lines = 1..4, style = Type.sub)
                }
            }
        }
    }
}
