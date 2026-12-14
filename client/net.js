// Network links. All of them give the game the same interface: send(msg), update(dt), and messages
// delivered through onMsg.
//   NetLink   - WebSocket to the Node server (server/server.js)
//   LocalLink - the whole world runs in this browser (single player)
//   HostLink  - like LocalLink, but other people join this browser's world through a shared room
//   GuestLink - plays in someone else's HostLink world through the same room
// Rooms are the artifact page's live channel (claude.use('room')): everyone who has the page open
// is in the lobby; each hosted game is a named room "aros-<code>". Guests send their input as
// presence (anyone may set presence); the host answers each guest with compressed snapshots on the
// "g" topic.
import { World } from '../shared/sim.js';
import { NET } from '../shared/constants.js';

export const PROTO = 1;           // bump when host and guest messages change
export const MAX_GUESTS = 7;      // 8 players with the host
const CHUNK = 3600;               // bytes of packed text per room message (limit is 4 KiB)
const Q_BYTES = 3000;             // guest's unacknowledged messages kept in presence

export class NetLink {
  constructor(url, name, onMsg, onClose) {
    this.online = true;
    this.ws = new WebSocket(url);
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = () => { this.ws.send(JSON.stringify({ type: 'hello', name })); res(); };
      this.ws.onerror = () => rej(new Error('connection failed'));
      setTimeout(() => rej(new Error('timeout')), 4000);
    });
    this.ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
    this.ws.onclose = () => onClose && onClose();
  }
  send(m) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  update() {}
}

export class LocalLink {
  constructor(map, name, onMsg, opts = {}) {
    this.online = false;
    this.queue = [];
    this.world = new World(map, { seed: (Math.random() * 1e9) | 0, bots: opts.bots ?? 3, fragLimit: 10, cops: opts.cops !== false, teams: !!opts.teams,
      send: (pid, m) => this._route(pid, m) });
    this.world.addPlayer(1, name);
    this.acc = 0; this.tickN = 0;
    this.onMsg = onMsg;
    this.ready = Promise.resolve();
  }
  _route(pid, m) { if (pid === 1) this.queue.push(m); }
  send(m) { this.world.handle(1, JSON.parse(JSON.stringify(m))); }
  _ticks(dt) {
    this.acc += Math.min(dt, 0.2);
    while (this.acc >= NET.TICK) {
      this.acc -= NET.TICK; this.tickN++;
      this.world.tick(NET.TICK);
      if (this.tickN % NET.SNAP_EVERY === 0) { const s = this.world.snapshotFor(1); if (s) this.queue.push(s); }
      this.world.flushEvents();
    }
  }
  update(dt) {
    this._ticks(dt);
    const q = this.queue; this.queue = [];
    for (const m of q) this.onMsg(m);
  }
}

