// Procedurally generated pixel-art sprites (cars, pedestrians, trees).
import { CAR_TYPES, carColor, hash2 } from '../shared/constants.js';

export const PPM = 4; // low-res pixels per metre

function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
const rgb = (c, f = 1) => `rgb(${Math.min(255, c[0] * f) | 0},${Math.min(255, c[1] * f) | 0},${Math.min(255, c[2] * f) | 0})`;
function mk(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

const carCache = new Map();
// Car sprite faces +x. Returns {img, w, h} where w/h are body size in px (canvas has 1px margin).
// Window positions of a car sprite in sprite pixels (x from the rear bumper, y from the left side):
// f/b = windscreen / rear window columns [x0, x1), s = side-window span [x0, x1). null = none.
export function carWindows(t) {
  const T = CAR_TYPES[t], W = Math.round(T.len * PPM), st = T.style || 'sedan';
  if (st === 'tank' || st === 'tractor') return null;
  if (st === 'bus') return { W, H: Math.round(T.wid * PPM), f: [W - 3, W - 1], b: null, s: [3, W - 5] };
  if (st === 'van') { const wf = Math.round(W * 0.78); return { W, H: Math.round(T.wid * PPM), f: [wf, wf + 3], b: null, s: null }; }
  if (st === 'pickup') { const wf = Math.round(W * 0.66); return { W, H: Math.round(T.wid * PPM), f: [wf, wf + 3], b: [Math.round(W * 0.43), Math.round(W * 0.43) + 1], s: null }; }
  const P = { sedan: [0.6, 0.2, 3], box: [0.57, 0.22, 3], hatch: [0.6, 0.08, 3], saab: [0.53, 0.12, 4], wagon: [0.62, 0.05, 3],
    suv: [0.64, 0.05, 3], ev: [0.56, 0.1, 4], classic: [0.58, 0.25, 3], epa: [0.57, 0.22, 3] }[st] || [0.6, 0.2, 3];
  const f0 = Math.round(W * P[0]), r0 = Math.max(1, Math.round(W * P[1]));
  return { W, H: Math.round(T.wid * PPM), f: [f0, f0 + P[2]], b: [r0, r0 + 2], s: [r0 + 2, f0] };
}

export function carSprite(t, col, wreck = false) {
  const key = t + ':' + col + ':' + wreck;
  if (carCache.has(key)) return carCache.get(key);
  const T = CAR_TYPES[t];
  const W = Math.round(T.len * PPM), H = Math.round(T.wid * PPM);
  const cv = mk(W + 2, H + 2), g = cv.getContext('2d');
  const base = wreck ? [34, 31, 30] : hexToRgb(carColor(col));
  const px = (x, y, c) => { g.fillStyle = c; g.fillRect(x + 1, y + 1, 1, 1); };
  const rect = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x + 1, y + 1, w, h); };
  // body
  rect(0, 1, W, H - 2, rgb(base, 0.55)); rect(1, 0, W - 2, H, rgb(base, 0.55));
  rect(1, 1, W - 2, H - 2, rgb(base));
  // side shading (lower half slightly darker = volume)
  rect(1, H - 2, W - 2, 1, rgb(base, 0.8));
  rect(1, 1, W - 2, 1, rgb(base, 1.15));
  const glass = wreck ? 'rgb(20,18,18)' : 'rgb(36,52,72)';
  const glassHi = wreck ? 'rgb(30,26,26)' : 'rgb(120,160,190)';
  const key2 = T.key, st = T.style || 'sedan';
  if (st === 'bus') {
    rect(W - 3, 1, 2, H - 2, glass); px(W - 3, 1, glassHi);
    for (let x = 3; x < W - 5; x += 3) { rect(x, 0, 2, 1, glass); rect(x, H - 1, 2, 1, glass); }
    for (let x = 6; x < W - 8; x += 9) rect(x, 3, 3, H - 6, rgb(base, 0.75));
    rect(2, H / 2 - 1 | 0, W - 6, 1, rgb(base, 1.2));
  } else if (st === 'van') {
    const wf = Math.round(W * 0.78);
    rect(wf, 1, 3, H - 2, glass); px(wf, 1, glassHi);
    rect(2, 1, wf - 3, H - 2, rgb(base, 1.08));
    rect(3, 2, wf - 6, 1, rgb(base, 0.9)); rect(3, H - 3, wf - 6, 1, rgb(base, 0.9));
  } else if (st === 'pickup') {
    const wf = Math.round(W * 0.66);
    rect(wf, 1, 3, H - 2, glass); px(wf, 1, glassHi);
    rect(Math.round(W * 0.47), 1, wf - Math.round(W * 0.47), H - 2, rgb(base, 1.12));
    rect(Math.round(W * 0.43), 1, 1, H - 2, glass);
    rect(1, 1, Math.round(W * 0.4), H - 2, rgb(base, 0.45));
    for (let x = 2; x < W * 0.4; x += 3) rect(x, 2, 1, H - 4, rgb(base, 0.6));
  } else if (st === 'tractor') {
    // big black rear wheels, small cab over them, long bonnet with grille in front
    g.clearRect(0, 0, W + 2, H + 2);
    const tyre = 'rgb(24,24,26)', tread = 'rgb(52,52,56)';
    rect(0, 0, 7, 3, tyre); rect(0, H - 3, 7, 3, tyre); for (let x = 0; x < 7; x += 2) { px(x, 0, tread); px(x, H - 1, tread); }
    rect(W - 4, 1, 3, 2, tyre); rect(W - 4, H - 3, 3, 2, tyre);
    rect(1, 3, 7, H - 6, rgb(base, 0.8)); rect(2, 3, 5, H - 6, wreck ? glass : 'rgb(70,90,110)'); rect(3, 4, 3, H - 8, rgb(base, 1.05)); // cab
    rect(8, 3, W - 9, H - 6, rgb(base)); rect(8, (H / 2 | 0) - 1, W - 9, 2, rgb(base, 1.25)); // bonnet
    rect(W - 2, 3, 1, H - 6, 'rgb(40,40,40)'); px(10, 3, 'rgb(60,60,60)'); px(10, 2, 'rgb(80,80,80)'); // grille, exhaust
    if (!wreck) { px(W - 1, 3, 'rgb(255,250,215)'); px(W - 1, H - 4, 'rgb(255,250,215)'); }
  } else if (st === 'tank') {
    // hull and tracks (the turret is drawn separately so it can rotate)
    g.clearRect(0, 0, W + 2, H + 2);
    const tr = wreck ? 'rgb(22,20,20)' : 'rgb(38,40,34)', trL = wreck ? 'rgb(34,30,30)' : 'rgb(70,72,60)';
    rect(0, 0, W, 3, tr); rect(0, H - 3, W, 3, tr);
    for (let x = 0; x < W; x += 2) { rect(x, 0, 1, 3, trL); rect(x, H - 3, 1, 3, trL); }
    rect(1, 3, W - 2, H - 6, rgb(base, 0.8)); rect(2, 4, W - 4, H - 8, rgb(base));
    rect(W - 4, 4, 2, H - 8, rgb(base, 1.15)); rect(2, 4, 3, H - 8, rgb(base, 0.7)); // glacis, engine deck
    for (let y = 5; y < H - 5; y += 2) rect(3, y, 1, 1, rgb(base, 0.5));
    if (!wreck) { px(W - 2, 3, 'rgb(255,240,200)'); px(W - 2, H - 4, 'rgb(255,240,200)'); }
    for (let i = 0; i < W * H / 9; i++) { const x = (hash2(i, 7) * (W - 4)) | 0, y = 3 + ((hash2(7, i) * (H - 6)) | 0); if (hash2(i, 3) < 0.5) px(x + 2, y, rgb(base, hash2(i, 9) < 0.5 ? 0.6 : 1.3)); } // camo
  } else {
    // passenger cars: windshield f0..f1, roof r1..f0, rear window r0..r1
    const P = { sedan: [0.6, 0.2, 3], box: [0.57, 0.22, 3], hatch: [0.6, 0.08, 3], saab: [0.53, 0.12, 4], wagon: [0.62, 0.05, 3],
      suv: [0.64, 0.05, 3], ev: [0.56, 0.1, 4], classic: [0.58, 0.25, 3], epa: [0.57, 0.22, 3] }[st] || [0.6, 0.2, 3];
    const f0 = Math.round(W * P[0]), f1 = f0 + P[2];
    const r0 = Math.max(1, Math.round(W * P[1])), r1 = r0 + 2;
    rect(f0, 1, f1 - f0, H - 2, glass); px(f0 + 1, 1, glassHi); px(f0, 2, glassHi);
    rect(r0, 1, r1 - r0, H - 2, glass);
    rect(r1, 1, f0 - r1, H - 2, st === 'ev' && !wreck ? 'rgb(28,36,48)' : st === 'classic' && !wreck ? 'rgb(236,234,226)' : rgb(base, 1.1));
    if (st === 'ev' && !wreck) { px(r1 + 2, 2, glassHi); px(r1 + 3, 2, glassHi); }
    // side windows
    rect(r1, 0, f0 - r1, 1, glass); rect(r1, H - 1, f0 - r1, 1, glass);
    if ((st === 'wagon' || st === 'suv') && !wreck && key2 !== 'police') { rect(r1, 1, f0 - r1, 1, 'rgb(40,40,44)'); rect(r1, H - 2, f0 - r1, 1, 'rgb(40,40,44)'); } // roof rails
    if ((st === 'box' || st === 'classic' || st === 'epa') && !wreck) { rect(W - 1, 2, 1, H - 4, 'rgb(205,208,214)'); rect(0, 2, 1, H - 4, 'rgb(205,208,214)'); } // chrome bumpers
    if (st === 'box' && !wreck) { rect(W - 2, 2, 1, H - 4, 'rgb(30,30,34)'); } // grille
    if (st === 'epa' && !wreck) { rect(1, (H / 2 | 0) - 2, 3, 3, 'rgb(255,120,20)'); px(2, (H / 2 | 0) - 1, 'rgb(200,30,20)'); } // slow-vehicle triangle
    if (st === 'saab' && !wreck) { rect(1, H / 2 - 1 | 0, W - 2, 1, rgb(base, 1.35)); rect(0, 1, 1, H - 2, 'rgb(20,20,20)'); }
    if (key2 === 'taxi' && !wreck) { rect(((r1 + f0) / 2 | 0) - 1, (H / 2 | 0) - 1, 2, 2, 'rgb(250,250,240)'); }
    if (key2 === 'police' && !wreck) {
      rect(r1 + 1, 1, f0 - r1 - 2, H - 2, 'rgb(240,240,245)');
      rect(((r1 + f0) / 2 | 0) - 1, 1, 2, (H / 2 | 0) - 1, 'rgb(40,90,255)');
      rect(((r1 + f0) / 2 | 0) - 1, H / 2 | 0, 2, (H / 2 | 0) - 1, 'rgb(255,40,40)');
      rect(f1 + 1, 0, 1, H, 'rgb(30,60,170)'); rect(r0 - 1, 0, 1, H, 'rgb(30,60,170)');
      rect(1, 0, W - 2, 1, 'rgb(250,200,30)'); rect(1, H - 1, W - 2, 1, 'rgb(250,200,30)');
    }
    // mirrors
    px(f0 - 1, -1, rgb(base, 0.6)); px(f0 - 1, H, rgb(base, 0.6));
  }
  if (T.style === 'tractor' || T.style === 'tank') { /* lights drawn above */ }
  else if (!wreck) {
    px(W - 1, 1, 'rgb(255,250,215)'); px(W - 1, H - 2, 'rgb(255,250,215)');
    px(0, 1, 'rgb(190,25,25)'); px(0, H - 2, 'rgb(190,25,25)');
  } else {
    for (let i = 0; i < W * H / 5; i++) px((hash2(i, t) * W) | 0, (hash2(t, i) * H) | 0, hash2(i, i) < 0.5 ? 'rgb(60,50,44)' : 'rgb(14,12,12)');
  }
  const out = { img: cv, w: W, h: H };
  carCache.set(key, out);
  return out;
}

