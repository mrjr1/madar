// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.app.Notification;
import android.content.ComponentName;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.os.Bundle;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.RemoteViews;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Lê a notificação de navegação do Google Maps e do Waze (recurso oficial do Android: "Acesso a notificações")
 * e entrega a manobra para o Tripper Pod. Não usa chave nem API paga: os mapas e as rotas continuam sendo dos apps.
 * Mesma ideia do app oficial da Royal Enfield e de projetos abertos como o OpenTripper.
 */
public class NavListener extends NotificationListenerService {
    static final String MAPS = "com.google.android.apps.maps", WAZE = "com.waze";
    private static final String TAG = "SetaNav";
    private static final int N = 48;

    private String navKey;        // notificação que está trazendo a rota
    private int iconHash, iconCode = -1;
    private String iconPng;

    static boolean granted(Context c) {
        String flat = Settings.Secure.getString(c.getContentResolver(), "enabled_notification_listeners");
        if (flat == null) return false;
        for (String name : flat.split(":")) {
            ComponentName cn = ComponentName.unflattenFromString(name);
            if (cn != null && c.getPackageName().equals(cn.getPackageName())) return true;
        }
        return false;
    }

    /** Depois de instalar por cima, o Android às vezes solta o leitor sem avisar: pede para religar. */
    static void rebind(Context c) {
        if (!granted(c)) return;
        try { requestRebind(new ComponentName(c, NavListener.class)); } catch (Throwable ignored) {}
    }

    @Override public void onListenerConnected() {
        NavHub.listening = true;
        // app encerrado e o Android religou o leitor: retoma a conexão com o Pod que estava ligada
        PodLink link = PodLink.get(this);
        if (link.wantedOn() && "desligado".equals(link.state())) { link.start(); if (link.hasPerms()) PodService.start(this); }
        try {
            StatusBarNotification[] active = getActiveNotifications();
            if (active != null) for (StatusBarNotification s : active) onNotificationPosted(s);
        } catch (Throwable ignored) {}
    }

    @Override public void onListenerDisconnected() {
        NavHub.listening = false;
        try { requestRebind(new ComponentName(this, NavListener.class)); } catch (Throwable ignored) {}
    }

