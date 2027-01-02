import Foundation

// 书籍：上传有授权的电子书，拆成小节，挑好后导入，按顺序推送。规则和文字与网页端的 book-plan.js 一致。

/// 一本书连载到哪。left、now、nextDay、ends 只有新版 QA Learn 才给；有推送日时才有日期。
protocol Serial { var stage: BookState? { get }; var left: Int? { get }; var now: Bool? { get }; var nextDay: String? { get }; var ends: String? { get } }
extension Serial {
    var mark: (name: String, good: Bool)? {
        guard let s = stage else { return nil }
        return s == .stopped ? (s.name, false) : left == 0 ? ("已推完", false) : s == .paused ? (s.name, false) : now == true ? ("正在推", true) : now == false ? ("排在后面", false) : (s.name, true)
    }
    /// 能不能改推这一本。
    var canPush: Bool { now == false && (left ?? 0) > 0 && stage != .stopped }
    /// 正在推的那本：下一节哪天推、预计哪天推完。
    var when: String? { now == true ? nextDay.flatMap(Book.day).map { "\($0)推下一节" + (ends.flatMap(Book.day).map { "，预计\($0)推完" } ?? "") } : nil }
    /// 换书前说清楚后果；没有要说的返回空。
    func swap(from now: String?, translate: Bool) -> String {
        [now.map { "“\($0)”排好还没推的会退回，以后换回来时从那里接着推。" }, stage == .paused ? "这本书会继续连载。" : nil, translate ? "每节要先翻译、复核，才会推送。" : nil].compactMap(\.self).joined()
    }
}
/// “学习安排”里的一本书。
struct BookSeries: Codable, Equatable, Identifiable, Serial {
    let key: String, title: String, author: String?, theme: String, translate: Bool?, state: BookState, total: Int, published: Int, review: Int?, left: Int?, now: Bool?, next: String?, nextDay: String?, ends: String?
    var id: String { key }
    var stage: BookState? { state }
    var flow: String { ["推送了 \(published) / \(total) 节", (review ?? 0) > 0 ? "\(review!) 节待复核" : nil, when].compactMap(\.self).joined(separator: "，") }
    var upNext: String? { (left ?? 0) > 0 ? next?.nilIfBlank.map { "下一节：\($0)" } : nil }
}

struct BookShelf: Codable {
    let configured: Bool, supported: Bool
    let topics: [Topic], items: [Item]
    struct Topic: Codable { let id: Int, name: String, weekly: Int? }

    /// 现在不能导入的原因。
    var trouble: String? { !configured ? "还没有配置 QA Learn，请联系系统管理员" : !supported ? "QA Learn 还没有升级到支持书籍的版本，可以先上传和分节，升级后再导入" : nil }
    /// “书籍”板块还没有推送日时提醒。
    var noDay: String? { topics.first { $0.id == 7 && ($0.weekly ?? 0) == 0 }.map { "“\($0.name)”在“学习安排”里还没有推送日，导入后要先安排，才会开始推送" } }

    struct Item: Codable, Identifiable {
        let key: String, title: String, author: String?, createdBy: String?, createdAt: String?, hasFile: Bool
        let parts: Int, chosen: Int, sent: Int, progress: Progress?
        var id: String { key }
        struct Progress: Codable, Serial {
            let state: BookState, total: Int, published: Int, review: Int?, next: String?, theme: String?
            var left: Int? = nil, now: Bool? = nil, nextDay: String? = nil, ends: String? = nil
            var stage: BookState? { state }
        }

        var said: String {
            guard let p = progress else { return chosen > 0 ? "分成 \(parts) 节，选了 \(chosen) 节，还没有导入" : "分成 \(parts) 节，还没有选" }
            let left = hasFile ? chosen - sent : 0, next = p.state == .active ? p.next?.nilIfBlank : nil
            return ["导入 \(p.total) 节，推送了 \(p.published) 节", p.when, left > 0 ? "还有 \(left) 节没导入" : nil, (p.review ?? 0) > 0 ? "\(p.review!) 节待复核" : nil, next.map { "下一节：\($0)" }].compactMap(\.self).joined(separator: "，")
        }
        var origin: String {
            [progress?.theme?.nilIfBlank.map { "主题“\($0)”" }, author?.nilIfBlank, "\(createdBy ?? "") \(createdAt.flatMap(Book.day) ?? "")上传", hasFile ? nil : "本机没有这本书的文件"].compactMap(\.self).joined(separator: "，")
        }
    }
}

enum BookState: String, Codable {
    case active, paused, stopped
    var name: String { switch self { case .active: "连载中"; case .paused: "已暂停"; case .stopped: "已停用" } }
}

