// Conteúdo BOALI · Boali & co — Seta a Seta
// Teste dos avisos de radar com viagens reais: repassa as posições (linhas G) de registros de viagem pelas regras de aviso,
// sem rota (plano B: vias à frente), e compara com a regra antiga (só o cone). "Errado" = a moto nunca passou a menos de 60 m do radar.
// uso: node scripts/teste-radar.js registro_AAAA-MM-DD_HHMM.txt [...]   (falha se a regra nova errar mais ou perder avisos certos)
const fs = require('fs'), path = require('path'), zlib = require('zlib'), C = require('../core.js');
const data = f => path.join(__dirname, '..', 'data', f);
const R = C.buildIndex(C.parseRadars(fs.readFileSync(data('radares-SP.csv'), 'utf8')));
const gz = zlib.gunzipSync(fs.readFileSync(data('trechos-SP.bin.gz')));
const S = C.indexSegments(C.parseSegments(gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.length)));
C.fillRadarLimits(R, S);
let bad = 0;
for (const file of process.argv.slice(2)) {
  const G = fs.readFileSync(file, 'utf8').split('\n').map(l => l.split(';')).filter(p => p[1] === 'G' && p[4] !== '')
    .map(p => ({ t: +p[0], lat: +p[2], lng: +p[3], heading: +p[4], speed: +p[5] / 3.6, acc: +p[6], moving: +p[5] > 9, accurate: +p[6] <= 20 }))
    .filter(g => g.acc <= 100 && g.speed <= 70);
  const pass = (i, t) => { // menor distância entre o radar e o trajeto nos 4 minutos seguintes
    let best = 1e9; const g = G.filter(x => x.t >= t - 10 && x.t <= t + 240);
    for (let k = 0; k + 1 < g.length; k++) best = Math.min(best, C.distToLine([g[k].lat, g[k].lng, g[k + 1].lat, g[k + 1].lng], R.lat[i], R.lng[i]));
    return best;
  };
  const run = way => { // radares avisados (1º aviso) -> distância a que a moto passou
    const st = new Map(), out = new Map(), o = { farMin: 300, farSec: 22, tol: 3, redLight: true, roadLim: 0 };
    for (const g of G) C.alertsFor(C.radarsAhead(R, g, 1200, way), g, st, o).forEach(a => { if (!out.has(a.id)) out.set(a.id, pass(a.id, g.t)); });
    return out;
  };
  const old = run(null), neu = run({ S }), cnt = m => [...m.values()].reduce((c, d) => (c[d <= 35 ? 0 : d <= 60 ? 1 : 2]++, c), [0, 0, 0]);
  const lost = [...old].filter(([i, d]) => d <= 10 && !neu.has(i)); // até 10 m: de 10 a 35 m costuma ser a pista ao lado (local/expressa, sentido oposto)
  const co = cnt(old), cn = cnt(neu);
  console.log(path.basename(file) + '\n  só o cone:      ' + co[0] + ' certos, ' + co[1] + ' duvidosos, ' + co[2] + ' errados\n  vias à frente:  ' + cn[0] + ' certos, ' + cn[1] + ' duvidosos, ' + cn[2] + ' errados');
  lost.forEach(([i, d]) => console.log('  aviso certo perdido: radar ' + R.lat[i].toFixed(5) + ',' + R.lng[i].toFixed(5) + ' (passou a ' + Math.round(d) + ' m)'));
  [...neu].filter(([, d]) => d > 60).forEach(([i, d]) => console.log('  ainda errado: radar ' + R.lat[i].toFixed(5) + ',' + R.lng[i].toFixed(5) + ' (passou a ' + Math.round(d) + ' m)'));
  if (cn[2] > co[2] || lost.length > co[0] * 0.1) bad = 1;
  // viagem de 2026-12-18 à noite, pista expressa da Marginal Pinheiros: os radares de 60 da pista local (a uns 25 m) não podem avisar; o de 90 da expressa tem que avisar
  if (/2026-12-18_2208/.test(file)) {
    const has = (la, lo) => [...neu.keys()].some(i => Math.abs(R.lat[i] - la) < 2e-5 && Math.abs(R.lng[i] - lo) < 2e-5);
    [[-23.53976, -46.74275], [-23.54006, -46.74237], [-23.5668, -46.7048]].forEach(p => { if (has(p[0], p[1])) { bad = 1; console.log('  radar da pista local avisado na expressa: ' + p); } });
    if (!has(-23.53964, -46.74244)) { bad = 1; console.log('  radar de 90 da expressa não avisou'); }
  }
}
// rota que vira antes do radar (Av. Goiás, São Caetano, 2026-12-20): o radar da continuação reta avisa sem rota, mas não com a rota virando à direita 30 m à frente
{
  const pos = { lat: -23.61657, lng: -46.5599, heading: 91, speed: 8, acc: 8, moving: true, accurate: true }, route = [-23.61657, -46.5605, -23.61658, -46.55962, -23.6187, -46.55953];
  const has = way => C.radarsAhead(R, pos, 1200, way).some(r => Math.abs(R.lat[r.i] + 23.61662) < 2e-5 && Math.abs(R.lng[r.i] + 46.55697) < 2e-5);
  if (!has({ S })) { bad = 1; console.log('  radar da Av. Goiás não avisou sem rota'); }
  if (has({ route, S })) { bad = 1; console.log('  radar depois da curva avisou com a rota virando antes dele'); }
}
// rota que vai e volta pela mesma avenida (Av. Goiás, 2026-12-20): na ida só o radar da pista de ida; na volta só o da pista de volta
{
  const route = [-23.61641, -46.56, -23.61636, -46.56455, -23.61425, -46.56455, -23.61425, -46.56556, -23.6164, -46.5655, -23.61651, -46.5645, -23.61651, -46.56], cum = [0];
  for (let i = 2; i < route.length; i += 2) cum.push(cum[cum.length - 1] + C.dist(route[i - 2], route[i - 1], route[i], route[i + 1]));
  const got = (lat, lng, heading, along) => C.radarsAhead(R, { lat, lng, heading, speed: 10, acc: 8, moving: true, accurate: true }, 1200, { route, cum, along, S }).map(r => R.lat[r.i].toFixed(5));
  const ida = got(-23.61644, -46.56107, 270, 100), volta = got(-23.6165, -46.56478, 90, cum[5]);
  if (!ida.includes('-23.61638') || ida.includes('-23.61651')) { bad = 1; console.log('  Av. Goiás, ida: avisou ' + ida); }
  if (!volta.includes('-23.61651') || volta.includes('-23.61638')) { bad = 1; console.log('  Av. Goiás, volta: avisou ' + volta); }
}
process.exit(bad);
