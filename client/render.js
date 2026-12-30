// Pixel-art renderer: chunked ground, extruded 3D buildings, lighting, bloom, particles, weather.
import { MAT, CAR_TYPES, clamp, lerp, hash2, angDiff } from '../shared/constants.js';
import { PPM, carWindows, carSprite, pedSprite, treeSprite, glowSprite, coneSprite, pickupSprite, underSprite } from './sprites.js';
import { PICKUP_COLORS } from '../shared/weapons.js';
import { PROP, FENCE_LEN } from '../shared/props.js';
import { SHOP_COLORS, SHOP_LABEL, CAR_WEAPONS } from '../shared/shops.js';

const CH = 32;            // chunk size (m)
const CPX = CH * PPM;     // chunk size (px)
// tyre mark colours: skids, snow tracks, bloody tracks, faint rolling rubber, ruts in soft ground
const TRACK_INK = { skid: 'rgba(14,14,16,0.45)', track: 'rgba(110,116,128,0.55)', btrack: 'rgba(120,8,10,0.6)', tread: 'rgba(12,12,14,0.13)', rut: 'rgba(52,38,22,0.42)' };
const FACADES = [[196, 160, 96], [176, 92, 64], [214, 204, 180], [150, 146, 140], [188, 120, 80], [226, 196, 130], [130, 128, 134], [206, 176, 150], [120, 70, 56], [232, 226, 210]];
const NEON = ['#ff3fd0', '#36f0ff', '#ffe040', '#7cff4a', '#ff6a2a', '#a070ff'];

