package com.omniqa.learning

import com.omniqa.learning.core.*
import com.omniqa.learning.core.Block.*
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

/** 与 iOS 的 CoreTests 同一批用例，保证两端规则一致。 */
class CoreTest {
    private inline fun <reified T> read(s: String): T = Wire.json.decodeFromString(s)

    @Test fun markdownBlocks() {
        fun p(s: String) = Markdown.parse(s)
        assertEquals(listOf(Heading(1, "标题"), Paragraph("第一行\n第二行"), Rule), p("# 标题 #\n\n第一行\n第二行\n\n---"))
        assertEquals(listOf(Code("int a;\n\n  b"), Paragraph("后")), p("```cpp\nint a;\n\n  b\n```\n后"))
        assertEquals(listOf(Items(false, 1, listOf(listOf(Paragraph("甲"), Items(false, 1, listOf(listOf(Paragraph("乙"))))), listOf(Paragraph("丙"))))), p("* 甲\n  * 乙\n* 丙"))
        assertEquals(listOf(Items(true, 3, listOf(listOf(Paragraph("甲")), listOf(Paragraph("乙"))))), p("3. 甲\n\n4. 乙"))
        assertEquals(listOf(Table(listOf(listOf("a", "b"), listOf("1", "x | y"), listOf("2", "")))), p("| a | b |\n|---|---|\n| 1 | x \\| y |\n| 2 |"))
        assertEquals(listOf(Quote(listOf(Paragraph("甲\n乙"))), Paragraph("丙")), p("> 甲\n> 乙\n\n丙"))
        assertEquals(listOf(Image("https://e.com/a.png", "图")), p("![图](https://e.com/a.png)"))
        assertEquals(listOf(Paragraph("未闭合"), Code("code")), p("未闭合\n```\ncode"))
        assertEquals(emptyList<Block>(), p(""))
        p("> ".repeat(400) + "x") // 深层嵌套不崩溃
        p("- a\n".repeat(3000))
    }

    @Test fun unsafeLinksAreRemoved() {
        for (bad in listOf("[x](javascript:alert)", "[x](file:///etc/passwd)", "[x](tel:110)", "![x](data:a)")) assertTrue(bad, Markdown.inline(bad).let { it.text == "x" && it.spans.isEmpty() })
        assertEquals(listOf(Inline.Span(0, 1, Inline.Style.Link("https://e.com/a"))), Markdown.inline("[x](https://e.com/a)").spans)
        assertEquals(listOf(Paragraph("![x](javascript:alert)")), Markdown.parse("![x](javascript:alert)"))
        assertEquals("<script>a</script>", Markdown.inline("<script>a</script>").text)
        assertNull("javascript:alert(1)".webUrl)
    }

    @Test fun inlineStyles() {
        val a = Markdown.inline("前**粗 `码` 体** *斜* ~~删~~ snake_case_x https://e.com/a。后 \\*星<br>行")
        assertEquals("前粗 码 体 斜 删 snake_case_x https://e.com/a。后 *星\n行", a.text)
        fun of(s: Inline.Style) = a.spans.filter { it.style == s }.map { a.text.substring(it.from, it.to) }
        assertEquals(listOf("粗 码 体"), of(Inline.Style.Bold)); assertEquals(listOf("码"), of(Inline.Style.Code)); assertEquals(listOf("斜"), of(Inline.Style.Italic)); assertEquals(listOf("删"), of(Inline.Style.Strike))
        assertEquals(listOf("https://e.com/a"), of(Inline.Style.Link("https://e.com/a")))
        assertEquals(1, Markdown.inline("[看 https://e.com/b](https://e.com/a)").spans.size) // 链接里不再套链接
    }

