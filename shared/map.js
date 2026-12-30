// Map data access shared by server and client.
import { MAT } from './constants.js';
import { makeProps } from './props.js';
import { placeShops } from './shops.js';

export class GameMap {
  constructor(json, grid) {
    this.meta = json.meta;
    this.cell = json.meta.cell;
    this.w = json.meta.w; this.h = json.meta.h;
    this.widthM = json.meta.widthM; this.heightM = json.meta.heightM;
    this.grid = grid;
    this.buildings = json.buildings;
    this.roads = json.roads;
    this.rails = json.rails;
    this.lamps = json.lamps;
    this.trees = json.trees;
    this.carGraph = prepGraph(json.carGraph);
    this.pedGraph = prepGraph(json.pedGraph);
    // path nodes in walled-off pockets (tools/reach.mjs): never spawn people or crates there
    this.trapped = new Set(json.meta.trapped || []);
    this.spawn = json.meta.spawn;
    this.roadClasses = json.meta.roadClasses;
    const bb = json.meta.bbox; this._bb = bb;
    this._mx = 111320 * Math.cos((bb[1] + bb[3]) / 2 * Math.PI / 180);
    this.landmarks = (json.landmarks || []).map(([n, x, y]) => ({ n, x, y }));
    this.districts = (json.meta.districts || []).map(([n, x, y]) => ({ n, x, y }));
    this.squares = (json.meta.squares || []).map(([n, r]) => ({ n, r }));
    this._lv = 0; this._lvZ = 0;
    this._initElev(json.elev);
    this._initDecks(json.decks || []);
    this._indexRoads();
    this._indexBuildings();
    this.props = makeProps(this);
    this.shops = placeShops(this);
  }

  // lon/lat → map metres (same projection as tools/geo.py)
  proj(lon, lat) { return [(lon - this._bb[0]) * this._mx, (this._bb[3] - lat) * 110574]; }

  // ---- terrain height (metres above sea level, smoothed Copernicus DEM)
  _initElev(e) {
    if (!e) return;
    this._ev = typeof Buffer !== 'undefined' ? Buffer.from(e.data, 'base64') : Uint8Array.from(atob(e.data), c => c.charCodeAt(0));
    this._ew = e.w; this._eh = e.h; this._ec = e.cell; this._es = e.scale;
  }
  elev(x, y) {
    const v = this._ev; if (!v) return 0;
    let fx = x / this._ec, fy = y / this._ec;
    fx = fx < 0 ? 0 : fx > this._ew - 1.001 ? this._ew - 1.001 : fx; fy = fy < 0 ? 0 : fy > this._eh - 1.001 ? this._eh - 1.001 : fy;
    const i = fx | 0, j = fy | 0, tx = fx - i, ty = fy - j, o = j * this._ew + i, W = this._ew;
    return ((v[o] * (1 - tx) + v[o + 1] * tx) * (1 - ty) + (v[o + W] * (1 - tx) + v[o + W + 1] * tx) * ty) * this._es;
  }
  // terrain gradient (rise per metre) along x and y
  slope(x, y) { const d = 3; return [(this.elev(x + d, y) - this.elev(x - d, y)) / (2 * d), (this.elev(x, y + d) - this.elev(x, y - d)) / (2 * d)]; }

