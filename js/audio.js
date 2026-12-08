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
// One-shots synthesised into buffers the first time each is needed, so a tap
// costs one buffer source and starts on the next audio frame.

/**
 * Render a percussive one-shot in stereo: damped sine modes for the body, over
 * bursts of band-limited noise for the contact. Higher modes must die away
 * faster than lower ones, as they do in wood and plastic. If they ring on, it
 * sounds like a tin can.
 *   modes   [hz, amp, decay s, glide] – glide: where the pitch settles, as a ratio
 *   noise   [{ amp, decay, hp, lp, at }] – white noise through 2-pole filters
 *           (Hz), starting `at` s in; independent per channel, for a little width
 *   attack  how long the modes take to swell in, in s: a softer contact
 * Returns [left, right], normalised together to a peak of 1.
 */
export function renderHit(sr, { len, modes, noise = [], attack = 0.0003 }, rand = Math.random) {
  const n = Math.floor(sr * len);
  const chans = [new Float32Array(n), new Float32Array(n)];
  const pole = (hz) => 1 - Math.exp((-2 * Math.PI * hz) / sr);
  const att = Math.max(1, attack * sr);
  for (const out of chans) {
    for (const [hz, amp, decay, glide = 1] of modes) {
      let w = (2 * Math.PI * hz) / sr;
      const wEnd = w * glide;
      const k = Math.exp(-1 / (decay * sr));
      const kg = Math.exp(-1 / (0.5 * decay * sr));
      let env = amp * (0.95 + rand() * 0.1);
      let ph = 0;
      for (let i = 0; i < n; i++) {
        const swell = i < att ? 0.5 - 0.5 * Math.cos((Math.PI * i) / att) : 1;
        out[i] += env * swell * Math.sin(ph);
        ph += w;
        w = wEnd + (w - wEnd) * kg;
        env *= k;
      }
    }
    for (const { amp, decay, hp = 0, lp = 0, at = 0 } of noise) {
      const aH = hp ? pole(hp) : 0;
      const aL = lp ? pole(lp) : 1;
      const k = Math.exp(-1 / (decay * sr));
      const i0 = Math.round(at * sr);
      let h1 = 0;
      let h2 = 0;
      let l1 = 0;
      let l2 = 0;
      let env = amp;
      for (let i = i0; i < n; i++) {
        let x = rand() * 2 - 1;
        if (hp) {
          h1 += aH * (x - h1);
          x -= h1;
          h2 += aH * (x - h2);
          x -= h2;
        }
        l1 += aL * (x - l1);
        l2 += aL * (l1 - l2);
        out[i] += env * Math.min(1, (i - i0) / 4) * l2;
        env *= k;
      }
    }
  }
  const fade = 0.004 * sr;
  let peak = 0;
  for (const out of chans) {
    for (let i = 0; i < n; i++) {
      out[i] *= Math.min(1, (n - 1 - i) / fade);
      peak = Math.max(peak, Math.abs(out[i]));
    }
  }
  for (const out of chans) for (let i = 0; i < n; i++) out[i] /= peak || 1;
  return chans;
}

/** The tap sounds. `gain` levels them so they sound about as loud as each
 * other; `wrongGain` is for the muffled take a tap with no note gets. */
