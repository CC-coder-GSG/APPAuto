import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        Group {
            switch model.phase {
            case .launching: ZStack { Backdrop(); ProgressView().controlSize(.large) }.task { await model.start() }
            case .signedOut(let message): LoginView(message: message)
            case .offline(let message):
                ZStack {
                    Backdrop()
                    ContentUnavailableView {
                        Label("连接不上服务器", systemImage: "wifi.exclamationmark")
                    } description: { Text(message) } actions: {
                        Button("重试") { Task { await model.start() } }.buttonStyle(.glassProminent)
                        Button("退出登录") { model.signOut() }.buttonStyle(.glass)
                    }
                }
            case .ready: MainTabs()
            }
        }
        .animation(.smooth, value: model.phase)
        .onOpenURL { model.receive($0) }
        .overlay(alignment: .top) { ToastView(text: $model.toast) }
        #if DEBUG
        .preferredColorScheme(UserDefaults.standard.bool(forKey: "dark") ? .dark : nil) // 界面测试用
        #endif
    }
}

struct MainTabs: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scene
    @Namespace private var zoom

    var body: some View {
        @Bindable var model = model
        TabView(selection: $model.tab) {
            Tab("今日", systemImage: "sun.max", value: AppTab.today) { stack(.today) { HomeView() } }
                .badge(model.unreadToday.count)
            Tab("学习", systemImage: "book", value: AppTab.learn) { stack(.learn) { LearnView() } }
            Tab("考试", systemImage: "checklist", value: AppTab.exam) { stack(.exam) { ExamView() } }
                .badge(model.todo.count)
            if model.user?.isAdmin == true {
                Tab("管理", systemImage: "text.badge.checkmark", value: AppTab.review) { stack(.review) { ReviewListView() } }
                    .badge(model.pendingReviews)
            }
            Tab(value: AppTab.search, role: .search) { stack(.search) { SearchView() } }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .task { await model.refresh() }
        .task(id: scene) { // 前台每 30 秒取一次，新文章和待复核的译文不用手动刷新；切到后台时停止
            while scene == .active {
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
                await model.sync()
            }
        }
        .fullScreenCover(item: $model.taking) { QuizView(quiz: $0) }
    }

    private func stack(_ tab: AppTab, @ViewBuilder _ root: () -> some View) -> some View {
        NavigationStack(path: model.path(tab)) {
            root().navigationDestination(for: Route.self) { route in
                switch route {
                case .daily(let id): expanding(route) { DailyArticleView(id: id) }
                case .archive: DailyArchiveView()
                case .content(let id): expanding(route) { ContentDetailView(id: id) }
                case .health: HealthView()
                case .result(let id): ResultView(id: id)
                case .stats(let id): QuizAdminView(id: id)
                case .sheet(let quiz, let id): GradeView(quiz: quiz, id: id)
                case .steer: SteerView()
                case .steerDay(let day): SteerDayView(day: day)
                case .steerWeek: SteerWeekView()
                case .steerSimilar: SteerSimilarView()
                case .steerTopic(let id): SteerTopicView(id: id)
                case .steerBook(let key): SteerTopicView(id: 7, book: key)
                case .steerRead(let id): SteerReadView(id: id)
                case .steerPushed: SteerPushedView()
                case .quizSets: QuizSetsView()
                case .quizSet(let id): QuizSetView(id: id)
                case .books: BooksView()
                case .book(let id): BookView(id: id)
                case .bookPart(let key, let start): BookPartView(key: key, start: start)
                case .plan: PlanView()
                case .oldTopics: OldTopicsView()
                case .oldTopic(let id): OldTopicView(id: id)
                case .oldGrade(let id): OldGradeView(id: id)
                case .oldRank(let id): OldRankView(id: id)
                case .review(let id): ReviewDetailView(id: id)
                }
            }
        }
        .environment(\.zoomSpace, tab == .today ? zoom : nil)
        .toolbarVisibility(model.paths[tab]?.last?.hidesTabBar == true ? .hidden : .visible, for: .tabBar) // 写在各页面里要等返回动画结束才恢复
    }

    /// 从首页推荐卡片进来时，由卡片展开成整页；其他入口用系统默认过渡。
    @ViewBuilder private func expanding(_ route: Route, @ViewBuilder _ page: () -> some View) -> some View {
        if model.tab == .today, model.paths[.today]?.count == 1, Feature.pick(model.daily, model.contents).contains(where: { $0.route == route }) {
            page().navigationTransition(.zoom(sourceID: route, in: zoom))
        } else { page() }
    }
}

