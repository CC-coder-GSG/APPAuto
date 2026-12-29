import SwiftUI

struct QuizRow: View {
    @Environment(AppModel.self) private var model
    let quiz: Quiz
    var icon = false

    var body: some View {
        let q = quiz, base = "\(q.questionCount) 题，满分 \(q.totalPoints.points)"
        if q.isCreator {
            if q.status == "draft" { row("\(base) · 草稿，请在网页端编辑和开始") } else {
                NavigationLink(value: Route.stats(q.id)) { row("\(base) · \(q.status == "open" ? "答题中" : q.resultsReleased ? "成绩已发布" : "已结束，等待批阅或发布")", action: "统计") }.buttonStyle(.plain)
            }
        } else if let s = q.mySubmission {
            NavigationLink(value: Route.result(q.id)) {
                row(q.resultsReleased ? "\(base) · 成绩已发布" : "\(base) · \(When.text(s.submittedAt)) 交卷，等待成绩", value: q.resultsReleased ? s.totalScore.map { "\($0.points) 分" } : nil)
            }
            .buttonStyle(.plain)
        } else if q.status == "open" {
            Button { model.taking = q } label: { row("\(base) · 出题人 \(q.creatorName)", action: model.draftIDs.contains(q.id) ? "继续" : "答题", strong: true) }.buttonStyle(.plain)
        } else { row("\(base) · 已结束，未参加") }
    }

    private func row(_ note: String, action: String? = nil, value: String? = nil, strong: Bool = false) -> some View {
        HStack(spacing: 14) {
            if icon { Lead(icon: quiz.mySubmission == nil ? "pencil.and.list.clipboard" : "checkmark.seal", tint: quiz.mySubmission == nil ? .accentColor : .good) }
            RowText(title: quiz.title, note: note)
            if let action { Text(action).font(.subheadline.weight(.semibold)).foregroundStyle(strong ? .white : .accentColor).padding(.horizontal, 15).padding(.vertical, 7).background(strong ? Color.accentColor : Color.accentColor.opacity(0.13), in: .capsule) }
            else if let value { Text(value).font(.headline).monospacedDigit() }
            else if quiz.mySubmission != nil { Chevron() }
        }
        .rowArea()
    }
}

struct ExamView: View {
    @Environment(AppModel.self) private var model
    @State private var group = 0
    var body: some View {
        let all = model.quizzes ?? []
        let shown = group == 0 ? model.todo : group == 1 ? all.filter { !$0.isCreator && ($0.mySubmission != nil || $0.status == "closed") } : all.filter(\.isCreator)
        Page(spacing: 18) {
            Picker("分组", selection: $group) { Text("待完成").tag(0); Text("已结束").tag(1); Text("我出的").tag(2) }.pickerStyle(.segmented)
            if model.quizzes == nil { ProgressView().frame(maxWidth: .infinity, minHeight: 240) }
            else if shown.isEmpty {
                ContentUnavailableView(["没有待完成的考试", "还没有参加过考试", "你还没有出过题"][group], systemImage: "checklist", description: Text(["新的答题活动开始后会显示在这里", "", "出题请使用网页端的学习中心"][group]))
            } else { RowList(data: shown) { QuizRow(quiz: $0) } }
        }
        .navigationTitle("考试").refreshable { await model.refresh() }
    }
}

/// 一屏一题。答案随时保存在本机，交卷成功后清除。
struct QuizView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let quiz: Quiz

    var body: some View {
        NavigationStack {
            Loader { try await model.api.get("/learning/quizzes/\(quiz.id)") as Quiz } content: { q in
                if q.isTodo, let qs = q.questions, !qs.isEmpty { QuizPaper(quiz: q, questions: qs) } else {
                    ZStack {
                        Backdrop()
                        ContentUnavailableView(q.mySubmission != nil ? "答卷已经提交过" : "这场考试现在不能作答", systemImage: "checkmark.seal")
                    }
                    .task { await model.refresh() }
                }
            }
            .navigationTitle(quiz.title).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { dismiss() } } }
        }
    }
}