struct Book: Codable, Identifiable, Serial {
    let key: String
    var version: Int
    let title: String, author: String?, publisher: String?, language: String, rights: String?, theme: String?, level: Int?, ai: Bool?, translate: Bool?
    let images: Int?, lostImages: Int?, state: BookState?, notice: String?
    var left: Int? = nil, now: Bool? = nil, nextDay: String? = nil, ends: String? = nil
    var stage: BookState? { state }
    var parts: [Part]
    var id: String { key }

    struct Part: Codable, Identifiable, Equatable {
        let start: Int, end: Int
        var title: String
        let chapter: String
        var on: Bool
        let sent: Bool, locked: Bool, minutes: Int, stage: String?, day: String?
        var id: Int { start }
        var tag: (text: String, tone: QuizMaker.Batch.Tone)? {
            switch stage {
            case "published": (day.flatMap(Book.day).map { "\($0)推送" } ?? "已推送", .good)
            case "ready": ("已排好", .good)
            case "review": ("待复核", .hot)
            case "preparing": ("准备中", .plain)
            case "waiting": ("等待中", .plain)
            case "rejected": ("已退回", .plain)
            case "removed": ("已移出", .plain)
            case "withdrawn": ("已撤下", .plain)
            default: locked ? ("已导入", .plain) : nil
            }
        }
    }

    static func day(_ s: String) -> String? {
        let p = s.prefix(10).split(separator: "-").compactMap { Int($0) }
        return p.count == 3 ? "\(p[1])月\(p[2])日" : nil
    }
    var isChinese: Bool { language == "zh" }
    var facts: String { [author?.nilIfBlank, publisher?.nilIfBlank, isChinese ? "中文" : translate == true ? "外文，译成中文" : "外文，不翻译", "\(parts.count) 节", (images ?? 0) > 0 ? "\(images!) 张图" : nil].compactMap(\.self).joined(separator: "，") }
    var hasRights: Bool { rights?.nilIfBlank != nil }
    /// 导入过的书不能删，只能停用。
    var used: Bool { parts.contains(where: \.locked) }
    var todo: [Part] { parts.filter { $0.on && !$0.sent } }
    static func span(_ xs: [Part]) -> String { let m = xs.reduce(0) { $0 + $1.minutes }; return m >= 90 ? "\((Double(m) / 60 * 10).rounded() / 10) 小时".replacingOccurrences(of: ".0 ", with: " ") : "\(m) 分钟" }

    // MARK: 分节

    struct Chapter: Identifiable { let id: Int, name: String; var parts: [Part]; var free: [Part] { parts.filter { !$0.locked } }; var allOn: Bool { free.allSatisfy(\.on) } }
    var chapters: [Chapter] {
        var out: [Chapter] = []
        for p in parts { if let c = out.last, c.name == p.chapter { out[out.count - 1].parts.append(p) } else { out.append(Chapter(id: p.start, name: p.chapter, parts: [p])) } }
        return out
    }
    mutating func flip(_ c: Chapter) { let ids = Set(c.free.map(\.start)), on = !c.allOn; for i in parts.indices where ids.contains(parts[i].start) { parts[i].on = on } }

    struct Plan: Encodable, Equatable { let start: Int; var title: String, on: Bool }
    var plan: [Plan] { parts.map { Plan(start: $0.start, title: $0.title, on: $0.on) } }
    func index(_ start: Int) -> Int? { parts.firstIndex { $0.start == start } }
    /// 能并进去的上一节。
    func before(_ start: Int) -> Part? { guard let i = index(start), i > 0, !parts[i].locked, !parts[i - 1].locked else { return nil }; return parts[i - 1] }
    func merged(_ start: Int) -> [Plan] { var p = plan; guard let i = index(start), i > 0 else { return p }; p[i - 1].on = p[i - 1].on || p[i].on; p.remove(at: i); return p }
    func renamed(_ start: Int, _ title: String) -> [Plan] { var p = plan; if let i = index(start) { p[i].title = title }; return p }
    /// 从 at 段分开。那一段是小标题就用它当名字。
    func cut(_ start: Int, at: Int, _ blocks: [Block]) -> [Plan] {
        var p = plan
        guard let i = index(start) else { return p }
        let head = blocks.first { $0.i == at && $0.level > 0 }.map { String($0.md.drop { $0 == "#" }.filter { $0 != "*" && $0 != "`" }.trimmed.prefix(200)) }
        p.insert(Plan(start: at, title: head?.nilIfBlank ?? String("\(p[i].title)（续）".suffix(200)), on: p[i].on), at: i + 1)
        return p
    }
    struct Block: Codable, Identifiable { let i: Int, md: String, level: Int; var id: Int { i } }
}

