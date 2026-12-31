import SwiftUI

/// 译文复核，只对管理员显示；真正的权限判断在服务端。
struct ReviewListView: View {
    @Environment(AppModel.self) private var model
    @State private var list: ReviewList?
    @State private var autoCount: Int?
    @State private var error: String?

    var body: some View {
        @Bindable var model = model
        let tab = model.reviewTab
        Page(spacing: 18) {
            Rows {
                NavigationLink(value: Route.steer) { HStack(spacing: 14) { Lead(icon: "calendar.badge.clock"); RowText(title: "学习安排", note: "每天推哪些板块、推哪些、每个板块往哪个方向"); Chevron() } }.buttonStyle(.plain)
                NavigationLink(value: Route.plan) { HStack(spacing: 14) { Lead(icon: "tray.full", tint: .inkSoft); RowText(title: "来源与备稿", note: "各网站的采集情况，准备中的文章"); Chevron() } }.buttonStyle(.plain)
            }
            SectionTitle("内容复核").padding(.top, 8)
            Picker("状态", selection: $model.reviewTab) {
                Text("待复核").tag("pending")
                if autoCount != nil { Text((autoCount ?? 0) > 0 ? "自动通过 \(autoCount!)" : "自动通过").tag("auto") }
                Text("已处理").tag("done"); Text("全部").tag("all")
            }.pickerStyle(.segmented)
            if let list {
                if !list.configured { ContentUnavailableView("内容复核还没有配置", systemImage: "gearshape", description: Text("需要系统管理员在服务器上设置")) }
                else if list.items.isEmpty { ContentUnavailableView(["done": "还没有处理过的内容", "auto": "没有自动通过的文章", "all": "还没有内容"][tab] ?? "都复核完了", systemImage: "checkmark.seal", description: Text(["pending": "有新的译文需要确认时会显示在这里", "auto": "在学习安排里设定门槛后，达到的译文会出现在这里"][tab] ?? "")) }
                else { RowList(data: list.items) { row($0) } }
            } else if let error { ContentUnavailableView("没有打开", systemImage: "exclamationmark.triangle", description: Text(error)) }
            else { ProgressView().frame(maxWidth: .infinity, minHeight: 240) }
        }
        .navigationTitle("管理")
        .onChange(of: tab) { list = nil }
        .task(id: tab) { await load() }
        .onAppear { if list != nil { Task { await load() } } }
        .onChange(of: model.reviewVersion) { Task { await load() } }
        .refreshable { await load() }
    }

    private func load() async {
        let tab = model.reviewTab
        do {
            let r: ReviewList = try await model.api.get("/content-review/items", query: ["status": tab])
            if !Task.isCancelled, tab == model.reviewTab { list = r; autoCount = r.autoCount; error = nil; model.pendingReviews = r.pendingCount }
        } catch { self.error = model.handle(error, quiet: list == nil) }
    }

    private func row(_ x: ReviewCard) -> some View {
        NavigationLink(value: Route.review(x.documentId)) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 8) {
                    RowText(title: x.title, detail: x.kind == .lesson ? "团队自编课程" : x.kind == .original ? "中文原文" : x.sourceTitle)
                    FlowTags {
                        if x.status != "review" { Tag(Gate.label(x.status), x.gateStatus == "ready" ? .good : ["blocked", "rejected"].contains(x.gateStatus) ? .bad : .inkSoft) }
                        if x.flagCount > 0 { Tag("\(x.flagCount) 处要核对", .accentColor) }
                        Tag("版本 \(x.translationVersion)")
                    }
                    if let r = x.review { Text("\(r.reviewer)，\(When.text(r.reviewedAt))").font(.footnote).foregroundStyle(Color.inkSoft) }
                }
                Chevron()
            }
        }
        .buttonStyle(.plain)
    }
}

struct ReviewDetailView: View {
    let id: Int
    @Environment(AppModel.self) private var model
    @State private var item: ReviewItem?
    @State private var error: String?
    @State private var draft = RevisionDraft()
    @State private var mode = "pair"
    @State private var editing: EditTarget?
    @State private var deciding: String?
    @State private var saving = false
    @State private var dropping = false
    @State private var cursor = -1

