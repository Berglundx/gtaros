// Game client: input, local player/car simulation, interpolation of server state, HUD.
import { loadMapBrowser } from '../shared/map.js';
import { CAR_TYPES, CAR, MAT, clamp, lerp, angDiff } from '../shared/constants.js';
import { stepCar, collideCars, moveWalker, circleVsCar, carCircles } from '../shared/physics.js';
import { Renderer } from './render.js';
import { Audio } from './audio.js';
import { NetLink, LocalLink } from './net.js';
import { Autopilot } from './autopilot.js';

const $ = id => document.getElementById(id);
const INTERP_DELAY = 0.12;

class Game {
  constructor(map, name) {
    this.map = map; this.name = name;
    this.renderer = new Renderer($('screen'), map);
    this.audio = new Audio();
    this.keys = new Set(); this.pressed = new Set();
    this.mouse = { x: 0, y: 0, t: -99, down: false };
    this.me = { id: 0, x: map.spawn[0], y: map.spawn[1], a: 0, hp: 100, car: null, anim: 0, dead: false, deadT: 0, color: '#fff', wanted: 0, money: 0, kills: 0 };
    this.snaps = []; this.offset = null;
    this.roster = new Map();
    this.cam = { x: this.me.x, y: this.me.y, z: 1 };
    this.time = 0; this.sendT = 0; this.fireT = 0; this.hudT = 0; this.streetT = 0;
    this.killed = new Set();
    this.tracks = new Map();
    this.view = { cars: [], peds: [], players: [] };
    this.weather = 'snow'; this.wi = 0.6; this.snow = 0.7; this.clock = 13.2;
    this.lastStreet = null; this.pendingEnter = false; this.bigMap = false;
    this.pilot = new Autopilot(this); this.auto = false;
    $('autobtn').onclick = () => this.setAuto(!this.auto);
    this._input();
    this._buildMinimap();
    addEventListener('resize', () => this.renderer.resize());
    this.renderer.onThunder = () => this.audio.thunder();
  }

  async connect(online) {
    const onMsg = m => this.onMsg(m);
    if (online) {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      try {
        this.link = new NetLink(`${proto}//${location.host}/ws`, this.name, onMsg, () => this.toast('Disconnected from server', 5));
        await this.link.ready;
        return true;
      } catch { this.toast('No server found - playing offline', 4); }
    }
    this.link = new LocalLink(this.map, this.name, onMsg);
    return false;
  }

  // ------------------------------------------------------------------ messages
  onMsg(m) {
    const me = this.me;
    switch (m.type) {
      case 'welcome': me.id = m.id; me.x = m.x; me.y = m.y; me.color = m.color; this.cam.x = m.x; this.cam.y = m.y; break;
      case 'roster': this.roster = new Map(m.players.map(([id, name, color]) => [id, { name, color }])); this._scoreboard(); break;
      case 'snap': this._onSnap(m); break;
      case 'entered': {
        this.pendingEnter = false;
        const c = m.car; me.car = { ...c, siren: false, burnT: 0, sunk: false, water: 0 };
        me.x = c.x; me.y = c.y;
        const T = CAR_TYPES[c.t];
        if (c.t === CAR.police) this.toast('Police car! [G] siren', 2);
        else if (T.key === 'bus') this.toast('Bus', 1.5);
        break;
      }
      case 'enterFail': this.pendingEnter = false; break;
      case 'ejected': this._leaveCar(false); this.toast('You got jacked!', 2.5); break;
      case 'dmg': this._damage(m.amount, m.by, m.car); break;
      case 'busted': {
        if (me.car) this._leaveCar(false);
        me.dead = true; me.deadT = 3.5; this.bigText('BUSTED', '#4a8bff'); break;
      }
      case 'spawn': Object.assign(me, { x: m.x, y: m.y, hp: 100, dead: false, car: null }); this.cam.x = m.x; this.cam.y = m.y; break;
      case 'msg': this.toast(m.text, 3); break;
      case 'ev': for (const e of m.list) this._event(e); break;
    }
  }

  _onSnap(s) {
    const now = performance.now() / 1000;
    const est = s.t - now;
    this.offset = this.offset === null ? est : (Math.abs(est - this.offset) > 1 ? est : lerp(this.offset, est, 0.08));
    s.cars = new Map(s.C.map(c => [c[0], c])); s.peds = new Map(s.E.map(e => [e[0], e])); s.pl = new Map(s.P.map(p => [p[0], p]));
    this.snaps.push(s); if (this.snaps.length > 12) this.snaps.shift();
    this.weather = s.w; this.wi = s.wi; this.snow = s.snow; this.clock = s.clock;
    this.map.snow = s.snow;
    const mine = s.pl.get(this.me.id);
    if (mine) { this.me.wanted = mine[6]; this.me.money = mine[9]; this.me.kills = mine[10]; }
  }

