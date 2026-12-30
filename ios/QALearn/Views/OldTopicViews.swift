import SwiftUI

// 旧版学习中心留下的主题、资料和考核。

private func stateTag(_ s: String) -> Tag { Tag(OldTopic.label(s), s == "published" ? .good : s == "drafting" ? .inkSoft : .accentColor) }

struct OldTopicsView: View {
    @Environment(AppModel.self) private var model
    @State private var topics: [OldTopic]?
    @State private var error: String?
    @State private var creating = false

    var body: some View {
        Page(spacing: 18) {
            if let topics {
                if topics.isEmpty { ContentUnavailableView("还没有学习主题", systemImage: "archivebox") } else {
                    RowList(data: topics) { t in
                        NavigationLink(value: Route.oldTopic(t.id)) {
                            HStack { RowText(title: t.title, note: "\(t.createdByName ?? "")，\(t.materialCount ?? 0) 份资料", detail: t.description); if let a = t.latestAssessment { stateTag(a.status) }; Chevron() }
                        }
                        .buttonStyle(.plain)
                    }
                }
            } else if let error { ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } }.buttonStyle(.glassProminent) } } else { ProgressView().frame(maxWidth: .infinity, minHeight: 240) }
        }
        .navigationTitle("历史主题与考核").navigationBarTitleDisplayMode(.inline).refreshable { await load() }.onAppear { Task { await load() } }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("新建主题", systemImage: "plus") { creating = true } } }
        .sheet(isPresented: $creating) { NewTopicSheet { model.paths[model.tab]?.append(.oldTopic($0)) } }
    }
    private func load() async { do { topics = try await model.api.get("/learning/topics"); error = nil } catch { self.error = model.handle(error, quiet: topics == nil) } }
}

private struct NewTopicSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let created: (Int) -> Void
    @State private var title = ""
    @State private var about = ""
    @State private var error: String?
    @State private var busy = false
    var body: some View {
        NavigationStack {
            Form { Section { TextField("标题", text: $title); TextField("简介，可以不填", text: $about, axis: .vertical).lineLimit(3...6) } footer: { if let error { Text(error).foregroundStyle(Color.bad) } } }
                .paper()
                .navigationTitle("新建学习主题").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button("创建", systemImage: "checkmark") { Task { await save() } }.disabled(busy || title.trimmed.isEmpty) }
                }
        }
        .presentationDetents([.medium])
    }
    private func save() async {
        struct Reply: Decodable { let id: Int }
        busy = true
        defer { busy = false }
        do { let r: Reply = try await model.api.post("/learning/topics", ["title": title.trimmed, "description": about.trimmed]); model.toast = "主题已创建"; dismiss(); created(r.id) } catch { self.error = model.handle(error, quiet: true) }
    }
}

struct OldTopicView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: Int
    @State private var topic: OldTopic?
    @State private var error: String?
    @State private var editing: Int?
    @State private var answering: OldTopic.Assessment?
    @State private var deleting = false
    @State private var busy = false
    private struct Edit: Identifiable { let id: Int }

    var body: some View {
        ZStack {
            if let t = topic { page(t) } else {
                Backdrop()
                if let error { ContentUnavailableView("没有打开", systemImage: "exclamationmark.triangle", description: Text(error)) } else { ProgressView().controlSize(.large) }
            }
        }
        .navigationBarTitleDisplayMode(.inline).onAppear { Task { await load() } }
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Menu("更多操作", systemImage: "ellipsis") { Button("删除主题", systemImage: "trash", role: .destructive) { deleting = true } } } }
        .confirmationDialog("删除这个主题？", isPresented: $deleting, titleVisibility: .visible) { Button("删除", role: .destructive) { Task { await remove() } } } message: { Text("该主题下的全部资料文件、考核题目与成绩记录会一并删除，且无法恢复。") }
        .fullScreenCover(item: Binding(get: { editing.map(Edit.init) }, set: { editing = $0?.id }), onDismiss: { Task { await load() } }) { e in QuizEditor(target: .assess(e.id)) { _ in } }
        .fullScreenCover(item: $answering, onDismiss: { Task { await load() } }) { OldPaperView(assessment: $0) }
    }
    private func load() async { do { topic = try await model.api.get("/learning/topics/\(id)"); error = nil } catch { self.error = model.handle(error, quiet: topic == nil) } }
    private func remove() async { do { try await model.api.write("DELETE", "/learning/topics/\(id)"); model.toast = "主题已删除"; dismiss() } catch { model.handle(error) } }
    private func newRound() async {
        struct Reply: Decodable { let id: Int }
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { let r: Reply = try await model.api.post("/learning/topics/\(id)/assessments", API.Empty()); editing = r.id } catch { model.handle(error); await load() }
    }

    private func page(_ t: OldTopic) -> some View {
        let rounds = t.assessments ?? []
        return Page(spacing: 24) {
            VStack(alignment: .leading, spacing: 6) {
                Text(t.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                Text(t.createdByName ?? "").font(.subheadline).foregroundStyle(Color.inkSoft)
                if let d = t.description?.nilIfBlank { Text(d).foregroundStyle(Color.inkSoft).padding(.top, 4) }
            }
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("资料")
                if t.materials?.isEmpty != false { ContentUnavailableView("还没有资料", systemImage: "tray").card() }
                FileList(files: (t.materials ?? []).map(FileRef.init), upload: "/learning/topics/\(id)/materials", limited: false) { await load() }
            }
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle("考核")
                if rounds.isEmpty { ContentUnavailableView("还没有考核", systemImage: "checklist").card() } else { RowList(data: rounds, row: row) }
                if rounds.contains(where: { $0.status != "published" }) { Text("有进行中的考核，公示后才能开始新一轮。").font(.footnote).foregroundStyle(Color.inkSoft).padding(.horizontal, 4) }
                else { Button { Task { await newRound() } } label: { Text("我来出题，开始新一轮").font(.headline).frame(maxWidth: .infinity, minHeight: 34) }.buttonStyle(.glass).disabled(busy) }
            }
        }
        .refreshable { await load() }
    }

    private func row(_ a: OldTopic.Assessment) -> some View {
        let may = a.authorId == model.user?.id || model.user?.isAdmin == true
        return HStack {
            RowText(title: "第 \(a.roundNo) 轮", note: "\(a.authorName ?? "") 出题，\(a.questionCount ?? 0) 题，\((a.totalScore ?? 0).points) 分")
            switch a.status {
            case "drafting" where may: Button("出题") { editing = a.id }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
            case "published": NavigationLink("看成绩", value: Route.oldRank(a.id)).buttonStyle(.bordered).buttonBorderShape(.capsule)
            case "answering" where !may: Button("答题") { answering = a }.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
            case "answering" where may, "grading" where may: NavigationLink("批改", value: Route.oldGrade(a.id)).buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
            default: stateTag(a.status)
            }
        }
    }
}

