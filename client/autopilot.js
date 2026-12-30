// Autoplay: an AI that plays the game for you (demo / spectator mode).
// Loop: find a car → steal it → drive a long route through the city → stop & get out
// → (sometimes) cause trouble → find the next car.
import { CAR_TYPES, CAR, MAT, clamp, angDiff } from '../shared/constants.js';
import { astar } from '../shared/map.js';
import { WEAPONS, W, PICK_HEALTH, PICK_ARMOR } from '../shared/weapons.js';

export class Autopilot {
  constructor(game) {
    this.g = game;
    this.state = 'seek';
    this.targetId = null; this.seekT = 0; this.skip = new Set();
    this.flow = null;
    this.path = null; this.pi = 0;
    this.stuck = 0; this.stuckN = 0; this.rev = 0; this.revSt = 0;
    this.driveT = 0; this.maxDrive = 60; this.carId = null;
    this.chaosT = 0; this.cycle = 0;
    this.weatherT = 25;
  }

  reset() {
    this.state = 'seek'; this.targetId = null; this.flow = null; this.path = null; this.pi = 0;
    this.seekT = 0; this.fT = 0; this.fx = undefined; this.wiggle = 0; this.skip.clear(); this.carId = null; this.pickId = null;
  }

  // Pick a weapon for the range (same taste as the bots).
  _weaponFor(d) {
    const a = this.g.me.ammo;
    const pref = d < 11 ? [W.flame, W.shotgun, W.electro, W.mg, W.pistol] : d < 14 ? [W.electro, W.shotgun, W.mg, W.molotov, W.rocket, W.pistol]
      : [W.rocket, W.mg, W.grenade, W.pistol];
    for (const i of pref) if (a[i] > 0) return i;
    return W.fists;
  }

  _enemy(players, range) {
    const me = this.g.me, map = this.g.map;
    let best = null, bd = range;
    for (const p of players) {
      if (p.dead || p.mate) continue;
      const d = Math.hypot(p.x - me.x, p.y - me.y);
      if (d < bd && map.raycast(me.x, me.y, (p.x - me.x) / d, (p.y - me.y) / d, d) >= d - 0.5) { bd = d; best = p; }
    }
    return best ? [best, bd] : null;
  }

  update(dt) {
    this.weatherT -= dt;
  }

