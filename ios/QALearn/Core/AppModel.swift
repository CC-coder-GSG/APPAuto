import SwiftUI

enum AppTab: Hashable { case today, learn, exam, review, search }

enum Route: Hashable {
    case daily(Int), archive, content(Int), result(Int), stats(Int), review(Int), health
    case steer, steerDay(String), steerWeek, steerSimilar, steerTopic(Int), steerBook(String), steerRead(Int), steerPushed, quizSets, quizSet(String), books, book(String), bookPart(String, Int), plan, sheet(quiz: Int, id: Int)
    case oldTopics, oldTopic(Int), oldGrade(Int), oldRank(Int)

    /// 这些页面底部有自己的操作条，不显示导航栏。
    var hidesTabBar: Bool {
        switch self { case .daily, .review, .stats, .sheet, .steerRead, .quizSet, .book, .bookPart, .oldGrade: true; default: false }
    }
}

@Observable final class AppModel {
    enum Phase: Equatable { case launching, signedOut(String?), offline(String), ready }

    static let defaultServer = URL(string: "https://qa.geonest.site")!

    private(set) var phase = Phase.launching
    private(set) var user: User?
    private(set) var quizzes: [Quiz]?
    private(set) var contents: [LearnContent] = []
    private(set) var daily = DailyList.empty
    var pendingReviews = 0
    private(set) var alerts: [Health.Alert] = []
    /// 复核列表有变化时加一，正在看的列表据此重新加载。
    private(set) var reviewVersion = 0
    private var reviewSeen: ReviewList?
    private var syncing = false
    private(set) var seenResults: Set<Int> = []
    private(set) var draftIDs: Set<Int> = []
    var reviewTab = "pending"
    private(set) var steer: Steer?
    private(set) var steerBusy = false
    /// 学习安排里从哪个列表点进来的，阅读页据此上一篇、下一篇。
    var reading: [Int] = []
    @ObservationIgnored private(set) lazy var books = BookDesk(self)

    /// 平台能直接推送到这台手机。
    private(set) var pushReady = false
    /// 点通知打开、还没看到的文章：登录过期时，重新登录后接着打开。
    var wanted: Int?

    var tab = AppTab.today
    var paths: [AppTab: [Route]] = [:]
    var taking: Quiz?
    var toast: String?

    private(set) var server: URL
    private var token: String?
    var api: API { API(base: server, token: token) }

