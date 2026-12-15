// Arcade top-down car physics + collisions (shared by server AI and client player).
import { CAR_TYPES, MAT, clamp } from './constants.js';
import { fenceBlock } from './props.js';

const EMPTY = { th: 0, st: 0, hb: 0 };

// car: {t, x, y, a, vx, vy, av, hp}
// returns {impact, skid, water}
export function stepCar(car, inp, map, dt) {
  const T = CAR_TYPES[car.t];
  if (car.hp <= 0 || car.sunk) inp = EMPTY;
  map.enter(car);
  let c = Math.cos(car.a), s = Math.sin(car.a);
  let vf = car.vx * c + car.vy * s;
  let vr = -car.vx * s + car.vy * c;
  const m = map.mat(car.x, car.y);
  const offroad = !T.offroad && (m === MAT.GRASS || m === MAT.PARK || m === MAT.FOREST || m === MAT.DIRT || m === MAT.SAND || m === MAT.PITCH);
  const inWater = m === MAT.WATER;
  const snow = map.snow || 0; // 0..1 set by weather on client/server

  // engine / brakes
  if (inWater) inp = EMPTY; // the engine drowns
  const top = T.maxSpeed * (offroad ? 0.75 : 1);
  if (inp.th > 0) {
    if (vf < -0.5) vf += T.brake * dt * inp.th;
    // strong pull from a standstill that fades as the car nears its top speed: the last
    // stretch to full speed takes a long, straight run
    else vf += T.accel * inp.th * dt * Math.pow(Math.max(0, 1 - vf / top), 1.8);
  } else if (inp.th < 0) {
    if (vf > 0.5) vf += T.brake * dt * inp.th * (1 - (car.drift || 0) * 0.5); // locked-up rear: a sliding car sheds speed slower
    else vf += T.accel * 0.6 * inp.th * dt * Math.max(0, 1 + vf / (top * 0.3));
  }
  // hills: gravity along the terrain slope (decks are level enough to ignore)
  if (!car.lv) { const [gx, gy] = map.slope(car.x, car.y); vf -= 9.81 * (gx * c + gy * s) * dt; }
  // drag + rolling resistance
  vf -= vf * (offroad ? 0.15 : 0.02) * dt;
  const roll = (inp.th === 0 ? 2.2 : 0.6) * dt;
  vf = Math.abs(vf) < roll ? 0 : vf - Math.sign(vf) * roll;
  if (inp.hb) { const b = 9 * (1 - (car.drift || 0) * 0.45) * dt; vf = Math.abs(vf) < b ? 0 : vf - Math.sign(vf) * b; }

  // ---- grip, steering and the brake-drift
  // Real drifting: braking while turning throws the weight onto the nose, the unloaded rear tyres
  // lose grip, and the tail swings out. While the tail is out the car runs a two-axle tyre model
  // (front and rear slip angles, saturating grip) so it oversteers for real: the rear slides, the
  // front still steers, counter-steer and throttle hold the angle, and the car catches again when
  // you straighten up. Normal driving and the AI keep the grippy arcade model.
  const braking = (inp.th < 0 && vf > 5) || (inp.th > 0 && vf < -5);
  const can = !T.armor && !car.ai && !inWater;
  const speed = Math.hypot(vf, vr);
  const slipA = speed > 1 ? Math.atan2(Math.abs(vr), vf) : 0;   // 0 = straight, pi/2 = sideways, pi = sliding backwards
  const spinIn = (inp.hb || inp.th < 0) && Math.abs(inp.st) > 0.25; // brake/handbrake + lock: keep rotating (180s)
  let dr = car.drift || 0;
  if (can && (braking || inp.hb) && Math.abs(inp.st) > 0.25 && vf > 7) dr = Math.min(1, dr + dt * 6);      // rear lets go
  else if (can && dr > 0 && spinIn && speed > 2.5) dr = Math.max(0, dr - dt * 0.15);                        // still spinning
  else if (can && dr > 0 && speed > 4 && (slipA > 0.1 || Math.abs(inp.st) > 0.25))
    dr = Math.max(0, dr - dt * (inp.th > 0 && Math.abs(inp.st) > 0.25 ? 0.4 : inp.th > 0 ? 1.1 : 1.4)); // short slides
  else dr = Math.max(0, dr - dt * 4.5);                                                                        // tyres bite again
  car.drift = dr;

  if (dr > 0 && speed > 2) {
    const L = T.len * 0.6, a = L * 0.5, b = L * 0.5, I = a * b * 1.15;
    const env = (1 - snow * 0.55) * (offroad ? 0.8 : 1) * (T.grip / 7.5);
    // throttle loads the rear: more side grip and drive, so power pulls the car forward out of the slide
    let rear = 1 - dr * (inp.hb ? 0.85 : inp.th < 0 ? 0.84 : inp.th > 0 ? 0.5 : 0.68);
    if (!spinIn) rear += (0.85 - rear) * clamp((Math.min(slipA, 1.6) - 0.8) / 0.35, 0, 1); // catch before a full spin unless you're asking for one
    // past ~70 deg with the brakes on the locked fronts stop pulling the nose back to the travel
    // direction, so the car can carry its rotation round to 180
    const fk = spinIn ? 1 - 0.75 * clamp((slipA - 1.1) / 0.6, 0, 1) : 1;
    const FfMax = 14 * env * fk, FrMax = 14 * env * rear;
    const C = 75;                                                    // cornering stiffness per axle (per rad)
    if (inp.th > 0 && vf > 0) vf += T.accel * 0.45 * inp.th * dt * Math.max(0, 1 - vf / top); // drive out of the slide
    const n = 4, h = dt / n; let r = car.av;
    for (let k = 0; k < n; k++) {
      const vx = Math.max(Math.abs(vf), 1), fwd = vf > 0;
      // Counter-steer assist: once the tail is out the front wheels follow the direction of travel
      // and the stick only sets how hard they pull into the turn (full lock = deeper angle, centred =
      // the car straightens, opposite lock = catch it). Before that the wheels steer from the body.
      const fva = Math.atan2(vr + a * r, vx), beta = Math.atan2(Math.abs(vr), vx);
      const w = fwd ? clamp(beta / 0.22, 0, 1) : 0;
      const delta = fwd ? clamp((1 - w) * inp.st * 0.5 + w * (fva + inp.st * 0.14), -0.7, 0.7) : -inp.st * 0.3;
      const af = fva - delta, ar = Math.atan2(vr - b * r, vx);
      const Ff = -FfMax * Math.tanh(C * af / FfMax), Fr = -FrMax * Math.tanh(C * ar / FrMax);
      const cd = Math.cos(delta), sd = Math.sin(delta);
      let drr = (a * Ff * cd - b * Fr) / I;
      if (spinIn) drr += inp.st * 3.2 * clamp(speed / 10, 0, 1) * clamp((slipA - 0.2) / 0.5, 0, 1) * (slipA < 2.6 ? 1 : 0.2);     // weight on the steered nose keeps the yaw going
      const dvr = Ff * cd + Fr - vf * r, dvf = -Ff * sd + vr * r;
      vr += dvr * h; r += drr * h; vf += dvf * h;
      r *= 1 - (spinIn ? (slipA > 2.4 ? 3.5 : 1.1) : 1.8) * h;                             // yaw damping (no pendulum wobble)
    }
    car.av = r; car.a += r * dt;
  } else {
    const spin = Math.abs(vr) > Math.abs(vf) * 1.4 ? 2.5 : 1;          // tyres catch a sideways skid
    let grip = T.grip * (inp.hb ? 0.15 : 1) * spin * (1 - snow * 0.55) * (offroad ? 0.85 : 1);
    vr *= Math.exp(-grip * dt);
    const dir = clamp(vf / 4, -1, 1);
    const steerLim = 1 / (1 + Math.abs(vf) * 0.022);
    const target = inp.st * T.turn * dir * steerLim * (inp.hb ? 1.5 : 1);
    car.av += (target - car.av) * Math.min(1, 12 * dt);
    car.a += car.av * dt;
  }
  if (car.a > Math.PI) car.a -= 2 * Math.PI; else if (car.a < -Math.PI) car.a += 2 * Math.PI;
  c = Math.cos(car.a); s = Math.sin(car.a);
  car.vx = c * vf - s * vr; car.vy = s * vf + c * vr;

  if (inWater) {
    // water stops a car dead within a car length or two
    const k = Math.exp(-9 * dt);
    car.vx *= k; car.vy *= k; car.av *= k;
    if (Math.hypot(car.vx, car.vy) < 0.4) { car.vx = 0; car.vy = 0; car.av = 0; }
    car.water = (car.water || 0) + dt;
    if (car.water > 2.5) { car.hp = 0; car.sunk = true; }
  } else car.water = 0;

  const impact = moveWithCollision(car, T, map, dt);
  map.updLevel(car); map.leave();
  return { impact, skid: Math.abs(vr) > 4.5 || ((inp.hb || car.drift > 0.5) && Math.abs(vf) > 6), water: inWater, vf, vr };
}

