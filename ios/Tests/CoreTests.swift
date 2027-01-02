import XCTest
@testable import QALearn

@MainActor final class CoreTests: XCTestCase {
    func testMarkdownBlocks() {
        XCTAssertEqual(Markdown.parse("# 标题 #\n\n第一行\n第二行\n\n---"), [.heading(1, "标题"), .paragraph("第一行\n第二行"), .rule])
        XCTAssertEqual(Markdown.parse("```cpp\nint a;\n\n  b\n```\n后"), [.code("int a;\n\n  b"), .paragraph("后")])
        XCTAssertEqual(Markdown.parse("* 甲\n  * 乙\n* 丙"), [.list(ordered: false, start: 1, items: [[.paragraph("甲"), .list(ordered: false, start: 1, items: [[.paragraph("乙")]])], [.paragraph("丙")]])])
        XCTAssertEqual(Markdown.parse("3. 甲\n\n4. 乙"), [.list(ordered: true, start: 3, items: [[.paragraph("甲")], [.paragraph("乙")]])])
        XCTAssertEqual(Markdown.parse("| a | b |\n|---|---|\n| 1 | x \\| y |\n| 2 |"), [.table([["a", "b"], ["1", "x | y"], ["2", ""]])])
        XCTAssertEqual(Markdown.parse("> 甲\n> 乙\n\n丙"), [.quote([.paragraph("甲\n乙")]), .paragraph("丙")])
        XCTAssertEqual(Markdown.parse("![图](https://e.com/a.png)"), [.image(URL(string: "https://e.com/a.png")!, "图")])
        XCTAssertEqual(Markdown.parse("未闭合\n```\ncode"), [.paragraph("未闭合"), .code("code")])
        XCTAssertEqual(Markdown.parse(""), [])
        _ = Markdown.parse(String(repeating: "> ", count: 400) + "x") // 深层嵌套不崩溃
        _ = Markdown.parse(String(repeating: "- a\n", count: 3000))
    }

    func testUnsafeLinksAreRemoved() {
        for bad in ["[x](javascript:alert)", "[x](file:///etc/passwd)", "[x](tel:110)", "![x](data:a)"] {
            XCTAssertTrue(Markdown.inline(bad).runs.allSatisfy { $0.link == nil && $0.imageURL == nil }, bad)
        }
        XCTAssertEqual(Markdown.inline("[x](https://e.com/a)").runs.first?.link?.absoluteString, "https://e.com/a")
        XCTAssertEqual(Markdown.parse("![x](javascript:alert)"), [.paragraph("![x](javascript:alert)")])
        XCTAssertTrue(String(Markdown.inline("<script>a</script>").characters).contains("a"))
        XCTAssertNil("javascript:alert(1)".webURL)
    }

    /// 与网页端 mobile_app.spec.cjs 的术语用例一致
    func testTermMarks() {
        let notes = [TermNote(en: "test case", zh: "用例", note: "短的"), TermNote(en: "boundary value", zh: "测试用例", note: "长的优先"), TermNote(en: "x", zh: "无注释词", note: "")]
        func marks(_ text: String, english: Bool = false) -> [String] {
            let m = Markdown.mark(Markdown.parse(text), notes, english: english)
            return m.values.flatMap { a in a.runs.filter { $0.link.flatMap(TermNote.index) != nil }.map { String(a[$0.range].characters) } }.sorted()
        }
        XCTAssertEqual(marks("写测试用例，再写测试用例，最后改用例。`测试用例` [测试用例](https://e.com/a) 无注释词\n\n```\n测试用例\n```"), ["测试用例", "用例"].sorted())
        XCTAssertEqual(marks("# 测试用例\n\n又一段**测试用例**"), ["测试用例"])
        XCTAssertEqual(marks("- 测试用例\n- 测试用例二"), ["测试用例"], "同一段文章只标第一次")
        XCTAssertEqual(marks("Boundary Values matter; subtest cases do not. A test case runs.", english: true), ["Boundary Value", "test case"])
        XCTAssertEqual(marks("没有"), [])
        XCTAssertNil(TermNote.index(URL(string: "https://e.com/1")!)); XCTAssertEqual(TermNote.index(TermNote.url(12)), 12)
        // 链接地址保持不变
        let kept = Markdown.mark(Markdown.parse("用例见 [用例](https://e.com/a)"), notes).values.first!
        XCTAssertTrue(kept.runs.contains { $0.link?.absoluteString == "https://e.com/a" })
    }

