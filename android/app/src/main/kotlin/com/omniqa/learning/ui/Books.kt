package com.omniqa.learning.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.Book
import com.omniqa.learning.core.BookInfo
import com.omniqa.learning.core.BookState
import com.omniqa.learning.core.Level5
import com.omniqa.learning.core.LocalFile
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Tone
import com.omniqa.learning.core.filled
import com.omniqa.learning.localFile
import kotlinx.coroutines.launch

@Composable fun Bar(done: Float) = LinearProgressIndicator({ done }, Modifier.fillMaxWidth().height(5.dp).clip(CircleShape), palette.accent, palette.sunken, gapSize = 0.dp, drawStopIndicator = {})

/** 上传过的书。选一本 EPUB，拆成小节后直接打开核对。 */
@Composable fun BooksPage() {
    val model = LocalModel.current
    val desk = model.books
    val context = LocalContext.current
    val x = loaded(fresh = true) { desk.loadShelf(); true }
    fun upload(f: LocalFile) { model.scope.launch { val key = desk.upload(f) ?: return@launch; if (model.screen.route == Route.Books) model.push(Route.BookPage(key)) else desk.loadShelf() } }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { it?.let { u -> upload(context.localFile(u)) } }
    val s = desk.shelf
    Page("书籍", "上传有授权的电子书，按章节拆成十分钟左右的文章，按顺序推送给大家学习，也可以出题。同时有几本时，推完一本自动接着推下一本，也可以随时换。\n\n支持没有加密的 EPUB，不超过 100 MB。请只上传允许分发给团队的书，组员登录后才能看。", refresh = { x.again() },
        actions = { IconBtn(Glyph.Plus, "上传电子书", enabled = desk.sending == null && s != null) { pick.launch("application/epub+zip") } }) {
        val f = desk.incoming
        val u = desk.sending
        if (f != null && u == null) block("incoming", 8.dp) {
            Card(pad = 16.dp) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    RowText(f.name, "从其他应用收到，还没有上传")
                    Spread { Btn("不上传", Modifier.weight(1f), Look.Plain) { desk.discard() }; Btn("上传", Modifier.weight(1f)) { upload(LocalFile(f.name, f.length()) { f.inputStream() }) } }
                }
            }
        }
        if (u != null) block("sending", 8.dp) {
            Card(pad = 16.dp) { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { Text(u.name, style = Type.head, maxLines = 2, overflow = TextOverflow.Ellipsis); Bar(u.done); Text(if (u.done < 1) "正在上传 ${(u.done * 100).toInt()}%" else "正在拆分章节，大书要等一会儿", style = Type.foot, color = palette.soft) } }
        }
        if (s == null) { state(x); return@Page }
        s.trouble?.let { block("trouble", 10.dp) { Notice(Glyph.Warn, it) } }
        if (s.items.isEmpty()) block("none", 10.dp) { Empty(Glyph.Library, "还没有上传过书", "点右上角，从手机里选一本 EPUB 电子书；也可以在微信、企业微信里用本应用打开") }
        s.items.forEachIndexed { i, b ->
            item(key = "b-${b.key}") {
                Box(Modifier.page().padding(top = if (i == 0) 12.dp else 0.dp)) {
                    ListRow(i, s.items.size, click = if (b.hasFile) ({ model.push(Route.BookPage(b.key)) }) else null) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) { RowText(b.title, b.origin, b.said); Tag(b.progress?.mark?.first ?: "草稿", if (b.progress?.mark?.second == true) palette.good else palette.soft) }
                        if (b.hasFile) Chevron()
                    }
                }
            }
        }
    }
}

private enum class BookAsk { Send, Push, Pause, Stop, Drop }

