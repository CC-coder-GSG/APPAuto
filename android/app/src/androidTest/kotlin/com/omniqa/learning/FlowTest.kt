package com.omniqa.learning

import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * 端到端流程，与 iOS 的 FlowTests 对应。需要一个可写的本机测试服务器，切勿指向生产：
 * adb reverse tcp:端口 tcp:端口
 * adb shell am instrument -w -e server http://127.0.0.1:端口 com.omniqa.learning.test/androidx.test.runner.AndroidJUnitRunner
 */
@RunWith(AndroidJUnit4::class)
class FlowTest {
    private val tool = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val context = tool.targetContext
    private val d = UiDevice.getInstance(tool)
    private val server = args.getString("server").orEmpty()

    @Before fun open() {
        assumeTrue("没有指定本地测试服务器", "127.0.0.1" in server)
        Configurator.getInstance().waitForIdleTimeout = 0 // 默认每找一次都等界面空闲，有动画时会等满 10 秒
        launch()
    }
    private fun launch() {
        context.startActivity(Intent(context, MainActivity::class.java).putExtra("reset", true).putExtra("server", server).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        see("密码")
    }

    // MARK: 找和点

    private val screen get() = d.findObjects(By.pkg(d.currentPackageName)).mapNotNull { runCatching { it.text ?: it.contentDescription }.getOrNull() }.filter { it.isNotBlank() }.distinct().joinToString(" | ").take(1500)
    private fun <T : Any> wait(what: String, seconds: Double = 12.0, get: () -> T?): T {
        val end = System.currentTimeMillis() + (seconds * 1000).toLong()
        while (true) {
            fresh()
            try { get()?.let { return it } } catch (_: StaleObjectException) {}
            if (System.currentTimeMillis() > end) throw AssertionError("没有出现：$what\n画面：$screen")
            Thread.sleep(80)
        }
    }
    /** 先找完全一致的，再找包含的；文字和读屏标签都算。 */
    private fun all(part: String): List<UiObject2> = d.findObjects(By.text(part)).ifEmpty { d.findObjects(By.desc(part)) }.ifEmpty { d.findObjects(By.textContains(part)) }.ifEmpty { d.findObjects(By.descContains(part)) }
    private fun get(part: String) = all(part).firstOrNull()
    private fun has(part: String): Boolean { fresh(); return get(part) != null }
    /** 读屏树有缓存，有时十几秒还是旧画面；每次找之前清掉。 */
    private fun fresh() { if (Build.VERSION.SDK_INT >= 34) tool.uiAutomation.clearCache() }
    private fun see(part: String, seconds: Double = 12.0) = wait(part, seconds) { get(part) }
    private fun gone(part: String, seconds: Double = 8.0) { wait("“$part”消失", seconds) { if (has(part)) null else true } }
    private fun press(x: UiObject2) { val c = x.visibleCenter; d.click(c.x, c.y); Thread.sleep(350) }
    private fun exact(part: String) = d.findObject(By.text(part)) ?: d.findObject(By.desc(part))
    /** 先等完全一致的，等不到再点包含的，免得点到提示条上的同样字样。 */
    private fun tap(part: String, seconds: Double = 12.0) {
        val start = System.currentTimeMillis()
        wait(part, seconds) { exact(part) ?: if (System.currentTimeMillis() - start > 1200) get(part) else null }
        calm(); press(see(part))
    }
    /** 改一下篇数：快到上限时减，否则加。 */
    private fun step(name: String) { val n = Regex("\\d+").find(wait("$name 的篇数") { d.findObject(By.descStartsWith("$name ")) }.contentDescription)!!.value.toInt(); tap(if (n >= 4) "减少$name" else "增加$name") }
    private fun tapLast(part: String) { see(part); calm(); press(all(part).last()) }
    private fun tapStart(start: String, n: Int = 0) { wait(start) { d.findObjects(By.descStartsWith(start)).getOrNull(n) }; calm(); press(d.findObjects(By.descStartsWith(start))[n]) }
    /** 等弹窗进出、滚动停下来。 */
    private fun calm() { var old = ""; repeat(12) { fresh(); val now = runCatching { d.findObjects(By.pkg(context.packageName)).take(60).joinToString { it.visibleBounds.toShortString() } }.getOrDefault("$it"); if (now == old) return; old = now; Thread.sleep(90) } }
    private fun swipe(up: Boolean, far: Float = 0.5f) { val x = d.displayWidth / 2; val h = d.displayHeight; val a = (h * 0.74f).toInt(); val b = (h * (0.74f - far)).toInt(); if (up) d.swipe(x, a, x, b, 14) else d.swipe(x, b, x, a, 14); Thread.sleep(250) }
    private fun top() = repeat(5) { swipe(false) }
    /** 滚到能点的位置再点。 */
    private fun show(what: String, times: Int = 22, find: () -> UiObject2?): UiObject2 {
        fun ok(x: UiObject2) = x.visibleCenter.y in (d.displayHeight / 9)..(d.displayHeight * 84 / 100) && x.visibleBounds.height() > 20
        var last = -1
        repeat(times) {
            calm()
            val x = find()
            val y = runCatching { x?.visibleCenter?.y }.getOrNull() ?: -1
            if (x != null && y > 0 && (ok(x) || y == last)) return x // 已经到底、不再往上走时，在哪里就点哪里
            last = y
            swipe(true, 0.33f)
        }
        throw AssertionError("滚不到：$what\n画面：$screen")
    }
    private fun reach(part: String) = press(show(part) { get(part) })
    private fun reachStart(start: String) = press(show(start) { d.findObject(By.descStartsWith(start)) ?: d.findObject(By.textStartsWith(start)) })
    /** “挑选文章”里的板块；上面的排期里也有同名的字。 */
    private fun topic(name: String) = press(show(name) { d.findObject(By.text("挑选文章"))?.visibleCenter?.y?.let { y -> d.findObjects(By.text(name)).firstOrNull { it.visibleCenter.y > y } } })
    private fun field(hint: String) = wait("输入框 $hint") { d.findObjects(By.clazz("android.widget.EditText")).firstOrNull { it.text == hint || it.contentDescription == hint || it.hint == hint } ?: d.findObject(By.desc(hint))?.let { x -> if (x.className.endsWith("EditText")) x else x.parent?.findObject(By.clazz("android.widget.EditText")) } }
    private fun type(hint: String, value: String) { field(hint).text = value; Thread.sleep(150) }
    private fun back() { d.pressBack(); Thread.sleep(400) }
    private fun id(name: String) = d.findObject(By.res(name))

    private fun login(user: String, password: String) { type("用户名", user); type("密码", password); calm(); press(wait("能点的登录按钮") { id("login")?.takeIf { it.isEnabled } }) }
    private fun manage(vararg path: String) { tap("管理", 20.0); if (path.isNotEmpty()) { tap("学习安排"); see("推送日历"); path.forEach { reach(it) } } }

    // MARK: 阅读和学习

    /** 错误密码 → 登录 → 读文章到末尾才算已读 → 搜索 */
    @Test fun reading() {
        login("admin", "wrong-password")
        wait("登录失败的说明") { id("loginError") }
        type("密码", "admin"); tap("登录")
        see("今日文章", 20.0)
        reach("往期文章")
        tap("如何选择测试数据取值")
        see("测试通过了")
        assertFalse("刚打开不能算已读", has("已读完"))
        tap("对照原文")
        see("A test passes")
        repeat(40) { if (!has("已读完")) swipe(true, 0.6f) }
        see("已读完")
        back()
        see("已读")
        back()
        tap("学习"); tap("接口测试入门"); see("学习目标"); back()
        tap("搜索"); type("搜索标题、简介或作者", "RTK"); see("RTK 外业")
    }

    /** 点术语弹注释 → 打开 PPT → 新文章不用手动刷新 */
    @Test fun articleExtras() {
        login("wangmin", "pass1234")
        see("今日文章", 20.0)
        reach("确定性模拟测试")
        see("分布式系统出了名地难以测试")
        val bubble = { id("termBubble") }
        // 术语是段落里的可点文字，读屏树里没有单独的节点，按所在位置逐行试
        val p = show("带术语的段落", 30) { d.findObjects(By.textContains("网络分区")).firstOrNull { it.visibleBounds.height() > 60 } }.visibleBounds
        var y = p.top + 30
        while (bubble() == null && y < p.bottom) { var x = p.left + 30; while (bubble() == null && x < p.right) { d.click(x, y); Thread.sleep(60); x += 55 }; y += 75 }
        wait("术语注释") { bubble() }
        back(); assertTrue("收起注释后还在文章里", has("对照原文")); back()

        tap("学习"); tap("新人培训课件与参考资料"); reach("测试基础培训.pptx")
        wait("PPT 第一页", 60.0) { d.findObject(By.descStartsWith("第 1 页，共")) }
        back(); back()

        val push = args.getString("push") ?: return
        tap("今日")
        val count = { Regex("今天 (\\d+) 篇").find(see("今天 ").text)!!.groupValues[1].toInt() }
        val title = "自动出现的文章${(100..999).random()}"
        top(); calm(); val before = count()
        val c = URL(push).openConnection() as HttpURLConnection
        c.requestMethod = "POST"; c.doOutput = true; c.outputStream.use { it.write("""{"title":"$title","topic":4}""".toByteArray()) }
        assertEquals(200, c.responseCode)
        see("今天 ${before + 1} 篇", 110.0) // 不碰屏幕，等它自己更新
        show(title) { get(title) }
    }

    /** 说明收在图标里：点开能看到，收起后不留在页面上；看说明不会拨动开关。 */
    @Test fun tips() {
        login("admin", "admin")
        fun peek(part: String, n: Int = 0) {
            calm(); press(wait("说明图标") { d.findObjects(By.desc("说明")).getOrNull(n) })
            assertTrue(screen, wait("说明") { id("tipText") }.text.contains(part))
            back(); wait("说明收起") { if (id("tipText") == null) true else null }
        }
        see("今日", 20.0)
        tap("我的"); see("每日文章提醒"); back()
        reach("运行异常"); assertFalse(has("明天会自动重试")); peek("明天会自动重试"); back()
        manage()
        tap("学习安排"); see("推送日历"); reach("自动通过")
        val on = { wait("开关") { d.findObject(By.checkable(true)) }.isChecked }
        calm(); val was = on()
        peek("不代表译得准"); peek("不用你复核", 1); assertEquals(was, on())
        back(); reach("每周安排"); see("周一"); peek("法定节假日"); back()
        reach("书籍"); see("上传电子书"); peek("没有加密"); back()
        topic("测试设计与方法"); tap("调整方向"); see("推送这个板块")
    }

    // MARK: 考试

    @Test fun exam() {
        login("lijun", "pass1234")
        tap("考试", 20.0); tap("测试数据取值小测"); tap("x = 5（非默认值）"); tap("下一题")
        tap("空值和缺失值"); tap("数值边界"); tap("关闭")
        see("继续") // 中途退出后答案还在
        tap("测试数据取值小测"); see("空值和缺失值")
        assertTrue("上次的选择还在", d.findObjects(By.checked(true)).size == 2)
        tap("下一题"); type("在这里作答", "fuzzing"); tap("下一题"); see("交卷")
        tap("答题卡"); see("已答 3 / 4"); back()
        tap("交卷"); see("每人只能交卷一次"); tapLast("交卷")
        see("成绩发布后"); back()
        tap("已结束"); tap("登录模块回归知识检查"); see("题答对"); back()
        tap("今日"); tap("我的"); see("参加过的考试")
    }

    /** 建课程 → 发布 → 出题 → 中途退出能恢复 → 开始答题 → 批阅 */
    @Test fun authoring() {
        login("wangmin", "pass1234")
        tap("学习", 20.0); tap("新建"); calm(); tapLast("课程")
        tap("保存"); see("请输入标题")
        type("标题", "接口断言进阶"); tap("保存"); see("附件与链接")
        reach("发布给团队"); see("已发布")
        reach("出一份随课答题"); type("标题", "断言小测")
        tap("添加题目"); tap("单选题")
        type("题干", "断言应先验证什么？"); type("选项 A", "业务结果"); type("选项 B", "状态码"); tap("A 设为正确答案"); tap("完成")
        see("1 题，共 2 分"); tap("关闭")
        reach("出一份随课答题"); see("已恢复上次没保存的内容")
        tap("添加题目"); tap("简答题"); type("题干", "举一个断言失效的例子"); tap("完成")
        see("2 题，共 7 分"); tap("保存"); see("开始答题")
        tap("更多操作"); tap("预览答题"); tap("业务结果"); tap("下一题"); tap("交卷"); see("确认交卷"); tapLast("交卷")
        tap("开始答题"); see("取消"); tapLast("开始"); see("结束答题")
        tap("答卷"); tap("我的预览"); see("第 1 题得分"); tap("保存批阅"); see("第 2 题还没有给分")
        reach("给 5 分"); tap("保存批阅"); see("批阅已保存"); see("我的预览")
    }

    /** 历史主题：建主题 → 出题 → 发布 → 公示 → 删除 */
    @Test fun oldTopics() {
        login("lijun", "pass1234")
        tap("学习", 20.0); reach("历史主题与考核"); tap("新建主题"); type("标题", "旧版主题联调"); tap("创建")
        reach("我来出题，开始新一轮"); tap("添加题目"); tap("判断题"); type("题干", "地球是平的"); reach("错"); tap("完成")
        tap("发布答题"); see("取消"); tapLast("发布")
        tap("批改"); see("没有需要批改的简答题"); tap("完成批改并公示成绩"); see("取消"); tapLast("公示")
        see("没有参加："); back(); see("看成绩")
        tap("更多操作"); tap("删除主题"); see("无法恢复"); tapLast("删除"); see("主题已删除")
    }

    /** 从系统的文件选择器上传附件 → 删除 */
    @Test fun upload() {
        val name = "照片${System.currentTimeMillis() % 100000}.png"
        media(name, "image/png") { out -> Bitmap.createBitmap(300, 200, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(200, 120, 60)) }.compress(Bitmap.CompressFormat.PNG, 100, out) }
        login("wangmin", "pass1234")
        tap("学习", 20.0); tap("不稳定测试排查清单"); reach("添加附件"); tap("从文件选择")
        choose(name)
        see(name, 30.0); gone("正在上传", 30.0)
        reachStart("更多操作：$name"); see("生成分享码"); tap("删除附件"); see("删除后无法恢复"); tapLast("删除"); see("附件已删除"); gone(name)
    }

