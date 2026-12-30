import Foundation

/// 出题时的一道题。答题活动和历史考核共用，历史考核多一种判断题。规则与网页端一致。
struct QuestionForm: Codable, Equatable, Identifiable {
    struct Option: Codable, Equatable, Identifiable { var id = UUID(); var text = ""; var right = false }
    struct Ref: Codable, Equatable, Identifiable { var id = UUID(); var text = "" }
    var id = UUID()
    var kind: QuestionKind
    var prompt = ""
    var score: String
    var options = (0..<4).map { _ in Option() }
    var refs = [Ref()]
    var mode = "exact"
    var count = "1"
    var yes = true

    init(_ kind: QuestionKind) { self.kind = kind; score = kind == .shortAnswer ? "5" : "2" }

    /// 填空批改方式：键、名称、说明。
    static let modes: [(id: String, name: String, hint: String)] = [
        ("exact", "必须一字不差", "与任一参考答案完全一致才得分"),
        ("contains", "包含答案即可", "连续包含任一参考答案即得分，不区分英文大小写"),
        ("normalized", "忽略标点和空格", "去掉空白、标点并统一全半角和大小写后，与任一参考答案一致即得分"),
        ("match_any", "写出任意一个", "可以写多个，用换行、逗号或分号隔开，命中任一参考答案即得分"),
        ("match_count", "写出指定个数", "可以写多个，用换行、逗号或分号隔开，命中指定数量的不同参考答案才得分"),
    ]

    var filledOptions: [Option] { options.compactMap { o in o.text.nilIfBlank.map { Option(id: o.id, text: $0.trimmed, right: o.right) } } }
    var filledRefs: [String] { refs.compactMap { $0.text.nilIfBlank?.trimmed } }
    var points: Double? { Double(score.trimmed.replacingOccurrences(of: ",", with: ".")) }

    /// 还差什么，填完整返回空。
    func lack(old: Bool = false) -> String? {
        if prompt.trimmed.isEmpty { return "请填写题干" }
        guard let points, points > 0, points <= 10000 else { return "分值必须大于 0 且不超过 10000" }
        if old, points != points.rounded() { return "分值要填整数" }
        if kind.isChoice {
            let xs = filledOptions.map(\.text), right = options.filter(\.right)
            if xs.count < 2 { return "至少要有两个选项" }
            if Set(xs).count != xs.count { return "选项内容不能重复" }
            if right.contains(where: { $0.text.trimmed.isEmpty }) { return "正确答案的内容还没有填写" }
            if right.isEmpty { return "请选择正确答案" }
            if kind == .singleChoice, right.count > 1 { return "单选题只能有一个正确答案" }
        }
        if kind == .fillBlank {
            if filledRefs.isEmpty { return "请填写参考答案" }
            if Set(filledRefs).count != filledRefs.count { return "参考答案不能重复" }
            if mode == "match_count", !(1...filledRefs.count).contains(Int(count.trimmed) ?? 0) { return "匹配数量必须是正整数，且不能超过参考答案数量" }
        }
        return nil
    }

    mutating func setRight(_ id: UUID) {
        for i in options.indices { if options[i].id == id { options[i].right = kind == .singleChoice ? true : !options[i].right } else if kind == .singleChoice { options[i].right = false } }
    }
    mutating func change(to k: QuestionKind) {
        kind = k
        guard k == .singleChoice, let first = options.firstIndex(where: \.right) else { return }
        for i in options.indices where i != first { options[i].right = false }
    }
}

// MARK: 答题活动

extension QuestionForm {
    init(_ q: Question) {
        self.init(q.kind)
        prompt = q.prompt; score = q.score.points
        let right = q.correctAnswers ?? []
        if !q.options.isEmpty { options = q.options.map { Option(text: $0, right: right.contains($0)) } }
        if q.kind == .fillBlank, !right.isEmpty { refs = right.map { Ref(text: $0) } }
        mode = q.fillGradingMode ?? "exact"; count = String(q.matchCount ?? 1)
    }
    struct Body: Encodable { let questionType: String, prompt: String, score: Double, options: [String], correctAnswers: [String], fillGradingMode: String?, matchCount: Int }
    var body: Body {
        Body(questionType: kind.rawValue, prompt: prompt.trimmed, score: points ?? 0, options: kind.isChoice ? filledOptions.map(\.text) : [],
             correctAnswers: kind.isChoice ? filledOptions.filter(\.right).map(\.text) : kind == .fillBlank ? filledRefs : [],
             fillGradingMode: kind == .fillBlank ? mode : nil, matchCount: kind == .fillBlank && mode == "match_count" ? Int(count.trimmed) ?? 1 : 1)
    }
}