    init() {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "reset") { Keychain.token = nil; UserDefaults.standard.removePersistentDomain(forName: Bundle.main.bundleIdentifier ?? "") }
        #endif
        server = UserDefaults.standard.string(forKey: "server").flatMap(API.normalize) ?? Self.defaultServer
        token = Keychain.token
    }

    // MARK: 登录状态

    func start() async {
        guard token != nil else { phase = .signedOut(nil); return }
        if phase != .ready { phase = .launching }
        do {
            let u: User = try await api.get("/auth/me")
            adopt(u)
        } catch let e as APIError where e.isAuth { signOut("登录已过期，请重新登录") } catch { phase = .offline(error.localizedDescription) }
    }

    func signIn(_ username: String, _ password: String) async throws {
        let t = try await API(base: server).login(username.trimmed, password)
        let u: User = try await API(base: server, token: t).get("/auth/me")
        token = t
        Keychain.token = t
        adopt(u)
    }

    private func adopt(_ u: User) {
        user = u
        seenResults = Set(Store.get("seen:\(u.id)") ?? [])
        phase = .ready
        if Reminder.isOn { Push.start() }
        if let wanted { openDaily(wanted) }
        showIncoming()
    }

    /// 返回平台是否会推送。旧版平台没有这个接口，按不会处理。
    @discardableResult func registerPush() async -> Bool {
        guard Reminder.isOn, token != nil, let device = Push.token else { return false }
        struct Body: Encodable { let token: String, sandbox: Bool }
        struct Reply: Decodable { let enabled: Bool }
        let r: Reply? = try? await api.post("/push-devices", Body(token: device, sandbox: Push.sandbox))
        pushReady = r?.enabled == true
        return pushReady
    }
    func stopPush() {
        pushReady = false
        Push.stop(api)
    }

    /// 只清本机登录。服务端的退出接口会把网页会话一起注销，因此不调用。
    func signOut(_ message: String? = nil) {
        if message == nil { stopPush(); wanted = nil; books.discard() } // 登录过期时继续推送，点开后重新登录即可
        token = nil
        Keychain.token = nil
        Reminder.forget()
        user = nil; quizzes = nil; contents = []; daily = .empty; pendingReviews = 0; alerts = []; reviewSeen = nil; steer = nil; reading = []; books.forget(); reviewTab = "pending"
        paths = [:]; tab = .today; taking = nil; draftIDs = []
        phase = .signedOut(message)
    }

    func setServer(_ url: URL) {
        guard url != server else { return }
        UserDefaults.standard.set(url.absoluteString, forKey: "server")
        server = url
        signOut()
    }

    /// 所有页面共用：登录过期统一回到登录页，返回值为需要显示的错误。
    @discardableResult func handle(_ error: Error, quiet: Bool = false) -> String? {
        if error is CancellationError { return nil }
        if let e = error as? APIError, e.isAuth { signOut("登录已过期，请重新登录"); return nil }
        if !quiet { toast = error.localizedDescription }
        return error.localizedDescription
    }

    // MARK: 数据

    /// 后台取一次最新内容：断网时不打扰，保留现有内容；有新文章或新译文时提示一句。
    func sync() async {
        guard phase == .ready, quizzes != nil, !syncing else { return }
        let had = Set(unreadToday.map(\.id)), reviews = pendingReviews
        await refresh(quiet: true)
        guard phase == .ready else { return }
        let fresh = unreadToday.count { !had.contains($0.id) }
        if fresh > 0 { toast = fresh > 1 ? "新到 \(fresh) 篇今日文章" : "今日文章到了" }
        else if pendingReviews > reviews { toast = "新到 \(pendingReviews - reviews) 篇译文待复核" }
    }

    /// 单独加载：文章服务连不上时要等几秒，不能拖住首页。
    func loadHealth() async {
        guard user?.isAdmin == true else { return }
        if let h: Health = try? await api.get("/daily-articles/health"), user != nil {
            alerts = h.alerts
            if let first = Reminder.fresh(h.alerts).first { toast = first.title }
        }
    }

    func refresh(quiet: Bool = false) async {
        guard let me = user else { return }
        syncing = true
        defer { syncing = false }
        Task { await loadHealth() }
        do {
            async let q: [Quiz] = api.get("/learning/quizzes")
            async let c: [LearnContent] = api.get("/learning/contents")
            async let d = loadDaily()
            async let r = loadPending()
            let (nq, nc) = try await (q, c)
            guard user == me else { return } // 等待期间退出或换了账号
            quizzes = nq
            contents = nc.filter { $0.published || $0.creatorId == me.id } // 本人的草稿也列出来
            draftIDs = Set(nq.filter { $0.isTodo && UserDefaults.standard.data(forKey: draftKey($0.id)) != nil }.map(\.id))
            if var d = await d {
                // 请求发出后刚读完的，不要被旧数据改回未读
                let read = Set(daily.items.filter(\.read).map(\.id))
                for i in d.items.indices where read.contains(d.items[i].id) { d.items[i].read = true }
                if d != daily { daily = d }
            }
            if let r = await r {
                pendingReviews = r.pendingCount
                if let old = reviewSeen, old != r { reviewVersion += 1 }
                reviewSeen = r
            }
        } catch {
            handle(error, quiet: quiet)
            if quizzes == nil, phase == .ready { quizzes = [] }
        }
    }
    // 每日文章和复核出问题时不影响其他内容
    private func loadDaily() async -> DailyList? { try? await api.get("/daily-articles") }
    private func loadPending() async -> ReviewList? {
        guard user?.isAdmin == true else { return nil }
        return try? await api.get("/content-review/items", query: ["status": "pending"])
    }

    var todo: [Quiz] { (quizzes ?? []).filter(\.isTodo) }
    var newResults: [Quiz] { (quizzes ?? []).filter { $0.mySubmission != nil && $0.resultsReleased && !seenResults.contains($0.id) } }
    var unreadToday: [DailyCard] { daily.todayItems.filter { !$0.read } }
    func quizzes(of content: Int) -> [Quiz] { (quizzes ?? []).filter { $0.contentId == content } }

    func markSeen(_ id: Int) {
        guard let user, seenResults.insert(id).inserted else { return }
        Store.set("seen:\(user.id)", Array(seenResults))
    }

    func markRead(_ id: Int) async -> Bool {
        struct Empty: Encodable {}
        struct Reply: Decodable { let read: Bool }
        do {
            let _: Reply = try await api.post("/daily-articles/\(id)/read", Empty())
            if let i = daily.items.firstIndex(where: { $0.id == id }) { daily.items[i].read = true }
            return true
        } catch { handle(error, quiet: true); return false }
    }

    // MARK: 学习安排

    func loadSteer() async throws { steer = try await api.get("/learning-steer") }

    /// 写操作同一时间只发一个；不管成败，都以服务端为准重新取一次再放开。返回是否成功。
    @discardableResult func steerWrite(_ job: () async throws -> String) async -> Bool {
        guard !steerBusy else { toast = "上一步还没有完成，请稍等"; return false }
        steerBusy = true
        defer { steerBusy = false }
        var said: String?
        do { said = try await job() } catch { handle(error) }
        if user != nil { try? await loadSteer() }
        if let said { toast = said }
        return said != nil
    }
    @discardableResult func pin(_ article: Int) async -> Bool {
        await steerWrite { try await api.write("POST", "/learning-steer/queue", ["article_id": article]); return "已排入。英文的会先翻译，通过后推送" }
    }
    /// 改推这一本书；别的书排好没推的会退回。
    /// 每日推送（push）、AI 出题（quiz）的总开关。
    @discardableResult func turn(_ name: String, _ on: Bool) async -> Bool {
        struct Body: Encodable { let name: String, on: Bool }
        return await steerWrite { try await api.write("PUT", "/learning-steer/switch", Body(name: name, on: on)); return (name == "push" ? "每日推送" : "AI 出题") + (on ? "已打开" : "已关闭") }
    }
    @discardableResult func push(_ b: BookSeries) async -> Bool {
        await steerWrite { try await api.write("PUT", "/learning-steer/book", ["key": b.key]); return "已改推“\(b.theme)”，从还没推的那一节开始排" }
    }
    @discardableResult func dropFromQueue(_ issue: Int) async -> Bool {
        await steerWrite { try await api.write("DELETE", "/learning-steer/queue/\(issue)"); return "已移出，需要时可以重新指定" }
    }

    // MARK: 草稿

    /// 编辑中的课程和题目，按用户存在本机。
    func form<T: Decodable>(_ key: String) -> T? { Store.get("form:\(user?.id ?? 0):\(key)") }
    func keep(_ value: (some Encodable)?, form key: String) { Store.set("form:\(user?.id ?? 0):\(key)", value) }

    private func draftKey(_ id: Int) -> String { "draft:\(user?.id ?? 0):\(id)" }
    func draft(_ id: Int) -> QuizDraft { Store.get(draftKey(id)) ?? QuizDraft() }
    func save(_ draft: QuizDraft?, for id: Int) {
        Store.set(draftKey(id), draft)
        if draft == nil { draftIDs.remove(id) } else { draftIDs.insert(id) }
    }
    private func revisionKey(_ audit: String) -> String { "rev:\(user?.id ?? 0):\(audit)" }
    func revision(_ audit: String) -> RevisionDraft { Store.get(revisionKey(audit)) ?? RevisionDraft() }
    func save(_ r: RevisionDraft, for audit: String) { Store.set(revisionKey(audit), r.count == 0 ? nil : r) }

    // MARK: 导航

    func path(_ t: AppTab) -> Binding<[Route]> {
        Binding(get: { self.paths[t] ?? [] }, set: { self.paths[t] = $0 })
    }
    func open(_ route: Route, in t: AppTab) { tab = t; paths[t] = [route] }
    /// 其他应用用“用其他应用打开”交来的文件。没登录时先留着，登录后再问要不要上传。
    func receive(_ file: URL) {
        guard file.isFileURL else { return }
        guard books.receive(file) else { return }
        if phase == .ready { showIncoming() } else if case .signedOut = phase { toast = "登录后就可以上传这本书" }
    }
    private func showIncoming() {
        guard books.incoming != nil else { return }
        guard user?.isAdmin == true else { books.discard(); toast = "只有管理员可以上传书籍"; return }
        taking = nil
        if tab != .review || paths[.review] != [.books] { open(.books, in: .review) }
    }
    func openHealth() { taking = nil; open(.health, in: .today) }
    func openDaily(_ id: Int) { wanted = id; taking = nil; open(.daily(id), in: .today) }
}
