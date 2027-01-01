package com.omniqa.learning.core

import kotlinx.serialization.Serializable

/** 答到一半的答卷。 */
@Serializable data class QuizDraft(val at: Int = 0, val answers: Map<Int, Answer> = emptyMap()) {
    /** 题目以服务端为准：丢弃已不存在的题和选项。 */
    fun fitted(questions: List<Question>): QuizDraft {
        val out = LinkedHashMap<Int, Answer>()
        for (q in questions) {
            val a = answers[q.id]
            when {
                q.kind == QuestionKind.Single && a is Answer.Text && a.value in q.options -> out[q.id] = a
                q.kind == QuestionKind.Multiple && a is Answer.Picks -> out[q.id] = Answer.Picks(q.options.filter { it in a.values })
                (q.kind == QuestionKind.Fill || q.kind == QuestionKind.Short) && a is Answer.Text -> out[q.id] = a
            }
        }
        return QuizDraft(at.coerceIn(0, maxOf(0, questions.size - 1)), out)
    }
}

/** 复核时改过但还没保存到服务器的内容。0 号为标题。 */
@Serializable data class RevisionDraft(val sections: Map<Int, String> = emptyMap(), val notes: Map<Int, TermNote> = emptyMap()) { val count get() = sections.size + notes.size }

/** 编辑中的课程或资料。 */
@Serializable data class ContentDraft(val kind: String, val title: String = "", val description: String? = null, val body: String? = null, val resourceUrl: String? = null, val published: Boolean = false) {
    constructor(c: LearnContent) : this(c.kind, c.title, c.description, c.body, c.resourceUrl, c.published)
    val json get() = Wire.body("kind" to kind, "title" to title.trim(), "description" to description.filled?.trim(), "body" to body.filled?.trim(), "resource_url" to resourceUrl.filled?.trim(), "published" to published)
}
