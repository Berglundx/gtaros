// Authoritative world simulation: traffic, pedestrians, police, weather, clock.
// Runs inside the Node server (multiplayer) or inside the browser (single player).
import { CAR_TYPES, CAR, CAR_COLORS, NET, DAY_LENGTH, WEATHER, clamp, angDiff, mulberry32, MAT } from './constants.js';
import { stepCar, collideCars, moveWalker, carCircles, circleVsCar } from './physics.js';
import { astar } from './map.js';

const NO_INPUT = { th: 0, st: 0, hb: 0 };
const PLAYER_COLORS = ['#ff4fd8', '#41e2ff', '#ffe14a', '#7dff5a', '#ff8a3d', '#b48cff', '#ff4a4a', '#4affc3'];
const r2 = v => Math.round(v * 100) / 100;

export class World {
  constructor(map, { send, seed = 1234 } = {}) {
    this.map = map;
    this.send = send || (() => {});
    this.rng = mulberry32(seed);
    this.players = new Map();
    this.cars = new Map();
    this.peds = new Map();
    this.nextId = 1;
    this.time = 0;
    this.tickN = 0;
    this.clock = 13.2;                 // game hour (0-24); early afternoon, sunset soon (December)
    this.weather = { k: 'snow', i: 0.5, next: 200 };
    this.snow = 0.4;                   // ground snow cover 0..1 (December in Västerås)
    this.events = [];
    this._spawnParkedCars();
  }

  id() { return this.nextId++; }
  R() { return this.rng(); }

  // ------------------------------------------------------------------ players
  addPlayer(pid, name) {
    const [sx, sy] = this._spawnPoint();
    const p = { id: pid, name: (name || 'Player').slice(0, 16), color: PLAYER_COLORS[this.players.size % PLAYER_COLORS.length],
      x: sx, y: sy, a: 0, hp: 100, car: -1, kills: 0, money: 0, wanted: 0, lastCrime: -999, seen: 0, anim: 0, dead: false };
    this.players.set(pid, p);
    // populate the neighbourhood right away so the city feels alive
    for (let i = 0; i < 30; i++) this._spawnPed(sx, sy, 10);
    for (let i = 0; i < 14; i++) this._spawnTraffic(sx, sy, false, null, 25);
    this.send(pid, { type: 'welcome', id: pid, x: sx, y: sy, color: p.color });
    this._roster();
    return p;
  }
  removePlayer(pid) {
    const p = this.players.get(pid); if (!p) return;
    if (p.car >= 0) { const c = this.cars.get(p.car); if (c && c.drv === pid) c.drv = null; }
    this.players.delete(pid);
    this._roster();
  }
  _roster() {
    const players = [...this.players.values()].map(p => [p.id, p.name, p.color]);
    for (const p of this.players.values()) this.send(p.id, { type: 'roster', players });
  }
  _spawnPoint() {
    const [x, y] = this.map.spawn;
    for (let k = 0; k < 50; k++) {
      const px = x + (this.R() - 0.5) * 30, py = y + (this.R() - 0.5) * 30;
      if (!this.map.solid(px, py) && !this.map.water(px, py)) return [px, py];
    }
    return [x, y];
  }