  // ------------------------------------------------------------ on foot
  walk(dt, cars, peds, players = []) {
    const me = this.g.me, map = this.g.map;
    // ---- deathmatch: fight anyone close, GTA 2 style
    const en = this._enemy(players, 32);
    if (en) {
      const [p, d] = en, w = this._weaponFor(d), wd = WEAPONS[w];
      me.a = Math.atan2(p.y - me.y, p.x - me.x) + (Math.random() - 0.5) * 0.06;
      this.strafeT = (this.strafeT || 0) - dt;
      if (this.strafeT <= 0) { this.strafeT = 0.5 + Math.random(); this.strafe = Math.random() < 0.5 ? -1 : 1; }
      const ux = Math.cos(me.a), uy = Math.sin(me.a);
      const fwd = wd.kind === 'proj' && d < 9 ? -1 : d > (wd.range || 30) * 0.8 ? 1 : wd.kind === 'melee' ? 1 : 0;
      const inRange = d < (wd.range || 30) + (wd.kind === 'proj' ? 0 : 2);
      return { mx: ux * fwd - uy * this.strafe * 0.8, my: uy * fwd + ux * this.strafe * 0.8, run: true, shoot: inRange, weapon: w, aim: true };
    }
    // ---- grab nearby weapons / health
    const armed = [W.mg, W.shotgun, W.electro, W.flame, W.rocket, W.grenade, W.molotov].some(i => me.ammo[i] > 0);
    let pk = null, pd = armed ? 22 : 45;
    for (const q of this.g.pickups) {
      const [, k, x, y] = q;
      if (k === PICK_HEALTH && me.hp > 70) continue;
      if (k === PICK_ARMOR && me.armor > 60) continue;
      const d = Math.hypot(x - me.x, y - me.y);
      if (d < pd) { pd = d; pk = q; }
    }
    if (pk) { const dir = this._flowDir(pk[2], pk[3]); return { mx: dir[0], my: dir[1], run: true }; }
    if (this.state === 'chaos') {
      this.chaosT -= dt;
      let best = null, bd = 24;
      for (const e of peds) {
        if (e.st === 2 || this.g.killed.has(e.id)) continue;
        const d = Math.hypot(e.x - me.x, e.y - me.y);
        if (d < bd && map.raycast(me.x, me.y, (e.x - me.x) / d, (e.y - me.y) / d, d) >= d - 0.3) { bd = d; best = e; }
      }
      if (best && this.chaosT > 0) { me.a = Math.atan2(best.y - me.y, best.x - me.x); return { mx: 0, my: 0, shoot: true, aim: true }; }
      this.state = 'seek'; this.targetId = null;
    }
    this.state = 'seek';
    this.seekT += dt;
    // on-foot watchdog: no progress in 3 s → give up on this car
    this.fT = (this.fT || 0) + dt;
    if (this.fT > 3) {
      if (this.fx !== undefined && Math.hypot(me.x - this.fx, me.y - this.fy) < 1.5) { if (this.targetId != null) this.skip.add(this.targetId); this.targetId = null; this.wiggle = 1.2; this.flow = null; }
      this.fT = 0; this.fx = me.x; this.fy = me.y;
    }
    if (this.wiggle > 0) { this.wiggle -= dt; const a = this.g.time * 3; return { mx: Math.cos(a), my: Math.sin(a), run: true }; }
    let c = this.targetId != null ? cars.find(x => x.id === this.targetId) : null;
    if (!c || c.wreck || c.burning || c.sunk || this.seekT > 15 || Math.hypot(c.vx, c.vy) > 4) {
      if (c && this.seekT > 15) this.skip.add(c.id);
      c = this._pickCar(cars); this.targetId = c ? c.id : null; this.seekT = 0; this.flow = null;
    }
    if (!c) { // nothing to steal here: head for the nearest street where traffic flows
      const g = map.carGraph, n = g.nearest(me.x + Math.cos(this.g.time * 0.05) * 40, me.y + Math.sin(this.g.time * 0.05) * 40, 120);
      if (n >= 0 && Math.hypot(g.x(n) - me.x, g.y(n) - me.y) > 3) { const dir = this._flowDir(g.x(n), g.y(n)); return { mx: dir[0], my: dir[1], run: true }; }
      return { mx: Math.cos(this.g.time * 0.3), my: Math.sin(this.g.time * 0.3), run: false };
    }
    const d = Math.hypot(c.x - me.x, c.y - me.y);
    if (d < CAR_TYPES[c.t].len / 2 + 2) return { mx: 0, my: 0, enter: true };
    const dir = this._flowDir(c.x, c.y);
    return { mx: dir[0], my: dir[1], run: true };
  }

  _pickCar(cars) {
    const me = this.g.me;
    if (this.skip.size > 12) this.skip.clear();
    let best = null, bs = Infinity;
    for (const c of cars) {
      if (c.wreck || c.burning || c.sunk || this.skip.has(c.id) || Math.hypot(c.vx, c.vy) > 3.5) continue;
      const d = Math.hypot(c.x - me.x, c.y - me.y);
      if (d > 150) continue;
      if (!this._onRoad(c)) continue;
      let s = d + (c.drv === 1 ? 10 : 0) + (c.t === CAR.bus ? 25 : 0) - (c.t === CAR.sport || c.t === CAR.police ? 12 : 0);
      if (s < bs) { bs = s; best = c; }
    }
    return best;
  }

