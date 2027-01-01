package com.omniqa.learning.core

/** 附件的文件名、类型和分享码。 */
object Rules {
    /** 课程附件能上传的类型，与服务端一致。 */
    private val types = setOf("csv", "doc", "docx", "gif", "jpeg", "jpg", "markdown", "md", "pdf", "png", "ppt", "pptx", "txt", "webp", "xls", "xlsx")
    const val LIMIT = 100L * 1024 * 1024

    /** 文件名不合适时返回原因；limited 为真时检查类型。 */
    fun problem(name: String, limited: Boolean): String? {
        val n = name.trim()
        val ext = n.substringAfterLast('.', "").lowercase()
        if (n.isEmpty()) return "请填写文件名"
        if (n.any { it in "\\/:*?\"<>|\n\r" }) return "文件名不能包含 \\ / : * ? \" < > |"
        if (limited && ext !in types) return if (ext.isEmpty()) "文件名缺少后缀" else "这里不支持 .$ext 文件"
        return null
    }

    /** 输入的分享码，也接受二维码里的链接。 */
    fun code(raw: String): String? {
        val c = Regex("[?&]code=([0-9A-Za-z]+)").find(raw)?.groupValues?.get(1) ?: raw.filterNot { it.isWhitespace() }
        return c.takeIf { Regex("[0-9A-Za-z]{4,12}").matches(it) }
    }

    /** 从其他应用收到的文件只认 EPUB。 */
    fun isBook(name: String) = name.trim().lowercase().endsWith(".epub")

    /** 存到本机时用的文件名：去掉路径和特殊字符。 */
    fun fileName(name: String): String {
        val safe = name.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").trim()
        return if (safe.isEmpty() || safe.startsWith(".")) "附件$safe" else safe
    }
}
