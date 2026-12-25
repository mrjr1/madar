/* Conteúdo BOALI · Boali & co — Seta a Seta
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
    var eLat = new Float64Array(lines.length), eLng = new Float64Array(lines.length), len = new Uint16Array(lines.length);
    for (var i = 0; i < lines.length; i++) {
      var f = lines[i].split(',');
      if (f.length < 6 || f[ix.active] === '0') continue; // inativo não avisa
      var k = KIND[f[ix.kind]]; if (k === undefined) continue;
      lat[n] = +f[ix.lat]; lng[n] = +f[ix.lng]; kind[n] = k;
      lim[n] = +f[ix.limit_kmh] || 0;
      var d = f[ix.direction_deg]; dir[n] = d === '' || d === undefined ? -1 : +d;
      // radar de trecho: guarda o fim e o comprimento (m). Sem fim, ou curto demais, vale como radar comum.
      var ea = +f[ix.end_lat], eo = +f[ix.end_lng];
      if (k === 1 && ea && eo) { eLat[n] = ea; eLng[n] = eo; len[n] = Math.min(65535, Math.round(dist(lat[n], lng[n], ea, eo))); }
      else { eLat[n] = 0; eLng[n] = 0; len[n] = 0; }
      n++;
    }
    return sortByCell(lat.slice(0, n), lng.slice(0, n), { kind: kind.slice(0, n), lim: lim.slice(0, n), dir: dir.slice(0, n),
      eLat: eLat.slice(0, n), eLng: eLng.slice(0, n), len: len.slice(0, n) });
  }

  // Índice: chave de célula -> [início, fim)
  function buildIndex(set) {
    var m = new Map(), k = set.keys, n = k.length, s = 0;
    for (var i = 1; i <= n; i++) if (i === n || k[i] !== k[s]) { m.set(k[s], [s, i]); s = i; }
    set.index = m; return set;
  }
  /* Conteúdo BOALI · Boali & co — radares da própria pessoa.
   * Junta à base os pontos marcados no app (mine: [{ lat, lng, dir (-1 = qualquer sentido), lim, movel }]) e tira os radares
   * silenciados (mute: [{ lat, lng }], o radar da base a até MUTE_M m do ponto). Devolve um conjunto novo, já ordenado,
   * com a coluna mine: 0 = da base, 1 = fixo marcado, 2 = móvel marcado. A base não é alterada. */
  var MUTE_M = 20;
  function mergeRadars(base, mine, mute) {
    mine = mine || []; mute = mute || [];
    var n0 = base.lat.length, keep = [], i, j;
    for (i = 0; i < n0; i++) {
      var off = false;
      for (j = 0; j < mute.length && !off; j++) off = dist(base.lat[i], base.lng[i], mute[j].lat, mute[j].lng) <= MUTE_M;
      if (!off) keep.push(i);
    }
    var n = keep.length + mine.length, lat = new Float64Array(n), lng = new Float64Array(n), kind = new Uint8Array(n), lim = new Uint8Array(n),
      dir = new Int16Array(n), eLat = new Float64Array(n), eLng = new Float64Array(n), len = new Uint16Array(n), own = new Uint8Array(n);
    for (j = 0; j < keep.length; j++) {
      i = keep[j]; lat[j] = base.lat[i]; lng[j] = base.lng[i]; kind[j] = base.kind[i]; lim[j] = base.lim[i]; dir[j] = base.dir[i];
      eLat[j] = base.eLat[i]; eLng[j] = base.eLng[i]; len[j] = base.len[i];
    }
    mine.forEach(function (m, q) {
      var k = keep.length + q; lat[k] = +m.lat; lng[k] = +m.lng; kind[k] = 0; lim[k] = Math.max(0, Math.min(255, +m.lim || 0));
      dir[k] = m.dir == null || m.dir < 0 ? -1 : Math.round(m.dir) % 360; own[k] = m.movel ? 2 : 1;
    });
    return sortByCell(lat, lng, { kind: kind, lim: lim, dir: dir, eLat: eLat, eLng: eLng, len: len, mine: own });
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
        if (s < bs) { bs = s; best = { lim: lim, flag: f & 3, line: line, d: d, v: v }; }
      }
    }
    return best;
  }

  /* Radar sem limite na base: herda o limite do trecho de via onde ele está (no sentido fiscalizado, se houver).
   * Rd.limVia[i] = 1 marca o limite herdado. Devolve quantos foram preenchidos. */
  function fillRadarLimits(Rd, S) {
    var n = Rd.lat.length, via = new Uint8Array(n), c = 0;
    for (var i = 0; i < n; i++) {
      if (Rd.lim[i]) continue;
      var m = matchSegment(S, { lat: Rd.lat[i], lng: Rd.lng[i], heading: Rd.dir[i] >= 0 ? Rd.dir[i] : null, moving: true, acc: 8, speed: 0 }, null);
      if (m && m.lim && m.flag !== 2 && m.d <= 25) { Rd.lim[i] = m.lim; via[i] = 1; c++; }
    }
    Rd.limVia = via; return c;
  }

  /* Vias à frente (para dizer se um radar está mesmo no caminho, e não numa via paralela).
   * Parte do trecho onde a moto está e segue no sentido do rumo por até `ahead` metros, continuando pelas vias ligadas
   * (vértice em comum) que não peçam virar mais de TURN_MAX graus nem entrar na contramão.
   * Devolve os segmentos percorridos como pares de vértices [a, b, a, b, ...], ou null se a posição não encaixa em via nenhuma. */
  var TURN_MAX = 50; // ponytail: não segue conversões; radar depois de uma esquina só avisa depois de virar (com rota, vale a rota)
  var ROUTE_M = 40, ROAD_M = 30; // distância máxima do radar à rota e à via seguida
  function roadAhead(S, pos, ahead, straight) {
    if (pos.heading == null) return null;
    var m = matchSegment(S, { lat: pos.lat, lng: pos.lng, heading: pos.heading, moving: true, acc: pos.acc, speed: pos.speed }, null);
    if (!m) return null;
    var nv = S.vLat.length, out = [], seen = {}, todo = [];
    function sb(a, b) { return bearing(S.vLat[a] / 1e5, S.vLng[a] / 1e5, S.vLat[b] / 1e5, S.vLng[b] / 1e5); }
    function sl(a, b) { return dist(S.vLat[a] / 1e5, S.vLng[a] / 1e5, S.vLat[b] / 1e5, S.vLng[b] / 1e5); }
    function same(a, b) { return Math.abs(S.vLat[a] - S.vLat[b]) <= 1 && Math.abs(S.vLng[a] - S.vLng[b]) <= 1; }
    var u = m.v, fwd = angDiff(sb(u, u + 1), pos.heading) <= 90, a0 = fwd ? u : u + 1;
    todo.push([a0, fwd ? u + 1 : u, ahead + dist(pos.lat, pos.lng, S.vLat[a0] / 1e5, S.vLng[a0] / 1e5)]);
    while (todo.length && out.length < 6000) {
      var e = todo.pop(), a = e[0], b = e[1], k = a < b ? a * 2 : b * 2 + 1;
      if (seen[k] >= e[2]) continue;
      if (!seen[k]) out.push(a, b);
      seen[k] = e[2];
      var left = e[2] - sl(a, b); if (left <= 0) continue;
      var hb = sb(a, b), ci = S.cell.get(key(S.vLat[b] / 1e5, S.vLng[b] / 1e5)); if (ci === undefined) continue;
      var one = null, oneA = 1e9; // straight: só a continuação mais reta (saídas e alças ficam de fora)
      for (var q = S.cs[ci]; q < S.cs[ci + 1]; q++) for (var x = S.segs[q], xe = x + 1; x <= xe; x++) {
        if (!same(x, b)) continue;
        for (var y = x + 1; y >= x - 1; y -= 2) {
          if (y < 0 || y >= nv || S.vLine[y] !== S.vLine[x]) continue;
          if (y < x && (S.flag[S.vLine[x]] & 4)) continue; // contramão
          var tn = same(y, x) ? 999 : angDiff(sb(x, y), hb);
          if (tn > TURN_MAX) continue;
          if (!straight) todo.push([x, y, left]);
          else if (tn < oneA) { oneA = tn; one = [x, y, left]; }
        }
      }
      if (one) todo.push(one);
    }
    return out;
  }
  // Distância (m) de um ponto aos segmentos devolvidos por roadAhead
  function roadDist(S, road, lat, lng) {
    var best = 1e9, p = [0, 0, 0, 0];
    for (var i = 0; i < road.length; i += 2) {
      p[0] = S.vLat[road[i]] / 1e5; p[1] = S.vLng[road[i]] / 1e5; p[2] = S.vLat[road[i + 1]] / 1e5; p[3] = S.vLng[road[i + 1]] / 1e5;
      var d = distToLine(p, lat, lng); if (d < best) best = d;
    }
    return best;
  }

  /* Ponto da via em que o radar está (o radar fica na beira; a via, até OWN_D m dele), ou null se não há via tão perto.
   * Serve para separar pistas paralelas no mesmo sentido (expressa e local das marginais ficam a uns 25 m uma da outra):
   * o radar só é do caminho se a via DELE estiver a até OWN_M m do caminho. Guardado em Rd.own. */
  var OWN_D = 10, OWN_M = 12;
  function radarRoad(Rd, S, i) {
    var c = Rd.own || (Rd.own = {}), o = c[i];
    if (o !== undefined) return o;
    var la = Rd.lat[i], lo = Rd.lng[i], m = matchSegment(S, { lat: la, lng: lo, heading: Rd.dir[i] >= 0 ? Rd.dir[i] : null, moving: true, acc: 8, speed: 0 }, null);
    if (!m || m.d > OWN_D) return c[i] = null;
    var a1 = S.vLat[m.v] / 1e5, o1 = S.vLng[m.v] / 1e5, a2 = S.vLat[m.v + 1] / 1e5, o2 = S.vLng[m.v + 1] / 1e5, k = Math.cos(la * D2R);
    var dx = (o2 - o1) * k, dy = a2 - a1, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((lo - o1) * k * dx + (la - a1) * dy) / L2)) : 0;
    return c[i] = [a1 + t * (a2 - a1), o1 + t * (o2 - o1)];
  }

  // pedaço da rota (lista plana lat, lng) entre duas distâncias percorridas; cum = distância acumulada em cada ponto
  function routeWin(flat, cum, a0, a1) {
    var i = 0, n = cum.length, j;
    while (i < n - 2 && cum[i + 1] < a0) i++;
    for (j = i + 1; j < n - 1 && cum[j] < a1; j++);
    return flat.slice(i * 2, j * 2 + 2);
  }
  /* Radares à frente: até `ahead` metros, dentro de um cone do rumo, no sentido fiscalizado e no caminho da moto.
   * way (opcional) diz qual é o caminho: { route: [lat, lng, ...], cum, along, S } = radares da rota ou da via em que a moto está de fato,
   * seguindo em frente (a rota pode estar desenhada na pista ao lado); { S: trechos } = sem rota (ou fora dela), radares das vias à frente (roadAhead).
   * Radar com via conhecida (radarRoad): a via dele tem que estar a até OWN_M do caminho; sem via conhecida, o radar a até ROUTE_M da rota ou ROAD_M da via.
   * Sem way, ou sem rota e com a posição fora de qualquer via, vale só o cone. */
  function radarsAhead(Rd, pos, ahead, way) {
    var out = [], road;
    if (pos.heading == null) return out;
    near(Rd, pos.lat, pos.lng, ahead, function (i, d) {
      var b = bearing(pos.lat, pos.lng, Rd.lat[i], Rd.lng[i]);
      var cone = d < 60 ? 70 : d < 200 ? 40 : 25; // mais tolerante quando já está perto
      if (angDiff(b, pos.heading) > cone) return;
      var rd = Rd.dir[i];
      if (rd >= 0 && angDiff(rd, pos.heading) > 60) return; // outro sentido (vale também com GPS ruim ou devagar: o rumo é o mesmo do cone)
      if (way) {
        var q = way.S ? radarRoad(Rd, way.S, i) : null, qa = q ? q[0] : Rd.lat[i], qo = q ? q[1] : Rd.lng[i];
        // com o avanço na rota (cum, along), só conta o trecho em que a moto vai passar pelo radar: de onde ela está até pouco além dele.
        // Assim o radar da pista de volta só avisa na volta. Na dúvida (as duas pernas coladas no radar), avisa nas duas.
        var rt = way.route ? (way.cum && way.along != null ? routeWin(way.route, way.cum, way.along - 50, way.along + d * 2 + 150) : way.route) : null;
        var ok = rt ? distToLine(rt, qa, qo) <= (q ? OWN_M : ROUTE_M) : false;
        if (!ok && way.S) {
          if (road === undefined) road = roadAhead(way.S, pos, ahead, !!way.route);
          ok = road ? roadDist(way.S, road, qa, qo) <= (q ? OWN_M : ROAD_M) : !way.route;
          // com rota, a via em frente só vale perto da rota (pista ao lado); se a rota vira antes do radar, ele não é do caminho
          if (ok && rt && distToLine(rt, qa, qo) > ROUTE_M) ok = false;
        }
        if (!ok) return;
      }
      out.push({ i: i, d: d, kind: Rd.kind[i], lim: Rd.lim[i], len: Rd.len ? Rd.len[i] : 0, via: Rd.limVia ? Rd.limVia[i] : 0, mine: Rd.mine ? Rd.mine[i] : 0 });
    });
    out.sort(function (a, b) { return a.d - b.d; });
    return out;
  }

  /* Máquina de avisos: dois avisos por radar (longe e perto).
   * O de perto só fala se estiver acima do limite. state: Map id -> {st, miss}
   * Radar sem limite na base herda o limite da via onde a moto está (opts.roadLim), só para o aviso de perto.
   * Semáforo: um aviso só (o de perto só fala se estiver acima do limite).
   * Trecho de velocidade média (SECTION com SECTION_MIN m ou mais): avisa a chegada; o resto é com sectionTrack. */
  var SECTION_MIN = 300;
  function radarName(r) { return r.mine === 2 ? 'possível radar móvel' : r.kind === 1 ? (r.len >= SECTION_MIN ? 'trecho de velocidade média' : 'radar') : r.kind === 2 ? 'radar de semáforo' : 'radar'; }
  function alertsFor(list, pos, state, opts) {
    var says = [], kmh = pos.speed * 3.6, seen = new Set();
    var far = Math.max(opts.farMin, pos.speed * opts.farSec), close = Math.max(120, pos.speed * 8);
    list.forEach(function (r) {
      if (r.kind === 2 && !opts.redLight) return;
      seen.add(r.i);
      var o = state.get(r.i); if (!o) state.set(r.i, o = { st: 0, miss: 0 }); o.miss = 0;
      var st = o.st, name = radarName(r), avg = r.kind === 1 && r.len >= SECTION_MIN;
      if (st < 1 && r.d <= far) {
        o.st = st = 1;
        says.push({ id: r.i, text: cap(name) + ' em ' + roundM(r.d) + (r.lim ? (r.via ? '. Limite da via ' : '. Limite ') + r.lim : '') + '.', level: 1, r: r });
      }
      if (st < 2 && r.d <= close) {
        o.st = 2;
        var lim = r.lim || opts.roadLim || 0, over = lim && kmh > lim + opts.tol;
        if (over) says.push({ id: r.i, text: 'Reduza. ' + lim + ' quilômetros por hora.', level: 2, r: r });
        else if (!lim && r.kind !== 2 && !avg) says.push({ id: r.i, text: cap(name) + ' próximo.', level: 2, r: r });
      }
    });
    // esquece radares que ficaram para trás, para avisar de novo numa outra passagem
    var gone = [];
    state.forEach(function (o, id) { if (!seen.has(id) && ++o.miss > 20) gone.push(id); });
    gone.forEach(function (id) { state.delete(id); });
    return says;
  }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  /* ---------- Trecho de velocidade média ----------
   * Começa ao passar pelo início (até 45 m, indo no rumo do fim), soma a distância andada e o tempo,
   * e termina ao chegar ao fim ou ao sair do caminho. st: { cur } guardado pela página.
   * Devolve { says, info }: info = { avg, lim, left } enquanto está dentro do trecho. */
  function sectionTrack(Rd, pos, st, opts, now) {
    var says = [], c = st.cur;
    if (!c) {
      if (pos.heading == null || !pos.moving || !Rd.len) return { says: says, info: null };
      var hit = -1;
      near(Rd, pos.lat, pos.lng, 45, function (i) {
        if (Rd.kind[i] !== 1 || Rd.len[i] < SECTION_MIN || st.done === i) return;
        if (angDiff(bearing(Rd.lat[i], Rd.lng[i], Rd.eLat[i], Rd.eLng[i]), pos.heading) > 60) return;
        hit = i;
      });
      if (hit < 0) return { says: says, info: null };
      c = st.cur = { i: hit, t0: now, run: 0, lat: pos.lat, lng: pos.lng, lim: Rd.lim[hit] || opts.roadLim || 0, len: Rd.len[hit], warn: 0 };
      says.push({ text: 'Início de trecho de velocidade média.' + (c.lim ? ' Limite ' + c.lim + '.' : ''), level: 1 });
      return { says: says, info: { avg: 0, lim: c.lim, left: c.len } };
    }
    c.run += dist(c.lat, c.lng, pos.lat, pos.lng); c.lat = pos.lat; c.lng = pos.lng;
    var secs = (now - c.t0) / 1000, avg = secs > 2 ? c.run / secs * 3.6 : pos.speed * 3.6;
    var toEnd = dist(pos.lat, pos.lng, Rd.eLat[c.i], Rd.eLng[c.i]);
    if (toEnd <= 45 || c.run >= c.len + 150) { // fim (ou passou do tamanho do trecho sem achar o fim)
      st.cur = null; st.done = c.i;
      says.push({ text: 'Fim do trecho. Média ' + Math.round(avg) + '.', level: 1 });
      return { says: says, info: null };
    }
    if (toEnd > c.len * 1.5 + 300 || secs > 3600) { st.cur = null; return { says: says, info: null }; } // saiu do caminho
    if (c.lim && secs > 8 && avg > c.lim + opts.tol && now - c.warn > 30000) {
      c.warn = now; says.push({ text: 'Média acima do limite. Reduza.', level: 2 });
    }
    return { says: says, info: { avg: avg, lim: c.lim, left: Math.max(0, c.len - c.run) } };
  }

  /* ---------- Radar portátil (radar_portatil.csv do Pardal) ----------
   * Trechos de rodovia federal onde a PRF pode usar radar portátil; speed_fines_12m = multas de velocidade em 12 meses.
   * Só entram os trechos com multa registrada. Colunas: road,km_from,km_to,valid_from,wkt,speed_fines_12m */
  function parsePortable(text) {
    var h = splitHeader(text), zones = [], re = /^([^,]*),([^,]*),([^,]*),([^,]*),"LINESTRING\(([^)]*)\)",(\d*)/;
    h.body.split('\n').forEach(function (line) {
      var m = re.exec(line); if (!m || !(+m[6] > 0)) return;
      var p = m[5].split(','), pts = new Float64Array(p.length * 2), a = 90, b = 180, c = -90, d = -180, n = 0;
      for (var i = 0; i < p.length; i++) {
        var xy = p[i].trim().split(' '), lo = +xy[0], la = +xy[1]; if (!la || !lo) continue; // WKT: lng lat
        pts[n++] = la; pts[n++] = lo;
        if (la < a) a = la; if (la > c) c = la; if (lo < b) b = lo; if (lo > d) d = lo;
      }
      if (n >= 4) zones.push({ road: m[1], fines: +m[6], pts: pts.subarray(0, n), box: [a - 0.002, b - 0.002, c + 0.002, d + 0.002] });
    });
    return zones;
  }
  // Distância (m) de um ponto a uma linha [lat, lng, lat, lng, ...]
  function distToLine(pts, lat, lng) {
    var kx = Math.cos(lat * D2R) * D2R * R, ky = D2R * R, best = 1e9;
    for (var i = 0; i + 3 < pts.length; i += 2) {
      var ax = (pts[i + 1] - lng) * kx, ay = (pts[i] - lat) * ky, bx = (pts[i + 3] - lng) * kx, by = (pts[i + 2] - lat) * ky;
      var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
      var cx = ax + t * dx, cy = ay + t * dy, d = Math.sqrt(cx * cx + cy * cy);
      if (d < best) best = d;
    }
    return best;
  }
  function portableAt(zones, lat, lng) {
    for (var i = 0; i < zones.length; i++) {
      var b = zones[i].box;
      if (lat < b[0] || lat > b[2] || lng < b[1] || lng > b[3]) continue;
      if (distToLine(zones[i].pts, lat, lng) <= 70) return zones[i];
    }
    return null;
  }
  /* Aviso leve ao entrar num trecho de radar portátil; não repete antes de 20 minutos. st: { on, last } */
  function portableAlert(zones, pos, st, now) {
    var z = pos.moving ? portableAt(zones, pos.lat, pos.lng) : null, was = st.on;
    if (pos.moving) st.on = !!z;
    st.zone = z || (pos.moving ? null : st.zone);
    if (!z || was || now - (st.last || 0) < 20 * 60000) return null;
    st.last = now;
    return { text: 'Trecho com possível radar móvel.', level: 1, zone: z };
  }

  /* ---------- Câmeras de outras infrações (cameras_fiscalizacao.csv do Pardal) ----------
   * Só as que valem para moto: faixa de ônibus, parada sobre a faixa, restrição a motos e conversão proibida.
   * Colunas: lat,lng,kind,source,active */
  var CAM = { BUS_LANE: 0, STOP_ON_CROSSWALK: 1, MOTORCYCLE_RESTRICTION: 2, NO_TURN: 3 };
  var CAM_NAME = ['Câmera de faixa de ônibus', 'Câmera de parada sobre a faixa', 'Câmera de restrição a motos', 'Câmera de conversão proibida'];
  function parseCams(text) {
    var h = splitHeader(text), ix = h.ix, lines = h.body.split('\n'), n = 0;
    var lat = new Float64Array(lines.length), lng = new Float64Array(lines.length), kind = new Uint8Array(lines.length);
    for (var i = 0; i < lines.length; i++) {
      var f = lines[i].trim().split(','); if (f.length < 5 || f[ix.active] === '0') continue;
      var k = CAM[f[ix.kind]]; if (k === undefined) continue;
      lat[n] = +f[ix.lat]; lng[n] = +f[ix.lng]; kind[n] = k; n++;
    }
    return buildIndex(sortByCell(lat.slice(0, n), lng.slice(0, n), { kind: kind.slice(0, n) }));
  }
  /* Um aviso por câmera, a até 200 m, dentro de um cone de 30° do rumo. state: Map id -> { miss } */
  function camAlerts(C, pos, state) {
    var says = [], seen = new Set();
    if (pos.heading == null || !pos.moving) return says;
    near(C, pos.lat, pos.lng, 200, function (i, d) {
      if (d > 25 && angDiff(bearing(pos.lat, pos.lng, C.lat[i], C.lng[i]), pos.heading) > 30) return;
      seen.add(i);
      var o = state.get(i);
      if (!o) { state.set(i, o = { miss: 0 }); says.push({ id: i, text: CAM_NAME[C.kind[i]] + ' à frente.', level: 1, kind: C.kind[i], d: d }); }
      o.miss = 0;
    });
    var gone = [];
    state.forEach(function (o, id) { if (!seen.has(id) && ++o.miss > 60) gone.push(id); });
    gone.forEach(function (id) { state.delete(id); });
    // câmeras muito juntas (mesmo cruzamento): fala só a mais perto de cada tipo
    says.sort(function (a, b) { return a.d - b.d; });
    return says.filter(function (s, j) { for (var q = 0; q < j; q++) if (says[q].kind === s.kind) return false; return true; });
  }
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
  // (o Pod usa esse nível para preencher/realçar a manobra). from = a quantos metros começa: 95 é o do app oficial; 0 desliga.
  function podRing(m, from) {
    if (from === 0) return 0;
    var k = (from || 95) / 95;
    return m <= 10 * k ? 0x50 : m <= 20 * k ? 0x40 : m <= 45 * k ? 0x30 : m <= 70 * k ? 0x20 : m <= 95 * k ? 0x10 : 0;
  }
  /* Tela de navegação (10 11). o: { icon, dist (m), next (ícone pequeno, 0xFF = nada),
   * ring (10/20/30 = faixas vermelhas na haste, 40 = ícone piscando, 50 = ícone amarelo; padrão pela distância), cornerRed (ícone do canto em vermelho), bottom (m, ou null = vazio), eta ([hora, minuto]), night } */
  function podNav(o) {
    var p = [0x10, 0x11, o.icon & 0xFF], d = podDist(o.dist || 0);
    p[3] = d[0]; p[4] = d[1]; p[5] = d[2];
    p[6] = (o.ring != null ? o.ring : podRing(o.dist || 0)) + (o.night ? 1 : 0);
    p[7] = o.next == null ? 0xFF : o.next & 0xFF;
    p[8] = 0xFF; p[9] = 0xFF; // campo livre: o Pod não mostra (visto em vídeo)
    p[10] = o.cornerRed ? 0x42 : 0x41; // cor do ícone do canto: 41 escuro, 42 vermelho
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
  /* ---------- Teste de campos do Pod (Conteúdo BOALI · Boali & co) ----------
   * Sequência de pacotes para filmar a tela do Pod e descobrir onde cada campo aparece.
   * kind 'campos': um campo de cada vez; a distância grande mostra o número do passo sempre que ela não é o campo em teste.
   * kind 'icones': varredura dos códigos de ícone ainda não vistos (grande e canto juntos); a distância grande mostra o código em decimal.
   * Cada passo: { n, g (grupo), t (o que foi enviado), look (o que observar), num (o que a distância grande mostra, ou null), p (20 bytes) }. */
  function podTestSteps(kind) {
    var out = [];
    function hx(v) { return (v < 16 ? '0' : '') + v.toString(16).toUpperCase(); }
    function add(g, t, look, set, raw) {
      var n = out.length + 1, p = raw ? raw.slice() : [0x10, 0x11, 0x09, n >> 8, n & 0xFF, 1, 0, 0xFF, 0xFF, 0xFF, 0x41, 0xFF, 0xFF, 0xFF, 0, 0, 0, 0], num = raw ? null : n + ' m';
      for (var k in set || {}) { if (k === 'num') continue; p[+k] = set[k]; if (!raw && +k >= 2 && +k <= 5) num = null; }
      if (set && set.num) num = set.num;
      out.push({ n: n, g: g, t: t, look: look, num: num, p: withCrc(p) });
    }
    function free(v) { return { 8: v >> 8, 9: v & 0xFF }; }
    function mix() { var o = {}; for (var i = 0; i < arguments.length; i++) for (var k in arguments[i]) o[k] = arguments[i][k]; return o; }
    if (kind === 'icones') {
      var G = 'Varredura de ícones';
      for (var c = 0x0B; c <= 0xFE; c++) {
        if ((c >= 0x14 && c <= 0x22) || (c >= 0x2B && c <= 0x31) || (c >= 0x3C && c <= 0x3F) || c === 0x41 || c === 0x42 || c === 0x44) continue; // já conhecidos
        add(G, 'Ícone ' + hx(c) + ' no meio e no canto', 'Que desenho aparece no meio e no canto (ou nada)', { 2: c, 3: 0, 4: c, 7: c, num: c + ' m' });
      }
      return out;
    }
    var A = 'Referência', B = 'Campo livre (bytes 8 e 9)', C = 'Byte 10 (sempre 41 até hoje)', D = 'Bytes 14 a 17 (sempre zero até hoje)',
      E = 'Unidade da distância grande (byte 5)', F = 'Valores da distância grande', H = 'Preenchimento da seta (byte 6)',
      I = 'Linha de baixo (bytes 11 a 13)', J = 'Ícone do canto (byte 7)', K = 'Telas especiais';
    var where = 'Se aparece algum número novo, onde, e com que unidade';
    add(A, 'Tela base: seta reta, distância = nº do passo, canto, campo livre e linha de baixo vazios', 'Tela de comparação para os outros passos');
    add(B, 'Livre = 123, canto com o ícone 3C', where, mix(free(123), { 7: 0x3C }));
    add(B, 'Livre = 123, canto vazio', where + ' (sem ícone no canto)', free(123));
    add(B, 'Livre = 456, canto 15 (virar à direita), linha de baixo 789 m', 'Onde ficam 456 e 789', mix(free(456), { 7: 0x15, 11: 789 >> 8, 12: 789 & 0xFF, 13: 1 }));
    add(B, 'Livre = 5, canto 3C', where, mix(free(5), { 7: 0x3C }));
    add(B, 'Livre = 999, canto 3C', where, mix(free(999), { 7: 0x3C }));
    add(B, 'Livre = 1000, canto 3C', 'Se vira km ou continua em metros', mix(free(1000), { 7: 0x3C }));
    add(B, 'Livre = 2500, canto 3C', 'Se mostra 2500, 2.5 ou outra coisa', mix(free(2500), { 7: 0x3C }));
    add(B, 'Livre = 0, canto 3C', 'Se mostra 0 ou fica vazio', mix(free(0), { 7: 0x3C }));
    add(B, 'Livre = 65534 (FF FE), canto 3C', where, mix(free(65534), { 7: 0x3C }));
    add(B, 'Byte 8 = 123, byte 9 = FF, canto 3C', 'Se os dois bytes são campos separados', { 8: 123, 9: 0xFF, 7: 0x3C });
    add(B, 'Byte 8 = FF, byte 9 = 123, canto 3C', 'Se os dois bytes são campos separados', { 8: 0xFF, 9: 123, 7: 0x3C });
    [0x00, 0x01, 0x02, 0x40, 0x42, 0xFF].forEach(function (v) {
      add(C, 'Byte 10 = ' + hx(v) + ', livre = 123, canto 3C, linha de baixo 45 m', 'O que muda em relação ao passo 2 (unidade, campo que some ou aparece)', mix(free(123), { 7: 0x3C, 10: v, 11: 0, 12: 45, 13: 1 }));
    });
    add(D, 'Byte 14 = 20 (na bússola seria Leste)', 'Se aparece bússola ou letra junto da seta', { 14: 0x20 });
    add(D, 'Byte 15 = 123', where, { 15: 123 });
    add(D, 'Byte 16 = 123', where, { 16: 123 });
    add(D, 'Byte 17 = 123', where, { 17: 123 });
    [0, 1, 2, 3, 4, 5, 6, 0xFF].forEach(function (u) {
      add(E, 'Distância grande 123 com unidade ' + hx(u), 'Como o número aparece e que unidade vem escrita (m, km, nada?)', { 3: 0, 4: 123, 5: u, num: '123 + unidade ' + hx(u) });
    });
    [[0, 1, '0 m'], [999, 1, '999 m'], [1000, 1, '1000 em metros'], [5, 2, '0,5 km'], [229, 2, '22,9 km'], [1234, 2, '123,4 km'], [9999, 2, '999,9 km']].forEach(function (x) {
      add(F, 'Distância grande ' + x[0] + ' com unidade ' + x[1] + ' (esperado ' + x[2] + ')', 'Como o número é escrito', { 3: x[0] >> 8, 4: x[0] & 0xFF, 5: x[1], num: x[2] });
    });
    [0x00, 0x10, 0x20, 0x30, 0x40, 0x50, 0x01, 0x51].forEach(function (v) {
      add(H, 'Byte 6 = ' + hx(v) + (v & 1 ? ' (noite)' : ' (dia)'), 'Como a seta, o aro ou o fundo mudam', { 6: v });
    });
    [0, 1, 2, 3, 4, 5].forEach(function (u) {
      add(I, 'Linha de baixo 00 2D ' + hx(u) + ' (valor 45, tipo ' + u + ')', 'Se vira hora 0:45, 45 m, 4,5 km ou outra coisa', { 11: 0, 12: 45, 13: u });
    });
    add(I, 'Linha de baixo = hora 13:45', 'Formato da hora (24 h?)', { 11: 13, 12: 45, 13: 0 });
    add(I, 'Linha de baixo = hora 23:59', 'Formato da hora', { 11: 23, 12: 59, 13: 0 });
    add(I, 'Linha de baixo = 9:05 com marca AM (49 05 00)', 'Se aparece AM', { 11: 0x49, 12: 5, 13: 0 });
    add(I, 'Linha de baixo = 9:05 com marca PM (89 05 00)', 'Se aparece PM', { 11: 0x89, 12: 5, 13: 0 });
    add(I, 'Linha de baixo = 30,0 km (01 2C 02)', 'Como a distância em km é escrita', { 11: 1, 12: 0x2C, 13: 2 });
    add(J, 'Canto = 15 (virar à direita)', 'Tamanho e posição do ícone do canto', { 7: 0x15 });
    add(J, 'Canto = 00 (chegada)', 'Desenho no canto', { 7: 0x00 });
    add(J, 'Canto = 44 (bateria fraca)', 'Desenho no canto', { 7: 0x44 });
    add(K, 'Radar como o app manda hoje: 250 m, canto 3C, linha de baixo 60', 'Como fica o aviso de radar atual', { 3: 0, 4: 250, 7: 0x3C, 11: 0, 12: 60, 13: 1, num: '250 m' });
    add(K, 'Rota iniciada (ícone grande 45)', 'O que o Pod desenha', {}, [0x10, 0x11, 0x45, 0, 0, 1, 0, 0xFF, 0xFF, 0xFF, 0x41, 0xFF, 0xFF, 0xFF, 0, 0, 0, 0]);
    add(K, 'Recalculando (1C e o resto zero)', 'O que o Pod desenha', {}, [0x10, 0x11, 0x1C, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    add(K, 'Tela ociosa do app oficial (3C, unidade 04, byte 6 = 40, canto 15, linha de baixo 00 04 03)', 'O que aparece em cada campo', {}, [0x10, 0x11, 0x3C, 0, 0, 4, 0x40, 0x15, 0, 0, 0x41, 0, 4, 3, 0, 0, 0, 0]);
    add(K, 'Bússola apontando Norte, dia', 'Tela da bússola', {}, podCompass(0, false).slice(0, 18));
    add(K, 'Bússola apontando Norte, noite', 'Diferença do modo noite', {}, podCompass(0, true).slice(0, 18));
    add(K, 'Bússola Norte com distância 77 m e linha de baixo 88 m', 'Se a bússola mostra números', {}, [0x10, 0x11, 0x41, 0, 77, 1, 0, 0xFF, 0, 0, 0, 0, 88, 1, 0x10, 0, 0, 0]);
    add(K, 'Tela base de novo (antes da chamada)', 'Comparação para o próximo passo');
    add(K, 'Ícone de chamada (pacote 40 05)', 'Onde o telefone aparece e se a seta continua na tela', {}, [0x40, 0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    add(K, 'Tela base de novo (depois da chamada)', 'Se o ícone de chamada some');
    return out;
  }
  var Tripper = { crc16: crc16, withCrc: withCrc, dist: podDist, ring: podRing, nav: podNav, compass: podCompass, sector: podSector, testSteps: podTestSteps,
    call: function () { return withCrc([0x40, 0x05]); }, // chamada recebida: telefone verde na tela inteira (visto em vídeo); sai ao reenviar a tela anterior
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
      // junção (entrada em rodovia/marginal): com lado dito ou desvio perceptível usa o ícone do lado; senão, o genérico
      if (/junte-se|junção|incorpore|converg|funda-se|\bmerge\b/.test(t) || (a < 45 && /\bentre (na|no|em)\b/.test(t)))
        return L !== Rg || a >= 8 ? (left ? 0x04 : 0x03) : 0x1B;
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
   * O Apple Maps não diz se a instrução de um passo vale no começo ou no fim do trecho dele.
   * Monta as duas leituras e fica com a que combina com a geometria: o lado falado ("direita") tem de
   * bater com o lado para onde o caminho vira naquele ponto. No empate vale "no fim do trecho",
   * que foi o que se viu na rua (com a outra leitura o cartão mostrava a curva seguinte). */
  function navBuild(route) {
    var pts = [], cum = [], steps = [], i, j;
    (route.steps || []).forEach(function (st) {
      var start = pts.length ? pts.length - 1 : 0, f = st.pts || [];
      for (j = 0; j + 1 < f.length; j += 2) {
        var la = f[j], lo = f[j + 1], last = pts[pts.length - 1];
        if (last && dist(last[0], last[1], la, lo) < 0.5) continue;
        pts.push([la, lo]);
      }
      steps.push({ a: start, b: Math.max(start, pts.length - 1), text: (st.text || '').trim() });
    });
    if (pts.length < 2) return null;
    cum[0] = 0;
    for (i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    var nav = { pts: pts, cum: cum, total: cum[cum.length - 1], time: route.time || 0, man: [], align: 'fim' };
    function build(atEnd) {
      var man = [], score = 0;
      steps.forEach(function (st, si) {
        if (!st.text || (!atEnd && si === 0)) return;
        var at = cum[atEnd ? st.b : st.a];
        var ang = at > 5 && at < nav.total - 5 ? ((navBearing(nav, at + 3, at + 30) - navBearing(nav, at - 30, at - 3) + 540) % 360) - 180 : 0;
        var t = st.text.toLowerCase(), L = /esquerda|\bleft\b/.test(t), Rg = /direita|\bright\b/.test(t);
        if (L !== Rg && Math.abs(ang) >= 25 && Math.abs(ang) <= 160 && !/rotatória|rotunda|roundabout|destino|destination/.test(t)) score += (ang < 0) === L ? 1 : -1;
        man.push({ at: at, text: st.text, icon: navIcon(st.text, ang), ang: Math.round(ang) });
      });
      return { man: man, score: score };
    }
    var E = build(true), S = build(false), s0 = steps[0];
    // 1º passo sem texto: se tem comprimento, é o trecho de saída (instrução no começo); se é só um ponto, é o marco de partida
    if (s0 && !s0.text) { if (cum[s0.b] - cum[s0.a] > 20) S.score += 2; else E.score += 2; }
    var pick = S.score > E.score ? S : E;
    nav.align = pick === S ? 'começo' : 'fim'; nav.man = pick.man;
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

  /* ---------- destino vindo de outro app ----------
   * Entende o que chega pelo Compartilhar, por um link ou pelo texto copiado: links do Mapas (Apple), Google Maps e Waze,
   * "lat,lng" e endereço em texto. Devolve { lat, lng, name, address } quando já há coordenadas,
   * { query, tries, near } quando é preciso buscar, { resolve, alt } para link curto (o app segue o link e chama de novo) ou null. */
  var URL_RE = /\b(?:https?|geo|maps|comgooglemaps|waze):[^\s<>"]+/gi;
  function sharedLL(a, b) { a = parseFloat(a); b = parseFloat(b); return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && (a !== 0 || b !== 0) ? { lat: a, lng: b } : null; }
  function sharedPair(s) { var m = /^\s*(?:loc:)?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:\(.*\))?\s*$/.exec(s || ''); return m ? sharedLL(m[1], m[2]) : null; }
  function sharedDec(s) { try { return decodeURIComponent(String(s).replace(/\+/g, ' ')); } catch (e) { return String(s); } }
  function sharedQs(s) { var o = {}; String(s || '').replace(/^[?#]/, '').split('&').forEach(function (kv) { if (!kv) return; var i = kv.indexOf('='); o[sharedDec(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? '' : sharedDec(kv.slice(i + 1)); }); return o; }
  function sharedClean(s) { return String(s || '').replace(/\s*[\r\n]+\s*/g, ', ').replace(/\s+/g, ' ').replace(/(,\s*)+/g, ', ').replace(/^[,\s]+|[,\s]+$/g, '').slice(0, 200); }
  function sharedQuery(q, extra) {
    q = sharedClean(q); if (q.length < 3) return null;
    var parts = q.split(', '), tries = [q], o = extra || {};
    if (parts.length >= 3 && !/^(r|rua|av|avenida|al|alameda|rod|rodovia|estr|estrada|tv|travessa|pça|praça|largo|via|viela)\b/i.test(parts[0]) && !/\d/.test(parts[0])) tries.push(parts.slice(1).join(', ')); // "Nome do lugar, rua, cidade": sem o nome, se com ele não achar
    o.query = q; o.tries = tries; return o;
  }
  function sharedUrl(url) {
    var m = /^([a-z][a-z0-9+.-]*):(?:\/\/)?([^\/?#]*)([^?#]*)(\?[^#]*)?/i.exec(url); if (!m) return null;
    var scheme = m[1].toLowerCase(), host = m[2].toLowerCase().replace(/^www\./, ''), path = m[3] || '', q = sharedQs(m[4] || ''), p, t, name, v, i;
    if (scheme === 'geo') { p = sharedPair(q.q) || sharedPair(host); t = /\((.*)\)\s*$/.exec(q.q || ''); return p ? { lat: p.lat, lng: p.lng, name: t ? t[1] : '' } : q.q ? sharedQuery(q.q) : null; }
    var google = scheme === 'comgooglemaps' || /(^|\.)google\.[a-z.]+$/.test(host), apple = scheme === 'maps' || host === 'maps.apple.com', waze = scheme === 'waze' || /(^|\.)waze\.com$/.test(host);
    if (/^https?$/.test(scheme) && (/(^|\.)goo\.gl$/.test(host) || host === 'g.co' || host === 'maps.apple' || (waze && /^\/ul\/h/.test(path)))) return { resolve: url };
    if (apple) {
      if (q.daddr) { p = sharedPair(q.daddr); return p ? { lat: p.lat, lng: p.lng, name: '' } : sharedQuery(q.daddr); }
      p = sharedPair(q.coordinate) || sharedPair(q.ll); name = q.name || (sharedPair(q.q) ? '' : q.q) || '';
      if (p) return { lat: p.lat, lng: p.lng, name: name, address: q.address || '' };
      p = sharedPair(q.q); if (p) return { lat: p.lat, lng: p.lng, name: '' };
      if (q.address) return sharedQuery(q.address, { name: name });
      if (q.q) return sharedQuery(q.q, sharedPair(q.sll) ? { near: sharedPair(q.sll) } : null);
      return null;
    }
    if (waze) {
      p = sharedPair(q.ll); if (!p && (t = /ll\.(-?\d+\.\d+),(-?\d+\.\d+)/.exec(q.to || ''))) p = sharedLL(t[1], t[2]);
      return p ? { lat: p.lat, lng: p.lng, name: sharedPair(q.q) ? '' : q.q || '' } : q.q ? sharedQuery(q.q) : null;
    }
    if (google) {
      t = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(url); p = t && sharedLL(t[1], t[2]);
      t = /\/maps\/(?:place|search)\/([^\/@?]+)/.exec(path); name = t ? sharedDec(t[1]) : '';
      if (!name && (t = /\/maps\/dir\/(.+)/.exec(path))) { v = t[1].split('/').filter(function (x) { return x && x.charAt(0) !== '@' && x.indexOf('data=') !== 0; }); name = v.length ? sharedDec(v[v.length - 1]) : ''; }
      if (p) return { lat: p.lat, lng: p.lng, name: sharedPair(name) ? '' : name };
      var keys = ['destination', 'daddr', 'q', 'query'];
      for (i = 0; i < keys.length; i++) if ((v = q[keys[i]])) { p = sharedPair(v); return p ? { lat: p.lat, lng: p.lng, name: '' } : sharedQuery(v); }
      p = sharedPair(name); if (p) return { lat: p.lat, lng: p.lng, name: '' };
      t = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(path); p = (t && sharedLL(t[1], t[2])) || sharedPair(q.ll) || sharedPair(q.center);
      if (name) return sharedQuery(name, p ? { near: p } : null);
      return p ? { lat: p.lat, lng: p.lng, name: '' } : null;
    }
    return null;
  }
  function sharedPlace(inp) {
    inp = inp || {};
    var text = String(inp.text || ''), urls = [], name = sharedClean(inp.name), address = sharedClean(inp.address), r = null, i, p;
    if (inp.url) urls.push(String(inp.url));
    (text.match(URL_RE) || []).forEach(function (u) { u = u.replace(u.indexOf('(') < 0 ? /[).,;]+$/ : /[.,;]+$/, ''); if (urls.indexOf(u) < 0) urls.push(u); });
    var plain = sharedClean(text.replace(URL_RE, ' ')), first = sharedClean(text.replace(URL_RE, ' ').split(/[\r\n]/)[0]).replace(/\s*:$/, '');
    var alt = address || plain || name; // o que buscar se o link não disser onde é
    p = sharedPair(inp.ll); if (p) return { lat: p.lat, lng: p.lng, name: name || first || 'Local compartilhado', address: address };
    for (i = 0; i < urls.length && !r; i++) r = sharedUrl(urls[i]);
    if (!r) { p = sharedPair(plain); r = p ? { lat: p.lat, lng: p.lng, name: '' } : sharedQuery(alt); }
    if (!r) return null;
    if (r.resolve) { r.alt = sharedPair(alt) ? '' : alt; return r; }
    if (r.lat != null) { r.name = r.name || name || (sharedPair(first) ? '' : first) || 'Local compartilhado'; r.address = r.address || address; }
    return r;
  }


  /* ---------- trajeto real x rota traçada (Conteúdo BOALI · Boali & co) ----------
   * simplify: enxuga uma linha de pontos [[lat, lng], ...] tirando os que ficam a menos de tol metros da reta entre os vizinhos
   * (Douglas-Peucker). Devolve [lat, lng, lat, lng, ...] com 5 casas, para a rota traçada caber na viagem guardada.
   * tripGpx: a viagem em GPX, com o trajeto real (hora, velocidade e rumo de cada ponto) e, como trilhas separadas,
   * cada rota que o app traçou (a primeira e os recálculos), para comparar uma com a outra em qualquer visualizador. */
  function simplify(pts, tol) {
    var n = pts.length, keep = new Uint8Array(n), stack = [[0, n - 1]], out = [], i;
    if (!n) return out;
    keep[0] = keep[n - 1] = 1;
    while (stack.length) {
      var s = stack.pop(), a = s[0], b = s[1], best = 0, at = -1, seg = [pts[a][0], pts[a][1], pts[b][0], pts[b][1]];
      for (i = a + 1; i < b; i++) { var d = distToLine(seg, pts[i][0], pts[i][1]); if (d > best) { best = d; at = i; } }
      if (at >= 0 && best > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    for (i = 0; i < n; i++) if (keep[i]) out.push(+pts[i][0].toFixed(5), +pts[i][1].toFixed(5));
    return out;
  }
  function tripGpx(t) {
    var esc = function (v) { return String(v).replace(/[<>&"]/g, function (ch) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[ch]; }); };
    var iso = function (s) { return new Date(t.t0 + s * 1000).toISOString(); };
    var out = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Seta a Seta" xmlns="http://www.topografix.com/GPX/1/1">\n'
      + '<trk><name>' + esc('Trajeto real: ' + (t.dest || 'Passeio livre')) + '</name><trkseg>\n'
      + (t.pts || []).map(function (p) {
        return '<trkpt lat="' + p[0] + '" lon="' + p[1] + '"><time>' + iso(p[2]) + '</time><extensions><speed>' + (p[3] / 3.6).toFixed(1) + '</speed>'
          + (p[4] != null && p[4] >= 0 ? '<course>' + p[4] + '</course>' : '') + '</extensions></trkpt>';
      }).join('\n') + '\n</trkseg></trk>\n';
    (t.routes || []).forEach(function (r, k) {
      var q = [], i;
      for (i = 0; i + 1 < r.p.length; i += 2) q.push('<trkpt lat="' + r.p[i] + '" lon="' + r.p[i + 1] + '"/>');
      out += '<trk><name>' + esc((k ? 'Rota recalculada ' + (k + 1) : 'Rota traçada') + (r.d ? ' para ' + r.d : '')) + '</name><desc>' + esc('traçada em ' + iso(r.s) + ', ' + Math.round(r.m) + ' m') + '</desc><trkseg>\n' + q.join('\n') + '\n</trkseg></trk>\n';
    });
    return out + '</gpx>\n';
  }

  /* Conteúdo BOALI · Boali & co — radares ao longo de uma rota (para comparar rotas antes de sair).
   * Anda pela rota de 40 em 40 m e junta os radares a até 40 m dela, no sentido da rota. Semáforo só entra com redLight.
   * Devolve os números dos radares, na ordem do caminho. */
  function routeRadars(Rd, nav, redLight, maxM) {
    var out = [], seen = {}, end = Math.min(nav.total, maxM || 300000);
    for (var a = 0; a <= end; a += 40) {
      var p = navPoint(nav, a), h = a + 15 <= nav.total ? navBearing(nav, a, a + 15) : navBearing(nav, Math.max(0, a - 15), a);
      near(Rd, p[0], p[1], 40, function (i) {
        if (seen[i] || (Rd.dir[i] >= 0 && angDiff(Rd.dir[i], h) > 60) || (Rd.kind[i] === 2 && !redLight)) return;
        seen[i] = 1; out.push(i);
      });
    }
    return out;
  }

  /* Conteúdo BOALI · Boali & co — limite corrigido pela pessoa (o par do radar marcado à mão).
   * A base não é alterada: a correção guarda o desenho do trecho (parts: [[lat*1e5, lng*1e5, ...]] no sentido da via) e o limite novo,
   * e a cada base carregada limApply acha de novo as linhas que seguem esse desenho (a até 8 m, mesmo sentido, 60% do comprimento
   * da linha coberto). Por isso a correção fica na pista certa mesmo com a local a poucos metros da expressa, e uma base nova que
   * mude os números das linhas não perde nem desloca nada. S.lim0 guarda os limites da base; S.user[linha] = nº da correção + 1. */
  function lineStarts(S) {
    if (S.ls) return S.ls;
    var n = S.lim.length, nv = S.vLat.length, ls = new Uint32Array(n + 1);
    for (var v = nv - 1; v >= 0; v--) ls[S.vLine[v]] = v;
    ls[n] = nv; return (S.ls = ls);
  }
  // Trecho a corrigir a partir de uma linha: só ela, ou (whole) seguindo para a frente e para trás enquanto a via continuar com o mesmo limite.
  // Devolve { lines: [nº das linhas], parts: [[lat*1e5, lng*1e5, ...]], len (m), lim }
  function limStretch(S, line, whole) {
    var ls = lineStarts(S), L0 = S.lim0 || S.lim, lim = L0[line], one = S.flag[line] & 4, MAXM = 40000;
    function vb(a, b) { return bearing(S.vLat[a] / 1e5, S.vLng[a] / 1e5, S.vLat[b] / 1e5, S.vLng[b] / 1e5); }
    function same(a, b) { return Math.abs(S.vLat[a] - S.vLat[b]) <= 1 && Math.abs(S.vLng[a] - S.vLng[b]) <= 1; }
    function llen(l) { var t = 0; for (var v = ls[l]; v < ls[l + 1] - 1; v++) t += dist(S.vLat[v] / 1e5, S.vLng[v] / 1e5, S.vLat[v + 1] / 1e5, S.vLng[v + 1] / 1e5); return t; }
    var chain = [[line, 0]], used = {}, len = llen(line); used[line] = 1;
    function grow(fwd) {
      for (;;) {
        var e = fwd ? chain[chain.length - 1] : chain[0], a = ls[e[0]], b = ls[e[0] + 1] - 1;
        if (b <= a) return;
        // ponta de saída (para a frente) ou de entrada (para trás) e o rumo ali, no sentido da viagem
        var tip = fwd ? (e[1] ? a : b) : (e[1] ? b : a);
        var hb = fwd ? (e[1] ? vb(a + 1, a) : vb(b - 1, b)) : (e[1] ? vb(b, b - 1) : vb(a, a + 1));
        var ci = S.cell.get(key(S.vLat[tip] / 1e5, S.vLng[tip] / 1e5)); if (ci === undefined) return;
        var best = null, bt = 31, seen = {};
        for (var q = S.cs[ci]; q < S.cs[ci + 1]; q++) {
          var l = S.vLine[S.segs[q]]; if (seen[l] || used[l]) continue; seen[l] = 1;
          if (L0[l] !== lim || (S.flag[l] & 4) !== one) continue;
          var x = ls[l], y = ls[l + 1] - 1; if (y <= x) continue;
          // encaixe normal: para a frente a linha começa na ponta; para trás, termina nela. Em mão dupla vale também a linha desenhada ao contrário.
          for (var rev = 0; rev <= (one ? 0 : 1); rev++) {
            var joinV = fwd ? (rev ? y : x) : (rev ? x : y); if (!same(joinV, tip)) continue;
            var h = fwd ? (rev ? vb(y, y - 1) : vb(x, x + 1)) : (rev ? vb(x + 1, x) : vb(y - 1, y)), t = angDiff(h, hb);
            if (t < bt) { bt = t; best = [l, rev]; }
          }
        }
        if (!best) return;
        used[best[0]] = 1; len += llen(best[0]); if (fwd) chain.push(best); else chain.unshift(best);
        if (len > MAXM || chain.length > 3000) return;
      }
    }
    if (whole) { grow(true); grow(false); }
    var part = [], lines = [];
    chain.forEach(function (e) {
      lines.push(e[0]);
      var a = ls[e[0]], b = ls[e[0] + 1] - 1, v;
      function add(v) { var n = part.length; if (n && part[n - 2] === S.vLat[v] && part[n - 1] === S.vLng[v]) return; part.push(S.vLat[v], S.vLng[v]); }
      if (e[1]) for (v = b; v >= a; v--) add(v); else for (v = a; v <= b; v++) add(v);
    });
    return { lines: lines, parts: [part], len: len, lim: lim, one: one ? 1 : 0 };
  }
  // Aplica as correções (na ordem: a mais nova vence). Devolve, para cada uma, { m: metros valendo, lines: [linhas] }.
  function limApply(S, list) {
    var ls = lineStarts(S), n = S.lim.length, out = [];
    if (!S.lim0) S.lim0 = S.lim.slice(); else S.lim.set(S.lim0);
    S.user = new Uint16Array(n);
    var M = 111320 / 1e5, TOL = 8;
    (list || []).forEach(function (c, ci) {
      var res = { m: 0, lines: [] }; out.push(res);
      if (!c || !(c.lim > 0) || !c.parts) return;
      c.parts.forEach(function (P) {
        if (!P || P.length < 4) return;
        var cosl = Math.cos(P[0] / 1e5 * D2R), cand = {}, i, k;
        // distância (m) de um ponto ao desenho e o rumo do pedaço mais próximo; i0/i1 limitam a busca
        function nearP(la, lo) {
          var bd = 1e9, bh = 0;
          for (var i = 0; i + 3 < P.length; i += 2) {
            var ax = (P[i + 1] - lo) * cosl * M, ay = (P[i] - la) * M, bx = (P[i + 3] - lo) * cosl * M, by = (P[i + 2] - la) * M;
            if ((ax > 60 && bx > 60) || (ax < -60 && bx < -60) || (ay > 60 && by > 60) || (ay < -60 && by < -60)) continue;
            var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
            var cx = ax + t * dx, cy = ay + t * dy, d = Math.sqrt(cx * cx + cy * cy);
            if (d < bd) { bd = d; bh = (Math.atan2(dx, dy) / D2R + 360) % 360; }
          }
          return [bd, bh];
        }
        // linhas candidatas: as que passam pelas células do desenho
        for (i = 0; i + 3 < P.length; i += 2) {
          var a1 = P[i] / 1e5, o1 = P[i + 1] / 1e5, a2 = P[i + 2] / 1e5, o2 = P[i + 3] / 1e5, st = Math.max(1, Math.ceil(dist(a1, o1, a2, o2) / 100));
          for (k = 0; k <= st; k++) {
            var cx = S.cell.get(key(a1 + (a2 - a1) * k / st, o1 + (o2 - o1) * k / st)); if (cx === undefined) continue;
            for (var q = S.cs[cx]; q < S.cs[cx + 1]; q++) cand[S.vLine[S.segs[q]]] = 1;
          }
        }
        for (var l in cand) {
          l = +l; if (S.user[l] === ci + 1) continue;
          var tot = 0, cov = 0, one = S.flag[l] & 4;
          for (var v = ls[l]; v < ls[l + 1] - 1; v++) {
            var la1 = S.vLat[v], lo1 = S.vLng[v], la2 = S.vLat[v + 1], lo2 = S.vLng[v + 1];
            var sl = dist(la1 / 1e5, lo1 / 1e5, la2 / 1e5, lo2 / 1e5); if (!sl) continue;
            var sh = bearing(la1 / 1e5, lo1 / 1e5, la2 / 1e5, lo2 / 1e5), ns = Math.max(1, Math.round(sl / 20));
            for (k = 0; k < ns; k++) {
              var t = (k + 0.5) / ns, r = nearP(la1 + (la2 - la1) * t, lo1 + (lo2 - lo1) * t), df = angDiff(r[1], sh);
              if (!one || !c.one) df = Math.min(df, 180 - df);
              tot += sl / ns; if (r[0] <= TOL && df <= 25) cov += sl / ns;
            }
          }
          if (tot > 0 && cov / tot >= 0.6) { S.lim[l] = c.lim; S.user[l] = ci + 1; res.m += tot; res.lines.push(l); }
        }
      });
    });
    return out;
  }
  // Radar da base com o mesmo limite errado da via corrigida passa a valer o limite corrigido (Rd.limVia = 1, como o limite herdado). Devolve quantos.
  function limRadars(Rd, S) {
    if (!S.user || !S.lim0) return 0;
    var c = 0; Rd.limVia = Rd.limVia || new Uint8Array(Rd.lat.length);
    for (var i = 0; i < Rd.lat.length; i++) {
      if (!Rd.lim[i] || (Rd.mine && Rd.mine[i])) continue;
      var m = matchSegment(S, { lat: Rd.lat[i], lng: Rd.lng[i], heading: Rd.dir[i] >= 0 ? Rd.dir[i] : null, moving: true, acc: 8, speed: 0 }, null);
      if (m && m.d <= 25 && S.user[m.line] && Rd.lim[i] === S.lim0[m.line] && Rd.lim[i] !== S.lim[m.line]) { Rd.lim[i] = S.lim[m.line]; Rd.limVia[i] = 1; c++; }
    }
    return c;
  }

  /* Conteúdo BOALI · Boali & co — pista proibida para moto (vias com motorcycle=no no OpenStreetMap, ex.: as expressas das marginais).
   * Arquivo da base diária: { n: [nomes], w: [[nº do nome ou -1, mão única 1/0, lat*1e5, lng*1e5, lat, lng, ...]] }.
   * A pista local fica a poucos metros da expressa, então tudo aqui é por geometria e sentido, com folga pequena:
   * parseMoto prepara os trechos e uma grade; motoAt diz se um ponto (com rumo) está em cima de uma pista proibida;
   * routeMoto devolve os pedaços da rota que seguem por uma delas; motoTrack acompanha a moto sem rota. */
  var MOTO_CELL = 0.002;
  function parseMoto(text) {
    var j = typeof text === 'string' ? JSON.parse(text) : text, W = (j && j.w) || [], segs = [], sw = [], grid = {};
    function put(la, lo, k) { var c = Math.floor(la / MOTO_CELL) + ':' + Math.floor(lo / MOTO_CELL), g = grid[c] || (grid[c] = []); if (g[g.length - 1] !== k) g.push(k); }
    for (var w = 0; w < W.length; w++) {
      var a = W[w];
      for (var i = 2; i + 3 < a.length; i += 2) {
        var la1 = a[i] / 1e5, lo1 = a[i + 1] / 1e5, la2 = a[i + 2] / 1e5, lo2 = a[i + 3] / 1e5, k = sw.length;
        if (la1 === la2 && lo1 === lo2) continue;
        segs.push(la1, lo1, la2, lo2, bearing(la1, lo1, la2, lo2)); sw.push(w);
        var n = Math.max(1, Math.ceil(dist(la1, lo1, la2, lo2) / 100));
        for (var t = 0; t <= n; t++) put(la1 + (la2 - la1) * t / n, lo1 + (lo2 - lo1) * t / n, k);
      }
    }
    return { names: (j && j.n) || [], ways: W, segs: segs, sw: sw, grid: grid, count: W.length };
  }
  // heading null = qualquer sentido. Devolve null ou { d (m), way, name }
  function motoAt(M, lat, lng, heading, tol) {
    if (!M || !M.sw.length) return null;
    tol = tol || 12;
    var cx = Math.floor(lat / MOTO_CELL), cy = Math.floor(lng / MOTO_CELL), kx = Math.cos(lat * D2R) * D2R * R, ky = D2R * R, best = null, S = M.segs;
    for (var x = cx - 1; x <= cx + 1; x++) for (var y = cy - 1; y <= cy + 1; y++) {
      var g = M.grid[x + ':' + y]; if (!g) continue;
      for (var q = 0; q < g.length; q++) {
        var k = g[q], o = k * 5, w = M.ways[M.sw[k]];
        if (heading != null) { var df = angDiff(S[o + 4], heading); if (!w[1] && df > 90) df = 180 - df; if (df > 35) continue; }
        var ax = (S[o + 1] - lng) * kx, ay = (S[o] - lat) * ky, bx = (S[o + 3] - lng) * kx, by = (S[o + 2] - lat) * ky;
        var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
        var px = ax + t * dx, py = ay + t * dy, d = Math.sqrt(px * px + py * py);
        if (d <= tol && (!best || d < best.d)) best = { d: d, way: M.sw[k], name: w[0] >= 0 ? M.names[w[0]] || '' : '' };
      }
    }
    return best;
  }
  // Pedaços da rota (a partir de 250 m seguidos) por pista proibida: [{ a, b (metros desde o início da rota), name }]
  function routeMoto(M, nav, minM) {
    var out = [], cur = null, STEP = 20;
    if (!M || !M.sw.length || !nav || !(nav.total > 0)) return out;
    function close() { if (cur && cur.last - cur.a >= (minM || 250)) { var nm = '', top = 0; for (var k in cur.n) if (cur.n[k] > top) { top = cur.n[k]; nm = k; } out.push({ a: cur.a, b: cur.last, name: nm }); } cur = null; }
    for (var a = 0; a <= nav.total; a += STEP) {
      var p = navPoint(nav, a), h = a + 15 <= nav.total ? navBearing(nav, a, a + 15) : navBearing(nav, Math.max(0, a - 15), a);
      var hit = motoAt(M, p[0], p[1], h, 12);
      if (hit) { if (!cur) cur = { a: a, last: a, n: {} }; cur.last = a; if (hit.name) cur.n[hit.name] = (cur.n[hit.name] || 0) + 1; }
      else if (cur && a - cur.last > 60) close();
    }
    close();
    return out;
  }
  /* Sem rota (ou fora dela): só avisa com GPS bom (até 12 m), andando (20 km/h ou mais) e depois de 300 m seguidos em cima da pista,
   * a até 8 m do eixo e no sentido dela; o mesmo aviso não repete por 10 minutos. Devolve null ou { text, level, name }. */
  function motoTrack(M, pos, st, now) {
    var ok = M && pos && pos.heading != null && pos.acc != null && pos.acc <= 12 && pos.speed >= 5.5;
    var hit = ok ? motoAt(M, pos.lat, pos.lng, pos.heading, 8) : null;
    if (!hit) { if (st.t && now - st.t > 6000) { st.m = 0; st.t = 0; st.p = null; } return null; }
    if (st.p) st.m = (st.m || 0) + dist(st.p[0], st.p[1], pos.lat, pos.lng);
    st.p = [pos.lat, pos.lng]; st.t = now;
    if ((st.m || 0) < 300 || (st.said && now - st.said < 600000)) return null;
    st.said = now;
    return { text: 'Atenção: esta pista pode ser proibida para moto.', level: 2, name: hit.name };
  }

  /* Conteúdo BOALI · Boali & co — chuva no caminho (previsão da Open-Meteo, de 15 em 15 minutos).
   * pts: [{ k: 'aqui' | 'frente' | 'caminho' | 'destino', inS: em quantos segundos a moto deve estar lá, t: [hora unix de cada faixa], mm: [chuva na faixa] }]
   * Chuva = RAIN_MM ou mais em 15 min; forte = RAIN_HARD. "aqui" olha a próxima hora; os outros pontos, a faixa da hora de passagem e a seguinte.
   * Devolve null (sem chuva à vista) ou { key (para não repetir o mesmo aviso), text (falado e mostrado) }. */
  var RAIN_MM = 0.2, RAIN_HARD = 2;
  function rainPlan(pts, now) {
    var here = null, ahead = null, n0 = now / 1000;
    (pts || []).forEach(function (p) {
      if (!p || !p.t || !p.mm) return;
      for (var i = 0; i < p.t.length; i++) {
        var a = p.t[i], b = a + 900, mm = p.mm[i]; if (b <= n0 || !(mm >= RAIN_MM)) continue;
        if (p.k === 'aqui') {
          if (a - n0 > 3600) break;
          here = { min: Math.max(0, Math.round((a - n0) / 60)), hard: mm >= RAIN_HARD }; break;
        }
        var at = n0 + (p.inS || 0);
        if (at >= a - 450 && at < b + 900) { if (!ahead || (p.inS || 0) < ahead.inS) ahead = { k: p.k, inS: p.inS || 0, hard: mm >= RAIN_HARD }; break; }
      }
    });
    var ch = function (o) { return o.hard ? 'chuva forte' : 'chuva'; };
    if (here && here.min <= 5) return { key: 'aqui-agora', text: 'Está chovendo por aqui' + (here.hard ? ', e forte.' : '.') };
    if (here) { var m5 = Math.max(10, Math.round(here.min / 5) * 5); return { key: 'aqui-' + (m5 <= 20 ? 'ja' : 'logo'), text: 'Previsão de ' + ch(here) + ' por aqui em cerca de ' + m5 + ' minutos.' }; }
    if (ahead) return { key: ahead.k, text: 'Previsão de ' + ch(ahead) + (ahead.k === 'destino' ? ' no destino na hora da chegada.' : ahead.k === 'caminho' ? ' no caminho.' : ' mais à frente.') };
    return null;
  }

  /* Conteúdo BOALI · Boali & co — pontos simples do Pardal para o mapa: lombadas.csv (lat,lng,kind) e pedagios.csv (lat,lng,kind,name,source).
   * kinds: nome do tipo -> número; tipo fora da lista é ignorado. Devolve um conjunto indexado (lat, lng, kind e, se houver, name). */
  function parsePoints(text, kinds) {
    var h = splitHeader(text), ix = h.ix, lines = h.body.split('\n'), lat = [], lng = [], kind = [], name = [];
    for (var i = 0; i < lines.length; i++) {
      var f = lines[i].trim().split(','); if (f.length < 3) continue;
      var k = kinds[f[ix.kind]], la = +f[ix.lat], lo = +f[ix.lng]; if (k === undefined || !la || !lo) continue;
      lat.push(la); lng.push(lo); kind.push(k); name.push(ix.name !== undefined ? f[ix.name] || '' : '');
    }
    var n = lat.length, idx = [], j;
    for (j = 0; j < n; j++) idx.push(j);
    idx.sort(function (x, y) { return key(lat[x], lng[x]) - key(lat[y], lng[y]); });
    var set = { keys: new Float64Array(n), lat: new Float64Array(n), lng: new Float64Array(n), kind: new Uint8Array(n), name: [] };
    for (j = 0; j < n; j++) { var q = idx[j]; set.keys[j] = key(lat[q], lng[q]); set.lat[j] = lat[q]; set.lng[j] = lng[q]; set.kind[j] = kind[q]; set.name[j] = name[q]; }
    return buildIndex(set);
  }
  var BUMP_KINDS = { HUMP: 0, BUMP: 0, TABLE: 0, CUSHION: 0, UNSPECIFIED: 0 }, TOLL_KINDS = { PLAZA: 0, FREE_FLOW: 1 }; // sonorizador (RUMBLE_STRIP) fica de fora

  var api = { limStretch: limStretch, limApply: limApply, limRadars: limRadars, parseMoto: parseMoto, motoAt: motoAt, routeMoto: routeMoto, motoTrack: motoTrack, parsePoints: parsePoints, BUMP_KINDS: BUMP_KINDS, TOLL_KINDS: TOLL_KINDS, rainPlan: rainPlan, routeRadars: routeRadars,  simplify: simplify, tripGpx: tripGpx, sharedPlace: sharedPlace, navIcon: navIcon, navSmall: navSmall, navPoint: navPoint, navBearing: navBearing, navBuild: navBuild, navProgress: navProgress, roundM: roundM, Tripper: Tripper, key: key, dist: dist, bearing: bearing, angDiff: angDiff, offset: offset, parseRadars: parseRadars, mergeRadars: mergeRadars, parseSegments: parseSegments, indexSegments: indexSegments, matchSegment: matchSegment, buildIndex: buildIndex, near: near, radarsAhead: radarsAhead, roadAhead: roadAhead, alertsFor: alertsFor, fillRadarLimits: fillRadarLimits, radarName: radarName, SECTION_MIN: SECTION_MIN, sectionTrack: sectionTrack, parsePortable: parsePortable, distToLine: distToLine, portableAt: portableAt, portableAlert: portableAlert, parseCams: parseCams, camAlerts: camAlerts, CAM_NAME: CAM_NAME };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
