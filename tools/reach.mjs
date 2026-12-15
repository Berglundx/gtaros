// Find pedestrian-graph nodes that sit in walled-off pockets (courtyards, light wells, passages
// sealed by buildings) so nobody spawns, respawns or finds a weapon crate where they can't get
// out. Flood-fills the walkable ground from the map's spawn point (a cell counts as walkable for
// a person when the 1 m square at it is free of buildings, so slits narrower than ~1 m are
// treated as closed) and writes the ids of the nodes outside that area to meta.trapped.
// Run after build_map.py / landmarks.py:  node tools/reach.mjs data
import fs from 'fs'; import zlib from 'zlib'; import path from 'path'; import { fileURLToPath } from 'url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.resolve(process.argv[2] || path.join(root, 'data'));
const { GameMap } = await import(path.join(root, 'shared/map.js'));
const { MAT } = await import(path.join(root, 'shared/constants.js'));
const raw = fs.readFileSync(path.join(dir, 'map.json'), 'utf8');
const json = JSON.parse(raw); // written back untouched apart from meta.trapped (GameMap mutates its copy)
delete json.meta.trapped;
const map = new GameMap(JSON.parse(raw), new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'map.bin.gz')))));
const W = map.w, H = map.h, G = map.grid, cell = map.cell, B = MAT.BUILDING;
const ok = new Uint8Array(W * H);
for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) { const i = y * W + x; ok[i] = G[i] !== B && G[i + 1] !== B && G[i + W] !== B && G[i + W + 1] !== B ? 1 : 0; }
const seen = new Uint8Array(W * H), q = new Int32Array(W * H);
const [sx, sy] = map.spawn; let start = ((sy / cell) | 0) * W + ((sx / cell) | 0);
while (!ok[start]) start++;
let qh = 0, qt = 0; q[qt++] = start; seen[start] = 1;
while (qh < qt) {
  const i = q[qh++], x = i % W;
  if (x > 0 && ok[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; q[qt++] = i - 1; }
  if (x < W - 1 && ok[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; q[qt++] = i + 1; }
  if (i >= W && ok[i - W] && !seen[i - W]) { seen[i - W] = 1; q[qt++] = i - W; }
  if (i < W * (H - 1) && ok[i + W] && !seen[i + W]) { seen[i + W] = 1; q[qt++] = i + W; }
}
const g = map.pedGraph, trapped = [];
for (let u = 0; u < g.adj.length; u++) {
  const cx = (g.x(u) / cell) | 0, cy = (g.y(u) / cell) | 0; let reach = false;
  for (let dy = -1; dy <= 0 && !reach; dy++) for (let dx = -1; dx <= 0; dx++) { const j = (cy + dy) * W + cx + dx; if (j >= 0 && seen[j]) { reach = true; break; } }
  if (!reach) trapped.push(u);
}
json.meta.trapped = trapped;
fs.writeFileSync(path.join(dir, 'map.json'), JSON.stringify(json));
console.log(`reach: ${qt} of the walkable cells connect to the centre; ${trapped.length} of ${g.adj.length} path nodes are walled in`);
