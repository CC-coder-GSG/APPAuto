import Foundation

/// 外部文章用的 Markdown 解析。只产生文字与排版，不执行 HTML；链接和图片只放行 http(s)。
indirect enum MDBlock: Equatable {
    case heading(Int, String)
    case paragraph(String)
    case code(String)
    case quote([MDBlock])
    case list(ordered: Bool, start: Int, items: [[MDBlock]])
    case table([[String]])
    case image(URL, String)
    case rule
}

enum Markdown {
    static func parse(_ text: String) -> [MDBlock] {
        blocks(text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\t", with: "    ").components(separatedBy: "\n"), 0)
    }

    private static func match(_ line: String, _ pattern: String) -> [String]? {
        guard let re = try? NSRegularExpression(pattern: pattern), let m = re.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) else { return nil }
        return (0..<m.numberOfRanges).map { Range(m.range(at: $0), in: line).map { String(line[$0]) } ?? "" }
    }
    private static let fence = #"^\s{0,3}(`{3,}|~{3,})[^`]*$"#
    private static let head = #"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$"#
    private static let ruleLine = #"^\s{0,3}([-*_])(\s*\1){2,}\s*$"#
    private static let item = #"^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\S.*)?$"#
    private static let tableRule = #"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$"#
    private static let onlyImage = #"^\s*!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?[^)]*\)\s*$"#
    private static func indent(_ l: String) -> Int { l.prefix { $0 == " " }.count }
    private static func blank(_ l: String) -> Bool { l.allSatisfy(\.isWhitespace) }

    private static func blocks(_ lines: [String], _ depth: Int) -> [MDBlock] {
        var out: [MDBlock] = [], i = 0
        if depth > 8 { return [.paragraph(lines.joined(separator: "\n"))] }
        while i < lines.count {
            let line = lines[i]
            if blank(line) { i += 1; continue }
            if let m = match(line, fence) {
                let mark = m[1], pad = indent(line)
                var body: [String] = []
                i += 1
                while i < lines.count, !(lines[i].trimmed.hasPrefix(mark) && lines[i].trimmed.allSatisfy { $0 == mark.first }) {
                    body.append(String(lines[i].dropFirst(min(pad, indent(lines[i])))))
                    i += 1
                }
                i += 1
                out.append(.code(body.joined(separator: "\n")))
            } else if let m = match(line, head) {
                out.append(.heading(m[1].count, m[2])); i += 1
            } else if match(line, ruleLine) != nil {
                out.append(.rule); i += 1
            } else if let m = match(line, onlyImage), let u = m[2].webURL {
                out.append(.image(u, m[1])); i += 1
            } else if line.trimmed.hasPrefix(">") {
                var body: [String] = []
                while i < lines.count, !blank(lines[i]), lines[i].trimmed.hasPrefix(">") || !starts(lines[i]) {
                    let t = lines[i].drop { $0 == " " }
                    body.append(t.hasPrefix("> ") ? String(t.dropFirst(2)) : t.hasPrefix(">") ? String(t.dropFirst()) : String(t))
                    i += 1
                }
                out.append(.quote(blocks(body, depth + 1)))
            } else if match(line, item) != nil {
                out.append(list(lines, &i, depth))
            } else if line.contains("|"), i + 1 < lines.count, lines[i + 1].contains("-"), match(lines[i + 1], tableRule) != nil, cells(line).count == cells(lines[i + 1]).count {
                var rows = [cells(line)]
                i += 2
                while i < lines.count, !blank(lines[i]), lines[i].contains("|") {
                    var r = cells(lines[i])
                    while r.count < rows[0].count { r.append("") }
                    rows.append(Array(r.prefix(rows[0].count)))
                    i += 1
                }
                out.append(.table(rows))
            } else {
                var body = [line.trimmed]
                i += 1
                while i < lines.count, !blank(lines[i]), !starts(lines[i]) { body.append(lines[i].trimmed); i += 1 }
                out.append(.paragraph(body.joined(separator: "\n")))
            }
        }
        return out
    }

    private static func starts(_ l: String) -> Bool {
        l.trimmed.hasPrefix(">") || [fence, head, ruleLine, item].contains { match(l, $0) != nil }
    }

