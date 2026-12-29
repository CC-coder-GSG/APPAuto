import BackgroundTasks
import SwiftUI
import UserNotifications

/// 每日文章提醒：系统在后台给机会时检查一次，有今天的新文章就发本机通知，每天最多一次。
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

    static func check(_ model: AppModel) async {
        schedule()
        guard isOn, Keychain.token != nil else { return }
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
        guard let id = response.notification.request.content.userInfo["daily"] as? Int else { return }
        await MainActor.run { Self.model.openDaily(id) }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions { [.banner] }
}
