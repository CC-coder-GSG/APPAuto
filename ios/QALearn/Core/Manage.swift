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

struct Steer: Codable, Equatable {
    let configured: Bool
    let supported: Bool
    var enabled: Bool?
    var publishAt: String?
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

    struct Auto: Codable, Equatable {
        let score: Int?, marks: Int, setBy: String?, unseen: Int?
        let pending: [Waiting]
        struct Waiting: Codable, Hashable { let title: String; let score: Double?; let marks: Int?; let why: String?; let documentId: Int? }
        var now: String { score.map { "评分 \($0) 以上，自动检查\(marks > 0 ? "最多标出 \(marks) 处" : "一处都没有标出")" } ?? "未开启，每篇都等你复核" }
    }
    /// 未来五周里的一天：各板块几篇、为什么是这个安排、已经推了几篇。
    struct Day: Codable, Hashable, Identifiable {
        let day: String, slots: Slots, own: Bool, version: String, setBy: String?, name: String?, work: Bool, done: Slots
        var id: String { day }
        /// 这天还要推几篇：逐个板块算，换过板块的日子已推的不能抵别的板块。
        func left(_ queued: [SteerItem] = []) -> Int { slots.reduce(0) { s, x in s + Swift.max(0, x.value - (done[x.key] ?? 0) - queued.count { "\($0.topicId ?? 0)" == x.key }) } }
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
        return original == true ? "中文原文，复核通过才会推送" : "已译好，复核通过才会推送"
    }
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
