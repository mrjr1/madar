// Conteúdo BOALI · Boali & co — Seta a Seta
import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
                .onOpenURL { url in
                    // setaaseta://ir?… vem do Compartilhar; o resto segue para o Capacitor
                    if !InboxPlugin.receive(url) { SceneDelegateProxy.shared.handle(openURL: url) }
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