  _event(e) {
    const me = this.me, R = this.renderer, A = this.audio;
    const d = e.x !== undefined ? Math.hypot(e.x - me.x, e.y - me.y) : 0;
    const vol = clamp(1 - d / 120, 0, 1);
    switch (e.k) {
      case 'shot': if (e.by !== me.id) { R.muzzle(e.x, e.y, e.a); R.tracer(e.x, e.y, e.a, e.d); A.shot(vol); } break;
      case 'splat': case 'shot_ped': case 'burn':
        if (!this.killed.has(e.id)) { R.blood(e.x, e.y, e.k === 'splat' ? 16 : 8); A.splat(vol); } break;
      case 'explode': {
        R.explosion(e.x, e.y); A.explosion(vol);
        if (d < 7 && !me.dead) {
          const k = 1 - d / 7;
          if (me.car) { me.car.hp -= 90 * k; me.car.vx += (me.car.x - e.x) / (d || 1) * 10 * k; me.car.vy += (me.car.y - e.y) / (d || 1) * 10 * k; }
          else this._damage(110 * k, 0);
        }
        break;
      }
      case 'horn': if (!(me.car && e.id === me.car.id)) A.horn(vol * 0.8); break;
      case 'crash': A.crash(vol * 0.6); R.sparks(e.x, e.y, 4); break;
      case 'door': A.door(vol); break;
      case 'weather': this.toast({ clear: 'Clear skies', cloudy: 'Clouds rolling in', rain: 'Rain', storm: 'Thunderstorm!', snow: 'Snowfall', fog: 'Fog over Mälaren' }[e.w] || e.w, 2.5); break;
      case 'busted': if (e.id !== me.id) { const p = this.roster.get(e.id); if (p) this.toast(`${p.name} got busted`, 2); } break;
    }
    if (e.k === 'shot' && e.d && e.by !== me.id) {
      const hx = e.x + Math.cos(e.a) * e.d, hy = e.y + Math.sin(e.a) * e.d;
      if (this.map.solid(hx + Math.cos(e.a) * 0.3, hy + Math.sin(e.a) * 0.3)) R.sparks(hx, hy, 3);
    }
  }

