package com.omniqa.learning.ui

import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import coil3.compose.AsyncImage
import coil3.compose.AsyncImagePainter
import com.omniqa.learning.core.Block
import com.omniqa.learning.core.Inline
import com.omniqa.learning.core.Markdown
import com.omniqa.learning.core.TermNote
import com.omniqa.learning.core.filled

private class Marks(val notes: List<TermNote>, val marked: Map<String, Inline>, val style: TextStyle, val color: Color)

/** 一段 Markdown 正文。带注释的术语有点状下划线，点按弹出注释。 */
@Composable fun MarkdownText(text: String, modifier: Modifier = Modifier, soft: Boolean = false, notes: List<TermNote> = emptyList(), english: Boolean = false, style: TextStyle = Type.read) {
    val blocks = remember(text) { Markdown.parse(text) }
    val marked = remember(blocks, notes, english) { if (notes.isEmpty()) emptyMap() else Markdown.mark(blocks, notes, english) }
    val color = if (soft) palette.soft else palette.text
    Select { Blocks(blocks, Marks(notes, marked, style, color), modifier.fillMaxWidth()) }
}

@Composable private fun Blocks(blocks: List<Block>, m: Marks, modifier: Modifier = Modifier, gap: Dp = 13.dp) = Column(modifier, Arrangement.spacedBy(gap)) { blocks.forEachIndexed { i, b -> One(b, m, i == 0) } }

@Composable private fun One(b: Block, m: Marks, first: Boolean = false) {
    val p = palette
    when (b) {
        is Block.Heading -> Rich(b.text, m, if (b.level == 1) Type.title2 else if (b.level == 2) Type.title3.copy(fontSize = Type.title3.fontSize * 1.08f) else Type.head.copy(fontSize = m.style.fontSize), Modifier.padding(top = if (first) 0.dp else 9.dp).semantics { heading() }, plain = true)
        is Block.Paragraph -> Rich(b.text, m, m.style)
        is Block.Code -> Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color(0xFF211D1B)).horizontalScroll(rememberScrollState())) {
            Text(b.text, Modifier.padding(16.dp), style = Type.foot.copy(fontFamily = FontFamily.Monospace, lineHeight = 1.55f.em), color = Color(0xFFF5F0EB), softWrap = false)
        }
        is Block.Quote -> Blocks(b.inner, Marks(m.notes, m.marked, m.style, p.soft), Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.sunken).padding(14.dp))
        is Block.Items -> Column(verticalArrangement = Arrangement.spacedBy(9.dp)) {
            b.items.forEachIndexed { i, item -> Row(horizontalArrangement = Arrangement.spacedBy(9.dp)) { if (b.ordered) Text("${b.start + i}.", style = m.style, color = p.soft) else Dot(m.style); Blocks(item, m, Modifier.weight(1f), 9.dp) } }
        }
        is Block.Table -> Table(b.rows, m)
        is Block.Image -> Picture(b.url, b.alt)
        Block.Rule -> HorizontalDivider(Modifier.padding(vertical = 6.dp), color = p.line)
    }
}

/** 列宽按内容定，最宽 240，放不下时横向滑动。 */
/** 列表圆点，和第一行文字居中对齐。行高可能按倍数（em）也可能按字号（sp）给。 */
@Composable private fun Dot(style: TextStyle) {
    val middle = with(LocalDensity.current) { val h = style.lineHeight; ((if (h.isSp) h.toPx() else style.fontSize.toPx() * (if (h.isEm) h.value else 1.5f)) / 2).toDp() }
    Box(Modifier.padding(top = (middle - 3.dp).coerceAtLeast(0.dp), start = 3.dp, end = 2.dp).size(6.dp).clip(CircleShape).background(palette.soft))
}

@Composable private fun Table(rows: List<List<String>>, m: Marks) {
    val p = palette
    val style = Type.sub
    var lines by remember { mutableStateOf(emptyList<Int>()) }
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.sunken.copy(alpha = 0.6f)).horizontalScroll(rememberScrollState())) {
        androidx.compose.ui.layout.Layout({ rows.forEachIndexed { i, r -> r.forEach { Rich(it, m, if (i == 0) style.semi() else style) } } }, Modifier.padding(14.dp).drawBehind { lines.forEach { drawLine(p.line, Offset(0f, it.toFloat()), Offset(size.width, it.toFloat()), 1.dp.toPx()) } }) { items, limits ->
            val cols = rows[0].size
            val gapX = 20.dp.roundToPx()
            val gapY = 10.dp.roundToPx()
            val widths = IntArray(cols) { c -> rows.indices.maxOf { items[it * cols + c].maxIntrinsicWidth(Int.MAX_VALUE) }.coerceIn(1, 240.dp.roundToPx()) }
            val placed = items.mapIndexed { i, x -> x.measure(androidx.compose.ui.unit.Constraints(maxWidth = widths[i % cols])) }
            val heights = rows.indices.map { r -> (0 until cols).maxOf { placed[r * cols + it].height } }
            lines = heights.runningFold(0) { y, h -> y + h + gapY * 2 }.drop(1).dropLast(1).map { it - gapY }
            layout(widths.sum() + gapX * (cols - 1), heights.sum() + gapY * 2 * (rows.size - 1)) {
                var y = 0
                rows.indices.forEach { r -> var x = 0; (0 until cols).forEach { c -> placed[r * cols + c].place(x, y); x += widths[c] + gapX }; y += heights[r] + gapY * 2 }
            }
        }
    }
}