  // ---- bridge decks: polylines with a height per vertex (see tools/build_map.py)
  // Every moving thing has a level: lv 0 = on the ground, lv 1 = on a deck (with height z). Physics
  // calls enter(e) / leave() around its map queries so solid()/mat() answer for that level.
  _initDecks(D) {
    this.decks = D; const B = 8; this._dB = B;
    this._dW = Math.ceil(this.widthM / B) + 2; this._dH = Math.ceil(this.heightM / B) + 2;
    this._dMask = new Uint8Array(this._dW * this._dH); this._dCells = new Map();
    D.forEach((d, di) => {
      d.i = di; const p = d.p, r = d.w + d.s + 0.6;
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const ax = Math.min(p[k], p[k + 2]) - r, bx = Math.max(p[k], p[k + 2]) + r, ay = Math.min(p[k + 1], p[k + 3]) - r, by = Math.max(p[k + 1], p[k + 3]) + r;
        x0 = Math.min(x0, ax); y0 = Math.min(y0, ay); x1 = Math.max(x1, bx); y1 = Math.max(y1, by);
        for (let gx = Math.max(0, (ax / B) | 0); gx <= Math.min(this._dW - 1, (bx / B) | 0); gx++)
          for (let gy = Math.max(0, (ay / B) | 0); gy <= Math.min(this._dH - 1, (by / B) | 0); gy++) {
            const key = gy * this._dW + gx; this._dMask[key] = 1;
            let a = this._dCells.get(key); if (!a) this._dCells.set(key, a = []); a.push(di, k);
          }
      }
      d.bb = [x0, y0, x1, y1]; d.top = Math.max(...d.z);
    });
  }
  _dKey(x, y) { if (x < 0 || y < 0) return -1; const gx = (x / this._dB) | 0, gy = (y / this._dB) | 0; return gx < this._dW && gy < this._dH && this._dMask[gy * this._dW + gx] ? gy * this._dW + gx : -1; }
  // Fills _qLow (lowest drivable deck z here, Infinity if none), _qNear (drivable deck z closest to the
  // current entity's z, -1 if none) and _qBlock (a deck sits at head height: 1.6..2.4 m).
  _deckQ(x, y, key) {
    this._qLow = Infinity; this._qNear = -1; this._qBlock = false; this._qDeck = null;
    const a = this._dCells.get(key); if (!a) return;
    let bestDz = 3;
    for (let n = 0; n < a.length; n += 2) {
      const d = this.decks[a[n]], k = a[n + 1], p = d.p;
      const ax = p[k], ay = p[k + 1], dx = p[k + 2] - ax, dy = p[k + 3] - ay, l = dx * dx + dy * dy;
      let t = l ? ((x - ax) * dx + (y - ay) * dy) / l : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + dx * t - x, ey = ay + dy * t - y, r = d.w + d.s;
      if (ex * ex + ey * ey > r * r) continue;
      const z = d.z[k >> 1] + (d.z[(k >> 1) + 1] - d.z[k >> 1]) * t;
      if (z >= 1.6 && z < 2.4) this._qBlock = true;
      if (d.k === 2) continue; // railway decks are never walked or driven on
      if (z < this._qLow) this._qLow = z;
      const dz = Math.abs(z - this._lvZ);
      if (dz < bestDz) { bestDz = dz; this._qNear = z; this._qDeck = d; this._qEx = ex; this._qEy = ey; }
    }
  }
  enter(e) { this._lv = e.lv | 0; this._lvZ = e.z || 0; }
  leave() { this._lv = 0; this._lvZ = 0; }
  // after moving e: climb onto a deck at its low end, or step off it
  updLevel(e) {
    const key = this._dKey(e.x, e.y);
    if (key < 0) { if (e.lv) { e.lv = 0; e.z = 0; } return; }
    this._lv = e.lv | 0; this._lvZ = e.lv ? e.z || 0 : 0;
    this._deckQ(e.x, e.y, key);
    // from a painted ground road only step onto a deck that is nearly flush with it: a road that
    // runs beside or under the low end of a ramp keeps its traffic on the ground
    if (!e.lv) { if (this._qLow < (this._onRoad(e.x, e.y) ? 1.0 : 1.6)) { e.lv = 1; e.z = this._qLow; } }
    else if (this._qNear < 0) { e.lv = 0; e.z = 0; }
    // still low on a ramp, at its edge, heading off it over a ground road: that is the other branch of
    // a fork where a ramp and a ground road leave the same junction, so drop back to the ground
    else if (this._qNear >= 1.0 && this._qNear < 1.45 && e.vx !== undefined && Math.hypot(this._qEx, this._qEy) > this._qDeck.w * 0.45 &&
      -(this._qEx * e.vx + this._qEy * e.vy) > 0.3 * Math.hypot(this._qEx, this._qEy) && this._onRoad(e.x, e.y)) { e.lv = 0; e.z = 0; }
    else e.z = this._qNear;
    this._lvZ = e.z || 0;
  }
  // height of the deck an entity on level 1 stands on (for drawing)
  deckZ(x, y, near = 0) {
    const key = this._dKey(x, y); if (key < 0) return 0;
    const s = this._lvZ; this._lvZ = near; this._deckQ(x, y, key); this._lvZ = s;
    return this._qNear < 0 ? 0 : this._qNear;
  }
  // any deck over or at this point (keeps spawns off and under bridges)
  underDeck(x, y) {
    const key = this._dKey(x, y); if (key < 0) return false;
    const s = this._lvZ; this._lvZ = 0; this._deckQ(x, y, key); this._lvZ = s;
    return this._qLow < Infinity || this._qBlock;
  }
  waterAt(e) { return !e.lv && this.water(e.x, e.y); }

  mat(x, y) {
    if (this._lv) return MAT.ROAD;
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (x < 0 || y < 0 || cx >= this.w || cy >= this.h) return MAT.BUILDING;
    return this.grid[cy * this.w + cx];
  }
  matCell(cx, cy) {
    if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return MAT.BUILDING;
    return this.grid[cy * this.w + cx];
  }
  // Which part of town (stadsdel) a point is in: the nearest neighbourhood centre, and the
  // named square when standing on one.
  district(x, y) {
    let sq = null;
    for (const q of this.squares) {
      const r = q.r, n = r.length / 2; let inside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = r[2 * i], yi = r[2 * i + 1], xj = r[2 * j], yj = r[2 * j + 1];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) { sq = q.n; break; }
    }
    let best = null, bd = 1400;
    for (const d of this.districts) { const e = Math.hypot(d.x - x, d.y - y); if (e < bd) { bd = e; best = d.n; } }
    return { area: best || 'Västerås', square: sq };
  }
  landmarkNear(x, y, r = 70) {
    let best = null, bd = r;
    for (const l of this.landmarks) { const d = Math.hypot(l.x - x, l.y - y); if (d < bd) { bd = d; best = l; } }
    return best;
  }
  solid(x, y) {
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    const g = x < 0 || y < 0 || cx >= this.w || cy >= this.h || this.grid[cy * this.w + cx] === MAT.BUILDING;
    const key = this._dKey(x, y);
    if (this._lv) { // on a deck: everything off the deck is a railing once we are up
      if (key < 0) return this._lvZ >= 1.6 || g;
      this._deckQ(x, y, key);
      return this._qNear < 0 ? (this._lvZ >= 1.6 || g) : false;
    }
    if (key < 0) return g;
    this._deckQ(x, y, key);
    return (this._qBlock && !this._onRoad(x, y)) || g; // ground roads always pass under
  }
  _onRoad(x, y) {
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return false;
    const m = this.grid[cy * this.w + cx]; // roads and the pavements and kerbs along them
    return m === MAT.ROAD || m === MAT.MARK || m === MAT.CROSSING || m === MAT.SIDEWALK || m === MAT.CURB;
  }
  water(x, y) { return this.mat(x, y) === MAT.WATER; }
  isRoad(x, y) { const m = this.mat(x, y); return m === MAT.ROAD || m === MAT.MARK || m === MAT.CROSSING; }

  // Outward normal of solid area near (x,y).
  normal(x, y) {
    const d = this.cell * 1.5;
    let nx = 0, ny = 0;
    for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) {
      if (!ox && !oy) continue;
      if (this.solid(x + ox * d * 0.5, y + oy * d * 0.5)) { nx -= ox; ny -= oy; }
    }
    const l = Math.hypot(nx, ny);
    return l ? [nx / l, ny / l] : null;
  }

  // Line of sight: returns distance to first solid hit, or len.
  // Bullet raycast. Buildings always stop a bullet. Up on a deck (lv 1) nothing else does: the
  // shot flies over railings and the low ground beside. On the ground a bridge only stops it where
  // its slab is a wall right at gun height (about 1.7-2.5 m up, within the carriageway itself):
  // low ramps are shot over and higher bridges are shot under.
  shotcast(x, y, dx, dy, len, lv = 0) {
    const step = this.cell * 0.5;
    for (let t = 0; t < len; t += step) {
      const px = x + dx * t, py = y + dy * t, cx = (px / this.cell) | 0, cy = (py / this.cell) | 0;
      if (px < 0 || py < 0 || cx >= this.w || cy >= this.h || this.grid[cy * this.w + cx] === MAT.BUILDING) return t;
      if (lv) continue;
      const key = this._dKey(px, py); if (key < 0) continue;
      const a = this._dCells.get(key); if (!a) continue;
      for (let n = 0; n < a.length; n += 2) {
        const d = this.decks[a[n]], k = a[n + 1], p = d.p;
        const ax = p[k], ay = p[k + 1], ex0 = p[k + 2] - ax, ey0 = p[k + 3] - ay, l = ex0 * ex0 + ey0 * ey0;
        let u = l ? ((px - ax) * ex0 + (py - ay) * ey0) / l : 0; u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = ax + ex0 * u - px, ey = ay + ey0 * u - py;
        if (ex * ex + ey * ey > d.w * d.w) continue;
        const z = d.z[k >> 1] + (d.z[(k >> 1) + 1] - d.z[k >> 1]) * u;
        if (z >= 1.7 && z < 2.4 && !this._onRoad(px, py)) return t;
      }
    }
    return len;
  }
  raycast(x, y, dx, dy, len) {
    const step = this.cell * 0.5;
    for (let t = 0; t < len; t += step) if (this.solid(x + dx * t, y + dy * t)) return t;
    return len;
  }

  _indexRoads() {
    this.roadBucket = new Map();
    const B = 40;
    this.roads.forEach((r, i) => {
      const p = r.p;
      for (let k = 0; k < p.length; k += 2) {
        const key = ((p[k] / B) | 0) + ',' + ((p[k + 1] / B) | 0);
        let a = this.roadBucket.get(key); if (!a) this.roadBucket.set(key, a = new Set()); a.add(i);
      }
    });
  }
  _indexBuildings() {
    const B = 64; this.bBucket = new Map(); this.bBucketSize = B;
    this.buildings.forEach((b, i) => {
      const r = b.r[0]; let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let k = 0; k < r.length; k += 2) { x0 = Math.min(x0, r[k]); x1 = Math.max(x1, r[k]); y0 = Math.min(y0, r[k + 1]); y1 = Math.max(y1, r[k + 1]); }
      b.bb = [x0, y0, x1, y1]; b.i = i;
      let cx = 0, cy = 0, n = r.length / 2; for (let k = 0; k < r.length; k += 2) { cx += r[k]; cy += r[k + 1]; }
      b.cx = cx / n; b.cy = cy / n;
      for (let gx = (x0 / B) | 0; gx <= ((x1 / B) | 0); gx++) for (let gy = (y0 / B) | 0; gy <= ((y1 / B) | 0); gy++) {
        const key = gx + ',' + gy; let a = this.bBucket.get(key); if (!a) this.bBucket.set(key, a = []); a.push(i);
      }
    });
  }
  buildingsIn(x0, y0, x1, y1) {
    const B = this.bBucketSize, out = new Set();
    for (let gx = Math.floor(x0 / B); gx <= Math.floor(x1 / B); gx++) for (let gy = Math.floor(y0 / B); gy <= Math.floor(y1 / B); gy++) {
      const a = this.bBucket.get(gx + ',' + gy); if (a) for (const i of a) out.add(i);
    }
    return [...out].map(i => this.buildings[i]);
  }

  // Name of nearest named road within 25 m.
  streetName(x, y) {
    const B = 40; let best = null, bd = 25 * 25;
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
      const s = this.roadBucket.get((((x / B) | 0) + ox) + ',' + (((y / B) | 0) + oy)); if (!s) continue;
      for (const i of s) {
        const r = this.roads[i]; if (!r.n) continue; const p = r.p;
        for (let k = 0; k + 3 < p.length; k += 2) {
          const d = segDist2(x, y, p[k], p[k + 1], p[k + 2], p[k + 3]);
          if (d < bd) { bd = d; best = r.n; }
        }
      }
    }
    return best;
  }
}

