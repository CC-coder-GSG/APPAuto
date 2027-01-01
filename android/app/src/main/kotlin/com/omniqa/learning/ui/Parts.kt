package com.omniqa.learning.ui

import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.Screen
import com.omniqa.learning.core.Tone
import com.omniqa.learning.core.filled
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

val LocalModel = staticCompositionLocalOf<AppModel> { error("没有 AppModel") }
val LocalScreen = staticCompositionLocalOf<Screen> { error("没有 Screen") }

/** 记在这一页里的数据：往里走再退回来、转屏都还在，退出这页才丢掉。 */
@Composable fun <T> kept(key: String, make: () -> T): T {
    val s = LocalScreen.current
    @Suppress("UNCHECKED_CAST")
    return remember(s, key) { s.kept.getOrPut(key) { make() } as T }
}

// MARK: 页面

/** 普通页面的统一边距和阅读宽度。 */
fun Modifier.page() = fillMaxWidth().wrapContentWidth().widthIn(max = 720.dp).fillMaxWidth().padding(horizontal = 18.dp)

/** 页面底色。顶部一层很淡的暖色，内容往上滚时淡出，免得和顶栏之间有一条边。 */
@Composable fun Modifier.backdrop(on: Boolean = true): Modifier {
    val p = palette
    val k by animateFloatAsState(if (on) 1f else 0f, label = "backdrop")
    return background(p.canvas).drawBehind { drawRect(Brush.verticalGradient(0f to p.accent.copy(alpha = (if (p.dark) 0.13f else 0.12f) * k), 1f to Color.Transparent, endY = 340.dp.toPx())) }
}

/** 顶栏、下拉刷新、滚动内容和底部操作条。large 用在一级页面：没有返回键，标题用大字，往下滚时缩小。headed 表示正文开头已有大标题，往下滚以后顶栏才显示标题。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Page(
    title: String, tip: String? = null, large: Boolean = false, subtitle: String? = null, refresh: (suspend () -> Unit)? = null, actions: @Composable RowScope.() -> Unit = {}, bottom: (@Composable () -> Unit)? = null,
    close: Boolean = false, headed: Boolean = false, onBack: (() -> Unit)? = null, state: LazyListState = kept("scroll") { LazyListState() }, content: LazyListScope.() -> Unit,
) {
    val p = palette
    val scrolled by remember(state) { derivedStateOf { state.firstVisibleItemIndex > 0 || state.firstVisibleItemScrollOffset > 24 } }
    Column(Modifier.fillMaxSize().backdrop(!scrolled)) {
        TopBar(if (headed && !scrolled) "" else title, tip, large = large, close = close, onBack = onBack, scrolled = scrolled, actions = actions)
        Refreshing(refresh, Modifier.weight(1f)) {
            HoldArt(state)
            LazyColumn(Modifier.fillMaxSize().testTag("page"), state) {
                if (subtitle != null) item(key = "subtitle") { Text(subtitle, Modifier.page().padding(start = 2.dp), style = Type.sub, color = p.soft) }
                content()
                item(key = "page-end") { Spacer(Modifier.height(if (bottom == null) 32.dp else 20.dp)) ; if (!large && bottom == null) Spacer(Modifier.navigationBarsPadding()) }
            }
        }
        if (bottom != null) Box(Modifier.fillMaxWidth().background(p.canvas).drawBehind { drawLine(p.line, Offset.Zero, Offset(size.width, 0f), 1f) }.windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))) { bottom() }
        else Spacer(Modifier.windowInsetsPadding(WindowInsets.ime))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Refreshing(refresh: (suspend () -> Unit)?, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    if (refresh == null) { Box(modifier, content = content); return }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    PullToRefreshBox(busy, { scope.launch { busy = true; try { refresh() } finally { busy = false } } }, modifier, content = content)
}

@Composable fun TopBar(title: String, tip: String? = null, large: Boolean = false, close: Boolean = false, onBack: (() -> Unit)? = null, scrolled: Boolean = false, modifier: Modifier = Modifier, actions: @Composable RowScope.() -> Unit = {}) {
    val p = palette
    val model = LocalModel.current
    val k by animateFloatAsState(if (large && !scrolled) 1f else 0f, label = "title")
    val bg by animateColorAsState(if (scrolled) p.canvas else p.canvas.copy(alpha = 0f), label = "bar")
    Row(modifier.fillMaxWidth().background(bg).statusBarsPadding().height(if (large) (56 + 8 * k).dp else 56.dp).padding(start = if (large) 20.dp else 4.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        if (!large) IconBtn(if (close) Glyph.Close else Glyph.Back, if (close) "关闭" else "返回", onClick = onBack ?: { model.back(); Unit })
        Row(Modifier.weight(1f).padding(start = if (large) 0.dp else 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f, fill = false).semantics { heading() }, style = if (large) Type.title3.copy(fontSize = (18 + 12 * k).sp) else Type.title3, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (tip != null) { Spacer(Modifier.size(7.dp)); Tip(tip) }
        }
        actions()
    }
}

@Composable fun IconBtn(g: Glyph, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, tint: Color = LocalContentColor.current, size: Dp = 23.dp, onClick: () -> Unit) {
    Box(modifier.size(46.dp).clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = label }, Alignment.Center) { Glyph(g, size, tint.copy(alpha = if (enabled) 1f else 0.35f)) }
}

/** 一段内容。top 是和上面的间距。 */
fun LazyListScope.block(key: Any? = null, top: Dp = 26.dp, content: @Composable ColumnScope.() -> Unit) = item(key = key) { Column(Modifier.page().padding(top = top), content = content) }

