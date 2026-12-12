/* Conteúdo BOALI · Boali & co — Seta a Seta
 * Worker: transforma radares (CSV) e trechos de via (binário gzip) em colunas numéricas, fora da thread da tela. */
importScripts('core.js');
self.onmessage = async function (e) {
  try {
    var t0 = Date.now(), buf = e.data.seg, u8 = new Uint8Array(buf, 0, 2);
    if (u8[0] === 0x1f && u8[1] === 0x8b) // gzip (se o servidor já descomprimiu, pula)
      buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    var R = Core.parseRadars(e.data.radars), S = Core.parseSegments(buf), bufs = [];
    [R, S].forEach(function (s) { Object.keys(s).forEach(function (k) { if (s[k] && s[k].buffer) bufs.push(s[k].buffer); }); });
    self.postMessage({ R: R, S: S, ms: Date.now() - t0 }, bufs);
  } catch (err) { self.postMessage({ error: String(err && err.message || err) }); }
};
