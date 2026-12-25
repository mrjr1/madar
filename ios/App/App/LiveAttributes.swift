// Conteúdo BOALI · Boali & co — Seta a Seta
// O que a Atividade ao Vivo mostra (tela bloqueada e Dynamic Island). Este arquivo entra no app e na extensão "Live":
// o app preenche (LivePlugin, em CapacitorView.swift) e a extensão desenha (Live/LiveWidget.swift).
import ActivityKit

@available(iOS 16.1, *)
struct SetaLiveAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var arrow: String   // seta da manobra em texto (↰ ↱ ↑ ⚑ …); sem rota, o limite da via
        var dist: String    // distância até a manobra ("350 m"); sem rota, até o próximo radar
        var text: String    // instrução ("Vire à direita na Av. Paulista") ou o próximo radar
        var eta: String     // "Chegada 18:42 · 12 km"; sem rota, "Limite da via"
        var radar: String   // "Radar a 300 m · 50 km/h" quando há um por perto; senão, vazio
        var over: Bool      // acima do limite
    }
    var dest: String        // nome do destino; vazio = só avisos de radar
}