/** 白底圆角列表，行间细线。click 为空时由行自己处理点击。 */
fun <T> LazyListScope.rows(data: List<T>, name: String, id: (T) -> Any, top: Dp = 12.dp, click: ((T) -> Unit)? = null, row: @Composable RowScope.(T) -> Unit) {
    items(data.size, key = { "$name-${id(data[it])}" }) { i ->
        val x = data[i]
        ListRow(i, data.size, Modifier.page().padding(top = if (i == 0) top else 0.dp), click?.let { { it(x) } }) { row(x) }
    }
}

@Composable fun ListRow(i: Int, count: Int, modifier: Modifier = Modifier, click: (() -> Unit)? = null, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) {
    val p = palette
    val shape = RoundedCornerShape(if (i == 0) 24.dp else 0.dp, if (i == 0) 24.dp else 0.dp, if (i == count - 1) 24.dp else 0.dp, if (i == count - 1) 24.dp else 0.dp)
    Row(
        modifier.fillMaxWidth().clip(shape).background(p.surface).drawBehind { if (i < count - 1) drawLine(p.line, Offset(16.dp.toPx(), size.height), Offset(size.width, size.height), 1.dp.toPx()) }
            .then(if (click != null) Modifier.clickable(enabled = enabled, role = Role.Button, onClick = click) else Modifier).alpha(if (enabled) 1f else 0.5f).heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 14.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically, content = content,
    )
}

/** 固定的几行，空着的跳过。 */
@Composable fun Rows(vararg rows: (@Composable (Int, Int) -> Unit)?) { val xs = rows.filterNotNull(); Column { xs.forEachIndexed { i, r -> r(i, xs.size) } } }

@Composable fun Card(modifier: Modifier = Modifier, pad: Dp = 18.dp, color: Color = palette.surface, click: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(color).then(if (click != null) Modifier.clickable(role = Role.Button, onClick = click) else Modifier).padding(pad), content = content)
}

/** 整张卡片是一个入口。 */
@Composable fun Entry(g: Glyph, title: String, note: String = "", tint: Color = palette.accent, modifier: Modifier = Modifier, trailing: (@Composable () -> Unit)? = null, click: () -> Unit) =
    ListRow(0, 1, modifier, click) { Lead(g, tint); RowText(title, note, modifier = Modifier.weight(1f)); trailing?.invoke(); Chevron() }