@Composable private fun Picture(url: String, alt: String) {
    val open = LocalUriHandler.current
    var bad by remember(url) { mutableStateOf(false) }
    var ready by remember(url) { mutableStateOf(false) }
    if (bad) { Act(alt.filled ?: "查看图片") { runCatching { open.openUri(url) } }; return }
    AsyncImage(url, alt.filled ?: "图片", Modifier.fillMaxWidth().then(if (ready) Modifier else Modifier.height(160.dp)).heightIn(max = 900.dp).clip(RoundedCornerShape(16.dp)).background(palette.sunken), onState = { if (it is AsyncImagePainter.State.Error) bad = true else if (it is AsyncImagePainter.State.Success) ready = true }, contentScale = ContentScale.Fit)
}

/** 带样式的一段文字。 */
@Composable private fun Rich(source: String, m: Marks, style: TextStyle, modifier: Modifier = Modifier, plain: Boolean = false) {
    val p = palette
    var shown by remember { mutableStateOf<Int?>(null) }
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val inline = remember(source, m.marked, plain) { (if (plain) null else m.marked[source]) ?: Markdown.inline(source) }
    val text = remember(inline, p) { inline.styled(p) { shown = it } }
    val terms = remember(inline) { inline.spans.filter { it.style is Inline.Style.Term } }
    Box(modifier) {
        Text(text, Modifier.drawBehind {
            // 点状下划线：系统没有现成的样式，按行画
            val l = layout ?: return@drawBehind
            val w = 2.dp.toPx()
            for (t in terms) for (line in l.getLineForOffset(t.from)..l.getLineForOffset(t.to - 1)) {
                val from = maxOf(t.from, l.getLineStart(line))
                val to = minOf(t.to, l.getLineEnd(line, visibleEnd = true))
                if (from >= to) continue
                val a = l.getBoundingBox(from)
                val b = l.getBoundingBox(to - 1)
                val y = l.getLineBaseline(line) + 4.5.dp.toPx()
                drawLine(p.accent, Offset(a.left + w / 2, y), Offset(b.right, y), w, StrokeCap.Round, PathEffect.dashPathEffect(floatArrayOf(0.01f, 4.5.dp.toPx())))
            }
        }, color = m.color, style = style, onTextLayout = { layout = it })
        val k = shown
        val span = terms.firstOrNull { (it.style as Inline.Style.Term).index == k }
        val l = layout
        val note = k?.let { m.notes.getOrNull(it) }
        if (span != null && l != null && note != null) {
            val a = l.getBoundingBox(span.from)
            val b = l.getBoundingBox(minOf(span.to - 1, l.getLineEnd(l.getLineForOffset(span.from), true) - 1).coerceAtLeast(span.from))
            Bubble({ shown = null }, IntRect(a.left.toInt(), a.top.toInt(), b.right.toInt(), a.bottom.toInt())) { NoteText(note) }
        }
    }
}

@Composable private fun NoteText(n: TermNote) = Column(Modifier.testTag("termBubble"), Arrangement.spacedBy(6.dp)) {
    Text(n.zh, style = Type.head)
    if (n.en != n.zh && n.en.isNotBlank()) Text(n.en, style = Type.foot, color = palette.soft)
    Text(n.note, style = Type.sub)
    Text("编辑加注，非原文", style = Type.small, color = palette.soft)
}

private fun Inline.styled(p: Palette, tapped: (Int) -> Unit): AnnotatedString = buildAnnotatedString {
    append(text)
    for (s in spans) when (val x = s.style) {
        Inline.Style.Bold -> addStyle(SpanStyle(fontWeight = FontWeight.Bold), s.from, s.to)
        Inline.Style.Italic -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), s.from, s.to)
        Inline.Style.Strike -> addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), s.from, s.to)
        Inline.Style.Code -> addStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 0.9.em, background = p.sunken), s.from, s.to)
        is Inline.Style.Link -> addLink(LinkAnnotation.Url(x.url, TextLinkStyles(SpanStyle(color = p.accent, textDecoration = TextDecoration.Underline))), s.from, s.to)
        is Inline.Style.Term -> addLink(LinkAnnotation.Clickable("term", TextLinkStyles()) { tapped(x.index) }, s.from, s.to)
    }
}
