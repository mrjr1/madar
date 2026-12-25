#!/usr/bin/env python3
# Conteúdo BOALI · Boali & co — Seta a Seta
# Monta a base diária de SP a partir da release mais nova do Pardal (ODbL) numa pasta de saída:
# radares, radar portátil, câmeras, trechos de limite (formato compacto) e o índice base-SP.json,
# que o app confere para saber se há base nova. O Pardal publica uma release por dia; os arquivos
# soltos no repositório dele só mudam de vez em quando, por isso o app lê esta cópia.
# Uso: python3 scripts/build_base.py PASTA_DE_SAIDA [base-SP.json já publicado]
import hashlib, io, json, os, sys, urllib.request, zipfile
import build_trechos

REL = 'https://github.com/Murkiriel/pardal/releases/latest/download/'
FILES = {'r': ('radares.csv', 'radares-SP.csv'),
         'p': ('radar_portatil.csv', 'radar_portatil-SP.csv'),
         'c': ('cameras_fiscalizacao.csv', 'cameras-SP.csv'),
         'b': ('lombadas.csv', 'lombadas-SP.csv'),   # só para o mapa
         't': ('pedagios.csv', 'pedagios-SP.csv')}

def get(name):
    return urllib.request.urlopen(REL + name, timeout=180).read()

def main():
    out = sys.argv[1]
    cat = json.loads(get('catalogo.json'))
    sp = cat['ufs']['SP']
    if len(sys.argv) > 2:
        try:
            if json.load(open(sys.argv[2]))['built_at'] == sp['built_at']:
                print('sem mudanças: base de', sp['built_at']); return
        except Exception:
            pass
    os.makedirs(out, exist_ok=True)
    raw = get('pardal-SP.zip')
    z = zipfile.ZipFile(io.BytesIO(raw))
    files = {}
    for key, (src, dst) in FILES.items():
        name = next((n for n in z.namelist() if n.endswith('/' + src) or n == src), None)
        if not name:
            if key == 'r':
                raise SystemExit('radares.csv não está no pacote')
            continue
        data = z.read(name)
        open(os.path.join(out, dst), 'wb').write(data)
        files[key] = {'file': dst, 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
    build_trechos.main(raw, out)
    seg = json.load(open(os.path.join(out, 'trechos-SP.json')))
    files['s'] = {'file': 'trechos-SP.bin.gz', 'sha256': seg['sha256'], 'bytes': seg['gz_bytes']}
    json.dump({'built_at': sp['built_at'], 'radars': sp.get('cameras', {}).get('count'),
               'release': cat.get('contract', {}).get('release_url'), 'files': files,
               'source': 'Pardal (ODbL): https://github.com/Murkiriel/pardal'},
              open(os.path.join(out, 'base-SP.json'), 'w'), indent=1)
    print('ok: base de', sp['built_at'])

if __name__ == '__main__':
    main()