/// 正在填的书籍信息。只留在内存里：授权依据不存手机。
struct BookInfo: Encodable, Equatable {
    var version = 0
    var title: String, author: String, rights: String, theme: String, level: Int, ai: Bool, translate: Bool

    init(_ b: Book) {
        title = b.title; author = b.author ?? ""; rights = b.rights ?? ""; level = b.level ?? 2; ai = b.ai == true; translate = b.translate == true
        theme = b.theme?.nilIfBlank ?? Self.short(b.title)
    }
    /// 主题名先用书名里冒号、括号前面的部分。
    static func short(_ t: String) -> String { String((t.split(omittingEmptySubsequences: false) { ":：(（[【—".contains($0) }.first ?? "").trimmingCharacters(in: .whitespaces).prefix(30)) }
    var lack: String? {
        title.trimmed.isEmpty ? "请填写书名" : theme.trimmed.isEmpty ? "请给这本书起一个主题名" : rights.trimmed.isEmpty ? "请写明授权依据"
            : title.trimmed.count > 190 ? "书名最多 190 字" : theme.trimmed.count > 30 ? "主题名最多 30 字" : author.trimmed.count > 200 ? "作者最多 200 字" : rights.trimmed.count > 1000 ? "授权依据最多 1000 字" : nil
    }
}

/// 书籍各页共用的数据。勾选先在页面上生效，停手后一起保存；导入在离开页面后继续。
@Observable final class BookDesk {
    private(set) var shelf: BookShelf?
    private(set) var book: Book?
    private(set) var sending: Upload?
    /// 从微信、企业微信等应用交来、还没有上传的书。
    private(set) var incoming: URL?
    private(set) var run: Run?
    private(set) var busy = false
    struct Upload: Equatable { let name: String; var done = 0.0 }
    struct Run: Equatable { var done = 0; let total: Int }

    @ObservationIgnored private var dirty = false
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var saving: Task<Bool, Never>?
    @ObservationIgnored unowned let model: AppModel
    init(_ model: AppModel) { self.model = model }
    private var api: API { model.api }
    private static let path = "/learning-books"

    func loadShelf() async throws { shelf = try await api.get(Self.path) }
    func open(_ key: String) async throws {
        if book?.key != key { _ = await flush() }
        let api = api, s = Task { () -> BookShelf in try await api.get(Self.path) } // 两个一起取
        let b: Book = try await api.get("\(Self.path)/\(key)")
        shelf = try await s.value
        if !dirty, run == nil || book?.key != key { book = b }
    }
    private func reload() async { guard let key = book?.key else { return }; dirty = false; if let b: Book = try? await api.get("\(Self.path)/\(key)"), book?.key == key { book = b } }

    /// 收下其他应用交来的文件：移到自己的临时目录，不在收件箱里留存。只保留最近一份。
    func receive(_ file: URL) -> Bool {
        let fm = FileManager.default, dir = URL.cachesDirectory.appending(path: "incoming"), to = dir.appending(path: file.lastPathComponent)
        let scoped = file.startAccessingSecurityScopedResource(), inbox = file.path().contains("/Documents/Inbox/")
        defer { if scoped { file.stopAccessingSecurityScopedResource() }; if inbox { try? fm.removeItem(at: file) } }
        guard file.pathExtension.lowercased() == "epub" else { model.toast = "目前只支持 EPUB 格式的电子书"; return false }
        guard sending == nil else { model.toast = "上一本还在上传，完成后再打开这一本"; return false }
        do {
            try? fm.removeItem(at: dir)
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try fm.copyItem(at: file, to: to)
            incoming = to
            return true
        } catch { incoming = nil; model.toast = "没能读取这个文件，请重新打开一次"; return false }
    }
    func discard() { if let f = incoming { try? FileManager.default.removeItem(at: f) }; incoming = nil }

    /// 返回新书的编号。
    func upload(_ file: URL) async -> String? {
        guard sending == nil else { return nil }
        guard file.pathExtension.lowercased() == "epub" else { model.toast = "目前只支持 EPUB 格式的电子书"; return nil }
        let scoped = file.startAccessingSecurityScopedResource(), size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        if scoped { file.stopAccessingSecurityScopedResource() }
        guard size <= 100 * 1024 * 1024 else { model.toast = "电子书不能超过 100 MB"; return nil }
        sending = Upload(name: file.lastPathComponent)
        defer { sending = nil }
        do {
            let b: Book = try api.decode(try await api.upload(Self.path, file: file, as: file.lastPathComponent) { p in self.sending?.done = p })
            _ = await flush()
            book = b; dirty = false
            if file == incoming { discard() }
            model.toast = "已分成 \(b.parts.count) 节，请核对"
            return b.key
        } catch { model.handle(error); return nil }
    }

