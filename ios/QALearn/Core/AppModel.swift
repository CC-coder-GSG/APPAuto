import SwiftUI

enum AppTab: Hashable { case today, learn, exam, review, search }

enum Route: Hashable {
    case daily(Int), archive, content(Int), result(Int), stats(Int), review(Int)

    /// 这些页面底部有自己的操作条，不显示导航栏。
    var hidesTabBar: Bool {
        switch self { case .daily, .review: true; default: false }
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
    private(set) var seenResults: Set<Int> = []
    private(set) var draftIDs: Set<Int> = []

    var tab = AppTab.today
    var paths: [AppTab: [Route]] = [:]
    var taking: Quiz?
    var toast: String?

    private(set) var server: URL
    private var token: String?
    var api: API { API(base: server, token: token) }

    init() {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "reset") { Keychain.token = nil; UserDefaults.standard.removeObject(forKey: "readerPair") }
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
    }

    /// 只清本机登录。服务端的退出接口会把网页会话一起注销，因此不调用。
    func signOut(_ message: String? = nil) {
        token = nil
        Keychain.token = nil
        user = nil; quizzes = nil; contents = []; daily = .empty; pendingReviews = 0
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

    func refresh() async {
        guard user != nil else { return }
        do {
            async let q: [Quiz] = api.get("/learning/quizzes")
            async let c: [LearnContent] = api.get("/learning/contents")
            async let d = loadDaily()
            async let r = loadPending()
            let (nq, nc) = try await (q, c)
            quizzes = nq
            contents = nc.filter(\.published)
            draftIDs = Set(nq.filter { $0.isTodo && UserDefaults.standard.data(forKey: draftKey($0.id)) != nil }.map(\.id))
            if let d = await d { daily = d }
            if let r = await r { pendingReviews = r }
        } catch {
            handle(error)
            if quizzes == nil, phase == .ready { quizzes = [] }
        }
    }
    // 每日文章和复核出问题时不影响其他内容
    private func loadDaily() async -> DailyList? { try? await api.get("/daily-articles") }
    private func loadPending() async -> Int? {
        guard user?.isAdmin == true else { return 0 }
        let r: ReviewList? = try? await api.get("/content-review/items", query: ["status": "pending"])
        return r?.pendingCount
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

    // MARK: 草稿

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
    func openDaily(_ id: Int) { taking = nil; open(.daily(id), in: .today) }
}
