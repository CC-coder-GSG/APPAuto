import SwiftUI

/// 难度点：五个里亮几个。
struct LevelDots: View {
    let level: Int?
    var body: some View {
        HStack(spacing: 3) { ForEach(Level5.all, id: \.self) { i in Circle().fill(i <= (level ?? 0) ? Color.accentColor : Color.inkSoft.opacity(0.28)).frame(width: 6, height: 6) } }.accessibilityHidden(true)
    }
}

struct StageTag: View {
    let stage: String?
    var auto = false
    var body: some View {
        if stage == "ready", auto { Tag("自动通过", .good) } else { Tag(Stage.label(stage), stage == "ready" ? .good : stage == "review" ? .accentColor : stage == "blocked" ? .bad : .inkSoft) }
    }
}

/// 右侧带当前值的选择行。
struct PickRow<V: Hashable>: View {
    let title: String
    var hint = ""
    let items: [(V, String)]
    @Binding var value: V
    var body: some View {
        HStack {
            if hint.isEmpty { RowText(title: title) } else { Head(title, hint).fontWeight(.semibold).frame(maxWidth: .infinity, alignment: .leading) }
            Picker(title, selection: $value) { ForEach(items, id: \.0) { Text($0.1).tag($0.0) } }.labelsHidden().tint(.accentColor).padding(.trailing, -10)
        }
    }
}

/// 白色圆角卡片里的几行，行间细线。
struct Rows<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(spacing: 0) {
            Group(subviews: content) { rows in
                ForEach(rows) { r in
                    r.padding(.horizontal, 16).padding(.vertical, 13).frame(maxWidth: .infinity, minHeight: 58, alignment: .leading).contentShape(.rect)
                    if r.id != rows.last?.id { Divider().padding(.leading, 16) }
                }
            }
        }
        .card()
    }
}

/// 学习安排各页的外层：没有数据时先取，不支持时说明原因。
struct SteerGate<Content: View>: View {
    @Environment(AppModel.self) private var model
    @ViewBuilder let content: (Steer) -> Content
    var body: some View {
        if let s = model.steer {
            if s.supported { content(s) } else {
                ZStack { Backdrop(); ContentUnavailableView(s.configured ? "QA Learn 还没有升级到支持学习安排的版本" : "还没有配置 QA Learn", systemImage: "gearshape") }
            }
        } else { Loader { try await model.loadSteer() } content: { _ in Color.clear } }
    }
}

extension Steer {
    func facts(_ x: SteerItem, topic withTopic: Bool = false) -> String {
        [Level5.name(x.level), withTopic ? topic(x.topicId)?.name : nil, direction(x), x.source, x.minutes.map { "约\u{a0}\(Int($0))\u{a0}分钟" }].compactMap { $0?.nilIfBlank }.joined(separator: " · ")
    }
}

/// 总开关：先说清后果，确认了才拨。
struct PowerToggle: View {
    @Environment(AppModel.self) private var model
    let title: String, name: String, on: Bool
    let power: (Bool) -> Power
    var done: () async -> Void = {}
    @State private var asking = false
    @State private var busy = false
    var body: some View {
        let p = power(!on)
        Toggle(title, isOn: Binding(get: { on }, set: { _ in asking = true })).fontWeight(.semibold).disabled(busy)
            .confirmationDialog(p.title, isPresented: $asking, titleVisibility: .visible) {
                Button(on ? "关闭" : "打开") { let to = !on; busy = true; Task { if await model.turn(name, to) { await done() }; busy = false } }
            } message: { Text(p.text) }
    }
}

struct SteerView: View {
    @Environment(AppModel.self) private var model
    @State private var editingAuto = false

