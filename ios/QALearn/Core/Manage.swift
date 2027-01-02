import Foundation

// 管理功能的数据：学习安排、答卷批阅、历史考核、分享码。

/// 编码时保留 null，用在“空”有含义的字段上。
struct OrNull<T: Encodable>: Encodable {
    let value: T?
    init(_ v: T?) { value = v }
    func encode(to encoder: Encoder) throws { var c = encoder.singleValueContainer(); if let value { try c.encode(value) } else { try c.encodeNil() } }
}

// MARK: 学习安排

/// 一天的安排：板块编号到篇数。每个板块最多 5 篇，一天最多 10 篇。
typealias Slots = [String: Int]
extension Slots {
    static let topicMax = 5, dayMax = 10
    var total: Int { values.reduce(0, +) }
    subscript(topic id: Int) -> Int { get { self["\(id)"] ?? 0 } set { self["\(id)"] = newValue > 0 ? newValue : nil } }
}

/// 排期用到的日期：一律是服务端给的北京时间日期，不经过本机时区。
enum PushDay {
    static let week = ["一", "二", "三", "四", "五", "六", "日"]
    static func parts(_ raw: String) -> (month: Int, day: Int, weekday: Int)? {
        var c = Calendar(identifier: .gregorian); c.timeZone = .gmt
        guard let d = try? Date(raw + "T00:00:00Z", strategy: .iso8601) else { return nil }
        let p = c.dateComponents([.month, .day, .weekday], from: d)
        return (p.month ?? 0, p.day ?? 0, ((p.weekday ?? 1) + 5) % 7 + 1) // 1 是周一，7 是周日
    }
    static func name(_ raw: String) -> String { parts(raw).map { "\($0.month)月\($0.day)日 周\(week[$0.weekday - 1])" } ?? raw }
    /// 每周哪几天推：连着三天以上写成“周一到周五”。
    static func text(_ plan: [String: Slots]) -> String {
        var runs: [[Int]] = []
        for k in 1...7 where (plan["\(k)"]?.total ?? 0) > 0 { if runs.last?.last == k - 1 { runs[runs.count - 1].append(k) } else { runs.append([k]) } }
        let s = runs.map { r in r.count > 2 ? "周\(week[r[0] - 1])到周\(week[r[r.count - 1] - 1])" : r.map { "周\(week[$0 - 1])" }.joined(separator: "、") }
        return s.isEmpty ? "每天都不推" : s.joined(separator: "、") + "推送"
    }
}

/// 拨总开关前要说清楚的后果。
struct Power: Equatable { let title: String, text: String }