// MARK: 历史考核

/// 历史考核的题目用字母作选项编号。
struct OldQuestion: Codable, Identifiable {
    let id: Int?
    let type: String
    let prompt: String
    let score: Double
    let options: [Option]?
    let answer: Answer?
    struct Option: Codable, Hashable { let key: String; let text: String }

    static let kinds: [String: QuestionKind] = ["single": .singleChoice, "multi": .multipleChoice, "judge": .judge, "blank": .fillBlank, "short": .shortAnswer]
    var kind: QuestionKind { Self.kinds[type] ?? .shortAnswer }

    /// 作答时按普通题目显示；判断题就是“对”“错”两个选项。
    var paper: Question {
        Question(id: id ?? 0, questionType: (kind == .judge ? .singleChoice : kind).rawValue, prompt: prompt, score: score, options: kind == .judge ? ["对", "错"] : (options ?? []).map(shown), fillGradingMode: nil, matchCount: nil, correctAnswers: nil)
    }
    private func shown(_ o: Option) -> String { (options ?? []).count { $0.text == o.text } > 1 ? "\(o.text)（\(o.key)）" : o.text }
    /// 交卷时换回选项编号。
    func reply(_ a: Answer) -> Answer {
        switch kind {
        case .judge: .text(String(a.picks.first == "对"))
        case .singleChoice: (options ?? []).first { shown($0) == a.picks.first }.map { .text($0.key) } ?? .none
        case .multipleChoice: .list((options ?? []).filter { a.picks.contains(shown($0)) }.map(\.key))
        default: a.picks.first?.nilIfBlank.map { .text($0.trimmed) } ?? .none
        }
    }
    func display(_ a: Answer?) -> String {
        let xs = (a ?? .none).picks.map { k in kind == .judge ? (k.lowercased() == "true" ? "对" : "错") : options?.first { $0.key == k }.map { "\($0.key). \($0.text)" } ?? k }
        return xs.contains { !$0.isEmpty } ? xs.joined(separator: "；") : "未作答"
    }
}

extension QuestionForm {
    init(_ q: OldQuestion) {
        self.init(q.kind)
        prompt = q.prompt; score = q.score.points
        let right = (q.answer ?? .none).picks
        if let o = q.options, !o.isEmpty { options = o.map { Option(text: $0.text, right: right.contains($0.key)) } }
        if q.kind == .fillBlank || q.kind == .shortAnswer, !right.isEmpty { refs = right.map { Ref(text: $0) } }
        yes = right.first?.lowercased() != "false"
    }
    var oldBody: OldQuestion {
        let o = filledOptions.enumerated().map { (key: OptionRow.letter($0), text: $1.text, right: $1.right) }, right = o.filter(\.right).map(\.key)
        let answer: Answer = switch kind {
        case .singleChoice: right.first.map { .text($0) } ?? .none
        case .multipleChoice: .list(right)
        case .judge: .text(String(yes))
        case .fillBlank: .list(filledRefs)
        case .shortAnswer: .text(refs.first?.text.trimmed ?? "")
        }
        return OldQuestion(id: nil, type: OldQuestion.kinds.first { $0.value == kind }?.key ?? "short", prompt: prompt.trimmed, score: points ?? 0, options: kind.isChoice ? o.map { .init(key: $0.key, text: $0.text) } : nil, answer: answer)
    }
}

/// 整份题目的草稿，存在本机，保存成功或放弃后清除。
struct QuizForm: Codable, Equatable {
    var title = ""
    var description = ""
    var contentId: Int?
    var questions: [QuestionForm] = []
    /// 打开时服务端的内容，用来发现别处改过。
    var base = ""

    var total: Double { questions.reduce(0) { $0 + ($1.points ?? 0) } }
}
