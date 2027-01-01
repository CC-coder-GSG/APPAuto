package com.omniqa.learning.ui

import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.semantics.testTagsAsResourceId
import android.app.Activity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.omniqa.learning.R
import com.omniqa.learning.core.Api
import com.omniqa.learning.core.AppModel
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Tab
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalComposeUiApi::class)
@Composable fun Root() {
    val model = LocalModel.current
    Box(Modifier.fillMaxSize().semantics { testTagsAsResourceId = true }.background(palette.canvas)) {
        when (val phase = model.phase) {
            AppModel.Phase.Launching -> { LaunchedEffect(Unit) { model.start() }; Box(Modifier.fillMaxSize().backdrop(), Alignment.Center) { Spin(size = 40.dp) } }
            is AppModel.Phase.SignedOut -> Login(phase.message)
            is AppModel.Phase.Offline -> Box(Modifier.fillMaxSize().backdrop(), Alignment.Center) {
                Empty(Glyph.Offline, "连接不上服务器", phase.message) { Row(Modifier.padding(top = 10.dp), Arrangement.spacedBy(12.dp)) { Btn("重试") { model.scope.launch { model.start() } }; Btn("退出登录", look = Look.Plain) { model.signOut() } } }
            }
            AppModel.Phase.Ready -> Main()
        }
        Toast(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding().padding(bottom = if (model.phase == AppModel.Phase.Ready && model.screen.route.isRoot) 84.dp else 70.dp))
    }
}

/** 状态栏图标的深浅。画面铺到状态栏下面时用浅色图标。 */
@Composable fun StatusIcons(light: Boolean) {
    val view = LocalView.current
    val window = (view.context as? Activity)?.window ?: return
    val dark = palette.dark
    SideEffect { WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = !light && !dark }
    DisposableEffect(Unit) { onDispose { WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = !dark } }
}

@Composable private fun Main() {
    val model = LocalModel.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(Unit) { model.refresh() }
    LaunchedEffect(lifecycle) { // 前台每 30 秒取一次，新文章和待复核的译文不用手动刷新；切到后台时停止
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { model.sync(); while (true) { delay(30_000); model.sync() } }
    }
    val screen = model.screen
    val depth = model.stack(model.tab).size
    val pull = remember { Animatable(0f) }
    BackHandler(depth == 1 && model.tab != Tab.Today) { model.select(Tab.Today) }
    PredictiveBackHandler(depth > 1) { progress ->
        try { progress.collect { pull.snapTo(it.progress) }; model.back() } catch (e: CancellationException) { throw e } finally { model.scope.launch { pull.snapTo(0f) } }
    }
    Column(Modifier.fillMaxSize()) {
        AnimatedContent(
            Triple(model.tab, depth, screen), Modifier.weight(1f).graphicsLayer { val k = pull.value; scaleX = 1 - 0.07f * k; scaleY = 1 - 0.07f * k; translationX = 26.dp.toPx() * k },
            transitionSpec = {
                val (tab, from) = initialState
                val (now, to) = targetState
                if (tab != now || from == to) fadeIn(tween(160)) togetherWith fadeOut(tween(110))
                else if (to > from) slideInHorizontally(tween(300)) { it / 4 } + fadeIn(tween(220)) togetherWith fadeOut(tween(160)) + slideOutHorizontally(tween(300)) { -it / 10 }
                else slideInHorizontally(tween(280)) { -it / 10 } + fadeIn(tween(200)) togetherWith fadeOut(tween(170)) + slideOutHorizontally(tween(280)) { it / 4 }
            }, label = "screen", contentKey = { it.third },
        ) { (_, _, s) -> CompositionLocalProvider(LocalScreen provides s) { Show(s.route) } }
        if (screen.route.isRoot) Tabs()
    }
}

@Composable private fun Tabs() {
    val model = LocalModel.current
    val p = palette
    val items = listOfNotNull(
        Triple(Tab.Today, "今日" to Glyph.Sun, model.unreadToday.size), Triple(Tab.Learn, "学习" to Glyph.Book, 0), Triple(Tab.Exam, "考试" to Glyph.Exam, model.todo.size),
        if (model.user?.isAdmin == true) Triple(Tab.Manage, "管理" to Glyph.Review, model.pendingReviews) else null,
    )
    NavigationBar(containerColor = if (p.dark) p.surface else Color(0xFFFCFAF7), contentColor = p.text, tonalElevation = 0.dp) {
        items.forEach { (tab, look, count) ->
            NavigationBarItem(
                model.tab == tab, { model.select(tab) }, { BadgedBox({ if (count > 0) Badge(containerColor = p.accent, contentColor = p.onAccent) { Text(if (count > 99) "99+" else "$count") } }) { Icon(look.second.vector, null, Modifier.size(24.dp)) } },
                label = { Text(look.first, style = Type.small.medium()) },
                colors = NavigationBarItemDefaults.colors(selectedIconColor = p.accent, selectedTextColor = p.accent, indicatorColor = p.accent.copy(alpha = 0.14f), unselectedIconColor = p.soft, unselectedTextColor = p.soft),
            )
        }
    }
}