// Sample points around the car body in local coords.
function bodyPoints(T) {
  const hl = T.len / 2 - 0.05, hw = T.wid / 2 - 0.05;
  const pts = [[hl, hw], [hl, -hw], [-hl, hw], [-hl, -hw], [hl, 0], [-hl, 0], [0, hw], [0, -hw]];
  if (T.len > 6) for (let f = -0.25; f <= 0.25; f += 0.25) { pts.push([T.len * f, hw], [T.len * f, -hw]); }
  return pts;
}
const PTS_CACHE = CAR_TYPES.map(bodyPoints);

function hitPoint(car, pts, map) {
  const c = Math.cos(car.a), s = Math.sin(car.a);
  let hx = 0, hy = 0, n = 0;
  for (const [lx, ly] of pts) {
    const x = car.x + lx * c - ly * s, y = car.y + lx * s + ly * c;
    if (map.solid(x, y)) { hx += x; hy += y; n++; }
  }
  return n ? [hx / n, hy / n, n] : null;
}

function moveWithCollision(car, T, map, dt) {
  const pts = PTS_CACHE[car.t];
  const ox = car.x, oy = car.y;
  const sp = Math.hypot(car.vx, car.vy);
  const steps = Math.max(1, Math.ceil(sp * dt / 0.4));
  let impact = 0;
  for (let i = 0; i < steps; i++) {
    const px = car.x, py = car.y;
    car.x += car.vx * dt / steps; car.y += car.vy * dt / steps;
    const h = hitPoint(car, pts, map);
    if (!h) continue;
    let n = map.normal(h[0], h[1]);
    if (!n) { const l = Math.hypot(car.vx, car.vy) || 1; n = [-car.vx / l, -car.vy / l]; }
    const vn = car.vx * n[0] + car.vy * n[1];
    if (vn < 0) {
      impact = Math.max(impact, -vn);
      car.vx -= 1.35 * vn * n[0]; car.vy -= 1.35 * vn * n[1];
      // spin from off-centre hit
      const rx = h[0] - car.x, ry = h[1] - car.y;
      car.av += clamp((rx * n[1] - ry * n[0]) * vn * 0.08, -3, 3);
      car.vx *= 0.75; car.vy *= 0.75;
    }
    car.x = px; car.y = py;
    // depenetrate
    for (let k = 0; k < 8 && hitPoint(car, pts, map); k++) { car.x += n[0] * 0.12; car.y += n[1] * 0.12; }
    break;
  }
  if (hitPoint(car, pts, map)) { // still stuck (rotation into wall): restore
    car.x = ox; car.y = oy;
    if (hitPoint(car, pts, map)) {
      const n = map.normal(car.x, car.y); if (n) { car.x += n[0] * 0.25; car.y += n[1] * 0.25; }
    }
    car.av *= -0.3;
  }
  return impact;
}

