// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import java.util.Calendar;

/**
 * Pacotes do Tripper Pod (20 bytes: 18 de conteúdo + CRC-16/CCITT-FALSE, big-endian).
 * Espelho de Core.Tripper em core.js: a página monta as telas lá; aqui ficam o aperto de mão
 * e a tela de navegação que o app usa quando a página está parada (app fechado ou em segundo plano).
 * Valores conforme a documentação aberta dos projetos OpenTripper e WazeTripper.
 */
final class PodPackets {
    static final int NONE = 0xFF, STRAIGHT = 0x09, REROUTE = 0x1C, DEST = 0x00;

    private PodPackets() {}

    static int crc16(byte[] b, int n) {
        int c = 0xFFFF;
        for (int i = 0; i < n; i++) {
            c ^= (b[i] & 0xFF) << 8;
            for (int k = 0; k < 8; k++) c = (c & 0x8000) != 0 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
        }
        return c;
    }

    static byte[] withCrc(int... head) {
        byte[] out = new byte[20];
        for (int i = 0; i < 18 && i < head.length; i++) out[i] = (byte) head[i];
        int c = crc16(out, 18);
        out[18] = (byte) (c >> 8);
        out[19] = (byte) c;
        return out;
    }

    static final byte[] SHOW_PIN = withCrc(0x21, 0x01); // aparelho novo: o Pod mostra um PIN
    static final byte[] RESUME = withCrc(0x21, 0x00);   // já pareado
    static final byte[] PING = withCrc(0x03);

    static byte[] timeNow() {
        Calendar c = Calendar.getInstance();
        return withCrc(0x50, c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE));
    }

    static byte[] pin(String pin) {
        int[] p = new int[18];
        p[0] = 0x20;
        for (int i = 0; i < pin.length() && i < 6; i++) p[1 + i] = pin.charAt(i);
        return withCrc(p);
    }

    // distância: até 999 m em metros (unidade 1); acima, km x 10 (unidade 2)
    static int[] dist(int m) {
        m = Math.max(0, m);
        int v = m <= 999 ? m : m / 100, u = m <= 999 ? 1 : 2;
        v = Math.min(v, 0xFFFF);
        return new int[] { v >> 8, v & 0xFF, u };
    }

    // aro em volta do ícone: acende conforme chega perto da manobra
    static int ring(int m) { return m <= 10 ? 0x50 : m <= 20 ? 0x40 : m <= 45 ? 0x30 : m <= 70 ? 0x20 : m <= 95 ? 0x10 : 0; }

    /** Tela de navegação. ring < 0 = pela distância; next = NONE para vazio; bottom < 0 e eta == null = linha de baixo vazia. */
    static byte[] nav(int icon, int distM, int ring, int next, int bottomM, int[] eta, boolean night) {
        int[] p = new int[18], d = dist(distM);
        p[0] = 0x10; p[1] = 0x11; p[2] = icon & 0xFF;
        p[3] = d[0]; p[4] = d[1]; p[5] = d[2];
        p[6] = (ring >= 0 ? ring : ring(Math.max(0, distM))) + (night ? 1 : 0);
        p[7] = next & 0xFF;
        p[8] = 0xFF; p[9] = 0xFF; p[10] = 0x41;
        if (eta != null) { p[11] = eta[0] & 0xFF; p[12] = eta[1] & 0xFF; p[13] = 0; }
        else if (bottomM < 0) { p[11] = p[12] = p[13] = 0xFF; }
        else { int[] b = dist(bottomM); p[11] = b[0]; p[12] = b[1]; p[13] = b[2]; }
        return withCrc(p);
    }

    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02X ", x & 0xFF));
        return s.toString().trim();
    }
}
