package com.omniqa.learning.core

/** 外部文章用的 Markdown 解析，规则与 iOS 相同。只产生文字与排版，不执行 HTML；链接和图片只放行 http(s)。 */
sealed interface Block {
    data class Heading(val level: Int, val text: String) : Block
    data class Paragraph(val text: String) : Block
    data class Code(val text: String) : Block
    data class Quote(val inner: List<Block>) : Block
    data class Items(val ordered: Boolean, val start: Int, val items: List<List<Block>>) : Block
    data class Table(val rows: List<List<String>>) : Block
    data class Image(val url: String, val alt: String) : Block
    data object Rule : Block
}

/** 行内文字：text 是去掉标记后的文字，spans 记着哪一段是什么样式。 */
data class Inline(val text: String, val spans: List<Span>) {
    data class Span(val from: Int, val to: Int, val style: Style)
    sealed interface Style {
        data object Bold : Style
        data object Italic : Style
        data object Strike : Style
        data object Code : Style
        data class Link(val url: String) : Style
        /** 带注释的术语，index 是它在注释列表里的位置。 */
        data class Term(val index: Int) : Style
    }
}

object Markdown {
    private val fence = Regex("^\\s{0,3}(`{3,}|~{3,})[^`]*$")
    private val head = Regex("^\\s{0,3}(#{1,6})\\s+(.*?)\\s*#*\\s*$")
    private val rule = Regex("^\\s{0,3}([-*_])(\\s*\\1){2,}\\s*$")
    private val item = Regex("^(\\s*)([-*+]|\\d{1,9}[.)])(\\s+)(\\S.*)?$")
    private val tableRule = Regex("^\\s*\\|?\\s*:?-+:?\\s*(\\|\\s*:?-+:?\\s*)*\\|?\\s*$")
    private val onlyImage = Regex("^\\s*!\\[([^\\]]*)]\\(\\s*<?([^\\s)>]+)>?[^)]*\\)\\s*$")

    fun parse(text: String): List<Block> = blocks(text.replace("\r\n", "\n").replace("\t", "    ").split("\n"), 0)

    private fun indent(l: String) = l.length - l.trimStart(' ').length
    private fun starts(l: String) = l.trimStart().startsWith(">") || fence.containsMatchIn(l) || head.containsMatchIn(l) || rule.containsMatchIn(l) || item.containsMatchIn(l)