// --------------------------------------------------------------- pedestrians
const SKINS = [
  // shirt, pants/shoulders, hair
  ['#c23b3b', '#2c2c38', '#3a2516'], ['#3b6ec2', '#262626', '#e2c47a'], ['#e0e0e0', '#3d3d55', '#6b4423'],
  ['#2f8f4e', '#30302c', '#1c1c1c'], ['#d68a1a', '#3a2a20', '#a0522d'], ['#7a3fa0', '#202030', '#f0d090'],
  ['#1d1d22', '#40404a', '#c8c8c8'], ['#e86aa0', '#30303a', '#2a1a10'], ['#6b8e9e', '#3a3a3a', '#d9b26b'],
  ['#a7552c', '#22303a', '#111111'],
  ['#1b2e5c', '#1b2440', '#111a33'], // 10: police
];
const pedCache = new Map();
// frame: 0 stand, 1 step a, 2 step b, 3 dead
export function pedSprite(skin, frame, shirtOverride) {
  const key = skin + ':' + frame + ':' + (shirtOverride || '');
  if (pedCache.has(key)) return pedCache.get(key);
  const [shirt0, dark, hair] = SKINS[skin] || SKINS[0];
  const shirt = shirtOverride || shirt0;
  const cv = mk(9, 9), g = cv.getContext('2d');
  const r = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
  if (frame === 3) {
    r(2, 3, 5, 3, shirt); r(1, 1, 2, 2, dark); r(1, 6, 2, 2, dark); r(7, 3, 2, 3, '#e0b090'); r(7, 3, 2, 1, hair);
    r(6, 1, 1, 2, shirt); r(6, 6, 1, 2, shirt);
  } else {
    // facing +x : shoulders vertical, head in middle
    const sw = frame === 1 ? 1 : frame === 2 ? -1 : 0;
    // feet
    if (frame) { r(5 + sw, 3, 1, 1, dark); r(5 - sw, 5, 1, 1, dark); }
    r(3, 2, 3, 5, shirt);
    r(3, 2, 1, 5, dark);           // back shading
    // arms
    r(4 - sw, 1, 2, 1, shirt); r(4 + sw, 7, 2, 1, shirt);
    r(5 - sw, 1, 1, 1, '#e0b090'); r(5 + sw, 7, 1, 1, '#e0b090');
    // head
    r(4, 3, 2, 3, '#e0b090'); r(4, 3, 1, 3, hair); r(4, 3, 2, 1, hair); r(4, 5, 2, 1, hair);
    if (skin === 10) { r(4, 3, 2, 3, '#0d1630'); r(5, 4, 1, 1, '#ffd34a'); }
  }
  pedCache.set(key, cv);
  return cv;
}