  handle(pid, msg) {
    const p = this.players.get(pid); if (!p) return;
    switch (msg.type) {
      case 'st': {
        p.x = +msg.x || 0; p.y = +msg.y || 0; p.a = +msg.a || 0; p.hp = clamp(+msg.hp, 0, 100); p.anim = msg.an | 0;
        p.dead = !!msg.dead;
        if (msg.car && p.car >= 0) {
          const c = this.cars.get(p.car);
          if (c && c.drv === pid) {
            Object.assign(c, { x: +msg.car.x, y: +msg.car.y, a: +msg.car.a, vx: +msg.car.vx, vy: +msg.car.vy, av: +msg.car.av,
              hp: clamp(+msg.car.hp, 0, 999), siren: !!msg.car.sir, brake: !!msg.car.br, sunk: !!msg.car.sunk, parked: false });
            if (c.hp <= 0 && !c.burn && !c.wreck && !c.sunk) c.burn = 4;
          }
        }
        break;
      }
      case 'enter': {
        const c = this.cars.get(msg.id);
        if (!c || c.hp <= 0 || c.wreck || p.car >= 0) { this.send(pid, { type: 'enterFail' }); break; }
        if (Math.hypot(c.x - p.x, c.y - p.y) > 6) { this.send(pid, { type: 'enterFail' }); break; }
        if (typeof c.drv === 'number' && c.drv !== pid) {
          const other = this.players.get(c.drv);
          if (other) { other.car = -1; this.send(other.id, { type: 'ejected', by: pid }); }
          this._crime(p, 1);
        } else if (c.drv === 'ai') {
          this._ejectAI(c, p);
          this._crime(p, c.t === CAR.police ? 2 : 0.5);
        }
        c.drv = pid; c.ai = null; c.parked = false; p.car = c.id;
        this.send(pid, { type: 'entered', car: this._carFull(c) });
        this.event({ k: 'door', x: c.x, y: c.y });
        break;
      }
      case 'exit': {
        const c = this.cars.get(p.car);
        if (c && c.drv === pid) {
          if (msg.car) Object.assign(c, { x: +msg.car.x, y: +msg.car.y, a: +msg.car.a, vx: +msg.car.vx, vy: +msg.car.vy, av: +msg.car.av, hp: +msg.car.hp });
          c.drv = null; c.siren = false; c.brake = false;
          this.event({ k: 'door', x: c.x, y: c.y });
        }
        p.car = -1;
        break;
      }
      case 'shoot': {
        this.event({ k: 'shot', x: r2(msg.x), y: r2(msg.y), a: r2(msg.a), d: r2(msg.d || 30), by: pid });
        this._panic(msg.x, msg.y, 30);
        const h = msg.hit;
        if (h) this._applyHit(p, h, msg.dmg || 34);
        // shooting near police is a crime
        for (const c of this.cars.values()) if (c.t === CAR.police && c.drv === 'ai' && Math.hypot(c.x - p.x, c.y - p.y) < 60) { this._crime(p, 1); break; }
        break;
      }
      case 'hit': this._applyHit(p, msg, msg.dmg || 100); break;
      case 'died': {
        const killer = this.players.get(msg.by);
        if (killer && killer !== p) { killer.kills += 1; killer.money += 500; this.send(killer.id, { type: 'msg', text: `You wasted ${p.name}!` }); }
        p.wanted = 0; p.car = -1; p.money = Math.max(0, p.money - 100);
        if (msg.carId != null) { const c = this.cars.get(msg.carId); if (c && c.drv === pid) c.drv = null; }
        break;
      }
      case 'respawn': {
        const [x, y] = this._spawnPoint(); p.x = x; p.y = y; p.hp = 100; p.dead = false;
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
        if (msg.weather) { const i = (WEATHER.indexOf(this.weather.k) + 1) % WEATHER.length; this.setWeather(WEATHER[i]); }
        if (msg.time) this.clock = (this.clock + msg.time + 24) % 24;
        break;
      }
    }
  }

  _applyHit(p, h, dmg) {
    if (h.k === 'ped') {
      const e = this.peds.get(h.id);
      if (e && e.st !== 2) {
        e.hp -= dmg;
        if (e.hp <= 0) { this._killPed(e, h.how === 'car' ? 'splat' : 'shot'); p.money += 10; p.kills += 0; this._crime(p, e.cop ? 2 : 0.6); }
        else if (!e.cop) { e.st = 1; e.fleeT = 6; e.fx = p.x; e.fy = p.y; }
        else { e.st = 3; e.chase = p.id; this._crime(p, 1); }
      }
    } else if (h.k === 'car') {
      const c = this.cars.get(h.id);
      if (!c || c.wreck) return;
      if (typeof c.drv === 'number' && c.drv !== p.id) { this.send(c.drv, { type: 'dmg', car: true, amount: dmg * 0.4, by: p.id }); return; }
      c.hp -= dmg * 0.4;
      if (c.drv === 'ai' && c.ai) { c.ai.panic = 8; }
      if (c.hp <= 0 && !c.burn) c.burn = 3 + this.R() * 2;
      if (c.t === CAR.police) this._crime(p, 1);
    } else if (h.k === 'player') {
      const o = this.players.get(h.id);
      if (o && o !== p) this.send(o.id, { type: 'dmg', amount: dmg, by: p.id });
    }
  }

