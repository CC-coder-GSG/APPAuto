import QuickLook
import SwiftUI

struct ContentRow: View {
    @Environment(AppModel.self) private var model
    let content: LearnContent
    var body: some View {
        let note = [content.creatorName, When.text(content.createdAt), content.files.isEmpty ? "" : "\(content.files.count) 个附件", model.quizzes(of: content.id).isEmpty ? "" : "有随课答题"].filter { !$0.isEmpty }.joined(separator: " · ")
        NavigationLink(value: Route.content(content.id)) {
            HStack(spacing: 14) { Lead(icon: content.isCourse ? "book.closed" : "doc.text", tint: .inkSoft); RowText(title: content.title, note: note, detail: content.description); Chevron() }.rowArea()
        }
        .buttonStyle(.plain)
    }
}

struct LearnView: View {
    @Environment(AppModel.self) private var model
    @State private var kind = "all"
    var body: some View {
        let shown = model.contents.filter { kind == "all" || $0.kind == kind }
        Page(spacing: 18) {
            if model.daily.configured {
                NavigationLink(value: Route.archive) {
                    HStack(spacing: 14) { Lead(icon: "newspaper"); RowText(title: "每日文章", note: model.unreadToday.isEmpty ? "按主题查看往期" : "今天有新文章"); Chevron() }.padding(16).contentShape(.rect)
                }
                .buttonStyle(.plain).card()
            }
            Picker("类型", selection: $kind) { Text("全部").tag("all"); Text("课程").tag("course"); Text("资料").tag("material") }.pickerStyle(.segmented)
            if shown.isEmpty { ContentUnavailableView("这里还没有内容", systemImage: "book") } else { RowList(data: shown) { ContentRow(content: $0) } }
        }
        .navigationTitle("学习").refreshable { await model.refresh() }
    }
}

struct SearchView: View {
    @Environment(AppModel.self) private var model
    @State private var text = ""
    var body: some View {
        let q = text.trimmed.lowercased()
        let contents = model.contents.filter { "\($0.title) \($0.description ?? "") \($0.creatorName)".lowercased().contains(q) }
        let daily = model.daily.items.filter { "\($0.title) \($0.topic) \($0.source)".lowercased().contains(q) }
        let quizzes = (model.quizzes ?? []).filter { $0.title.lowercased().contains(q) }
        Page {
            if q.isEmpty { ContentUnavailableView("搜索", systemImage: "magnifyingglass", description: Text("课程、资料、近期文章和考试")).padding(.top, 80) }
            else if contents.isEmpty && daily.isEmpty && quizzes.isEmpty { ContentUnavailableView.search(text: text).padding(.top, 80) }
            else {
                if !daily.isEmpty { VStack(alignment: .leading, spacing: 12) { SectionTitle("文章"); RowList(data: daily) { DailyRow(card: $0, today: model.daily.today) } } }
                if !contents.isEmpty { VStack(alignment: .leading, spacing: 12) { SectionTitle("课程与资料"); RowList(data: contents) { ContentRow(content: $0) } } }
                if !quizzes.isEmpty { VStack(alignment: .leading, spacing: 12) { SectionTitle("考试"); RowList(data: quizzes) { QuizRow(quiz: $0) } } }
            }
        }
        .navigationTitle("搜索").searchable(text: $text, prompt: "搜索标题、简介或作者")
    }
}

struct ContentDetailView: View {
    @Environment(AppModel.self) private var model
    let id: Int
    @State private var busy: Int?
    @State private var preview: URL?
    @State private var note: MarkdownFile?
    struct MarkdownFile: Identifiable { let id: Int; let name: String; let text: String; let url: URL }

    var body: some View {
        if let c = model.contents.first(where: { $0.id == id }) {
            Page {
                VStack(alignment: .leading, spacing: 10) {
                    Tag(c.isCourse ? "课程" : "资料", .accentColor)
                    Text(c.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                    Text([c.creatorName, When.text(c.createdAt)].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.inkSoft)
                    if let d = c.description?.nilIfBlank { Text(d).foregroundStyle(Color.inkSoft).lineSpacing(5).padding(.top, 4) }
                }
                if let b = c.body?.nilIfBlank { MarkdownView(b).card(padding: 20) }
                if !c.files.isEmpty || c.resourceUrl?.webURL != nil {
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle("附件与链接")
                        if !c.files.isEmpty { RowList(data: c.files) { file($0) } }
                        if let u = c.resourceUrl?.webURL {
                            Link(destination: u) { HStack(spacing: 14) { Lead(icon: "link", tint: .inkSoft); RowText(title: "外部资源", note: u.absoluteString); Chevron() }.padding(16).contentShape(.rect) }.buttonStyle(.plain).card()
                        }
                    }
                }
                let quizzes = model.quizzes(of: id)
                if !quizzes.isEmpty { VStack(alignment: .leading, spacing: 12) { SectionTitle("随课答题"); RowList(data: quizzes) { QuizRow(quiz: $0) } } }
            }
            .navigationBarTitleDisplayMode(.inline)
            .quickLookPreview($preview)
            .sheet(item: $note) { n in
                NavigationStack {
                    Page { MarkdownView(n.text).padding(.top, 8) }.navigationTitle(n.name).navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { note = nil } }
                            ToolbarItem(placement: .topBarTrailing) { ShareLink("分享", item: n.url) }
                        }
                }
            }
        } else {
            ZStack { Backdrop(); ContentUnavailableView("内容不存在", systemImage: "questionmark.folder", description: Text("可能已被删除或取消发布")) }
        }
    }

    private func file(_ f: Attachment) -> some View {
        Button { Task { await open(f) } } label: {
            HStack(spacing: 14) {
                Lead(icon: "paperclip", tint: .inkSoft)
                RowText(title: f.originalName, note: Int64(f.fileSize).formatted(.byteCount(style: .file)))
                if busy == f.id { ProgressView() } else { Chevron() }
            }
            .rowArea()
        }
        .buttonStyle(.plain).disabled(busy != nil)
    }

    /// PPT 由服务端转成 PDF 预览；其他文件交给系统预览，打不开时可从预览页分享到别的 App。
    private func open(_ f: Attachment) async {
        busy = f.id
        defer { busy = nil }
        do {
            let pdf = f.previewKind == "pdf"
            let name = pdf && !f.originalName.lowercased().hasSuffix(".pdf") ? f.originalName + ".pdf" : f.originalName
            let url = try await model.api.download("/learning/content-files/\(f.id)/\(pdf ? "preview" : "download")", as: name)
            if f.previewKind == "markdown", let t = try? String(contentsOf: url, encoding: .utf8) { note = MarkdownFile(id: f.id, name: f.originalName, text: t, url: url) } else { preview = url }
        } catch { model.handle(error) }
    }
}