// --------------------------------------------------------------- trees
const treeCache = new Map();
export function treeSprite(variant, snow) {
  const key = variant + ':' + (snow > 0.4 ? 1 : 0);
  if (treeCache.has(key)) return treeCache.get(key);
  const S = 22, cv = mk(S, S), g = cv.getContext('2d');
  const id = g.createImageData(S, S), d = id.data;
  const conifer = variant % 3 === 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = x - S / 2 + 0.5, dy = y - S / 2 + 0.5, r = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const R = conifer ? 8.5 + Math.cos(ang * 8) * 1.5 : 9 + hash2(x * 3 + variant, y * 7) * 1.6 - 0.8 + Math.sin(ang * 5 + variant) * 0.8;
    if (r > R) continue;
    const n = hash2(x + variant * 31, y);
    // light from top-left
    const lit = (-dx - dy) / (R * 1.4) + 0.5 - r / R * 0.35 + (n - 0.5) * 0.35;
    let c;
    if (conifer) c = lit > 0.7 ? [70, 120, 70] : lit > 0.35 ? [40, 88, 52] : [22, 56, 36];
    else c = lit > 0.75 ? [118, 160, 72] : lit > 0.45 ? [74, 128, 58] : lit > 0.2 ? [48, 96, 48] : [30, 66, 38];
    if (snow > 0.4 && lit > 0.45 - (n * 0.3)) c = [228 - n * 20, 234 - n * 20, 242 - n * 10];
    if (r > R - 1) c = c.map(v => v * 0.6);
    const i = (y * S + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
  }
  g.putImageData(id, 0, 0);
  treeCache.set(key, cv);
  return cv;
}