    func testFeaturePick() {
        func card(_ id: Int, _ day: String, _ read: Bool) -> DailyCard { DailyCard(id: id, day: day, topicId: 9, topic: "t", title: "a", source: "s", minutes: 1, difficulty: 1, reason: nil, read: read) }
        func list(_ x: [DailyCard]) -> DailyList { DailyList(configured: true, stale: nil, today: "2026-12-30", state: "published", publishAt: nil, topics: nil, items: x, more: nil) }
        let c = LearnContent(id: 4, kind: "course", title: "课", description: nil, body: nil, resourceUrl: nil, published: true, creatorId: 1, creatorName: "a", createdAt: nil, files: [])
        XCTAssertEqual(Feature.pick(list([card(9, "2026-12-30", true), card(8, "2026-12-30", false)]), [c]).map(\.route), [.daily(8), .daily(9)])
        XCTAssertEqual(Feature.pick(list([card(7, "2026-12-29", true), card(6, "2026-12-28", false)]), [c]).map(\.route), [.daily(6)])
        XCTAssertEqual(Feature.pick(list([card(7, "2026-12-29", true)]), [c]).map(\.route), [.content(4)])
        XCTAssertEqual(Feature.pick(.empty, []), [])
    }

    func testServerAddress() {
        XCTAssertEqual(API.normalize("qa.example.com/mobile?x=1")?.absoluteString, "https://qa.example.com")
        XCTAssertEqual(API.normalize(" 192.168.2.229:8000 ")?.absoluteString, "http://192.168.2.229:8000")
        XCTAssertEqual(API.normalize("http://u:p@h.com/")?.absoluteString, "http://h.com")
        for bad in ["", "ftp://a.com", "javascript:alert(1)"] { XCTAssertNil(API.normalize(bad), bad) }
    }