private struct OldPaperView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let assessment: OldTopic.Assessment
    private var key: String { "old:\(assessment.id)" }
    var body: some View {
        NavigationStack {
            Loader { try await model.api.get("/learning/assessments/\(assessment.id)/paper") as OldPaper } content: { p in
                if p.alreadySubmitted != true, p.status == "answering", !p.questions.isEmpty {
                    QuizPaper(intro: nil, questions: p.questions.map(\.paper), start: model.form(key) ?? QuizDraft(), keep: { model.keep($0, form: key) }) { answers in
                        var out: [String: Answer] = [:]
                        for q in p.questions { if let id = q.id, let a = answers[id], a.isAnswered { out[String(id)] = q.reply(a) } }
                        try await model.api.write("POST", "/learning/assessments/\(assessment.id)/submit", ["answers": out])
                        model.keep(nil as QuizDraft?, form: key)
                        model.toast = "已交卷"
                        dismiss()
                    }
                } else { ZStack { Backdrop(); ContentUnavailableView(p.alreadySubmitted == true ? "你已经交过卷" : "这次考核现在不能作答", systemImage: "checkmark.seal", description: Text("成绩公示后可以查看排行和解析")) } }
            }
            .navigationTitle("第 \(assessment.roundNo) 轮考核").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭", systemImage: "xmark") { dismiss() } } }
        }
    }
}