// MARK: 说明图标与气泡

/** 说明收进一个小图标，点开才显示。讲“这是什么、怎么运作”的固定说明用它；状态、错误和操作后果仍直接写在页面上。 */
@Composable fun Tip(text: String, modifier: Modifier = Modifier) {
    var shown by remember { mutableStateOf(false) }
    Box(modifier.size(20.dp).clickable(remember { MutableInteractionSource() }, null, role = Role.Button) { shown = true }.semantics { contentDescription = "说明" }.testTag("tip"), Alignment.Center) {
        Glyph(Glyph.Info, 17.dp, palette.soft)
        if (shown) Bubble({ shown = false }) { Text(text, style = Type.sub, modifier = Modifier.testTag("tipText")) }
    }
}

/** 文字后面跟一个说明图标。 */
@Composable fun Head(text: String, tip: String? = null, style: TextStyle = Type.foot, color: Color = palette.soft, modifier: Modifier = Modifier) =
    Row(modifier, Arrangement.spacedBy(6.dp), Alignment.CenterVertically) { Text(text, style = style, color = color); if (tip != null) Tip(tip) }

/** 指着某个位置的气泡，优先放在上方，放不下换到下方。at 是相对锚点的范围，为空就指着整个锚点。 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable fun Bubble(dismiss: () -> Unit, at: IntRect? = null, content: @Composable ColumnScope.() -> Unit) {
    val p = palette
    val place = remember(at) {
        object : PopupPositionProvider {
            override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
                val a = at?.let { IntRect(anchorBounds.left + it.left, anchorBounds.top + it.top, anchorBounds.left + it.right, anchorBounds.top + it.bottom) } ?: anchorBounds
                val x = (a.center.x - popupContentSize.width / 2).coerceIn(0, (windowSize.width - popupContentSize.width).coerceAtLeast(0))
                val above = a.top - popupContentSize.height
                return IntOffset(x, if (above >= 90) above else a.bottom.coerceAtMost((windowSize.height - popupContentSize.height).coerceAtLeast(0)))
            }
        }
    }
    Popup(place, dismiss, androidx.compose.ui.window.PopupProperties(focusable = true)) {
        Column(Modifier.semantics { testTagsAsResourceId = true }.padding(10.dp).shadow(14.dp, RoundedCornerShape(20.dp)).clip(RoundedCornerShape(20.dp)).background(if (p.dark) p.sunken else p.surface).widthIn(max = 300.dp).padding(18.dp), Arrangement.spacedBy(6.dp), content = content)
    }
}

// MARK: 文字与标记

@Composable fun SectionTitle(text: String, tip: String? = null, modifier: Modifier = Modifier, trailing: @Composable () -> Unit = {}) {
    Row(modifier.fillMaxWidth().padding(horizontal = 4.dp).heightIn(min = 30.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Row(Modifier.weight(1f), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) { Text(text, Modifier.weight(1f, fill = false).semantics { heading() }, style = Type.title3); if (tip != null) Tip(tip) }
        trailing()
    }
}

@Composable fun RowText(title: String, note: String = "", detail: String? = null, modifier: Modifier = Modifier) {
    Column(modifier, Arrangement.spacedBy(3.dp)) {
        Text(title, style = Type.head)
        detail.filled?.let { Text(it, style = Type.sub, color = palette.soft, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        if (note.isNotEmpty()) Text(note, style = Type.foot, color = palette.soft)
    }
}

@Composable fun Lead(g: Glyph, tint: Color = palette.accent) = Box(Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(tint.copy(alpha = 0.13f)), Alignment.Center) { Glyph(g, 21.dp, tint) }

@Composable fun Chevron() = Glyph(Glyph.Next, 17.dp, palette.soft.copy(alpha = 0.6f))

@Composable fun Tag(text: String, tint: Color = palette.soft) = Text(text, Modifier.clip(CircleShape).background(tint.copy(alpha = 0.13f)).padding(horizontal = 9.dp, vertical = 3.dp), style = Type.small.medium(), color = tint, maxLines = 1)

val Tone.color: Color @Composable get() = when (this) { Tone.Plain -> palette.soft; Tone.Hot -> palette.accent; Tone.Good -> palette.good; Tone.Bad -> palette.bad }

@Composable fun Notice(g: Glyph, text: String, tint: Color = palette.accent, modifier: Modifier = Modifier, extra: @Composable () -> Unit = {}) {
    Row(modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(tint.copy(alpha = 0.11f)).padding(14.dp), Arrangement.spacedBy(10.dp)) {
        Glyph(g, 20.dp, tint)
        Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) { Text(text, style = Type.sub); extra() }
    }
}

@Composable fun Empty(g: Glyph, title: String, note: String = "", modifier: Modifier = Modifier, action: @Composable () -> Unit = {}) {
    Column(modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 56.dp), Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally) {
        Glyph(g, 46.dp, palette.soft.copy(alpha = 0.75f))
        Text(title, style = Type.title3, textAlign = TextAlign.Center)
        if (note.isNotEmpty()) Text(note, style = Type.sub, color = palette.soft, textAlign = TextAlign.Center)
        action()
    }
}

@Composable fun Spin(modifier: Modifier = Modifier, size: Dp = 32.dp, tint: Color = palette.accent) = CircularProgressIndicator(modifier.size(size), tint, strokeWidth = (size.value / 11).dp)
@Composable fun Waiting(height: Dp = 260.dp) = Box(Modifier.fillMaxWidth().height(height), Alignment.Center) { Spin() }

@Composable fun Labeled(label: String, text: String) = Column(verticalArrangement = Arrangement.spacedBy(3.dp)) { Text(label, style = Type.foot, color = palette.soft); Select { Text(text) } }

@Composable fun Select(content: @Composable () -> Unit) = androidx.compose.foundation.text.selection.SelectionContainer(content = content)

// MARK: 按钮与开关

enum class Look { Strong, Soft, Plain, Danger }

@Composable fun Btn(text: String, modifier: Modifier = Modifier, look: Look = Look.Strong, icon: Glyph? = null, enabled: Boolean = true, busy: Boolean = false, small: Boolean = false, onClick: () -> Unit) {
    val p = palette
    val (bg, fg) = when (look) { Look.Strong -> p.accent to p.onAccent; Look.Soft -> p.accent.copy(alpha = 0.13f) to p.accent; Look.Plain -> p.sunken to p.text; Look.Danger -> p.bad.copy(alpha = 0.12f) to p.bad }
    Row(
        modifier.alpha(if (enabled) 1f else 0.45f).clip(CircleShape).background(bg).clickable(enabled = enabled && !busy, role = Role.Button, onClick = onClick).heightIn(min = if (small) 36.dp else 48.dp).padding(horizontal = if (small) 15.dp else 20.dp, vertical = 6.dp),
        Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
    ) {
        if (busy) Spin(size = 20.dp, tint = fg) else {
            if (icon != null) Glyph(icon, if (small) 17.dp else 20.dp, fg)
            Text(text, style = if (small) Type.sub.semi() else Type.head, color = fg, textAlign = TextAlign.Center)
        }
    }
}

/** 文字按钮。 */
@Composable fun Act(text: String, modifier: Modifier = Modifier, tint: Color = palette.accent, enabled: Boolean = true, onClick: () -> Unit) =
    Text(text, modifier.clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 8.dp, vertical = 5.dp), style = Type.sub.semi(), color = tint.copy(alpha = if (enabled) 1f else 0.4f))