export function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay; const l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = ax + dx * t - px, y = ay + dy * t - py; return x * x + y * y;
}

function prepGraph(g) {
  const n = g.adj.length;
  const nodes = Float32Array.from(g.nodes);
  const adj = g.adj; // [[to, width], ...]
  // spatial buckets for nearest node lookup
  const B = 30, buckets = new Map();
  for (let i = 0; i < n; i++) {
    const k = ((nodes[2 * i] / B) | 0) + ',' + ((nodes[2 * i + 1] / B) | 0);
    let a = buckets.get(k); if (!a) buckets.set(k, a = []); a.push(i);
  }
  // reverse adjacency (for "incoming" checks / undirected walking)
  const radj = Array.from({ length: n }, () => []);
  adj.forEach((nb, i) => nb.forEach(([j, w]) => radj[j].push([i, w])));
  return {
    n, nodes, adj, radj,
    x: i => nodes[2 * i], y: i => nodes[2 * i + 1],
    nearest(x, y, maxR = 120, pred) {
      let best = -1, bd = Infinity;
      for (let r = 0; r <= Math.ceil(maxR / B); r++) {
        for (let gx = ((x / B) | 0) - r; gx <= ((x / B) | 0) + r; gx++) for (let gy = ((y / B) | 0) - r; gy <= ((y / B) | 0) + r; gy++) {
          if (Math.max(Math.abs(gx - ((x / B) | 0)), Math.abs(gy - ((y / B) | 0))) !== r) continue;
          const a = buckets.get(gx + ',' + gy); if (!a) continue;
          for (const i of a) {
            if (pred && !pred(i)) continue;
            const d = (nodes[2 * i] - x) ** 2 + (nodes[2 * i + 1] - y) ** 2; if (d < bd) { bd = d; best = i; }
          }
        }
        if (best >= 0 && r * B > Math.sqrt(bd) + B) break;
      }
      return best;
    },
  };
}

