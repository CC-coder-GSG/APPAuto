package com.omniqa.learning.core

import kotlinx.serialization.Serializable
import java.util.UUID

private fun newId() = UUID.randomUUID().toString()

/** 出题时的一道题。答题活动和历史考核共用，历史考核多一种判断题。规则与网页端、iOS 一致。 */
@Serializable data class QuestionForm(
    val kind: QuestionKind, val prompt: String = "", val score: String = if (kind == QuestionKind.Short) "5" else "2", val options: List<Option> = List(4) { Option() }, val refs: List<Ref> = listOf(Ref()),
    val mode: String = "exact", val count: String = "1", val yes: Boolean = true, val id: String = newId(),
) {
    @Serializable data class Option(val text: String = "", val right: Boolean = false, val id: String = newId())
    @Serializable data class Ref(val text: String = "", val id: String = newId())

    val filledOptions get() = options.filter { it.text.isNotBlank() }.map { it.copy(text = it.text.trim()) }
    val filledRefs get() = refs.mapNotNull { it.text.filled?.trim() }
    val points get() = score.trim().replace(',', '.').toDoubleOrNull()

    /** 还差什么，填完整返回空。 */
    fun lack(old: Boolean = false): String? {
        if (prompt.isBlank()) return "请填写题干"
        val p = points
        if (p == null || p <= 0 || p > 10000) return "分值必须大于 0 且不超过 10000"
        if (old && p != Math.rint(p)) return "分值要填整数"
        if (kind.isChoice) {
            val xs = filledOptions.map { it.text }
            val right = options.filter { it.right }
            if (xs.size < 2) return "至少要有两个选项"
            if (xs.toSet().size != xs.size) return "选项内容不能重复"
            if (right.any { it.text.isBlank() }) return "正确答案的内容还没有填写"
            if (right.isEmpty()) return "请选择正确答案"
            if (kind == QuestionKind.Single && right.size > 1) return "单选题只能有一个正确答案"
        }
        if (kind == QuestionKind.Fill) {
            if (filledRefs.isEmpty()) return "请填写参考答案"
            if (filledRefs.toSet().size != filledRefs.size) return "参考答案不能重复"
            if (mode == "match_count" && (count.trim().toIntOrNull() ?: 0) !in 1..filledRefs.size) return "匹配数量必须是正整数，且不能超过参考答案数量"
        }
        return null
    }

    fun setRight(id: String) = copy(options = options.map { o -> if (o.id == id) o.copy(right = kind == QuestionKind.Single || !o.right) else if (kind == QuestionKind.Single) o.copy(right = false) else o })
    fun change(to: QuestionKind): QuestionForm {
        val first = options.firstOrNull { it.right }?.id
        return copy(kind = to, options = if (to == QuestionKind.Single && first != null) options.map { it.copy(right = it.id == first) } else options)
    }

    // 答题活动

    private val sentOptions get() = if (kind.isChoice) filledOptions.map { it.text } else emptyList()
    private val sentAnswers get() = if (kind.isChoice) filledOptions.filter { it.right }.map { it.text } else if (kind == QuestionKind.Fill) filledRefs else emptyList()
    val body get() = Wire.body(
        "question_type" to kind.key, "prompt" to prompt.trim(), "score" to (points ?: 0.0), "options" to sentOptions, "correct_answers" to sentAnswers,
        "fill_grading_mode" to if (kind == QuestionKind.Fill) mode else null, "match_count" to if (kind == QuestionKind.Fill && mode == "match_count") count.trim().toIntOrNull() ?: 1 else 1,
    )

    // AI 出题

    fun own(id: Int? = null) = Wire.body(*listOfNotNull(id?.let { "id" to it }, "kind" to kind.key, "prompt" to prompt.trim(), "options" to sentOptions, "answers" to sentAnswers).toTypedArray())
    /** AI 出题里改题、加题时还差什么。 */
    val lackOwn: String? get() {
        lack()?.let { return it }
        if (kind == QuestionKind.Multiple && filledOptions.count { it.right } < 2) return "多选题至少要有两个正确答案，只有一个请改成单选题"
        if (prompt.trim().length > 2000) return "题目最多 2000 字"
        if (kind.isChoice && filledOptions.size > 10) return "最多 10 个选项"
        if (kind == QuestionKind.Fill && filledRefs.size > 20) return "参考答案最多 20 个"
        return if ((filledOptions.map { it.text } + filledRefs).any { it.length > 500 }) "每个选项和答案最多 500 字" else null
    }

    // 历史考核

    val oldBody: OldQuestion get() {
        val o = filledOptions.mapIndexed { i, x -> Triple(letter(i), x.text, x.right) }
        val right = o.filter { it.third }.map { it.first }
        val answer = when (kind) {
            QuestionKind.Single -> right.firstOrNull()?.let { Answer.Text(it) } ?: Answer.None
            QuestionKind.Multiple -> Answer.Picks(right)
            QuestionKind.Judge -> Answer.Text(yes.toString())
            QuestionKind.Fill -> Answer.Picks(filledRefs)
            QuestionKind.Short -> Answer.Text(refs.firstOrNull()?.text?.trim().orEmpty())
        }
        return OldQuestion(null, OldQuestion.kinds.entries.first { it.value == kind }.key, prompt.trim(), points ?: 0.0, if (kind.isChoice) o.map { OldQuestion.Option(it.first, it.second) } else null, answer)
    }

    companion object {
        /** 填空批改方式：键、名称、说明。 */
        val modes = listOf(
            Triple("exact", "必须一字不差", "与任一参考答案完全一致才得分"),
            Triple("contains", "包含答案即可", "连续包含任一参考答案即得分，不区分英文大小写"),
            Triple("normalized", "忽略标点和空格", "去掉空白、标点并统一全半角和大小写后，与任一参考答案一致即得分"),
            Triple("match_any", "写出任意一个", "可以写多个，用换行、逗号或分号隔开，命中任一参考答案即得分"),
            Triple("match_count", "写出指定个数", "可以写多个，用换行、逗号或分号隔开，命中指定数量的不同参考答案才得分"),
        )
        private fun fresh(n: Int = 4) = List(n) { Option() }

        fun of(q: Question): QuestionForm {
            val right = q.correctAnswers.orEmpty()
            return QuestionForm(
                q.kind, q.prompt, q.score.points, if (q.options.isEmpty()) fresh() else q.options.map { Option(it, it in right) },
                if (q.kind == QuestionKind.Fill && right.isNotEmpty()) right.map { Ref(it) } else listOf(Ref()), q.fillGradingMode ?: "exact", "${q.matchCount ?: 1}",
            )
        }
        fun of(q: QuizMaker.Question) = QuestionForm(
            QuestionKind.entries.firstOrNull { it.key == q.kind } ?: QuestionKind.Single, q.prompt,
            options = if (q.options.isEmpty()) fresh() else q.options.map { Option(it, it in q.answers) }, refs = if (q.options.isEmpty() && q.answers.isNotEmpty()) q.answers.map { Ref(it) } else listOf(Ref()),
        )
        fun of(q: OldQuestion): QuestionForm {
            val right = q.answer.orNone.picks
            return QuestionForm(
                q.kind, q.prompt, q.score.points, if (q.options.isNullOrEmpty()) fresh() else q.options.map { Option(it.text, it.key in right) },
                if ((q.kind == QuestionKind.Fill || q.kind == QuestionKind.Short) && right.isNotEmpty()) right.map { Ref(it) } else listOf(Ref()), yes = right.firstOrNull()?.lowercase() != "false",
            )
        }
    }
}