/** 带说明图标的开关。整行可点，图标除外。 */
@Composable fun SwitchRow(title: String, on: Boolean, tip: String? = null, note: String = "", enabled: Boolean = true, modifier: Modifier = Modifier, change: (Boolean) -> Unit) {
    Row(modifier.fillMaxWidth().toggleable(on, enabled = enabled, role = Role.Switch, onValueChange = change).heightIn(min = 44.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) { Text(title, Modifier.weight(1f, fill = false)); if (tip != null) Tip(tip) }
            if (note.isNotEmpty()) Text(note, style = Type.foot, color = palette.soft)
        }
        Switch(on, null, enabled = enabled)
    }
}

/** 二选一、三选一。 */
@Composable fun <T> Segments(items: List<Pair<T, String>>, selected: T, modifier: Modifier = Modifier, enabled: Boolean = true, pick: (T) -> Unit) {
    val p = palette
    Row(modifier.fillMaxWidth().clip(CircleShape).background(p.sunken).padding(4.dp), Arrangement.spacedBy(2.dp)) {
        items.forEach { (k, name) ->
            val on = k == selected
            val bg by animateColorAsState(if (on) p.surface else Color.Transparent, label = "seg")
            Box(Modifier.weight(1f).clip(CircleShape).background(bg).selectable(on, enabled, Role.Tab) { pick(k) }.heightIn(min = 38.dp).padding(horizontal = 4.dp), Alignment.Center) {
                Text(name, style = if (on) Type.sub.semi() else Type.sub, color = if (on) p.text else p.soft, maxLines = 1)
            }
        }
    }
}