/** 一本书：填信息和授权、按章勾选、导入、暂停或停用。 */
@Composable fun BookPage(key: String) {
    val model = LocalModel.current
    val desk = model.books
    val x = loaded { desk.open(key); true }
    LaunchedEffect(Unit) { if (x.value != null && desk.book?.key != key) x.again() }
    DisposableEffect(Unit) { onDispose { model.scope.launch { desk.flush() } } }
    var filling by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf<BookAsk?>(null) }
    val b = desk.book?.takeIf { it.key == key } ?: return Loader(x) { Page("") { item { Waiting() } } }
    val free = desk.run == null
    fun set(s: BookState) { model.scope.launch { desk.set(s) } }
    Page(b.title, headed = true, state = kept("scroll") { LazyListState() }, refresh = { x.again() }, actions = {
        if (b.state != null || !b.used) MenuBtn(Glyph.More, "更多", enabled = free && !desk.busy) {
            if (b.canPush) Choice("推这本", Glyph.Up) { asking = BookAsk.Push }
            if (b.state == BookState.active) Choice("暂停连载", Glyph.Pause) { asking = BookAsk.Pause }
            if (b.state != null && b.state != BookState.active) Choice(if (b.state == BookState.paused) "继续连载" else "恢复使用", Glyph.Play) { set(BookState.active) }
            if (b.state != null && b.state != BookState.stopped) Choice("停用", Glyph.EyeOff, danger = true) { asking = BookAsk.Stop }
            if (!b.used) Choice("删除这本书", Glyph.Trash, danger = true) { asking = BookAsk.Drop }
        }
    }, bottom = bar(b, { filling = true }) { asking = BookAsk.Send }) {
        block("head", 4.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(b.title, Modifier.semantics { heading() }, style = Type.title)
                Text(b.facts, style = Type.sub, color = palette.soft)
                b.flowing?.let { Text(it, style = Type.sub, color = palette.soft) }
                b.mark?.let { Tag(it.first, if (it.second) palette.good else palette.soft) }
                b.notice?.let { Notice(Glyph.Warn, "$it，推送情况暂时看不到") }
                if ((b.lostImages ?: 0) > 0) Notice(Glyph.Image, "有 ${b.lostImages} 张图片没能取出，预览时请留意")
                desk.shelf?.noDay?.let { Notice(Glyph.Calendar, it) }
            }
        }
        block("info", 14.dp) {
            ListRow(0, 1, click = { filling = true }, enabled = free) {
                RowText("书籍信息、主题和授权", if (b.hasRights) "书籍 · ${b.theme.orEmpty()}，${Level5.name(b.level)}，${if (b.ai == true) "可以用 AI 出题" else "不交给 AI"}" else "还没有填写，填好才能导入", modifier = Modifier.weight(1f))
                if (!b.hasRights) Tag("请先填写", palette.accent)
                Chevron()
            }
        }
        b.chapters.forEach { c ->
            block("c-${c.id}", 24.dp) { SectionTitle(c.name.filled ?: "开头") { if (c.free.isNotEmpty()) { val t = if (c.allOn) "全不选" else "全选"; Act(t, Modifier.semantics { contentDescription = "$t：${c.name}" }, enabled = free) { desk.change { it.flip(c) } } } } }
            rows(c.parts, "p", { it.start }, click = { model.push(Route.BookPart(key, it.start)) }) { p ->
                IconBtn(if (p.on) Glyph.Done else Glyph.Circle, "${if (p.on) "已选用" else "没选用"}：${p.title}", Modifier.alpha(if (p.locked) 0.45f else 1f), enabled = !p.locked && free, tint = if (p.on) palette.accent else palette.soft) { desk.change { it.flip(p.start) } }
                RowText(p.title, "${p.minutes} 分钟", modifier = Modifier.weight(1f).alpha(if (p.on) 1f else 0.55f))
                p.tag?.let { Tag(it.first, it.second.color) }
                Chevron()
            }
        }
    }
    if (filling) InfoSheet(b) { filling = false }
    val close = { asking = null }
    when (asking) {
        BookAsk.Send -> BottomSheet("导入 ${b.todo.size} 节？", close) {
            fun send(seen: Boolean) { close(); model.scope.launch { desk.send(seen) } }
            Text("导入后这些章节的分法和标题不能再改。" + if (b.translate == true) "正文会交给 AI 翻译和分级，每节翻译后要复核。" else "选“不用再复核”的，轮到时直接推送。", color = palette.soft)
            if (b.translate == true) Btn("导入", Modifier.fillMaxWidth()) { send(false) } else { Btn("导入，每节推送前再复核", Modifier.fillMaxWidth()) { send(false) }; Btn("都看过了，导入后不用再复核", Modifier.fillMaxWidth(), Look.Soft) { send(true) } }
        }
        BookAsk.Push -> Ask("改推“${b.theme.orEmpty()}”？", b.swap(desk.pushing, b.translate == true), "推这本", close) { model.scope.launch { desk.push() } }
        BookAsk.Pause -> Ask("暂停连载？", "还没推送的章节先不推，已经推送的不受影响。", "暂停", close) { set(BookState.paused) }
        BookAsk.Stop -> Ask("停用这本书？", "已经推送的章节，组员也会马上看不到。以后可以恢复。", "停用", close, danger = true) { set(BookState.stopped) }
        BookAsk.Drop -> Ask("删除这本书？", "上传的文件和分节会一起删除，不能恢复。", "删除", close, danger = true) { model.scope.launch { if (desk.drop()) model.close(Route.BookPage(key)) } }
        null -> {}
    }
}

