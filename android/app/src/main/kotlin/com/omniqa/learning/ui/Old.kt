package com.omniqa.learning.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.GradeForm
import com.omniqa.learning.core.OldPaper
import com.omniqa.learning.core.OldQueue
import com.omniqa.learning.core.OldResults
import com.omniqa.learning.core.OldTopic
import com.omniqa.learning.core.QuizDraft
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Wire
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.orNone
import com.omniqa.learning.core.points
import kotlinx.coroutines.launch

// 旧版学习中心留下的主题、资料和考核。

@Composable private fun StateTag(s: String) = Tag(OldTopic.label(s), if (s == "published") palette.good else if (s == "drafting") palette.soft else palette.accent)

@Composable fun OldTopicsPage() {
    val model = LocalModel.current
    val x = loaded(fresh = true) { model.api.get<List<OldTopic>>("/learning/topics") }
    var creating by remember { mutableStateOf(false) }
    Page("历史主题与考核", refresh = { x.again() }, actions = { IconBtn(Glyph.Plus, "新建主题") { creating = true } }) {
        state(x)
        val xs = x.value ?: return@Page
        if (xs.isEmpty()) block { Empty(Glyph.Archive, "还没有学习主题") }
        else rows(xs, "topic", { it.id }, 12.dp, { model.push(Route.OldTopicPage(it.id)) }) { t -> RowText(t.title, "${t.createdByName.orEmpty()}，${t.materialCount ?: 0} 份资料", t.description, Modifier.weight(1f)); t.latestAssessment?.let { StateTag(it.status) }; Chevron() }
    }
    if (creating) {
        var title by remember { mutableStateOf("") }
        var about by remember { mutableStateOf("") }
        var error by remember { mutableStateOf<String?>(null) }
        var busy by remember { mutableStateOf(false) }
        BottomSheet("新建学习主题", { creating = false }, locked = busy) {
            Group(error = error) { Field(title, { title = it }, "标题"); Field(about, { about = it }, "简介，可以不填", lines = 3..6) }
            Btn("创建", Modifier.fillMaxWidth(), enabled = title.isNotBlank(), busy = busy) {
                busy = true
                model.scope.launch {
                    try { val r = model.api.post<NewId>("/learning/topics", Wire.body("title" to title.trim(), "description" to about.trim())); model.toast = "主题已创建"; creating = false; model.push(Route.OldTopicPage(r.id)) } catch (e: Exception) { error = model.handle(e, quiet = true) }
                    busy = false
                }
            }
        }
    }
}