struct Steer: Codable, Equatable {
    let configured: Bool
    let supported: Bool
    var enabled: Bool?
    var publishAt: String?
    /// 今天的推送时间已经过了。旧版 QA Learn 没有，也就不能在 App 里开关。
    var late: Bool?
    var perDay: Int?
    var version: String?
    var auto: Auto?
    var week: [String: Slots]?
    var weekVersion: String?
    var weekSetBy: String?
    var calendar: [Day]?
    var queue: [SteerItem]?
    var topics: [Topic]?
    var grading: Grading?
    var similar: Similar?
    /// 每天评估的总次数，和不再继续评估旧文章的库存线。
    var evalCap: Int?
    var evalReserve: Int?
    var gaps: [Gap]?
    /// 书籍板块先按书分，再看一本书的各节。旧版 QA Learn 没有 books，照旧按文章列。
    var books: [BookSeries]?
    /// 在排的书加起来能推到哪天；为空表示还排不到头。
    var booksUntil: String?
    func isShelf(_ id: Int) -> Bool { id == 7 && books != nil }
    var pushing: BookSeries? { books?.first { $0.now == true } }
    /// 有书要推，却没有安排日子，或者推送总开关还关着。
    var bookIdle: String? { pushing.flatMap { $0.nextDay == nil ? "“书籍”还没有推送日，在“每周安排”里加上以后，每到那天自动推下一节" : enabled == true ? nil : "每日推送还没有开启，章节会先按日期排好，开启后才推给大家" } }
    func power(_ on: Bool) -> Power {
        guard on else { return Power(title: "关闭每日推送？", text: "到了推送日也不会推给大家，以后打开也不补推关着的这些天。推送过的不受影响，排好的留着。") }
        let today = nextDay != nil && nextDay?.day == calendar?.first?.day
        let first = nextDay.map { today && late == true ? "今天安排的 \($0.left()) 篇几分钟内就会推给大家。" : "\(today ? "今天" : PushDay.name($0.day)) \(publishAt ?? "") 开始推，那天安排了 \($0.left()) 篇。" } ?? "最近五周都没有推送日，要先在“每周安排”里加上。"
        return Power(title: "打开每日推送？", text: first + "没有指定文章的板块，系统会自动选文、翻译。")
    }
    func way(_ t: Topic) -> String {
        guard isShelf(t.id) else { return t.way }
        return !t.active ? "已暂停，系统不会自动排书籍" : books!.isEmpty ? "还没有导入过书" : pushing.map { "正在推“\($0.theme)”，按顺序自动排" } ?? "没有要推的书了"
    }
    /// 日历里某一天还没排到书时，说清楚会不会自动排。
    func later(_ day: String) -> String { books?.contains { $0.state == .active && ($0.left ?? 0) > 0 } != true ? "书都推完了" : booksUntil.map { day <= $0 } ?? true ? "到时按顺序自动排" : "书到那天已经推完" }
    /// 能不能给这个板块加篇数：书籍看有没有书，章节全排完了也算有。
    func stocked(_ t: Topic) -> Bool { isShelf(t.id) ? books?.isEmpty == false : t.total > 0 }
    func stock(_ t: Topic) -> String { isShelf(t.id) ? way(t) : "可选 \(t.fit) 篇" }

    struct Auto: Codable, Equatable {
        let score: Int?, marks: Int, setBy: String?, unseen: Int?
        let pending: [Waiting]
        struct Waiting: Codable, Hashable { let title: String; let score: Double?; let marks: Int?; let why: String?; let documentId: Int? }
        var now: String { score.map { "评分 \($0) 以上，自动检查\(marks > 0 ? "最多标出 \(marks) 处" : "一处都没有标出")" } ?? "未开启，每篇都等你复核" }
    }
    /// 一个板块下次推送准备得怎么样。
    struct Gap: Codable, Hashable, Identifiable {
        let topicId: Int, day: String, want: Int, ready: Int, reviewing: Int, working: Int, held: Int
        var id: Int { topicId }
        var isReady: Bool { ready >= want }
        var label: String { isReady ? "已备好" : ready > 0 ? "缺 \(want - ready) 篇" : "没有文章" }
        var why: String {
            if isReady { return "\(want) 篇可以推" }
            let at = [reviewing > 0 ? "\(reviewing) 篇等你复核" : "", held > 0 ? "\(held) 篇等你判断是否重复" : "", working > 0 ? "\(working) 篇在翻译或检查" : ""].filter { !$0.isEmpty }
            return at.isEmpty ? "还没有选出文章，指定一篇或调整方向" : at.joined(separator: "，")
        }
    }
    /// 未来五周里的一天：各板块几篇、为什么是这个安排、已经推了几篇。
    struct Day: Codable, Hashable, Identifiable {
        let day: String, slots: Slots, own: Bool, version: String, setBy: String?, name: String?, work: Bool, done: Slots
        /// 到点后每个板块结算一次；没准备好的跳过，不再自动补。
        var closed: [String: Closed]? = nil
        struct Closed: Codable, Hashable { let want: Int, sent: Int }
        var id: String { day }
        func skipped(_ topics: [Topic]) -> [String] { topics.compactMap { t in closed?["\(t.id)"].flatMap { $0.want > $0.sent ? "\(t.name) \($0.want - $0.sent) 篇" : nil } } }
        /// 这天还要推几篇：逐个板块算，换过板块的日子已推的不能抵别的板块。
        func left(_ queued: [SteerItem] = []) -> Int { slots.reduce(0) { s, x in s + (closed?[x.key] != nil ? 0 : Swift.max(0, x.value - (done[x.key] ?? 0) - queued.count { "\($0.topicId ?? 0)" == x.key })) } }
        var why: String {
            if own { return slots.total > 0 ? "单独安排" : "单独设为不推" }
            if let name, !work { return "\(name)放假，不推" }
            return (work ? "\(name ?? "调休上班")，" : "") + "按每周安排" + (slots.total > 0 ? "" : "不推")
        }
    }
    /// 疑似重复：门槛、待判断几组、计算到哪。门槛为空表示不拦。
    struct Similar: Codable, Equatable {
        let enabled: Bool, threshold: Int?, paused: String?, pending: Int, stuck: Int, indexed: Int, articles: Int
        var rule: String { threshold.map { "相似度 \($0)% 以上的要你判断" } ?? "还没有设门槛，系统不会拦" }
        var trouble: String? { paused.map { "计算已暂停：\($0)" } ?? (stuck > 0 ? "\(stuck) 篇没有算出结果" : nil) }
        var progress: String? { enabled && indexed < articles ? "已比对 \(indexed) / \(articles) 篇" : nil }
        var views: [(key: String, name: String)] { threshold == nil ? [("pending", "按相似度排列"), ("decided", "已判断")] : [("pending", pending > 0 ? "待判断 \(pending)" : "待判断"), ("below", "门槛以下"), ("decided", "已判断")] }
        func none(_ view: String) -> String { view == "decided" ? "还没有判断过" : view == "below" ? "没有低于门槛的" : threshold == nil ? "还没有算出相似的文章" : "没有要判断的" }
    }
    struct Grading: Codable, Equatable { let graded: Int, waiting: Int, enabled: Bool, paused: String? }
    struct Topic: Codable, Identifiable, Equatable {
        let id: Int, name: String, active: Bool, total: Int, fit: Int, nextLevel: Int?
        let levelMin: Int, levelMax: Int, allowCode: Bool, directions: [Int], version: String, steeredBy: String?
        let levels: [Level], options: [Option]
        let recommended: [SteerItem]?
        var evaluation: Evaluation? = nil
        struct Evaluation: Codable, Equatable { let daily: Int, used: Int, waiting: Int }
        struct Level: Codable, Equatable { let level: Int, left: Int, published: Int }
        struct Option: Codable, Identifiable, Hashable { let id: Int, name: String, hint: String?, left: Int }

