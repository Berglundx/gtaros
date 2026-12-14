// Shared constants for server and client.

export const MAT = {
  GRASS: 0, PARK: 1, PAVING: 2, ROAD: 3, MARK: 4, FOOTWAY: 5, CYCLEWAY: 6, WATER: 7, BUILDING: 8,
  RAIL: 9, PITCH: 10, FOREST: 11, DIRT: 12, SIDEWALK: 13, SAND: 14, CURB: 15, CROSSING: 16, PLAZA: 17,
};

// Vehicle models (common Swedish cars, a few rare ones and a hidden tank). Units: metres, m/s, m/s^2, rad/s.
// The first eight keys are referenced by game logic (police, bus, taxi...), so new models go at the end.
// style: sprite shape · w: spawn weight (parked/traffic) · rare/offroad/noFlip/armor/cannon: special handling
export const CAR_TYPES = [
  { key: 'sedan',   name: 'Volvo 240',        style: 'box',     len: 4.8, wid: 1.75, accel: 9,  brake: 21, maxSpeed: 38, grip: 7.2, turn: 2.4, mass: 1.05, hp: 125, w: 13 },
  { key: 'compact', name: 'VW Golf',          style: 'hatch',   len: 4.25, wid: 1.8, accel: 10, brake: 23, maxSpeed: 40, grip: 8,   turn: 2.8, mass: 0.85, hp: 85,  w: 12 },
  { key: 'sport',   name: 'Saab 900 Turbo',   style: 'saab',    len: 4.7, wid: 1.7,  accel: 15, brake: 25, maxSpeed: 54, grip: 8.3, turn: 2.7, mass: 1.0, hp: 90,   w: 4 },
  { key: 'taxi',    name: 'Volvo V70 Taxi',   style: 'wagon',   len: 4.8, wid: 1.85, accel: 10, brake: 22, maxSpeed: 42, grip: 7.5, turn: 2.5, mass: 1.05, hp: 105, w: 6 },
  { key: 'van',     name: 'VW Transporter',   style: 'van',     len: 5.0, wid: 1.95, accel: 7,  brake: 18, maxSpeed: 34, grip: 6.5, turn: 2.2, mass: 1.5, hp: 140,  w: 7 },
  { key: 'police',  name: 'Volvo V90 Polis',  style: 'wagon',   len: 4.95, wid: 1.9, accel: 13, brake: 25, maxSpeed: 50, grip: 8.5, turn: 2.6, mass: 1.2, hp: 150,  w: 0 },
  { key: 'bus',     name: 'VL Stadsbuss',     style: 'bus',     len: 12,  wid: 2.55, accel: 4.5, brake: 14, maxSpeed: 25, grip: 6, turn: 1.25, mass: 4.0, hp: 300,  w: 4 },
  { key: 'pickup',  name: 'Toyota Hilux',     style: 'pickup',  len: 5.3, wid: 1.85, accel: 9,  brake: 20, maxSpeed: 40, grip: 7,   turn: 2.3, mass: 1.3, hp: 130,  w: 4 },
  { key: 'wagon',   name: 'Volvo V70',        style: 'wagon',   len: 4.8, wid: 1.85, accel: 11, brake: 22, maxSpeed: 44, grip: 7.6, turn: 2.5, mass: 1.1, hp: 115,  w: 14 },
  { key: 'saab95',  name: 'Saab 9-5',         style: 'sedan',   len: 4.85, wid: 1.8, accel: 12, brake: 23, maxSpeed: 47, grip: 7.6, turn: 2.5, mass: 1.1, hp: 105,  w: 6 },
  { key: 'suv',     name: 'Volvo XC90',       style: 'suv',     len: 4.95, wid: 2.0, accel: 10, brake: 22, maxSpeed: 43, grip: 7,   turn: 2.3, mass: 1.45, hp: 150, w: 9 },
  { key: 'corolla', name: 'Toyota Corolla',   style: 'sedan',   len: 4.4, wid: 1.78, accel: 10, brake: 22, maxSpeed: 41, grip: 7.8, turn: 2.6, mass: 0.95, hp: 95,  w: 9 },
  { key: 'tesla',   name: 'Tesla Model Y',    style: 'ev',      len: 4.75, wid: 1.92, accel: 18, brake: 26, maxSpeed: 50, grip: 8.2, turn: 2.5, mass: 1.3, hp: 110, w: 6 },
  { key: 'amazon',  name: 'Volvo Amazon',     style: 'classic', len: 4.45, wid: 1.62, accel: 7,  brake: 17, maxSpeed: 34, grip: 6.8, turn: 2.4, mass: 1.0, hp: 100,  w: 0.8, rare: 1 },
  { key: 'epa',     name: 'EPA-traktor',      style: 'epa',     len: 4.6, wid: 1.72, accel: 5,  brake: 16, maxSpeed: 8.4, grip: 7, turn: 2.3, mass: 1.05, hp: 110,  w: 1.2, rare: 1 },
  { key: 'tractor', name: 'Volvo BM Traktor', style: 'tractor', len: 4.0, wid: 2.1,  accel: 4.5, brake: 16, maxSpeed: 11, grip: 9.5, turn: 2.0, mass: 3.0, hp: 260, w: 0.5, rare: 1, offroad: 1, parkedOnly: 1 },
  { key: 'tank',    name: 'Stridsvagn 122',   style: 'tank',    len: 7.7, wid: 3.7,  accel: 5,  brake: 18, maxSpeed: 17, grip: 12,  turn: 1.4, mass: 12,  hp: 2000, w: 0, offroad: 1, noFlip: 1, armor: 0.1, cannon: 1 },
];
// Tuning: everyday cars are quicker and much tougher than the table above (bullets alone take a while)
for (const t of CAR_TYPES) {
  if (t.cannon) continue;
  if (t.key !== 'epa' && t.key !== 'tractor') { t.maxSpeed = Math.round(t.maxSpeed * 1.55); t.accel = +(t.accel * 1.35).toFixed(1); t.brake = Math.round(t.brake * 1.15); }
  t.hp = Math.round(t.hp * 1.8);
}
export const CAR = Object.fromEntries(CAR_TYPES.map((t, i) => [t.key, i]));

export const CAR_COLORS = [
  '#b8bcc4', '#1d2026', '#8c1f22', '#1f3f7a', '#e8e6df', '#2f5a3a', '#c9a227', '#6b6f78', '#5a2a6e',
  '#d2601a', '#3b8fc4', '#7a4b2a', '#c43a6e', '#9aa63a',
];
export const TAXI_COLOR = 16; // indexes >= CAR_COLORS.length are special
export const SPECIAL_COLORS = { 14: '#f2f2f2', 15: '#d8282d', 16: '#f5c518', 17: '#d0401e', 18: '#4e5a3c' }; // police white, bus red, taxi yellow, tractor red, tank olive
export function carColor(i) { return CAR_COLORS[i] || SPECIAL_COLORS[i] || '#888'; }

export const PED_SKINS = 10;

export const NET = {
  TICK: 1 / 30,          // server simulation tick
  SNAP_EVERY: 2,         // snapshot every N ticks (15 Hz)
  VIEW_RADIUS: 170,      // interest radius in metres
};

export const DAY_LENGTH = 20 * 60; // real seconds per game day

export const WEATHER = ['clear', 'cloudy', 'rain', 'storm', 'snow', 'fog'];

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export function angDiff(a, b) { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; }
export function hash2(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
export function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

export function mulberry32(a) {
  return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