struct OldGradeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: Int
    @State private var queue: OldQueue?
    @State private var form: [Int: GradeForm.Item] = [:]
    @State private var error: String?
    @State private var busy = false
    @State private var finishing = false

    var body: some View {
        Page(spacing: 14) {
            if let d = queue {
                Text("简答题共 \(d.totalShort) 份，还有 \(d.pendingCount) 份没批。客观题由系统判分。").font(.footnote).foregroundStyle(Color.inkSoft).padding(.horizontal, 4)
                if d.items.isEmpty { ContentUnavailableView("没有需要批改的简答题", systemImage: "checkmark.seal") }
                ForEach(d.items, content: card)
            } else if let error { ContentUnavailableView("没有打开", systemImage: "exclamationmark.triangle", description: Text(error)) } else { ProgressView().frame(maxWidth: .infinity, minHeight: 240) }
        }
        .navigationTitle("批改").navigationBarTitleDisplayMode(.inline).toolbarVisibility(.hidden, for: .tabBar).scrollDismissesKeyboard(.interactively)
        .task { await load() }
        .safeAreaBar(edge: .bottom) {
            Button { finishing = true } label: { Text("完成批改并公示成绩").font(.headline).frame(maxWidth: .infinity, minHeight: 30) }.buttonStyle(.glassProminent).controlSize(.large).disabled(busy || queue == nil).padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
        }
        .alert("公示成绩？", isPresented: $finishing) { Button("公示") { Task { await finish() } }; Button("取消", role: .cancel) {} } message: { Text("公示后所有人都能看到排行和逐题解析。") }
    }
    private func load() async {
        do {
            let d: OldQueue = try await model.api.get("/learning/assessments/\(id)/grading-queue")
            for x in d.items where form[x.id] == nil { form[x.id] = .init(score: x.graded ? (x.currentScore ?? 0).points : "", comment: x.comment ?? "") }
            queue = d; error = nil
        } catch { self.error = model.handle(error, quiet: queue == nil) }
    }
    private func card(_ x: OldQueue.Item) -> some View {
        let item = Binding(get: { form[x.id] ?? .init() }, set: { form[x.id] = $0 })
        return VStack(alignment: .leading, spacing: 12) {
            HStack { Text(x.userName).fontWeight(.semibold); Spacer(); Tag(x.graded ? "已批" : "待批", x.graded ? .good : .accentColor); Text("满分 \(x.maxScore.points)").foregroundStyle(Color.inkSoft) }.font(.footnote)
            Text(x.questionPrompt).font(.headline)
            LabeledText("答案", (x.response ?? .none).display)
            if let r = x.referenceAnswer, r.isAnswered { LabeledText("参考答案", r.display) }
            HStack { Text("得分").font(.subheadline).foregroundStyle(Color.inkSoft); TextField("0–\(x.maxScore.points)", text: item.score).keyboardType(.numberPad).font(.headline).multilineTextAlignment(.center).frame(width: 84, height: 44).background(Color.sunken, in: .rect(cornerRadius: 13)).accessibilityLabel("得分"); Spacer() }
            TextField("批语，给 0 分时必填", text: item.comment, axis: .vertical).lineLimit(1...4).font(.subheadline).padding(12).background(Color.sunken, in: .rect(cornerRadius: 13))
            Button("保存这一题") { Task { await save(x) } }.buttonStyle(.bordered).buttonBorderShape(.capsule).disabled(busy)
        }
        .card(padding: 18)
    }
    private func save(_ x: OldQueue.Item) async {
        struct Body: Encodable { let score: Int, comment: String }
        guard let f = form[x.id], let n = Int(f.score.trimmed), (0...Int(x.maxScore)).contains(n) else { model.toast = "得分要填 0 到 \(x.maxScore.points) 的整数"; return }
        busy = true
        defer { busy = false }
        do { try await model.api.write("POST", "/learning/answers/\(x.id)/grade", Body(score: n, comment: f.comment.trimmed)); model.toast = "已保存"; await load() } catch { model.handle(error) }
    }
    private func finish() async {
        busy = true
        defer { busy = false }
        do {
            try await model.api.write("POST", "/learning/assessments/\(id)/finalize")
            model.toast = "成绩已公示"
            if var p = model.paths[model.tab], !p.isEmpty { p[p.count - 1] = .oldRank(id); model.paths[model.tab] = p }
        } catch { model.handle(error) }
    }
}

struct OldRankView: View {
    @Environment(AppModel.self) private var model
    let id: Int
    var body: some View {
        Loader { try await model.api.get("/learning/assessments/\(id)/results") as OldResults } content: { d in
            Page(spacing: 14) {
                if d.people.isEmpty { ContentUnavailableView("没有人作答", systemImage: "tray") }
                ForEach(Array(d.people.enumerated()), id: \.offset) { i, p in
                    DisclosureGroup {
                        VStack(alignment: .leading, spacing: 16) { ForEach(Array(p.answers.enumerated()), id: \.offset) { k, a in answer(k, a, d.questions.first { $0.id == a.questionId }) } }.padding(.top, 14)
                    } label: {
                        HStack(spacing: 12) {
                            Text("\(i + 1)").font(.headline).monospacedDigit().frame(width: 36, height: 36).background(Color.sunken, in: .rect(cornerRadius: 11, style: .continuous))
                            RowText(title: p.userName, note: "客观题 \((p.objectiveScore ?? 0).points)，主观题 \((p.subjectiveScore ?? 0).points)")
                            Text("\((p.totalScore ?? 0).points) 分").font(.headline).monospacedDigit().foregroundStyle(Color.primary)
                        }
                    }
                    .card(padding: 16)
                }
                if let a = d.absent, !a.isEmpty { Text("没有参加：" + a.map(\.userName).joined(separator: "、")).font(.footnote).foregroundStyle(Color.inkSoft).padding(.horizontal, 4) }
            }
        }
        .navigationTitle("考核成绩").navigationBarTitleDisplayMode(.inline)
    }
    private func answer(_ k: Int, _ a: OldResults.Row, _ q: OldQuestion?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            HStack { Text("第 \(k + 1) 题，\(q?.kind.label ?? "")"); Spacer(); Text("\((a.score ?? 0).points) / \((q?.score ?? 0).points) 分") }.font(.footnote).foregroundStyle(Color.inkSoft)
            Text(q?.prompt ?? "").font(.headline)
            LabeledText("作答", q?.display(a.response) ?? "")
            LabeledText("正确答案", q?.display(q?.answer) ?? "")
            if let c = a.graderComment?.nilIfBlank { LabeledText("批语", c) }
        }
    }
}
