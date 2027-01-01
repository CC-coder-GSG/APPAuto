import Foundation

// 字段名与平台接口一致（下划线转驼峰）。可能缺失的字段一律可选，避免一个字段变化导致整页打不开。

struct User: Codable, Equatable {
    let id: Int
    let username: String
    let displayName: String?
    let role: String
    var isAdmin: Bool { role == "admin" }
    var name: String { displayName?.nilIfBlank ?? username }
}

// MARK: 学习内容与答题

struct LearnContent: Codable, Identifiable, Hashable {
    let id: Int
    let kind: String
    let title: String
    let description: String?
    let body: String?
    let resourceUrl: String?
    let published: Bool
    let creatorId: Int?
    let creatorName: String
    let createdAt: String?
    let files: [Attachment]
    var isCourse: Bool { kind == "course" }
}

struct Attachment: Codable, Identifiable, Hashable {
    let id: Int
    let originalName: String
    let fileSize: Int
    let previewKind: String
}

struct Quiz: Codable, Identifiable, Hashable {
    let id: Int
    let title: String
    let description: String?
    let contentId: Int?
    let status: String
    let creatorName: String
    let isCreator: Bool
    let questionCount: Int
    let totalPoints: Double
    let resultsReleased: Bool
    let mySubmission: Submission?
    let questions: [Question]?
    /// 出题人试答过、还没清掉的预览答卷。
    let previewSubmissionId: Int?

    struct Submission: Codable, Hashable {
        let submittedAt: String?
        let totalScore: Double?
    }
    var isTodo: Bool { status == "open" && !isCreator && mySubmission == nil }
}

struct Question: Codable, Identifiable, Hashable {
    let id: Int
    let questionType: String
    let prompt: String
    let score: Double
    let options: [String]
    let fillGradingMode: String?
    let matchCount: Int?
    var correctAnswers: [String]? // 只有出题人能看到
    var kind: QuestionKind { QuestionKind(rawValue: questionType) ?? .shortAnswer }
}

enum QuestionKind: String, Codable {
    case singleChoice = "single_choice", multipleChoice = "multiple_choice", fillBlank = "fill_blank", shortAnswer = "short_answer"
    case judge // 只有历史考核用
    var label: String {
        switch self { case .singleChoice: "单选题"; case .multipleChoice: "多选题"; case .fillBlank: "填空题"; case .shortAnswer: "简答题"; case .judge: "判断题" }
    }
    var isChoice: Bool { self == .singleChoice || self == .multipleChoice }
}

/// 答案可能是一段文字、一组选项或空。
enum Answer: Codable, Hashable {
    case none, text(String), list([String])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .none } else if let s = try? c.decode(String.self) { self = .text(s) } else if let b = try? c.decode(Bool.self) { self = .text(String(b)) } else { self = .list((try? c.decode([String].self)) ?? []) }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self { case .none: try c.encodeNil(); case .text(let s): try c.encode(s); case .list(let l): try c.encode(l) }
    }
    var isAnswered: Bool {
        switch self { case .none: false; case .text(let s): s.nilIfBlank != nil; case .list(let l): !l.isEmpty }
    }
    var picks: [String] {
        switch self { case .none: []; case .text(let s): [s]; case .list(let l): l }
    }
    var display: String { isAnswered ? picks.joined(separator: "；") : "未作答" }
}

struct QuizResult: Codable {
    let released: Bool
    let submittedAt: String?
    let score: Double?
    let totalPoints: Double?
    let showAnswers: Bool?
    let answers: [Item]

    struct Item: Codable, Identifiable {
        let questionId: Int
        let position: Int?
        let questionType: String
        let prompt: String
        let options: [String]?
        let maxScore: Double
        let answer: Answer?
        let isCorrect: Bool?
        let awardedScore: Double?
        let correctAnswers: [String]?
        let reviewerComment: String?
        var id: Int { questionId }
    }
}

struct QuizStats: Codable {
    let expectedCount: Int
    let submittedCount: Int
    let gradedCount: Int?
    let questions: [Item]