    private static func list(_ lines: [String], _ i: inout Int, _ depth: Int) -> MDBlock {
        let first = match(lines[i], item)!
        let base = first[1].count, ordered = first[2].first!.isNumber
        var items: [[MDBlock]] = []
        while i < lines.count, let m = match(lines[i], item), abs(m[1].count - base) < 2, m[2].first!.isNumber == ordered {
            let width = m[1].count + m[2].count + min(m[3].count, 4)
            var body = [m[4]]
            i += 1
            while i < lines.count {
                let l = lines[i]
                if blank(l) {
                    // 空行后仍缩进的内容属于这一项
                    guard let next = lines[(i + 1)...].first(where: { !blank($0) }), indent(next) >= min(width, base + 2) else { break }
                    body.append("")
                } else if indent(l) >= min(width, base + 2) { body.append(String(l.dropFirst(min(width, indent(l)))))
                } else if starts(l) || body.last.map(blank) == true { break
                } else { body.append(l.trimmed) }
                i += 1
            }
            items.append(blocks(body, depth + 1))
            while i < lines.count, blank(lines[i]), lines[(i + 1)...].first(where: { !blank($0) }).flatMap({ match($0, item) }).map({ abs($0[1].count - base) < 2 }) == true { i += 1 }
        }
        return .list(ordered: ordered, start: Int(first[2].prefix { $0.isNumber }) ?? 1, items: items)
    }

    private static func cells(_ line: String) -> [String] {
        var s = line.trimmed, out = [""], escaped = false
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|") && !s.hasSuffix("\\|") { s.removeLast() }
        for ch in s {
            if escaped { out[out.count - 1] += ch == "|" ? "|" : "\\" + String(ch); escaped = false }
            else if ch == "\\" { escaped = true }
            else if ch == "|" { out.append("") }
            else { out[out.count - 1].append(ch) }
        }
        return out.map(\.trimmed)
    }

    /// 给正文里的术语加上注释标记，规则与网页端一致：每段文章里每个词只标第一次，长的词优先，
    /// 标题、代码和链接里不标；英文按整词匹配，允许复数。返回值以原始文本为键。
    static func mark(_ blocks: [MDBlock], _ notes: [TermNote], english: Bool = false) -> [String: AttributedString] {
        let words = notes.enumerated().compactMap { i, t -> (word: String, index: Int)? in
            let w = (english ? t.en : t.zh).trimmed
            return w.count > 1 && t.note.nilIfBlank != nil ? (w, i) : nil
        }.sorted { $0.word.count > $1.word.count }
        guard !words.isEmpty else { return [:] }
        let body = words.map { NSRegularExpression.escapedPattern(for: $0.word) }.joined(separator: "|")
        guard let re = try? NSRegularExpression(pattern: english ? "(?<![\\w-])(?:\(body))(?=s?(?![\\w-]))" : body, options: english ? .caseInsensitive : []) else { return [:] }
        var out: [String: AttributedString] = [:], used: Set<Int> = []

        func one(_ s: String) {
            guard out[s] == nil else { return }
            var a = inline(s)
            let runs = a.runs.filter { $0.link == nil && $0.inlinePresentationIntent?.contains(.code) != true }.map(\.range)
            var hits: [(Range<AttributedString.Index>, Int)] = []
            for range in runs {
                let text = String(a[range].characters)
                for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                    guard let r = Range(m.range, in: text), let k = words.first(where: { english ? $0.word.lowercased() == text[r].lowercased() : $0.word == text[r] })?.index, used.insert(k).inserted else { continue }
                    let from = a.characters.index(range.lowerBound, offsetBy: text.distance(from: text.startIndex, to: r.lowerBound))
                    hits.append((from..<a.characters.index(from, offsetBy: text.distance(from: r.lowerBound, to: r.upperBound)), k))
                }
            }
            for (r, k) in hits { a[r].link = TermNote.url(k) }
            if !hits.isEmpty { out[s] = a }
        }
        func walk(_ blocks: [MDBlock]) {
            for b in blocks {
                switch b {
                case .paragraph(let t): one(t)
                case .quote(let inner): walk(inner)
                case .list(_, _, let items): items.forEach(walk)
                case .table(let rows): rows.joined().forEach(one)
                case .heading, .code, .image, .rule: break
                }
            }
        }
        walk(blocks)
        return out
    }

    /// 行内样式交给系统解析；去掉不安全的链接和行内图片地址。
    static func inline(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(allowsExtendedAttributes: false, interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        let source = text.replacingOccurrences(of: #"<br\s*/?>"#, with: "\n", options: .regularExpression)
        guard var a = try? AttributedString(markdown: source, options: options) else { return AttributedString(text) }
        for run in a.runs {
            if let u = run.link, u.absoluteString.webURL == nil { a[run.range].link = nil }
            if run.imageURL != nil { a[run.range].imageURL = nil }
        }
        return a
    }
}