    var body: some View {
        SteerGate { s in
            Page(spacing: 24) {
                figures(s)
                settings(s)
                if let days = s.calendar, !days.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle("推送日历", tip: "点某一天可以单独安排。")
                        PushCalendar(days: days)
                    }
                }
                if let gaps = s.gaps, !gaps.isEmpty { preparing(s, gaps) }
                queue(s)
                VStack(alignment: .leading, spacing: 12) {
                    SectionTitle("挑选文章")
                    RowList(data: s.topics ?? []) { t in
                        NavigationLink(value: Route.steerTopic(t.id)) {
                            HStack(spacing: 12) { RowText(title: t.name, note: s.way(t)); Text(!t.active ? "已暂停" : s.isShelf(t.id) ? "\(s.books?.count ?? 0) 本" : t.total > 0 ? "\(t.fit) 篇" : "暂无").font(.subheadline).foregroundStyle(Color.inkSoft).monospacedDigit(); Chevron() }
                        }
                        .buttonStyle(.row)
                    }
                }
            }
            .refreshable { await reload() }
            .sheet(isPresented: $editingAuto) { if s.auto != nil { SteerAutoSheet() } }
        }
        .titled("学习安排", model.steer.map { $0.enabled == true } ?? true ? nil : "每日推送还没有开启，可以先排好顺序，系统会照常翻译。")
        .onAppear { if model.steer != nil { Task { await reload() } } }
    }
    private func reload() async { do { try await model.loadSteer() } catch { model.handle(error) } }

    private func figures(_ s: Steer) -> some View {
        let q = s.queue ?? [], n = { (k: Set<String>) in q.count { k.contains($0.stage ?? "") } }, wait = n(["review", "blocked"])
        return HStack(spacing: 10) {
            figure(s.enabled == true ? s.publishAt ?? "" : "未开启", s.enabled == true ? s.nextDay.flatMap { PushDay.parts($0.day) }.map { "下次 \($0.month)月\($0.day)日" } ?? "推送时间" : "每日推送")
            figure("\(n(["ready"]))", "篇可发布")
            if wait > 0 { Button { model.paths[.review] = [] } label: { figure("\(wait)", "篇等你复核", .accentColor) }.buttonStyle(.plain) } else { figure("\(n(["checking", "translating", "queued"]))", "篇在翻译") }
        }
    }
    private func figure(_ big: String, _ small: String, _ tint: Color = .primary) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(big).font(.title2.bold()).monospacedDigit().foregroundStyle(tint).lineLimit(1).minimumScaleFactor(0.6); Text(small).font(.footnote).foregroundStyle(tint == .primary ? Color.inkSoft : tint) }
            .card(padding: 14).accessibilityElement(children: .combine)
    }

    private func settings(_ s: Steer) -> some View {
        Rows {
            if s.late != nil { PowerToggle(title: "每日推送", name: "push", on: s.enabled == true, power: s.power) }
            if let auto = s.auto {
                if let week = s.week { NavigationLink(value: Route.steerWeek) { HStack { RowText(title: "每周安排", note: PushDay.text(week) + "，节假日不推"); Chevron() } }.buttonStyle(.row) }
                Button { editingAuto = true } label: { HStack { RowText(title: "自动通过", note: auto.now); Chevron() } }.buttonStyle(.row)
                if let n = auto.unseen, n > 0 { Button { model.reviewTab = "auto"; model.paths[.review] = [] } label: { HStack { RowText(title: "\(n) 篇自动通过的还没人看过"); Chevron() } }.buttonStyle(.row) }
            }
            if let x = s.similar {
                NavigationLink(value: Route.steerSimilar) { HStack { RowText(title: "疑似重复", note: x.trouble ?? x.rule); if x.pending > 0 { Text("\(x.pending) 组").font(.subheadline).foregroundStyle(Color.inkSoft) }; Chevron() } }.buttonStyle(.row)
            }
            if s.gaps != nil {
                NavigationLink(value: Route.steerPushed) { HStack { RowText(title: "推送过的文章"); Chevron() } }.buttonStyle(.row)
                NavigationLink(value: Route.quizSets) { HStack { RowText(title: "AI 出题"); Chevron() } }.buttonStyle(.row)
                NavigationLink(value: Route.books) { HStack { RowText(title: "书籍"); Chevron() } }.buttonStyle(.row)
            }
            if let g = s.grading {
                HStack {
                    RowText(title: "AI 分级", note: g.paused.map { "已暂停：\($0)" } ?? (g.waiting == 0 ? "全部完成" : g.enabled ? "还有 \(g.waiting) 篇在排队" : "还有 \(g.waiting) 篇，AI 分级未开启"))
                    Text("\(g.graded) / \(g.graded + g.waiting)").font(.subheadline).foregroundStyle(Color.inkSoft).monospacedDigit()
                }
            }
        }
    }

    private func preparing(_ s: Steer, _ gaps: [Steer.Gap]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("各板块准备情况", tip: "到推送时还没准备好的板块，当天就不推，其他板块照常。")
            RowList(data: gaps) { g in
                let row = HStack(spacing: 12) { RowText(title: s.topic(g.topicId)?.name ?? "", note: "\(PushDay.name(g.day))，\(g.why)"); Tag(g.label, g.isReady ? .good : .bad).fixedSize(); Chevron() }
                if g.reviewing > 0, !g.isReady { Button { model.paths[.review] = [] } label: { row }.buttonStyle(.row) } else { NavigationLink(value: Route.steerTopic(g.topicId)) { row }.buttonStyle(.row) }
            }
        }
    }

    @ViewBuilder private func queue(_ s: Steer) -> some View {
        let q = s.queue ?? []
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle("接下来推送") { Text("\(q.count) 篇").foregroundStyle(Color.inkSoft) }
            if q.isEmpty { ContentUnavailableView("还没有排任何文章", systemImage: "calendar", description: Text("从下面的板块里选一篇")).card() }
            ForEach(s.batches) { b in
                if s.calendar != nil {
                    HStack(spacing: 8) {
                        Text(b.day.map(PushDay.name) ?? "还没有排到日子").fontWeight(.semibold)
                        Text(b.day == nil ? "板块最近没有安排" : "\(b.items.count) 篇，约 \(b.minutes) 分钟" + (b.lack > 0 ? "，还差 \(b.lack) 篇" : "")).foregroundStyle(Color.inkSoft)
                    }
                    .font(.subheadline).padding(.horizontal, 4).padding(.top, 6)
                }
                Rows {
                    ForEach(b.groups) { g in
                        ForEach(Array(g.items.enumerated()), id: \.element.id) { i, x in
                            VStack(alignment: .leading, spacing: 8) { if i == 0, !g.name.isEmpty { Text(g.name).font(.footnote.weight(.semibold)).foregroundStyle(Color.accentColor) }; row(s, x, at: i) }
                        }
                    }
                }
            }
        }
    }

    private func row(_ s: Steer, _ x: SteerItem, at i: Int) -> some View {
        HStack(spacing: 6) {
            NavigationLink(value: Route.steerRead(x.articleId ?? 0)) {
                HStack(spacing: 12) {
                    Text("\(i + 1)").font(.headline).monospacedDigit().foregroundStyle(Color.inkSoft).frame(width: 38, height: 38).background(Color.sunken, in: .rect(cornerRadius: 12, style: .continuous))
                    VStack(alignment: .leading, spacing: 8) {
                        RowText(title: x.name, note: s.facts(x, topic: s.calendar == nil))
                        FlowTags { StageTag(stage: x.stage, auto: x.auto == true); Tag(x.pickedBy.map { "\($0) 指定" } ?? "系统自动选") }
                    }
                }
            }
            .buttonStyle(.rowBeside).simultaneousGesture(TapGesture().onEnded { model.reading = (s.queue ?? []).compactMap(\.articleId) })
            Menu {
                let mine = s.mates(x), k = mine.firstIndex(of: x.id ?? 0) ?? 0, last = mine.count - 1
                if k > 0 { Button("提前一篇", systemImage: "arrow.up") { move(s, x, to: k - 1) }; Button("这个板块里最先推", systemImage: "arrow.up.to.line") { move(s, x, to: 0) } }
                if k < last { Button("推后一篇", systemImage: "arrow.down") { move(s, x, to: k + 1) }; Button("这个板块里最后推", systemImage: "arrow.down.to.line") { move(s, x, to: last) } }
                Section("系统不会再自动选它，需要时可以重新指定") { Button("移出", systemImage: "minus.circle", role: .destructive) { drop(x) } }
            } label: { MoreIcon() }
            .accessibilityLabel("调整：\(x.name)").disabled(model.steerBusy)
        }
    }

    private func move(_ s: Steer, _ x: SteerItem, to: Int) {
        struct Body: Encodable { let ids: [Int], base: [Int] }
        let b = Body(ids: s.moved(x, to: to), base: (s.queue ?? []).compactMap(\.id))
        Task { await model.steerWrite { try await model.api.write("PUT", "/learning-steer/queue", b); return "顺序已更新" } }
    }
    private func drop(_ x: SteerItem) { Task { await model.dropFromQueue(x.id ?? 0) } }
}

struct MoreIcon: View {
    var body: some View { Image(systemName: "ellipsis").font(.body.weight(.semibold)).foregroundStyle(Color.inkSoft).frame(width: 44, height: 44).contentShape(.rect) }
}

/// 一行放不下时自动换行的标签。
struct FlowTags: Layout {
    var spacing: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { place(subviews, proposal.width ?? .infinity).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (i, p) in place(subviews, bounds.width).points.enumerated() { subviews[i].place(at: CGPoint(x: bounds.minX + p.x, y: bounds.minY + p.y), proposal: ProposedViewSize(width: min(bounds.width, subviews[i].sizeThatFits(.unspecified).width), height: nil)) }
    }
    private func place(_ s: Subviews, _ width: CGFloat) -> (points: [CGPoint], size: CGSize) {
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, most: CGFloat = 0, points: [CGPoint] = []
        for v in s {
            let w = min(width, v.sizeThatFits(.unspecified).width), h = v.sizeThatFits(ProposedViewSize(width: w, height: nil)).height
            if x > 0, x + w > width { x = 0; y += line + spacing; line = 0 }
            points.append(CGPoint(x: x, y: y)); x += w + spacing; line = max(line, h); most = max(most, x - spacing)
        }
        return (points, CGSize(width: most, height: y + line))
    }
}

// MARK: 推送日历

/// 五周日历：每格是日期和当天几篇，点进去按板块加减。
struct PushCalendar: View {
    let days: [Steer.Day]
    var body: some View {
        let lead = days.first.flatMap { PushDay.parts($0.day)?.weekday }.map { $0 - 1 } ?? 0
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5), count: 7), spacing: 6) {
            ForEach(PushDay.week, id: \.self) { Text($0).font(.footnote).foregroundStyle(Color.inkSoft).accessibilityHidden(true) }
            ForEach(0..<lead, id: \.self) { _ in Color.clear.frame(height: 1).accessibilityHidden(true) }
            ForEach(days) { x in NavigationLink(value: Route.steerDay(x.day)) { cell(x) }.buttonStyle(.plain) }
        }
        .card(padding: 12)
    }
    private func cell(_ x: Steer.Day) -> some View {
        let p = PushDay.parts(x.day), n = x.slots.total, first = x.id == days.first?.id
        return VStack(spacing: 1) {
            Text(first ? "今天" : p?.day == 1 ? "\(p?.month ?? 0)月1" : "\(p?.day ?? 0)").font(first || p?.day == 1 ? .footnote.weight(.bold) : .callout.weight(n > 0 ? .bold : .regular)).monospacedDigit().frame(height: 20)
            Text(n > 0 ? "\(n) 篇" : x.work ? "不推" : x.name ?? "不推").font(.caption2)
        }
        .lineLimit(1).minimumScaleFactor(0.6).foregroundStyle(n > 0 ? Color.accentColor : Color.inkSoft).frame(maxWidth: .infinity, minHeight: 52)
        .background(n > 0 ? Color.accentColor.opacity(0.12) : .clear, in: .rect(cornerRadius: 13, style: .continuous))
        .overlay { if x.own { RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(Color.accentColor, lineWidth: 1.5) } }
        .contentShape(.rect).accessibilityElement(children: .ignore).accessibilityLabel("\(PushDay.name(x.day))，\(n > 0 ? "\(n) 篇" : "不推")，\(x.why)").accessibilityAddTraits(.isButton)
    }
}

