package com.omniqa.learning.ui

import androidx.lifecycle.compose.LifecycleResumeEffect
import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.omniqa.learning.BuildConfig
import com.omniqa.learning.core.ArtLook
import com.omniqa.learning.core.DailyList
import com.omniqa.learning.core.Feature
import com.omniqa.learning.core.PushDay
import com.omniqa.learning.core.Reminder
import com.omniqa.learning.core.Route
import com.omniqa.learning.core.Tab
import com.omniqa.learning.core.When
import com.omniqa.learning.core.filled
import java.time.LocalDate
import kotlin.math.max
import kotlin.math.roundToInt

@Composable fun HomePage() {
    val model = LocalModel.current
    val d = model.daily
    val cards = Feature.pick(d, model.contents)
    val shelves = d.shelves
    val full = shelves.filter { it.items.isNotEmpty() }
    Page("今日", large = true, subtitle = PushDay.name(LocalDate.now().toString()).replace(" 周", " 星期"), refresh = { model.refresh() }, actions = { SearchBtn(); IconBtn(Glyph.Me, "我的") { model.push(Route.Me) } }) {
        if (shelves.isNotEmpty()) block("bar", 18.dp) { TodayBar(d, shelves) }
        else d.quiet?.let { block("quiet", 14.dp) { Text(it, Modifier.padding(horizontal = 4.dp), style = Type.sub, color = palette.soft) } }
        if (full.isEmpty()) cards.forEachIndexed { i, x -> block("card-${x.artId}", if (i == 0) 18.dp else 14.dp) { FeatureCard(x) { model.push(x.route) } } }
        full.forEach { s ->
            block("shelf-${s.id}") { SectionTitle(s.name) { Text("${s.items.size} 篇" + if (s.coming > 0) "，还有 ${s.coming} 篇稍后发布" else "", style = Type.sub, color = palette.soft) } }
            s.items.forEach { x -> block("daily-${x.id}", 14.dp) { FeatureCard(Feature(x, "今日文章"), small = cards.firstOrNull()?.route != Route.Daily(x.id) || x.read) { model.push(Route.Daily(x.id)) } } }
        }
        val more = d.items.filter { x -> x.day != d.today && cards.none { it.route == Route.Daily(x.id) } }
        if (d.configured && d.items.isNotEmpty()) {
            block("more") { SectionTitle("更多文章") { Act("往期文章") { model.push(Route.Archive) } } }
            rows(more.take(3), "more", { it.id }, click = { model.push(Route.Daily(it.id)) }) { DailyRow(it, d.today) }
        }
        if (model.quizzes == null) { item { Waiting(160.dp) }; return@Page }

        val results = model.newResults
        if (model.todo.isNotEmpty() || model.pendingReviews > 0 || results.isNotEmpty() || model.alerts.isNotEmpty()) {
            block("todo") { SectionTitle("待办") }
            model.alerts.firstOrNull()?.let { first ->
                block("alert", 12.dp) { Entry(Glyph.Flag, first.title, if (model.alerts.size > 1) "还有 ${model.alerts.size - 1} 项运行异常" else "运行异常", if (model.alerts.any { it.isError }) palette.bad else palette.accent) { model.push(Route.Alerts) } }
            }
            rows(model.todo, "todo", { it.id }, click = { model.openQuiz(it) }) { QuizRow(it, icon = true) }
            if (model.pendingReviews > 0) block("reviews", 12.dp) { Entry(Glyph.Review, "${model.pendingReviews} 篇译文等你复核") { model.select(Tab.Manage) } }
            rows(results, "result", { it.id }, click = { model.openQuiz(it) }) { QuizRow(it, icon = true) }
        }
        block("updates") { SectionTitle("最近更新") { if (model.contents.size > 5) Act("全部") { model.select(Tab.Learn) } } }
        val recent = model.contents.filter { it.published }.take(5)
        if (recent.isEmpty()) block("none", 12.dp) { Card { Empty(Glyph.Book, "还没有学习内容", "有人发布课程或资料后，会显示在这里") } }
        else rows(recent, "content", { it.id }, click = { model.push(Route.Content(it.id)) }) { ContentRow(it) }
    }
}

@Composable fun SearchBtn() { val model = LocalModel.current; IconBtn(Glyph.Search, "搜索") { model.push(Route.Search) } }

