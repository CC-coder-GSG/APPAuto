import SwiftUI

struct ContentRow: View {
    @Environment(AppModel.self) private var model
    let content: LearnContent
    var body: some View {
        let note = [content.published ? content.creatorName : "草稿，只有你能看到", When.text(content.createdAt), content.files.isEmpty ? "" : "\(content.files.count) 个附件", model.quizzes(of: content.id).isEmpty ? "" : "有随课答题"].filter { !$0.isEmpty }.joined(separator: " · ")
        NavigationLink(value: Route.content(content.id)) {
            HStack(spacing: 14) { Lead(icon: content.isCourse ? "book.closed" : "doc.text", tint: .inkSoft); RowText(title: content.title, note: note, detail: content.description); Chevron() }
        }
        .buttonStyle(.row)
    }
}

struct LearnView: View {
    @Environment(AppModel.self) private var model
    @State private var kind = "all"
    @State private var mine = false
    @State private var creating: String?
    var body: some View {
        let shown = model.contents.filter { (kind == "all" || $0.kind == kind) && (!mine || $0.creatorId == model.user?.id) }
        Page(spacing: 18) {
            if model.daily.configured {
                NavigationLink(value: Route.archive) {
                    HStack(spacing: 14) { Lead(icon: "newspaper"); RowText(title: "每日文章", note: model.unreadToday.isEmpty ? "按主题查看往期" : "今天有新文章"); Chevron() }.padding(16).contentShape(.rect)
                }
                .buttonStyle(.plain).card()
            }
            Picker("类型", selection: $kind) { Text("全部").tag("all"); Text("课程").tag("course"); Text("资料").tag("material") }.pickerStyle(.segmented)
            if shown.isEmpty { ContentUnavailableView("这里还没有内容", systemImage: "book") } else { RowList(data: shown) { ContentRow(content: $0) } }
            NavigationLink(value: Route.oldTopics) { HStack(spacing: 14) { Lead(icon: "archivebox", tint: .inkSoft); RowText(title: "历史主题与考核", note: "旧版学习中心的资料、考核和成绩"); Chevron() }.padding(16).contentShape(.rect) }.buttonStyle(.plain).card()
        }
        .navigationTitle("学习").refreshable { await model.refresh() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("筛选", systemImage: mine ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease") { Toggle("只看我创建的", isOn: $mine) }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu("新建", systemImage: "plus") { Button("课程", systemImage: "book.closed") { creating = "course" }; Button("资料", systemImage: "doc.text") { creating = "material" } }
            }
        }
        .sheet(item: Binding(get: { creating.map(NewKind.init) }, set: { creating = $0?.id })) { k in ContentForm(content: nil, kind: k.id) { model.open(.content($0), in: .learn) } }
    }
}

