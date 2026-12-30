// Game client: input, local player/car simulation, interpolation of server state, HUD.
import { loadMapBrowser } from '../shared/map.js';
import { CAR_TYPES, CAR, MAT, clamp, lerp, angDiff, carColor } from '../shared/constants.js';
import { stepCar, collideCars, carsTouch, moveWalker, circleVsCar, carCircles } from '../shared/physics.js';
import { Renderer } from './render.js';
import { Audio } from './audio.js';
import { NetLink, LocalLink, HostLink, GuestLink, PROTO, newCode } from './net.js';
import { Autopilot } from './autopilot.js';
import { WEAPONS, W, PICK_HEALTH, PICK_ARMOR, PICKUP_COLORS, PICKUP_NAMES, startAmmo, makeProjectile, stepProjectile } from '../shared/weapons.js';
import { drawGlyph } from './sprites.js';
import { TEAM_NAMES } from '../shared/sim.js';
import { PROP, PROP_INFO } from '../shared/props.js';
import { CAR_WEAPONS, SHOP_COLORS, SHOP_LABEL } from '../shared/shops.js';

const $ = id => document.getElementById(id);
const TEAM_HUE = ['#ff5a5a', '#41b8ff'];

class Game {
  constructor(map, name) {
    this.map = map; this.name = name;
    map._knocked = null; // points at this client's knocked props once created (fences that are down stop blocking)
    this.renderer = new Renderer($('screen'), map);
    this.audio = new Audio();
    this.keys = new Set(); this.pressed = new Set();
    this.mouse = { x: 0, y: 0, t: -99, down: false };
    this.me = { id: 0, x: map.spawn[0], y: map.spawn[1], a: 0, hp: 100, car: null, anim: 0, dead: false, deadT: 0, color: '#fff', wanted: 0, money: 0, kills: 0,
      ammo: startAmmo(), w: W.pistol, armor: 0 };
    this.pickups = []; this.projs = []; this.fireZones = []; this.pendingPick = new Map();
    this.fragLimit = 10; this.flameHitT = 0; this.flameSendT = 0; this.winT = 0;
    this.knocked = new Map(); map._knocked = this.knocked; this.mines = []; this.oils = []; this.shopNear = null; this.shopT = 0; this.shopDone = -1; this.bumped = new Map(); this.combo = { n: 0, t: -9 }; this.cwT = 0;
    this.snaps = []; this.offset = null;
    this.roster = new Map();
    this.cam = { x: this.me.x, y: this.me.y, z: 1 };
    this.time = 0; this.sendT = 0; this.fireT = 0; this.hudT = 0; this.streetT = 0;
    this.killed = new Set();
    this.tracks = new Map();
    this.view = { cars: [], peds: [], players: [] };
    this.glass = new Map(); // car id -> windows already shot out
    this.renderer.glassMap = this.glass;
    this.weather = 'clear'; this.wi = 0; this.snow = 0; this.clock = 22.5;
    this.lastStreet = null; this.pendingEnter = false; this.bigMap = false;
    this.pilot = new Autopilot(this); this.auto = false;
    $('autobtn').onclick = () => this.setAuto(!this.auto);
    this._input();
    this._buildMinimap();
    addEventListener('resize', () => this.renderer.resize());
    this.renderer.onThunder = () => this.audio.thunder();
  }

  // mode: 'server' (Node server), 'host', 'guest' or 'solo'. Returns an error text when it had to fall back to solo.
  async connect(mode, o = {}) {
    const onMsg = m => this.onMsg(m);
    let err = null;
    if (mode === 'server') {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      try {
        this.link = new NetLink(`${proto}//${location.host}/ws`, this.name, onMsg, () => this.toast('Disconnected from server', 5));
        await this.link.ready;
        return null;
      } catch { err = 'No server found'; }
    } else if (mode === 'host') {
      const l = new HostLink(this.map, this.name, onMsg, o.opts || {}, o.room, o.code);
      try { await l.start(); this.link = l; this._bgTicker(); return null; }
      catch (e) { err = 'Could not host: ' + e.message; }
    } else if (mode === 'guest') {
      const l = new GuestLink(o.room, o.code, this.name, onMsg, reason => this._hostLost(reason));
      try { await l.ready; this.link = l; return null; }
      catch (e) { err = 'Could not join: ' + e.message; }
    }
    this.link = new LocalLink(this.map, this.name, onMsg, o.opts || {});
    return err;
  }