    @Test fun termMarks() {
        val notes = listOf(TermNote("test case", "用例", "短的"), TermNote("boundary value", "测试用例", "长的优先"), TermNote("x", "无注释词", ""))
        fun marks(s: String, english: Boolean = false) = Markdown.mark(Markdown.parse(s), notes, english).values.flatMap { a -> a.spans.filter { it.style is Inline.Style.Term }.map { a.text.substring(it.from, it.to) } }.sorted()
        assertEquals(listOf("测试用例", "用例").sorted(), marks("写测试用例，再写测试用例，最后改用例。`测试用例` [测试用例](https://e.com/a) 无注释词\n\n```\n测试用例\n```"))
        assertEquals(listOf("测试用例"), marks("# 测试用例\n\n又一段**测试用例**"))
        assertEquals("同一段文章只标第一次", listOf("测试用例"), marks("- 测试用例\n- 测试用例二"))
        assertEquals(listOf("Boundary Value", "test case"), marks("Boundary Values matter; subtest cases do not. A test case runs.", true))
        assertEquals(emptyList<String>(), marks("没有"))
    }

    @Test fun featurePick() {
        fun card(id: Int, day: String, read: Boolean) = DailyCard(id, day, 9, "t", "a", "s", 1, 1, null, read)
        fun list(vararg x: DailyCard) = DailyList(configured = true, today = "2026-12-30", state = "published", items = x.toList())
        val c = listOf(LearnContent(4, "course", "课", published = true, creatorId = 1))
        fun routes(d: DailyList, c: List<LearnContent>) = Feature.pick(d, c).map { it.route }
        assertEquals(listOf(Route.Daily(8), Route.Daily(9)), routes(list(card(9, "2026-12-30", true), card(8, "2026-12-30", false)), c))
        assertEquals(listOf(Route.Daily(6)), routes(list(card(7, "2026-12-29", true), card(6, "2026-12-28", false)), c))
        assertEquals(listOf(Route.Content(4)), routes(list(card(7, "2026-12-29", true)), c))
        assertEquals(emptyList<Route>(), routes(DailyList(), emptyList()))
    }

    @Test fun serverAddress() {
        assertEquals("https://qa.example.com", Api.normalize("qa.example.com/mobile?x=1")); assertEquals("http://192.168.2.229:8000", Api.normalize(" 192.168.2.229:8000 ")); assertEquals("http://h.com", Api.normalize("http://u:p@h.com/"))
        for (bad in listOf("", "ftp://a.com", "javascript:alert(1)")) assertNull(bad, Api.normalize(bad))
    }

    @Test fun answers() {
        assertEquals(listOf(Answer.Text("a"), Answer.Picks(listOf("b", "c")), Answer.None, Answer.Picks(emptyList())), read<List<Answer>>("""["a",["b","c"],null,[]]"""))
        assertEquals("""["a",["b"],null]""", Wire.local.encodeToString(listOf(Answer.Text("a"), Answer.Picks(listOf("b")), Answer.None)))
        assertEquals(Answer.Text("true"), read<Answer>("true")); assertFalse(Answer.Text("  ").isAnswered)
    }

    @Test fun draftDropsRemovedOptions() {
        fun q(id: Int, type: String, vararg o: String) = Question(id, type, "", 1.0, o.toList())
        val d = QuizDraft(9, mapOf(1 to Answer.Text("没了"), 2 to Answer.Picks(listOf("乙", "没了", "甲")), 3 to Answer.Text("写了"), 99 to Answer.Text("x"))).fitted(listOf(q(1, "single_choice", "甲"), q(2, "multiple_choice", "甲", "乙"), q(3, "short_answer")))
        assertEquals(QuizDraft(2, mapOf(2 to Answer.Picks(listOf("甲", "乙")), 3 to Answer.Text("写了"))), d)
        assertEquals(d, Wire.local.decodeFromString<QuizDraft>(Wire.local.encodeToString(d)))
    }

    @Test fun dates() {
        val zone = ZoneId.of("Asia/Shanghai")
        val now = When.date("2027-01-01T01:00:00")!!
        assertEquals("今天 08:30", When.text("2027-01-01T00:30:00.123456", now, zone)); assertEquals("昨天 18:00", When.text("2026-12-31T10:00:00Z", now, zone)); assertEquals("2026年12月20日", When.text("2026-12-20T10:00:00+08:00", now, zone))
        assertEquals("", When.text(null)); assertEquals("", When.text("坏"))
        assertEquals("昨天", When.day("2026-12-31", "2027-01-01")); assertEquals("2026年12月30日", When.day("2026-12-30", "2027-01-01")); assertEquals("12月20日", When.day("2026-12-20", "2026-12-30"))
    }