    @Override public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        if (!MAPS.equals(pkg) && !WAZE.equals(pkg)) return;
        try { read(sbn, pkg); } catch (Throwable e) { Log.w(TAG, "leitura falhou", e); }
    }

    @Override public void onNotificationRemoved(StatusBarNotification sbn) {
        if (sbn == null || navKey == null || !navKey.equals(sbn.getKey())) return;
        navKey = null; iconHash = 0; iconCode = -1; iconPng = null;
        NavParser.Step end = new NavParser.Step();
        end.app = WAZE.equals(sbn.getPackageName()) ? "Waze" : "Maps";
        end.at = System.currentTimeMillis();
        NavHub.post(this, end, null);
    }

    private void read(StatusBarNotification sbn, String pkg) {
        Notification n = sbn.getNotification();
        if (n == null) return;
        // a rota vem numa notificação fixa (ou da categoria "navegação"); as outras do Maps/Waze são avisos comuns
        boolean navLike = sbn.isOngoing() || Notification.CATEGORY_NAVIGATION.equals(n.category) || sbn.getKey().equals(navKey);
        if (!navLike) return;
        Bundle x = n.extras == null ? new Bundle() : n.extras;
        String title = str(x, Notification.EXTRA_TITLE, Notification.EXTRA_TITLE_BIG);
        String text = str(x, Notification.EXTRA_TEXT, Notification.EXTRA_BIG_TEXT);
        String sub = str(x, Notification.EXTRA_SUB_TEXT);
        StringBuilder rest = new StringBuilder();
        for (String k : new String[] { Notification.EXTRA_INFO_TEXT, Notification.EXTRA_SUMMARY_TEXT, Notification.EXTRA_BIG_TEXT }) {
            String v = str(x, k); if (!v.isEmpty() && !v.equals(text)) rest.append(v).append(" · ");
        }
        if (n.tickerText != null) rest.append(n.tickerText);

        Bitmap bmp = null;
        try {
            Icon ic = n.getLargeIcon();
            if (ic != null) bmp = render(ic.loadDrawable(this));
        } catch (Throwable ignored) {}
        // notificação com desenho próprio (sem os campos padrão): lê os textos e a imagem do desenho
        if (bmp == null || (title.isEmpty() && text.isEmpty())) {
            Views v = fromViews(n, pkg);
            if (v != null) {
                if (bmp == null) bmp = v.icon;
                if (title.isEmpty() && text.isEmpty() && !v.texts.isEmpty()) {
                    title = v.texts.get(0);
                    StringBuilder b = new StringBuilder();
                    for (int i = 1; i < v.texts.size(); i++) b.append(v.texts.get(i)).append(i == 1 ? " \n " : " · ");
                    int cut = b.indexOf(" \n ");
                    text = cut >= 0 ? b.substring(0, cut) : b.toString();
                    if (sub.isEmpty() && cut >= 0) sub = b.substring(cut + 3);
                }
            }
        }
        String png = null;
        if (bmp != null) {
            int[] px = new int[N * N];
            bmp.getPixels(px, 0, N, 0, 0, N, N);
            int hash = Arrays.hashCode(px);
            if (hash != iconHash || iconPng == null) {
                iconHash = hash;
                iconCode = NavParser.classifyArrow(px, N);
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                bmp.compress(Bitmap.CompressFormat.PNG, 100, o);
                png = iconPng = Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP);
            }
        } else { iconCode = -1; iconHash = 0; iconPng = null; }

        NavParser.Step s = NavParser.parse(WAZE.equals(pkg) ? "Waze" : "Maps", title, text, sub, rest.toString(), iconCode);
        if (s.active) { navKey = sbn.getKey(); NavHub.post(this, s, png); }
        else if (sbn.getKey().equals(navKey)) { NavHub.post(this, s, png); } // a rota continua, mas sem manobra agora
        else { NavHub.last = s; if (png != null) NavHub.lastIcon = png; }    // só para o diagnóstico
    }

    private static String str(Bundle x, String... keys) {
        for (String k : keys) {
            CharSequence c = x.getCharSequence(k);
            if (c != null && c.length() > 0) return c.toString().trim();
        }
        return "";
    }

    private static Bitmap render(Drawable d) {
        if (d == null) return null;
        Bitmap b = Bitmap.createBitmap(N, N, Bitmap.Config.ARGB_8888);
        d.setBounds(0, 0, N, N);
        d.draw(new Canvas(b));
        return b;
    }

    private static final class Views { final List<String> texts = new ArrayList<>(); Bitmap icon; int iconSize; }

    @SuppressWarnings("deprecation")
    private Views fromViews(Notification n, String pkg) {
        try {
            RemoteViews rv = n.bigContentView != null ? n.bigContentView : n.contentView;
            if (rv == null) {
                Notification.Builder b = Notification.Builder.recoverBuilder(this, n);
                rv = b.createBigContentView();
                if (rv == null) rv = b.createContentView();
            }
            if (rv == null) return null;
            Context pc = createPackageContext(pkg, 0);
            View root = rv.apply(pc, new FrameLayout(pc));
            Views out = new Views();
            walk(root, out);
            return out;
        } catch (Throwable e) { Log.d(TAG, "desenho da notificação não pôde ser lido: " + e); return null; }
    }

    private void walk(View v, Views out) {
        if (v == null || v.getVisibility() != View.VISIBLE) return;
        if (v instanceof TextView) {
            CharSequence t = ((TextView) v).getText();
            if (t != null && t.toString().trim().length() > 0 && out.texts.size() < 8) out.texts.add(t.toString().trim());
        } else if (v instanceof ImageView) {
            Drawable d = ((ImageView) v).getDrawable();
            int size = d == null ? 0 : Math.max(d.getIntrinsicWidth(), d.getIntrinsicHeight());
            if (d != null && size > out.iconSize) { out.iconSize = size; out.icon = render(d); } // a maior imagem é a seta
        } else if (v instanceof ViewGroup) {
            ViewGroup g = (ViewGroup) v;
            for (int i = 0; i < g.getChildCount(); i++) walk(g.getChildAt(i), out);
        }
    }
}
