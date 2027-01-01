import SwiftUI

/// 推送过的文章：撤下、恢复，或改了再复核一次。
struct SteerPushedView: View {
    @Environment(AppModel.self) private var model
    @State private var found: PushedPage?
    @State private var error: String?
    @State private var more = false
    @State private var turn = 0 // 只认最后一次请求的结果
    @State private var removing: PushedPage.Pushed?

    var body: some View {
        SteerGate { s in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    Text("有问题的可以撤下或修改。撤下后读者马上看不到，不会自动换一篇补上。").font(.subheadline).foregroundStyle(Color.inkSoft)
                    if let f = found {
                        if f.items.isEmpty { ContentUnavailableView("还没有推送过文章", systemImage: "paperplane").card() } else { Rows { ForEach(f.items) { row(s, $0) } } }
                        if f.items.count < f.total { Button { Task { await load(more: true) } } label: { Text("更早的").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large).disabled(more) }
                    } else if let error {
                        ContentUnavailableView { Label("没有加载出来", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } } }
                    } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
                }
                .page()
            }
            .background(Backdrop())
            .refreshable { await load() }
        }
        .navigationTitle("推送过的文章").navigationBarTitleDisplayMode(.inline)
        .onAppear { Task { await load() } }
        .sheet(item: $removing) { x in WithdrawSheet(item: x) { await load() } }
    }

    private func row(_ s: Steer, _ x: PushedPage.Pushed) -> some View {
        HStack(spacing: 6) {
            NavigationLink(value: Route.steerRead(x.articleId)) {
                VStack(alignment: .leading, spacing: 7) {
                    Text(x.title).font(.body.weight(.semibold)).strikethrough(x.withdrawn).foregroundStyle(x.withdrawn ? Color.inkSoft : .primary)
                    Text([PushDay.name(x.day), s.topic(x.topicId)?.name, x.source].compactMap { $0?.nilIfBlank }.joined(separator: " · ")).font(.footnote).foregroundStyle(Color.inkSoft)
                    if x.withdrawn, let why = x.reason?.nilIfBlank { Text("\(x.withdrawnBy ?? "")：\(why)").font(.footnote).foregroundStyle(Color.inkSoft) }
                    if x.withdrawn || x.revision != nil || x.isUnseen {
                        FlowTags { if x.withdrawn { Tag("已撤下", .bad) }; if x.revision != nil { Tag("有修改稿", .accentColor) }; if x.isUnseen { Tag("没有人工复核") } }
                    }
                }
                .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.rowBeside).simultaneousGesture(TapGesture().onEnded { model.reading = [] })
            Menu {
                if let id = x.editing { Button(x.revision != nil ? "复核修改稿" : x.original == true ? "查看复核记录" : "修改", systemImage: "pencil") { model.paths[.review, default: []].append(.review(id)) } }
                if x.canRestore { Button("恢复", systemImage: "arrow.uturn.backward") { restore(x) } }
                if !x.withdrawn { Button("撤下", systemImage: "eye.slash", role: .destructive) { removing = x } }
            } label: { MoreIcon() }
            .accessibilityLabel("处理：\(x.title)").disabled(model.steerBusy)
        }
    }

    private func restore(_ x: PushedPage.Pushed) {
        Task { await model.steerWrite { try await model.api.write("POST", "/learning-steer/published/\(x.id)/restore"); return "已恢复，读者又能看到了" }; await load() }
    }
    private func load(more next: Bool = false) async {
        turn += 1
        let mine = turn
        if next { more = true }
        defer { if mine == turn { more = false } }
        do {
            var r: PushedPage = try await model.api.get("/learning-steer/published", query: next ? ["offset": String(found?.items.count ?? 0)] : [:])
            guard mine == turn else { return }
            if next, let old = found?.items { let had = Set(old.map(\.id)); r.items = old + r.items.filter { !had.contains($0.id) } }
            found = r; error = nil
        } catch { if mine == turn { self.error = model.handle(error, quiet: found == nil) } }
    }
}

