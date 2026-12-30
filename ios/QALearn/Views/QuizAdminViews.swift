import SwiftUI

/// 出题人管理一份答题：草稿时检查题目，开始后看进度、统计和答卷，结束后批阅、发布成绩。
struct QuizAdminView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: Int
    @State private var quiz: Quiz?
    @State private var stats: QuizStats?
    @State private var sheets: [Sheet]?
    @State private var tab = 0
    @State private var error: String?
    @State private var busy = false
    @State private var editing = false
    @State private var previewing = false
    @State private var asking: Ask?
    private enum Ask: String, Identifiable { case start, close, release, delete; var id: String { rawValue } }

    var body: some View {
        ZStack {
            if let q = quiz { if q.isCreator { page(q) } else { Backdrop(); ContentUnavailableView("只有出题人能查看", systemImage: "lock") } } else {
                Backdrop()
                if let error { ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } }.buttonStyle(.glassProminent) } } else { ProgressView().controlSize(.large) }
            }
        }
        .navigationTitle(quiz?.title ?? "").navigationBarTitleDisplayMode(.inline).toolbarVisibility(.hidden, for: .tabBar)
        .onAppear { Task { await load() } }
        .toolbar { if let q = quiz, q.isCreator { ToolbarItem(placement: .topBarTrailing) { menu(q) } } }
        .fullScreenCover(isPresented: $editing, onDismiss: { Task { await load() } }) { QuizEditor(target: .quiz(id, content: nil)) { _ in } }
        .fullScreenCover(isPresented: $previewing, onDismiss: { Task { await load() } }) { QuizPreview(id: id) }
        .confirmationDialog(title, isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), titleVisibility: .visible, presenting: asking) { a in
            switch a {
            case .start: Button("开始") { act("答题已开始") { try await post("start") } }
            case .close: Button("结束", role: .destructive) { act("答题已结束") { try await post("close") } }
            case .release:
                Button("发布成绩并公开参考答案") { act("成绩已发布") { try await post("release", ["show_answers": true]) } }
                Button("只发布成绩") { act("成绩已发布") { try await post("release", ["show_answers": false]) } }
            case .delete: Button("删除", role: .destructive) { act("已删除", leave: true) { try await model.api.write("DELETE", "/learning/quizzes/\(id)"); model.keep(nil as QuizForm?, form: "quiz:\(id)") } }
            }
        } message: { a in
            let hidden = model.contents.first { $0.id == quiz?.contentId && !$0.published }
            switch a {
            case .start: Text("开始后大家都能看到题目，题目不能再改。" + (hidden.map { "关联的“\($0.title)”还没有发布：成员能答题，但看不到课程内容。" } ?? ""))
            case .close: Text("结束后没有交卷的人不能再提交。")
            case .release: Text("发布后每个人能看到自己的得分。")
            case .delete: Text("删除后无法恢复。")
            }
        }
    }
    private var title: String { switch asking { case .start: "开始答题？"; case .close: "结束答题？"; case .release: "发布成绩"; case .delete: "删除这份草稿？"; case nil: "" } }

    private func load() async {
        do {
            let q: Quiz = try await model.api.get("/learning/quizzes/\(id)")
            if q.isCreator, q.status != "draft" {
                let s = Task { try await model.api.get("/learning/quizzes/\(id)/stats") as QuizStats }
                sheets = try await model.api.get("/learning/quizzes/\(id)/submissions")
                stats = try await s.value
            }
            quiz = q; error = nil
        } catch { self.error = model.handle(error, quiet: quiz == nil) }
    }
    private func post(_ op: String, _ body: [String: Bool] = [:]) async throws { try await model.api.write("POST", "/learning/quizzes/\(id)/\(op)", body) }
    private func act(_ said: String, leave: Bool = false, _ job: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            do { try await job(); model.toast = said; if leave { dismiss() } else { await load() }; await model.refresh() } catch { model.handle(error) }
            busy = false
        }
    }

    private func menu(_ q: Quiz) -> some View {
        Menu("更多操作", systemImage: "ellipsis") {
            if q.status == "draft" { Button("编辑题目", systemImage: "pencil") { editing = true } }
            if q.status != "closed" { Button("预览答题", systemImage: "eye") { previewing = true } }
            Menu("关联课程", systemImage: "link") {
                if q.contentId != nil { Button("解除关联", systemImage: "xmark") { link(nil) } }
                ForEach(model.contents) { c in Button { link(c.id) } label: { if c.id == q.contentId { Label(c.title, systemImage: "checkmark") } else { Text(c.title) } }.disabled(c.id == q.contentId) }
            }
            if q.status == "draft" { Button("删除草稿", systemImage: "trash", role: .destructive) { asking = .delete } }
        }
        .disabled(busy)
    }
    private func link(_ to: Int?) { act(to == nil ? "已解除关联" : "已关联") { try await model.api.write("PUT", "/learning/quizzes/\(id)/content", ["content_id": OrNull(to)]) } }

    private func page(_ q: Quiz) -> some View {
        Page(spacing: 16) {
            VStack(alignment: .leading, spacing: 8) {
                Tag(q.resultsReleased ? "成绩已发布" : ["draft": "草稿", "open": "答题中"][q.status] ?? "已结束", q.resultsReleased ? .good : q.status == "open" ? .accentColor : .inkSoft)
                Text(q.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                Text("\(q.questionCount) 题，满分 \(q.totalPoints.points)" + (model.contents.first { $0.id == q.contentId }.map { " · 随课答题：\($0.title)" } ?? "")).font(.subheadline).foregroundStyle(Color.inkSoft)
                if let d = q.description?.nilIfBlank { Text(d).foregroundStyle(Color.inkSoft) }
            }
            if q.status == "draft" {
                ForEach(Array((q.questions ?? []).enumerated()), id: \.offset) { i, x in card(i + 1, x.questionType, x.prompt, "\(x.score.points) 分", x.options, x.correctAnswers) }
            } else if let s = stats {
                progress(s)
                Picker("内容", selection: $tab) { Text("题目统计").tag(0); Text("答卷 \(s.submittedCount)").tag(1) }.pickerStyle(.segmented)
                if tab == 1 { papers } else { ForEach(Array(s.questions.enumerated()), id: \.offset) { i, x in card(x.position ?? i + 1, x.questionType, x.prompt, x.correctRate.map { "正确率 \($0.points)%" } ?? (x.answeredCount > 0 ? "待批阅" : "无人作答"), x.options ?? [], x.correctAnswers, x.answers) } }
            }
        }
        .safeAreaBar(edge: .bottom) { bar(q) }
        .refreshable { await load() }
    }

    private func progress(_ s: QuizStats) -> some View {
        let wait = s.submittedCount - (s.gradedCount ?? 0)
        return VStack(alignment: .leading, spacing: 10) {
            Text("\(Text("\(s.submittedCount)").font(.system(size: 44, weight: .bold, design: .rounded))) / \(s.expectedCount) 人已交卷")
            ProgressView(value: Double(min(s.submittedCount, s.expectedCount)), total: Double(max(1, s.expectedCount)))
            Text("已批阅 \(s.gradedCount ?? 0) 份" + (wait > 0 ? "，还有 \(wait) 份待批" : "")).font(.footnote).foregroundStyle(Color.inkSoft)
        }
        .card(padding: 20)
    }

    @ViewBuilder private var papers: some View {
        if let xs = sheets, !xs.isEmpty {
            RowList(data: xs) { x in
                NavigationLink(value: Route.sheet(quiz: id, id: x.id)) {
                    HStack {
                        RowText(title: x.name, note: "\(When.text(x.submittedAt)) 交卷" + (x.isPreview == true ? "，不计入统计" : ""))
                        if x.isGraded { Text("\((x.totalScore ?? 0).points) 分").font(.headline).monospacedDigit(); Chevron() } else { Text("批阅").font(.subheadline.weight(.semibold)).foregroundStyle(.white).padding(.horizontal, 15).padding(.vertical, 7).background(Color.accentColor, in: .capsule) }
                    }
                }
                .buttonStyle(.plain)
            }
        } else { ContentUnavailableView("还没有人交卷", systemImage: "tray").card() }
    }

    private func card(_ no: Int, _ type: String, _ prompt: String, _ note: String, _ options: [String], _ right: [String]?, _ answers: [QuizStats.Row] = []) -> some View {
        let kind = QuestionKind(rawValue: type) ?? .shortAnswer
        return VStack(alignment: .leading, spacing: 14) {
            HStack { Text("第 \(no) 题，\(kind.label)"); Spacer(); Text(note) }.font(.footnote).foregroundStyle(Color.inkSoft)
            Text(prompt).font(.headline).lineSpacing(5)
            if !options.isEmpty {
                ForEach(Array(options.enumerated()), id: \.offset) { k, o in
                    OptionRow(letter: OptionRow.letter(k), text: o, mark: right?.contains(o) == true ? .right : .none, multi: kind == .multipleChoice, note: answers.isEmpty ? "" : "\(answers.count { ($0.answer ?? .none).picks.contains(o) }) 人选", base: .sunken.opacity(0.55))
                }
            } else if let right, !right.isEmpty { LabeledText("参考答案", right.joined(separator: "；")) }
            if !answers.isEmpty {
                DisclosureGroup("\(answers.count) 人的答案") {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(answers, id: \.self) { a in
                            HStack(alignment: .firstTextBaseline) {
                                Text(a.username).fontWeight(.semibold)
                                Text((a.answer ?? .none).display).frame(maxWidth: .infinity, alignment: .leading)
                                Tag(a.isCorrect == nil ? "待批" : a.isCorrect! ? "对" : "错", a.isCorrect == nil ? .inkSoft : a.isCorrect! ? .good : .bad)
                            }
                        }
                    }
                    .font(.subheadline).padding(.top, 10)
                }
                .font(.subheadline.weight(.medium))
            }
        }
        .card(padding: 18)
    }

    private func bar(_ q: Quiz) -> some View {
        let first = sheets?.first { $0.isPreview != true && !$0.isGraded }, wait = sheets?.count { $0.isPreview != true && !$0.isGraded } ?? 0
        return Group {
            switch q.status {
            case "draft": GlassEffectContainer(spacing: 12) { HStack(spacing: 12) { Button { editing = true } label: { wide("编辑题目") }.buttonStyle(.glass); Button { asking = .start } label: { wide("开始答题") }.buttonStyle(.glassProminent) } }
            case "open": Button { asking = .close } label: { wide("结束答题").foregroundStyle(Color.bad) }.buttonStyle(.glass)
            default:
                if !q.resultsReleased, let first { NavigationLink(value: Route.sheet(quiz: id, id: first.id)) { wide("批阅（还有 \(wait) 份）") }.buttonStyle(.glassProminent) }
                else if q.resultsReleased { Button { asking = .release } label: { wide("重新设置成绩公布方式") }.buttonStyle(.glass) } else { Button { asking = .release } label: { wide("发布成绩") }.buttonStyle(.glassProminent) }
            }
        }
        .font(.headline).controlSize(.large).disabled(busy).padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
    }
    private func wide(_ t: String) -> some View { Text(t).frame(maxWidth: .infinity, minHeight: 30) }
}