    enum EditTarget: Identifiable, Hashable {
        case title, section(Int), note(Int)
        var id: String { switch self { case .title: "t"; case .section(let n): "s\(n)"; case .note(let n): "n\(n)" } }
    }

    var body: some View {
        ZStack {
            if let item { detail(item) } else {
                Backdrop()
                if let error { ContentUnavailableView("没有打开", systemImage: "exclamationmark.triangle", description: Text(error)) } else { ProgressView().controlSize(.large) }
            }
        }
        .navigationBarTitleDisplayMode(.inline).toolbarVisibility(.hidden, for: .tabBar)
        .task(id: id) { await load() }
        .sheet(item: $editing) { t in if let item { EditSheet(item: item, target: t, draft: $draft) } }
        .sheet(item: Binding(get: { deciding.map { Kind(id: $0) } }, set: { deciding = $0?.id })) { k in
            if let item { DecisionSheet(item: item, allow: k.id == "allow") { await load(); Task { await model.refresh() } } }
        }
        .onChange(of: draft) { if let a = item?.auditId { model.save(draft, for: a) } }
    }
    private struct Kind: Identifiable { let id: String }

    private func load() async {
        do {
            while true {
                let x: ReviewItem = try await model.api.get("/content-review/items/\(id)")
                draft = x.isEditable ? model.revision(x.auditId!) : RevisionDraft()
                item = x; error = nil
                guard x.gateStatus == "audit_required" else { return }
                try await Task.sleep(for: .seconds(8)) // 自动检查约一分钟，完成后页面自动更新
            }
        } catch { self.error = model.handle(error, quiet: item == nil) }
    }