/// 各板块加减篇数。没有文章的板块加不了。
struct SlotRows: View {
    let steer: Steer
    @Binding var slots: Slots
    let hint: (Steer.Topic, Int) -> String
    var body: some View {
        Rows {
            ForEach(steer.topics ?? []) { t in
                let n = slots[topic: t.id], any = steer.stocked(t)
                HStack(spacing: 4) {
                    RowText(title: t.name, note: any ? hint(t, n) : "还没有文章")
                    button("minus", "\(t.name)减一篇", n > 0) { slots[topic: t.id] = n - 1 }
                    Text("\(n)").font(.title3.bold()).monospacedDigit().contentTransition(.numericText(value: Double(n))).frame(minWidth: 30).accessibilityLabel("\(t.name) \(n) 篇")
                    button("plus", "\(t.name)加一篇", n < Slots.topicMax && slots.total < Slots.dayMax && (any || n > 0)) { slots[topic: t.id] = n + 1 }
                }
            }
        }
        .animation(.snappy(duration: 0.2), value: slots)
    }
    private func button(_ icon: String, _ label: String, _ on: Bool, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { Image(systemName: icon).font(.body.weight(.semibold)).frame(width: 44, height: 44).background(Color.sunken, in: .rect(cornerRadius: 13, style: .continuous)) }
            .buttonStyle(.plain).disabled(!on).opacity(on ? 1 : 0.35).accessibilityLabel(label)
    }
}

/// 某一天：各板块几篇。改到一半被别人改过时不覆盖，先载入最新。
struct SteerDayView: View {
    @Environment(AppModel.self) private var model
    let day: String
    @State private var draft: Slots?
    @State private var version = ""

    var body: some View {
        SteerGate { s in
            if let x = s.calendar?.first(where: { $0.day == day }) { page(s, x) } else { ZStack { Backdrop(); ContentUnavailableView("这一天不在日历里", systemImage: "calendar") } }
        }
        .navigationTitle(PushDay.name(day)).navigationBarTitleDisplayMode(.inline)
    }
    private func page(_ s: Steer, _ x: Steer.Day) -> some View {
        let slots = draft ?? x.slots, dirty = draft != nil && draft != x.slots, moved = draft != nil && version != x.version, mine = (s.queue ?? []).filter { $0.day == day }, skipped = dirty ? [] : x.skipped(s.topics ?? [])
        return Page(spacing: 18) {
            Head(x.why + (x.own ? x.setBy.map { "，\($0) 设定" } ?? "" : "") + (x.done.total > 0 ? "。已经推了 \(x.done.total) 篇" : ""), x.done.total > 0 ? "减少篇数不会撤回已经推送的文章。" : nil).font(.footnote).foregroundStyle(Color.inkSoft).padding(.horizontal, 4)
            if !skipped.isEmpty {
                Notice(icon: "calendar.badge.exclamationmark", text: "到推送时间还没准备好，已跳过：\(skipped.joined(separator: "、"))。准备好以后可以补推。")
                Button { save(x.slots, x.version, said: "几分钟内会补推已准备好的文章") } label: { Text("现在补推").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large).disabled(model.steerBusy)
            }
            if moved { VStack(alignment: .leading, spacing: 10) { Text("你修改期间，别人改过这一天").foregroundStyle(Color.bad); Button("载入最新安排") { draft = nil } }.font(.subheadline).card(padding: 16) }
            SlotRows(steer: s, slots: Binding(get: { slots }, set: { if draft == nil { version = x.version }; draft = $0 })) { t, n in
                let have = mine.count { $0.topicId == t.id } + x.done[topic: t.id]
                if let c = x.closed?["\(t.id)"], !dirty { return "推了 \(c.sent) 篇" }
                return n > 0 && !dirty ? (have >= n ? "文章已排好" : s.isShelf(t.id) ? s.later(day) : "已排 \(have) 篇，还差 \(n - have) 篇") : s.stock(t)
            }
            .disabled(model.steerBusy)
            Text(slots.total == 0 ? "这天不推送" : "这天共 \(slots.total) 篇" + (slots.total >= Slots.dayMax ? "，最多 \(Slots.dayMax) 篇" : "")).font(.subheadline).foregroundStyle(Color.inkSoft).padding(.horizontal, 4)
            if !dirty {
                HStack(spacing: 12) {
                    if x.own { Button { save(nil, x.version) } label: { Text("恢复每周安排").frame(maxWidth: .infinity) } }
                    if slots.total > 0 { Button { save([:], x.version) } label: { Text("这天不推").frame(maxWidth: .infinity) } }
                }
                .buttonStyle(.glass).controlSize(.large).disabled(model.steerBusy)
            }
            if !mine.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    SectionTitle("这天的文章") { Text("\(mine.count) 篇").foregroundStyle(Color.inkSoft) }
                    Rows { ForEach(mine, id: \.id) { q in NavigationLink(value: Route.steerRead(q.articleId ?? 0)) { HStack { RowText(title: q.name, note: s.facts(q, topic: true)); Chevron() } }.buttonStyle(.row) } }
                }
            }
        }
        .refreshable { try? await model.loadSteer() }
        .navigationBarBackButtonHidden(dirty)
        .toolbar {
            if dirty {
                ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { draft = nil }.disabled(model.steerBusy) }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { save(slots, version) }.disabled(moved || model.steerBusy) }
            }
        }
    }
    /// slots 为空表示这天不推，nil 表示恢复每周安排。失败时改到一半的内容还在。
    private func save(_ slots: Slots?, _ version: String, said: String? = nil) {
        struct Body: Encodable { let slots: OrNull<Slots>, version: String }
        let b = Body(slots: OrNull(slots), version: version), day = day
        Task { if await model.steerWrite({ try await model.api.write("PUT", "/learning-steer/days/\(day)", b); return said ?? slots.map { $0.total > 0 ? "这天推 \($0.total) 篇，已保存" : "这天不推送" } ?? "已恢复每周安排" }) { draft = nil } }
    }
}