    @Test fun reminderTime() {
        fun next(s: String) = Reminder.next(When.date(s)!!)
        fun at(s: String): Instant = When.date(s)!!
        assertEquals(at("2026-12-30T09:05:00+08:00"), next("2026-12-30T07:00:00+08:00")); assertEquals(at("2026-12-30T12:00:00+08:00"), next("2026-12-30T10:00:00+08:00"))
        assertEquals(at("2026-12-31T09:05:00+08:00"), next("2026-12-30T19:30:00+08:00")); assertEquals(at("2026-12-31T09:05:00+08:00"), next("2026-12-30T23:30:00+08:00"))
    }

    @Test fun errorText() {
        assertEquals("已被处理", Api.message(409, """{"detail":"已被处理"}""")); assertEquals("请填写复核理由", Api.message(422, """{"detail":[{"msg":"Value error, 请填写复核理由"}]}""")); assertEquals("操作失败（502）", Api.message(502, "<html>"))
    }

    /** 画面、配色、版式的算法要与手机网页、iOS 一致，同一篇文章三端看到同一张图。 */
    @Test fun artLook() {
        assertEquals(listOf(ArtLook(8, 1, 1), ArtLook(8, 4, 0), ArtLook(1, 10, 2), ArtLook(11, 19, 1), ArtLook(4, 1, 0)), listOf(0 to 1, 1 to 435, 3 to 8, 6 to 10, 9 to -3).map { (t, id) -> ArtLook.of(t, id) })
        for (t in 1..6) assertEquals("连续 14 篇画面不能重复", 14, (100..113).map { ArtLook.of(t, it).scene }.toSet().size)
    }

    @Test fun questionForm() {
        var q = QuestionForm(QuestionKind.Single)
        fun option(i: Int, s: String) { q = q.copy(options = q.options.mapIndexed { k, o -> if (k == i) o.copy(text = s) else o }) }
        assertEquals("请填写题干", q.lack()); q = q.copy(prompt = "题"); assertEquals("至少要有两个选项", q.lack())
        option(0, "甲"); option(1, " 甲 "); assertEquals("选项内容不能重复", q.lack()); option(1, "乙"); assertEquals("请选择正确答案", q.lack())
        q = q.setRight(q.options[2].id); assertEquals("正确答案的内容还没有填写", q.lack()); q = q.setRight(q.options[1].id); assertNull(q.lack())
        assertEquals("单选只能有一个正确答案", 1, q.options.count { it.right })
        assertTrue(q.body.toString(), """"options":["甲","乙"],"correct_answers":["乙"]""" in q.body.toString())
        q = q.copy(score = "1.5"); assertNull(q.lack()); assertEquals("分值要填整数", q.lack(old = true)); q = q.copy(score = "0"); assertEquals("分值必须大于 0 且不超过 10000", q.lack()); q = q.copy(score = "2")
        q = q.change(QuestionKind.Multiple).let { it.setRight(it.options[0].id) }; assertTrue(""""correct_answers":["甲","乙"]""" in q.body.toString()); q = q.change(QuestionKind.Single); assertTrue(""""correct_answers":["甲"]""" in q.body.toString())
        var f = QuestionForm(QuestionKind.Fill, "______"); assertEquals("请填写参考答案", f.lack())
        f = f.copy(refs = listOf(QuestionForm.Ref("a"), QuestionForm.Ref("b")), mode = "match_count", count = "3"); assertEquals("匹配数量必须是正整数，且不能超过参考答案数量", f.lack()); f = f.copy(count = "2"); assertNull(f.lack())
        assertTrue(""""fill_grading_mode":"match_count","match_count":2""" in f.body.toString())
    }

