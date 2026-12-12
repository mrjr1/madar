/* Conteúdo BOALI · Boali & co — Radar SP
 * Núcleo do app: leitura dos CSVs do Pardal, índice espacial e regras de alerta.
 * Usado pelo worker (parse) e pela página (consultas). Sem dependências. */
(function (root) {
  'use strict';
  var CELL = 200; // células de 1/200 grau (~550 m)
  var R = 6371000, D2R = Math.PI / 180;

  function key(lat, lng) {
    return (Math.floor(lat * CELL) + 40000) * 100000 + (Math.floor(lng * CELL) + 50000);
  }

  // Distância (m) aproximada, boa até alguns km
  function dist(la1, lo1, la2, lo2) {
    var x = (lo2 - lo1) * D2R * Math.cos((la1 + la2) / 2 * D2R), y = (la2 - la1) * D2R;
    return Math.sqrt(x * x + y * y) * R;
  }
  // Rumo (0-359, a partir do norte) de 1 para 2
  function bearing(la1, lo1, la2, lo2) {
    var x = (lo2 - lo1) * Math.cos((la1 + la2) / 2 * D2R), y = la2 - la1;
    return (Math.atan2(x, y) / D2R + 360) % 360;
  }
  function angDiff(a, b) { var d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }
  // Ponto deslocado d metros no rumo h
  function offset(lat, lng, h, d) {
    var dy = d * Math.cos(h * D2R) / R / D2R;
    var dx = d * Math.sin(h * D2R) / (R * Math.cos(lat * D2R)) / D2R;
    return [lat + dy, lng + dx];
  }

  // Ordena os pontos por célula e devolve colunas + chaves ordenadas
  function sortByCell(lat, lng, cols) {
    var n = lat.length, k = new Float64Array(n), idx = new Uint32Array(n), i;
    for (i = 0; i < n; i++) { k[i] = key(lat[i], lng[i]); idx[i] = i; }
    idx.sort(function (a, b) { return k[a] - k[b]; });
    var out = { keys: new Float64Array(n) };
    for (i = 0; i < n; i++) out.keys[i] = k[idx[i]];
    var all = Object.assign({ lat: lat, lng: lng }, cols);
    Object.keys(all).forEach(function (c) {
      var src = all[c], dst = new src.constructor(n);
      for (var j = 0; j < n; j++) dst[j] = src[idx[j]];
      out[c] = dst;
    });
    return out;
  }

  function splitHeader(text) {
    var nl = text.indexOf('\n');
    var head = text.slice(0, nl).trim().split(',');
    var ix = {}; head.forEach(function (h, i) { ix[h] = i; });
    return { ix: ix, body: text.slice(nl + 1) };
  }

  // radares.csv: lat,lng,kind,limit_kmh,source,active,end_lat,end_lng,direction_deg
  var KIND = { FIXED: 0, SECTION: 1, RED_LIGHT: 2 };
  function parseRadars(text) {
    var h = splitHeader(text), ix = h.ix, lines = h.body.split('\n'), n = 0;
    var lat = new Float64Array(lines.length), lng = new Float64Array(lines.length);
    var kind = new Uint8Array(lines.length), lim = new Uint8Array(lines.length), dir = new Int16Array(lines.length);
    for (var i = 0; i < lines.length; i++) {
      var f = lines[i].split(',');
      if (f.length < 6 || f[ix.active] === '0') continue; // inativo não avisa
      var k = KIND[f[ix.kind]]; if (k === undefined) continue;
      lat[n] = +f[ix.lat]; lng[n] = +f[ix.lng]; kind[n] = k;
      lim[n] = +f[ix.limit_kmh] || 0;
      var d = f[ix.direction_deg]; dir[n] = d === '' || d === undefined ? -1 : +d;
      n++;
    }
    return sortByCell(lat.slice(0, n), lng.slice(0, n), { kind: kind.slice(0, n), lim: lim.slice(0, n), dir: dir.slice(0, n) });
  }

  // Índice: chave de célula -> [início, fim)
  function buildIndex(set) {
    var m = new Map(), k = set.keys, n = k.length, s = 0;
    for (var i = 1; i <= n; i++) if (i === n || k[i] !== k[s]) { m.set(k[s], [s, i]); s = i; }
    set.index = m; return set;
  }
  function near(set, lat, lng, r, fn) {
    var span = Math.ceil(r / 500), la = Math.floor(lat * CELL) + 40000, lo = Math.floor(lng * CELL) + 50000;
    for (var a = -span; a <= span; a++) for (var b = -span; b <= span; b++) {
      var c = set.index.get((la + a) * 100000 + (lo + b)); if (!c) continue;
      for (var i = c[0]; i < c[1]; i++) {
        var d = dist(lat, lng, set.lat[i], set.lng[i]);
        if (d <= r) fn(i, d);
      }
    }
  }

  /* ---------- Limites como trechos de via (data/trechos-SP.bin.gz) ----------
   * Formato: 'TRC1', n, nd; lim[n] u8; flag[n] u8 (0 oficial, 1 OSM, 2 estimado; +4 = desenhada no sentido do trânsito);
   * contagem de passos por linha u32[n]; 1º vértice i32[2n] (lat,lng ×1e5); passos i16[2nd]. */
  function parseSegments(buf) {
    var dv = new DataView(buf), n = dv.getUint32(4, true), nd = dv.getUint32(8, true);
    var lim = new Uint8Array(buf, 12, n).slice(), flag = new Uint8Array(buf, 12 + n, n).slice();
    var off = 12 + 2 * n; off += (4 - off % 4) % 4;
    var cnt = new Uint32Array(buf.slice(off, off + 4 * n)); off += 4 * n;
    var first = new Int32Array(buf.slice(off, off + 8 * n)); off += 8 * n;
    var del = new Int16Array(buf.slice(off, off + 4 * nd));
    var nv = n + nd, vLat = new Int32Array(nv), vLng = new Int32Array(nv), vLine = new Uint32Array(nv), last = new Uint8Array(nv);
    var v = 0, d = 0, i, k;
    for (i = 0; i < n; i++) {
      var la = first[2 * i], lo = first[2 * i + 1];
      vLat[v] = la; vLng[v] = lo; vLine[v] = i; v++;
      for (k = 0; k < cnt[i]; k++, d++) { la += del[2 * d]; lo += del[2 * d + 1]; vLat[v] = la; vLng[v] = lo; vLine[v] = i; v++; }
      last[v - 1] = 1; // último vértice da linha não começa segmento
    }
    // índice espacial: cada segmento entra nas células por onde passa (amostra a cada ~200 m)
    var cells = new Map();
    for (v = 0; v < nv; v++) {
      if (last[v]) continue;
      var a1 = vLat[v] / 1e5, o1 = vLng[v] / 1e5, a2 = vLat[v + 1] / 1e5, o2 = vLng[v + 1] / 1e5;
      var steps = Math.max(1, Math.ceil(dist(a1, o1, a2, o2) / 200)), prevK = -1;
      for (k = 0; k <= steps; k++) {
        var t = k / steps, kk = key(a1 + (a2 - a1) * t, o1 + (o2 - o1) * t);
        if (kk === prevK) continue; prevK = kk;
        var arr = cells.get(kk); if (!arr) cells.set(kk, arr = []);
        if (arr[arr.length - 1] !== v) arr.push(v);
      }
    }
    var nc = cells.size, ck = new Float64Array(nc), cs = new Uint32Array(nc + 1), total = 0;
    cells.forEach(function (a) { total += a.length; });
    var segs = new Uint32Array(total), c = 0, p = 0;
    cells.forEach(function (a, kk) { ck[c] = kk; cs[c] = p; for (var j = 0; j < a.length; j++) segs[p++] = a[j]; c++; });
    cs[nc] = p;
    return { lim: lim, flag: flag, vLat: vLat, vLng: vLng, vLine: vLine, ck: ck, cs: cs, segs: segs };
  }
  function indexSegments(S) {
    var m = new Map(); for (var i = 0; i < S.ck.length; i++) m.set(S.ck[i], i);
    S.cell = m; return S;
  }

  /* Encaixa a posição no trecho de via mais provável.
   * Direção: o segmento tem que seguir o rumo do veículo (até 35°); em via de mão dupla vale qualquer um dos dois sentidos.
   * Desempate: distância, fonte (oficial > OSM > estimado), continuar na mesma via, e velocidade compatível com o limite. */
  function matchSegment(S, pos, prev) {
    var la = Math.floor(pos.lat * CELL) + 40000, lo = Math.floor(pos.lng * CELL) + 50000;
    var cosl = Math.cos(pos.lat * D2R), M = 111320 / 1e5, kmh = (pos.speed || 0) * 3.6;
    var maxD = Math.min(45, Math.max(20, (pos.acc || 10) + 12)), best = null, bs = 1e9, seen = {};
    var dirKnown = pos.heading != null && pos.moving;
    var py = pos.lat * 1e5, px = pos.lng * 1e5;
    for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) {
      var ci = S.cell.get((la + a) * 100000 + (lo + b)); if (ci === undefined) continue;
      for (var q = S.cs[ci]; q < S.cs[ci + 1]; q++) {
        var v = S.segs[q]; if (seen[v]) continue; seen[v] = 1;
        var ax = (S.vLng[v] - px) * cosl * M, ay = (S.vLat[v] - py) * M;
        var bx = (S.vLng[v + 1] - px) * cosl * M, by = (S.vLat[v + 1] - py) * M;
        var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        var t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
        var cx = ax + t * dx, cy = ay + t * dy, d = Math.sqrt(cx * cx + cy * cy);
        if (d > maxD) continue;
        var line = S.vLine[v], f = S.flag[line], lim = S.lim[line], pen = 0;
        if (dirKnown && L2 > 1) {
          var sb = (Math.atan2(dx, dy) / D2R + 360) % 360, df = angDiff(sb, pos.heading);
          if (!(f & 4)) df = Math.min(df, 180 - df);
          if (df > 35) continue;
          pen += df / 5;
        } else if (!dirKnown) pen += 8;
        var s = d + pen + [0, 5, 15][f & 3];
        if (prev && prev.line === line) s -= 12; else if (prev && prev.lim === lim) s -= 4;
        if (kmh > lim + 30) s += 12; // muito acima do limite: provavelmente é a via ao lado
        if (s < bs) { bs = s; best = { lim: lim, flag: f & 3, line: line, d: d }; }
      }
    }
    return best;
  }

  /* Radares à frente: até `ahead` metros, dentro de um cone do rumo e no sentido fiscalizado. */
  function radarsAhead(Rd, pos, ahead) {
    var out = [];
    if (pos.heading == null) return out;
    near(Rd, pos.lat, pos.lng, ahead, function (i, d) {
      var b = bearing(pos.lat, pos.lng, Rd.lat[i], Rd.lng[i]);
      var cone = d < 60 ? 70 : d < 200 ? 40 : 25; // mais tolerante quando já está perto
      if (angDiff(b, pos.heading) > cone) return;
      var rd = Rd.dir[i];
      if (rd >= 0 && pos.accurate && pos.moving && angDiff(rd, pos.heading) > 60) return; // outro sentido
      out.push({ i: i, d: d, kind: Rd.kind[i], lim: Rd.lim[i] });
    });
    out.sort(function (a, b) { return a.d - b.d; });
    return out;
  }

  /* Máquina de avisos: dois avisos por radar (longe e perto).
   * O de perto só fala se estiver acima do limite. state: Map id -> {st, miss} */
  function alertsFor(list, pos, state, opts) {
    var says = [], kmh = pos.speed * 3.6, seen = new Set();
    var far = Math.max(opts.farMin, pos.speed * opts.farSec), close = Math.max(120, pos.speed * 8);
    list.forEach(function (r) {
      if (r.kind === 2 && !opts.redLight) return;
      seen.add(r.i);
      var o = state.get(r.i); if (!o) state.set(r.i, o = { st: 0, miss: 0 }); o.miss = 0;
      var st = o.st, name = r.kind === 1 ? 'radar de trecho' : r.kind === 2 ? 'radar de semáforo' : 'radar';
      if (st < 1 && r.d <= far) {
        o.st = st = 1;
        says.push({ id: r.i, text: cap(name) + ' em ' + roundM(r.d) + (r.lim ? '. Limite ' + r.lim : '') + '.', level: 1, r: r });
      }
      if (st < 2 && r.d <= close) {
        o.st = 2;
        var over = r.lim && kmh > r.lim + opts.tol;
        if (over || !r.lim) says.push({ id: r.i, text: over ? 'Reduza. ' + (r.lim) + ' quilômetros por hora.' : cap(name) + ' próximo.', level: 2, r: r });
      }
    });
    // esquece radares que ficaram para trás, para avisar de novo numa outra passagem
    var gone = [];
    state.forEach(function (o, id) { if (!seen.has(id) && ++o.miss > 20) gone.push(id); });
    gone.forEach(function (id) { state.delete(id); });
    return says;
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function roundM(d) { return d >= 950 ? '1 quilômetro' : (Math.round(d / 50) * 50 || 50) + ' metros'; }


  /* ---------- Tripper Pod (Royal Enfield, BLE "RE_DISP") ----------
   * Pacotes de 20 bytes: 18 de conteúdo + CRC-16/CCITT-FALSE (big-endian).
   * Valores conforme a documentação aberta dos projetos OpenTripper e WazeTripper.
   * A página monta as telas aqui; o plugin nativo só envia e repete (keepalive). */
  function crc16(b, n) {
    var c = 0xFFFF;
    for (var i = 0; i < n; i++) {
      c ^= (b[i] & 0xFF) << 8;
      for (var k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
    }
    return c;
  }
  function withCrc(p18) {
    var out = new Array(20);
    for (var i = 0; i < 18; i++) out[i] = (p18[i] || 0) & 0xFF;
    var c = crc16(out, 18); out[18] = c >> 8; out[19] = c & 0xFF;
    return out;
  }
  // distância: até 999 m em metros (unidade 1); acima, km x 10 (unidade 2)
  function podDist(m) {
    m = Math.max(0, Math.round(m));
    var v = m <= 999 ? m : Math.floor(m / 100), u = m <= 999 ? 1 : 2;
    v = Math.min(v, 0xFFFF);
    return [v >> 8, v & 0xFF, u];
  }
  // aro em volta do ícone: acende conforme chega perto da manobra
  function podRing(m) { return m <= 10 ? 0x50 : m <= 20 ? 0x40 : m <= 45 ? 0x30 : m <= 70 ? 0x20 : m <= 95 ? 0x10 : 0; }
  /* Tela de navegação (10 11). o: { icon, dist (m), next (ícone pequeno, 0xFF = nada),
   * ring (0..0x50, padrão pela distância), bottom (m, ou null = vazio), eta ([hora, minuto]), night } */
  function podNav(o) {
    var p = [0x10, 0x11, o.icon & 0xFF], d = podDist(o.dist || 0);
    p[3] = d[0]; p[4] = d[1]; p[5] = d[2];
    p[6] = (o.ring != null ? o.ring : podRing(o.dist || 0)) + (o.night ? 1 : 0);
    p[7] = o.next == null ? 0xFF : o.next & 0xFF;
    p[8] = 0xFF; p[9] = 0xFF; p[10] = 0x41;
    if (o.eta) { p[11] = o.eta[0] & 0xFF; p[12] = o.eta[1] & 0xFF; p[13] = 0; } // hora de chegada (24 h)
    else if (o.bottom == null) { p[11] = p[12] = p[13] = 0xFF; } else { var b = podDist(o.bottom); p[11] = b[0]; p[12] = b[1]; p[13] = b[2]; }
    return withCrc(p);
  }
  // Bússola: setores de 45° (N, NE, L, SE, S, SO, O, NO)
  var POD_DIRS = [0x10, 0x50, 0x20, 0x70, 0x40, 0x80, 0x30, 0x60];
  function podCompass(sector, night) {
    var p = [0x10, 0x11, 0x41, 0, 0, 0, night ? 1 : 0, 0xFF, 0, 0, 0, 0xFF, 0xFF, 0xFF, POD_DIRS[sector & 7]];
    return withCrc(p);
  }
  // Setor da bússola com folga de 8° para a seta não ficar trocando na divisa
  function podSector(h, prev) {
    if (h == null) return prev == null ? 0 : prev;
    if (prev != null && angDiff(h, prev * 45) <= 22.5 + 8) return prev;
    return Math.floor(((h + 22.5) % 360) / 45) & 7;
  }
  var Tripper = { crc16: crc16, withCrc: withCrc, dist: podDist, ring: podRing, nav: podNav, compass: podCompass, sector: podSector,
    STRAIGHT: 0x09, DEPART: 0x3C, REROUTE: 0x1C };


  /* ---------- Navegação curva a curva ----------
   * A rota vem do Apple Maps (plugin Route): passos com texto, distância e pontos.
   * Aqui ela vira um caminho único com manobras; o ícone do Tripper sai do texto e do ângulo da curva. */
  var ORD = { primeira: 1, segunda: 2, terceira: 3, quarta: 4, quinta: 5, sexta: 6, 'sétima': 7, oitava: 8, nona: 9,
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9 };
  function navIcon(text, ang) {
    var t = (text || '').toLowerCase(), L = /esquerda|\bleft\b/.test(t), Rg = /direita|\bright\b/.test(t), m;
    var a = Math.abs(ang || 0), left = L !== Rg ? L : (ang || 0) < 0;
    if (/rotatória|rotunda|roundabout|rotary/.test(t)) {
      m = t.match(/(\d+)\s*[ªaº.]?\s*saída/) || t.match(/saída\s*(\d+)/) || t.match(/(\d+)(?:st|nd|rd|th)\s+exit/);
      var n = m ? +m[1] : 0;
      if (!n) for (var w in ORD) if (t.indexOf(w) >= 0) { n = ORD[w]; break; }
      return n >= 1 && n <= 9 ? 0x32 + n - 1 : 0x31;
    }
    if (/retorno|meia[- ]volta|u-turn/.test(t)) return 0x3D;
    if (/destino|chegou|chegada|arrive|destination/.test(t)) return L && !Rg ? 0x01 : Rg && !L ? 0x02 : 0x00;
    if (/balsa|ferry/.test(t)) return 0x3E;
    if (a < 70) {
      if (/saída|rampa|\bexit\b|\bramp\b/.test(t)) return left ? 0x2E : 0x2D;
      if (/mantenha|permaneça|\bkeep\b/.test(t)) return left ? 0x28 : 0x27;
      if (/bifurcação|\bfork\b/.test(t)) return left ? 0x06 : 0x05;
    }
    var slight = /levemente|ligeiramente|suave|slight/.test(t), sharp = /acentuada|fechada|sharp/.test(t), turn = /vire|dobre|\bturn\b/.test(t);
    if (!slight && !sharp && !turn) {
      if (a < 20) return L !== Rg ? (left ? 0x18 : 0x19) : 0x09;
      if (a >= 170) return 0x3D;
      slight = a < 45; sharp = a > 120;
    }
    return slight ? (left ? 0x18 : 0x19) : sharp ? (left ? 0x16 : 0x17) : (left ? 0x14 : 0x15);
  }
  // Ícone pequeno (próxima manobra): alguns têm código próprio; chegada fica em branco
  function navSmall(icon) {
    if (icon <= 0x02) return 0xFF;
    return icon === 0x28 || icon === 0x2E ? 0x2B : icon === 0x27 || icon === 0x2D ? 0x2C : icon;
  }
  function navPoint(nav, along) {
    var c = nav.cum, n = c.length, lo = 0, hi = n - 1;
    if (along <= 0) return nav.pts[0];
    if (along >= c[n - 1]) return nav.pts[n - 1];
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (c[mid] <= along) lo = mid; else hi = mid; }
    var f = (along - c[lo]) / ((c[hi] - c[lo]) || 1), a = nav.pts[lo], b = nav.pts[hi];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  }
  function navBearing(nav, a, b) { var p = navPoint(nav, a), q = navPoint(nav, b); return bearing(p[0], p[1], q[0], q[1]); }
  /* route: { distance, time, steps: [{ text, dist, pts: [lat, lng, lat, lng, ...] }] }
   * A instrução de cada passo vale no começo do trecho dele (o 1º passo é só a saída). */
  function navBuild(route) {
    var pts = [], cum = [], marks = [], i, j;
    (route.steps || []).forEach(function (st, si) {
      var start = pts.length ? pts.length - 1 : 0, f = st.pts || [];
      for (j = 0; j + 1 < f.length; j += 2) {
        var la = f[j], lo = f[j + 1], last = pts[pts.length - 1];
        if (last && dist(last[0], last[1], la, lo) < 0.5) continue;
        pts.push([la, lo]);
      }
      marks.push({ idx: start, text: (st.text || '').trim(), first: si === 0 });
    });
    if (pts.length < 2) return null;
    cum[0] = 0;
    for (i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    var nav = { pts: pts, cum: cum, total: cum[cum.length - 1], time: route.time || 0, man: [], start: '' };
    marks.forEach(function (m) {
      if (m.first) { nav.start = m.text; return; }
      if (!m.text) return;
      var at = cum[Math.min(m.idx, cum.length - 1)];
      var ang = at > 5 && at < nav.total - 5 ? ((navBearing(nav, at + 3, at + 30) - navBearing(nav, at - 30, at - 3) + 540) % 360) - 180 : 0;
      nav.man.push({ at: at, text: m.text, icon: navIcon(m.text, ang), ang: Math.round(ang) });
    });
    var lastM = nav.man[nav.man.length - 1];
    if (lastM && lastM.icon <= 0x02) { lastM.at = nav.total; lastM.last = true; } // chegada: vale no fim do caminho
    else nav.man.push({ at: nav.total, text: 'Você chegou ao destino', icon: 0x00, ang: 0, last: true });
    nav.man.sort(function (a, b) { return a.at - b.at; });
    return nav;
  }
  /* Onde estou na rota. st guarda o último trecho para não pular para outro pedaço da rota que passe perto. */
  function navProgress(nav, pos, st) {
    var pts = nav.pts, n = pts.length, best = null, kx = Math.cos(pos.lat * D2R) * D2R * R, ky = D2R * R;
    function scan(a, b) {
      for (var i = a; i <= b; i++) {
        var ax = (pts[i][1] - pos.lng) * kx, ay = (pts[i][0] - pos.lat) * ky, bx = (pts[i + 1][1] - pos.lng) * kx, by = (pts[i + 1][0] - pos.lat) * ky;
        var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
        var px = ax + dx * t, py = ay + dy * t, d = Math.sqrt(px * px + py * py);
        if (!best || d < best.d) best = { d: d, i: i, t: t };
      }
    }
    if (st.seg != null) scan(Math.max(0, st.seg - 5), Math.min(n - 2, st.seg + 60));
    if (!best || best.d > 60) scan(0, n - 2);
    st.seg = best.i;
    var along = nav.cum[best.i] + best.t * (nav.cum[best.i + 1] - nav.cum[best.i]), k = 0;
    while (k < nav.man.length - 1 && nav.man[k].at <= along - 12) k++;
    return { along: along, off: best.d, k: k, distTo: Math.max(0, nav.man[k].at - along), remain: Math.max(0, nav.total - along) };
  }

  var api = { navIcon: navIcon, navSmall: navSmall, navPoint: navPoint, navBearing: navBearing, navBuild: navBuild, navProgress: navProgress, roundM: roundM, Tripper: Tripper, key: key, dist: dist, bearing: bearing, angDiff: angDiff, offset: offset, parseRadars: parseRadars, parseSegments: parseSegments, indexSegments: indexSegments, matchSegment: matchSegment, buildIndex: buildIndex, near: near, radarsAhead: radarsAhead, alertsFor: alertsFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
