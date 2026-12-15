// Tiny WebAudio synth: engine, horn, gunshots, explosions, sirens, rain/wind ambience.
export class Audio {
  constructor() { this.ctx = null; this.muted = false; }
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
