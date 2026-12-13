"""Post-process data/map.json: add Overture building parts (towers) and hand-tuned landmark styling.

Usage: python3 tools/landmarks.py data-raw data
Style fields on buildings (read by client/render.js):
  fc  facade colour      c   roof colour        wn  windows: arch | glass | band | none
  rf  roof: gable | hip | spire | crown | flat  sp  spire apex height (rf=spire)
  fl  floodlit at night  lm  landmark name (labels, autoplay tour)
"""
import sys, json, math
import pyarrow.parquet as pq, shapely
from shapely.geometry import Polygon
from shapely import affinity
sys.path.insert(0, __file__.rsplit('/', 1)[0])

RAW, OUT = sys.argv[1], sys.argv[2]
BBOX = (16.526, 59.600, 16.570, 59.6205)
LAT0 = (BBOX[1] + BBOX[3]) / 2
MX = 111320 * math.cos(math.radians(LAT0)); MY = 110574
def P(g):
    import numpy as np
    return shapely.transform(g, lambda a: np.column_stack(((a[:, 0] - BBOX[0]) * MX, (BBOX[3] - a[:, 1]) * MY)))

m = json.load(open(f'{OUT}/map.json'))
B = m['buildings']
B[:] = [b for b in B if not b.get('pt')]  # idempotent: drop parts from a previous run
for b in B:
    for k in ('fc', 'wn', 'rf', 'sp', 'fl', 'lm'): b.pop(k, None)

def poly(b): return Polygon([(b['r'][0][i], b['r'][0][i + 1]) for i in range(0, len(b['r'][0]), 2)])
def ring(g): g = g.simplify(0.3); return [[round(v, 2) for p in g.exterior.coords[:-1] for v in p]]
def by_name(n): return next((b for b in B if b.get('n') == n), None)
parts = []
def part(g, h, **st):
    d = {'r': ring(g), 'h': round(h, 1), 'c': st.pop('c', '#56585e'), 'k': 'part', 'pt': 1}; d.update(st); parts.append(d); return d
def style(b, **st):
    if b: b.update(st)
    return b

# --- Overture building parts (Skrapan tower, Stadshuset tower, Melkerhuset)
tower_of = {}
for r in pq.read_table(f'{RAW}/building_part.parquet').to_pylist():
    g = P(shapely.from_wkb(r['geometry']))
    if g.geom_type != 'Polygon' or g.area < 20: continue
    h = r['height'] or ((r['num_floors'] or 4) * 3.1 + 1)
    host = next((b for b in B if poly(b).buffer(1).contains(g.centroid)), None)
    hn = host.get('n') if host else None
    st = {}
    if hn == 'Skrapan':
        if h < 60: continue
        st = dict(fc='#5d86a6', c='#2c3a48', wn='glass', rf='crown', fl=1, lm='Skrapan')
    elif hn == 'Västerås stadshus':
        st = dict(fc='#d6cdb4', c='#6f9e88', wn='band', fl=1) if h > 40 else dict(fc='#d6cdb4', c='#8a8f8c', wn='band')
        if h > 40: st.update(rf='hip', lm='Stadshuset')
    elif hn == 'Melkerhuset':
        st = dict(fc='#8e4c38', c='#4a4c55')
    else:
        continue
    part(g, h, **st)
    print('part', hn, round(h), round(g.centroid.x), round(g.centroid.y), round(g.area))

# --- Skrapan: low podium around the 81 m glass tower
style(by_name('Skrapan'), h=17, fc='#9aa3ab', c='#4a5058')
# --- Stadshuset main body
style(by_name('Västerås stadshus'), h=15, fc='#d6cdb4', c='#7d8a86', wn='band', fl=1)