private struct NewKind: Identifiable { let id: String }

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
    @Environment(\.dismiss) private var dismiss
    let id: Int
    @State private var editing = false
    @State private var asking = false
    @State private var deleting = false
    @State private var busy = false

    var body: some View {
        if let c = model.contents.first(where: { $0.id == id }) {
            let mine = c.creatorId == model.user?.id, quizzes = model.quizzes(of: id)
            ArtPage(topic: 0, id: c.id, kind: (c.isCourse ? "课程" : "资料") + (c.published ? "" : "，草稿"), title: c.title, meta: [c.creatorName, When.text(c.createdAt)].filter { !$0.isEmpty }.joined(separator: " · ")) {
                VStack(alignment: .leading, spacing: 26) {
                    if let d = c.description?.nilIfBlank { Text(d).foregroundStyle(Color.inkSoft).lineSpacing(5) }
                    if let b = c.body?.nilIfBlank { MarkdownView(b).card(padding: 20) }
                    if mine || !c.files.isEmpty || c.resourceUrl?.webURL != nil {
                        VStack(alignment: .leading, spacing: 12) {
                            SectionTitle("附件与链接")
                            if let u = c.resourceUrl?.webURL {
                                Link(destination: u) { HStack(spacing: 14) { Lead(icon: "link", tint: .inkSoft); RowText(title: "外部资源", note: u.absoluteString); Chevron() }.padding(16).contentShape(.rect) }.buttonStyle(.plain).card()
                            }
                            FileList(files: c.files.map(FileRef.init), upload: mine ? "/learning/contents/\(c.id)/files" : nil) { await model.refresh() }
                        }
                    }
                    if !quizzes.isEmpty { VStack(alignment: .leading, spacing: 12) { SectionTitle("随课答题"); RowList(data: quizzes) { QuizRow(quiz: $0) } } }
                    if mine { owner(c) }
                }
            }
            .sheet(isPresented: $editing) { ContentForm(content: c, kind: c.kind) { _ in } }
            .fullScreenCover(isPresented: $asking) { QuizEditor(target: .quiz(nil, content: c.id)) { model.open(.stats($0), in: .exam) } }
        } else {
            ZStack { Backdrop(); ContentUnavailableView("内容不存在", systemImage: "questionmark.folder", description: Text("可能已被删除或取消发布")) }
        }
    }

    private func owner(_ c: LearnContent) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("管理")
            Rows {
                Button { editing = true } label: { HStack(spacing: 14) { Lead(icon: "pencil", tint: .inkSoft); RowText(title: "编辑内容"); Chevron() } }
                Button { Task { await publish(c) } } label: { HStack(spacing: 14) { Lead(icon: c.published ? "eye.slash" : "paperplane", tint: .inkSoft); RowText(title: c.published ? "取消发布" : "发布给团队", note: c.published ? "变回草稿，只有你能看到" : "现在是草稿，只有你能看到") } }
                Button { asking = true } label: { HStack(spacing: 14) { Lead(icon: "checklist", tint: .inkSoft); RowText(title: "出一份随课答题"); Chevron() } }
                link(c)
                Button { deleting = true } label: { HStack(spacing: 14) { Lead(icon: "trash", tint: .bad); Text("删除").fontWeight(.semibold).foregroundStyle(Color.bad).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect) } }
                    .confirmationDialog("删除这份内容？", isPresented: $deleting, titleVisibility: .visible) { Button("删除", role: .destructive) { Task { await remove(c) } } } message: { Text("附件会一起删除，关联的答题会变成独立答题。删除后无法恢复。") }
            }
            .buttonStyle(.row).disabled(busy)
        }
    }

    private func link(_ c: LearnContent) -> some View {
        let mine = (model.quizzes ?? []).filter(\.isCreator)
        return Menu {
            if mine.isEmpty { Text("你还没有出过题") }
            ForEach(mine) { q in
                Button { Task { await link(q, to: q.contentId == c.id ? nil : c.id) } } label: {
                    if q.contentId == c.id { Label(q.title, systemImage: "checkmark"); Text("已关联，点按解除") }
                    else { Text(q.title); Text(q.contentId.map { id in "现在关联“\(model.contents.first { $0.id == id }?.title ?? "其他内容")”" } ?? "独立答题") }
                }
            }
        } label: { HStack(spacing: 14) { Lead(icon: "link", tint: .inkSoft); RowText(title: "关联已有的答题"); Chevron() }.rowArea() }.buttonStyle(.plain)
    }

    private func act(_ said: String, _ job: () async throws -> Void) async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        do { try await job(); await model.refresh(); model.toast = said; return true } catch { model.handle(error); return false }
    }
    private func publish(_ c: LearnContent) async {
        _ = await act(c.published ? "已取消发布" : "已发布，团队可以看到") { try await model.api.write("PUT", "/learning/contents/\(c.id)", ContentBody(kind: c.kind, title: c.title, description: c.description, body: c.body, resourceUrl: c.resourceUrl, published: !c.published)) }
    }
    private func link(_ q: Quiz, to id: Int?) async {
        _ = await act(id == nil ? "已解除关联" : "已关联") { try await model.api.write("PUT", "/learning/quizzes/\(q.id)/content", ["content_id": OrNull(id)]) }
    }
    private func remove(_ c: LearnContent) async {
        if await act("已删除", { try await model.api.write("DELETE", "/learning/contents/\(c.id)") }) { dismiss() }
    }
}