struct WithdrawSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let item: PushedPage.Pushed
    let done: () async -> Void
    @State private var reason = ""

    var body: some View {
        NavigationStack {
            Form {
                Section(item.title) {
                    ForEach(["译文意思不对", "内容过时", "不适合我们"], id: \.self) { t in Button { reason = t } label: { HStack { Text(t).foregroundStyle(Color.primary); Spacer(); if reason == t { Image(systemName: "checkmark").fontWeight(.semibold) } } } }
                    TextField("也可以自己写原因", text: $reason, axis: .vertical).lineLimit(2...5)
                }
                Section {
                    Button(role: .destructive) { Task { await send() } } label: { Text("确认撤下").font(.headline).frame(maxWidth: .infinity) }.disabled(model.steerBusy || reason.trimmed.count < 2)
                } footer: { Text("撤下后读者马上看不到，不会自动换一篇补上。以后可以恢复。") }
            }
            .paper()
            .navigationTitle("撤下这篇文章").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
    private func send() async {
        let b = ["reason": String(reason.trimmed.prefix(200))], id = item.id
        if await model.steerWrite({ try await model.api.write("POST", "/learning-steer/published/\(id)/withdraw", b); return "已撤下，读者看不到了" }) { dismiss(); await done() }
    }
}

// MARK: AI 出题

extension QuizMaker.Batch.Tone { var color: Color { switch self { case .plain: .inkSoft; case .hot: .accentColor; case .good: .good; case .bad: .bad } } }

/// 出过的题。没看过、没选用之前，其他人都看不到。
struct QuizSetsView: View {
    @Environment(AppModel.self) private var model
    @State private var maker: QuizMaker?
    @State private var error: String?
    @State private var creating = false

    var body: some View {
        Page(spacing: 16) {
            Text("根据推送过的文章出题，你逐题看过、选用后才会变成答题活动。建议等大家读完再开始答题。").font(.subheadline).foregroundStyle(Color.inkSoft)
            if let m = maker {
                if let t = m.trouble { Notice(icon: "exclamationmark.circle", text: t + (m.paused == nil ? "" : "。处理好以后，在没出成的那份里点“重新出题”继续")) } else { Text("今天已调用 AI \(m.used ?? 0) / \(m.daily ?? 0) 次，每篇文章一次").font(.footnote).foregroundStyle(Color.inkSoft) }
                if let xs = m.items, !xs.isEmpty {
                    RowList(data: xs) { x in
                        NavigationLink(value: Route.quizSet(x.id)) {
                            HStack(spacing: 12) { VStack(alignment: .leading, spacing: 8) { RowText(title: x.title, note: x.progress); Tag(x.state.text, x.state.tone.color) }; Chevron() }
                        }
                        .buttonStyle(.row)
                    }
                } else if m.trouble == nil { ContentUnavailableView("还没有出过题", systemImage: "checklist", description: Text("点右上角，先选几篇大家学过的文章")).card() }
            } else if let error {
                ContentUnavailableView { Label("没有加载出来", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } } }
            } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
        }
        .navigationTitle("AI 出题").navigationBarTitleDisplayMode(.inline)
        .toolbar { if maker?.supported == true, maker?.enabled == true { ToolbarItem(placement: .topBarTrailing) { Button("出一份题", systemImage: "plus") { creating = true } } } }
        .refreshable { await load() }
        .onAppear { Task { await load() } }
        .sheet(isPresented: $creating) { if let maker { QuizOrderSheet(maker: maker) } }
    }
    private func load() async { do { maker = try await model.api.get("/learning-quiz-ai"); error = nil } catch { self.error = model.handle(error, quiet: maker == nil) } }
}