/** 可横向滑动的筛选按钮。 */
@Composable fun <T> FilterBar(items: List<Pair<T, String>>, selected: T, modifier: Modifier = Modifier, pick: (T) -> Unit) {
    val p = palette
    Row(modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 18.dp), Arrangement.spacedBy(9.dp)) {
        items.forEach { (k, name) ->
            val on = k == selected
            val bg by animateColorAsState(if (on) p.accent else p.surface, label = "chip")
            Box(Modifier.clip(CircleShape).background(bg).selectable(on, role = Role.Tab) { pick(k) }.heightIn(min = 40.dp).padding(horizontal = 16.dp), Alignment.Center) { Text(name, style = if (on) Type.sub.semi() else Type.sub, color = if (on) p.onAccent else p.text, maxLines = 1) }
        }
    }
}

/** 加减一个数。 */
@Composable fun Stepper(value: Int, range: IntRange, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, change: (Int) -> Unit) {
    Row(modifier.clip(CircleShape).background(palette.sunken), verticalAlignment = Alignment.CenterVertically) {
        IconBtn(Glyph.Minus, "减少$label", Modifier.size(42.dp), enabled && value > range.first, size = 18.dp) { change(value - 1) }
        Text("$value", Modifier.widthIn(min = 22.dp), style = Type.head, textAlign = TextAlign.Center)
        IconBtn(Glyph.Plus, "增加$label", Modifier.size(42.dp), enabled && value < range.last, size = 18.dp) { change(value + 1) }
    }
}

// MARK: 填写

@Composable fun Field(value: String, change: (String) -> Unit, hint: String, modifier: Modifier = Modifier, lines: IntRange = 1..1, keyboard: KeyboardOptions = KeyboardOptions.Default, actions: KeyboardActions = KeyboardActions.Default, secret: VisualTransformation = VisualTransformation.None, enabled: Boolean = true, style: TextStyle = Type.body, color: Color = palette.sunken, bad: Boolean = false) {
    val p = palette
    var focused by remember { mutableStateOf(false) }
    val edge by animateColorAsState(if (bad) p.bad else if (focused) p.accent else Color.Transparent, label = "edge")
    BasicTextField(
        value, change, modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused }.semantics { contentDescription = hint }, enabled = enabled, textStyle = style.copy(color = if (enabled) p.text else p.soft), cursorBrush = SolidColor(p.accent), singleLine = lines.last == 1, minLines = lines.first,
        maxLines = lines.last, keyboardOptions = keyboard, keyboardActions = actions, visualTransformation = secret,
    ) { inner ->
        Box(Modifier.clip(RoundedCornerShape(16.dp)).background(color).border(edge).padding(horizontal = 15.dp, vertical = 13.dp)) {
            if (value.isEmpty()) Text(hint, style = style, color = p.soft.copy(alpha = 0.8f))
            inner()
        }
    }
}
private fun Modifier.border(c: Color, shape: Shape = RoundedCornerShape(16.dp)) = then(Modifier.drawBehind { val w = 2.dp.toPx(); drawRoundRect(c, style = androidx.compose.ui.graphics.drawscope.Stroke(w), cornerRadius = androidx.compose.ui.geometry.CornerRadius(16.dp.toPx())) })

