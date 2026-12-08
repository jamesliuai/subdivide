// Audio: a WebAudio engine with an accurate "heard time" clock, a small set of
// synthesised voices (metronome, marimba, pad, thud) and a generated reverb.
//
// Time domains
//   ctx time   – AudioContext.currentTime, what is being *rendered*
//   heard time – the ctx time of the sample currently leaving the speakers.
// A sound scheduled at ctx time T is heard when heard time == T, so the game
// keeps one clock (heard time) for visuals, input and scheduling alike.

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.offset = null; // heard - perf/1000
    this.ready = false;
    this.vol = { metronome: 0.8, music: 0.8 };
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

    // a gentle low-pass on the pad so it sits underneath everything
    this.padBus = ctx.createGain();
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = 'lowpass';
    this.padFilter.frequency.value = 1200;
    this.padFilter.Q.value = 0.4;
    this.padBus.connect(this.padFilter).connect(this.musicBus);

    this._noise = this._noiseBuffer(0.5);
    this.applyVolumes();
    this.ready = true;
    return ctx;
  }

  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.metroBus.gain.setTargetAtTime(this.vol.metronome * 0.9, t, 0.02);
    this.musicBus.gain.setTargetAtTime(this.vol.music, t, 0.02);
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

  /** Muted knock for a tap where there is nothing to play. */
  thud(when = 0) {
    const ctx = this.ctx;
    when = Math.max(when, ctx.currentTime);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(170, when);
    o.frequency.exponentialRampToValueAtTime(70, when + 0.09);
    const g = ctx.createGain();
    this._env(g, when, 0.32, 0.002, 0.12);
    o.connect(g).connect(this.sfxBus);
    o.start(when);
    o.stop(when + 0.16);

    const n = ctx.createBufferSource();
    n.buffer = this._noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 900;
    const gn = ctx.createGain();
    this._env(gn, when, 0.12, 0.001, 0.05);
    n.connect(f).connect(gn).connect(this.sfxBus);
    n.start(when);
    n.stop(when + 0.08);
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
  _noiseBuffer(sec) {
    const ctx = this.ctx;
    const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * sec), ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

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