/// 每周安排：先选星期几，再按板块加减。
struct SteerWeekView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft: [String: Slots]?
    @State private var version = ""
    @State private var day = 1

    var body: some View {
        SteerGate { s in page(s, s.week ?? [:]) }
            .titled("每周安排", "法定节假日自动不推，单独安排过的日子不受影响。" + (model.steer?.weekSetBy.map { "现在的安排由 \($0) 设定。" } ?? ""))
    }
    private func page(_ s: Steer, _ saved: [String: Slots]) -> some View {
        let week = draft ?? saved, slots = week["\(day)"] ?? [:], dirty = week.filter { $0.value.total > 0 } != saved.filter { $0.value.total > 0 }, moved = draft != nil && version != s.weekVersion
        let put = { (w: [String: Slots]) in if draft == nil { version = s.weekVersion ?? "" }; draft = w }
        return Page(spacing: 18) {
            if moved { VStack(alignment: .leading, spacing: 10) { Text("你填写期间，别人改过每周安排").foregroundStyle(Color.bad); Button("载入最新安排") { draft = nil } }.font(.subheadline).card(padding: 16) }
            HStack(spacing: 6) {
                ForEach(1...7, id: \.self) { k in
                    let n = week["\(k)"]?.total ?? 0, on = k == day
                    Button { day = k } label: {
                        VStack(spacing: 2) { Text(PushDay.week[k - 1]).font(.subheadline).foregroundStyle(on ? Color.accentColor : Color.inkSoft); Text(n > 0 ? "\(n)" : "休").font(.title3.bold()).monospacedDigit() }
                            .frame(maxWidth: .infinity, minHeight: 64).background(on ? Color.accentColor.opacity(0.14) : Color.surface, in: .rect(cornerRadius: 16, style: .continuous))
                            .overlay { if on { RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.accentColor, lineWidth: 2) } }
                    }
                    .buttonStyle(.plain).accessibilityLabel("周\(PushDay.week[k - 1])，\(n > 0 ? "\(n) 篇" : "不推")").accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            SectionTitle("周\(PushDay.week[day - 1])") { Text(slots.total == 0 ? "不推送" : "共 \(slots.total) 篇" + (slots.total >= Slots.dayMax ? "，最多 \(Slots.dayMax) 篇" : "")).foregroundStyle(Color.inkSoft) }
            SlotRows(steer: s, slots: Binding(get: { slots }, set: { var w = week; w["\(day)"] = $0; put(w) })) { t, _ in s.stock(t) }.disabled(model.steerBusy)
            if slots.total > 0 { Button { var w = week; for k in 1...5 { w["\(k)"] = slots }; put(w); model.toast = "周一到周五已改成一样，保存后生效" } label: { Text("周一到周五都这样推").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large).disabled(model.steerBusy) }
        }
        .navigationBarBackButtonHidden(dirty)
        .toolbar {
            if dirty {
                ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { draft = nil }.disabled(model.steerBusy) }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { save(week) }.disabled(moved || model.steerBusy) }
            }
        }
    }
    private func save(_ week: [String: Slots]) {
        struct Body: Encodable { let week: [String: Slots], version: String }
        let b = Body(week: week, version: version)
        Task { if await model.steerWrite({ try await model.api.write("PUT", "/learning-steer/week", b); return "每周安排已保存" }) { draft = nil; dismiss() } }
    }
}

// MARK: 自动通过

struct SteerAutoSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var on = false
    @State private var score = 85
    @State private var marks = 0
    @State private var version: String?

    var body: some View {
        let s = model.steer, a = s?.auto, moved = version != nil && s?.version != version
        let can = (a?.pending ?? []).filter { $0.why == nil }, hit = can.filter { ($0.score ?? 0) >= Double(score) && ($0.marks ?? 0) <= marks }, miss = can.filter { !hit.contains($0) }, rest = (a?.pending.count ?? 0) - can.count
        NavigationStack {
            Form {
                if moved { Section { Text("你填写期间，别人改过门槛。请载入最新设置后再改。").foregroundStyle(Color.bad); Button("载入最新设置", action: load) } }
                Section {
                    TipToggle("达到门槛自动通过", "达到门槛的译文不用你复核，直接可以推送。关掉后，还没推送的会回到待复核。" + (a?.setBy.map { "现在的门槛由 \($0) 设定。" } ?? ""), isOn: $on)
                    Picker("文章评分", selection: $score) { ForEach(Array(Set([70, 75, 80, 85, 90, 95, score])).sorted(), id: \.self) { Text("\($0) 分以上").tag($0) } }.disabled(!on)
                    Picker("自动检查", selection: $marks) { ForEach(Array(Set([0, 1, 2, 3, 5, 10, marks])).sorted(), id: \.self) { Text($0 == 0 ? "一处都没有标出" : "最多标出 \($0) 处").tag($0) } }.disabled(!on)
                }
                Section {
                    if on { ForEach(hit, id: \.self, content: line); if !miss.isEmpty { DisclosureGroup("没达到的 \(miss.count) 篇") { ForEach(miss, id: \.self, content: line) } } }
                } header: {
                    Head(!on ? "关闭后每篇都等你复核" : hit.isEmpty ? "待复核的没有一篇达到" : "待复核的有 \(hit.count) 篇会直接通过", on && rest > 0 ? "另有 \(rest) 篇始终要你复核：自编课程、人工改过的和旧版本的译文。" : nil)
                }
            }
            .paper()
            .titled("自动通过", "评分评的是文章值不值得读，不代表译得准。自动检查能发现数字、代码、否定词这类差错，发现不了意思译错。\n\n自动通过的文章会向读者注明没有人工复核，你随时可以在内容复核里撤下。")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { Task { await save() } }.disabled(moved || model.steerBusy) }
            }
        }
        .onAppear { if version == nil { load() } }
    }
    private func line(_ x: Steer.Auto.Waiting) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(x.title); Text("评分 \((x.score ?? 0).points)，标出 \(x.marks ?? 0) 处").font(.footnote).foregroundStyle(.secondary) }
    }
    private func load() { guard let s = model.steer, let a = s.auto else { return }; on = a.score != nil; score = a.score ?? 85; marks = a.marks; version = s.version }
    private func save() async {
        struct Body: Encodable { let score: OrNull<Int>, marks: Int, version: String }
        let b = Body(score: OrNull(on ? score : nil), marks: marks, version: version ?? ""), on = on
        if await model.steerWrite({ try await model.api.write("PUT", "/learning-steer/auto", b); return on ? "门槛已保存，达到的译文会自动通过" : "已关闭自动通过，每篇都等你复核" }) { dismiss() }
    }
}

// MARK: 疑似重复

/// 两篇一组，留一篇或都留。
struct SteerSimilarView: View {
    @Environment(AppModel.self) private var model
    @State private var view = "pending"
    @State private var found: SimilarPage?
    @State private var error: String?
    @State private var editing = false
    @State private var more = false
    @State private var turn = 0 // 只认最后一次请求的结果

    var body: some View {
        SteerGate { s in
            if let x = s.similar { page(s, x) } else { ContentUnavailableView("QA Learn 还没有升级到支持查重的版本", systemImage: "doc.on.doc") }
        }
        .titled("疑似重复", "讲同一件事的留一篇就够。判断之前，系统不会把两篇都推出去。")
        .task(id: view) { found = nil; error = nil; await load() }
        .sheet(isPresented: $editing, onDismiss: { Task { await load() } }) { SteerSimilarSheet { view = "pending" } }
    }