// A* on a graph from node a to node b (binary heap). Returns node list or null.
export function astar(g, a, b, maxIter = 20000, wk = null) { // wk(width) → cost per metre (optional)
  if (a < 0 || b < 0) return null;
  const bx = g.x(b), by = g.y(b);
  const cost = new Map([[a, 0]]), came = new Map([[a, -1]]);
  const hk = [], hv = []; // heap keys (f) and values (node)
  const push = (k, v) => { hk.push(k); hv.push(v); let i = hk.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= hk[i]) break; [hk[p], hk[i]] = [hk[i], hk[p]]; [hv[p], hv[i]] = [hv[i], hv[p]]; i = p; } };
  const pop = () => {
    const v = hv[0], lk = hk.pop(), lv = hv.pop();
    if (hk.length) { hk[0] = lk; hv[0] = lv; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < hk.length && hk[l] < hk[m]) m = l; if (r < hk.length && hk[r] < hk[m]) m = r; if (m === i) break; [hk[m], hk[i]] = [hk[i], hk[m]]; [hv[m], hv[i]] = [hv[i], hv[m]]; i = m; } }
    return v;
  };
  push(0, a);
  let it = 0;
  while (hk.length && it++ < maxIter) {
    const cur = pop();
    if (cur === b) { const path = []; let c = b; while (c !== -1) { path.push(c); c = came.get(c); } return path.reverse(); }
    const cc = cost.get(cur), cx = g.x(cur), cy = g.y(cur);
    for (const [nb, w] of g.adj[cur]) {
      const c = cc + Math.hypot(g.x(nb) - cx, g.y(nb) - cy) * (wk ? wk(w) : 1);
      const old = cost.get(nb);
      if (old === undefined || c < old) { cost.set(nb, c); came.set(nb, cur); push(c + Math.hypot(g.x(nb) - bx, g.y(nb) - by) * (wk ? 0.7 : 1), nb); }
    }
  }
  return null;
}