struct ContentBody: Codable, Equatable {
    var kind: String, title: String
    var description: String?, body: String?, resourceUrl: String?
    var published: Bool
}

/// 新建或编辑课程、资料。填到一半的内容存在本机。
struct ContentForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let content: LearnContent?
    let kind: String
    let saved: (Int) -> Void
    @State private var form = ContentBody(kind: "course", title: "", published: false)
    @State private var loaded = false
    @State private var restored = false
    @State private var busy = false
    @State private var error: String?
    private var key: String { "content:\(content?.id ?? 0)" }
    private var clean: ContentBody { ContentBody(kind: content?.kind ?? kind, title: content?.title ?? "", description: content?.description, body: content?.body, resourceUrl: content?.resourceUrl, published: content?.published ?? false) }

    var body: some View {
        NavigationStack {
            Form {
                if restored { Section { HStack { Text("已恢复上次没保存的内容").foregroundStyle(.secondary); Spacer(); Button("放弃") { form = clean; restored = false } } } }
                Section {
                    Picker("类型", selection: $form.kind) { Text("课程").tag("course"); Text("资料").tag("material") }.pickerStyle(.segmented)
                    TextField("标题", text: $form.title)
                    TextField("简介，会显示在卡片上", text: text(\.description), axis: .vertical).lineLimit(2...5)
                } footer: { if let error { Text(error).foregroundStyle(Color.bad) } }
                Section("正文") { TextField("支持 Markdown，也可以不写正文只放附件", text: text(\.body), axis: .vertical).lineLimit(8...30) }
                Section("外部链接") { TextField("https://", text: text(\.resourceUrl)).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled() }
                Section { Toggle("发布给团队", isOn: $form.published) } footer: { Text("关掉时是草稿，只有你能看到。附件和随课答题在保存后添加。") }
            }
            .paper()
            .navigationTitle(content == nil ? "新建内容" : "编辑内容").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { Task { await save() } }.disabled(busy) }
            }
        }
        .onAppear {
            guard !loaded else { return }
            form = clean
            if let old: ContentBody = model.form(key), old != clean { form = old; restored = true }
            loaded = true
        }
        .onChange(of: form) { if loaded { model.keep(form == clean ? nil : form, form: key) } }
        .interactiveDismissDisabled(busy)
    }
    private func text(_ k: WritableKeyPath<ContentBody, String?>) -> Binding<String> { Binding(get: { form[keyPath: k] ?? "" }, set: { form[keyPath: k] = $0.isEmpty ? nil : $0 }) }

    private func save() async {
        struct Body: Encodable { let kind: String, title: String, description: OrNull<String>, body: OrNull<String>, resourceUrl: OrNull<String>, published: Bool }
        struct Reply: Decodable { let id: Int }
        let url = form.resourceUrl?.nilIfBlank?.trimmed
        error = form.title.trimmed.isEmpty ? "请输入标题" : url != nil && url?.webURL == nil ? "外部链接要以 http:// 或 https:// 开头" : nil
        guard error == nil, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let data = try await model.api.write(content == nil ? "POST" : "PUT", "/learning/contents" + (content.map { "/\($0.id)" } ?? ""),
                                                 Body(kind: form.kind, title: form.title.trimmed, description: OrNull(form.description?.nilIfBlank?.trimmed), body: OrNull(form.body?.nilIfBlank?.trimmed), resourceUrl: OrNull(url), published: form.published))
            let r: Reply = try model.api.decode(data)
            loaded = false
            model.keep(nil as ContentBody?, form: key)
            await model.refresh()
            model.toast = form.published ? "已保存，团队可以看到" : "草稿已保存"
            dismiss(); saved(r.id)
        } catch { self.error = model.handle(error, quiet: true) }
    }
}