// small radial glow sprite used for lights (pre-rendered, cheap to draw)
const glowCache = new Map();
export function glowSprite(color, size = 64) {
  const key = color + size;
  if (glowCache.has(key)) return glowCache.get(key);
  const cv = mk(size, size), g = cv.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, color); gr.addColorStop(0.35, color.replace(/[\d.]+\)$/, m => (parseFloat(m) * 0.45) + ')'));
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  glowCache.set(key, cv);
  return cv;
}

// headlight cone sprite pointing +x
let coneCv = null;
export function coneSprite() {
  if (coneCv) return coneCv;
  const W = 128, H = 96; coneCv = mk(W, H); const g = coneCv.getContext('2d');
  const gr = g.createRadialGradient(0, H / 2, 0, 0, H / 2, W);
  gr.addColorStop(0, 'rgba(255,245,215,0.95)'); gr.addColorStop(0.5, 'rgba(255,240,200,0.4)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.beginPath(); g.moveTo(0, H / 2 - 4); g.lineTo(W, 0); g.lineTo(W, H); g.lineTo(0, H / 2 + 4); g.closePath(); g.fill();
  return coneCv;
}

// ---- weapon / pickup icons: 7x7 glyphs ('#' = icon colour, '+' = white highlight)
const GLYPHS = [
  ['.......', '..##...', '.####..', '.#####.', '.#####.', '..###..', '.......'], // fists
  ['.......', '.#####.', '.#####.', '...#...', '...##..', '.......', '.......'], // pistol
  ['.......', '#######', '.######', '..#.#..', '..#....', '.......', '.......'], // machine gun
  ['.......', '#######', '#######', '....##.', '.....#.', '.......', '.......'], // shotgun
  ['...#...', '..##...', '.##....', '#####..', '...##..', '...#...', '..#....'], // electro
  ['.....+.', '....##.', '.####+#', '##..##.', '##...+.', '.......', '.......'], // flamethrower
  ['.......', '##.....', '#######', '#######', '##.....', '.......', '.......'], // rocket
  ['...+...', '..###..', '.#####.', '.#####.', '.#####.', '..###..', '.......'], // grenade
  ['...+...', '...#...', '..###..', '..###..', '.#####.', '.#####.', '.......'], // molotov
  ['.......', '..###..', '..###..', '#######', '..###..', '..###..', '.......'], // health
  ['.......', '#######', '#######', '.#####.', '.#####.', '..###..', '...#...'], // armour
];
const _pick = new Map();
export function pickupSprite(k, col) {
  const key = k + col; let c = _pick.get(key); if (c) return c;
  const S = 11; c = mk(S, S); const g = c.getContext('2d');
  g.fillStyle = '#0d0f18'; g.fillRect(0, 0, S, S);
  g.fillStyle = col; g.fillRect(0, 0, S, 1); g.fillRect(0, S - 1, S, 1); g.fillRect(0, 0, 1, S); g.fillRect(S - 1, 0, 1, S);
  const gl = GLYPHS[k] || GLYPHS[1];
  for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
    const ch = gl[y][x]; if (ch === '.') continue;
    g.fillStyle = ch === '+' ? '#fff' : col; g.fillRect(x + 2, y + 2, 1, 1);
  }
  _pick.set(key, c); return c;
}
export function drawGlyph(g, k, col, x0, y0, px) {
  const gl = GLYPHS[k] || GLYPHS[1];
  for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
    const ch = gl[y][x]; if (ch === '.') continue;
    g.fillStyle = ch === '+' ? '#fff' : col; g.fillRect(x0 + x * px, y0 + y * px, px, px);
  }
}

// Underside of a car (rolled onto its roof): chassis, exhaust and four tyres.
const underCache = new Map();
export function underSprite(t) {
  if (underCache.has(t)) return underCache.get(t);
  const T = CAR_TYPES[t], W = Math.round(T.len * PPM), H = Math.round(T.wid * PPM);
  const cv = mk(W + 2, H + 2), g = cv.getContext('2d');
  const r = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x + 1, y + 1, w, h); };
  r(0, 1, W, H - 2, '#2a2b30'); r(1, 0, W - 2, H, '#2a2b30');
  r(2, Math.floor(H / 2) - 1, W - 4, 2, '#45474e'); // drive shaft
  r(1, 2, W - 2, 1, '#38393f'); r(1, H - 3, W - 2, 1, '#38393f');
  r(0, Math.floor(H / 2) - 1, 2, 1, '#777'); // exhaust
  for (const x of [2, W - 5]) for (const y of [0, H - 2]) r(x, y, 3, 2, '#0c0c0e');
  const s = { img: cv, w: W, h: H };
  underCache.set(t, s); return s;
}
