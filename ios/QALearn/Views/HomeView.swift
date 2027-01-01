import SwiftUI

struct HomeView: View {
    @Environment(AppModel.self) private var model
    @State private var showMe = false

    var body: some View {
        Page {
            daily
            if model.quizzes == nil { ProgressView().frame(maxWidth: .infinity, minHeight: 160) } else { todo; updates }
        }
        .navigationTitle("今日")
        .navigationSubtitle(Date.now.formatted(.dateTime.month().day().weekday(.wide).locale(Locale(identifier: "zh_CN"))))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Button("我的", systemImage: "person.crop.circle") { showMe = true } }
        }
        .refreshable { await model.refresh() }
        .sheet(isPresented: $showMe) { MeView() }
        .onChange(of: model.wanted) { _, id in if id != nil { showMe = false } } // 点通知时收起，免得挡住文章
    }

    @ViewBuilder private var daily: some View {
        let d = model.daily, cards = Feature.pick(d, model.contents), shelves = d.shelves, full = shelves.filter { !$0.items.isEmpty }
        if !shelves.isEmpty { TodayBar(daily: d, shelves: shelves) } else if let quiet = d.quiet { Text(quiet).font(.subheadline).foregroundStyle(Color.inkSoft).padding(.horizontal, 4) }
        if full.isEmpty { VStack(spacing: 14) { ForEach(cards) { feature($0, small: false) } } } else {
            ForEach(full) { s in
                VStack(alignment: .leading, spacing: 14) {
                    SectionTitle(s.name) { Text("\(s.items.count) 篇" + (s.coming > 0 ? "，还有 \(s.coming) 篇稍后发布" : "")).foregroundStyle(Color.inkSoft) }
                    ForEach(s.items) { x in feature(Feature(x, tag: "今日文章"), small: cards.first?.route != .daily(x.id) || x.read) }
                }
            }
        }
        let more = d.items.filter { x in x.day != d.today && !cards.contains { $0.route == .daily(x.id) } }
        if d.configured, !d.items.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("更多文章") { NavigationLink("往期文章", value: Route.archive) }
                if !more.isEmpty { RowList(data: Array(more.prefix(3))) { DailyRow(card: $0, today: d.today) } }
            }
        }
    }
    private func feature(_ x: Feature, small: Bool) -> some View {
        NavigationLink(value: x.route) { FeatureCard(item: x, small: small) }.buttonStyle(PressStyle()).zoomSource(x.route).shadow(color: .black.opacity(0.16), radius: 18, y: 8)
    }

    @ViewBuilder private var todo: some View {
        let results = model.newResults
        if !model.todo.isEmpty || model.pendingReviews > 0 || !results.isEmpty || !model.alerts.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("待办")
                if let first = model.alerts.first {
                    NavigationLink(value: Route.health) {
                        HStack(spacing: 14) { Lead(icon: "flag", tint: model.alerts.contains(where: \.isError) ? .bad : .accentColor); RowText(title: first.title, note: model.alerts.count > 1 ? "还有 \(model.alerts.count - 1) 项运行异常" : "运行异常"); Chevron() }.padding(16).contentShape(.rect)
                    }
                    .buttonStyle(.plain).card()
                }
                if !model.todo.isEmpty { RowList(data: model.todo) { q in QuizRow(quiz: q, icon: true) } }
                if model.pendingReviews > 0 {
                    Button { model.tab = .review } label: {
                        HStack(spacing: 14) { Lead(icon: "text.badge.checkmark"); RowText(title: "\(model.pendingReviews) 篇译文等你复核"); Chevron() }.padding(16).contentShape(.rect)
                    }
                    .buttonStyle(.plain).card()
                }
                if !results.isEmpty { RowList(data: results) { q in QuizRow(quiz: q, icon: true) } }
            }
        }
    }

    private var updates: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("最近更新") { if model.contents.count > 5 { Button("全部") { model.tab = .learn } } }
            if model.contents.isEmpty {
                ContentUnavailableView("还没有学习内容", systemImage: "book", description: Text("有人发布课程或资料后，会显示在这里")).card()
            } else { RowList(data: Array(model.contents.filter(\.published).prefix(5))) { ContentRow(content: $0) } }
        }
    }
}

/// 今天的总览：一共几篇、哪些板块各几篇。
struct TodayBar: View {
    let daily: DailyList
    let shelves: [DailyList.Shelf]
    var body: some View {
        let items = daily.todayItems, coming = shelves.reduce(0) { $0 + $1.coming }, left = items.count { !$0.read }
        let said = [items.isEmpty ? nil : "约 \(items.reduce(0) { $0 + max(1, $1.minutes ?? 1) }) 分钟", items.isEmpty ? nil : left == 0 ? "已全部读完" : left < items.count ? "还有 \(left) 篇没读" : nil,
                    coming == 0 ? nil : daily.state == "waiting" ? "\(daily.publishAt ?? "") 发布" : "还有 \(coming) 篇会陆续发布"].compactMap(\.self).joined(separator: "，")
        VStack(alignment: .leading, spacing: 4) {
            Text("今天 \(items.count + coming) 篇").font(.title.bold()).accessibilityAddTraits(.isHeader)
            if !said.isEmpty { Text(said).font(.subheadline).foregroundStyle(Color.inkSoft) }
            FlowTags(spacing: 8) {
                ForEach(shelves) { s in
                    let soon = s.items.isEmpty
                    HStack(spacing: 7) { Text(s.name); Text("\(soon ? s.coming : s.items.count)").fontWeight(.bold).monospacedDigit() }
                        .font(.subheadline).foregroundStyle(soon ? Color.inkSoft : Color.accentColor).padding(.horizontal, 13).padding(.vertical, 8)
                        .background(soon ? Color.sunken : Color.accentColor.opacity(0.13), in: .capsule).accessibilityElement(children: .combine)
                }
            }
            .padding(.top, 8)
        }
        .padding(.horizontal, 4)
    }
}