private struct QuizPaper: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let quiz: Quiz
    let questions: [Question]
    @State private var draft = QuizDraft()
    @State private var loaded = false
    @State private var showCard = false
    @State private var confirming = false
    @State private var sending = false
    @State private var forward = true
    @FocusState private var typing: Bool

    private var question: Question { questions[draft.at] }
    private var missing: [Int] { questions.indices.filter { !(draft.answers[questions[$0].id] ?? .none).isAnswered } }
    private var isLast: Bool { draft.at == questions.count - 1 }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                ProgressView(value: Double(questions.count - missing.count), total: Double(questions.count)).accessibilityLabel("已作答 \(questions.count - missing.count) 题，共 \(questions.count) 题")
                if draft.at == 0, let d = quiz.description?.nilIfBlank { Text(d).font(.subheadline).foregroundStyle(Color.inkSoft) }
                body(of: question).id(question.id)
                    .transition(.asymmetric(insertion: .move(edge: forward ? .trailing : .leading).combined(with: .opacity), removal: .opacity))
            }
            .page()
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Backdrop())
        .navigationSubtitle("第 \(draft.at + 1) 题，共 \(questions.count) 题")
        .safeAreaBar(edge: .bottom) { bar }
        .onAppear { if !loaded { draft = model.draft(quiz.id).fitted(to: questions); loaded = true } }
        .onChange(of: draft) { if loaded { model.save(draft, for: quiz.id) } }
        .sheet(isPresented: $showCard) { answerCard }
        .alert("确认交卷？", isPresented: $confirming) {
            Button("交卷") { Task { await submit() } }
            Button(missing.isEmpty ? "再看看" : "去补答", role: .cancel) { if let first = missing.first { go(first) } }
        } message: { Text((missing.isEmpty ? "" : "还有 \(missing.count) 题没有作答。") + "每人只能交卷一次，交卷后不能修改。") }
        .sensoryFeedback(.selection, trigger: draft.answers)
        .interactiveDismissDisabled()
    }

    private func body(of q: Question) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack { Tag(q.kind.label, .accentColor); Tag("\(q.score.points) 分") }
            Text(q.prompt).font(.title3.weight(.semibold)).lineSpacing(6).textSelection(.enabled).accessibilityAddTraits(.isHeader)
            if q.kind.isChoice {
                VStack(spacing: 10) { ForEach(Array(q.options.enumerated()), id: \.offset) { i, o in option(q, i, o) } }
                if q.kind == .multipleChoice { hint("可选多项，全部选对才得分") }
            } else {
                TextField("在这里作答", text: Binding(get: { (draft.answers[q.id] ?? .none).picks.first ?? "" }, set: { draft.answers[q.id] = .text($0) }), axis: .vertical)
                    .lineLimit(q.kind == .shortAnswer ? 7...14 : 2...8).focused($typing).padding(18).background(Color.surface, in: .rect(cornerRadius: 22, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(typing ? Color.accentColor : .clear, lineWidth: 2) }
                    .accessibilityLabel("答案")
                hint(q.kind == .shortAnswer ? "由出题人批阅" : ["match_any": "写出任意一个答案即可", "match_count": "至少写出 \(q.matchCount ?? 1) 项，用逗号或换行隔开", "exact": "需与答案完全一致"][q.fillGradingMode ?? ""] ?? "")
            }
        }
    }
    @ViewBuilder private func hint(_ t: String) -> some View { if !t.isEmpty { Text(t).font(.footnote).foregroundStyle(Color.inkSoft) } }

    private func option(_ q: Question, _ i: Int, _ o: String) -> some View {
        let multi = q.kind == .multipleChoice, picks = (draft.answers[q.id] ?? .none).picks, on = picks.contains(o)
        return Button {
            withAnimation(.snappy(duration: 0.2)) { draft.answers[q.id] = multi ? .list(q.options.filter { ($0 == o) != picks.contains($0) }) : .text(o) }
        } label: { OptionRow(letter: OptionRow.letter(i), text: o, mark: on ? .picked : .none, multi: multi) }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }

    private var bar: some View {
        GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                Button("上一题", systemImage: "chevron.left") { go(draft.at - 1) }.labelStyle(.iconOnly).frame(minHeight: 30).buttonStyle(.glass).buttonBorderShape(.circle).disabled(draft.at == 0)
                Button("答题卡", systemImage: "square.grid.3x3") { typing = false; showCard = true }.labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle)
                Button { if isLast { typing = false; confirming = true } else { go(draft.at + 1) } } label: {
                    Group { if sending { ProgressView() } else { Text(isLast ? "交卷" : "下一题") } }.font(.headline).frame(maxWidth: .infinity, minHeight: 30)
                }
                .buttonStyle(.glassProminent).disabled(sending)
            }
            .controlSize(.large)
        }
        .padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
    }

    private var answerCard: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 54), spacing: 12)], spacing: 12) {
                    ForEach(questions.indices, id: \.self) { i in
                        let done = !missing.contains(i)
                        Button { showCard = false; go(i) } label: {
                            Text("\(i + 1)").font(.headline).monospacedDigit().foregroundStyle(done ? .white : .primary).frame(maxWidth: .infinity, minHeight: 52)
                                .background(done ? Color.accentColor : Color.sunken, in: .rect(cornerRadius: 16, style: .continuous))
                                .overlay { if i == draft.at { RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.primary, lineWidth: 2) } }
                        }
                        .buttonStyle(.plain).accessibilityLabel("第 \(i + 1) 题，\(done ? "已答" : "未答")")
                    }
                }
                .padding(20)
            }
            .navigationTitle("已答 \(questions.count - missing.count) / \(questions.count)").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { showCard = false } } }
        }
        .presentationDetents([.medium, .large])
    }

    private func go(_ i: Int) {
        guard questions.indices.contains(i) else { return }
        typing = false; forward = i > draft.at
        withAnimation(.smooth(duration: 0.3)) { draft.at = i }
    }

    private func submit() async {
        guard !sending else { return }
        struct Item: Encodable { let questionId: Int; let answer: Answer }
        struct Body: Encodable { let answers: [Item]; let isPreview: Bool }
        struct Reply: Decodable {}
        sending = true
        defer { sending = false }
        do {
            let _: Reply = try await model.api.post("/learning/quizzes/\(quiz.id)/submissions", Body(answers: questions.map { Item(questionId: $0.id, answer: draft.answers[$0.id] ?? .none) }, isPreview: false))
            finish("已交卷")
        } catch let e as APIError where e.status == 409 {
            // 已在别处交卷，或上次交卷成功但没收到回应
            if let now: Quiz = try? await model.api.get("/learning/quizzes/\(quiz.id)"), now.mySubmission != nil { finish("答卷已经提交过") } else { model.handle(e) }
        } catch let e as APIError where e.status == 0 { model.toast = e.message + "。答案已保存在本机" } catch { model.handle(error) }
    }

    private func finish(_ message: String) {
        loaded = false
        model.save(nil as QuizDraft?, for: quiz.id)
        model.toast = message
        dismiss()
        model.open(.result(quiz.id), in: .exam)
        Task { await model.refresh() }
    }
}