    private func page(_ s: Steer, _ x: Steer.Similar) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                Rows {
                    Button { editing = true } label: { HStack { RowText(title: "门槛", note: x.rule); Chevron() } }.buttonStyle(.row)
                    if let bad = x.trouble { HStack { RowText(title: bad); Button("重新计算", action: retry).buttonStyle(.bordered).buttonBorderShape(.capsule).disabled(model.steerBusy) } } else if let p = x.progress { Text(p).font(.footnote).foregroundStyle(Color.inkSoft) }
                }
                Picker("疑似重复", selection: $view) { ForEach(x.views, id: \.key) { Text($0.name).tag($0.key) } }.pickerStyle(.segmented)
                if let error { ContentUnavailableView { Label("没有加载出来", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } } } }
                else if let f = found {
                    if f.items.isEmpty { ContentUnavailableView(x.none(view), systemImage: "doc.on.doc").card() }
                    ForEach(f.items) { pair(s, $0) }
                    if f.items.count < f.total { Button { Task { await load(more: true) } } label: { Text("再看 \(min(20, f.total - f.items.count)) 组").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large).disabled(more) }
                } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
            }
            .page()
        }
        .background(Backdrop())
        .refreshable { try? await model.loadSteer(); await load() }
        .onChange(of: x.threshold) { if !x.views.contains(where: { $0.key == view }) { view = "pending" } }
    }

    private func pair(_ s: Steer, _ p: SimilarPair) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text("相似度 \(p.similarity, format: .number.precision(.fractionLength(1)))%").font(.subheadline.weight(.semibold)).monospacedDigit().foregroundStyle(Color.accentColor)
                Spacer()
                if p.decision != nil { Text((p.isDuplicate ? "判为重复" : "两篇都留") + (p.decidedBy.map { "，\($0)" } ?? "")).font(.footnote).foregroundStyle(Color.inkSoft) }
            }
            side(s, p, p.a)
            Divider()
            side(s, p, p.b)
            if p.isHeld { Text("有一篇在另一组里去掉了，要换着留先改那一组").font(.footnote).foregroundStyle(Color.inkSoft) }
            if p.decision != "different" {
                Divider()
                Button { judge(p, nil) } label: { Text(p.decision == nil ? "不是重复，两篇都留" : "恢复，两篇都留").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large).disabled(model.steerBusy)
            }
        }
        .card(padding: 16)
    }

    @ViewBuilder private func side(_ s: Steer, _ p: SimilarPair, _ x: SimilarPair.Side) -> some View {
        let gone = p.isGone(x)
        VStack(alignment: .leading, spacing: 10) {
            if gone { info(s, x, gone: true) } else {
                NavigationLink(value: Route.steerRead(x.articleId)) { HStack { info(s, x, gone: false); Chevron() } }.buttonStyle(.plain)
                    .simultaneousGesture(TapGesture().onEnded { model.reading = [p.a, p.b].filter { !p.isGone($0) }.map(\.articleId) })
            }
            if p.isDuplicate || gone || x.issue != nil {
                FlowTags {
                    if p.isKept(x) { Tag("保留", .good) } else if gone { Tag("已去掉", .bad) }
                    if x.issue == "published" { Tag("推送过", .good) } else if x.issue == "planned" { Tag("已排期") }
                }
            }
            if p.asks(x) {
                Button { judge(p, x) } label: { Text(gone ? "改留这篇" : "只留这篇").frame(maxWidth: .infinity) }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
                    .disabled(!p.canKeep(x) || model.steerBusy).accessibilityLabel("只留这篇：\(x.name)")
                if p.other(x).issue == "published" { Text("另一篇已经推送过，不能去掉").font(.footnote).foregroundStyle(Color.inkSoft) }
            }
        }
    }
    private func info(_ s: Steer, _ x: SimilarPair.Side, gone: Bool) -> some View {
        let facts = [x.level.map { Level5.name($0) }, s.topic(x.topicId)?.name, x.source, x.minutes.map { "约 \(Int($0)) 分钟" }, x.publishedAt.map { "\($0.prefix(10)) 发表" }].compactMap { $0?.nilIfBlank }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 5) {
            Text(x.name).font(.headline).strikethrough(gone).foregroundStyle(gone ? Color.inkSoft : .primary)
            if x.titleZh?.nilIfBlank != nil, x.titleZh != x.title { Text(x.title).font(.footnote).foregroundStyle(Color.inkSoft) }
            Text(facts).font(.footnote).foregroundStyle(Color.inkSoft)
            if let t = x.summary?.nilIfBlank ?? x.excerpt?.nilIfBlank { Text(t).font(.subheadline).foregroundStyle(Color.inkSoft).lineLimit(4) }
        }
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
    }

    private func load(more next: Bool = false) async {
        turn += 1
        let v = view, my = turn, from = next ? found?.items.count ?? 0 : 0
        more = next; defer { if my == turn { more = false } }
        do {
            var got: SimilarPage = try await model.api.get("/learning-steer/similar", query: ["view": v, "offset": "\(from)"])
            guard my == turn, v == view, !Task.isCancelled else { return }
            if next, got.total != found?.total { return await load() } // 期间清单变过，接着取会漏，从头取
            if next, let old = found?.items { let had = Set(old.map(\.id)); got.items = old + got.items.filter { !had.contains($0.id) } }
            found = got; error = nil
        } catch { if my == turn, v == view, !Task.isCancelled, !(error is CancellationError) { let said = model.handle(error, quiet: found == nil); if found == nil { self.error = said } } }
    }
    private func judge(_ p: SimilarPair, _ keep: SimilarPair.Side?) {
        Task { await model.steerWrite { try await model.api.write("POST", "/learning-steer/similar/decide", p.verdict(keep)); return p.said(keep) }; await load() }
    }
    private func retry() { Task { await model.steerWrite { try await model.api.write("POST", "/learning-steer/similar/retry", [String: Int]()); return "已放行，几分钟内会重新计算" } } }
}

struct SteerSimilarSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let saved: () -> Void
    @State private var on = false
    @State private var level = 88
    @State private var base: Int?
    @State private var ready = false
    @State private var page: SimilarPage?

    var body: some View {
        let now = model.steer?.similar?.threshold, moved = ready && now != base, n = page?.count(level)
        NavigationStack {
            Form {
                if moved { Section { Text("你填写期间，别人改过门槛。请载入最新设置后再改。").foregroundStyle(Color.bad); Button("载入最新设置", action: load) } }
                Section {
                    TipToggle("拦下疑似重复的文章", "已经推过或排上一篇时，另一篇先不自动选，等你判断。你指定的文章不受影响。", isOn: $on)
                    Picker("相似度达到", selection: $level) { ForEach(Array(Set((page?.bands ?? []).map(\.from) + [level])).sorted(), id: \.self) { Text("\($0)%").tag($0) } }.disabled(!on)
                }
                Section { Text(!on ? "关闭后不再提示，照常选文" : n.map { $0 > 0 ? "现在有 \($0) 组要你判断" : "现在没有达到这个门槛的" } ?? "保存后会列出要判断的文章") }
            }
            .paper()
            .titled("疑似重复的门槛", "相似不等于重复：同一本手册里不同型号的说明往往也很像。门槛定得低，要判断的就多。")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { Task { await save() } }.disabled(!ready || moved || model.steerBusy) }
            }
        }
        .onAppear { if !ready { load() } }
        .task { page = try? await model.api.get("/learning-steer/similar") } // 没有预览也能保存
    }
    private func load() { guard let s = model.steer?.similar else { return }; on = s.threshold != nil; level = s.threshold ?? 88; base = s.threshold; ready = true }
    private func save() async {
        struct Body: Encodable { let threshold: OrNull<Int>, base: OrNull<Int> }
        let n = on ? level : nil, b = Body(threshold: OrNull(n), base: OrNull(base))
        if await model.steerWrite({ try await model.api.write("PUT", "/learning-steer/similar/threshold", b); return n.map { "门槛已设为 \($0)%" } ?? "已关闭，不再拦疑似重复的文章" }) { saved(); dismiss() }
    }
}

// MARK: 一个板块

struct SteerTopicView: View {
    @Environment(AppModel.self) private var model
    let id: Int
    /// 只看这一本书的章节。
    var book: String?
    @State private var swapping = false
    @State private var level: Int?
    @State private var direction = 0
    @State private var text = ""
    @State private var fits = false
    @State private var found: SteerFound?
    @State private var error: String?
    @State private var more = false
    @State private var editing = false
    private struct Query: Equatable { let level: Int?, direction: Int, text: String, fits: Bool }
    private var query: Query { Query(level: level, direction: direction, text: text.trimmed, fits: fits) }