    private func detail(_ x: ReviewItem) -> some View {
        let flagged = x.sections.filter { !$0.flags.isEmpty }.map(\.no)
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    header(x)
                    if x.kind == .translation { Picker("显示", selection: $mode) { Text("对照").tag("pair"); Text("译文").tag("zh"); Text("原文").tag("en") }.pickerStyle(.segmented) }
                    ForEach(x.sections) { s in section(x, s).id(s.no) }
                    notes(x)
                }
                .page()
            }
            .background(Backdrop())
            .toolbar {
                if !flagged.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("\(flagged.count) 处标记", systemImage: "flag") { cursor = (cursor + 1) % flagged.count; withAnimation { proxy.scrollTo(flagged[cursor], anchor: .top) } }.labelStyle(.titleAndIcon)
                    }
                }
            }
            .safeAreaBar(edge: .bottom) { bar(x) }
        }
    }

    @ViewBuilder private func header(_ x: ReviewItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Tag(Gate.label(x.status), x.gateStatus == "ready" ? .good : ["blocked", "rejected"].contains(x.gateStatus) ? .bad : .accentColor)
            Text(draft.sections[0] ?? x.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
            if x.isEditable { Button("修改标题", systemImage: "pencil") { editing = .title }.font(.subheadline) }
            Text(x.kind == .lesson ? "团队自编课程" : x.kind == .original ? "中文原文，未翻译" : x.sourceTitle).font(.subheadline).foregroundStyle(Color.inkSoft)
            Text([x.kind == .lesson ? nil : x.sourceAuthor?.nilIfBlank, "版本 \(x.translationVersion)", x.revisedBy.map { "\($0) 修改" }].compactMap(\.self).joined(separator: " · ")).font(.footnote).foregroundStyle(Color.inkSoft)
            if let u = x.sourceUrl?.webURL { Link(destination: u) { Label("查看原文", systemImage: "safari") }.font(.subheadline) }
        }
        if let r = x.review { Notice(icon: r.allowed ? "checkmark.circle.fill" : "xmark.circle.fill", text: "\(r.reviewer) \(r.allowed ? "已通过" : "已退回")，\(When.text(r.reviewedAt))\n\(r.reason)", tint: r.allowed ? .good : .bad) }
        if x.gateStatus == "ready", x.review != nil, x.isEditable { Notice(icon: "pencil", text: "已经通过的译文也可以再改。改完要重新复核，通过之前读者看到的还是这一版。", tint: .inkSoft) }
        if !x.errors.isEmpty { Notice(icon: "xmark.octagon", text: "自动检查发现错误，不能直接通过。请修改标出的段落，或退回重新翻译。", tint: .bad) }
        if x.gateStatus == "audit_required" { Notice(icon: "hourglass", text: "正在自动检查，约一分钟后可以复核，页面会自动更新。") }
        if x.gateStatus == "stale_source" { Notice(icon: "arrow.triangle.2.circlepath", text: x.isStale ? "原文已经更新，这份自动通过的旧译文仍可能在读者那里。需要的话可以退回，会马上撤下。" : "原文已经更新，这份译文不再需要复核。") }
        if x.isPassed, let a = x.autoPass { Notice(icon: "checkmark.circle", text: "已自动通过，\(When.text(a.passedAt))\n评分 \((a.score ?? 0).points)（门槛 \((a.minScore ?? 0).points)），自动检查标出 \(a.marks ?? 0) 处。还没有人看过；发现问题可以修改，或直接退回，已经推送的会马上撤下。", tint: .good) }
        ForEach(x.siblings ?? [], id: \.documentId) { s in
            NavigationLink(value: Route.review(s.documentId)) { Notice(icon: "doc.on.doc", text: "同一篇文章还有译文 \(s.translationVersion)（\(Gate.label(s.gateStatus))），两份分别复核，点按查看", tint: .inkSoft) }.buttonStyle(.plain)
        }
        if let next = x.supersededBy { NavigationLink(value: Route.review(next)) { Notice(icon: "arrow.right.circle", text: "这一版已被修改，点按查看最新版") }.buttonStyle(.plain) }
        ForEach((x.errors + x.flags).filter { $0.section == nil && !(x.kind != .translation && $0.code == "HUMAN_REVIEW") }, id: \.self) { Notice(icon: "flag", text: "\($0.label)：\($0.hint)") }
    }

    private func terms(_ x: ReviewItem) -> [TermNote] { x.termNotes.enumerated().map { draft.notes[$0] ?? $1 } }

    private func section(_ x: ReviewItem, _ s: ReviewItem.Section) -> some View {
        let solo = x.kind != .translation // 只有一份中文正文
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Text("\(s.no)").monospacedDigit()
                if s.isSame, x.kind == .translation { Text("与原文一致") }
                if draft.sections[s.no] != nil { Tag("已修改", .good) }
                ForEach(Array(Set(s.flags.map(\.label))).sorted(), id: \.self) { Tag($0, .accentColor) }
            }
            .font(.footnote).foregroundStyle(Color.inkSoft)
            if solo || mode != "en" || s.isSame { MarkdownView(draft.sections[s.no] ?? s.target, notes: terms(x)) }
            if !solo, mode != "zh", !s.isSame { if mode == "pair" { Divider() }; MarkdownView(s.source, soft: mode == "pair", notes: terms(x), english: true) }
            ForEach(s.flags, id: \.self) { Text($0.hint).font(.footnote).foregroundStyle(Color.accentColor) }
            if x.isEditable, solo || mode != "en", x.kind == .lesson || !(s.isSame && s.isCode) { Button("修改这一段", systemImage: "pencil") { editing = .section(s.no) }.font(.subheadline) }
        }
        .card(padding: 18)
        .overlay { if !s.flags.isEmpty { RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(Color.accentColor, lineWidth: 1.5) } }
    }

    @ViewBuilder private func notes(_ x: ReviewItem) -> some View {
        if !x.termNotes.isEmpty {
            SectionTitle("术语注释") { Text("编辑加注，非原文").foregroundStyle(Color.inkSoft) }.padding(.top, 12)
            VStack(spacing: 0) {
                ForEach(Array(x.termNotes.enumerated()), id: \.offset) { i, t in
                    let v = draft.notes[i] ?? t
                    Button { editing = .note(i) } label: {
                        HStack {
                            RowText(title: v.zh, note: t.en, detail: v.note.nilIfBlank ?? "暂无注释")
                            if draft.notes[i] != nil { Tag("已修改", .good) } else if t.origin == "ai" { Tag("AI 生成") }
                        }
                        .padding(16).contentShape(.rect)
                    }
                    .buttonStyle(.plain).disabled(!x.isEditable)
                    if i < x.termNotes.count - 1 { Divider().padding(.leading, 16) }
                }
            }
            .card()
        }
    }

    @ViewBuilder private func bar(_ x: ReviewItem) -> some View {
        if draft.count > 0 || x.canReject {
            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 12) {
                    if draft.count > 0 {
                        Button { dropping = true } label: { Text("放弃").frame(minHeight: 30) }.buttonStyle(.glass)
                            .confirmationDialog("放弃修改？", isPresented: $dropping, titleVisibility: .visible) { Button("放弃 \(draft.count) 处修改", role: .destructive) { draft = RevisionDraft() } }
                        Button { Task { await save(x) } } label: { Group { if saving { ProgressView() } else { Text("保存 \(draft.count) 处修改") } }.frame(maxWidth: .infinity, minHeight: 30) }.buttonStyle(.glassProminent).disabled(saving)
                    } else {
                        Button { deciding = "reject" } label: { Text("退回").foregroundStyle(Color.bad).frame(maxWidth: .infinity, minHeight: 30) }.buttonStyle(.glass)
                        if x.isPending { Button { deciding = "allow" } label: { Text("通过").frame(maxWidth: .infinity, minHeight: 30) }.buttonStyle(.glassProminent) }
                    }
                }
                .font(.headline).controlSize(.large)
            }
            .padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
        }
    }

    private func save(_ x: ReviewItem) async {
        guard let audit = x.auditId, !saving else { return }
        struct Edit: Encodable { let no: Int; let text: String }
        struct Note: Encodable { let en: String; let zh: String; let note: String }
        struct Body: Encodable { let title: String?; let edits: [Edit]; let notes: [Note]? }
        struct Reply: Decodable { let message: String; let documentId: Int? }
        saving = true
        defer { saving = false }
        let body = Body(title: draft.sections[0], edits: draft.sections.filter { $0.key > 0 }.sorted { $0.key < $1.key }.map { Edit(no: $0.key, text: $0.value) },
                        notes: draft.notes.isEmpty ? nil : x.termNotes.enumerated().map { i, t in let v = draft.notes[i] ?? t; return Note(en: t.en, zh: v.zh, note: v.note) })
        do {
            let r: Reply = try await model.api.post("/content-review/audits/\(audit)/revision", body)
            draft = RevisionDraft()
            model.toast = r.message
            if let next = r.documentId { model.paths[.review] = [.review(next)] } else { await load() }
        } catch { model.handle(error) }
    }
}

