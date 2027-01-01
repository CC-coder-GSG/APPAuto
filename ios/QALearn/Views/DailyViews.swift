import SwiftUI

struct DailyRow: View {
    let card: DailyCard
    let today: String?
    var body: some View {
        NavigationLink(value: Route.daily(card.id)) {
            HStack(spacing: 12) {
                RowText(title: card.title, note: [When.day(card.day, today: today), card.topic, card.meta].joined(separator: " · "))
                if card.read { Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.good).accessibilityLabel("已读") } else { Chevron() }
            }
        }
        .buttonStyle(.row)
    }
}

struct DailyArchiveView: View {
    @Environment(AppModel.self) private var model
    @State private var list: DailyList?
    @State private var items: [DailyCard] = []
    @State private var topic = 0
    @State private var error: String?
    @State private var loadingMore = false

    var body: some View {
        Page(spacing: 18) {
            if let topics = list?.topics?.filter({ $0.count > 0 }), topics.count > 1 {
                FilterBar(items: [(0, "全部")] + topics.map { ($0.id, "\($0.name) \($0.count)") }, selection: $topic)
            }
            if list?.stale == true { Notice(icon: "wifi.slash", text: "暂时连不上文章服务，显示的是最近一次的内容") }
            if !items.isEmpty {
                RowList(data: items) { DailyRow(card: $0, today: list?.today) }
                if list?.more == true {
                    Button { Task { await more() } } label: { Text(loadingMore ? "正在加载" : "加载更早的").frame(maxWidth: .infinity, minHeight: 34) }.buttonStyle(.glass).disabled(loadingMore)
                }
            } else if let error {
                ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } }.buttonStyle(.glassProminent) }
            } else if list != nil {
                ContentUnavailableView("还没有发布过文章", systemImage: "books.vertical", description: Text("文章复核通过后，工作日早上会发布在这里"))
            } else { ProgressView().frame(maxWidth: .infinity, minHeight: 240) }
        }
        .navigationTitle("往期文章")
        .refreshable { await load() }
        .task(id: topic) { await load() }
    }

    private func fetch(before: Int? = nil) async throws -> DailyList {
        var q: [String: String] = [:]
        if topic != 0 { q["topic"] = String(topic) }
        if let before { q["before"] = String(before) }
        return try await model.api.get("/daily-articles", query: q)
    }
    private func load() async {
        do { let d = try await fetch(); if !Task.isCancelled { list = d; items = d.items; error = nil } } catch { self.error = model.handle(error, quiet: items.isEmpty) }
    }
    private func more() async {
        guard !loadingMore, let last = items.last else { return }
        loadingMore = true
        let at = topic
        do {
            let d = try await fetch(before: last.id)
            if at == topic { list = d; items += d.items.filter { x in !items.contains { $0.id == x.id } } }
        } catch { model.handle(error) }
        loadingMore = false
    }
}

struct DailyArticleView: View {
    let id: Int
    @Environment(AppModel.self) private var model
    var body: some View {
        Loader { try await model.api.get("/daily-articles/\(id)") as DailyArticle } content: { DailyReader(article: $0).onAppear { if model.wanted == id { model.wanted = nil } } }
            .navigationBarTitleDisplayMode(.inline)
    }
}