    struct Item: Codable, Identifiable {
        let id: Int
        let position: Int?
        let questionType: String
        let prompt: String
        let options: [String]?
        let correctAnswers: [String]?
        let answeredCount: Int
        let correctRate: Double?
        let answers: [Row]
    }
    struct Row: Codable, Hashable {
        let username: String
        let answer: Answer?
        let isCorrect: Bool?
    }
}

// MARK: 每日文章

struct DailyList: Codable, Equatable {
    let configured: Bool
    let stale: Bool?
    let today: String?
    let state: String
    let publishAt: String?
    let topics: [Topic]?
    var items: [DailyCard]
    let more: Bool?
    var restName: String? = nil
    var nextDay: String? = nil
    var todayTopics: [Topic]? = nil

    struct Topic: Codable, Identifiable, Hashable { let id: Int; let name: String; let count: Int; var coming: Int? = nil }
    static let empty = DailyList(configured: false, stale: nil, today: nil, state: "off", publishAt: nil, topics: [], items: [], more: false)
    var todayItems: [DailyCard] { items.filter { $0.day == today } }

    /// 今天的一个板块：已推的文章和稍后还会推几篇。
    struct Shelf: Identifiable, Equatable { let id: Int, name: String; var coming: Int; var items: [DailyCard]; var isRead: Bool { items.allSatisfy(\.read) } }
    /// 今天各板块几篇，没读的排前面。旧版服务端没给安排时按文章本身统计。
    var shelves: [Shelf] {
        guard configured else { return [] }
        var out = (todayTopics ?? []).map { Shelf(id: $0.id, name: $0.name, coming: $0.coming ?? 0, items: []) }
        for x in todayItems {
            if let i = out.firstIndex(where: { $0.id == (x.topicId ?? 0) }) { out[i].items.append(x) } else { out.append(Shelf(id: x.topicId ?? 0, name: x.topic, coming: 0, items: [x])) }
        }
        out = out.filter { !$0.items.isEmpty || $0.coming > 0 }.map { var s = $0; s.items = s.items.filter { !$0.read } + s.items.filter(\.read); return s }
        return out.filter { !$0.isRead } + out.filter(\.isRead)
    }
    /// 今天没有文章时的说明。
    var quiet: String? {
        guard configured, todayItems.isEmpty else { return nil }
        let next = nextDay.map { "，下次 \(PushDay.name($0)) 推送" } ?? ""
        switch state {
        case "waiting": return "今天的文章 \(publishAt ?? "") 发布"
        case "rest_day": return (restName.map { "\($0)假期" } ?? "今天休息") + (next.isEmpty ? "，可以看看往期文章" : next)
        default: return next.isEmpty ? nil : "今天没有新文章" + next
        }
    }
}

