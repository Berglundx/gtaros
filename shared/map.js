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
    this.spawn = json.meta.spawn;
    this.roadClasses = json.meta.roadClasses;
    const bb = json.meta.bbox; this._bb = bb;
    this._mx = 111320 * Math.cos((bb[1] + bb[3]) / 2 * Math.PI / 180);
    this.landmarks = (json.landmarks || []).map(([n, x, y]) => ({ n, x, y }));
    this._indexRoads();
    this._indexBuildings();
    this.props = makeProps(this);
    this.shops = placeShops(this);
  }

  // lon/lat → map metres (same projection as tools/geo.py)
  proj(lon, lat) { return [(lon - this._bb[0]) * this._mx, (this._bb[3] - lat) * 110574]; }

  mat(x, y) {
    const cx = (x / this.cell) | 0, cy = (y / this.cell) | 0;
    if (x < 0 || y < 0 || cx >= this.w || cy >= this.h) return MAT.BUILDING;
    return this.grid[cy * this.w + cx];
  }
  matCell(cx, cy) {
    if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return MAT.BUILDING;
    return this.grid[cy * this.w + cx];
  }
  landmarkNear(x, y, r = 70) {
    let best = null, bd = r;
    for (const l of this.landmarks) { const d = Math.hypot(l.x - x, l.y - y); if (d < bd) { bd = d; best = l; } }
    return best;
  }
  solid(x, y) { return this.mat(x, y) === MAT.BUILDING; }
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
export function astar(g, a, b, maxIter = 20000) {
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
    for (const [nb] of g.adj[cur]) {
      const c = cc + Math.hypot(g.x(nb) - cx, g.y(nb) - cy);
      const old = cost.get(nb);
      if (old === undefined || c < old) { cost.set(nb, c); came.set(nb, cur); push(c + Math.hypot(g.x(nb) - bx, g.y(nb) - by), nb); }
    }
  }
  return null;
}

export async function loadMapBrowser(base = '../data/', onProgress) {
  const j = await fetch(base + 'map.json').then(r => r.json());
  // The material grid ships as PNG strips with 3 cells packed per RGB pixel (lossless).
  const W = j.meta.w, H = j.meta.h, S = j.meta.strip || H, grid = new Uint8Array(W * H);
  const n = Math.ceil(H / S);
  const blobs = [];
  for (let i = 0; i < n; i++) blobs.push(fetch(base + (j.meta.strip ? `map-${i}.png` : 'map.png')).then(r => r.blob()));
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
      if (onProgress) onProgress(done / H);
    }
    cv.width = cv.height = 1; // free the canvas memory before the next strip
  }
  return new GameMap(j, grid);
}