  // ------------------------------------------------------------------ input
  _input() {
    addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT') return;
      this.audio.init();
      const k = e.code;
      if (!this.keys.has(k)) this.pressed.add(k);
      this.keys.add(k);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(k)) e.preventDefault();
    });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    const scr = $('screen');
    scr.addEventListener('mousemove', e => { this.mouse.x = e.clientX; this.mouse.y = e.clientY; this.mouse.t = this.time; });
    scr.addEventListener('mousedown', e => { this.audio.init(); if (e.button === 0) { this.mouse.down = true; this.mouse.t = this.time; } });
    addEventListener('mouseup', () => { this.mouse.down = false; });
    scr.addEventListener('contextmenu', e => e.preventDefault());
  }
  key(...ks) { return ks.some(k => this.keys.has(k)); }
  hit(...ks) { return ks.some(k => this.pressed.has(k)); }

  // ------------------------------------------------------------------ interpolation
  _interp() {
    const now = performance.now() / 1000;
    if (!this.snaps.length) return;
    const rt = now + this.offset - INTERP_DELAY;
    let a = this.snaps[0], b = this.snaps[0];
    for (let i = 0; i < this.snaps.length - 1; i++) if (this.snaps[i].t <= rt && this.snaps[i + 1].t >= rt) { a = this.snaps[i]; b = this.snaps[i + 1]; break; }
    const last = this.snaps[this.snaps.length - 1];
    if (rt > last.t) { a = b = last; }
    const f = a === b ? 0 : clamp((rt - a.t) / (b.t - a.t), 0, 1);
    const ext = a === b ? clamp(rt - last.t, 0, 0.25) : 0;
    const me = this.me;
    const cars = [];
    for (const [id, cb] of b.cars) {
      if (me.car && id === me.car.id) continue;
      const ca = a.cars.get(id) || cb;
      const flags = cb[10];
      cars.push({
        id, t: cb[1], col: cb[2],
        x: lerp(ca[3], cb[3], f) + cb[6] * ext, y: lerp(ca[4], cb[4], f) + cb[7] * ext, a: ca[5] + angDiff(ca[5], cb[5]) * f,
        vx: cb[6], vy: cb[7], hp: cb[8], drv: cb[9], owner: cb[11],
        siren: !!(flags & 1), burning: !!(flags & 2), wreck: !!(flags & 4), sunk: !!(flags & 8), brake: !!(flags & 16), smoking: !!(flags & 32),
        lit: cb[9] > 0 && !(flags & 4), av: 0,
      });
    }
    const peds = [];
    for (const [id, eb] of b.peds) {
      const ea = a.peds.get(id) || eb;
      const st = this.killed.has(id) ? 2 : eb[4];
      const x = lerp(ea[1], eb[1], f), y = lerp(ea[2], eb[2], f);
      const mv = Math.hypot(eb[1] - ea[1], eb[2] - ea[2]);
      peds.push({ id, x, y, a: ea[3] + angDiff(ea[3], eb[3]) * f, st, skin: eb[5], anim: mv > 0.01 && st !== 2 ? (this.time * (st === 1 || st === 3 ? 22 : 12)) | 0 : 0 });
    }
    const players = [];
    for (const [id, pb] of b.pl) {
      if (id === me.id) continue;
      const pa = a.pl.get(id) || pb, r = this.roster.get(id) || { name: '?', color: '#fff' };
      players.push({ id, x: lerp(pa[1], pb[1], f), y: lerp(pa[2], pb[2], f), a: pa[3] + angDiff(pa[3], pb[3]) * f, hp: pb[4], car: pb[5], anim: pb[7], dead: !!pb[8], name: r.name, color: r.color });
    }
    this.view = { cars, peds, players };
  }

  // ------------------------------------------------------------------ update
  update(dt) {
    this.time += dt;
    this.link.update(dt);
    this._interp();
    const me = this.me, map = this.map, R = this.renderer, A = this.audio;
    const { cars, peds, players } = this.view;

    // global keys
    if (this.hit('KeyP')) this.setAuto(!this.auto);
    if (this.auto) {
      const CONTROL = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyE', 'Enter', 'KeyF', 'Space'];
      if (CONTROL.some(k => this.pressed.has(k)) || this.mouse.down) this.setAuto(false, 'You have control');
      else { this.mouse.t = -99; this.pilot.update(dt); }
    }
    if (this.hit('KeyN')) this.link.send({ type: 'cmd', weather: 1 });
    if (this.hit('KeyT')) this.link.send({ type: 'cmd', time: 1 });
    if (this.hit('KeyK')) this.toast(A.toggle() ? 'Sound off' : 'Sound on', 1.2);
    if (this.hit('KeyM')) { this.bigMap = !this.bigMap; $('bigmap').style.display = this.bigMap ? 'block' : 'none'; }
    if (this.hit('KeyH')) $('help').classList.toggle('show');
    $('scores').style.display = this.key('Tab') ? 'block' : 'none';

    if (me.dead) {
      me.deadT -= dt;
      if (me.deadT <= 0) { this.link.send({ type: 'respawn' }); me.deadT = 99; }
    } else if (me.car) this._drive(dt, cars, peds, players);
    else this._walk(dt, cars, peds, players);

    // snow tracks for remote cars
    if (this.snow > 0.3) for (const c of cars) if (Math.hypot(c.vx, c.vy) > 1.5 && Math.abs(c.x - this.cam.x) < 70 && Math.abs(c.y - this.cam.y) < 50) this._tyreMarks(c, 'track');

    // send state
    this.sendT -= dt;
    if (this.sendT <= 0) {
      this.sendT = 0.05;
      const c = me.car;
      this.link.send({ type: 'st', x: me.x, y: me.y, a: me.a, hp: me.hp, an: me.anim | 0, dead: me.dead,
        car: c ? { x: c.x, y: c.y, a: c.a, vx: c.vx, vy: c.vy, av: c.av, hp: c.hp, sir: c.siren, br: c.brake, sunk: c.sunk } : null });
    }

    // camera
    const tgt = me.car || me;
    const vx = me.car ? me.car.vx : 0, vy = me.car ? me.car.vy : 0;
    const sp = Math.hypot(vx, vy);
    const cx = tgt.x + vx * 0.55, cy = tgt.y + vy * 0.55;
    const k = Math.min(1, dt * 4);
    this.cam.x += (cx - this.cam.x) * k; this.cam.y += (cy - this.cam.y) * k;
    const zt = me.car ? 1 - clamp((sp - 6) / 40, 0, 1) * 0.38 : 1.12;
    this.cam.z += (zt - this.cam.z) * Math.min(1, dt * 1.5);

    // audio
    A.engine(!!me.car && !me.car.sunk && me.car.hp > 0, sp, me.car ? Math.abs(this._th || 0) : 0);
    A.ambience(this.weather, this.wi);
    let sirenVol = 0; for (const c of cars) if (c.siren) sirenVol = Math.max(sirenVol, 1 - Math.hypot(c.x - me.x, c.y - me.y) / 90);
    if (me.car && me.car.siren) sirenVol = 1;
    A.siren(sirenVol, this.time);

    // street name
    this.streetT -= dt;
    if (this.streetT <= 0) {
      this.streetT = 0.5;
      const n = map.streetName(tgt.x, tgt.y);
      if (n && n !== this.lastStreet) { this.lastStreet = n; const el = $('street'); el.textContent = n; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show'); }
    }
    this.pressed.clear();
  }

  _walk(dt, cars, peds, players) {
    const me = this.me, map = this.map, R = this.renderer;
    let mx = (this.key('KeyD', 'ArrowRight') ? 1 : 0) - (this.key('KeyA', 'ArrowLeft') ? 1 : 0);
    let my = (this.key('KeyS', 'ArrowDown') ? 1 : 0) - (this.key('KeyW', 'ArrowUp') ? 1 : 0);
    const ap = this.auto ? this.pilot.walk(dt, cars, peds) : null;
    if (ap) { mx = ap.mx; my = ap.my; }
    const l = Math.hypot(mx, my);
    const inWater = map.water(me.x, me.y);
    const speed = inWater ? 1.6 : (this.key('ShiftLeft', 'ShiftRight') || (ap && ap.run)) ? 7 : 4.2;
    if (l) {
      mx /= l; my /= l;
      moveWalker(me, mx * speed * dt, my * speed * dt, map);
      me.anim += dt * speed * 3;
      if (inWater && Math.random() < dt * 4) R.splash(me.x, me.y);
      if (this.snow > 0.4 && !inWater && (me._fs = (me._fs || 0) + dt * speed) > 0.7) { me._fs = 0; R.addDecal({ k: 'foot', x: me.x + Math.sin(me.a) * 0.15 * ((me.anim | 0) % 2 ? 1 : -1), y: me.y - Math.cos(me.a) * 0.15 * ((me.anim | 0) % 2 ? 1 : -1), r: 0.2 }); }
    } else me.anim = 0;
    // aim
    if (this.time - this.mouse.t < 2.5) {
      const [wx, wy] = R.screenToWorld(this.mouse.x, this.mouse.y);
      me.a = Math.atan2(wy - me.y, wx - me.x);
    } else if (l) me.a = Math.atan2(my, mx);

    // cars push / hit me
    for (const c of cars) {
      if (Math.abs(c.x - me.x) > 8 || Math.abs(c.y - me.y) > 8 || c.sunk) continue;
      const h = circleVsCar(me.x, me.y, 0.35, c);
      if (!h) continue;
      const sp = Math.hypot(c.vx, c.vy);
      if (sp > 5 && !c.wreck) {
        const by = c.drv === 2 ? c.owner : 0;
        R.blood(me.x, me.y, 10); this.audio.splat(1);
        moveWalker(me, h[0] * 2, h[1] * 2, map);
        this._damage((sp - 3) * 6, by);
      } else moveWalker(me, h[0] * h[2], h[1] * h[2], map);
    }

    // shooting
    this.fireT -= dt;
    if ((this.key('KeyF', 'ControlLeft') || this.mouse.down || (ap && ap.shoot)) && this.fireT <= 0) { this.fireT = 0.28; this._shoot(cars, peds, players); }

    // enter car
    if ((this.hit('KeyE', 'Enter') || (ap && ap.enter)) && !this.pendingEnter) {
      let best = null, bd = Infinity;
      for (const c of cars) {
        if (c.wreck || c.sunk || c.burning) continue;
        const T = CAR_TYPES[c.t];
        const d = Math.hypot(c.x - me.x, c.y - me.y);
        if (d < T.len / 2 + 2.8 && d < bd) { bd = d; best = c; }
      }
      if (best) { this.pendingEnter = true; this.link.send({ type: 'enter', id: best.id }); setTimeout(() => this.pendingEnter = false, 1500); }
    }
    if (this.hit('KeyQ')) { this.link.send({ type: 'horn' }); }
  }

  _shoot(cars, peds, players) {
    const me = this.me, map = this.map, R = this.renderer;
    const a = me.a + (Math.random() - 0.5) * 0.04;
    const dx = Math.cos(a), dy = Math.sin(a);
    const sx = me.x + dx * 0.5, sy = me.y + dy * 0.5;
    let dist = map.raycast(sx, sy, dx, dy, 45), hit = null;
    const test = (x, y, r) => { const fx = x - sx, fy = y - sy, t = fx * dx + fy * dy; if (t < 0 || t > dist) return -1; const px = fx - dx * t, py = fy - dy * t; return px * px + py * py < r * r ? t : -1; };
    for (const e of peds) { if (e.st === 2 || this.killed.has(e.id)) continue; const t = test(e.x, e.y, 0.5); if (t >= 0) { dist = t; hit = { k: 'ped', id: e.id, x: e.x, y: e.y }; } }
    for (const c of cars) { if (c.sunk) continue; for (const [cx, cy, r] of carCircles(c)) { const t = test(cx, cy, r); if (t >= 0 && t < dist) { dist = t; hit = { k: 'car', id: c.id, x: cx, y: cy }; } } }
    for (const p of players) { if (p.dead) continue; const t = test(p.x, p.y, 0.5); if (t >= 0 && t < dist) { dist = t; hit = { k: 'player', id: p.id }; } }
    R.muzzle(me.x, me.y, a); R.tracer(sx, sy, a, dist); this.audio.shot(1);
    const hx = sx + dx * dist, hy = sy + dy * dist;
    if (!hit) R.sparks(hx, hy, 4);
    else if (hit.k === 'car') R.sparks(hx, hy, 5, '#fff');
    else R.blood(hx, hy, 6);
    this.link.send({ type: 'shoot', x: sx, y: sy, a, d: dist, hit, dmg: 34 });
  }

  _drive(dt, cars, peds, players) {
    const me = this.me, map = this.map, R = this.renderer, c = me.car, T = CAR_TYPES[c.t];
    const ap = this.auto ? this.pilot.drive(dt, c, cars) : null;
    const inp = ap ? { th: ap.th, st: ap.st, hb: ap.hb } : {
      th: (this.key('KeyW', 'ArrowUp') ? 1 : 0) - (this.key('KeyS', 'ArrowDown') ? 1 : 0),
      st: (this.key('KeyD', 'ArrowRight') ? 1 : 0) - (this.key('KeyA', 'ArrowLeft') ? 1 : 0),
      hb: this.key('Space') ? 1 : 0,
    };
    this._th = inp.th;
    const cf = Math.cos(c.a) * c.vx + Math.sin(c.a) * c.vy;
    c.brake = (inp.th < 0 && cf > 0.5) || (inp.th > 0 && cf < -0.5) || inp.hb;
    // physics substeps
    let impact = 0, skid = false;
    const n = Math.ceil(dt / (1 / 60));
    for (let i = 0; i < n; i++) {
      const r = stepCar(c, inp, map, dt / n);
      impact = Math.max(impact, r.impact); skid = skid || r.skid;
      for (const o of cars) {
        if (Math.abs(o.x - c.x) > 14 || Math.abs(o.y - c.y) > 14 || o.sunk) continue;
        const imp = collideCars(c, o, false);
        if (imp > 0) { impact = Math.max(impact, imp * (o.wreck || o.drv === 0 ? 1 : 0.8)); }
      }
    }
    const sp = Math.hypot(c.vx, c.vy);
    if (impact > 4) {
      c.hp -= (impact - 4) * 3.2 / (T.mass * 0.7 + 0.3);
      R.sparks(c.x + Math.cos(c.a) * T.len / 2, c.y + Math.sin(c.a) * T.len / 2, Math.min(14, impact | 0));
      this.audio.crash(clamp(impact / 15, 0.2, 1)); R.shake = Math.max(R.shake, clamp(impact / 25, 0, 0.6));
    }
    // tyre marks
    if (skid && sp > 3) this._tyreMarks(c, 'skid');
    else if (this.snow > 0.3 && sp > 1) this._tyreMarks(c, 'track');
    else this.tracks.delete(c.id);
    this.audio.skid(skid && sp > 4);
    // water
    if (c.water > 0 && !c._splashed) { c._splashed = true; R.splash(c.x, c.y); this.audio.splash(1); }
    if (!c.water) c._splashed = false;
    if (c.sunk) { this.toast('Your car sank in the water!', 2.5); this._leaveCar(true); return; }
    // run over peds / players
    if (sp > 3.5) {
      for (const e of peds) {
        if (e.st === 2 || this.killed.has(e.id) || Math.abs(e.x - c.x) > 7 || Math.abs(e.y - c.y) > 7) continue;
        if (circleVsCar(e.x, e.y, 0.35, c)) {
          this.killed.add(e.id); R.blood(e.x, e.y, 18); this.audio.splat(1);
          this.link.send({ type: 'hit', k: 'ped', id: e.id, how: 'car', dmg: 200 });
        }
      }
      for (const p of players) {
        if (p.dead || p.car >= 0) continue;
        if (circleVsCar(p.x, p.y, 0.35, c) && !(p._hitT > this.time)) { p._hitT = this.time + 1; this.link.send({ type: 'hit', k: 'player', id: p.id, dmg: sp * 5 }); }
      }
    }
    // fire / explosion
    if (c.hp <= 0 && !c.burnT) { c.burnT = 4.5; this.toast('Car on fire - get out! [E]', 2); }
    if (c.burnT) {
      c.burnT -= dt;
      if (Math.random() < 0.8) { R.fire(c.x, c.y); R.smoke(c.x, c.y, true); }
      if (c.burnT <= 0) {
        this.link.send({ type: 'explode', id: c.id });
        this._leaveCar(false, true);
        this._damage(200, 0);
        return;
      }
    } else if (c.hp < 35 && Math.random() < 0.3) R.smoke(c.x + Math.cos(c.a) * T.len / 2.5, c.y + Math.sin(c.a) * T.len / 2.5);
    if (this.hit('KeyG') && c.t === CAR.police) { c.siren = !c.siren; }
    if (this.hit('KeyQ') || (ap && ap.horn)) { this.audio.horn(1); this.link.send({ type: 'horn' }); }
    me.x = c.x; me.y = c.y; me.a = c.a;
    if (this.hit('KeyE', 'Enter') || (ap && ap.exit)) this._leaveCar(true);
  }

  _tyreMarks(c, kind) {
    const T = CAR_TYPES[c.t], ca = Math.cos(c.a), sa = Math.sin(c.a);
    const hl = -T.len / 2 + 0.8, hw = T.wid / 2 - 0.35;
    const w = [[c.x + ca * hl - sa * hw, c.y + sa * hl + ca * hw], [c.x + ca * hl + sa * hw, c.y + sa * hl - ca * hw]];
    const prev = this.tracks.get(c.id);
    if (prev && prev.k === kind) {
      const d = Math.hypot(w[0][0] - prev.w[0][0], w[0][1] - prev.w[0][1]);
      if (d < (kind === 'skid' ? 0.35 : 0.9)) return;
      if (d < 4) for (let i = 0; i < 2; i++) this.renderer.addDecal({ k: kind, x0: prev.w[i][0], y0: prev.w[i][1], x: w[i][0], y: w[i][1], r: 1 });
    }
    this.tracks.set(c.id, { k: kind, w });
  }

  _leaveCar(send, blownUp = false) {
    const me = this.me, c = me.car; if (!c) return;
    const T = CAR_TYPES[c.t];
    for (const side of [1, -1]) {
      const x = c.x + Math.sin(c.a) * side * (T.wid / 2 + 0.7), y = c.y - Math.cos(c.a) * side * (T.wid / 2 + 0.7);
      if (!this.map.solid(x, y)) { me.x = x; me.y = y; break; }
    }
    if (send) this.link.send({ type: 'exit', car: { x: c.x, y: c.y, a: c.a, vx: c.vx, vy: c.vy, av: c.av, hp: c.hp } });
    this.audio.skid(false);
    this.tracks.delete(c.id);
    me.car = null;
  }

  _damage(amount, by, toCar) {
    const me = this.me; if (me.dead) return;
    if (toCar && me.car) { me.car.hp -= amount; return; }
    me.hp -= amount;
    $('hurt').style.opacity = 0.7; setTimeout(() => $('hurt').style.opacity = 0, 120);
    if (me.hp <= 0) {
      me.hp = 0; me.dead = true; me.deadT = 3.5;
      const carId = me.car ? me.car.id : null;
      if (me.car) this._leaveCar(true);
      this.renderer.blood(me.x, me.y, 20);
      this.link.send({ type: 'died', by, carId });
      this.bigText('WASTED', '#ff3b3b');
    }
  }

  // ------------------------------------------------------------------ render & HUD
  render(dt) {
    const me = this.me, v = this.view;
    const cars = v.cars.slice();
    if (me.car) {
      const c = me.car;
      cars.push({ ...c, lit: true, burning: !!c.burnT, smoking: c.hp < 35, wreck: false, drv: 2 });
    }
    const players = v.players.slice();
    players.push({ id: me.id, x: me.x, y: me.y, a: me.a, car: me.car ? me.car.id : -1, anim: me.anim | 0, dead: me.dead, name: this.name, color: me.color, isMe: true });
    this.renderer.render({ cam: this.cam, clock: this.clock, weather: this.weather, wi: this.wi, snow: this.snow, cars, peds: v.peds, players, me: me, time: this.time, dt });
    this.hudT -= dt;
    if (this.hudT <= 0) { this.hudT = 0.1; this._hud(); }
    this._minimap(cars, players);
  }

  _hud() {
    const me = this.me;
    $('money').textContent = '$' + String(me.money).padStart(7, '0');
    const stars = Math.floor(me.wanted + 0.001);
    $('wanted').innerHTML = [0, 1, 2, 3, 4].map(i => `<span class="${i < stars ? 'on' : ''}${i === stars && me.wanted % 1 > 0.3 ? ' half' : ''}">★</span>`).join('');
    $('hpfill').style.width = clamp(me.hp, 0, 100) + '%';
    const h = Math.floor(this.clock), mnt = Math.floor((this.clock % 1) * 60);
    const icon = { clear: '☀', cloudy: '☁', rain: '☂', storm: 'ϟ', snow: '❄', fog: '≋' }[this.weather] || '';
    $('clock').textContent = `${String(h).padStart(2, '0')}:${String(mnt).padStart(2, '0')} ${icon}`;
    const c = me.car;
    $('carhud').style.display = c ? 'block' : 'none';
    if (c) {
      $('speed').textContent = Math.round(Math.hypot(c.vx, c.vy) * 3.6) + ' km/h';
      $('carhp').style.width = clamp(c.hp / CAR_TYPES[c.t].hp * 100, 0, 100) + '%';
      $('carname').textContent = CAR_TYPES[c.t].key.toUpperCase();
    }
    $('netinfo').textContent = this.link.online ? `ONLINE · ${this.roster.size} player${this.roster.size === 1 ? '' : 's'}` : 'OFFLINE';
    if (this.key('Tab')) this._scoreboard();
  }

  _scoreboard() {
    const snap = this.snaps[this.snaps.length - 1];
    const rows = [...this.roster.entries()].map(([id, r]) => {
      const p = snap && snap.pl.get(id);
      return `<tr><td style="color:${r.color}">${esc(r.name)}${id === this.me.id ? ' (you)' : ''}</td><td>$${p ? p[9] : 0}</td><td>${p ? p[10] : 0}</td><td>${'★'.repeat(p ? Math.floor(p[6]) : 0)}</td></tr>`;
    });
    $('scores').innerHTML = `<table><tr><th>Player</th><th>Cash</th><th>Frags</th><th>Wanted</th></tr>${rows.join('')}</table>`;
  }

  _buildMinimap() {
    const m = this.map, f = 4; // 2 m per pixel
    const W = Math.floor(m.w / f), H = Math.floor(m.h / f);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'), img = g.createImageData(W, H), d = img.data;
    const col = {
      [MAT.ROAD]: [70, 70, 80], [MAT.MARK]: [70, 70, 80], [MAT.CROSSING]: [70, 70, 80], [MAT.CURB]: [120, 120, 125], [MAT.SIDEWALK]: [120, 120, 125],
      [MAT.WATER]: [30, 70, 130], [MAT.BUILDING]: [190, 170, 150], [MAT.PARK]: [40, 90, 50], [MAT.GRASS]: [46, 70, 44], [MAT.FOREST]: [30, 60, 36],
      [MAT.PLAZA]: [140, 130, 115], [MAT.PAVING]: [120, 118, 112], [MAT.FOOTWAY]: [110, 100, 85], [MAT.CYCLEWAY]: [90, 70, 75], [MAT.RAIL]: [90, 80, 70],
      [MAT.PITCH]: [50, 110, 55], [MAT.DIRT]: [100, 80, 60], [MAT.SAND]: [180, 160, 120],
    };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = col[m.matCell(x * f + 1, y * f + 1)] || [255, 0, 255], i = (y * W + x) * 4;
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    this.mini = { cv, f, W, H };
  }

  _minimap(cars, players) {
    const mc = $('minimap'), g = mc.getContext('2d'), S = mc.width, me = this.me, mm = this.mini;
    const span = 260; // metres shown
    const k = S / span;
    g.fillStyle = '#0b0d14'; g.fillRect(0, 0, S, S);
    g.imageSmoothingEnabled = false;
    g.save(); g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 2, 0, 6.283); g.clip();
    g.drawImage(mm.cv, (me.x / 2 - span / 4), (me.y / 2 - span / 4), span / 2, span / 2, 0, 0, S, S);
    const night = this.renderer.night || 0;
    if (night > 0) { g.fillStyle = `rgba(10,14,40,${night * 0.35})`; g.fillRect(0, 0, S, S); }
    const P = (x, y) => [S / 2 + (x - me.x) * k, S / 2 + (y - me.y) * k];
    for (const c of cars) if (c.siren || c.t === CAR.police) { const [x, y] = P(c.x, c.y); g.fillStyle = (this.time * 4 | 0) % 2 ? '#ff3040' : '#3070ff'; g.fillRect(x - 2, y - 2, 4, 4); }
    for (const p of players) if (!p.isMe) { const [x, y] = P(p.x, p.y); g.fillStyle = p.color; g.beginPath(); g.arc(x, y, 4, 0, 6.283); g.fill(); g.strokeStyle = '#000'; g.stroke(); }
    g.restore();
    g.save(); g.translate(S / 2, S / 2); g.rotate(me.a);
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(7, 0); g.lineTo(-5, -5); g.lineTo(-2, 0); g.lineTo(-5, 5); g.closePath(); g.fill();
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 2; g.beginPath(); g.arc(S / 2, S / 2, S / 2 - 2, 0, 6.283); g.stroke();
    g.fillStyle = '#fff'; g.font = 'bold 11px monospace'; g.textAlign = 'center'; g.fillText('N', S / 2, 13);
    if (this.bigMap) {
      const bc = $('bigmap'), bg = bc.getContext('2d');
      const ww = innerWidth * 0.8, hh = innerHeight * 0.8, sc = Math.min(ww / mm.W, hh / mm.H);
      bc.width = mm.W * sc; bc.height = mm.H * sc; bg.imageSmoothingEnabled = false;
      bg.drawImage(mm.cv, 0, 0, bc.width, bc.height);
      const Q = (x, y) => [x / 2 * sc, y / 2 * sc];
      for (const p of players) { const [x, y] = Q(p.x, p.y); bg.fillStyle = p.color; bg.beginPath(); bg.arc(x, y, p.isMe ? 7 : 5, 0, 6.283); bg.fill(); bg.strokeStyle = '#000'; bg.lineWidth = 2; bg.stroke(); if (!p.isMe) { bg.fillStyle = '#fff'; bg.font = '12px monospace'; bg.fillText(p.name, x + 8, y + 4); } }
      bg.fillStyle = 'rgba(0,0,0,0.6)'; bg.fillRect(0, bc.height - 22, bc.width, 22); bg.fillStyle = '#ddd'; bg.font = '12px monospace';
      bg.fillText('Västerås centrum — map data © OpenStreetMap contributors, Overture Maps Foundation', 8, bc.height - 7);
    }
  }

  setAuto(on, msg) {
    this.auto = on;
    const b = $('autobtn'); b.textContent = on ? '■ STOP AUTOPLAY' : '▶ AUTOPLAY'; b.classList.toggle('on', on);
    $('autobadge').style.display = on ? 'block' : 'none';
    this.toast(msg || (on ? 'Autoplay on: sit back and watch' : 'Autoplay off'), 2);
  }

  toast(text, dur = 2) {
    const el = document.createElement('div'); el.className = 'toast'; el.textContent = text;
    $('toasts').appendChild(el); setTimeout(() => el.classList.add('out'), dur * 1000); setTimeout(() => el.remove(), dur * 1000 + 600);
  }
  bigText(t, col) { const el = $('big'); el.textContent = t; el.style.color = col; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show'); }

  loop() {
    let last = performance.now();
    const frame = now => {
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      try { this.update(dt); this.render(dt); } catch (e) { console.error(e); }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ------------------------------------------------------------------ boot
async function boot() {
  const status = $('status');
  status.textContent = 'Loading Västerås…';
  let map;
  try { map = await loadMapBrowser(new URL('../data/', import.meta.url).href, f => status.textContent = `Building Västerås… ${Math.round(f * 100)}%`); }
  catch (e) { status.textContent = 'Failed to load map data: ' + e.message; return; }
  status.textContent = '';
  $('menu').classList.add('ready');
  const nameIn = $('name');
  let saved = null; try { saved = localStorage.getItem('aros-name'); } catch {}
  nameIn.value = saved || 'Player' + Math.floor(Math.random() * 900 + 100);
  const isServer = location.protocol.startsWith('http') && location.pathname.includes('/client/'); // served by server/server.js
  if (!isServer) $('online').style.display = 'none';
  const start = async (online, auto = false) => {
    const name = nameIn.value.trim().slice(0, 16) || 'Player';
    try { localStorage.setItem('aros-name', name); } catch {}
    $('menu').style.display = 'none'; $('hud').style.display = 'block';
    const game = new Game(map, name);
    window.game = game;
    game.audio.init();
    await game.connect(online);
    if (auto) game.setAuto(true);
    game.loop();
  };
  $('online').onclick = () => start(true);
  $('autoplay').onclick = () => start(isServer, true);
  $('offline').onclick = () => start(false);
  nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') start(isServer); });
  const q = new URLSearchParams(location.search);
  if (q.has('autostart')) start(q.get('autostart') === 'online', q.has('auto'));
}
boot();