struct QuizOrderSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let maker: QuizMaker
    @State private var order = QuizOrder()
    @State private var sources: QuizSources?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("名称", text: $order.title)
                    Picker("每篇出几道", selection: $order.perArticle) { ForEach([1, 2, 3, 4, 5, 6, 8, 10], id: \.self) { Text("\($0) 道").tag($0) } }
                }
                Section("题型") { ForEach(QuizMaker.kinds, id: \.key) { k in check(k.name, on: order.kinds.contains(k.key)) { flip(\.kinds, k.key) } } }
                Section {
                    if let s = sources {
                        if s.items.isEmpty { Text("还没有推送过文章，推送以后才能出题").foregroundStyle(.secondary) }
                        ForEach(s.items) { x in
                            check(x.title, note: "\(PushDay.name(x.day)) · \(x.readCount ?? 0) / \(s.members) 人读完" + ((x.questions ?? 0) > 0 ? " · 出过 \(x.questions!) 道" : ""), on: order.issues.contains(x.id)) {
                                if !order.issues.contains(x.id), order.issues.count >= 20 { model.toast = "一次最多选 20 篇" } else { flip(\.issues, x.id) }
                            }
                        }
                        if s.items.count < s.total { Button("更早的文章") { Task { await load() } }.disabled(busy) }
                    } else if error == nil { ProgressView().frame(maxWidth: .infinity) }
                } header: { Text("学过的文章") } footer: { Text("每道题都要能在文章里找到依据，找不到的会自动去掉，所以可能比要求的少。") }
                Section {
                    if let error { Text(error).foregroundStyle(Color.bad) }
                    Button { Task { await send() } } label: { Text("开始出题").font(.headline).frame(maxWidth: .infinity) }.disabled(busy || order.issues.isEmpty || order.kinds.isEmpty || order.title.trimmed.isEmpty || maker.trouble != nil)
                } footer: { Text(maker.trouble ?? maker.cost(order.issues.count)) }
            }
            .paper()
            .navigationTitle("出一份题").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } } }
        }
        .interactiveDismissDisabled(busy)
        .task { if sources == nil { await load() } }
    }
    private func check(_ title: String, note: String = "", on: Bool, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(spacing: 12) { Image(systemName: on ? "checkmark.circle.fill" : "circle").font(.title3).foregroundStyle(on ? Color.accentColor : Color.inkSoft); RowText(title: title, note: note) }
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
    private func flip<T: Equatable>(_ key: WritableKeyPath<QuizOrder, [T]>, _ v: T) { if order[keyPath: key].contains(v) { order[keyPath: key].removeAll { $0 == v } } else { order[keyPath: key].append(v) } }
    private func load() async {
        busy = true
        defer { busy = false }
        do {
            var r: QuizSources = try await model.api.get("/learning-quiz-ai/articles", query: ["offset": String(sources?.items.count ?? 0)])
            if let old = sources?.items { let had = Set(old.map(\.id)); r.items = old + r.items.filter { !had.contains($0.id) } } else if let day = r.items.first?.day { order.title = QuizMaker.title(day) }
            sources = r; error = nil
        } catch { self.error = model.handle(error, quiet: true) }
    }
    private func send() async {
        guard !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        var o = order
        o.title = String(o.title.trimmed.prefix(100)); o.kinds = QuizMaker.kinds.map(\.key).filter(order.kinds.contains)
        do { try await model.api.write("POST", "/learning-quiz-ai", o) } catch { self.error = model.handle(error, quiet: true); return }
        model.toast = "已开始出题，每篇一般一分钟内完成"
        dismiss()
        model.paths[.review, default: []].append(.quizSet(o.setId))
    }
}

