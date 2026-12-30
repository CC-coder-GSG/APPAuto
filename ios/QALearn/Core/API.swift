import Foundation

struct APIError: LocalizedError, Equatable {
    var status = 0
    let message: String
    var errorDescription: String? { message }
    var isAuth: Bool { status == 401 }
    static let offline = APIError(message: "网络连接失败，请检查网络后重试")
}

/// 平台接口。登录令牌只放在请求头里，不写入日志。
struct API: Sendable {
    var base: URL
    var token: String?

    static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 20
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.urlCache = nil
        c.httpShouldSetCookies = false
        return URLSession(configuration: c)
    }()

    static nonisolated func decoder() -> JSONDecoder {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }

    func get<T: Decodable>(_ path: String, query: [String: String] = [:]) async throws -> T {
        try decode(await send(path, query: query))
    }
    func post<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        return try decode(await send(path, method: "POST", body: e.encode(body), type: "application/json"))
    }

    func login(_ username: String, _ password: String) async throws -> String {
        struct Reply: Decodable { let accessToken: String }
        var form = CharacterSet.alphanumerics
        form.insert(charactersIn: "-._~")
        let body = [("username", username), ("password", password)]
            .map { "\($0)=\($1.addingPercentEncoding(withAllowedCharacters: form) ?? "")" }.joined(separator: "&")
        let r: Reply = try decode(await send("/auth/token", method: "POST", body: Data(body.utf8), type: "application/x-www-form-urlencoded"))
        return r.accessToken
    }

    /// 下载附件到临时目录，保留原文件名，供系统预览和分享。
    func download(_ path: String, as name: String) async throws -> URL {
        let (tmp, response): (URL, URLResponse)
        var r = request(path)
        r.timeoutInterval = 90 // 首次打开 PPT 时服务端要先转换
        do { (tmp, response) = try await Self.session.download(for: r) } catch { throw Self.wrap(error) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw APIError(status: status, message: status == 401 ? "登录已过期，请重新登录" : "附件下载失败（\(status)）") }
        let dir = FileManager.default.temporaryDirectory.appending(path: "attachments/\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let safe = name.replacingOccurrences(of: "/", with: "_").nilIfBlank ?? "附件"
        let file = dir.appending(path: safe)
        try FileManager.default.moveItem(at: tmp, to: file)
        return file
    }

    private func request(_ path: String, query: [String: String] = [:]) -> URLRequest {
        var url = base.appending(path: path)
        if !query.isEmpty { url.append(queryItems: query.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }) }
        var r = URLRequest(url: url)
        r.setValue("mobile", forHTTPHeaderField: "X-Client-Type")
        if let token { r.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        return r
    }

    private func send(_ path: String, method: String = "GET", query: [String: String] = [:], body: Data? = nil, type: String? = nil) async throws -> Data {
        var r = request(path, query: query)
        r.httpMethod = method
        r.httpBody = body
        if let type { r.setValue(type, forHTTPHeaderField: "Content-Type") }
        let (data, response): (Data, URLResponse)
        do { (data, response) = try await Self.session.data(for: r) } catch { throw Self.wrap(error) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw APIError(status: status, message: Self.message(status, data, login: path == "/auth/token")) }
        return data
    }

    private func decode<T: Decodable>(_ data: Data) throws -> T {
        do { return try Self.decoder().decode(T.self, from: data) } catch { throw APIError(status: -1, message: "服务器返回的内容无法识别，请确认服务器地址或更新 App") }
    }

    private static func wrap(_ error: Error) -> Error {
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return CancellationError() }
        return APIError.offline
    }

    static func message(_ status: Int, _ data: Data, login: Bool = false) -> String {
        struct Text: Decodable { let detail: String }
        struct List: Decodable { struct Item: Decodable { let msg: String }; let detail: [Item] }
        if status == 401 && !login { return "登录已过期，请重新登录" }
        if status >= 500 && login { return "服务器暂时不可用，请稍后重试" }
        if let t = try? JSONDecoder().decode(Text.self, from: data) { return t.detail }
        if let l = try? JSONDecoder().decode(List.self, from: data), let m = l.detail.first?.msg { return m.replacingOccurrences(of: "Value error, ", with: "") }
        return "操作失败（\(status)）"
    }

    /// 用户输入的服务器地址：补上协议，去掉多余路径。
    static func normalize(_ raw: String) -> URL? {
        var s = raw.trimmed
        guard !s.isEmpty else { return nil }
        if !s.contains("://") {
            let host = s.prefix { $0 != ":" && $0 != "/" }
            let local = host == "localhost" || host.allSatisfy { $0.isNumber || $0 == "." }
            s = (local ? "http://" : "https://") + s
        }
        guard let u = s.webURL, var c = URLComponents(url: u, resolvingAgainstBaseURL: false) else { return nil }
        c.path = ""; c.query = nil; c.fragment = nil; c.user = nil; c.password = nil
        return c.url
    }
}
