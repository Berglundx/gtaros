// Authoritative world simulation: traffic, pedestrians, police, weather, clock.
// Runs inside the Node server (multiplayer) or inside the browser (single player).
import { CAR_TYPES, CAR, CAR_COLORS, NET, DAY_LENGTH, WEATHER, clamp, angDiff, mulberry32, MAT } from './constants.js';
import { stepCar, collideCars, moveWalker, carCircles, circleVsCar } from './physics.js';
import { astar } from './map.js';
import { CAR_DMG, WEAPONS, W, PICK_HEALTH, PICK_ARMOR, startAmmo, makeProjectile, stepProjectile, projSpec } from './weapons.js';
import { PROP, PROP_INFO } from './props.js';
import { CAR_WEAPONS } from './shops.js';
const CW = Object.fromEntries(CAR_WEAPONS.map((w, i) => [w ? w.key : '', i]));

const BOT_NAMES = ['Sven', 'Agneta', 'Lasse', 'Birgitta', 'Kalle', 'Pernilla', 'Janne', 'Maja', 'Bosse', 'Lotta'];
const PROJ_KINDS = ['rocket', 'grenade', 'molotov', 'shell'];

const NO_INPUT = { th: 0, st: 0, hb: 0 };
const PLAYER_COLORS = ['#ff4fd8', '#41e2ff', '#ffe14a', '#7dff5a', '#ff8a3d', '#b48cff', '#ff4a4a', '#4affc3'];
// team games: red team (0) and blue team (1), each player a shade of their team colour
export const TEAM_COLORS = [['#ff4a4a', '#ff7a3d', '#ff9a8a', '#d8283a', '#ff6464', '#e8502a', '#ffb4a8', '#c0303a'],
  ['#41b8ff', '#4a7bff', '#8ad0ff', '#2a8cf0', '#6fa0ff', '#3ad0ff', '#a8c8ff', '#2a5ce0']];
export const TEAM_NAMES = ['RED', 'BLUE'];
const r2 = v => Math.round(v * 100) / 100;

export class World {
  constructor(map, { send, seed = 1234, bots = 0, fragLimit = 10, cops = true, teams = false } = {}) {
    this.map = map;
    this._send = send || (() => {});
    this.send = (pid, m) => { const p = this.players.get(pid); if (p && p.bot) return; this._send(pid, m); };
    this.rng = mulberry32(seed);
    this.players = new Map();
    this.cars = new Map();
    this.peds = new Map();
    this.nextId = 1;
    this.time = 0;
    this.tickN = 0;
    this.clock = 22.5;                 // game hour: always summer dusk, just after sunset (T shifts it)
    this.weather = { k: 'clear', i: 0, next: 1e9 };
    this.snow = 0;                     // summer: no snow, no weather
    this.events = [];
    this._xres = new Map();               // junction node → the AI car crossing it
    this._spawnParkedCars();
    // weapons & deathmatch
    this.pickups = new Map(); this.projs = []; this.fires = [];
    this.knocked = new Map(); this.mines = []; this.oils = [];
    if (!this.map._knocked) this.map._knocked = this.knocked; // fences that are down no longer block walkers
    this.cops = cops !== false;        // false: no police at all, crimes go unpunished
    this.teams = !!teams;              // true: red vs blue, no friendly fire, team frags win
    this.teamScore = [0, 0];
    this.fragLimit = this.teams ? Math.max(fragLimit, 1) * 2 : fragLimit; this.roundEnd = 0; this.nextBot = 9001;
    this._spawnPickups();
    this._spawnTank();
    for (let i = 0; i < bots; i++) this.addBot();
  }

  id() { return this.nextId++; }
  R() { return this.rng(); }

  // ------------------------------------------------------------------ players
  addPlayer(pid, name) {
    const [sx, sy] = this._spawnPoint(this.players.size > 0 ? 220 : 30);
    const team = this._pickTeam();
    const p = { id: pid, name: (name || 'Player').slice(0, 16), team, color: this._freeColor(team),
      x: sx, y: sy, a: 0, hp: 100, car: -1, kills: 0, money: 1000, wanted: 0, lastCrime: -999, seen: 0, anim: 0, dead: false, w: W.pistol };
    this.players.set(pid, p);
    this._rebalance();
    // populate the neighbourhood right away so the city feels alive
    for (let i = 0; i < 30; i++) this._spawnPed(sx, sy, 10);
    for (let i = 0; i < 14; i++) this._spawnTraffic(sx, sy, false, null, 25);
    this.send(pid, { type: 'welcome', id: pid, x: sx, y: sy, color: p.color, fragLimit: this.fragLimit, cops: this.cops, teams: this.teams, team: p.team });
    this._roster();
    return p;
  }
  removePlayer(pid) {
    const p = this.players.get(pid); if (!p) return;
    if (p.car >= 0) { const c = this.cars.get(p.car); if (c && c.drv === pid) c.drv = null; }
    this.players.delete(pid);
    this._rebalance();
    this._roster();
  }
  _freeColor(team = -1) {
    const pal = this.teams && team >= 0 ? TEAM_COLORS[team] : PLAYER_COLORS;
    const used = new Set([...this.players.values()].map(p => p.color));
    return pal.find(c => !used.has(c)) || pal[this.players.size % pal.length];
  }
  // join the smaller team (ties: the team with fewer humans, then red)
  _pickTeam(bot = false) {
    if (!this.teams) return -1;
    const n = [0, 0], h = [0, 0];
    for (const p of this.players.values()) if (p.team >= 0) { n[p.team]++; if (!p.bot) h[p.team]++; }
    if (n[0] !== n[1]) return n[0] < n[1] ? 0 : 1;
    if (!bot && h[0] !== h[1]) return h[0] < h[1] ? 0 : 1;
    return 0;
  }
  // true when a and b are on the same team (never in free-for-all)
  mates(a, b) { return this.teams && a && b && a !== b && a.team >= 0 && a.team === b.team; }
  // keep teams even when someone leaves: a bot switches sides
  _rebalance() {
    if (!this.teams) return;
    const n = [0, 0]; for (const p of this.players.values()) if (p.team >= 0) n[p.team]++;
    if (Math.abs(n[0] - n[1]) < 2) return;
    const big = n[0] > n[1] ? 0 : 1;
    const b = [...this.players.values()].find(p => p.bot && p.team === big);
    if (b) { b.team = 1 - big; b.color = this._freeColor(b.team); b.ai.t = null; }
  }
  addBot() {
    const id = this.nextBot++;
    const [x, y] = this._spawnPoint(260);
    const name = BOT_NAMES[(id - 9001) % BOT_NAMES.length] + ' [BOT]';
    const team = this._pickTeam(true);
    const p = { id, name, team, color: this._freeColor(team), x, y, a: 0, hp: 100, armor: 0, car: -1, kills: 0, money: 0, wanted: 0, lastCrime: -999,
      anim: 0, dead: false, deadT: 0, bot: true, ammo: startAmmo(), w: W.pistol,
      ai: { t: null, think: 0, fire: 1, pk: null, wander: null, strafe: 1, strafeT: 0, stuck: 0, los: false, lx: x, ly: y } };
    this.players.set(id, p);
    this._roster();
    return p;
  }
  _roster() {
    const players = [...this.players.values()].map(p => [p.id, p.name, p.color, p.bot ? 1 : 0, p.team ?? -1]);
    for (const p of this.players.values()) this.send(p.id, { type: 'roster', players });
  }
  // Random walkable point near centrum, away from other living players when possible.
  _spawnPoint(rad = 260) {
    const [x, y] = this.map.spawn, g = this.map.pedGraph;
    let best = null, bs = -1;
    for (let k = 0; k < 24; k++) {
      const a = this.R() * Math.PI * 2, d = Math.sqrt(this.R()) * rad;
      const u = g.nearest(x + Math.cos(a) * d, y + Math.sin(a) * d, 60);
      if (u < 0 || this.map.trapped.has(u)) continue; // walled-in courtyard or passage: no way out
      const px = g.x(u) + (this.R() - 0.5) * 2, py = g.y(u) + (this.R() - 0.5) * 2;
      if (this.map.solid(px, py) || this.map.water(px, py) || this.map.underDeck(px, py)) continue;
      // the nudge off the path must not cross a wall into a neighbouring pocket
      const ox = px - g.x(u), oy = py - g.y(u), ol = Math.hypot(ox, oy);
      if (ol > 0.05 && this.map.raycast(g.x(u), g.y(u), ox / ol, oy / ol, ol) < ol - 0.01) continue;
      let near = 999;
      for (const o of this.players.values()) if (!o.dead) near = Math.min(near, Math.hypot(o.x - px, o.y - py));
      const sc = Math.min(near, 60);
      if (sc > bs) { bs = sc; best = [px, py]; }
      if (sc >= 60 && k > 4) break;
    }
    return best || [x, y];
  }

  _spawnPickups() {
    const g = this.map.pedGraph, n = g.adj.length, [sx, sy] = this.map.spawn;
    const kinds = [[W.pistol, 3], [W.mg, 3], [W.shotgun, 2.5], [W.electro, 1.4], [W.flame, 1.4], [W.rocket, 1.2], [W.grenade, 2], [W.molotov, 2], [PICK_HEALTH, 2.6], [PICK_ARMOR, 2]];
    const tot = kinds.reduce((s, k) => s + k[1], 0);
    const pts = [];
    for (let tries = 0; pts.length < 390 && tries < 30000; tries++) {
      const u = Math.floor(this.R() * n);
      const x = g.x(u), y = g.y(u), d = Math.hypot(x - sx, y - sy);
      if (this.R() > 0.15 + Math.exp(-d / 700)) continue;
      if (this.map.trapped.has(u) || this.map.solid(x, y) || this.map.water(x, y) || this.map.underDeck(x, y)) continue;
      if (pts.some(p => Math.abs(p[0] - x) < 19 && Math.abs(p[1] - y) < 19)) continue;
      pts.push([x, y]);
      let r = this.R() * tot, k = kinds[0][0];
      for (const [kk, w] of kinds) { r -= w; if (r <= 0) { k = kk; break; } }
      const id = this.id();
      this.pickups.set(id, { id, k, x: r2(x), y: r2(y), t: 0 });
    }
  }
  _take(p, id, dist = 4.2) {
    const pk = this.pickups.get(id);
    if (!pk || pk.t > 0 || p.dead || Math.hypot(pk.x - p.x, pk.y - p.y) > dist) return -1;
    pk.t = 30;
    this.event({ k: 'pick', x: pk.x, y: pk.y, id: pk.id, by: p.id, p: pk.k });
    return pk.k;
  }