        var way: String {
            guard active else { return "已暂停，系统不会自动选这个板块" }
            let only = directions.compactMap { d in options.first { $0.id == d }?.name }
            let level = levelMin == 1 && levelMax == 5 ? "难度不限" : levelMin == levelMax ? "只推\(Level5.name(levelMin))" : "\(Level5.name(levelMin))到\(Level5.name(levelMax))"
            return [level, only.isEmpty ? "方向不限" : "只推" + only.joined(separator: "、"), allowCode ? "" : "不要需要懂代码的"].filter { !$0.isEmpty }.joined(separator: "，")
        }
    }

    /// 排期按日期、再按板块分组；还排不到日子的放最后。lack 是这天还差几篇。
    struct Batch: Identifiable, Equatable {
        let day: String?, groups: [Group], lack: Int
        struct Group: Identifiable, Equatable { let id: Int, name: String, items: [SteerItem] }
        var id: String { day ?? "" }
        var items: [SteerItem] { groups.flatMap(\.items) }
        var minutes: Int { Int(items.reduce(0) { $0 + ($1.minutes ?? 0) }) }
    }
    var batches: [Batch] {
        let q = queue ?? [], order = (topics ?? []).map(\.id)
        guard calendar != nil else { return q.isEmpty ? [] : [Batch(day: nil, groups: [.init(id: 0, name: "", items: q)], lack: 0)] }
        let days = Set(q.map { $0.day ?? "" }).sorted { ($0.isEmpty ? "9" : $0) < ($1.isEmpty ? "9" : $1) }
        return days.map { day in
            let xs = q.filter { ($0.day ?? "") == day }, c = calendar?.first { $0.day == day }
            let kinds = Set(xs.map { $0.topicId ?? 0 }).sorted { (order.firstIndex(of: $0) ?? 99) < (order.firstIndex(of: $1) ?? 99) }
            return Batch(day: day.nilIfBlank, groups: kinds.map { k in .init(id: k, name: topic(k)?.name ?? "", items: xs.filter { ($0.topicId ?? 0) == k }) }, lack: c?.left(xs) ?? 0)
        }
    }
    /// 同一板块里的顺序；挪动只在板块内进行，别的板块占的位置不变。
    func mates(_ x: SteerItem) -> [Int] { (queue ?? []).filter { $0.topicId == x.topicId }.compactMap(\.id) }
    func moved(_ x: SteerItem, to: Int) -> [Int] {
        var mine = mates(x)
        guard let from = mine.firstIndex(of: x.id ?? 0), mine.indices.contains(to) else { return (queue ?? []).compactMap(\.id) }
        mine.insert(mine.remove(at: from), at: to)
        var next = mine.makeIterator()
        return (queue ?? []).compactMap { $0.topicId == x.topicId ? next.next() : $0.id }
    }
    var nextDay: Day? { calendar?.first { $0.left() > 0 } }
    /// 这个板块每天最多能评估几篇：各板块合计不能超过总次数。
    func evalRoom(_ id: Int) -> Int { Swift.max(0, (evalCap ?? 0) - (topics ?? []).reduce(0) { $0 + ($1.id == id ? 0 : $1.evaluation?.daily ?? 0) }) }
    func topic(_ id: Int?) -> Topic? { topics?.first { $0.id == id } }
    func direction(_ x: SteerItem) -> String? { topic(x.topicId)?.options.first { $0.id == x.directionId }?.name }
}

