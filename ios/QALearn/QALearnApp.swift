import SwiftUI

@main struct QALearnApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate
    @Environment(\.scenePhase) private var scene
    private let model = AppDelegate.model

    var body: some Scene {
        WindowGroup {
            RootView().environment(model).tint(Color(.accent))
        }
        .onChange(of: scene) { _, now in
            if now == .background { Reminder.schedule() }
            if now == .active, model.phase == .ready { Task { await model.refresh() } }
        }
        .backgroundTask(.appRefresh(Reminder.task)) { await Reminder.check(AppDelegate.model) }
    }
}
