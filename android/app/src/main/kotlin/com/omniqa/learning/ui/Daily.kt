package com.omniqa.learning.ui

import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.layout.size
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import android.content.Intent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.omniqa.learning.core.DailyArticle
import com.omniqa.learning.core.DailyCard
import com.omniqa.learning.core.DailyList
import com.omniqa.learning.core.Feature
import com.omniqa.learning.core.Reminder
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.TermNote
import com.omniqa.learning.core.When
import com.omniqa.learning.core.filled
import com.omniqa.learning.core.webUrl
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

@Composable fun RowScope.DailyRow(x: DailyCard, today: String?) {
    RowText(x.title, listOf(When.day(x.day, today), x.topic, x.meta).joinToString("\u00a0· "), modifier = Modifier.weight(1f))
    if (x.read || x.id in LocalModel.current.readIds) Glyph(Glyph.Done, 21.dp, palette.good, label = "已读") else Chevron()
}

@Composable fun ArchivePage() {
    val model = LocalModel.current
    val screen = LocalScreen.current
    var topic by kept("topic") { mutableIntStateOf(0) }
    val list = kept("list") { mutableStateOf<DailyList?>(null) }
    var items by kept("items") { mutableStateOf(emptyList<DailyCard>()) }
    var error by kept("error") { mutableStateOf<String?>(null) }
    var loading by kept("loading") { mutableStateOf(false) }
    suspend fun fetch(before: Int? = null): DailyList = model.api.get("/daily-articles", buildMap { if (topic != 0) put("topic", "$topic"); if (before != null) put("before", "$before") })
    suspend fun load() {
        val at = topic
        try { val d = fetch(); if (at == topic) { list.value = d; items = d.items; error = null } } catch (e: Exception) { error = model.handle(e, quiet = items.isEmpty()) ?: error }
    }
    LaunchedEffect(Unit) { if (list.value == null) screen.scope.launch { load() } }
    val d = list.value
    val topics = d?.topics.orEmpty().filter { it.count > 0 }
    Page("往期文章", refresh = { load() }) {
        if (topics.size > 1) item(key = "filter") { FilterBar(listOf(0 to "全部") + topics.map { it.id to "${it.name} ${it.count}" }, topic, Modifier.padding(top = 6.dp)) { topic = it; screen.scope.launch { load() } } }
        if (d?.stale == true) block("stale", 14.dp) { Notice(Glyph.Offline, "暂时连不上文章服务，显示的是最近一次的内容") }
        if (items.isNotEmpty()) {
            rows(items, "daily", { it.id }, 14.dp, { model.push(Route.Daily(it.id)) }) { DailyRow(it, d?.today) }
            if (d?.more == true) block("older", 16.dp) {
                Btn(if (loading) "正在加载" else "加载更早的", Modifier.fillMaxWidth(), Look.Soft, enabled = !loading) {
                    loading = true
                    val at = topic
                    screen.scope.launch {
                        try { val x = fetch(items.last().id); if (at == topic) { list.value = x; items = items + x.items.filter { n -> items.none { it.id == n.id } } } } catch (e: Exception) { model.handle(e) } finally { loading = false }
                    }
                }
            }
        } else if (error != null) block { Empty(Glyph.Warn, "没有打开", error.orEmpty()) { Btn("重试", Modifier.padding(top = 8.dp)) { screen.scope.launch { load() } } } }
        else if (d != null) block { Empty(Glyph.Library, "还没有发布过文章", "文章复核通过后，工作日早上会发布在这里") }
        else item { Waiting() }
    }
}

/** 封面上的字滚到返回按钮那一带时淡出，免得叠在一起。 */
@Composable private fun Modifier.fadeAbove(line: Dp): Modifier {
    var y by remember { mutableFloatStateOf(Float.MAX_VALUE) }
    return onGloballyPositioned { y = it.positionInRoot().y }.graphicsLayer { alpha = ((y - line.toPx()) / 28.dp.toPx() + 1f).coerceIn(0f, 1f) }
}