// Fetch a file while counting the bytes as they arrive (for the loading screen).
async function fetchCounted(url, onBytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url.split('/').pop() + ': HTTP ' + r.status);
  if (!r.body || !r.body.getReader) { const b = await r.blob(); onBytes(b.size); return b; }
  const rd = r.body.getReader(), parts = [];
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); onBytes(value.length); }
  return new Blob(parts);
}

// onProgress(fraction 0..1, stage) : stage 'download' then 'build'
export async function loadMapBrowser(base = '../data/', onProgress) {
  let got = 0, est = 6.6e6; // rough size of map.json + the PNG strips; refined once the json is in
  const dl = n => { got += n; if (onProgress) onProgress(Math.min(0.99, got / est) * 0.8, 'download'); };
  const j = JSON.parse(await (await fetchCounted(base + 'map.json', dl)).text());
  est = Math.max(got + 3.1e6 * ((j.meta.strip ? Math.ceil(j.meta.h / j.meta.strip) : 1) / 4), got + 1);
  // The material grid ships as PNG strips with 3 cells packed per RGB pixel (lossless).
  const W = j.meta.w, H = j.meta.h, S = j.meta.strip || H, grid = new Uint8Array(W * H);
  const n = Math.ceil(H / S);
  const blobs = [];
  for (let i = 0; i < n; i++) blobs.push(fetchCounted(base + (j.meta.strip ? `map-${i}.png` : 'map.png'), dl));
  let done = 0;
  for (let i = 0; i < n; i++) {
    const bmp = await createImageBitmap(await blobs[i], { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
    const g = cv.getContext('2d', { willReadFrequently: true });
    const BW = bmp.width, BH = bmp.height;
    g.drawImage(bmp, 0, 0); bmp.close && bmp.close();
    const rows = 256;
    for (let y0 = 0; y0 < BH; y0 += rows) {
      const h = Math.min(rows, BH - y0);
      const px = g.getImageData(0, y0, BW, h).data;
      for (let y = 0; y < h; y++) {
        const o = (i * S + y0 + y) * W, s = y * BW * 4;
        if (i * S + y0 + y >= H) break;
        for (let x = 0; x < W; x++) { const p = x / 3 | 0; grid[o + x] = px[s + p * 4 + (x - p * 3)]; }
      }
      done += h;
      if (onProgress) onProgress(0.8 + 0.2 * done / H, 'build');
    }
    cv.width = cv.height = 1; // free the canvas memory before the next strip
  }
  return new GameMap(j, grid);
}
