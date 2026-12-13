// Shared constants for server and client.

export const MAT = {
  GRASS: 0, PARK: 1, PAVING: 2, ROAD: 3, MARK: 4, FOOTWAY: 5, CYCLEWAY: 6, WATER: 7, BUILDING: 8,
  RAIL: 9, PITCH: 10, FOREST: 11, DIRT: 12, SIDEWALK: 13, SAND: 14, CURB: 15, CROSSING: 16, PLAZA: 17,
};

// Car archetypes. Units: metres, m/s, m/s^2, rad/s.
export const CAR_TYPES = [
  { key: 'sedan',   len: 4.6, wid: 1.9, accel: 10, brake: 22, maxSpeed: 40, grip: 7.5, turn: 2.5, mass: 1.0, hp: 100 },
  { key: 'compact', len: 3.9, wid: 1.75, accel: 9, brake: 22, maxSpeed: 34, grip: 8, turn: 2.8, mass: 0.8, hp: 80 },
  { key: 'sport',   len: 4.4, wid: 1.95, accel: 16, brake: 26, maxSpeed: 56, grip: 8.5, turn: 2.7, mass: 1.0, hp: 90 },
  { key: 'taxi',    len: 4.7, wid: 1.9, accel: 10, brake: 22, maxSpeed: 40, grip: 7.5, turn: 2.5, mass: 1.0, hp: 100 },
  { key: 'van',     len: 5.3, wid: 2.1, accel: 7, brake: 18, maxSpeed: 32, grip: 6.5, turn: 2.1, mass: 1.5, hp: 140 },
  { key: 'police',  len: 4.8, wid: 1.95, accel: 13, brake: 25, maxSpeed: 50, grip: 8.5, turn: 2.6, mass: 1.2, hp: 150 },
  { key: 'bus',     len: 12,  wid: 2.55, accel: 4.5, brake: 14, maxSpeed: 25, grip: 6, turn: 1.25, mass: 4.0, hp: 300 },
  { key: 'pickup',  len: 5.1, wid: 2.0, accel: 9, brake: 20, maxSpeed: 38, grip: 7, turn: 2.3, mass: 1.3, hp: 130 },
];
export const CAR = Object.fromEntries(CAR_TYPES.map((t, i) => [t.key, i]));

export const CAR_COLORS = [
  '#b8bcc4', '#1d2026', '#8c1f22', '#1f3f7a', '#e8e6df', '#2f5a3a', '#c9a227', '#6b6f78', '#5a2a6e',
  '#d2601a', '#3b8fc4', '#7a4b2a', '#c43a6e', '#9aa63a',
];
export const TAXI_COLOR = 16; // indexes >= CAR_COLORS.length are special
export const SPECIAL_COLORS = { 14: '#f2f2f2', 15: '#d8282d', 16: '#f5c518' }; // police white, bus red, taxi yellow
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