/** 填写页的一组：标题、说明图标和内容。 */
@Composable fun Group(title: String? = null, tip: String? = null, error: String? = null, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier, Arrangement.spacedBy(8.dp)) {
        if (title != null) Head(title, tip, modifier = Modifier.padding(horizontal = 6.dp))
        Card(pad = 14.dp) { Column(verticalArrangement = Arrangement.spacedBy(12.dp), content = content) }
        if (error != null) Text(error, Modifier.padding(horizontal = 6.dp).testTag("error"), style = Type.sub, color = palette.bad)
    }
}

val plainKeyboard = KeyboardOptions(autoCorrectEnabled = false, capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.None)
val urlKeyboard = plainKeyboard.copy(keyboardType = KeyboardType.Uri)
val numberKeyboard = plainKeyboard.copy(keyboardType = KeyboardType.Decimal)

// MARK: 弹出

/** 确认操作的后果直接写在弹窗里。 */
@Composable fun Ask(title: String, text: String, yes: String, dismiss: () -> Unit, no: String = "取消", danger: Boolean = false, onNo: () -> Unit = {}, extra: (@Composable () -> Unit)? = null, enabled: Boolean = true, onYes: () -> Unit) {
    AlertDialog(
        dismiss, { Act(yes, tint = if (danger) palette.bad else palette.accent, enabled = enabled) { dismiss(); onYes() } }, dismissButton = { Act(no, tint = palette.soft) { dismiss(); onNo() } },
        title = { Text(title, style = Type.title3) }, text = { Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { if (text.isNotEmpty()) Text(text, style = Type.sub.copy(color = palette.soft)); extra?.invoke() } }, containerColor = palette.surface, shape = RoundedCornerShape(26.dp),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun BottomSheet(title: String, dismiss: () -> Unit, tip: String? = null, locked: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    val hold by rememberUpdatedState(locked)
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !hold })
    ModalBottomSheet({ if (!locked) dismiss() }, sheetState = state, containerColor = palette.canvas, contentColor = palette.text, shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)) {
        Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.ime).verticalScroll(rememberScrollState()).padding(horizontal = 18.dp).padding(bottom = 22.dp), Arrangement.spacedBy(16.dp)) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) { Text(title, Modifier.semantics { heading() }, style = Type.title2); if (tip != null) Tip(tip) }
            content()
        }
    }
}

class MenuScope(private val close: () -> Unit) {
    @Composable fun Choice(text: String, icon: Glyph? = null, note: String = "", danger: Boolean = false, checked: Boolean = false, enabled: Boolean = true, click: () -> Unit) {
        val tint = if (danger) palette.bad else palette.text
        DropdownMenuItem(
            { Column { Text(text, style = Type.body, color = tint); if (note.isNotEmpty()) Text(note, style = Type.foot, color = palette.soft) } }, { close(); click() }, enabled = enabled,
            leadingIcon = icon?.let { { Glyph(it, 20.dp, tint) } }, trailingIcon = if (checked) { { Glyph(Glyph.Check, 18.dp, palette.accent) } } else null,
        )
    }
}
@Composable fun Menu(open: Boolean, dismiss: () -> Unit, content: @Composable MenuScope.() -> Unit) = DropdownMenu(open, dismiss, containerColor = if (palette.dark) palette.sunken else palette.surface, shape = RoundedCornerShape(18.dp)) { MenuScope(dismiss).content() }

/** 点开一个菜单的图标按钮。 */
@Composable fun MenuBtn(g: Glyph, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable MenuScope.() -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) { IconBtn(g, label, enabled = enabled) { open = true }; Menu(open, { open = false }, content) }
}

