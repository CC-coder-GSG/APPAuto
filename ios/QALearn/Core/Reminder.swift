import BackgroundTasks
import SwiftUI
import UserNotifications

/// 每日文章提醒：系统在后台给机会时检查一次，有今天的新文章就发本机通知，每天最多一次。
/// 管理员还会收到需要处理的告警，例如某个板块快到推送时间却没有文章；同一件事只提醒一次。
/// 后台执行的时间由 iOS 决定，不保证准点；打开 App 时总能看到。
enum Reminder {
    static let task = "site.geonest.qalearn.refresh"
    static var isOn: Bool {
        get { UserDefaults.standard.bool(forKey: "reminder") }
        set { UserDefaults.standard.set(newValue, forKey: "reminder") }
    }

    static func turnOn() async -> Bool {
        let ok = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
        isOn = ok
        if ok { schedule() }
        return ok
    }

    static func turnOff() {
        isOn = false
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: task)
    }

    static func schedule() {
        guard isOn else { return }
        let r = BGAppRefreshTaskRequest(identifier: task)
        r.earliestBeginDate = next()
        try? BGTaskScheduler.shared.submit(r)
    }

    /// 9 点发布。发布前安排在 9:05，之后每隔两小时再看一次，21 点后等第二天。
    static func next(after now: Date = .now) -> Date {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        let today = c.date(bySettingHour: 9, minute: 5, second: 0, of: now)!
        if now < today { return today }
        let later = now.addingTimeInterval(7200)
        return c.component(.hour, from: later) < 21 && c.isDate(later, inSameDayAs: now) ? later : c.date(byAdding: .day, value: 1, to: today)!
    }

    /// 还没有提醒过的严重告警，取出后就算提醒过；解除后又出现的会再提醒。
    static func fresh(_ alerts: [Health.Alert]) -> [Health.Alert] {
        let now = alerts.filter(\.isError), known = Set(UserDefaults.standard.stringArray(forKey: "alerted") ?? [])
        UserDefaults.standard.set(now.map(\.key), forKey: "alerted")
        return now.filter { !known.contains($0.key) }
    }
    static func forget() { UserDefaults.standard.removeObject(forKey: "alerted") }

    static func check(_ model: AppModel) async {
        schedule()
        guard isOn, Keychain.token != nil else { return }
        // 组员没有权限，取不到就跳过
        if let h: Health = try? await model.api.get("/daily-articles/health"), case let xs = fresh(h.alerts), let first = xs.first {
            let c = UNMutableNotificationContent()
            c.title = xs.count > 1 ? "有 \(xs.count) 件事需要处理" : "需要处理"
            c.body = xs.count > 1 ? xs.map(\.title).joined(separator: "\n") : first.title
            c.sound = .default
            c.userInfo = ["health": true]
            do { try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "alert", content: c, trigger: nil)) } catch { forget() }
        }
        struct Today: Decodable { let today: String?; let items: [DailyCard] }
        guard let t: Today = try? await model.api.get("/daily-articles/today"), let day = t.today, let x = t.items.first(where: { !$0.read }),
              UserDefaults.standard.string(forKey: "notified") != day else { return }
        let c = UNMutableNotificationContent()
        c.title = "今日文章"
        c.subtitle = x.topic
        c.body = x.title
        c.sound = .default
        c.userInfo = ["daily": x.id]
        do {
            try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "daily-\(day)", content: c, trigger: nil))
            UserDefaults.standard.set(day, forKey: "notified")
        } catch { /* 下次再试 */ }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    static let model = AppModel()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        if response.notification.request.content.userInfo["health"] != nil { await MainActor.run { Self.model.openHealth() }; return }
        guard let id = response.notification.request.content.userInfo["daily"] as? Int else { return }
        await MainActor.run { Self.model.openDaily(id) }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner] }
}
