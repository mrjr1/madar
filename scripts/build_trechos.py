#!/usr/bin/env python3
# Conteúdo BOALI · Boali & co — Radar SP
# Gera data/trechos-SP.bin.gz (limites de velocidade como trechos de via, formato compacto)
# a partir do limites_trechos.csv do pacote de SP do Pardal (ODbL).
# Uso: python3 scripts/build_trechos.py [caminho/pardal-SP.zip]   (sem argumento, baixa a release mais nova)
import csv, gzip, hashlib, io, json, os, struct, sys, urllib.request, zipfile, datetime

URL = 'https://github.com/Murkiriel/pardal/releases/latest/download/pardal-SP.zip'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data')
csv.field_size_limit(1 << 30)

def main(raw=None, out=None):
    global OUT
    if out:
        OUT = out
    if raw is None:
        if len(sys.argv) > 1:
            raw = open(sys.argv[1], 'rb').read()
        else:
            raw = urllib.request.urlopen(URL, timeout=120).read()
    z = zipfile.ZipFile(io.BytesIO(raw))
    name = next(n for n in z.namelist() if n.endswith('limites_trechos.csv'))
    text = io.TextIOWrapper(z.open(name), encoding='utf-8')
    lim, flag, first, deltas, counts = bytearray(), bytearray(), [], [], []
    for r in csv.DictReader(text):
        v = int(float(r['limit_kmh'] or 0))
        w = r['wkt']
        if not v or not w.startswith('LINESTRING('):
            continue
        pts = []
        for p in w[11:-1].split(','):
            x, y = p.split()
            pts.append((round(float(y) * 1e5), round(float(x) * 1e5)))
        if len(pts) < 2:
            continue
        # quebra linhas cujos passos não cabem em int16 (não deve acontecer: geometria a cada poucos km)
        ok = all(abs(b[0] - a[0]) < 32000 and abs(b[1] - a[1]) < 32000 for a, b in zip(pts, pts[1:]))
        if not ok:
            continue
        src = r['source']
        f = 2 if r['estimated'] == '1' else (1 if src.startswith('OSM') else 0)
        if r['oneway'] == '1' or r['direction_deg'] != '':
            f |= 4  # linha desenhada no sentido do trânsito
        lim.append(min(v, 255)); flag.append(f)
        first.append(pts[0]); counts.append(len(pts) - 1)
        deltas.extend((b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))
    n, nd = len(lim), len(deltas)
    buf = io.BytesIO()
    buf.write(b'TRC1'); buf.write(struct.pack('<II', n, nd))
    buf.write(bytes(lim)); buf.write(bytes(flag))
    buf.write(b'\0' * ((-buf.tell()) % 4))  # alinhamento
    buf.write(struct.pack('<%dI' % n, *counts))
    buf.write(struct.pack('<%di' % (2 * n), *[c for p in first for c in p]))
    buf.write(struct.pack('<%dh' % (2 * nd), *[c for d in deltas for c in d]))
    data = buf.getvalue()
    os.makedirs(OUT, exist_ok=True)
    sha = hashlib.sha256(data).hexdigest()  # do conteúdo, para não mudar à toa com o gzip
    meta_path = os.path.join(OUT, 'trechos-SP.json')
    try:
        if json.load(open(meta_path))['sha256'] == sha:
            print('sem mudanças'); return
    except Exception:
        pass
    gz = gzip.compress(data, compresslevel=9, mtime=0)
    open(os.path.join(OUT, 'trechos-SP.bin.gz'), 'wb').write(gz)
    json.dump({'sha256': sha, 'bytes': len(data), 'gz_bytes': len(gz), 'lines': n, 'segments': nd,
               'built_at': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
               'source': 'Pardal pardal-SP.zip / limites_trechos.csv (ODbL)'}, open(meta_path, 'w'), indent=1)
    print('ok', n, 'trechos', nd, 'segmentos', len(data), 'bytes')

if __name__ == '__main__':
    main()
