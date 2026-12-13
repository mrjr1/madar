// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import java.util.ArrayDeque;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Entende a notificação de navegação do Google Maps e do Waze.
 *
 * O que chega na notificação (pode mudar entre versões dos apps):
 *   título     distância até a manobra ("200 m") e, às vezes, a própria instrução
 *   texto      rua ou instrução ("Av. Paulista", "Vire à direita na Rua X")
 *   subtexto   "12 min · 5,4 km · 14:32" (tempo, distância e hora de chegada)
 *   ícone      o desenho da seta da manobra
 * O sentido da manobra sai do texto quando ele diz ("direita", "retorno", "rotatória"…);
 * quando o texto só traz a rua, sai do desenho da seta (classifyArrow).
 * Sem dependências do Android, para poder ser testado no computador.
 */
final class NavParser {
    static final class Step {
        boolean active;          // há manobra para mostrar
        String app = "";         // "Maps" ou "Waze"
        int icon = PodPackets.STRAIGHT;
        int dist = -1;           // metros até a manobra (-1 = não veio)
        int next = PodPackets.NONE;
        int etaH = -1, etaM = -1; // hora de chegada
        int leftMin = -1;        // minutos restantes
        int remain = -1;         // metros restantes até o destino
        String how = "padrão";   // de onde saiu o ícone: "texto", "seta" ou "padrão"
        String title = "", text = "", sub = "";
        long at;
    }

    private NavParser() {}

    private static final Pattern DIST = Pattern.compile("(\\d{1,3}(?:[.,]\\d{3})+|\\d+(?:[.,]\\d+)?)\\s*(km|quil[oô]metros?|m|metros?|mi|milhas?|miles?|ft|feet|p[ée]s?|yd|jardas?)\\b(?!/)", Pattern.CASE_INSENSITIVE);
    private static final Pattern CLOCK = Pattern.compile("\\b([01]?\\d|2[0-3])[:h]([0-5]\\d)\\b(?:\\s*([ap])\\.?\\s?m\\b)?", Pattern.CASE_INSENSITIVE);
    private static final Pattern HOURS = Pattern.compile("(\\d+)\\s*(?:h|hr|hrs|hora|horas)\\b", Pattern.CASE_INSENSITIVE);
    private static final Pattern MINS = Pattern.compile("(\\d+)\\s*(?:min|mins|minutos?)\\b", Pattern.CASE_INSENSITIVE);
    private static final String[] ORD = { "primeira", "segunda", "terceira", "quarta", "quinta", "sexta", "sétima", "oitava", "nona" };
    private static final String[] ORD_EN = { "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth" };

    /** Distância em metros na primeira ocorrência de "número + unidade"; -1 se não houver. */
    static int meters(String s) {
        if (s == null) return -1;
        Matcher m = DIST.matcher(s);
        if (!m.find()) return -1;
        String num = m.group(1), unit = m.group(2).toLowerCase(Locale.ROOT);
        double v;
        try {
            if (num.matches("\\d{1,3}(?:[.,]\\d{3})+")) v = Double.parseDouble(num.replaceAll("[.,]", "")); // 1.200 m
            else v = Double.parseDouble(num.replace(',', '.'));
        } catch (NumberFormatException e) { return -1; }
        if (unit.startsWith("k") || unit.startsWith("q")) v *= 1000;
        else if (unit.startsWith("mi")) v *= 1609.34;
        else if (unit.startsWith("f") || unit.startsWith("p")) v *= 0.3048;
        else if (unit.startsWith("y") || unit.startsWith("j")) v *= 0.9144;
        return (int) Math.round(v);
    }

    private static boolean has(String t, String... words) {
        for (String w : words) if (t.contains(w)) return true;
        return false;
    }
    private static boolean word(String t, String w) { return Pattern.compile("\\b" + w + "\\b").matcher(t).find(); }