    // MARK: 复核和学习安排

    @Test fun adminReview() {
        login("admin", "admin")
        manage(); tap("大规模测试的稳定性"); tap("通过")
        assertFalse("没有理由不能通过", enabled("确认通过"))
        tap("已对照原文，译文准确"); assertTrue(enabled("确认通过")); back()
        tap("修改标题"); type("译文", "大规模测试的稳定性（改）"); tap("完成"); see("保存 1 处修改")
        tap("放弃"); see("放弃修改？"); tapLast("放弃")
        tap("通过"); tap("已对照原文，译文准确"); tap("确认通过")
        see("已通过，"); assertFalse("处理过的不能再处理", has("退回"))
    }
    private fun enabled(part: String): Boolean { calm(); var x: UiObject2? = see(part); repeat(3) { if (x?.isClickable == false) x = x?.parent }; return x?.isEnabled == true }

    /** 设门槛 → 判断一组 → 在已判断里改回两篇都留 */
    @Test fun similar() {
        login("admin", "admin")
        manage("疑似重复"); tap("门槛")
        val on = wait("开关") { d.findObject(By.checkable(true)) }
        if (!on.isChecked) tap("拦下疑似重复的文章")
        val n = Regex("\\d+").find(see("组要你判断").text)!!.value.toInt()
        tap("保存"); see("门槛已设为 88%"); see("待判断 $n"); see("相似度 ")
        reachStart("只留这篇"); see("另一篇不会再推"); if (n > 1) see("待判断 ${n - 1}")
        top(); tap("已判断"); see("已去掉"); reach("恢复，两篇都留"); see("两篇都留")
        top(); reach("分钟"); see("1 / 2")
    }

