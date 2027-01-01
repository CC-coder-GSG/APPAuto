import UIKit

/// 由平台在文章发布后推送。苹果发来的推送标识登记到平台；平台不支持或发不出去时，改由 Reminder 在后台检查。
enum Push {
    private(set) static var token: String? {
        get { UserDefaults.standard.string(forKey: "pushToken") }
        set { UserDefaults.standard.set(newValue, forKey: "pushToken") }
    }

    /// 标识可能会变，每次登录和启动都重新取一次。
    static func start() { UIApplication.shared.registerForRemoteNotifications() }

    static func received(_ data: Data, _ model: AppModel) async {
        token = data.map { String(format: "%02x", $0) }.joined()
        await model.registerPush()
    }

    /// 先让系统停止接收，没有网络也有效；再通知平台删除登记。
    static func stop(_ api: API) {
        UIApplication.shared.unregisterForRemoteNotifications()
        guard let old = token else { return }
        token = nil
        guard api.token != nil else { return }
        Task { _ = try? await api.write("POST", "/push-devices/remove", ["token": old]) }
    }

    /// 用 Xcode 安装的版本走苹果的测试通道，TestFlight 和 App Store 版没有这个描述文件。
    static let sandbox: Bool = {
        #if targetEnvironment(simulator)
        return true
        #else
        guard let u = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"), let d = try? Data(contentsOf: u) else { return false }
        return isSandbox(String(decoding: d, as: UTF8.self))
        #endif
    }()
    static func isSandbox(_ profile: String) -> Bool { profile.contains(/<key>aps-environment<\/key>\s*<string>development<\/string>/) }
}