/** 文章页：画面一直铺到状态栏下面，正文是压在上面的圆角纸张。 */
@Composable fun ArtPage(topic: Int?, id: Int, kind: String, title: String, meta: String, actions: @Composable RowScope.() -> Unit = {}, bottom: (@Composable RowScope.() -> Unit)? = null, state: LazyListState = kept("scroll") { LazyListState() }, content: LazyListScope.() -> Unit) {
    val p = palette
    val model = LocalModel.current
    val gone by remember(state) { derivedStateOf { state.firstVisibleItemIndex > 0 || state.firstVisibleItemScrollOffset > (state.layoutInfo.visibleItemsInfo.firstOrNull()?.size ?: 9999) * 0.62f } }
    val top = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    StatusIcons(light = !gone)
    Box(Modifier.fillMaxSize().background(p.canvas)) {
        HoldArt(state)
        LazyColumn(Modifier.fillMaxSize().testTag("page"), state) {
            item(key = "hero") {
                Box(Modifier.fillMaxWidth()) {
                    Art(topic, id, Modifier.matchParentSize().artShade())
                    Column(Modifier.page().heightIn(min = 360.dp).padding(top = top + 96.dp, bottom = 50.dp), Arrangement.spacedBy(6.dp, Alignment.Bottom)) {
                        val shade = Shadow(Color.Black.copy(alpha = 0.4f), Offset(0f, 2f), 14f)
                        Text(kind, Modifier.fadeAbove(top + 56.dp), style = Type.sub.semi().copy(shadow = shade), color = Color.White.copy(alpha = 0.94f))
                        Select { Text(title, Modifier.fadeAbove(top + 56.dp).semantics { heading() }, style = Type.title.copy(shadow = shade), color = Color.White) }
                        Text(meta, Modifier.fadeAbove(top + 56.dp), style = Type.sub.copy(shadow = shade), color = Color.White.copy(alpha = 0.9f))
                    }
                    Spacer(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(28.dp).clip(RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)).background(p.canvas))
                }
            }
            content()
            item(key = "page-end") { Spacer(Modifier.height(if (bottom == null) 32.dp else 92.dp).navigationBarsPadding()) }
        }
        Row(Modifier.fillMaxWidth().background(if (gone) p.canvas else Color.Transparent).statusBarsPadding().height(56.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            val tint = if (gone) p.text else Color.White
            val round = if (gone) Modifier else Modifier.padding(3.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.3f))
            IconBtn(Glyph.Back, "返回", round, tint = tint) { model.back() }
            Text(if (gone) title else "", Modifier.weight(1f).padding(horizontal = 6.dp), style = Type.head, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (gone) actions()
        }
        if (bottom != null) Row(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(p.canvas).drawBehind { drawLine(p.line, Offset.Zero, Offset(size.width, 0f), 1f) }.navigationBarsPadding().height(58.dp).padding(horizontal = 10.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically, content = bottom)
    }
}

@Composable fun DailyPage(id: Int) {
    val model = LocalModel.current
    Loader(loaded { model.api.get<DailyArticle>("/daily-articles/$id") }) { a ->
        LaunchedEffect(id) { if (model.wanted == id) model.wanted = null }
        Reader(a)
    }
}

@Composable private fun Reader(a: DailyArticle) {
    val model = LocalModel.current
    val context = LocalContext.current
    val buzz = LocalHapticFeedback.current
    val prefs = model.store.prefs
    val state = kept("scroll") { LazyListState() }
    var read by kept("read") { mutableStateOf(a.read) }
    var pair by remember { mutableStateOf(prefs.getBoolean("readerPair", false)) }
    var size by remember { mutableIntStateOf(prefs.getInt("readerSize", 0)) }
    var why by kept("why") { mutableStateOf(false) }
    var reminder by remember { mutableStateOf(Reminder.isOn(context, model.store)) }
    val turnOn = rememberReminder { reminder = it; model.toast = if (it) "有新文章时会提醒你" else "请在系统“设置”里允许通知" }

    // 读到文末才算已读；保存失败时下次读到末尾会再试
    LaunchedEffect(read) {
        if (read) return@LaunchedEffect
        snapshotFlow {
            val l = state.layoutInfo
            val x = l.visibleItemsInfo.firstOrNull { it.key == "credit" }
            x != null && x.offset + x.size * 0.3f < l.viewportEndOffset - 58 * context.resources.displayMetrics.density
        }.first { it }
        if (model.markRead(a.id)) { read = true; buzz.performHapticFeedback(HapticFeedbackType.Confirm) }
    }
    fun grow(by: Int) { size = (size + by).coerceIn(-3, 5); prefs.edit().putInt("readerSize", size).apply() }

    ArtPage(a.topicId, a.id, a.topic, a.title, a.card.meta, state = state, bottom = {
        if (a.original != true) Row(
            Modifier.clip(CircleShape).background(if (pair) palette.accent.copy(alpha = 0.15f) else Color.Transparent).clickable { pair = !pair; prefs.edit().putBoolean("readerPair", pair).apply() }.testTag("pair").padding(horizontal = 14.dp, vertical = 10.dp), Arrangement.spacedBy(7.dp), Alignment.CenterVertically,
        ) { val tint = if (pair) palette.accent else palette.text; Glyph(Glyph.Translate, 21.dp, tint); Text("对照原文", style = Type.sub.medium(), color = tint) }
        Spacer(Modifier.weight(1f))
        SizeBtn("A\u200A−", "缩小文字", size > -3, 14) { grow(-1) }
        SizeBtn("A\u200A+", "放大文字", size < 5, 19) { grow(1) }
        val url = a.url.webUrl
        if (!a.isLesson && url != null) IconBtn(Glyph.Share, "分享原文链接") { context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url), null)) }
    }) {
        fun text(key: String, top: Int, content: @Composable () -> Unit) = block(key, top.dp) {
            val d = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(d.density, d.fontScale * (1 + size * 0.09f)), content = content)
        }
        a.reason.filled?.let { reason ->
            text("why", 6) {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(palette.sunken).clickable { why = !why }.padding(14.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(if (a.isBookText) "这一节讲什么" else if (a.isLesson) "这一课讲什么" else "为什么推荐这篇", style = Type.sub.semi())
                        if (!a.isLesson && !a.isBookText) Text("AI 生成", style = Type.foot, color = palette.soft)
                        Spacer(Modifier.weight(1f)); Glyph(if (why) Glyph.Up else Glyph.Down, 17.dp, palette.soft)
                    }
                    AnimatedVisibility(why) { Text(reason, Modifier.padding(top = 8.dp), style = Type.sub, color = palette.soft) }
                }
            }
        }
        a.shownSections.forEachIndexed { i, s ->
            text("s$i", if (i == 0) 12 else 14) {
                MarkdownText(s.zh, notes = a.termNotes)
                if (pair && a.original != true && !s.isSame) {
                    val line = palette.accent.copy(alpha = 0.4f)
                    MarkdownText(s.en, Modifier.padding(top = 10.dp, bottom = 6.dp).drawBehind { drawRoundRect(line, size = androidx.compose.ui.geometry.Size(3.dp.toPx(), this.size.height), cornerRadius = androidx.compose.ui.geometry.CornerRadius(3.dp.toPx())) }.padding(start = 14.dp), soft = true, notes = a.termNotes, english = true, style = Type.sub.copy(lineHeight = Type.read.lineHeight))
                }
            }
        }
        if (a.termNotes.isNotEmpty()) text("notes", 30) { TermNotes(a.termNotes) }
        text("credit", 20) { Credit(a, read); if (read && !reminder) Btn("有新文章时提醒我", Modifier.padding(top = 14.dp), Look.Soft, Glyph.Bell, small = true, onClick = turnOn) }

        val b = a.book
        if (b != null && (b.prev != null || b.next != null)) block("book", 30.dp) {
            SectionTitle(b.theme ?: "这本书")
            listOf("下一节" to b.next, "上一节" to b.prev).forEach { (name, x) -> if (x != null) Box(Modifier.padding(top = 12.dp).fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(palette.sunken).clickable { model.replace(Route.Daily(x.id)) }.padding(14.dp)) { RowText(x.title, name) } }
        }
        val next = model.daily.items.firstOrNull { !it.read && it.id != a.id && it.id != b?.next?.id && it.id != b?.prev?.id }
        if (next != null) block("next", 30.dp) { SectionTitle("接着看", modifier = Modifier.padding(bottom = 12.dp)); FeatureCard(Feature(next, When.day(next.day, model.daily.today)), small = true) { model.replace(Route.Daily(next.id)) } }
    }
}