    var body: some View {
        SteerGate { s in
            if let t = s.topic(id), let book {
                if let b = s.books?.first(where: { $0.key == book }) { chapters(s, t, b) } else { ZStack { Backdrop(); ContentUnavailableView("没有这本书", systemImage: "questionmark.folder") } }
            } else if let t = s.topic(id), s.isShelf(id) {
                SteerShelf(steer: s, topic: t).refreshable { try? await model.loadSteer() }
            } else if let t = s.topic(id) {
                Page(spacing: 18) {
                    Button { editing = true } label: {
                        HStack(spacing: 14) { Lead(icon: "safari"); RowText(title: "调整方向", note: t.way + (t.steeredBy.map { "，\($0) 设定" } ?? "")); Chevron() }.padding(16).contentShape(.rect)
                    }
                    .buttonStyle(.plain).card()
                    if let e = t.evaluation {
                        Rows { HStack { RowText(title: "今天评估新文章", note: e.waiting > 0 ? "还有 \(e.waiting) 篇没评估过" : "没有等待评估的"); Text("\(e.used) / \(e.daily)").font(.subheadline).foregroundStyle(Color.inkSoft).monospacedDigit() } }
                    }
                    if t.total == 0 { ContentUnavailableView("这个板块还没有通过评估的文章", systemImage: "tray", description: Text("方向可以先定好，采集到合适的文章后会出现在这里")) } else {
                        levels(t)
                        Rows {
                            PickRow(title: "方向", items: [(0, "全部")] + t.options.map { ($0.id, "\($0.name)（\($0.left)）") }, value: $direction)
                            Toggle("只看符合方向的", isOn: $fits).fontWeight(.semibold)
                        }
                        list(s, t)
                    }
                }
                .searchable(text: $text, prompt: "搜索标题或简介")
                .task(id: query) { await find() }
                .sheet(isPresented: $editing, onDismiss: { Task { await find() } }) { SteerWaySheet(id: id) }
                .refreshable { try? await model.loadSteer(); await find() }
            } else { ZStack { Backdrop(); ContentUnavailableView("没有这个板块", systemImage: "questionmark.folder") } }
        }
        .titled(book == nil ? model.steer?.topic(id)?.name ?? "" : "", book == nil && model.steer?.isShelf(id) == true ? "每到推送日，按顺序自动推下一节，推完一本接着推下一本。换了书，原来那本以后可以从停下的地方接着推。" : nil)
    }

    private func chapters(_ s: Steer, _ t: Steer.Topic, _ b: BookSeries) -> some View {
        Page(spacing: 16) {
            VStack(alignment: .leading, spacing: 10) {
                Text(b.title).font(.title2.bold()).accessibilityAddTraits(.isHeader)
                Text(b.flow).font(.subheadline).foregroundStyle(Color.inkSoft)
                if let m = b.mark { Tag(m.name, m.good ? .good : .inkSoft) }
            }
            if b.canPush { Button { swapping = true } label: { Text("推这本").font(.headline).frame(maxWidth: .infinity, minHeight: 30) }.buttonStyle(.glassProminent).controlSize(.large).disabled(model.steerBusy) }
            list(s, t)
        }
        .searchable(text: $text, prompt: "搜索章节")
        .task(id: query) { await find() }
        .refreshable { try? await model.loadSteer(); await find() }
        .swapping(b, $swapping, s) { Task { if await model.push(b) { await find() } } }
    }

    private func levels(_ t: Steer.Topic) -> some View {
        HStack(spacing: 8) {
            ForEach(t.levels, id: \.level) { l in
                let on = level == l.level
                Button { level = on ? nil : l.level } label: {
                    VStack(spacing: 1) {
                        Text(Level5.name(l.level)).font(.footnote).foregroundStyle(Color.inkSoft)
                        Text("\(l.left)").font(.title3.bold()).monospacedDigit()
                        Text(l.published > 0 ? "已推 \(l.published)" : l.level == t.nextLevel ? "接下来" : " ").font(.caption2).foregroundStyle(Color.accentColor)
                    }
                    .lineLimit(1).minimumScaleFactor(0.6).frame(maxWidth: .infinity, minHeight: 74).background(on ? Color.accentColor.opacity(0.14) : Color.surface, in: .rect(cornerRadius: 18, style: .continuous))
                    .overlay { if on { RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.accentColor, lineWidth: 2) } }
                }
                .buttonStyle(.plain).disabled(l.left == 0 && !on).opacity(l.left == 0 && !on ? 0.5 : 1).accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }

    @ViewBuilder private func list(_ s: Steer, _ t: Steer.Topic) -> some View {
        if let found {
            if found.items.isEmpty { ContentUnavailableView(book == nil ? "没有符合条件的文章" : text.trimmed.isEmpty ? "剩下的章节都排好了" : "没有找到这样的章节", systemImage: "magnifyingglass") } else {
                Text(book == nil ? "共 \(found.total) 篇，按推荐程度排列" : "还有 \(found.total) 节没排，按书里的顺序自动接着排").font(.footnote).foregroundStyle(Color.inkSoft).padding(.horizontal, 4)
                let best = Set(book == nil ? (t.recommended ?? []).compactMap(\.articleId) : [])
                Rows { ForEach(found.items, id: \.articleId) { x in row(s, x, best: best.contains(x.articleId ?? 0)) } }
                if found.items.count < found.total { Button { Task { await find(more: true) } } label: { Text(more ? "正在加载" : "加载更多").frame(maxWidth: .infinity, minHeight: 34) }.buttonStyle(.glass).disabled(more) }
            }
        } else if let error { ContentUnavailableView("没有加载成功", systemImage: "exclamationmark.triangle", description: Text(error)) } else { ProgressView().frame(maxWidth: .infinity, minHeight: 200) }
    }

    private func row(_ s: Steer, _ x: SteerItem, best: Bool) -> some View {
        HStack(spacing: 10) {
            NavigationLink(value: Route.steerRead(x.articleId ?? 0)) {
                VStack(alignment: .leading, spacing: 7) {
                    Text(x.name).font(.body.weight(.semibold)).foregroundStyle(Color.primary)
                    HStack(spacing: 7) { LevelDots(level: x.level); Text(s.facts(x)) }.font(.footnote).foregroundStyle(Color.inkSoft)
                    if let d = x.summary?.nilIfBlank { Text(d).font(.subheadline).foregroundStyle(Color.inkSoft).lineLimit(2) }
                    FlowTags {
                        if best { Tag("推荐", .accentColor) }
                        if x.removed == true { Tag("你移出过", .bad) }
                        if book != nil { if x.fits == true { Tag("接下来排这节", .accentColor) } } else if x.fits == false { Tag("不符合当前方向") }
                        ForEach((x.reasons ?? []).prefix(3), id: \.self) { Tag($0) }
                    }
                }
                .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.rowBeside).simultaneousGesture(TapGesture().onEnded { model.reading = (found?.items ?? []).compactMap(\.articleId) })
            Button { Task { await pin(x) } } label: {
                Text("推这篇").font(.subheadline.weight(.semibold)).foregroundStyle(best ? .white : .accentColor).padding(.horizontal, 14).padding(.vertical, 9).background(best ? Color.accentColor : Color.accentColor.opacity(0.13), in: .capsule).fixedSize()
            }
            .buttonStyle(.plain).disabled(model.steerBusy).accessibilityLabel("推这篇：\(x.name)")
        }
    }

    private func find(more next: Bool = false) async {
        let q = query
        if !next, !q.text.isEmpty { do { try await Task.sleep(for: .milliseconds(300)) } catch { return } }
        var p = ["topic": String(id)]
        if let book { p["book"] = book }
        if let l = q.level { p["level"] = String(l) }
        if q.direction != 0 { p["direction"] = String(q.direction) }
        if !q.text.isEmpty { p["q"] = String(q.text.prefix(100)) }
        if q.fits { p["fits"] = "true" }
        if next { p["offset"] = String(found?.items.count ?? 0); more = true }
        defer { more = false }
        do {
            let r: SteerFound = try await model.api.get("/learning-steer/candidates", query: p)
            guard q == query, !Task.isCancelled else { return }
            found = SteerFound(total: r.total, items: next ? (found?.items ?? []) + r.items.filter { x in found?.items.contains { $0.articleId == x.articleId } != true } : r.items); error = nil
        } catch { if q == query { self.error = model.handle(error, quiet: found == nil) } }
    }
    private func pin(_ x: SteerItem) async {
        if await model.pin(x.articleId ?? 0), let f = found { found = SteerFound(total: f.total - 1, items: f.items.filter { $0.articleId != x.articleId }) }
    }
}

private extension View {
    /// 换书前确认：别的书排好没推的会退回。
    func swapping(_ b: BookSeries?, _ on: Binding<Bool>, _ s: Steer, _ go: @escaping () -> Void) -> some View {
        confirmationDialog("改推“\(b?.theme ?? "")”？", isPresented: on, titleVisibility: .visible) { Button("推这本", action: go) } message: { Text(b?.swap(from: s.pushing?.theme, translate: b?.translate == true) ?? "") }
    }
}

/// 书籍板块：选一本来推，系统按顺序排进每个推送日。
private struct SteerShelf: View {
    @Environment(AppModel.self) private var model
    let steer: Steer, topic: Steer.Topic
    @State private var asking = false
    @State private var picked: BookSeries?