    /** Ícone do Tripper a partir do texto da instrução; -1 quando o texto não diz o sentido. */
    static int iconFromText(String text) {
        String t = text == null ? "" : text.toLowerCase(Locale.ROOT);
        boolean L = t.contains("esquerda") || word(t, "left"), R = t.contains("direita") || word(t, "right");
        boolean left = L && !R;
        if (has(t, "recalculando", "recalcul", "rerouting", "re-routing")) return PodPackets.REROUTE;
        if (has(t, "rotatória", "rotatoria", "rotunda", "roundabout", "rotary")) {
            int n = 0;
            Matcher m = Pattern.compile("(\\d+)\\s*[ªaº.]?\\s*sa[ií]da|sa[ií]da\\s*(\\d+)|(\\d+)(?:st|nd|rd|th)\\s+exit").matcher(t);
            if (m.find()) for (int g = 1; g <= 3 && n == 0; g++) if (m.group(g) != null) n = Integer.parseInt(m.group(g));
            for (int i = 0; i < 9 && n == 0; i++) if (t.contains(ORD[i]) || t.contains(ORD_EN[i])) n = i + 1;
            return n >= 1 && n <= 9 ? 0x32 + n - 1 : 0x31;
        }
        if (has(t, "retorno", "meia-volta", "meia volta", "u-turn")) return 0x3D;
        if (has(t, "chegou", "chegada ao destino", "destino está", "destino fica", "destino estará", "seu destino", "arrive", "destination")) return L && !R ? 0x01 : R && !L ? 0x02 : PodPackets.DEST;
        if (has(t, "balsa", "ferry")) return 0x3E;
        if (!L && !R) {
            if (has(t, "siga em frente", "continue em frente", "siga reto", "continue reto", "go straight", "continue straight", "head straight")) return PodPackets.STRAIGHT;
            return -1;
        }
        if (has(t, "saída", "saida", "rampa") || word(t, "exit") || word(t, "ramp")) return left ? 0x2E : 0x2D;
        if (has(t, "mantenha", "permaneça", "fique") || word(t, "keep") || word(t, "stay")) return left ? 0x28 : 0x27;
        if (has(t, "bifurcação") || word(t, "fork")) return left ? 0x06 : 0x05;
        if (has(t, "levemente", "ligeiramente", "suave", "slight")) return left ? 0x18 : 0x19;
        if (has(t, "acentuada", "fechada", "sharp")) return left ? 0x16 : 0x17;
        return left ? 0x14 : 0x15;
    }

    /** Monta o passo a partir dos campos da notificação. arrow = ícone já classificado pelo desenho (-1 = não deu). */
    static Step parse(String app, String title, String text, String sub, String rest, int arrow) {
        Step s = new Step();
        s.app = app; s.title = nz(title); s.text = nz(text); s.sub = nz(sub); s.at = System.currentTimeMillis();
        String main = (s.title + " \n " + s.text).trim(), low = main.toLowerCase(Locale.ROOT);
        if (main.isEmpty()) return s;
        // avisos do Maps que não são rota
        if (has(low, "sem destino", "sem rota", "buscando gps", "procurando gps", "searching for gps")) return s;

        s.dist = meters(s.title);
        if (s.dist < 0) s.dist = meters(s.text);

        int byText = iconFromText(main);
        if (byText >= 0) { s.icon = byText; s.how = "texto"; }
        else if (arrow >= 0) { s.icon = arrow; s.how = "seta"; }
        else { s.icon = PodPackets.STRAIGHT; s.how = "padrão"; }

        boolean special = s.icon == PodPackets.REROUTE || s.icon <= 0x02;
        if (s.dist < 0 && !special) return s; // sem distância e sem chegada/recalculo: não é manobra
        if (s.dist < 0) s.dist = 0;
        s.active = true;

        // tempo restante, distância restante e hora de chegada: no subtexto; se vazio, nos demais campos
        String info = !s.sub.isEmpty() ? s.sub : nz(rest);
        Matcher c = CLOCK.matcher(info);
        String noClock = info;
        if (c.find()) {
            int h = Integer.parseInt(c.group(1)), m = Integer.parseInt(c.group(2));
            String ap = c.group(3);
            if (ap != null) { if (ap.equalsIgnoreCase("p") && h < 12) h += 12; else if (ap.equalsIgnoreCase("a") && h == 12) h = 0; }
            s.etaH = h; s.etaM = m;
            noClock = info.substring(0, c.start()) + " " + info.substring(c.end());
        }
        Matcher hh = HOURS.matcher(noClock), mm = MINS.matcher(noClock);
        int left = -1;
        if (hh.find()) left = Integer.parseInt(hh.group(1)) * 60;
        if (mm.find()) left = Math.max(0, left) + Integer.parseInt(mm.group(1));
        s.leftMin = left;
        s.remain = meters(noClock);
        return s;
    }

    private static String nz(String s) { return s == null ? "" : s.trim(); }