struct DailyCard: Codable, Identifiable, Hashable {
    let id: Int
    let day: String
    let topicId: Int?
    let topic: String
    let title: String
    let source: String
    let minutes: Int?
    let difficulty: Int?
    var reason: String?
    var read: Bool
    var meta: String {
        let level = ["", "入门", "初级", "中级", "高级", "专家"]
        let d = difficulty.flatMap { level.indices.contains($0) ? level[$0] : nil } ?? ""
        return [source, "约\u{a0}\(max(1, minutes ?? 1))\u{a0}分钟", d].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct DailyArticle: Codable {
    let id: Int
    let topicId: Int?
    let topic: String
    let title: String
    let sourceTitle: String?
    let author: String?
    let url: String?
    let source: String
    let license: String?
    let licenseUrl: String?
    let reason: String?
    let minutes: Int?
    let difficulty: Int?
    let sections: [Section]
    let termNotes: [TermNote]
    let original: Bool?
    let reposted: Bool?
    let reviewed: Bool?
    /// 书籍连载：这是第几节、共几节。
    let book: BookPart?
    var read: Bool
    struct BookPart: Codable, Hashable {
        let no: Int, total: Int
        var theme: String?, chapter: String?
        /// 已经推送的上一节、下一节。
        var prev: Near?, next: Near?
        struct Near: Codable, Hashable { let id: Int; let title: String }
    }
    /// 中文书的一节：简介取自正文开头，不是 AI 写的。
    var isBookText: Bool { book != nil && original == true }
    /// 团队自己写的课程，没有外部原文。
    var isLesson: Bool { original == true && reposted != true }
    var card: DailyCard { DailyCard(id: id, day: "", topicId: topicId, topic: topic, title: title, source: source, minutes: minutes, difficulty: difficulty, reason: reason, read: read) }
    /// 署名说明：转载、机器翻译、是否经过人工复核要如实区分。
    var statement: String {
        isLesson ? "团队整理的课程，参考资料和许可见文中说明。" : reposted == true ? (book != nil ? "本文为书中原文，未作改动。" : "本文为中文原文，未作改动。") : reviewed == false ? "本文为机器翻译，已通过自动检查，还没有人工复核，有疑问请对照原文。" : "本文为机器翻译并经人工复核，有改动。"
    }
    /// 课程第一段如果只是标题，页面顶部已经有了，不重复显示。
    var shownSections: [Section] { original == true && sections.first?.zh.trimmed == "# \(title)" ? Array(sections.dropFirst()) : sections }

    struct Section: Codable, Hashable {
        let zh: String
        let en: String
        var isSame: Bool { zh.trimmed == en.trimmed }
    }
}

struct TermNote: Codable, Hashable, Identifiable {
    var en: String
    var zh: String
    var note: String
    var origin: String?

    var id: String { zh + "\n" + en }
    static func url(_ i: Int) -> URL { URL(string: "qalearn-term://\(i)")! }
    static func index(_ url: URL) -> Int? { url.scheme == "qalearn-term" ? url.host().flatMap { Int($0) } : nil }
}

// MARK: 运行异常

struct Health: Codable, Equatable {
    let alerts: [Alert]
    struct Alert: Codable, Hashable {
        let level: String?
        var code: String? = nil
        let title: String
        let detail: String?
        let since: String?
        var isError: Bool { level == "error" }
        var key: String { code ?? title }
    }
}

// MARK: 内容复核

struct ReviewList: Codable, Equatable {
    let configured: Bool
    let pendingCount: Int
    let autoCount: Int?
    let items: [ReviewCard]
}

struct ReviewFlag: Codable, Hashable {
    let code: String
    let section: Int?
    let label: String
    let hint: String
}

struct ReviewDecision: Codable, Hashable {
    let decision: String
    let reason: String
    let reviewer: String
    let reviewedAt: String?
    var allowed: Bool { decision == "allow" }
}

struct ReviewCard: Codable, Identifiable, Hashable {
    let documentId: Int
    let title: String
    let sourceTitle: String
    let translationVersion: String
    let gateStatus: String
    let flags: [ReviewFlag]
    let review: ReviewDecision?
    let sourceUrl: String?
    let original: Bool?
    let autoPass: AutoPass?
    var id: Int { documentId }
    var kind: ReviewKind { ReviewKind(url: sourceUrl, original: original) }
    var status: String { gateStatus == "ready" && autoPass != nil ? "auto" : gateStatus }
    var flagCount: Int { flags.count { $0.section != nil } }
}

struct ReviewItem: Codable, Identifiable {
    let documentId: Int
    let auditId: String?
    let title: String
    let sourceTitle: String
    let sourceAuthor: String?
    let sourceUrl: String?
    let translationVersion: String
    let gateStatus: String
    let flags: [ReviewFlag]
    let errors: [ReviewFlag]
    let review: ReviewDecision?
    let revisedBy: String?
    let supersededBy: Int?
    let termNotes: [TermNote]
    let sections: [Section]
    let original: Bool?
    let autoPass: AutoPass?
    let siblings: [Sibling]?
    var id: Int { documentId }
    var kind: ReviewKind { ReviewKind(url: sourceUrl, original: original) }
    struct Sibling: Codable, Hashable { let documentId: Int; let translationVersion: String; let gateStatus: String }

    struct Section: Codable, Identifiable, Hashable {
        let no: Int
        let source: String
        let target: String
        let flags: [ReviewFlag]
        var id: Int { no }
        var isSame: Bool { source.trimmed == target.trimmed }
        var isCode: Bool { source.trimmed.hasPrefix("```") || source.trimmed.hasPrefix("~~~") }
    }
    /// 自动通过、还没有人看过：可以确认、修改或撤下。
    var isPassed: Bool { gateStatus == "ready" && autoPass != nil }
    /// 原文已更新、自动通过的旧译文还在读者那里：只能撤下。
    var isStale: Bool { gateStatus == "stale_source" && autoPass != nil }
    var isPending: Bool { auditId != nil && (gateStatus == "review" || isPassed) }
    var canReject: Bool { isPending || (isStale && auditId != nil) }
    /// 通过之后又改过的新版本：还要改就改新版。
    var isRevised: Bool { (siblings ?? []).contains { $0.documentId > documentId && ["audit_required", "review", "blocked", "ready"].contains($0.gateStatus) } }
    var isEditable: Bool { auditId != nil && ["review", "blocked", "ready"].contains(gateStatus) && !(gateStatus == "ready" && isRevised) && kind != .original }
    var status: String { isPassed ? "auto" : gateStatus }
}

/// 自动通过时的依据。
struct AutoPass: Codable, Hashable { let passedAt: String?; let score: Double?; let minScore: Double?; let marks: Int? }

/// 复核的内容：外文译文、团队自编课程（没有外文原文）、中文原文（没有译文，不能改）。
enum ReviewKind {
    case translation, lesson, original
    init(url: String?, original: Bool?) { self = url?.hasPrefix("internal:lessons/") == true ? .lesson : original == true ? .original : .translation }
    var thing: String { self == .translation ? "这份译文" : "这篇文章" }
}

enum Gate {
    static func label(_ s: String) -> String {
        ["review": "待复核", "auto": "自动通过", "ready": "已通过", "rejected": "已退回", "blocked": "检查未通过", "stale_source": "原文已更新", "audit_required": "正在自动检查", "superseded": "已被修改版取代"][s] ?? s
    }
}

// MARK: 小工具

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var nilIfBlank: String? { trimmed.isEmpty ? nil : self }
    /// 外部数据里的网址只接受 http(s)。
    var webURL: URL? {
        guard let u = URL(string: trimmed), let s = u.scheme?.lowercased(), s == "https" || s == "http", u.host() != nil else { return nil }
        return u
    }
}

extension Double {
    var points: String { formatted(.number.precision(.fractionLength(0...2)).grouping(.never)) }
}

enum When {
    /// 服务端时间为 UTC，部分字段不带时区标记。
    static func date(_ raw: String?) -> Date? {
        guard var s = raw?.nilIfBlank else { return nil }
        if s.range(of: #"(Z|[+-]\d\d:?\d\d)$"#, options: .regularExpression) == nil { s += "Z" }
        s = s.replacingOccurrences(of: #"\.\d+"#, with: "", options: .regularExpression)
        return try? Date(s, strategy: .iso8601)
    }
    static func text(_ raw: String?, now: Date = .now, calendar: Calendar = .current) -> String {
        guard let d = date(raw) else { return "" }
        let c = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: d)
        let time = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
        if calendar.isDate(d, inSameDayAs: now) { return "今天 " + time }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) { return "昨天 " + time }
        let year = c.year == calendar.component(.year, from: now) ? "" : "\(c.year ?? 0)年"
        return "\(year)\(c.month ?? 0)月\(c.day ?? 0)日"
    }
    /// 每日文章的日期是北京时间的日历日，只比较日期，不换算时区。
    static func day(_ day: String, today: String?) -> String {
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return day }
        if let today, let a = try? Date(day + "T00:00:00Z", strategy: .iso8601), let b = try? Date(today + "T00:00:00Z", strategy: .iso8601) {
            let gap = Int((b.timeIntervalSince(a) / 86400).rounded())
            if gap == 0 { return "今天" }
            if gap == 1 { return "昨天" }
        }
        return (today?.hasPrefix("\(p[0])-") == true ? "" : "\(p[0])年") + "\(p[1])月\(p[2])日"
    }
}