/** 今天的总览：一共几篇、哪些板块各几篇。 */
@OptIn(ExperimentalLayoutApi::class)
@Composable private fun TodayBar(daily: DailyList, shelves: List<DailyList.Shelf>) {
    val items = daily.todayItems
    val coming = shelves.sumOf { it.coming }
    val left = items.count { !it.read }
    val said = listOfNotNull(
        if (items.isEmpty()) null else "约 ${items.sumOf { max(1, it.minutes ?: 1) }} 分钟", if (items.isEmpty()) null else if (left == 0) "已全部读完" else if (left < items.size) "还有 $left 篇没读" else null,
        if (coming == 0) null else if (daily.state == "waiting") "${daily.publishAt.orEmpty()} 发布" else "还有 $coming 篇会陆续发布",
    ).joinToString("，")
    Column(Modifier.padding(horizontal = 4.dp), Arrangement.spacedBy(4.dp)) {
        Text("今天 ${items.size + coming} 篇", style = Type.title)
        if (said.isNotEmpty()) Text(said, style = Type.sub, color = palette.soft)
        FlowRow(Modifier.padding(top = 8.dp), Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp)) {
            shelves.forEach { s ->
                val soon = s.items.isEmpty()
                val tint = if (soon) palette.soft else palette.accent
                Row(Modifier.clip(CircleShape).background(if (soon) palette.sunken else tint.copy(alpha = 0.13f)).semantics(mergeDescendants = true) { }.padding(horizontal = 13.dp, vertical = 7.dp), Arrangement.spacedBy(7.dp)) { Text(s.name, style = Type.sub, color = tint); Text("${if (soon) s.coming else s.items.size}", style = Type.sub.bold(), color = tint) }
            }
        }
    }
}

/** 三种版式按编号轮换：文字压在画面下部、画面在上文字在同色面板里、大标题在上画面在下。 */
@Composable fun FeatureCard(x: Feature, small: Boolean = false, click: () -> Unit) {
    val look = ArtLook.of(x.topic, x.artId)
    val shape = RoundedCornerShape(28.dp)
    Box(Modifier.fillMaxWidth().press(click).shadow(10.dp, shape, ambientColor = Color.Black.copy(alpha = 0.35f), spotColor = Color.Black.copy(alpha = 0.35f)).clip(shape).semantics(mergeDescendants = true) { }.testTag("feature")) {
        when (if (small) 0 else look.layout) {
            1 -> Column {
                Box(Modifier.fillMaxWidth().height(262.dp)) { Art(x.topic, x.artId, Modifier.matchParentSize()); Pills(x, Modifier.padding(18.dp)) }
                Column(Modifier.fillMaxWidth().background(Color.Black.copy(alpha = 0.12f).compositeOver(look.colors[0])).padding(20.dp)) { Words(x, false); Foot(x) }
            }
            2 -> {
                Art(x.topic, x.artId, Modifier.matchParentSize())
                Box(Modifier.matchParentSize().background(Brush.verticalGradient(0f to Color.Black.copy(alpha = 0.76f), 0.4f to Color.Black.copy(alpha = 0.58f), 0.7f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.6f))))
                Tall(430.dp) { Column { Pills(x, Modifier.padding(bottom = 18.dp)); Words(x, false) }; Column(Modifier.padding(top = 120.dp)) { Foot(x) } }
            }
            else -> {
                Art(x.topic, x.artId, Modifier.matchParentSize().artShade())
                Tall(if (small) 206.dp else 430.dp) { Pills(x); Column(Modifier.padding(top = if (small) 40.dp else 130.dp)) { Words(x, small); Foot(x) } }
            }
        }
    }
}
@Composable private fun Tall(min: Dp, content: @Composable () -> Unit) = Column(Modifier.fillMaxWidth().heightIn(min = min).padding(18.dp), Arrangement.SpaceBetween) { content() }
@Composable private fun Pills(x: Feature, modifier: Modifier = Modifier) = Row(modifier.fillMaxWidth(), Arrangement.SpaceBetween) { Pill(x.tag); if (x.read) Pill("已读") }
@Composable private fun Pill(text: String) = Text(text, Modifier.clip(CircleShape).background(Color.Black.copy(alpha = 0.36f)).padding(horizontal = 13.dp, vertical = 6.dp), style = Type.foot.semi(), color = Color.White)
@Composable private fun Words(x: Feature, small: Boolean) {
    Text(x.kind, style = Type.sub.semi(), color = Color.White.copy(alpha = 0.92f))
    Text(x.title, Modifier.padding(top = 4.dp), style = if (small) Type.title3 else Type.title, color = Color.White, maxLines = if (small) 2 else 4, overflow = TextOverflow.Ellipsis)
    if (!small) x.intro.filled?.let { Text(it, Modifier.padding(top = 8.dp), style = Type.sub, color = Color.White.copy(alpha = 0.9f), maxLines = 3, overflow = TextOverflow.Ellipsis) }
}
@Composable private fun Foot(x: Feature) = Row(Modifier.padding(top = 14.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
    Text(x.meta, Modifier.weight(1f), style = Type.foot, color = Color.White.copy(alpha = 0.88f), maxLines = 2)
    Box(Modifier.clip(CircleShape).background(Color.White).heightIn(min = 36.dp).padding(horizontal = 20.dp), Alignment.Center) { Text(if (x.read) "再读" else "阅读", style = Type.sub.bold(), color = Color.Black) }
}

/** 采集、翻译等环节的异常，只对管理员显示。 */
@Composable fun AlertsPage() {
    val model = LocalModel.current
    Page("运行异常", refresh = { model.loadHealth() }) {
        if (model.alerts.isEmpty()) { block { Empty(Glyph.Done, "一切正常", "采集、评估、翻译和备份都在运行") }; return@Page }
        rows(model.alerts, "alert", { it.key }, 12.dp) { x ->
            Column(Modifier.weight(1f), Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    Lead(Glyph.Flag, if (x.isError) palette.bad else palette.accent)
                    RowText(x.title, x.since?.let { "从 ${When.text(it)} 开始" }.orEmpty(), modifier = Modifier.weight(1f))
                    if (!x.isError) x.detail.filled?.let { Tip(it) }
                }
                if (x.isError) x.detail.filled?.let { Text(it, style = Type.sub, color = palette.soft) } // 错误的原因和处理办法直接显示
            }
        }
    }
}