    var body: some View {
        Page(spacing: 18) {
            Rows { Toggle(isOn: Binding(get: { topic.active }, set: { on in Task { await turn(on) } })) { HStack(spacing: 7) { Text("自动推送书籍").fontWeight(.semibold); Tip("关掉后系统不再自动排，已指定的不受影响。") } }.disabled(model.steerBusy) }
            if topic.active, let w = steer.bookIdle { Notice(icon: "calendar.badge.exclamationmark", text: w) }
            if let xs = steer.books, !xs.isEmpty {
                VStack(alignment: .leading, spacing: 12) { SectionTitle("选一本来推"); RowList(data: xs) { row($0) } }
            } else { ContentUnavailableView("还没有导入过书", systemImage: "books.vertical", description: Text("在“书籍”里上传电子书，选好章节导入后会出现在这里")) }
        }
        .swapping(picked, $asking, steer) { if let b = picked { Task { await model.push(b) } } }
    }
    private func row(_ b: BookSeries) -> some View {
        HStack(spacing: 10) {
            NavigationLink(value: Route.steerBook(b.key)) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(b.title).font(.body.weight(.semibold)).foregroundStyle(Color.primary)
                    Text(b.flow).font(.footnote).foregroundStyle(Color.inkSoft)
                    ProgressView(value: Double(min(b.published, b.total)), total: Double(max(1, b.total))).accessibilityHidden(true)
                    if let n = b.upNext { Text(n).font(.footnote).foregroundStyle(Color.inkSoft).lineLimit(2) }
                    FlowTags { if let m = b.mark { Tag(m.name, m.good ? .good : .inkSoft) }; Tag(b.theme) }
                }
                .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.rowBeside)
            if b.canPush {
                Button { picked = b; asking = true } label: { Text("推这本").font(.subheadline.weight(.semibold)).foregroundStyle(Color.accentColor).padding(.horizontal, 14).padding(.vertical, 9).background(Color.accentColor.opacity(0.13), in: .capsule).fixedSize() }
                    .buttonStyle(.plain).disabled(model.steerBusy).accessibilityLabel("推这本：\(b.title)")
            }
        }
    }
    private func turn(_ on: Bool) async {
        struct Body: Encodable { let active: Bool, allowCode: Bool, levelMin: Int, levelMax: Int, directions: [Int], evalDaily: Int?, version: String }
        let t = topic
        await model.steerWrite { try await model.api.write("PUT", "/learning-steer/topics/\(t.id)", Body(active: on, allowCode: t.allowCode, levelMin: t.levelMin, levelMax: t.levelMax, directions: t.directions, evalDaily: t.evaluation?.daily, version: t.version)); return on ? "已打开，按顺序自动排" : "已关闭，不再自动排" }
    }
}

struct SteerWaySheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let id: Int
    @State private var form: Form_?
    @State private var error: String?
    private struct Form_: Encodable, Equatable { var active: Bool, allowCode: Bool, levelMin: Int, levelMax: Int, directions: [Int], evalDaily: Int?, version: String }
    private struct Reply: Decodable { let dropped: Int? }

    var body: some View {
        let t = model.steer?.topic(id), moved = form != nil && t?.version != form?.version
        NavigationStack {
            Form {
                if moved { Section { Text("你填写期间，这个板块的方向已被改为“\(t?.way ?? "")”。请载入最新设置后再改。").foregroundStyle(Color.bad); Button("载入最新设置", action: load) } }
                if let f = Binding($form) {
                    Section {
                        Toggle("推送这个板块", isOn: f.active)
                        Toggle("可以推需要懂代码的", isOn: f.allowCode)
                        Picker("最低难度", selection: f.levelMin) { ForEach(Level5.all, id: \.self) { Text(Level5.name($0)).tag($0) } }
                        Picker("最高难度", selection: f.levelMax) { ForEach(Level5.all, id: \.self) { Text(Level5.name($0)).tag($0) } }
                    } footer: { if let error { Text(error).foregroundStyle(Color.bad) } }
                    if let n = f.wrappedValue.evalDaily, let s = model.steer {
                        Section {
                            Stepper("每天评估 \(n) 篇新文章", value: Binding(get: { n }, set: { f.wrappedValue.evalDaily = $0 }), in: 0...max(n, s.evalRoom(id)))
                        } header: { Head("评估", "每天总共 \(s.evalCap ?? 0) 篇，各板块分开算，这个板块最多 \(s.evalRoom(id)) 篇。") }
                    }
                    if let options = t?.options, !options.isEmpty {
                        Section {
                            ForEach(options) { o in
                                let on = f.wrappedValue.directions.contains(o.id)
                                HStack(spacing: 10) {
                                    Button { if on { f.wrappedValue.directions.removeAll { $0 == o.id } } else { f.wrappedValue.directions.append(o.id) } } label: {
                                        HStack(spacing: 12) {
                                            Image(systemName: on ? "checkmark.circle.fill" : "circle").font(.title3).foregroundStyle(on ? Color.accentColor : Color.inkSoft)
                                            Text(o.name).foregroundStyle(Color.primary).multilineTextAlignment(.leading)
                                            Spacer(); Text("\(o.left) 篇").font(.footnote).foregroundStyle(Color.inkSoft)
                                        }
                                        .contentShape(.rect)
                                    }
                                    .buttonStyle(.borderless).accessibilityAddTraits(on ? .isSelected : [])
                                    if let h = o.hint?.nilIfBlank { Tip(h) }
                                }
                            }
                        } header: { Head("只推这些方向", "都不选表示不限。系统自动选的会按新方向调整，你指定的不受影响。") }
                    }
                }
            }
            .paper()
            .navigationTitle("\(t?.name ?? "")的方向").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("保存", systemImage: "checkmark") { Task { await save() } }.disabled(moved || model.steerBusy) }
            }
        }
        .onAppear { if form == nil { load() } }
    }
    private func load() { if let t = model.steer?.topic(id) { form = Form_(active: t.active, allowCode: t.allowCode, levelMin: t.levelMin, levelMax: t.levelMax, directions: t.directions, evalDaily: t.evaluation?.daily, version: t.version) } }
    private func save() async {
        guard let f = form else { return }
        guard f.levelMin <= f.levelMax else { error = "最低难度不能高于最高难度"; return }
        error = nil
        let ok = await model.steerWrite {
            let r: Reply = try model.api.decode(try await model.api.write("PUT", "/learning-steer/topics/\(id)", f))
            return "方向已保存" + ((r.dropped ?? 0) > 0 ? "，撤下 \(r.dropped!) 篇不符合的" : "")
        }
        if ok { dismiss() }
    }
}

// MARK: 先读再决定

struct SteerReadView: View {
    @Environment(AppModel.self) private var model
    @State var id: Int
    @State private var article: SteerArticle?
    @State private var error: String?
    @AppStorage("steerMode") private var mode = "zh"

