"""Build the game map for Västerås centrum from Overture Maps (OpenStreetMap-derived) data.

Outputs:
  data/map.bin.gz  - uint8 material grid (CELL metres per cell), gzip
  data/map.json    - meta, buildings (with heights), roads, road graphs, lamps, trees

Usage: python3 tools/build_map.py data-raw data
"""
import sys, os, json, math, gzip, hashlib, collections
import pyarrow.parquet as pq
import shapely
from shapely.geometry import Polygon, MultiPolygon, LineString, box
from shapely.ops import transform
from PIL import Image, ImageDraw

RAW, OUT = sys.argv[1], sys.argv[2]
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import BBOX, LAT0, MX, MY, proj
CELL = 0.5

WIDTH_M = proj(BBOX[2], BBOX[1])[0]
HEIGHT_M = proj(BBOX[2], BBOX[1])[1]
GW, GH = int(math.ceil(WIDTH_M / CELL)), int(math.ceil(HEIGHT_M / CELL))
print('grid', GW, GH, 'metres', round(WIDTH_M), round(HEIGHT_M))

# ---- materials (keep in sync with shared/map.js) ----
M = dict(GRASS=0, PARK=1, PAVING=2, ROAD=3, MARK=4, FOOTWAY=5, CYCLEWAY=6, WATER=7, BUILDING=8,
         RAIL=9, PITCH=10, FOREST=11, DIRT=12, SIDEWALK=13, SAND=14, CURB=15, CROSSING=16, PLAZA=17)

def P(g):
    return shapely.transform(g, lambda a: __import__('numpy').column_stack(proj(a[:, 0], a[:, 1])))

def read(name):
    t = pq.read_table(f'{RAW}/{name}.parquet')
    d = t.to_pydict()
    rows = []
    for i in range(t.num_rows):
        r = {k: d[k][i] for k in d}
        r['geom'] = P(shapely.from_wkb(r['geometry']))
        rows.append(r)
    return rows

def h32(s):
    return int(hashlib.md5(str(s).encode()).hexdigest()[:8], 16)

img = Image.new('L', (GW, GH), M['GRASS'])
dr = ImageDraw.Draw(img)

def px(pt):
    return (pt[0] / CELL, pt[1] / CELL)

def fill_poly(g, mat):
    if g.is_empty: return
    if isinstance(g, MultiPolygon) or g.geom_type == 'GeometryCollection':
        for p in g.geoms: fill_poly(p, mat)
        return
    if g.geom_type != 'Polygon': return
    dr.polygon([px(p) for p in g.exterior.coords], fill=mat)
    for hole in g.interiors:
        dr.polygon([px(p) for p in hole.coords], fill=M['GRASS'])

def draw_line(coords, width_m, mat):
    w = max(1, int(round(width_m / CELL)))
    pts = [px(p) for p in coords]
    dr.line(pts, fill=mat, width=w, joint='curve')
    r = w / 2
    for x, y in (pts[0], pts[-1]):
        dr.ellipse([x - r, y - r, x + r, y + r], fill=mat)

clip = box(0, 0, WIDTH_M, HEIGHT_M)

# ---------------- land use ----------------
LU = {('park', 'park'): 'PARK', ('managed', 'grass'): 'PARK', ('recreation', 'pitch'): 'PITCH',
      ('recreation', 'stadium'): 'PITCH', ('recreation', 'track'): 'DIRT', ('construction', 'construction'): 'DIRT',
      ('pedestrian', 'plaza'): 'PLAZA', ('pedestrian', 'pedestrian'): 'PLAZA', ('recreation', 'playground'): 'SAND',
      ('cemetery', 'cemetery'): 'PARK', ('developed', 'commercial'): 'PAVING'}
lu_all = read('land_use')
spawn_xy = None
for r in lu_all:
    if (r.get('names') or {}).get('primary') == 'Stora torget':
        c = r['geom'].centroid; spawn_xy = (c.x, c.y)
lu = [r for r in lu_all if (r['subtype'], r['class']) in LU]
lu.sort(key=lambda r: -r['geom'].area)
for r in lu:
    fill_poly(r['geom'].intersection(clip), M[LU[(r['subtype'], r['class'])]])

trees = []
for r in read('land'):
    g = r['geom']
    if r['class'] == 'wood' and g.geom_type in ('Polygon', 'MultiPolygon'):
        g = g.intersection(clip); fill_poly(g, M['FOREST'])
        # scatter trees in woods
        minx, miny, maxx, maxy = g.bounds
        n = int(g.area / 60)
        for i in range(n):
            x = minx + (h32(f'w{i}{minx}') % 10000) / 10000 * (maxx - minx)
            y = miny + (h32(f'v{i}{miny}') % 10000) / 10000 * (maxy - miny)
            if g.contains(shapely.Point(x, y)): trees.append([round(x, 1), round(y, 1)])
    elif g.geom_type == 'Point' and r['class'] in ('tree',):
        trees.append([round(g.x, 1), round(g.y, 1)])
    elif g.geom_type == 'LineString' and r['class'] == 'tree_row':
        L = g.length
        for d in range(0, int(L), 8):
            p = g.interpolate(d); trees.append([round(p.x, 1), round(p.y, 1)])

# ---------------- water ----------------
for r in read('water'):
    g = r['geom']
    if r['subtype'] == 'physical': continue  # bays are labels / outlines
    if g.geom_type in ('Polygon', 'MultiPolygon'):
        fill_poly(g.intersection(clip), M['WATER'])
    elif g.geom_type == 'LineString' and r['subtype'] == 'river':
        draw_line(list(g.coords), 6, M['WATER'])