export const TAPS = {
  // a soft, crisp click, like a good mouse button
  click: {
    len: 0.06,
    attack: 0.0002,
    modes: [
      [1650, 0.55, 0.003],
      [3300, 0.22, 0.0012],
      [520, 0.28, 0.005, 0.94],
      [260, 0.15, 0.006],
    ],
    noise: [
      { amp: 3.6, decay: 0.0016, hp: 2500, lp: 9000 },
      { amp: 1.1, decay: 0.0008, hp: 2500, lp: 9000, at: 0.0018 },
      { amp: 0.6, decay: 0.003, hp: 600, lp: 3000 },
    ],
    gain: 1.05,
    wrongGain: 0.75,
  },
  // a deep keyboard thock: the keycap's tick over a hollow plastic case
  thock: {
    len: 0.12,
    attack: 0.0015,
    modes: [
      [230, 0.75, 0.018, 0.94],
      [380, 1, 0.014],
      [620, 0.6, 0.009],
      [980, 0.3, 0.005],
      [1600, 0.3, 0.0025],
    ],
    noise: [
      { amp: 5, decay: 0.0018, hp: 1500, lp: 8000 },
      { amp: 0.8, decay: 0.008, hp: 300, lp: 1100 },
    ],
    gain: 0.73,
    wrongGain: 0.41,
  },
  // a small woodblock: a round wooden tok
  wood: {
    len: 0.12,
    attack: 0.00035,
    modes: [
      [720, 1, 0.016],
      [1690, 0.6, 0.006],
      [2900, 0.18, 0.0025],
      [340, 0.25, 0.012],
    ],
    noise: [
      { amp: 3.5, decay: 0.0012, hp: 1000, lp: 6000 },
      { amp: 0.35, decay: 0.005, hp: 400, lp: 2000 },
    ],
    gain: 0.56,
    wrongGain: 0.33,
  },
};

/** The same sound hit dead, for a tap with no note: lower, shorter, no tick. */
export function muffle(p) {
  return {
    ...p,
    attack: Math.max(p.attack || 0, 0.0015),
    modes: p.modes
      .filter(([hz]) => hz < 1300)
      .map(([hz, amp, decay, glide = 1]) => [hz * 0.85, amp, decay * 0.7, glide * 0.9]),
    noise: p.noise.map((z) => ({ ...z, amp: z.amp * 0.5, hp: Math.min(z.hp || 0, 250), lp: 900 })),
  };
}

const retune = (p, r) => ({ ...p, modes: p.modes.map(([hz, ...rest]) => [hz * r, ...rest]) });

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.offset = null; // heard - perf/1000
    this.ready = false;
    this.vol = { metronome: 0.8, taps: 0.8 };
    this._takes = new Map(); // tap sound -> { hits, wrong, last }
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

  /** The takes of a tap sound, synthesised the first time they're asked for:
   * a few slightly apart, so repeats don't sound like a machine. */
  takes(kind) {
    const name = TAPS[kind] ? kind : 'wood';
    let t = this._takes.get(name);
    if (!t && this.ctx) {
      const ctx = this.ctx;
      const buffer = (preset) => {
        const [l, r] = renderHit(ctx.sampleRate, preset);
        const b = ctx.createBuffer(2, l.length, ctx.sampleRate);
        b.copyToChannel(l, 0);
        b.copyToChannel(r, 1);
        return b;
      };
      const p = TAPS[name];
      t = {
        p,
        hits: [0.97, 0.99, 1.01, 1.03].map((r) => buffer(retune(p, r))),
        wrong: [0.98, 1.02].map((r) => buffer(muffle(retune(p, r)))),
        last: -1,
      };
      this._takes.set(name, t);
    }
    return t;
  }

  /** Play a rendered one-shot now, nudged a little in pitch, level and place,
   * like different keys on a keyboard. */
  _oneShot(buffer, gain) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = 0.985 + Math.random() * 0.03;
    const g = ctx.createGain();
    g.gain.value = gain * (0.94 + Math.random() * 0.12);
    let out = src.connect(g);
    if (ctx.createStereoPanner) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = (Math.random() - 0.5) * 0.24;
      out = out.connect(pan);
    }
    out.connect(this.tapBus);
    src.start();
  }

  /** A tap on a note, in one of the TAPS sounds. vel 1 for a dead-on hit, less
   * for looser ones. */
  tap(kind, vel = 1) {
    if (!this.ready) return;
    const t = this.takes(kind);
    let i;
    do i = (Math.random() * t.hits.length) | 0;
    while (i === t.last);
    t.last = i;
    this._oneShot(t.hits[i], t.p.gain * vel);
  }

  /** A tap with no note: the same sound, muffled. Melody taps get the wood's. */
  dud(kind) {
    if (!this.ready) return;
    const t = this.takes(kind);
    this._oneShot(t.wrong[(Math.random() * t.wrong.length) | 0], t.p.wrongGain);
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
