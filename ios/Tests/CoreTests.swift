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
        let c = LearnContent(id: 4, kind: "course", title: "课", description: nil, body: nil, resourceUrl: nil, published: true, creatorName: "a", createdAt: nil, files: [])
        XCTAssertEqual(Feature.pick(list([card(9, "2026-12-30", true), card(8, "2026-12-30", false)]), [c]).map(\.route), [.daily(8), .daily(9)])
        XCTAssertEqual(Feature.pick(list([card(7, "2026-12-29", true), card(6, "2026-12-28", false)]), [c]).map(\.route), [.daily(6)])
        XCTAssertEqual(Feature.pick(list([card(7, "2026-12-29", true)]), [c]).map(\.route), [.content(4)])
        XCTAssertEqual(Feature.pick(.empty, []), [])
        XCTAssertEqual([nil, 0, 1, 6, 7].map(ArtView.scene), [0, 0, 1, 6, 0])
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
}