    @Test fun oldQuestions() {
        val qs = read<List<OldQuestion>>("""[{"id":1,"type":"single","prompt":"p","score":5,"options":[{"key":"A","text":"同"},{"key":"B","text":"同"},{"key":"C","text":"异"}],"answer":"B"},{"id":2,"type":"judge","prompt":"p","score":5,"options":null,"answer":true},{"id":3,"type":"multi","prompt":"p","score":5,"options":[{"key":"A","text":"x"},{"key":"B","text":"y"}],"answer":["A","B"]}]""")
        assertEquals(listOf("同（A）", "同（B）", "异"), qs[0].paper.options); assertEquals(Answer.Text("B"), qs[0].reply(Answer.Text("同（B）"))); assertEquals("C. 异", qs[0].display(Answer.Text("C")))
        assertEquals(listOf("对", "错"), qs[1].paper.options); assertEquals(Answer.Text("false"), qs[1].reply(Answer.Text("错"))); assertEquals("对", qs[1].display(qs[1].answer))
        assertEquals(Answer.Picks(listOf("B")), qs[2].reply(Answer.Picks(listOf("y")))); assertEquals("未作答", qs[2].display(null))
        for (q in qs.drop(1)) { val b = QuestionForm.of(q).oldBody; assertEquals(q.type, b.type); assertEquals(q.answer?.picks, b.answer?.picks) }
    }

    @Test fun fileRules() {
        assertNull(Rules.problem("课件.PPTX", true)); assertNull(Rules.problem("路线.dxf", false)); assertEquals("这里不支持 .dxf 文件", Rules.problem("路线.dxf", true)); assertEquals("文件名缺少后缀", Rules.problem("无后缀", true))
        assertNotNull(Rules.problem("a/b.pdf", false)); assertNotNull(Rules.problem("  ", false))
        assertEquals("0551", Rules.code(" 05 51 ")); assertEquals("AB12", Rules.code("https://a.com/x?type=1&code=AB12")); assertNull(Rules.code("12")); assertNull(Rules.code("../1234"))
        assertEquals("a_b.pdf", Rules.fileName("a/b.pdf")); assertEquals("附件..", Rules.fileName("..")); assertTrue(Rules.isBook("书 之道.EPUB")); assertFalse(Rules.isBook("a.pdf"))
    }

    @Test fun similar() {
        val p = read<SimilarPage>("""{"total":1,"bands":[{"from":88,"count":4}],"items":[{"similarity":94.1,"decision":null,"keep":null,"decided_by":null,"version":"","a":{"article_id":5,"title":"A","title_zh":null,"excerpt":"x","issue":"published"},"b":{"article_id":9,"title":"B","title_zh":"乙","minutes":6.4,"issue":null}}]}""")
        val x = p.items[0]
        assertEquals(4, p.count(88)); assertNull(p.count(70)); assertEquals(listOf("A", "乙"), listOf(x.a.name, x.b.name))
        assertTrue(x.canKeep(x.a)); assertFalse("推送过的那篇不能去掉", x.canKeep(x.b)); assertFalse(x.isGone(x.a))
        val y = read<SimilarPair>("""{"similarity":90,"decision":"duplicate","keep":5,"version":"7","a":{"article_id":5,"title":"A","removed":true},"b":{"article_id":9,"title":"B","removed":true}}""")
        assertTrue("留下的那篇在别的组里去掉了", y.isHeld && y.isGone(y.a) && !y.isKept(y.a) && !y.canKeep(y.b)); assertFalse(x.isHeld)
        assertEquals("""{"a":5,"b":9,"decision":"duplicate","keep":5,"version":""}""", x.verdict(x.a).toString()); assertEquals("""{"a":5,"b":9,"decision":"different","keep":null,"version":""}""", x.verdict(null).toString()); assertTrue("乙" in x.said(x.b))
        fun s(t: String, pending: Int, stuck: Int) = read<Steer.Similar>("""{"enabled":true,"threshold":$t,"paused":null,"pending":$pending,"stuck":$stuck,"indexed":3,"articles":5}""")
        assertEquals(listOf("待判断 2", "门槛以下", "已判断"), s("88", 2, 0).views.map { it.second }); assertEquals(listOf("pending", "decided"), s("null", 0, 0).views.map { it.first }); assertEquals("3 篇没有算出结果", s("88", 0, 3).trouble); assertEquals("已比对 3 / 5 篇", s("88", 0, 0).progress)
    }

