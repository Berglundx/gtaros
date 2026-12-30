// Multiplayer server: serves the client and runs the authoritative world.
// Usage: node server/server.js  [PORT env, default 8080]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { GameMap } from '../shared/map.js';
import { World } from '../shared/sim.js';
import { NET } from '../shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +process.env.PORT || 8080;

const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/map.json'), 'utf8'));
const grid = new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data/map.bin.gz'))));
const map = new GameMap(json, grid);
console.log(`Map loaded: ${map.w}x${map.h} cells, ${map.buildings.length} buildings, ${map.roads.length} roads`);

const sockets = new Map();
const world = new World(map, {
  seed: Date.now() & 0xffff,
  bots: process.env.BOTS !== undefined ? +process.env.BOTS : 3,
  fragLimit: +process.env.FRAG_LIMIT || 10,
  cops: process.env.COPS !== '0',          // COPS=0: no police
  teams: process.env.TEAMS === '1',        // TEAMS=1: red vs blue
  send(pid, msg) { const ws = sockets.get(pid); if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); },
});
console.log(`Parked cars: ${world.parkedCount} · pickups: ${world.pickups.size} · bots: ${[...world.players.values()].filter(p => p.bot).length} · first to ${world.fragLimit} frags${world.teams ? ' (team)' : ''} · cops ${world.cops ? 'on' : 'off'}`);

// ---------------------------------------------------------------- static files
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.css': 'text/css', '.png': 'image/png', '.gz': 'application/octet-stream', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const ALLOWED = ['client', 'shared', 'data'];
const server = http.createServer((req, res) => {
  let url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/') { res.writeHead(302, { Location: '/client/' }); return res.end(); }
  if (url.endsWith('/')) url += 'index.html';
  const file = path.normalize(path.join(ROOT, url));
  const top = path.relative(ROOT, file).split(path.sep)[0];
  if (!file.startsWith(ROOT) || !ALLOWED.includes(top)) { res.writeHead(404); return res.end('not found'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------------------------------------------------------------- websockets
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
let nextPid = 1;
wss.on('connection', ws => {
  const pid = nextPid++;
  let joined = false, msgs = 0;
  ws.on('message', data => {
    if (++msgs > 200) return; // crude flood guard (reset every second)
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'hello' && !joined) {
      joined = true; sockets.set(pid, ws);
      const name = String(msg.name || 'Player').replace(/[^\p{L}\p{N} _\-.]/gu, '').slice(0, 16) || 'Player';
      world.addPlayer(pid, name);
      console.log(`+ ${name} (#${pid}) joined. Players: ${world.players.size}`);
      return;
    }
    if (joined) world.handle(pid, msg);
  });
  const reset = setInterval(() => { msgs = 0; }, 1000);
  ws.on('close', () => {
    clearInterval(reset);
    if (joined) { world.removePlayer(pid); sockets.delete(pid); console.log(`- #${pid} left. Players: ${world.players.size}`); }
  });
});

// ---------------------------------------------------------------- game loop
let last = performance.now(), acc = 0, tick = 0;
setInterval(() => {
  const now = performance.now(); acc += Math.min(0.25, (now - last) / 1000); last = now;
  while (acc >= NET.TICK) {
    acc -= NET.TICK; tick++;
    world.tick(NET.TICK);
    if (tick % NET.SNAP_EVERY === 0) {
      for (const [pid, ws] of sockets) {
        if (ws.readyState !== 1 || ws.bufferedAmount > 512 * 1024) continue;
        const s = world.snapshotFor(pid); if (s) ws.send(JSON.stringify(s));
      }
    }
    world.flushEvents();
  }
}, 1000 * NET.TICK / 2);

server.listen(PORT, () => {
  console.log(`\n  Västerås GTA server running:  http://localhost:${PORT}/\n  Share your LAN IP with friends to play together.\n`);
});