    /** 每周和单日篇数 → 调顺序 → 自动通过 → 选文章 → 改方向 → 阅读页翻篇 → 来源 */
    @Test fun steering() {
        login("admin", "admin")
        manage("每周安排"); tapStart("周六"); step("测试设计与方法"); tap("保存"); see("每周安排已保存")
        calm(); press(show("日历里的一天") { d.findObjects(By.descContains("按每周安排")).getOrNull(1) })
        step("测试设计与方法"); tap("保存"); see("已保存"); gone("取消"); back()
        val more = { d.findObjects(By.descStartsWith("调整：")) }
        val first = show("排期") { more().firstOrNull() }
        val name = first.contentDescription
        press(first); tap("推后一篇"); see("顺序已更新")
        wait("顺序变了") { if (more().firstOrNull()?.contentDescription != name) true else null }
        top(); reach("自动通过"); tap("保存"); see("门槛已保存")
        topic("测试设计与方法"); wait("推这篇", 15.0) { d.findObject(By.descStartsWith("推这篇")) }
        tap("调整方向"); calm(); show("保存") { get("保存") }.let(::press); see("方向已保存")
        Thread.sleep(1500); reachStart("推这篇"); see("已排入")
        top(); reach("约\u00a0"); see("讲什么"); tap("下一篇"); see("2 / "); back(); see("调整方向"); back(); back()
        tap("来源与备稿"); see("备稿"); back()
        tapStart0("自动通过"); tap("变异测试"); see("已自动通过，"); assertTrue("自动通过的可以确认，也可以撤下", has("退回") && has("通过"))
    }
    private fun tapStart0(start: String) { calm(); press(wait(start) { d.findObject(By.textStartsWith(start)) }) }