private struct EditSheet: View {
    @Environment(\.dismiss) private var dismiss
    let item: ReviewItem
    let target: ReviewDetailView.EditTarget
    @Binding var draft: RevisionDraft
    @State private var text = ""
    @State private var term = ""
    @State private var error: String?

    private var note: TermNote? { if case .note(let i) = target { item.termNotes[i] } else { nil } }
    private var section: ReviewItem.Section? { if case .section(let n) = target { item.sections.first { $0.no == n } } else { nil } }

    var body: some View {
        NavigationStack {
            Form {
                if let note {
                    Section(note.en) { TextField("译法", text: $term); TextField("注释", text: $text, axis: .vertical).lineLimit(4...10) }
                    Section {} footer: { Text("改译法不会自动替换正文，正文里的词要逐段修改。") }
                } else {
                    if item.kind == .translation { Section("原文") { MarkdownView(section?.source ?? item.sourceTitle, soft: true).font(.subheadline) } }
                    Section { TextField("译文", text: $text, axis: .vertical).lineLimit(4...30) } header: { Text(item.kind == .translation ? "译文" : "正文") } footer: { if section != nil { Text("星号、反引号和方括号是排版标记，请保留原有的数量和链接地址。") } }
                }
                if let error { Text(error).foregroundStyle(Color.bad) }
            }
            .paper()
            .navigationTitle(note != nil ? "修改术语注释" : section.map { "修改第 \($0.no) 段" } ?? "修改标题").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("完成", systemImage: "checkmark", action: keep) }
            }
        }
        .onAppear {
            switch target {
            case .title: text = draft.sections[0] ?? item.title
            case .section(let n): text = draft.sections[n] ?? section?.target.replacing(/\s+$/, with: "") ?? ""
            case .note(let i): let v = draft.notes[i] ?? item.termNotes[i]; term = v.zh; text = v.note
            }
        }
    }

    private func keep() {
        switch target {
        case .note(let i):
            guard let zh = term.nilIfBlank?.trimmed else { error = "译法不能为空"; return }
            guard zh.count <= 40, text.trimmed.count <= 300 else { error = "译法最多 40 字，注释最多 300 字"; return }
            var v = item.termNotes[i]
            let same = v.zh == zh && v.note == text.trimmed
            v.zh = zh; v.note = text.trimmed
            draft.notes[i] = same ? nil : v
        case .title:
            let t = text.trimmed.replacing(/\s+/, with: " ")
            guard !t.isEmpty, t.count <= 300 else { error = t.isEmpty ? "标题不能为空" : "标题最多 300 字"; return }
            draft.sections[0] = t == item.title ? nil : t
        case .section(let n):
            let t = text.replacing(/\s+$/, with: "")
            guard !t.trimmed.isEmpty else { error = "译文不能为空"; return }
            draft.sections[n] = t == section?.target.replacing(/\s+$/, with: "") ? nil : t
        }
        dismiss()
    }
}