    // MARK: 勾选

    func change(_ edit: (inout Book) -> Void) {
        guard run == nil, var b = book else { return }
        edit(&b); book = b; dirty = true
        timer?.cancel()
        timer = Task { try? await Task.sleep(for: .milliseconds(700)); if !Task.isCancelled { _ = await flush() } }
    }
    /// 存好还没保存的勾选。没有存上时换回服务器上的内容，返回 false。
    @discardableResult func flush() async -> Bool {
        timer?.cancel()
        while let s = saving { _ = await s.value }
        guard dirty, let b = book else { return true }
        let job = Task { () -> Bool in
            struct Body: Encodable { let version: Int, parts: [Book.Plan] }
            do {
                let r: Book = try api.decode(try await api.write("PUT", "\(Self.path)/\(b.key)/parts", Body(version: b.version, parts: b.plan)))
                if book?.key == b.key { book?.version = r.version; if book?.plan == b.plan { dirty = false } } else { dirty = false }
                return true
            } catch { dirty = false; model.handle(error); await reload(); return false }
        }
        saving = job
        let ok = await job.value
        saving = nil
        return ok && dirty ? await flush() : ok
    }

    // MARK: 修改

    private func write(_ said: String, _ job: (Book) async throws -> Void) async -> Bool {
        guard !busy, run == nil else { model.toast = "上一步还没有完成，请稍等"; return false }
        busy = true
        defer { busy = false }
        guard await flush(), let b = book else { return false }
        do { try await job(b); model.toast = said; return true } catch { model.handle(error); await reload(); return false }
    }
    private func take(_ d: Data) throws { book = try api.decode(d); dirty = false }

    func save(_ info: BookInfo) async -> Bool {
        await write("已保存") { b in var i = info; i.version = b.version; try take(try await api.write("PUT", "\(Self.path)/\(b.key)", i)) }
    }
    func setParts(_ said: String, _ plan: (Book) -> [Book.Plan]) async -> Bool {
        struct Body: Encodable { let version: Int, parts: [Book.Plan] }
        return await write(said) { b in try take(try await api.write("PUT", "\(Self.path)/\(b.key)/parts", Body(version: b.version, parts: plan(b)))) }
    }
    func set(_ state: BookState) async {
        if await write([.active: "已继续", .paused: "已暂停", .stopped: "已停用"][state]!, { b in try await api.write("PUT", "\(Self.path)/\(b.key)/state", ["state": state.rawValue]) }) { await reload() }
    }
    /// 改推这一本。
    func push() async {
        if await write("已改推“\(book?.theme ?? "")”，从还没推的那一节开始排", { b in try await api.write("PUT", "/learning-steer/book", ["key": b.key]) }), let key = book?.key { try? await open(key) }
    }
    /// 现在正在推的另一本。
    var pushing: String? { shelf?.items.first { $0.progress?.now == true && $0.key != book?.key }?.progress?.theme }
    func drop() async -> Bool {
        timer?.cancel(); dirty = false
        guard await write("已删除", { b in try await api.write("DELETE", "\(Self.path)/\(b.key)") }) else { return false }
        book = nil; return true
    }
    func text(_ p: Book.Part, of key: String) async throws -> [Book.Block] {
        struct Reply: Decodable { let blocks: [Book.Block] }
        let r: Reply = try await api.get("\(Self.path)/\(key)/text", query: ["start": String(p.start), "end": String(p.end)])
        return r.blocks
    }

    /// 分批导入，直到选中的都登记完。中途断了，下次从没导入的接着来。
    func send(previewed: Bool) async {
        guard run == nil, !busy, await flush(), let b = book, !b.todo.isEmpty else { return }
        struct Body: Encodable { let version: Int, previewed: Bool }
        struct Reply: Decodable { let left: Int }
        let total = b.todo.count
        var left = total // 进度整个换新：写 run?.done 时再读 run 会被判为冲突访问，直接崩溃
        run = Run(total: total)
        do {
            while left > 0 { let r: Reply = try await api.post("\(Self.path)/\(b.key)/import", Body(version: b.version, previewed: previewed)); left = r.left; run = Run(done: total - left, total: total) }
            model.toast = "已导入 \(total) 节，按顺序推送"
        } catch { if let s = model.handle(error, quiet: true) { model.toast = "\(s)。已导入 \(total - left) 节，可以接着导入" } }
        run = nil
        await reload()
    }
    func forget() { timer?.cancel(); dirty = false; shelf = nil; book = nil }
}
