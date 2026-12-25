// Conteúdo BOALI · Boali & co — Seta a Seta
// Extensão que desenha a Atividade ao Vivo: a próxima manobra (ou o próximo radar) na tela bloqueada e na Dynamic Island.
import ActivityKit
import SwiftUI
import WidgetKit

@main
struct LiveBundle: WidgetBundle {
    var body: some Widget { SetaLiveWidget() }
}

struct SetaLiveWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: SetaLiveAttributes.self) { ctx in
            LockView(state: ctx.state, dest: ctx.attributes.dest)
                .activityBackgroundTint(Color.black.opacity(0.85))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { ctx in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Text(ctx.state.arrow).font(.system(size: 38, weight: .bold)).foregroundColor(ctx.state.over ? .red : .white)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(ctx.state.dist).font(.title2.weight(.bold)).monospacedDigit()
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(ctx.state.text).font(.subheadline).lineLimit(1)
                        if ctx.state.radar.isEmpty { Text(ctx.state.eta).font(.footnote).foregroundColor(.secondary).lineLimit(1) }
                        else { Text(ctx.state.radar).font(.footnote.weight(.semibold)).foregroundColor(.red).lineLimit(1) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                Text(ctx.state.arrow).fontWeight(.bold).foregroundColor(ctx.state.over ? .red : .white)
            } compactTrailing: {
                Text(ctx.state.dist).monospacedDigit().foregroundColor(ctx.state.radar.isEmpty ? .white : .red)
            } minimal: {
                Text(ctx.state.arrow).fontWeight(.bold)
            }
        }
    }
}

/// Tela bloqueada: seta e distância grandes à esquerda; instrução e, embaixo, a chegada ou o radar.
struct LockView: View {
    let state: SetaLiveAttributes.ContentState
    let dest: String

    var body: some View {
        HStack(spacing: 14) {
            Text(state.arrow)
                .font(.system(size: 44, weight: .bold))
                .foregroundColor(state.over ? .red : .white)
                .frame(minWidth: 56)
            VStack(alignment: .leading, spacing: 3) {
                Text(state.dist).font(.title2.weight(.bold)).monospacedDigit().foregroundColor(.white)
                Text(state.text).font(.subheadline).foregroundColor(.white).lineLimit(2)
                if state.radar.isEmpty { Text(state.eta).font(.footnote).foregroundColor(.white.opacity(0.7)).lineLimit(1) }
                else { Text(state.radar).font(.footnote.weight(.semibold)).foregroundColor(.red).lineLimit(1) }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }
}
