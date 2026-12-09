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

/**
 * Render a hitfit recipe (github.com/jamesliuai/hitfit), mono:
 *   sound = gain * fade(highpass(drive(partials + sweeps + noise bursts)))
 * A port of hitfit's numpy renderer, field for field, so a recipe sounds the
 * same here as there. The one difference is the noise, which is drawn fresh
 * each time rather than from a seed, so no two takes are quite alike.
 */
export function renderRecipe(sr, r, rand = Math.random) {
  const TAU = 2 * Math.PI;
  // Python's round(), as hitfit uses for lengths: a half goes to the even side
  const round = (v) => (v - Math.floor(v) === 0.5 ? Math.floor(v) + (Math.floor(v) % 2) : Math.round(v));
  const L = round(r.duration * sr);
  const x = new Float64Array(L);
  const dt = 1 / sr;
  const quiet = 1e-7; // stop a component once its decay has taken it 140 dB down
  const ramp = (u, attack) => Math.min(1, Math.max(0, (u + dt) / (attack + dt)));
  const decay = (u, hold, tau) => (u > hold ? Math.exp(-(u - hold) / tau) : 1);

  // partials and sweeps: a decaying sine whose pitch settles from fStart to fEnd
  const osc = (fEnd, fStart, fTau, amp, phase, attack, hold, tau, delay) => {
    for (let i = Math.max(0, Math.ceil((delay - dt) * sr - 1e-9)); i < L; i++) {
      const u = i / sr - delay;
      const d = decay(u, hold, tau);
      if (amp * d < quiet) break;
      const up = u > 0 ? u : 0;
      x[i] += amp * ramp(u, attack) * d * Math.sin(phase + TAU * (fEnd * up + (fStart - fEnd) * fTau * -Math.expm1(-up / fTau)));
    }
  };
  for (const p of r.partials || []) {
    const f0 = p.freq * (1 + (p.glide ?? 0));
    osc(p.freq, f0, p.glide_tau ?? 0.002, p.amp, p.phase ?? 0, p.attack ?? 0, p.hold ?? 0, p.tau, p.delay ?? 0);
  }
  for (const s of r.sweeps || []) {
    osc(s.freq_end, s.freq_start, s.sweep_tau, s.amp, s.phase ?? 0, s.attack ?? 0.0003, s.hold ?? 0, s.tau, s.delay ?? 0);
  }

  // noise bursts: white noise through an RBJ band-pass (0 dB peak), scaled to
  // unit RMS, under the same envelope
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(TAU * rand());
  for (const z of r.noises || []) {
    const w0 = (TAU * Math.min(Math.max(z.center, 1), 0.499 * sr)) / sr;
    const alpha = Math.sin(w0) / (2 * z.q);
    const c = Math.cos(w0);
    let power = 0; // the filter's power gain on white noise, from its magnitude response
    for (let k = 0; k < 4096; k++) {
      const w = (TAU * k) / 4096;
      const re = 1 + alpha - 2 * c * Math.cos(w) + (1 - alpha) * Math.cos(2 * w);
      const im = 2 * c * Math.sin(w) - (1 - alpha) * Math.sin(2 * w);
      power += (4 * alpha * alpha * Math.sin(w) ** 2) / (re * re + im * im) / 4096;
    }
    const b0 = alpha / (1 + alpha) / Math.sqrt(power);
    const a1 = (-2 * c) / (1 + alpha);
    const a2 = (1 - alpha) / (1 + alpha);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const next = () => {
      const v = gauss();
      const y = b0 * (v - x2) - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = y;
      return y;
    };
    for (let i = 0; i < 2048; i++) next(); // let the filter settle first
    const attack = z.attack ?? 0, hold = z.hold ?? 0, delay = z.delay ?? 0;
    for (let i = Math.max(0, Math.ceil((delay - dt) * sr - 1e-9)); i < L; i++) {
      const u = i / sr - delay;
      const d = decay(u, hold, z.tau);
      if (z.amp * d < quiet) break;
      x[i] += z.amp * ramp(u, attack) * d * next();
    }
  }

  // soft saturation that keeps the peak
  const k = r.drive ?? 0;
  if (k > 1e-6) {
    let m = 0;
    for (let i = 0; i < L; i++) m = Math.max(m, Math.abs(x[i]));
    if (m > 0) for (let i = 0; i < L; i++) x[i] = (m * Math.tanh((k * x[i]) / m)) / Math.tanh(k);
  }

  // two RBJ high-pass biquads, Q 1/sqrt 2
  const hp = r.highpass ?? 30;
  if (hp > 0) {
    const w0 = (TAU * hp) / sr;
    const c = Math.cos(w0);
    const a0 = 1 + Math.sin(w0) / Math.SQRT2;
    const b0 = (1 + c) / 2 / a0, b1 = -(1 + c) / a0, a1 = (-2 * c) / a0, a2 = (2 - a0) / a0;
    for (let pass = 0; pass < 2; pass++) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < L; i++) {
        const v = x[i];
        const y = b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = v; y2 = y1; y1 = y;
        x[i] = y;
      }
    }
  }

  // gain, and a raised-cosine fade to exactly zero
  const out = new Float32Array(L);
  const f = Math.min(L, round((r.fade_out ?? 0.005) * sr));
  for (let i = 0; i < L; i++) {
    const j = i - (L - f);
    out[i] = (r.gain ?? 1) * x[i] * (j >= 0 ? 0.5 * (1 + Math.cos((Math.PI * (j + 1)) / f)) : 1);
  }
  return out;
}