@Composable private fun Show(route: Route) {
    when (route) {
        is Route.Home -> when (route.tab) { Tab.Today -> HomePage(); Tab.Learn -> LearnPage(); Tab.Exam -> ExamPage(); Tab.Manage -> ManagePage() }
        Route.Search -> SearchPage()
        Route.Me -> MePage()
        is Route.Daily -> DailyPage(route.id)
        Route.Archive -> ArchivePage()
        Route.Alerts -> AlertsPage()
        else -> MorePages(route)
    }
}

// MARK: 登录

@Composable private fun Login(message: String?) {
    val model = LocalModel.current
    val focus = LocalFocusManager.current
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf(false) }
    fun submit() {
        if (busy || username.isBlank() || password.isEmpty()) return
        focus.clearFocus(); busy = true; error = null
        model.scope.launch { try { model.signIn(username, password) } catch (e: Exception) { error = (e as? com.omniqa.learning.core.ApiError)?.message ?: "登录失败，请重试" }; busy = false }
    }
    StatusIcons(light = true)
    Box(Modifier.fillMaxSize()) {
        Art(1, 36, Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Color(0x80240A04)))
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding().navigationBarsPadding().imePadding().padding(horizontal = 28.dp).padding(top = 84.dp, bottom = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.widthIn(max = 440.dp).fillMaxWidth()) {
                Icon(painterResource(R.drawable.ic_brand), null, Modifier.size(78.dp, 56.dp), Color.White)
                Text("QA 学习", Modifier.padding(top = 20.dp), style = Type.large.copy(fontSize = Type.large.fontSize * 1.12f), color = Color.White)
                Text("使用测试管理平台的账号登录", Modifier.padding(top = 4.dp), color = Color.White.copy(alpha = 0.88f))
                Column(Modifier.padding(top = 32.dp), Arrangement.spacedBy(13.dp)) {
                    Glass(username, { username = it }, "用户名", KeyboardOptions(imeAction = ImeAction.Next, autoCorrectEnabled = false), KeyboardActions { focus.moveFocus(FocusDirection.Down) })
                    Glass(password, { password = it }, "密码", KeyboardOptions(imeAction = ImeAction.Go, keyboardType = KeyboardType.Password), KeyboardActions { submit() }, secret = true)
                    (error ?: message)?.let { Row(Modifier.testTag("loginError"), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) { Glyph(Glyph.Warn, 18.dp, Color.White); Text(it, style = Type.sub.medium(), color = Color.White) } }
                    val ready = !busy && username.isNotBlank() && password.isNotEmpty()
                    Box(Modifier.fillMaxWidth().clip(CircleShape).background(Color.White.copy(alpha = if (ready || busy) 1f else 0.6f)).clickable(enabled = ready, role = Role.Button) { submit() }.heightIn(min = 54.dp).testTag("login"), Alignment.Center) {
                        if (busy) Spin(size = 24.dp, tint = Color(0xFF9E3303)) else Text("登录", style = Type.head, color = Color(0xFF9E3303))
                    }
                }
                Row(Modifier.padding(top = 22.dp).align(Alignment.CenterHorizontally).clip(CircleShape).background(Color.Black.copy(alpha = 0.34f)).clickable(role = Role.Button) { editing = true }.semantics { contentDescription = "服务器地址 ${model.server}" }.padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    Glyph(Glyph.Server, 17.dp, Color.White); Text(model.server.substringAfter("://"), style = Type.foot.medium(), color = Color.White)
                }
            }
        }
    }
    if (editing) ServerSheet { editing = false }
}

@Composable private fun Glass(value: String, change: (String) -> Unit, hint: String, keyboard: KeyboardOptions, actions: KeyboardActions, secret: Boolean = false) {
    androidx.compose.foundation.text.BasicTextField(
        value, change, Modifier.fillMaxWidth().semantics { contentDescription = hint }, textStyle = Type.body.copy(color = Color.White), cursorBrush = SolidColor(Color.White), singleLine = true, keyboardOptions = keyboard, keyboardActions = actions,
        visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
    ) { inner -> Box(Modifier.clip(CircleShape).background(Color.Black.copy(alpha = 0.34f)).heightIn(min = 54.dp).padding(horizontal = 22.dp), Alignment.CenterStart) { if (value.isEmpty()) Text(hint, color = Color.White.copy(alpha = 0.78f)); inner() } }
}

@Composable fun ServerSheet(dismiss: () -> Unit) {
    val model = LocalModel.current
    var text by remember { mutableStateOf(model.server) }
    var bad by remember { mutableStateOf(false) }
    BottomSheet("服务器地址", dismiss, "默认地址在公司内外都能用。填内网地址时要带端口，例如 192.168.2.229:8000。更换后需要重新登录。") {
        Field(text, { text = it; bad = false }, "qa.geonest.site", keyboard = urlKeyboard, color = palette.surface, bad = bad)
        if (bad) Text("地址不正确", style = Type.sub, color = palette.bad)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Btn("恢复默认", Modifier.weight(1f), Look.Plain) { text = AppModel.DEFAULT_SERVER; bad = false }
            Btn("保存", Modifier.weight(1f)) { val url = Api.normalize(text); if (url == null) bad = true else { dismiss(); model.changeServer(url) } }
        }
    }
}