enum Level5 { static let all = [1, 2, 3, 4, 5]; static func name(_ n: Int?) -> String { let xs = ["", "入门", "初级", "中级", "高级", "专家"]; return n.flatMap { xs.indices.contains($0) && $0 > 0 ? xs[$0] : nil } ?? "未分级" } }

/// 排期、候选列表和阅读页共用；各处带的字段不同。
struct SteerItem: Codable, Hashable {
    let id: Int?, articleId: Int?, topicId: Int?, directionId: Int?, documentId: Int?
    let level: Int?, minutes: Double?
    let title: String, titleZh: String?, source: String?, summary: String?
    let stage: String?, auto: Bool?, pickedBy: String?
    var day: String? = nil
    let fits: Bool?, removed: Bool?, reasons: [String]?
    var name: String { titleZh?.nilIfBlank ?? title }
}

struct SteerFound: Codable { let total: Int; let items: [SteerItem] }

struct SteerArticle: Codable {
    let title: String, titleZh: String?, author: String?, url: String?, source: String?, summary: String?
    let topicId: Int?, directionId: Int?, level: Int?, minutes: Double?, levelReason: String?, needsCode: Bool?, prerequisites: [String]?
    let original: Bool?, sections: [DailyArticle.Section], body: String?, truncated: Bool?
    let gate: String?, auto: Bool?, documentId: Int?, issue: Issue?
    struct Issue: Codable { let id: Int, status: String, pickedBy: String? }
    var name: String { titleZh?.nilIfBlank ?? title }
    var item: SteerItem { SteerItem(id: nil, articleId: nil, topicId: topicId, directionId: directionId, documentId: documentId, level: level, minutes: minutes, title: title, titleZh: titleZh, source: source, summary: nil, stage: nil, auto: auto, pickedBy: nil, fits: nil, removed: nil, reasons: nil) }

    /// 现在推到哪一步，读完据此决定。at 为排期里的位置（从 0 起）。
    func state(at: Int?, autoOn: Bool) -> String {
        if issue?.status == "published" { return "已经推送过" }
        if issue?.status == "planned" { return (at.map { "已排在第 \($0 + 1) 篇" } ?? "已排入") + (issue?.pickedBy.map { "，\($0) 指定" } ?? "，系统自动选") }
        if sections.isEmpty { return original == true ? "中文文章，不用翻译。排入后复核通过就会推送" : "还没有翻译。排入后先翻译，\(autoOn ? "复核通过或达到自动通过门槛" : "你复核通过")才会推送" }
        if gate == "ready" { return auto == true ? "已自动通过，还没有人看过，排入后可直接推送" : "已通过复核，排入后可直接推送" }
        return original == true ? "直接用原文，复核通过才会推送" : "已译好，复核通过才会推送"
    }
}