/** A tap sound in stereo, both channels normalised together to a peak of 1.
 * A recipe is rendered once per channel, its partials' levels nudged ±5% and
 * its noise drawn afresh, for a little width. */
export function renderTap(sr, p, rand = Math.random) {
  if (!p.recipe) return renderHit(sr, p, rand);
  const chans = [0, 1].map(() =>
    renderRecipe(sr, { ...p.recipe, partials: p.recipe.partials.map((q) => ({ ...q, amp: q.amp * (0.95 + rand() * 0.1) })) }, rand),
  );
  let peak = 0;
  for (const out of chans) for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (const out of chans) for (let i = 0; i < out.length; i++) out[i] /= peak || 1;
  return chans;
}

// The thock is a hitfit recipe. hitfit fitted it to a public-domain (CC0)
// recording of a large key on a mechanical keyboard, Freesound 813210 by
// Capt.Jack. It was then lowered (the key's tones to 0.6 of their pitch, its
// low body to 0.85), kept below 1.1 kHz, shortened, and softened: each partial
// swells in over 1.5 ms rather than striking. That makes a deep, rounded thock.
// None of the recording itself is used, only the recipe.
const THOCK = {
  duration: 0.111,
  partials: [
    { freq: 115.3, amp: 0.044, tau: 0.00805, phase: 2.89, glide: -0.246, glide_tau: 0.00366, attack: 0.0015 },
    { freq: 160.7, amp: 0.0448, tau: 0.00589, phase: 5.39, glide: -0.104, glide_tau: 0.00308, attack: 0.0015 },
    { freq: 574.1, amp: 0.181, tau: 0.00366, phase: 0.94, glide: -0.09, glide_tau: 0.00076, attack: 0.0015 },
    { freq: 612.1, amp: 0.429, tau: 0.00325, phase: 2.52, glide: 0.00982, glide_tau: 0.00121, hold: 0.00014, attack: 0.0015 },
    { freq: 666.4, amp: 0.468, tau: 0.00292, phase: 3.98, glide: 0.0141, glide_tau: 0.000948, attack: 0.0015 },
    { freq: 743.8, amp: 0.371, tau: 0.00254, phase: 4.71, glide: -0.0133, glide_tau: 0.00115, attack: 0.0015 },
    { freq: 789.6, amp: 0.152, tau: 0.00379, phase: 5.64, glide: -0.0297, glide_tau: 0.00261, attack: 0.0015 },
    { freq: 861, amp: 0.545, tau: 0.00246, phase: 5.13, glide: 0.000905, glide_tau: 0.00104, attack: 0.0015 },
    { freq: 900.2, amp: 0.604, tau: 0.00206, phase: 0.62, glide: 0.0168, glide_tau: 0.00197, attack: 0.0015 },
    { freq: 1005.5, amp: 0.278, tau: 0.00255, phase: 1.07, glide: -0.0157, glide_tau: 0.000702, attack: 0.0015 },
    { freq: 1082, amp: 0.323, tau: 0.00293, phase: 2.24, glide: -0.0579, glide_tau: 0.00141, attack: 0.0015 },
  ],
  noises: [{ amp: 0.00363, center: 380.2, q: 0.384, tau: 0.01, delay: 0.00567 }],
};

