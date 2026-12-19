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
process.exit(bad);
