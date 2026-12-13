// Street furniture that can be knocked over: lamp posts, trash cans, benches, bollards.
// Generated deterministically from the map so the server and every client agree on ids.
import { MAT, hash2 } from './constants.js';

export const PROP = { LAMP: 0, BIN: 1, BENCH: 2, BOLLARD: 3 };
// r: collision radius, mass: how much it slows a car, dmg: car damage at speed
export const PROP_INFO = [
  { key: 'lamp', r: 0.35, mass: 0.55, dmg: 18 },
  { key: 'bin', r: 0.45, mass: 0.06, dmg: 1 },
  { key: 'bench', r: 0.9, mass: 0.18, dmg: 4 },
  { key: 'bollard', r: 0.25, mass: 0.35, dmg: 10 },
];

export function makeProps(map) {
  const props = []; // [kind, x, y, a]
  for (const l of map.lamps) props.push([PROP.LAMP, l[0], l[1], 0]);
  const ok = (x, y) => { const m = map.mat(x, y); return m === MAT.SIDEWALK || m === MAT.PLAZA || m === MAT.PAVING || m === MAT.FOOTWAY; };
  const far = (x, y, d) => !props.some(p => Math.abs(p[1] - x) < d && Math.abs(p[2] - y) < d);
  // trash cans next to some lamp posts
  map.lamps.forEach((l, i) => {
    if (hash2(i, 31) > 0.4) return;
    for (let k = 0; k < 4; k++) {
      const a = hash2(i, k + 40) * Math.PI * 2, x = l[0] + Math.cos(a) * 1.4, y = l[1] + Math.sin(a) * 1.4;
      if (ok(x, y) && far(x, y, 1)) { props.push([PROP.BIN, x, y, 0]); break; }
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
    if ((m === MAT.PLAZA || m === MAT.PAVING) && h < 0.07) { for (let k = -1; k <= 1; k++) { const bx = px + Math.cos(a) * k * 1.8, by = py + Math.sin(a) * k * 1.8; if (ok(bx, by)) props.push([PROP.BOLLARD, bx, by, 0]); } }
    else props.push([PROP.BENCH, px, py, a]);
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
