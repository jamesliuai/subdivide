// Audio: a WebAudio engine with an accurate "heard time" clock, a small set of
// synthesised voices (metronome, tap sounds, marimba, pad) and a generated
// reverb.
//
// Time domains
//   ctx time   – AudioContext.currentTime, what is being *rendered*
//   heard time – the ctx time of the sample currently leaving the speakers.
// A sound scheduled at ctx time T is heard when heard time == T, so the game
// keeps one clock (heard time) for visuals, input and scheduling alike.

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---- tap sounds --------------------------------------------------------------
// One-shots rendered into buffers once, when audio starts, so a tap costs a
// single buffer source and starts on the next audio frame.

/**
 * Render a percussive hit: damped sine modes for the body, soft-clipped
 * together, over a burst of band-limited noise for the attack.
 *   modes   [hz, amp, decay s, glide] – glide is where the pitch settles, as a ratio
 *   drive   soft-clip amount for the modes (adds bite); 0 for none
 *   noise   { amp, decay, hp, lp } – white noise through one-pole filters (Hz)
 *   crackle [[delay s, amp]] – extra noise kicks, the fibres giving way
 */
export function renderHit(sr, { len, modes, drive = 0, noise, crackle = [] }, rand = Math.random) {
  const n = Math.floor(sr * len);
  const out = new Float32Array(n);
  const vs = modes.map(([hz, amp, decay, glide = 1]) => ({
    amp,
    ph: rand() * 0.5,
    w: (2 * Math.PI * hz) / sr,
    wEnd: (2 * Math.PI * hz * glide) / sr,
    k: Math.exp(-1 / (decay * sr)),
    kg: Math.exp(-1 / (0.5 * decay * sr)),
    env: 1,
  }));
  const pole = (hz) => 1 - Math.exp((-2 * Math.PI * hz) / sr);
  const aHp = noise.hp ? pole(noise.hp) : 0;
  const aLp = noise.lp ? pole(noise.lp) : 1;
  const kN = Math.exp(-1 / (noise.decay * sr));
  const kicks = new Map(crackle.map(([at, amp]) => [Math.round(at * sr), amp * noise.amp]));
  const norm = drive ? Math.tanh(drive) : 1;
  const fadeIn = 0.0002 * sr;
  const fadeOut = 0.004 * sr;
  let hpS = 0;
  let lpS = 0;
  let envN = noise.amp;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    let tone = 0;
    for (const v of vs) {
      tone += v.amp * v.env * Math.sin(v.ph);
      v.ph += v.w;
      v.w = v.wEnd + (v.w - v.wEnd) * v.kg;
      v.env *= v.k;
    }
    if (drive) tone = Math.tanh(tone * drive) / norm;
    const x = rand() * 2 - 1;
    hpS += aHp * (x - hpS);
    lpS += aLp * ((aHp ? x - hpS : x) - lpS);
    if (kicks.has(i)) envN += kicks.get(i);
    const y = (tone + lpS * envN) * Math.min(1, i / fadeIn, (n - 1 - i) / fadeOut);
    envN *= kN;
    out[i] = y;
    peak = Math.max(peak, Math.abs(y));
  }
  for (let i = 0; i < n; i++) out[i] /= peak || 1;
  return out;
}

/** A dry wooden snap, like a stick breaking: a rim-click core, a short woody
 * ring and a crack on top. */
export const SNAP = {
  len: 0.12,
  modes: [
    [520, 0.34, 0.008, 0.92],
    [1760, 0.5, 0.009],
    [2700, 0.32, 0.016],
    [4300, 0.12, 0.005],
    [180, 0.16, 0.012, 0.85],
  ],
  drive: 1.6,
  noise: { amp: 1.1, decay: 0.004, hp: 2000, lp: 12000 },
  crackle: [
    [0.0021, 0.5],
    [0.0054, 0.22],
  ],
};

/** The same stick, muffled: no crack, lower, dead. For a tap with no note.
 * Kept above ~250 Hz so phone and laptop speakers still play it. */
export const DUD = {
  len: 0.13,
  modes: [
    [260, 0.45, 0.02, 0.8],
    [520, 0.4, 0.013],
    [950, 0.18, 0.006],
  ],
  noise: { amp: 0.5, decay: 0.008, lp: 1200 },
};