// Car body as 3 circles along its axis, for car-car and car-ped collisions.
export function carCircles(car) {
  const T = CAR_TYPES[car.t];
  const r = T.wid / 2, c = Math.cos(car.a), s = Math.sin(car.a);
  const n = Math.max(2, Math.round(T.len / T.wid) + 1), out = [];
  for (let i = 0; i < n; i++) {
    const f = -T.len / 2 + r + (T.len - 2 * r) * (i / (n - 1));
    out.push([car.x + c * f, car.y + s * f, r]);
  }
  return out;
}

// Do two cars' bodies overlap? (no collision response)
export function carsTouch(a, b) {
  const ra = CAR_TYPES[a.t].len / 2 + CAR_TYPES[b.t].len / 2;
  if ((a.x - b.x) ** 2 + (a.y - b.y) ** 2 > ra * ra) return false;
  const cb = carCircles(b);
  for (const p of carCircles(a)) for (const q of cb) if (Math.hypot(p[0] - q[0], p[1] - q[1]) < p[2] + q[2]) return true;
  return false;
}

// Things on different levels (under / on a bridge) never touch.
export const sameLv = (a, b) => (a.lv | 0) === (b.lv | 0);

// Resolve collision between car a and b. massB=Infinity treats b as immovable.
// Returns impact speed (0 if none).
export function collideCars(a, b, moveB = true) {
  if ((a.lv | 0) !== (b.lv | 0)) return 0;
  const dx0 = a.x - b.x, dy0 = a.y - b.y;
  const ra = CAR_TYPES[a.t].len / 2 + CAR_TYPES[b.t].len / 2;
  if (dx0 * dx0 + dy0 * dy0 > ra * ra) return 0;
  const ca = carCircles(a), cb = carCircles(b);
  let best = null;
  for (const p of ca) for (const q of cb) {
    const dx = p[0] - q[0], dy = p[1] - q[1], d = Math.hypot(dx, dy), pen = p[2] + q[2] - d;
    if (pen > 0 && (!best || pen > best.pen)) best = { pen, nx: d ? dx / d : 1, ny: d ? dy / d : 0, px: (p[0] + q[0]) / 2, py: (p[1] + q[1]) / 2 };
  }
  if (!best) return 0;
  const ma = CAR_TYPES[a.t].mass, mb = moveB ? CAR_TYPES[b.t].mass : 1e6;
  const tot = ma + mb;
  a.x += best.nx * best.pen * (mb / tot); a.y += best.ny * best.pen * (mb / tot);
  if (moveB) { b.x -= best.nx * best.pen * (ma / tot); b.y -= best.ny * best.pen * (ma / tot); }
  const rvx = a.vx - (b.vx || 0), rvy = a.vy - (b.vy || 0);
  const vn = rvx * best.nx + rvy * best.ny;
  if (vn >= 0) return 0;
  const j = -(1.3) * vn / (1 / ma + 1 / mb);
  a.vx += j * best.nx / ma; a.vy += j * best.ny / ma;
  if (moveB) { b.vx -= j * best.nx / mb; b.vy -= j * best.ny / mb; }
  const rx = best.px - a.x, ry = best.py - a.y;
  a.av = (a.av || 0) + clamp((rx * best.ny - ry * best.nx) * vn * 0.05, -2, 2);
  if (moveB) { const rx2 = best.px - b.x, ry2 = best.py - b.y; b.av = (b.av || 0) - clamp((rx2 * best.ny - ry2 * best.nx) * vn * 0.05, -2, 2); }
  return -vn;
}

