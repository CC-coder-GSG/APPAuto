import SwiftUI
import UniformTypeIdentifiers

/// 上传过的书。选一本 EPUB，拆成小节后直接打开核对。
struct BooksView: View {
    @Environment(AppModel.self) private var model
    @State private var picking = false
    @State private var error: String?
    private var desk: BookDesk { model.books }

    var body: some View {
        Page(spacing: 16) {
            if let f = desk.incoming, desk.sending == nil {
                VStack(alignment: .leading, spacing: 12) {
                    RowText(title: f.lastPathComponent, note: "从其他应用收到，还没有上传")
                    HStack(spacing: 10) {
                        Button { desk.discard() } label: { Text("不上传").frame(maxWidth: .infinity, minHeight: 28) }.buttonStyle(.glass)
                        Button { Task { await upload(f) } } label: { Text("上传").frame(maxWidth: .infinity, minHeight: 28) }.buttonStyle(.glassProminent)
                    }
                    .font(.subheadline.weight(.semibold))
                }
                .card(padding: 16)
            }
            if let u = desk.sending {
                VStack(alignment: .leading, spacing: 8) {
                    Text(u.name).font(.body.weight(.semibold)).lineLimit(2)
                    ProgressView(value: u.done)
                    Text(u.done < 1 ? "正在上传 \(Int(u.done * 100))%" : "正在拆分章节，大书要等一会儿").font(.footnote).foregroundStyle(Color.inkSoft).monospacedDigit()
                }
                .card(padding: 16)
            }
            if let s = desk.shelf {
                if let t = s.trouble { Notice(icon: "exclamationmark.circle", text: t) }
                if s.items.isEmpty { ContentUnavailableView("还没有上传过书", systemImage: "books.vertical", description: Text("点右上角，从“文件”里选一本 EPUB 电子书；也可以在微信、企业微信里用本应用打开")).card() } else {
                    RowList(data: s.items) { x in
                        let row = HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 8) { RowText(title: x.title, note: x.origin, detail: x.said); Tag(x.progress?.mark?.name ?? "草稿", x.progress?.mark?.good == true ? .good : .inkSoft) }
                            if x.hasFile { Chevron() }
                        }
                        if x.hasFile { NavigationLink(value: Route.book(x.key)) { row }.buttonStyle(.row) } else { row }
                    }
                }
            } else if let error {
                ContentUnavailableView { Label("没有加载出来", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } } }
            } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
        }
        .titled("书籍", "上传有授权的电子书，按章节拆成十分钟左右的文章，按顺序推送给大家学习，也可以出题。同时有几本时，推完一本自动接着推下一本，也可以随时换。\n\n支持没有加密的 EPUB，不超过 100 MB。请只上传允许分发给团队的书，组员登录后才能看。")
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("上传电子书", systemImage: "plus", action: pick).disabled(desk.sending != nil || desk.shelf == nil) } }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.epub]) { r in
            switch r { case .success(let u): Task { await upload(u) }; case .failure(let e): model.toast = e.localizedDescription }
        }
        .refreshable { await load() }
        .onAppear { Task { await load() } }
    }
    private func pick() {
        #if DEBUG
        if let f = UserDefaults.standard.string(forKey: "bookFile") { Task { await upload(URL(filePath: f)) }; return } // 界面测试：系统的文件选择器在另一个进程里
        #endif
        picking = true
    }
    private func upload(_ u: URL) async {
        guard let key = await desk.upload(u) else { return }
        if model.tab == .review, model.paths[.review]?.last == .books { model.paths[.review]?.append(.book(key)) } else { await load() }
    }
    private func load() async { do { try await desk.loadShelf(); error = nil } catch { self.error = model.handle(error, quiet: desk.shelf == nil) } }
}

