// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.content.Context;

/** Ponto de encontro entre o leitor de notificações, a conexão com o Pod e a página. */
final class NavHub {
    interface Listener { void onNav(NavParser.Step s, String iconPng); }

    static volatile NavParser.Step last;      // última leitura (também as descartadas, para o diagnóstico)
    static volatile String lastIcon;          // desenho da seta da última leitura (PNG em base64)
    static volatile boolean listening;        // o Android ligou o leitor de notificações
    static volatile Listener listener;

    private NavHub() {}

    static void post(Context c, NavParser.Step s, String iconPng) {
        last = s;
        if (iconPng != null) lastIcon = iconPng;
        PodLink.get(c).onNav(s);
        Listener l = listener;
        if (l != null) l.onNav(s, iconPng);
    }
}