// MARK: 推送过的文章

struct PushedPage: Codable {
    let total: Int
    var items: [Pushed]
    struct Pushed: Codable, Identifiable {
        let id: Int, day: String, topicId: Int?, articleId: Int, documentId: Int?, title: String, source: String?, original: Bool?, reviewed: Bool?
        let withdrawn: Bool, canRestore: Bool, withdrawnBy: String?, reason: String?, revision: Revision?
        struct Revision: Codable { let documentId: Int }
        /// 要改就改最新的一版。
        var editing: Int? { revision?.documentId ?? documentId }
        var isUnseen: Bool { reviewed != true && original != true }
    }
}

// MARK: AI 出题

struct QuizMaker: Codable {
    let supported: Bool, enabled: Bool?, paused: String?, daily: Int?, used: Int?, total: Int?, items: [Batch]?
    /// 排着队还没发给 AI 的篇数。旧版 QA Learn 没有，也就不能在 App 里开关。
    var waiting: Int? = nil
    func power(_ on: Bool) -> Power {
        let n = waiting ?? 0
        return on ? Power(title: "打开 AI 出题？", text: "每次出题会把选中文章的正文发给 DeepSeek 并计费，每天最多 \(daily ?? 0) 次。" + (n > 0 ? "之前排着队的 \(n) 篇会马上开始出题。" : "打开本身不会出题。"))
            : Power(title: "关闭 AI 出题？", text: "不能再出新题。" + (n > 0 ? "排着队的 \(n) 篇先停下，重新打开后继续。" : "") + "已经出好的题不受影响。")
    }
    static let kinds: [(key: String, name: String)] = [("single_choice", "单选题"), ("multiple_choice", "多选题"), ("fill_blank", "填空题")]
    static func kind(_ k: String) -> String { kinds.first { $0.key == k }?.name ?? "" }
    static func title(_ day: String) -> String { PushDay.parts(day).map { "\($0.month)月\($0.day)日测验" } ?? "测验" }
    /// 现在不能出题的原因。
    var trouble: String? { !supported ? "QA Learn 还没有升级到支持 AI 出题的版本" : enabled != true ? "AI 出题还没有开启" : paused.map { "已暂停：\($0)" } }
    var room: Int { max(0, (daily ?? 0) - (used ?? 0)) }
    func cost(_ n: Int) -> String { n == 0 ? "先选文章" : "调用 AI \(n) 次，" + (n > room ? "今天只剩 \(room) 次，其余的明天继续" : "今天还能用 \(room) 次") }

    struct Batch: Codable, Identifiable {
        let id: String, title: String, createdBy: String?, articles: Int, waiting: Int, failed: Int, questions: Int, members: Int?, finished: Int?, usedAt: String?, quiz: Used?
        let parts: [Part]?
        struct Used: Codable { let id: Int, title: String, status: String, creatorId: Int? }
        var state: (text: String, tone: Tone) {
            if let quiz { return quiz.status == "draft" ? ("已导入，未开始", .hot) : quiz.status == "open" ? ("答题中", .good) : ("已结束", .plain) }
            return waiting > 0 ? ("出题中", .plain) : questions > 0 ? ("等你挑选", .hot) : ("没有出成", .bad)
        }
        enum Tone { case plain, hot, good, bad }
        var progress: String { ["\(articles) 篇文章", "\(questions) 道题", waiting > 0 ? "还有 \(waiting) 篇在出题" : "", failed > 0 ? "\(failed) 篇没有出成" : ""].filter { !$0.isEmpty }.joined(separator: "，") }
        /// 学完再发布题目：告诉管理员还差几个人。
        var readers: String? { guard let members, members > 0 else { return nil }; let n = finished ?? 0; return n >= members ? "\(members) 人都读完了" : "\(members) 人里 \(n) 人读完，建议都读完再开始答题" }
        var all: [Question] { (parts ?? []).flatMap(\.questions) }
    }
    struct Part: Codable, Identifiable {
        let callId: String, title: String, status: String, error: String?, rejected: [String]?, withdrawn: Bool?, questions: [Question]
        var id: String { callId }
        var isBad: Bool { status == "failed" || status == "unknown" }
        var said: String {
            switch status {
            case "waiting": return "排队中"
            case "sent": return "正在出题，一般一分钟内完成"
            case "unknown": return "发出后没有收到结果，可能已经计费"
            case "failed": return ["NO_VALID_QUESTION": "出的题都不合格，没有采用", "WITHDRAWN": "文章已经撤下", "HTTP_402": "DeepSeek 余额不足", "HTTP_401": "DeepSeek 密钥无效", "HTTP_429": "DeepSeek 暂时限流"][error ?? ""] ?? "没有出成"
            default: return "\(questions.count) 道" + ((rejected ?? []).isEmpty ? "" : "，另有 \(rejected!.count) 道不合格已去掉")
            }
        }
    }
    struct Question: Codable, Identifiable { let id: Int, kind: String, prompt: String, options: [String], answers: [String], explanation: String?, evidence: String? }
}