  handle(pid, msg) {
    const p = this.players.get(pid); if (!p) return;
    switch (msg.type) {
      case 'st': {
        p.x = +msg.x || 0; p.y = +msg.y || 0; p.a = +msg.a || 0; p.hp = clamp(+msg.hp, 0, 100); p.anim = msg.an | 0;
        p.dead = !!msg.dead; p.w = msg.w | 0; p.lv = msg.lv ? 1 : 0; p.z = +msg.z || 0; p.jz = clamp(+msg.j || 0, 0, 3);
        if (msg.car && p.car >= 0) {
          const c = this.cars.get(p.car);
          if (c && c.drv === pid) {
            Object.assign(c, { x: +msg.car.x, y: +msg.car.y, a: +msg.car.a, vx: +msg.car.vx, vy: +msg.car.vy, av: +msg.car.av,
              hp: clamp(+msg.car.hp, -50, CAR_TYPES[c.t].hp), ta: +msg.car.ta || c.a, siren: !!msg.car.sir, brake: !!msg.car.br, sunk: !!msg.car.sunk, parked: false,
              roll: +msg.car.rl || 0, up: !!msg.car.up, ca: clamp(msg.car.ca | 0, 0, c.ca || 0), lv: msg.car.lv ? 1 : 0, z: +msg.car.z || 0 });
            if (c.hp <= 0 && !c.burn && !c.wreck && !c.sunk) c.burn = 7;
          }
        }
        break;
      }
      case 'enter': {
        const c = this.cars.get(msg.id);
        if (!c || c.hp <= 0 || c.wreck || p.car >= 0) { this.send(pid, { type: 'enterFail' }); break; }
        if (Math.hypot(c.x - p.x, c.y - p.y) > 6) { this.send(pid, { type: 'enterFail' }); break; }
        if (typeof c.drv === 'number' && c.drv !== pid && this.mates(p, this.players.get(c.drv))) { // a teammate is driving: ride along
          let n = 0; for (const o of this.players.values()) if (o.car === c.id && o.id !== c.drv) n++;
          if (n >= 3) { this.send(pid, { type: 'enterFail', full: true }); break; }
          p.car = c.id; this.send(pid, { type: 'ride', id: c.id, t: c.t, by: c.drv });
          this.event({ k: 'door', x: c.x, y: c.y });
          break;
        }
        if (typeof c.drv === 'number' && c.drv !== pid) {
          const other = this.players.get(c.drv);
          if (other) { other.car = -1; this.send(other.id, { type: 'ejected', by: pid }); }
          this._crime(p, 1);
        } else if (c.drv === 'ai') {
          this._ejectAI(c, p);
          this._crime(p, c.t === CAR.police ? 2 : 0.5);
        }
        c.drv = pid; c.ai = null; c.parked = false; p.car = c.id;
        if (c.t === CAR.tank) { this._crime(p, 3); this.event({ k: 'tank', by: pid }); }
        this.send(pid, { type: 'entered', car: this._carFull(c) });
        this.event({ k: 'door', x: c.x, y: c.y });
        break;
      }
      case 'exit': {
        const c = this.cars.get(p.car);
        if (c && c.drv === pid) {
          if (msg.car) Object.assign(c, { x: +msg.car.x, y: +msg.car.y, a: +msg.car.a, vx: +msg.car.vx, vy: +msg.car.vy, av: +msg.car.av, hp: +msg.car.hp, up: !!msg.car.up, roll: msg.car.up ? Math.PI : 0, ca: clamp(msg.car.ca | 0, 0, c.ca || 0), lv: msg.car.lv ? 1 : 0, z: +msg.car.z || 0 });
          if (c.up && !c.burn && !c.wreck) c.burn = 7;
          c.drv = null; c.siren = false; c.brake = false;
          this.event({ k: 'door', x: c.x, y: c.y });
        }
        p.car = -1;
        break;
      }
      case 'shoot': {
        const wi = clamp(msg.w | 0, 0, WEAPONS.length - 1), w = WEAPONS[wi];
        const shots = (Array.isArray(msg.shots) ? msg.shots : [[msg.a, msg.d || 30]]).slice(0, 8).map(s => [r2(+s[0] || 0), r2(clamp(+s[1] || 0, 0, 60))]);
        const ev = { k: 'shot', x: r2(msg.x), y: r2(msg.y), w: wi, s: shots, by: pid };
        if (msg.tx !== undefined) { ev.tx = r2(msg.tx); ev.ty = r2(msg.ty); }
        if (msg.gw) ev.gw = 1;
        this.event(ev);
        if (w.kind !== 'melee') this._panic(msg.x, msg.y, 30);
        const hits = (Array.isArray(msg.hits) ? msg.hits : msg.hit ? [msg.hit] : []).slice(0, 10);
        const dmg = w.kind === 'flame' ? 14 : w.dmg;
        for (const h of hits) if (h && typeof h === 'object') this._applyHit(p, h, dmg, w.kind);
        // shooting near police is a crime
        if (w.kind !== 'melee' || hits.length) for (const c of this.cars.values()) if (c.t === CAR.police && c.drv === 'ai' && Math.hypot(c.x - p.x, c.y - p.y) < 60) { this._crime(p, 1); break; }
        break;
      }
      case 'pickup': {
        const k = this._take(p, msg.id);
        if (k >= 0) this.send(pid, { type: 'got', k, n: k < PICK_HEALTH ? WEAPONS[k].pickup : 0 });
        break;
      }
      case 'proj': {
        if (!PROJ_KINDS.includes(msg.p)) break;
        this.event({ k: 'proj', p: msg.p, x: r2(msg.x), y: r2(msg.y), a: r2(msg.a), by: pid });
        this._panic(msg.x, msg.y, 25);
        break;
      }
      case 'boom': {
        if (!PROJ_KINDS.includes(msg.p) || Math.hypot(msg.x - p.x, msg.y - p.y) > 120) break;
        if (msg.p === 'shell' && !(this.cars.get(p.car)?.t === CAR.tank)) break;
        this._boom(+msg.x, +msg.y, msg.p, pid);
        break;
      }
      case 'knock': {
        const pr = this.map.props.list[msg.id | 0];
        if (!pr || this.knocked.has(msg.id | 0) || Math.hypot(pr[1] - p.x, pr[2] - p.y) > 12) break;
        this._knock(msg.id | 0, clamp(+msg.vx || 0, -40, 40), clamp(+msg.vy || 0, -40, 40));
        break;
      }
      case 'shop': {
        const sh = this.map.shops[msg.id | 0], c = this.cars.get(p.car);
        if (!sh || !c || c.drv !== pid || Math.hypot(c.x - sh.x, c.y - sh.y) > sh.r + 4) break;
        if (p.money < sh.price) { this.send(pid, { type: 'msg', text: `${sh.name}: you need $${sh.price}` }); break; }
        if (CW[sh.sells] && c.cw === CW[sh.sells] && c.ca >= CAR_WEAPONS[c.cw].ammo) break;
        p.money -= sh.price;
        if (CW[sh.sells]) { c.cw = CW[sh.sells]; c.ca = CAR_WEAPONS[c.cw].ammo; }
        else if (sh.sells === 'respray') {
          let col; do col = Math.floor(this.R() * CAR_COLORS.length); while (col === c.col && CAR_COLORS.length > 1);
          c.col = col; p.wanted = 0;
          for (const o of this.cars.values()) if (o.ai && o.ai.chase === pid) { o.ai.chase = null; o.siren = false; }
          for (const e of this.peds.values()) if (e.chase === pid) { e.st = 0; e.u = -1; e.chase = null; }
        } else if (sh.sells === 'repair') { c.hp = CAR_TYPES[c.t].hp; c.burn = 0; }
        this.send(pid, { type: 'bought', id: sh.id, cw: c.cw || 0, ca: c.ca || 0, col: c.col, hp: c.hp });
        this.event({ k: 'shop', x: r2(sh.x), y: r2(sh.y) });
        break;
      }
      case 'oil': {
        const c = this.cars.get(p.car);
        if (!c || c.drv !== pid || c.cw !== CW.oil || Math.hypot(msg.x - c.x, msg.y - c.y) > 6) break;
        this.oils.push({ x: r2(+msg.x), y: r2(+msg.y), t: 45 }); if (this.oils.length > 80) this.oils.shift();
        this.event({ k: 'oil', x: r2(+msg.x), y: r2(+msg.y) });
        break;
      }
      case 'mine': {
        const c = this.cars.get(p.car);
        if (!c || c.drv !== pid || c.cw !== CW.mines || Math.hypot(msg.x - c.x, msg.y - c.y) > 6) break;
        this.mines.push({ id: this.id(), x: r2(+msg.x), y: r2(+msg.y), by: pid, arm: 1.0, t: 120 }); if (this.mines.length > 60) this.mines.shift();
        break;
      }
      case 'tp': { // autoplay sightseeing jump
        if (this.time - (p.tpT || -9) < 2) break;
        p.tpT = this.time;
        if (p.car >= 0) { const c = this.cars.get(p.car); if (c && c.drv === pid) c.drv = null; p.car = -1; }
        p.x = +msg.x || p.x; p.y = +msg.y || p.y;
        for (let i = 0; i < 30; i++) this._spawnPed(p.x, p.y, 10);
        for (let i = 0; i < 14; i++) this._spawnTraffic(p.x, p.y, false, null, 25);
        break;
      }
      case 'hit': this._applyHit(p, msg, msg.dmg || 100); break;
      case 'bonus': { // splat combo reward (validated loosely: must have just run someone over)
        const n = clamp(msg.n | 0, 2, 8);
        if (p.car >= 0 && this.time - (p.lastSplat || -9) < 1) p.money += (n - 1) * 50;
        break;
      }
      case 'died': {
        if (p.dead && p.diedT > this.time - 2) break;
        p.dead = true; p.diedT = this.time;
        this._frag(p, msg.by);
        p.wanted = 0; p.car = -1; p.money = Math.max(0, p.money - 100);
        if (msg.carId != null) { const c = this.cars.get(msg.carId); if (c && c.drv === pid) c.drv = null; }
        break;
      }
      case 'respawn': {
        const [x, y] = this._spawnPoint(); p.x = x; p.y = y; p.hp = 100; p.dead = false; p.lv = 0; p.z = 0;
        for (let i = 0; i < 20; i++) this._spawnPed(x, y, 10);
        for (let i = 0; i < 8; i++) this._spawnTraffic(x, y, false, null, 25);
        this.send(pid, { type: 'spawn', x, y });
        break;
      }
      case 'explode': { // client-owned car blew up
        const c = this.cars.get(msg.id);
        if (c && (c.drv === pid || c.drv === null)) { c.hp = 0; c.burn = 0.01; }
        break;
      }
      case 'horn': this.event({ k: 'horn', x: p.x, y: p.y, id: p.car }); this._panic(p.x, p.y, 12, true); break;
      case 'cmd': {
        if (msg.time) this.clock = (this.clock + msg.time + 24) % 24;
        break;
      }
    }
  }

  _applyHit(p, h, dmg, kind = 'bullet') {
    if (h.k === 'ped') {
      const e = this.peds.get(h.id);
      if (e && e.st !== 2) {
        if (h.how === 'car') {
          const vx = clamp(+h.vx || 0, -40, 40), vy = clamp(+h.vy || 0, -40, 40);
          if (dmg < e.hp) { // knocked down, gets up and runs
            e.hp -= dmg; this._knockPed(e, vx * 0.7, vy * 0.7); this._crime(p, e.cop ? 1 : 0.3);
            this.event({ k: 'bump', x: r2(e.x), y: r2(e.y), id: e.id }); return;
          }
          e.hp = 0; this._killPed(e, 'splat', vx, vy); p.money += 10; p.lastSplat = this.time; this._crime(p, e.cop ? 2 : 0.6); return;
        }
        e.hp -= dmg;
        if (e.hp <= 0) { this._killPed(e, h.how === 'car' ? 'splat' : kind === 'flame' || kind === 'electro' ? 'burn' : 'shot'); p.money += 10; p.kills += 0; this._crime(p, e.cop ? 2 : 0.6); }
        else if (!e.cop) { e.st = 1; e.fleeT = 7; e.fx = p.x; e.fy = p.y; e.fs = 8; } // wounded: sprint away
        else { e.st = 3; e.chase = p.id; this._crime(p, 1); }
      }
    } else if (h.k === 'car') {
      const c = this.cars.get(h.id);
      if (!c || c.wreck) return;
      const arm = CAR_TYPES[c.t].armor || 1;
      if (h.how === 'crush') { // run over by the tank
        const tk = this.cars.get(p.car); if (!tk || tk.t !== CAR.tank || Math.hypot(tk.x - c.x, tk.y - c.y) > 9) return;
        if (typeof c.drv !== 'number') { // flattened under the tracks: a wreck on the spot, no fireball
          c.wreck = true; c.wreckT = 60; c.hp = 0; c.burn = 0; c.siren = false; c.parked = false; c.vx = c.vy = 0;
          if (c.drv === 'ai') { c.drv = null; c.ai = null; }
          this.event({ k: 'crush', x: r2(c.x), y: r2(c.y), id: c.id });
          if (c.t === CAR.police) this._crime(p, 1); else this._crime(p, 0.3);
          return;
        }
        dmg = 400;
      }
      const cd = dmg * (h.how === 'crush' ? 1 : CAR_DMG[kind] ?? 0.12) * arm;
      if (typeof c.drv === 'number' && c.drv !== p.id) { this.send(c.drv, { type: 'dmg', car: true, amount: cd, by: p.id }); return; }
      c.hp -= cd;
      if (c.drv === 'ai' && c.ai) { c.ai.panic = 8; }
      if (c.hp <= 0 && !c.burn) c.burn = 7 + this.R() * 3; // burns for a while before it blows
      if (c.t === CAR.police) this._crime(p, 1);
    } else if (h.k === 'player') {
      const o = this.players.get(h.id);
      if (o && o !== p && !o.dead && !this.mates(o, p)) {
        if (h.how === 'car' && o.car < 0) {
          const vx = clamp(+h.vx || 0, -40, 40) * 0.6, vy = clamp(+h.vy || 0, -40, 40) * 0.6;
          if (o.bot) { o.kvx = vx; o.kvy = vy; } else this.send(o.id, { type: 'shove', vx, vy });
        }
        this._hurt(o, dmg, p.id);
      }
    }
  }