private struct DecisionSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let item: ReviewItem
    let allow: Bool
    let done: () async -> Void
    @State private var reason = ""
    @State private var error: String?
    @State private var sending = false
    private var common: [String] {
        if item.kind == .lesson { return allow ? ["内容准确，适合当前基础", "例子贴近我们的工作"] : ["难度不合适", "例子需要修改", "有内容写错"] }
        if item.kind == .original { return allow ? ["内容准确，适合推送", "适合当前基础"] : ["难度不合适", "内容过时", "有内容写错"] }
        return allow ? ["已对照原文，译文准确", "标记处与原文意思一致", "用词与团队习惯一致"] : ["有漏译", "意思与原文不符", "术语不正确", "语句不通顺", "语气比原文绝对"]
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(common, id: \.self) { t in
                        let on = parts.contains(t)
                        Button { reason = (on ? parts.filter { $0 != t } : parts + [t]).joined(separator: "；") } label: {
                            HStack { Text(t).foregroundStyle(Color.primary); Spacer(); if on { Image(systemName: "checkmark").fontWeight(.semibold) } }
                        }
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                    TextField("也可以自己写", text: $reason, axis: .vertical).lineLimit(2...6)
                } header: { Text(allow ? "通过的依据（必填）" : "退回的原因（必填）") } footer: {
                    Text((allow ? "通过后进入每日文章的排期，到时会发布给团队。" : "退回后\(item.kind.thing)不会被使用\(item.autoPass == nil ? "" : "，已经推送的会马上撤下")。") + "结论保存后不能修改。")
                }
                if let error { Text(error).foregroundStyle(Color.bad) }
                Section {
                    Button(role: allow ? nil : .destructive) { Task { await send() } } label: { Text(sending ? "正在保存" : allow ? "确认通过" : "确认退回").font(.headline).frame(maxWidth: .infinity) }
                        .disabled(sending || reason.trimmed.count < 2)
                }
            }
            .paper()
            .navigationTitle((allow ? "通过" : "退回") + item.kind.thing).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } } }
        }
        .interactiveDismissDisabled(sending)
    }
    private var parts: [String] { reason.components(separatedBy: "；").filter { !$0.trimmed.isEmpty } }

    private func send() async {
        guard let audit = item.auditId, !sending else { return }
        struct Body: Encodable { let decision: String; let reason: String }
        struct Reply: Decodable { let message: String }
        sending = true; error = nil
        do {
            let r: Reply = try await model.api.post("/content-review/audits/\(audit)/decision", Body(decision: allow ? "allow" : "reject", reason: String(reason.trimmed.prefix(1000))))
            await done() // 先更新页面再收起，避免又看到“通过”按钮
            model.toast = r.message
            dismiss()
        } catch { self.error = model.handle(error, quiet: true); sending = false }
    }
}
