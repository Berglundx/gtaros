// Weapon definitions and projectile physics shared by server (bots) and client.
import { MAT } from './constants.js';

// kind: melee | bullet (hitscan, pellets) | electro (auto-target arc) | flame (cone) | proj (projectile)
export const WEAPONS = [
  { key: 'fists',   name: 'FISTS',           kind: 'melee',   rate: 0.35, dmg: 18, range: 1.5,                       color: '#d8d8d8' },
  { key: 'pistol',  name: 'PISTOL',          kind: 'bullet',  rate: 0.3,  dmg: 34, range: 45, spread: 0.03, pellets: 1, pickup: 30,  color: '#ffd35a' },
  { key: 'mg',      name: 'MACHINE GUN',     kind: 'bullet',  rate: 0.09, dmg: 17, range: 42, spread: 0.09, pellets: 1, pickup: 120, color: '#ff9a2a' },
  { key: 'shotgun', name: 'SHOTGUN',         kind: 'bullet',  rate: 0.85, dmg: 20, range: 20, spread: 0.32, pellets: 7, pickup: 16,  color: '#ff5a3a' },
  { key: 'electro', name: 'ELECTRO-GUN',     kind: 'electro', rate: 0.14, dmg: 26, range: 15, cone: 0.45,             pickup: 60,  color: '#6ad8ff' },
  { key: 'flame',   name: 'FLAMETHROWER',    kind: 'flame',   rate: 0.05, dmg: 5,  range: 15, cone: 0.24,              pickup: 300, color: '#ff7b1a' },
  { key: 'rocket',  name: 'ROCKET LAUNCHER', kind: 'proj', proj: 'rocket',  rate: 1.0, dmg: 130, radius: 6.5, speed: 40, pickup: 6, color: '#ff3b6b' },
  { key: 'grenade', name: 'GRENADES',        kind: 'proj', proj: 'grenade', rate: 0.8, dmg: 120, radius: 6,   speed: 17, fuse: 1.7, pickup: 8, color: '#8aff5a' },
  { key: 'molotov', name: 'MOLOTOVS',        kind: 'proj', proj: 'molotov', rate: 0.8, dmg: 80,  radius: 4.5, speed: 15, pickup: 8, color: '#ffb347' },
];
// How hard each kind of weapon hits a car body: guns barely dent it, explosives wreck it.
export const CAR_DMG = { melee: 0.04, bullet: 0.18, electro: 0.18, flame: 0.35, proj: 1 };
export const W = Object.fromEntries(WEAPONS.map((w, i) => [w.key, i]));
// pickup kinds: 0..8 weapons (0 unused), 9 health, 10 armour
export const PICK_HEALTH = 9, PICK_ARMOR = 10;
export const PICKUP_COLORS = [...WEAPONS.map(w => w.color), '#ff4a6a', '#4a9cff'];
export const PICKUP_NAMES = [...WEAPONS.map(w => w.name), 'HEALTH', 'ARMOUR'];

export function startAmmo() { const a = WEAPONS.map(() => 0); a[W.fists] = Infinity; a[W.pistol] = 30; return a; }

// Tank cannon shell: not a hand weapon, so it lives outside WEAPONS (keeps pickup indices stable)
export const SHELL = { key: 'shell', name: 'TANK SHELL', kind: 'proj', proj: 'shell', dmg: 240, radius: 9, speed: 62, color: '#ffe080' };
export function projSpec(kind) { return kind === 'shell' ? SHELL : WEAPONS[W[kind]]; }

// Create a projectile. a = aim angle.
export function makeProjectile(kind, x, y, a, owner) {
  const w = projSpec(kind);
  const p = { k: kind, x: x + Math.cos(a) * 0.8, y: y + Math.sin(a) * 0.8, z: 1, vx: Math.cos(a) * w.speed, vy: Math.sin(a) * w.speed, vz: 0, a, owner, life: 0 };
  if (kind === 'rocket') p.life = 1.6;
  else if (kind === 'shell') { p.life = 1.1; p.z = 1.6; }
  else { p.vz = 5.5; p.life = kind === 'grenade' ? w.fuse : 4; }
  return p;
}

// Advance a projectile. Returns true when it detonates (position is the blast centre).
export function stepProjectile(p, map, dt) {
  p.life -= dt;
  const nx = p.x + p.vx * dt, ny = p.y + p.vy * dt;
  const hitWall = map.mat(nx, ny) === MAT.BUILDING;
  if (p.k === 'rocket' || p.k === 'shell') {
    if (hitWall) return true;
    p.x = nx; p.y = ny;
    return p.life <= 0;
  }
  // thrown: ballistic arc with bounces
  p.vz -= 20 * dt; p.z += p.vz * dt;
  if (hitWall) {
    if (p.k === 'molotov') return true;
    if (map.mat(nx, p.y) === MAT.BUILDING) p.vx *= -0.5; else p.vy *= -0.5;
  } else { p.x = nx; p.y = ny; }
  if (p.z <= 0) {
    if (p.k === 'molotov') return true;
    p.z = 0; p.vz = Math.abs(p.vz) * 0.35; p.vx *= 0.6; p.vy *= 0.6;
  }
  return p.k === 'grenade' && p.life <= 0;
}