    func testAnswers() throws {
        XCTAssertEqual(try JSONDecoder().decode([Answer].self, from: Data(#"["a",["b","c"],null,[]]"#.utf8)), [.text("a"), .list(["b", "c"]), .none, .list([])])
        XCTAssertEqual(String(data: try JSONEncoder().encode([Answer.text("a"), .list(["b"]), .none]), encoding: .utf8), #"["a",["b"],null]"#)
        XCTAssertFalse(Answer.text("  ").isAnswered)
    }

    func testDraftDropsRemovedOptions() throws {
        func q(_ id: Int, _ type: String, _ o: [String]) -> Question { Question(id: id, questionType: type, prompt: "", score: 1, options: o, fillGradingMode: nil, matchCount: nil) }
        let qs = [q(1, "single_choice", ["甲"]), q(2, "multiple_choice", ["甲", "乙"]), q(3, "short_answer", [])]
        let d = QuizDraft(at: 9, answers: [1: .text("没了"), 2: .list(["乙", "没了", "甲"]), 3: .text("写了"), 99: .text("x")]).fitted(to: qs)
        XCTAssertEqual(d, QuizDraft(at: 2, answers: [2: .list(["甲", "乙"]), 3: .text("写了")]))
        XCTAssertEqual(try JSONDecoder().decode(QuizDraft.self, from: JSONEncoder().encode(d)), d)
    }

    func testDates() {
        var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let now = When.date("2027-01-01T01:00:00")!
        XCTAssertEqual(When.text("2027-01-01T00:30:00.123456", now: now, calendar: c), "今天 08:30")
        XCTAssertEqual(When.text("2026-12-31T10:00:00Z", now: now, calendar: c), "昨天 18:00")
        XCTAssertEqual(When.text("2026-12-20T10:00:00+08:00", now: now, calendar: c), "2026年12月20日")
        XCTAssertEqual(When.text(nil), ""); XCTAssertEqual(When.text("坏"), "")
        XCTAssertEqual(When.day("2026-12-31", today: "2027-01-01"), "昨天")
        XCTAssertEqual(When.day("2026-12-30", today: "2027-01-01"), "2026年12月30日")
        XCTAssertEqual(When.day("2026-12-20", today: "2026-12-30"), "12月20日")
    }

    func testReminderTime() {
        func next(_ s: String) -> Date { Reminder.next(after: When.date(s)!) }
        XCTAssertEqual(next("2026-12-30T07:00:00+08:00"), When.date("2026-12-30T09:05:00+08:00"))
        XCTAssertEqual(next("2026-12-30T10:00:00+08:00"), When.date("2026-12-30T12:00:00+08:00"))
        XCTAssertEqual(next("2026-12-30T19:30:00+08:00"), When.date("2026-12-31T09:05:00+08:00"))
        XCTAssertEqual(next("2026-12-30T23:30:00+08:00"), When.date("2026-12-31T09:05:00+08:00"))
    }

    func testErrorText() {
        XCTAssertEqual(API.message(409, Data(#"{"detail":"已被处理"}"#.utf8)), "已被处理")
        XCTAssertEqual(API.message(422, Data(#"{"detail":[{"msg":"Value error, 请填写复核理由"}]}"#.utf8)), "请填写复核理由")
        XCTAssertEqual(API.message(502, Data("<html>".utf8)), "操作失败（502）")
    }

    /// 画面、配色、版式的算法要与手机网页一致，同一篇文章两端看到同一张图。
    func testArtLook() {
        let got = [(0, 1), (1, 435), (3, 8), (6, 10), (9, -3)].map { t, id in let l = ArtLook(topic: t, id: id); return [l.scene, l.ink, l.layout] }
        XCTAssertEqual(got, [[8, 1, 1], [8, 4, 0], [1, 10, 2], [11, 19, 1], [4, 1, 0]])
        for t in 1...6 { XCTAssertEqual(Set((100..<114).map { ArtLook(topic: t, id: $0).scene }).count, 14, "连续 14 篇画面不能重复") }
    }

    func testQuestionForm() throws {
        var q = QuestionForm(.singleChoice)
        XCTAssertEqual(q.lack(), "请填写题干"); q.prompt = "题"
        XCTAssertEqual(q.lack(), "至少要有两个选项")
        q.options[0].text = "甲"; q.options[1].text = " 甲 "
        XCTAssertEqual(q.lack(), "选项内容不能重复"); q.options[1].text = "乙"
        XCTAssertEqual(q.lack(), "请选择正确答案")
        q.setRight(q.options[2].id); XCTAssertEqual(q.lack(), "正确答案的内容还没有填写")
        q.setRight(q.options[1].id); XCTAssertNil(q.lack())
        XCTAssertEqual(q.options.filter(\.right).count, 1, "单选只能有一个正确答案")
        XCTAssertEqual(q.body.options, ["甲", "乙"]); XCTAssertEqual(q.body.correctAnswers, ["乙"])
        q.score = "1.5"; XCTAssertNil(q.lack()); XCTAssertEqual(q.lack(old: true), "分值要填整数")
        q.score = "0"; XCTAssertEqual(q.lack(), "分值必须大于 0 且不超过 10000"); q.score = "2"
        q.change(to: .multipleChoice); q.setRight(q.options[0].id); XCTAssertEqual(q.body.correctAnswers, ["甲", "乙"])
        q.change(to: .singleChoice); XCTAssertEqual(q.body.correctAnswers, ["甲"])
        var f = QuestionForm(.fillBlank); f.prompt = "______"
        XCTAssertEqual(f.lack(), "请填写参考答案")
        f.refs = [.init(text: "a"), .init(text: "b")]; f.mode = "match_count"; f.count = "3"
        XCTAssertEqual(f.lack(), "匹配数量必须是正整数，且不能超过参考答案数量"); f.count = "2"; XCTAssertNil(f.lack())
        XCTAssertEqual(f.body.matchCount, 2); XCTAssertEqual(f.body.fillGradingMode, "match_count")
    }

    func testOldQuestions() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        let qs = try d.decode([OldQuestion].self, from: Data(#"[{"id":1,"type":"single","prompt":"p","score":5,"options":[{"key":"A","text":"同"},{"key":"B","text":"同"},{"key":"C","text":"异"}],"answer":"B"},{"id":2,"type":"judge","prompt":"p","score":5,"options":null,"answer":true},{"id":3,"type":"multi","prompt":"p","score":5,"options":[{"key":"A","text":"x"},{"key":"B","text":"y"}],"answer":["A","B"]}]"#.utf8))
        XCTAssertEqual(qs[0].paper.options, ["同（A）", "同（B）", "异"])
        XCTAssertEqual(qs[0].reply(.text("同（B）")), .text("B")); XCTAssertEqual(qs[0].display(.text("C")), "C. 异")
        XCTAssertEqual(qs[1].paper.options, ["对", "错"]); XCTAssertEqual(qs[1].reply(.text("错")), .text("false")); XCTAssertEqual(qs[1].display(qs[1].answer), "对")
        XCTAssertEqual(qs[2].reply(.list(["y"])), .list(["B"]))
        XCTAssertEqual(qs[2].display(nil), "未作答")
        for q in qs.dropFirst() { let b = QuestionForm(q).oldBody; XCTAssertEqual(b.type, q.type); XCTAssertEqual(b.answer?.picks, q.answer?.picks) }
    }

    func testFileRules() {
        XCTAssertNil(FileRules.problem("课件.PPTX", limited: true)); XCTAssertNil(FileRules.problem("路线.dxf", limited: false))
        XCTAssertEqual(FileRules.problem("路线.dxf", limited: true), "这里不支持 .dxf 文件"); XCTAssertEqual(FileRules.problem("无后缀", limited: true), "文件名缺少后缀")
        XCTAssertNotNil(FileRules.problem("a/b.pdf", limited: false)); XCTAssertNotNil(FileRules.problem("  ", limited: false))
        XCTAssertEqual(FileRules.code(" 05 51 "), "0551"); XCTAssertEqual(FileRules.code("https://a.com/x?type=1&code=AB12"), "AB12")
        XCTAssertNil(FileRules.code("12")); XCTAssertNil(FileRules.code("../1234"))
    }

    func testSimilar() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        let p = try d.decode(SimilarPage.self, from: Data(#"{"total":1,"bands":[{"from":88,"count":4}],"items":[{"similarity":94.1,"decision":null,"keep":null,"decided_by":null,"version":"","a":{"article_id":5,"title":"A","title_zh":null,"excerpt":"x","issue":"published"},"b":{"article_id":9,"title":"B","title_zh":"乙","minutes":6.4,"issue":null}}]}"#.utf8)), x = p.items[0]
        XCTAssertEqual(p.count(88), 4); XCTAssertNil(p.count(70)); XCTAssertEqual([x.a.name, x.b.name], ["A", "乙"])
        XCTAssertTrue(x.canKeep(x.a)); XCTAssertFalse(x.canKeep(x.b), "推送过的那篇不能去掉"); XCTAssertFalse(x.isGone(x.a))
        let y = try d.decode(SimilarPair.self, from: Data(#"{"similarity":90,"decision":"duplicate","keep":5,"version":"7","a":{"article_id":5,"title":"A","removed":true},"b":{"article_id":9,"title":"B","removed":true}}"#.utf8))
        XCTAssertTrue(y.isHeld && y.isGone(y.a) && !y.isKept(y.a) && !y.canKeep(y.b), "留下的那篇在别的组里去掉了"); XCTAssertFalse(x.isHeld)
        let e = JSONEncoder(); e.keyEncodingStrategy = .convertToSnakeCase; e.outputFormatting = .sortedKeys
        XCTAssertEqual(String(decoding: try e.encode(x.verdict(x.a)), as: UTF8.self), #"{"a":5,"b":9,"decision":"duplicate","keep":5,"version":""}"#)
        XCTAssertEqual(String(decoding: try e.encode(x.verdict(nil)), as: UTF8.self), #"{"a":5,"b":9,"decision":"different","version":""}"#); XCTAssertTrue(x.said(x.b).contains("乙"))
        let s = { (t: String, pending: Int, stuck: Int) in try d.decode(Steer.Similar.self, from: Data(#"{"enabled":true,"threshold":\#(t),"paused":null,"pending":\#(pending),"stuck":\#(stuck),"indexed":3,"articles":5}"#.utf8)) }
        XCTAssertEqual(try s("88", 2, 0).views.map(\.name), ["待判断 2", "门槛以下", "已判断"]); XCTAssertEqual(try s("null", 0, 0).views.map(\.key), ["pending", "decided"]); XCTAssertEqual(try s("88", 0, 3).trouble, "3 篇没有算出结果"); XCTAssertEqual(try s("88", 0, 0).progress, "已比对 3 / 5 篇")
    }
    func testPushPlan() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        let day = { (n: String, slots: String, more: String) in #"{"day":"\#(n)","slots":\#(slots),"version":"","set_by":null,\#(more)}"# }, plain = #""own":false,"name":null,"work":false,"done":{}"#
        let item = { (id: Int, topic: Int, day: String) in #"{"id":\#(id),"article_id":\#(id),"topic_id":\#(topic),"title":"t","minutes":4,"day":\#(day)}"# }
        let topic = { (id: Int) in #"{"id":\#(id),"name":"T\#(id)","active":true,"total":1,"fit":1,"level_min":1,"level_max":5,"allow_code":true,"directions":[],"version":"","levels":[],"options":[]}"# }
        let s = try d.decode(Steer.self, from: Data(#"{"configured":true,"supported":true,"week":{"1":{"1":1,"5":2}},"week_version":"7","calendar":[\#(day("2027-01-01", "{}", #""own":false,"name":"元旦","work":false,"done":{}"#)),\#(day("2027-01-04", #"{"1":1,"5":2}"#, plain))],"topics":[\#(topic(5)),\#(topic(1))],"queue":[\#([item(1, 1, #""2027-01-04""#), item(2, 5, "null"), item(3, 5, #""2027-01-04""#), item(4, 1, "null")].joined(separator: ","))]}"#.utf8))
        XCTAssertEqual(s.batches.map(\.day), ["2027-01-04", nil]); XCTAssertEqual(s.batches[0].groups.map(\.name), ["T5", "T1"], "按板块的固定顺序"); XCTAssertEqual(s.batches[0].lack, 1); XCTAssertEqual(s.batches[1].lack, 0)
        XCTAssertEqual(s.moved(s.queue![1], to: 1), [1, 3, 2, 4], "只在本板块里换"); XCTAssertEqual(s.moved(s.queue![0], to: 9), [1, 2, 3, 4])
        XCTAssertEqual(s.calendar!.map(\.why), ["元旦放假，不推", "按每周安排"]); XCTAssertEqual(s.nextDay?.day, "2027-01-04"); XCTAssertEqual(s.week?["1"]?[topic: 5], 2)
        XCTAssertEqual(PushDay.name("2027-01-04"), "1月4日 周一"); XCTAssertEqual(PushDay.parts("2027-01-03")?.weekday, 7)
        let on: (Int...) -> [String: Slots] = { Dictionary(uniqueKeysWithValues: $0.map { ("\($0)", ["1": 1]) }) }
        XCTAssertEqual(PushDay.text(on(1, 2, 3, 4, 5)), "周一到周五推送"); XCTAssertEqual(PushDay.text(on(1, 3, 4, 7)), "周一、周三、周四、周日推送"); XCTAssertEqual(PushDay.text(["1": [:]]), "每天都不推")
        var x: Slots = ["1": 1]; x[topic: 1] = 0; XCTAssertEqual(x, [:]); x[topic: 2] = 3; XCTAssertEqual(x.total, 3)
        let old = try d.decode(Steer.self, from: Data(#"{"configured":true,"supported":true,"per_day":1,"queue":[\#(item(1, 1, "null"))]}"#.utf8)); XCTAssertEqual(old.batches.map(\.items.count), [1], "旧版服务端也能用"); XCTAssertNil(old.calendar)
    }

    func testGapsAndSkips() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        let gap = { (r: Int, v: Int, w: Int, h: Int) in Steer.Gap(topicId: 1, day: "2027-01-04", want: 2, ready: r, reviewing: v, working: w, held: h) }
        XCTAssertEqual([gap(2, 0, 0, 0).label, gap(1, 0, 0, 0).label, gap(0, 0, 0, 0).label], ["已备好", "缺 1 篇", "没有文章"])
        XCTAssertEqual(gap(0, 1, 2, 3).why, "1 篇等你复核，3 篇等你判断是否重复，2 篇在翻译或检查"); XCTAssertTrue(gap(0, 0, 0, 0).why.contains("还没有选出文章"))
        let topic = { (id: Int, daily: Int) in #"{"id":\#(id),"name":"T\#(id)","active":true,"total":1,"fit":1,"level_min":1,"level_max":5,"allow_code":true,"directions":[],"version":"","levels":[],"options":[],"evaluation":{"daily":\#(daily),"used":1,"waiting":3}}"# }
        let s = try d.decode(Steer.self, from: Data(#"{"configured":true,"supported":true,"eval_cap":30,"eval_reserve":10,"gaps":[{"topic_id":1,"day":"2027-01-04","want":1,"ready":0,"reviewing":0,"working":0,"held":0}],"calendar":[{"day":"2027-01-04","slots":{"1":2,"5":1},"own":false,"version":"","set_by":null,"name":null,"work":false,"done":{"1":1},"closed":{"1":{"want":2,"sent":1}}}],"topics":[\#(topic(1, 12)),\#(topic(5, 10))]}"#.utf8))
        XCTAssertEqual(s.calendar![0].skipped(s.topics!), ["T1 1 篇"]); XCTAssertEqual(s.calendar![0].left(), 1, "已经结算的板块不再算还差几篇")
        XCTAssertEqual(s.evalRoom(1), 20, "各板块合计不超过总次数"); XCTAssertEqual(s.gaps?.first?.topicId, 1)
    }

    @MainActor func testIncomingBook() throws {
        let model = AppModel(), desk = model.books
        _ = Unmanaged.passRetained(model) // 正式运行时它一直存在；测试里销毁会触发系统库的崩溃
        let fm = FileManager.default, dir = fm.temporaryDirectory.appending(path: UUID().uuidString)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dir) }
        let pdf = dir.appending(path: "a.pdf"), a = dir.appending(path: "测试 之道.EPUB"), b = dir.appending(path: "b.epub")
        for f in [pdf, a, b] { try Data("PK".utf8).write(to: f) }
        XCTAssertFalse(desk.receive(pdf)); XCTAssertNil(desk.incoming)
        XCTAssertTrue(desk.receive(a)); XCTAssertEqual(desk.incoming?.lastPathComponent, "测试 之道.EPUB")
        let old = try XCTUnwrap(desk.incoming)
        XCTAssertTrue(desk.receive(b)); XCTAssertFalse(fm.fileExists(atPath: old.path(percentEncoded: false)), "只留最近一份")
        let now = try XCTUnwrap(desk.incoming); XCTAssertTrue(fm.fileExists(atPath: now.path(percentEncoded: false)))
        XCTAssertFalse(desk.receive(dir.appending(path: "没有.epub"))); XCTAssertNil(desk.incoming, "读不到时不留旧的")
        XCTAssertTrue(desk.receive(b)); let last = try XCTUnwrap(desk.incoming); desk.discard()
        XCTAssertNil(desk.incoming); XCTAssertFalse(fm.fileExists(atPath: last.path(percentEncoded: false)))
    }

    func testBookPlan() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        let part = { (s: Int, e: Int, c: String, on: Bool, sent: Bool) in #"{"start":\#(s),"end":\#(e),"title":"T\#(s)","chapter":"\#(c)","on":\#(on),"sent":\#(sent),"locked":\#(sent),"minutes":45,"stage":\#(sent ? #""published""# : "null"),"day":\#(sent ? #""2027-01-05""# : "null")}"# }
        var b = try d.decode(Book.self, from: Data(#"{"key":"k","version":3,"title":"测试之道（第2版）","author":"甲","publisher":null,"language":"en","rights":"","theme":"","level":2,"ai":false,"translate":false,"file_name":"a.epub","images":3,"lost_images":0,"created_by":"x","created_at":"2027-01-01T00:00:00+00:00","state":null,"notice":null,"parts":[\#([part(0, 3, "一", true, true), part(3, 6, "一", false, false), part(6, 9, "二", true, false), part(9, 12, "二", true, false)].joined(separator: ","))]}"#.utf8))
        XCTAssertEqual(b.facts, "甲，外文，不翻译，4 节，3 张图"); XCTAssertEqual(b.chapters.map(\.parts.count), [2, 2]); XCTAssertEqual(Book.span(b.todo), "1.5 小时"); XCTAssertEqual(b.parts[0].tag?.text, "1月5日推送")
        XCTAssertNil(b.before(3), "上一节已经导入，不能并进去"); XCTAssertNil(b.before(0)); XCTAssertEqual(b.before(6)?.start, 3)
        XCTAssertEqual(b.merged(6).map(\.start), [0, 3, 9]); XCTAssertTrue(b.merged(6)[1].on, "并进来的一节选过，就算选过")
        let blocks = [6, 7, 8].map { Book.Block(i: $0, md: $0 == 8 ? "## 小`标题`" : "x", level: $0 == 8 ? 2 : 0) }
        XCTAssertEqual(b.cut(6, at: 8, blocks).map(\.title), ["T0", "T3", "T6", "小标题", "T9"]); XCTAssertEqual(b.cut(6, at: 7, blocks)[3].title, "T6（续）")
        b.flip(b.chapters[0]); XCTAssertEqual(b.parts.map(\.on), [true, true, true, true], "已导入的不动")
        var f = BookInfo(b); XCTAssertEqual(f.theme, "测试之道"); XCTAssertEqual(f.lack, "请写明授权依据"); f.rights = "出版社同意"; XCTAssertNil(f.lack); f.theme = String(repeating: "长", count: 31); XCTAssertNotNil(f.lack)
        let s = try d.decode(BookShelf.self, from: Data(#"{"configured":true,"supported":true,"topics":[{"id":7,"name":"书籍","weekly":0}],"items":[{"key":"k","title":"T","author":null,"language":"zh","created_by":"boss","created_at":"2027-01-01T00:00:00+00:00","has_file":true,"parts":4,"chosen":3,"sent":2,"progress":{"state":"active","total":2,"published":1,"waiting":0,"review":1,"next":"N","last_day":null,"theme":"M"}}]}"#.utf8))
        XCTAssertNotNil(s.noDay); XCTAssertEqual(s.items[0].said, "导入 2 节，推送了 1 节，还有 1 节没导入，1 节待复核，下一节：N"); XCTAssertEqual(s.items[0].origin, "主题“M”，boss 1月1日上传")
        XCTAssertNotNil(try d.decode(BookShelf.self, from: Data(#"{"configured":false,"supported":false,"topics":[],"items":[]}"#.utf8)).trouble)
    }

    func testPower() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        func steer(_ x: String) throws -> Steer { try d.decode(Steer.self, from: Data(#"{"configured":true,"supported":true,"enabled":false,"publish_at":"09:00",\#(x)"calendar":[{"day":"2027-01-04","slots":{"1":1,"7":2},"own":false,"version":"","work":false,"done":{}}]}"#.utf8)) }
        XCTAssertTrue(try steer(#""late":true,"#).power(true).text.hasPrefix("今天安排的 3 篇几分钟内就会推给大家。"))
        XCTAssertTrue(try steer(#""late":false,"#).power(true).text.hasPrefix("今天 09:00 开始推，那天安排了 3 篇。"))
        var s = try steer(""); XCTAssertNil(s.late, "旧版 QA Learn 没有开关"); XCTAssertTrue(s.power(false).text.contains("不补推"))
        s.calendar = []; XCTAssertTrue(s.power(true).text.hasPrefix("最近五周都没有推送日"))
        var q = try d.decode(QuizMaker.self, from: Data(#"{"supported":true,"enabled":false,"daily":20,"used":0,"waiting":0,"items":[]}"#.utf8))
        XCTAssertTrue(q.power(true).text.hasSuffix("每天最多 20 次。打开本身不会出题。")); XCTAssertEqual(q.power(false).text, "不能再出新题。已经出好的题不受影响。")
        q.waiting = 2; XCTAssertTrue(q.power(true).text.contains("2 篇会马上开始")); XCTAssertTrue(q.power(false).text.contains("2 篇先停下"))
    }
    func testBookSeries() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        var s = try d.decode(Steer.self, from: Data(#"""
        {"configured":true,"supported":true,"enabled":false,"topics":[{"id":7,"name":"书籍","active":true,"total":0,"fit":0,"level_min":1,"level_max":5,"allow_code":true,"directions":[],"version":"","levels":[],"options":[]}],"books_until":"2027-05-01","books":[{"key":"a","title":"编码","author":"P","theme":"编码","language":"zh","level":2,"ai":true,"translate":false,"state":"active","total":62,"published":3,"waiting":50,"review":0,"left":59,"now":true,"next":"第 4 节","next_day":"2027-01-06","ends":"2027-04-07","last_day":null,"created_at":"x"},{"key":"b","title":"T","author":null,"theme":"测试驱动","translate":true,"state":"paused","total":18,"published":0,"waiting":18,"review":1,"left":18,"now":false,"next":"一","next_day":null,"ends":null},{"key":"c","title":"C","author":null,"theme":"完","translate":false,"state":"active","total":2,"published":2,"waiting":0,"review":0,"left":0,"now":false,"next":null,"next_day":null,"ends":null}]}
        """#.utf8))
        let b = try XCTUnwrap(s.books), t = try XCTUnwrap(s.topic(7))
        XCTAssertEqual(b.compactMap { $0.mark?.name }, ["正在推", "已暂停", "已推完"]); XCTAssertEqual(b.map(\.canPush), [false, true, false])
        XCTAssertEqual(b[0].flow, "推送了 3 / 62 节，1月6日推下一节，预计4月7日推完"); XCTAssertEqual(b[1].flow, "推送了 0 / 18 节，1 节待复核"); XCTAssertNil(b[2].upNext)
        XCTAssertEqual(b[1].swap(from: s.pushing?.theme, translate: true), "“编码”排好还没推的会退回，以后换回来时从那里接着推。这本书会继续连载。每节要先翻译、复核，才会推送。")
        XCTAssertEqual(s.way(t), "正在推“编码”，按顺序自动排"); XCTAssertTrue(s.stocked(t), "章节全排完了也能加篇数"); XCTAssertEqual(s.later("2027-05-01"), "到时按顺序自动排"); XCTAssertEqual(s.later("2027-05-02"), "书到那天已经推完")
        XCTAssertTrue(s.bookIdle?.hasPrefix("每日推送还没有开启") == true); s.enabled = true; XCTAssertNil(s.bookIdle)
        s.books = nil; XCTAssertFalse(s.isShelf(7), "旧版 QA Learn 照旧按文章列"); XCTAssertFalse(s.stocked(t))
    }

    func testQuizPicks() throws {
        let q = { (id: Int, kind: String, options: [String], answers: [String]) in QuizMaker.Question(id: id, kind: kind, prompt: "p\(id)", options: options, answers: answers, explanation: nil, evidence: nil) }
        let all = [q(1, "single_choice", ["甲", "乙"], ["乙"]), q(2, "fill_blank", [], ["FIX"]), q(3, "single_choice", ["甲", "乙"], ["甲"])]
        var p = QuizPicks(), f = p.rows(all)[0].form
        p.put(f, all[0]); XCTAssertTrue(p.edits.isEmpty, "没改动不算改过")
        f.prompt = " 新题 "; f.change(to: .multipleChoice); XCTAssertNotNil(f.lackOwn); f.options[0].right = true; XCTAssertNil(f.lackOwn); p.put(f, all[0])
        var mine = QuestionForm(.fillBlank); XCTAssertNotNil(mine.lackOwn); mine.prompt = "填空"; mine.refs[0].text = "甲"; XCTAssertNil(mine.lackOwn); p.put(mine, nil); p.put(mine, nil); p.flip("3")
        let e = JSONEncoder(); e.keyEncodingStrategy = .convertToSnakeCase; e.outputFormatting = .sortedKeys
        XCTAssertEqual(String(decoding: try e.encode(p.items(all)), as: UTF8.self), #"[{"answers":["甲","乙"],"id":1,"kind":"multiple_choice","options":["甲","乙"],"prompt":"新题"},2,{"answers":["甲"],"kind":"fill_blank","options":[],"prompt":"填空"}]"#)
        XCTAssertEqual(try JSONDecoder().decode(QuizPicks.self, from: JSONEncoder().encode(p)), p, "存在本机再读出来不变")
        p.remove(mine.id.uuidString); p.edits["1"] = nil; XCTAssertEqual(p.rows(all).count, 3); XCTAssertFalse(p.rows(all)[0].edited)
    }

    func testQuizMaker() throws {
        let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase
        let m = try d.decode(QuizMaker.self, from: Data(#"{"supported":true,"enabled":true,"paused":null,"daily":20,"used":18,"total":1,"items":[{"id":"a","title":"t","created_by":"x","articles":2,"waiting":0,"failed":1,"questions":3,"members":6,"finished":4,"used_at":null,"quiz":null,"parts":[{"call_id":"c7","title":"A","status":"done","error":null,"rejected":["重复"],"withdrawn":false,"questions":[{"id":1,"kind":"single_choice","prompt":"p","options":["甲","乙"],"answers":["乙"],"explanation":"e","evidence":"v"}]},{"call_id":"c8","title":"B","status":"failed","error":"HTTP_402","questions":[]}]}]}"#.utf8)), x = m.items![0]
        XCTAssertNil(m.trouble); XCTAssertEqual(m.cost(3), "调用 AI 3 次，今天只剩 2 次，其余的明天继续"); XCTAssertEqual(m.cost(1), "调用 AI 1 次，今天还能用 2 次")
        XCTAssertEqual(x.state.text, "等你挑选"); XCTAssertEqual(x.readers, "6 人里 4 人读完，建议都读完再开始答题"); XCTAssertEqual(x.all.map(\.id), [1])
        XCTAssertEqual(x.parts!.map(\.said), ["1 道，另有 1 道不合格已去掉", "DeepSeek 余额不足"])
        XCTAssertNotNil(try d.decode(QuizMaker.self, from: Data(#"{"supported":false}"#.utf8)).trouble); XCTAssertEqual(QuizMaker.title("2027-01-05"), "1月5日测验")
        let e = JSONEncoder(); e.keyEncodingStrategy = .convertToSnakeCase; e.outputFormatting = .sortedKeys
        XCTAssertEqual(String(decoding: try e.encode(QuizOrder(setId: "s", title: "t", issues: [2])), as: UTF8.self), #"{"issues":[2],"kinds":["single_choice","multiple_choice"],"per_article":3,"set_id":"s","title":"t"}"#)
        XCTAssertNotNil(QuizOrder().setId.wholeMatch(of: /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/))
    }

    @MainActor func testAlertsOnce() {
        Reminder.forget()
        let a = Health.Alert(level: "error", code: "gap_1", title: "甲", detail: nil, since: nil), b = Health.Alert(level: "error", code: "gap_5", title: "乙", detail: nil, since: nil), w = Health.Alert(level: "warn", code: "w", title: "丙", detail: nil, since: nil)
        XCTAssertEqual(Reminder.fresh([a, w]).map(\.title), ["甲"], "普通提示不打扰"); XCTAssertEqual(Reminder.fresh([a, b]).map(\.title), ["乙"], "同一件事只提醒一次")
        XCTAssertEqual(Reminder.fresh([]), []); XCTAssertEqual(Reminder.fresh([a]).map(\.title), ["甲"], "解除后又出现的要再提醒"); Reminder.forget()
    }

    @MainActor func testPushChannel() {
        XCTAssertTrue(Push.isSandbox("x<key>aps-environment</key>\n\t\t<string>development</string>"))
        XCTAssertFalse(Push.isSandbox("<key>aps-environment</key><string>production</string>")); XCTAssertFalse(Push.isSandbox(""))
    }

    /// 登录过期后，通知里的文章要留到重新登录；主动退出则不留。
    @MainActor func testWantedArticleSurvivesExpiry() {
        let m = AppDelegate.model; m.openDaily(7)
        XCTAssertEqual(m.paths[.today], [.daily(7)])
        m.signOut("登录已过期，请重新登录"); XCTAssertEqual(m.wanted, 7); XCTAssertEqual(m.paths, [:])
        m.signOut(); XCTAssertNil(m.wanted)
    }

    func testTodayShelves() {
        func card(_ id: Int, _ topic: Int, _ read: Bool) -> DailyCard { DailyCard(id: id, day: "2027-01-04", topicId: topic, topic: "t\(topic)", title: "a", source: "s", minutes: 1, difficulty: 1, reason: nil, read: read) }
        func list(_ x: [DailyCard], _ state: String = "published", _ topics: [DailyList.Topic]? = nil, rest: String? = nil, next: String? = nil) -> DailyList { DailyList(configured: true, stale: nil, today: "2027-01-04", state: state, publishAt: "09:00", topics: nil, items: x, more: nil, restName: rest, nextDay: next, todayTopics: topics) }
        let t = [DailyList.Topic(id: 1, name: "甲", count: 2, coming: 0), DailyList.Topic(id: 5, name: "乙", count: 1, coming: 1), DailyList.Topic(id: 6, name: "丙", count: 0, coming: 0)]
        let s = list([card(9, 1, true), card(8, 1, true), card(7, 5, false)], "published", t).shelves
        XCTAssertEqual(s.map(\.name), ["乙", "甲"], "没读的在前，空的不显示"); XCTAssertEqual(s[0].coming, 1); XCTAssertEqual(s[1].items.map(\.id), [9, 8])
        XCTAssertEqual(list([card(9, 1, true), card(8, 1, false)]).shelves.map { $0.items.map(\.id) }, [[8, 9]])
        XCTAssertEqual(list([], "rest_day", rest: "元旦", next: "2027-01-05").quiet, "元旦假期，下次 1月5日 周二 推送"); XCTAssertEqual(list([], "rest_day").quiet, "今天休息，可以看看往期文章"); XCTAssertNil(list([], "none").quiet)
    }

    func testNullIsKept() throws {
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(["a": OrNull<Int>(nil)]), as: UTF8.self), #"{"a":null}"#)
    }
}
