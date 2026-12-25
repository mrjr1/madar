// Conteúdo BOALI · Boali & co — Seta a Seta
// Gera data/limites-iniciais.json: as primeiras correções de limite, que o app importa uma vez para "Meus limites"
// como se a pessoa as tivesse criado. Hoje: Marginal Pinheiros (a base traz 70 na expressa e 50 na local; as placas dizem 90 e 60).
// As pistas são achadas pelo desenho: a expressa sentido Castelo é a que o OpenStreetMap marca como proibida para moto
// (moto-SP.json da base diária); a local é a via de 50 colada nela; a expressa do outro sentido é a via de 70 paralela
// do outro lado do rio, e a local dela, a de 50 colada. Só entram linhas "oficiais" que seguem a pista em 60% ou mais.
// Uso: node scripts/gerar-limites-iniciais.js trechos-SP.bin.gz moto-SP.json > data/limites-iniciais.json
const C = require('../core.js'), fs = require('fs'), zlib = require('zlib');
const b = zlib.gunzipSync(fs.readFileSync(process.argv[2]));
const S = C.indexSegments(C.parseSegments(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
const osm = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
C.limStretch(S, 0, false); const ls = S.ls;
const BOX = [-23.66, -23.525, -46.755, -46.685]; // Marginal Pinheiros, da João Dias ao Cebolão
const OS = osm.w.filter(w => /Pinheiros/.test(osm.n[w[0]] || '')).map(w => w.slice(2).map(v => v / 1e5));
const pts = l => { const o = []; for (let v = ls[l]; v < ls[l + 1]; v++) o.push(S.vLat[v] / 1e5, S.vLng[v] / 1e5); return o; };
const samples = l => { const o = [], p = pts(l); for (let i = 0; i + 3 < p.length; i += 2) { const a = p.slice(i, i + 4), L = C.dist(...a), n = Math.max(1, Math.round(L / 25)); for (let k = 0; k < n; k++) { const t = (k + .5) / n; o.push([a[0] + (a[2] - a[0]) * t, a[1] + (a[3] - a[1]) * t, L / n]); } } return o; };
const dTo = (ref, la, lo) => { let d = 1e9; for (const p of ref) { const x = C.distToLine(p, la, lo); if (x < d) d = x; } return d; };
const cand = []; for (let l = 0; l < S.lim.length; l++) { const la = S.vLat[ls[l]] / 1e5, lo = S.vLng[ls[l]] / 1e5; if ((S.flag[l] & 3) === 0 && la > BOX[0] && la < BOX[1] && lo > BOX[2] && lo < BOX[3]) cand.push(l); }
// linhas com o limite `lim` em que a fração `min` do comprimento fica entre d0 e d1 metros da referência
const pick = (ref, lim, d0, d1, min, minLen, skip) => cand.filter(l => {
  if (S.lim[l] !== lim || (skip && skip.has(l))) return false;
  let tot = 0, ok = 0; samples(l).forEach(s => { const d = dTo(ref, s[0], s[1]); tot += s[2]; if (d >= d0 && d <= d1) ok += s[2]; });
  return tot >= minLen && ok / tot >= min;
});
const len = a => Math.round(a.reduce((t, l) => t + samples(l).reduce((x, s) => x + s[2], 0), 0));
// o OpenStreetMap tem buracos na marcação: completa a expressa seguindo a via enquanto o limite for o mesmo, sem sair da caixa
const inBox = new Set(cand), grow = a => [...new Set(a.flatMap(l => C.limStretch(S, l, true).lines.filter(x => inBox.has(x))))];
const exp1 = grow(pick(OS, 70, 0, 8, .6, 0)), g1 = exp1.map(pts);
const loc1 = pick(g1, 50, 10, 45, .6, 150);
const exp2 = grow(pick(OS, 70, 90, 320, .6, 400, new Set(exp1))).filter(l => !exp1.includes(l)), g2 = exp2.map(pts);
const loc2 = pick(g2, 50, 10, 45, .6, 150, new Set(loc1));
const item = (id, name, lines, was, lim) => ({ id, name, lim, was, one: 0, len: len(lines), parts: lines.map(l => pts(l).map(v => Math.round(v * 1e5))) });
const out = { note: 'Correções iniciais de limite (Marginal Pinheiros). Geometria: Pardal (ODbL) e © colaboradores do OpenStreetMap (ODbL).', items: [
  item('mp-exp-castelo', 'Marginal Pinheiros, expressa sentido Castelo', exp1, 70, 90),
  item('mp-loc-castelo', 'Marginal Pinheiros, local sentido Castelo', loc1, 50, 60),
  item('mp-exp-interlagos', 'Marginal Pinheiros, expressa sentido Interlagos', exp2, 70, 90),
  item('mp-loc-interlagos', 'Marginal Pinheiros, local sentido Interlagos', loc2, 50, 60) ].filter(i => i.parts.length) };
process.stderr.write(out.items.map(i => i.name + ': ' + i.parts.length + ' linhas, ' + (i.len / 1000).toFixed(1) + ' km').join('\n') + '\n');
if (process.env.RESTO) cand.filter(l => (S.lim[l] === 70 || S.lim[l] === 90 || S.lim[l] === 60) && !exp1.includes(l) && !exp2.includes(l)).forEach(l => { const sm = samples(l), tot = sm.reduce((x, s) => x + s[2], 0), ds = sm.map(s => dTo(OS, s[0], s[1])).sort((a, b) => a - b); if (tot > 200) process.stderr.write(['resto', l, S.lim[l], Math.round(tot), 'm; dist', Math.round(ds[0]), Math.round(ds[ds.length >> 1]), Math.round(ds[ds.length - 1]), pts(l).slice(0, 2), pts(l).slice(-2)].join(' ') + '\n'); });
process.stdout.write(JSON.stringify(out));