/// 一本书：填信息和授权、按章勾选、导入、暂停或停用。
struct BookView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var error: String?
    @State private var filling = false
    @State private var asking: Ask?
    private enum Ask { case send, push, pause, stop, drop }
    private var desk: BookDesk { model.books }

    var body: some View {
        ZStack {
            if let b = desk.book, b.key == id { page(b) } else {
                Backdrop()
                if let error { ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } }.buttonStyle(.glassProminent) } } else { ProgressView().controlSize(.large) }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task { if desk.book?.key != id || desk.shelf == nil { await load() } }
        .onDisappear { Task { await desk.flush() } }
        .sheet(isPresented: $filling) { if let b = desk.book { BookInfoSheet(book: b) } }
    }
    private func load() async { do { try await desk.open(id); error = nil } catch { self.error = model.handle(error, quiet: desk.book?.key != id) } }

    private func page(_ b: Book) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                Text(b.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                Text(b.facts).font(.subheadline).foregroundStyle(Color.inkSoft)
                if let w = b.when { Text(w).font(.subheadline).foregroundStyle(Color.inkSoft) }
                if let m = b.mark { Tag(m.name, m.good ? .good : .inkSoft) }
                if let n = b.notice { Notice(icon: "exclamationmark.circle", text: "\(n)，推送情况暂时看不到") }
                if let n = b.lostImages, n > 0 { Notice(icon: "photo", text: "有 \(n) 张图片没能取出，预览时请留意") }
                if let t = desk.shelf?.noDay { Notice(icon: "calendar", text: t) }
                Rows {
                    Button { filling = true } label: {
                        HStack(spacing: 12) {
                            RowText(title: "书籍信息、主题和授权", note: b.hasRights ? "书籍 · \(b.theme ?? "")，\(Level5.name(b.level))，\(b.ai == true ? "可以用 AI 出题" : "不交给 AI")" : "还没有填写，填好才能导入")
                            if !b.hasRights { Tag("请先填写", .accentColor).fixedSize() }
                            Chevron()
                        }
                    }
                    .buttonStyle(.row).disabled(desk.run != nil)
                }
                ForEach(b.chapters) { c in
                    SectionTitle(c.name.nilIfBlank ?? "开头") { if !c.free.isEmpty { Button(c.allOn ? "全不选" : "全选") { desk.change { $0.flip(c) } }.disabled(desk.run != nil).accessibilityLabel("\(c.allOn ? "全不选" : "全选")：\(c.name)") } }.padding(.top, 8)
                    RowList(data: c.parts) { row($0) }
                }
            }
            .page()
        }
        .background(Backdrop())
        .refreshable { await load() }
        .toolbar { if b.state != nil || !b.used { ToolbarItem(placement: .topBarTrailing) { tools(b) } } }
        .safeAreaBar(edge: .bottom) { bar(b) }
        .confirmationDialog(title, isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), titleVisibility: .visible, presenting: asking) { a in
            switch a {
            case .send where b.translate == true: Button("导入") { Task { await desk.send(previewed: false) } }
            case .send:
                Button("导入，每节推送前再复核") { Task { await desk.send(previewed: false) } }
                Button("都看过了，导入后不用再复核") { Task { await desk.send(previewed: true) } }
            case .push: Button("推这本") { Task { await desk.push() } }
            case .pause: Button("暂停") { Task { await desk.set(.paused) } }
            case .stop: Button("停用", role: .destructive) { Task { await desk.set(.stopped) } }
            case .drop: Button("删除", role: .destructive) { Task { if await desk.drop() { dismiss() } } }
            }
        } message: { a in
            switch a {
            case .send: Text("导入后这些章节的分法和标题不能再改。" + (b.translate == true ? "正文会交给 AI 翻译和分级，每节翻译后要复核。" : "选“不用再复核”的，轮到时直接推送。"))
            case .push: Text(b.swap(from: desk.pushing, translate: b.translate == true))
            case .pause: Text("还没推送的章节先不推，已经推送的不受影响。")
            case .stop: Text("已经推送的章节，组员也会马上看不到。以后可以恢复。")
            case .drop: Text("上传的文件和分节会一起删除，不能恢复。")
            }
        }
    }
    private var title: String { switch asking { case .send: "导入 \(desk.book?.todo.count ?? 0) 节？"; case .push: "改推“\(desk.book?.theme ?? "")”？"; case .pause: "暂停连载？"; case .stop: "停用这本书？"; case .drop: "删除这本书？"; case nil: "" } }

    private func row(_ p: Book.Part) -> some View {
        HStack(spacing: 12) {
            Button { desk.change { b in if let i = b.index(p.start) { b.parts[i].on.toggle() } } } label: {
                Image(systemName: p.on ? "checkmark.square.fill" : "square").font(.title2).foregroundStyle(p.on ? Color.accentColor : .secondary).frame(minWidth: 32, minHeight: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).disabled(p.locked || desk.run != nil).opacity(p.locked ? 0.45 : 1)
            .accessibilityLabel("选用：\(p.title)").accessibilityAddTraits(p.on ? .isSelected : [])
            NavigationLink(value: Route.bookPart(id, p.start)) {
                HStack(spacing: 10) {
                    RowText(title: p.title, note: "\(p.minutes) 分钟").opacity(p.on ? 1 : 0.55)
                    if let t = p.tag { Tag(t.text, t.tone.color).fixedSize() }
                    Chevron()
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
    }
    private func tools(_ b: Book) -> some View {
        Menu("更多", systemImage: "ellipsis") {
            if b.canPush { Button("推这本", systemImage: "arrow.up.to.line") { asking = .push } }
            if b.state == .active { Button("暂停连载", systemImage: "pause") { asking = .pause } }
            if let s = b.state, s != .active { Button(s == .paused ? "继续连载" : "恢复使用", systemImage: "play") { Task { await desk.set(.active) } } }
            if let s = b.state, s != .stopped { Button("停用", systemImage: "eye.slash", role: .destructive) { asking = .stop } }
            if !b.used { Button("删除这本书", systemImage: "trash", role: .destructive) { asking = .drop } }
        }
        .disabled(desk.run != nil || desk.busy)
    }
    @ViewBuilder private func bar(_ b: Book) -> some View {
        let todo = b.todo, sent = b.parts.contains(where: \.sent)
        if let r = desk.run {
            VStack(spacing: 8) { ProgressView(value: Double(r.done), total: Double(max(1, r.total))); Text("正在导入，\(r.done) / \(r.total) 节").font(.footnote).monospacedDigit() }.padding(.horizontal, 24).padding(.vertical, 12).frame(maxWidth: 720)
        } else if b.state != .stopped, !todo.isEmpty || !sent {
            VStack(spacing: 6) {
                Text(todo.isEmpty ? "先勾选要学的章节" : desk.shelf?.trouble ?? (!b.hasRights ? "先填写主题名和授权依据" : "选了 \(todo.count) 节，约 \(Book.span(todo))")).font(.footnote).foregroundStyle(Color.inkSoft).multilineTextAlignment(.center)
                if b.hasRights {
                    Button { asking = .send } label: { Text(sent ? "继续导入" : "导入").font(.headline).frame(maxWidth: .infinity, minHeight: 30) }.disabled(todo.isEmpty || desk.shelf?.trouble != nil || desk.busy)
                } else { Button { filling = true } label: { Text("去填写").font(.headline).frame(maxWidth: .infinity, minHeight: 30) } }
            }
            .buttonStyle(.glassProminent).controlSize(.large).padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
        }
    }
}

/// 书名、主题名、授权依据、要不要翻译。授权依据不存手机，关掉就没了。
private struct BookInfoSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let book: Book
    @State private var form: BookInfo
    @State private var error: String?
    @State private var leaving = false
    init(book: Book) { self.book = book; _form = State(initialValue: BookInfo(book)) }
    private var edited: Bool { form != BookInfo(book) }

    var body: some View {
        NavigationStack {
            Form {
                Section { field("书名", $form.title); field("作者", $form.author) } footer: { if let error { Text(error).foregroundStyle(Color.bad) } }
                Section { LabeledContent { TextField("主题名", text: $form.theme).multilineTextAlignment(.trailing).accessibilityLabel("主题名") } label: { Head("主题名", "归在“书籍”板块，大家阅读时看到“书籍 · \(form.theme.nilIfBlank ?? "主题名")”。最多 30 字。") } }
                Section {
                    TextField("例如：2026年12月出版社邮件同意，可在团队内部分发学习", text: $form.rights, axis: .vertical).lineLimit(3...8).accessibilityLabel("授权依据")
                } header: { Head("授权依据", "只存在平台服务器上，只有管理员能看到，不会发给 AI。") }
                Section {
                    Picker("难度", selection: $form.level) { ForEach(Level5.all, id: \.self) { Text(Level5.name($0)).tag($0) } }
                    if !book.isChinese { Picker("翻译", selection: Binding(get: { form.translate }, set: { form.translate = $0; form.ai = $0 || book.ai == true })) { Text("不翻译，看原文").tag(false); Text("用 AI 译成中文").tag(true) } }
                    TipToggle("授权允许把正文交给外部 AI", (form.translate ? "翻译必须交给 AI，推送后也可以出题。" : "打开后，推送过的章节可以用 AI 出题。") + "只发标题、主题名和正文，不发授权依据。" + (book.state != nil && !book.isChinese ? "改了以后，已经排上或推送的不变，后面的按新的来。" : ""), isOn: $form.ai).disabled(form.translate)
                }
            }
            .paper().scrollDismissesKeyboard(.interactively)
            .navigationTitle("书籍信息").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { if edited { leaving = true } else { dismiss() } } }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { Task { await save() } }.disabled(model.books.busy || (!edited && book.hasRights)) }
            }
            .confirmationDialog("放弃修改？", isPresented: $leaving, titleVisibility: .visible) { Button("放弃", role: .destructive) { dismiss() } }
        }
        .interactiveDismissDisabled(edited)
    }
    private func field(_ name: String, _ text: Binding<String>) -> some View { LabeledContent(name) { TextField(name, text: text).multilineTextAlignment(.trailing).accessibilityLabel(name) } }
    private func save() async {
        error = form.lack
        if error != nil { model.toast = error; return }
        if await model.books.save(form) { dismiss() }
    }
}