@Composable private fun SizeBtn(text: String, label: String, enabled: Boolean, size: Int, click: () -> Unit) =
    Box(Modifier.size(46.dp).clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = click).clearAndSetSemantics { contentDescription = label; role = Role.Button; if (!enabled) disabled(); onClick { click(); true } }, Alignment.Center) {
        Text(text, style = Type.body.semi().copy(fontSize = androidx.compose.ui.unit.TextUnit(size.toFloat(), androidx.compose.ui.unit.TextUnitType.Sp)), color = palette.text.copy(alpha = if (enabled) 1f else 0.35f))
    }

@Composable private fun Credit(a: DailyArticle, read: Boolean) {
    val open = LocalUriHandler.current
    val style = Type.foot
    val soft = palette.soft
    @Composable fun line(text: String, url: String?) = Text(text, if (url != null) Modifier.clickable { runCatching { open.openUri(url) } } else Modifier, style = style, color = if (url != null) palette.accent else soft)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        HorizontalDivider(Modifier.padding(vertical = 8.dp), color = palette.line)
        if (!a.isLesson) {
            a.sourceTitle.filled?.let { line("原文：$it", a.url.webUrl) }
            Text(listOfNotNull(a.author.filled?.let { "作者 $it" }, "来自 ${a.source}").joinToString("，"), style = style, color = soft)
        }
        Text(a.statement, style = style, color = soft)
        if (!a.isLesson) a.license.filled?.let { line("许可：$it", a.licenseUrl.webUrl) }
        if (read) Row(Modifier.padding(top = 8.dp), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) { Glyph(Glyph.Done, 20.dp, palette.good); Text("已读完", style = Type.sub.semi(), color = palette.good) }
    }
}

@Composable fun TermNotes(notes: List<TermNote>) {
    val soft = palette.soft
    SectionTitle("术语注释") { Text("编辑加注，非原文", style = Type.foot, color = soft) }
    Column(Modifier.padding(top = 12.dp)) {
        notes.forEachIndexed { i, t ->
            ListRow(i, notes.size) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(buildAnnotatedString { append(t.zh); withStyle(SpanStyle(color = soft, fontSize = Type.foot.fontSize, fontWeight = androidx.compose.ui.text.font.FontWeight.Normal)) { append("  ${t.en}") } }, style = Type.head)
                    if (t.note.isNotBlank()) Text(t.note, style = Type.sub, color = soft)
                }
            }
        }
    }
}