struct OptionRow: View {
    enum Mark { case none, picked, right, wrong }
    let letter: String
    let text: String
    var mark = Mark.none
    var multi = false
    var note = ""
    var base = Color.surface

    static func letter(_ i: Int) -> String { i < 26 ? String(UnicodeScalar(UInt8(65 + i))) : "\(i + 1)" }

    var body: some View {
        let tint: Color = switch mark { case .none: .inkSoft; case .picked: .accentColor; case .right: .good; case .wrong: .bad }
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Text(letter).font(.subheadline.bold()).foregroundStyle(mark == .none ? tint : Color.surface).frame(width: 30, height: 30)
                .background(mark == .none ? tint.opacity(0.13) : tint, in: .rect(cornerRadius: multi ? 9 : 15, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(text).foregroundStyle(Color.primary).multilineTextAlignment(.leading)
                if !note.isEmpty { Text(note).font(.footnote).foregroundStyle(tint) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(16).background(mark == .none ? base : tint.opacity(0.12), in: .rect(cornerRadius: 22, style: .continuous))
        .overlay { if mark != .none { RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(tint, lineWidth: 1.5) } }
        .contentShape(.rect(cornerRadius: 22))
    }
}

struct ResultView: View {
    @Environment(AppModel.self) private var model
    let id: Int
    var body: some View {
        Loader { try await model.api.get("/learning/quizzes/\(id)/my-result") as QuizResult } content: { r in
            Page(spacing: 18) {
                if r.released { score(r) } else { Notice(icon: "clock", text: "答卷已于\(When.text(r.submittedAt)) 提交，成绩发布后会出现在“今日”。") }
                ForEach(Array(r.answers.enumerated()), id: \.offset) { i, a in answer(a, i, r) }
            }
            .onAppear { if r.released { model.markSeen(id) } }
        }
        .navigationTitle(model.quizzes?.first { $0.id == id }?.title ?? "成绩").navigationBarTitleDisplayMode(.inline)
    }

    private func score(_ r: QuizResult) -> some View {
        let total = r.totalPoints ?? 0, got = r.score ?? 0, right = r.answers.count { $0.isCorrect == true }
        return HStack(spacing: 22) {
            Gauge(value: total > 0 ? min(1, got / total) : 0) {} currentValueLabel: { Text(total > 0 ? "\(Int((got / total * 100).rounded()))%" : "") }
                .gaugeStyle(.accessoryCircularCapacity).tint(.accentColor).scaleEffect(1.3).frame(width: 80, height: 80).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text("\(Text(got.points).font(.system(size: 44, weight: .bold, design: .rounded))) / \(total.points) 分").foregroundStyle(Color.primary)
                Text("\(r.answers.count) 题答对 \(right) 题" + (r.showAnswers == true ? "" : "，参考答案未公开")).font(.subheadline).foregroundStyle(Color.inkSoft)
            }
        }
        .card(padding: 20).accessibilityElement(children: .combine)
    }

    private func answer(_ a: QuizResult.Item, _ i: Int, _ r: QuizResult) -> some View {
        let kind = QuestionKind(rawValue: a.questionType) ?? .shortAnswer, mine = (a.answer ?? .none).picks, right = r.showAnswers == true ? a.correctAnswers : nil
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("第 \(a.position ?? i + 1) 题，\(kind.label)").font(.footnote).foregroundStyle(Color.inkSoft)
                Spacer()
                if r.released {
                    if a.isCorrect == true { Tag("答对", .good) } else if a.isCorrect == false { Tag((a.awardedScore ?? 0) > 0 ? "部分得分" : "答错", (a.awardedScore ?? 0) > 0 ? .accentColor : .bad) }
                    Text("\((a.awardedScore ?? 0).points) / \(a.maxScore.points) 分").font(.footnote).monospacedDigit().foregroundStyle(Color.inkSoft)
                } else { Text("\(a.maxScore.points) 分").font(.footnote).foregroundStyle(Color.inkSoft) }
            }
            Text(a.prompt).font(.headline).lineSpacing(5)
            if let options = a.options, !options.isEmpty {
                ForEach(Array(options.enumerated()), id: \.offset) { k, o in
                    let on = mine.contains(o), ok = right?.contains(o) == true
                    let wrong = on && !ok && (right != nil || (r.released && kind == .singleChoice && a.isCorrect == false))
                    OptionRow(letter: OptionRow.letter(k), text: o, mark: ok ? .right : wrong ? .wrong : on ? .picked : .none, multi: kind == .multipleChoice, note: on ? "你选了这项" : ok ? "参考答案" : "", base: .sunken.opacity(0.55))
                }
                if mine.isEmpty { Text("未作答").font(.subheadline).foregroundStyle(Color.inkSoft) }
            } else {
                LabeledText("你的答案", (a.answer ?? .none).display)
                if let right, !right.isEmpty { LabeledText("参考答案", right.joined(separator: "；")) }
            }
            if let c = a.reviewerComment?.nilIfBlank { LabeledText("批语", c) }
        }
        .card(padding: 18)
    }
}