  _crime(p, amount) {
    p.wanted = clamp(p.wanted + amount, 0, 5);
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
    const r = this.R();
    if (r < 0.34) return CAR.sedan; if (r < 0.58) return CAR.compact; if (r < 0.66) return CAR.taxi;
    if (r < 0.76) return CAR.van; if (r < 0.85) return CAR.pickup; if (r < 0.92) return CAR.sport;
    if (traffic && r < 0.97) return CAR.bus;
    return CAR.sedan;
  }

  _makeCar(t, x, y, a) {
    let col = Math.floor(this.R() * CAR_COLORS.length);
    if (t === CAR.police) col = 14; else if (t === CAR.bus) col = 15; else if (t === CAR.taxi) col = 16;
    return { id: this.id(), t, col, x, y, a, vx: 0, vy: 0, av: 0, hp: CAR_TYPES[t].hp, drv: null, ai: null,
      burn: 0, wreck: false, wreckT: 0, siren: false, brake: false, sunk: false, parked: false };
  }

  _blocked(car) {
    const T = CAR_TYPES[car.t];
    const c = Math.cos(car.a), s = Math.sin(car.a);
    for (const [lx, ly] of [[T.len / 2, T.wid / 2], [T.len / 2, -T.wid / 2], [-T.len / 2, T.wid / 2], [-T.len / 2, -T.wid / 2], [0, 0]]) {
      const x = car.x + lx * c - ly * s, y = car.y + lx * s + ly * c;
      const m = this.map.mat(x, y);
      if (m === MAT.BUILDING || m === MAT.WATER) return true;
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
      if (!police && this.R() < 0.03) t = CAR.police;
      const a = Math.atan2(g.y(v) - g.y(u), g.x(v) - g.x(u));
      const off = this._laneOffset(g, u, v);
      const car = this._makeCar(t, g.x(u) - Math.sin(a) * off, g.y(u) + Math.cos(a) * off, a);
      if (this._blocked(car)) continue;
      car.drv = 'ai';
      car.ai = { u, v, w: this._pickNext(g, v, u), stuck: 0, rev: 0, panic: 0, chase: target, path: null, pathT: 0, pi: 0, honk: 0 };
      const T = CAR_TYPES[t]; const sp = 6;
      car.vx = Math.cos(a) * sp; car.vy = Math.sin(a) * sp;
      if (T) this.cars.set(car.id, car);
      return car;
    }
    return null;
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
      if (this.map.solid(tx, ty) || this.map.water(tx, ty)) continue;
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
      spd: 1.3, fleeT: 8, fx: p.x, fy: p.y, deadT: 0, cop: c.t === CAR.police };
    if (!this.map.solid(x, y)) this.peds.set(e.id, e);
    c.vx *= 0.3; c.vy *= 0.3;
  }

  _killPed(e, how) {
    e.st = 2; e.deadT = 25; e.hp = 0;
    this.event({ k: how === 'shot' ? 'shot_ped' : how, x: r2(e.x), y: r2(e.y), id: e.id });
    this._panic(e.x, e.y, 20);
  }

  _panic(x, y, r, mild = false) {
    for (const e of this.peds.values()) {
      if (e.st === 2) continue;
      if (e.st !== 3 && Math.hypot(e.x - x, e.y - y) < r) { e.st = 1; e.fleeT = mild ? 2 : 6 + this.R() * 4; e.fx = x; e.fy = y; }
    }
  }

  // ------------------------------------------------------------------ tick
  tick(dt) {
    this.time += dt; this.tickN++;
    this.clock = (this.clock + dt * 24 / DAY_LENGTH) % 24;
    this._weather(dt);
    const players = [...this.players.values()];
    this.map.snow = this.snow;

    if (this.tickN % 15 === 0) this._population(players);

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
      if (c.wreck) { c.wreckT -= dt; if (c.wreckT <= 0 && !players.some(p => Math.hypot(p.x - c.x, p.y - c.y) < 120)) this.cars.delete(c.id); }
      if (c.sunk) { c.sunkT = (c.sunkT || 6) - dt; if (c.sunkT <= 0) this.cars.delete(c.id); continue; }
      if (c.parked && c.drv === null) continue;
      let inp = NO_INPUT;
      if (c.drv === 'ai' && c.hp > 0) inp = this._drive(c, dt, carList, players);
      const moving = Math.abs(c.vx) + Math.abs(c.vy) + Math.abs(c.av) > 0.05;
      if (!moving && inp === NO_INPUT) continue;
      const res = stepCar(c, inp, this.map, dt);
      if (res.impact > 6) { c.hp -= (res.impact - 6) * 3; if (c.hp <= 0 && !c.burn && !c.wreck) c.burn = 3; }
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
        const bMovable = typeof b.drv !== 'number';
        const imp = collideCars(a, b, bMovable);
        if (imp > 0 && bMovable) b.parked = false;
        if (imp > 8) {
          a.hp -= (imp - 8) * 2; if (bMovable) b.hp -= (imp - 8) * 2;
          if (a.hp <= 0 && !a.burn && !a.wreck) a.burn = 3;
          if (bMovable && b.hp <= 0 && !b.burn && !b.wreck) b.burn = 3;
          this.event({ k: 'crash', x: r2(a.x), y: r2(a.y), s: r2(imp) });
        }
      }
    }
    // peds
    for (const e of this.peds.values()) this._ped(e, dt, carList, players);

    // wanted decay + busted
    for (const p of players) {
      if (p.wanted > 0 && this.time - p.lastCrime > 22) {
        p.wanted = Math.max(0, p.wanted - dt / 14);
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
    const w = this.weather;
    w.next -= dt;
    if (w.next <= 0) {
      const opts = ['clear', 'clear', 'cloudy', 'rain', 'storm', 'snow', 'snow', 'fog'];
      this.setWeather(opts[Math.floor(this.R() * opts.length)]);
    }
    const target = w.k === 'snow' ? 1 : (w.k === 'rain' || w.k === 'storm') ? 0 : this.snow;
    const rate = w.k === 'snow' ? 1 / 120 : (w.k === 'rain' || w.k === 'storm') ? 1 / 60 : 1 / 600;
    this.snow += clamp(target - this.snow, -rate * dt, rate * dt);
    if (w.k === 'clear' && this.clock > 10 && this.clock < 16) this.snow = Math.max(0, this.snow - dt / 900);
  }

  _population(players) {
    const near = (x, y, r) => players.some(p => Math.hypot(p.x - x, p.y - y) < r);
    // despawn far AI cars and peds
    for (const c of this.cars.values()) {
      if (c.drv === 'ai' && !near(c.x, c.y, 280)) this.cars.delete(c.id);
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
      const wantCops = Math.floor(p.wanted) >= 1 ? Math.min(2 + Math.floor(p.wanted) * 2, 9) : 0;
      if (cops < wantCops) {
        const c = this._spawnTraffic(p.x, p.y, true, p.id);
        if (c) c.siren = true;
      }
      // existing patrol police notice a wanted player
      if (p.wanted >= 1) for (const c of this.cars.values())
        if (c.t === CAR.police && c.drv === 'ai' && c.ai && c.ai.chase == null && Math.hypot(c.x - p.x, c.y - p.y) < 90) { c.ai.chase = p.id; c.siren = true; }
    }
    // cap total cars
    if (this.cars.size > 700) for (const c of this.cars.values()) if (c.drv === null && !near(c.x, c.y, 300)) { this.cars.delete(c.id); if (this.cars.size < 650) break; }
  }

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
    ai.honk = Math.max(0, ai.honk - dt);

    // ---- chase mode (police)
    const target = ai.chase != null ? this.players.get(ai.chase) : null;
    if (ai.chase != null && (!target || target.wanted < 1 || target.dead)) { ai.chase = null; c.siren = false; ai.path = null; }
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
      if (ai.u < 0 || ai.v < 0) { this._reroute(c); }
      const off = this._laneOffset(g, ai.u, ai.v);
      const dx = g.x(ai.v) - g.x(ai.u), dy = g.y(ai.v) - g.y(ai.u), L = Math.hypot(dx, dy) || 1;
      const nx = -dy / L, ny = dx / L;     // right-hand normal (y down => right side)
      const so = off - (ai.shift || 0);
      const ax0 = g.x(ai.u) + nx * so, ay0 = g.y(ai.u) + ny * so;
      const bx0 = g.x(ai.v) + nx * so, by0 = g.y(ai.v) + ny * so;
      // progress along segment
      let t = ((c.x - ax0) * dx + (c.y - ay0) * dy) / (L * L);
      const look = 4 + Math.abs(vf) * 0.45;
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
        const nw = this._pickNext(g, ai.w, ai.v);
        ai.u = ai.v; ai.v = ai.w; ai.w = nw;
      }
      // speed by road width and upcoming corner
      const w = (g.adj[ai.u].find(e => e[0] === ai.v) || [0, 7])[1];
      desired = w >= 11 ? 14 : w >= 9 ? 12.5 : 9.5;
      if (c.t === CAR.bus) desired = Math.min(desired, 10);
      const dx2 = g.x(ai.w) - g.x(ai.v), dy2 = g.y(ai.w) - g.y(ai.v);
      const turn = Math.abs(angDiff(Math.atan2(dy, dx), Math.atan2(dy2, dx2)));
      const toV = (1 - clamp(t, 0, 1)) * L;
      if (turn > 0.4 && toV < 25) desired = Math.min(desired, 4.5 + (1 - turn / Math.PI) * 6 + toV * 0.2);
      // off route? reroute
      const lat = Math.abs((c.x - ax0) * nx + (c.y - ay0) * ny);
      if (lat > 14 || t < -0.5) this._reroute(c);
      if (ai.panic > 0) desired *= 1.6;
    }

    // ---- obstacle avoidance: brake for things ahead
    const brakeLook = 5 + Math.abs(vf) * 1.1;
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
      for (const o of this._carsNear(c.x, c.y)) if (o !== c) check(o.x, o.y, CAR_TYPES[o.t].wid / 2, typeof o.drv === 'number', o);
      for (const e of this.peds.values()) if (e.st !== 2 && Math.abs(e.x - c.x) < 20 && Math.abs(e.y - c.y) < 20) check(e.x, e.y, 0.4, false, null);
      for (const p of players) if (p.car < 0 && !p.dead) check(p.x, p.y, 0.4, true, null);
      // overtake stationary cars (parked / wrecks / long queues)
      const stationary = blocker && Math.hypot(blocker.vx, blocker.vy) < 0.5 && (blocker.drv === null || blocker.wreck || (ai.wait || 0) > 3);
      if (stationary && block < 14) ai.shift = Math.min(2.6, (ai.shift || 0) + dt * 2.5);
      else if (!blocker || block > 18) ai.shift = Math.max(0, (ai.shift || 0) - dt * 0.8);
      if (block < Infinity && ai.panic <= 0 && ai.ignore <= 0) {
        desired = Math.min(desired, Math.max(0, (block - 1.2) * 0.9));
        if (desired < 1) { ai.wait = (ai.wait || 0) + dt; if (ai.wait > 9 && !blockPlayer) { ai.ignore = 2.5; ai.wait = 0; } }
        if (blockPlayer && block < 6 && ai.honk <= 0 && this.R() < 0.02) { ai.honk = 4; this.event({ k: 'horn', x: c.x, y: c.y, id: c.id }); }
      } else ai.wait = 0;
    }

    // ---- stuck detection
    if (desired > 2 && Math.abs(vf) < 0.6) ai.stuck += dt; else ai.stuck = Math.max(0, ai.stuck - dt);
    if (ai.stuck > 2.5 && ai.rev <= 0 && (block > 3 || target)) { ai.rev = 1.3; ai.stuck = 0; }
    const ang = Math.atan2(aimY - c.y, aimX - c.x);
    const diff = angDiff(c.a, ang);
    if (ai.rev > 0) { ai.rev -= dt; return { th: -0.8, st: -clamp(diff * 2, -1, 1), hb: 0 }; }

    const st = clamp(diff * 2.4, -1, 1);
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
    if (u < 0 || !g.adj[u].length) { ai.u = ai.v = ai.w = -1; return; }
    // pick neighbor most aligned with heading
    let best = g.adj[u][0][0], bs = -9;
    for (const [n] of g.adj[u]) {
      const a = Math.atan2(g.y(n) - g.y(u), g.x(n) - g.x(u)); const s = Math.cos(angDiff(c.a, a));
      if (s > bs) { bs = s; best = n; }
    }
    ai.u = u; ai.v = best; ai.w = this._pickNext(g, best, u);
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
    } else if (t.wanted >= 3 && d < 22) {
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

  _ped(e, dt, cars, players) {
    if (e.st === 2) { e.deadT -= dt; return; }
    // AI cars running over peds
    const nearCars = this._carsNear(e.x, e.y);
    for (const c of nearCars) {
      if (typeof c.drv === 'number' || Math.abs(c.x - e.x) > 8 || Math.abs(c.y - e.y) > 8) continue;
      const sp = Math.hypot(c.vx, c.vy);
      const hit = circleVsCar(e.x, e.y, 0.35, c);
      if (hit) {
        if (sp > 4) { this._killPed(e, 'splat'); return; }
        moveWalker(e, hit[0] * hit[2], hit[1] * hit[2], this.map);
      }
    }
    // flee from fast cars heading at us
    if (e.st === 0) for (const c of nearCars) {
      const dx = e.x - c.x, dy = e.y - c.y, d = Math.hypot(dx, dy);
      if (d < 9 && d > 0.1) { const sp = Math.hypot(c.vx, c.vy); if (sp > 7 && (c.vx * dx + c.vy * dy) / (sp * d) > 0.85) { e.st = 1; e.fleeT = 1.2; e.fx = c.x; e.fy = c.y; } }
    }
    if (e.st === 3) { this._copChase(e, dt); return; }
    const g = this.map.pedGraph;
    if (e.st === 1) {
      e.fleeT -= dt;
      let dx = e.x - e.fx, dy = e.y - e.fy; const l = Math.hypot(dx, dy) || 1;
      const ang = Math.atan2(dy / l, dx / l) + Math.sin(this.time * 2 + e.id) * 0.5;
      e.a = ang;
      if (!moveWalker(e, Math.cos(ang) * 4.6 * dt, Math.sin(ang) * 4.6 * dt, this.map)) { e.fx = e.x + (this.R() - 0.5) * 4; e.fy = e.y + (this.R() - 0.5) * 4; }
      if (this.map.water(e.x, e.y)) { e.fx = e.x - Math.cos(ang) * 3; e.fy = e.y - Math.sin(ang) * 3; }
      if (e.fleeT <= 0) {
        e.st = 0; const u = g.nearest(e.x, e.y, 60);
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
        if (o.hp <= 0 && !o.burn && !o.wreck) o.burn = 0.6 + this.R();
      }
    }
    this._panic(c.x, c.y, 40);
  }

  // ------------------------------------------------------------------ snapshots
  _carFull(c) { return { id: c.id, t: c.t, col: c.col, x: c.x, y: c.y, a: c.a, vx: c.vx, vy: c.vy, av: c.av, hp: c.hp }; }

  snapshotFor(pid) {
    const p = this.players.get(pid); if (!p) return null;
    const R = NET.VIEW_RADIUS, R2 = R * R;
    const inR = (x, y) => (x - p.x) ** 2 + (y - p.y) ** 2 < R2;
    const P = [], C = [], E = [];
    for (const o of this.players.values()) P.push([o.id, r2(o.x), r2(o.y), r2(o.a), Math.round(o.hp), o.car, Math.round(o.wanted * 10) / 10, o.anim, o.dead ? 1 : 0, o.money, o.kills]);
    for (const c of this.cars.values()) {
      if (!inR(c.x, c.y)) continue;
      const drv = c.drv === null ? 0 : c.drv === 'ai' ? 1 : 2;
      const flags = (c.siren ? 1 : 0) | (c.burn > 0 ? 2 : 0) | (c.wreck ? 4 : 0) | (c.sunk ? 8 : 0) | (c.brake ? 16 : 0) | (c.hp < 35 ? 32 : 0);
      C.push([c.id, c.t, c.col, r2(c.x), r2(c.y), r2(c.a), r2(c.vx), r2(c.vy), Math.round(c.hp), drv, flags, typeof c.drv === 'number' ? c.drv : 0]);
    }
    for (const e of this.peds.values()) if (inR(e.x, e.y)) E.push([e.id, r2(e.x), r2(e.y), r2(e.a), e.st, e.skin]);
    return { type: 'snap', t: r2(this.time), clock: Math.round(this.clock * 1000) / 1000, w: this.weather.k, wi: r2(this.weather.i), snow: r2(this.snow), P, C, E };
  }

  flushEvents() {
    if (!this.events.length) return;
    const evs = this.events; this.events = [];
    for (const p of this.players.values()) {
      const list = evs.filter(e => e.x === undefined || e.k === 'weather' || Math.hypot(e.x - p.x, e.y - p.y) < 220);
      if (list.length) this.send(p.id, { type: 'ev', list });
    }
  }
}