  // is the car standing on (or right next to) a street that's part of the driving network?
  _onRoad(c) {
    const g = this.g.map.carGraph, n = g.nearest(c.x, c.y, 40);
    if (n < 0) return false;
    let best = Infinity;
    for (const [m] of g.adj[n]) {
      const ax = g.x(n), ay = g.y(n), dx = g.x(m) - ax, dy = g.y(m) - ay, L2 = dx * dx + dy * dy || 1;
      const t = clamp(((c.x - ax) * dx + (c.y - ay) * dy) / L2, 0, 1);
      best = Math.min(best, Math.hypot(c.x - ax - dx * t, c.y - ay - dy * t));
    }
    return Math.min(best, Math.hypot(c.x - g.x(n), c.y - g.y(n))) < 7;
  }

  // BFS distance field (1 m cells) around the target; walk downhill.
  _flowDir(tx, ty) {
    const me = this.g.me, m = this.g.map;
    let f = this.flow;
    if (!f || Math.hypot(f.tx - tx, f.ty - ty) > 3 || this.g.time - f.t > 2) {
      const S = 180, ox = Math.floor(tx) - S / 2, oy = Math.floor(ty) - S / 2;
      const d = new Uint16Array(S * S).fill(65535), q = new Int32Array(S * S); let qh = 0, qt = 0;
      const walk = (x, y) => { const mm = m.mat(ox + x + 0.5, oy + y + 0.5); return mm !== MAT.BUILDING && mm !== MAT.WATER; };
      const s0 = (Math.floor(ty) - oy) * S + (Math.floor(tx) - ox); d[s0] = 0; q[qt++] = s0;
      while (qh < qt) {
        const i = q[qh++], x = i % S, y = (i / S) | 0, nd = d[i] + 1;
        if (x > 0 && d[i - 1] === 65535 && walk(x - 1, y)) { d[i - 1] = nd; q[qt++] = i - 1; }
        if (x < S - 1 && d[i + 1] === 65535 && walk(x + 1, y)) { d[i + 1] = nd; q[qt++] = i + 1; }
        if (y > 0 && d[i - S] === 65535 && walk(x, y - 1)) { d[i - S] = nd; q[qt++] = i - S; }
        if (y < S - 1 && d[i + S] === 65535 && walk(x, y + 1)) { d[i + S] = nd; q[qt++] = i + S; }
      }
      f = this.flow = { S, ox, oy, d, tx, ty, t: this.g.time };
    }
    const cx = Math.floor(me.x) - f.ox, cy = Math.floor(me.y) - f.oy;
    if (cx > 0 && cy > 0 && cx < f.S - 1 && cy < f.S - 1 && f.d[cy * f.S + cx] !== 65535) {
      let best = f.d[cy * f.S + cx], bx = cx, by = cy;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const v = f.d[(cy + oy) * f.S + cx + ox]; if (v < best) { best = v; bx = cx + ox; by = cy + oy; }
      }
      const dx = f.ox + bx + 0.5 - me.x, dy = f.oy + by + 0.5 - me.y, l = Math.hypot(dx, dy) || 1;
      return [dx / l, dy / l];
    }
    const dx = tx - me.x, dy = ty - me.y, l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  }

  // ------------------------------------------------------------ driving
  drive(dt, car, cars, players = []) {
    if (this.carId === car.id && this.driveT > 6 && Math.hypot(car.vx, car.vy) < 9) {
      const en = this._enemy(players, 22);
      if (en && [W.mg, W.shotgun, W.electro, W.flame, W.rocket].some(i => this.g.me.ammo[i] > 0)) { this._afterCar && this._afterCar(car); return { th: -1, st: 0, hb: 1, exit: true }; }
    }
    const g = this.g.map.carGraph, me = this.g.me;
    if (this.carId !== car.id) {
      this.carId = car.id; this.path = null; this.driveT = 0; this.maxDrive = 30 + Math.random() * 35;
      this.stuck = 0; this.stuckN = 0; this.rev = 0; this.state = 'drive';
      this.wT = 0; this.wx = car.x; this.wy = car.y; this.blockN = 0; this.ignore = 0;
    }
    // watchdog: no progress for 5 s → back up and push through; twice → abandon the car
    this.wT += dt; this.ignore = Math.max(0, this.ignore - dt);
    if (this.wT > 5) {
      const moved = Math.hypot(car.x - this.wx, car.y - this.wy);
      this.wT = 0; this.wx = car.x; this.wy = car.y;
      if (moved < 4 && this.driveT < this.maxDrive) {
        this.blockN++;
        if (this.blockN > 2) { this.skip.add(car.id); this._afterCar(false); return { th: 0, st: 0, hb: 0, exit: true }; }
        this.rev = 1.4; this.revSt = Math.random() < 0.5 ? -1 : 1; this.ignore = 5; this.path = null;
      } else if (moved >= 4) this.blockN = 0;
    }
    if (car.burnT || car.hp < 22) { this._afterCar(true); return { th: 0, st: 0, hb: 0, exit: true }; }
    this.driveT += dt;
    const ca = Math.cos(car.a), sa = Math.sin(car.a);
    const vf = car.vx * ca + car.vy * sa, sp = Math.hypot(car.vx, car.vy);

    if (this.rev > 0) { this.rev -= dt; return { th: -1, st: this.revSt, hb: 0 }; }
    // final approach: roll straight onto the shop pad and wait there
    if (this.shop) {
      const sh = this.shop, d = Math.hypot(sh.x - car.x, sh.y - car.y);
      if (d < 22 && (!this.path || this.pi >= this.path.length - 2)) {
        if (d < sh.r - 1.5) {
          this.shopWait = (this.shopWait || 0) + dt;
          if (this.shopWait > 6 || this.g.shopDone === sh.id) { this.shop = null; this.shopWait = 0; this.path = null; this.maxDrive = this.driveT + 20; }
          return { th: vf > 0.5 ? -1 : 0, st: 0, hb: 1 };
        }
        const diff = angDiff(car.a, Math.atan2(sh.y - car.y, sh.x - car.x));
        if (Math.abs(diff) > 2.2) return { th: -0.6, st: -Math.sign(diff), hb: 0 };
        const want = Math.min(8, d * 0.6);
        return { th: vf < want ? 0.6 : -0.5, st: clamp(diff * 2.4, -1, 1), hb: 0 };
      }
    }
    if (!this.path || this.pi >= this.path.length - 1) this._newPath(car);
    if (!this.path) { this.noPath = (this.noPath || 0) + 1; if (this.noPath > 3) { this.noPath = 0; this._afterCar(false); return { th: 0, st: 0, hb: 1, exit: true }; } return { th: 0, st: 0, hb: 1 }; }
    this.noPath = 0;
    const P = this.path, node = i => [g.x(P[i]), g.y(P[i])];
    const proj = i => { // projection of the car on segment i-1 -> i
      const [x0, y0] = node(i - 1), [x1, y1] = node(i);
      const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1;
      const t = ((car.x - x0) * dx + (car.y - y0) * dy) / L2;
      const tc = clamp(t, 0, 1), px = x0 + dx * tc, py = y0 + dy * tc;
      return { t, px, py, lat: Math.hypot(car.x - px, car.y - py), L: Math.sqrt(L2), dx, dy };
    };
    while (this.pi < P.length - 1) {
      const q = proj(this.pi), [x, y] = node(this.pi);
      if (q.t > 0.97 || Math.hypot(x - car.x, y - car.y) < 4) this.pi++; else break;
    }
    const q = proj(this.pi);
    if (q.lat > 30) { this.path = null; this.noPath = (this.noPath || 0) + 1; return { th: 0, st: 0, hb: 1 }; }
    // walk the lookahead distance forward along the route
    let look = 5 + sp * 0.45, i = this.pi, cx = q.px, cy = q.py, ax, ay;
    for (;;) {
      const [nx2, ny2] = node(i), rem = Math.hypot(nx2 - cx, ny2 - cy);
      const [sx, sy] = node(i - 1), l = Math.hypot(nx2 - sx, ny2 - sy) || 1;
      const twoWay = g.adj[P[i]].some(e => e[0] === P[i - 1]);
      const off = twoWay ? 1.7 : 0, ox = -(ny2 - sy) / l * off, oy = (nx2 - sx) / l * off;
      if (rem >= look || i >= P.length - 1) { const f = Math.min(1, look / (rem || 1)); ax = cx + (nx2 - cx) * f + ox; ay = cy + (ny2 - cy) * f + oy; break; }
      look -= rem; cx = nx2; cy = ny2; i++;
    }
    const [nx, ny] = node(this.pi), dx = q.dx, dy = q.dy;
    const dist = Math.hypot(nx - car.x, ny - car.y);
    let desired = me.wanted >= 1 ? 30 : 21;
    if (this.pi < P.length - 1) {
      const [qx, qy] = node(this.pi + 1);
      const turn = Math.abs(angDiff(Math.atan2(dy, dx), Math.atan2(qy - ny, qx - nx)));
      if (turn > 0.45 && dist < 40) desired = Math.min(desired, 7 + (1 - turn / Math.PI) * 11 + dist * 0.35);
    }
    // traffic ahead
    let honk = false;
    if (this.ignore <= 0) for (const o of cars) {
      if (Math.abs(o.x - car.x) > 30 || Math.abs(o.y - car.y) > 30 || o.id === car.id) continue;
      const ox = o.x - car.x, oy = o.y - car.y, f = ox * ca + oy * sa, l = -ox * sa + oy * ca;
      if (f > 2 && f < 6 + sp * 0.9 && Math.abs(l) < 2.3) {
        desired = Math.min(desired, Math.max(0, (f - 6) * 0.9)); if (f < 10 && Math.random() < dt * 0.5) honk = true;
      }
    }
    // stuck behind someone who is also waiting for us → nudge past after a moment
    if (desired < 1 && sp < 1 && this.ignore <= 0) { this.queueT = (this.queueT || 0) + dt; if (this.queueT > 1.5) { this.queueT = 0; this.ignore = 3; } }
    else this.queueT = 0;
    // pull onto the shop pad and wait for the mechanics
    let fire = false;
    if (this.shop) {
      const sh = this.shop, d = Math.hypot(sh.x - car.x, sh.y - car.y);
      if (d < 30) desired = Math.min(desired, Math.max(0, (d - 2) * 0.5));
    }
    // car weapons: shoot what's in front, drop mines / oil on chasers
    if (car.cw && car.ca > 0) {
      const fwd = car.cw <= 2 || car.cw === 5;
      for (const p of players) {
        if (p.dead || p.mate) continue;
        const ox = p.x - car.x, oy = p.y - car.y, f = ox * ca + oy * sa, l = Math.abs(-ox * sa + oy * ca);
        if (fwd ? (f > 3 && f < 40 && l < 2.5 + f * 0.05) : (f < -3 && f > -25 && l < 4)) fire = true;
      }
      // blast cops in front of us, or whatever is blocking the road (rockets need some distance)
      if (fwd) for (const o of cars) {
        if (o.id === car.id || o.wreck || Math.abs(o.x - car.x) > 40 || Math.abs(o.y - car.y) > 40) continue;
        const ox = o.x - car.x, oy = o.y - car.y, f = ox * ca + oy * sa, l = Math.abs(-ox * sa + oy * ca);
        if (f > (car.cw === 2 || car.cw === 5 ? 12 : 4) && f < 35 && l < 2.4 && (o.siren || this.queueT > 0.7 || (this.blockN > 0 && f < 14))) fire = true;
      }
      if (!fwd && me.wanted >= 2) for (const o of cars) if (o.siren && Math.hypot(o.x - car.x, o.y - car.y) < 25) fire = true;
    }
    // no car gun: drive-by with the handgun at rivals (and at the cops when they're on us)
    if (!(car.cw && car.ca > 0)) {
      for (const p of players) if (!p.dead && !p.mate && Math.hypot(p.x - car.x, p.y - car.y) < 16) fire = true;
      if (me.wanted >= 2) for (const o of cars) if (o.siren && Math.hypot(o.x - car.x, o.y - car.y) < 14) fire = true;
    }
    // time to park and get out
    if (this.driveT > this.maxDrive) {
      desired = 0;
      if (sp < 1.2) { this._afterCar(false); return { th: 0, st: 0, hb: 0, exit: true }; }
    }

    const diff = angDiff(car.a, Math.atan2(ay - car.y, ax - car.x));
    let st = clamp(diff * 2.6, -1, 1), th, hb = 0;
    if (this.rev > 0) { this.rev -= dt; return { th: -1, st: this.revSt, hb: 0 }; }
    if (Math.abs(diff) > 2.0 && sp < 6) { th = -1; st = -Math.sign(diff); }       // turn around: back up
    else if (vf < desired) th = clamp((desired - vf) * 0.4, 0.3, 1);
    else th = vf > desired + 1.5 ? -1 : 0;
    if (Math.abs(diff) > 0.85 && vf > 12) hb = 1;                                   // drift into the corner
    if (desired > 3 && sp < 1) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt);
    if (this.stuck > 1.3) {
      this.stuck = 0; this.rev = 1.1; this.revSt = -Math.sign(diff || 1); this.stuckN++; this.ignore = 3;
      if (this.stuckN > 4) { this._afterCar(false); return { th: 0, st: 0, hb: 0, exit: true }; }
    }
    return { th, st, hb, horn: honk, shoot: fire };
  }

  _newPath(car) {
    const g = this.g.map.carGraph;
    const start = g.nearest(car.x, car.y, 80);
    if (start < 0) { this.path = null; return; }
    // shopping trip: car weapons when we can afford them, a respray when the cops are on us
    const me = this.g.me;
    if (this.shop && Math.hypot(this.shop.x - car.x, this.shop.y - car.y) >= 22) {
      const p = astar(g, start, g.nearest(this.shop.x, this.shop.y, 30), 30000);
      if (p && p.length > 1) { this.path = p; this.pi = 1; return; }
    }
    this.shop = null;
    const want = this.g.map.shops.filter(sh => me.money >= sh.price && (sh.sells === 'respray' ? me.wanted >= 2 : sh.sells === 'repair' ? car.hp < 60 : !car.cw)
      && Math.hypot(sh.x - car.x, sh.y - car.y) < 900);
    if (want.length && Math.random() < 0.7) {
      const sh = want.sort((a, b) => Math.hypot(a.x - car.x, a.y - car.y) - Math.hypot(b.x - car.x, b.y - car.y))[0];
      const p = astar(g, start, g.nearest(sh.x, sh.y, 30), 30000);
      if (p && p.length > 1) { this.path = p; this.pi = 1; this.shop = sh; this.maxDrive = Math.max(this.maxDrive, this.driveT + 90); this.g.toast(`Autoplay: heading to ${sh.name}`, 2.5); return; }
    }
    for (let k = 0; k < 25; k++) {
      const dest = Math.floor(Math.random() * g.n);
      const d = Math.hypot(g.x(dest) - car.x, g.y(dest) - car.y);
      if (d < 300 || d > 1100) continue;
      const p = astar(g, start, dest, 30000);
      if (p && p.length > 3) {
        this.path = p; this.pi = 1;
        // skip nodes behind the car
        const ca = Math.cos(car.a), sa = Math.sin(car.a);
        while (this.pi < p.length - 1 && ((g.x(p[this.pi]) - car.x) * ca + (g.y(p[this.pi]) - car.y) * sa) < 0 && this.pi < 3) this.pi++;
        return;
      }
    }
    this.path = null;
  }

  _afterCar(fleeing) {
    if (this.carId != null) this.skip.add(this.carId);   // don't hop straight back into the same car
    this.carId = null; this.targetId = null; this.seekT = 0;
    this.cycle++;
    if (!fleeing && this.cycle % 2 === 0) { this.state = 'chaos'; this.chaosT = 5; }
    else this.state = 'seek';
  }
}
