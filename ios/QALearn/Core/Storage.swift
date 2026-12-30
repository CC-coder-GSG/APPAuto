import Foundation
import Security

/// 登录令牌存钥匙串；后台刷新需要在锁屏时读取，因此用 AfterFirstUnlock，且不随备份迁移到别的设备。
enum Keychain {
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "site.geonest.qalearn", kSecAttrAccount as String: "token"]

    static var token: String? {
        get {
            var q = query
            q[kSecReturnData as String] = true
            var out: CFTypeRef?
            guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return String(data: d, encoding: .utf8)
        }
        set {
            SecItemDelete(query as CFDictionary)
            guard let newValue else { return }
            var q = query
            q[kSecValueData as String] = Data(newValue.utf8)
            q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(q as CFDictionary, nil)
        }
    }
}

/// 本机草稿与偏好，按用户区分。
enum Store {
    static func get<T: Decodable>(_ key: String) -> T? {
        UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }
    static func set(_ key: String, _ value: (some Encodable)?) {
        UserDefaults.standard.set(value.flatMap { try? JSONEncoder().encode($0) }, forKey: key)
    }
}

struct QuizDraft: Codable, Equatable {
    var at = 0
    var answers: [Int: Answer] = [:]

    /// 题目以服务端为准：丢弃已不存在的题和选项。
    func fitted(to questions: [Question]) -> QuizDraft {
        var out = QuizDraft(at: min(max(0, at), max(0, questions.count - 1)))
        for q in questions {
            switch (q.kind, answers[q.id] ?? .none) {
            case (.singleChoice, .text(let s)) where q.options.contains(s): out.answers[q.id] = .text(s)
            case (.multipleChoice, .list(let l)): out.answers[q.id] = .list(q.options.filter(l.contains))
            case (.fillBlank, .text(let s)), (.shortAnswer, .text(let s)): out.answers[q.id] = .text(s)
            default: break
            }
        }
        return out
    }
}

/// 复核时改过但还没保存到服务器的内容。0 号为标题。
struct RevisionDraft: Codable, Equatable {
    var sections: [Int: String] = [:]
    var notes: [Int: TermNote] = [:]
    var count: Int { sections.count + notes.count }
}