    @Test fun pushPlan() {
        fun day(n: String, slots: String, more: String) = """{"day":"$n","slots":$slots,"version":"","set_by":null,$more}"""
        val plain = """"own":false,"name":null,"work":false,"done":{}"""
        fun item(id: Int, topic: Int, day: String) = """{"id":$id,"article_id":$id,"topic_id":$topic,"title":"t","minutes":4,"day":$day}"""
        fun topic(id: Int) = """{"id":$id,"name":"T$id","active":true,"total":1,"fit":1,"level_min":1,"level_max":5,"allow_code":true,"directions":[],"version":"","levels":[],"options":[]}"""
        val s = read<Steer>("""{"configured":true,"supported":true,"week":{"1":{"1":1,"5":2}},"week_version":"7","calendar":[${day("2027-01-01", "{}", """"own":false,"name":"元旦","work":false,"done":{}""")},${day("2027-01-04", """{"1":1,"5":2}""", plain)}],"topics":[${topic(5)},${topic(1)}],"queue":[${listOf(item(1, 1, "\"2027-01-04\""), item(2, 5, "null"), item(3, 5, "\"2027-01-04\""), item(4, 1, "null")).joinToString(",")}]}""")
        assertEquals(listOf("2027-01-04", null), s.batches.map { it.day }); assertEquals("按板块的固定顺序", listOf("T5", "T1"), s.batches[0].groups.map { it.name }); assertEquals(listOf(1, 0), s.batches.map { it.lack })
        assertEquals("只在本板块里换", listOf(1, 3, 2, 4), s.moved(s.queue!![1], 1)); assertEquals(listOf(1, 2, 3, 4), s.moved(s.queue!![0], 9))
        assertEquals(listOf("元旦放假，不推", "按每周安排"), s.calendar!!.map { it.why }); assertEquals("2027-01-04", s.nextDay?.day); assertEquals(2, s.week!!["1"]!!.of(5))
        assertEquals("1月4日 周一", PushDay.name("2027-01-04")); assertEquals(7, PushDay.parts("2027-01-03")?.weekday)
        fun on(vararg d: Int) = d.associate { "$it" to mapOf("1" to 1) }
        assertEquals("周一到周五推送", PushDay.text(on(1, 2, 3, 4, 5))); assertEquals("周一、周三、周四、周日推送", PushDay.text(on(1, 3, 4, 7))); assertEquals("每天都不推", PushDay.text(mapOf("1" to emptyMap())))
        assertEquals(emptyMap<String, Int>(), mapOf("1" to 1).with(1, 0)); assertEquals(3, emptyMap<String, Int>().with(2, 3).total)
        val old = read<Steer>("""{"configured":true,"supported":true,"per_day":1,"queue":[${item(1, 1, "null")}]}"""); assertEquals("旧版服务端也能用", listOf(1), old.batches.map { it.items.size }); assertNull(old.calendar)
    }

    @Test fun gapsAndSkips() {
        fun gap(r: Int, v: Int = 0, w: Int = 0, h: Int = 0) = Steer.Gap(1, "2027-01-04", 2, r, v, w, h)
        assertEquals(listOf("已备好", "缺 1 篇", "没有文章"), listOf(gap(2).label, gap(1).label, gap(0).label)); assertEquals("1 篇等你复核，3 篇等你判断是否重复，2 篇在翻译或检查", gap(0, 1, 2, 3).why); assertTrue("还没有选出文章" in gap(0).why)
        fun topic(id: Int, daily: Int) = """{"id":$id,"name":"T$id","evaluation":{"daily":$daily,"used":1,"waiting":3}}"""
        val s = read<Steer>("""{"configured":true,"supported":true,"eval_cap":30,"eval_reserve":10,"gaps":[{"topic_id":1,"day":"2027-01-04","want":1}],"calendar":[{"day":"2027-01-04","slots":{"1":2,"5":1},"own":false,"version":"","done":{"1":1},"closed":{"1":{"want":2,"sent":1}}}],"topics":[${topic(1, 12)},${topic(5, 10)}]}""")
        assertEquals(listOf("T1 1 篇"), s.calendar!![0].skipped(s.topics!!)); assertEquals("已经结算的板块不再算还差几篇", 1, s.calendar!![0].left()); assertEquals("各板块合计不超过总次数", 20, s.evalRoom(1))
    }