    private fun blocks(lines: List<String>, depth: Int): List<Block> {
        if (depth > 8) return listOf(Block.Paragraph(lines.joinToString("\n")))
        val out = ArrayList<Block>()
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (line.isBlank()) { i++; continue }
            val f = fence.find(line)
            if (f != null) {
                val mark = f.groupValues[1]
                val pad = indent(line)
                val body = ArrayList<String>()
                i++
                while (i < lines.size && !(lines[i].trim().startsWith(mark) && lines[i].trim().all { it == mark[0] })) { body += lines[i].drop(minOf(pad, indent(lines[i]))); i++ }
                i++
                out += Block.Code(body.joinToString("\n"))
                continue
            }
            val h = head.find(line)
            if (h != null) { out += Block.Heading(h.groupValues[1].length, h.groupValues[2]); i++; continue }
            if (rule.containsMatchIn(line)) { out += Block.Rule; i++; continue }
            val image = onlyImage.find(line)
            val url = image?.groupValues?.get(2).webUrl
            if (image != null && url != null) { out += Block.Image(url, image.groupValues[1]); i++; continue }
            if (line.trimStart().startsWith(">")) {
                val body = ArrayList<String>()
                while (i < lines.size && lines[i].isNotBlank() && (lines[i].trimStart().startsWith(">") || !starts(lines[i]))) { body += lines[i].trimStart().let { if (it.startsWith("> ")) it.drop(2) else if (it.startsWith(">")) it.drop(1) else it }; i++ }
                out += Block.Quote(blocks(body, depth + 1))
                continue
            }
            if (item.containsMatchIn(line)) { val (block, next) = list(lines, i, depth); out += block; i = next; continue }
            if ('|' in line && i + 1 < lines.size && '-' in lines[i + 1] && tableRule.containsMatchIn(lines[i + 1]) && cells(line).size == cells(lines[i + 1]).size) {
                val rows = arrayListOf(cells(line))
                i += 2
                while (i < lines.size && lines[i].isNotBlank() && '|' in lines[i]) { val r = cells(lines[i]); rows += List(rows[0].size) { k -> r.getOrElse(k) { "" } }; i++ }
                out += Block.Table(rows)
                continue
            }
            val body = arrayListOf(line.trim())
            i++
            while (i < lines.size && lines[i].isNotBlank() && !starts(lines[i])) { body += lines[i].trim(); i++ }
            out += Block.Paragraph(body.joinToString("\n"))
        }
        return out
    }

    /** 从 at 开始的一个列表，返回它和后面内容的位置。 */
    private fun list(lines: List<String>, at: Int, depth: Int): Pair<Block, Int> {
        var i = at
        val first = item.find(lines[i])!!.groupValues
        val base = first[1].length
        val ordered = first[2][0].isDigit()
        val items = ArrayList<List<Block>>()
        fun nextFilled(from: Int): String? { var k = from; while (k < lines.size && lines[k].isBlank()) k++; return lines.getOrNull(k) }
        while (i < lines.size) {
            val m = item.find(lines[i])?.groupValues ?: break
            if (kotlin.math.abs(m[1].length - base) >= 2 || m[2][0].isDigit() != ordered) break
            val width = m[1].length + m[2].length + minOf(m[3].length, 4)
            val inside = minOf(width, base + 2)
            val body = arrayListOf(m[4])
            i++
            while (i < lines.size) {
                val l = lines[i]
                if (l.isBlank()) {
                    // 空行后仍缩进的内容属于这一项
                    val next = nextFilled(i + 1)
                    if (next == null || indent(next) < inside) break
                    body += ""
                } else if (indent(l) >= inside) body += l.drop(minOf(width, indent(l)))
                else if (starts(l) || body.last().isBlank()) break
                else body += l.trim()
                i++
            }
            items += blocks(body, depth + 1)
            while (i < lines.size && lines[i].isBlank()) {
                val next = nextFilled(i + 1)?.let { item.find(it) } ?: break
                if (kotlin.math.abs(next.groupValues[1].length - base) >= 2) break
                i++
            }
        }
        return Block.Items(ordered, first[2].takeWhile { it.isDigit() }.toIntOrNull() ?: 1, items) to i
    }

    private fun cells(line: String): List<String> {
        var s = line.trim().removePrefix("|")
        if (s.endsWith("|") && !s.endsWith("\\|")) s = s.dropLast(1)
        val out = arrayListOf(StringBuilder())
        var escaped = false
        for (ch in s) {
            if (escaped) { out.last().append(if (ch == '|') "|" else "\\$ch"); escaped = false }
            else if (ch == '\\') escaped = true
            else if (ch == '|') out += StringBuilder()
            else out.last().append(ch)
        }
        return out.map { it.toString().trim() }
    }

    // MARK: 行内

    /** 写法与网页端 md-lite.js 相同：转义、行内代码、链接、自动链接、裸网址、加粗、斜体、删除线、换行。 */
    private val token = Regex(listOf(
        "\\\\([\\\\`*_{}\\[\\]()#+\\-.!|<>~])",
        "(`+)([^`]|[^`][\\s\\S]*?[^`])\\2(?!`)",
        "(!?)\\[((?:\\\\.|\\[[^\\[\\]]*]|[^\\[\\]\\\\])*)]\\(\\s*<?((?:\\\\.|\\([^\\s()]*\\)|[^\\s()<>\\\\])+)>?(?:\\s+\"[^\"]*\")?\\s*\\)",
        "<(https?://[^\\s<>]+)>",
        "(https?://[^\\s<>\"'`*，。；：！？、（）《》“”]+)",
        "\\*\\*(?=\\S)([\\s\\S]*?\\S)\\*\\*",
        "\\*(?=[^\\s*])([^*]*[^\\s*])\\*(?!\\*)",
        "(?<![A-Za-z0-9_])_(?=[^\\s_])([^_]*[^\\s_])_(?![A-Za-z0-9_])",
        "~~(?=\\S)([^~]*\\S)~~",
        "<br\\s*/?>",
    ).joinToString("|"))
    private val tail = Regex("[.,;:!?)\\]]+$")

    fun inline(text: String): Inline {
        val out = StringBuilder()
        val spans = ArrayList<Inline.Span>()
        fun styled(style: Inline.Style, write: () -> Unit) { val from = out.length; write(); if (out.length > from) spans += Inline.Span(from, out.length, style) }
        fun walk(s: String, depth: Int, linked: Boolean) {
            if (depth > 6) { out.append(s); return }
            var last = 0
            fun link(url: String, write: () -> Unit) { val u = if (linked) null else url.webUrl; if (u == null) write() else styled(Inline.Style.Link(u), write) }
            for (m in token.findAll(s)) {
                out.append(s, last, m.range.first)
                last = m.range.last + 1
                val g = m.groups
                when {
                    g[1] != null -> out.append(g[1]!!.value)
                    g[2] != null -> styled(Inline.Style.Code) { out.append(g[3]!!.value.replace(Regex("^ (.*[^ ].*) $"), "$1")) }
                    g[6] != null -> {
                        val url = g[6]!!.value.replace(Regex("\\\\(.)"), "$1")
                        val name = g[5]!!.value
                        if (!g[4]?.value.isNullOrEmpty()) out.append(name) // 文字中间的图片只留说明
                        else link(url) { if (name.isEmpty()) out.append(url) else walk(name, depth + 1, linked || url.webUrl != null) }
                    }
                    g[7] != null -> link(g[7]!!.value) { out.append(g[7]!!.value) }
                    g[8] != null -> { val raw = g[8]!!.value; val end = tail.find(raw)?.value.orEmpty(); val url = raw.dropLast(end.length); link(url) { out.append(url) }; out.append(end) }
                    g[9] != null -> styled(Inline.Style.Bold) { walk(g[9]!!.value, depth + 1, linked) }
                    g[10] != null || g[11] != null -> styled(Inline.Style.Italic) { walk((g[10] ?: g[11])!!.value, depth + 1, linked) }
                    g[12] != null -> styled(Inline.Style.Strike) { walk(g[12]!!.value, depth + 1, linked) }
                    else -> out.append('\n')
                }
            }
            out.append(s, last, s.length)
        }
        walk(text, 0, false)
        return Inline(out.toString(), spans)
    }

    /**
     * 给正文里的术语加上注释标记，规则与网页端一致：每段文章里每个词只标第一次，长的词优先，
     * 标题、代码和链接里不标；英文按整词匹配，允许复数。返回值以原始文本为键。
     */
    fun mark(blocks: List<Block>, notes: List<TermNote>, english: Boolean = false): Map<String, Inline> {
        val words = notes.mapIndexedNotNull { i, t -> (if (english) t.en else t.zh).trim().takeIf { it.length > 1 && t.note.isNotBlank() }?.let { it to i } }.sortedByDescending { it.first.length }
        if (words.isEmpty()) return emptyMap()
        val body = words.joinToString("|") { Regex.escape(it.first) }
        val find = if (english) Regex("(?<![\\w-])(?:$body)(?=s?(?![\\w-]))", RegexOption.IGNORE_CASE) else Regex(body)
        val out = HashMap<String, Inline>()
        val used = HashSet<Int>()

        fun one(s: String) {
            if (s in out) return
            val a = inline(s)
            val blocked = a.spans.filter { it.style is Inline.Style.Link || it.style == Inline.Style.Code }
            val hits = find.findAll(a.text).mapNotNull { m ->
                val from = m.range.first
                val to = m.range.last + 1
                if (blocked.any { from < it.to && to > it.from }) return@mapNotNull null
                val k = words.firstOrNull { it.first.equals(m.value, ignoreCase = english) }?.second ?: return@mapNotNull null
                if (used.add(k)) Inline.Span(from, to, Inline.Style.Term(k)) else null
            }.toList()
            if (hits.isNotEmpty()) out[s] = a.copy(spans = a.spans + hits)
        }
        fun walk(blocks: List<Block>) {
            for (b in blocks) when (b) {
                is Block.Paragraph -> one(b.text)
                is Block.Quote -> walk(b.inner)
                is Block.Items -> b.items.forEach(::walk)
                is Block.Table -> b.rows.flatten().forEach(::one)
                else -> {}
            }
        }
        walk(blocks)
        return out
    }
}
