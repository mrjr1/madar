// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Navegação pelo Google Maps / Waze no Android:
 * - evento "nav": a manobra lida da notificação do app de mapas (seta, distância, hora de chegada);
 * - launch: abre o Maps ou o Waze já navegando para o destino digitado;
 * - status / openAccess / appSettings / battery: permissões que o Android pede para isso funcionar.
 */
@CapacitorPlugin(name = "NavNotif")
public class NavPlugin extends Plugin implements NavHub.Listener {

    @Override public void load() { NavHub.listener = this; }
    @Override protected void handleOnDestroy() { if (NavHub.listener == this) NavHub.listener = null; }

    static JSObject json(NavParser.Step s, String png) {
        JSObject o = new JSObject();
        if (s == null) { o.put("active", false); return o; }
        o.put("active", s.active); o.put("app", s.app); o.put("icon", s.icon); o.put("dist", s.dist);
        o.put("how", s.how); o.put("title", s.title); o.put("text", s.text); o.put("sub", s.sub); o.put("at", s.at);
        if (s.etaH >= 0) { JSArray a = new JSArray(); a.put(s.etaH); a.put(s.etaM); o.put("eta", a); }
        if (s.leftMin >= 0) o.put("leftMin", s.leftMin);
        if (s.remain >= 0) o.put("remain", s.remain);
        if (png != null) o.put("img", png);
        return o;
    }

    @Override public void onNav(NavParser.Step s, String iconPng) { notifyListeners("nav", json(s, iconPng)); }

    @PluginMethod public void status(PluginCall call) {
        Context c = getContext();
        JSObject o = new JSObject();
        o.put("granted", NavListener.granted(c));
        o.put("listening", NavHub.listening);
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        o.put("battery", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        o.put("last", json(NavHub.last, NavHub.lastIcon));
        call.resolve(o);
    }

    private void open(PluginCall call, Intent i) {
        try { getActivity().startActivity(i); call.resolve(); }
        catch (Exception e) { call.reject("Não consegui abrir: " + e.getMessage()); }
    }

    /** Tela do Android "Acesso a notificações", onde a pessoa liga o Seta a Seta. */
    @PluginMethod public void openAccess(PluginCall call) { open(call, new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)); }

    /** Tela "Informações do app" (onde fica "Permitir configurações restritas" em apps instalados por fora da loja). */
    @PluginMethod public void appSettings(PluginCall call) {
        open(call, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName())));
    }

    /** Pede para o Android não pôr o app para dormir (senão os avisos param com a tela apagada em alguns aparelhos). */
    @PluginMethod public void battery(PluginCall call) {
        open(call, new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName())));
    }

    /** Abre o app de mapas navegando até o destino. query = texto digitado; app = "maps" ou "waze". */
    @PluginMethod public void launch(PluginCall call) {
        String q = call.getString("query", "");
        if (q == null || q.trim().isEmpty()) { call.reject("Destino vazio"); return; }
        boolean waze = "waze".equals(call.getString("app", "maps"));
        Intent i;
        if (waze) {
            i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://waze.com/ul?q=" + Uri.encode(q.trim()) + "&navigate=yes"));
            i.setPackage(NavListener.WAZE);
        } else {
            StringBuilder avoid = new StringBuilder();
            if (Boolean.TRUE.equals(call.getBoolean("avoidTolls", false))) avoid.append('t');
            if (Boolean.TRUE.equals(call.getBoolean("avoidHighways", false))) avoid.append('h');
            String mode = "car".equals(call.getString("mode", "moto")) ? "d" : "l"; // l = moto (duas rodas)
            i = new Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=" + Uri.encode(q.trim()) + "&mode=" + mode + (avoid.length() > 0 ? "&avoid=" + avoid : "")));
            i.setPackage(NavListener.MAPS);
        }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { getActivity().startActivity(i); call.resolve(); }
        catch (ActivityNotFoundException e) { call.reject(waze ? "O Waze não está instalado." : "O Google Maps não está instalado."); }
        catch (Exception e) { call.reject("Não consegui abrir: " + e.getMessage()); }
    }
}