# ---------------- roads ----------------
ROADW = {'motorway': 15, 'trunk': 13, 'primary': 12, 'secondary': 11, 'tertiary': 9, 'residential': 7,
         'unclassified': 7, 'living_street': 6, 'service': 4.5, 'unknown': 6, 'pedestrian': 6,
         'footway': 2.5, 'cycleway': 2.6, 'path': 2, 'steps': 2.5, 'track': 3, 'bridleway': 2}
CAR = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'unknown', 'service'}
SIDEWALKED = {'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'unknown'}

segs = read('segment')
rails = [s for s in segs if s['subtype'] == 'rail']
roads = [s for s in segs if s['subtype'] == 'road' and s['class'] in ROADW]


def oneway(s):
    s = s.get('seg', s)
    ar = s.get('access_restrictions') or []
    for a in ar:
        w = a.get('when') or {}
        if a.get('access_type') == 'denied' and w.get('heading') and not w.get('vehicle') and not w.get('using') \
                and not w.get('during') and a.get('between') is None:
            modes = w.get('mode')
            if modes and not any(m in ('motor_vehicle', 'car', 'vehicle') for m in modes): continue
            return 1 if w['heading'] == 'backward' else -1
    return 0

def is_bridge(s):
    for f in s.get('road_flags') or []:
        if 'is_bridge' in (f.get('values') or []): return True
    for l in s.get('level_rules') or []:
        if (l.get('value') or 0) > 0: return True
    return False

def is_tunnel(s):
    for f in s.get('road_flags') or []:
        if 'is_tunnel' in (f.get('values') or []): return True
    for l in s.get('level_rules') or []:
        if (l.get('value') or 0) < 0 and l.get('between') is None: return True
    return False

roads = [s for s in roads if not is_tunnel(s)]

# ---- bridges: cut each segment into ground pieces and elevated (bridge) pieces using the
# Overture road_flags/rail_flags is_bridge ranges and positive level_rules. Bridge pieces are not
# painted into the ground grid; they become decks the game draws and drives on at height.
from shapely.ops import substring
def bridge_ranges(s):
    rs = []
    for f in (s.get('road_flags') or []) + (s.get('rail_flags') or []):
        if 'is_bridge' in (f.get('values') or []):
            b = f.get('between') or [0, 1]; rs.append([b[0], b[1], 1])
    for l in s.get('level_rules') or []:
        v = l.get('value') or 0
        if v > 0:
            b = l.get('between') or [0, 1]
            for r in rs:
                if r[0] < b[1] and b[0] < r[1]: r[2] = max(r[2], v)
            if not any(r[0] < b[1] and b[0] < r[1] for r in rs): rs.append([b[0], b[1], v])
    rs.sort()
    out = []
    for r in rs:
        if out and r[0] <= out[-1][1] + 1e-6: out[-1][1] = max(out[-1][1], r[1]); out[-1][2] = max(out[-1][2], r[2])
        else: out.append(list(r))
    return out

EXT = 40  # metres of approach ramp (embankment) taken from the road on each side of a bridge
def split_pieces(s):
    g = s['geom']; L = g.length; rs = bridge_ranges(s)
    if not rs or L < 1: return [(g, 0, (0, 0))]
    # widen each bridge range by the approach ramps, never past the neighbouring bridge or the segment end
    # junctions along the segment (other roads join there): a ramp never runs past one, so a road
    # that branches off just before a bridge stays clear of its embankment
    conn = sorted(c.get('at') or 0.0 for c in (s.get('connectors') or []) if 1e-6 < (c.get('at') or 0.0) < 1 - 1e-6)
    ws = []
    for i, (a, b, lv) in enumerate(rs):
        lo = rs[i - 1][1] if i else 0.0; hi = rs[i + 1][0] if i + 1 < len(rs) else 1.0
        lo = max([lo] + [c for c in conn if c < a - 1e-6]); hi = min([hi] + [c for c in conn if c > b + 1e-6])
        ea = min((a - lo) * L / (2 if i else 1), EXT); eb = min((hi - b) * L / (2 if i + 1 < len(rs) else 1), EXT)
        ws.append([a - ea / L, b + eb / L, lv, ea, eb])
    out = []; t = 0.0
    for a, b, lv, ea, eb in ws:
        if a * L - t * L > 0.5: out.append((substring(g, t, a, normalized=True), 0, (0, 0)))
        if (b - a) * L > 0.5: out.append((substring(g, max(a, t), b, normalized=True), lv, (ea, eb)))
        t = b
    if (1 - t) * L > 0.5: out.append((substring(g, t, 1, normalized=True), 0, (0, 0)))
    return [(pg, lv, ex) for pg, lv, ex in out if pg.geom_type == 'LineString' and len(pg.coords) > 1]

def piece_rows(rows):
    res = []
    for s in rows:
        for pg, lv, ex in split_pieces(s):
            r = dict(s); r['geom'] = pg; r['lv'] = lv; r['seg'] = s; r['ext'] = ex; res.append(r)
    return res

all_roads = piece_rows(roads)
all_rails = piece_rows(rails)

# ---- join bridge structures: real interchanges (Emausmotet, Rocklundamotet...) sit on embankments, but
# the data only flags the spans. Ground road stretches of <= 100 m that link two bridge ends are raised
# too (a roundabout stays up all the way round), and roads joining a raised junction get a ramp.
import heapq
nk = lambda p: (round(p[0] * 2), round(p[1] * 2))
def elev_ends(pieces):
    c = collections.Counter()
    for r in pieces:
        if r['lv']: cs = r['geom'].coords; c[nk(cs[0])] += 1; c[nk(cs[-1])] += 1
    return c
car_pieces = [r for r in all_roads if r['class'] in CAR]
adjn = collections.defaultdict(list)
for i, r in enumerate(car_pieces):
    if r['lv']: continue
    cs = r['geom'].coords; a, b = nk(cs[0]), nk(cs[-1]); L = r['geom'].length
    adjn[a].append((b, L, i)); adjn[b].append((a, L, i))
ec = elev_ends(car_pieces)
pname = lambda r: ((r.get('names') or {}).get('primary') if r.get('names') else None)
endname = {}
for r in car_pieces:
    if r['lv']:
        cs = r['geom'].coords
        for e in (nk(cs[0]), nk(cs[-1])): endname[e] = pname(r)
raised = 0
for src in [k for k, n in ec.items() if n == 1]:
    sname = endname.get(src)
    dist = {src: 0}; prev = {}; hq = [(0, src)]; hit = None
    while hq:
        d, u = heapq.heappop(hq)
        if d > dist.get(u, 1e9): continue
        if u != src and ec.get(u, 0): hit = u; break
        for v, L, i in adjn[u]:
            nd = d + L
            # a whole interchange ring stays up: up to 300 m along pieces named like the bridge itself
            lim = 300 if sname and pname(car_pieces[i]) == sname else 100
            if nd <= lim and nd < dist.get(v, 1e9): dist[v] = nd; prev[v] = (u, i); heapq.heappush(hq, (nd, v))
    if hit is None or hit == src: continue
    u = hit
    while u != src:
        u0, i = prev[u]
        if not car_pieces[i]['lv']: car_pieces[i]['lv'] = 1; car_pieces[i]['ext'] = (0, 0); raised += 1
        u = u0
# ramps for any road (cars or feet) that meets a raised junction
ec = elev_ends(all_roads)
newp = []; ramps = 0
for r in all_roads:
    if r['lv'] or r['class'] not in ROADW: newp.append(r); continue
    g = r['geom']; L = g.length; cs = g.coords
    up0 = ec.get(nk(cs[0]), 0) >= 2; up1 = ec.get(nk(cs[-1]), 0) >= 2
    if not (up0 or up1): newp.append(r); continue
    RL = 46.0
    if up0 and up1 or L <= RL * 1.2:
        q = dict(r); q['lv'] = 1; q['ext'] = (0 if up0 else L / 2, 0 if up1 else L / 2); newp.append(q); ramps += 1; continue
    if up0:
        q = dict(r); q['geom'] = substring(g, 0, RL); q['lv'] = 1; q['ext'] = (0, RL)
        rest = dict(r); rest['geom'] = substring(g, RL, L)
    else:
        q = dict(r); q['geom'] = substring(g, L - RL, L); q['lv'] = 1; q['ext'] = (RL, 0)
        rest = dict(r); rest['geom'] = substring(g, 0, L - RL)
    newp += [q, rest]; ramps += 1
all_roads = newp
print('raised connectors', raised, 'junction ramps', ramps)
if os.environ.get('DBG_AT'):
    qx, qy = map(float, os.environ['DBG_AT'].split(','))
    for r in all_roads:
        cs = r['geom'].coords
        if r['geom'].distance(shapely.Point(qx, qy)) < 4: print('DBG piece', r['class'], pname(r), 'lv', r['lv'], 'len', round(r['geom'].length), 'from', [round(v) for v in cs[0]], 'to', [round(v) for v in cs[-1]], 'conn', [round(c.get('at') or 0, 3) for c in (r.get('connectors') or [])], 'ext', r.get('ext'))
roads = [r for r in all_roads if not r['lv']]          # ground pieces: rasterised as before
rails = [r for r in all_rails if not r['lv']]
for s in rails:
    draw_line(list(s['geom'].coords), 3.2, M['RAIL'])
# sidewalks + curbs under main roads
for s in roads:
    if s['class'] in SIDEWALKED:
        draw_line(list(s['geom'].coords), ROADW[s['class']] + 5.5, M['SIDEWALK'])
for s in roads:
    if s['class'] in SIDEWALKED:
        draw_line(list(s['geom'].coords), ROADW[s['class']] + 1.0, M['CURB'])
PATHMAT = {'footway': 'FOOTWAY', 'path': 'FOOTWAY', 'steps': 'FOOTWAY', 'track': 'DIRT', 'bridleway': 'DIRT',
           'cycleway': 'CYCLEWAY', 'pedestrian': 'PLAZA'}
for s in sorted(roads, key=lambda s: (is_bridge(s), ROADW[s['class']])):
    if s['class'] in PATHMAT:
        draw_line(list(s['geom'].coords), ROADW[s['class']], M[PATHMAT[s['class']]])
for s in sorted(roads, key=lambda s: (is_bridge(s), ROADW[s['class']])):
    if s['class'] in CAR:
        draw_line(list(s['geom'].coords), ROADW[s['class']], M['ROAD'])

# dashed centre markings on wide roads
pix = img.load()
for s in roads:
    if s['class'] in CAR and ROADW[s['class']] >= 9:
        g = s['geom']; L = g.length
        d = 4.0
        while d < L - 4:
            for k in range(0, 6):
                p = g.interpolate(d + k * 0.5)
                x, y = int(p.x / CELL), int(p.y / CELL)
                if 0 <= x < GW and 0 <= y < GH and pix[x, y] == M['ROAD']:
                    pix[x, y] = M['MARK']
            d += 9.0

# zebra crossings where footways cross car roads
car_lines = shapely.STRtree([s['geom'] for s in roads if s['class'] in CAR and s['class'] != 'service'])
car_geoms = [s['geom'] for s in roads if s['class'] in CAR and s['class'] != 'service']
crossings = 0
for s in roads:
    if s['class'] not in ('footway', 'path', 'cycleway'): continue
    for idx in car_lines.query(s['geom']):
        inter = s['geom'].intersection(car_geoms[idx])
        pts = [inter] if inter.geom_type == 'Point' else (list(inter.geoms) if hasattr(inter, 'geoms') else [])
        for p in pts:
            if p.geom_type != 'Point': continue
            # direction of the car road at the crossing
            rg = car_geoms[idx]; d = rg.project(p)
            a = rg.interpolate(max(0, d - 1)); b = rg.interpolate(min(rg.length, d + 1))
            dx, dy = b.x - a.x, b.y - a.y; n = math.hypot(dx, dy) or 1; dx, dy = dx / n, dy / n
            for w in range(-14, 15):
                if (w // 2) % 2: continue
                for t in range(-4, 5):
                    x = p.x + dx * t * 0.5 - dy * w * 0.5
                    y = p.y + dy * t * 0.5 + dx * w * 0.5
                    cx, cy = int(x / CELL), int(y / CELL)
                    if 0 <= cx < GW and 0 <= cy < GH and pix[cx, cy] in (M['ROAD'], M['MARK']):
                        pix[cx, cy] = M['CROSSING']
            crossings += 1
print('crossings', crossings)

# ---------------- buildings ----------------
ROOFS = ['#4a4c55', '#5b3d36', '#6e4a3c', '#3c4650', '#56585e', '#7a6a5a', '#41403f', '#64707a', '#7b4b3a', '#5f5348']
buildings = []
# buildings that sit across a drivable road (bad footprints, arcades, mismatched sources) are left out
_rb = [s['geom'].buffer(ROADW[s['class']] * 0.3, cap_style=2) for s in roads if s['class'] in CAR and s['class'] != 'service']
_rtree = shapely.STRtree(_rb)
_rb2 = [s['geom'].buffer(ROADW[s['class']] * 0.55, cap_style=2) for s in roads if s['class'] in CAR and s['class'] != 'service']
_rl = [s['geom'] for s in roads if s['class'] in CAR and s['class'] != 'service']
def through(i, g):   # the road enters and leaves the building (not a dead end inside it)
    d = _rl[i].difference(g)
    return not d.is_empty and len(getattr(d, 'geoms', [d])) >= 2
dropped = carved = 0
def blocks_road(g):
    hit = 0.0
    for i in _rtree.query(g):
        hit += g.intersection(_rb[i]).area
        if hit > 6 and (hit > 0.08 * g.area or hit > 25): return True
    return False
for r in read('building'):
    if r.get('is_underground'): continue
    if r['class'] == 'roof': continue
    g = r['geom'].intersection(clip)
    if g.is_empty: continue
    polys0 = list(g.geoms) if hasattr(g, 'geoms') else [g]
    polys = []
    for g in polys0:
        if g.geom_type != 'Polygon' or g.area < 6: continue
        if blocks_road(g):
            if g.area < 600:          # small building on the road: leave it out
                dropped += 1
                if os.environ.get("DBG_DROP"): print("DROP", round(g.centroid.x), round(g.centroid.y), round(g.area), r["class"], (r.get("names") or {}).get("primary"))
                continue
            # large building: cut a passage where the road runs through it
            ths = [i for i in _rtree.query(g) if through(i, g)]
            if not ths: polys.append(g); continue
            cut = shapely.union_all([_rb2[i] for i in ths])
            g2 = g.difference(cut); carved += 1
            if os.environ.get("DBG_DROP"): print("CARVE", round(g.centroid.x), round(g.centroid.y), round(g.area), round(g2.area), (r.get("names") or {}).get("primary"))
            polys += [p for p in (list(g2.geoms) if hasattr(g2, 'geoms') else [g2]) if p.geom_type == 'Polygon' and p.area >= 20]
        else: polys.append(g)
    for g in polys:
        fill_poly(g, M['BUILDING'])
        g = g.simplify(0.35, preserve_topology=True)
        area = g.area
        hh = h32(r['id'])
        if r.get('height'):
            h = float(r['height'])
        elif r.get('num_floors'):
            h = r['num_floors'] * 3.1 + 1.5
        else:
            c = g.centroid
            # older core around Stora torget is 3-5 storeys, newer blocks a bit taller
            dcore = math.hypot(c.x - 1050, c.y - 1150)
            if area < 45: h = 3 + (hh % 3)
            elif r['class'] in ('garages', 'garage', 'shed', 'carport'): h = 3
            elif r['class'] in ('detached', 'house', 'semidetached_house'): h = 7
            elif area < 150: h = 6 + (hh % 7)
            else:
                floors = 3 + (hh % 3) + (1 if dcore < 700 else 0) + (1 if area > 1500 else 0)
                h = floors * 3.1 + 1
        name0 = (r['names'] or {}).get('primary') if r.get('names') else None
        LANDMARK = {'Skrapan': 89, 'Skatteskrapan': 66, 'Comfort Hotel': 40}
        if name0 in LANDMARK: h = LANDMARK[name0]
        h = max(3, min(h, 90))
        cls = r['class'] or ''
        roof = r.get('roof_color') or ROOFS[hh % len(ROOFS)]
        if cls == 'church': roof = '#4f7f6c'
        rings = [[round(v, 2) for p in g.exterior.coords[:-1] for v in p]]
        for hole in g.interiors:
            rings.append([round(v, 2) for p in hole.coords[:-1] for v in p])
        name = (r['names'] or {}).get('primary') if r.get('names') else None
        b = {'r': rings, 'h': round(h, 1), 'c': roof, 'k': cls}
        if name: b['n'] = name
        buildings.append(b)
print('buildings', len(buildings), 'dropped over roads', dropped, 'carved', carved)

# ---------------- graphs ----------------
def build_graph(segs_, classes, want_oneway):
    key = {}
    nodes = []
    adj = []
    def nid(p):
        k = (round(p[0] * 2), round(p[1] * 2))
        if k not in key:
            key[k] = len(nodes); nodes.append([round(p[0], 1), round(p[1], 1)]); adj.append({})
        return key[k]
    for s in segs_:
        if s['class'] not in classes: continue
        ow = oneway(s) if want_oneway else 0
        cs = list(s['geom'].coords)
        w = ROADW[s['class']]
        # stay on the map: roads that run off the edge are cut there
        inside = [6 < p[0] < WIDTH_M - 6 and 6 < p[1] < HEIGHT_M - 6 for p in cs]
        if not any(inside): continue
        ids = [nid(p) if ok else -1 for p, ok in zip(cs, inside)]
        for a, b in zip(ids, ids[1:]):
            if a < 0 or b < 0: continue
            if a == b: continue
            if ow >= 0: adj[a][b] = w
            if ow <= 0: adj[b][a] = w
    # one-way carriageways (the E18) that run off the map: turn round at the edge onto the
    # opposite carriageway instead of dead-ending
    if want_oneway:
        indeg = [0] * len(nodes)
        for nb in adj:
            for b in nb: indeg[b] += 1
        sinks = [i for i in range(len(nodes)) if not adj[i] and indeg[i]]
        edge = lambda p: p[0] < 40 or p[1] < 40 or p[0] > WIDTH_M - 40 or p[1] > HEIGHT_M - 40
        srcs = [i for i in range(len(nodes)) if adj[i] and not indeg[i]]
        uturns = 0
        for a_ in sinks:
            ax, ay = nodes[a_]; best_, bd_ = None, (120.0 if edge(nodes[a_]) else 45.0)
            for b_ in srcs:
                d_ = math.hypot(nodes[b_][0] - ax, nodes[b_][1] - ay)
                if 4 < d_ < bd_ and (edge(nodes[a_]) == edge(nodes[b_])): bd_, best_ = d_, b_
            if best_ is not None: adj[a_][best_] = 7; uturns += 1
        print('edge u-turns', uturns)
        if os.environ.get('DBG_TW'): print('SINKS', [nodes[i] for i in sinks if nodes[i][0] > 4500]); print('SRCS', [nodes[i] for i in srcs if nodes[i][0] > 4500])
    # one-way data can create pockets you can enter but never leave: make roads outside the
    # largest strongly connected component two-way
    if want_oneway:
        n = len(nodes)
        order, vis = [], [False] * n
        for s0 in range(n):
            if vis[s0]: continue
            vis[s0] = True; st = [(s0, iter(adj[s0]))]
            while st:
                v, it = st[-1]
                nxt = next(it, None)
                if nxt is None: order.append(v); st.pop()
                elif not vis[nxt]: vis[nxt] = True; st.append((nxt, iter(adj[nxt])))
        radj_ = [[] for _ in range(n)]
        for a_, nb in enumerate(adj):
            for b_ in nb: radj_[b_].append(a_)
        comp = [-1] * n; sizes = []
        for s0 in reversed(order):
            if comp[s0] >= 0: continue
            c_ = len(sizes); comp[s0] = c_; st = [s0]; sz = 0
            while st:
                v = st.pop(); sz += 1
                for m_ in radj_[v]:
                    if comp[m_] < 0: comp[m_] = c_; st.append(m_)
            sizes.append(sz)
        big = max(range(len(sizes)), key=lambda i: sizes[i])
        fixed = 0
        for a_ in range(n):
            for b_, w_ in list(adj[a_].items()):
                if (comp[a_] != big or comp[b_] != big) and a_ not in adj[b_]:
                    adj[b_][a_] = w_; fixed += 1
                    if os.environ.get('DBG_TW') and w_ >= 15: print('TW', nodes[a_], nodes[b_])
        print('two-way fixes', fixed)
    # keep largest weakly connected component
    und = collections.defaultdict(set)
    for a, nb in enumerate(adj):
        for b in nb: und[a].add(b); und[b].add(a)
    seen = {}; best = None
    for st in range(len(nodes)):
        if st in seen: continue
        comp = [st]; seen[st] = st; q = [st]
        while q:
            n = q.pop()
            for m in und[n]:
                if m not in seen: seen[m] = st; comp.append(m); q.append(m)
        if best is None or len(comp) > len(best): best = comp
    keep = sorted(best); remap = {o: i for i, o in enumerate(keep)}
    N = [nodes[o] for o in keep]
    A = [[[remap[b], w] for b, w in adj[o].items() if b in remap] for o in keep]
    return {'nodes': [v for n in N for v in n], 'adj': A}

car_graph = build_graph(all_roads, CAR - {'service'}, True)
ped_graph = build_graph(all_roads, set(ROADW) - {'motorway', 'service', 'steps'}, False)
print('car graph', len(car_graph['adj']), 'ped graph', len(ped_graph['adj']))

# ---------------- street lamps ----------------
lamps = []
for s in roads:
    if s['class'] not in SIDEWALKED and s['class'] not in ('pedestrian', 'footway'): continue
    g = s['geom']; L = g.length
    off = ROADW[s['class']] / 2 + 1.6 if s['class'] in SIDEWALKED else 1.5
    spacing = 28 if s['class'] in SIDEWALKED else 22
    d = (h32(s['id']) % 10) + 5; side = 1
    while d < L:
        a = g.interpolate(d); b = g.interpolate(min(L, d + 0.5))
        dx, dy = b.x - a.x, b.y - a.y; n = math.hypot(dx, dy) or 1
        x, y = a.x - dy / n * off * side, a.y + dx / n * off * side
        cx, cy = int(x / CELL), int(y / CELL)
        if 0 <= cx < GW and 0 <= cy < GH and pix[cx, cy] in (M['SIDEWALK'], M['PLAZA'], M['FOOTWAY'], M['PAVING'], M['GRASS'], M['PARK']):
            lamps.append([round(x, 1), round(y, 1)])
        d += spacing; side = -side
print('lamps', len(lamps))

# ---------------- bridge decks ----------------
# Each bridge piece becomes a deck polyline with a height per vertex. Ends that join the ground ramp
# down to 0 m; ends that continue into another bridge piece stay up. Height: ~6.5 m per level where a
# road or railway passes underneath, otherwise ~4 m (rivers, paths), lower for tiny spans.
under_geoms = [r['geom'] for r in roads if r['class'] in CAR] + [r['geom'] for r in rails]
under_tree = shapely.STRtree(under_geoms)
FOOTC = {'footway', 'path', 'steps', 'cycleway', 'pedestrian', 'track', 'bridleway'}
bpieces = [r for r in all_roads if r['lv']] + [dict(r, **{'class': '_rail'}) for r in all_rails if r['lv']]
endk = lambda p: (round(p[0] * 2), round(p[1] * 2))
ends = collections.Counter()
for r in bpieces:
    cs = r['geom'].coords; ends[(endk(cs[0]), r['class'] == '_rail')] += 1; ends[(endk(cs[-1]), r['class'] == '_rail')] += 1
# pieces that join end to end form one structure and share its height
par = list(range(len(bpieces)))
def find(i):
    while par[i] != i: par[i] = par[par[i]]; i = par[i]
    return i
byend = collections.defaultdict(list)
for i, r in enumerate(bpieces):
    cs = r['geom'].coords
    for e in (endk(cs[0]), endk(cs[-1])): byend[(e, r['class'] == '_rail')].append(i)
for lst in byend.values():
    for j in lst[1:]: par[find(j)] = find(lst[0])
def piece_h(r):
    g = r['geom']
    over = any(g.crosses(under_geoms[i]) for i in under_tree.query(g))
    return (6.5 if over else 4.0) * r['lv'], over
clH = collections.defaultdict(float); clOver = collections.defaultdict(bool); clLen = collections.defaultdict(float)
for i, r in enumerate(bpieces):
    h, o = piece_h(r); c = find(i); clH[c] = max(clH[c], h); clOver[c] |= o; clLen[c] += r['geom'].length
# Heights are solved over the whole raised network, not piece by piece, so every structure lands
# on the ground wherever a ground road joins it and nothing ends in mid-air:
#  - a deck node where a ground road of its kind joins (or a loose end) is pinned to 0 m
#  - elsewhere the deck rises at most RAMP_GRADE per metre of travel along the network from the
#    nearest pinned node, up to the structure's height H
# Car decks only land where a car road joins (a footpath meeting a roundabout does not pull it down).
RAMP_GRADE = 0.16
def netkind(r):
    if r['class'] == '_rail': return 'rail'
    return 'foot' if r['class'] in FOOTC else 'car'
groundN = {'car': set(), 'foot': set(), 'rail': set()}
for r in roads:
    cs = r['geom'].coords
    for e in (endk(cs[0]), endk(cs[-1])):
        if r['class'] in CAR: groundN['car'].add(e); groundN['foot'].add(e)
        elif r['class'] in ROADW: groundN['foot'].add(e)
for r in rails:
    cs = r['geom'].coords
    for e in (endk(cs[0]), endk(cs[-1])): groundN['rail'].add(e)
nadj = collections.defaultdict(list)   # (kind, node) -> [(kind, other node, length)]
ndeg = collections.Counter()
for r in bpieces:
    k = netkind(r); cs = r['geom'].coords; a, b = (k, endk(cs[0])), (k, endk(cs[-1])); L = r['geom'].length
    nadj[a].append((b, L)); nadj[b].append((a, L)); ndeg[a] += 1; ndeg[b] += 1
# foot decks that share a node with car decks (sidewalks along a raised road) follow the car deck
for (k, e) in list(nadj):
    if k == 'foot' and ('car', e) in nadj: nadj[(k, e)].append((('car', e), 0.0)); nadj[('car', e)].append(((k, e), 0.0))
# junctions (3+ deck ends meet) get a flat plateau so roads that split there stay level with each other
PLAT = 8.0
plat = lambda node: PLAT if len([1 for v, L in nadj[node] if L > 0]) >= 3 else 0.0
D = {}
hq = []
for node in nadj:
    k, e = node
    if e in groundN[k] or len(nadj[node]) == 1:   # a ground road joins here, or a loose end
        D[node] = 0.0; hq.append((0.0, node))
heapq.heapify(hq)
while hq:
    d, u = heapq.heappop(hq)
    if d > D.get(u, 1e18): continue
    for v, L in nadj[u]:
        nd = d + (max(0.0, L - plat(u) - plat(v)) if L > 0 else 0.0)
        if nd < D.get(v, 1e18): D[v] = nd; heapq.heappush(hq, (nd, v))
decks = []
low_cross = 0
for bi, r in enumerate(bpieces):
    g = r['geom']; L = g.length
    rail = r['class'] == '_rail'
    if not g.intersects(clip): continue
    k = netkind(r); cs = list(g.coords)
    na, nb = (k, endk(cs[0])), (k, endk(cs[-1]))
    da, db = D.get(na, 0.0), D.get(nb, 0.0)
    pa, pb = (plat(na), plat(nb)) if L > plat(na) + plat(nb) + 2 else (0.0, 0.0)
    zat = lambda d: min(H, RAMP_GRADE * min(da + max(0.0, d - pa), db + max(0.0, L - d - pb)))
    cl = find(bi); H = clH[cl]
    if not clOver[cl]: H = min(H, max(1.2, clLen[cl] * 0.12))
    n = max(1, int(math.ceil(L / 4)))
    pts, zs = [], []
    for i in range(n + 1):
        d = L * i / n; q = g.interpolate(d)
        z = zat(d)
        pts += [round(q.x, 2), round(q.y, 2)]; zs.append(round(z, 2))
    if clOver[cl] and k != 'foot':
        for j in under_tree.query(g):
            x = g.intersection(under_geoms[j])
            if x.is_empty or x.geom_type != 'Point': continue
            dd = g.project(x)
            if zat(dd) < 4.5: low_cross += 1
    if rail: hw, sw, kk = 2.4, 0, 2
    else:
        c = r['class']; hw = ROADW[c] / 2
        sw = 2.2 if c in SIDEWALKED else 0
        kk = 1 if c in FOOTC else 0
    dk = {'p': pts, 'z': zs, 'w': hw, 's': sw, 'k': kk}
    if not rail:
        dk['c'] = r['class']
        nm = (r['names'] or {}).get('primary') if r.get('names') else None
        if nm: dk['n'] = nm
    decks.append(dk)
print('deck crossings over a road/rail that end up below 4.5 m:', low_cross)
print('decks', len(decks), 'over roads/rails', sum(1 for d in decks if max(d['z']) >= 6))

# ---------------- terrain (Copernicus GLO-30) ----------------
# The DEM is a surface model (it includes roofs and tree tops), so take a low percentile over ~120 m
# to find the ground, pin water to the lake level, then smooth. Resampled to an 8 m grid, 0.25 m steps.
ECELL = 8
elev = None
try:
    import numpy as np
    dem = np.load(f'{RAW}/dem.npy'); dj = json.load(open(f'{RAW}/dem.json'))
    from numpy.lib.stride_tricks import sliding_window_view as swv
    def blur(a, sg):
        r = int(sg * 3); x = np.arange(-r, r + 1); kk = np.exp(-x * x / (2 * sg * sg)); kk /= kk.sum()
        a = np.pad(a, r, mode='edge')
        a = np.apply_along_axis(lambda v: np.convolve(v, kk, 'valid'), 0, a)
        return np.apply_along_axis(lambda v: np.convolve(v, kk, 'valid'), 1, a)
    pad = np.pad(dem, 2, mode='edge')
    ground = np.percentile(swv(pad, (5, 5)), 20, axis=(2, 3)).astype(np.float32)
    EW, EH = int(math.ceil(WIDTH_M / ECELL)) + 1, int(math.ceil(HEIGHT_M / ECELL)) + 1
    xs = np.arange(EW) * ECELL; ys = np.arange(EH) * ECELL
    lon = BBOX[0] + xs / MX; lat = BBOX[3] - ys / MY
    fi = (lon - dj['lon0']) / dj['dlon'] - 0.5; fj = (lat - dj['lat0']) / dj['dlat'] - 0.5
    FI, FJ = np.meshgrid(fi, fj)
    i0 = np.clip(np.floor(FI).astype(int), 0, dem.shape[1] - 2); j0 = np.clip(np.floor(FJ).astype(int), 0, dem.shape[0] - 2)
    tx_ = np.clip(FI - i0, 0, 1); ty_ = np.clip(FJ - j0, 0, 1)
    e = (ground[j0, i0] * (1 - tx_) * (1 - ty_) + ground[j0, i0 + 1] * tx_ * (1 - ty_) +
         ground[j0 + 1, i0] * (1 - tx_) * ty_ + ground[j0 + 1, i0 + 1] * tx_ * ty_)
    # water fraction per elevation cell from the material grid
    g8 = np.asarray(img)
    wf = np.zeros((EH, EW), np.float32)
    s16 = ECELL * 2
    Hc_, Wc_ = (GH // s16) * s16, (GW // s16) * s16
    wsub = (g8[:Hc_, :Wc_] == M['WATER']).reshape(Hc_ // s16, s16, Wc_ // s16, s16).mean(axis=(1, 3))
    wf[:wsub.shape[0], :wsub.shape[1]] = wsub
    WL = 0.7  # Mälaren
    lake = (wf > 0.4) & (e < 8)   # Mälaren and the low river; inland ponds keep their own level
    e = np.where(lake, WL, np.maximum(e, WL))
    e = blur(e, 2.2)
    e = np.where(lake, np.minimum(e, WL), e)
    e = blur(e, 0.8)
    q = np.clip(np.round(e * 4), 0, 255).astype(np.uint8)
    import base64
    elev = {'cell': ECELL, 'w': EW, 'h': EH, 'scale': 0.25, 'data': base64.b64encode(q.tobytes()).decode()}
    print('terrain', EW, EH, 'range', round(float(e.min()), 1), round(float(e.max()), 1))
    Image.fromarray(np.clip(e * 4, 0, 255).astype(np.uint8)).save(f'{RAW}/terrain.png')
except FileNotFoundError:
    print('no data-raw/dem.npy: run tools/fetch_dem.py for terrain heights')

# road polylines for street names / minimap / parked cars
road_out = []
CLS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street',
       'service', 'unknown', 'pedestrian', 'footway', 'cycleway', 'path', 'steps', 'track', 'bridleway']
for s in all_roads:
    n = (s['names'] or {}).get('primary') if s.get('names') else None
    ro = {'c': CLS.index(s['class']), 'n': n or '', 'p': [round(v, 1) for p in s['geom'].coords for v in p]}
    if s['lv']: ro['b'] = 1
    road_out.append(ro)
rail_out = [[round(v, 1) for p in s['geom'].coords for v in p] for s in rails]

# filter trees that sit on roads/buildings
trees = [t for t in trees if 0 <= t[0] < WIDTH_M and 0 <= t[1] < HEIGHT_M and
         pix[int(t[0] / CELL), int(t[1] / CELL)] in (M['GRASS'], M['PARK'], M['FOREST'], M['PLAZA'], M['SIDEWALK'], M['PAVING'], M['SAND'])]

spawn = spawn_xy or proj(16.5436, 59.6104)  # Stora torget
meta = {'cell': CELL, 'w': GW, 'h': GH, 'widthM': round(WIDTH_M, 1), 'heightM': round(HEIGHT_M, 1),
        'bbox': BBOX, 'materials': M, 'spawn': [round(spawn[0], 1), round(spawn[1], 1)],
        'roadClasses': CLS, 'strip': 2048, 'attribution': '© OpenStreetMap contributors, Overture Maps Foundation; terrain: Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA'}
# ---------------- districts (stadsdelar) ----------------
# Overture neighbourhoods are points: the HUD names the nearest one. Squares (microhoods) with an
# outline are named when you stand on them. "Centrum" covers the old town around Stora torget.
districts, squares = [['Centrum', round(spawn[0], 1), round(spawn[1], 1)]], []
if os.path.exists(f'{RAW}/division.parquet'):
    for r in read('division'):
        n = (r.get('names') or {}).get('primary')
        if r['subtype'] != 'macrohood' or not n: continue
        c = r['geom'].centroid
        if -300 < c.x < WIDTH_M + 300 and -300 < c.y < HEIGHT_M + 300 and not any(d[0] == n for d in districts): districts.append([n, round(c.x, 1), round(c.y, 1)])
if os.path.exists(f'{RAW}/division_area.parquet'):
    for r in read('division_area'):
        n = (r.get('names') or {}).get('primary')
        if r['subtype'] != 'microhood' or not n: continue
        g = r['geom']; g = max(g.geoms, key=lambda p: p.area) if hasattr(g, 'geoms') else g
        squares.append([n, [round(v, 1) for p in g.exterior.coords[:-1] for v in p]])
print('districts', len(districts), 'squares', len(squares))
meta['districts'] = districts; meta['squares'] = squares
out = {'meta': meta, 'buildings': buildings, 'roads': road_out, 'rails': rail_out, 'carGraph': car_graph,
       'pedGraph': ped_graph, 'lamps': lamps, 'trees': trees, 'decks': decks}
if elev: out['elev'] = elev
import os; os.makedirs(OUT, exist_ok=True)
with open(f'{OUT}/map.json', 'w') as f: json.dump(out, f, separators=(',', ':'), ensure_ascii=False)
with gzip.open(f'{OUT}/map.bin.gz', 'wb', 9) as f: f.write(img.tobytes())
# browser-friendly copy: 3 grid cells packed per RGB pixel, lossless PNG, cut into horizontal strips
# so no single image exceeds mobile canvas limits (iOS: 16.7 Mpx)
import numpy as np, glob
W3 = (GW + 2) // 3
arr = np.zeros((GH, W3 * 3), np.uint8); arr[:, :GW] = np.asarray(img)
arr = arr.reshape(GH, W3, 3)
for f in glob.glob(f'{OUT}/map*.png'): os.remove(f)
STRIP = 2048
for i, y0 in enumerate(range(0, GH, STRIP)):
    Image.fromarray(arr[y0:y0 + STRIP], 'RGB').save(f'{OUT}/map-{i}.png', optimize=True)
# debug preview
pal = {0: (70, 110, 60), 1: (50, 120, 55), 2: (150, 150, 145), 3: (55, 55, 60), 4: (230, 230, 230), 5: (170, 160, 140),
       6: (120, 70, 70), 7: (40, 80, 140), 8: (200, 120, 90), 9: (90, 80, 70), 10: (60, 140, 60), 11: (30, 80, 40),
       12: (130, 100, 70), 13: (140, 140, 135), 14: (210, 190, 140), 15: (100, 100, 100), 16: (255, 255, 255), 17: (175, 165, 150)}
prev = img.resize((GW // 2, GH // 2), Image.NEAREST).convert('P')
flat = []
for i in range(256): flat += pal.get(i, (255, 0, 255))
prev.putpalette(flat); prev.convert('RGB').save(f'{RAW}/preview.png')
print('done')