/// 读一节：选用、改名、并到上一节、从段落之间分开。
struct BookPartView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let key: String
    @State var start: Int
    @State private var blocks: [Book.Block]?
    @State private var error: String?
    @State private var cutting = false
    @State private var naming = false
    @State private var name = ""
    @State private var merging = false
    private var desk: BookDesk { model.books }
    private var book: Book? { desk.book.flatMap { $0.key == key ? $0 : nil } }
    private var part: Book.Part? { book?.index(start).map { book!.parts[$0] } }
    private struct Spot: Equatable { let start: Int, end: Int? }

    var body: some View {
        ZStack {
            if let b = book, let p = part { page(b, p).id(start) } else {
                Backdrop()
                if let error { ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } } else { ProgressView().controlSize(.large) }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(book.flatMap { b in b.index(start).map { "\($0 + 1) / \(b.parts.count)" } } ?? "")
        .toolbar {
            if let b = book, let i = b.index(start) {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("上一节", systemImage: "chevron.up") { step(b.parts[i - 1].start) }.disabled(i == 0)
                    Button("下一节", systemImage: "chevron.down") { step(b.parts[i + 1].start) }.disabled(i >= b.parts.count - 1)
                }
            }
        }
        .task(id: Spot(start: start, end: part?.end)) { await load() }
        .onDisappear { Task { await desk.flush() } }
        .alert("改名", isPresented: $naming) {
            TextField("标题", text: $name)
            Button("保存") { let t = String(name.trimmed.prefix(200)); if t.isEmpty { model.toast = "每一节都要有标题" } else if t != part?.title { Task { _ = await desk.setParts("已改名") { $0.renamed(start, t) } } } }
            Button("取消", role: .cancel) {}
        }
        .confirmationDialog("并到上一节？", isPresented: $merging, titleVisibility: .visible, presenting: book?.before(start)) { into in
            Button("合并") { let at = start; Task { if await desk.setParts("已合并", { $0.merged(at) }) { step(into.start) } } }
        } message: { Text("内容会接在“\($0.title)”后面。") }
    }
    private func step(_ n: Int) { cutting = false; start = n }
    private func load() async {
        if book == nil { do { try await desk.open(key) } catch { self.error = model.handle(error, quiet: true); return } }
        guard let p = part else { if book != nil, !desk.busy { dismiss() }; return }
        blocks = nil; error = nil
        do { let x = try await desk.text(p, of: key); if p.start == start { blocks = x } } catch { if p.start == start { self.error = model.handle(error, quiet: true) } }
    }

    private func page(_ b: Book, _ p: Book.Part) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) { // 不用 LazyVStack：图片加载前后高度不同，换节时会反复估算高度，把界面卡死
                Text([p.chapter.nilIfBlank, "\(p.minutes) 分钟"].compactMap(\.self).joined(separator: " · ")).font(.footnote).foregroundStyle(Color.inkSoft)
                Text(p.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                if let t = p.tag { HStack(spacing: 7) { Tag(t.text, t.tone.color); if p.locked { Tip("已经导入，正文有错请到“复核”里修改。") } } }
                if !p.locked {
                    Rows { Toggle("选用这一节", isOn: Binding(get: { p.on }, set: { on in desk.change { if let i = $0.index(start) { $0.parts[i].on = on } } })).font(.body.weight(.semibold)) }.disabled(desk.run != nil)
                    HStack(spacing: 10) {
                        Button { name = p.title; naming = true } label: { Text("改名").frame(maxWidth: .infinity, minHeight: 28) }
                        if b.before(start) != nil { Button { merging = true } label: { Text("并到上一节").frame(maxWidth: .infinity, minHeight: 28) } }
                        Button { withAnimation(.smooth) { cutting.toggle() } } label: { Text(cutting ? "不分了" : "分开").frame(maxWidth: .infinity, minHeight: 28) }
                    }
                    .font(.subheadline.weight(.semibold)).lineLimit(1).buttonStyle(.glass).disabled(desk.busy || desk.run != nil)
                    if cutting { Text("点段落之间的“从这里分开”，下面的内容会成为新的一节。").font(.footnote).foregroundStyle(Color.inkSoft) }
                }
                if let blocks {
                    ForEach(blocks) { k in
                        if cutting, !p.locked, k.id != blocks.first?.id { cutter(k, blocks) }
                        MarkdownView(k.md, english: !b.isChinese)
                    }
                } else if let error {
                    ContentUnavailableView { Label("没有加载出来", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } } }
                } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
            }
            .page()
        }
        .background(Backdrop())
    }
    private func cutter(_ k: Book.Block, _ blocks: [Book.Block]) -> some View {
        let line = Rectangle().fill(Color.accentColor.opacity(k.level > 0 ? 0.9 : 0.3)).frame(height: k.level > 0 ? 1.5 : 1)
        return Button {
            let at = start
            Task { if await desk.setParts("已分开，可以给新的一节改名", { $0.cut(at, at: k.i, blocks) }) { step(k.i) } }
        } label: { HStack(spacing: 10) { line; Text("从这里分开").font(.footnote.weight(.semibold)).foregroundStyle(Color.accentColor).fixedSize(); line }.frame(minHeight: 44).contentShape(.rect) }
            .buttonStyle(.plain).disabled(desk.busy)
    }
}