/** 选项编号：A、B、C…… */
fun letter(i: Int) = if (i < 26) ('A' + i).toString() else "${i + 1}"

/** 历史考核的题目用字母作选项编号。 */
@Serializable data class OldQuestion(val id: Int? = null, val type: String, val prompt: String, val score: Double = 0.0, val options: List<Option>? = null, val answer: Answer? = null) {
    @Serializable data class Option(val key: String, val text: String)

    val kind get() = kinds[type] ?: QuestionKind.Short

    /** 作答时按普通题目显示；判断题就是“对”“错”两个选项。 */
    val paper get() = Question(id ?: 0, (if (kind == QuestionKind.Judge) QuestionKind.Single else kind).key, prompt, score, if (kind == QuestionKind.Judge) listOf("对", "错") else options.orEmpty().map(::shown))
    private fun shown(o: Option) = if (options.orEmpty().count { it.text == o.text } > 1) "${o.text}（${o.key}）" else o.text

    /** 交卷时换回选项编号。 */
    fun reply(a: Answer): Answer = when (kind) {
        QuestionKind.Judge -> Answer.Text((a.picks.firstOrNull() == "对").toString())
        QuestionKind.Single -> options.orEmpty().firstOrNull { shown(it) == a.picks.firstOrNull() }?.let { Answer.Text(it.key) } ?: Answer.None
        QuestionKind.Multiple -> Answer.Picks(options.orEmpty().filter { shown(it) in a.picks }.map { it.key })
        else -> a.picks.firstOrNull().filled?.let { Answer.Text(it.trim()) } ?: Answer.None
    }
    fun display(a: Answer?): String {
        val xs = a.orNone.picks.map { k -> if (kind == QuestionKind.Judge) (if (k.lowercase() == "true") "对" else "错") else options?.firstOrNull { it.key == k }?.let { "${it.key}. ${it.text}" } ?: k }
        return if (xs.any { it.isNotEmpty() }) xs.joinToString("；") else "未作答"
    }
    val body get() = Wire.body("type" to type, "prompt" to prompt, "score" to score, "options" to options?.map { mapOf("key" to it.key, "text" to it.text) }, "answer" to answer)

    companion object { val kinds = mapOf("single" to QuestionKind.Single, "multi" to QuestionKind.Multiple, "judge" to QuestionKind.Judge, "blank" to QuestionKind.Fill, "short" to QuestionKind.Short) }
}

/** 整份题目的草稿，存在本机，保存成功或放弃后清除。base 是打开时服务端的内容，用来发现别处改过。 */
@Serializable data class QuizForm(val title: String = "", val description: String = "", val contentId: Int? = null, val questions: List<QuestionForm> = emptyList(), val base: String = "") {
    val total get() = questions.sumOf { it.points ?: 0.0 }
}
