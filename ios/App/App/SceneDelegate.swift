// Conteúdo BOALI · Boali & co — Seta a Seta
import UIKit

// SwiftUI owns the window, and a scene delegate that implements
// scene(_:openURLContexts:) would take URL delivery away from App.swift's .onOpenURL.
// This exists so per-scene UIKit APIs that SwiftUI does not surface have somewhere to go:
// here, the home-screen quick actions (segurar o ícone do app).
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    /// App fechado: a ação rápida chega junto com a abertura da cena.
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        if let item = connectionOptions.shortcutItem { Atalho.quick(item) }
    }

    /// App já na memória.
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        Atalho.quick(shortcutItem)
        completionHandler(true)
    }
}
