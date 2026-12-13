// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.util.Log;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.List;
import java.util.UUID;

/**
 * Conexão Bluetooth com o Tripper Pod da Royal Enfield (aparece como "RE_DISP"). Mesmo comportamento do plugin do iPhone:
 * - o celular conecta no serviço "Wireless UART" da NXP e escreve pacotes de 20 bytes;
 * - o Pod exige que o celular também ofereça o mesmo serviço como servidor GATT (canal de volta);
 * - o Pod derruba a conexão se ficar ~5 s sem receber nada: a tela atual (ou um "ping") é repetida a cada 1,5 s;
 * - enquanto estiver ligado, procura o Pod sem parar e conecta sozinho quando a moto liga.
 * Vive fora da tela do app (um só por processo), para continuar com o app em segundo plano ou fechado.
 * Sequência de conexão conforme o projeto OpenTripper (validado em Android).
 */
@SuppressLint("MissingPermission")
final class PodLink {
    interface Listener { void onState(String state, boolean paired); void onLog(String line); }

    static final UUID SERVICE = UUID.fromString("01FF0100-BA5E-F4EE-5CA1-EB1E5E4B1CE0");
    static final UUID CHAR = UUID.fromString("01FF0101-BA5E-F4EE-5CA1-EB1E5E4B1CE0");
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    static final String POD_NAME = "RE_DISP", PREFS = "tripper", K_PAIRED = "paired", K_ADDR = "addr", K_ON = "on";
    private static final String TAG = "SetaPod";

    private static PodLink instance;
    static synchronized PodLink get(Context c) {
        if (instance == null) instance = new PodLink(c.getApplicationContext());
        return instance;
    }

    private final Context ctx;
    private final SharedPreferences prefs;
    private final Handler h;
    private final BluetoothManager manager;
    private volatile Listener listener;
    private volatile String state = "desligado";

    private boolean enabled, scanning, scanEager, linkUp, writeBusy, watchdogOn;
    private long scanSince, writeAt, lastWrite, connectAt, eagerUntil;
    private int session;                 // invalida os passos atrasados de uma conexão que caiu
    private BluetoothGattServer server;
    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic ch;
    private int writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE;
    private final List<byte[]> outbox = new ArrayList<>();
    private byte[] screen;               // tela atual, repetida no keepalive (null = relógio do Pod)

    // navegação lida das notificações: usada daqui quando a página não responde (app em segundo plano ou fechado)
    private long jsBeat, navSeq;
    private NavParser.Step nav;

    private PodLink(Context c) {
        ctx = c;
        prefs = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        manager = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
        HandlerThread t = new HandlerThread("tripper-pod");
        t.start();
        h = new Handler(t.getLooper());
    }

    void setListener(Listener l) { listener = l; }
    String state() { return state; }
    boolean paired() { return prefs.getBoolean(K_PAIRED, false); }
    boolean wantedOn() { return prefs.getBoolean(K_ON, false); }
    boolean connected() { return "conectado".equals(state); }

    private void setState(String s) {
        state = s;
        Listener l = listener;
        if (l != null) l.onState(s, paired());
        PodService.refresh(ctx);
    }
    private void log(String s) {
        Log.d(TAG, s);
        Listener l = listener;
        if (l != null) l.onLog(s);
    }

    // ---------- chamados pela página (plugin) ----------
    void start() {
        h.post(() -> {
            prefs.edit().putBoolean(K_ON, true).apply();
            enabled = true;
            eagerUntil = SystemClock.elapsedRealtime() + 3 * 60000;
            if (!watchdogOn) { watchdogOn = true; h.postDelayed(this::watchdog, 5000); }
            if (gatt == null) setState("ligando o Bluetooth");
            connectFlow();
        });
    }

    void stop() {
        h.post(() -> {
            prefs.edit().putBoolean(K_ON, false).apply();
            enabled = false;
            teardown();
            closeServer();
            setState("desligado");
        });
    }

    void forget() {
        h.post(() -> {
            prefs.edit().remove(K_PAIRED).remove(K_ADDR).apply();
            teardown();
            if (enabled) connectFlow(); else setState("desligado");
        });
    }