@Composable fun MePage() {
    val model = LocalModel.current
    val context = LocalContext.current
    val u = model.user ?: return
    var editing by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    val done = model.quizzes.orEmpty().filter { it.mySubmission != null }
    val rates = done.filter { it.resultsReleased && it.totalPoints > 0 }.mapNotNull { q -> q.mySubmission?.totalScore?.let { it / q.totalPoints } }
    Page("我的") {
        block(top = 12.dp) {
            Card { Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(58.dp).clip(CircleShape).background(palette.accent), Alignment.Center) { Text(u.name.take(1), style = Type.title2, color = palette.onAccent) }
                Column { Text(u.name, style = Type.title3); Text(listOfNotNull(u.username.takeIf { it != u.name }, if (u.isAdmin) "管理员" else "组员").joinToString("\u00a0· "), style = Type.sub, color = palette.soft) }
            } }
        }
        block(top = 16.dp) {
            Rows({ i, n -> Fact(i, n, "参加过的考试", "${done.size} 场") }, { i, n -> Fact(i, n, "平均得分率", if (rates.isEmpty()) "暂无成绩" else "${(rates.average() * 100).roundToInt()}%") })
        }
        block(top = 16.dp) { ReminderCard() }
        block(top = 16.dp) { Rows({ i, n -> Fact(i, n, "服务器地址", model.server.substringAfter("://")) { editing = true } }, { i, n -> Fact(i, n, "版本", BuildConfig.VERSION_NAME) }) }
        block(top = 16.dp) { ListRow(0, 1, click = { leaving = true }) { Text("退出登录", style = Type.head, color = palette.bad) } }
    }
    if (editing) ServerSheet { editing = false }
    if (leaving) Ask("退出登录？", "没有交卷的答案会保留在这台手机上。", "退出", { leaving = false }, danger = true) { model.signOut() }
}
@Composable private fun Fact(i: Int, n: Int, name: String, value: String, click: (() -> Unit)? = null) = ListRow(i, n, click = click) { Text(name, Modifier.weight(1f)); Text(value, style = Type.body, color = palette.soft); if (click != null) Chevron() }

/** 打开提醒。安卓 13 起要先征得同意。 */
@Composable fun rememberReminder(changed: (Boolean) -> Unit): () -> Unit {
    val context = LocalContext.current
    val model = LocalModel.current
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { changed(Reminder.turnOn(context, model.store)) }
    return { if (Build.VERSION.SDK_INT >= 33 && !Reminder.turnOn(context, model.store)) ask.launch(Manifest.permission.POST_NOTIFICATIONS) else changed(Reminder.turnOn(context, model.store)) }
}

@Composable private fun ReminderCard() {
    val context = LocalContext.current
    val model = LocalModel.current
    var on by remember { mutableStateOf(Reminder.isOn(context, model.store)) }
    var denied by remember { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) { on = Reminder.isOn(context, model.store); if (on) denied = false; onPauseOrDispose {} } // 可能刚从系统设置回来
    val turnOn = rememberReminder { on = it; denied = !it }
    val tip = "有新文章时在本机提醒，每天最多一次。" + (if (model.user?.isAdmin == true) "有需要处理的告警时也会提醒。" else "") + "时间由系统安排，可能晚于发布时间。"
    Group(error = if (denied) "通知权限已关闭，请在系统“设置”里允许后再打开。" else null) { SwitchRow("每日文章提醒", on, tip) { if (it) turnOn() else { Reminder.turnOff(context, model.store); on = false } } }
}