    /** 撤下 → 恢复 */
    @Test fun pushed() {
        login("admin", "admin")
        manage("推送过的文章")
        tapStart("处理："); tap("撤下"); tap("内容过时"); tap("确认撤下"); see("读者看不到了"); see("已撤下")
        gone("读者看不到了"); tapStart("处理："); tap("恢复"); see("已恢复")
    }

    // MARK: 书籍和出题

    private fun media(name: String, type: String, write: (java.io.OutputStream) -> Unit): Uri {
        val r = context.contentResolver
        r.delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI, "${MediaStore.Downloads.DISPLAY_NAME}=?", arrayOf(name))
        val u = r.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, name); put(MediaStore.Downloads.MIME_TYPE, type) })!!
        r.openOutputStream(u)!!.use(write)
        return u
    }
    private fun book(): Uri { val f = File(args.getString("book").orEmpty()); assumeTrue("没有放测试用的电子书", f.canRead()); return media("测试用书.epub", "application/epub+zip") { out -> f.inputStream().use { it.copyTo(out) } } }
    /** 系统的文件选择器。 */
    private fun choose(name: String) {
        wait("文件选择器", 15.0) { if (d.currentPackageName != context.packageName) true else null }
        Thread.sleep(800)
        press(wait(name, 15.0) { d.findObject(By.text(name)) })
        wait("回到应用", 10.0) { if (d.currentPackageName == context.packageName) true else null }
    }

    /** 还没登录时从其他应用打开一本书 → 登录 → 上传 → 删除 */
    @Test fun openIn() {
        val u = book()
        context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(u, "application/epub+zip").setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        see("登录后就可以上传这本书")
        login("admin", "admin")
        see("从其他应用收到", 20.0); tap("上传"); see("去填写", 60.0)
        tap("更多"); tap("删除这本书"); see("不能恢复"); tapLast("删除")
        see("上传电子书"); assertFalse(has("从其他应用收到"))
    }

    /** 选文件上传 → 填授权 → 勾选、改名、分开、合并 → 导入 → 停用 */
    @Test fun books() {
        book()
        login("admin", "admin")
        manage("书籍"); tap("上传电子书"); choose("测试用书.epub")
        tap("去填写", 60.0); tap("保存"); see("请写明授权依据")
        val hint = "例如：2026年12月出版社邮件同意，可在团队内部分发学习"
        type(hint, "公版书，仅用于测试"); tap("保存"); gone("授权允许把正文"); see("节，约")
        tapStart("全不选："); tapStart("没选用："); wait("选上") { d.findObject(By.descStartsWith("已选用：")) }
        tap("分钟"); see("选用这一节")
        tap("改名"); calm(); wait("改名输入框") { d.findObject(By.clazz("android.widget.EditText")) }.text = "开头（改过）"; tap("保存"); see("已改名"); see("（改过）")
        tap("分开"); press(show("从这里分开") { d.findObject(By.text("从这里分开")) }); see("已分开"); see("并到上一节"); gone("已分开"); tap("并到上一节"); tap("合并"); see("已合并")
        tap("下一节"); see("2 / "); back()
        tap("导入"); tap("都看过了，导入后不用再复核"); wait("导入完成", 60.0) { get("排在后面") ?: get("正在推") ?: get("连载中") }
        tap("更多"); tap("停用"); see("组员也会马上看不到"); tapLast("停用"); see("已停用"); assertFalse(has("继续导入"))
    }

    /** 书籍板块按书看，换一本推，再看这本书接下来的章节。测试库里至少要有两本没推完的书。 */
    /** 每日推送、AI 出题的总开关：打开再关上。 */
    @Test fun switches() {
        login("admin", "admin")
        tap("管理", 20.0); tap("学习安排"); see("推送日历")
        fun flip() = press(show("开关") { d.findObject(By.checkable(true)) })
        flip(); see("自动选文、翻译"); tap("打开"); see("每日推送已打开", 20.0); calm()
        flip(); see("不补推"); tap("关闭"); see("每日推送已关闭", 20.0); calm()
        reach("AI 出题"); see("AI 出题还没有开启"); flip(); see("计费"); tap("打开"); see("AI 出题已打开", 20.0); calm()
        flip(); tap("关闭"); see("AI 出题已关闭", 20.0)
    }

    @Test fun bookSeries() {
        login("admin", "admin")
        tap("管理", 20.0); tap("学习安排"); see("推送日历"); topic("书籍"); see("选一本来推"); see("自动推送书籍")
        val push = show("推这本") { d.findObject(By.descStartsWith("推这本：")) }
        val name = push.contentDescription.removePrefix("推这本：")
        press(push); see("会退回"); tap("推这本"); see("已改推", 20.0)
        wait("正在推的不能再点") { if (d.findObject(By.desc("推这本：$name")) == null) true else null }
        top(); tap(name); see("接下来排这节", 15.0); see("节没排"); assertTrue(has("正在推"))
    }

    /** 选文章出题 → 改一道、加一道、去掉一道 → 导入草稿 */
    @Test fun quizMaker() {
        login("admin", "admin")
        manage("AI 出题"); tap("出一份题"); tap("填空题"); reach("人读完"); reach("开始出题")
        wait("出好的题", 40.0) { d.findObject(By.descStartsWith("第 1 题")) }
        see("不合格已去掉"); reach("修改第 1 题")
        assertFalse("导入前不用填分值", has("分值"))
        type("题干", "改过的题干（改过）"); tap("保存这道题"); see("（改过）"); see("，已修改")
        reach("加一道题"); tap("保存这道题"); see("请填写题干")
        type("题干", "RTK 固定解的英文是？"); type("选项 A", "FIX"); type("选项 B", "FLOAT"); tap("A 设为正确答案"); tap("保存这道题")
        show("自己加的题") { get("自己加的题") }; see("选用 4 道")
        top(); tap("第 1 题，已选用"); see("选用 3 道")
        tap("导入为草稿"); see("已导入为草稿"); top(); tap("去编辑和开始"); see("RTK 固定解的英文是？")
    }
}