// ------------------------------------------------------------------ packing
// JSON → deflate → base64 (about 2.3 KB for a busy snapshot); plain JSON where the browser has no
// CompressionStream.
const HAS_CS = typeof CompressionStream !== 'undefined';
async function pack(obj) {
  const txt = JSON.stringify(obj);
  if (!HAS_CS) return 'j' + txt;
  const buf = new Uint8Array(await new Response(new Blob([txt]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return 'z' + btoa(s);
}
async function unpack(str) {
  if (str[0] === 'j') return JSON.parse(str.slice(1));
  const bin = atob(str.slice(1)), buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return JSON.parse(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
}

export function roomName(code) { return 'aros-' + String(code).toLowerCase(); }
export function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; let s = '';
  for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)];
  return s;
}
const cleanName = n => String(n || 'Player').replace(/[^\p{L}\p{N} _\-.]/gu, '').slice(0, 16) || 'Player';

// ------------------------------------------------------------------ host
export class HostLink extends LocalLink {
  constructor(map, name, onMsg, opts, room, code) {
    super(map, name, onMsg, opts);
    this.online = true; this.hosting = true;
    this.room = room; this.code = code; this.name = name; this.opts = opts;
    this.guests = new Map();      // peer label → guest
    this.byPid = new Map();       // pid → guest
    this.nextPid = 2; this.msgN = 0;
    this.chain = Promise.resolve();
    this.lobbyT = 0; this.warned = false;
  }
  async start() {
    this.g = await this.room.join(roomName(this.code));
    // hosting needs permission to send on the game topic: find out now, not mid-game
    try { await this.g.emit('g', { hi: PROTO }); }
    catch (e) {
      try { await this.g.leave(); } catch {}
      throw new Error(e && e.code === 'not_permitted' ? 'you need edit access to this page to host (anyone can join)' : 'the game room is not available');
    }
    await this.g.presence({ role: 'host', name: this.name, v: PROTO });
    this._lobby();
  }
  // advertise the game in the lobby so others see it in their list
  _lobby() {
    const n = 1 + this.guests.size;
    this.room.presence({ host: { code: this.code, name: this.name, n, max: MAX_GUESTS + 1, cops: this.opts.cops !== false, teams: !!this.opts.teams, v: PROTO } }).catch(() => {});
  }
  close() {
    this.room.presence({ host: null }).catch(() => {});
    if (this.g) this.g.leave().catch(() => {});
  }
  _route(pid, m) {
    if (pid === 1) { this.queue.push(m); return; }
    const g = this.byPid.get(pid); if (g) g.out.push(m);
  }
  _sync() {
    const peers = this.g.peers(), seen = new Set();
    for (const p of peers) {
      if (p.sameTab || p.kind !== 'viewer') continue;
      const pr = p.presence || {};
      if (pr.role !== 'guest' || pr.v !== PROTO) continue;
      seen.add(p.peer);
      let g = this.guests.get(p.peer);
      if (!g) {
        if (this.guests.size >= MAX_GUESTS) { this._emit(p.peer, { full: 1 }); continue; }
        g = { peer: p.peer, pid: this.nextPid++, seqIn: 0, sn: -1, out: [], acc: 1, name: cleanName(pr.name) };
        this.guests.set(p.peer, g); this.byPid.set(g.pid, g);
        this.world.addPlayer(g.pid, g.name);
        this.world.send(1, { type: 'msg', text: `${g.name} joined the game` });
        this._lobby();
      }
      // their messages, in order, each once
      if (Array.isArray(pr.q)) for (const it of pr.q) {
        if (!Array.isArray(it) || !(it[0] > g.seqIn) || !it[1] || typeof it[1].type !== 'string') continue;
        g.seqIn = it[0];
        if (it[1].type !== 'st') try { this.world.handle(g.pid, it[1]); } catch (e) { console.warn(e); }
      }
      if (pr.st && pr.sn !== g.sn) { g.sn = pr.sn; try { this.world.handle(g.pid, { ...pr.st, type: 'st' }); } catch (e) { console.warn(e); } }
    }
    for (const [peer, g] of this.guests) if (!seen.has(peer)) {
      this.guests.delete(peer); this.byPid.delete(g.pid);
      this.world.removePlayer(g.pid);
      this.world.send(1, { type: 'msg', text: `${g.name} left the game` });
      this._lobby();
    }
  }
  // queue a packed message for one guest; split into chunks when it is too big for one room message
  _emit(to, obj) {
    const id = ++this.msgN;
    this.chain = this.chain.then(async () => {
      const z = await pack(obj), n = Math.ceil(z.length / CHUNK);
      for (let i = 0; i < n; i++) {
        try { await this.g.emit('g', { to, id, i, n, z: z.slice(i * CHUNK, (i + 1) * CHUNK) }); }
        catch (e) { if (!this.warned) { this.warned = true; console.warn('room emit failed', e); } }
      }
    }).catch(() => {});
  }
  update(dt) {
    if (this.g) this._sync();
    this._ticks(dt);
    if (this.g && this.guests.size) {
      // share the room's message budget (~40/s) between guests: 15 Hz for one, down to 4 Hz for seven
      const rate = Math.max(4, Math.min(15, Math.floor(28 / this.guests.size)));
      for (const g of this.guests.values()) {
        g.acc += dt;
        if (g.acc < 1 / rate) continue;
        g.acc = 0;
        const s = this.world.snapshotFor(g.pid);
        this._emit(g.peer, { a: g.seqIn, m: g.out, s });
        g.out = [];
      }
    }
    if ((this.lobbyT -= dt) <= 0) { this.lobbyT = 10; this._lobby(); }
    const q = this.queue; this.queue = [];
    for (const m of q) this.onMsg(m);
  }
}

// ------------------------------------------------------------------ guest
export class GuestLink {
  constructor(room, code, name, onMsg, onClose) {
    this.online = true; this.guest = true; this.interp = 0.25;
    this.room = room; this.code = code; this.name = cleanName(name);
    this.onMsg = onMsg; this.onClose = onClose;
    this.seq = 0; this.q = []; this.st = null; this.sn = 0;
    this.inbox = []; this.parts = new Map(); this.lastT = 0; this.closed = false;
    this.ready = this._start();
  }
  async _start() {
    this.g = await this.room.join(roomName(this.code));
    this.g.on('g', m => this._recv(m));
    this.g.onPeers(ch => {
      for (const p of ch.left) if (this.host && p.peer === this.host) this._close('The host left the game');
    });
    this._flush();
    const t0 = performance.now();
    while (!this.lastT) {
      if (this.full) throw new Error('that game is full');
      if (performance.now() - t0 > 15000) { this.g.leave().catch(() => {}); throw new Error(this._hostPeer() ? 'the host did not answer' : 'no game with that code'); }
      await new Promise(r => setTimeout(r, 100));
    }
  }
  _hostPeer() { const h = this.g.peers().find(p => !p.sameTab && p.presence && p.presence.role === 'host'); return h ? h.peer : null; }
  _me() { const me = this.g.peers().find(p => p.sameTab); return me ? me.peer : null; }
  _recv(m) {
    const d = m.data;
    if (!d || typeof d !== 'object' || m.sameTab) return;
    this.host = this.host || this._hostPeer();
    if (m.peer !== this.host || d.to !== this._me() || typeof d.z !== 'string') return;
    let p = this.parts.get(d.id);
    if (!p) { p = { n: d.n, got: 0, z: [] }; this.parts.set(d.id, p); }
    if (p.z[d.i] === undefined) { p.z[d.i] = d.z; p.got++; }
    if (p.got < p.n) return;
    this.parts.delete(d.id);
    for (const k of this.parts.keys()) if (k < d.id - 20) this.parts.delete(k);
    unpack(p.z.join('')).then(b => {
      if (b.full) { this.full = true; return; }
      if (b.a) this.q = this.q.filter(it => it[0] > b.a);
      for (const msg of b.m || []) this.inbox.push(msg);
      if (b.s) this.inbox.push(b.s);
      this.lastT = performance.now();
    }).catch(e => console.warn('bad packet', e));
  }
  send(m) {
    if (m.type === 'st') { const { type, ...st } = m; this.st = st; this.sn = (this.sn + 1) % 1e6; }
    else this.q.push([++this.seq, m]);
    this._flush();
  }
  _flush() {
    if (!this.g || this.closed) return;
    // keep presence under its 4 KiB limit: oldest unacknowledged messages go first
    let size = JSON.stringify(this.q).length;
    while (size > Q_BYTES && this.q.length) size -= JSON.stringify(this.q.shift()).length + 1;
    this.g.presence({ role: 'guest', name: this.name, v: PROTO, q: this.q, st: this.st, sn: this.sn }).catch(() => {});
  }
  _close(reason) {
    if (this.closed) return;
    this.closed = true;
    if (this.g) this.g.leave().catch(() => {});
    if (this.onClose) this.onClose(reason);
  }
  close() { this.closed = true; if (this.g) this.g.leave().catch(() => {}); }
  update() {
    if (this.closed) return;
    if (this.lastT && performance.now() - this.lastT > 8000) { this._close('Lost the connection to the host'); return; }
    const q = this.inbox; this.inbox = [];
    for (const m of q) this.onMsg(m);
  }
}