// The wood is a hitfit recipe too, fitted to a public-domain (CC0) recording
// of a carved wooden frog block, Freesound 219162 by Jagadamba: two close modes
// that beat gently, the pitch drop of the stick's strike, and a few quick
// overtones. The block rang at 955 Hz, which sounded high and a little
// metallic, so its modes were lowered to 0.4 of their pitch, as if it were a
// much bigger block, while the click of the stick kept 0.8 of its own. Its long
// high overtones, the saturation and the room were left out, and its ring was
// kept to 24 ms at most, so that fast notes stay clear.
const WOOD = {
  duration: 0.16,
  partials: [
    { freq: 315.9, amp: 0.0742, tau: 0.024, phase: 3.22, glide: 0.0456, glide_tau: 0.00126 },
    { freq: 316.9, amp: 0.514, tau: 0.0041, phase: 4.83, glide: 0.0691, glide_tau: 0.00289, hold: 0.000113 },
    { freq: 381.3, amp: 0.256, tau: 0.024, phase: 4.14, glide: -0.0202, glide_tau: 0.00185, hold: 0.000495 },
    { freq: 383, amp: 0.513, tau: 0.0193, phase: 1.32, glide: -0.0222, glide_tau: 0.00188 },
    { freq: 405, amp: 0.0566, tau: 0.0103, phase: 0.246, glide: 0.0635, glide_tau: 0.00141, hold: 0.00109 },
    { freq: 828.9, amp: 0.0856, tau: 0.0106, phase: 0.326, glide: -0.0978, glide_tau: 0.00136, hold: 0.00103 },
    { freq: 1074.7, amp: 0.0882, tau: 0.00336, phase: 2.92, glide: -0.0597, glide_tau: 0.000416 },
    { freq: 1182.4, amp: 0.504, tau: 0.000425, phase: 3.19, glide: -0.0691, glide_tau: 0.00414 },
    { freq: 2362.8, amp: 0.182, tau: 0.000932, phase: 3.15, glide: 0.127, glide_tau: 0.000743 },
  ],
  sweeps: [{ freq_start: 529.4, freq_end: 302.9, sweep_tau: 0.00154, amp: 0.713, tau: 0.00612, phase: 0.361, attack: 0 }],
  noises: [{ amp: 0.0104, center: 233.2, q: 0.449, tau: 0.015, delay: 0.000228 }],
};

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
  // a deep, soft keyboard thock (see THOCK)
  thock: {
    recipe: THOCK,
    gain: 0.58,
    wrongGain: 0.47,
  },
  // the deep tok of a big wooden block (see WOOD)
  wood: {
    recipe: WOOD,
    gain: 0.46,
    wrongGain: 0.38,
  },
};

/** The same sound hit dead, for a tap with no note: lower, shorter, no tick. */
export function muffle(p) {
  if (p.recipe) {
    const r = p.recipe;
    return {
      ...p,
      recipe: {
        ...r,
        drive: 0, // the saturation is what gives the hit its crisp edge
        partials: r.partials
          .filter((q) => q.freq < 1300)
          .map((q) => ({ ...q, freq: q.freq * 0.85, tau: q.tau * 0.7, attack: Math.max(q.attack ?? 0, 0.0015) })),
        sweeps: [],
        noises: (r.noises || []).map((z) => ({ ...z, amp: z.amp * 0.5, center: z.center * 0.6 })),
      },
    };
  }
  return {
    ...p,
    attack: Math.max(p.attack || 0, 0.0015),
    modes: p.modes
      .filter(([hz]) => hz < 1300)
      .map(([hz, amp, decay, glide = 1]) => [hz * 0.85, amp, decay * 0.7, glide * 0.9]),
    noise: p.noise.map((z) => ({ ...z, amp: z.amp * 0.5, hp: Math.min(z.hp || 0, 250), lp: 900 })),
  };
}

/** The same sound a little higher or lower: r is a ratio of frequencies. */
function retune(p, r) {
  if (!p.recipe) return { ...p, modes: p.modes.map(([hz, ...rest]) => [hz * r, ...rest]) };
  const { partials, sweeps = [], noises = [] } = p.recipe;
  return {
    ...p,
    recipe: {
      ...p.recipe,
      partials: partials.map((q) => ({ ...q, freq: q.freq * r })),
      sweeps: sweeps.map((s) => ({ ...s, freq_start: s.freq_start * r, freq_end: s.freq_end * r })),
      noises: noises.map((z) => ({ ...z, center: z.center * r })),
    },
  };
}