    /* ---------- seta pelo desenho ----------
     * px: imagem n x n em ARGB. O desenho é a parte que difere do canto da imagem (fundo).
     * Ideia: as setas de manobra nascem embaixo (o "pé" da haste) e terminam na ponta. Andando por dentro do
     * desenho a partir do pé, o ponto mais distante é a ponta; a direção do último trecho diz a manobra.
     * Um furo no desenho (anel) indica rotatória. Devolve o código do ícone ou -1. */
    static int classifyArrow(int[] px, int n) {
        if (px == null || px.length < n * n || n < 16) return -1;
        boolean[] on = new boolean[n * n];
        int bg = px[0], count = 0;
        boolean alphaBg = (bg >>> 24) < 40;
        for (int i = 0; i < n * n; i++) {
            int p = px[i], a = p >>> 24;
            boolean o;
            if (alphaBg) o = a > 110;
            else { int dr = ((p >> 16) & 255) - ((bg >> 16) & 255), dg = ((p >> 8) & 255) - ((bg >> 8) & 255), db = (p & 255) - (bg & 255); o = a > 110 && dr * dr + dg * dg + db * db > 60 * 60; }
            on[i] = o; if (o) count++;
        }
        if (count < n * n / 40 || count > n * n * 3 / 4) return -1; // vazio ou chapado: não é seta

        // furo (fundo cercado pelo desenho) = rotatória
        boolean[] seen = new boolean[n * n];
        ArrayDeque<Integer> q = new ArrayDeque<>();
        for (int i = 0; i < n; i++) for (int j : new int[] { i, (n - 1) * n + i, i * n, i * n + n - 1 }) if (!on[j] && !seen[j]) { seen[j] = true; q.add(j); }
        while (!q.isEmpty()) {
            int k = q.poll(), x = k % n, y = k / n;
            if (x > 0) flood(k - 1, on, seen, q); if (x < n - 1) flood(k + 1, on, seen, q);
            if (y > 0) flood(k - n, on, seen, q); if (y < n - 1) flood(k + n, on, seen, q);
        }
        int hole = 0;
        for (int i = 0; i < n * n; i++) if (!on[i] && !seen[i]) hole++;
        if (hole > Math.max(6, count / 25)) return 0x31;

        // pé: a faixa de baixo do desenho
        int top = n, bot = -1;
        for (int i = 0; i < n * n; i++) if (on[i]) { int y = i / n; if (y < top) top = y; if (y > bot) bot = y; }
        int h = bot - top + 1;
        if (h < n / 4) return -1;
        int band = Math.max(1, h / 10);
        // se houver mais de um trecho na faixa de baixo (retorno: haste e ponta descendo), o pé é o maior
        int[] dist = new int[n * n];
        java.util.Arrays.fill(dist, -1);
        int bestRun = 0, bestX0 = -1, bestX1 = -1, y0 = bot;
        for (int x = 0; x < n; ) {
            if (!on[y0 * n + x]) { x++; continue; }
            int x1 = x; while (x1 + 1 < n && on[y0 * n + x1 + 1]) x1++;
            int mass = 0; // massa da coluna acima deste trecho, para escolher a haste e não a ponta
            for (int xx = x; xx <= x1; xx++) for (int yy = bot; yy > bot - band * 3 && yy >= 0; yy--) if (on[yy * n + xx]) mass++;
            if (mass > bestRun) { bestRun = mass; bestX0 = x; bestX1 = x1; }
            x = x1 + 1;
        }
        if (bestX0 < 0) return -1;
        double bx = (bestX0 + bestX1) / 2.0;
        for (int x = bestX0; x <= bestX1; x++) { dist[y0 * n + x] = 0; q.add(y0 * n + x); }
        int far = 0;
        while (!q.isEmpty()) {
            int k = q.poll(), x = k % n, y = k / n, d = dist[k] + 1;
            for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
                int nx = x + dx, ny = y + dy; if ((dx == 0 && dy == 0) || nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
                int j = ny * n + nx; if (!on[j] || dist[j] >= 0) continue;
                dist[j] = d; if (d > far) far = d; q.add(j);
            }
        }
        if (far < n / 4) return -1;
        // ponta = média dos pontos mais distantes; pescoço = média dos pontos a 55–70% do caminho
        double tx = 0, ty = 0, nxm = 0, nym = 0; int tc = 0, nc = 0;
        for (int i = 0; i < n * n; i++) {
            int d = dist[i]; if (d < 0) continue;
            if (d >= far * 0.93) { tx += i % n; ty += i / n; tc++; }
            else if (d >= far * 0.55 && d <= far * 0.70) { nxm += i % n; nym += i / n; nc++; }
        }
        if (tc == 0 || nc == 0) return -1;
        tx /= tc; ty /= tc; nxm /= nc; nym /= nc;
        double vx = tx - nxm, vy = nym - ty; // vy positivo = para cima
        double ang = Math.toDegrees(Math.atan2(vx, vy)); // 0 = para cima, + = direita
        double a = Math.abs(ang);
        boolean left = a > 150 ? tx < bx : ang < 0; // no retorno, o lado é onde a ponta desce
        if (a < 20) {
            // ponta para cima, mas deslocada do pé: mudança de faixa / mantenha-se
            double off = (tx - bx) / n;
            if (off > 0.22) return 0x27; if (off < -0.22) return 0x28;
            return PodPackets.STRAIGHT;
        }
        if (a < 62) return left ? 0x18 : 0x19;
        if (a < 118) return left ? 0x14 : 0x15;
        if (a < 150) return left ? 0x16 : 0x17;
        return 0x3D;
    }

    private static void flood(int j, boolean[] on, boolean[] seen, ArrayDeque<Integer> q) {
        if (!on[j] && !seen[j]) { seen[j] = true; q.add(j); }
    }
}