/** 底部一句话提示，3 秒后消失，同时读给读屏软件。 */
@Composable fun Toast(modifier: Modifier = Modifier) {
    val model = LocalModel.current
    val text = model.toast
    var last by remember { mutableStateOf("") }
    if (text != null) last = text
    LaunchedEffect(text) { if (text != null) { delay(if (text.length > 24) 4500 else 3000); if (model.toast == text) model.toast = null } }
    AnimatedVisibility(text != null, modifier, enter = fadeIn() + slideInVertically { it / 2 }, exit = fadeOut() + slideOutVertically { it / 2 }) {
        Text(
            last, Modifier.padding(horizontal = 24.dp, vertical = 10.dp).shadow(10.dp, RoundedCornerShape(22.dp)).clip(RoundedCornerShape(22.dp)).background(if (palette.dark) Color(0xFFF1EAE3) else Color(0xFF2A2420)).padding(horizontal = 20.dp, vertical = 13.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("toast"),
            style = Type.sub.medium(), color = if (palette.dark) Color(0xFF1B1714) else Color.White, textAlign = TextAlign.Center,
        )
    }
}

// MARK: 加载

/** 加载 → 内容 / 出错重试。取到的数据留在这一页里，退回来不用再等。 */
class Loaded<T>(private val screen: Screen, private val model: AppModel, private val load: suspend () -> T) {
    var value by mutableStateOf<T?>(null)
    var error by mutableStateOf<String?>(null)
    var busy by mutableStateOf(false); private set

    fun start() { if (!busy && value == null) screen.scope.launch { again() } }
    /** 重新取一次；已有内容时出错只提示。 */
    suspend fun again() {
        busy = true
        try { value = load(); error = null } catch (e: Exception) { val said = model.handle(e, quiet = value == null); if (value == null) error = said } finally { busy = false }
    }
}
/** fresh 为真时，从里面的页面退回来再取一次。 */
@Composable fun <T> loaded(key: String = "main", fresh: Boolean = false, load: suspend () -> T): Loaded<T> {
    val screen = LocalScreen.current
    val model = LocalModel.current
    val x = kept("load:$key") { Loaded(screen, model, load) }
    LaunchedEffect(x) { if (fresh && x.value != null) screen.scope.launch { x.again() } else x.start() }
    return x
}
fun LazyListScope.state(x: Loaded<*>) {
    if (x.value != null) return
    item(key = "loading") { if (x.error != null) Failed(x) else Waiting() }
}
@Composable fun Failed(x: Loaded<*>, modifier: Modifier = Modifier) = Empty(Glyph.Warn, "没有打开", x.error.orEmpty(), modifier) { val scope = LocalScreen.current.scope; Btn("重试", Modifier.padding(top = 8.dp), busy = x.busy) { scope.launch { x.again() } } }

/** 整页都靠这份数据时用：没取到之前只有顶栏。 */
@Composable fun <T : Any> Loader(x: Loaded<T>, title: String = "", content: @Composable (T) -> Unit) {
    val v = x.value
    if (v != null) content(v) else Column(Modifier.fillMaxSize().backdrop()) { TopBar(title); if (x.error != null) Failed(x) else Box(Modifier.fillMaxSize(), Alignment.Center) { Spin(size = 40.dp) } }
}

/** 有没保存的内容时，返回前问一句。 */
@Composable fun GuardBack(on: Boolean, ask: () -> Unit) = BackHandler(on) { ask() }

/** 按下时轻微缩小。 */
@Composable fun Modifier.press(onClick: () -> Unit): Modifier {
    val source = remember { MutableInteractionSource() }
    var down by remember { mutableStateOf(false) }
    LaunchedEffect(source) { source.interactions.collect { down = it is androidx.compose.foundation.interaction.PressInteraction.Press } }
    val k by animateFloatAsState(if (down) 0.97f else 1f, label = "press")
    return graphicsLayer { scaleX = k; scaleY = k }.clickable(source, null, role = Role.Button, onClick = onClick)
}