    @Test fun bookPlan() {
        fun part(s: Int, c: String, on: Boolean, sent: Boolean) = """{"start":$s,"end":${s + 3},"title":"T$s","chapter":"$c","on":$on,"sent":$sent,"locked":$sent,"minutes":45,"stage":${if (sent) "\"published\"" else "null"},"day":${if (sent) "\"2027-01-05\"" else "null"}}"""
        var b = read<Book>("""{"key":"k","version":3,"title":"测试之道（第2版）","author":"甲","publisher":null,"language":"en","rights":"","theme":"","level":2,"ai":false,"translate":false,"images":3,"lost_images":0,"state":null,"notice":null,"parts":[${listOf(part(0, "一", true, true), part(3, "一", false, false), part(6, "二", true, false), part(9, "二", true, false)).joinToString(",")}]}""")
        assertEquals("甲，外文，不翻译，4 节，3 张图", b.facts); assertEquals(listOf(2, 2), b.chapters.map { it.parts.size }); assertEquals("1.5 小时", Book.span(b.todo)); assertEquals("1月5日推送", b.parts[0].tag?.first)
        assertNull("上一节已经导入，不能并进去", b.before(3)); assertNull(b.before(0)); assertEquals(3, b.before(6)?.start)
        assertEquals(listOf(0, 3, 9), b.merged(6).map { it.start }); assertTrue("并进来的一节选过，就算选过", b.merged(6)[1].on)
        val blocks = listOf(6, 7, 8).map { Book.Text(it, if (it == 8) "## 小`标题`" else "x", if (it == 8) 2 else 0) }
        assertEquals(listOf("T0", "T3", "T6", "小标题", "T9"), b.cut(6, 8, blocks).map { it.title }); assertEquals("T6（续）", b.cut(6, 7, blocks)[3].title)
        b = b.flip(b.chapters[0]); assertEquals("已导入的不动", listOf(true, true, true, true), b.parts.map { it.on })
        val f = BookInfo(b); assertEquals("测试之道", f.theme); assertEquals("请写明授权依据", f.lack); assertNull(f.copy(rights = "出版社同意").lack); assertNotNull(f.copy(rights = "x", theme = "长".repeat(31)).lack)
        val s = read<BookShelf>("""{"configured":true,"supported":true,"topics":[{"id":7,"name":"书籍","weekly":0}],"items":[{"key":"k","title":"T","author":null,"language":"zh","created_by":"boss","created_at":"2027-01-01T00:00:00+00:00","has_file":true,"parts":4,"chosen":3,"sent":2,"progress":{"state":"active","total":2,"published":1,"waiting":0,"review":1,"next":"N","last_day":null,"theme":"M"}}]}""")
        assertNotNull(s.noDay); assertEquals("导入 2 节，推送了 1 节，还有 1 节没导入，1 节待复核，下一节：N", s.items[0].said); assertEquals("主题“M”，boss 1月1日上传", s.items[0].origin)
        assertNotNull(read<BookShelf>("""{"configured":false,"supported":false,"topics":[],"items":[]}""").trouble)
    }

    @Test fun power() {
        fun steer(x: String) = read<Steer>("""{"configured":true,"supported":true,"enabled":false,"publish_at":"09:00",$x"calendar":[{"day":"2027-01-04","slots":{"1":1,"7":2},"own":false,"version":"","work":false,"done":{}}]}""")
        assertTrue(steer(""""late":true,""").power(true).text.startsWith("今天安排的 3 篇几分钟内就会推给大家。"))
        assertTrue(steer(""""late":false,""").power(true).text.startsWith("今天 09:00 开始推，那天安排了 3 篇。"))
        val s = steer(""); assertNull("旧版 QA Learn 没有开关", s.late); assertTrue(s.power(false).text.contains("不补推"))
        assertTrue(s.copy(calendar = emptyList()).power(true).text.startsWith("最近五周都没有推送日"))
        val q = read<QuizMaker>("""{"supported":true,"enabled":false,"daily":20,"used":0,"waiting":0,"items":[]}""")
        assertTrue(q.power(true).text.endsWith("每天最多 20 次。打开本身不会出题。")); assertEquals("不能再出新题。已经出好的题不受影响。", q.power(false).text)
        assertTrue(q.copy(waiting = 2).power(true).text.contains("2 篇会马上开始")); assertTrue(q.copy(waiting = 2).power(false).text.contains("2 篇先停下"))
    }