// Move a walking body (radius r) with building collision; slides along walls.
export function moveWalker(e, dx, dy, map, r = 0.35) {
  const tryMove = (nx, ny) => !map.solid(nx + r, ny) && !map.solid(nx - r, ny) && !map.solid(nx, ny + r) && !map.solid(nx, ny - r);
  map.enter(e);
  let ok = false;
  const ox = e.x, oy = e.y;
  if (tryMove(e.x + dx, e.y + dy)) { e.x += dx; e.y += dy; ok = true; }
  else if (tryMove(e.x + dx, e.y)) e.x += dx;
  else if (tryMove(e.x, e.y + dy)) e.y += dy;
  // upright wooden fences block everyone on foot, unless they are in the air jumping over them
  e.hitFence = false;
  if (map.props && !(e.jz > 0.45) && fenceBlock(map, e, ox, oy, map._knocked, r)) {
    if (!tryMove(e.x, e.y)) { e.x = ox; e.y = oy; }
    ok = false; e.hitFence = true;
  }
  map.updLevel(e); map.leave();
  return ok;
}

// circle (x,y,r) overlap with car; returns push vector or null
export function circleVsCar(x, y, r, car, lv = 0) {
  if ((lv | 0) !== (car.lv | 0)) return null;
  for (const [cx, cy, cr] of carCircles(car)) {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
    if (d < r + cr) return [d ? dx / d : 1, d ? dy / d : 0, r + cr - d];
  }
  return null;
}