/// 导入前的挑选和改动，只存在本机：不用的题、改过的题、自己加的题。规则与网页端一致。
struct QuizPicks: Codable, Equatable {
    var off: Set<String> = []
    var edits: [String: QuestionForm] = [:]
    var added: [QuestionForm] = []

    struct Row: Identifiable { let id: String, form: QuestionForm, source: QuizMaker.Question?, edited: Bool }
    func rows(_ all: [QuizMaker.Question]) -> [Row] {
        all.map { q in let k = String(q.id); return Row(id: k, form: edits[k] ?? QuestionForm(q), source: q, edited: edits[k] != nil) } + added.map { Row(id: $0.id.uuidString, form: $0, source: nil, edited: false) }
    }
    func used(_ all: [QuizMaker.Question]) -> [Row] { rows(all).filter { !off.contains($0.id) } }
    mutating func flip(_ id: String) { if off.remove(id) == nil { off.insert(id) } }
    /// 存下编辑结果；改回和原题一样就算没改过。
    mutating func put(_ f: QuestionForm, _ source: QuizMaker.Question?) {
        if let source { edits[String(source.id)] = f.own() == QuestionForm(source).own() ? nil : f }
        else if let i = added.firstIndex(where: { $0.id == f.id }) { added[i] = f } else { added.append(f) }
    }
    mutating func remove(_ id: String) { added.removeAll { $0.id.uuidString == id }; off.remove(id) }

    struct Own: Encodable, Equatable { let id: Int?, kind: String, prompt: String, options: [String], answers: [String] }
    /// 没改的只提交题号，改过的和自己加的提交全文。
    enum Item: Encodable {
        case same(Int), own(Own)
        func encode(to e: Encoder) throws { var c = e.singleValueContainer(); switch self { case .same(let id): try c.encode(id); case .own(let o): try c.encode(o) } }
    }
    func items(_ all: [QuizMaker.Question]) -> [Item] { used(all).map { r in if let s = r.source, !r.edited { .same(s.id) } else { .own(r.form.own(r.source?.id)) } } }
}

extension QuestionForm {
    init(_ q: QuizMaker.Question) {
        self.init(QuestionKind(rawValue: q.kind) ?? .singleChoice)
        prompt = q.prompt
        if !q.options.isEmpty { options = q.options.map { Option(text: $0, right: q.answers.contains($0)) } } else if !q.answers.isEmpty { refs = q.answers.map { Ref(text: $0) } }
    }
    func own(_ id: Int? = nil) -> QuizPicks.Own { let b = body; return .init(id: id, kind: b.questionType, prompt: b.prompt, options: b.options, answers: b.correctAnswers) }
    /// AI 出题里改题、加题时还差什么。
    var lackOwn: String? {
        if let s = lack() { return s }
        if kind == .multipleChoice, filledOptions.count(where: \.right) < 2 { return "多选题至少要有两个正确答案，只有一个请改成单选题" }
        if prompt.trimmed.count > 2000 { return "题目最多 2000 字" }
        if kind.isChoice, filledOptions.count > 10 { return "最多 10 个选项" }
        if kind == .fillBlank, filledRefs.count > 20 { return "参考答案最多 20 个" }
        return (filledOptions.map(\.text) + filledRefs).contains { $0.count > 500 } ? "每个选项和答案最多 500 字" : nil
    }
}

