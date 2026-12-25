// Conteúdo BOALI · Boali & co — Seta a Seta
// Atalhos (app Atalhos e Siri) e ações rápidas do ícone. Cada um só entrega um comando à página, pelo mesmo
// caminho dos destinos vindos de outros apps (InboxPlugin): setaaseta://cmd?c=<comando>&… A página decide o que fazer.
import AppIntents
import UIKit

enum Atalho {
    /// Põe o comando na fila da página (ela busca ao abrir, ou na hora se já estiver aberta).
    static func run(_ cmd: String, _ extra: [String: String] = [:]) {
        var c = URLComponents()
        c.scheme = "setaaseta"
        c.host = "cmd"
        c.queryItems = [URLQueryItem(name: "c", value: cmd)] + extra.map { URLQueryItem(name: $0.key, value: $0.value) }
        guard let url = c.url else { return }
        DispatchQueue.main.async { _ = InboxPlugin.receive(url) }
    }

    /// Ação rápida do ícone (segurar o ícone do app): o tipo é o próprio comando, ou "fav:Nome".
    static func quick(_ item: UIApplicationShortcutItem) {
        let t = item.type
        if t.hasPrefix("fav:") { run("fav", ["name": String(t.dropFirst(4))]) } else { run(t) }
    }
}

struct IrParaCasaIntent: AppIntent {
    static var title: LocalizedStringResource = "Ir para casa"
    static var description = IntentDescription("Traça a rota até o favorito Casa.")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("fav", ["name": "Casa"]); return .result() }
}

struct IrParaTrabalhoIntent: AppIntent {
    static var title: LocalizedStringResource = "Ir para o trabalho"
    static var description = IntentDescription("Traça a rota até o favorito Trabalho.")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("fav", ["name": "Trabalho"]); return .result() }
}

struct IrParaFavoritoIntent: AppIntent {
    static var title: LocalizedStringResource = "Ir para um favorito"
    static var description = IntentDescription("Traça a rota até um favorito, pelo nome. Se não houver favorito com esse nome, o app procura o texto como endereço.")
    static var openAppWhenRun: Bool = true
    @Parameter(title: "Favorito ou endereço") var nome: String
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("fav", ["name": nome]); return .result() }
}

struct LigarAvisosIntent: AppIntent {
    static var title: LocalizedStringResource = "Ligar avisos de radar"
    static var description = IntentDescription("Liga o GPS e os avisos de radar e de limite, sem destino.")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("ligar"); return .result() }
}

struct AbasteciIntent: AppIntent {
    static var title: LocalizedStringResource = "Abasteci"
    static var description = IntentDescription("Anota o abastecimento e recomeça a contagem de quilômetros.")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("abasteci"); return .result() }
}

struct MarcarRadarIntent: AppIntent {
    static var title: LocalizedStringResource = "Marcar radar aqui"
    static var description = IntentDescription("Marca um radar no ponto em que você está (os avisos de radar precisam estar ligados).")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("radar", ["tipo": "fixo"]); return .result() }
}

struct MarcarRadarMovelIntent: AppIntent {
    static var title: LocalizedStringResource = "Marcar radar móvel aqui"
    static var description = IntentDescription("Marca um ponto de radar móvel no lugar em que você está.")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("radar", ["tipo": "movel"]); return .result() }
}

struct PostoIntent: AppIntent {
    static var title: LocalizedStringResource = "Achar posto de combustível"
    static var description = IntentDescription("Mostra os postos perto de você ou, com rota, os que ficam no caminho.")
    static var openAppWhenRun: Bool = true
    @MainActor func perform() async throws -> some IntentResult { Atalho.run("posto"); return .result() }
}

/// Frases que a Siri entende sem configurar nada (o nome do app tem que estar na frase).
struct SetaAtalhos: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: IrParaCasaIntent(), phrases: ["Ir para casa com \(.applicationName)", "\(.applicationName) para casa"], shortTitle: "Ir para casa", systemImageName: "house.fill")
        AppShortcut(intent: IrParaTrabalhoIntent(), phrases: ["Ir para o trabalho com \(.applicationName)", "\(.applicationName) para o trabalho"], shortTitle: "Ir para o trabalho", systemImageName: "briefcase.fill")
        AppShortcut(intent: LigarAvisosIntent(), phrases: ["Ligar avisos de radar no \(.applicationName)", "Ligar o \(.applicationName)"], shortTitle: "Ligar avisos", systemImageName: "dot.radiowaves.left.and.right")
        AppShortcut(intent: AbasteciIntent(), phrases: ["Abasteci no \(.applicationName)", "Anotar abastecimento no \(.applicationName)"], shortTitle: "Abasteci", systemImageName: "fuelpump.fill")
        AppShortcut(intent: MarcarRadarIntent(), phrases: ["Marcar radar no \(.applicationName)", "Radar aqui no \(.applicationName)"], shortTitle: "Marcar radar", systemImageName: "mappin.and.ellipse")
        AppShortcut(intent: MarcarRadarMovelIntent(), phrases: ["Marcar radar móvel no \(.applicationName)"], shortTitle: "Marcar radar móvel", systemImageName: "mappin.and.ellipse")
        AppShortcut(intent: PostoIntent(), phrases: ["Achar posto no \(.applicationName)", "Posto de combustível no \(.applicationName)"], shortTitle: "Posto no caminho", systemImageName: "fuelpump")
    }
}