/// 逐题看：题干、选项、答案、解析和原文依据，勾选后导入为答题草稿。
struct QuizSetView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: String
    @State private var item: QuizMaker.Batch?
    @State private var error: String?
    @State private var picks = QuizPicks()
    @State private var fixing: Fixing?
    @State private var name = ""
    @State private var busy = false
    @State private var asking: Ask?
    @State private var editing = false
    private enum Ask { case retry, drop }
    private struct Fixing: Identifiable { var form: QuestionForm, source: QuizMaker.Question?, no: Int; var id: UUID { form.id } }
    private var key: String { "quizpicks:\(id)" }

    var body: some View {
        ZStack {
            if let x = item { page(x) } else {
                Backdrop()
                if let error { ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } }.buttonStyle(.glassProminent) } } else { ProgressView().controlSize(.large) }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .task { // 正在出题时隔一会儿看一次
            repeat { await load(); do { try await Task.sleep(for: .seconds(10)) } catch { return } } while (item?.waiting ?? 0) > 0
        }
        .confirmationDialog(asking == .drop ? "删除这次出的题？" : "重新出题？", isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), titleVisibility: .visible, presenting: asking) { a in
            if a == .drop { Button("删除", role: .destructive) { Task { if await act({ try await model.api.write("DELETE", "/learning-quiz-ai/\(id)"); return "已删除" }) { model.keep(nil as QuizPicks?, form: key); dismiss() } } } } else { Button("重新出题") { Task { _ = await act { try await model.api.write("POST", "/learning-quiz-ai/\(id)/retry"); return "已重新排队" }; await load() } } }
        } message: { a in Text(a == .drop ? "题目会一起删除，不能恢复。" : "没有出成的 \(item?.failed ?? 0) 篇会重新出题，每篇再调用一次 AI。") }
        .fullScreenCover(isPresented: $editing, onDismiss: { Task { await load() } }) { if let q = item?.quiz { QuizEditor(target: .quiz(q.id, content: nil)) { _ in } } }
        .sheet(item: $fixing) { f in OwnQuestionSheet(form: f.form, no: f.no) { picks.put($0, f.source) } }
        .onChange(of: picks) { if item != nil { model.keep(picks == QuizPicks() ? nil : picks, form: key) } }
    }

    private func page(_ x: QuizMaker.Batch) -> some View {
        let all = x.all, open = x.quiz == nil, rows = picks.rows(all), at = Dictionary(uniqueKeysWithValues: rows.enumerated().map { ($1.id, ($1, $0 + 1)) }), n = picks.used(all).count, own = rows.filter { $0.source == nil }
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                Text(x.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
                Text([x.progress, x.readers].compactMap(\.self).joined(separator: "\n")).font(.subheadline).foregroundStyle(Color.inkSoft)
                if let q = x.quiz {
                    let mine = q.creatorId == model.user?.id, draft = q.status == "draft"
                    Notice(icon: "checkmark.circle", text: "已导入答题活动“\(q.title)”" + (!draft ? "" : mine ? "，还没有开始" : "，只有导入的人能编辑和开始") + "。下面是导入前的内容，以答题活动里的为准", tint: .good)
                    if draft, mine { Button { editing = true } label: { Text("去编辑和开始").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large) }
                } else if x.failed > 0 {
                    Notice(icon: "xmark.octagon", text: "\(x.failed) 篇没有出成", tint: .bad)
                    Button { asking = .retry } label: { Text("重新出题").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large).disabled(busy)
                }
                ForEach(x.parts ?? []) { p in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(p.title).font(.headline)
                        Text(p.said + ((p.rejected ?? []).isEmpty ? "" : "（\(p.rejected!.joined(separator: "、"))）")).font(.footnote).foregroundStyle(p.isBad ? Color.bad : .inkSoft)
                        if p.withdrawn == true { Text("这篇文章已经撤下，题目请谨慎使用").font(.footnote).foregroundStyle(Color.bad) }
                    }
                    .padding(.top, 10).padding(.horizontal, 4)
                    ForEach(p.questions) { if let (r, no) = at[String($0.id)] { card(r, no, open: open) } }
                }
                if !own.isEmpty { Text("自己加的题").font(.headline).padding(.top, 10).padding(.horizontal, 4); ForEach(own) { card($0, at[$0.id]?.1 ?? 0, open: open) } }
                if open { Button { fixing = Fixing(form: QuestionForm(.singleChoice), source: nil, no: 0) } label: { Label("加一道题", systemImage: "plus").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large) }
                if open, !rows.isEmpty {
                    VStack(alignment: .leading, spacing: 8) { Text("答题活动名称").font(.subheadline).foregroundStyle(Color.inkSoft); TextField("名称", text: $name).font(.body.weight(.semibold)) }.card(padding: 16).padding(.top, 10)
                }
            }
            .page()
        }
        .background(Backdrop())
        .refreshable { await load() }
        .toolbar { if open { ToolbarItem(placement: .topBarTrailing) { Menu("更多", systemImage: "ellipsis") { Button("删除这次出的题", systemImage: "trash", role: .destructive) { asking = .drop } } } } }
        .safeAreaBar(edge: .bottom) {
            if open, !rows.isEmpty {
                VStack(spacing: 6) {
                    Text("选用 \(n) 道，每道 10 分").font(.footnote).foregroundStyle(Color.inkSoft)
                    Button { Task { await use(all) } } label: { Text("导入为草稿").font(.headline).frame(maxWidth: .infinity, minHeight: 30) }.buttonStyle(.glassProminent).controlSize(.large).disabled(busy || n == 0 || name.trimmed.isEmpty)
                }
                .padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
            }
        }
    }

    private func card(_ r: QuizPicks.Row, _ no: Int, open: Bool) -> some View {
        let on = !picks.off.contains(r.id), q = r.form.own()
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("\(no). \(QuizMaker.kind(q.kind))").font(.footnote).foregroundStyle(Color.inkSoft)
                if r.edited { Text("已修改").font(.footnote.weight(.semibold)).foregroundStyle(Color.accentColor) }
                Spacer()
                if open { Button(on ? "已选用" : "不用", systemImage: on ? "checkmark.circle.fill" : "circle") { picks.flip(r.id) }.font(.subheadline).tint(on ? .accentColor : .inkSoft).accessibilityLabel("第 \(no) 题，\(on ? "已选用" : "不用")") }
            }
            Group {
                Text(q.prompt).font(.body.weight(.semibold))
                ForEach(Array(q.options.enumerated()), id: \.offset) { i, o in
                    let yes = q.answers.contains(o)
                    HStack(alignment: .firstTextBaseline, spacing: 10) { Text(String(UnicodeScalar(UInt8(65 + i)))).foregroundStyle(Color.inkSoft); Text(o).fontWeight(yes ? .semibold : .regular).frame(maxWidth: .infinity, alignment: .leading); if yes { Image(systemName: "checkmark").accessibilityLabel("正确答案") } }.foregroundStyle(yes ? Color.good : .primary)
                }
                if q.options.isEmpty { LabeledText("参考答案", q.answers.joined(separator: "、")) }
                if let e = r.source?.explanation?.nilIfBlank { LabeledText("解析", e) }
                if let e = r.source?.evidence?.nilIfBlank { LabeledText("依据", e) }
                if r.edited { Text("解析和依据是按 AI 的原题写的").font(.footnote).foregroundStyle(Color.inkSoft) }
            }
            .opacity(on || !open ? 1 : 0.45)
            if open {
                HStack(spacing: 22) {
                    Button("修改") { fixing = Fixing(form: r.form, source: r.source, no: no) }.accessibilityLabel("修改第 \(no) 题")
                    if r.edited { Button("还原") { picks.edits[r.id] = nil } }
                    if r.source == nil { Button("删除", role: .destructive) { picks.remove(r.id) } }
                }
                .font(.subheadline.weight(.medium)).buttonStyle(.borderless)
            }
        }
        .card(padding: 18)
    }

    private func load() async {
        do { let x: QuizMaker.Batch = try await model.api.get("/learning-quiz-ai/\(id)"); if item == nil { name = x.title; picks = model.form(key) ?? QuizPicks() }; item = x; error = nil } catch { self.error = model.handle(error, quiet: item == nil) }
    }
    private func act(_ job: () async throws -> String) async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        do { model.toast = try await job(); return true } catch { model.handle(error); return false }
    }
    private func use(_ all: [QuizMaker.Question]) async {
        struct Body: Encodable { let title: String, questions: [QuizPicks.Item] }
        let b = Body(title: String(name.trimmed.prefix(200)), questions: picks.items(all))
        _ = await act { try await model.api.write("POST", "/learning-quiz-ai/\(id)/use", b); return "已导入为草稿，开始之前其他人看不到" }
        await load(); await model.refresh(quiet: true)
    }
}

/// 改一道题或加一道题；点保存才生效。
private struct OwnQuestionSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var form: QuestionForm
    let no: Int
    let save: (QuestionForm) -> Void
    var body: some View {
        NavigationStack {
            QuestionEditor(form: $form, old: false, no: no, count: no, own: true) { _ in save(form); dismiss() }
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } } }
        }
        .interactiveDismissDisabled()
    }
}