struct QuizSources: Codable {
    let members: Int, total: Int
    var items: [Item]
    struct Item: Codable, Identifiable { let id: Int, day: String, topicId: Int?, title: String, questions: Int?, readCount: Int? }
}

/// 出一份题的要求。编号随表单生成：没收到回音再提交一次，也不会重复出题。
struct QuizOrder: Encodable, Equatable {
    var setId = UUID().uuidString.lowercased()
    var title = "", issues: [Int] = [], perArticle = 3, kinds = ["single_choice", "multiple_choice"]
}

// MARK: 疑似重复

struct SimilarPage: Codable {
    var total: Int, items: [SimilarPair]
    let bands: [Band]?
    struct Band: Codable { let from: Int, count: Int }
    func count(_ n: Int) -> Int? { bands?.first { $0.from == n }?.count }
}

/// 内容可能重复的两篇。标题和简介来自外部文章，只当文字显示。
struct SimilarPair: Codable, Identifiable {
    let similarity: Double, decision: String?, keep: Int?, decidedBy: String?, version: String
    let a: Side, b: Side
    var id: String { "\(a.articleId)-\(b.articleId)" }
    var isDuplicate: Bool { decision == "duplicate" }

    struct Side: Codable, Identifiable {
        let articleId: Int, title: String, titleZh: String?, summary: String?, excerpt: String?, source: String?, url: String?, publishedAt: String?
        let topicId: Int?, level: Int?, minutes: Double?, issue: String?, removed: Bool?
        var id: Int { articleId }
        var name: String { titleZh?.nilIfBlank ?? title }
    }
    func other(_ x: Side) -> Side { x.articleId == a.articleId ? b : a }
    private func chosen(_ x: Side) -> Bool { isDuplicate && keep == x.articleId }
    func isGone(_ x: Side) -> Bool { isDuplicate && !chosen(x) || x.removed == true }
    func isKept(_ x: Side) -> Bool { chosen(x) && !isGone(x) }
    /// 有一篇在别的组里已去掉，这一组不能换着留（两篇都留仍可以）。
    var isHeld: Bool { [a, b].contains { $0.removed == true && !(isDuplicate && keep != $0.articleId) } }
    /// 要不要给“只留这篇”按钮。
    func asks(_ x: Side) -> Bool { !isHeld && !chosen(x) }
    /// 另一篇已经推送过就不能去掉，只能留它或两篇都留。
    func canKeep(_ x: Side) -> Bool { asks(x) && other(x).issue != "published" }

    struct Verdict: Encodable { let a: Int, b: Int, decision: String, keep: Int?, version: String }
    func verdict(_ keep: Side?) -> Verdict { Verdict(a: a.articleId, b: b.articleId, decision: keep == nil ? "different" : "duplicate", keep: keep?.articleId, version: version) }
    func said(_ keep: Side?) -> String { keep.map { "只留《\($0.name)》，另一篇不会再推" } ?? "两篇都留，以后不再提示" }
}

struct Plan: Codable {
    let configured: Bool, enabled: Bool?, perDay: Int?, missing: Int?, nextDay: String?
    let items: [Item]?, sources: [Source]?, evaluation: Evaluation?
    struct Item: Codable, Identifiable { let id: Int, title: String, topic: String, source: String, stage: String }
    struct Source: Codable, Identifiable { let name: String, error: String?, total: Int?, remaining: Int?, gapAt: String?, syncedAt: String?; var id: String { name } }
    struct Evaluation: Codable { let used: Int?, dailyCalls: Int?, enabled: Bool?, paused: Flag? }
    /// 有时是原因文字，有时是真假。
    struct Flag: Codable { let on: Bool; init(from d: Decoder) throws { let c = try d.singleValueContainer(); on = (try? c.decode(Bool.self)) ?? !((try? c.decode(String.self)) ?? "").isEmpty }; func encode(to e: Encoder) throws { var c = e.singleValueContainer(); try c.encode(on) } }
}