@Composable fun OldTopicView(id: Int) {
    val model = LocalModel.current
    val x = loaded(fresh = true) { model.api.get<OldTopic>("/learning/topics/$id") }
    var deleting by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val t = x.value
    Page(t?.title.orEmpty(), headed = true, refresh = { x.again() }, actions = { if (t != null) MenuBtn(Glyph.More, "更多操作") { Choice("删除主题", Glyph.Trash, danger = true) { deleting = true } } }) {
        state(x)
        if (t == null) return@Page
        block("head", 4.dp) {
            Text(t.title, Modifier.semantics { heading() }, style = Type.title)
            Text(t.createdByName.orEmpty(), style = Type.sub, color = palette.soft)
            t.description.filled?.let { Text(it, Modifier.padding(top = 8.dp), color = palette.soft) }
        }
        block("files") {
            SectionTitle("资料", modifier = Modifier.padding(bottom = 12.dp))
            if (t.materials.isNullOrEmpty()) Text("还没有资料", Modifier.padding(start = 4.dp, bottom = 12.dp), color = palette.soft)
            FileList(t.materials.orEmpty().map(::FileRef), "/learning/topics/$id/materials", limited = false) { x.again() }
        }
        val rounds = t.assessments.orEmpty()
        block("exam") { SectionTitle("考核") }
        rows(rounds, "round", { it.id }) { a ->
            val may = a.authorId == model.user?.id || model.user?.isAdmin == true
            RowText("第 ${a.roundNo} 轮", "${a.authorName.orEmpty()} 出题，${a.questionCount ?: 0} 题，${(a.totalScore ?: 0.0).points} 分", modifier = Modifier.weight(1f))
            when {
                a.status == "drafting" && may -> Btn("出题", small = true) { model.push(Route.OldEdit(id, a.id)) }
                a.status == "published" -> Btn("看成绩", look = Look.Soft, small = true) { model.push(Route.OldRank(a.id)) }
                a.status == "answering" && !may -> Btn("答题", small = true) { model.push(Route.OldTake(id, a.id)) }
                a.status in listOf("answering", "grading") && may -> Btn("批改", small = true) { model.push(Route.OldGrade(a.id)) }
                else -> StateTag(a.status)
            }
        }
        block("new", 14.dp) {
            if (rounds.isEmpty()) Text("还没有考核", Modifier.padding(start = 4.dp, bottom = 12.dp), color = palette.soft)
            if (rounds.any { it.status != "published" }) Text("有进行中的考核，公示后才能开始新一轮。", Modifier.padding(horizontal = 4.dp), style = Type.foot, color = palette.soft)
            else Btn("我来出题，开始新一轮", Modifier.fillMaxWidth(), Look.Soft, busy = busy) {
                busy = true
                model.scope.launch { try { model.push(Route.OldEdit(id, model.api.post<NewId>("/learning/topics/$id/assessments").id)) } catch (e: Exception) { model.handle(e); x.again() }; busy = false }
            }
        }
    }
    if (deleting) Ask("删除这个主题？", "该主题下的全部资料文件、考核题目与成绩记录会一并删除，且无法恢复。", "删除", { deleting = false }, danger = true) {
        model.scope.launch { if (model.act("主题已删除") { model.api.write("DELETE", "/learning/topics/$id") }) model.close(Route.OldTopicPage(id)) }
    }
}

@Composable fun OldTakePage(route: Route.OldTake) {
    val model = LocalModel.current
    val key = "old:${route.id}"
    Loader(loaded { model.api.get<OldPaper>("/learning/assessments/${route.id}/paper") }, "考核") { p ->
        val title = "第 ${p.roundNo ?: 1} 轮考核"
        if (p.alreadySubmitted != true && p.status == "answering" && p.questions.isNotEmpty()) Paper(title, null, p.questions.map { it.paper }, { model.form(key) ?: QuizDraft() }, { model.keep(it, key) }) { answers ->
            val out = p.questions.mapNotNull { q -> val a = answers[q.id ?: 0].orNone; if (a.isAnswered) "${q.id}" to q.reply(a) else null }.toMap()
            model.api.write("POST", "/learning/assessments/${route.id}/submit", Wire.body("answers" to out))
            model.keep<QuizDraft>(null, key)
            model.toast = "已交卷"
            model.close(route)
        } else Page(title, close = true) { block { Empty(Glyph.Medal, if (p.alreadySubmitted == true) "你已经交过卷" else "这次考核现在不能作答", "成绩公示后可以查看排行和解析") } }
    }
}

