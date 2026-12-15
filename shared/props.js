// Street furniture that can be knocked over: lamp posts, trash cans, benches, bollards,
// wooden fences, recycling containers, roadwork cones and barriers, postboxes.
// Generated deterministically from the map so the server and every client agree on ids.
import { MAT, hash2 } from './constants.js';

export const PROP = { LAMP: 0, BIN: 1, BENCH: 2, BOLLARD: 3, FENCE: 4, CONTAINER: 5, CONE: 6, BARRIER: 7, POSTBOX: 8 };
export const FENCE_LEN = 1.7; // one wooden fence panel, metres
// r: collision radius, mass: how much it slows a car, dmg: car damage at speed
export const PROP_INFO = [
  { key: 'lamp', r: 0.35, mass: 0.1, dmg: 1.2 },
  { key: 'bin', r: 0.45, mass: 0.06, dmg: 1 },
  { key: 'bench', r: 0.9, mass: 0.18, dmg: 4 },
  { key: 'bollard', r: 0.25, mass: 0.1, dmg: 3 },
  { key: 'fence', r: 0.85, mass: 0.04, dmg: 0.5 },
  { key: 'container', r: 1.0, mass: 0.22, dmg: 3.5 },
  { key: 'cone', r: 0.35, mass: 0.01, dmg: 0 },
  { key: 'barrier', r: 0.9, mass: 0.04, dmg: 0.4 },
  { key: 'postbox', r: 0.45, mass: 0.05, dmg: 1 },
];

// Keep a walker (circle r) out of upright fence panels. (px, py): where it stood before moving,
// so it is pushed back to the side it came from.
export function fenceBlock(map, e, px, py, knocked, r = 0.35) {
  if (e.lv) return false;
  let hit = false;
  for (const i of map.props.near(e.x, e.y)) {
    const p = map.props.list[i]; if (p[0] !== PROP.FENCE || (knocked && knocked.has(i))) continue;
    const c = Math.cos(p[3]), s = Math.sin(p[3]), dx = e.x - p[1], dy = e.y - p[2];
    const u = dx * c + dy * s, v = -dx * s + dy * c, T = 0.18 + r;
    if (Math.abs(u) > FENCE_LEN / 2 + r * 0.6 || Math.abs(v) >= T) continue;
    const pv = -(px - p[1]) * s + (py - p[2]) * c, side = (pv || v) >= 0 ? 1 : -1;
    const nv = side * (T + 0.001);
    e.x = p[1] + u * c - nv * s; e.y = p[2] + u * s + nv * c; hit = true;
  }
  return hit;
}

