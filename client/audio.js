// Tiny WebAudio synth: engine, horn, gunshots, explosions, sirens, rain/wind ambience.
export class Audio {
  constructor() { this.ctx = null; this.muted = false; try { this.musicWanted = localStorage.getItem('aros-music') !== '0'; } catch { this.musicWanted = true; } }
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
    const c = this.ctx;
    this.master = c.createGain(); this.master.gain.value = 0.5; this.master.connect(c.destination);
    // noise buffer
    const len = c.sampleRate * 2; this.noise = c.createBuffer(1, len, c.sampleRate);
    const d = this.noise.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    // engine
    this.eng = c.createOscillator(); this.eng.type = 'sawtooth';
    this.eng2 = c.createOscillator(); this.eng2.type = 'square';
    this.engF = c.createBiquadFilter(); this.engF.type = 'lowpass'; this.engF.frequency.value = 400;
    this.engG = c.createGain(); this.engG.gain.value = 0;
    this.eng.connect(this.engF); this.eng2.connect(this.engF); this.engF.connect(this.engG); this.engG.connect(this.master);
    this.eng.start(); this.eng2.start();
    // ambience (rain / wind)
    const amb = c.createBufferSource(); amb.buffer = this.noise; amb.loop = true;
    this.ambF = c.createBiquadFilter(); this.ambF.type = 'bandpass'; this.ambF.frequency.value = 1200; this.ambF.Q.value = 0.4;
    this.ambG = c.createGain(); this.ambG.gain.value = 0;
    amb.connect(this.ambF); this.ambF.connect(this.ambG); this.ambG.connect(this.master); amb.start();
    // siren
    this.sir = c.createOscillator(); this.sir.type = 'triangle'; this.sirG = c.createGain(); this.sirG.gain.value = 0;
    this.sir.connect(this.sirG); this.sirG.connect(this.master); this.sir.start();
    if (this.musicWanted) this.musicOn(true);
  }
  toggle() { this.muted = !this.muted; if (this.master) this.master.gain.value = this.muted ? 0 : 0.5; return this.muted; }
  engine(on, speed, throttle) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const gear = speed % 12, f = 45 + gear * 9 + speed * 1.3 + throttle * 15;
    this.eng.frequency.setTargetAtTime(f, t, 0.05); this.eng2.frequency.setTargetAtTime(f * 0.5, t, 0.05);
    this.engF.frequency.setTargetAtTime(220 + throttle * 380 + speed * 6, t, 0.05);
    this.engG.gain.setTargetAtTime(on ? 0.028 + throttle * 0.022 : 0, t, 0.15);
  }
  ambience(kind, intensity) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const g = kind === 'rain' ? 0.12 : kind === 'storm' ? 0.2 : kind === 'snow' ? 0.04 : 0.02;
    this.ambF.frequency.setTargetAtTime(kind === 'rain' || kind === 'storm' ? 2500 : 500, t, 0.5);
    this.ambG.gain.setTargetAtTime(g * (0.5 + intensity * 0.5), t, 1);
  }
  siren(vol, time) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.sir.frequency.setTargetAtTime(time % 1.2 < 0.6 ? 960 : 720, t, 0.02);
    this.sirG.gain.setTargetAtTime(vol * 0.05, t, 0.1);
  }
  _noiseBurst(dur, freq, vol, type = 'lowpass', q = 1) {
    if (!this.ctx || vol < 0.01) return;
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.noise; s.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.master); s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }
  shot(vol = 1) { this._noiseBurst(0.18, 2200, 0.5 * vol, 'lowpass'); this._noiseBurst(0.05, 5000, 0.3 * vol, 'highpass'); }
  _tone(type, f0, f1, dur, vol) {
    if (!this.ctx || vol < 0.01) return;
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }
  zap(vol = 1) { this._tone('sawtooth', 1800 + Math.random() * 600, 180, 0.12, 0.08 * vol); this._noiseBurst(0.08, 6000, 0.12 * vol, 'highpass'); }
  flame(vol = 1) { this._noiseBurst(0.22, 700, 0.22 * vol, 'bandpass', 0.7); }
  punch(vol = 1) { this._noiseBurst(0.07, 250, 0.6 * vol); }
  rocket(vol = 1) { this._noiseBurst(0.6, 900, 0.4 * vol, 'bandpass', 0.6); this._tone('triangle', 220, 90, 0.4, 0.08 * vol); }
  throw(vol = 1) { this._noiseBurst(0.12, 1600, 0.12 * vol, 'bandpass', 2); }
  pickup(vol = 1) { if (!this.ctx) return; this._tone('square', 660, 1320, 0.12, 0.05 * vol); setTimeout(() => this._tone('square', 990, 1980, 0.1, 0.04 * vol), 70); }
  explosion(vol = 1) { this._noiseBurst(1.6, 300, 0.9 * vol); this._noiseBurst(0.4, 1200, 0.4 * vol); }
  thunder() { setTimeout(() => this._noiseBurst(3, 140, 0.8), 400 + Math.random() * 1500); }
  crash(vol = 1) { this._noiseBurst(0.25, 900, 0.5 * vol, 'bandpass', 0.8); }
  thud(vol = 1) { if (!this.ctx) return; this._tone('sine', 140, 45, 0.18, 0.35 * vol); this._noiseBurst(0.08, 400, 0.35 * vol); }
  // A synthesised human scream: a buzzy voice source through two vowel formants, with a pitch
  // swoop and vibrato. seed picks the voice (low or high, vowel); pain = short and sharp,
  // otherwise a longer panicked scream.
  scream(vol = 1, seed = Math.random() * 1e6, pain = false) {
    return; // screams removed by request
    if (!this.ctx || vol < 0.03) return;
    const now = this.ctx.currentTime;
    if (now < (this._scrT || 0)) return;            // never a wall of screams
    this._scrT = now + (pain ? 0.12 : 0.3);
    const c = this.ctx, t = now + Math.random() * 0.05, r = (k) => ((Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
    const high = r(1) < 0.55, f0 = (high ? 520 : 300) * (0.85 + r(2) * 0.35), dur = pain ? 0.35 + r(3) * 0.2 : 0.7 + r(3) * 0.6;
    const vow = [[850, 1250], [700, 1700], [600, 1000], [950, 1500]][(r(4) * 4) | 0], fk = high ? 1.15 : 1;
    const o = c.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(f0 * 0.75, t); o.frequency.exponentialRampToValueAtTime(f0 * (pain ? 1.3 : 1.15), t + 0.08);
    o.frequency.setValueAtTime(f0 * (pain ? 1.3 : 1.15), t + dur * 0.5); o.frequency.exponentialRampToValueAtTime(f0 * (pain ? 0.7 : 0.85), t + dur);
    const lfo = c.createOscillator(), lg = c.createGain(); lfo.frequency.value = 5.5 + r(5) * 3; lg.gain.value = f0 * 0.035;
    lfo.connect(lg); lg.connect(o.frequency);
    const out = c.createGain(); out.gain.setValueAtTime(0.0001, t); out.gain.exponentialRampToValueAtTime(0.11 * vol, t + 0.04);
    out.gain.setValueAtTime(0.11 * vol, t + dur * 0.65); out.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    for (const [fr, q, g] of [[vow[0] * fk, 7, 1], [vow[1] * fk, 9, 0.6], [3000, 4, 0.15]]) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fr; bp.Q.value = q;
      const bg = c.createGain(); bg.gain.value = g * 3; o.connect(bp); bp.connect(bg); bg.connect(out);
    }
    out.connect(this.master); o.start(t); lfo.start(t); o.stop(t + dur + 0.05); lfo.stop(t + dur + 0.05);
    this._noiseBurst(dur * 0.6, 2600, 0.03 * vol, 'bandpass', 1.5); // breath
  }
  // Shattering glass: a crack, a hiss of shards and a few bright tinkles as they land.
  glass(vol = 1) {
    if (!this.ctx || vol < 0.03) return;
    this._noiseBurst(0.05, 3000, 0.5 * vol, 'highpass');
    this._noiseBurst(0.35, 6500, 0.22 * vol, 'highpass');
    const c = this.ctx;
    for (let i = 0; i < 7; i++) {
      const t = c.currentTime + 0.03 + Math.random() * 0.35, f = 2800 + Math.random() * 4200;
      const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.06 * vol, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12 + Math.random() * 0.15);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.3);
    }
  }
  splat(vol = 1) { this._noiseBurst(0.15, 500, 0.5 * vol); }
  splash(vol = 1) { this._noiseBurst(0.6, 800, 0.4 * vol, 'bandpass'); }
  door(vol = 1) { this._noiseBurst(0.08, 300, 0.4 * vol, 'bandpass', 3); }
  horn(vol = 1) {
    if (!this.ctx || vol < 0.01) return;
    const c = this.ctx, t = c.currentTime;
    for (const f of [392, 494]) {
      const o = c.createOscillator(); o.type = 'square'; o.frequency.value = f;
      const g = c.createGain(); g.gain.setValueAtTime(0.06 * vol, t); g.gain.setValueAtTime(0.06 * vol, t + 0.3); g.gain.linearRampToValueAtTime(0, t + 0.35);
      const fl = c.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 1400;
      o.connect(fl); fl.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.4);
    }
  }
  skid(on) {
    if (!this.ctx) return;
    if (on && !this._sk) {
      const c = this.ctx; const s = c.createBufferSource(); s.buffer = this.noise; s.loop = true;
      const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 6;
      const g = c.createGain(); g.gain.value = 0.12; s.connect(f); f.connect(g); g.connect(this.master); s.start();
      this._sk = { s, g };
    } else if (!on && this._sk) { this._sk.s.stop(); this._sk = null; }
  }
}