@Composable fun OldGradePage(id: Int) {
    val model = LocalModel.current
    var form by kept("form") { mutableStateOf(emptyMap<Int, GradeForm.Item>()) }
    val x = loaded {
        val d = model.api.get<OldQueue>("/learning/assessments/$id/grading-queue")
        form = d.items.associate { it.answerId to (form[it.answerId] ?: GradeForm.Item(if (it.graded) (it.currentScore ?: 0.0).points else "", it.comment.orEmpty())) }
        d
    }
    var busy by remember { mutableStateOf(false) }
    var finishing by remember { mutableStateOf(false) }
    val d = x.value
    Page("批改", "客观题由系统判分，这里只批改简答题。", refresh = { x.again() }, bottom = { Btn("完成批改并公示成绩", Modifier.page().padding(vertical = 10.dp), enabled = d != null, busy = busy) { finishing = true } }) {
        state(x)
        if (d == null) return@Page
        block("count", 4.dp) { Text("简答题共 ${d.totalShort} 份，还有 ${d.pendingCount} 份没批", Modifier.padding(horizontal = 4.dp), style = Type.sub, color = palette.soft) }
        if (d.items.isEmpty()) block { Empty(Glyph.Medal, "没有需要批改的简答题") }
        d.items.forEach { a ->
            block("a${a.answerId}", 14.dp) {
                Card {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        val f = form[a.answerId] ?: GradeForm.Item()
                        Spread { Text(a.userName, Modifier.weight(1f), style = Type.sub.semi()); Tag(if (a.graded) "已批" else "待批", if (a.graded) palette.good else palette.accent); Text("满分 ${a.maxScore.points}", style = Type.foot, color = palette.soft) }
                        Text(a.questionPrompt, style = Type.head)
                        Labeled("答案", a.response.orNone.display)
                        a.referenceAnswer?.takeIf { it.isAnswered }?.let { Labeled("参考答案", it.display) }
                        Spread { Text("得分", style = Type.sub, color = palette.soft); Field(f.score, { form = form + (a.answerId to f.copy(score = it)) }, "0–${a.maxScore.points}", Modifier.width(110.dp), keyboard = numberKeyboard, style = Type.head) }
                        Field(f.comment, { form = form + (a.answerId to f.copy(comment = it)) }, "批语，给 0 分时必填", lines = 1..4, style = Type.sub)
                        Btn("保存这一题", look = Look.Soft, small = true, enabled = !busy) {
                            val n = f.score.trim().toIntOrNull()
                            if (n == null || n < 0 || n > a.maxScore) { model.toast = "得分要填 0 到 ${a.maxScore.points} 的整数"; return@Btn }
                            busy = true
                            model.scope.launch { if (model.act("已保存") { model.api.write("POST", "/learning/answers/${a.answerId}/grade", Wire.body("score" to n, "comment" to f.comment.trim())) }) x.again(); busy = false }
                        }
                    }
                }
            }
        }
    }
    if (finishing) Ask("公示成绩？", "公示后所有人都能看到排行和逐题解析。", "公示", { finishing = false }) {
        busy = true
        model.scope.launch { if (model.act("成绩已公示") { model.api.write("POST", "/learning/assessments/$id/finalize") } && model.screen.route == Route.OldGrade(id)) model.replace(Route.OldRank(id)); busy = false }
    }
}

@Composable fun OldRankPage(id: Int) {
    val model = LocalModel.current
    val x = loaded { model.api.get<OldResults>("/learning/assessments/$id/results") }
    Page("考核成绩", refresh = { x.again() }) {
        state(x)
        val d = x.value ?: return@Page
        if (d.people.isEmpty()) block { Empty(Glyph.Medal, "没有人作答") }
        d.people.forEachIndexed { i, p ->
            block("p$i", 12.dp) {
                Card {
                    Spread { Text("${i + 1}", style = Type.title3, color = palette.soft); RowText(p.userName, "客观题 ${(p.objectiveScore ?: 0.0).points}，主观题 ${(p.subjectiveScore ?: 0.0).points}", modifier = Modifier.weight(1f)); Text("${(p.totalScore ?: 0.0).points} 分", style = Type.head) }
                    Fold("逐题解析") {
                        p.answers.forEachIndexed { k, a ->
                            val q = d.questions.firstOrNull { it.id == a.questionId }
                            HorizontalDivider(color = palette.line)
                            Spread { Text("第 ${k + 1} 题，${q?.kind?.label.orEmpty()}", Modifier.weight(1f), style = Type.foot, color = palette.soft); Text("${(a.score ?: 0.0).points} / ${(q?.score ?: 0.0).points} 分", style = Type.foot, color = palette.soft) }
                            Text(q?.prompt.orEmpty(), style = Type.head)
                            Labeled("作答", q?.display(a.response).orEmpty())
                            Labeled("正确答案", q?.display(q.answer).orEmpty())
                            a.graderComment.filled?.let { Labeled("批语", it) }
                        }
                    }
                }
            }
        }
        d.absent?.takeIf { it.isNotEmpty() }?.let { a -> block("absent", 14.dp) { Text("没有参加：" + a.joinToString("、") { it.userName }, Modifier.padding(horizontal = 4.dp), style = Type.foot, color = palette.soft) } }
    }
}