  // Damage any player: bots are simulated here, humans own their health on the client.
  _hurt(o, dmg, by, toCar = false) {
    if (this.mates(o, this.players.get(by))) return; // no friendly fire
    if (!o.bot) { const inCar = toCar && o.car >= 0; this.send(o.id, { type: 'dmg', amount: inCar ? dmg * 0.18 : dmg, by, car: inCar }); return; }
    if (o.dead || this.roundEnd) return;
    const ab = Math.min(o.armor, dmg * 0.6); o.armor -= ab; dmg -= ab;
    o.hp -= dmg;
    const att = this.players.get(by);
    if (att && att !== o && !att.dead && !this.mates(att, o)) o.ai.t = att.id;
    if (o.hp <= 0) {
      o.hp = 0; o.dead = true; o.deadT = 3.5;
      this.event({ k: 'wasted', x: r2(o.x), y: r2(o.y), id: o.id });
      this._frag(o, by);
    }
  }

  _knock(id, vx, vy) {
    const pr = this.map.props.list[id];
    const k = { x: pr[1], y: pr[2], a: pr[3], vx, vy, va: (this.R() - 0.5) * 12, t: 0 };
    this.knocked.set(id, k);
    this.event({ k: 'knock', id, x: r2(pr[1]), y: r2(pr[2]), vx: r2(vx), vy: r2(vy), va: r2(k.va) });
  }

  // Roll a car over: lands upright after a full roll, or on its roof (then it burns and blows up).
  // Cars no longer flip or roll over; crashes and blasts still push and damage them.
  _flipCar(c, strength = 0.5) {
    return;
    if (c.rollV || c.wreck || c.sunk || typeof c.drv === 'number' || CAR_TYPES[c.t].noFlip) return;
    c.rollV = 10 + strength * 6; c.rollTo = (strength > 0.75 || this.R() < 0.55) ? Math.PI : Math.PI * 2; c.roll = c.roll || 0;
    c.parked = false;
  }

  // Deathmatch scoring. Killing yourself costs a frag, like GTA 2.
  _frag(victim, byId) {
    if (this.roundEnd) return;
    const k = this.players.get(byId);
    if (k && k !== victim && this.mates(k, victim)) return; // can't happen (no friendly fire), never scores
    if (k && k !== victim) { k.kills += 1; k.money += 500; this.send(k.id, { type: 'msg', text: `You wasted ${victim.name}!` }); if (this.teams) this.teamScore[k.team]++; }
    else if (k === victim) { victim.kills -= 1; if (this.teams) this.teamScore[victim.team] = Math.max(0, this.teamScore[victim.team] - 1); }
    this.event({ k: 'frag', by: k ? k.id : 0, id: victim.id });
    if (this.teams) {
      const t = k && k !== victim ? k.team : -1;
      if (t >= 0 && this.teamScore[t] >= this.fragLimit) {
        this.roundEnd = this.time + 8;
        for (const p of this.players.values()) this.send(p.id, { type: 'win', team: t, id: k.id, name: TEAM_NAMES[t] + ' TEAM' });
      }
    } else if (k && k !== victim && k.kills >= this.fragLimit) {
      this.roundEnd = this.time + 8;
      for (const p of this.players.values()) this.send(p.id, { type: 'win', id: k.id, name: k.name });
    }
  }

  _newRound() {
    this.roundEnd = 0; this.teamScore = [0, 0];
    for (const p of this.players.values()) {
      p.kills = 0; p.wanted = 0;
      if (p.car >= 0) { const c = this.cars.get(p.car); if (c && c.drv === p.id) c.drv = null; p.car = -1; }
      const [x, y] = this._spawnPoint();
      p.x = x; p.y = y; p.hp = 100; p.dead = false; p.lv = 0; p.z = 0;
      if (p.bot) { p.armor = 0; p.ammo = startAmmo(); p.w = W.pistol; p.ai.t = null; p.ai.pk = null; }
      else this.send(p.id, { type: 'spawn', x, y, round: true });
    }
    for (const pk of this.pickups.values()) pk.t = 0;
    this.event({ k: 'round' });
  }

  // Explosion from a rocket / grenade / molotov.
  _boom(x, y, kind, by) {
    const w = projSpec(kind), R = w.radius;
    const owner = this.players.get(by);
    this.event({ k: 'explode', x: r2(x), y: r2(y), r: R, dm: w.dmg, by, p: kind });
    for (const e of this.peds.values()) if (e.st !== 2 && Math.hypot(e.x - x, e.y - y) < R) {
      this._killPed(e, 'burn');
      if (owner && !owner.bot) { owner.money += 10; this._crime(owner, e.cop ? 2 : 0.6); }
    }
    for (const o of this.cars.values()) {
      if (o.wreck || typeof o.drv === 'number') continue;
      const d = Math.hypot(o.x - x, o.y - y);
      if (d < R + 1.5) {
        const f = 1 - d / (R + 1.5);
        o.hp -= w.dmg * 1.5 * f * (CAR_TYPES[o.t].armor || 1); o.parked = false;
        const k = 8 * f / (d || 1); o.vx += (o.x - x) * k; o.vy += (o.y - y) * k; o.av += (this.R() - 0.5) * 4;
        if (o.hp <= 0 && !o.burn) o.burn = 3 + this.R() * 2;
        if (f > 0.3) this._flipCar(o, f);
      }
    }
    this._blastProps(x, y, R + 2);
    for (const b of this.players.values()) if (b.bot && !b.dead) {
      const d = Math.hypot(b.x - x, b.y - y);
      if (d < R) this._hurt(b, w.dmg * (1 - d / R * 0.6), by);
    }
    if (kind === 'molotov') this.fires.push({ x, y, t: 5, by });
    this._panic(x, y, 40);
  }

  _crime(p, amount) {
    if (!this.cops) return; // no police in this game: nobody comes after you
    p.wanted = clamp(p.wanted + amount * 0.75, 0, 5); // crimes count a bit less: fewer stars, fewer cops
    p.lastCrime = this.time;
  }

  setWeather(k) {
    this.weather = { k, i: 0.5 + this.R() * 0.5, next: 180 + this.R() * 240 };
    this.event({ k: 'weather', w: k });
  }

  event(e) { this.events.push(e); }