  // the host's browser runs everyone's world: keep it ticking while its tab is in the background
  // (animation frames stop there; a worker's timer keeps going)
  _bgTicker() {
    try {
      const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 40)'], { type: 'text/javascript' })));
      let last = performance.now();
      w.onmessage = () => {
        const now = performance.now();
        if (!document.hidden) { last = now; return; }
        const dt = Math.min(0.25, (now - last) / 1000); last = now;
        try { this.link.update(dt); } catch (e) { console.error(e); }
      };
    } catch {}
  }

  // the game we joined has ended: carry on alone in a fresh world of our own
  _hostLost(reason) {
    this.bigText('HOST LEFT', '#ff4fd8');
    this.toast(reason + '. Carrying on offline', 6);
    setTimeout(() => {
      const me = this.me;
      if (me.car) this._leaveCar(false);
      me.ride = null;
      this.snaps = []; this.offset = null; this.roster = new Map(); this.view = { cars: [], peds: [], players: [] };
      this.link = new LocalLink(this.map, this.name, m => this.onMsg(m), this.opts || {});
    }, 2500);
  }

  // ------------------------------------------------------------------ messages
  onMsg(m) {
    const me = this.me;
    switch (m.type) {
      case 'welcome':
        me.id = m.id; me.x = m.x; me.y = m.y; me.color = m.color; this.cam.x = m.x; this.cam.y = m.y; this.fragLimit = m.fragLimit || 10;
        this.opts = { cops: m.cops !== false, teams: !!m.teams }; me.team = m.team ?? -1;
        $('wanted').style.display = this.opts.cops ? '' : 'none';
        if (this.opts.teams) setTimeout(() => this.toast(`You are on the ${TEAM_NAMES[me.team]} team · no friendly fire`, 4), 600);
        break;
      case 'roster':
        this.roster = new Map(m.players.map(([id, name, color, bot, team]) => [id, { name, color, bot: !!bot, team: team ?? -1 }]));
        { const r = this.roster.get(me.id); if (r) { me.team = r.team; me.color = r.color; } }
        this._scoreboard(); break;
      case 'got': this._got(m.k, m.n); break;
      case 'bought': {
        const c = me.car; if (!c) break;
        c.cw = m.cw; c.ca = m.ca; c.col = m.col; c.hp = m.hp; c.burnT = 0;
        const sh = this.map.shops[m.id]; this.shopDone = m.id;
        this.bigText(sh.sells === 'respray' ? 'RESPRAYED' : sh.sells === 'repair' ? 'REPAIRED' : 'FITTED!', SHOP_COLORS[sh.sells]);
        this.toast(`${sh.name}: ${SHOP_LABEL[sh.sells]} −$${sh.price}`, 3);
        this.audio.pickup(1); this.renderer.sparks(c.x, c.y, 20, SHOP_COLORS[sh.sells]);
        break;
      }
      case 'win': {
        this.winT = 8;
        const mine = m.team != null ? m.team === me.team : m.id === me.id;
        if (m.team != null) this.bigText(mine ? 'YOUR TEAM WINS!' : `${TEAM_NAMES[m.team]} WINS`, TEAM_HUE[m.team]);
        else this.bigText(mine ? 'YOU WIN!' : `${m.name.replace(' [BOT]', '')} WINS`, mine ? '#ffe14a' : '#ff4fd8');
        this.toast(`${m.name} reached ${this.fragLimit} frags. New round in 8 s`, 6);
        this.audio.explosion(0.4);
        break;
      }
      case 'snap': this._onSnap(m); break;
      case 'entered': {
        this.pendingEnter = false;
        const c = m.car; me.car = { ...c, siren: false, burnT: 0, sunk: false, water: 0, roll: 0, rollV: 0, up: false };
        if (c.cw && !CAR_TYPES[c.t].cannon) setTimeout(() => this.toast(`This car has ${CAR_WEAPONS[c.cw].name}! [F] fire`, 2.5), 300);
        me.x = c.x; me.y = c.y; me.lv = c.lv | 0; me.z = c.z || 0;
        const T = CAR_TYPES[c.t];
        if (c.ta == null) me.car.ta = c.a;
        this._carBanner(T);
        if (c.t === CAR.police) this.toast('Police car! [G] siren', 2);
        else if (T.key === 'tank') { this.bigText('TANK!', '#c8e05a'); this.toast('Stridsvagn 122! [F] fire the cannon · aim with the mouse or Z / X', 4); }
        else if (T.key === 'epa') this.toast('EPA-traktor: top speed 30 km/h…', 2.5);
        else if (T.key === 'tractor') this.toast('Tractor: slow, heavy, goes anywhere', 2.5);
        break;
      }
      case 'enterFail': this.pendingEnter = false; if (m.full) this.toast('That car is full', 1.5); break;
      case 'ride': {
        this.pendingEnter = false; me.ride = { id: m.id, t: m.t };
        const r = this.roster.get(m.by);
        this.toast(`Riding with ${r ? r.name : 'your teammate'} · [F] / click shoot out of the window · [E] get out`, 3.5);
        this.audio.door(1);
        break;
      }
      case 'unride': if (me.ride) this._unride(false); break;
      case 'ejected': this._leaveCar(false); this.toast('You got jacked!', 2.5); break;
      case 'dmg': this._damage(m.amount, m.by, m.car); break;
      case 'shove': if (!me.car) { me.kvx = m.vx; me.kvy = m.vy; this.audio.crash(0.6); this.renderer.shake = Math.max(this.renderer.shake, 0.4); } break;
      case 'busted': {
        if (me.car) this._leaveCar(false);
        me.ride = null;
        me.dead = true; me.deadT = 3.5; this.bigText('BUSTED', '#4a8bff'); break;
      }
      case 'spawn':
        if (me.car) this._leaveCar(false);
        Object.assign(me, { x: m.x, y: m.y, hp: 100, dead: false, car: null, lv: 0, z: 0 });
        if (m.round) { me.ammo = startAmmo(); me.w = W.pistol; me.armor = 0; this.toast('NEW ROUND: FIGHT!', 3); }
        this.cam.x = m.x; this.cam.y = m.y; break;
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
    this.pickups = (s.K || []).filter(k => !(this.pendingPick.get(k[0]) > this.time));
    if (s.fl) this.fragLimit = s.fl;
    this.teamScore = s.ts || null;
    for (const [id, x, y, a] of s.X || []) { const k = this.knocked.get(id); if (!k) this.knocked.set(id, { x, y, a, vx: 0, vy: 0, va: 0, seen: this.time }); else { if (!k.vx && !k.vy) { k.x = x; k.y = y; k.a = a; } k.seen = this.time; } }
    for (const [id, k] of this.knocked) if (this.time - (k.seen || this.time) > 3 && Math.hypot(k.x - this.me.x, k.y - this.me.y) < 120) this.knocked.delete(id); // respawned
    this.mines = s.Mi || []; this.oils = s.O || [];
  }

  _event(e) {
    const me = this.me, R = this.renderer, A = this.audio;
    const d = e.x !== undefined ? Math.hypot(e.x - me.x, e.y - me.y) : 0;
    const vol = clamp(1 - d / 120, 0, 1);
    switch (e.k) {
      case 'shot': if (e.by !== me.id) this._shotFx(e, vol); break;
      case 'proj': if (e.by !== me.id) {
        const q = makeProjectile(e.p, e.x, e.y, e.a, e.by);
        if (e.vx !== undefined) { q.vx = e.vx; q.vy = e.vy; q.vz = e.vz; }
        q.remote = true; this.projs.push(q); A.shot(vol * 0.5);
      } break;
      case 'wasted': if (!this.killed.has('p' + e.id)) { R.blood(e.x, e.y, 16); A.splat(vol); } break;
      case 'frag': this._feed(e.by, e.id); break;
      case 'pick': if (e.by !== me.id && d < 40) R.sparks(e.x, e.y, 6, PICKUP_COLORS[e.p] || '#fff'); break;
      case 'round': this.projs.length = 0; this.fireZones.length = 0; break;
      case 'knock': {
        const k = this.knocked.get(e.id);
        if (!k || !(k.local > this.time)) this.knocked.set(e.id, { x: e.x, y: e.y, a: this.map.props.list[e.id][3], vx: e.vx, vy: e.vy, va: e.va, seen: this.time });
        this._propFx(e.id, e.x, e.y, vol);
        break;
      }
      case 'oil': R.addDecal({ k: 'oil', x: e.x, y: e.y, s: Math.random() * 1e4 | 0 }); break;
      case 'shop': R.sparks(e.x, e.y, 16, '#fff'); break;
      case 'bump': if (d < 60) { A.thud(vol); if (!this.killed.has(e.id)) R.blood(e.x, e.y, 3); } break;
      case 'splat': case 'shot_ped': case 'burn':
        if (e.k !== 'splat' && d < 90) A.scream(vol, e.id, true);
        if (!this.killed.has(e.id)) { R.blood(e.x, e.y, e.k === 'splat' ? 16 : 8); A.splat(vol); } break;
      case 'explode': {
        const r = e.r || 7, dm = e.dm || 110;
        if (e.p === 'molotov') { for (let i = 0; i < 20; i++) R.fire(e.x + (Math.random() - 0.5) * 3, e.y + (Math.random() - 0.5) * 3); this.fireZones.push({ x: e.x, y: e.y, t: 5, by: e.by || 0 }); A.explosion(vol * 0.5); }
        else { R.explosion(e.x, e.y); A.explosion(vol); }
        R.shake = Math.max(R.shake, clamp(0.8 - d / 60, 0, 0.8));
        if (d < r && !me.dead) {
          const k = 1 - d / r;
          if (me.ride) this._damage(dm * 0.3 * k, e.by || 0);
          else if (me.car) { me.car.hp -= dm * 1.0 * k * (CAR_TYPES[me.car.t].armor || 1); me.car.vx += (me.car.x - e.x) / (d || 1) * 10 * k; me.car.vy += (me.car.y - e.y) / (d || 1) * 10 * k; if (k > 0.3) this._flip(me.car, k); }
          else this._damage(dm * (0.4 + 0.6 * k), e.by || 0);
        }
        break;
      }
      case 'tank': if (e.by !== me.id) { const r = this.roster.get(e.by); this.toast(`${r ? r.name : 'Someone'} has stolen the TANK!`, 4); } break;
      case 'horn': if (!(me.car && e.id === me.car.id)) A.horn(vol * 0.8); break;
      case 'crash': A.crash(vol * 0.6); R.sparks(e.x, e.y, 4); break;
      case 'crush': if (!(this.bumped.get('c' + e.id) > this.time)) { A.crash(vol); A.thud(vol); R.sparks(e.x, e.y, 10); R.debris(e.x, e.y, 10, ['#3a3a3a', '#777', '#9ab']); } break;
      case 'door': A.door(vol); break;
      case 'weather': this.toast({ clear: 'Clear skies', cloudy: 'Clouds rolling in', rain: 'Rain', storm: 'Thunderstorm!', snow: 'Snowfall', fog: 'Fog over Mälaren' }[e.w] || e.w, 2.5); break;
      case 'busted': if (e.id !== me.id) { const p = this.roster.get(e.id); if (p) this.toast(`${p.name} got busted`, 2); } break;
    }
  }

  // People within earshot of gunfire scream as they run (a couple at most, nearest first).
  _panicScreams(x, y) {
    if (Math.hypot(x - this.me.x, y - this.me.y) > 90) return;
    const near = this.view.peds.filter(p => p.st !== 2 && Math.hypot(p.x - x, p.y - y) < 28);
    if (!near.length || Math.random() < 0.35) return;
    const p = near[(Math.random() * near.length) | 0];
    this.audio.scream(clamp(1 - Math.hypot(p.x - this.me.x, p.y - this.me.y) / 90, 0, 1) * 0.8, p.id + ((this.time / 4) | 0) * 7);
  }

  // Bullets that end on a car's body smash the window facing the shot (once per window).
  _carGlass(x, y, shots, vol) {
    for (const [a, d] of shots) {
      const hx = x + Math.cos(a) * d, hy = y + Math.sin(a) * d;
      for (const c of this.view.cars) {
        if (c.wreck || c.sunk || c.id === this._ownCar) continue;
        const T = CAR_TYPES[c.t]; if (!T || T.armor || T.style === 'tank') continue;
        const dx = hx - c.x, dy = hy - c.y; if (Math.abs(dx) > 4 || Math.abs(dy) > 4) continue;
        const ca = Math.cos(c.a), sa = Math.sin(c.a), lx = dx * ca + dy * sa, ly = -dx * sa + dy * ca;
        if (Math.abs(lx) > T.len / 2 + 0.6 || Math.abs(ly) > T.wid / 2 + 0.6) continue;
        // the window facing the shooter (direction from the car back toward where the shot came from)
        const sx = x - c.x, sy = y - c.y, lc = sx * ca + sy * sa, ls = -sx * sa + sy * ca;
        const win = Math.abs(lc) * T.wid > Math.abs(ls) * T.len ? (lc > 0 ? 'f' : 'b') : (ls > 0 ? 'r' : 'l');
        let gl = this.glass.get(c.id); if (!gl) { this.glass.set(c.id, gl = new Set()); if (this.glass.size > 500) this.glass.delete(this.glass.keys().next().value); }
        if (!gl.has(win)) { gl.add(win); this.renderer.glass(hx, hy, a, c.vx || 0, c.vy || 0); this.audio.glass(vol * 0.8); }
        break;
      }
    }
  }

  _shotFx(e, vol) {
    const R = this.renderer, A = this.audio, w = WEAPONS[e.w === undefined ? W.pistol : e.w] || WEAPONS[1];
    const shots = e.s || [[e.a, e.d || 30]];
    if (w.kind === 'melee') return;
    this._panicScreams(e.x, e.y);
    if (e.gw) { R.glass(e.x, e.y, shots[0][0], 0, 0); A.glass(vol); }
    if (w.kind === 'electro') { R.bolt(e.x, e.y, e.tx ?? e.x + Math.cos(shots[0][0]) * shots[0][1], e.ty ?? e.y + Math.sin(shots[0][0]) * shots[0][1]); A.zap(vol); return; }
    if (w.kind === 'flame') { for (let i = 0; i < 3; i++) R.flame(e.x, e.y, shots[0][0], w.range); A.flame(vol); return; }
    R.muzzle(e.x, e.y, shots[0][0]);
    if (w.kind === 'bullet') this._carGlass(e.x, e.y, shots, vol);
    for (const [a, d] of shots) {
      R.tracer(e.x, e.y, a, d);
      const hx = e.x + Math.cos(a) * d, hy = e.y + Math.sin(a) * d;
      if (this.map.solid(hx + Math.cos(a) * 0.3, hy + Math.sin(a) * 0.3)) R.sparks(hx, hy, 2);
    }
    A.shot(vol * (w.key === 'shotgun' ? 1.4 : w.key === 'mg' ? 0.7 : 1));
  }

  _feed(by, id) {
    const nm = i => { const r = this.roster.get(i); return r ? `<span style="color:${r.color}">${esc(r.name.replace(' [BOT]', ''))}</span>` : '?'; };
    const el = document.createElement('div');
    el.innerHTML = !by ? `${nm(id)} died` : by === id ? `${nm(id)} took the easy way out (-1)` : `${nm(by)} <span style="color:#ff5a5a">✖</span> ${nm(id)}`;
    const f = $('feed'); f.prepend(el);
    while (f.children.length > 5) f.lastChild.remove();
    setTimeout(() => el.classList.add('out'), 5000); setTimeout(() => el.remove(), 5700);
    if (by === this.me.id && id !== by) { this.audio.pickup(1); }
  }

  _got(k, n) {
    const me = this.me;
    if (k === PICK_HEALTH) { me.hp = 100; this.toast('+ HEALTH', 1.2); }
    else if (k === PICK_ARMOR) { me.armor = 100; this.toast('+ ARMOUR', 1.2); }
    else {
      const had = me.ammo[k] > 0;
      me.ammo[k] = Math.min(999, me.ammo[k] + n);
      if (!had || k > me.w) me.w = k;
      this.toast(`+ ${WEAPONS[k].name}`, 1.2);
    }
    this.audio.pickup(1);
    this.renderer.sparks(me.x, me.y, 10, PICKUP_COLORS[k]);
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
    scr.addEventListener('mousedown', e => {
      this.audio.init();
      if (e.button !== 0) return;
      if (this.auto) { this.tapJump = true; return; } // autoplay: tapping jumps to a new place
      this.mouse.down = true; this.mouse.t = this.time;
    });
    scr.addEventListener('wheel', e => { this.wheel = (this.wheel || 0) + Math.sign(e.deltaY); e.preventDefault(); }, { passive: false });
    addEventListener('mouseup', () => { this.mouse.down = false; });
    scr.addEventListener('contextmenu', e => e.preventDefault());
  }
  key(...ks) { return ks.some(k => this.keys.has(k)); }
  hit(...ks) { return ks.some(k => this.pressed.has(k)); }

  // ------------------------------------------------------------------ interpolation
  _interp() {
    const now = performance.now() / 1000;
    if (!this.snaps.length) return;
    const rt = now + this.offset - (this.link.interp || 0.12);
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
        lit: cb[9] > 0 && !(flags & 4), av: 0, up: !!(flags & 64), cw: cb[12] || 0, roll: cb[13] || 0, ta: cb[14] || cb[5], lv: (flags & 128) ? 1 : 0,
      });
    }
    const peds = [];
    for (const [id, eb] of b.peds) {
      const ea = a.peds.get(id) || eb;
      const st = this.killed.has(id) ? 2 : eb[4];
      const x = lerp(ea[1], eb[1], f), y = lerp(ea[2], eb[2], f);
      const mv = Math.hypot(eb[1] - ea[1], eb[2] - ea[2]);
      peds.push({ id, x, y, a: ea[3] + angDiff(ea[3], eb[3]) * f, st, skin: eb[5], lv: eb[6] | 0, anim: mv > 0.01 && st !== 2 && st !== 4 ? (this.time * (st === 1 || st === 3 ? 22 : 12)) | 0 : 0 });
      if (st === 2 && mv > 0.12 && Math.random() < 0.35) this.renderer.addDecal({ k: 'blood', x, y, s: Math.random() * 1e4 | 0, r: 0.5 }); // body sliding: smear
    }
    const players = [];
    for (const [id, pb] of b.pl) {
      if (id === me.id) continue;
      const pa = a.pl.get(id) || pb, r = this.roster.get(id) || { name: '?', color: '#fff' };
      players.push({ id, x: lerp(pa[1], pb[1], f), y: lerp(pa[2], pb[2], f), a: pa[3] + angDiff(pa[3], pb[3]) * f, hp: pb[4], car: pb[5], anim: pb[7], dead: !!pb[8], name: r.name, color: r.color, bot: r.bot, w: pb[11] | 0, kills: pb[10], lv: pb[12] | 0, team: pb[13] ?? -1, jz: lerp(pa[14] || 0, pb[14] || 0, f) / 10, mate: this.isMate(id) });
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
      if (CONTROL.some(k => this.pressed.has(k))) this.setAuto(false, 'You have control');
      else { this.mouse.t = -99; this.pilot.update(dt); }
      if (this.tapJump) { this.tapJump = false; this.jump(); }
    } else this.tapJump = false;
    // weapon switching
    if (!this.auto && !me.dead) {
      for (let i = 1; i <= 9; i++) if (this.hit('Digit' + i)) this.selectWeapon(i - 1);
      if (this.hit('KeyX') || this.wheel > 0) this.cycleWeapon(1);
      if (this.hit('KeyZ') || this.wheel < 0) this.cycleWeapon(-1);
    }
    this.wheel = 0;
    if (me.ammo[me.w] <= 0) this.cycleWeapon(-1);
    // pickups (on foot or driving over them)
    if (!me.dead) for (const [id, k, x, y] of this.pickups) {
      const r = me.car ? 2.8 : 2.0;
      if (Math.abs(x - me.x) < r && Math.abs(y - me.y) < r && !(this.pendingPick.get(id) > this.time)) {
        if (k === PICK_HEALTH && me.hp >= 100) continue;
        if (k === PICK_ARMOR && me.armor >= 100) continue;
        this.pendingPick.set(id, this.time + 1.5); this.link.send({ type: 'pickup', id });
      }
    }
    this._projectiles(dt, cars, peds, players);
    for (const k of this.knocked.values()) if (k.vx || k.vy) {
      const nx = k.x + k.vx * dt, ny = k.y + k.vy * dt;
      if (map.solid(nx, ny)) { k.vx *= -0.4; k.vy *= -0.4; } else { k.x = nx; k.y = ny; }
      k.a += k.va * dt; const f = Math.max(0, 1 - 3 * dt); k.vx *= f; k.vy *= f; k.va *= f;
      if (Math.abs(k.vx) + Math.abs(k.vy) < 0.1) k.vx = k.vy = 0;
    }
    this.winT = Math.max(0, this.winT - dt);
    if (this.hit('KeyT')) this.link.send({ type: 'cmd', time: 1 });
    if (this.hit('KeyK')) this.toast(A.toggle() ? 'Sound off' : 'Sound on', 1.2);
    if (this.hit('KeyN')) { const on = !A.musicWanted; A.musicOn(on); try { localStorage.setItem('aros-music', on ? '1' : '0'); } catch {} this.toast(on ? 'Music on' : 'Music off', 1.2); }
    if (this.hit('KeyM')) { this.bigMap = !this.bigMap; $('bigmap').style.display = this.bigMap ? 'block' : 'none'; }
    if (this.hit('KeyH')) $('help').classList.toggle('show');
    $('scores').style.display = this.key('Tab') ? 'block' : 'none';

    if (me.dead) {
      me.deadT -= dt;
      if (me.deadT <= 0) { this.link.send({ type: 'respawn' }); me.deadT = 99; }
    } else if (me.car) this._drive(dt, cars, peds, players);
    else if (me.ride) this._ride(dt, cars, peds, players);
    else this._walk(dt, cars, peds, players);

    // tyre tracks behind every other car near the camera (not up on bridges: decals live on the ground)
    for (const c of cars) {
      if (c.lv || c.sunk || Math.abs(c.x - this.cam.x) > 75 || Math.abs(c.y - this.cam.y) > 55) continue;
      if (this.tracks.size > 400) this.tracks.clear();
      if (Math.hypot(c.vx, c.vy) > 1.5) this._tyreMarks(c, this._treadKind(c)); else this.tracks.delete(c.id);
    }

    // send state
    this.sendT -= dt;
    if (this.sendT <= 0) {
      this.sendT = 0.05;
      const c = me.car;
      this.link.send({ type: 'st', x: me.x, y: me.y, a: me.a, hp: me.hp, an: me.anim | 0, j: +(me.jz || 0).toFixed(2), dead: me.dead, w: me.w, lv: me.lv | 0, z: +(me.z || 0).toFixed(2),
        car: c ? { x: c.x, y: c.y, a: c.a, vx: c.vx, vy: c.vy, av: c.av, hp: c.hp, sir: c.siren, br: c.brake, sunk: c.sunk, rl: c.roll || 0, up: !!c.up, ca: c.ca || 0, ta: c.ta != null ? +c.ta.toFixed(2) : undefined, lv: c.lv | 0, z: +(c.z || 0).toFixed(2) } : null });
    }

    // camera
    const tgt = me.car || me;
    const vx = me.car ? me.car.vx : 0, vy = me.car ? me.car.vy : 0;
    const sp = Math.hypot(vx, vy);
    let cx = tgt.x + vx * 0.55, cy = tgt.y + vy * 0.55;
    const hold = this.camHold && this.time < this.camHold.until ? this.camHold : null;
    if (hold) { cx = lerp(cx, hold.x, 0.75); cy = lerp(cy, hold.y, 0.75); }
    const k = Math.min(1, dt * (hold ? 1.5 : 4));
    this.cam.x += (cx - this.cam.x) * k; this.cam.y += (cy - this.cam.y) * k;
    const zt = hold ? hold.z : me.car ? 1 - clamp((sp - 8) / 50, 0, 1) * 0.4 : 1.5;
    this.cam.z += (zt - this.cam.z) * Math.min(1, dt * 1.5);

    // audio
    A.engine(!!me.car && !me.car.sunk && me.car.hp > 0, sp, me.car ? Math.abs(this._th || 0) : 0);
    A.ambience(this.weather, this.wi);
    let sirenVol = 0; for (const c of cars) if (c.siren) sirenVol = Math.max(sirenVol, 1 - Math.hypot(c.x - me.x, c.y - me.y) / 90);
    if (me.car && me.car.siren) sirenVol = 1;
    A.siren(sirenVol, this.time);
    A.musicIntense(me.wanted >= 2);

    // street name
    this.streetT -= dt;
    if (this.streetT <= 0) {
      this.streetT = 0.5;
      const n = map.streetName(tgt.x, tgt.y);
      if (n && n !== this.lastStreet) { this.lastStreet = n; const el = $('street'); el.textContent = n; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show'); }
      const d = map.district(tgt.x, tgt.y), key = d.area + '|' + (d.square || '');
      if (key !== this.lastDistrict) {
        const el = $('district'); el.innerHTML = ''; el.append(d.square || d.area);
        if (d.square) { const sm = document.createElement('small'); sm.textContent = d.area; el.append(sm); }
        el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
        // entering a new part of town: a big title card (not on the first frame, and not every few metres)
        if (this.lastArea && d.area !== this.lastArea && this.time - (this.areaCardT || -99) > 8 && !this.camHold) {
          this.areaCardT = this.time;
          const pl = $('place'); pl.querySelector('.t').textContent = d.area; pl.querySelector('.s').textContent = 'Västerås';
          pl.classList.remove('show'); void pl.offsetWidth; pl.classList.add('show');
        }
        this.lastDistrict = key; this.lastArea = d.area;
      }
    }
    this.pressed.clear();
  }

  _walk(dt, cars, peds, players) {
    const me = this.me, map = this.map, R = this.renderer;
    let mx = (this.key('KeyD', 'ArrowRight') ? 1 : 0) - (this.key('KeyA', 'ArrowLeft') ? 1 : 0);
    let my = (this.key('KeyS', 'ArrowDown') ? 1 : 0) - (this.key('KeyW', 'ArrowUp') ? 1 : 0);
    const ap = this.auto ? this.pilot.walk(dt, cars, peds, players) : null;
    if (ap) { mx = ap.mx; my = ap.my; }
    // jump (Space): a running leap high enough to clear a car or a fence
    if (this.hit('Space') && !me.jz && !map.waterAt(me) && !me.dead) { me.jvz = 6.4; me.jz = 0.01; this.audio.door(0.35); }
    if (me.jz > 0) {
      me.jvz -= 20 * dt; me.jz += me.jvz * dt;
      if (me.jz <= 0) { me.jz = 0; me.jvz = 0; R.debris(me.x, me.y, 4, ['#8a8270', '#6e6858']); this.audio.door(0.25); }
    }
    if (me.kvx || me.kvy) { // thrown by a car
      moveWalker(me, me.kvx * dt, me.kvy * dt, map); const fk = Math.max(0, 1 - dt * 5); me.kvx *= fk; me.kvy *= fk;
      if (Math.hypot(me.kvx, me.kvy) < 0.3) me.kvx = me.kvy = 0;
      if (me.kvx) { mx = 0; my = 0; }
    }
    const l = Math.hypot(mx, my);
    const inWater = map.waterAt(me);
    const speed = inWater ? 1.6 : 12; // always running flat out (no sprint key)
    if (l) {
      mx /= l; my /= l;
      moveWalker(me, mx * speed * dt, my * speed * dt, map);
      me.anim += dt * speed * 2.6;
      if (inWater && Math.random() < dt * 4) R.splash(me.x, me.y);
      if (this.snow > 0.4 && !inWater && (me._fs = (me._fs || 0) + dt * speed) > 0.7) { me._fs = 0; R.addDecal({ k: 'foot', x: me.x + Math.sin(me.a) * 0.15 * ((me.anim | 0) % 2 ? 1 : -1), y: me.y - Math.cos(me.a) * 0.15 * ((me.anim | 0) % 2 ? 1 : -1), r: 0.2 }); }
    } else me.anim = 0;
    // aim
    if (this.time - this.mouse.t < 2.5) {
      const [wx, wy] = R.screenToWorld(this.mouse.x, this.mouse.y);
      me.a = Math.atan2(wy - me.y, wx - me.x);
    } else if (l && !(ap && ap.aim)) me.a = Math.atan2(my, mx);

    // cars push / hit me
    for (const c of cars) {
      if (Math.abs(c.x - me.x) > 8 || Math.abs(c.y - me.y) > 8 || c.sunk) continue;
      if (me.jz > 0.35) continue; // sailing over it
      const h = circleVsCar(me.x, me.y, 0.35, c, me.lv);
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
    if (ap && ap.weapon !== undefined && me.ammo[ap.weapon] > 0) me.w = ap.weapon;
    if ((this.key('KeyF', 'ControlLeft') || this.mouse.down || (ap && ap.shoot)) && this.fireT <= 0 && me.ammo[me.w] > 0) {
      const w = WEAPONS[me.w];
      this.fireT = w.rate;
      this._fire(w, cars, peds, players);
      if (w.kind !== 'melee') me.ammo[me.w]--;
    }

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

  selectWeapon(i) { if (i >= 0 && i < WEAPONS.length && this.me.ammo[i] > 0) this.me.w = i; }
  cycleWeapon(d) {
    const me = this.me, n = WEAPONS.length;
    for (let k = 1; k <= n; k++) { const i = (me.w + d * k + n * 2) % n; if (me.ammo[i] > 0) { me.w = i; return; } }
  }

  // Can a shot from my level reach something at level o.lv? Same level always; across levels only
  // where the deck is low (ramp ends), so bullets fired on a bridge don't vanish into the traffic
  // underneath and shots from under a bridge don't hit people up on it.
  _lvReach(o) {
    const me = this.me, a = me.lv | 0, b = o.lv | 0;
    if (a === b) return true;
    const z = b ? (o.z != null ? o.z : this.map.deckZ(o.x, o.y, 5)) : (me.z || 0);
    return z < 2.2;
  }
  // Raycast for shots: up on a deck only buildings stop a bullet (it flies over the railings).
  _shotRay(x, y, dx, dy, len) {
    return this.map.shotcast(x, y, dx, dy, len, this.me.lv | 0);
  }

  // Ray against peds / cars / players. Returns { dist, hit }.
  _ray(sx, sy, a, range, cars, peds, players) {
    const dx = Math.cos(a), dy = Math.sin(a);
    let dist = this._shotRay(sx, sy, dx, dy, range), hit = null;
    const test = (x, y, r) => { const fx = x - sx, fy = y - sy, t = fx * dx + fy * dy; if (t < 0 || t > dist) return -1; const px = fx - dx * t, py = fy - dy * t; return px * px + py * py < r * r ? t : -1; };
    for (const e of peds) { if (e.st === 2 || this.killed.has(e.id) || !this._lvReach(e)) continue; const t = test(e.x, e.y, 0.5); if (t >= 0) { dist = t; hit = { k: 'ped', id: e.id }; } }
    for (const c of cars) { if (c.sunk || c.id === this._ownCar || !this._lvReach(c)) continue; for (const [cx, cy, r] of carCircles(c)) { const t = test(cx, cy, r); if (t >= 0 && t < dist) { dist = t; hit = { k: 'car', id: c.id }; } } }
    for (const p of players) { if (p.dead || !this._lvReach(p)) continue; const t = test(p.x, p.y, p.car >= 0 ? 1.2 : 0.55); if (t >= 0 && t < dist) { dist = t; hit = p.car >= 0 ? { k: 'car', id: p.car } : { k: 'player', id: p.id }; } }
    return { dist, hit };
  }

  // Targets inside a cone with line of sight (electro-gun / flamethrower / fists).
  _cone(a, range, cone, cars, peds, players, withCars = false) {
    const me = this.me, out = [];
    const add = (x, y, h) => {
      const dx = x - me.x, dy = y - me.y, d = Math.hypot(dx, dy);
      if (d > range || d < 0.01) return;
      if (Math.abs(angDiff(a, Math.atan2(dy, dx))) > cone + 0.4 / Math.max(d, 1)) return;
      if (this._shotRay(me.x, me.y, dx / d, dy / d, d) < d - 0.6) return;
      out.push([d, h, x, y]);
    };
    for (const e of peds) if (e.st !== 2 && !this.killed.has(e.id) && this._lvReach(e)) add(e.x, e.y, { k: 'ped', id: e.id });
    for (const p of players) if (!p.dead && this._lvReach(p)) add(p.x, p.y, p.car >= 0 ? { k: 'car', id: p.car } : { k: 'player', id: p.id });
    if (withCars) for (const c of cars) if (!c.sunk && !c.wreck && c.id !== this._ownCar && this._lvReach(c)) add(c.x, c.y, { k: 'car', id: c.id });
    return out.sort((p, q) => p[0] - q[0]);
  }

  // Electro-gun targets: arcs leap over railings, ramps and kerbs (only buildings stop them) and
  // reach up or down about 4.5 m, so raised roundabouts and ramps don't swallow them. People and
  // players come first; cars (sorted as if 5 m further away) get zapped when nobody else is near.
  _arcTargets(a, range, cone, cars, peds, players) {
    const me = this.me, out = [], mz = me.lv ? me.z || 0 : 0;
    const zOf = o => o.lv ? (o.z != null ? o.z : this.map.deckZ(o.x, o.y, mz)) : 0;
    const add = (o, h, pen = 0) => {
      const dx = o.x - me.x, dy = o.y - me.y, d = Math.hypot(dx, dy);
      if (d > range || d < 0.01) return;
      if (Math.abs(angDiff(a, Math.atan2(dy, dx))) > cone + 0.6 / Math.max(d, 1)) return;
      if (Math.abs(zOf(o) - mz) > 4.5) return;
      if (this.map.shotcast(me.x, me.y, dx / d, dy / d, d, 1) < d - 1.2) return;
      out.push([d, h, o.x, o.y, d + pen]);
    };
    for (const e of peds) if (e.st !== 2 && !this.killed.has(e.id)) add(e, { k: 'ped', id: e.id });
    for (const p of players) if (!p.dead && p.id !== me.id) add(p, p.car >= 0 ? { k: 'car', id: p.car } : { k: 'player', id: p.id });
    for (const c of cars) if (!c.sunk && !c.wreck && c.id !== this._ownCar && c.id !== me.car?.id) add(c, { k: 'car', id: c.id }, 5);
    return out.sort((p, q) => p[4] - q[4]);
  }

  _fire(w, cars, peds, players) {
    const me = this.me, R = this.renderer, A = this.audio;
    const sx = me.x + Math.cos(me.a) * 0.5, sy = me.y + Math.sin(me.a) * 0.5;
    const send = (shots, hits, extra = {}) => { if (WEAPONS[me.w].kind !== 'melee') this._panicScreams(sx, sy); if (w.kind === 'bullet') this._carGlass(sx, sy, shots, 1); this.link.send({ type: 'shoot', x: sx, y: sy, w: me.w, shots, hits, ...(this._glassFlag ? { gw: 1 } : {}), ...extra }); };
    if (w.kind === 'melee') {
      const t = this._cone(me.a, w.range, 0.8, cars, peds, players)[0];
      if (t) { R.blood(t[2], t[3], 3); A.punch(1); send([[me.a, t[0]]], [t[1]]); }
      return;
    }
    if (w.kind === 'bullet') {
      const shots = [], hits = [];
      for (let i = 0; i < w.pellets; i++) {
        const a = me.a + (Math.random() - 0.5) * w.spread;
        const { dist, hit } = this._ray(sx, sy, a, w.range, cars, peds, players);
        shots.push([a, dist]); if (hit) hits.push(hit);
        R.tracer(sx, sy, a, dist);
        const hx = sx + Math.cos(a) * dist, hy = sy + Math.sin(a) * dist;
        if (!hit) R.sparks(hx, hy, 2); else if (hit.k === 'car') R.sparks(hx, hy, 3, '#fff'); else R.blood(hx, hy, 5);
      }
      R.muzzle(me.x, me.y, me.a); A.shot(w.key === 'shotgun' ? 1.4 : w.key === 'mg' ? 0.7 : 1);
      if (w.key === 'shotgun') R.shake = Math.max(R.shake, 0.15);
      send(shots, hits);
      return;
    }
    if (w.kind === 'electro') {
      const ts = this._arcTargets(me.a, w.range, w.cone, cars, peds, players);
      let tx, ty, hits = [];
      if (ts.length) { [, , tx, ty] = ts[0]; hits = [ts[0][1]]; if (ts[1] && ts[1][0] - ts[0][0] < 4) { hits.push(ts[1][1]); R.bolt(tx, ty, ts[1][2], ts[1][3]); } R.sparks(tx, ty, 4, '#9ff0ff'); }
      else { const a = me.a + (Math.random() - 0.5) * 0.5, d = this.map.shotcast(sx, sy, Math.cos(a), Math.sin(a), 7, 1); tx = sx + Math.cos(a) * d; ty = sy + Math.sin(a) * d; }
      R.bolt(sx, sy, tx, ty); A.zap(1);
      send([[me.a, Math.hypot(tx - sx, ty - sy)]], hits, { tx, ty });
      return;
    }
    if (w.kind === 'flame') {
      R.flame(sx, sy, me.a, w.range, ...(this._ownVel || [0, 0]));
      this.flameSendT -= w.rate;
      if (this.flameSendT <= 0) {
        this.flameSendT = 0.15;
        const ts = this._cone(me.a, w.range, w.cone, cars, peds, players, true);
        send([[me.a, w.range]], ts.slice(0, 4).map(t => t[1]));
        A.flame(1);
      }
      return;
    }
    if (w.kind === 'proj') {
      const q = makeProjectile(w.proj, me.x, me.y, me.a, me.id);
      if (this._ownCar != null) q.ownCar = this._ownCar;
      q.lv = me.lv | 0; q.z0 = me.z || 0;
      this.projs.push(q);
      this.link.send({ type: 'proj', p: w.proj, x: me.x, y: me.y, a: me.a });
      if (w.proj === 'rocket') { R.muzzle(me.x, me.y, me.a); A.rocket(1); } else A.throw(1);
    }
  }

  _projectiles(dt, cars, peds, players) {
    const me = this.me, R = this.renderer;
    for (let i = this.projs.length - 1; i >= 0; i--) {
      const q = this.projs[i];
      let det = stepProjectile(q, this.map, dt);
      if (!det && (q.k === 'rocket' || q.k === 'shell') && !q.remote) {
        for (const c of cars) if (!c.sunk && c.id !== q.ownCar && Math.abs(c.x - q.x) < 5 && Math.abs(c.y - q.y) < 5 && circleVsCar(q.x, q.y, 0.4, c, c.lv) && ((c.lv | 0) === (q.lv | 0) || q.z0 < 2.2)) { det = true; break; }
        if (!det) for (const p of players) if (!p.dead && ((p.lv | 0) === (q.lv | 0)) && Math.hypot(p.x - q.x, p.y - q.y) < 1.2) { det = true; break; }
        if (!det) for (const e of peds) if (e.st !== 2 && ((e.lv | 0) === (q.lv | 0)) && Math.hypot(e.x - q.x, e.y - q.y) < 1) { det = true; break; }
      }
      if (det || q.life < -5) {
        this.projs.splice(i, 1);
        if (!q.remote) this.link.send({ type: 'boom', x: q.x, y: q.y, p: q.k });
      }
    }
    for (let i = this.fireZones.length - 1; i >= 0; i--) {
      const f = this.fireZones[i]; f.t -= dt;
      if (f.t <= 0) { this.fireZones.splice(i, 1); continue; }
      if (Math.random() < 0.7) R.fire(f.x + (Math.random() - 0.5) * 3.5, f.y + (Math.random() - 0.5) * 3.5);
      if (Math.random() < 0.1) R.smoke(f.x, f.y, true);
      if (!me.dead && !me.car && !me.ride && Math.hypot(me.x - f.x, me.y - f.y) < 2.6) this._damage(30 * dt, f.by);
    }
  }

  // Autoplay sightseeing: jump to a random landmark (or a random street).
  jump() {
    const me = this.me, map = this.map, g = map.pedGraph;
    if (me.dead) return;
    let spot = null;
    const lms = map.landmarks.filter(l => !this.lastSpot || l.n !== this.lastSpot.n);
    if (lms.length && Math.random() < 0.8) spot = lms[Math.floor(Math.random() * lms.length)];
    else {
      const u = Math.floor(Math.random() * g.adj.length);
      spot = { n: map.streetName(g.x(u), g.y(u)) || 'Västerås', x: g.x(u), y: g.y(u), street: true };
    }
    this.lastSpot = spot;
    // land on walkable ground a short walk from the sight
    let best = null;
    for (let k = 0; k < 30 && !best; k++) {
      const a = Math.random() * 6.283, d = (spot.street ? 0 : 14) + k * 1.5;
      const u = g.nearest(spot.x + Math.cos(a) * d, spot.y + Math.sin(a) * d, 40);
      if (u >= 0 && !map.solid(g.x(u), g.y(u)) && !map.water(g.x(u), g.y(u)) && !map.underDeck(g.x(u), g.y(u))) best = [g.x(u), g.y(u)];
    }
    if (!best) return;
    if (me.car) this._leaveCar(true);
    me.x = best[0]; me.y = best[1]; me.lv = 0; me.z = 0;
    this.cam.x = spot.street ? me.x : lerp(me.x, spot.x, 0.6); this.cam.y = spot.street ? me.y : lerp(me.y, spot.y, 0.6); this.cam.z = 0.8;
    if (!spot.street) this.camHold = { x: spot.x, y: spot.y, z: 0.78, until: this.time + 7 };
    this.link.send({ type: 'tp', x: me.x, y: me.y });
    this.pilot.reset();
    const el = $('place'); el.querySelector('.t').textContent = spot.n; el.querySelector('.s').textContent = spot.street ? 'Västerås' : 'Västerås · sevärdhet';
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    this.lastStreet = null;
  }

  _drive(dt, cars, peds, players) {
    const me = this.me, map = this.map, R = this.renderer, c = me.car, T = CAR_TYPES[c.t];
    const ap = this.auto ? this.pilot.drive(dt, c, cars, players) : null;
    const inp = c.rollV ? { th: 0, st: 0, hb: 0 } : ap ? { th: ap.th, st: ap.st, hb: ap.hb } : {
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
        if (T.key === 'tank' && (o.lv | 0) === (c.lv | 0) && CAR_TYPES[o.t].key !== 'tank' && carsTouch(c, o)) { // the tank rolls right over other vehicles
          if (!o.wreck && !(this.bumped.get('c' + o.id) > this.time)) {
            this.bumped.set('c' + o.id, this.time + 1.5); o.wreck = true; // flatten locally at once; the world confirms
            R.sparks(o.x, o.y, 14); R.debris(o.x, o.y, 14, ['#3a3a3a', '#777', '#9ab', carColor(o.col)]); this.audio.crash(1); this.audio.thud(1);
            R.shake = Math.max(R.shake, 0.45); c.vx *= 0.95; c.vy *= 0.95;
            this.link.send({ type: 'hit', k: 'car', id: o.id, how: 'crush', dmg: 400, vx: +c.vx.toFixed(2), vy: +c.vy.toFixed(2) });
          } else { c.vx *= 1 - 0.25 * dt / n; c.vy *= 1 - 0.25 * dt / n; R.shake = Math.max(R.shake, 0.12); } // bumping over the wreck
          continue;
        }
        const imp = collideCars(c, o, false);
        if (imp > 0) {
          impact = Math.max(impact, imp * (o.wreck || o.drv === 0 ? 1 : 0.8)); if (imp > 16 && Math.random() < 0.3 / n) this._flip(c, imp / 30);
        }
      }
    }
    const sp = Math.hypot(c.vx, c.vy);
    if (impact > 4) {
      c.hp -= (impact - 4) * 3.2 / (T.mass * 0.7 + 0.3) * (T.armor || 1);
      R.sparks(c.x + Math.cos(c.a) * T.len / 2, c.y + Math.sin(c.a) * T.len / 2, Math.min(14, impact | 0));
      this.audio.crash(clamp(impact / 15, 0.2, 1)); R.shake = Math.max(R.shake, clamp(impact / 25, 0, 0.6));
    }
    // ---- rolling over
    if (c.rollV) {
      c.roll += c.rollV * dt; c.vx *= 1 - 1.2 * dt; c.vy *= 1 - 1.2 * dt;
      if (c.roll >= c.rollTo) {
        c.rollV = 0; c.hp -= 30; R.shake = Math.max(R.shake, 0.5); this.audio.crash(1); R.sparks(c.x, c.y, 12);
        if (c.rollTo === Math.PI) { c.roll = Math.PI; c.up = true; } else c.roll = 0;
      }
    }
    if (c.up) { this.toast('Flipped onto the roof! Get clear before it blows!', 2.5); this._leaveCar(true); return; }
    // curb trip: sliding sideways fast into a kerb rolls the car
    const vr = -Math.sin(c.a) * c.vx + Math.cos(c.a) * c.vy;
    if (Math.abs(vr) > 10 && !c.rollV) {
      const sd = Math.sign(vr), px = c.x - Math.sin(c.a) * sd * (T.wid / 2 + 0.4), py = c.y + Math.cos(c.a) * sd * (T.wid / 2 + 0.4);
      if (map.mat(px, py) === MAT.CURB && Math.random() < dt * 4) this._flip(c, Math.abs(vr) / 18);
    }
    // ---- street furniture
    const sp0 = Math.hypot(c.vx, c.vy);
    for (const i of map.props.near(c.x, c.y)) {
      if (this.knocked.has(i)) continue;
      const pr = map.props.list[i], info = PROP_INFO[pr[0]];
      if (Math.abs(pr[1] - c.x) > 5 || Math.abs(pr[2] - c.y) > 5) continue;
      const h = circleVsCar(pr[1], pr[2], info.r, c); if (!h) continue;
      const sturdy = pr[0] === PROP.LAMP || pr[0] === PROP.BOLLARD;
      if (sturdy && sp0 < 3.5 && !T.armor) { c.x -= h[0] * h[2]; c.y -= h[1] * h[2]; c.vx *= 0.5; c.vy *= 0.5; continue; }
      const vx = c.vx * 1.3 + (Math.random() - 0.5) * 4, vy = c.vy * 1.3 + (Math.random() - 0.5) * 4;
      this.knocked.set(i, { x: pr[1], y: pr[2], a: pr[3], vx, vy, va: (Math.random() - 0.5) * 12, local: this.time + 1, seen: this.time });
      this.link.send({ type: 'knock', id: i, vx, vy });
      if (!T.armor) { c.vx *= 1 - info.mass; c.vy *= 1 - info.mass; c.hp -= info.dmg * sp0 / 15; }
      if (info.dmg > 3) R.shake = Math.max(R.shake, 0.18);
      this._propFx(i, pr[1], pr[2], 1);
      if (T.armor) this.audio.crash(0.5);
    }
    // oil slicks
    for (const o of this.oils) if (Math.abs(o[0] - c.x) < 2.6 && Math.abs(o[1] - c.y) < 2.6 && sp0 > 4) c.av += (Math.random() - 0.5) * 30 * dt;
    // ---- tank turret: follows the mouse (desktop), Z / X turn it, otherwise it settles forward
    if (T.cannon) {
      if (c.ta == null) c.ta = c.a;
      let want = null;
      if (!this.auto && this.time - (this.mouse.t || -9) < 4) { const [wx, wy] = R.screenToWorld(this.mouse.x, this.mouse.y); want = Math.atan2(wy - c.y, wx - c.x); }
      const turn = (this.key('KeyX') ? 1 : 0) - (this.key('KeyZ') ? 1 : 0);
      if (turn) { c.ta += turn * 1.6 * dt; c._manual = this.time; }
      else if (want != null) c.ta += clamp(angDiff(c.ta, want), -2.2 * dt, 2.2 * dt);
      else if (!(this.time - (c._manual || -9) < 3)) c.ta += clamp(angDiff(c.ta, c.a), -1.2 * dt, 1.2 * dt);
    }
    // ---- car weapons
    this.cwT -= dt;
    if (c.cw && c.ca > 0 && this.cwT <= 0 && !c.rollV && (this.key('KeyF', 'ControlLeft') || this.mouse.down || (ap && ap.shoot))) this._carWeapon(c, cars, peds, players);
    // ---- drive-by: your own gun out of the side windows (cars without a weapon of their own)
    this.fireT -= dt;
    if (!(c.cw && c.ca > 0) && !T.cannon && !c.rollV && (this.key('KeyF', 'ControlLeft') || this.mouse.down || (ap && ap.shoot))) this._driveBy(c, T, cars, peds, players);
    // ---- drive-in shops
    let shNear = null;
    for (const sh of map.shops) {
      const d = Math.hypot(sh.x - c.x, sh.y - c.y);
      if (d < 45) shNear = sh;
      if (this.shopDone === sh.id && d > sh.r + 3) this.shopDone = -1;
      if (d < sh.r && sp0 < 3 && this.time > this.shopT && this.shopDone !== sh.id) {
        this.shopT = this.time + 1.5;
        if (this.me.money >= sh.price) this.link.send({ type: 'shop', id: sh.id });
        else { this.shopDone = sh.id; this.toast(`${sh.name}: you need $${sh.price}`, 3); }
      }
    }
    if (shNear && shNear !== this.shopNear) this.toast(`${shNear.name}: ${SHOP_LABEL[shNear.sells]} $${shNear.price}. Stop on the glowing pad`, 4);
    this.shopNear = shNear;
    // tyre marks
    if (c.bloodT > 0) { c.bloodT -= dt; if (sp > 1) this._tyreMarks(c, 'btrack'); }
    else if (skid && sp > 3) this._tyreMarks(c, 'skid');
    else if (sp > 1 && !c.lv && !c.water) this._tyreMarks(c, this._treadKind(c));
    else this.tracks.delete(c.id);
    this.audio.skid(skid && sp > 4);
    // tyre smoke from the rear wheels while drifting
    if ((c.drift || 0) > 0.35 && sp > 6 && !c.water && Math.random() < 0.5 * c.drift) {
      const T2 = CAR_TYPES[c.t], ca = Math.cos(c.a), sa = Math.sin(c.a), side = Math.random() < 0.5 ? -1 : 1;
      const bx = c.x - ca * T2.len * 0.38 - sa * side * T2.wid * 0.45, by = c.y - sa * T2.len * 0.38 + ca * side * T2.wid * 0.45;
      R.spawn({ k: 'smoke', x: bx, y: by, z: 0.3, vx: c.vx * 0.15 + (Math.random() - 0.5), vy: c.vy * 0.15 + (Math.random() - 0.5), vz: 0.6, life: 1.1, max: 1.1, s: 0.45, dark: false });
    }
    // water
    if (c.water > 0 && !c._splashed) { c._splashed = true; R.splash(c.x, c.y); this.audio.splash(1); }
    if (!c.water) c._splashed = false;
    if (c.sunk) { this.toast('Your car sank in the water!', 2.5); this._leaveCar(true); return; }
    // run over peds / players
    if (sp > 2.2) {
      for (const e of peds) {
        if (e.st === 2 || this.killed.has(e.id) || Math.abs(e.x - c.x) > 7 || Math.abs(e.y - c.y) > 7) continue;
        if (!circleVsCar(e.x, e.y, 0.35, c, e.lv) || this.bumped.get(e.id) > this.time) continue;
        this.bumped.set(e.id, this.time + 1.2);
        const vx = +c.vx.toFixed(2), vy = +c.vy.toFixed(2);
        if (sp > 6 || e.st === 4) { // splat: the body is thrown down the street
          this.killed.add(e.id); R.blood(e.x, e.y, 22); R.gore(e.x, e.y, c.vx, c.vy); this.audio.splat(1); this.audio.thud(1); this.audio.scream(1, e.id, true);
          this.link.send({ type: 'hit', k: 'ped', id: e.id, how: 'car', dmg: 200, vx, vy });
          c.bloodT = 3.5; this.renderer.shake = Math.max(this.renderer.shake, 0.25);
          this._splatCombo(e.x, e.y);
        } else { // bumped over: they get back up and run
          R.blood(e.x, e.y, 3); this.audio.thud(0.8); this.audio.scream(0.9, e.id, true);
          this.link.send({ type: 'hit', k: 'ped', id: e.id, how: 'car', dmg: 25, vx, vy });
        }
      }
      for (const p of players) {
        if (p.dead || p.car >= 0) continue;
        if (!p.mate && circleVsCar(p.x, p.y, 0.35, c, p.lv) && !(p._hitT > this.time)) { p._hitT = this.time + 1; R.blood(p.x, p.y, 8); this.audio.thud(1); this.link.send({ type: 'hit', k: 'player', id: p.id, how: 'car', dmg: sp * 5, vx: +c.vx.toFixed(2), vy: +c.vy.toFixed(2) }); }
      }
    }
    // fire / explosion
    if (c.hp <= 0 && !c.burnT) { c.burnT = 7; this.toast('Car on fire - get out! [E]', 3); }
    if (c.burnT) {
      c.burnT -= dt;
      if (Math.random() < 0.8) { R.fire(c.x, c.y); R.smoke(c.x, c.y, true); }
      if (c.burnT <= 0) {
        this.link.send({ type: 'explode', id: c.id });
        this._leaveCar(false, true);
        this._damage(200, 0);
        return;
      }
    } else if (c.hp < T.hp * 0.3 && Math.random() < 0.3) R.smoke(c.x + Math.cos(c.a) * T.len / 2.5, c.y + Math.sin(c.a) * T.len / 2.5);
    if (this.hit('KeyG') && c.t === CAR.police) { c.siren = !c.siren; }
    if (this.hit('KeyQ') || (ap && ap.horn)) { this.audio.horn(1); this.link.send({ type: 'horn' }); }
    me.x = c.x; me.y = c.y; me.a = c.a; me.lv = c.lv | 0; me.z = c.z || 0;
    if (this.hit('KeyE', 'Enter') || (ap && ap.exit)) this._leaveCar(true);
  }

  // Cars no longer flip or roll over (by request); crashes and blasts still shove and damage them.
  _flip(c, strength = 0.5) {
    return;
    if (c.rollV || c.up || c.sunk || CAR_TYPES[c.t].noFlip) return;
    c.rollV = 10 + strength * 6; c.rollTo = (strength > 0.75 || Math.random() < 0.45) ? Math.PI : Math.PI * 2; c.roll = 0;
    this.toast('ROLLOVER!', 1.2);
  }

  _propFx(id, x, y, vol) {
    const R = this.renderer, kind = this.map.props.list[id][0];
    if (kind === PROP.LAMP) { R.sparks(x, y, 14, '#fff6c0'); R.sparks(x, y, 6, '#9fd8ff'); this.audio.crash(vol * 0.8); }
    else if (kind === PROP.BIN) { R.debris(x, y, 10, ['#3a5a3a', '#d8d0b0', '#8a6a4a', '#c0c8d0']); R.addDecal({ k: 'litter', x, y, s: Math.random() * 1e4 | 0 }); this.audio.door(vol); }
    else if (kind === PROP.BENCH) { R.debris(x, y, 12, ['#7a5230', '#5a3a20']); this.audio.crash(vol * 0.5); }
    else if (kind === PROP.FENCE) { R.debris(x, y, 14, ['#b48a52', '#a07a48', '#6e4e2c', '#8e6a40']); this.audio.crash(vol * 0.45); this.audio.door(vol * 0.8); }
    else if (kind === PROP.CONTAINER) { R.debris(x, y, 16, ['#d8d0b0', '#3a5a8a', '#c0c8d0', '#8a6a4a', '#e8e0c0']); R.addDecal({ k: 'litter', x, y, s: Math.random() * 1e4 | 0 }); R.addDecal({ k: 'litter', x: x + 1, y: y + 0.6, s: Math.random() * 1e4 | 0 }); this.audio.crash(vol); }
    else if (kind === PROP.CONE) { R.debris(x, y, 3, ['#e85a14', '#f2f2f2']); this.audio.door(vol * 0.5); }
    else if (kind === PROP.BARRIER) { R.debris(x, y, 8, ['#f0f0f0', '#d02020', '#333']); this.audio.crash(vol * 0.4); }
    else if (kind === PROP.POSTBOX) { R.debris(x, y, 14, ['#f4f0e4', '#ffffff', '#e8e0c8', '#f0c418']); this.audio.crash(vol * 0.5); } // letters everywhere
    else { R.sparks(x, y, 6); this.audio.crash(vol * 0.6); }
  }

  // Lean out of the window and fire the weapon in your hands. Aim with the mouse; with the keyboard
  // (or on autoplay) it locks onto the nearest target off either side, else fires out of the driver's
  // window. You can't shoot through the bonnet or the boot, so the aim is kept to the side windows.
  _driveBy(c, T, cars, peds, players) {
    const me = this.me, w = WEAPONS[me.w];
    if (this.fireT > 0 || me.ammo[me.w] <= 0 || w.kind === 'melee') return;
    let a = null;
    if (!this.auto && this.time - this.mouse.t < 2.5) { const [wx, wy] = this.renderer.screenToWorld(this.mouse.x, this.mouse.y); a = Math.atan2(wy - c.y, wx - c.x); }
    else {
      let bd = w.range ? Math.min(w.range, 24) : 24;
      const consider = (o) => {
        const d = Math.hypot(o.x - c.x, o.y - c.y), aa = Math.atan2(o.y - c.y, o.x - c.x);
        if (d < bd && d > 1.5 && this._lvReach(o) && this._shotRay(c.x, c.y, (o.x - c.x) / d, (o.y - c.y) / d, d) >= d - 0.6) { bd = d; a = aa; }
      };
      for (const p of players) if (!p.dead && !p.mate) consider(p);
      if (a === null) for (const o of cars) if (o.siren && !o.wreck && o.id !== c.id) consider(o);
      if (a === null) for (const e of peds) if (e.st !== 2 && !this.killed.has(e.id)) consider(e);
      if (a === null) a = c.a - Math.PI / 2;                        // out of the driver's (left) window
    }
    // out through whichever window faces the target: windscreen, rear window or a side window
    const rel = angDiff(c.a, a), lc = Math.cos(rel), ls = Math.sin(rel);
    const tEdge = Math.min((T.len / 2) / Math.max(Math.abs(lc), 1e-3), (T.wid / 2) / Math.max(Math.abs(ls), 1e-3)) + 0.3;
    const ox = c.x + Math.cos(a) * tEdge, oy = c.y + Math.sin(a) * tEdge;
    const win = Math.abs(lc) * T.wid > Math.abs(ls) * T.len ? (lc > 0 ? 'f' : 'b') : (ls > 0 ? 'r' : 'l');
    let gl = this.glass.get(c.id); if (!gl) this.glass.set(c.id, gl = new Set());
    const smash = !gl.has(win);
    if (smash) { gl.add(win); this.renderer.glass(ox - Math.cos(a) * 0.4, oy - Math.sin(a) * 0.4, a, c.vx || 0, c.vy || 0); this.audio.glass(1); }
    const sv = [me.x, me.y, me.a];
    me.x = ox - Math.cos(a) * 0.5; me.y = oy - Math.sin(a) * 0.5; me.a = a; this._ownCar = c.id; this._ownVel = [c.vx || 0, c.vy || 0]; this._glassFlag = smash;
    this._fire(w, cars, peds, players);
    [me.x, me.y, me.a] = sv; this._ownCar = null; this._ownVel = null; this._glassFlag = false;
    this.fireT = w.kind === 'flame' ? w.rate : w.rate * 1.15;
    me.ammo[me.w]--;
  }

  _carWeapon(c, cars, peds, players) {
    const me = this.me, R = this.renderer, cw = CAR_WEAPONS[c.cw], T = CAR_TYPES[c.t];
    const ca = Math.cos(c.a), sa = Math.sin(c.a);
    this.cwT = cw.rate; c.ca--;
    if (cw.key === 'cmg') {
      const shots = [], hits = [];
      for (const sd of [-1, 1]) {
        const sx = c.x + ca * (T.len / 2 + 0.3) - sa * sd * (T.wid / 2 - 0.3), sy = c.y + sa * (T.len / 2 + 0.3) + ca * sd * (T.wid / 2 - 0.3);
        const a = c.a + (Math.random() - 0.5) * 0.05;
        const { dist, hit } = this._ray(sx, sy, a, cw.range, cars, peds, players);
        shots.push([a, dist]); if (hit) hits.push(hit);
        R.tracer(sx, sy, a, dist); R.muzzle(sx - ca * 0.7, sy - sa * 0.7, a);
        const hx = sx + Math.cos(a) * dist, hy = sy + Math.sin(a) * dist;
        if (!hit) R.sparks(hx, hy, 2); else if (hit.k === 'car') R.sparks(hx, hy, 3, '#fff'); else R.blood(hx, hy, 5);
      }
      this.audio.shot(0.7); this._panicScreams(c.x, c.y);
      this.link.send({ type: 'shoot', x: c.x + ca * T.len / 2, y: c.y + sa * T.len / 2, w: W.mg, shots, hits });
    } else if (cw.key === 'cannon') {
      const ta = c.ta != null ? c.ta : c.a, L = 5.2;
      const fx = c.x + Math.cos(ta) * L, fy = c.y + Math.sin(ta) * L;
      const q = makeProjectile('shell', fx, fy, ta, me.id);
      this.projs.push(q); R.muzzle(fx, fy, ta); R.muzzle(fx + Math.cos(ta), fy + Math.sin(ta), ta);
      for (let i = 0; i < 6; i++) R.smoke(fx + (Math.random() - 0.5) * 2, fy + (Math.random() - 0.5) * 2);
      c.vx -= Math.cos(ta) * 1.5; c.vy -= Math.sin(ta) * 1.5; R.shake = Math.max(R.shake, 0.55);
      this.audio.explosion(0.7); this.audio.rocket(1);
      this.link.send({ type: 'proj', p: 'shell', x: fx, y: fy, a: ta });
    } else if (cw.key === 'crocket') {
      const fx = c.x + ca * (T.len / 2 - 0.3), fy = c.y + sa * (T.len / 2 - 0.3);
      const q = makeProjectile('rocket', fx, fy, c.a, me.id); q.vx += c.vx; q.vy += c.vy;
      this.projs.push(q); R.muzzle(fx, fy, c.a); this.audio.rocket(1);
      this.link.send({ type: 'proj', p: 'rocket', x: fx, y: fy, a: c.a });
    } else {
      const bx = c.x - ca * (T.len / 2 + 0.8), by = c.y - sa * (T.len / 2 + 0.8);
      if (cw.key === 'oil') { this.link.send({ type: 'oil', x: bx, y: by }); this.audio.splash(0.4); }
      else { this.link.send({ type: 'mine', x: bx, y: by }); this.audio.door(1); }
    }
  }

  // rolling tracks: faint rubber on hard surfaces, ruts on grass, dirt and sand
  _treadKind(c) {
    if (this.snow > 0.3) return 'track';
    const m = this.map.mat(c.x, c.y);
    return (m === MAT.GRASS || m === MAT.PARK || m === MAT.FOREST || m === MAT.DIRT || m === MAT.SAND || m === MAT.PITCH) ? 'rut' : 'tread';
  }

  _tyreMarks(c, kind) {
    const T = CAR_TYPES[c.t], ca = Math.cos(c.a), sa = Math.sin(c.a);
    const hl = -T.len / 2 + 0.8, hw = T.wid / 2 - 0.35;
    const w = [[c.x + ca * hl - sa * hw, c.y + sa * hl + ca * hw], [c.x + ca * hl + sa * hw, c.y + sa * hl - ca * hw]];
    const prev = this.tracks.get(c.id);
    if (prev && prev.k === kind) {
      const d = Math.hypot(w[0][0] - prev.w[0][0], w[0][1] - prev.w[0][1]);
      if (d < (kind === 'track' || kind === 'rut' ? 0.9 : kind === 'tread' ? 1.4 : 0.35)) return;
      if (d < 4) for (let i = 0; i < 2; i++) this.renderer.addDecal({ k: kind, x0: prev.w[i][0], y0: prev.w[i][1], x: w[i][0], y: w[i][1], r: 1 });
    }
    this.tracks.set(c.id, { k: kind, w });
  }

  _carBanner(T) {
    const el = $('carbanner'); if (!el) return;
    el.innerHTML = `<span>${T.name.toUpperCase()}</span>${T.rare ? '<small>RARE!</small>' : T.key === 'tank' ? '<small>HIDDEN VEHICLE FOUND!</small>' : ''}`;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }

  // GTA-style splat combos and cash popups
  _splatCombo(x, y) {
    const cb = this.combo;
    cb.n = this.time - cb.t < 3 ? cb.n + 1 : 1; cb.t = this.time;
    this.renderer.popup(x, y, '+$10', '#7dff6a');
    const names = [null, null, 'DOUBLE SPLAT!', 'TRIPLE SPLAT!', 'MULTI SPLAT!', 'CARNAGE!!', 'MASSACRE!!!'];
    if (cb.n >= 2) {
      const bonus = (cb.n - 1) * 50; this.bigText(names[Math.min(cb.n, names.length - 1)], '#ff4040');
      this.renderer.popup(x, y - 2, `BONUS +$${bonus}`, '#ffd23a'); this.link.send({ type: 'bonus', n: cb.n });
    }
  }

  // Riding along in a teammate's car: you sit where the car is and shoot out of the side windows.
  _ride(dt, cars, peds, players) {
    const me = this.me, c = cars.find(o => o.id === me.ride.id);
    if (!c || c.wreck || c.sunk) { this._unride(true); return; }
    this._rideCar = c;
    me.x = c.x; me.y = c.y; me.lv = c.lv | 0; me.z = c.z || 0; me.a = c.a; me.anim = 0;
    const ap = this.auto ? this.pilot.walk(dt, cars, peds, players) : null;
    this.fireT -= dt;
    if (ap && ap.weapon !== undefined && me.ammo[ap.weapon] > 0) me.w = ap.weapon;
    if (this.key('KeyF', 'ControlLeft') || this.mouse.down || (ap && ap.shoot)) this._driveBy(c, CAR_TYPES[c.t], cars, peds, players);
    if (this.hit('KeyE', 'Enter')) this._unride(true);
  }

  _unride(send) {
    const me = this.me, r = me.ride; if (!r) return;
    const c = this.view.cars.find(o => o.id === r.id);
    if (c) {
      const T = CAR_TYPES[c.t];
      this.map.enter(c);
      for (const side of [-1, 1]) { // passengers get out on the right
        const x = c.x - Math.sin(c.a) * side * (T.wid / 2 + 0.7), y = c.y + Math.cos(c.a) * side * (T.wid / 2 + 0.7);
        if (!this.map.solid(x, y)) { me.x = x; me.y = y; break; }
      }
      this.map.updLevel(me); this.map.leave();
      if (Math.hypot(c.vx, c.vy) > 8) this._damage(Math.hypot(c.vx, c.vy) * 1.5, 0); // bailing out at speed hurts
    }
    me.ride = null; this._rideCar = null; this.audio.door(1);
    if (send) this.link.send({ type: 'exit' });
  }

  _leaveCar(send, blownUp = false) {
    const me = this.me, c = me.car; if (!c) return;
    const T = CAR_TYPES[c.t];
    me.x = c.x; me.y = c.y; me.lv = c.lv | 0; me.z = c.z || 0;
    this.map.enter(c);
    for (const side of [1, -1]) {
      const x = c.x + Math.sin(c.a) * side * (T.wid / 2 + 0.7), y = c.y - Math.cos(c.a) * side * (T.wid / 2 + 0.7);
      if (!this.map.solid(x, y)) { me.x = x; me.y = y; break; }
    }
    this.map.updLevel(me); this.map.leave();
    if (send) this.link.send({ type: 'exit', car: { x: c.x, y: c.y, a: c.a, vx: c.vx, vy: c.vy, av: c.av, hp: c.hp, up: !!c.up, ca: c.ca || 0, lv: c.lv | 0, z: c.z || 0 } });
    this.audio.skid(false);
    this.tracks.delete(c.id);
    me.car = null;
  }

  // same team as me (team games only)
  isMate(id) {
    if (!this.opts || !this.opts.teams || id === this.me.id) return false;
    const r = this.roster.get(id); return !!r && r.team >= 0 && r.team === this.me.team;
  }

  _damage(amount, by, toCar) {
    const me = this.me; if (me.dead || !(amount > 0)) return;
    if (by && this.isMate(by)) return; // no friendly fire
    if (toCar && me.car) { me.car.hp -= amount * (CAR_TYPES[me.car.t].armor || 1); return; }
    const ab = Math.min(me.armor, amount * 0.6); me.armor -= ab; amount -= ab;
    me.hp -= amount;
    $('hurt').style.opacity = 0.7; setTimeout(() => $('hurt').style.opacity = 0, 120);
    if (me.hp <= 0) {
      me.hp = 0; me.dead = true; me.deadT = 3.5;
      const carId = me.car ? me.car.id : null;
      if (me.car) this._leaveCar(true);
      this.renderer.blood(me.x, me.y, 20);
      this.link.send({ type: 'died', by, carId });
      this.bigText('WASTED', '#ff3b3b');
      me.ammo = startAmmo(); me.w = W.pistol; me.armor = 0; // lose your arsenal, GTA 2 style
    }
  }

  // ------------------------------------------------------------------ render & HUD
  render(dt) {
    const me = this.me, v = this.view;
    const cars = v.cars.slice();
    if (me.car) {
      const c = me.car;
      cars.push({ ...c, lit: true, burning: !!c.burnT, smoking: c.hp < CAR_TYPES[c.t].hp * 0.3, wreck: false, drv: 2 });
    }
    const players = v.players.slice();
    players.push({ id: me.id, x: me.x, y: me.y, a: me.a, car: me.car ? me.car.id : -1, anim: me.anim | 0, jz: me.jz || 0, dead: me.dead, name: this.name, color: me.color, isMe: true, lv: me.lv | 0, z: me.z || 0 });
    this.renderer.render({ cam: this.cam, clock: this.clock, weather: this.weather, wi: this.wi, snow: this.snow, cars, peds: v.peds, players, me: me, time: this.time, dt, pickups: this.pickups, projs: this.projs, knocked: this.knocked, mines: this.mines, oils: this.oils, shops: this.map.shops });
    this._arrows(v.players);
    this.hudT -= dt;
    if (this.hudT <= 0) { this.hudT = 0.1; this._hud(); }
    if (this.me.car || (this.me.ride && this._rideCar)) this._speedo(this.me.car || this._rideCar);
    this._minimap(cars, players);
  }

  // GTA 2 style: a coloured arrow at the screen edge for every other player.
  _arrows(players) {
    const R = this.renderer, g = R.sctx, SW = R.screen.width, SH = R.screen.height, me = this.me, dpr = R.dpr;
    const cx = SW / 2, cy = SH / 2, ex = SW / 2 - 34 * dpr, ey = SH / 2 - 34 * dpr;
    g.save();
    g.font = `${Math.round(8 * dpr)}px "Press Start 2P", monospace`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const p of players) {
      if (p.dead) continue;
      const [X, Y] = R.worldToScreen(p.x, p.y).map(v => v * dpr);
      const onScreen = X > 20 * dpr && X < SW - 20 * dpr && Y > 20 * dpr && Y < SH - 20 * dpr;
      const dist = Math.hypot(p.x - me.x, p.y - me.y);
      const a = Math.atan2(Y - cy, X - cx);
      let ax, ay;
      if (onScreen) { ax = X; ay = Y - 34 * dpr * (1 + 0.12 * Math.sin(this.time * 6)); }
      else {
        const k = 1 / Math.sqrt((Math.cos(a) / ex) ** 2 + (Math.sin(a) / ey) ** 2);
        ax = cx + Math.cos(a) * k; ay = cy + Math.sin(a) * k;
      }
      const s = (onScreen ? 9 : 13) * dpr * (1 + 0.1 * Math.sin(this.time * 8 + p.id));
      g.translate(ax, ay); g.rotate(onScreen ? Math.PI / 2 : a);
      g.shadowColor = p.color; g.shadowBlur = 14 * dpr;
      g.fillStyle = p.color; g.strokeStyle = '#000'; g.lineWidth = 2 * dpr;
      g.beginPath(); g.moveTo(s, 0); g.lineTo(-s * 0.8, -s * 0.75); g.lineTo(-s * 0.35, 0); g.lineTo(-s * 0.8, s * 0.75); g.closePath();
      g.stroke(); g.fill();
      g.setTransform(1, 0, 0, 1, 0, 0); g.shadowBlur = 0;
      if (!onScreen) {
        const tx = ax - Math.cos(a) * 26 * dpr, ty = ay - Math.sin(a) * 18 * dpr;
        g.fillStyle = '#000'; g.fillText(`${Math.round(dist)}m`, tx + 1.5 * dpr, ty + 1.5 * dpr);
        g.fillStyle = p.color; g.fillText(`${Math.round(dist)}m`, tx, ty);
      }
    }
    g.restore();
  }

  _hud() {
    const me = this.me;
    const w = WEAPONS[me.w];
    if (this._hw !== me.w) {
      this._hw = me.w;
      const c = $('wicon'), g = c.getContext('2d'); g.clearRect(0, 0, 22, 22);
      drawGlyph(g, me.w, w.color, 4, 4, 2);
      $('wname').textContent = w.name; $('wname').style.color = w.color;
    }
    $('wammo').textContent = w.kind === 'melee' ? '∞' : String(me.ammo[me.w]);
    $('armor').style.display = me.armor > 0 ? 'block' : 'none';
    $('armorfill').style.width = clamp(me.armor, 0, 100) + '%';
    const snap = this.snaps[this.snaps.length - 1];
    if (snap) {
      let lead = null;
      for (const p of snap.P) if (!lead || p[10] > lead[10]) lead = p;
      const lr = lead && this.roster.get(lead[0]);
      if (this.teamScore) {
        const ts = this.teamScore, t = me.team;
        $('frags').innerHTML = `<span style="color:${TEAM_HUE[0]}">RED ${ts[0]}</span> · <span style="color:${TEAM_HUE[1]}">BLUE ${ts[1]}</span> / ${this.fragLimit}` +
          `<br><span class="lead">YOU: ${t >= 0 ? TEAM_NAMES[t] : '?'} TEAM · ${me.kills} FRAGS</span>`;
      } else $('frags').innerHTML = `FRAGS ${me.kills}/${this.fragLimit}` + (lr && lead[10] > 0 ? `<br><span class="lead">LEADER: <span style="color:${lr.color}">${esc(lr.name.replace(' [BOT]', ''))}</span> ${lead[10]}</span>` : '');
    }
    $('money').textContent = '$' + String(me.money).padStart(7, '0');
    const stars = Math.floor(me.wanted + 0.001);
    $('wanted').innerHTML = [0, 1, 2, 3, 4].map(i => `<span class="${i < stars ? 'on' : ''}${i === stars && me.wanted % 1 > 0.3 ? ' half' : ''}">★</span>`).join('');
    $('hpfill').style.width = clamp(me.hp, 0, 100) + '%';
    const h = Math.floor(this.clock), mnt = Math.floor((this.clock % 1) * 60);
    const icon = this.clock >= 21.5 || this.clock < 4 ? '☾' : '☀';
    const tg = me.car || me, alt = Math.round(this.map.elev(tg.x, tg.y) + (tg.lv ? tg.z || 0 : 0));
    $('clock').textContent = `${String(h).padStart(2, '0')}:${String(mnt).padStart(2, '0')} ${icon} ▲${alt}m`;
    const c = me.car || (me.ride && this._rideCar);
    $('carhud').style.display = c ? 'block' : 'none';
    if (c) {
      $('carhp').style.width = clamp(c.hp / CAR_TYPES[c.t].hp * 100, 0, 100) + '%';
      $('carname').textContent = CAR_TYPES[c.t].name.toUpperCase();
    }
    const humans = [...this.roster.values()].filter(r => !r.bot).length;
    $('netinfo').textContent = (this.link.code ? `GAME ${this.link.code} · ` : '') + (this.link.online ? `ONLINE · ${humans} player${humans === 1 ? '' : 's'}` : 'OFFLINE') +
      (this.opts && !this.opts.cops ? ' · NO COPS' : '') + (this.opts && this.opts.teams ? ' · TEAMS' : '');
    if (this.key('Tab')) this._scoreboard();
  }

  // Analog speedometer: a 240° dial scaled to the car's top speed, red zone near the top end,
  // a glowing needle that swings smoothly and a digital read-out (R when reversing).
  _speedo(c) {
    const cv = $('speedo'); if (!cv) return;
    const T = CAR_TYPES[c.t], g = cv.getContext('2d'), W = cv.width, H = cv.height, cx = W / 2, cy = 66, R = 58;
    const kmh = Math.hypot(c.vx, c.vy) * 3.6, rev = Math.cos(c.a) * c.vx + Math.sin(c.a) * c.vy < -0.5;
    const max = Math.max(40, Math.ceil(T.maxSpeed * 3.6 * 0.78 / 20) * 20), step = max > 240 ? 60 : max > 120 ? 40 : 20;
    this._needle = this._needle == null ? kmh : this._needle + (kmh - this._needle) * 0.25;
    const A0 = Math.PI * 0.75, SW = Math.PI * 1.5, ang = v => A0 + SW * clamp(v / max, 0, 1.04);
    g.clearRect(0, 0, W, H);
    // body
    g.fillStyle = 'rgba(8,8,16,0.82)'; g.beginPath(); g.arc(cx, cy, R + 4, 0, 6.2832); g.fill();
    g.lineWidth = 2; g.strokeStyle = '#41e2ff'; g.shadowColor = '#41e2ff'; g.shadowBlur = 8; g.beginPath(); g.arc(cx, cy, R + 3, 0, 6.2832); g.stroke(); g.shadowBlur = 0;
    // red zone
    g.lineWidth = 6; g.strokeStyle = 'rgba(255,60,60,0.8)'; g.beginPath(); g.arc(cx, cy, R - 5, ang(max * 0.82), ang(max)); g.stroke();
    // ticks + numbers
    g.font = '7px "Press Start 2P", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let v = 0; v <= max; v += step / 2) {
      const a = ang(v), big = v % step === 0, r0 = big ? R - 11 : R - 7;
      g.strokeStyle = big ? '#fff' : '#8a8aa0'; g.lineWidth = big ? 2 : 1;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * (R - 2), cy + Math.sin(a) * (R - 2)); g.stroke();
      if (big) { g.fillStyle = v >= max * 0.82 ? '#ff6a6a' : '#d8d8e8'; g.fillText(String(v), cx + Math.cos(a) * (R - 21), cy + Math.sin(a) * (R - 21)); }
    }
    // needle
    const a = ang(this._needle);
    g.strokeStyle = '#ff4fd8'; g.lineWidth = 3; g.lineCap = 'round'; g.shadowColor = '#ff4fd8'; g.shadowBlur = 10;
    g.beginPath(); g.moveTo(cx - Math.cos(a) * 8, cy - Math.sin(a) * 8); g.lineTo(cx + Math.cos(a) * (R - 8), cy + Math.sin(a) * (R - 8)); g.stroke();
    g.shadowBlur = 0; g.fillStyle = '#1a1a26'; g.beginPath(); g.arc(cx, cy, 6, 0, 6.2832); g.fill(); g.strokeStyle = '#ff4fd8'; g.lineWidth = 2; g.stroke();
    // digital read-out
    g.fillStyle = '#fff'; g.font = '13px "Press Start 2P", monospace'; g.shadowColor = '#000'; g.shadowOffsetX = g.shadowOffsetY = 2;
    g.fillText(String(Math.round(kmh)), cx, cy + 30); g.shadowOffsetX = g.shadowOffsetY = 0;
    g.font = '6px "Press Start 2P", monospace'; g.fillStyle = rev ? '#ffd23a' : '#8a8aa0'; g.fillText(rev ? 'R  km/h' : 'km/h', cx, cy + 44);
  }

  _scoreboard() {
    const snap = this.snaps[this.snaps.length - 1];
    const teams = !!(this.opts && this.opts.teams), cops = !this.opts || this.opts.cops;
    const fr = id => ((snap && snap.pl.get(id)) || [])[10] || 0;
    const rows = [...this.roster.entries()].sort((a, b) => (teams ? a[1].team - b[1].team : 0) || fr(b[0]) - fr(a[0])).map(([id, r]) => {
      const p = snap && snap.pl.get(id);
      return `<tr><td style="color:${r.color}">${esc(r.name)}${id === this.me.id ? ' (you)' : ''}</td>${teams ? `<td style="color:${TEAM_HUE[r.team] || '#fff'}">${TEAM_NAMES[r.team] || ''}</td>` : ''}<td>$${p ? p[9] : 0}</td><td>${p ? p[10] : 0}</td>${cops ? `<td>${'★'.repeat(p ? Math.floor(p[6]) : 0)}</td>` : ''}</tr>`;
    });
    const ts = this.teamScore;
    const head = teams ? `TEAM DEATHMATCH · FIRST TEAM TO ${this.fragLimit}` + (ts ? `<br><span style="color:${TEAM_HUE[0]}">RED ${ts[0]}</span> · <span style="color:${TEAM_HUE[1]}">BLUE ${ts[1]}</span>` : '') : `DEATHMATCH · FIRST TO ${this.fragLimit}`;
    $('scores').innerHTML = `<div style="text-align:center;margin-bottom:8px;line-height:1.8">${head}${cops ? '' : '<br><span style="color:#9b93c9">NO COPS</span>'}</div><table><tr><th>Player</th>${teams ? '<th>Team</th>' : ''}<th>Cash</th><th>Frags</th>${cops ? '<th>Wanted</th>' : ''}</tr>${rows.join('')}</table>`;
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
      // relief shading from the terrain model, lit from the north-west
      const wx = x * f * m.cell, wy = y * f * m.cell, [sx, sy] = m.slope(wx, wy);
      const sh = clamp(1 + (sx + sy) * 6, 0.72, 1.28) * (0.9 + clamp(m.elev(wx, wy) / 60, 0, 1) * 0.2);
      d[i] = c[0] * sh; d[i + 1] = c[1] * sh; d[i + 2] = c[2] * sh; d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    // bridges on top
    g.lineCap = 'round';
    for (const dk of m.decks) {
      const p = dk.p, sc = 1 / (f * m.cell);
      for (const [w, col] of [[(dk.w + dk.s) * 2 + 1.5, dk.k === 2 ? '#3a3026' : '#2a2a30'], [(dk.w + dk.s) * 2, dk.k === 2 ? '#6a5a4a' : dk.k === 1 ? '#8a7e6a' : '#5c5c66']]) {
        g.strokeStyle = col; g.lineWidth = Math.max(1, w * sc); g.beginPath();
        for (let k = 0; k < p.length; k += 2) k ? g.lineTo(p[k] * sc, p[k + 1] * sc) : g.moveTo(p[k] * sc, p[k + 1] * sc);
        g.stroke();
      }
    }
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
    if (on && !msg) setTimeout(() => this.auto && this.toast('Tap the screen to jump to a new place', 3), 1500);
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
  const L = window.__loader;
  try { map = await loadMapBrowser(new URL('../data/', import.meta.url).href, (f, st) => { if (L) L.set(f, st); else status.textContent = `Loading Västerås… ${Math.round(f * 100)}%`; }); }
  catch (e) { status.textContent = 'Failed to load map data: ' + e.message; if (L) L.fail('Could not load the map: ' + e.message); return; }
  status.textContent = '';
  if (L) L.done();
  $('menu').classList.add('ready');
  const nameIn = $('name');
  let saved = null; try { saved = localStorage.getItem('aros-name'); } catch {}
  nameIn.value = saved || 'Player' + Math.floor(Math.random() * 900 + 100);
  const isServer = location.protocol.startsWith('http') && location.pathname.includes('/client/'); // served by server/server.js
  if (!isServer) $('online').style.display = 'none';

  // ---- game options (cops, teams, bots), remembered between visits
  const opts = { cops: true, teams: false, bots: 3 };
  try { Object.assign(opts, JSON.parse(localStorage.getItem('aros-opts') || '{}')); } catch {}
  const BOTS = [0, 1, 2, 3, 5, 7];
  const showOpts = () => {
    $('optcops').textContent = 'COPS: ' + (opts.cops ? 'ON' : 'OFF');
    $('optcops').classList.toggle('off', !opts.cops);
    $('optteams').textContent = opts.teams ? 'MODE: TEAMS' : 'MODE: EVERY MAN FOR HIMSELF';
    $('optbots').textContent = 'BOTS: ' + opts.bots;
    try { localStorage.setItem('aros-opts', JSON.stringify(opts)); } catch {}
  };
  $('optcops').onclick = () => { opts.cops = !opts.cops; showOpts(); };
  $('optteams').onclick = () => { opts.teams = !opts.teams; showOpts(); };
  $('optbots').onclick = () => { opts.bots = BOTS[(BOTS.indexOf(opts.bots) + 1) % BOTS.length]; showOpts(); };
  showOpts();

  // ---- the shared room (only where the page runs as a claude.ai artifact)
  let room = null, roomDone = false;
  const mpNote = $('mpnote');
  const roomP = (window.claude && typeof window.claude.use === 'function') ? window.claude.use('room').catch(() => null) : Promise.resolve(null);
  mpNote.textContent = 'Connecting to the game lobby…';
  $('host').disabled = $('join').disabled = true;
  roomP.then(r => {
    room = r; roomDone = true;
    $('host').disabled = $('join').disabled = !r;
    mpNote.textContent = r ? 'HOST a game with your options, or JOIN one that someone else is hosting'
      : isServer ? 'PLAY ONLINE joins everyone on this server' : 'Multiplayer works on the shared claude.ai page, or with the game server (npm start)';
    if (r) r.onPeers(() => { if ($('lobby').style.display === 'flex') listGames(); });
  });
  setTimeout(() => { if (!roomDone) mpNote.textContent = 'Still connecting to the lobby…'; }, 8000);

  let started = false;
  const start = async (mode, extra = {}, auto = false) => {
    if (started) return; started = true;
    const name = nameIn.value.trim().slice(0, 16) || 'Player';
    try { localStorage.setItem('aros-name', name); } catch {}
    status.textContent = mode === 'guest' ? `Joining game ${extra.code}…` : mode === 'host' ? 'Opening your game…' : mode === 'server' ? 'Connecting…' : '';
    const game = new Game(map, name);
    window.game = game;
    game.audio.init();
    const err = await game.connect(mode, { opts: { ...opts }, room, ...extra });
    status.textContent = '';
    $('menu').style.display = 'none'; $('hud').style.display = 'block';
    if (err) game.toast(err + ' · playing offline', 6);
    if (mode === 'host' && !err) {
      game.bigText('GAME ' + extra.code, '#41e2ff');
      game.toast(`Your game is open: friends press JOIN GAME and pick ${extra.code}`, 8);
    }
    if (auto) game.setAuto(true);
    game.loop();
  };

  // ---- join list: games advertised in the lobby
  const listGames = () => {
    const el = $('games');
    const hosts = room ? room.peers().filter(p => !p.sameTab && p.presence && p.presence.host && p.presence.host.v === PROTO) : [];
    el.textContent = '';
    if (!hosts.length) { const d = document.createElement('div'); d.className = 'none'; d.textContent = 'No open games yet. Ask a friend to HOST one, or type their code.'; el.append(d); return; }
    for (const p of hosts) {
      const h = p.presence.host, b = document.createElement('button');
      const full = (h.n | 0) >= (h.max | 0 || 8);
      b.textContent = `${String(h.code || '').slice(0, 4)} · ${String(h.name || 'Someone').slice(0, 16)} · ${h.n | 0}/${h.max | 0 || 8}${h.teams ? ' · TEAMS' : ''}${h.cops ? '' : ' · NO COPS'}`;
      b.disabled = full;
      b.onclick = () => start('guest', { code: String(h.code) });
      el.append(b);
    }
  };
  $('host').onclick = () => start('host', { code: newCode() });
  $('join').onclick = () => { $('lobby').style.display = 'flex'; listGames(); $('code').focus(); };
  $('lobbyback').onclick = () => { $('lobby').style.display = 'none'; };
  const joinCode = () => { const c = $('code').value.trim().toUpperCase().replace(/[^A-Z]/g, ''); if (c.length === 4) start('guest', { code: c }); else $('code').focus(); };
  $('codego').onclick = joinCode;
  $('code').addEventListener('keydown', e => { if (e.key === 'Enter') joinCode(); });

  $('online').onclick = () => start('server');
  $('autoplay').onclick = () => start(isServer ? 'server' : 'solo', {}, true);
  $('offline').onclick = () => start('solo');
  nameIn.addEventListener('keydown', e => { if (e.key === 'Enter') start(isServer ? 'server' : 'solo'); });
  const q = new URLSearchParams(location.search);
  if (q.has('autostart')) start(q.get('autostart') === 'online' ? 'server' : 'solo', {}, q.has('auto'));
}
boot();
