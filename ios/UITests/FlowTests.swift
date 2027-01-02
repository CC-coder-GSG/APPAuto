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

    /// 失败时留一张当时的画面。
    override func tearDown() async throws { if (testRun?.failureCount ?? 0) > 0, app != nil { shot("失败-\(invocation.map { NSStringFromSelector($0.selector) } ?? "")") } }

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
        try await Task.sleep(for: .seconds(6)); shot("33-ppt-open")
        find(app.navigationBars.containing(NSPredicate(format: "identifier CONTAINS '测试基础培训'")).firstMatch, 60)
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
        find(app.tabBars.buttons["管理"], 15).tap()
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

    // MARK: 手机上管理

    private func toast(_ part: String, file: StaticString = #filePath, line: UInt = #line) { _ = find(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch, 8, file: file, line: line) }
    private func type(_ field: String, _ value: String) {
        let e = app.textFields[field].exists ? app.textFields[field] : app.textViews[field]
        find(e).tap(); e.typeText(value)
    }
    /// 滚到能点的位置再点。
    private func reach(_ e: XCUIElement, _ times: Int = 12, file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<times where !(e.exists && e.isHittable && e.frame.midY < app.frame.height * 0.86) { app.swipeUp(velocity: .slow) }
        Thread.sleep(forTimeInterval: 0.6) // 等惯性滚动停下，否则这一下只会让它停住
        XCTAssertTrue(e.exists && e.isHittable, "点不到：\(e)", file: file, line: line)
        e.tap()
    }

    /// 说明收在图标里：点开能看到，收起后不留在页面上；看说明不会拨动开关。
    func testTips() {
        login("admin", "admin")
        let peek = { (e: XCUIElement, part: String, name: String) in
            self.find(e).tap()
            XCTAssertTrue(self.find(self.app.staticTexts["tipText"].firstMatch).label.contains(part), self.app.staticTexts["tipText"].firstMatch.label)
            self.shot(name)
            self.app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.93)).tap()
            XCTAssertTrue(self.app.staticTexts["tipText"].firstMatch.waitForNonExistence(timeout: 5))
        }
        let tips = app.buttons.matching(identifier: "tip"), nav = app.navigationBars.buttons.matching(identifier: "tip").firstMatch
        find(button("运行异常"), 15)
        find(app.buttons["我的"]).tap()
        find(app.switches["每日文章提醒"].firstMatch); shot("87-me")
        find(button("服务器地址")).tap(); find(app.navigationBars["服务器地址"]); shot("88-server")
        app.navigationBars["服务器地址"].buttons["取消"].tap(); find(app.navigationBars["我的"]).buttons["完成"].tap()
        button("运行异常").tap()
        find(app.navigationBars["运行异常"])
        XCTAssertFalse(text("明天会自动重试").exists)
        shot("80-health"); peek(tips.firstMatch, "明天会自动重试", "80-health-tip")
        app.tabBars.buttons["管理"].tap()
        find(button("学习安排")); shot("81-manage"); button("学习安排").tap()
        find(text("推送日历")); shot("82-steer")
        reach(button("自动通过"))
        let on = find(app.switches["达到门槛自动通过"].firstMatch), was = on.value as? String
        shot("83-auto"); peek(nav, "不代表译得准", "83-auto-tip1")
        peek(app.cells.buttons.matching(identifier: "tip").firstMatch, "不用你复核", "83-auto-tip2")
        XCTAssertEqual(on.value as? String, was)
        app.buttons["取消"].tap()
        reach(button("每周安排")); find(app.navigationBars["每周安排"]); shot("84-week"); peek(nav, "法定节假日", "84-week-tip")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        reach(button("书籍")); find(app.navigationBars["书籍"]); find(app.buttons["上传电子书"]); shot("85-books"); peek(nav, "没有加密", "85-books-tip")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        reach(app.buttons.matching(NSPredicate(format: "label BEGINSWITH '测试设计与方法'")).firstMatch)
        find(button("调整方向")).tap()
        find(app.switches["推送这个板块"].firstMatch); shot("86-way"); app.swipeUp(); shot("86-way2"); app.buttons["取消"].tap()
    }

    /// 改篇数 → 调顺序 → 设门槛 → 选文章 → 改方向 → 阅读页翻篇
    /// 设门槛 → 判断一组 → 在已判断里改回两篇都留
    func testSimilar() {
        login("admin", "admin")
        find(app.tabBars.buttons["管理"], 15).tap()
        find(button("学习安排")).tap()
        find(text("推送日历"))
        reach(button("疑似重复"))
        find(app.navigationBars["疑似重复"])
        find(button("门槛")).tap()
        find(app.navigationBars["疑似重复的门槛"])
        let on = app.switches["拦下疑似重复的文章"].firstMatch
        find(on)
        if on.value as? String == "0" { on.switches.firstMatch.exists ? on.switches.firstMatch.tap() : on.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap() }
        find(text("现在有 4 组要你判断"))
        shot("50-similar-rule")
        app.buttons["保存"].tap()
        toast("门槛已设为 88%")
        find(app.buttons["待判断 4"])
        find(text("94.1%"))
        shot("51-similar")
        let keep = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '只留这篇'"))
        reach(keep.element(boundBy: 0))
        toast("另一篇不会再推")
        find(app.buttons["待判断 3"])
        app.swipeDown(); app.swipeDown()
        find(app.buttons["已判断"]).tap()
        find(text("已去掉"))
        shot("52-similar-decided")
        reach(app.buttons["恢复，两篇都留"])
        toast("两篇都留")
        find(app.buttons.matching(NSPredicate(format: "label CONTAINS '分钟'")).firstMatch).tap()
        find(app.navigationBars.containing(NSPredicate(format: "identifier BEGINSWITH '1 /'")).firstMatch)
        shot("53-similar-read")
    }
    func testSteering() {
        login("admin", "admin")
        find(app.tabBars.buttons["管理"], 15).tap()
        find(button("学习安排"))
        shot("40-manage")
        button("学习安排").tap()
        find(text("推送日历"))
        shot("41-steer")
        find(button("每周安排")).tap()
        find(app.navigationBars["每周安排"])
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH '周六'")).firstMatch.tap()
        find(app.buttons["测试设计与方法加一篇"]).tap()
        shot("41-week")
        app.buttons["保存"].tap()
        toast("每周安排已保存")
        let day = app.buttons.matching(NSPredicate(format: "label CONTAINS '按每周安排' AND label CONTAINS ' 篇'")).element(boundBy: 1)
        reach(day)
        find(app.buttons["测试设计与方法加一篇"]).tap()
        shot("41-day")
        app.buttons["保存"].tap()
        toast("已保存")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '调整：'"))
        let second = find(more.element(boundBy: 0)).label
        reach(more.element(boundBy: 0))
        shot("42-steer-menu")
        find(app.buttons["推后一篇"]).tap()
        toast("顺序已更新")
        XCTAssertNotEqual(more.element(boundBy: 0).label, second)
        app.swipeDown(); app.swipeDown()

        find(button("自动通过")).tap()
        find(app.navigationBars["自动通过"])
        shot("43-auto")
        app.buttons["保存"].tap()
        toast("门槛已保存")

        reach(app.buttons.matching(NSPredicate(format: "label BEGINSWITH '测试设计与方法'")).firstMatch)
        find(app.buttons.matching(NSPredicate(format: "label BEGINSWITH '推这篇'")).firstMatch)
        shot("44-topic")
        find(button("调整方向")).tap()
        find(app.navigationBars.buttons["保存"])
        shot("45-way")
        app.buttons["保存"].tap()
        toast("方向已保存")
        Thread.sleep(forTimeInterval: 2.5) // 等列表按新方向重新取完
        let pin = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '推这篇'")).firstMatch
        reach(pin)
        toast("已排入")
        let first = app.buttons.matching(NSPredicate(format: "label CONTAINS '分钟'")).firstMatch
        find(first).tap()
        find(text("讲什么"))
        shot("46-read")
        find(app.buttons["下一篇"]).tap()
        find(app.navigationBars.containing(NSPredicate(format: "identifier BEGINSWITH '2 /'")).firstMatch)
        app.navigationBars.buttons.firstMatch.tap()
        find(button("调整方向"))
        app.navigationBars.buttons.firstMatch.tap()
        find(text("学习安排"))
        app.navigationBars.buttons.firstMatch.tap()
        find(button("来源与备稿")).tap()
        find(text("来源"))
        shot("47-plan")
        app.navigationBars.buttons.firstMatch.tap()
        find(app.segmentedControls.buttons.matching(NSPredicate(format: "label BEGINSWITH '自动通过'")).firstMatch).tap()
        find(button("变异测试")).tap()
        find(text("已自动通过，"))
        shot("48-auto-item")
        XCTAssertTrue(app.buttons["退回"].exists && app.buttons["通过"].exists, "自动通过的可以确认，也可以撤下")
    }

    /// 看准备情况 → 撤下再恢复 → AI 出题 → 挑选后导入草稿
    func testPushed() {
        login("admin", "admin")
        find(app.tabBars.buttons["管理"], 15).tap()
        find(button("学习安排")).tap()
        find(text("推送日历"))
        for _ in 0..<8 where !text("各板块准备情况").isHittable { app.swipeUp(velocity: .slow) }
        find(text("各板块准备情况"))
        shot("60-gaps")
        app.swipeDown(); app.swipeDown(); app.swipeDown()
        reach(button("推送过的文章"))
        find(app.navigationBars["推送过的文章"])
        let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '处理：'")).firstMatch
        find(more).tap()
        find(app.buttons["撤下"]).tap()
        find(app.buttons["内容过时"]).tap()
        shot("61-withdraw")
        app.buttons["确认撤下"].tap()
        toast("已撤下")
        find(text("已撤下"))
        shot("62-pushed")
        Thread.sleep(forTimeInterval: 3)
        more.tap()
        find(app.buttons["恢复"]).tap()
        toast("已恢复")
    }

    /// 还没登录时，从系统“文件”里共享一本书给本应用 → 登录 → 上传 → 删除
    func testOpenIn() throws {
        guard let name = ProcessInfo.processInfo.environment["SHARE"] else { throw XCTSkip("没有在“文件”里放测试用的电子书") }
        find(app.textFields["用户名"])
        let files = XCUIApplication(bundleIdentifier: "com.apple.DocumentsApp")
        files.launch()
        let item = files.cells.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
        if !item.waitForExistence(timeout: 4) {
            files.tabBars.buttons.element(boundBy: files.tabBars.buttons.count - 1).tap()
            let local = files.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'iPhone' AND (label CONTAINS '我的' OR label CONTAINS 'On My')")).firstMatch
            if local.waitForExistence(timeout: 4) { local.tap() }
        }
        find(item).press(forDuration: 1.2)
        find(files.buttons.matching(NSPredicate(format: "label BEGINSWITH '共享' OR label BEGINSWITH '分享' OR label BEGINSWITH 'Share'")).firstMatch).tap()
        let me = files.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'QA 学习'")).firstMatch
        find(me, 15)
        shot("86-share-sheet")
        me.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
        toast("登录后就可以上传这本书")
        login("admin", "admin")
        find(text("从其他应用收到"), 20)
        shot("87-incoming")
        app.buttons["上传"].tap()
        find(app.buttons["去填写"], 60)
        find(app.buttons["更多"]).tap()
        find(app.buttons["删除这本书"]).tap()
        find(text("不能恢复"))
        app.buttons.matching(identifier: "删除").allElementsBoundByIndex.last { $0.isHittable }!.tap()
        find(app.buttons["上传电子书"])
        XCTAssertFalse(text("从其他应用收到").exists)
    }

    /// 上传电子书 → 填授权 → 勾选、改名、分开、合并 → 导入 → 停用
    func testBooks() throws {
        guard let file = ProcessInfo.processInfo.environment["BOOK"] else { throw XCTSkip("没有指定测试用的电子书") }
        app.terminate(); app.launchArguments += ["-bookFile", file]; app.launch()
        login("admin", "admin")
        find(app.tabBars.buttons["管理"], 15).tap()
        find(button("学习安排")).tap()
        find(text("推送日历"))
        reach(button("书籍"))
        find(app.navigationBars["书籍"])
        find(app.buttons["上传电子书"]).tap()
        find(app.buttons["去填写"], 60)
        find(text("请先填写"))
        shot("80-book")
        app.buttons["去填写"].tap()
        find(app.navigationBars["书籍信息"])
        app.buttons["保存"].tap()
        find(text("请写明授权依据"))
        type("授权依据", "公版书，仅用于测试")
        shot("81-book-info")
        app.buttons["保存"].tap()
        find(app.buttons["导入"], 15)
        find(text("节，约"))
        let boxes = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '选用：'"))
        for w in app.buttons.matching(NSPredicate(format: "label BEGINSWITH '全不选：'")).allElementsBoundByIndex.prefix(1) where w.isHittable { w.tap() }
        let first = find(boxes.firstMatch), before = first.isSelected
        first.tap()
        XCTAssertNotEqual(first.isSelected, before)
        app.buttons.matching(NSPredicate(format: "label CONTAINS '分钟' AND NOT label BEGINSWITH '选用：'")).firstMatch.tap()
        find(app.switches["选用这一节"])
        shot("82-book-part")
        app.buttons["改名"].tap()
        find(app.alerts["改名"]).textFields.firstMatch.typeText("（改过）")
        app.alerts["改名"].buttons["保存"].tap()
        toast("已改名")
        find(text("（改过）"))
        app.buttons["分开"].tap()
        reach(app.buttons["从这里分开"].firstMatch)
        toast("已分开")
        find(app.buttons["并到上一节"])
        shot("83-book-cut")
        Thread.sleep(forTimeInterval: 3)
        app.buttons["并到上一节"].tap()
        find(app.buttons["合并"]).tap()
        toast("已合并")
        find(app.buttons["下一节"]).tap()
        find(app.navigationBars.matching(NSPredicate(format: "identifier BEGINSWITH '2 / '")).firstMatch)
        app.navigationBars.buttons.firstMatch.tap()
        find(app.buttons["导入"]).tap()
        find(app.buttons["都看过了，导入后不用再复核"])
        shot("84-book-send")
        app.buttons["都看过了，导入后不用再复核"].tap()
        find(app.staticTexts.matching(NSPredicate(format: "label IN {'连载中', '正在推', '排在后面'}")).firstMatch, 60)
        shot("85-book-active")
        find(app.buttons["更多"]).tap()
        find(app.buttons["停用"]).tap()
        find(text("组员也会马上看不到"))
        app.buttons.matching(identifier: "停用").allElementsBoundByIndex.last { $0.isHittable }!.tap()
        find(text("已停用"))
        XCTAssertFalse(app.buttons["导入"].exists)
    }

    /// 选文章出题 → 改一道、加一道、去掉一道 → 导入草稿
    /// 书籍板块按书看，换一本推，再看这本书接下来的章节。测试库里至少要有两本没推完的书。
    /// 每日推送、AI 出题的总开关：打开再关上。
    func testSwitches() {
        login("admin", "admin")
        find(app.tabBars.buttons["管理"], 15).tap()
        find(button("学习安排")).tap()
        find(text("推送日历"))
        flip("每日推送", "篇", "87-push")
        reach(button("AI 出题"))
        flip("AI 出题", "计费", "88-quiz")
    }
    private func flip(_ name: String, _ said: String, _ shotName: String) {
        let s = find(app.switches[name].firstMatch)
        XCTAssertEqual(s.value as? String, "0")
        (s.switches.firstMatch.exists ? s.switches.firstMatch : s).tap()
        find(text(said)); shot(shotName + "-ask")
        app.buttons["打开"].firstMatch.tap()
        toast(name + "已打开")
        expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: app.switches[name].firstMatch); waitForExpectations(timeout: 15); shot(shotName)
        let on = app.switches[name].firstMatch
        (on.switches.firstMatch.exists ? on.switches.firstMatch : on).tap()
        app.buttons["关闭"].firstMatch.tap()
        toast(name + "已关闭")
    }
    func testBookSeries() {
        login("admin", "admin")
        find(app.tabBars.buttons["管理"], 15).tap()
        find(button("学习安排")).tap()
        find(text("推送日历"))
        reach(app.buttons.matching(NSPredicate(format: "label BEGINSWITH '书籍' AND label CONTAINS '自动排'")).firstMatch)
        find(text("选一本来推"))
        XCTAssertTrue(app.switches["自动推送书籍"].exists)
        shot("84-shelf")
        let push = find(app.buttons.matching(NSPredicate(format: "label BEGINSWITH '推这本：'")).firstMatch), name = String(push.label.dropFirst(4))
        push.tap()
        find(text("会退回"))
        shot("85-shelf-ask")
        app.buttons["推这本"].firstMatch.tap()
        toast("已改推")
        XCTAssertTrue(app.buttons["推这本：\(name)"].waitForNonExistence(timeout: 10), "正在推的不能再点")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH '推这本：'")).firstMatch.exists)
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS '正在推'", name)).firstMatch.tap()
        find(text("接下来排这节"), 15)
        find(text("节没排"))
        shot("86-shelf-book")
    }

    func testQuizMaker() {
        login("admin", "admin")
        find(app.tabBars.buttons["管理"], 15).tap()
        find(button("学习安排")).tap()
        find(text("推送日历"))
        reach(button("AI 出题"))
        find(app.navigationBars["AI 出题"])
        find(app.buttons["出一份题"]).tap()
        find(app.navigationBars["出一份题"])
        find(app.buttons["填空题"]).tap()
        reach(app.buttons.matching(NSPredicate(format: "label CONTAINS '人读完'")).firstMatch)
        shot("63-quiz-new")
        reach(app.buttons["开始出题"])
        find(app.buttons.matching(NSPredicate(format: "label BEGINSWITH '第 1 题'")).firstMatch, 40)
        find(text("不合格已去掉"))
        shot("64-quiz-set")
        reach(app.buttons["修改第 1 题"])
        find(app.navigationBars["第 1 题"])
        XCTAssertFalse(app.textFields["分值"].exists, "导入前不用填分值")
        type("题干", "（改过）")
        shot("64b-quiz-fix")
        app.buttons["保存这道题"].tap()
        find(text("（改过）")); find(text("已修改"))
        reach(app.buttons["加一道题"])
        find(app.navigationBars["加一道题"])
        app.buttons["保存这道题"].tap()
        find(text("请填写题干"))
        type("题干", "RTK 固定解的英文是？")
        app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.45)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.16))) // 键盘弹着，先把选项滑上来
        type("选项 A", "FIX"); type("选项 B", "FLOAT")
        find(app.buttons["A 设为正确答案"]).tap()
        app.buttons["保存这道题"].tap()
        find(text("自己加的题")); find(text("选用 4 道"))
        shot("64c-quiz-own")
        for _ in 0..<10 where !app.buttons["第 1 题，已选用"].isHittable { app.swipeDown() }
        app.buttons["第 1 题，已选用"].tap()
        find(text("选用 3 道"))
        app.swipeUp()
        shot("65-quiz-pick")
        app.buttons["导入为草稿"].tap()
        toast("已导入为草稿")
        for _ in 0..<6 where !button("去编辑和开始").isHittable { app.swipeDown() }
        find(button("去编辑和开始")).tap()
        find(app.navigationBars["编辑答题"])
        find(text("RTK 固定解的英文是？"))
        shot("66-quiz-edit")
    }

    /// 建课程 → 发布 → 出题 → 中途退出能恢复 → 开始答题
    func testAuthoring() {
        login("wangmin", "pass1234")
        find(app.tabBars.buttons["学习"], 15).tap()
        find(app.buttons["新建"]).tap()
        find(app.buttons["资料"].firstMatch)
        let tabs = app.segmentedControls.firstMatch.frame
        app.buttons.matching(identifier: "课程").allElementsBoundByIndex.first { !$0.frame.intersects(tabs) }!.tap()
        find(app.navigationBars["新建内容"])
        app.buttons["保存"].tap()
        find(text("请输入标题"))
        type("标题", "接口断言进阶")
        shot("50-content-form")
        app.buttons["保存"].tap()
        find(text("附件与链接"))
        shot("51-content-owner")
        reach(button("发布给团队"))
        toast("已发布")
        reach(button("出一份随课答题"))
        type("标题", "断言小测")
        app.buttons["添加题目"].tap()
        find(app.buttons["单选题"]).tap()
        type("题干", "断言应先验证什么？")
        type("选项 A", "业务结果"); type("选项 B", "状态码")
        find(app.buttons["A 设为正确答案"]).tap()
        shot("52-question")
        app.buttons["完成"].firstMatch.tap()
        find(text("1 题，共 2 分"))
        app.buttons["关闭"].firstMatch.tap()
        reach(button("出一份随课答题"))
        find(text("已恢复上次没保存的内容"))
        app.buttons["添加题目"].tap()
        find(app.buttons["简答题"]).tap()
        type("题干", "举一个断言失效的例子")
        app.buttons["完成"].firstMatch.tap()
        find(text("2 题，共 7 分"))
        shot("53-questions")
        app.buttons["保存"].tap()
        find(app.buttons["开始答题"])
        shot("54-draft")
        app.buttons["更多操作"].tap()
        find(app.buttons["预览答题"]).tap()
        find(button("业务结果")).tap()
        app.buttons["下一题"].tap()
        find(app.buttons["交卷"]).tap()
        app.alerts.buttons["交卷"].tap()
        find(app.buttons["开始答题"]).tap()
        find(app.buttons["开始"]).tap()
        find(app.buttons["结束答题"])
        shot("55-open")
        app.segmentedControls.buttons.element(boundBy: 1).tap()
        find(button("我的预览")).tap()
        find(app.textFields["第 1 题得分"])
        shot("56-grade")
        app.buttons["保存批阅"].tap()
        find(text("第 2 题还没有给分"))
        reach(app.buttons["给 5 分"])
        app.buttons["保存批阅"].tap()
        toast("批阅已保存")
        find(button("我的预览"))
    }

    /// 历史主题：建主题 → 出题 → 发布 → 公示
    func testOldTopics() {
        login("lijun", "pass1234")
        find(app.tabBars.buttons["学习"], 15).tap()
        reach(button("历史主题与考核"))
        find(app.buttons["新建主题"]).tap()
        type("标题", "旧版主题联调")
        app.buttons["创建"].tap()
        find(button("我来出题，开始新一轮")).tap()
        find(app.buttons["添加题目"])
        Thread.sleep(forTimeInterval: 1)
        app.buttons["添加题目"].tap()
        find(app.buttons["判断题"]).tap()
        type("题干", "地球是平的")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)))
        Thread.sleep(forTimeInterval: 0.8)
        app.segmentedControls.buttons["错"].tap()
        shot("60-judge")
        app.buttons["完成"].firstMatch.tap()
        find(app.buttons["发布答题"]).tap()
        app.alerts.buttons["发布"].tap()
        find(app.buttons["批改"]).tap()
        find(text("没有需要批改的简答题"))
        app.buttons["完成批改并公示成绩"].tap()
        app.alerts.buttons["公示"].tap()
        find(text("没有参加："))
        shot("61-rank")
        app.navigationBars.buttons.firstMatch.tap()
        find(app.buttons["看成绩"])
        shot("62-topic")
        app.buttons["更多操作"].tap()
        find(app.buttons["删除主题"]).tap()
        find(app.buttons["删除"]).tap()
        toast("主题已删除")
    }

    /// 从照片上传附件 → 删除（打开附件见 testArticleExtras）
    func testUpload() {
        login("wangmin", "pass1234")
        find(app.tabBars.buttons["学习"], 15).tap()
        find(button("不稳定测试排查清单")).tap()
        reach(app.buttons["添加附件"].firstMatch)
        find(app.buttons["从照片选择"]).tap()
        let photo = app.scrollViews.images.matching(NSPredicate(format: "label CONTAINS '照片' OR identifier BEGINSWITH 'PXG'")).element(boundBy: 5)
        find(photo, 20)
        Thread.sleep(forTimeInterval: 1.5)
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() // 选择器在另一个进程里，只能按坐标点
        Thread.sleep(forTimeInterval: 1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.904, dy: 0.165)).tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '照片' AND label CONTAINS 'B'")).firstMatch
        find(row, 60)
        let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '更多操作：照片'")).firstMatch
        reach(more)
        find(app.buttons["生成分享码"])
        shot("71-file-menu")
        app.buttons["删除附件"].tap()
        find(text("删除后无法恢复"))
        app.buttons.matching(identifier: "删除").allElementsBoundByIndex.first { $0.isHittable }!.tap() // 页面下方还有一个“删除”，被对话框挡着
        toast("附件已删除")
        XCTAssertFalse(row.exists)
    }
}