    @Test fun bookSeries() {
        val s = read<Steer>("""{"configured":true,"supported":true,"enabled":false,"topics":[{"id":7,"name":"书籍","active":true,"total":0,"fit":0,"level_min":1,"level_max":5,"allow_code":true,"directions":[],"version":"","levels":[],"options":[]}],"books_until":"2027-05-01","books":[{"key":"a","title":"编码","author":"P","theme":"编码","language":"zh","level":2,"ai":true,"translate":false,"state":"active","total":62,"published":3,"waiting":50,"review":0,"left":59,"now":true,"next":"第 4 节","next_day":"2027-01-06","ends":"2027-04-07","last_day":null,"created_at":"x"},{"key":"b","title":"T","author":null,"theme":"测试驱动","translate":true,"state":"paused","total":18,"published":0,"waiting":18,"review":1,"left":18,"now":false,"next":"一","next_day":null,"ends":null},{"key":"c","title":"C","author":null,"theme":"完","translate":false,"state":"active","total":2,"published":2,"waiting":0,"review":0,"left":0,"now":false,"next":null,"next_day":null,"ends":null}]}""")
        val b = s.books!!
        val t = s.topic(7)!!
        assertEquals(listOf("正在推", "已暂停", "已推完"), b.map { it.mark?.first }); assertEquals(listOf(false, true, false), b.map { it.canPush })
        assertEquals("推送了 3 / 62 节，1月6日推下一节，预计4月7日推完", b[0].flow); assertEquals("推送了 0 / 18 节，1 节待复核", b[1].flow); assertNull(b[2].upNext)
        assertEquals("“编码”排好还没推的会退回，以后换回来时从那里接着推。这本书会继续连载。每节要先翻译、复核，才会推送。", b[1].swap(s.pushing?.theme, true))
        assertEquals("正在推“编码”，按顺序自动排", s.way(t)); assertTrue("章节全排完了也能加篇数", s.stocked(t)); assertEquals("到时按顺序自动排", s.later("2027-05-01")); assertEquals("书到那天已经推完", s.later("2027-05-02"))
        assertTrue(s.bookIdle!!.startsWith("每日推送还没有开启")); assertNull(s.copy(enabled = true).bookIdle)
        val old = s.copy(books = null); assertFalse("旧版 QA Learn 照旧按文章列", old.isShelf(7)); assertFalse(old.stocked(t))
    }

    @Test fun quizPicks() {
        fun q(id: Int, kind: String, options: List<String>, vararg a: String) = QuizMaker.Question(id, kind, "p$id", options, a.toList())
        val all = listOf(q(1, "single_choice", listOf("甲", "乙"), "乙"), q(2, "fill_blank", emptyList(), "FIX"), q(3, "single_choice", listOf("甲", "乙"), "甲"))
        var p = QuizPicks()
        var f = p.rows(all)[0].form
        p = p.put(f, all[0]); assertTrue("没改动不算改过", p.edits.isEmpty())
        f = f.copy(prompt = " 新题 ").change(QuestionKind.Multiple); assertNotNull(f.lackOwn); f = f.setRight(f.options[0].id); assertNull(f.lackOwn); p = p.put(f, all[0])
        var mine = QuestionForm(QuestionKind.Fill); assertNotNull(mine.lackOwn); mine = mine.copy(prompt = "填空", refs = listOf(QuestionForm.Ref("甲"))); assertNull(mine.lackOwn); p = p.put(mine, null).put(mine, null).flip("3")
        assertEquals("""[{"id":1,"kind":"multiple_choice","prompt":"新题","options":["甲","乙"],"answers":["甲","乙"]}, 2, {"kind":"fill_blank","prompt":"填空","options":[],"answers":["甲"]}]""", p.items(all).toString())
        assertEquals("存在本机再读出来不变", p, Wire.local.decodeFromString<QuizPicks>(Wire.local.encodeToString(p)))
        p = p.remove(mine.id); p = p.copy(edits = p.edits - "1"); assertEquals(3, p.rows(all).size); assertFalse(p.rows(all)[0].edited)
    }