const retune = (p, r) => ({ ...p, modes: p.modes.map(([hz, ...rest]) => [hz * r, ...rest]) });

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.offset = null; // heard - perf/1000
    this.ready = false;
    this.vol = { metronome: 0.8, taps: 0.8 };
    this._lastSnap = -1;
  }

  init() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 12;
    comp.ratio.value = 3;
    comp.attack.value = 0.003;
    comp.release.value = 0.2;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    comp.connect(this.master).connect(ctx.destination);

    this.bus = ctx.createGain();
    this.bus.connect(comp);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this._impulse(2.6, 2.4);
    this.reverbOut = ctx.createGain();
    this.reverbOut.gain.value = 0.5;
    this.reverb.connect(this.reverbOut).connect(comp);

    this.metroBus = ctx.createGain();
    this.metroBus.connect(this.bus);
    this.musicBus = ctx.createGain();
    this.musicBus.connect(this.bus);
    this.musicSend = ctx.createGain();
    this.musicSend.gain.value = 0.32;
    this.musicBus.connect(this.musicSend).connect(this.reverb);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.7;
    this.sfxBus.connect(this.bus);
    this.tapBus = ctx.createGain();
    this.tapBus.connect(this.bus);

    // a few takes of each tap sound, slightly apart, so repeats don't sound
    // like a machine
    const sr = ctx.sampleRate;
    const take = (preset, r) => {
      const data = renderHit(sr, retune(preset, r));
      const b = ctx.createBuffer(1, data.length, sr);
      b.copyToChannel(data, 0);
      return b;
    };
    this._snaps = [0.97, 0.99, 1.01, 1.03].map((r) => take(SNAP, r));
    this._duds = [0.98, 1.02].map((r) => take(DUD, r));

    // a gentle low-pass on the pad so it sits underneath everything
    this.padBus = ctx.createGain();
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = 'lowpass';
    this.padFilter.frequency.value = 1200;
    this.padFilter.Q.value = 0.4;
    this.padBus.connect(this.padFilter).connect(this.musicBus);

    this.applyVolumes();
    this.ready = true;
    return ctx;
  }

  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.metroBus.gain.setTargetAtTime(this.vol.metronome * 0.9, t, 0.02);
    // taps make either the snap or, with Melody on, the notes and chords
    this.tapBus.gain.setTargetAtTime(this.vol.taps, t, 0.02);
    this.musicBus.gain.setTargetAtTime(this.vol.taps, t, 0.02);
  }

  async resume() {
    if (this.ctx && this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch (e) {
        /* ignored: needs a gesture */
      }
    }
    this.offset = null;
  }

  async suspend() {
    if (this.ctx && this.ctx.state === 'running') await this.ctx.suspend();
  }

  // ---- clock ---------------------------------------------------------------
  sync() {
    const ctx = this.ctx;
    if (!ctx) return;
    const perf = performance.now();
    let sample;
    if (ctx.getOutputTimestamp) {
      const ts = ctx.getOutputTimestamp();
      if (ts && ts.performanceTime > 0 && ts.contextTime > 0) sample = ts.contextTime - ts.performanceTime / 1000;
    }
    if (sample === undefined) {
      const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0) || 0.03;
      sample = ctx.currentTime - lat - perf / 1000;
    }
    if (this.offset === null || Math.abs(sample - this.offset) > 0.04) this.offset = sample;
    else this.offset += (sample - this.offset) * 0.04;
  }

  /** performance.now()-domain milliseconds -> heard ctx seconds. */
  heardAt(perfMs) {
    if (this.offset === null) this.sync();
    return perfMs / 1000 + this.offset;
  }

  heardNow() {
    return this.heardAt(performance.now());
  }

  get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  // ---- voices --------------------------------------------------------------
  _env(g, when, peak, attack, decay) {
    g.gain.setValueAtTime(0.0001, when);
    g.gain.linearRampToValueAtTime(peak, when + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, when + attack + decay);
  }

  /** Soft wooden metronome tick. level: 2 = downbeat, 1 = beat, 0 = subdivision */
  click(when, level = 1, gain = 1) {
    const ctx = this.ctx;
    when = Math.max(when, ctx.currentTime);
    const f = level === 2 ? 1568 : level === 1 ? 1175 : 1760;
    const peak = (level === 2 ? 0.42 : level === 1 ? 0.28 : 0.1) * gain;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f * 1.04, when);
    o.frequency.exponentialRampToValueAtTime(f, when + 0.02);
    const g = ctx.createGain();
    this._env(g, when, peak, 0.0015, 0.045);
    o.connect(g).connect(this.metroBus);
    o.start(when);
    o.stop(when + 0.08);

    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = f * 2.72;
    const g2 = ctx.createGain();
    this._env(g2, when, peak * 0.25, 0.001, 0.012);
    o2.connect(g2).connect(this.metroBus);
    o2.start(when);
    o2.stop(when + 0.04);
  }

  /** Marimba-ish mallet note. */
  pluck(midi, when = 0, vel = 0.8, length = 0.5, accent = 0) {
    const ctx = this.ctx;
    when = Math.max(when, ctx.currentTime);
    const f = mtof(midi);
    const decay = Math.min(2.4, 0.55 + length * 0.9);
    const out = ctx.createGain();
    out.gain.value = 1;
    out.connect(this.musicBus);

    const fund = ctx.createOscillator();
    fund.type = 'sine';
    fund.frequency.value = f;
    const g1 = ctx.createGain();
    this._env(g1, when, 0.3 * vel, 0.003, decay);
    fund.connect(g1).connect(out);

    const p4 = ctx.createOscillator();
    p4.type = 'sine';
    p4.frequency.value = f * 3.93;
    const g2 = ctx.createGain();
    this._env(g2, when, 0.085 * vel * (1 + accent), 0.002, 0.16);
    p4.connect(g2).connect(out);

    const p10 = ctx.createOscillator();
    p10.type = 'sine';
    p10.frequency.value = f * 9.2;
    const g3 = ctx.createGain();
    this._env(g3, when, 0.03 * vel, 0.001, 0.035);
    p10.connect(g3).connect(out);

    // soft octave-below body for warmth
    const sub = ctx.createOscillator();
    sub.type = 'triangle';
    sub.frequency.value = f / 2;
    const g4 = ctx.createGain();
    this._env(g4, when, 0.05 * vel, 0.006, decay * 0.6);
    sub.connect(g4).connect(out);

    const end = when + decay + 0.05;
    for (const o of [fund, p4, p10, sub]) {
      o.start(when);
      o.stop(end);
    }
  }

  /** Slow, quiet chord bed. */
  pad(midis, when, dur) {
    const ctx = this.ctx;
    when = Math.max(when, ctx.currentTime);
    const att = Math.min(0.9, dur * 0.35);
    const rel = 1.6;
    for (let i = 0; i < midis.length; i++) {
      const f = mtof(midis[i]);
      for (const det of [-7, 6]) {
        const o = ctx.createOscillator();
        o.type = i === 0 ? 'sine' : 'triangle';
        o.frequency.value = f;
        o.detune.value = det;
        const g = ctx.createGain();
        const peak = (i === 0 ? 0.05 : 0.022) * (det < 0 ? 1 : 0.8);
        g.gain.setValueAtTime(0.0001, when);
        g.gain.linearRampToValueAtTime(peak, when + att);
        g.gain.setValueAtTime(peak, when + dur);
        g.gain.exponentialRampToValueAtTime(0.0001, when + dur + rel);
        o.connect(g).connect(this.padBus);
        o.start(when);
        o.stop(when + dur + rel + 0.05);
      }
    }
  }

  /** Play a rendered one-shot now, nudged a little in pitch and level. */
  _oneShot(buffer, gain) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = 0.985 + Math.random() * 0.03;
    const g = ctx.createGain();
    g.gain.value = gain * (0.94 + Math.random() * 0.12);
    src.connect(g).connect(this.tapBus);
    src.start();
  }

  /** The tap sound: a dry wooden snap. vel 1 for a dead-on hit, less for loose ones. */
  snap(vel = 1) {
    if (!this.ready) return;
    let i;
    do i = (Math.random() * this._snaps.length) | 0;
    while (i === this._lastSnap);
    this._lastSnap = i;
    this._oneShot(this._snaps[i], 0.5 * vel);
  }

  /** A muffled knock for a tap where there is no note. */
  dud() {
    if (!this.ready) return;
    this._oneShot(this._duds[(Math.random() * this._duds.length) | 0], 0.4);
  }

  /** Tiny UI blip. */
  blip(pitch = 0, gain = 1) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const when = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = 1320 * Math.pow(2, pitch / 12);
    const g = ctx.createGain();
    this._env(g, when, 0.06 * gain, 0.002, 0.06);
    o.connect(g).connect(this.sfxBus);
    o.start(when);
    o.stop(when + 0.1);
  }

  /** A rising arpeggio, used on the results screen. */
  flourish(rootMidi, quality = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.05;
    const steps = quality > 0.9 ? [0, 4, 7, 11, 14, 19] : quality > 0.75 ? [0, 4, 7, 12] : [0, 3, 7];
    steps.forEach((s, i) => this.pluck(rootMidi + 12 + s, t + i * 0.085, 0.55 - i * 0.04, 1.2));
  }

  // ---- buffers -------------------------------------------------------------
  _impulse(sec, decay) {
    const ctx = this.ctx;
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * sec);
    const b = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // darker as it decays: one-pole low-pass whose cutoff falls over time
        const k = 0.55 - 0.45 * t;
        lp += k * ((Math.random() * 2 - 1) - lp);
        const pre = i < rate * 0.012 ? i / (rate * 0.012) : 1;
        d[i] = lp * Math.pow(1 - t, decay) * pre;
      }
    }
    return b;
  }
}

export const audio = new AudioEngine();