@Composable private fun bar(b: Book, fill: () -> Unit, send: () -> Unit): (@Composable () -> Unit)? {
    val desk = LocalModel.current.books
    val todo = b.todo
    val sent = b.parts.any { it.sent }
    val r = desk.run
    if (r != null) return { Column(Modifier.page().padding(vertical = 14.dp), Arrangement.spacedBy(8.dp)) { Bar(r.done / maxOf(1, r.total).toFloat()); Text("正在导入，${r.done} / ${r.total} 节", style = Type.foot, color = palette.soft) } }
    if (b.state == BookState.stopped || (todo.isEmpty() && sent)) return null
    return {
        Column(Modifier.page().padding(vertical = 10.dp), Arrangement.spacedBy(8.dp)) {
            Text(if (todo.isEmpty()) "先勾选要学的章节" else desk.shelf?.trouble ?: if (!b.hasRights) "先填写主题名和授权依据" else "选了 ${todo.size} 节，约 ${Book.span(todo)}", Modifier.padding(horizontal = 4.dp), style = Type.foot, color = palette.soft)
            if (b.hasRights) Btn(if (sent) "继续导入" else "导入", Modifier.fillMaxWidth(), enabled = todo.isNotEmpty() && desk.shelf?.trouble == null && !desk.busy, onClick = send) else Btn("去填写", Modifier.fillMaxWidth(), onClick = fill)
        }
    }
}

/** 书名、主题名、授权依据、要不要翻译。授权依据不存手机，关掉就没了。 */
@Composable private fun InfoSheet(b: Book, dismiss: () -> Unit) {
    val model = LocalModel.current
    var f by remember { mutableStateOf(BookInfo(b)) }
    var error by remember { mutableStateOf<String?>(null) }
    var leaving by remember { mutableStateOf(false) }
    val edited = f != BookInfo(b)
    BottomSheet("书籍信息", dismiss, locked = edited || model.books.busy) {
        Group(error = error) { Field(f.title, { f = f.copy(title = it) }, "书名"); Field(f.author, { f = f.copy(author = it) }, "作者，可以不填") }
        Group("主题名", "归在“书籍”板块，大家阅读时看到“书籍 · ${f.theme.filled ?: "主题名"}”。最多 30 字。") { Field(f.theme, { f = f.copy(theme = it) }, "主题名") }
        Group("授权依据", "只存在平台服务器上，只有管理员能看到，不会发给 AI。") { Field(f.rights, { f = f.copy(rights = it) }, "例如：2026年12月出版社邮件同意，可在团队内部分发学习", lines = 3..8) }
        Column {
            val n = if (b.isChinese) 1 else 2
            PickRow("难度", Level5.all.map { it to Level5.name(it) }, f.level, i = 0, count = n) { f = f.copy(level = it) }
            if (!b.isChinese) PickRow("翻译", listOf(false to "不翻译，看原文", true to "用 AI 译成中文"), f.translate, i = 1, count = n) { f = f.copy(translate = it, ai = it || b.ai == true) }
        }
        Group {
            SwitchRow("授权允许把正文交给外部 AI", f.ai, (if (f.translate) "翻译必须交给 AI，推送后也可以出题。" else "打开后，推送过的章节可以用 AI 出题。") + "只发标题、主题名和正文，不发授权依据。" + if (b.state != null && !b.isChinese) "改了以后，已经排上或推送的不变，后面的按新的来。" else "", enabled = !f.translate) { f = f.copy(ai = it) }
        }
        Spread {
            Btn("关闭", Modifier.weight(1f), Look.Plain) { if (edited) leaving = true else dismiss() }
            Btn("保存", Modifier.weight(1.6f), enabled = edited || !b.hasRights, busy = model.books.busy) { error = f.lack; if (error == null) model.scope.launch { if (model.books.save(f)) dismiss() } else model.toast = error }
        }
    }
    if (leaving) Ask("放弃修改？", "填写的内容还没有保存。", "放弃", { leaving = false }, danger = true, onYes = dismiss)
}