enum Stage {
    static func label(_ s: String?) -> String { ["ready": "可发布", "review": "待复核", "checking": "自动检查中", "translating": "翻译中", "queued": "待翻译", "new": "未翻译", "blocked": "检查未通过", "original": "中文原文"][s ?? ""] ?? s ?? "" }
}

// MARK: 批阅

struct Sheet: Codable, Identifiable {
    let id: Int, username: String, status: String, submittedAt: String?, totalScore: Double?, isPreview: Bool?
    let answers: [QuizResult.Item]
    var isGraded: Bool { status == "graded" }
    var name: String { isPreview == true ? "我的预览" : username }
}

struct GradeForm: Codable, Equatable {
    struct Item: Codable, Equatable { var score = ""; var comment = "" }
    var items: [Int: Item] = [:]
}

// MARK: 历史主题与考核

struct OldTopic: Codable, Identifiable {
    let id: Int, title: String, description: String?, createdByName: String?, createdAt: String?, materialCount: Int?
    let latestAssessment: Brief?, materials: [Material]?, assessments: [Assessment]?
    struct Brief: Codable { let id: Int; let status: String }
    struct Material: Codable, Identifiable { let id: Int, originalName: String, fileSize: Int, previewKind: String? }
    struct Assessment: Codable, Identifiable { let id: Int, roundNo: Int, status: String, authorName: String?, authorId: Int?, totalScore: Double?, questionCount: Int? }
    static func label(_ s: String) -> String { ["drafting": "出题中", "answering": "答题中", "grading": "批改中", "published": "已公示"][s] ?? s }
}
struct OldPaper: Codable { let topicId: Int?, roundNo: Int?, status: String, alreadySubmitted: Bool?, questions: [OldQuestion] }
struct OldQueue: Codable {
    let items: [Item], pendingCount: Int, totalShort: Int
    struct Item: Codable, Identifiable { let answerId: Int, userName: String, questionPrompt: String, maxScore: Double, referenceAnswer: Answer?, response: Answer?, currentScore: Double?, graded: Bool, comment: String?; var id: Int { answerId } }
}
struct OldResults: Codable {
    let questions: [OldQuestion], people: [Person], absent: [Absent]?
    struct Person: Codable, Identifiable { let userId: Int?, userName: String, totalScore: Double?, objectiveScore: Double?, subjectiveScore: Double?, answers: [Row]; var id: String { "\(userId ?? 0)\(userName)" } }
    struct Row: Codable, Hashable { let questionId: Int, response: Answer?, score: Double?, graderComment: String? }
    struct Absent: Codable, Hashable { let userName: String }
}

// MARK: 分享码

struct ShareCode: Codable, Identifiable { let code: String, filename: String, size: Int?, expiresAt: String?, qrText: String?; var id: String { code } }

enum FileRules {
    /// 课程附件能上传的类型，与服务端一致。
    static let types: Set<String> = ["csv", "doc", "docx", "gif", "jpeg", "jpg", "markdown", "md", "pdf", "png", "ppt", "pptx", "txt", "webp", "xls", "xlsx"]
    static let limit = 100 * 1024 * 1024
    /// 文件名不合适时返回原因；limited 为真时检查类型。
    static func problem(_ name: String, limited: Bool) -> String? {
        let n = name.trimmed, ext = (n as NSString).pathExtension.lowercased()
        if n.isEmpty { return "请填写文件名" }
        if n.contains(where: { #"\/:*?"<>|"#.contains($0) || $0.isNewline }) { return #"文件名不能包含 \ / : * ? " < > |"# }
        if limited, !types.contains(ext) { return ext.isEmpty ? "文件名缺少后缀" : "这里不支持 .\(ext) 文件" }
        return nil
    }
    /// 输入的分享码，也接受二维码里的链接。
    static func code(_ raw: String) -> String? {
        let link = raw.firstMatch(of: /[?&]code=([0-9A-Za-z]+)/).map { String($0.1) }, c = link ?? raw.filter { !$0.isWhitespace }
        return c.wholeMatch(of: /[0-9A-Za-z]{4,12}/) == nil ? nil : c
    }
}