    boolean sendPin(String pin) {
        if (ch == null || pin == null || pin.isEmpty()) return false;
        h.post(() -> {
            if (ch == null) return;
            enqueue(PodPackets.pin(pin));
            prefs.edit().putBoolean(K_PAIRED, true).apply();
            final int s = session;
            h.postDelayed(() -> { if (s != session) return; enqueue(PodPackets.timeNow()); setState("conectado"); }, 300);
        });
        return true;
    }

    /** Tela pronta (20 bytes, com CRC) ou null para voltar ao relógio do Pod. Chamado pela página. */
    void setScreenFromJs(byte[] p) {
        h.post(() -> { jsBeat = SystemClock.elapsedRealtime(); applyScreen(p); });
    }
    /** A página avisa que está viva e cuidando da tela do Pod. */
    void beat() { h.post(() -> jsBeat = SystemClock.elapsedRealtime()); }

    private void applyScreen(byte[] p) {
        if (p != null && p.length == 20) {
            if (!Arrays.equals(p, screen)) {
                screen = p;
                for (int i = outbox.size() - 1; i >= 0; i--) if (outbox.get(i)[0] == 0x10) outbox.remove(i); // tela velha na fila não vale mais
                if (linkUp && connected()) enqueue(p);
            }
        } else screen = null; // o Pod volta ao relógio sozinho quando para de receber tela
    }

    /** Manobra lida da notificação do Maps/Waze. Se a página não cuidar dela em 0,9 s, a tela é montada aqui. */
    void onNav(NavParser.Step s) {
        h.post(() -> {
            nav = s;
            final long seq = ++navSeq, t = SystemClock.elapsedRealtime();
            h.postDelayed(() -> {
                if (seq != navSeq || jsBeat >= t) return; // a página respondeu
                if (!enabled) return;
                if (s != null && s.active) {
                    int hr = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
                    boolean night = hr >= 18 || hr < 6;
                    boolean wait = s.icon == PodPackets.REROUTE, done = s.icon <= 0x02 && s.dist <= 0;
                    applyScreen(PodPackets.nav(s.icon, s.dist, wait || done ? 0 : -1, PodPackets.NONE, -1,
                            s.etaH >= 0 && !wait ? new int[] { s.etaH, s.etaM } : null, night));
                } else applyScreen(null);
            }, 900);
        });
    }

