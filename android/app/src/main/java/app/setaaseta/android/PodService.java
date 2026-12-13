// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/**
 * Serviço em primeiro plano que mantém o app vivo enquanto a conexão com o Tripper Pod está ligada
 * (o Android encerra apps em segundo plano que não mostram uma notificação fixa).
 * A conexão em si fica em PodLink.
 */
public class PodService extends Service {
    private static final String CHANNEL = "pod";
    private static final int ID = 7301;
    private static volatile boolean running;

    static void start(Context c) {
        try { c.startForegroundService(new Intent(c, PodService.class)); }
        catch (Exception e) { Log.w("SetaPod", "serviço não iniciou: " + e); } // o Android pode recusar com o app em segundo plano; a conexão segue assim mesmo
    }
    static void stop(Context c) {
        try { c.stopService(new Intent(c, PodService.class)); } catch (Exception ignored) {}
    }
    /** Atualiza o texto da notificação quando o estado da conexão muda. */
    static void refresh(Context c) {
        if (!running) return;
        try { ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).notify(ID, build(c)); } catch (Exception ignored) {}
    }

    private static Notification build(Context c) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Tripper Pod", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        String st = PodLink.get(c).state();
        String txt = "conectado".equals(st) ? "Tripper Pod conectado" : "pin".equals(st) ? "Abra o app para digitar o PIN do Tripper"
                : "Bluetooth desligado".equals(st) ? "Ligue o Bluetooth para conectar ao Tripper" : "Esperando a moto ligar";
        Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return new Notification.Builder(c, CHANNEL)
                .setContentTitle("Seta a Seta")
                .setContentText(txt)
                .setSmallIcon(R.drawable.ic_stat_seta)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT))
                .build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, build(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(ID, build(this));
            running = true;
        } catch (Exception e) { Log.w("SetaPod", "primeiro plano recusado: " + e); stopSelf(); return START_NOT_STICKY; }
        // se o Android recriar o serviço sozinho (app encerrado), retoma a conexão que estava ligada
        PodLink link = PodLink.get(this);
        if (link.wantedOn() && "desligado".equals(link.state())) link.start();
        return START_STICKY;
    }

    @Override public void onDestroy() { running = false; super.onDestroy(); }
    @Override public IBinder onBind(Intent intent) { return null; }
}