/** 读一节：选用、改名、并到上一节、从段落之间分开。 */
@Composable fun BookPartPage(route: Route.BookPart) {
    val model = LocalModel.current
    val desk = model.books
    val x = loaded { if (desk.book?.key != route.key) desk.open(route.key); true }
    val b = desk.book?.takeIf { it.key == route.key } ?: return Loader(x) { Page("") { item { Waiting() } } }
    val at = b.parts.indexOfFirst { it.start == route.start }
    val p = b.parts.getOrNull(at) ?: return Page("") { block { Empty(Glyph.Warn, "这一节已经改过", "返回书籍重新打开") } }
    DisposableEffect(Unit) { onDispose { model.scope.launch { desk.flush() } } }
    val text = loaded("text-${p.start}-${p.end}") { desk.text(p, route.key) }
    var cutting by remember { mutableStateOf(false) }
    var naming by remember { mutableStateOf<String?>(null) }
    var merging by remember { mutableStateOf(false) }
    val free = !desk.busy && desk.run == null
    fun go(start: Int) { if (model.screen.route == route) model.replace(Route.BookPart(route.key, start)) }
    Page("${at + 1} / ${b.parts.size}", state = kept("scroll") { LazyListState() }, actions = { IconBtn(Glyph.Up, "上一节", enabled = at > 0) { go(b.parts[at - 1].start) }; IconBtn(Glyph.Down, "下一节", enabled = at < b.parts.size - 1) { go(b.parts[at + 1].start) } }) {
        block("head", 4.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(listOfNotNull(p.chapter.filled, "${p.minutes} 分钟").joinToString("\u00a0· "), style = Type.foot, color = palette.soft)
                Text(p.title, Modifier.semantics { heading() }, style = Type.title)
                p.tag?.let { Spread { Tag(it.first, it.second.color); if (p.locked) Tip("已经导入，正文有错请到“复核”里修改。") } }
            }
        }
        if (!p.locked) block("tools", 14.dp) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Group { SwitchRow("选用这一节", p.on, enabled = desk.run == null) { on -> if (on != p.on) desk.change { it.flip(p.start) } } }
                Spread {
                    Btn("改名", Modifier.weight(1f), Look.Soft, small = true, enabled = free) { naming = p.title }
                    if (b.before(p.start) != null) Btn("并到上一节", Modifier.weight(1.3f), Look.Soft, small = true, enabled = free) { merging = true }
                    Btn(if (cutting) "不分了" else "分开", Modifier.weight(1f), Look.Soft, small = true, enabled = free) { cutting = !cutting }
                }
                if (cutting) Text("点段落之间的“从这里分开”，下面的内容会成为新的一节。", style = Type.foot, color = palette.soft)
            }
        }
        state(text)
        val blocks = text.value.orEmpty()
        blocks.forEachIndexed { i, k ->
            block("t-${k.i}", 14.dp) {
                if (cutting && !p.locked && i > 0) {
                    val tint = palette.accent
                    val line = @Composable { m: Modifier -> Box(m.height(if (k.level > 0) 2.dp else 1.dp).background(tint.copy(alpha = if (k.level > 0) 0.9f else 0.3f))) }
                    Spread(Modifier.fillMaxWidth().clickable(enabled = free, role = Role.Button) { model.scope.launch { if (desk.setParts("已分开，可以给新的一节改名") { it.cut(p.start, k.i, blocks) }) go(k.i) } }.padding(vertical = 12.dp)) { line(Modifier.weight(1f)); Text("从这里分开", style = Type.foot.semi(), color = tint); line(Modifier.weight(1f)) }
                }
                MarkdownText(k.md, english = !b.isChinese)
            }
        }
    }
    naming?.let { name ->
        Ask("改名", "", "保存", { naming = null }, enabled = name.isNotBlank(), extra = { Field(name, { naming = it }, "标题", lines = 1..4) }) { val t = name.trim().take(200); if (t != p.title) model.scope.launch { desk.setParts("已改名") { it.renamed(p.start, t) } } }
    }
    val into = b.before(p.start)
    if (merging && into != null) Ask("并到上一节？", "内容会接在“${into.title}”后面。", "合并", { merging = false }) { model.scope.launch { if (desk.setParts("已合并") { it.merged(p.start) }) go(into.start) } }
}