    // ---------- conexão ----------
    private boolean hasPerms() {
        if (Build.VERSION.SDK_INT >= 31)
            return ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
                && ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
        return ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void watchdog() {
        if (!enabled) { watchdogOn = false; return; }
        long now = SystemClock.elapsedRealtime();
        if (gatt == null) {
            if (scanning && now - scanSince > (scanEager ? 3 : 8) * 60000) stopScan(); // busca rápida só nos primeiros minutos; e o Android rebaixa buscas muito longas: recomeça
            if (!scanning) connectFlow();
        } else if (ch == null && now - connectAt > 20000) { // conexão que não completou
            log("conexão não completou, tentando de novo");
            dropGatt(); retry();
        }
        h.postDelayed(this::watchdog, 5000);
    }

    private void connectFlow() {
        if (!enabled || gatt != null) return;
        if (manager == null || manager.getAdapter() == null) { setState("Bluetooth desligado"); return; }
        if (!hasPerms()) { if (!"sem permissão de Bluetooth".equals(state)) setState("sem permissão de Bluetooth"); return; }
        BluetoothAdapter ad = manager.getAdapter();
        if (!ad.isEnabled()) { if (!"Bluetooth desligado".equals(state)) setState("Bluetooth desligado"); return; }
        openServer();
        if (scanning) return;
        BluetoothLeScanner sc = ad.getBluetoothLeScanner();
        if (sc == null) return;
        List<ScanFilter> filters = new ArrayList<>();
        filters.add(new ScanFilter.Builder().setDeviceName(POD_NAME).build());
        String addr = prefs.getString(K_ADDR, null);
        if (addr != null && BluetoothAdapter.checkBluetoothAddress(addr)) filters.add(new ScanFilter.Builder().setDeviceAddress(addr).build());
        try {
            scanEager = SystemClock.elapsedRealtime() < eagerUntil; // depois de alguns minutos sem achar, procura gastando menos bateria
            sc.startScan(filters, new ScanSettings.Builder().setScanMode(scanEager ? ScanSettings.SCAN_MODE_LOW_LATENCY : ScanSettings.SCAN_MODE_BALANCED).build(), scanCb);
            scanning = true; scanSince = SystemClock.elapsedRealtime();
            setState(paired() ? "esperando a moto" : "procurando");
        } catch (Exception e) { log("não consegui procurar: " + e); }
    }

    private void stopScan() {
        if (!scanning) return;
        scanning = false;
        try {
            BluetoothLeScanner sc = manager.getAdapter().getBluetoothLeScanner();
            if (sc != null) sc.stopScan(scanCb);
        } catch (Exception ignored) {}
    }

    private final ScanCallback scanCb = new ScanCallback() {
        @Override public void onScanResult(int type, ScanResult r) { final BluetoothDevice d = r.getDevice(); h.post(() -> found(d)); }
        @Override public void onScanFailed(int code) { h.post(() -> { scanning = false; log("busca falhou, código " + code); }); }
    };

    private void found(BluetoothDevice d) {
        if (!enabled || gatt != null || d == null) return;
        stopScan();
        log("Tripper encontrado (" + d.getAddress() + "), conectando");
        setState("conectando");
        connectAt = SystemClock.elapsedRealtime();
        try { gatt = d.connectGatt(ctx, false, gattCb, BluetoothDevice.TRANSPORT_LE); }
        catch (Exception e) { log("falha ao conectar: " + e); gatt = null; retry(); }
    }

    private void teardown() {
        stopScan();
        dropGatt();
    }

    private void dropGatt() {
        resetLink();
        if (gatt != null) {
            try { gatt.disconnect(); } catch (Exception ignored) {}
            try { gatt.close(); } catch (Exception ignored) {}
            gatt = null;
        }
    }

    private void resetLink() {
        session++;
        ch = null; linkUp = false; writeBusy = false; outbox.clear();
    }

    private void retry() {
        resetLink();
        if (!enabled) return;
        eagerUntil = SystemClock.elapsedRealtime() + 3 * 60000;
        setState("esperando a moto");
        h.postDelayed(this::connectFlow, 1000);
    }

    private final BluetoothGattCallback gattCb = new BluetoothGattCallback() {
        @Override public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            h.post(() -> {
                if (g != gatt) { if (newState == BluetoothProfile.STATE_DISCONNECTED) try { g.close(); } catch (Exception ignored) {} return; }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    prefs.edit().putString(K_ADDR, g.getDevice().getAddress()).apply();
                    setState("conectando");
                    try { g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH); } catch (Exception ignored) {}
                    h.postDelayed(() -> { if (g == gatt) try { g.discoverServices(); } catch (Exception e) { log("serviços: " + e); } }, 300);
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    log("Tripper desconectou (status " + status + ")");
                    dropGatt(); retry();
                }
            });
        }

        @Override public void onServicesDiscovered(BluetoothGatt g, int status) {
            h.post(() -> {
                if (g != gatt) return;
                BluetoothGattService s = g.getService(SERVICE);
                BluetoothGattCharacteristic c = s == null ? null : s.getCharacteristic(CHAR);
                if (c == null) { log("serviço do Tripper não encontrado"); dropGatt(); retry(); return; }
                ch = c;
                writeType = (c.getProperties() & BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
                        ? BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE : BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT;
                final int sess = session;
                boolean waitDesc = false;
                try {
                    g.setCharacteristicNotification(c, true);
                    BluetoothGattDescriptor d = c.getDescriptor(CCCD);
                    if (d != null) {
                        if (Build.VERSION.SDK_INT >= 33) waitDesc = g.writeDescriptor(d, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == 0;
                        else { d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE); waitDesc = g.writeDescriptor(d); }
                    }
                } catch (Exception e) { log("aviso do canal: " + e); }
                // o Pod precisa de ~200 ms depois da conexão antes do primeiro pacote; e a escrita acima precisa terminar
                h.postDelayed(() -> { if (sess == session && !linkUp) handshake(); }, waitDesc ? 700 : 250);
            });
        }

        @Override public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            h.post(() -> { final int sess = session; if (g == gatt && !linkUp) h.postDelayed(() -> { if (sess == session && !linkUp) handshake(); }, 200); });
        }

        @Override public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            h.post(() -> { writeBusy = false; if (status != BluetoothGatt.GATT_SUCCESS) log("erro ao escrever: " + status); });
        }
    };

    private void handshake() {
        if (ch == null || gatt == null) return;
        linkUp = true;
        final int sess = session;
        h.post(this::pump);
        if (paired()) {
            enqueue(PodPackets.RESUME);
            h.postDelayed(() -> {
                if (sess != session) return;
                enqueue(PodPackets.timeNow());
                h.postDelayed(() -> {
                    if (sess != session) return;
                    enqueue(PodPackets.PING); enqueue(PodPackets.PING);
                    if (screen != null) enqueue(screen);
                    setState("conectado");
                }, 150);
            }, 200);
        } else {
            enqueue(PodPackets.SHOW_PIN);
            setState("pin");
        }
    }

    // ---------- envio: fila com 60 ms entre pacotes + keepalive ----------
    private void enqueue(byte[] p) { if (outbox.size() > 8) outbox.remove(0); outbox.add(p); }

    private void pump() {
        if (!linkUp || gatt == null || ch == null) return;
        final int sess = session;
        h.postDelayed(() -> { if (sess == session) pump(); }, 60);
        long now = SystemClock.elapsedRealtime();
        if (outbox.isEmpty() && now - lastWrite >= 1500) {
            byte[] sc = connected() ? screen : null; // esperando o PIN: só ping
            outbox.add(sc != null ? sc : PodPackets.PING); // a tela ativa precisa ser repetida, senão o Pod cai
        }
        if (outbox.isEmpty()) return;
        if (writeBusy && now - writeAt < 1000) return;
        byte[] pkt = outbox.remove(0);
        boolean ok;
        try {
            if (Build.VERSION.SDK_INT >= 33) ok = gatt.writeCharacteristic(ch, pkt, writeType) == 0;
            else { ch.setWriteType(writeType); ch.setValue(pkt); ok = gatt.writeCharacteristic(ch); }
        } catch (Exception e) { ok = false; log("escrita: " + e); }
        if (ok) { writeBusy = true; writeAt = now; lastWrite = now; }
        else if (pkt[0] != 0x10 && pkt[0] != 0x03) outbox.add(0, pkt); // pacotes do aperto de mão não podem se perder
    }

    // ---------- servidor GATT local (canal de volta que o Pod exige) ----------
    private void openServer() {
        if (server != null) return;
        try {
            BluetoothGattServer s = manager.openGattServer(ctx, serverCb);
            if (s == null) { log("não consegui abrir o canal de volta"); return; }
            BluetoothGattService svc = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
            svc.addCharacteristic(new BluetoothGattCharacteristic(CHAR,
                    BluetoothGattCharacteristic.PROPERTY_WRITE | BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE,
                    BluetoothGattCharacteristic.PERMISSION_WRITE));
            s.addService(svc);
            server = s;
        } catch (Exception e) { log("canal de volta: " + e); }
    }

    private void closeServer() {
        if (server != null) { try { server.close(); } catch (Exception ignored) {} server = null; }
    }

    private final BluetoothGattServerCallback serverCb = new BluetoothGattServerCallback() {
        @Override public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId, BluetoothGattCharacteristic c,
                                                           boolean prepared, boolean responseNeeded, int offset, byte[] value) {
            if (value != null) log("Pod → celular: " + PodPackets.hex(value));
            BluetoothGattServer s = server;
            if (responseNeeded && s != null) try { s.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, new byte[0]); } catch (Exception ignored) {}
        }
    };
}
