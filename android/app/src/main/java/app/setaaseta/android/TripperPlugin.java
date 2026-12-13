// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.Manifest;
import android.os.Build;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Ponte entre a página e a conexão com o Tripper Pod (PodLink). Mesmos métodos do plugin do iPhone:
 * start, stop, forget, sendPin, setScreen, status; e "beat", com que a página avisa que está cuidando da tela do Pod.
 */
@CapacitorPlugin(name = "Tripper", permissions = {
    @Permission(alias = "bt", strings = { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT }),
    @Permission(alias = "btOld", strings = { Manifest.permission.ACCESS_FINE_LOCATION }),
    @Permission(alias = "notif", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class TripperPlugin extends Plugin implements PodLink.Listener {
    private PodLink link;

    @Override public void load() {
        link = PodLink.get(getContext());
        link.setListener(this);
        NavListener.rebind(getContext());
    }

    @Override protected void handleOnDestroy() { if (link != null) link.setListener(null); }

    @Override public void onState(String state, boolean paired) {
        JSObject o = new JSObject();
        o.put("state", state); o.put("paired", paired);
        notifyListeners("state", o);
    }

    @Override public void onLog(String line) {
        JSObject o = new JSObject();
        o.put("line", line);
        notifyListeners("log", o);
    }

    private String btAlias() { return Build.VERSION.SDK_INT >= 31 ? "bt" : "btOld"; }

    @PluginMethod public void start(PluginCall call) {
        boolean needBt = getPermissionState(btAlias()) != PermissionState.GRANTED;
        boolean needNotif = Build.VERSION.SDK_INT >= 33 && getPermissionState("notif") != PermissionState.GRANTED;
        if (needBt || needNotif) {
            requestPermissionForAliases(needBt && needNotif ? new String[] { btAlias(), "notif" } : new String[] { needBt ? btAlias() : "notif" }, call, "permsDone");
            return;
        }
        go(call);
    }

    @PermissionCallback private void permsDone(PluginCall call) { go(call); }

    private void go(PluginCall call) {
        link.start(); // sem a permissão de Bluetooth, o estado vira "sem permissão de Bluetooth"
        if (link.hasPerms()) PodService.start(getContext()); // o serviço de "aparelho conectado" exige a permissão de Bluetooth
        call.resolve();
    }

    @PluginMethod public void stop(PluginCall call) {
        link.stop();
        PodService.stop(getContext());
        call.resolve();
    }

    @PluginMethod public void forget(PluginCall call) { link.forget(); call.resolve(); }

    @PluginMethod public void sendPin(PluginCall call) {
        String pin = call.getString("pin", "");
        if (link.sendPin(pin == null ? "" : pin.trim())) call.resolve(); else call.reject("Tripper não está conectado");
    }

    /** bytes: 20 números (tela pronta, com CRC) ou null para voltar ao relógio do Pod. */
    @PluginMethod public void setScreen(PluginCall call) {
        JSArray arr = call.getArray("bytes", null);
        byte[] p = null;
        if (arr != null && arr.length() == 20) {
            p = new byte[20];
            for (int i = 0; i < 20; i++) p[i] = (byte) arr.optInt(i, 0);
        }
        link.setScreenFromJs(p);
        call.resolve();
    }

    @PluginMethod public void beat(PluginCall call) { link.beat(); call.resolve(); }

    @PluginMethod public void status(PluginCall call) {
        JSObject o = new JSObject();
        o.put("state", link.state()); o.put("paired", link.paired());
        call.resolve(o);
    }
}
