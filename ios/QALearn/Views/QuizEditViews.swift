import SwiftUI

/// 出题：题目列表和单题两级。随写随存在本机，保存成功或放弃后清除。
struct QuizEditor: View {
    enum Target: Equatable {
        case quiz(Int?, content: Int?), assess(Int)
        var isOld: Bool { if case .assess = self { true } else { false } }
        var id: Int? { switch self { case .quiz(let id, _): id; case .assess(let id): id } }
        var key: String { switch self { case .quiz(let id, _): "quiz:\(id ?? 0)"; case .assess(let id): "assess:\(id)" } }
    }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let target: Target
    /// 保存后回到哪一份。
    let saved: (Int) -> Void

    @State private var form = QuizForm()
    @State private var clean = QuizForm()
    @State private var round = 1
    @State private var loaded = false
    @State private var note: Note?
    @State private var error: String?
    @State private var busy = false
    @State private var path: [UUID] = []
    @State private var releasing = false
    @State private var dropping = false
    private enum Note { case restored, moved }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if loaded { list } else {
                    ZStack {
                        Backdrop()
                        if let error { ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } }.buttonStyle(.glassProminent) } } else { ProgressView().controlSize(.large) }
                    }
                }
            }
            .navigationTitle(target.isOld ? "出题（第 \(round) 轮）" : target.id == nil ? "新建答题" : "编辑答题").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { Task { if let id = await save() { finish("题目已保存，开始前其他人看不到", id) } } }.disabled(busy || !loaded) }
            }
            .navigationDestination(for: UUID.self) { id in
                if let i = form.questions.firstIndex(where: { $0.id == id }) {
                    QuestionEditor(form: $form.questions[i], old: target.isOld, no: i + 1, count: form.questions.count) { next in
                        if next, i + 1 < form.questions.count { path = [form.questions[i + 1].id] } else if next { add(form.questions[i].kind) } else { path = [] }
                    }
                    .id(id)
                }
            }
        }
        .task { if !loaded { await load() } }
        .onChange(of: form) { if loaded { model.keep(form == clean ? nil : form, form: target.key) } }
        .interactiveDismissDisabled()
        .confirmationDialog("放弃本机的修改？", isPresented: $dropping, titleVisibility: .visible) { Button("放弃", role: .destructive) { form = clean; note = nil } } message: { Text("没保存的题目会被清除。") }
        .alert("发布答题？", isPresented: $releasing) { Button("发布") { Task { await release() } }; Button("取消", role: .cancel) {} } message: { Text("发布后题目不能再改，其余成员会收到答题通知。") }
    }

    private var list: some View {
        List {
            if let note {
                Section {
                    HStack { Text(note == .moved ? "这份题目在别处改过，下面是你本机没保存的内容。继续保存会覆盖那边的修改。" : "已恢复上次没保存的内容").font(.subheadline).foregroundStyle(note == .moved ? Color.bad : .secondary); Spacer(); Button(note == .moved ? "用最新的" : "放弃") { dropping = true }.buttonStyle(.borderless) }
                }
            }
            if !target.isOld {
                Section {
                    TextField("标题", text: $form.title)
                    TextField("说明，答题前显示给大家看", text: $form.description, axis: .vertical).lineLimit(2...5)
                    Picker("关联课程", selection: $form.contentId) { Text("不关联").tag(Int?.none); ForEach(model.contents) { Text($0.title).tag(Int?.some($0.id)) } }
                } footer: { if let error { Text(error).foregroundStyle(Color.bad) } }
            }
            Section {
                ForEach(Array(form.questions.enumerated()), id: \.element.id) { i, q in
                    NavigationLink(value: q.id) {
                        HStack(spacing: 12) {
                            Text("\(i + 1)").font(.headline).monospacedDigit().foregroundStyle(.secondary).frame(minWidth: 22)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(q.prompt.nilIfBlank ?? "还没有填写题干").lineLimit(2)
                                Text("\(q.kind.label)，\((q.points ?? 0).points) 分\(q.lack(old: target.isOld).map { "，\($0)" } ?? "")").font(.footnote).foregroundStyle(q.lack(old: target.isOld) == nil ? Color.secondary : .bad)
                            }
                        }
                    }
                    .swipeActions { Button("删除", systemImage: "trash", role: .destructive) { form.questions.removeAll { $0.id == q.id } } }
                    .contextMenu {
                        Button("复制一份", systemImage: "plus.square.on.square") { var c = q; c.id = UUID(); form.questions.insert(c, at: i + 1) }
                        Button("删除", systemImage: "trash", role: .destructive) { form.questions.removeAll { $0.id == q.id } }
                    }
                }
                .onMove { form.questions.move(fromOffsets: $0, toOffset: $1) }
                Menu {
                    ForEach([QuestionKind.singleChoice, .multipleChoice, .fillBlank, .shortAnswer] + (target.isOld ? [.judge] : []), id: \.self) { k in Button(k.label) { add(k) } }
                } label: { Label("添加题目", systemImage: "plus").frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect) }
            } header: { Text("\(form.questions.count) 题，共 \(form.total.points) 分") } footer: { Text(form.questions.count > 1 ? "长按题目可以拖动排序或复制，左滑删除。" : "") }
            if target.isOld {
                Section { Button("发布答题") { if check() { releasing = true } }.disabled(busy) } footer: { if let error { Text(error).foregroundStyle(Color.bad) } }
            }
        }
        .paper()
        .scrollDismissesKeyboard(.interactively)
    }

    private func add(_ k: QuestionKind) { let q = QuestionForm(k); form.questions.append(q); path = [q.id] }

    private struct OldEdit: Decodable { let roundNo: Int?; let status: String?; let questions: [OldQuestion] }
    private func load() async {
        error = nil
        do {
            var f = QuizForm()
            switch target {
            case .quiz(nil, let content): f.contentId = content
            case .quiz(let id?, _):
                let q: Quiz = try await model.api.get("/learning/quizzes/\(id)")
                guard q.isCreator, q.status == "draft" else { throw APIError(message: "已经开始的答题不能再编辑") }
                f.title = q.title; f.description = q.description ?? ""; f.contentId = q.contentId; f.questions = (q.questions ?? []).map { QuestionForm($0) }
            case .assess(let id):
                let a: OldEdit = try await model.api.get("/learning/assessments/\(id)/edit")
                guard a.status == nil || a.status == "drafting" else { throw APIError(message: "已经发布的考核不能再编辑") }
                round = a.roundNo ?? 1; f.questions = a.questions.map { QuestionForm($0) }
            }
            f.base = Self.print(f, old: target.isOld)
            clean = f; form = f
            if let kept: QuizForm = model.form(target.key), kept.title != f.title || kept.description != f.description || kept.contentId != f.contentId || Self.print(kept, old: target.isOld) != f.base {
                form = kept; note = kept.base == f.base ? .restored : .moved
            }
            loaded = true
        } catch { self.error = model.handle(error, quiet: true) }
    }
    /// 题目内容的指纹，不含本机的临时编号。
    private static func print(_ f: QuizForm, old: Bool) -> String {
        let e = JSONEncoder(); e.outputFormatting = .sortedKeys
        let d = old ? try? e.encode(f.questions.map(\.oldBody)) : try? e.encode(f.questions.map(\.body))
        return d.map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    private func check() -> Bool {
        error = !target.isOld && form.title.trimmed.isEmpty ? "请填写标题" : form.questions.isEmpty ? "请至少添加一道题目" : nil
        if error == nil, let i = form.questions.firstIndex(where: { $0.lack(old: target.isOld) != nil }) { error = "第 \(i + 1) 题：\(form.questions[i].lack(old: target.isOld)!)" }
        if let error { model.toast = error }
        return error == nil
    }
    private func save() async -> Int? {
        guard !busy, check() else { return nil }
        struct Body: Encodable { let title: String, description: OrNull<String>, contentId: OrNull<Int>, questions: [QuestionForm.Body] }
        struct Reply: Decodable { let id: Int }
        busy = true
        defer { busy = false }
        do {
            let id: Int
            switch target {
            case .quiz(let old, _):
                let b = Body(title: form.title.trimmed, description: OrNull(form.description.nilIfBlank?.trimmed), contentId: OrNull(form.contentId), questions: form.questions.map(\.body))
                let r: Reply = try model.api.decode(try await model.api.write(old == nil ? "POST" : "PUT", "/learning/quizzes" + (old.map { "/\($0)" } ?? ""), b))
                id = r.id
            case .assess(let a):
                try await model.api.write("PUT", "/learning/assessments/\(a)/questions", ["questions": form.questions.map(\.oldBody)])
                id = a
            }
            clean = form
            model.keep(nil as QuizForm?, form: target.key)
            return id
        } catch { self.error = model.handle(error); return nil }
    }
    private func finish(_ said: String, _ id: Int) {
        loaded = false
        model.toast = said
        Task { await model.refresh() }
        dismiss()
        saved(id)
    }
    private func release() async {
        guard case .assess(let a) = target, await save() != nil else { return }
        do { try await model.api.write("POST", "/learning/assessments/\(a)/publish"); finish("已发布，成员可以开始答题", a) } catch { model.handle(error) }
    }
}

