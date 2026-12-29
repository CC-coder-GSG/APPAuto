import SwiftUI

struct HomeView: View {
    @Environment(AppModel.self) private var model
    @Namespace private var zoom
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
    }

    @ViewBuilder private var daily: some View {
        let d = model.daily
        if d.configured, !(d.items.isEmpty && d.state != "waiting" && d.state != "rest_day") {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(d.todayItems) { x in
                    NavigationLink(value: Route.daily(x.id)) { DailyHero(card: x) }.buttonStyle(.plain).matchedTransitionSource(id: x.id, in: zoom)
                }
                if d.todayItems.isEmpty {
                    Notice(icon: d.state == "rest_day" ? "cup.and.saucer" : "clock", text: d.state == "waiting" ? "今日文章 \(d.publishAt ?? "") 发布" : d.state == "rest_day" ? "今天休息，可以看看往期文章" : "今天没有新文章")
                }
                if !d.items.isEmpty {
                    NavigationLink(value: Route.archive) { Label("往期文章", systemImage: "books.vertical").font(.subheadline.weight(.medium)).padding(.horizontal, 6).frame(minHeight: 30) }
                        .buttonStyle(.glass)
                }
            }
        }
    }

    @ViewBuilder private var todo: some View {
        let results = model.newResults
        if !model.todo.isEmpty || model.pendingReviews > 0 || !results.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("待办")
                if !model.todo.isEmpty { RowList(data: model.todo) { q in QuizRow(quiz: q, icon: true) } }
                if model.pendingReviews > 0 {
                    Button { model.tab = .review } label: {
                        HStack(spacing: 14) { Lead(icon: "text.badge.checkmark"); RowText(title: "\(model.pendingReviews) 篇译文等你复核", note: "通过后才能发布给团队"); Chevron() }.padding(16).contentShape(.rect)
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
                ContentUnavailableView("还没有学习内容", systemImage: "book", description: Text("有人在网页端发布课程或资料后，会显示在这里")).card()
            } else { RowList(data: Array(model.contents.prefix(5))) { ContentRow(content: $0) } }
        }
    }
}

struct DailyHero: View {
    let card: DailyCard
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(card.topic).font(.footnote.weight(.semibold)).padding(.horizontal, 12).padding(.vertical, 6).glassEffect(.regular, in: .capsule)
                Spacer()
                if card.read { Label("已读", systemImage: "checkmark").font(.footnote.weight(.semibold)) }
            }
            Text(card.title).font(.title.bold()).lineSpacing(3).multilineTextAlignment(.leading).padding(.top, 44)
            Text(card.meta).font(.subheadline).opacity(0.85).padding(.top, 8)
            HStack {
                Text(card.read ? "再读一遍" : "开始阅读").font(.headline)
                Image(systemName: "arrow.right").font(.subheadline.bold())
            }
            .padding(.horizontal, 20).frame(minHeight: 46).glassEffect(.regular.interactive(), in: .capsule).padding(.top, 22)
        }
        .foregroundStyle(.white).padding(22).frame(maxWidth: .infinity, alignment: .leading)
        .background(BrandMesh()).clipShape(.rect(cornerRadius: 32, style: .continuous)).contentShape(.rect(cornerRadius: 32))
        .environment(\.colorScheme, .dark).accessibilityElement(children: .combine)
    }
}

struct MeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var editingServer = false
    @State private var confirming = false
    @State private var reminder = Reminder.isOn
    @State private var denied = false

    var body: some View {
        let done = (model.quizzes ?? []).filter { $0.mySubmission != nil }
        let rates = done.filter { $0.resultsReleased && $0.totalPoints > 0 }.compactMap { q in q.mySubmission?.totalScore.map { $0 / q.totalPoints } }
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 16) {
                        Text(String(model.user?.name.prefix(1) ?? "")).font(.title2.bold()).foregroundStyle(.white).frame(width: 58, height: 58).background(BrandMesh()).clipShape(.circle).accessibilityHidden(true)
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
                    Toggle("每日文章提醒", isOn: $reminder)
                } footer: { Text(denied ? "通知权限已关闭，请在系统“设置”里允许后再打开。" : "有新文章时在本机提醒，每天最多一次。时间由系统安排，可能晚于发布时间。") }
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
            .navigationTitle("我的").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成", systemImage: "checkmark") { dismiss() } } }
            .sheet(isPresented: $editingServer) { ServerSheet() }
        }
        .onChange(of: reminder) { _, on in
            guard on != Reminder.isOn else { return }
            if !on { Reminder.turnOff(); return }
            Task { if !(await Reminder.turnOn()) { denied = true; reminder = false } }
        }
    }
}