    var body: some View {
        SteerGate { s in
            ZStack {
                if let x = article { reader(s, x).id(id) } else {
                    Backdrop()
                    if let error { ContentUnavailableView { Label("没有打开", systemImage: "exclamationmark.triangle") } description: { Text(error) } actions: { Button("重试") { Task { await load() } }.buttonStyle(.glassProminent) } } else { ProgressView().controlSize(.large) }
                }
            }
        }
        .task(id: id) { article = nil; await load() }
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(at.map { "\($0 + 1) / \(model.reading.count)" } ?? "")
        .toolbar {
            if let at, model.reading.count > 1 {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("上一篇", systemImage: "chevron.up") { id = model.reading[at - 1] }.disabled(at == 0)
                    Button("下一篇", systemImage: "chevron.down") { id = model.reading[at + 1] }.disabled(at >= model.reading.count - 1)
                }
            }
        }
    }
    private var at: Int? { model.reading.firstIndex(of: id) }
    private func load() async {
        let n = id
        do { let x: SteerArticle = try await model.api.get("/learning-steer/articles/\(n)"); if n == id { article = x; error = nil } } catch { if n == id { self.error = model.handle(error, quiet: article == nil) } }
    }

    private func reader(_ s: Steer, _ x: SteerArticle) -> some View {
        let both = x.original != true && !x.sections.isEmpty, review = ["review", "blocked"].contains(x.gate ?? "") || (x.gate == "ready" && x.auto == true)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 7) { LevelDots(level: x.level); Text(s.facts(x.item, topic: true)) }.font(.footnote).foregroundStyle(Color.inkSoft)
                Text(x.name).font(.title.bold()).accessibilityAddTraits(.isHeader)
                if x.titleZh != nil, x.titleZh != x.title { Text(x.title).font(.subheadline).foregroundStyle(Color.inkSoft) }
                HStack(spacing: 12) { if let a = x.author?.nilIfBlank { Text("作者 \(a)").foregroundStyle(Color.inkSoft) }; if let u = x.url?.webURL { Link("打开网页", destination: u) } }.font(.subheadline)
                VStack(alignment: .leading, spacing: 10) {
                    if let d = x.summary?.nilIfBlank { LabeledText("讲什么", d) }
                    LabeledText("难度", (x.levelReason?.nilIfBlank ?? "AI 还没有分级，这是评估时的难度") + (x.needsCode == true ? "。需要懂代码" : ""))
                    if let p = x.prerequisites, !p.isEmpty { LabeledText("先要知道", p.joined(separator: "、")) }
                }
                .font(.subheadline).padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Color.sunken, in: .rect(cornerRadius: 20, style: .continuous))
                Rows {
                    PickRow(title: "更正难度", hint: "改过之后 AI 不会再动", items: Level5.all.map { ($0, Level5.name($0)) }, value: Binding(get: { x.level ?? 1 }, set: { relevel($0) })).disabled(model.steerBusy)
                    if review, let d = x.documentId { NavigationLink(value: Route.review(d)) { HStack { RowText(title: "去复核"); Chevron() } }.buttonStyle(.row) }
                }
                if both { Picker("显示", selection: $mode) { Text("译文").tag("zh"); Text("对照").tag("pair"); Text("原文").tag("en") }.pickerStyle(.segmented) }
                if x.sections.isEmpty {
                    MarkdownView(x.body ?? "", english: x.original != true)
                    if x.truncated == true { Text("文章很长，这里只显示前面一部分，其余请打开网页看").font(.footnote).foregroundStyle(Color.inkSoft) }
                }
                ForEach(Array(x.sections.enumerated()), id: \.offset) { _, t in
                    if !both || mode != "en" { MarkdownView(t.zh) }
                    if both, mode == "en" || (mode == "pair" && !t.isSame) { MarkdownView(t.en, soft: mode == "pair", english: true) }
                }
            }
            .page()
        }
        .background(Backdrop())
        .safeAreaBar(edge: .bottom) { bar(s, x) }
        .refreshable { await load() }
    }

    private func bar(_ s: Steer, _ x: SteerArticle) -> some View {
        let planned = x.issue?.status == "planned", pos = s.queue?.firstIndex { $0.articleId == id }
        return GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                Text(x.state(at: pos, autoOn: s.auto?.score != nil)).font(.footnote).foregroundStyle(Color.inkSoft).frame(maxWidth: .infinity, alignment: .leading)
                if planned, let n = x.issue?.id { Button { Task { await model.dropFromQueue(n); await load() } } label: { Text("移出").foregroundStyle(Color.bad).frame(minHeight: 28) }.buttonStyle(.glass) }
                if x.issue == nil || (planned && x.issue?.pickedBy == nil) { Button { Task { await model.pin(id); await load() } } label: { Text(planned ? "改为指定" : "推这篇").frame(minHeight: 28) }.buttonStyle(.glassProminent) }
            }
            .font(.headline).disabled(model.steerBusy)
        }
        .padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 720)
    }
    private func relevel(_ n: Int) {
        guard n != article?.level else { return }
        Task {
            await model.steerWrite { try await model.api.write("PUT", "/learning-steer/articles/\(id)/level", ["level": n]); return "难度已更正，AI 不会再改" }
            await load()
        }
    }
}

// MARK: 来源与备稿

struct PlanView: View {
    @Environment(AppModel.self) private var model
    @State private var plan: Plan?
    var body: some View {
        Loader { try await model.api.get("/daily-articles/plan") as Plan } content: { first in
            let d = plan ?? first, items = d.items ?? [], ready = items.count { $0.stage == "ready" }
            Page(spacing: 22) {
                if d.configured {
                    if let a = model.alerts.first { NavigationLink(value: Route.health) { Notice(icon: "flag", text: a.title + (model.alerts.count > 1 ? "，共 \(model.alerts.count) 项运行异常" : ""), tint: model.alerts.contains(where: \.isError) ? .bad : .accentColor) }.buttonStyle(.plain) }
                    if d.enabled == true, (d.missing ?? (d.perDay ?? 1) - ready) > 0 { Notice(icon: "flag", text: "\(d.nextDay.map(PushDay.name) ?? "下一次")的可发布文章不够，请先复核。") }
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle("备稿") { Text(d.enabled != true ? "每日发布未开启" : d.nextDay.map { "下次 \(PushDay.name($0))，\(d.perDay ?? 0) 篇" } ?? "最近没有安排").foregroundStyle(Color.inkSoft) }
                        if items.isEmpty { ContentUnavailableView("没有备稿", systemImage: "tray").card() } else { RowList(data: items) { x in HStack { RowText(title: x.title, note: "\(x.topic) · \(x.source)"); StageTag(stage: x.stage) } } }
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle("来源") { Text("\(d.sources?.count ?? 0) 个").foregroundStyle(Color.inkSoft) }
                        RowList(data: d.sources ?? []) { s in
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(s.name).fontWeight(.semibold)
                                    Text(s.error?.nilIfBlank.map { "同步失败：\($0)" } ?? "最近同步 \(When.text(s.syncedAt).nilIfBlank ?? "还没有")" + (s.gapAt == nil ? "" : "，中间可能有遗漏")).font(.footnote).foregroundStyle(s.error?.nilIfBlank == nil ? Color.inkSoft : .bad)
                                }
                                Spacer()
                                VStack(alignment: .trailing, spacing: 2) { Text("\(s.total ?? 0) 篇").font(.subheadline); if let r = s.remaining, r > 0 { Text("还有 \(r) 篇没拉").font(.caption) } }.foregroundStyle(Color.inkSoft).monospacedDigit()
                            }
                        }
                    }
                    if let e = d.evaluation { Text("今天 AI 评估 \(e.used ?? 0) / \(e.dailyCalls ?? 0) 次" + (e.enabled == true ? "" : "（未开启）") + (e.paused?.on == true ? "，已暂停，需要处理" : "")).font(.footnote).foregroundStyle(Color.inkSoft).padding(.horizontal, 4) }
                } else { ContentUnavailableView("还没有配置 QA Learn", systemImage: "gearshape") }
            }
            .refreshable { do { plan = try await model.api.get("/daily-articles/plan"); await model.loadHealth() } catch { model.handle(error) } }
        }
        .navigationTitle("来源与备稿").navigationBarTitleDisplayMode(.inline)
    }
}
