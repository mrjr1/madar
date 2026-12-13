// Conteúdo BOALI · Boali & co — Seta a Seta
// Copia os arquivos do webapp para www/, que o Capacitor empacota dentro do app iOS,
// junto com uma cópia da base (radares + trechos) para o app funcionar sem internet desde o 1º uso.
import { cpSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const files = ['index.html', 'core.js', 'worker.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'splash.jpg'];
rmSync('www', { recursive: true, force: true });
mkdirSync('www/data', { recursive: true });
for (const f of files) cpSync(f, 'www/' + f);
// runtime JS do Capacitor (registerPlugin etc.): sem ele o app nativo não acha os plugins
cpSync('node_modules/@capacitor/core/dist/capacitor.js', 'www/capacitor.js');
// versão Android: camada do mapa (MapLibre GL, código aberto) e a biblioteca dele
cpSync('android.js', 'www/android.js');
for (const f of ['maplibre-gl.js', 'maplibre-gl.css']) if (existsSync('node_modules/maplibre-gl/dist/' + f)) cpSync('node_modules/maplibre-gl/dist/' + f, 'www/' + f);
for (const f of ['trechos-SP.bin.gz', 'trechos-SP.json', 'radares-SP.csv']) if (existsSync('data/' + f)) cpSync('data/' + f, 'www/data/' + f);
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');
writeFileSync('www/data/bundled.json', JSON.stringify({
  r: sha('data/radares-SP.csv'),
  s: JSON.parse(readFileSync('data/trechos-SP.json', 'utf8')).sha256,
  files: { r: 'data/radares-SP.csv', s: 'data/trechos-SP.bin.gz' }
}));
console.log('www/ pronto');