struct LabeledText: View {
    let label: String, text: String
    init(_ label: String, _ text: String) { self.label = label; self.text = text }
    var body: some View {
        VStack(alignment: .leading, spacing: 3) { Text(label).font(.footnote).foregroundStyle(Color.inkSoft); Text(text).textSelection(.enabled) }
    }
}

struct StatsView: View {
    @Environment(AppModel.self) private var model
    let id: Int
    var body: some View {
        Loader { try await model.api.get("/learning/quizzes/\(id)/stats") as QuizStats } content: { s in
            Page(spacing: 18) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("\(Text("\(s.submittedCount)").font(.system(size: 44, weight: .bold, design: .rounded))) / \(s.expectedCount) 人已交卷")
                    ProgressView(value: Double(min(s.submittedCount, s.expectedCount)), total: Double(max(1, s.expectedCount)))
                    Text((s.gradedCount.map { "已批阅 \($0) 份。" } ?? "") + "批阅简答题和发布成绩请使用网页端。").font(.footnote).foregroundStyle(Color.inkSoft)
                }
                .card(padding: 20)
                ForEach(Array(s.questions.enumerated()), id: \.offset) { i, q in
                    let kind = QuestionKind(rawValue: q.questionType) ?? .shortAnswer
                    VStack(alignment: .leading, spacing: 14) {
                        HStack {
                            Text("第 \(q.position ?? i + 1) 题，\(kind.label)"); Spacer()
                            Text(q.correctRate.map { "正确率 \($0.points)%" } ?? (q.answeredCount > 0 ? "待批阅" : "无人作答"))
                        }
                        .font(.footnote).foregroundStyle(Color.inkSoft)
                        Text(q.prompt).font(.headline).lineSpacing(5)
                        if let options = q.options, !options.isEmpty {
                            ForEach(Array(options.enumerated()), id: \.offset) { k, o in OptionRow(letter: OptionRow.letter(k), text: o, mark: q.correctAnswers?.contains(o) == true ? .right : .none, multi: kind == .multipleChoice, base: .sunken.opacity(0.55)) }
                        } else if let c = q.correctAnswers, !c.isEmpty { LabeledText("参考答案", c.joined(separator: "；")) }
                        if !q.answers.isEmpty {
                            DisclosureGroup("\(q.answers.count) 人的答案") {
                                VStack(alignment: .leading, spacing: 10) {
                                    ForEach(q.answers, id: \.self) { a in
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
            }
        }
        .navigationTitle(model.quizzes?.first { $0.id == id }?.title ?? "统计").navigationBarTitleDisplayMode(.inline)
    }
}
