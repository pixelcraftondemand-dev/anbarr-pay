import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            ZStack {
                // Teal behind the clock, the wallet's own page colour below it.
                VStack(spacing: 0) {
                    Color(red: 0x0E / 255, green: 0x6E / 255, blue: 0x6B / 255)
                    Color(UIColor { $0.userInterfaceStyle == .dark
                        ? UIColor(red: 0x11 / 255, green: 0x25 / 255, blue: 0x26 / 255, alpha: 1)
                        : .white
                    })
                }
                .ignoresSafeArea()
                // The page keeps clear of the clock by itself here, and moves itself for the keyboard.
                CapacitorView()
                    .ignoresSafeArea(.keyboard)
            }
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                    CapacitorView.open(link: activity.webpageURL)
                }
        }
    }
}