/// 按下时整张卡片轻微缩小。
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.scaleEffect(configuration.isPressed ? 0.97 : 1).animation(.smooth(duration: 0.2), value: configuration.isPressed)
    }
}

private struct ZoomSource: ViewModifier {
    let id: Route
    @Environment(\.zoomSpace) private var space
    func body(content: Content) -> some View { if let space { content.matchedTransitionSource(id: id, in: space) { $0.clipShape(.rect(cornerRadius: 30, style: .continuous)) } } else { content } }
}
private extension View { func zoomSource(_ id: Route) -> some View { modifier(ZoomSource(id: id)) } }

/// 采集、翻译等环节的异常，只对管理员显示。
struct HealthView: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        Page {
            if model.alerts.isEmpty { ContentUnavailableView("一切正常", systemImage: "checkmark.circle", description: Text("采集、评估、翻译和备份都在运行")) } else {
                VStack(spacing: 0) {
                    ForEach(Array(model.alerts.enumerated()), id: \.offset) { i, x in
                        HStack(alignment: .top, spacing: 14) {
                            Lead(icon: "flag", tint: x.isError ? .bad : .accentColor)
                            RowText(title: x.title, note: x.since.map { "从 \(When.text($0)) 开始" } ?? "")
                            if !x.isError, let d = x.detail?.nilIfBlank { Tip(d).padding(.top, 3) }
                        }
                        .padding(16)
                        if x.isError, let d = x.detail?.nilIfBlank { // 错误的原因和处理办法直接显示
                            Text(d).font(.subheadline).foregroundStyle(Color.inkSoft).frame(maxWidth: .infinity, alignment: .leading).padding([.horizontal, .bottom], 16)
                        }
                        if i < model.alerts.count - 1 { Divider().padding(.leading, 16) }
                    }
                }
                .card()
            }
        }
        .navigationTitle("运行异常").refreshable { await model.loadHealth() }
    }
}

struct MeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var editingServer = false
    @State private var confirming = false
    @State private var reminder = Reminder.isOn
    @State private var denied = false
    @State private var testing = false
    @State private var tested: String?

    private var note: String {
        let admin = model.user?.isAdmin == true
        if model.pushReady { return "文章发布后几分钟内提醒，每天最多一次。" + (admin ? "有需要处理的告警时也会提醒，时间由系统安排。" : "") }
        return "有新文章时在本机提醒，每天最多一次。" + (admin ? "有需要处理的告警时也会提醒。" : "") + "时间由系统安排，可能晚于发布时间。"
    }
    private func test() async {
        guard let token = Push.token else { return }
        testing = true
        defer { testing = false }
        do { try await model.api.write("POST", "/push-devices/test", ["token": token]); tested = "测试提醒已发送，几秒内会收到。" } catch { tested = model.handle(error, quiet: true) }
    }

    var body: some View {
        let done = (model.quizzes ?? []).filter { $0.mySubmission != nil }
        let rates = done.filter { $0.resultsReleased && $0.totalPoints > 0 }.compactMap { q in q.mySubmission?.totalScore.map { $0 / q.totalPoints } }
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 16) {
                        Text(String(model.user?.name.prefix(1) ?? "")).font(.title2.bold()).foregroundStyle(.white).frame(width: 58, height: 58).background(Color.accentColor).clipShape(.circle).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(model.user?.name ?? "").font(.title3.bold())
                            Text([model.user?.username == model.user?.name ? nil : model.user?.username, model.user?.isAdmin == true ? "管理员" : "组员"].compactMap(\.self).joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
                Section {
                    LabeledContent("参加过的考试", value: "\(done.count) 场")
                    LabeledContent("平均得分率", value: rates.isEmpty ? "暂无成绩" : "\(Int((rates.reduce(0, +) / Double(rates.count) * 100).rounded()))%")
                }
                Section {
                    TipToggle("每日文章提醒", note, isOn: $reminder)
                    if reminder, model.pushReady { Button(testing ? "正在发送" : "发一条测试提醒") { Task { await test() } }.disabled(testing) }
                } footer: { if let t = denied ? "通知权限已关闭，请在系统“设置”里允许后再打开。" : tested { Text(t) } }
                Section {
                    Button { editingServer = true } label: { LabeledContent("服务器地址", value: model.server.host() ?? "").foregroundStyle(Color.primary) }
                    LabeledContent("版本", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                }
                Section {
                    Button("退出登录", role: .destructive) { confirming = true }
                        .confirmationDialog("退出登录？", isPresented: $confirming, titleVisibility: .visible) {
                            Button("退出", role: .destructive) { dismiss(); model.signOut() }
                        } message: { Text("没有交卷的答案会保留在这台手机上。") }
                }
            }
            .paper()
            .navigationTitle("我的").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成", systemImage: "checkmark") { dismiss() } } }
            .sheet(isPresented: $editingServer) { ServerSheet() }
        }
        .onChange(of: reminder) { _, on in
            guard on != Reminder.isOn else { return }
            if !on { Reminder.turnOff(model); return }
            Task { if !(await Reminder.turnOn()) { denied = true; reminder = false } }
        }
    }
}