  // ------------------------------------------------------------------ spawning
  _spawnParkedCars() {
    const m = this.map;
    const classes = new Set(['residential', 'service', 'tertiary', 'unclassified', 'living_street']);
    let n = 0;
    for (const r of m.roads) {
      const cls = m.roadClasses[r.c]; if (!classes.has(cls)) continue;
      const w = { residential: 7, service: 4.5, tertiary: 9, unclassified: 7, living_street: 6 }[cls];
      const p = r.p;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const ax = p[k], ay = p[k + 1], bx = p[k + 2], by = p[k + 3];
        const L = Math.hypot(bx - ax, by - ay); if (L < 12) continue;
        const dx = (bx - ax) / L, dy = (by - ay) / L;
        for (let d = 6; d < L - 6; d += 7 + this.R() * 14) {
          if (this.R() > (cls === 'service' ? 0.25 : 0.33)) continue;
          const side = cls === 'service' ? 0 : (this.R() < 0.5 ? 1 : -1);
          const off = side * (w / 2 - 0.85);
          const x = ax + dx * d - dy * off, y = ay + dy * d + dx * off;
          const a = Math.atan2(dy, dx) + (side < 0 ? Math.PI : 0);
          const car = this._makeCar(this._randType(false), x, y, a);
          if (this._blocked(car)) continue;
          car.parked = true; car.drv = null;
          this.cars.set(car.id, car); n++;
        }
      }
    }
    this.parkedCount = n;
  }

  _randType(traffic) {
    const ok = (T) => T.w > 0 && (traffic ? !T.parkedOnly : T.key !== 'bus');
    const tot = CAR_TYPES.reduce((s, T) => s + (ok(T) ? T.w : 0), 0);
    let r = this.R() * tot;
    for (let i = 0; i < CAR_TYPES.length; i++) if (ok(CAR_TYPES[i])) { r -= CAR_TYPES[i].w; if (r <= 0) return i; }
    return CAR.sedan;
  }

  // The hidden tank: parked at a random quiet dead end somewhere in the city (a new place every game
  // and every time it comes back after being destroyed)
  _spawnTank() {
    const g = this.map.carGraph, m = this.map;
    if (!this._deadEnds) {
      this._deadEnds = [];
      for (let i = 0; i < g.n; i++) {
        if (g.adj[i].length !== 1) continue;
        const x = g.x(i), y = g.y(i);
        if (x < 150 || y < 150 || x > m.widthM - 150 || y > m.heightM - 150) continue;
        const nb = g.adj[i][0][0], a = Math.atan2(g.y(nb) - y, g.x(nb) - x);
        let ok = true; // room for a 7.7 x 3.7 m tank
        for (let d = -4; d <= 4 && ok; d += 2) for (let s = -2; s <= 2 && ok; s += 2)
          if (m.solid(x + Math.cos(a) * d - Math.sin(a) * s, y + Math.sin(a) * d + Math.cos(a) * s) || m.water(x + Math.cos(a) * d, y + Math.sin(a) * d)) ok = false;
        if (ok && !m.underDeck(x, y)) this._deadEnds.push([i, a]);
      }
    }
    if (!this._deadEnds.length) return;
    const [u, a] = this._deadEnds[Math.floor(this.R() * this._deadEnds.length)];
    const c = this._makeCar(CAR.tank, g.x(u), g.y(u), a);
    c.parked = true; c.keep = true; c.cw = CW.cannon; c.ca = 999; c.ta = a;
    this.cars.set(c.id, c); this.tankId = c.id; this.tankT = 0;
    return c;
  }

  _makeCar(t, x, y, a) {
    let col = Math.floor(this.R() * CAR_COLORS.length);
    if (t === CAR.police) col = 14; else if (t === CAR.bus) col = 15; else if (t === CAR.taxi) col = 16;
    else if (t === CAR.tractor) col = 17; else if (t === CAR.tank) col = 18;
    else if (t === CAR.amazon || t === CAR.epa) col = [0, 2, 3, 4, 5, 6, 9, 11][Math.floor(this.R() * 8)];
    return { id: this.id(), t, col, x, y, a, vx: 0, vy: 0, av: 0, hp: CAR_TYPES[t].hp, drv: null, ai: null,
      burn: 0, wreck: false, wreckT: 0, siren: false, brake: false, sunk: false, parked: false };
  }

  _blocked(car) {
    const T = CAR_TYPES[car.t];
    const c = Math.cos(car.a), s = Math.sin(car.a);
    for (const [lx, ly] of [[T.len / 2, T.wid / 2], [T.len / 2, -T.wid / 2], [-T.len / 2, T.wid / 2], [-T.len / 2, -T.wid / 2], [0, 0]]) {
      const x = car.x + lx * c - ly * s, y = car.y + lx * s + ly * c;
      const m = this.map.mat(x, y);
      if (m === MAT.BUILDING || m === MAT.WATER || this.map.underDeck(x, y)) return true;
    }
    for (const o of this.cars.values()) if (Math.hypot(o.x - car.x, o.y - car.y) < (T.len + CAR_TYPES[o.t].len) / 2 + 0.5) return true;
    return false;
  }

  _laneOffset(g, u, v) {
    const w = (g.adj[u].find(e => e[0] === v) || [0, 7])[1];
    const twoWay = g.adj[v].some(e => e[0] === u);
    return twoWay ? clamp(w / 4, 1.3, 3) : 0;
  }

  _spawnTraffic(px, py, police = false, target = null, minD = 70) {
    const g = this.map.carGraph;
    for (let tries = 0; tries < 12; tries++) {
      const ang = this.R() * Math.PI * 2, dist = police ? 90 + this.R() * 60 : Math.max(minD + 10, 85) * (minD < 70 ? 0.4 : 1) + this.R() * 120;
      const u = g.nearest(px + Math.cos(ang) * dist, py + Math.sin(ang) * dist, 60);
      if (u < 0 || !g.adj[u].length) continue;
      const d = Math.hypot(g.x(u) - px, g.y(u) - py);
      if (d < minD) continue;
      const [v, w] = g.adj[u][Math.floor(this.R() * g.adj[u].length)];
      let t = police ? CAR.police : this._randType(w >= 11);
      if (!police && this.cops && this.R() < 0.012) t = CAR.police; // the odd patrol car
      const a = Math.atan2(g.y(v) - g.y(u), g.x(v) - g.x(u));
      const off = this._laneOffset(g, u, v);
      const car = this._makeCar(t, g.x(u) - Math.sin(a) * off, g.y(u) + Math.cos(a) * off, a);
      if (this._blocked(car)) continue;
      car.drv = 'ai';
      car.ai = { u, v, w: -1, route: [u, v], ri: 0, stuck: 0, stuckT: 0, rev: 0, panic: 0, chase: target, path: null, pathT: 0, pi: 0, honk: 0 };
      this._ensureRoute(car.ai);
      const T = CAR_TYPES[t]; const sp = 6;
      car.vx = Math.cos(a) * sp; car.vy = Math.sin(a) * sp;
      if (T) this.cars.set(car.id, car);
      return car;
    }
    return null;
  }

  // ---- traffic routing: every car drives somewhere. It picks a destination 250-900 m away and
  // follows the quickest route there (main roads count as faster), then picks the next one.
  _plan(from, prev) {
    const g = this.map.carGraph, fx = g.x(from), fy = g.y(from);
    const wk = w => (w >= 11 ? 0.72 : w >= 9 ? 0.82 : 1);
    for (let tries = 0; tries < 4; tries++) {
      let dest = -1;
      for (let k = 0; k < 12; k++) {
        const n = Math.floor(this.R() * g.n), d = Math.hypot(g.x(n) - fx, g.y(n) - fy);
        if (d > 250 && d < 900 && g.adj[n].length + g.radj[n].length >= 3) { dest = n; break; }
      }
      if (dest < 0) continue;
      const p = astar(g, from, dest, 6000, wk);
      if (p && p.length > 2 && p[1] !== prev) return p.slice(1);
    }
    return null;
  }
  _ensureRoute(ai) {
    const g = this.map.carGraph;
    if (ai.ri > 60) { ai.route = ai.route.slice(ai.ri); ai.ri = 0; }
    let guard = 0;
    while (ai.route.length - ai.ri < 5 && guard++ < 6) {
      const r = ai.route, last = r[r.length - 1], prev = r.length > 1 ? r[r.length - 2] : -1;
      const p = this._plan(last, prev);
      if (p) r.push(...p); else r.push(this._pickNext(g, last, prev));
    }
    ai.u = ai.route[ai.ri]; ai.v = ai.route[ai.ri + 1]; ai.w = ai.route[ai.ri + 2];
  }
  _degree(n) {
    if (!this._deg) {
      const g = this.map.carGraph; this._deg = new Uint8Array(g.n);
      for (let i = 0; i < g.n; i++) this._deg[i] = new Set([...g.adj[i].map(e => e[0]), ...g.radj[i].map(e => e[0])]).size;
    }
    return this._deg[n];
  }

  _pickNext(g, v, u) {
    const opts = g.adj[v].filter(e => e[0] !== u);
    if (!opts.length) return g.adj[v].length ? g.adj[v][0][0] : u;
    // prefer going straight-ish
    const ax = g.x(v) - g.x(u), ay = g.y(v) - g.y(u);
    const weights = opts.map(([n]) => {
      const bx = g.x(n) - g.x(v), by = g.y(n) - g.y(v);
      const c = (ax * bx + ay * by) / ((Math.hypot(ax, ay) * Math.hypot(bx, by)) || 1);
      return 0.5 + Math.max(0, c) * 1.5;
    });
    let r = this.R() * weights.reduce((s, x) => s + x, 0);
    for (let i = 0; i < opts.length; i++) { r -= weights[i]; if (r <= 0) return opts[i][0]; }
    return opts[0][0];
  }

  _spawnPed(px, py, minD = 45) {
    const g = this.map.pedGraph;
    for (let tries = 0; tries < 10; tries++) {
      const ang = this.R() * Math.PI * 2, dist = minD + this.R() * (145 - minD);
      const u = g.nearest(px + Math.cos(ang) * dist, py + Math.sin(ang) * dist, 50);
      if (u < 0 || !g.adj[u].length) continue;
      const v = g.adj[u][Math.floor(this.R() * g.adj[u].length)][0];
      const side = this.R() < 0.5 ? 1 : -1;
      const e = { id: this.id(), x: 0, y: 0, a: 0, u, v, side, st: 0, hp: 60, skin: Math.floor(this.R() * 10),
        spd: 1.1 + this.R() * 0.6, fleeT: 0, fx: 0, fy: 0, deadT: 0 };
      const [tx, ty] = this._pedTarget(e, u, v, true);
      if (this.map.solid(tx, ty) || this.map.water(tx, ty) || this.map.underDeck(tx, ty)) continue;
      e.x = tx; e.y = ty;
      this.peds.set(e.id, e);
      return e;
    }
  }

  _pedTarget(e, u, v, atU = false) {
    const g = this.map.pedGraph;
    const w = (g.adj[u].find(x => x[0] === v) || [0, 2])[1];
    const dx = g.x(v) - g.x(u), dy = g.y(v) - g.y(u), l = Math.hypot(dx, dy) || 1;
    const off = w >= 6 ? (w / 2 + 1.3) * e.side : 0;
    const n = atU ? u : v;
    return [g.x(n) - dy / l * off, g.y(n) + dx / l * off];
  }

  _ejectAI(c, p) {
    const s = Math.sin(c.a), co = Math.cos(c.a);
    const T = CAR_TYPES[c.t];
    const x = c.x + s * (T.wid / 2 + 0.6), y = c.y - co * (T.wid / 2 + 0.6);
    const e = { id: this.id(), x, y, a: c.a, u: -1, v: -1, side: 1, st: 1, hp: 60, skin: c.t === CAR.police ? 10 : Math.floor(this.R() * 10),
      spd: 1.3, fleeT: 8, fx: p.x, fy: p.y, deadT: 0, cop: c.t === CAR.police, lv: c.lv | 0, z: c.z || 0 };
    if (!this.map.solid(x, y)) this.peds.set(e.id, e);
    c.vx *= 0.3; c.vy *= 0.3;
  }

  _knockPed(e, vx, vy) {
    e.st = 4; e.downT = 1.6 + this.R() * 1.2; e.vx = vx; e.vy = vy; e.va = (this.R() - 0.5) * 12;
  }

  _killPed(e, how, vx = 0, vy = 0) {
    e.st = 2; e.deadT = 25; e.hp = 0;
    if (vx || vy) { // thrown by the car: tumble and slide along the street
      const sp = Math.hypot(vx, vy), k = 0.75 + this.R() * 0.25, side = (this.R() - 0.5) * 0.5;
      e.vx = (vx - vy * side) * k; e.vy = (vy + vx * side) * k; e.va = (this.R() - 0.5) * Math.min(30, sp * 1.2);
    }
    this.event({ k: how === 'shot' ? 'shot_ped' : how, x: r2(e.x), y: r2(e.y), id: e.id });
    this._panic(e.x, e.y, 20);
  }

  _panic(x, y, r, mild = false) {
    for (const e of this.peds.values()) {
      if (e.st === 2 || e.st === 4) continue;
      if (e.st !== 3 && Math.hypot(e.x - x, e.y - y) < r) { e.st = 1; e.fleeT = mild ? 2 : 6 + this.R() * 4; e.fx = x; e.fy = y; e.fs = Math.max(e.fs || 0, mild ? 4.6 : 6.6 + this.R() * 0.9); }
    }
  }

  // ------------------------------------------------------------------ tick
  tick(dt) {
    this.time += dt; this.tickN++;
    // the clock stands still at dusk so the street lights, windows and headlights are always on
    this._weather(dt);
    const all = [...this.players.values()];
    const players = all.filter(p => !p.bot);
    this.map.snow = this.snow;
    this._checkRiders();

    if (this.tickN % 15 === 0) this._population(players);
    if (!this.cars.has(this.tankId) && (this.tankT += dt) > 180) this._spawnTank();
    if (this.roundEnd && this.time >= this.roundEnd) this._newRound();
    for (const pk of this.pickups.values()) if (pk.t > 0) pk.t -= dt;
    // server-side projectiles (bots)
    for (let i = this.projs.length - 1; i >= 0; i--) {
      const q = this.projs[i];
      let det = stepProjectile(q, this.map, dt);
      if (!det && q.k === 'rocket') {
        for (const o of all) if (o.id !== q.owner && !o.dead && Math.hypot(o.x - q.x, o.y - q.y) < 1.3) { det = true; break; }
        if (!det) for (const c of this._carsNearPt(q.x, q.y)) if (!c.sunk && circleVsCar(q.x, q.y, 0.4, c)) { det = true; break; }
      }
      if (det) { this.projs.splice(i, 1); this._boom(q.x, q.y, q.k, q.owner); }
    }
    // knocked props slide, spin and settle; respawn when nobody is looking
    for (const [id, k] of this.knocked) {
      k.t += dt;
      if (k.vx || k.vy) {
        const nx = k.x + k.vx * dt, ny = k.y + k.vy * dt;
        if (this.map.solid(nx, ny)) { k.vx *= -0.4; k.vy *= -0.4; } else { k.x = nx; k.y = ny; }
        k.a += k.va * dt; const f = Math.max(0, 1 - 3 * dt); k.vx *= f; k.vy *= f; k.va *= f;
        if (Math.abs(k.vx) + Math.abs(k.vy) < 0.1) { k.vx = k.vy = 0; }
      }
      if (k.t > 150 && this.tickN % 30 === 0 && !players.some(p => Math.hypot(p.x - k.x, p.y - k.y) < 80)) { this.knocked.delete(id); }
    }
    // mines
    for (let i = this.mines.length - 1; i >= 0; i--) {
      const mi = this.mines[i]; mi.arm -= dt; mi.t -= dt;
      if (mi.t <= 0) { this.mines.splice(i, 1); continue; }
      if (mi.arm > 0) continue;
      let hit = false;
      for (const c of this._carsNearPt(mi.x, mi.y)) if (!c.wreck && !c.sunk && Math.abs(c.x - mi.x) < 3 && Math.abs(c.y - mi.y) < 3 && circleVsCar(mi.x, mi.y, 0.5, c)) { hit = true; break; }
      if (!hit) for (const o of all) if (!o.dead && o.car < 0 && Math.hypot(o.x - mi.x, o.y - mi.y) < 0.9) { hit = true; break; }
      if (hit) { this.mines.splice(i, 1); this._boom(mi.x, mi.y, 'grenade', mi.by); }
    }
    for (let i = this.oils.length - 1; i >= 0; i--) if ((this.oils[i].t -= dt) <= 0) this.oils.splice(i, 1);
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const f = this.fires[i]; f.t -= dt;
      if (f.t <= 0) { this.fires.splice(i, 1); continue; }
      for (const e of this.peds.values()) if (e.st !== 2 && Math.hypot(e.x - f.x, e.y - f.y) < 2.6) this._killPed(e, 'burn');
      for (const b of all) if (b.bot && !b.dead && Math.hypot(b.x - f.x, b.y - f.y) < 2.6) this._hurt(b, 30 * dt, f.by);
    }

    // cars
    const carList = [...this.cars.values()];
    const CG = new Map(); this._cg = CG;
    for (const c of carList) { const k = ((c.x / 24) | 0) * 4096 + ((c.y / 24) | 0); let a = CG.get(k); if (!a) CG.set(k, a = []); a.push(c); }
    for (const c of carList) {
      if (typeof c.drv === 'number') continue; // player-driven: state comes from client
      if (c.burn > 0) {
        c.burn -= dt;
        if (c.burn <= 0) this._explode(c);
      }
      if (c.wreck && c.keep && c.wreckT > 30) c.wreckT = 30;
      if (c.wreck) { c.wreckT -= dt; if (c.wreckT <= 0 && !players.some(p => Math.hypot(p.x - c.x, p.y - c.y) < 120)) this.cars.delete(c.id); }
      if (c.sunk) { c.sunkT = (c.sunkT || 6) - dt; if (c.sunkT <= 0) this.cars.delete(c.id); continue; }
      if (c.parked && c.drv === null) continue;
      let inp = NO_INPUT;
      if (c.drv === 'ai' && c.hp > 0) inp = this._drive(c, dt, carList, all);
      const moving = Math.abs(c.vx) + Math.abs(c.vy) + Math.abs(c.av) > 0.05;
      if (!moving && inp === NO_INPUT) continue;
      if (c.rollV) {
        c.roll += c.rollV * dt; c.vx *= 1 - 1.2 * dt; c.vy *= 1 - 1.2 * dt;
        if (c.roll >= c.rollTo) {
          c.rollV = 0; c.hp -= 30;
          if (c.rollTo === Math.PI) { c.roll = Math.PI; c.up = true; if (c.drv === 'ai') c.drv = null; c.ai = null; if (!c.burn && !c.wreck) c.burn = 7 + this.R() * 3; }
          else c.roll = 0;
          this.event({ k: 'crash', x: r2(c.x), y: r2(c.y), s: 14 });
        }
      }
      if (c.up) inp = NO_INPUT;
      const res = stepCar(c, inp, this.map, dt);
      // street furniture
      const csp = Math.hypot(c.vx, c.vy);
      if (csp > 3) for (const i of this.map.props.near(c.x, c.y)) {
        if (this.knocked.has(i)) continue;
        const pr = this.map.props.list[i], info = PROP_INFO[pr[0]];
        if (Math.abs(pr[1] - c.x) > 5 || Math.abs(pr[2] - c.y) > 5 || !circleVsCar(pr[1], pr[2], info.r, c)) continue;
        this._knock(i, c.vx * 1.3 + (this.R() - 0.5) * 4, c.vy * 1.3 + (this.R() - 0.5) * 4);
        c.vx *= 1 - info.mass; c.vy *= 1 - info.mass; c.hp -= info.dmg * csp / 15;
        if (c.ai && info.dmg > 1) c.ai.panic = 3;
      }
      // oil slicks make AI cars spin out
      for (const o of this.oils) if (Math.abs(o.x - c.x) < 2.6 && Math.abs(o.y - c.y) < 2.6 && csp > 4) { c.av += (this.R() - 0.5) * 30 * dt; c.vx *= 1 - 0.3 * dt; if (c.ai) c.ai.panic = 2; }
      if (res.impact > 6) { c.hp -= (res.impact - 6) * 3; if (c.hp <= 0 && !c.burn && !c.wreck) c.burn = 7; }
      c.brake = inp.th < 0 || (inp.th === 0 && c.drv === 'ai');
      if (c.drv === null && !moving) c.parked = true;
    }
    // car vs car (AI side). Player cars are pushed by their own client.
    const isActive = c => !c.parked && typeof c.drv !== 'number';
    for (const a of carList) {
      if (!isActive(a) || a.sunk) continue;
      for (const b of this._carsNear(a.x, a.y)) {
        if (b === a || b.sunk) continue;
        if (isActive(b) && b.id < a.id) continue;
        if (Math.abs(a.x - b.x) > 14 || Math.abs(a.y - b.y) > 14) continue;
        if (a.wreck && b.t === CAR.tank && typeof b.drv === 'number') continue; // flattened wrecks stay under the tracks
        const bMovable = typeof b.drv !== 'number';
        const imp = collideCars(a, b, bMovable);
        if (imp > 0 && bMovable) b.parked = false;
        if (imp > 8) {
          a.hp -= (imp - 8) * 2; if (bMovable) b.hp -= (imp - 8) * 2;
          if (a.hp <= 0 && !a.burn && !a.wreck) a.burn = 7;
          if (bMovable && b.hp <= 0 && !b.burn && !b.wreck) b.burn = 7;
          if (imp > 17 && this.R() < 0.35) this._flipCar(this.R() < 0.5 || !bMovable ? a : b, imp / 30);
          this.event({ k: 'crash', x: r2(a.x), y: r2(a.y), s: r2(imp) });
        }
      }
    }
    // peds
    for (const e of this.peds.values()) this._ped(e, dt, carList, players);
    // bots (only while humans are around to watch)
    if (players.length) for (const b of all) if (b.bot) this._bot(b, dt, all);

    // wanted decay + busted
    for (const p of players) {
      if (p.wanted > 0 && this.time - p.lastCrime > 15) {
        p.wanted = Math.max(0, p.wanted - dt / 10);
      }
      if (p.wanted >= 1 && p.car < 0 && !p.dead) {
        for (const c of carList) {
          if (c.t !== CAR.police || c.drv !== 'ai') continue;
          if (Math.hypot(c.x - p.x, c.y - p.y) < 4.5 && Math.hypot(c.vx, c.vy) < 4) {
            this._bust(p);
            break;
          }
        }
      }
    }
  }

  _weather(dt) {
    // summer in Västerås: always clear, never snow
    this.weather.k = 'clear'; this.weather.i = 0; this.snow = 0;
  }

  _population(players) {
    const near = (x, y, r) => players.some(p => Math.hypot(p.x - x, p.y - y) < r);
    // despawn far AI cars and peds
    for (const c of this.cars.values()) {
      if (c.drv === 'ai' && (!near(c.x, c.y, 280) || (c.ai && c.ai.stuckT > 15 && !near(c.x, c.y, 70)))) this.cars.delete(c.id);
    }
    for (const e of this.peds.values()) {
      if (!near(e.x, e.y, e.st === 3 ? 320 : 200) || (e.st === 2 && e.deadT <= 0)) this.peds.delete(e.id);
    }
    for (const p of players) {
      let traffic = 0, peds = 0, cops = 0;
      for (const c of this.cars.values()) if (c.drv === 'ai' && Math.hypot(c.x - p.x, c.y - p.y) < 220) { traffic++; if (c.ai && c.ai.chase === p.id) cops++; }
      for (const e of this.peds.values()) { if (Math.hypot(e.x - p.x, e.y - p.y) < 160) peds++; if (e.chase === p.id) cops += 0.5; }
      if (traffic < 26) this._spawnTraffic(p.x, p.y);
      if (peds < 45) { this._spawnPed(p.x, p.y); this._spawnPed(p.x, p.y); }
      const wantCops = Math.floor(p.wanted) >= 1 ? Math.min(Math.floor(p.wanted), 4) : 0; // 1 car per star, at most 4
      if (cops < wantCops) {
        const c = this._spawnTraffic(p.x, p.y, true, p.id);
        if (c) c.siren = true;
      }
      // existing patrol police notice a wanted player
      if (p.wanted >= 1) for (const c of this.cars.values())
        if (c.t === CAR.police && c.drv === 'ai' && c.ai && c.ai.chase == null && Math.hypot(c.x - p.x, c.y - p.y) < 55) { c.ai.chase = p.id; c.siren = true; }
    }
    // cap total cars
    if (this.cars.size > 700) for (const c of this.cars.values()) if (c.drv === null && !c.keep && !near(c.x, c.y, 300)) { this.cars.delete(c.id); if (this.cars.size < 650) break; }
  }

  _carsNearPt(x, y) { return this._cg ? this._carsNear(x, y) : []; }
  _carsNear(x, y) {
    const out = [], gx = (x / 24) | 0, gy = (y / 24) | 0;
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) { const a = this._cg.get((gx + ox) * 4096 + gy + oy); if (a) for (const c of a) out.push(c); }
    return out;
  }

  _drive(c, dt, cars, players) {
    const g = this.map.carGraph, ai = c.ai, T = CAR_TYPES[c.t];
    const ca = Math.cos(c.a), sa = Math.sin(c.a);
    const vf = c.vx * ca + c.vy * sa;
    ai.panic = Math.max(0, ai.panic - dt);
    // deadlock breaker: standing still for 7 s with somewhere to go means everyone is waiting for
    // everyone else; this car stops yielding for a moment and squeezes through
    ai.stillT = Math.hypot(c.vx, c.vy) < 0.5 && !c.parked ? (ai.stillT || 0) + dt : 0;
    if (ai.stillT > 7) { ai.ignore = 2.5; ai.xwait = 7; ai.stillT = 0; }
    ai.honk = Math.max(0, ai.honk - dt);

    // ---- chase mode (police)
    const target = ai.chase != null ? this.players.get(ai.chase) : null;
    if (ai.chase != null && (!target || target.wanted < 1 || target.dead)) { ai.chase = null; c.siren = false; ai.path = null; this._reroute(c); }
    let aimX, aimY, desired;
    if (target) {
      const dist = Math.hypot(target.x - c.x, target.y - c.y);
      const los = dist < 45 && this.map.raycast(c.x, c.y, (target.x - c.x) / dist, (target.y - c.y) / dist, dist) >= dist - 0.5;
      const endN = ai.path && ai.path.length ? ai.path[ai.path.length - 1] : -1;
      const atEnd = endN >= 0 && ai.pi >= ai.path.length - 1 && Math.hypot(g.x(endN) - c.x, g.y(endN) - c.y) < 14;
      if (target.car < 0 && (dist < 22 || (ai.stuck > 1.5 && dist < 120) || (atEnd && dist < 160))) {
        this._copsExit(c, target); return NO_INPUT;
      }
      if (los) { aimX = target.x; aimY = target.y; desired = target.car >= 0 ? 30 : clamp(dist * 0.6, 0, 14); }
      else {
        ai.pathT -= dt;
        if (!ai.path || ai.pathT <= 0) {
          const b0 = g.nearest(target.x, target.y, 120);
          if (!ai.path || b0 !== ai.path[ai.path.length - 1] || ai.pi >= ai.path.length) {
            const a0 = g.nearest(c.x, c.y, 60);
            ai.path = astar(g, a0, b0); ai.pi = 0;
            // skip the first node if it is behind us
            if (ai.path && ai.path.length > 1) {
              const n0 = ai.path[0], n1 = ai.path[1];
              const dx = g.x(n1) - g.x(n0), dy = g.y(n1) - g.y(n0);
              if ((c.x - g.x(n0)) * dx + (c.y - g.y(n0)) * dy > 0 || Math.hypot(g.x(n0) - c.x, g.y(n0) - c.y) < 10) ai.pi = 1;
            }
          }
          ai.pathT = 2;
        }
        if (ai.path && ai.pi < ai.path.length) {
          const n = ai.path[ai.pi];
          aimX = g.x(n); aimY = g.y(n);
          if (Math.hypot(aimX - c.x, aimY - c.y) < 6) ai.pi++;
          desired = 22;
        } else { aimX = target.x; aimY = target.y; desired = 12; }
      }
    } else {
      // ---- cruise along the road graph
      if (!ai.route || ai.u < 0 || ai.v < 0) this._reroute(c);
      if (!ai.route) return NO_INPUT;
      this._ensureRoute(ai);
      const off = this._laneOffset(g, ai.u, ai.v);
      const dx = g.x(ai.v) - g.x(ai.u), dy = g.y(ai.v) - g.y(ai.u), L = Math.hypot(dx, dy) || 1;
      const nx = -dy / L, ny = dx / L;     // right-hand normal (y down => right side)
      const so = off - (ai.shift || 0);
      const ax0 = g.x(ai.u) + nx * so, ay0 = g.y(ai.u) + ny * so;
      const bx0 = g.x(ai.v) + nx * so, by0 = g.y(ai.v) + ny * so;
      // progress along segment
      let t = ((c.x - ax0) * dx + (c.y - ay0) * dy) / (L * L);
      const look = 3 + Math.abs(vf) * 0.32; // short look-ahead keeps cars from cutting corners over the kerb
      const tt = t + look / L;
      if (tt >= 1) {
        // aim into next segment
        const dx2 = g.x(ai.w) - g.x(ai.v), dy2 = g.y(ai.w) - g.y(ai.v), L2 = Math.hypot(dx2, dy2) || 1;
        const off2 = this._laneOffset(g, ai.v, ai.w);
        const rem = Math.min((tt - 1) * L, L2);
        aimX = g.x(ai.v) - dy2 / L2 * (off2 - (ai.shift || 0)) + dx2 / L2 * rem;
        aimY = g.y(ai.v) + dx2 / L2 * (off2 - (ai.shift || 0)) + dy2 / L2 * rem;
      } else { aimX = ax0 + dx * tt; aimY = ay0 + dy * tt; }
      if (t >= 1 || Math.hypot(bx0 - c.x, by0 - c.y) < 2.5) {
        const xr = this._xres.get(ai.v); if (xr && xr.id === c.id) this._xres.delete(ai.v);
        ai.ri++; this._ensureRoute(ai); ai.xwait = 0;
      }
      // speed by road size, then brake ahead of corners: each upcoming bend allows sqrt(a·R), and we
      // must be able to slow to it in the distance left (5 m/s²)
      const w = (g.adj[ai.u].find(e => e[0] === ai.v) || [0, 7])[1];
      desired = w >= 15 ? 27 : w >= 13 ? 21 : w >= 11 ? 17 : w >= 9 ? 15 : 11.5;
      if (c.t === CAR.bus) desired = Math.min(desired, 10);
      if (T.maxSpeed < desired) desired = T.maxSpeed * 0.9;
      const toV = (1 - clamp(t, 0, 1)) * L;
      { const r = ai.route; let s = toV;
        for (let k = 1; k < 9 && s < 80; k++) {
          const a = r[ai.ri + k - 1], b = r[ai.ri + k], n2 = r[ai.ri + k + 1]; if (n2 == null) break;
          const l1 = Math.hypot(g.x(b) - g.x(a), g.y(b) - g.y(a)), l2 = Math.hypot(g.x(n2) - g.x(b), g.y(n2) - g.y(b));
          const th = Math.abs(angDiff(Math.atan2(g.y(b) - g.y(a), g.x(b) - g.x(a)), Math.atan2(g.y(n2) - g.y(b), g.x(n2) - g.x(b))));
          if (th > 0.15) {
            const Rr = Math.min((l1 + l2) / 2, 12) / th, vn = clamp(Math.sqrt(5 * Rr), 3.5, 30);
            desired = Math.min(desired, Math.sqrt(vn * vn + 2 * 5 * Math.max(0, s - 2)));
          }
          s += l2;
        } }
      // junctions: one car at a time through the box (first come, first served)
      const vn = ai.v;
      if (this._degree(vn) >= 3 && toV < 16) {
        const xr = this._xres.get(vn), o = xr && xr.id !== c.id ? this.cars.get(xr.id) : null;
        const busy = o && this.time - xr.t < 4 && Math.hypot(o.x - g.x(vn), o.y - g.y(vn)) < 14;
        if (!busy || (ai.xwait || 0) > 6) this._xres.set(vn, { id: c.id, t: this.time });
        else { ai.xwait = (ai.xwait || 0) + dt; desired = Math.min(desired, Math.max(0, (toV - 8) * 0.6)); }
      }
      // off route? reroute
      const lat = Math.abs((c.x - ax0) * nx + (c.y - ay0) * ny);
      if (lat > 14 || t < -0.5) this._reroute(c);
      if (ai.panic > 0) desired *= 1.6;
    }

    // ---- obstacle avoidance: brake for things ahead
    const brakeLook = 6 + Math.abs(vf) * 1.4;
    let block = Infinity, blockPlayer = false, blocker = null;
    const check = (x, y, r, isPlayer, obj) => {
      const dx = x - c.x, dy = y - c.y;
      const f = dx * ca + dy * sa, l = -dx * sa + dy * ca;
      if (f > T.len / 2 - 0.5 && f < brakeLook + T.len / 2 && Math.abs(l) < T.wid / 2 + r + 0.3) {
        const d = f - T.len / 2 - r; if (d < block) { block = d; blockPlayer = isPlayer; blocker = obj; }
      }
    };
    ai.ignore = Math.max(0, (ai.ignore || 0) - dt);
    if (!target) {
      for (const o of this._carsNear(c.x, c.y)) if (o !== c && (o.lv | 0) === (c.lv | 0)) {
        check(o.x, o.y, CAR_TYPES[o.t].wid / 2, typeof o.drv === 'number', o);
        if (Math.hypot(o.vx, o.vy) > 2) check(o.x + o.vx * 0.8, o.y + o.vy * 0.8, CAR_TYPES[o.t].wid / 2, typeof o.drv === 'number', o); // crossing traffic
      }
      for (const e of this.peds.values()) if (e.st !== 2 && (e.lv | 0) === (c.lv | 0) && Math.abs(e.x - c.x) < 20 && Math.abs(e.y - c.y) < 20) check(e.x, e.y, 0.4, false, null);
      for (const p of players) if (p.car < 0 && !p.dead && (p.lv | 0) === (c.lv | 0)) check(p.x, p.y, 0.4, true, null);
      // overtake stationary cars (parked / wrecks / long queues)
      // overtake only parked cars and wrecks (never a queue), and only with the oncoming lane clear
      const stationary = blocker && Math.hypot(blocker.vx, blocker.vy) < 0.5 && (blocker.drv === null || blocker.wreck);
      let oncoming = false;
      if (stationary && block < 14) for (const o of this._carsNear(c.x, c.y)) {
        if (o === c || Math.hypot(o.vx, o.vy) < 1) continue;
        const dx = o.x - c.x, dy = o.y - c.y, f = dx * ca + dy * sa;
        if (f > 0 && f < 45 && Math.abs(-dx * sa + dy * ca) < 7 && o.vx * ca + o.vy * sa < -1) { oncoming = true; break; }
      }
      if (stationary && block < 14 && !oncoming) ai.shift = Math.min(2.6, (ai.shift || 0) + dt * 2.5);
      else if (oncoming) ai.shift = Math.max(0, (ai.shift || 0) - dt * 2);
      else if (!blocker || block > 18) ai.shift = Math.max(0, (ai.shift || 0) - dt * 0.8);
      if (block < Infinity && ai.panic <= 0 && ai.ignore <= 0) {
        const vb = blocker ? Math.max(0, blocker.vx * ca + blocker.vy * sa) : 0; // keep a gap that grows with speed
        desired = Math.min(desired, Math.max(0, vb * 0.95 + (block - 2) * 0.75));
        if (desired < 1) { ai.wait = (ai.wait || 0) + dt; if (ai.wait > 9 && !blockPlayer) { ai.ignore = 2.5; ai.wait = 0; } }
        if (blockPlayer && block < 6 && ai.honk <= 0 && this.R() < 0.02) { ai.honk = 4; this.event({ k: 'horn', x: c.x, y: c.y, id: c.id }); }
      } else ai.wait = 0;
    }

    // ---- stuck detection
    if (desired > 2 && Math.abs(vf) < 0.6) ai.stuck += dt; else ai.stuck = Math.max(0, ai.stuck - dt);
    ai.stuckT = Math.abs(vf) < 0.5 ? (ai.stuckT || 0) + dt : 0;
    if (ai.stuck > 2.5 && ai.rev <= 0 && (block > 3 || target)) { ai.rev = 1.3; ai.stuck = 0; }
    const ang = Math.atan2(aimY - c.y, aimX - c.x);
    const diff = angDiff(c.a, ang);
    if (ai.rev > 0) { ai.rev -= dt; return { th: -0.8, st: -clamp(diff * 2, -1, 1), hb: 0 }; }

    const st = clamp(diff * 2.4 - (c.av || 0) * 0.18, -1, 1);
    let th;
    if (Math.abs(diff) > 1.6 && Math.abs(vf) < 6) { // target behind: 3-point-turn style
      th = 0.5;
    } else if (vf < desired) th = clamp((desired - vf) * 0.4, 0.15, 1);
    else th = vf > desired + 0.8 ? -clamp((vf - desired) * 0.35, 0.2, 1) : 0;
    if (desired < 0.3 && vf < 0.4) th = 0;
    return { th, st, hb: target && Math.abs(diff) > 1.0 && vf > 12 ? 1 : 0 };
  }

  _reroute(c) {
    const g = this.map.carGraph, ai = c.ai;
    const u = g.nearest(c.x, c.y, 80);
    if (u < 0 || !g.adj[u].length) { ai.u = ai.v = ai.w = -1; ai.route = null; return; }
    // pick neighbor most aligned with heading
    let best = g.adj[u][0][0], bs = -9;
    for (const [n] of g.adj[u]) {
      const a = Math.atan2(g.y(n) - g.y(u), g.x(n) - g.x(u)); const s = Math.cos(angDiff(c.a, a));
      if (s > bs) { bs = s; best = n; }
    }
    ai.route = [u, best]; ai.ri = 0; this._ensureRoute(ai);
  }

  _copsExit(c, target) {
    const T = CAR_TYPES[c.t];
    for (const side of [1, -1]) {
      const x = c.x - Math.sin(c.a) * side * (T.wid / 2 + 0.6), y = c.y + Math.cos(c.a) * side * (T.wid / 2 + 0.6);
      if (this.map.solid(x, y)) continue;
      const e = { id: this.id(), x, y, a: c.a, u: -1, v: -1, side: 1, st: 3, hp: 80, skin: 10, spd: 1.3, fleeT: 0, fx: 0, fy: 0,
        deadT: 0, cop: true, chase: target.id, path: null, pathT: 0, pi: 0, fire: 1 + this.R() * 2 };
      this.peds.set(e.id, e);
    }
    c.drv = null; c.ai = null; c.parked = false; c.brake = true;
    this.event({ k: 'door', x: c.x, y: c.y });
  }

  _bust(p) {
    if (p.car >= 0) { const c = this.cars.get(p.car); if (c && c.drv === p.id) { c.drv = null; c.siren = false; } }
    p.wanted = 0; p.money = Math.floor(p.money / 2); p.car = -1;
    this.send(p.id, { type: 'busted' });
    this.event({ k: 'busted', x: p.x, y: p.y, id: p.id });
    for (const e of this.peds.values()) if (e.chase === p.id) { e.st = 0; e.u = -1; e.chase = null; }
  }

  // BFS distance field (1 m cells) around a player, used by officers on foot.
  _flow(t) {
    let f = t._flow;
    if (f && this.time - f.t < 0.6) return f;
    const S = 260, ox = Math.floor(t.x) - S / 2, oy = Math.floor(t.y) - S / 2;
    const d = f && f.S === S ? f.d : new Uint16Array(S * S);
    d.fill(65535);
    const q = new Int32Array(S * S); let qh = 0, qt = 0;
    const m = this.map;
    const walk = (x, y) => { const mm = m.mat(ox + x + 0.5, oy + y + 0.5); return mm !== MAT.BUILDING && mm !== MAT.WATER; };
    const sx = Math.floor(t.x) - ox, sy = Math.floor(t.y) - oy;
    d[sy * S + sx] = 0; q[qt++] = sy * S + sx;
    while (qh < qt) {
      const i = q[qh++], x = i % S, y = (i / S) | 0, nd = d[i] + 1;
      if (x > 0 && d[i - 1] === 65535 && walk(x - 1, y)) { d[i - 1] = nd; q[qt++] = i - 1; }
      if (x < S - 1 && d[i + 1] === 65535 && walk(x + 1, y)) { d[i + 1] = nd; q[qt++] = i + 1; }
      if (y > 0 && d[i - S] === 65535 && walk(x, y - 1)) { d[i - S] = nd; q[qt++] = i - S; }
      if (y < S - 1 && d[i + S] === 65535 && walk(x, y + 1)) { d[i + S] = nd; q[qt++] = i + S; }
    }
    return (t._flow = { S, ox, oy, d, t: this.time });
  }

  _copChase(e, dt) {
    const t = this.players.get(e.chase);
    if (!t || t.wanted < 1 || t.dead) { e.st = 0; e.u = -1; e.chase = null; return; }
    const dx = t.x - e.x, dy = t.y - e.y, d = Math.hypot(dx, dy) || 0.01;
    if (t.car >= 0) {
      const tc = this.cars.get(t.car);
      if (tc && d < 3.2 && Math.hypot(tc.vx, tc.vy) < 1.5) { this._bust(t); return; }
      if (d > 140) { e.st = 0; e.u = -1; return; }
    } else if (d < 1.2) { this._bust(t); return; }
    const los = d < 60 && this.map.raycast(e.x, e.y, dx / d, dy / d, d) >= d - 0.3;
    let tx = t.x, ty = t.y;
    if (!los) {
      const f = this._flow(t);
      const cx = Math.floor(e.x) - f.ox, cy = Math.floor(e.y) - f.oy;
      if (cx > 0 && cy > 0 && cx < f.S - 1 && cy < f.S - 1) {
        let best = f.d[cy * f.S + cx], bx = cx, by = cy;
        for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
          const v = f.d[(cy + oy) * f.S + cx + ox];
          if (v < best) { best = v; bx = cx + ox; by = cy + oy; }
        }
        tx = f.ox + bx + 0.5; ty = f.oy + by + 0.5;
      }
    }
    if (t.wanted >= 3 && d < 22 && this.map.shotcast(e.x, e.y, dx / d, dy / d, d, e.lv | 0) >= d - 0.3) {
      e.fire -= dt;
      if (e.fire <= 0) {
        e.fire = 0.9 + this.R() * 1.4;
        const a = Math.atan2(dy, dx) + (this.R() - 0.5) * 0.12;
        this.event({ k: 'shot', x: r2(e.x), y: r2(e.y), a: r2(a), d: r2(d), by: 0 });
        if (this.R() < 0.45) this.send(t.id, { type: 'dmg', amount: t.car >= 0 ? 6 : 9, car: t.car >= 0, by: 0 });
        return;
      }
    }
    const mx = tx - e.x, my = ty - e.y, md = Math.hypot(mx, my) || 1;
    e.a = Math.atan2(my, mx);
    const sp = Math.min(md, 5.2 * dt);
    moveWalker(e, mx / md * sp, my / md * sp, this.map, 0.3);
  }

  _slide(e, dt) {
    if (!e.vx && !e.vy) return;
    const sp = Math.hypot(e.vx, e.vy), f = Math.max(0, 1 - dt * (sp > 6 ? 2.2 : 5));
    const nx = e.x + e.vx * dt, ny = e.y + e.vy * dt;
    this.map.enter(e);
    if (this.map.solid(nx, ny)) { e.vx *= -0.25; e.vy *= -0.25; } else { e.x = nx; e.y = ny; }
    this.map.updLevel(e); this.map.leave();
    e.a += (e.va || 0) * dt; e.vx *= f; e.vy *= f; e.va = (e.va || 0) * f;
    if (Math.hypot(e.vx, e.vy) < 0.2) e.vx = e.vy = e.va = 0;
  }

  _ped(e, dt, cars, players) {
    if (e.st === 2) { e.deadT -= dt; this._slide(e, dt); return; }
    if (e.st === 4) { // knocked down
      this._slide(e, dt); e.downT -= dt;
      if (e.downT <= 0) { e.vx = e.vy = 0; if (e.cop && e.chase != null) { e.st = 3; } else { e.st = 1; e.fleeT = 6; e.fx = e.x - Math.cos(e.a); e.fy = e.y - Math.sin(e.a); } }
      return;
    }
    // AI cars running over peds
    const nearCars = this._carsNear(e.x, e.y);
    for (const c of nearCars) {
      if (typeof c.drv === 'number' || Math.abs(c.x - e.x) > 8 || Math.abs(c.y - e.y) > 8) continue;
      const sp = Math.hypot(c.vx, c.vy);
      const hit = circleVsCar(e.x, e.y, 0.35, c, e.lv);
      if (hit) {
        if (sp > 6) { this._killPed(e, 'splat', c.vx, c.vy); return; }
        if (sp > 2.5) { this._knockPed(e, c.vx * 0.7, c.vy * 0.7); this.event({ k: 'bump', x: r2(e.x), y: r2(e.y), id: e.id }); return; }
        moveWalker(e, hit[0] * hit[2], hit[1] * hit[2], this.map);
      }
    }
    // flee from fast cars heading at us
    if (e.st === 0) for (const c of nearCars) {
      const dx = e.x - c.x, dy = e.y - c.y, d = Math.hypot(dx, dy);
      if (d < 9 && d > 0.1 && (c.lv | 0) === (e.lv | 0)) {
        const sp = Math.hypot(c.vx, c.vy);
        if (sp > 7 && (c.vx * dx + c.vy * dy) / (sp * d) > 0.85) {
          // dive sideways out of the car's path (sometimes too late)
          if (d < 5.5 && this.R() < 0.5) { const sd = (c.vx * dy - c.vy * dx) > 0 ? 1 : -1; moveWalker(e, -c.vy / sp * sd * 1.6, c.vx / sp * sd * 1.6, this.map); }
          e.st = 1; e.fleeT = 1.2; e.fx = c.x; e.fy = c.y; e.fs = Math.max(e.fs || 0, 5);
        }
      }
    }
    if (e.st === 3) { this._copChase(e, dt); return; }
    const g = this.map.pedGraph;
    if (e.st === 1) {
      e.fleeT -= dt;
      let dx = e.x - e.fx, dy = e.y - e.fy; const l = Math.hypot(dx, dy) || 1;
      const ang = Math.atan2(dy / l, dx / l) + Math.sin(this.time * 2 + e.id) * 0.5;
      e.a = ang;
      const fs = e.fs || 4.6;
      if (!moveWalker(e, Math.cos(ang) * fs * dt, Math.sin(ang) * fs * dt, this.map)) { e.fx = e.x + (this.R() - 0.5) * 4; e.fy = e.y + (this.R() - 0.5) * 4; }
      if (this.map.waterAt(e)) { e.fx = e.x - Math.cos(ang) * 3; e.fy = e.y - Math.sin(ang) * 3; }
      if (e.fleeT <= 0) {
        e.st = 0; e.fs = 0; const u = g.nearest(e.x, e.y, 60);
        if (u >= 0 && g.adj[u].length) { e.u = u; e.v = u; }
        else e.u = -1;
      }
      return;
    }
    if (e.u < 0) { const u = g.nearest(e.x, e.y, 60); if (u < 0 || !g.adj[u].length) return; e.u = u; e.v = u; }
    let [tx, ty] = e.u === e.v ? [g.x(e.u), g.y(e.u)] : this._pedTarget(e, e.u, e.v);
    const dx = tx - e.x, dy = ty - e.y, d = Math.hypot(dx, dy);
    if (d < 0.6) {
      const opts = g.adj[e.v].filter(n => n[0] !== e.u);
      const nb = opts.length ? opts[Math.floor(this.R() * opts.length)][0] : (g.adj[e.v][0] || [e.u])[0];
      e.u = e.v; e.v = nb;
      if (this.R() < 0.1) e.side = -e.side;
      return;
    }
    e.a = Math.atan2(dy, dx);
    const step = Math.min(d, e.spd * dt);
    if (!moveWalker(e, dx / d * step, dy / d * step, this.map)) { e.stuckT = (e.stuckT || 0) + dt; if (e.stuckT > 2) { e.x = tx; e.y = ty; e.stuckT = 0; } }
  }

  _blastProps(x, y, R) {
    for (const i of this.map.props.near(x, y)) {
      const pr = this.map.props.list[i]; if (this.knocked.has(i)) continue;
      const dx = pr[1] - x, dy = pr[2] - y, d = Math.hypot(dx, dy);
      if (d < R) { const f = (1 - d / R) * 22 / (d || 1); this._knock(i, dx * f, dy * f); }
    }
  }

  // Passengers ride only while a teammate drives an intact car.
  _checkRiders() {
    for (const p of this.players.values()) {
      if (p.car < 0 || p.bot) continue;
      const c = this.cars.get(p.car);
      if (c && c.drv === p.id) continue;
      if (!c || c.wreck || c.sunk || typeof c.drv !== 'number' || !this.mates(p, this.players.get(c.drv))) { p.car = -1; this.send(p.id, { type: 'unride' }); }
      else { p.x = c.x; p.y = c.y; p.lv = c.lv | 0; p.z = c.z || 0; }
    }
  }

  _explode(c) {
    c.wreck = true; c.wreckT = 60; c.burn = 0; c.hp = 0; c.siren = false;
    if (c.drv === 'ai') c.drv = null;
    this.event({ k: 'explode', x: r2(c.x), y: r2(c.y), id: c.id });
    const R = 7;
    for (const e of this.peds.values()) if (e.st !== 2 && Math.hypot(e.x - c.x, e.y - c.y) < R) this._killPed(e, 'burn');
    for (const o of this.cars.values()) {
      if (o === c || typeof o.drv === 'number') continue;
      const d = Math.hypot(o.x - c.x, o.y - c.y);
      if (d < R) {
        o.hp -= 70 * (1 - d / R); o.parked = false;
        const k = 9 * (1 - d / R) / (d || 1); o.vx += (o.x - c.x) * k; o.vy += (o.y - c.y) * k; o.av += (this.R() - 0.5) * 4;
        if (o.hp <= 0 && !o.burn && !o.wreck) o.burn = 3 + this.R() * 2;
        if (d < R * 0.6) this._flipCar(o, 1 - d / R);
      }
    }
    this._blastProps(c.x, c.y, R + 1);
    this._panic(c.x, c.y, 40);
  }


  // ------------------------------------------------------------------ bots
  _botWeapon(b, d) {
    const has = i => b.ammo[i] > 0;
    const pref = d < 11 ? [W.flame, W.shotgun, W.electro, W.mg, W.pistol]
      : d < 14 ? [W.electro, W.shotgun, W.mg, W.rocket, W.molotov, W.pistol]
      : d < 30 ? [W.rocket, W.mg, W.grenade, W.molotov, W.pistol]
      : [W.rocket, W.mg, W.pistol];
    for (const i of pref) if (has(i)) return i;
    return d < 2 ? W.fists : has(W.pistol) ? W.pistol : W.fists;
  }

  _bot(b, dt, all) {
    const ai = b.ai, m = this.map;
    if (b.jz > 0) { b.jvz -= 20 * dt; b.jz += b.jvz * dt; if (b.jz <= 0) b.jz = b.jvz = 0; }
    if (b.dead) {
      b.deadT -= dt;
      if (b.deadT <= 0 && !this.roundEnd) {
        const [x, y] = this._spawnPoint(); Object.assign(b, { x, y, hp: 100, armor: 0, dead: false, ammo: startAmmo(), w: W.pistol, lv: 0, z: 0 });
        ai.t = null; ai.pk = null; ai.wander = null;
      }
      return;
    }
    if (b.kvx || b.kvy) { // shoved by a car
      moveWalker(b, b.kvx * dt, b.kvy * dt, m); const f = Math.max(0, 1 - dt * 5); b.kvx *= f; b.kvy *= f;
      if (Math.hypot(b.kvx, b.kvy) < 0.3) b.kvx = b.kvy = 0; else return;
    }
    // run over by AI traffic
    for (const c of this._carsNear(b.x, b.y)) {
      if (typeof c.drv === 'number' && !this.players.get(c.drv)?.bot) continue;
      const sp = Math.hypot(c.vx, c.vy);
      const h = circleVsCar(b.x, b.y, 0.35, c, b.lv);
      if (h) { if (sp > 5) this._hurt(b, (sp - 3) * 6, 0); moveWalker(b, h[0] * Math.max(h[2], sp > 5 ? 1.5 : 0), h[1] * Math.max(h[2], sp > 5 ? 1.5 : 0), m); }
    }
    if (b.dead) return;
    ai.think -= dt;
    let t = ai.t != null ? this.players.get(ai.t) : null;
    if (t && (t.dead || Math.hypot(t.x - b.x, t.y - b.y) > 450)) { t = null; ai.t = null; }
    if (ai.think <= 0) {
      ai.think = 0.4 + this.R() * 0.3;
      let best = null, bd = 420;
      for (const o of all) {
        if (o === b || o.dead || this.mates(o, b)) continue;
        let d = Math.hypot(o.x - b.x, o.y - b.y) * (o.bot ? 1.25 : 1) * (o.car >= 0 ? 1.3 : 1);
        if (o.id === ai.t) d *= 0.7;
        if (d < bd) { bd = d; best = o; }
      }
      t = best; ai.t = best ? best.id : null;
      // weapons / health shopping
      const armed = [W.mg, W.shotgun, W.electro, W.flame, W.rocket, W.grenade, W.molotov].some(i => b.ammo[i] > 0);
      const want = !armed || b.hp < 55 || (t && Math.hypot(t.x - b.x, t.y - b.y) > 45);
      ai.pk = null;
      if (want) {
        let pd = armed ? 40 : 90;
        for (const pk of this.pickups.values()) {
          if (pk.t > 0) continue;
          if (pk.k === PICK_HEALTH && b.hp > 70) continue;
          if (pk.k === PICK_ARMOR && b.armor > 50) continue;
          const d = Math.hypot(pk.x - b.x, pk.y - b.y);
          if (d < pd) { pd = d; ai.pk = pk.id; }
        }
      }
      if (t) {
        const d = Math.hypot(t.x - b.x, t.y - b.y);
        ai.los = d < 50 && m.raycast(b.x, b.y, (t.x - b.x) / d, (t.y - b.y) / d, d) >= d - 0.4;
        b.w = this._botWeapon(b, d);
      } else ai.los = false;
      // stuck?
      if (Math.hypot(b.x - ai.lx, b.y - ai.ly) < 0.4 && !ai.los) ai.stuck += 1; else ai.stuck = 0;
      ai.lx = b.x; ai.ly = b.y;
      if (ai.stuck > 5) { ai.wander = null; ai.stuck = 0; ai.unstick = 1.2; ai.ua = this.R() * Math.PI * 2; }
    }
    // pick up anything we walk over
    for (const pk of this.pickups.values()) {
      if (pk.t > 0 || Math.abs(pk.x - b.x) > 1.6 || Math.abs(pk.y - b.y) > 1.6) continue;
      const k = this._take(b, pk.id, 1.8);
      if (k === PICK_HEALTH) b.hp = 100; else if (k === PICK_ARMOR) b.armor = 100;
      else if (k > 0) b.ammo[k] = Math.min(999, b.ammo[k] + WEAPONS[k].pickup);
    }
    // ---- movement
    const tw = WEAPONS[b.w];
    const td = t ? Math.hypot(t.x - b.x, t.y - b.y) : 0;
    let goal = null, mode = 'go';
    let pk = ai.pk != null ? this.pickups.get(ai.pk) : null;
    if (pk && pk.t > 0) { pk = null; ai.pk = null; }
    const engage = t && ai.los && td < (tw.range || 30) * 0.85 && !(b.w === W.fists && pk && td > 3);
    if (engage) mode = 'fight';
    else if (pk) goal = pk;
    else if (t) goal = t;
    else {
      if (!ai.wander || Math.hypot(ai.wander.x - b.x, ai.wander.y - b.y) < 4) {
        const g = m.pedGraph, u = g.nearest(b.x + (this.R() - 0.5) * 200, b.y + (this.R() - 0.5) * 200, 80);
        ai.wander = u >= 0 ? { x: g.x(u), y: g.y(u) } : { x: m.spawn[0], y: m.spawn[1] };
      }
      goal = ai.wander;
    }
    let mx = 0, my = 0, sp = 8.5;
    if (ai.unstick > 0) { ai.unstick -= dt; mx = Math.cos(ai.ua); my = Math.sin(ai.ua); }
    else if (mode === 'fight') {
      ai.strafeT -= dt;
      if (ai.strafeT <= 0) { ai.strafeT = 0.6 + this.R() * 1.2; ai.strafe = this.R() < 0.5 ? -1 : 1; }
      const ux = (t.x - b.x) / td, uy = (t.y - b.y) / td;
      const back = (tw.kind === 'proj' && td < 9) ? -1 : td > (tw.range || 30) * 0.5 ? 0.6 : td < 3 && tw.kind !== 'melee' ? -0.6 : tw.kind === 'melee' ? 1 : 0;
      mx = ux * back - uy * ai.strafe * 0.8; my = uy * back + ux * ai.strafe * 0.8; sp = 6;
    } else if (goal) {
      const dx = goal.x - b.x, dy = goal.y - b.y, d = Math.hypot(dx, dy) || 1;
      let tx = goal.x, ty = goal.y;
      const los = d < 60 && m.raycast(b.x, b.y, dx / d, dy / d, d) >= d - 0.3;
      let routed = los;
      if (!los && d < 110) {
        const f = this._flow(goal);
        const cx = Math.floor(b.x) - f.ox, cy = Math.floor(b.y) - f.oy;
        if (cx > 0 && cy > 0 && cx < f.S - 1 && cy < f.S - 1 && f.d[cy * f.S + cx] < 65535) {
          let bv = f.d[cy * f.S + cx], bx = cx, by = cy;
          for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const v = f.d[(cy + oy) * f.S + cx + ox]; if (v < bv) { bv = v; bx = cx + ox; by = cy + oy; } }
          tx = f.ox + bx + 0.5; ty = f.oy + by + 0.5; routed = true;
        }
      }
      if (!routed) { // long range: A* over the pedestrian network
        const g = m.pedGraph;
        const moved = ai.pathGoal !== goal || Math.hypot(goal.x - ai.gx, goal.y - ai.gy) > 20;
        if (!ai.path || moved || ai.pi >= ai.path.length) {
          ai.path = astar(g, g.nearest(b.x, b.y, 60), g.nearest(goal.x, goal.y, 80), 12000); ai.pi = 0; ai.pathGoal = goal; ai.gx = goal.x; ai.gy = goal.y;
          if (!ai.path) { if (goal === ai.wander) ai.wander = null; }
        }
        if (ai.path && ai.pi < ai.path.length) {
          // string-pull: aim at the furthest of the next few nodes that is in direct view
          const P = ai.path;
          for (let j = Math.min(P.length - 1, ai.pi + 4); j > ai.pi; j--) {
            const qx = g.x(P[j]) - b.x, qy = g.y(P[j]) - b.y, ql = Math.hypot(qx, qy);
            if (ql < 40 && m.raycast(b.x, b.y, qx / ql, qy / ql, ql) >= ql - 0.3) { ai.pi = j; break; }
          }
          const n = P[ai.pi];
          tx = g.x(n); ty = g.y(n);
          if (Math.hypot(tx - b.x, ty - b.y) < 2.5) ai.pi++;
        }
      }
      const ex = tx - b.x, ey = ty - b.y, el = Math.hypot(ex, ey) || 1;
      mx = ex / el; my = ey / el;
    }
    const ml = Math.hypot(mx, my);
    if (ml > 0.01) {
      const step = sp * dt / ml;
      const ox = b.x, oy = b.y;
      moveWalker(b, mx * step, my * step, m, 0.3);
      if (b.hitFence && !b.jz) { b.jvz = 6.4; b.jz = 0.01; } // bots hop fences in their way
      if (m.waterAt(b)) { b.x = ox; b.y = oy; ai.wander = null; }
      b.anim = (b.anim + 1) % 1000;
      if (mode !== 'fight') b.a = Math.atan2(my, mx);
    } else b.anim = 0;
    // ---- shooting
    ai.fire -= dt;
    if (!t || !ai.los) return;
    b.a = Math.atan2(t.y - b.y, t.x - b.x);
    if (ai.fire > 0 || td > (tw.range || 30) || this.roundEnd) return;
    if (b.ammo[b.w] <= 0) { b.w = this._botWeapon(b, td); return; }
    ai.fire = tw.rate * (1.25 + this.R() * 0.7) + (tw.kind === 'flame' ? 0.1 : 0);
    if (tw.kind !== 'melee') b.ammo[b.w] -= tw.kind === 'flame' ? 3 : 1;
    const err = 0.05 + td * 0.004 + (t.car >= 0 ? 0.05 : 0);
    const aim = b.a + (this.R() - 0.5) * err * 2;
    if (tw.kind === 'proj') {
      const lead = tw.speed ? td / tw.speed : 0;
      const tc = t.car >= 0 ? this.cars.get(t.car) : null;
      const ax = t.x + (tc ? tc.vx * lead : 0), ay = t.y + (tc ? tc.vy * lead : 0);
      const a2 = Math.atan2(ay - b.y, ax - b.x) + (this.R() - 0.5) * 0.1;
      const q = makeProjectile(tw.proj, b.x, b.y, a2, b.id);
      if (tw.proj !== 'rocket') { const tt = Math.max(0.5, td / tw.speed); q.vx = Math.cos(a2) * td / tt; q.vy = Math.sin(a2) * td / tt; q.vz = 10 * tt; }
      this.projs.push(q);
      this.event({ k: 'proj', p: tw.proj, x: r2(b.x), y: r2(b.y), a: r2(a2), by: b.id, vx: r2(q.vx), vy: r2(q.vy), vz: r2(q.vz) });
      return;
    }
    const shots = [];
    let dmg = 0;
    if (tw.kind === 'bullet') {
      for (let i = 0; i < tw.pellets; i++) {
        const a = aim + (this.R() - 0.5) * tw.spread;
        const miss = Math.abs(angDiff(a, b.a)) * td;
        const hit = miss < 0.6;
        const d = hit ? td : m.shotcast(b.x, b.y, Math.cos(a), Math.sin(a), tw.range, b.lv | 0);
        shots.push([r2(a), r2(d)]);
        if (hit) dmg += tw.dmg;
      }
    } else { // electro / flame / melee always connect when in range
      shots.push([r2(b.a), r2(td)]);
      dmg = tw.kind === 'flame' ? 14 : tw.dmg;
    }
    const ev = { k: 'shot', x: r2(b.x), y: r2(b.y), w: b.w, s: shots, by: b.id };
    if (tw.kind === 'electro') { ev.tx = r2(t.x); ev.ty = r2(t.y); }
    this.event(ev);
    if (dmg > 0) this._hurt(t, dmg * 0.7, b.id, true);
  }

  // ------------------------------------------------------------------ snapshots
  _carFull(c) { return { id: c.id, t: c.t, col: c.col, x: c.x, y: c.y, a: c.a, vx: c.vx, vy: c.vy, av: c.av, hp: c.hp, cw: c.cw || 0, ca: c.ca || 0, lv: c.lv | 0, z: c.z || 0 }; }

  snapshotFor(pid) {
    const p = this.players.get(pid); if (!p) return null;
    const R = NET.VIEW_RADIUS, R2 = R * R;
    const inR = (x, y) => (x - p.x) ** 2 + (y - p.y) ** 2 < R2;
    const P = [], C = [], E = [], K = [];
    for (const o of this.players.values()) P.push([o.id, r2(o.x), r2(o.y), r2(o.a), Math.round(o.hp), o.car, Math.round(o.wanted * 10) / 10, o.anim, o.dead ? 1 : 0, o.money, o.kills, o.w | 0, o.lv | 0, o.team ?? -1, Math.round((o.jz || 0) * 10)]);
    for (const pk of this.pickups.values()) if (pk.t <= 0 && inR(pk.x, pk.y)) K.push([pk.id, pk.k, pk.x, pk.y]);
    const X = [], Mi = [], O = [];
    for (const [id, k] of this.knocked) if (inR(k.x, k.y)) X.push([id, r2(k.x), r2(k.y), r2(k.a)]);
    for (const m of this.mines) if (inR(m.x, m.y)) Mi.push([m.id, m.x, m.y]);
    for (const o of this.oils) if (inR(o.x, o.y)) O.push([o.x, o.y, Math.round(o.t)]);
    for (const c of this.cars.values()) {
      if (!inR(c.x, c.y)) continue;
      const drv = c.drv === null ? 0 : c.drv === 'ai' ? 1 : 2;
      const flags = (c.siren ? 1 : 0) | (c.burn > 0 ? 2 : 0) | (c.wreck ? 4 : 0) | (c.sunk ? 8 : 0) | (c.brake ? 16 : 0) | (c.hp < CAR_TYPES[c.t].hp * 0.3 ? 32 : 0) | (c.up ? 64 : 0) | (c.lv ? 128 : 0);
      C.push([c.id, c.t, c.col, r2(c.x), r2(c.y), r2(c.a), r2(c.vx), r2(c.vy), Math.round(c.hp), drv, flags, typeof c.drv === 'number' ? c.drv : 0, c.cw || 0, c.roll ? r2(c.roll) : 0, c.ta != null ? r2(c.ta) : 0]);
    }
    for (const e of this.peds.values()) if (inR(e.x, e.y)) E.push([e.id, r2(e.x), r2(e.y), r2(e.a), e.st, e.skin, e.lv | 0]);
    return { type: 'snap', t: r2(this.time), clock: Math.round(this.clock * 1000) / 1000, w: this.weather.k, wi: r2(this.weather.i), snow: r2(this.snow), P, C, E, K, X, Mi, O, fl: this.fragLimit, ts: this.teams ? this.teamScore : 0, re: this.roundEnd ? r2(this.roundEnd - this.time) : 0 };
  }

  flushEvents() {
    if (!this.events.length) return;
    const evs = this.events; this.events = [];
    for (const p of this.players.values()) {
      if (p.bot) continue;
      const list = evs.filter(e => e.x === undefined || e.k === 'weather' || Math.hypot(e.x - p.x, e.y - p.y) < 220);
      if (list.length) this.send(p.id, { type: 'ev', list });
    }
  }
}