struct LoginView: View {
    @Environment(AppModel.self) private var model
    let message: String?
    @State private var username = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var editingServer = false
    @FocusState private var focus: Int?

    var body: some View {
        ZStack {
            ArtView(topic: 1, id: 36).overlay(Color(red: 0.2, green: 0.05, blue: 0.02).opacity(0.28)).ignoresSafeArea()
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Image(.brand).resizable().scaledToFit().frame(width: 76).foregroundStyle(.white).accessibilityHidden(true)
                    Text("QA 学习").font(.largeTitle.bold()).foregroundStyle(.white).padding(.top, 22)
                    Text("使用测试管理平台的账号登录").foregroundStyle(.white.opacity(0.85)).padding(.top, 4)
                    VStack(spacing: 14) {
                        field("用户名", text: $username).textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus, equals: 0).submitLabel(.next).onSubmit { focus = 1 }
                        SecureField("", text: $password, prompt: Text("密码").foregroundStyle(.white.opacity(0.7))).modifier(GlassField())
                            .accessibilityLabel("密码").textContentType(.password).focused($focus, equals: 1).submitLabel(.go).onSubmit(submit)
                        if let text = error ?? message {
                            Label(text, systemImage: "exclamationmark.circle.fill").font(.subheadline).foregroundStyle(.white)
                                .frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("loginError")
                        }
                        Button(action: submit) {
                            Group { if busy { ProgressView().tint(.accentColor) } else { Text("登录") } }
                                .font(.headline).foregroundStyle(Color(red: 0.62, green: 0.2, blue: 0.01)).frame(maxWidth: .infinity, minHeight: 34)
                        }
                        .buttonStyle(.glassProminent).tint(.white).controlSize(.large)
                        .disabled(busy || username.trimmed.isEmpty || password.isEmpty)
                    }
                    .padding(.top, 34)
                    Button { editingServer = true } label: { Label(model.server.host() ?? "", systemImage: "server.rack").font(.footnote) }
                        .buttonStyle(.glass).foregroundStyle(.white).padding(.top, 26).frame(maxWidth: .infinity)
                        .accessibilityLabel("服务器地址 \(model.server.absoluteString)")
                }
                .padding(.horizontal, 28).padding(.top, 90).frame(maxWidth: 480).frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .environment(\.colorScheme, .dark)
        .sheet(isPresented: $editingServer) { ServerSheet() }
    }

    private func field(_ label: String, text: Binding<String>) -> some View {
        TextField("", text: text, prompt: Text(label).foregroundStyle(.white.opacity(0.7))).accessibilityLabel(label).modifier(GlassField())
    }

    private func submit() {
        guard !busy, !username.trimmed.isEmpty, !password.isEmpty else { return }
        focus = nil; busy = true; error = nil
        Task {
            do { try await model.signIn(username, password) } catch { self.error = error.localizedDescription }
            busy = false
        }
    }
}

private struct GlassField: ViewModifier {
    func body(content: Content) -> some View {
        content.foregroundStyle(.white).tint(.white).padding(.horizontal, 20).frame(minHeight: 54).glassEffect(.regular.interactive(), in: .capsule)
    }
}

struct ServerSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var bad = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("qa.geonest.site", text: $text).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                } header: { Head("地址", "默认地址在公司内外都能用。填内网地址时要带端口，例如 192.168.2.229:8000。更换后需要重新登录。") } footer: { if bad { Text("地址不正确").foregroundStyle(Color.bad) } }
                Button("恢复默认地址") { text = AppModel.defaultServer.absoluteString }
            }
            .paper()
            .navigationTitle("服务器地址").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存", systemImage: "checkmark") { if let u = API.normalize(text) { model.setServer(u); dismiss() } else { bad = true } }
                }
            }
        }
        .onAppear { text = model.server.absoluteString }
        .presentationDetents([.medium])
    }
}