/// 出题人试答一遍，检查题目和判分，不计入统计。
private struct QuizPreview: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: Int
    var body: some View {
        NavigationStack {
            Loader {
                let q: Quiz = try await model.api.get("/learning/quizzes/\(id)", query: ["preview": "true"])
                if q.previewSubmissionId != nil { try await model.api.write("DELETE", "/learning/quizzes/\(id)/preview") }
                return q
            } content: { (q: Quiz) in
                if let qs = q.questions, !qs.isEmpty {
                    QuizPaper(intro: q.description, questions: qs, start: QuizDraft(), warning: "这是预览，只用来检查题目和判分，不计入统计。") { answers in
                        try await model.submit(q, answers, preview: true)
                        model.toast = "预览答卷已提交，可以在答卷里检查判分"
                        dismiss()
                    }
                } else { ZStack { Backdrop(); ContentUnavailableView("还没有题目", systemImage: "checklist") } }
            }
            .navigationTitle("预览答题").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { dismiss() } } }
        }
    }
}

/// 批阅一份答卷。客观题已自动判分，可以改；每题都要有分才能保存。
struct GradeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let quiz: Int
    let id: Int
    @State private var all: [Sheet] = []
    @State private var form = GradeForm()
    @State private var loaded = false
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        ZStack {
            if let x = all.first(where: { $0.id == id }) { page(x) } else {
                Backdrop()
                if loaded { ContentUnavailableView("答卷不存在", systemImage: "questionmark.folder") } else if let error { ContentUnavailableView("没有打开", systemImage: "exclamationmark.triangle", description: Text(error)) } else { ProgressView().controlSize(.large) }
            }
        }
        .navigationBarTitleDisplayMode(.inline).toolbarVisibility(.hidden, for: .tabBar)
        .task(id: id) { if !loaded { await load() } }
        .onChange(of: form) { if loaded { model.keep(form, form: "grade:\(id)"); error = nil } }
    }
    private func load() async {
        do {
            let xs: [Sheet] = try await model.api.get("/learning/quizzes/\(quiz)/submissions")
            let kept: GradeForm? = model.form("grade:\(id)")
            for a in xs.first(where: { $0.id == id })?.answers ?? [] { form.items[a.questionId] = kept?.items[a.questionId] ?? .init(score: a.awardedScore.map(\.points) ?? "", comment: a.reviewerComment ?? "") }
            all = xs
            await Task.yield()
            loaded = true
        } catch { self.error = model.handle(error, quiet: true) }
    }
    private func points(_ a: QuizResult.Item) -> Double? { form.items[a.questionId].flatMap { Double($0.score.replacingOccurrences(of: ",", with: ".")) } }

    private func page(_ x: Sheet) -> some View {
        let next = all.first { $0.id != id && $0.isPreview != true && !$0.isGraded }
        return Page(spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text(x.name).font(.title.bold())
                Text("\(When.text(x.submittedAt)) 交卷" + (x.isPreview == true ? "，预览答卷不计入统计" : x.isGraded ? "，已批阅" : "，待批阅")).font(.subheadline).foregroundStyle(Color.inkSoft)
                Text("\(Text(x.answers.reduce(0) { $0 + (points($1) ?? 0) }.points).font(.system(size: 40, weight: .bold, design: .rounded))) / \(x.answers.reduce(0) { $0 + $1.maxScore }.points) 分").padding(.top, 4)
            }
            ForEach(Array(x.answers.enumerated()), id: \.offset) { i, a in AnswerCard(item: a, index: i, released: false, showRight: true, peer: true) { marks(a) } }
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaBar(edge: .bottom) {
            VStack(spacing: 8) {
                if let error { Text(error).font(.footnote).foregroundStyle(Color.bad) }
                GlassEffectContainer(spacing: 12) {
                    HStack(spacing: 12) {
                        Button { Task { await save(x, nil) } } label: { Text("保存批阅").frame(maxWidth: .infinity, minHeight: 30) }.modifier(Prominent(on: next == nil))
                        if let next { Button { Task { await save(x, next.id) } } label: { Text("保存并批下一份").frame(maxWidth: .infinity, minHeight: 30) }.buttonStyle(.glassProminent) }
                    }
                }
                .font(.headline).controlSize(.large).disabled(busy)
            }
            .padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
        }
    }
    private struct Prominent: ViewModifier { let on: Bool; func body(content: Content) -> some View { if on { content.buttonStyle(.glassProminent) } else { content.buttonStyle(.glass) } } }

    private func marks(_ a: QuizResult.Item) -> some View {
        let q = a.questionId, item = Binding(get: { form.items[q] ?? .init() }, set: { form.items[q] = $0 })
        return VStack(spacing: 10) {
            Divider()
            HStack(spacing: 8) {
                Text("得分").font(.subheadline).foregroundStyle(Color.inkSoft)
                TextField("得分", text: item.score).keyboardType(.decimalPad).font(.headline).multilineTextAlignment(.center).frame(width: 74, height: 44).background(Color.sunken, in: .rect(cornerRadius: 13))
                    .overlay { if item.wrappedValue.score.isEmpty { RoundedRectangle(cornerRadius: 13).stroke(Color.accentColor, lineWidth: 1.5) } }.accessibilityLabel("第 \(a.position ?? 0) 题得分")
                Spacer()
                ForEach(Array(Set([0, a.maxScore / 2, a.maxScore])).sorted(), id: \.self) { v in Button(v.points) { item.wrappedValue.score = v.points }.buttonStyle(.bordered).buttonBorderShape(.capsule).accessibilityLabel("给 \(v.points) 分") }
            }
            TextField("批语，可以不填", text: item.comment, axis: .vertical).lineLimit(1...4).font(.subheadline).padding(12).background(Color.sunken, in: .rect(cornerRadius: 13))
        }
    }

    private func save(_ x: Sheet, _ next: Int?) async {
        for a in x.answers { guard let p = points(a), (0...a.maxScore).contains(p) else { error = "第 \(a.position ?? 0) 题" + (form.items[a.questionId]?.score.trimmed.isEmpty != false ? "还没有给分" : "的得分要在 0 到 \(a.maxScore.points) 之间"); return } }
        struct Item: Encodable { let questionId: Int, awardedScore: Double, reviewerComment: String? }
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await model.api.write("PUT", "/learning/quizzes/\(quiz)/submissions/\(id)/grade", ["grades": x.answers.map { Item(questionId: $0.questionId, awardedScore: points($0) ?? 0, reviewerComment: form.items[$0.questionId]?.comment.nilIfBlank?.trimmed) }])
            loaded = false
            model.keep(nil as GradeForm?, form: "grade:\(id)")
            model.toast = "批阅已保存"
            if let next, var p = model.paths[model.tab], !p.isEmpty { p[p.count - 1] = .sheet(quiz: quiz, id: next); model.paths[model.tab] = p } else { dismiss() }
        } catch { self.error = model.handle(error, quiet: true) }
    }
}
