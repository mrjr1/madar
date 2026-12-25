#!/usr/bin/env python3
# Conteúdo BOALI · Boali & co — Seta a Seta
# Monta a base diária de SP a partir da release mais nova do Pardal (ODbL) numa pasta de saída:
# radares, radar portátil, câmeras, trechos de limite (formato compacto) e o índice base-SP.json,
# que o app confere para saber se há base nova. O Pardal publica uma release por dia; os arquivos
# soltos no repositório dele só mudam de vez em quando, por isso o app lê esta cópia.
# Junta também as pistas proibidas para moto (motorcycle=no no OpenStreetMap, ODbL), pela Overpass API; se ela falhar,
# repete o arquivo já publicado, para o app não perder o aviso num dia ruim.
# Uso: python3 scripts/build_base.py PASTA_DE_SAIDA [base-SP.json já publicado]   (FORCAR=1 refaz mesmo sem release nova)
import hashlib, io, json, os, sys, time, urllib.parse, urllib.request, zipfile
import build_trechos

REL = 'https://github.com/Murkiriel/pardal/releases/latest/download/'
FILES = {'r': ('radares.csv', 'radares-SP.csv'),
         'p': ('radar_portatil.csv', 'radar_portatil-SP.csv'),
         'c': ('cameras_fiscalizacao.csv', 'cameras-SP.csv'),
         'b': ('lombadas.csv', 'lombadas-SP.csv'),   # só para o mapa
         't': ('pedagios.csv', 'pedagios-SP.csv')}

def get(name):
    return urllib.request.urlopen(REL + name, timeout=180).read()

# --- pistas proibidas para moto (OpenStreetMap) ---
OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
            'https://maps.mail.ru/osm/tools/overpass/api/interpreter']
UA = {'User-Agent': 'seta-a-seta-base/1.0 (+https://github.com/mrjr1/madar)'}
MOTO_Q = '[out:json][timeout:120];area["ISO3166-2"="BR-SP"]->.a;way["highway"]["motorcycle"="no"](area.a);out tags geom;'
# só vias de carro: trilha, calçada, ciclovia e afins com motorcycle=no não interessam
MOTO_HW = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street',
           'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'}
PUBLISHED = 'https://raw.githubusercontent.com/mrjr1/madar/dados/'

def moto_pack(osm):
    """Resposta da Overpass -> { n: [nomes], w: [[nº do nome ou -1, mão única 1/0, lat*1e5, lng*1e5, ...]] }, no sentido da via."""
    names, ways = [], []
    for e in osm.get('elements', []):
        tags, geom = e.get('tags') or {}, e.get('geometry') or []
        if e.get('type') != 'way' or tags.get('highway') not in MOTO_HW or len(geom) < 2:
            continue
        if tags.get('motorcycle:conditional') or tags.get('access') in ('no', 'private'):
            continue  # proibição só em certos horários, ou via fechada para todo mundo: fora
        one = tags.get('oneway')
        if one == '-1':
            geom = geom[::-1]
        one = 1 if one in ('yes', '-1', '1', 'true') or tags.get('highway') == 'motorway' or tags.get('junction') == 'roundabout' else 0
        name = (tags.get('name') or tags.get('ref') or '').strip()
        if name and name not in names:
            names.append(name)
        row = [names.index(name) if name else -1, one]
        last = None
        for g in geom:
            pt = (round(g['lat'] * 1e5), round(g['lon'] * 1e5))
            if pt != last:
                row += pt
                last = pt
        if len(row) >= 6:
            ways.append(row)
    return {'n': names, 'w': ways}

def moto():
    """Bytes do moto-SP.json, ou None se não houver de onde tirar."""
    body = ('data=' + urllib.parse.quote(MOTO_Q)).encode()
    for url in OVERPASS:
        for attempt in range(2):
            try:
                req = urllib.request.Request(url, data=body, headers=UA)
                osm = json.loads(urllib.request.urlopen(req, timeout=180).read())
                if osm.get('remark') and not osm.get('elements'):
                    raise RuntimeError(osm['remark'])
                pack = moto_pack(osm)
                if len(pack['w']) < 20:  # SP tem centenas; menos que isso é resposta truncada
                    raise RuntimeError('só %d vias' % len(pack['w']))
                pack['source'] = '© colaboradores do OpenStreetMap (ODbL)'
                print('moto: %d vias de %s' % (len(pack['w']), url))
                return json.dumps(pack, ensure_ascii=False, separators=(',', ':')).encode()
            except Exception as e:
                print('moto: falhou em', url, '-', e)
                time.sleep(15)
    try:
        data = urllib.request.urlopen(PUBLISHED + 'moto-SP.json', timeout=60).read()
        json.loads(data)['w']
        print('moto: Overpass fora do ar, repetindo o arquivo já publicado')
        return data
    except Exception as e:
        print('moto: sem arquivo anterior -', e)
        return None

def main():
    out = sys.argv[1]
    cat = json.loads(get('catalogo.json'))
    sp = cat['ufs']['SP']
    if len(sys.argv) > 2 and not os.environ.get('FORCAR'):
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
    try:
        data = moto()
    except Exception as e:  # nada daqui pode derrubar a base de radares
        print('moto: erro -', e); data = None
    if data:
        open(os.path.join(out, 'moto-SP.json'), 'wb').write(data)
        files['m'] = {'file': 'moto-SP.json', 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data)}
    json.dump({'built_at': sp['built_at'], 'radars': sp.get('cameras', {}).get('count'),
               'release': cat.get('contract', {}).get('release_url'), 'files': files,
               'source': 'Pardal (ODbL): https://github.com/Murkiriel/pardal; pistas proibidas para moto: © colaboradores do OpenStreetMap (ODbL)'},
              open(os.path.join(out, 'base-SP.json'), 'w'), indent=1)
    print('ok: base de', sp['built_at'])

if __name__ == '__main__':
    main()