// The takes of each tap sound: four hits a little apart in pitch, and two
// muffled ones for a tap with no note.
const HIT_TUNES = [0.97, 0.99, 1.01, 1.03];
const WRONG_TUNES = [0.98, 1.02];
// Takes made ahead of time are rendered at this rate. Before the first key
// press there is no audio context to ask for its own, and playback resamples
// them anyway, since each hit is nudged ±1.5% in pitch.
const PCM_RATE = 48000;

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.offset = null; // heard - perf/1000
    this.ready = false;
    this.vol = { metronome: 0.8, taps: 0.8 };
    this._takes = new Map(); // tap sound -> { hits, wrong, last }
    this._pcm = new Map(); // tap sound -> its takes as samples, made ahead of time
  }

  /**
   * Synthesise every tap sound's takes in idle moments after the page loads,
   * `first` first, one take at a time, so that neither the first key press
   * nor picking another sound in Settings has to wait for them. While
   * `canWork()` says no (during a round), it waits.
   */
  prepare(first, canWork = () => true) {
    const names = Object.keys(TAPS);
    if (TAPS[first]) names.sort((a, b) => (b === first) - (a === first));
    const jobs = [];
    for (const name of names) {
      const p = TAPS[name];
      const pcm = { hits: [], wrong: [], done: false };
      this._pcm.set(name, pcm);
      // a sound already made at a key press needs nothing more
      const job = (make) => () => this._takes.has(name) || make();
      for (const r of HIT_TUNES) jobs.push(job(() => pcm.hits.push(renderTap(PCM_RATE, retune(p, r)))));
      for (const r of WRONG_TUNES) jobs.push(job(() => pcm.wrong.push(renderTap(PCM_RATE, muffle(retune(p, r))))));
      jobs.push(() => {
        pcm.done = pcm.hits.length === HIT_TUNES.length && pcm.wrong.length === WRONG_TUNES.length;
        if (this._takes.has(name)) this._pcm.delete(name);
      });
    }
    const idle = window.requestIdleCallback
      ? (fn) => requestIdleCallback(fn, { timeout: 400 })
      : (fn) => setTimeout(() => fn({ timeRemaining: () => 8, didTimeout: false }), 30);
    const work = (deadline) => {
      if (!canWork()) return void setTimeout(() => idle(work), 300);
      do jobs.shift()();
      while (jobs.length && deadline.timeRemaining() > 6);
      if (jobs.length) idle(work);
    };
    idle(work);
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

    // its impulse is built later, by ensureReverb, only if Melody is used
    this.reverb = ctx.createConvolver();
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

  /** The reverb colours only Melody's marimba and chords, and building it
   * stalls the page for a moment, so it's built the first time Melody is
   * chosen or played, never in the middle of a round. */
  ensureReverb() {
    if (!this.ctx || this.reverb.buffer) return;
    this.reverb.buffer = this._impulse(2.6, 2.4);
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
    this.ensureReverb();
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
      const buffer = ([l, r], rate) => {
        const b = ctx.createBuffer(2, l.length, rate);
        b.copyToChannel(l, 0);
        b.copyToChannel(r, 1);
        return b;
      };
      const p = TAPS[name];
      const pcm = this._pcm.get(name);
      // made ahead of time if prepare() has got to it; otherwise made now
      const make = (tune, wrong) => buffer(renderTap(ctx.sampleRate, wrong ? muffle(retune(p, tune)) : retune(p, tune)), ctx.sampleRate);
      t = {
        p,
        hits: pcm?.done ? pcm.hits.map((x) => buffer(x, PCM_RATE)) : HIT_TUNES.map((r) => make(r, false)),
        wrong: pcm?.done ? pcm.wrong.map((x) => buffer(x, PCM_RATE)) : WRONG_TUNES.map((r) => make(r, true)),
        last: -1,
      };
      this._takes.set(name, t);
      if (pcm?.done) this._pcm.delete(name); // the buffers hold their own copy
    }
    return t;
  }

  /** Play a rendered one-shot now, nudged a little in pitch, level and place,
   * like different keys on a keyboard. */
  _oneShot(buffer, gain, when = 0) {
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
    src.start(when);
  }

  /** A tap on a note, in one of the TAPS sounds. vel 1 for a dead-on hit, less
   * for looser ones. `when` (ctx time) schedules it; 0 plays it now. */
  tap(kind, vel = 1, when = 0) {
    if (!this.ready) return;
    const t = this.takes(kind);
    let i;
    do i = (Math.random() * t.hits.length) | 0;
    while (i === t.last);
    t.last = i;
    this._oneShot(t.hits[i], t.p.gain * vel, when);
  }

  /** A drummer's "ta-ka-DUM" in the tap sound, for a new best: two quick grace
   * notes into an accent heard at ctx time `at`. Any already gone are left out. */
  fill(kind, at) {
    if (!this.ready || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    for (const [dt, vel] of [
      [-0.15, 0.5],
      [-0.075, 0.66],
      [0, 1],
    ]) {
      if (at + dt >= now) this.tap(kind, vel, at + dt);
    }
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
