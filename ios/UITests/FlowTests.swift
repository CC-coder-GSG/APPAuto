import XCTest

/// 端到端流程，需要一个可写的测试服务器，切勿指向生产：
/// TEST_RUNNER_SERVER=http://127.0.0.1:端口 TEST_RUNNER_SHOTS=截图目录 xcodebuild test -scheme QALearn …
@MainActor final class FlowTests: XCTestCase {
    private var app: XCUIApplication!
    private var shots = 0
    private let env = ProcessInfo.processInfo.environment

    override func setUp() async throws {
        continueAfterFailure = false
        guard let server = env["SERVER"], server.contains("127.0.0.1") else { throw XCTSkip("没有指定本地测试服务器") }
        app = XCUIApplication()
        app.launchArguments = ["-server", server, "-reset", "YES"] + (env["DARK"] == nil ? [] : ["-dark", "YES"])
        app.launch()
    }

    private func shot(_ name: String) {
        Thread.sleep(forTimeInterval: 0.7)
        guard let dir = env["SHOTS"] else { return }
        shots += 1
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(filePath: dir).appending(path: "\(name).png"))
    }
    private func find(_ e: XCUIElement, _ seconds: Double = 12, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        XCTAssertTrue(e.waitForExistence(timeout: seconds), "没有出现：\(e)", file: file, line: line)
        return e
    }
    private func text(_ part: String) -> XCUIElement { app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }
    private func button(_ part: String) -> XCUIElement { app.buttons.containing(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }

    private func login(_ user: String, _ password: String) {
        find(app.textFields["用户名"]).tap()
        app.textFields["用户名"].typeText(user)
        app.secureTextFields["密码"].tap()
        app.secureTextFields["密码"].typeText(password)
        app.keyboards.buttons.element(boundBy: app.keyboards.buttons.count - 1).tap()
        let later = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons.matching(NSPredicate(format: "label IN {'以后', 'Not Now', '现在不'}")).firstMatch
        if later.waitForExistence(timeout: 2) { later.tap() }
    }

    /// 错误密码 → 登录 → 读文章到末尾才算已读
    func testReading() {
        find(app.textFields["用户名"])
        shot("01-login")
        login("admin", "wrong-password")
        XCTAssertTrue(find(app.descendants(matching: .any)["loginError"].firstMatch).label.count > 0)
        app.secureTextFields["密码"].tap()
        app.secureTextFields["密码"].typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20) + "admin\n")
        find(button("今日文章"), 15)
        shot("02-home")
        app.swipeUp(); shot("03-home-scrolled"); app.swipeDown(); app.swipeDown()

        find(button("往期文章")).tap()
        find(button("如何选择测试数据取值")).tap()
        find(text("测试通过了"))
        shot("04-article")
        XCTAssertFalse(text("已读完").exists, "刚打开不能算已读")
        app.descendants(matching: .any)["pair"].firstMatch.tap()
        find(text("A test passes"), 4)
        shot("05-article-pair")
        for _ in 0..<25 where !text("已读完").exists { app.swipeUp(velocity: .fast) }
        find(text("已读完"))
        shot("06-article-end")
        app.navigationBars.buttons.firstMatch.tap()
        find(app.images["已读"].firstMatch)
        shot("07-archive")

        app.tabBars.buttons["学习"].tap()
        find(button("接口测试入门"))
        shot("08-learn")
        button("接口测试入门").tap()
        find(text("学习目标"))
        shot("08-content")
        app.tabBars.buttons["搜索"].firstMatch.tap()
        find(app.searchFields.firstMatch).tap()
        app.searchFields.firstMatch.typeText("RTK")
        find(button("RTK 外业"))
        shot("16-search")
    }

    /// 卡片展开成文章 → 点术语弹注释 → 学习资料里打开 PPT → 新文章不用手动刷新
    func testArticleExtras() async throws {
        login("wangmin", "pass1234")
        find(button("确定性模拟测试"), 15).tap()
        find(text("分布式系统出了名地难以测试"))
        shot("30-art")
        let term = app.links["网络分区"].firstMatch
        for _ in 0..<14 where !(term.exists && term.isHittable && term.frame.maxY < app.frame.height * 0.8) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(term.isHittable, "正文里没有可点的术语")
        term.tap()
        find(app.descendants(matching: .any)["termBubble"].firstMatch, 4)
        shot("31-bubble")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
        app.navigationBars.buttons.firstMatch.tap()

        find(app.tabBars.buttons["学习"]).tap()
        find(button("新人培训课件与参考资料")).tap()
        find(button("测试基础培训.pptx"))
        shot("32-files")
        button("测试基础培训.pptx").tap()
        find(app.navigationBars.containing(NSPredicate(format: "identifier CONTAINS 'pptx'")).firstMatch, 60)
        shot("33-ppt")

        guard let push = env["PUSH"], let url = URL(string: push) else { return }
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.904, dy: 0.097)).tap() // 系统预览的关闭按钮
        find(text("附件与链接"))
        find(app.tabBars.buttons["今日"]).tap()
        let title = "自动出现的文章\(Int.random(in: 100...999))"
        var r = URLRequest(url: url); r.httpMethod = "POST"; r.httpBody = try JSONSerialization.data(withJSONObject: ["title": title, "topic": 4])
        _ = try await URLSession.shared.data(for: r)
        let arrived = button(title).waitForExistence(timeout: 110)
        shot("34-pushed")
        XCTAssertTrue(arrived, "新文章没有自动出现")
    }

    func testExam() {
        login("lijun", "pass1234")
        find(app.tabBars.buttons["考试"], 15).tap()
        find(button("测试数据取值小测")).tap()
        find(button("x = 5（非默认值）")).tap()
        shot("09-quiz")
        app.buttons["下一题"].tap()
        find(button("空值和缺失值")).tap()
        button("数值边界").tap()
        app.buttons["关闭"].firstMatch.tap()
        find(text("继续")) // 中途退出后答案还在
        button("测试数据取值小测").tap()
        XCTAssertTrue(find(button("空值和缺失值")).isSelected)
        app.buttons["下一题"].tap()
        find(app.textViews["答案"].exists ? app.textViews["答案"] : app.textFields["答案"]).tap()
        app.typeText("fuzzing")
        shot("10-quiz-text")
        app.buttons["下一题"].tap()
        find(app.buttons["交卷"])
        app.buttons["答题卡"].tap()
        shot("11-quiz-card")
        app.buttons["关闭"].firstMatch.tap()
        app.buttons["交卷"].tap()
        find(app.alerts.staticTexts.element(boundBy: 1))
        shot("12-quiz-confirm")
        app.alerts.buttons["交卷"].tap()
        find(text("成绩发布后"))
        shot("13-result-waiting")
        app.navigationBars.buttons.firstMatch.tap()
        app.segmentedControls.buttons["已结束"].tap()
        find(button("登录模块回归知识检查")).tap()
        find(text("题答对"))
        shot("14-result")
        app.tabBars.buttons["今日"].tap()
        find(app.buttons["我的"]).tap()
        find(text("参加过的考试"))
        shot("15-me")
    }

    /// 出题人看统计；用特大字号检查排版
    func testCreatorLargeText() {
        app.terminate()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        app.launch()
        login("wangmin", "pass1234")
        find(button("今日文章"), 15)
        shot("17-large-home")
        app.tabBars.buttons["考试"].tap()
        find(app.segmentedControls.buttons["我出的"]).tap()
        find(button("登录模块回归知识检查")).tap()
        find(text("人已交卷"))
        shot("18-large-stats")
    }

    func testAdminReview() {
        login("admin", "admin")
        find(app.tabBars.buttons["复核"], 15).tap()
        find(button("大规模测试的稳定性")).tap()
        find(app.buttons["通过"])
        shot("21-review")
        app.buttons["通过"].tap()
        XCTAssertFalse(find(app.buttons["确认通过"]).isEnabled, "没有理由不能通过")
        app.buttons["已对照原文，译文准确"].tap()
        XCTAssertTrue(app.buttons["确认通过"].isEnabled)
        shot("22-decision")
        app.buttons["取消"].tap()
        find(app.buttons["修改标题"]).tap()
        let field = find(app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch)
        field.tap(); field.typeText("（改）")
        app.buttons["完成"].firstMatch.tap()
        find(app.buttons["保存 1 处修改"])
        shot("23-edited")
        app.buttons["放弃"].tap()
        find(button("放弃 1 处修改")).tap()
        find(app.buttons["通过"]).tap()
        app.buttons["已对照原文，译文准确"].tap()
        app.buttons["确认通过"].tap()
        find(text("已通过，"))
        XCTAssertFalse(app.buttons["退回"].exists, "处理过的不能再处理")
        shot("24-passed")
    }
}