    @Test fun quizMaker() {
        val m = read<QuizMaker>("""{"supported":true,"enabled":true,"paused":null,"daily":20,"used":18,"total":1,"items":[{"id":"a","title":"t","created_by":"x","articles":2,"waiting":0,"failed":1,"questions":3,"members":6,"finished":4,"used_at":null,"quiz":null,"parts":[{"call_id":"c7","title":"A","status":"done","error":null,"rejected":["重复"],"withdrawn":false,"questions":[{"id":1,"kind":"single_choice","prompt":"p","options":["甲","乙"],"answers":["乙"],"explanation":"e","evidence":"v"}]},{"call_id":"c8","title":"B","status":"failed","error":"HTTP_402","questions":[]}]}]}""")
        val x = m.items!![0]
        assertNull(m.trouble); assertEquals("调用 AI 3 次，今天只剩 2 次，其余的明天继续", m.cost(3)); assertEquals("调用 AI 1 次，今天还能用 2 次", m.cost(1))
        assertEquals("等你挑选", x.state.first); assertEquals("6 人里 4 人读完，建议都读完再开始答题", x.readers); assertEquals(listOf(1), x.all.map { it.id }); assertEquals(listOf("1 道，另有 1 道不合格已去掉", "DeepSeek 余额不足"), x.parts!!.map { it.said })
        assertNotNull(read<QuizMaker>("""{"supported":false}""").trouble); assertEquals("1月5日测验", QuizMaker.title("2027-01-05"))
        assertEquals("""{"set_id":"s","title":"t","issues":[2],"per_article":3,"kinds":["single_choice","multiple_choice"]}""", QuizOrder("s", "t", listOf(2)).body.toString()); assertTrue(Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}").matches(QuizOrder().setId))
    }

    @Test fun alertsOnce() {
        fun a(level: String, code: String, title: String) = Health.Alert(level, code, title)
        var known = emptySet<String>()
        fun fresh(vararg x: Health.Alert): List<String> { val (k, n) = Reminder.fresh(known, x.toList()); known = k; return n.map { it.title } }
        val a = a("error", "gap_1", "甲"); val b = a("error", "gap_5", "乙")
        assertEquals("普通提示不打扰", listOf("甲"), fresh(a, a("warn", "w", "丙"))); assertEquals("同一件事只提醒一次", listOf("乙"), fresh(a, b)); assertEquals(emptyList<String>(), fresh()); assertEquals("解除后又出现的要再提醒", listOf("甲"), fresh(a))
    }

    @Test fun todayShelves() {
        fun card(id: Int, topic: Int, read: Boolean) = DailyCard(id, "2027-01-04", topic, "t$topic", "a", "s", 1, 1, null, read)
        fun list(x: List<DailyCard>, state: String = "published", topics: List<DailyList.Topic>? = null, rest: String? = null, next: String? = null) = DailyList(true, null, "2027-01-04", state, "09:00", null, x, null, rest, next, topics)
        val t = listOf(DailyList.Topic(1, "甲", 2, 0), DailyList.Topic(5, "乙", 1, 1), DailyList.Topic(6, "丙", 0, 0))
        val s = list(listOf(card(9, 1, true), card(8, 1, true), card(7, 5, false)), topics = t).shelves
        assertEquals("没读的在前，空的不显示", listOf("乙", "甲"), s.map { it.name }); assertEquals(1, s[0].coming); assertEquals(listOf(9, 8), s[1].items.map { it.id })
        assertEquals(listOf(listOf(8, 9)), list(listOf(card(9, 1, true), card(8, 1, false))).shelves.map { x -> x.items.map { it.id } })
        assertEquals("元旦假期，下次 1月5日 周二 推送", list(emptyList(), "rest_day", rest = "元旦", next = "2027-01-05").quiet); assertEquals("今天休息，可以看看往期文章", list(emptyList(), "rest_day").quiet); assertNull(list(emptyList(), "none").quiet)
    }

    @Test fun smallThings() {
        assertEquals("""{"a":null,"b":[1,"x"],"c":{"d":true}}""", Wire.body("a" to null, "b" to listOf(1, "x"), "c" to mapOf("d" to true)).toString())
        assertEquals(listOf("2", "1.5", "0.33", "100"), listOf(2.0, 1.5, 1 / 3.0, 100.0).map { it.points }); assertEquals(listOf("12 字节", "3 KB", "2.5 MB"), listOf(12L, 3400L, 2_560_000L).map { it.fileSize })
    }
}