function hx(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function vnoise(x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = ihash(x0, y0), b = ihash(x0 + 1, y0), c = ihash(x0, y0 + 1), d = ihash(x0 + 1, y0 + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
function ihash(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

// ambient light keyframes for a Västerås midsummer day (sunrise ~3:45, sunset ~22:00, light nights)
const AMB = [[0, [70, 78, 132]], [2.6, [84, 86, 140]], [3.6, [214, 150, 132]], [4.8, [240, 226, 212]], [7, [252, 246, 232]],
  [19, [255, 246, 228]], [21.2, [255, 184, 128]], [22.2, [176, 120, 150]], [23.2, [92, 92, 146]], [24, [70, 78, 132]]];
export function ambientAt(h) {
  for (let i = 0; i < AMB.length - 1; i++) {
    const [h0, c0] = AMB[i], [h1, c1] = AMB[i + 1];
    if (h >= h0 && h <= h1) { const t = (h - h0) / (h1 - h0); return c0.map((v, k) => lerp(v, c1[k], t)); }
  }
  return AMB[0][1];
}

export class Renderer {
  constructor(screen, map) {
    this.screen = screen; this.sctx = screen.getContext('2d');
    this.map = map;
    this.low = mk(16, 16); this.ctx = this.low.getContext('2d');
    this.light = mk(16, 16); this.lctx = this.light.getContext('2d');
    this.shadow = mk(16, 16); this.shctx = this.shadow.getContext('2d');
    this.glow = mk(8, 8); this.gctx = this.glow.getContext('2d');
    this.glowB = mk(8, 8); this.gbctx = this.glowB.getContext('2d');
    this.chunks = new Map();
    this.decals = new Map(); // chunk key -> [decal]
    this.parts = [];
    this.wx = [];            // weather particles
    this.frame = 0;
    this.flash = 0; this.shake = 0; this.popups = [];
    this.groundVer = '';
    this._buildRailIndex();
    this._fogTex = this._makeFog();
    this._roofTex = this._makeRoofTex();
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth, h = window.innerHeight;
    this.screen.width = Math.round(w * dpr); this.screen.height = Math.round(h * dpr);
    this.screen.style.width = w + 'px'; this.screen.style.height = h + 'px';
    this.scale = Math.max(2, Math.round(this.screen.height / 330));
    this.W = Math.ceil(this.screen.width / this.scale); this.H = Math.ceil(this.screen.height / this.scale);
    for (const c of [this.low, this.light, this.shadow]) { c.width = this.W; c.height = this.H; }
    this.glow.width = this.glowB.width = Math.ceil(this.W / 2); this.glow.height = this.glowB.height = Math.ceil(this.H / 2);
    this.dpr = dpr;
  }

  // ------------------------------------------------------------ ground
  setGroundState(snow, wet) {
    const v = Math.round(snow * 5) + '|' + (wet ? 1 : 0);
    if (v !== this.groundVer) { this.groundVer = v; this.snowQ = Math.round(snow * 5) / 5; this.wet = wet; }
  }

  _buildRailIndex() {
    this.railIdx = new Map();
    this.map.rails.forEach((p, i) => {
      for (let k = 0; k < p.length; k += 2) {
        const key = Math.floor(p[k] / CH) + ',' + Math.floor(p[k + 1] / CH);
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
          const kk = (Math.floor(p[k] / CH) + ox) + ',' + (Math.floor(p[k + 1] / CH) + oy);
          let a = this.railIdx.get(kk); if (!a) this.railIdx.set(kk, a = new Set()); a.add(i);
        }
      }
    });
  }

  _chunk(cx, cy, budget) {
    const key = cx + ',' + cy;
    let c = this.chunks.get(key);
    if (c && (c.ver === this.groundVer || budget.n <= 0)) { c.used = this.frame; return c.cv; }
    if (!c && budget.n <= 0) return null;
    budget.n--;
    if (!c) { c = { cv: mk(CPX, CPX), ver: '', used: 0 }; this.chunks.set(key, c); }
    this._paintChunk(c.cv, cx, cy);
    c.ver = this.groundVer; c.used = this.frame;
    const ds = this.decals.get(key);
    if (ds) { const g = c.cv.getContext('2d'); for (const d of ds) this._paintDecal(g, d, cx, cy); }
    if (this.chunks.size > 260) { // evict LRU
      let old = null; for (const [k, v] of this.chunks) if (!old || v.used < old[1].used) old = [k, v];
      if (old) this.chunks.delete(old[0]);
    }
    return c.cv;
  }

  _paintChunk(cv, cx, cy) {
    const g = cv.getContext('2d');
    const img = g.createImageData(CPX, CPX), d = img.data;
    const m = this.map, snow = this.snowQ, wet = this.wet;
    const ox = cx * CPX, oy = cy * CPX;
    // terrain: elevation + relief shading on a 2 m lattice, interpolated per pixel
    const EN = CH / 2 + 1, ev = new Float32Array(EN * EN), shv = new Float32Array(EN * EN);
    for (let b = 0; b < EN; b++) for (let a = 0; a < EN; a++) {
      const wx = cx * CH + a * 2, wy = cy * CH + b * 2, e = m.elev(wx, wy), [sx, sy] = m.slope(wx, wy);
      ev[b * EN + a] = e; shv[b * EN + a] = clamp(1 + (sx + sy) * 4.5, 0.8, 1.2) * (0.95 + clamp(e / 55, 0, 1) * 0.1);
    }
    const lat = (arr, i, j) => {
      const fx = i / (2 * PPM), fy = j / (2 * PPM), a = fx | 0, b = fy | 0, tx = fx - a, ty = fy - b, o = b * EN + a;
      return (arr[o] * (1 - tx) + arr[o + 1] * tx) * (1 - ty) + (arr[o + EN] * (1 - tx) + arr[o + EN + 1] * tx) * ty;
    };
    const prevRow = new Int16Array(CPX + 1);
    for (let j = 0; j < CPX; j++) {
      const wy = oy + j, cyl = wy >> 1;
      for (let i = 0; i < CPX; i++) {
        const wx = ox + i, cxl = wx >> 1;
        const mat = m.matCell(cxl, cyl);
        const n = ihash(wx, wy);
        let r, gg, b, snowK = 1, wetK = 0;
        switch (mat) {
          case MAT.GRASS: {
            // meadow: broad lush/dry patches, finer clumps, blade tufts and clover specks
            const pa = vnoise(wx / 44, wy / 44), pb = vnoise(wx / 11, wy / 11), v = (n - 0.5) * 12 + (pb - 0.5) * 14;
            r = 58 + pa * 34 + v; gg = 98 + pa * 14 + v; b = 46 + pa * 10 + v * 0.5;
            if (n > 0.9) { const t = ihash(wx, wy + 1); if (t > 0.5) { r *= 0.72; gg *= 0.8; b *= 0.72; } else { r += 14; gg += 20; b += 6; } }
            else if (n < 0.004 && pb > 0.6) { r = 150; gg = 164; b = 96; }
            break;
          }
          case MAT.PARK: {
            // mown lawn: soft 2 m stripes, a little patchiness, flowers
            const st = ((((wx + wy * 0.25) / 8) | 0) & 1) ? 7 : -5, pa = vnoise(wx / 36, wy / 36), v = (n - 0.5) * 10 + (pa - 0.5) * 16;
            r = 56 + v + st * 0.4; gg = 116 + v + st; b = 56 + v * 0.5;
            if (n > 0.992 && snow < 0.3) { r = 230; gg = n > 0.996 ? 90 : 210; b = 120; }
            else if (n > 0.94) { r *= 0.8; gg *= 0.86; b *= 0.8; }
            break;
          }
          case MAT.FOREST: {
            // forest floor: dark needle beds, moss, leaf litter, ferns and the odd stone
            const pa = vnoise(wx / 18, wy / 18), pb = vnoise(wx / 6 + 50, wy / 6), v = (n - 0.5) * 18;
            r = 32 + v + pa * 14; gg = 62 + v + pa * 18 - pb * 6; b = 38 + v * 0.4;
            if (pb > 0.68) { r += 34; gg += 10; b -= 6; }        // brown leaf litter
            else if (pa < 0.3) { r -= 8; gg -= 10; b -= 6; }      // deep shade
            if (n > 0.965) { r = 70 + v; gg = 116 + v; b = 50; }   // fern / moss tip
            else if (n < 0.006) { r = gg = 118; b = 112; }          // stone
            break;
          }
          case MAT.PITCH: { const s = ((wy / 12) | 0) % 2; r = s ? 70 : 62; gg = s ? 132 : 120; b = s ? 62 : 56; r += (n - 0.5) * 6; gg += (n - 0.5) * 8; if ((wx % 64 === 0) || (wy % 96 === 0)) { r = gg = b = 230; } break; }
          case MAT.ROAD: {
            // asphalt: aggregate speckle, worn/new patches, repair squares, cracks and oil
            const pa = vnoise(wx / 30, wy / 30), v = (n - 0.5) * 10 + (pa - 0.5) * 10;
            r = 62 + v; gg = 63 + v; b = 68 + v;
            if (n > 0.95) { r += 16; gg += 16; b += 14; } else if (n < 0.04) { r -= 10; gg -= 10; b -= 8; }
            const pc = ihash((wx / 22) | 0, (wy / 14) | 0);
            if (pc < 0.05) { r -= 12; gg -= 12; b -= 10; }        // fresh repair patch
            const cr = vnoise(wx / 26 + 300, wy / 26), cr2 = vnoise(wx / 13, wy / 13 + 300);
            if (Math.abs(cr - 0.5) < 0.012 && pa > 0.5 || Math.abs(cr2 - 0.5) < 0.01 && pa > 0.72) { r -= 22; gg -= 22; b -= 20; }
            if (ihash((wx / 10) | 0, ((wy / 10) | 0) + 77) < 0.012 && vnoise(wx / 3, wy / 3) > 0.45) { r -= 16; gg -= 16; b -= 12; }
            snowK = 0.5; wetK = 1; break;
          }
          case MAT.MARK: r = 220 + n * 12; gg = 216 + n * 12; b = 196 + n * 10; if (n < 0.08) { r -= 40; gg -= 40; b -= 40; } snowK = 0.5; wetK = 0.6; break;
          case MAT.CROSSING: r = 228 + n * 8; gg = 228 + n * 8; b = 222 + n * 8; if (n < 0.06) { r -= 36; gg -= 36; b -= 36; } snowK = 0.5; wetK = 0.6; break;
          case MAT.CURB: r = 150 + n * 16; gg = 150 + n * 16; b = 146 + n * 14; snowK = 0.8; wetK = 0.7; break;
          case MAT.SIDEWALK: {
            // 2 m concrete slabs: joints, bevel highlight, per-slab tone, the odd cracked slab
            const lx = wx & 7, ly = wy & 7, sh = ihash(wx >> 3, wy >> 3);
            if (lx === 0 || ly === 0) { r = 118; gg = 116; b = 112; }
            else {
              const v = (n - 0.5) * 8 + (sh - 0.5) * 12; r = 160 + v; gg = 158 + v; b = 152 + v;
              if (lx === 1 || ly === 1) { r += 8; gg += 8; b += 8; } else if (lx === 7 || ly === 7) { r -= 8; gg -= 8; b -= 8; }
              if (sh > 0.93 && (lx === ly || lx + ly === 8)) { r -= 34; gg -= 34; b -= 32; }
              if (n < 0.01) { r -= 26; gg -= 26; b -= 24; }
            }
            snowK = 0.85; wetK = 0.8; break;
          }
          case MAT.PLAZA: {
            // cobbles: offset rounded setts with bright tops
            const row = (wy / 3) | 0, off = (row % 2) * 2, lx = (wx + off) & 3, ly = wy % 3;
            if (ly === 0 || lx === 0) { r = 92; gg = 86; b = 82; }
            else {
              const bh = ihash((wx + off) >> 2, row); r = 146 + bh * 30; gg = 134 + bh * 24; b = 122 + bh * 20;
              if (ly === 1 && lx === 1) { r += 16; gg += 14; b += 12; } else if (ly === 2 && lx === 3) { r -= 14; gg -= 14; b -= 12; }
            }
            snowK = 0.85; wetK = 0.8; break;
          }
          case MAT.PAVING: { const lx = wx % 6, ly = wy % 6; if (lx === 0 || ly === 0) { r = 112; gg = 112; b = 110; } else { const v = (ihash(wx / 6 | 0, wy / 6 | 0) - 0.5) * 16 + (n - 0.5) * 6; r = 152 + v; gg = 150 + v; b = 146 + v; if (lx === 1 || ly === 1) { r += 7; gg += 7; b += 7; } } snowK = 0.85; wetK = 0.8; break; }
          case MAT.FOOTWAY: { const v = (n - 0.5) * 24 + (vnoise(wx / 10, wy / 10) - 0.5) * 16; r = 170 + v; gg = 157 + v; b = 128 + v; if (n > 0.96) { r -= 40; gg -= 40; b -= 36; } snowK = 0.9; break; }
          case MAT.CYCLEWAY: { const v = (n - 0.5) * 10 + (vnoise(wx / 24, wy / 24) - 0.5) * 8; r = 108 + v; gg = 82 + v; b = 84 + v; if (n > 0.96) { r += 14; gg += 12; b += 12; } snowK = 0.75; wetK = 1; break; }
          case MAT.WATER: {
            // dark green-blue lake/river water: depth tint, soft wind ripples, rare glints
            const pa = vnoise(wx / 50, wy / 50), v = (n - 0.5) * 4 + (pa - 0.5) * 12;
            r = 30 + v; gg = 62 + v; b = 92 + v;
            const w = Math.sin(wx * 0.17 + wy * 0.06 + vnoise(wx / 18, wy / 18) * 8);
            if (w > 0.94 && ((wy >> 1) & 1) && n > 0.3) { r += 12; gg += 16; b += 18; } else if (w < -0.9) { r -= 4; gg -= 4; b -= 3; }
            if (n > 0.9985) { r = 140; gg = 170; b = 190; }
            snowK = 0; break;
          }
          case MAT.BUILDING: r = 44; gg = 42; b = 46; snowK = 0; break;
          case MAT.RAIL: { const v = (n - 0.5) * 30; r = 100 + v; gg = 90 + v; b = 80 + v; snowK = 0.7; break; }
          case MAT.DIRT: { const v = (n - 0.5) * 20 + (vnoise(wx / 14, wy / 14) - 0.5) * 22; r = 122 + v; gg = 96 + v; b = 68 + v; if (n > 0.97) { r = 150; gg = 142; b = 128; } else if (n < 0.03) { r -= 26; gg -= 24; b -= 18; } break; }
          case MAT.SAND: { const v = (n - 0.5) * 12, rip = Math.sin(wx * 0.5 + vnoise(wx / 20, wy / 20) * 8 + wy * 0.12) > 0.75 ? -12 : 0; r = 212 + v + rip; gg = 192 + v + rip; b = 142 + v + rip * 0.6; break; }
          default: r = 255; gg = 0; b = 255;
        }
        // contact shadow at building walls, outlines between materials
        if (mat !== MAT.BUILDING) {
          const up = m.matCell(cxl, cyl - 1), lf = m.matCell(cxl - 1, cyl), dn = m.matCell(cxl, cyl + 1), rt = m.matCell(cxl + 1, cyl);
          if (up === MAT.BUILDING || lf === MAT.BUILDING || dn === MAT.BUILDING || rt === MAT.BUILDING) { r *= 0.68; gg *= 0.68; b *= 0.72; }
          else if (mat === MAT.WATER && ((j & 1) === 0 && up !== MAT.WATER || (i & 1) === 0 && lf !== MAT.WATER)) { r = 70; gg = 104; b = 140; }
          else if (((j & 1) === 0 && up !== mat && up !== MAT.MARK && mat !== MAT.MARK) || ((i & 1) === 0 && lf !== mat && lf !== MAT.MARK && mat !== MAT.MARK)) { r *= 0.85; gg *= 0.85; b *= 0.85; }
        }
        // snow cover (patchy) and ice on water edges
        if (snow > 0 && snowK > 0) {
          const patch = vnoise(wx / 28, wy / 28) * 0.62 + vnoise(wx / 7, wy / 7) * 0.26 + n * 0.12;
          if (patch < snow * snowK * 1.05) {
            const s = mat === MAT.ROAD || mat === MAT.MARK || mat === MAT.CROSSING || mat === MAT.CYCLEWAY;
            if (s && patch > snow * snowK * 0.55) { r = 176 + n * 10; gg = 180 + n * 10; b = 190 + n * 8; }
            else { r = 222 + n * 18; gg = 228 + n * 16; b = 238 + n * 12; }
            wetK = 0;
          }
        } else if (snow > 0.5 && mat === MAT.WATER) {
          const near = m.matCell(cxl + 2, cyl) !== MAT.WATER || m.matCell(cxl - 2, cyl) !== MAT.WATER || m.matCell(cxl, cyl + 2) !== MAT.WATER || m.matCell(cxl, cyl - 2) !== MAT.WATER;
          if (near) { r = 182 + n * 20; gg = 202 + n * 16; b = 218 + n * 10; }
        }
        if (wet && wetK) {
          r *= 1 - 0.32 * wetK; gg *= 1 - 0.3 * wetK; b *= 1 - 0.22 * wetK;
          if (ihash(wx >> 3, (wy >> 3) + 999) < 0.12 * wetK && ihash(wx >> 1, wy >> 1) < 0.85) { r = 38; gg = 46; b = 64; }
        }
        // relief shading and contour lines every 2.5 m on open ground (bold every 10 m)
        if (mat !== MAT.WATER) {
          const sh = lat(shv, i, j); r *= sh; gg *= sh; b *= sh;
          const band = Math.floor(lat(ev, i, j) / 2.5);
          if (i > 0 && j > 0 && (band !== prevRow[i] || band !== prevRow[CPX]) && (mat === MAT.GRASS || mat === MAT.PARK || mat === MAT.FOREST || mat === MAT.DIRT || mat === MAT.PITCH)) {
            const kk = Math.max(band, prevRow[i], prevRow[CPX]) % 4 === 0 ? 0.8 : 0.9; r *= kk; gg *= kk; b *= kk;
          }
          prevRow[i] = band; prevRow[CPX] = band;
        }
        const k = (j * CPX + i) * 4; d[k] = r; d[k + 1] = gg; d[k + 2] = b; d[k + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    // rails
    const rails = this.railIdx.get(cx + ',' + cy);
    if (rails) {
      g.save(); g.translate(-cx * CPX, -cy * CPX); g.lineWidth = 1;
      for (const ri of rails) {
        const p = this.map.rails[ri];
        for (let k = 0; k + 3 < p.length; k += 2) {
          const ax = p[k] * PPM, ay = p[k + 1] * PPM, bx = p[k + 2] * PPM, by = p[k + 3] * PPM;
          const L = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / L, ny = (bx - ax) / L;
          g.strokeStyle = 'rgb(74,58,46)';
          for (let t = 0; t < L; t += 3) { const x = ax + (bx - ax) * t / L, y = ay + (by - ay) * t / L; g.beginPath(); g.moveTo(x - nx * 5, y - ny * 5); g.lineTo(x + nx * 5, y + ny * 5); g.stroke(); }
          g.strokeStyle = 'rgb(168,168,178)';
          for (const s of [-3, 3]) { g.beginPath(); g.moveTo(ax + nx * s, ay + ny * s); g.lineTo(bx + nx * s, by + ny * s); g.stroke(); }
        }
      }
      g.restore();
    }
  }

  addDecal(d) {
    const cx = Math.floor(d.x / CH), cy = Math.floor(d.y / CH);
    const keys = new Set([cx + ',' + cy]);
    const R = d.r || 3; // decals near chunk borders go to neighbours too
    for (const [ox, oy] of [[R, 0], [-R, 0], [0, R], [0, -R]]) keys.add(Math.floor((d.x + ox) / CH) + ',' + Math.floor((d.y + oy) / CH));
    for (const key of keys) {
      let a = this.decals.get(key); if (!a) this.decals.set(key, a = []);
      a.push(d); if (a.length > 400) a.splice(0, 100);
      const c = this.chunks.get(key);
      if (c) { const [kx, ky] = key.split(',').map(Number); this._paintDecal(c.cv.getContext('2d'), d, kx, ky); }
    }
  }

  _paintDecal(g, d, cx, cy) {
    const ox = cx * CPX, oy = cy * CPX;
    if (d.k === 'skid' || d.k === 'track' || d.k === 'btrack' || d.k === 'tread' || d.k === 'rut') {
      g.strokeStyle = TRACK_INK[d.k];
      g.lineWidth = d.k === 'rut' ? 2 : 1; g.beginPath();
      g.moveTo(Math.round(d.x0 * PPM - ox) + 0.5, Math.round(d.y0 * PPM - oy) + 0.5); g.lineTo(Math.round(d.x * PPM - ox) + 0.5, Math.round(d.y * PPM - oy) + 0.5); g.stroke();
    } else if (d.k === 'blood') {
      for (let i = 0; i < 26; i++) {
        const a = hash2(d.s, i) * 6.283, r = hash2(i, d.s) * (d.r || 1.1) * PPM;
        g.fillStyle = i % 3 ? 'rgb(120,8,12)' : 'rgb(160,16,20)';
        g.fillRect(Math.round(d.x * PPM - ox + Math.cos(a) * r), Math.round(d.y * PPM - oy + Math.sin(a) * r), 1 + (i % 2), 1 + (i % 2));
      }
    } else if (d.k === 'scorch') {
      for (let i = 0; i < 90; i++) {
        const a = hash2(d.s, i) * 6.283, r = Math.sqrt(hash2(i, d.s)) * 4 * PPM;
        g.fillStyle = `rgba(10,8,8,${0.75 - r / (4 * PPM) * 0.6})`;
        g.fillRect(Math.round(d.x * PPM - ox + Math.cos(a) * r), Math.round(d.y * PPM - oy + Math.sin(a) * r), 2, 2);
      }
    } else if (d.k === 'litter') {
      const cols = ['#d8d0b0', '#c0c8d0', '#8a6a4a', '#b03030', '#3a6a9a'];
      for (let i = 0; i < 16; i++) { const a = hash2(d.s, i) * 6.283, r = hash2(i, d.s) * 2.2 * PPM; g.fillStyle = cols[i % cols.length]; g.fillRect(Math.round(d.x * PPM - ox + Math.cos(a) * r), Math.round(d.y * PPM - oy + Math.sin(a) * r), 1, 1); }
    } else if (d.k === 'foot') {
      g.fillStyle = 'rgba(120,126,140,0.6)'; g.fillRect(Math.round(d.x * PPM - ox), Math.round(d.y * PPM - oy), 1, 1);
    }
  }

  _makeRoofTex() {
    const out = [];
    for (let t = 0; t < 4; t++) {
      const S = 32, cv = mk(S, S), g = cv.getContext('2d');
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const n = ihash(x + t * 50, y);
        let a = 0, light = false;
        if (t === 0) { if (n < 0.18) a = 0.22; else if (n > 0.88) { a = 0.16; light = true; } }                 // gravel flat roof
        else if (t === 1) { if (x % 4 === 0) a = 0.32; else if (x % 4 === 1) { a = 0.14; light = true; } }      // standing-seam metal
        else if (t === 2) { const off = ((y / 3) | 0) % 2 * 2; if (y % 3 === 0) a = 0.3; else if ((x + off) % 4 === 0) a = 0.18; else if (n > 0.8) { a = 0.1; light = true; } } // tiles
        else { if (x % 16 === 0 || y % 16 === 0) a = 0.28; else if (n < 0.1) a = 0.12; }                         // membrane panels
        if (a) { g.fillStyle = light ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`; g.fillRect(x, y, 1, 1); }
      }
      out.push(cv);
    }
    return out;
  }

  _makeFog() {
    const S = 128, cv = mk(S, S), g = cv.getContext('2d'), img = g.createImageData(S, S);
    const oct = (x, y, f) => { // tiling value noise
      const x0 = Math.floor(x), y0 = Math.floor(y), tx = x - x0, ty = y - y0;
      const h = (a, b) => ihash(((a % f) + f) % f, ((b % f) + f) % f);
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      return lerp(lerp(h(x0, y0), h(x0 + 1, y0), sx), lerp(h(x0, y0 + 1), h(x0 + 1, y0 + 1), sx), sy);
    };
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const v = oct(x / 32, y / 32, 4) * 0.55 + oct(x / 16, y / 16, 8) * 0.3 + oct(x / 8, y / 8, 16) * 0.15;
      const i = (y * S + x) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = 255; img.data[i + 3] = clamp((v - 0.35) * 2.2, 0, 1) * 255;
    }
    g.putImageData(img, 0, 0);
    return cv;
  }

  // ------------------------------------------------------------ particles
  spawn(p) { if (this.parts.length < 1500) this.parts.push(p); }
  // spray of blood thrown in the car's direction of travel
  gore(x, y, vx, vy) {
    const sp = Math.hypot(vx, vy) || 1;
    for (let i = 0; i < 26; i++) {
      const k = 0.4 + Math.random() * 0.9, a = Math.atan2(vy, vx) + (Math.random() - 0.5) * 1.1;
      this.spawn({ k: 'blood', x, y, z: 0.7, vx: Math.cos(a) * sp * k, vy: Math.sin(a) * sp * k, vz: 1 + Math.random() * 4, life: 0.7, max: 0.7 });
    }
    for (let i = 1; i <= 3; i++) this.addDecal({ k: 'blood', x: x + vx / sp * i * 1.6, y: y + vy / sp * i * 1.6, s: Math.random() * 1e4 | 0, r: 0.9 });
    this.shake = Math.max(this.shake, 0.2);
  }
  popup(x, y, text, col) { this.popups.push({ x, y, text, col, t: 0 }); if (this.popups.length > 30) this.popups.shift(); }
  smoke(x, y, dark = false) { this.spawn({ k: 'smoke', x, y, z: 1, vx: (Math.random() - 0.5) * 0.6, vy: (Math.random() - 0.5) * 0.6, vz: 1.5, life: 2.2, max: 2.2, s: 0.5, dark }); }
  fire(x, y) { this.spawn({ k: 'fire', x: x + (Math.random() - 0.5) * 1.6, y: y + (Math.random() - 0.5) * 1.6, z: 0.5, vx: (Math.random() - 0.5), vy: (Math.random() - 0.5), vz: 2.5, life: 0.6, max: 0.6 }); }
  sparks(x, y, n = 6, col = '#ffd860') { for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, s = 3 + Math.random() * 8; this.spawn({ k: 'spark', x, y, z: 0.6, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: Math.random() * 4, life: 0.3 + Math.random() * 0.3, max: 0.6, col }); } }
  blood(x, y, n = 10) { for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, s = 1 + Math.random() * 4; this.spawn({ k: 'blood', x, y, z: 0.6, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: Math.random() * 3, life: 0.6, max: 0.6 }); } this.addDecal({ k: 'blood', x, y, s: Math.random() * 1e4 | 0, r: 1.2 }); }
  splash(x, y) { for (let i = 0; i < 14; i++) { const a = Math.random() * 6.28, s = 1 + Math.random() * 3; this.spawn({ k: 'splash', x, y, z: 0.2, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: 2 + Math.random() * 3, life: 0.8, max: 0.8 }); } }
  muzzle(x, y, a) { this.spawn({ k: 'muzzle', x: x + Math.cos(a) * 0.7, y: y + Math.sin(a) * 0.7, z: 1, vx: 0, vy: 0, vz: 0, life: 0.06, max: 0.06 }); }
  // A jet of fire: fast tongues that slow down and spread out towards the end of the range.
  // bvx / bvy: the shooter's own velocity (flaming out of a moving car).
  flame(x, y, a, range = 15, bvx = 0, bvy = 0) {
    for (let i = 0; i < 5; i++) {
      const aa = a + (Math.random() - 0.5) * 0.32, sp = range * (1.25 + Math.random() * 0.7), life = 0.5 + Math.random() * 0.25;
      this.spawn({ k: 'fire', x: x + Math.cos(a) * 0.8, y: y + Math.sin(a) * 0.8, z: 0.8, vx: Math.cos(aa) * sp + bvx, vy: Math.sin(aa) * sp + bvy, vz: 0.5, life, max: life, drag: 1 });
    }
  }
  // A window blown out: glittering shards thrown along the shot, carried with the car.
  glass(x, y, a, bvx = 0, bvy = 0) {
    const cols = ['#e8fbff', '#bfeaff', '#9fd8ff', '#ffffff', '#cfe8f0'];
    for (let i = 0; i < 22; i++) {
      const aa = a + (Math.random() - 0.5) * 1.6, s = 2 + Math.random() * 7;
      this.spawn({ k: 'debris', x, y, z: 1.1, vx: Math.cos(aa) * s + bvx * 0.8, vy: Math.sin(aa) * s + bvy * 0.8, vz: 1 + Math.random() * 3, life: 0.5 + Math.random() * 0.7, max: 1.2, col: cols[i % cols.length] });
    }
    for (let i = 0; i < 4; i++) this.spawn({ k: 'muzzle', x: x + (Math.random() - 0.5) * 0.8, y: y + (Math.random() - 0.5) * 0.8, z: 1, vx: bvx, vy: bvy, vz: 0, life: 0.06, max: 0.06 });
  }
  debris(x, y, n, cols) { for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, s = 2 + Math.random() * 6; this.spawn({ k: 'debris', x, y, z: 0.8, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: 2 + Math.random() * 4, life: 1 + Math.random(), max: 2, col: cols[i % cols.length] }); } }
  bolt(x, y, x1, y1) { this.spawn({ k: 'bolt', x, y, x1, y1, z: 0, vx: 0, vy: 0, vz: 0, life: 0.12, max: 0.12 }); }
  tracer(x, y, a, d) { this.spawn({ k: 'tracer', x, y, a, d, z: 1, vx: 0, vy: 0, vz: 0, life: 0.08, max: 0.08 }); }
  explosion(x, y) {
    this.spawn({ k: 'boom', x, y, z: 0, vx: 0, vy: 0, vz: 0, life: 0.7, max: 0.7 });
    for (let i = 0; i < 40; i++) { const a = Math.random() * 6.28, s = 4 + Math.random() * 12; this.spawn({ k: 'fire', x, y, z: 1, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: 2 + Math.random() * 6, life: 0.5 + Math.random() * 0.6, max: 1.1 }); }
    for (let i = 0; i < 18; i++) this.spawn({ k: 'smoke', x: x + (Math.random() - 0.5) * 4, y: y + (Math.random() - 0.5) * 4, z: 1, vx: (Math.random() - 0.5) * 3, vy: (Math.random() - 0.5) * 3, vz: 2, life: 3 + Math.random() * 2, max: 5, s: 1.4, dark: true });
    for (let i = 0; i < 14; i++) { const a = Math.random() * 6.28, s = 6 + Math.random() * 10; this.spawn({ k: 'debris', x, y, z: 1, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: 4 + Math.random() * 6, life: 1.4, max: 1.4 }); }
    this.addDecal({ k: 'scorch', x, y, s: Math.random() * 1e4 | 0, r: 4 });
    this.shake = Math.max(this.shake, 1);
  }

  _updateParts(dt) {
    const out = [];
    for (const p of this.parts) {
      p.life -= dt; if (p.life <= 0) { if (p.k === 'blood' && Math.random() < 0.3) this.addDecal({ k: 'blood', x: p.x, y: p.y, s: Math.random() * 1e4 | 0, r: 0.3 }); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.k === 'smoke') { p.vx *= 0.98; p.vy *= 0.98; p.vx += (this.wind || 0) * dt; }
      else if (p.drag) { p.vx *= 1 - 3 * dt; p.vy *= 1 - 3 * dt; }
      else if (p.k !== 'fire' && p.k !== 'boom') { p.vz -= 18 * dt; if (p.z < 0) { p.z = 0; p.vz *= -0.3; p.vx *= 0.6; p.vy *= 0.6; } }
      out.push(p);
    }
    this.parts = out;
  }

  // ------------------------------------------------------------ frame
  // view: {cam:{x,y,z}, clock, weather, wi, snow, cars, peds, players, me, time, dt}
  render(v) {
    this.frame++;
    const { W, H } = this, ctx = this.ctx, m = this.map;
    const dt = v.dt;
    this._updateParts(dt);
    this.shake = Math.max(0, this.shake - dt * 2.5);
    const shx = (Math.random() - 0.5) * this.shake * 6, shy = (Math.random() - 0.5) * this.shake * 6;
    const S = PPM * v.cam.z;
    const camX = v.cam.x + shx / S, camY = v.cam.y + shy / S;
    this.cam = { x: camX, y: camY, S };
    const tx = x => (x - camX) * S + W / 2, ty = y => (y - camY) * S + H / 2;
    const x0 = camX - W / 2 / S, y0 = camY - H / 2 / S, x1 = camX + W / 2 / S, y1 = camY + H / 2 / S;
    const wet = v.weather === 'rain' || v.weather === 'storm';
    this.setGroundState(v.snow, wet);
    this.wind = v.weather === 'storm' ? 3 : v.weather === 'snow' ? 1 : 0.5;

    // lighting parameters
    let amb = ambientAt(v.clock);
    const overcast = { clear: 1, cloudy: 0.82, rain: 0.68, storm: 0.55, snow: 0.8, fog: 0.75 }[v.weather] || 1;
    amb = amb.map((c, i) => c * overcast + (v.snow * 14) * (1 - overcast * 0.5));
    if (this.flash > 0) amb = amb.map(c => Math.min(255, c + this.flash * 255));
    const ambLum = (amb[0] * 0.3 + amb[1] * 0.55 + amb[2] * 0.15) / 255;
    const night = clamp((0.75 - ambLum) / 0.5, 0, 1);
    this.night = night;
    const litFrac = v.clock >= 21 || v.clock < 1 ? 0.45 : v.clock < 4 ? 0.14 : v.clock < 7 ? 0.25 : 0.04;
    const ambK = amb.map(c => c / 255);
    const sunUp = clamp((v.clock - 3.8) / 18.2, 0, 1); // 0..1 across the long summer day
    const sunStr = v.weather === 'clear' ? Math.sin(sunUp * Math.PI) : v.weather === 'cloudy' ? Math.sin(sunUp * Math.PI) * 0.4 : 0;

    // ---- ground
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    const budget = { n: 6 };
    const c0x = Math.floor(x0 / CH), c1x = Math.floor(x1 / CH), c0y = Math.floor(y0 / CH), c1y = Math.floor(y1 / CH);
    for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
      const cv = this._chunk(cx, cy, budget); if (!cv) continue;
      const sx = Math.round(tx(cx * CH)), sy = Math.round(ty(cy * CH));
      const ex = Math.round(tx((cx + 1) * CH)), ey = Math.round(ty((cy + 1) * CH));
      ctx.drawImage(cv, sx, sy, ex - sx, ey - sy);
    }
    // water shimmer
    ctx.fillStyle = 'rgba(190,220,255,0.7)';
    for (let i = 0; i < 90; i++) {
      const px = Math.random() * W, py = Math.random() * H;
      if (m.water(camX + (px - W / 2) / S, camY + (py - H / 2) / S)) ctx.fillRect(px | 0, py | 0, 2, 1);
    }

    // ---- visible tall objects
    const margin = 45;
    const blds = m.buildingsIn(x0 - margin, y0 - margin, x1 + margin, y1 + margin);
    const Hc = 75 / Math.max(0.6, v.cam.z) * 1.0;
    this.Hc = Hc;

    // ---- sun shadows
    if (sunStr > 0.05) {
      const sh = this.shctx; sh.clearRect(0, 0, W, H); sh.fillStyle = '#000';
      const az = (180 + (v.clock - 12) * 15) * Math.PI / 180;
      const len = clamp(1.1 / Math.max(0.25, Math.sin(sunUp * Math.PI)), 1, 2.6);
      const ox = -Math.sin(az) * len, oy = Math.cos(az) * len;
      for (const b of blds) {
        const h = visH(b.h, Hc), r = b.r[0]; if (r.length < 6) continue;
        sh.beginPath();
        for (let k = 0; k < r.length; k += 2) { const X = tx(r[k] + ox * h), Y = ty(r[k + 1] + oy * h); k ? sh.lineTo(X, Y) : sh.moveTo(X, Y); }
        sh.closePath(); sh.fill();
        for (let k = 0; k < r.length; k += 2) {
          const k2 = (k + 2) % r.length;
          sh.beginPath(); sh.moveTo(tx(r[k]), ty(r[k + 1])); sh.lineTo(tx(r[k2]), ty(r[k2 + 1]));
          sh.lineTo(tx(r[k2] + ox * h), ty(r[k2 + 1] + oy * h)); sh.lineTo(tx(r[k] + ox * h), ty(r[k + 1] + oy * h)); sh.fill();
        }
      }
      for (const t of m.trees) {
        if (t[0] < x0 - 20 || t[0] > x1 + 20 || t[1] < y0 - 20 || t[1] > y1 + 20) continue;
        sh.beginPath(); sh.arc(tx(t[0] + ox * 6), ty(t[1] + oy * 6), 2.3 * S, 0, 6.283); sh.fill();
      }
      ctx.globalAlpha = 0.34 * sunStr; ctx.drawImage(this.shadow, 0, 0); ctx.globalAlpha = 1;
    }
    // ---- cloud shadows (moving)
    if (v.weather === 'cloudy' || v.weather === 'clear') {
      const pat = ctx.createPattern(this._fogTex, 'repeat');
      const sc = 6 * v.cam.z, off = v.time * 4;
      pat.setTransform(new DOMMatrix().translate(tx(off) % (128 * sc * 4), ty(off * 0.6) % (128 * sc * 4)).scale(sc * 4));
      ctx.globalCompositeOperation = 'multiply'; ctx.globalAlpha = v.weather === 'cloudy' ? 0.25 : 0.12 * (1 - night);
      ctx.fillStyle = pat; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    }

    // ---- entities
    const inView = (x, y, r = 8) => x > x0 - r && x < x1 + r && y > y0 - r && y < y1 + r;
    const pickGlow = [];
    // shop pads
    for (const sh of v.shops || []) {
      if (!inView(sh.x, sh.y, 10)) continue;
      const col = SHOP_COLORS[sh.sells], X = tx(sh.x), Y = ty(sh.y), r = sh.r * S;
      const pulse = 0.6 + 0.4 * Math.sin(v.time * 4);
      ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = 0.85; ctx.lineWidth = 1; ctx.setLineDash([3, 2]); ctx.lineDashOffset = -v.time * 8;
      ctx.strokeRect(Math.round(X - r), Math.round(Y - r), Math.round(r * 2), Math.round(r * 2)); ctx.restore();
      ctx.fillStyle = hexA(col, 0.12 + 0.08 * pulse); ctx.fillRect(Math.round(X - r), Math.round(Y - r), Math.round(r * 2), Math.round(r * 2));
      pickGlow.push([X, Y, col]); pickGlow.push([X - r, Y - r, col]); pickGlow.push([X + r, Y + r, col]);
    }
    // oil slicks
    for (const [x, y, t] of v.oils || []) {
      if (!inView(x, y, 4)) continue;
      const a = Math.min(1, t / 6), X = tx(x), Y = ty(y);
      ctx.fillStyle = `rgba(8,6,14,${0.75 * a})`; ctx.beginPath(); ctx.ellipse(X, Y, 2.3 * S, 1.7 * S, (x * 7) % 3, 0, 6.283); ctx.fill();
      ctx.fillStyle = `rgba(120,90,200,${0.25 * a})`; ctx.fillRect(Math.round(X - S), Math.round(Y - S * 0.6), Math.round(S * 1.2), 1);
    }
    // mines
    for (const [id, x, y] of v.mines || []) {
      if (!inView(x, y, 3)) continue;
      const X = Math.round(tx(x)), Y = Math.round(ty(y));
      ctx.fillStyle = '#2a2e26'; ctx.fillRect(X - 1, Y - 1, 3, 3);
      if ((v.time * 3 + id) % 1 < 0.5) { ctx.fillStyle = '#ff2020'; ctx.fillRect(X, Y, 1, 1); pickGlow.push([X, Y, '#ff2020']); }
    }
    // street furniture
    const PL = m.props.list;
    for (let gx = Math.floor(x0 / 8) - 1; gx <= Math.floor(x1 / 8) + 1; gx++) for (let gy = Math.floor(y0 / 8) - 1; gy <= Math.floor(y1 / 8) + 1; gy++) {
      const cell = m.props.grid.get(gx * 4096 + gy); if (!cell) continue;
      for (const i of cell) {
        const pr = PL[i], kind = pr[0];
        const kn = v.knocked && v.knocked.get(i);
        if (kind === PROP.LAMP && !kn) continue; // upright lamps are drawn in the tall pass
        const x = kn ? kn.x : pr[1], y = kn ? kn.y : pr[2], a = kn ? kn.a : pr[3];
        const X = tx(x), Y = ty(y);
        ctx.save(); ctx.translate(Math.round(X), Math.round(Y)); ctx.rotate(a);
        const z = S / PPM;
        if (kind === PROP.LAMP) { // fallen post
          ctx.fillStyle = '#3a3e46'; ctx.fillRect(0, -0.5, 6 * S, 1); ctx.fillStyle = '#d8d8c8'; ctx.fillRect(6 * S - 1, -1, 2, 2);
        } else if (kind === PROP.BIN) {
          if (kn) { ctx.fillStyle = '#244a2c'; ctx.fillRect(-2 * z, -1 * z, 4 * z, 2 * z); ctx.fillStyle = '#111'; ctx.fillRect(2 * z - 1, -1 * z, 1, 2 * z); }
          else { ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.fillRect(-1 * z, -0.5 * z, 3 * z, 3 * z); ctx.fillStyle = '#2f5d38'; ctx.fillRect(-1.5 * z, -1.5 * z, 3 * z, 3 * z); ctx.fillStyle = '#4c8a58'; ctx.fillRect(-1.5 * z, -1.5 * z, 3 * z, 1 * z); }
        } else if (kind === PROP.BENCH) {
          ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.fillRect(-3 * z + 1, -1 * z + 1, 6 * z, 2 * z);
          ctx.fillStyle = kn ? '#5a3e24' : '#7a5230'; ctx.fillRect(-3 * z, -1 * z, 6 * z, 2 * z); ctx.fillStyle = '#3a3a3a'; ctx.fillRect(-3 * z, -1 * z, 1 * z, 2 * z); ctx.fillRect(2 * z, -1 * z, 1 * z, 2 * z);
        } else if (kind === PROP.BOLLARD) {
          ctx.fillStyle = kn ? '#5a5e66' : '#8a8e96'; ctx.fillRect(kn ? -2 * z : -0.5 * z, -0.5 * z, kn ? 4 * z : 1.5 * z, 1.5 * z);
        } else this._drawProp(ctx, kind, kn, S, i);
        ctx.restore();
      }
    }
    for (const [id, k, x, y] of v.pickups || []) {
      if (!inView(x, y, 4)) continue;
      const col = PICKUP_COLORS[k], sp = pickupSprite(k, col);
      const bob = Math.sin(v.time * 3 + id) * 1.2, sq = Math.abs(Math.cos(v.time * 2.2 + id * 0.7));
      const w = Math.max(2, Math.round(11 * (S / PPM) * 1.5 * (0.35 + 0.65 * sq))), h = Math.round(11 * (S / PPM) * 1.5);
      const X = Math.round(tx(x)), Y = Math.round(ty(y) + bob);
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(X - (w >> 1), Math.round(ty(y)) + (h >> 1) + 1, w, 3);
      ctx.drawImage(sp, X - (w >> 1), Y - (h >> 1), w, h);
      pickGlow.push([X, Y, col]);
    }
    for (const q of v.projs || []) {
      if (!inView(q.x, q.y, 4)) continue;
      const X = Math.round(tx(q.x)), Y = Math.round(ty(q.y) - q.z * S * 0.35);
      if (q.k === 'shell') {
        ctx.fillStyle = '#fff6c0'; ctx.fillRect(X - 1, Y - 1, 2, 2);
        ctx.strokeStyle = 'rgba(255,220,120,0.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X - Math.cos(q.a) * 6 * S / 4, Y - Math.sin(q.a) * 6 * S / 4); ctx.stroke();
        pickGlow.push([X, Y, '#ffd060']);
      } else if (q.k === 'rocket') {
        ctx.fillStyle = '#e8e8e8'; ctx.fillRect(X - 1, Y - 1, 3, 2); ctx.fillStyle = '#ffdf80'; ctx.fillRect(X - Math.round(Math.cos(q.a) * 2), Y - Math.round(Math.sin(q.a) * 2), 2, 2);
        pickGlow.push([X, Y, '#ffb050']);
        if (Math.random() < 0.8) this.smoke(q.x - Math.cos(q.a), q.y - Math.sin(q.a));
      } else {
        ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(Math.round(tx(q.x)) - 1, Math.round(ty(q.y)), 3, 2);
        ctx.fillStyle = q.k === 'grenade' ? '#3c5a2a' : '#7a5228'; ctx.fillRect(X - 1, Y - 1, 3, 3);
        if (q.k === 'molotov') { ctx.fillStyle = (v.time * 20 | 0) % 2 ? '#ffd040' : '#ff6a10'; ctx.fillRect(X, Y - 2, 1, 2); pickGlow.push([X, Y, '#ff8a30']); }
        else if ((v.time * 6 | 0) % 2) { ctx.fillStyle = '#ff3030'; ctx.fillRect(X, Y, 1, 1); }
      }
    }
    // things on the ground first; whatever is up on a bridge is drawn after the deck, projected to its height
    const drawEnts = (L1) => {
      let px = tx, py = ty, pS = S;
      const at = o => {
        if (!L1) return true;
        const z = o.z != null && o.z > 0 ? o.z : m.deckZ(o.x, o.y, 5), k = Hc / (Hc - z);
        px = x => (x - camX) * S * k + W / 2; py = y => (y - camY) * S * k + H / 2; pS = S * k; return true;
      };
      const on = o => (o.lv ? 1 : 0) === L1;
      for (const e of v.peds) if (e.st === 2 && on(e) && inView(e.x, e.y) && at(e)) this._drawPed(e, px, py, pS);
      for (const c of v.cars) if (on(c) && inView(c.x, c.y, 14) && at(c)) this._drawCar(c, px, py, pS);
      for (const e of v.peds) if (e.st !== 2 && on(e) && inView(e.x, e.y) && at(e)) this._drawPed(e, px, py, pS);
      for (const p of v.players) if (!p.dead && p.car < 0 && on(p) && inView(p.x, p.y) && at(p)) this._drawPed({ x: p.x, y: p.y, a: p.a, skin: 3, anim: p.anim, st: 0, shirt: p.color, jz: p.jz }, px, py, pS);
      for (const p of v.players) if (p.dead && p.car < 0 && on(p) && inView(p.x, p.y) && at(p)) this._drawPed({ x: p.x, y: p.y, a: p.a, skin: 3, st: 2, shirt: p.color }, px, py, pS);
    };
    drawEnts(0);
    const decks = [];
    for (const d of m.decks) if (d.bb[2] > x0 - 15 && d.bb[0] < x1 + 15 && d.bb[3] > y0 - 15 && d.bb[1] < y1 + 15) decks.push(d);
    this._decksInView = decks;

    // ---- low particles (smoke drawn later above roofs? keep under)
    for (const p of this.parts) {
      if (!inView(p.x, p.y, 10)) continue;
      const X = tx(p.x), Y = ty(p.y) - p.z * S * 0.3, t = p.life / p.max;
      if (p.k === 'smoke') { const s = (p.s + (1 - t) * 2.2) * S; const c = p.dark ? 40 : 150; ctx.fillStyle = `rgba(${c},${c},${c + 6},${t * 0.45})`; ctx.fillRect(X - s / 2 | 0, Y - s / 2 | 0, s | 0, s | 0); }
      else if (p.k === 'blood') { ctx.fillStyle = '#9a0c10'; ctx.fillRect(X | 0, Y | 0, 1, 1); }
      else if (p.k === 'debris') { ctx.fillStyle = p.col || '#1a1614'; ctx.fillRect(X | 0, Y | 0, p.col ? 1 : 2, p.col ? 1 : 2); }
      else if (p.k === 'splash') { ctx.fillStyle = 'rgba(200,225,255,0.8)'; ctx.fillRect(X | 0, Y | 0, 1, 1); }
    }

    // ---- bridges (above ground traffic and smoke, below the buildings), then what drives on them
    if (decks.length) {
      decks.sort((a, b) => a.top - b.top);
      this._drawDecks(decks, { ctx, tx, ty, S, Hc, camX, camY, snow: v.snow, time: v.time });
      drawEnts(1);
    }

    // ---- lightmap for ground layer
    const lights = night > 0.02 || this.flash > 0;
    const wallHits = [];
    const L = this.lctx, glow = this.gctx;
    glow.globalCompositeOperation = 'source-over'; glow.clearRect(0, 0, this.glow.width, this.glow.height);
    glow.globalCompositeOperation = 'lighter';
    for (const [X, Y, col] of pickGlow) { glow.globalAlpha = 0.55 + night * 0.45; const r = 10; glow.drawImage(glowSprite(hexA(col, 0.9)), X / 2 - r, Y / 2 - r, r * 2, r * 2); }
    glow.globalAlpha = 1;
    if (lights || ambLum < 0.98) {
      L.globalCompositeOperation = 'source-over';
      L.fillStyle = `rgb(${amb[0] | 0},${amb[1] | 0},${amb[2] | 0})`; L.fillRect(0, 0, W, H);
      if (lights) {
        L.globalCompositeOperation = 'lighter';
        const li = night;
        // street lamps
        const lampG = glowSprite('rgba(255,190,110,0.85)');
        for (let li2 = 0; li2 < m.lamps.length; li2++) {
          const l = m.lamps[li2];
          if (!inView(l[0], l[1], 12) || (v.knocked && v.knocked.has(li2))) continue;
          L.globalAlpha = li; const r = 11 * S;
          L.drawImage(lampG, tx(l[0]) - r, ty(l[1]) - r, r * 2, r * 2);
          if (wet) { L.globalAlpha = li * 0.5; L.drawImage(lampG, tx(l[0]) - r * 0.25, ty(l[1]), r * 0.5, r * 2.2); }
        }
        // lamps along road bridges, lighting the deck at its height
        for (const d of this._decksInView || []) {
          if (d.k === 2) continue;
          const p = d.p, n = p.length / 2;
          for (let i = 1; i < n - 1; i += 6) {
            const z = d.z[i], k = this.Hc / (this.Hc - z), X = (p[2 * i] - camX) * S * k + W / 2, Y = (p[2 * i + 1] - camY) * S * k + H / 2;
            L.globalAlpha = li; const r = (d.k ? 8 : 12) * S * k;
            L.drawImage(lampG, X - r, Y - r, r * 2, r * 2);
            glow.globalAlpha = li * 0.6; const g2 = 2.4; glow.drawImage(lampG, X / 2 - g2, Y / 2 - g2, g2 * 2, g2 * 2); glow.globalAlpha = 1;
          }
        }
        // warm light spilling from lit windows onto the pavement
        const spillG = glowSprite('rgba(255,200,130,0.8)');
        for (const b of blds) {
          if (b.pt || b.h < 5) continue;
          const sp = b._spill || (b._spill = this._spillPts(m, b));
          for (const q of sp) {
            if (q[2] > litFrac * 1.25 || !inView(q[0], q[1], 8)) continue;
            L.globalAlpha = li * 0.55; const r = 4.5 * S;
            L.drawImage(spillG, tx(q[0]) - r, ty(q[1]) - r, r * 2, r * 2);
          }
        }
        // neon spill
        for (const b of blds) if (b._neon !== undefined && b._neonEdge) { const e = b._neonEdge; L.globalAlpha = li * 0.8; const r = 6 * S; L.drawImage(glowSprite(hexA(NEON[b._neon], 0.9)), tx(e[0]) - r, ty(e[1]) - r, r * 2, r * 2); }
        for (const [X, Y, col] of pickGlow) { L.globalAlpha = li * 0.7; const r = 4 * S; L.drawImage(glowSprite(hexA(col, 0.9)), X - r, Y - r, r * 2, r * 2); }
        // cars: raycast headlight beams that stop at walls (and light the wall they hit)
        const haze = { fog: 0.32, rain: 0.2, storm: 0.24, snow: 0.18 }[v.weather] || 0.08;
        const myCar = v.me && v.me.car ? v.me.car.id : -1;
        for (const c of v.cars) {
          if (!inView(c.x, c.y, 48) || c.wreck || c.up) continue;
          const T = CAR_TYPES[c.t], ca = Math.cos(c.a), sa = Math.sin(c.a);
          if (c.lit) {
            const range = c.id === myCar ? 46 : 36;
            const ox = c.x + ca * (T.len / 2 - 0.2), oy = c.y + sa * (T.len / 2 - 0.2);
            const pts = this._beam(m, ox, oy, c.a, range, 0.5, 17, wallHits, li);
            const X0 = tx(ox), Y0 = ty(oy), R = range * S;
            const gr = L.createRadialGradient(X0, Y0, 0, X0, Y0, R);
            gr.addColorStop(0, 'rgba(255,248,226,1)'); gr.addColorStop(0.25, 'rgba(255,242,212,0.75)'); gr.addColorStop(0.6, 'rgba(240,230,205,0.3)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
            L.globalAlpha = li; L.fillStyle = gr; L.beginPath(); L.moveTo(X0, Y0);
            for (const [x, y] of pts) L.lineTo(tx(x), ty(y));
            L.closePath(); L.fill();
            // pool of light right in front of the bumper, and the lamps themselves in the bloom
            L.globalAlpha = li * 0.8; const r0 = 5 * S; L.drawImage(glowSprite('rgba(255,245,220,0.9)'), tx(ox + ca * 3) - r0, ty(oy + sa * 3) - r0, r0 * 2, r0 * 2);
            glow.globalAlpha = haze * li; glow.fillStyle = gr; glow.save(); glow.scale(0.5, 0.5); glow.beginPath(); glow.moveTo(X0, Y0);
            for (const [x, y] of pts) glow.lineTo(tx(x), ty(y));
            glow.closePath(); glow.fill(); glow.restore();
            for (const sd of [-1, 1]) {
              const hx2 = tx(ox - sa * sd * T.wid * 0.36) / 2, hy2 = ty(oy + ca * sd * T.wid * 0.36) / 2, r = 2.2 * S / 2;
              glow.globalAlpha = 0.9 * li; glow.drawImage(glowSprite('rgba(255,250,235,1)'), hx2 - r, hy2 - r, r * 2, r * 2);
            }
            if (wet) { L.globalAlpha = li * 0.45; const r = 4 * S; L.drawImage(glowSprite('rgba(255,240,210,0.8)'), tx(c.x + ca * (T.len / 2 + 4)) - r, ty(c.y + sa * (T.len / 2 + 4)) - r, r * 2, r * 2); }
          }
          L.globalAlpha = li * (c.brake ? 0.95 : 0.5); const rr = (c.brake ? 3.4 : 2) * S;
          L.drawImage(glowSprite('rgba(255,40,30,0.9)'), tx(c.x - ca * T.len / 2) - rr, ty(c.y - sa * T.len / 2) - rr, rr * 2, rr * 2);
          glow.globalAlpha = li * (c.brake ? 0.9 : 0.45); const gr2 = (c.brake ? 2.4 : 1.4) * S / 2;
          glow.drawImage(glowSprite('rgba(255,30,30,1)'), tx(c.x - ca * T.len / 2) / 2 - gr2, ty(c.y - sa * T.len / 2) / 2 - gr2, gr2 * 2, gr2 * 2);
          if (c.siren) {
            const ph = (v.time * 4 + c.id) % 2 < 1;
            const r = 15 * S; L.globalAlpha = 0.95;
            L.drawImage(glowSprite(ph ? 'rgba(255,30,40,0.9)' : 'rgba(40,80,255,0.9)'), tx(c.x) - r, ty(c.y) - r, r * 2, r * 2);
            const g3 = 6 * S / 2; glow.globalAlpha = 0.8;
            glow.drawImage(glowSprite(ph ? 'rgba(255,40,50,1)' : 'rgba(60,100,255,1)'), tx(c.x) / 2 - g3, ty(c.y) / 2 - g3, g3 * 2, g3 * 2);
          }
        }
        for (const p of this.parts) {
          if (!inView(p.x, p.y, 15)) continue;
          if (p.k === 'fire') { L.globalAlpha = 0.25 * (p.life / p.max); const r = 5 * S; L.drawImage(glowSprite('rgba(255,140,40,0.9)'), tx(p.x) - r, ty(p.y) - r, r * 2, r * 2); }
          else if (p.k === 'boom') { L.globalAlpha = p.life / p.max; const r = 22 * S; L.drawImage(glowSprite('rgba(255,180,80,1)'), tx(p.x) - r, ty(p.y) - r, r * 2, r * 2); }
          else if (p.k === 'muzzle') { L.globalAlpha = 1; const r = 6 * S; L.drawImage(glowSprite('rgba(255,220,140,1)'), tx(p.x) - r, ty(p.y) - r, r * 2, r * 2); }
        }
        for (const c of v.cars) if (c.burning && inView(c.x, c.y, 20)) { L.globalAlpha = 0.8 + Math.random() * 0.2; const r = 10 * S; L.drawImage(glowSprite('rgba(255,130,40,0.9)'), tx(c.x) - r, ty(c.y) - r, r * 2, r * 2); }
        // player flashlight-ish aura so you never lose yourself
        if (v.me) { L.globalAlpha = 0.35 * li; const r = 7 * S; L.drawImage(glowSprite('rgba(200,210,255,0.7)'), tx(v.me.x) - r, ty(v.me.y) - r, r * 2, r * 2); }
        L.globalAlpha = 1;
      }
      ctx.globalCompositeOperation = 'multiply'; ctx.drawImage(this.light, 0, 0); ctx.globalCompositeOperation = 'source-over';
    }

    // ---- ground emissives (after lighting so they stay bright)
    const tx0 = tx, ty0 = ty;
    const E = (X, Y, w, h, col, gl = 1) => { ctx.fillStyle = col; ctx.fillRect(X | 0, Y | 0, w, h); if (gl && lights) { glow.globalAlpha = gl * Math.max(night, 0.3); glow.fillStyle = col; glow.fillRect(X / 2, Y / 2, Math.max(1, w / 2) + 0.5, Math.max(1, h / 2) + 0.5); } };
    for (const c of v.cars) {
      if (!inView(c.x, c.y, 10) || c.wreck) continue;
      const T = CAR_TYPES[c.t], ca = Math.cos(c.a), sa = Math.sin(c.a);
      const hl = T.len / 2 - 0.15, hw = T.wid / 2 - 0.3;
      let tx = tx0, ty = ty0;
      if (c.lv) { const z = c.z > 0 ? c.z : m.deckZ(c.x, c.y, 5), k = Hc / (Hc - z); tx = x => (x - camX) * S * k + W / 2; ty = y => (y - camY) * S * k + H / 2; }
      if (lights && c.lit) for (const s of [-1, 1]) E(tx(c.x + ca * hl - sa * hw * s), ty(c.y + sa * hl + ca * hw * s), 1, 1, '#fff6d8', 1.4);
      if (lights || c.brake) for (const s of [-1, 1]) E(tx(c.x - ca * hl - sa * hw * s), ty(c.y - sa * hl + ca * hw * s), 1, 1, c.brake ? '#ff2a20' : '#b01810', c.brake ? 1 : 0.5);
      if (c.siren) { const ph = (v.time * 6 + c.id) % 2 < 1; E(tx(c.x - sa * 0.4), ty(c.y + ca * 0.4), 2, 2, ph ? '#ff2030' : '#3060ff', 2); E(tx(c.x + sa * 0.4), ty(c.y - ca * 0.4), 2, 2, ph ? '#3060ff' : '#ff2030', 2); }
    }
    for (const p of this.parts) {
      if (!inView(p.x, p.y, 25)) continue;
      const X = tx(p.x), Y = ty(p.y) - p.z * S * 0.3, t = p.life / p.max;
      if (p.k === 'fire') { const col = t > 0.6 ? '#fff0a0' : t > 0.3 ? '#ff9a2a' : '#d43a10'; E(X, Y, 2, 2, col, 1.2); }
      else if (p.k === 'spark') E(X, Y, 1, 1, p.col, 1.5);
      else if (p.k === 'muzzle') E(X - 1, Y - 1, 3, 3, '#fff2b0', 3);
      else if (p.k === 'boom') { const r = (1 - t) * 6 * S + 4; ctx.fillStyle = `rgba(255,${200 * t | 0},${80 * t | 0},${t})`; ctx.beginPath(); ctx.arc(X, Y, r, 0, 6.283); ctx.fill(); glow.globalAlpha = 1; glow.fillStyle = `rgba(255,200,120,${t})`; glow.beginPath(); glow.arc(X / 2, Y / 2, r, 0, 6.283); glow.fill(); }
      else if (p.k === 'bolt') {
        const X1 = tx(p.x1), Y1 = ty(p.y1), n = 7;
        const pts = [[X, Y]];
        for (let i = 1; i < n; i++) { const f = i / n; pts.push([X + (X1 - X) * f + (Math.random() - 0.5) * 6, Y + (Y1 - Y) * f + (Math.random() - 0.5) * 6]); }
        pts.push([X1, Y1]);
        for (const [g2, sc, col, lw] of [[ctx, 1, '#e8fbff', 1], [glow, 0.5, '#6ad8ff', 2]]) {
          g2.globalAlpha = 1; g2.strokeStyle = col; g2.lineWidth = lw; g2.beginPath();
          pts.forEach(([a, b], i) => i ? g2.lineTo(a * sc, b * sc) : g2.moveTo(a * sc, b * sc)); g2.stroke();
        }
      }
      else if (p.k === 'tracer') {
        ctx.strokeStyle = 'rgba(255,240,170,0.9)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X + Math.cos(p.a) * p.d * S, Y + Math.sin(p.a) * p.d * S); ctx.stroke();
        glow.globalAlpha = 0.8; glow.strokeStyle = '#ffe9a0'; glow.lineWidth = 1; glow.beginPath(); glow.moveTo(X / 2, Y / 2); glow.lineTo((X + Math.cos(p.a) * p.d * S) / 2, (Y + Math.sin(p.a) * p.d * S) / 2); glow.stroke();
      }
    }
    glow.globalAlpha = 1;

    // ---- tall pass: buildings, trees, lamp posts sorted by height
    const tall = [];
    for (const b of blds) tall.push([visH(b.h, Hc) + (b.pt ? 0.01 : 0), 0, b]);
    for (const t of m.trees) if (inView(t[0], t[1], 30)) tall.push([6.5, 1, t]);
    for (let i = 0; i < m.lamps.length; i++) { const l = m.lamps[i]; if (inView(l[0], l[1], 12) && !(v.knocked && v.knocked.has(i))) tall.push([6, 2, l]); }
    tall.sort((a, b) => a[0] - b[0]);
    const ctxs = { ctx, glow, tx, ty, S, Hc, camX, camY, ambK, night, lights, litFrac, snow: v.snow, time: v.time };
    for (const [h, kind, o] of tall) {
      if (kind === 0) this._drawBuilding(o, h, ctxs);
      else if (kind === 1) this._drawTree(o, ctxs);
      else this._drawLamp(o, ctxs);
    }
    // headlights splashing on walls (drawn over the buildings so the facades catch the light)
    if (wallHits.length) {
      ctx.globalCompositeOperation = 'lighter';
      const wg = glowSprite('rgba(255,236,200,0.9)');
      const kz = Hc / (Hc - 2); // light the wall ~2 m up
      for (const [x, y, k, dx, dy] of wallHits) {
        if (dx * (x - camX) + dy * (y - camY) > 0) continue; // wall faces away from the camera: hidden under its roof
        const X = (x - camX) * S * kz + W / 2, Y = (y - camY) * S * kz + H / 2;
        const r = (1.4 + k * 1.6) * S; ctx.globalAlpha = 0.2 * k; ctx.drawImage(wg, X - r, Y - r, r * 2, r * 2);
        glow.globalAlpha = 0.2 * k; glow.drawImage(wg, X / 2 - r / 2, Y / 2 - r / 2, r, r);
      }
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; glow.globalAlpha = 1;
    }
    // smoke above everything at roof level for burning cars
    for (const c of v.cars) if ((c.burning || c.smoking) && inView(c.x, c.y, 20) && Math.random() < (c.burning ? 0.9 : 0.25)) { this.smoke(c.x, c.y, c.burning); if (c.burning && Math.random() < 0.7) this.fire(c.x, c.y); }

    // ---- name tags & player arrows (low-res)
    for (const p of v.players) {
      if (!inView(p.x, p.y, 30) || p.dead) continue;
      const X = tx(p.x), Y = ty(p.y) - (p.car >= 0 ? 10 : 7) - Math.sin(v.time * 5) * 1.5;
      ctx.fillStyle = p.color; ctx.beginPath(); ctx.moveTo(X - 3, Y - 3); ctx.lineTo(X + 3, Y - 3); ctx.lineTo(X, Y + 1); ctx.fill();
      glow.globalAlpha = 1; glow.fillStyle = p.color; glow.fillRect(X / 2 - 1.5, Y / 2 - 1.5, 3, 2);
    }

    // ---- weather particles
    this._weather(v, dt, ambK, lights);

    // ---- fog
    if (v.weather === 'fog' || v.weather === 'storm' || v.weather === 'rain') {
      const pat = ctx.createPattern(this._fogTex, 'repeat');
      const sc = 3 * v.cam.z;
      pat.setTransform(new DOMMatrix().translate(tx(v.time * 1.5) % (128 * sc), ty(v.time * 0.7) % (128 * sc)).scale(sc));
      const a = v.weather === 'fog' ? 0.75 : 0.18;
      ctx.globalAlpha = a; ctx.globalCompositeOperation = 'source-over';
      const fc = amb.map(c => Math.min(255, c * 0.8 + 30));
      ctx.fillStyle = pat; ctx.filter = 'none';
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = v.weather === 'fog' ? 0.35 : 0.08; ctx.fillStyle = `rgb(${fc[0] | 0},${fc[1] | 0},${fc[2] | 0})`; ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
    if (this.flash > 0) { ctx.fillStyle = `rgba(230,235,255,${this.flash * 0.6})`; ctx.fillRect(0, 0, W, H); this.flash = Math.max(0, this.flash - dt * 3); }

    // ---- present + bloom
    const sc = this.sctx, SW = this.screen.width, SH = this.screen.height;
    sc.imageSmoothingEnabled = false; sc.globalCompositeOperation = 'source-over'; sc.globalAlpha = 1;
    sc.drawImage(this.low, 0, 0, W * this.scale, H * this.scale);
    if (lights || pickGlow.length || this.parts.some(p => p.k === 'boom' || p.k === 'bolt' || p.k === 'fire')) {
      const gb = this.gbctx; gb.globalCompositeOperation = 'source-over';
      gb.clearRect(0, 0, this.glowB.width, this.glowB.height);
      gb.filter = 'blur(3px)'; gb.drawImage(this.glow, 0, 0); gb.filter = 'none';
      sc.imageSmoothingEnabled = true; sc.globalCompositeOperation = 'lighter';
      sc.globalAlpha = 0.95; sc.drawImage(this.glowB, 0, 0, W * this.scale, H * this.scale);
      sc.globalAlpha = 0.55; sc.drawImage(this.glow, 0, 0, W * this.scale, H * this.scale);
      // wide soft halo: a second, much blurrier pass
      gb.clearRect(0, 0, this.glowB.width, this.glowB.height);
      gb.filter = 'blur(10px)'; gb.drawImage(this.glow, 0, 0); gb.filter = 'none';
      sc.globalAlpha = 0.45 + 0.35 * night; sc.drawImage(this.glowB, 0, 0, W * this.scale, H * this.scale);
      sc.globalAlpha = 1; sc.globalCompositeOperation = 'source-over';
    }
    // shop signs at screen res
    sc.font = `${Math.round(9 * this.dpr)}px "Press Start 2P", monospace`; sc.textAlign = 'center';
    for (const sh of v.shops || []) {
      if (!inView(sh.x, sh.y, 10)) continue;
      const X = tx(sh.x) * this.scale, Y = (ty(sh.y) - sh.r * S - 6) * this.scale, col = SHOP_COLORS[sh.sells];
      sc.shadowColor = col; sc.shadowBlur = 10 * this.dpr;
      sc.fillStyle = '#000'; sc.fillText(sh.name.toUpperCase(), X + 2, Y + 2); sc.fillStyle = col; sc.fillText(sh.name.toUpperCase(), X, Y);
      sc.shadowBlur = 0; sc.font = `${Math.round(7 * this.dpr)}px "Press Start 2P", monospace`;
      sc.fillStyle = '#fff'; sc.fillText(`${SHOP_LABEL[sh.sells]} · $${sh.price}`, X, Y + 13 * this.dpr);
      sc.font = `${Math.round(9 * this.dpr)}px "Press Start 2P", monospace`;
    }
    // floating cash / bonus popups
    sc.font = `${Math.round(10 * this.dpr)}px "Press Start 2P", monospace`; sc.textAlign = 'center';
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const q = this.popups[i]; q.t += dt;
      if (q.t > 1.4) { this.popups.splice(i, 1); continue; }
      const X = tx(q.x) * this.scale, Y = (ty(q.y) - 6 - q.t * 22) * this.scale;
      sc.globalAlpha = Math.min(1, 2.5 * (1.4 - q.t));
      sc.fillStyle = '#000'; sc.fillText(q.text, X + 2, Y + 2); sc.fillStyle = q.col; sc.fillText(q.text, X, Y);
    }
    sc.globalAlpha = 1;
    // name labels at screen res
    sc.font = `${Math.round(11 * this.dpr)}px "Press Start 2P", monospace`; sc.textAlign = 'center';
    for (const p of v.players) {
      if (p.isMe || !inView(p.x, p.y, 30) || p.dead) continue;
      const X = tx(p.x) * this.scale, Y = (ty(p.y) - 15) * this.scale;
      const label = p.mate ? '▲ ' + p.name : p.name; // teammates get a marker
      sc.fillStyle = 'rgba(0,0,0,0.7)'; sc.fillText(label, X + 2, Y + 2); sc.fillStyle = p.color; sc.fillText(label, X, Y);
    }
  }

  worldToScreen(x, y) { const c = this.cam; return [((x - c.x) * c.S + this.W / 2) * this.scale / this.dpr, ((y - c.y) * c.S + this.H / 2) * this.scale / this.dpr]; }
  screenToWorld(sx, sy) { const c = this.cam; return [(sx * this.dpr / this.scale - this.W / 2) / c.S + c.x, (sy * this.dpr / this.scale - this.H / 2) / c.S + c.y]; }

  // Points just outside a building's walls (every ~9 m) where window light falls on the ground,
  // each with a stable random value compared against the share of lit windows.
  _spillPts(m, b) {
    const out = [];
    for (const r of b.r.slice(0, 1)) {
      const n = r.length / 2;
      for (let i = 0; i < n; i++) {
        const ax = r[i * 2], ay = r[i * 2 + 1], bx = r[((i + 1) % n) * 2], by = r[((i + 1) % n) * 2 + 1];
        const L = Math.hypot(bx - ax, by - ay); if (L < 4) continue;
        let nx = (by - ay) / L, ny = -(bx - ax) / L;
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        if (m.solid(mx + nx * 1.5, my + ny * 1.5)) { nx = -nx; ny = -ny; }
        if (m.solid(mx + nx * 1.5, my + ny * 1.5)) continue;
        const k = Math.max(1, Math.round(L / 9));
        for (let j = 0; j < k; j++) {
          const t = (j + 0.5) / k, x = ax + (bx - ax) * t + nx * 2.2, y = ay + (by - ay) * t + ny * 2.2;
          out.push([x, y, hash2(x * 3.1 | 0, y * 2.7 | 0)]);
        }
      }
    }
    return out;
  }

  // Fan of rays from a headlight through the material grid; returns the beam outline (world
  // coords) and records where rays hit building walls.
  _beam(m, ox, oy, a, range, spread, n, hits, li) {
    const pts = [], g = m.grid, W = m.w, H = m.h, inv = 1 / m.cell, B = MAT.BUILDING;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1), ang = a - spread + spread * 2 * t, dx = Math.cos(ang), dy = Math.sin(ang);
      const r = range * (0.72 + 0.28 * Math.sin(t * Math.PI)); // rounded beam end
      let d = 0.6, hit = false;
      for (; d < r; d += 0.6) {
        const cx = ((ox + dx * d) * inv) | 0, cy = ((oy + dy * d) * inv) | 0;
        if (cx < 0 || cy < 0 || cx >= W || cy >= H || g[cy * W + cx] === B) { hit = true; break; }
      }
      pts.push([ox + dx * d, oy + dy * d]);
      if (hit && i % 2 === 0 && li > 0.05) hits.push([ox + dx * d, oy + dy * d, li * (1 - d / range) * (0.6 + 0.4 * Math.sin(t * Math.PI)), dx, dy]);
    }
    return pts;
  }

  // Bridge decks as raised strips: shadow, piers, girder side, surface, markings and railings,
  // every vertex projected with the same perspective as the buildings (k = Hc / (Hc - z)).
  _drawDecks(decks, o) {
    const { ctx, tx, ty, S, Hc, camX, camY } = o, W2 = this.W / 2, H2 = this.H / 2;
    const P = (x, y, z) => { const k = Hc / (Hc - z); return [(x - camX) * S * k + W2, (y - camY) * S * k + H2]; };
    const path = (d, z0, off, dz = 0, minZ = -1) => { // polyline at height z+dz, shifted sideways by off metres; gaps where the deck is below minZ
      const p = d.p, n = p.length / 2; let pen = false;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        if (d.z[i] < minZ && (i === n - 1 || d.z[i + 1] < minZ)) { pen = false; continue; }
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let nx = -(p[2 * b + 1] - p[2 * a + 1]), ny = p[2 * b] - p[2 * a]; const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
        const z = z0 === null ? 0 : Math.max(0, d.z[i] + dz * Math.min(1, d.z[i]));
        const sx = z0 === null ? d.z[i] * 0.35 : 0, sy = z0 === null ? d.z[i] * 0.55 : 0; // ground shadow offset
        const [X, Y] = P(p[2 * i] + nx * off + sx, p[2 * i + 1] + ny * off + sy, z);
        pen ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); pen = true;
      }
    };
    const snow = clamp(o.snow || 0, 0, 1);
    const mix = (c, k) => `rgb(${c.map(v => Math.round(v + (228 - v) * k)).join(',')})`;
    ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
    // Drawn in layers across all decks (not deck by deck) so that pieces of one structure, such
    // as the segments of a raised roundabout and the ramps joining it, merge into one surface:
    // no concrete sides or railings of one piece painted across the road of the next.
    const info = decks.map(d => ({ d, hw: d.w + d.s, kt: Hc / (Hc - d.top * 0.7), n: d.p.length / 2 }));
    const surfCol = d => d.k === 2 ? mix([104, 92, 78], snow * 0.7) : d.k === 1 ? mix([142, 124, 100], snow * 0.8) : mix([64, 65, 71], snow * 0.55);
    // 1 shadows on the ground
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    for (const { d, hw } of info) { ctx.lineWidth = hw * 2 * S; path(d, null, 0); ctx.stroke(); }
    // 2 piers every ~16 m where the deck is high
    ctx.strokeStyle = '#4a4b50';
    for (const { d, hw, n } of info) {
      const p = d.p;
      for (let i = 2; i < n - 2; i += 4) {
        const z = d.z[i]; if (z < 2.5) continue;
        const a = i - 1, b = i + 1; let nx = -(p[2 * b + 1] - p[2 * a + 1]), ny = p[2 * b] - p[2 * a]; const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
        for (const sd of hw > 5 ? [-1, 1] : [0]) {
          const x = p[2 * i] + nx * sd * (hw - 1.5), y = p[2 * i + 1] + ny * sd * (hw - 1.5);
          const [X1, Y1] = P(x, y, z - 1);
          ctx.lineWidth = 1.4 * S; ctx.beginPath(); ctx.moveTo(tx(x), ty(y)); ctx.lineTo(X1, Y1); ctx.stroke();
        }
      }
    }
    // 3 concrete side (the slab edge seen in perspective), only where the deck stands clear of the ground
    for (const { d, hw, kt } of info) {
      ctx.strokeStyle = d.k === 2 ? '#4c443c' : '#6e6e75'; ctx.lineWidth = (hw * 2 + 0.4) * S * kt; path(d, 1, 0, -0.9, 1.2); ctx.stroke();
    }
    for (const { d, hw, kt } of info) {
      ctx.strokeStyle = d.k === 2 ? '#3a342e' : '#56565e'; ctx.lineWidth = (hw * 2 + 0.4) * S * kt; path(d, 1, 0, -0.12, 0.6); ctx.stroke();
    }
    // 4 railings (posts at the edge, rail 1 m up); the surfaces drawn next cover them wherever
    // another piece of deck carries on, so only real outer edges keep a railing
    ctx.lineWidth = 1;
    for (const { d, hw } of info) {
      for (const sd of [-hw, hw]) {
        ctx.strokeStyle = 'rgba(40,40,46,0.9)'; path(d, 1, sd, 0, 1.2); ctx.stroke();
        ctx.strokeStyle = d.k === 2 ? 'rgba(150,150,140,0.9)' : 'rgba(205,208,214,0.95)'; path(d, 1, sd, 1, 1.2); ctx.stroke();
      }
    }
    // 5 shoulders / kerbs, then 6 the road surface, with round joints where a piece ends in the air
    const joint = (d, i, r, kt, col) => { if (d.z[i] < 0.5) return; const [X, Y] = P(d.p[2 * i], d.p[2 * i + 1], d.z[i]); ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X, Y, r * S * kt, 0, 6.283); ctx.fill(); };
    for (const { d, hw, kt, n } of info) {
      if (d.k === 2 || !d.s) continue;
      const col = mix([150, 148, 142], snow * 0.8); ctx.strokeStyle = col; ctx.lineWidth = (hw * 2 - 0.5) * S * kt; path(d, 1, 0); ctx.stroke();
    }
    for (const { d, hw, kt, n } of info) {
      const col = surfCol(d), r = d.k === 2 ? hw : d.w;
      joint(d, 0, r, kt, col); joint(d, n - 1, r, kt, col);
      ctx.strokeStyle = col; ctx.lineWidth = (d.k === 2 || !d.s ? hw * 2 - 0.5 : d.w * 2) * S * kt; path(d, 1, 0); ctx.stroke();
    }
    // 7 markings
    for (const { d, kt } of info) {
      if (d.k === 2) {
        ctx.strokeStyle = '#4a3a2e'; ctx.setLineDash([1, 2]); ctx.lineWidth = 2.6 * S * kt; path(d, 1, 0); ctx.stroke(); ctx.setLineDash([]);
        ctx.strokeStyle = '#b4b4bc'; ctx.lineWidth = 1; for (const sd of [-0.75, 0.75]) { path(d, 1, sd); ctx.stroke(); }
      } else if (d.k === 0 && d.w >= 4.4) {
        ctx.strokeStyle = 'rgba(226,222,200,0.9)'; ctx.lineWidth = Math.max(1, 0.25 * S); ctx.setLineDash([3 * S, 6 * S]); path(d, 1, 0); ctx.stroke(); ctx.setLineDash([]);
      }
    }
    ctx.restore();
  }

  _drawCar(c, tx, ty, S) {
    const ctx = this.ctx, roll = c.roll || 0;
    const under = c.up || (roll && Math.cos(roll) < 0);
    const sp = under ? underSprite(c.t) : carSprite(c.t, c.col, c.wreck);
    const X = tx(c.x), Y = ty(c.y);
    const z = S / PPM;
    const sy = roll && !c.up ? Math.max(0.18, Math.abs(Math.cos(roll))) : 1, lift = roll && !c.up ? Math.abs(Math.sin(roll)) * 4 * z : 0;
    ctx.save(); ctx.translate(Math.round(X), Math.round(Y)); ctx.rotate(c.a);
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(-sp.w / 2 * z + 1 + lift * 0.5, -sp.h / 2 * z + 1.5 + lift, sp.w * z, sp.h * z);
    if (c.sinkT) ctx.globalAlpha = Math.max(0, 1 - c.sinkT / 3);
    ctx.scale(1 + lift * 0.02, sy);
    ctx.drawImage(sp.img, -(sp.w / 2 + 1) * z, -(sp.h / 2 + 1) * z, (sp.w + 2) * z, (sp.h + 2) * z);
    const gl = !under && !c.wreck && this.glassMap && this.glassMap.get(c.id);
    if (gl && gl.size) this._brokenWindows(c, gl, sp, z);
    if (CAR_TYPES[c.t].key === 'tank' && !under) { // rotating turret with the 120 mm gun
      ctx.rotate(angDiff(c.a, c.ta != null ? c.ta : c.a)); const zm = z * PPM;
      const base = c.wreck ? '#262220' : '#4e5a3c', dark = c.wreck ? '#1a1616' : '#38422a', hi = c.wreck ? '#2e2a28' : '#6a7650';
      ctx.fillStyle = '#20241a'; ctx.fillRect(1 * zm, -0.35 * zm, 5.6 * zm, 0.7 * zm);          // barrel
      ctx.fillStyle = '#2c3222'; ctx.fillRect(5.2 * zm, -0.5 * zm, 0.6 * zm, 1 * zm);           // muzzle brake
      ctx.fillStyle = dark; ctx.fillRect(-2.2 * zm, -1.5 * zm, 4 * zm, 3 * zm);
      ctx.fillStyle = base; ctx.fillRect(-1.9 * zm, -1.2 * zm, 3.5 * zm, 2.4 * zm);
      ctx.fillStyle = hi; ctx.fillRect(-1.9 * zm, -1.2 * zm, 3.5 * zm, 0.5 * zm);
      ctx.fillStyle = dark; ctx.fillRect(-1.2 * zm, 0.1 * zm, 0.9 * zm, 0.9 * zm);              // commander's hatch
    } else if (c.cw && !under) { // roof-mounted weapon
      const cw = CAR_WEAPONS[c.cw];
      ctx.fillStyle = '#1a1c22'; ctx.fillRect(-1 * z, -1 * z, 3 * z, 2 * z);
      ctx.fillStyle = cw.color; if (cw.key === 'cmg' || cw.key === 'crocket') ctx.fillRect(1.5 * z, -0.5 * z, (cw.key === 'cmg' ? 3 : 2) * z, 1 * z); else ctx.fillRect(-sp.w / 2 * z, -0.5 * z, 2 * z, 1 * z);
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  // Shot-out windows: dark empty frame with a few glass teeth left at the edges.
  _brokenWindows(c, gl, sp, z) {
    const L = carWindows(c.t); if (!L) return;
    const ctx = this.ctx, ox = -sp.w / 2, oy = -sp.h / 2, H = L.H;
    const px = (x, y, col) => { ctx.fillStyle = col; ctx.fillRect((ox + x) * z, (oy + y) * z, z, z); };
    const hole = 'rgb(12,13,16)', tooth = 'rgba(200,225,240,0.85)', crack = 'rgba(150,175,195,0.7)';
    const col = ([x0, x1], seed) => {
      for (let x = x0; x < x1; x++) for (let y = 1; y < H - 1; y++) {
        const h = hash2(c.id * 7 + x * 13 + seed, y * 31);
        px(x, y, (y === 1 || y === H - 2) && h < 0.45 ? tooth : h < 0.12 ? crack : hole);
      }
    };
    const row = ([x0, x1], y, seed) => { for (let x = x0; x < x1; x++) { const h = hash2(c.id * 5 + x + seed, y); px(x, y, h < 0.25 ? tooth : hole); } };
    if (gl.has('f') && L.f) col(L.f, 1);
    if (gl.has('b') && L.b) col(L.b, 2);
    if (gl.has('l') && L.s) row(L.s, 0, 3);
    if (gl.has('r') && L.s) row(L.s, H - 1, 4);
  }

  // People are drawn to scale with the cars: about 0.9 m across the shoulders and arms
  // (the 9 px sprite spans 7 px of that), so a car is roughly five people long.
  // newer street furniture, drawn in metres (S = pixels per metre), already rotated to the prop's heading
  _drawProp(ctx, kind, kn, S, id) {
    const R = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x * S), Math.round(y * S), Math.max(1, Math.round(w * S)), Math.max(1, Math.round(h * S))); };
    if (kind === PROP.FENCE) {
      const L = FENCE_LEN;
      if (kn) { // smashed panel: loose planks
        for (let k = 0; k < 5; k++) { const h = hash2(id, k); ctx.save(); ctx.rotate((h - 0.5) * 1.8); R(-L / 2 + k * 0.3, -0.7 + h * 1.3, 0.8, 0.2, k % 2 ? '#7a5a36' : '#a07a48'); ctx.restore(); }
        return;
      }
      R(-L / 2 + 0.2, 0.15, L, 0.4, 'rgba(0,0,0,0.32)'); // shadow
      R(-L / 2, -0.3, L, 0.5, '#5e4226'); // gaps between pickets
      for (let k = 0; k < 5; k++) { const x = -L / 2 + 0.04 + k * L / 5; R(x, -0.36, 0.24, 0.56, '#b48a52'); R(x, -0.36, 0.24, 0.12, '#d6ac70'); } // pickets with lit tips
      R(-L / 2, -0.06, L, 0.1, '#7a5a36'); // cross rail
      R(-L / 2, -0.4, 0.14, 0.64, '#4a321c'); // post
    } else if (kind === PROP.CONTAINER) {
      const col = ['#2e6a3a', '#2a4e88', '#6e7076', '#a8862a'][Math.floor(hash2(id, 5) * 4)];
      if (kn) { R(-1.0, -0.8, 2.0, 1.6, '#2a2a2a'); R(-0.95, -0.75, 1.9, 1.3, col); R(-0.5, -0.2, 0.9, 0.5, '#1a1a1a'); return; }
      R(-0.75, -0.6, 1.9, 1.8, 'rgba(0,0,0,0.32)');
      R(-0.95, -0.85, 1.9, 1.7, col); R(-0.95, -0.85, 1.9, 0.3, 'rgba(255,255,255,0.18)');
      R(-0.95, 0.65, 1.9, 0.2, 'rgba(0,0,0,0.25)'); R(-0.4, -0.3, 0.8, 0.12, '#151515'); R(-0.15, 0.1, 0.3, 0.3, '#e8e8e8');
    } else if (kind === PROP.CONE) {
      if (kn) { R(-0.35, -0.12, 0.7, 0.24, '#e85a14'); R(-0.05, -0.12, 0.12, 0.24, '#f2f2f2'); return; }
      R(-0.2, -0.15, 0.65, 0.65, 'rgba(0,0,0,0.3)'); R(-0.35, -0.35, 0.7, 0.7, '#d84a10'); R(-0.22, -0.22, 0.44, 0.44, '#f2f2f2'); R(-0.1, -0.1, 0.2, 0.2, '#ff7a2a');
    } else if (kind === PROP.BARRIER) {
      if (kn) { R(-0.9, -0.15, 1.8, 0.3, '#c8c8c8'); for (let k = 0; k < 3; k++) R(-0.8 + k * 0.6, -0.15, 0.3, 0.3, '#c82020'); return; }
      R(-0.8, 0.15, 1.9, 0.3, 'rgba(0,0,0,0.3)'); R(-0.95, -0.2, 1.9, 0.4, '#f0f0f0');
      for (let k = 0; k < 4; k++) R(-0.9 + k * 0.47, -0.2, 0.24, 0.4, '#d02020');
      R(-0.95, -0.3, 0.16, 0.6, '#333'); R(0.8, -0.3, 0.16, 0.6, '#333'); R(-0.95, -0.3, 0.16, 0.16, '#ffb020');
    } else if (kind === PROP.POSTBOX) {
      if (kn) { R(-0.45, -0.2, 0.9, 0.4, '#e0b818'); R(-0.45, -0.2, 0.15, 0.4, '#1d4a9c'); return; }
      R(-0.3, -0.2, 0.9, 0.8, 'rgba(0,0,0,0.3)'); R(-0.45, -0.4, 0.9, 0.8, '#f0c418'); R(-0.45, -0.4, 0.9, 0.18, '#ffe060'); R(-0.28, 0.02, 0.56, 0.14, '#1d4a9c'); R(-0.1, 0.22, 0.2, 0.1, '#1d4a9c');
    }
  }

  _drawPed(e, tx, ty, S = this.cam.S) {
    const ctx = this.ctx, X = Math.round(tx(e.x)), Y = Math.round(ty(e.y));
    const frame = e.st === 2 || e.st === 4 ? 3 : e.anim ? 1 + ((e.anim >> 2) & 1) : 0;
    const sp = pedSprite(e.skin, frame, e.shirt);
    const k = clamp(S * 0.9 / 7, 0.35, 1.2);
    const jz = e.jz > 0 ? e.jz : 0;
    if (jz) { // mid-jump: shadow stays on the ground, the body rises toward the camera
      ctx.fillStyle = `rgba(0,0,0,${0.3 - jz * 0.1})`; const r = Math.max(1, 3 * k * (1 - jz * 0.2));
      ctx.beginPath(); ctx.ellipse(X + 1, Y + 1, r, r * 0.8, 0, 0, 6.283); ctx.fill();
    }
    const kk = k * (1 + jz * 0.5);
    ctx.save(); ctx.translate(X, Math.round(Y - jz * S * 0.8)); ctx.rotate(e.a); ctx.scale(kk, kk);
    if (e.st !== 2 && !jz) { ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.fillRect(-3, -2, 7, 6); }
    ctx.drawImage(sp, -4.5, -4.5); ctx.restore();
  }

  _drawTree(t, o) {
    const { ctx, tx, ty, S, Hc, camX, camY } = o;
    const k = Hc / (Hc - 6.5), X = (t[0] - camX) * S * k + this.W / 2, Y = (t[1] - camY) * S * k + this.H / 2;
    const variant = (t[0] * 7 + t[1] * 13 | 0) % 6;
    const sp = treeSprite(variant, o.snow);
    const s = 22 * k * (S / PPM) * (0.85 + (variant % 3) * 0.12);
    if (!(k > 0) || s < 1) return;
    ctx.drawImage(sp, Math.round(X - s / 2), Math.round(Y - s / 2), Math.round(s), Math.round(s));
    if (o.ambK[0] < 0.97 || o.ambK[2] < 0.97) { // darken with ambient
      ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = `rgb(${o.ambK[0] * 255 | 0},${o.ambK[1] * 255 | 0},${o.ambK[2] * 255 | 0})`;
      ctx.beginPath(); ctx.arc(X, Y, s / 2 - 0.5, 0, 6.283); ctx.fill(); ctx.globalCompositeOperation = 'source-over';
    }
  }

  _drawLamp(l, o) {
    const { ctx, glow, tx, ty, S, Hc, camX, camY } = o;
    const k = Hc / (Hc - 6), bx = tx(l[0]), by = ty(l[1]);
    const X = (l[0] - camX) * S * k + this.W / 2, Y = (l[1] - camY) * S * k + this.H / 2;
    ctx.strokeStyle = `rgb(${50 * o.ambK[0] | 0},${52 * o.ambK[1] | 0},${58 * o.ambK[2] | 0})`; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(Math.round(bx) + 0.5, Math.round(by) + 0.5); ctx.lineTo(Math.round(X) + 0.5, Math.round(Y) + 0.5); ctx.stroke();
    if (o.lights) {
      ctx.fillStyle = '#ffd9a0'; ctx.fillRect(Math.round(X) - 1, Math.round(Y) - 1, 2, 2);
      glow.globalAlpha = o.night * 0.9; const r = 3.2; glow.drawImage(glowSprite('rgba(255,190,110,1)'), X / 2 - r, Y / 2 - r, r * 2, r * 2); glow.globalAlpha = 1;
    } else { ctx.fillStyle = '#5a5e66'; ctx.fillRect(Math.round(X) - 1, Math.round(Y) - 1, 2, 2); }
  }

  _drawBuilding(b, h, o) {
    const { ctx, glow, S, camX, camY, ambK, lights } = o;
    const W2 = this.W / 2, H2 = this.H / 2;
    const k = o.Hc / (o.Hc - h);
    const bx = x => (x - camX) * S + W2, by = y => (y - camY) * S + H2;
    const rx = x => (x - camX) * S * k + W2, ry = y => (y - camY) * S * k + H2;
    // per-building constants
    if (b._fac === undefined) {
      const hh = hash2(b.i, 77);
      b._fac = b.fc ? hx(b.fc) : FACADES[(hh * FACADES.length) | 0];
      if ((b.rf === 'gable' || b.rf === 'hip') && b.r.length === 1) b._ridge = ridgeOf(b.r[0]);
      b._roof = hx(b.c); if (Math.max(...b._roof) < 56) b._roof = b._roof.map(v => v * 0.4 + 40); // lift near-black roofs
      b._neon = (!b.fc && hash2(b.i, 5) < 0.14 && b.h > 7 && b.h < 40) ? (hash2(b.i, 9) * NEON.length) | 0 : undefined;
      b._sign = [];
      for (const ring of b.r) { let s = 0; for (let i = 0; i < ring.length; i += 2) { const j = (i + 2) % ring.length; s += ring[i] * ring[j + 1] - ring[j] * ring[i + 1]; } b._sign.push(s > 0 ? 1 : -1); }
    }
    const fac = b._fac;
    // walls
    const walls = [];
    b._neonEdge = null;
    for (let ri = 0; ri < b.r.length; ri++) {
      const r = b.r[ri], sg = b._sign[ri] * (ri === 0 ? 1 : 1);
      for (let i = 0; i < r.length; i += 2) {
        const j = (i + 2) % r.length;
        const ax = r[i], ay = r[i + 1], cx = r[j], cy = r[j + 1];
        const dx = cx - ax, dy = cy - ay, len = Math.hypot(dx, dy); if (len < 0.3) continue;
        const nx = sg * dy / len, ny = -sg * dx / len;
        const mx = (ax + cx) / 2, my = (ay + cy) / 2;
        if (nx * (camX - mx) + ny * (camY - my) <= 0) continue;
        walls.push([ax, ay, cx, cy, nx, ny, len, (camX - mx) ** 2 + (camY - my) ** 2]);
      }
    }
    walls.sort((a, b2) => b2[7] - a[7]);
    const litK = 0.5 + 0.5 * (1 - o.night);
    const flood = b.fl && lights ? o.night * 0.85 : 0;
    const wk = flood ? [lerp(ambK[0], 1.0, flood), lerp(ambK[1], 0.86, flood), lerp(ambK[2], 0.66, flood)] : ambK;
    for (const w of walls) {
      const [ax, ay, cx, cy, nx, ny, len] = w;
      const shade = 0.52 + 0.42 * Math.max(0, nx * -0.6 + ny * 0.8) * litK + 0.06;
      ctx.fillStyle = `rgb(${fac[0] * shade * wk[0] | 0},${fac[1] * shade * wk[1] | 0},${fac[2] * shade * wk[2] | 0})`;
      ctx.beginPath(); ctx.moveTo(bx(ax), by(ay)); ctx.lineTo(bx(cx), by(cy)); ctx.lineTo(rx(cx), ry(cy)); ctx.lineTo(rx(ax), ry(ay)); ctx.closePath(); ctx.fill();
      if (flood) { // floodlight wash: bright at the base, fading upwards
        const gr = ctx.createLinearGradient(bx(ax), by(ay), rx(ax), ry(ay));
        gr.addColorStop(0, `rgba(255,214,150,${0.35 * flood})`); gr.addColorStop(1, 'rgba(255,214,150,0)');
        ctx.fillStyle = gr; ctx.fill();
      }
      if (b.wn && b.wn !== 'none' && len >= 2) { this._lmWindows(b, h, ax, ay, cx, cy, len, o, wk); }
      // windows: perspective quads, batched per wall (one path per colour)
      else if (!b.wn && h >= 4.5 && len >= 2.4) {
        const floors = Math.max(1, Math.floor((h - 1) / 3.1));
        const nwin = Math.max(1, Math.floor(len / 3));
        const hw = Math.min(0.65, len / nwin * 0.3) / len;
        const dark = new Path2D(), lit = [new Path2D(), new Path2D(), new Path2D()];
        let nl = 0;
        const W2_ = W2, H2_ = H2;
        const P = (t, z) => { const kk = o.Hc / (o.Hc - z); return [(ax + (cx - ax) * t - camX) * S * kk + W2_, (ay + (cy - ay) * t - camY) * S * kk + H2_]; };
        for (let f = 0; f < floors; f++) {
          const z0 = 1.0 + f * 3.1, z1 = z0 + 1.5; if (z1 > h - 0.5) break;
          for (let q = 0; q < nwin; q++) {
            const t = (q + 0.5) / nwin;
            const hsh = hash2(b.i * 131 + f * 17 + i2(ax, ay), q * 7 + 3);
            const a0 = P(t - hw, z0), a1 = P(t + hw, z0), a2 = P(t + hw, z1), a3 = P(t - hw, z1);
            let path = dark;
            if (lights && hsh < o.litFrac) { path = lit[hsh < o.litFrac * 0.25 ? 0 : hsh < o.litFrac * 0.45 ? 1 : 2]; nl++; }
            path.moveTo(a0[0], a0[1]); path.lineTo(a1[0], a1[1]); path.lineTo(a2[0], a2[1]); path.lineTo(a3[0], a3[1]); path.closePath();
          }
        }
        const g0 = lights ? 0.5 : 0.75;
        ctx.fillStyle = `rgb(${46 * g0 * ambK[0] + 8 | 0},${62 * g0 * ambK[1] + 8 | 0},${84 * g0 * ambK[2] + 12 | 0})`; ctx.fill(dark);
        if (nl) {
          const cols = ['#a8d0ff', '#ffe9c0', '#ffc870'];
          glow.save(); glow.scale(0.5, 0.5); glow.globalAlpha = 0.6 * o.night;
          for (let q = 0; q < 3; q++) { ctx.fillStyle = cols[q]; ctx.fill(lit[q]); glow.fillStyle = cols[q]; glow.fill(lit[q]); }
          glow.restore();
        }
      }
      // neon strip on the longest visible wall
      if (b._neon !== undefined && len > 6 && !b._neonEdge) {
        b._neonEdge = [(ax + cx) / 2 + nx * 2, (ay + cy) / 2 + ny * 2];
        const zh = Math.min(h - 1, 4.2), kk = o.Hc / (o.Hc - zh);
        const p0x = (ax + (cx - ax) * 0.2 - camX) * S * kk + W2, p0y = (ay + (cy - ay) * 0.2 - camY) * S * kk + H2;
        const p1x = (ax + (cx - ax) * 0.8 - camX) * S * kk + W2, p1y = (ay + (cy - ay) * 0.8 - camY) * S * kk + H2;
        const col = NEON[b._neon];
        const on = !lights || ((o.time * 1.3 + b.i) % 7) > 0.15;
        ctx.strokeStyle = on && lights ? col : `rgb(${90 * ambK[0] | 0},${90 * ambK[1] | 0},${96 * ambK[2] | 0})`; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(p0x, p0y); ctx.lineTo(p1x, p1y); ctx.stroke();
        if (on && lights) { glow.globalAlpha = 1; glow.strokeStyle = col; glow.lineWidth = 1.5; glow.beginPath(); glow.moveTo(p0x / 2, p0y / 2); glow.lineTo(p1x / 2, p1y / 2); glow.stroke(); }
      }
    }
    // roof
    let rc = b._roof;
    if (o.snow > 0.15) { const s = clamp(o.snow * 0.75, 0, 0.62); rc = rc.map((v, i) => lerp(v, [226, 232, 240][i], s)); }
    const rk = flood ? [lerp(ambK[0], 0.8, flood * 0.6), lerp(ambK[1], 0.72, flood * 0.6), lerp(ambK[2], 0.6, flood * 0.6)] : ambK;
    ctx.fillStyle = `rgb(${rc[0] * rk[0] | 0},${rc[1] * rk[1] | 0},${rc[2] * rk[2] | 0})`;
    ctx.beginPath();
    for (const r of b.r) { for (let i = 0; i < r.length; i += 2) { const X = rx(r[i]), Y = ry(r[i + 1]); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); } ctx.closePath(); }
    ctx.fill('evenodd');
    if (b.rf) { this._lmRoof(b, h, k, rx, ry, rc, { ...o, ambK: rk }); return; }
    // roof texture anchored to the world at roof height
    if (!this._roofPat) this._roofPat = this._roofTex.map(c => ctx.createPattern(c, 'repeat'));
    const bbA = (b.bb[2] - b.bb[0]) * (b.bb[3] - b.bb[1]);
    const rt = b.k === 'church' ? 1 : bbA > 900 ? (b.i % 2 ? 0 : 3) : bbA < 250 ? 2 : (b.i % 3 === 0 ? 1 : b.i % 3 === 1 ? 2 : 0);
    const pat = this._roofPat[rt], zs = k * S / PPM;
    pat.setTransform(new DOMMatrix().translate(rx(0), ry(0)).rotate(rt === 1 || rt === 2 ? (b.i * 37) % 180 : 0).scale(zs));
    ctx.fillStyle = pat; ctx.fill('evenodd');
    // parapet / eaves rim
    ctx.strokeStyle = `rgba(0,0,0,${0.35 * (o.ambK[1])})`; ctx.lineWidth = 2.2; ctx.stroke();
    const rim = o.snow > 0.3 ? 0.62 : 1.25, rimA = o.snow > 0.3 ? 0 : 14;
    ctx.strokeStyle = `rgb(${Math.min(255, rc[0] * rim + rimA) * ambK[0] | 0},${Math.min(255, rc[1] * rim + rimA) * ambK[1] | 0},${Math.min(255, rc[2] * rim + rimA) * ambK[2] | 0})`;
    ctx.lineWidth = 1; ctx.stroke();
    // roof clutter (vents / AC units) on big flat roofs
    const bb = b.bb, area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
    if (area > 300 && h > 6) {
      const n = Math.min(4, area / 400 | 0);
      ctx.fillStyle = `rgb(${rc[0] * 0.6 * ambK[0] | 0},${rc[1] * 0.6 * ambK[1] | 0},${rc[2] * 0.6 * ambK[2] | 0})`;
      for (let q = 0; q < n; q++) {
        const px = lerp(b.cx, bb[0] + (bb[2] - bb[0]) * hash2(b.i, q), 0.35), py = lerp(b.cy, bb[1] + (bb[3] - bb[1]) * hash2(q, b.i), 0.35);
        ctx.fillRect(rx(px) | 0, ry(py) | 0, Math.max(2, S * 1.2 | 0), Math.max(2, S * 0.9 | 0));
      }
    }
    // occlude glow behind this roof
    if (lights) {
      glow.globalCompositeOperation = 'destination-out'; glow.globalAlpha = 1; glow.fillStyle = '#000'; glow.beginPath();
      for (const r of b.r) { for (let i = 0; i < r.length; i += 2) { const X = rx(r[i]) / 2, Y = ry(r[i + 1]) / 2; i ? glow.lineTo(X, Y) : glow.moveTo(X, Y); } glow.closePath(); }
      glow.fill('evenodd'); glow.globalCompositeOperation = 'lighter';
    }
  }

  // Landmark windows: arch (church), glass (curtain wall), band (ribbon windows)
  _lmWindows(b, h, ax, ay, cx, cy, len, o, wk) {
    const { ctx, glow, S, camX, camY } = o, W2 = this.W / 2, H2 = this.H / 2;
    const P = (t, z) => { const kk = o.Hc / (o.Hc - Math.min(z, o.Hc * 0.66)); return [(ax + (cx - ax) * t - camX) * S * kk + W2, (ay + (cy - ay) * t - camY) * S * kk + H2]; };
    const quad = (path, t0, t1, z0, z1, arch) => {
      const a0 = P(t0, z0), a1 = P(t1, z0), a2 = P(t1, z1), a3 = P(t0, z1);
      path.moveTo(a0[0], a0[1]); path.lineTo(a1[0], a1[1]); path.lineTo(a2[0], a2[1]);
      if (arch) { const ap = P((t0 + t1) / 2, z1 + arch); path.lineTo(ap[0], ap[1]); }
      path.lineTo(a3[0], a3[1]); path.closePath();
    };
    const dark = new Path2D(), lit = new Path2D();
    let nl = 0;
    const night = o.lights ? o.night : 0;
    if (b.wn === 'arch') {
      const n = Math.max(1, Math.floor(len / 4.5)), hw = Math.min(0.7, len / n * 0.2) / len;
      if (b.pt) { // belfry openings near the top of the tower
        for (let q = 0; q < 2; q++) { const t = (q + 1) / 3; quad(night > 0.1 ? lit : dark, t - 0.09, t + 0.09, h - 5, h - 2, 0.8); }
        quad(dark, 0.42, 0.58, 2, 5.5, 1.2);
      } else {
        const z0 = 2.5, z1 = Math.max(z0 + 2, h - 4);
        for (let q = 0; q < n; q++) { const t = (q + 0.5) / n; quad(night > 0.1 ? lit : dark, t - hw, t + hw, z0, z1, 1.2); nl++; }
      }
      ctx.fillStyle = `rgb(${40 * wk[0] + 10 | 0},${46 * wk[1] + 10 | 0},${58 * wk[2] + 14 | 0})`; ctx.fill(dark);
      if (night > 0.1) {
        const g = ctx.createLinearGradient(...P(0, 2), ...P(1, 2)); g.addColorStop(0, '#ffb24a'); g.addColorStop(0.5, '#ff5a7a'); g.addColorStop(1, '#5aa0ff');
        ctx.fillStyle = g; ctx.globalAlpha = 0.5 + night * 0.5; ctx.fill(lit); ctx.globalAlpha = 1;
        glow.save(); glow.scale(0.5, 0.5); glow.globalAlpha = 0.7 * night; glow.fillStyle = '#ffb060'; glow.fill(lit); glow.restore();
      }
      return;
    }
    const floors = Math.max(1, Math.floor((h - 1) / 3.1));
    const glass = b.wn === 'glass';
    const nwin = glass ? Math.max(1, Math.floor(len / 1.6)) : 1;
    const gap = glass ? 0.12 : 0.04;
    for (let f = 0; f < floors; f++) {
      const z0 = (glass ? 0.4 : 1.1) + f * 3.1, z1 = z0 + (glass ? 2.5 : 1.3); if (z1 > h - 0.3) break;
      for (let q = 0; q < nwin; q++) {
        const t0 = q / nwin + gap / nwin, t1 = (q + 1) / nwin - gap / nwin;
        const hsh = hash2(b.i * 131 + f * 17, q * 7 + 3);
        if (night > 0.05 && hsh < o.litFrac * (glass ? 1.15 : 1.3)) { quad(lit, t0, t1, z0, z1); nl++; } else quad(dark, t0, t1, z0, z1);
      }
    }
    const sky = glass ? [120, 170, 210] : [60, 76, 98];
    const g0 = o.lights ? 0.45 : 0.85;
    ctx.fillStyle = `rgb(${sky[0] * g0 * wk[0] | 0},${sky[1] * g0 * wk[1] | 0},${sky[2] * g0 * wk[2] | 0})`; ctx.fill(dark);
    if (nl) {
      ctx.fillStyle = glass ? '#a9d2f0' : '#ffe2a8'; ctx.fill(lit);
      glow.save(); glow.scale(0.5, 0.5); glow.globalAlpha = 0.8 * night; glow.fillStyle = glass ? '#9cc8ff' : '#ffcc80'; glow.fill(lit); glow.restore();
    }
  }

  // Landmark roofs: gable/hip ridge, copper spire, glowing crown
  _lmRoof(b, h, k, rx, ry, rc, o) {
    const { ctx, glow, ambK, S, camX, camY } = o, W2 = this.W / 2, H2 = this.H / 2;
    const roofPath = () => { ctx.beginPath(); for (const r of b.r) { for (let i = 0; i < r.length; i += 2) { const X = rx(r[i]), Y = ry(r[i + 1]); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); } ctx.closePath(); } };
    const col = (c, m = 1) => `rgb(${Math.min(255, c[0] * m) * ambK[0] | 0},${Math.min(255, c[1] * m) * ambK[1] | 0},${Math.min(255, c[2] * m) * ambK[2] | 0})`;
    if (b._ridge) {
      const [x0, y0, x1, y1, hw] = b._ridge;
      const rise = Math.min(hw * 0.5, 4), hz = Math.min(h + rise, o.Hc * 0.7), kk = o.Hc / (o.Hc - hz);
      const RX = x => (x - camX) * S * kk + W2, RY = y => (y - camY) * S * kk + H2;
      const inset = b.rf === 'hip' ? hw * 0.9 : 0;
      const L = Math.hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / L, uy = (y1 - y0) / L;
      const p0 = [x0 + ux * inset, y0 + uy * inset], p1 = [x1 - ux * inset, y1 - uy * inset];
      // shade the half facing away from the light
      ctx.save(); roofPath(); ctx.clip('evenodd');
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      const nx = -uy, ny = ux, far = 400;
      ctx.beginPath();
      ctx.moveTo(RX(p0[0]) - ux * far, RY(p0[1]) - uy * far); ctx.lineTo(RX(p1[0]) + ux * far, RY(p1[1]) + uy * far);
      ctx.lineTo(RX(p1[0]) + ux * far + nx * far, RY(p1[1]) + uy * far + ny * far); ctx.lineTo(RX(p0[0]) - ux * far + nx * far, RY(p0[1]) - uy * far + ny * far);
      ctx.fill();
      // copper seams
      ctx.strokeStyle = 'rgba(0,0,0,0.2)'; ctx.lineWidth = 1;
      for (let t = 0.04; t < 1; t += Math.max(0.03, 3 / L)) { const qx = x0 + (x1 - x0) * t, qy = y0 + (y1 - y0) * t; ctx.beginPath(); ctx.moveTo(RX(qx), RY(qy)); ctx.lineTo(rx(qx + nx * hw * 1.3), ry(qy + ny * hw * 1.3)); ctx.moveTo(RX(qx), RY(qy)); ctx.lineTo(rx(qx - nx * hw * 1.3), ry(qy - ny * hw * 1.3)); ctx.stroke(); }
      ctx.restore();
      ctx.strokeStyle = col(rc, 1.35); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(RX(p0[0]), RY(p0[1])); ctx.lineTo(RX(p1[0]), RY(p1[1])); ctx.stroke();
      if (b.rf === 'hip') {
        ctx.lineWidth = 1; ctx.strokeStyle = col(rc, 1.15);
        for (const [px, py, s0] of [[p0[0], p0[1], -1], [p1[0], p1[1], 1]]) for (const sd of [-1, 1]) {
          ctx.beginPath(); ctx.moveTo(RX(px), RY(py)); ctx.lineTo(rx(px + ux * s0 * inset + nx * sd * hw), ry(py + uy * s0 * inset + ny * sd * hw)); ctx.stroke();
        }
      }
    } else if (b.rf === 'spire') {
      const az = Math.min(h + Math.max(4, ((b.sp || b.h + 10) - b.h) * 0.3), o.Hc * 0.62), ka = o.Hc / (o.Hc - az);
      const AX = (b.cx - camX) * S * ka + W2, AY = (b.cy - camY) * S * ka + H2;
      const r = b.r[0], faces = [];
      for (let i = 0; i < r.length; i += 2) {
        const j = (i + 2) % r.length, mx = (r[i] + r[j]) / 2, my = (r[i + 1] + r[j + 1]) / 2;
        const nx = mx - b.cx, ny = my - b.cy, nl = Math.hypot(nx, ny) || 1;
        faces.push([r[i], r[i + 1], r[j], r[j + 1], nx / nl, ny / nl, (camX - mx) ** 2 + (camY - my) ** 2]);
      }
      faces.sort((a, c) => c[6] - a[6]);
      for (const [ax, ay, cx, cy, nx, ny] of faces) {
        const sh = 0.6 + 0.5 * Math.max(0, nx * -0.6 + ny * 0.8);
        ctx.fillStyle = col(rc, sh);
        ctx.beginPath(); ctx.moveTo(rx(ax), ry(ay)); ctx.lineTo(rx(cx), ry(cy)); ctx.lineTo(AX, AY); ctx.closePath(); ctx.fill();
      }
      // gilded orb + cross at the tip
      ctx.fillStyle = '#ffd86a'; ctx.fillRect(Math.round(AX) - 1, Math.round(AY) - 1, 2, 2);
      if (o.lights) { glow.globalAlpha = 0.9 * o.night; glow.fillStyle = '#ffcc66'; glow.fillRect(AX / 2 - 1, AY / 2 - 1, 2, 2); glow.globalAlpha = 1; }
      // spire occludes glow behind it
      return;
    } else if (b.rf === 'crown') {
      // sky bar: glowing ring around the top, inner dark deck
      ctx.save(); roofPath(); ctx.clip('evenodd');
      ctx.strokeStyle = col(rc, 0.6); ctx.lineWidth = 3 * S / PPM; roofPath(); ctx.stroke(); ctx.restore();
      ctx.fillStyle = col(rc, 1.5); ctx.beginPath();
      { const r = b.r[0]; for (let i = 0; i < r.length; i += 2) { const X = rx(lerp(b.cx, r[i], 0.72)), Y = ry(lerp(b.cy, r[i + 1], 0.72)); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); } ctx.closePath(); ctx.fill(); }
      const neon = b.fc === '#5d86a6' ? '#5ef0ff' : '#ff4fd8';
      const on = o.lights ? 1 : 0.55;
      roofPath(); ctx.strokeStyle = on > 0.6 ? neon : `rgb(${150 * ambK[0] | 0},${200 * ambK[1] | 0},${210 * ambK[2] | 0})`; ctx.lineWidth = 1; ctx.stroke();
      if (o.lights) {
        glow.save(); glow.scale(0.5, 0.5); glow.globalAlpha = Math.max(0.4, o.night); glow.strokeStyle = neon; glow.lineWidth = 3;
        glow.beginPath(); for (const r of b.r) { for (let i = 0; i < r.length; i += 2) { const X = rx(r[i]), Y = ry(r[i + 1]); i ? glow.lineTo(X, Y) : glow.moveTo(X, Y); } glow.closePath(); } glow.stroke(); glow.restore();
      }
      // antenna / helipad mark
      ctx.fillStyle = col([230, 230, 230]); const X = rx(b.cx), Y = ry(b.cy); ctx.fillRect(Math.round(X) - 1, Math.round(Y) - 1, 3, 3);
      if (o.lights && (o.time * 1.2 | 0) % 2) { ctx.fillStyle = '#ff2030'; ctx.fillRect(Math.round(X), Math.round(Y), 1, 1); glow.globalAlpha = 1; glow.fillStyle = '#ff2030'; glow.fillRect(X / 2 - 1, Y / 2 - 1, 2, 2); }
    }
    roofPath(); ctx.strokeStyle = `rgba(0,0,0,${0.35 * ambK[1]})`; ctx.lineWidth = 1; ctx.stroke();
    if (o.lights) {
      glow.globalCompositeOperation = 'destination-out'; glow.globalAlpha = 1; glow.fillStyle = '#000'; glow.beginPath();
      for (const r of b.r) { for (let i = 0; i < r.length; i += 2) { const X = rx(r[i]) / 2, Y = ry(r[i + 1]) / 2; i ? glow.lineTo(X, Y) : glow.moveTo(X, Y); } glow.closePath(); }
      glow.fill('evenodd'); glow.globalCompositeOperation = 'lighter';
    }
  }

  _weather(v, dt, ambK, lights) {
    const ctx = this.ctx, W = this.W, H = this.H;
    const k = v.weather;
    const rain = k === 'rain' || k === 'storm', snow = k === 'snow';
    const target = rain ? (k === 'storm' ? 700 : 380) * (0.5 + v.wi * 0.5) * (W * H / 120000) : snow ? 420 * (0.5 + v.wi * 0.5) * (W * H / 120000) : 0;
    while (this.wx.length < target) this.wx.push({ x: Math.random() * W, y: Math.random() * H, z: Math.random(), t: Math.random() });
    if (this.wx.length > target) this.wx.length = Math.floor(target);
    const camDX = (this._lcx === undefined ? 0 : (this.cam.x - this._lcx) * this.cam.S), camDY = (this._lcy === undefined ? 0 : (this.cam.y - this._lcy) * this.cam.S);
    this._lcx = this.cam.x; this._lcy = this.cam.y;
    if (rain) {
      ctx.strokeStyle = `rgba(${170 * ambK[0] + 40 | 0},${190 * ambK[1] + 40 | 0},${220 * ambK[2] + 40 | 0},0.55)`; ctx.lineWidth = 1; ctx.beginPath();
      const wind = k === 'storm' ? 0.5 : 0.25;
      for (const p of this.wx) {
        const sp = 260 + p.z * 200;
        p.x += (wind * sp) * dt - camDX * (0.6 + p.z * 0.6); p.y += sp * dt - camDY * (0.6 + p.z * 0.6);
        p.t -= dt * (1.2 + p.z);
        if (p.t <= 0 || p.y > H + 10 || p.x > W + 10 || p.x < -10 || p.y < -10) {
          if (p.t <= 0 && Math.random() < 0.6) { ctx.moveTo(p.x - 1, p.y); ctx.lineTo(p.x + 1, p.y); }
          p.x = Math.random() * (W + 40) - 40; p.y = Math.random() * H - 20; p.t = 0.2 + Math.random() * 0.6;
        }
        const l = 3 + p.z * 4; ctx.moveTo(p.x | 0, p.y | 0); ctx.lineTo((p.x - wind * l) | 0, (p.y - l) | 0);
      }
      ctx.stroke();
      if (k === 'storm' && Math.random() < dt / 7) { this.flash = 1; this.onThunder && this.onThunder(); }
    } else if (snow) {
      const night = this.night;
      for (const p of this.wx) {
        const sp = 14 + p.z * 22;
        p.x += (Math.sin(v.time * 1.3 + p.t * 20) * 8 + 10) * dt - camDX * (0.5 + p.z); p.y += sp * dt - camDY * (0.5 + p.z);
        if (p.x < -4) p.x += W + 8; if (p.x > W + 4) p.x -= W + 8; if (p.y > H + 4) p.y -= H + 8; if (p.y < -4) p.y += H + 8;
        const c = 210 + p.z * 45, br = 1 - night * 0.45;
        ctx.fillStyle = `rgba(${c * br | 0},${c * br | 0},${(c + 10) * br | 0},${0.6 + p.z * 0.4})`;
        const s = p.z > 0.75 ? 2 : 1; ctx.fillRect(p.x | 0, p.y | 0, s, s);
      }
    }
  }
}

// Visual (drawn) height: compress tall buildings so the pseudo-3D perspective stays readable.
function visH(h, Hc, cap = 0.6) { return Math.min(h > 18 ? 18 + (h - 18) * 0.45 : h, Hc * cap); }

// Long axis of a footprint's minimum bounding box: [x0, y0, x1, y1, halfWidth] (ridge line)
function ridgeOf(r) {
  let best = null;
  for (let i = 0; i < r.length; i += 2) {
    const j = (i + 2) % r.length, dx = r[j] - r[i], dy = r[j + 1] - r[i + 1], L = Math.hypot(dx, dy); if (L < 0.5) continue;
    const ux = dx / L, uy = dy / L;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (let q = 0; q < r.length; q += 2) { const a = r[q] * ux + r[q + 1] * uy, b = -r[q] * uy + r[q + 1] * ux; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best[0]) best = [area, ux, uy, a0, a1, b0, b1];
  }
  let [, ux, uy, a0, a1, b0, b1] = best;
  if (b1 - b0 > a1 - a0) { [ux, uy] = [-uy, ux]; [a0, a1, b0, b1] = [b0, b1, -a1, -a0]; }
  const bm = (b0 + b1) / 2;
  const P = a => [a * ux - bm * uy, a * uy + bm * ux];
  return [...P(a0), ...P(a1), (b1 - b0) / 2];
}

function hexA(h, a) { const [r, g, b] = hx(h); return `rgba(${r},${g},${b},${a})`; }
function i2(x, y) { return ((x * 13 + y * 7) | 0) & 1023; }