private struct DailyReader: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var systemSize
    @State var article: DailyArticle
    @AppStorage("readerPair") private var pair = false
    @AppStorage("readerSize") private var size = 0
    @State private var saving = false
    @State private var reminder = Reminder.isOn

    private var textSize: DynamicTypeSize {
        let all = DynamicTypeSize.allCases, i = (all.firstIndex(of: systemSize) ?? 3) + size
        return all[min(max(0, i), all.count - 1)]
    }

    var body: some View {
        ArtPage(topic: article.topicId, id: article.id, kind: article.topic, title: article.title, meta: article.card.meta) {
            LazyVStack(alignment: .leading, spacing: 14) {
                if let reason = article.reason?.nilIfBlank { why(reason) }
                ForEach(Array(article.shownSections.enumerated()), id: \.offset) { _, s in
                    MarkdownView(s.zh, notes: article.termNotes)
                    if pair, article.original != true, !s.isSame {
                        MarkdownView(s.en, soft: true, notes: article.termNotes, english: true).font(.subheadline).padding(.leading, 14)
                            .overlay(alignment: .leading) { Capsule().fill(Color.accentColor.opacity(0.4)).frame(width: 3) }
                            .environment(\.locale, Locale(identifier: "en")).padding(.bottom, 6)
                    }
                }
                TermNotes(notes: article.termNotes).padding(.top, 18)
                credit
                if let b = article.book, b.prev != nil || b.next != nil {
                    SectionTitle(b.theme ?? "这本书").padding(.top, 14)
                    ForEach([("下一节", b.next), ("上一节", b.prev)], id: \.0) { name, x in
                        if let x { NavigationLink(value: Route.daily(x.id)) { RowText(title: x.title, note: name).frame(maxWidth: .infinity, alignment: .leading).padding(14).background(Color.sunken, in: .rect(cornerRadius: 18, style: .continuous)) }.buttonStyle(.plain) }
                    }
                }
                if let next = model.daily.items.first(where: { !$0.read && $0.id != article.id && $0.id != article.book?.next?.id && $0.id != article.book?.prev?.id }) {
                    SectionTitle("接着看").padding(.top, 14)
                    NavigationLink(value: Route.daily(next.id)) { FeatureCard(item: Feature(next, tag: When.day(next.day, today: model.daily.today)), small: true) }.buttonStyle(.plain)
                }
            }
            .dynamicTypeSize(textSize)
        }
        .toolbar {
            if article.original != true {
                ToolbarItem(placement: .bottomBar) {
                    Toggle(isOn: $pair.animation(.smooth)) { Label("对照原文", systemImage: "character.book.closed") }.accessibilityIdentifier("pair")
                }
                ToolbarSpacer(.flexible, placement: .bottomBar)
            }
            ToolbarItemGroup(placement: .bottomBar) {
                Button("缩小文字", systemImage: "textformat.size.smaller") { size = max(-3, size - 1) }.disabled(size <= -3)
                Button("放大文字", systemImage: "textformat.size.larger") { size = min(4, size + 1) }.disabled(size >= 4)
            }
            if !article.isLesson, let url = article.url?.webURL {
                ToolbarSpacer(.flexible, placement: .bottomBar)
                ToolbarItem(placement: .bottomBar) { ShareLink("分享原文链接", item: url) }
            }
        }
        .sensoryFeedback(.success, trigger: article.read) { !$0 && $1 }
    }

    private func why(_ reason: String) -> some View {
        DisclosureGroup {
            Text(reason).font(.subheadline).foregroundStyle(Color.inkSoft).lineSpacing(4).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
        } label: {
            HStack {
                Text(article.isBookText ? "这一节讲什么" : article.isLesson ? "这一课讲什么" : "为什么推荐这篇")
                if !article.isLesson && !article.isBookText { Text("AI 生成").font(.footnote).foregroundStyle(.secondary) }
            }
            .font(.subheadline.weight(.medium)).foregroundStyle(Color.primary)
        }
        .padding(14).background(Color.sunken, in: .rect(cornerRadius: 18, style: .continuous)).padding(.bottom, 4)
    }

    private var credit: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().padding(.vertical, 8)
            if !article.isLesson {
                if let t = article.sourceTitle?.nilIfBlank {
                    if let u = article.url?.webURL { Link(destination: u) { Text("原文：\(t)").multilineTextAlignment(.leading) } } else { Text("原文：\(t)") }
                }
                Text([article.author?.nilIfBlank.map { "作者 \($0)" }, "来自 \(article.source)"].compactMap(\.self).joined(separator: "，"))
            }
            Text(article.statement)
            if !article.isLesson, let l = article.license?.nilIfBlank {
                if let u = article.licenseUrl?.webURL { Link("许可：\(l)", destination: u) } else { Text("许可：\(l)") }
            }
            if article.read { Label("已读完", systemImage: "checkmark.circle.fill").foregroundStyle(Color.good).font(.subheadline.weight(.semibold)).padding(.top, 8) }
            if article.read, !reminder {
                Button { Task { reminder = await Reminder.turnOn(); model.toast = reminder ? "有新文章时会提醒你" : "请在系统“设置”里允许通知" } } label: {
                    Label("有新文章时提醒我", systemImage: "bell").font(.subheadline.weight(.medium)).padding(.horizontal, 6).frame(minHeight: 30)
                }
                .buttonStyle(.glass).padding(.top, 6)
            }
        }
        .font(.footnote).foregroundStyle(Color.inkSoft)
        .onScrollVisibilityChange(threshold: 0.3) { if $0 { finish() } }
    }

    /// 读到文末才算已读；保存失败时下次读到末尾会再试。
    private func finish() {
        guard !article.read, !saving else { return }
        saving = true
        Task {
            if await model.markRead(article.id) { withAnimation { article.read = true } }
            saving = false
        }
    }
}

struct TermNotes: View {
    let notes: [TermNote]
    var body: some View {
        if !notes.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("术语注释") { Text("编辑加注，非原文").foregroundStyle(Color.inkSoft) }
                VStack(spacing: 0) {
                    ForEach(Array(notes.enumerated()), id: \.offset) { i, t in
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(Text(t.zh).font(.body.weight(.semibold)))  \(Text(t.en).font(.footnote).foregroundStyle(Color.inkSoft))")
                            if let n = t.note.nilIfBlank { Text(n).font(.subheadline).foregroundStyle(Color.inkSoft) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                        if i < notes.count - 1 { Divider().padding(.leading, 16) }
                    }
                }
                .card()
            }
        }
    }
}