struct QuestionEditor: View {
    @Binding var form: QuestionForm
    let old: Bool, no: Int, count: Int
    /// AI 出题导入前改题：没有分值和批改方式，这些导入后再定。
    var own = false
    /// true 为下一题（最后一题时再加一题），false 为回到列表。
    let done: (Bool) -> Void
    @State private var error: String?
    @FocusState private var typing: Bool

    var body: some View {
        let one = form.kind == .singleChoice
        Form {
            Section {
                Picker("题型", selection: Binding(get: { form.kind }, set: { form.change(to: $0) })) { ForEach([QuestionKind.singleChoice, .multipleChoice, .fillBlank] + (own ? [] : [.shortAnswer]) + (old ? [.judge] : []), id: \.self) { Text($0.label).tag($0) } }
                if !own { LabeledContent("分值") { TextField("分值", text: $form.score).keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(maxWidth: 100) } }
            }
            Section {
                TextField("题干", text: $form.prompt, axis: .vertical).lineLimit(3...12).focused($typing).accessibilityLabel("题干")
                if form.kind == .fillBlank { Button("在题干里加一个填空位") { form.prompt += " ______ " } }
            } header: { Text("题干") } footer: { if let error { Text(error).foregroundStyle(Color.bad) } }
            if form.kind.isChoice {
                Section {
                    ForEach($form.options) { $o in
                        let i = form.options.firstIndex { $0.id == o.id } ?? 0
                        HStack(spacing: 12) {
                            Button { form.setRight(o.id) } label: { Image(systemName: o.right ? (one ? "checkmark.circle.fill" : "checkmark.square.fill") : one ? "circle" : "square").font(.title3).foregroundStyle(o.right ? Color.good : .secondary) }
                                .buttonStyle(.borderless).accessibilityLabel("\(OptionRow.letter(i)) 设为正确答案").accessibilityAddTraits(o.right ? .isSelected : [])
                            TextField("选项 \(OptionRow.letter(i))", text: $o.text, axis: .vertical).lineLimit(1...6).accessibilityLabel("选项 \(OptionRow.letter(i))")
                        }
                    }
                    .onDelete { if form.options.count - $0.count >= 2 { form.options.remove(atOffsets: $0) } else { error = "至少要有两个选项" } }
                    Button("添加选项", systemImage: "plus") { form.options.append(.init()) }
                } header: { Text(one ? "选项，点圆圈设为正确答案" : "选项，勾选所有正确答案") } footer: { Text("左滑删除选项，没写内容的选项不会保存。") }
            }
            if form.kind == .judge { Section("正确答案") { Picker("正确答案", selection: $form.yes) { Text("对").tag(true); Text("错").tag(false) }.pickerStyle(.segmented) } }
            if form.kind == .fillBlank {
                Section {
                    ForEach($form.refs) { $r in TextField("参考答案", text: $r.text, axis: .vertical).lineLimit(1...4).accessibilityLabel("参考答案") }.onDelete { if form.refs.count - $0.count >= 1 { form.refs.remove(atOffsets: $0) } }
                    Button("添加参考答案", systemImage: "plus") { form.refs.append(.init()) }
                } header: { Text("参考答案") } footer: { if old || own { Text("写出任意一个即得分。") } }
                if !old, !own {
                    Section {
                        Picker("批改方式", selection: $form.mode) { ForEach(QuestionForm.modes, id: \.id) { Text($0.name).tag($0.id) } }
                        if form.mode == "match_count" { LabeledContent("至少写出几个") { TextField("个数", text: $form.count).keyboardType(.numberPad).multilineTextAlignment(.trailing).frame(maxWidth: 80) } }
                    } footer: { Text((QuestionForm.modes.first { $0.id == form.mode }?.hint ?? "") + "。多个空位写在同一个答案框里，不逐个计分。") }
                }
            }
            if form.kind == .shortAnswer {
                if old { Section("参考答案") { TextField("只给你批改时看，可以不填", text: Binding(get: { form.refs.first?.text ?? "" }, set: { form.refs = [.init(text: $0)] }), axis: .vertical).lineLimit(2...8) } } else { Section {} footer: { Text("简答题交卷后由你批阅。") } }
            }
        }
        .paper()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(own && no == 0 ? "加一道题" : "第 \(no) 题").navigationSubtitle(own ? "" : "共 \(count) 题").navigationBarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { // 键盘弹出时跟着上移，不会被挡住
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 12) {
                    if !own { Button { finish(true) } label: { Text(no < count ? "下一题" : "再加一题").frame(maxWidth: .infinity, minHeight: 28) }.buttonStyle(.glass) }
                    Button { finish(false) } label: { Text(own ? "保存这道题" : "完成").frame(maxWidth: .infinity, minHeight: 28) }.buttonStyle(.glassProminent)
                }
            }
            .font(.headline).padding(.horizontal, 18).padding(.vertical, 8).frame(maxWidth: 720)
        }
        .onAppear { if form.prompt.isEmpty { typing = true } }
    }
    private func finish(_ next: Bool) { error = own ? form.lackOwn : form.lack(old: old); if error == nil { done(next) } }
}