export function makeProps(map) {
  const props = []; // [kind, x, y, a]
  for (const l of map.lamps) props.push([PROP.LAMP, l[0], l[1], 0]);
  const ok = (x, y) => { const m = map.mat(x, y); return m === MAT.SIDEWALK || m === MAT.PLAZA || m === MAT.PAVING || m === MAT.FOOTWAY; };
  // occupancy grid (4 m cells) so placement checks stay fast with thousands of props
  const occ = new Map(), ok4 = (x, y) => ((x / 4) | 0) * 8192 + ((y / 4) | 0);
  const add = p => { props.push(p); const k = ok4(p[1], p[2]); let a = occ.get(k); if (!a) occ.set(k, a = []); a.push(p); };
  for (const p of props.splice(0)) add(p);
  const far = (x, y, d) => {
    const r = Math.ceil(d / 4), gx = (x / 4) | 0, gy = (y / 4) | 0;
    for (let ox = -r; ox <= r; ox++) for (let oy = -r; oy <= r; oy++) {
      const a = occ.get((gx + ox) * 8192 + gy + oy); if (!a) continue;
      for (const p of a) if (Math.abs(p[1] - x) < d && Math.abs(p[2] - y) < d) return false;
    }
    return true;
  };
  // trash cans next to some lamp posts
  map.lamps.forEach((l, i) => {
    if (hash2(i, 31) > 0.4) return;
    for (let k = 0; k < 4; k++) {
      const a = hash2(i, k + 40) * Math.PI * 2, x = l[0] + Math.cos(a) * 1.4, y = l[1] + Math.sin(a) * 1.4;
      if (ok(x, y) && far(x, y, 1)) { add([PROP.BIN, x, y, 0]); break; }
    }
  });
  // benches and bollards on plazas, parks and pedestrian streets
  const g = map.pedGraph, n = g.adj.length;
  for (let i = 0; i < n; i++) {
    const h = hash2(i, 77); if (h > 0.16) continue;
    const x = g.x(i), y = g.y(i);
    const m = map.mat(x, y);
    const nb = g.adj[i][0]; if (!nb) continue;
    const a = Math.atan2(g.y(nb[0]) - y, g.x(nb[0]) - x);
    const side = hash2(i, 3) < 0.5 ? 1 : -1, off = (nb[1] || 3) / 2 + 0.9;
    const px = x - Math.sin(a) * off * side, py = y + Math.cos(a) * off * side;
    if (!ok(px, py) && map.mat(px, py) !== MAT.PARK && map.mat(px, py) !== MAT.GRASS) continue;
    if (!far(px, py, 6)) continue;
    if ((m === MAT.PLAZA || m === MAT.PAVING) && h < 0.07) { for (let k = -1; k <= 1; k++) { const bx = px + Math.cos(a) * k * 1.8, by = py + Math.sin(a) * k * 1.8; if (ok(bx, by)) add([PROP.BOLLARD, bx, by, 0]); } }
    else add([PROP.BENCH, px, py, a]);
  }
  const soft = (x, y) => { const m = map.mat(x, y); return m === MAT.GRASS || m === MAT.PARK || m === MAT.DIRT || m === MAT.FOREST; };
  const clear = (x, y) => !map.underDeck(x, y) && !map.solid(x, y);
  // more trash cans along sidewalks, footways and plazas; a yellow postbox now and then
  for (let i = 0; i < n; i++) {
    const h = hash2(i, 91); if (h > 0.075) continue;
    const nb = g.adj[i][0]; if (!nb) continue;
    const x = g.x(i), y = g.y(i), a = Math.atan2(g.y(nb[0]) - y, g.x(nb[0]) - x);
    const side = hash2(i, 92) < 0.5 ? 1 : -1, off = (nb[1] || 3) / 2 + 0.5;
    const px = x - Math.sin(a) * off * side, py = y + Math.cos(a) * off * side;
    if (!ok(px, py) || !clear(px, py) || !far(px, py, 4)) continue;
    const kind = h < 0.012 && map.mat(px, py) === MAT.SIDEWALK ? PROP.POSTBOX : PROP.BIN;
    add([kind, px, py, a]);
  }
  // recycling stations: three big containers in a row on paved lots and squares
  for (let i = 0; i < n; i++) {
    if (hash2(i, 93) > 0.045) continue;
    const nb = g.adj[i][0]; if (!nb) continue;
    const x = g.x(i), y = g.y(i), a = Math.atan2(g.y(nb[0]) - y, g.x(nb[0]) - x);
    const side = hash2(i, 94) < 0.5 ? 1 : -1, off = (nb[1] || 3) / 2 + 1.6;
    const cx = x - Math.sin(a) * off * side, cy = y + Math.cos(a) * off * side;
    const pts = [-1, 0, 1].map(k => [cx + Math.cos(a) * k * 2.1, cy + Math.sin(a) * k * 2.1]);
    if (!pts.every(([px, py]) => { const m = map.mat(px, py); return (m === MAT.PAVING || m === MAT.PLAZA || m === MAT.SIDEWALK) && clear(px, py); })) continue;
    if (!far(cx, cy, 12)) continue;
    pts.forEach(([px, py]) => add([PROP.CONTAINER, px, py, a]));
  }
  // wooden fences: long picket runs along gardens, parks and fields beside streets and paths.
  // A run follows its street or path round gentle bends; it breaks where the ground turns hard
  // (driveways, crossing paths) so there is always a way through.
  const fenceRun = (g, i, hseed, off0) => {
    const first = g.adj[i][0]; if (!first) return;
    const w = first[1] || 3, side = hash2(i, hseed) < 0.5 ? 1 : -1, off = w / 2 + off0;
    const maxLen = 25 + hash2(i, hseed + 1) * 55;
    // polyline: follow the straightest continuation
    const pts = [i]; let cur = i, prevA = null, len = 0;
    while (len < maxLen && pts.length < 40) {
      let best = -1, bd = prevA == null ? 9 : 0.55;
      for (const nb of g.adj[cur].concat(g.radj[cur])) {
        const j = nb[0]; if (pts.includes(j)) continue;
        const an = Math.atan2(g.y(j) - g.y(cur), g.x(j) - g.x(cur));
        const d = prevA == null ? (j === first[0] ? 0 : 5) : Math.abs(((an - prevA + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
        if (d < bd) { bd = d; best = j; }
      }
      if (best < 0) break;
      prevA = Math.atan2(g.y(best) - g.y(cur), g.x(best) - g.x(cur));
      len += Math.hypot(g.x(best) - g.x(cur), g.y(best) - g.y(cur)); pts.push(best); cur = best;
    }
    let run = [];
    const flush = () => { if (run.length >= 3) run.forEach(add); run = []; };
    for (let s2 = 0; s2 < pts.length - 1; s2++) {
      const x = g.x(pts[s2]), y = g.y(pts[s2]), dx = g.x(pts[s2 + 1]) - x, dy = g.y(pts[s2 + 1]) - y, L = Math.hypot(dx, dy);
      if (L < FENCE_LEN) continue;
      const ux = dx / L, uy = dy / L, a = Math.atan2(dy, dx), ox = -uy * off * side, oy = ux * off * side;
      const cnt = Math.floor(L / FENCE_LEN);
      for (let k = 0; k < cnt; k++) {
        const t = (k + 0.5) * FENCE_LEN + (L - cnt * FENCE_LEN) / 2, px = x + ux * t + ox, py = y + uy * t + oy;
        const e1x = px - ux * FENCE_LEN / 2, e1y = py - uy * FENCE_LEN / 2, e2x = px + ux * FENCE_LEN / 2, e2y = py + uy * FENCE_LEN / 2;
        if (!soft(px, py) || !soft(e1x, e1y) || !soft(e2x, e2y) || !clear(px, py) || !far(px, py, 1.1)) { flush(); continue; }
        run.push([PROP.FENCE, px, py, a]);
      }
    }
    flush();
  };
  for (let i = 0; i < n; i++) if (hash2(i, 95) < 0.025) fenceRun(g, i, 96, 1.4);
  const cg = map.carGraph;
  for (let i = 0; i < cg.n; i++) {
    if (hash2(i, 97) > 0.035) continue;
    const nb = cg.adj[i][0]; if (!nb || (nb[1] || 6) > 12) continue;
    fenceRun(cg, i, 98, 3.2);
  }
  // roadworks: a striped barrier and a line of cones along the kerb
  for (let i = 0; i < cg.n; i++) {
    if (hash2(i, 99) > 0.03) continue;
    const nb = cg.adj[i][0]; if (!nb) continue;
    const x = cg.x(i), y = cg.y(i), dx = cg.x(nb[0]) - x, dy = cg.y(nb[0]) - y, L = Math.hypot(dx, dy);
    if (L < 14) continue;
    const ux = dx / L, uy = dy / L, a = Math.atan2(dy, dx), w = (nb[1] || 6) * 0.3;
    const ox = uy * w, oy = -ux * w; // right-hand kerb
    const items = [[PROP.BARRIER, 2, 0.8]];
    for (let k = 0; k < 5; k++) items.push([PROP.CONE, 4.5 + k * 2.2, 0]);
    const out = [];
    for (const [kind, t, ins] of items) {
      const px = x + ux * t + ox - uy * ins, py = y + uy * t + oy + ux * ins;
      if (!map.isRoad(px, py) || !map.isRoad(px + uy * 1.2, py - ux * 1.2) || map.underDeck(px, py)) { out.length = 0; break; }
      out.push([kind, px, py, kind === PROP.BARRIER ? a + Math.PI / 2 : 0]);
    }
    if (out.length && far(out[2][1], out[2][2], 6)) out.forEach(add);
  }
  // spatial index (8 m buckets)
  const grid = new Map();
  props.forEach((p, i) => { const k = ((p[1] / 8) | 0) * 4096 + ((p[2] / 8) | 0); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i); });
  return {
    list: props, grid,
    near(x, y) {
      const out = [], gx = (x / 8) | 0, gy = (y / 8) | 0;
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) { const a = grid.get((gx + ox) * 4096 + gy + oy); if (a) for (const i of a) out.push(i); }
      return out;
    },
  };
}