# --- Domkyrkan: red brick gothic nave + copper roof, west tower with obelisk spire
d = by_name('Västerås domkyrka')
if d:
    g = poly(d)
    style(d, h=19, fc='#9c4630', c='#5e9a82', wn='arch', rf='gable', fl=1, lm='Domkyrkan')
    rect = g.minimum_rotated_rectangle
    cs = list(rect.exterior.coords)[:4]
    e0 = (cs[1][0] - cs[0][0], cs[1][1] - cs[0][1]); e1 = (cs[2][0] - cs[1][0], cs[2][1] - cs[1][1])
    ax = e0 if math.hypot(*e0) > math.hypot(*e1) else e1
    L = math.hypot(*ax); ux, uy = ax[0] / L, ax[1] / L
    c = rect.centroid
    # west end = the end with smaller x
    s = -1 if ux > 0 else 1
    tx, ty = c.x + ux * s * (L / 2 - 7), c.y + uy * s * (L / 2 - 7)
    sq = Polygon([(-6.5, -6.5), (6.5, -6.5), (6.5, 6.5), (-6.5, 6.5)])
    sq = affinity.translate(affinity.rotate(sq, math.degrees(math.atan2(uy, ux))), tx, ty)
    part(sq, 44, fc='#a24a32', c='#4f8f78', wn='arch', rf='spire', sp=92, fl=1)
    print('domkyrka tower at', round(tx), round(ty))

# --- Skatteskrapan: brown brick tower on a low base
sk = by_name('Skatteskrapan')
if sk:
    g = poly(sk)
    style(sk, h=12, fc='#7a5240', c='#4a4c55', lm='Skatteskrapan')
    t = affinity.scale(g.minimum_rotated_rectangle, 0.5, 0.5)
    part(t, 66, fc='#6e4636', c='#3c3c40', wn='band', rf='crown', fl=1)

# --- Västerås slott: pale plastered castle with dark hipped roof
style(by_name('Västerås Slott'), h=16, fc='#e4d6b0', c='#5a4844', rf='hip', fl=1, lm='Västerås slott')
# --- Gamla vattentornet: round red-brick tower with copper cap
style(by_name('Gamla vattentornet'), h=30, fc='#a0523a', c='#5e9a82', rf='spire', sp=38, fl=1, lm='Gamla vattentornet')
# --- other named spots
style(by_name('Västerås Stadshotell'), fc='#b08566', c='#4f5560', fl=1, lm='Stadshotellet')
style(by_name('Västerås Konserthus'), fc='#c8c2b6', c='#3a4048', wn='glass', fl=1, lm='Konserthuset')
style(by_name('Västerås rådhus'), fc='#d9c9a2', c='#5a4844', rf='hip', lm='Rådhuset')
style(by_name('Vår Frus katolska kyrka'), fc='#b8a888', c='#5e9a82', rf='gable', wn='arch')
style(by_name('Citykyrkan'), fc='#9a5a42', rf='gable', wn='arch')
style(by_name('Västerås stadsbibliotek'), lm='Stadsbiblioteket')
style(by_name('Comfort Hotel'), fc='#3e4a58', wn='glass')
for n in ('Teater Västmanland', 'Kopparslagargården', 'Skeppargården'):
    style(by_name(n), fc='#c89a5a' if n != 'Teater Västmanland' else '#d8d0c0', rf='gable' if n != 'Teater Västmanland' else None)

B.extend(parts)

# --- tour / label spots (x, y on walkable ground near the sight)
spots = [('Stora torget', *m['meta']['spawn'])]
for b in B:
    if b.get('lm'):
        g = poly(b); c = g.centroid
        spots.append((b['lm'], round(c.x, 1), round(c.y, 1)))
extra = [('Svartån · Fiskartorget', 1111, 1395), ('Djäkneberget', 400, 1000), ('Kyrkbacken', 766, 745),
         ('Centralstationen', 1447, 1415), ('Mälartorget', 1543, 1811), ('Lillåudden', 1850, 1890),
         ('Vasaparken', 1242, 1431), ('Mälardalens universitet', 862, 260)]
for n, x, y in extra: spots.append((n, x, y))
seen = set(); m['landmarks'] = []
for n, x, y in spots:
    if n in seen: continue
    seen.add(n); m['landmarks'].append([n, x, y])
print('landmarks', m['landmarks'])
with open(f'{OUT}/map.json', 'w') as f: json.dump(m, f, separators=(',', ':'), ensure_ascii=False)