// ---------------------------------------------------------------- chiptune music
// A small 4-channel tracker in the style of 8-bit consoles: a 25% pulse lead (with a quiet echo),
// a 12.5% pulse arpeggio over the chord, a triangle bass and noise / pitch-drop drums. The tunes
// are original. Notes are scheduled a little ahead of the audio clock so timing stays tight.
const NOTE = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
const midi = n => { const m = /^([A-G][#b]?)(\d)$/.exec(n); return NOTE[m[1]] + (+m[2] + 1) * 12; };
const hz = m => 440 * Math.pow(2, (m - 69) / 12);
const CH = { m: [0, 3, 7], M: [0, 4, 7], m7: [0, 3, 7, 10], M7: [0, 4, 7, 11], s4: [0, 5, 7] };
// lead: "NOTE:sixteenths" tokens, r = rest; one entry per bar (16 steps)
const SONGS = [
  { name: 'Aros Nights', bpm: 126, swing: 0, chords: ['A3m', 'F3M', 'C3M', 'G3M', 'A3m', 'F3M', 'C3M', 'G3M'], bass: 'oct8', drums: 'beat',
    lead: ['E5:3 A5:3 E5:2 D5:2 C5:2 B4:2 C5:2', 'A4:4 C5:2 F5:4 E5:2 C5:2 A4:2', 'G4:3 C5:3 E5:2 G5:4 E5:2 C5:2', 'D5:4 B4:2 G4:2 r:2 G4:2 A4:2 B4:2',
      'C5:2 E5:2 A5:4 G5:2 E5:2 C5:2 E5:2', 'F5:4 E5:2 C5:2 A4:4 C5:2 D5:2', 'E5:2 G5:2 C6:4 B5:2 G5:2 E5:4', 'D5:6 B4:2 G4:4 r:4'] },
  { name: 'Svartån Drift', bpm: 108, swing: 0.12, chords: ['D3m7', 'G2M', 'A#2M', 'C3M', 'D3m7', 'G2M', 'A#2M', 'C3s4'], bass: 'walk', drums: 'half',
    lead: ['D5:2 F5:2 A5:2 F5:2 G5:4 F5:2 E5:2', 'D5:4 B4:4 G4:2 B4:2 D5:4', 'F5:3 D5:3 A#4:2 C5:2 D5:2 F5:4', 'E5:6 G5:2 E5:2 C5:2 r:4',
      'A5:4 G5:2 F5:2 E5:2 F5:2 D5:4', 'B4:2 D5:2 G5:4 F5:2 D5:2 B4:4', 'A#4:2 D5:2 F5:2 A#5:4 A5:2 F5:4', 'G5:4 E5:4 C5:4 E5:4'] },
  { name: 'Mälaren Sunrise', bpm: 118, swing: 0, chords: ['C3M7', 'A2m7', 'F2M7', 'G2M', 'E3m', 'A2m', 'F2M', 'G2s4'], bass: 'oct8', drums: 'beat',
    lead: ['G5:2 E5:2 C5:2 E5:2 G5:4 B5:4', 'A5:3 E5:3 C5:2 E5:4 G5:4', 'F5:2 A5:2 C6:4 A5:2 F5:2 E5:4', 'D5:4 G5:4 B5:4 D6:4',
      'B5:3 G5:3 E5:2 B4:4 E5:4', 'C6:2 B5:2 A5:4 E5:2 C5:2 A4:4', 'A4:2 C5:2 F5:2 A5:2 G5:4 F5:4', 'G5:8 r:4 D5:2 F5:2'] },
  { name: 'Chase', bpm: 152, swing: 0, chase: 1, chords: ['E3m', 'C3M', 'D3M', 'E3m', 'E3m', 'C3M', 'D3M', 'B2M'], bass: 'gallop', drums: 'drive',
    lead: ['E5:1 r:1 E5:1 r:1 G5:2 E5:2 B5:2 A5:2 G5:2 F#5:2', 'E5:2 G5:2 C6:2 B5:2 G5:2 E5:2 C5:2 E5:2', 'F#5:2 A5:2 D6:4 C6:2 A5:2 F#5:4', 'G5:2 F#5:2 E5:4 B4:2 D5:2 E5:4',
      'B5:1 r:1 B5:1 r:1 A5:2 G5:2 E5:2 G5:2 A5:2 B5:2', 'C6:4 B5:2 G5:2 E5:4 G5:4', 'A5:2 F#5:2 D5:2 F#5:2 A5:2 D6:2 C6:2 A5:2', 'D#5:4 F#5:4 B5:4 A5:4'] },
];
for (const s of SONGS) {
  s.steps = s.lead.map(bar => { const out = new Array(16).fill(null); let i = 0; for (const tok of bar.trim().split(/\s+/)) { const [n, l] = tok.split(':'); if (n !== 'r' && i < 16) out[i] = [midi(n), +l]; i += +l; } return out; });
  s.ch = s.chords.map(c => { const m = /^([A-G]#?)(\d)(\w+)$/.exec(c); return { root: NOTE[m[1]] + (+m[2] + 1) * 12, iv: CH[m[3]] }; });
}
export const SONG_NAMES = SONGS.map(s => s.name);

export const MusicMixin = {
  _pulse(d) {
    const c = this.ctx, N = 32, re = new Float32Array(N), im = new Float32Array(N);
    for (let n = 1; n < N; n++) re[n] = 2 / (n * Math.PI) * Math.sin(n * Math.PI * d);
    return c.createPeriodicWave(re, im);
  },
  musicOn(on) {
    this.musicWanted = on;
    if (!this.ctx) return;
    if (!this.mus) {
      const c = this.ctx;
      this.musG = c.createGain(); this.musG.gain.value = 0; this.musG.connect(this.master);
      this.w25 = this._pulse(0.25); this.w12 = this._pulse(0.125);
      this.mus = { song: 0, bar: 0, step: 0, t: 0, loops: 0, intense: false };
      setInterval(() => this._musTick(), 40);
    }
    const t = this.ctx.currentTime;
    this.musG.gain.cancelScheduledValues(t); this.musG.gain.setTargetAtTime(on ? 0.2 : 0, t, 0.3);
    if (on && this.mus.t < t) this.mus.t = t + 0.1;
  },
  musicIntense(v) { if (this.mus) this.mus.wantChase = v; },
  _musNote(wave, f, t, dur, vol, slide = 0) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    if (typeof wave === 'string') o.type = wave; else o.setPeriodicWave(wave);
    o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(f * slide, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.006);
    g.gain.setValueAtTime(vol * 0.75, t + Math.min(dur * 0.4, 0.08)); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.musG); o.start(t); o.stop(t + dur + 0.02);
  },
  _musNoise(t, dur, vol, freq, type = 'highpass') {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noise; f.type = type; f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(this.musG); s.start(t, Math.random()); s.stop(t + dur + 0.02);
  },
  _musTick() {
    const M = this.mus, c = this.ctx;
    if (!this.musicWanted || !c || c.state !== 'running') return;
    const now = c.currentTime;
    if (M.t < now - 0.25) M.t = now + 0.05;            // tab was asleep: pick up from here
    while (M.t < now + 0.15) {
      const S = SONGS[M.song], sp = 60 / S.bpm / 4, st = M.step, ch = S.ch[M.bar], bar = S.steps[M.bar];
      const t = M.t + (st % 2 ? S.swing * sp : 0);
      // lead + echo
      const ld = bar[st];
      if (ld) { const d = ld[1] * sp * 0.92; this._musNote(this.w25, hz(ld[0]), t, d, 0.13); this._musNote(this.w25, hz(ld[0]), t + sp * 3, d, 0.04); }
      // arpeggio: chord tones cycling every 16th, an octave up
      const iv = ch.iv; this._musNote(this.w12, hz(ch.root + 12 + iv[st % iv.length]), t, sp * 0.8, 0.035);
      // bass
      const root = ch.root - 12;
      if (S.bass === 'oct8') { if (st % 2 === 0) this._musNote('triangle', hz(root + (st % 4 === 2 ? 12 : 0)), t, sp * 1.7, 0.3); }
      else if (S.bass === 'gallop') { if (st % 4 !== 1) this._musNote('triangle', hz(root + (st % 8 === 6 ? 12 : 0)), t, sp * 0.9, 0.3); }
      else if (st % 4 === 0) { const w = [0, 7, 12, iv[1]][(st / 4) | 0]; this._musNote('triangle', hz(root + w), t, sp * 3.6, 0.3); }
      // drums
      const kick = S.drums === 'half' ? st === 0 || st === 10 : S.drums === 'drive' ? st % 4 === 0 || st === 14 : st === 0 || st === 8 || st === 10;
      const snare = S.drums === 'half' ? st === 8 : st === 4 || st === 12;
      if (kick) this._musNote('triangle', 150, t, 0.12, 0.45, 0.3);
      if (snare) { this._musNoise(t, 0.12, 0.2, 1800, 'bandpass'); this._musNote('triangle', 220, t, 0.06, 0.15, 0.5); }
      if (st % 2 === 0 || S.drums === 'drive') this._musNoise(t, 0.03, st % 4 === 2 ? 0.07 : 0.035, 7000);
      // advance
      M.t += sp;
      if (++M.step === 16) {
        M.step = 0;
        if (++M.bar === 8) {
          M.bar = 0; M.loops++;
          const chase = SONGS.findIndex(s => s.chase);
          if (M.wantChase && M.song !== chase) { M.song = chase; M.loops = 0; }
          else if (!M.wantChase && (M.song === chase || M.loops >= 2)) { M.loops = 0; M.song = M.song === chase ? (M.last ?? 0) : (M.song + 1) % chase; M.last = M.song; }
        }
      }
    }
  },
};
Object.assign(Audio.prototype, MusicMixin);
