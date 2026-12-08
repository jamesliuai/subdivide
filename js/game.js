// Gameplay: clock, scheduling, judging, the hopping cursor, the plucked staff
// "string", and rendering of the scrolling score.

import { audio } from './audio.js';
import { Engraver, layoutBar, BAR_MARGIN_SP } from './notation.js';
import { TPQ, Chart, rollBeats, vary } from './rhythm.js';
import { poolVocab, levelOf, endlessTempo, ENDLESS, D_MIN, D_MAX } from './levels.js';
import { clamp, lerp, smoothstep, ease, springKick, hexToRgb, mixRgb, rgba, RNG } from './util.js';

export const WINDOWS = { perfect: 0.045, great: 0.085, good: 0.13 };
const POINTS = { perfect: 1, great: 0.8, good: 0.5 };
const TAP_VEL = { perfect: 1, great: 0.9, good: 0.72 };
const VISUAL_LEAD = 0.008;
const DEMO_FADE = 260; // ms
export const SANS = '"Host Grotesk", system-ui, -apple-system, "Segoe UI", sans-serif';

export const THEMES = {
  light: {
    ink: '#141414',
    perfect: '#109a59',
    great: '#3aae76',
    good: '#a0a532',
    miss: '#e8452c',
    rest: '#4aaa7b',
    staff: '#141414',
  },
  dark: {
    ink: '#ededea',
    perfect: '#3ccb84',
    great: '#7ad3a4',
    good: '#c9cd63',
    miss: '#ff5a43',
    rest: '#62c493',
    staff: '#ededea',
  },
};

// ---------------------------------------------------------------------------
// The cursor: a dot that hops onto each note you play, glides (and opens into
// a ring) across rests, and stumbles onto notes you miss.

class Cursor {
  reset(tick) {
    this.from = tick;
    this.to = tick;
    this.t0 = -1e9;
    this.dur = 0.1;
    this.kind = 'idle';
    this.land = -1e9;
    this.lift = 0;
    this.ringFrom = 1;
    this.ringTo = 1;
    this.tintT = -1e9;
  }
  _p(vt) {
    return clamp((vt - this.t0) / this.dur, 0, 1);
  }
  _e(p) {
    if (this.kind === 'hop') return ease.outBack(p, 1.1);
    if (this.kind === 'glide') return ease.inOutSine(p);
    return ease.outCubic(p);
  }
  tickAt(vt) {
    return this.from + (this.to - this.from) * this._e(this._p(vt));
  }
  ringAt(vt) {
    const p = this._p(vt);
    return lerp(this.ringFrom, this.ringTo, ease.outCubic(p));
  }
  go(kind, toTick, vt, dur, lift = 0) {
    this.from = this.tickAt(vt);
    this.ringFrom = this.ringAt(vt);
    this.to = toTick;
    this.t0 = vt;
    this.dur = dur;
    this.kind = kind;
    this.lift = lift;
    this.ringTo = kind === 'glide' ? 1 : 0;
    if (kind === 'hop' || kind === 'stumble') this.land = vt + dur;
    if (kind === 'stumble') this.tintT = vt;
  }
  /** vertical offset in sp (positive = up) */
  liftAt(vt) {
    const p = this._p(vt);
    if (this.kind === 'hop') return this.lift * Math.pow(Math.sin(Math.PI * p), 0.85);
    if (this.kind === 'stumble') return -0.7 * Math.sin(Math.PI * p);
    return 0;
  }
}

// ---------------------------------------------------------------------------

export class Game {
  constructor(canvas, hooks = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.hooks = hooks;
    this.settings = hooks.settings;
    this.eng = new Engraver();
    this.cursor = new Cursor();
    this.state = 'idle';
    this.ripples = [];
    this.waves = [];
    this.taps = [];
    this.globalFade = 1;
    this._p = { c: '', a: 1, s: 1, dy: 0 };
    this._s = { c: '', a: 1, f: undefined, under: null };
    this._u = { c: '', a: 1 };
    this._frame = this._frame.bind(this);
    this.paint = this.paint.bind(this);
    this.seg = this.seg.bind(this);
    this.setTheme('light');
    this.resize();
  }

  setTheme(name) {
    const t = THEMES[name] || THEMES.light;
    this.themeName = name;
    this.theme = t;
    this.rgb = {};
    for (const k of Object.keys(t)) this.rgb[k] = hexToRgb(t[k]);
    this.inkStr = rgba(this.rgb.ink);
    this._grad = null;
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = window.innerWidth;
    const H = window.innerHeight;
    this.dpr = dpr;
    this.W = W;
    this.H = H;
    this.cv.width = Math.round(W * dpr);
    this.cv.height = Math.round(H * dpr);
    this.cv.style.width = W + 'px';
    this.cv.style.height = H + 'px';
    this.sp = clamp(Math.min(H / 46, W / 62), 8, 17);
    this.y0Target = Math.round(H * (this.yFrac || 0.53));
    if (this.y0 === undefined || this.state !== 'playing') this.y0 = this.y0Target;
    this.nowX = Math.round(W * (W < 720 ? 0.2 : 0.3));
    this._grad = null;
    this.updateScale();
    if (this.state !== 'playing') this.render();
  }

  /** Where the staff sits vertically (fraction of the viewport); eases there. */
  setStaffY(frac, snap = false) {
    this.yFrac = frac;
    this.y0Target = Math.round(this.H * frac);
    if (snap) this.y0 = this.y0Target;
  }

  updateScale() {
    const sp = this.sp;
    const zoom = this.settings ? this.settings.spacing : 1;
    let minGap = this.chart ? this.chart.minGapTicks : TPQ / 4;
    if (this.mode === 'flow') minGap = TPQ / 7;
    else if (this.demo && this.demoCfg) minGap = this.demoCfg.minGap;
    if (!isFinite(minGap)) minGap = TPQ / 4;
    const ppt = Math.max((15 * sp) / TPQ, (2.35 * sp) / minGap) * zoom;
    this.eng.setScale(sp, ppt);
  }

  // ---- lifecycle -----------------------------------------------------------

  /**
   * mode: 'play' (a generated round), 'chapter' (learn), 'flow' (endless) or
   * 'demo' (the silent, self-playing staff behind the menus).
   */
  start({ chart, mode = 'chapter', chapter = null, play = null, lead = 1.2 }) {
    this.mode = mode;
    this.demo = mode === 'demo';
    this.chapter = chapter;
    this.play = play;
    this.chart = chart;
    this.meter = chart.meter;
    this.flow = null;
    if (this.demo) {
      this.demoRng = new RNG(chart.seed);
      while (chart.bars.length < 3) this.addDemoBar();
    }
    if (mode === 'flow') {
      this.flow = {
        d: ENDLESS.d,
        lives: 3,
        maxLives: 3,
        cleanStreak: 0,
        bpm: chart.bpm,
        rng: new RNG(chart.seed ^ 0x51ed),
        evalBar: 0,
        barsCleared: 0,
        peak: ENDLESS.d,
        dead: false,
        deadAt: 0,
        vocabKey: -1,
        vocab: null,
        barAcc: [],
      };
      while (chart.bars.length < 3) this.addFlowBar();
    }
    this._noteCount = 0;
    for (const b of chart.bars) this.prepBar(b);
    this.updateScale();

    this.reduced = this.settings.reducedMotion;
    this.inputOffset = (this.settings.inputOffset || 0) / 1000;
    this.points = 0;
    this.counts = { perfect: 0, great: 0, good: 0, miss: 0 };
    this.strays = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.comboT = -1e9;
    this.nextNote = 0;
    this.restPtr = 0;
    this.glideQueue = [];
    this.lastHitAt = -1e9;
    this.ripples.length = 0;
    this.waves.length = 0;
    this.taps.length = 0;
    this.shakeT = -1e9;
    this.shakeAmp = 0;
    this.guardUntil = -1e9;
    this.endAt = null;
    this.rewind = null;
    this.flashT = -1e9;

    const m = this.meter;
    this.beatDur0 = 60 / chart.bars[0].bpm;
    this.countBeats = m.compound ? 2 : m.beats;
    this.countIn = this.countBeats * this.beatDur0;

    // the cursor rides the playhead (as an open ring) until the first note
    this.cursor.reset(chart.timeToTick(-this.countIn));
    this.cursor.kind = 'follow';

    if (this.demo) {
      this.demoLead = lead;
      this.songStart = performance.now() / 1000 + lead;
      this.vt = -lead;
    } else {
      audio.sync();
      this.songStart = audio.now + 0.35 + this.countIn;
      this.vt = audio.heardNow() - this.songStart;
    }
    this.vStart = this.vt;
    this.nextBeat = -this.countBeats;
    this.globalFade = 1;
    this.state = 'playing';
    cancelAnimationFrame(this._raf);
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._frame);
  }

  stop() {
    this.state = 'idle';
    cancelAnimationFrame(this._raf);
  }

  pause() {
    if (this.state !== 'playing' || this.endAt !== null) return false;
    this.state = 'paused';
    this.pausedAt = this.vt;
    cancelAnimationFrame(this._raf);
    audio.suspend();
    this.render();
    return true;
  }

  async resume() {
    if (this.state !== 'paused') return;
    await audio.resume();
    audio.sync();
    const target = Math.max(-this.countIn, this.pausedAt - Math.max(this.countIn, 1.2));
    this.songStart = audio.now + 0.2 - target;
    this.guardUntil = this.pausedAt;
    this.nextBeat = -this.countBeats;
    while (true) {
      const bt = this.beatTime(this.nextBeat);
      if (bt === null || bt >= target - 1e-4) break;
      this.nextBeat++;
    }
    this.rewind = { t0: performance.now(), from: this.pausedAt };
    this.state = 'playing';
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._frame);
  }

  // ---- chart helpers ---------------------------------------------------------

  prepBar(bar) {
    if (!bar.lay) layoutBar(bar, this.meter);
    for (const it of bar.items) {
      if (it.rest) it.notesBefore = this._noteCount;
      else if (!it.tiedFrom) this._noteCount++;
    }
  }

  beatTime(b) {
    if (b < 0) return b * this.beatDur0;
    const m = this.meter;
    const bar = this.chart.bars[Math.floor(b / m.beats)];
    if (!bar) return null;
    return bar.startTime + (b % m.beats) * (60 / bar.bpm);
  }

  addFlowBar() {
    const f = this.flow;
    const chart = this.chart;
    const key = Math.round(f.d * 4);
    if (key !== f.vocabKey) {
      f.vocab = poolVocab(key / 4, '4/4');
      f.vocabKey = key;
    }
    const meter = chart.meter;
    const i = chart.bars.length;
    let cells;
    if (i % 4 === 2 && i >= 2 && f.rng.chance(0.75)) cells = vary(chart.bars[i - 2].cells, f.vocab, meter, f.rng);
    else cells = rollBeats(f.vocab, meter, f.rng, { noLeadingRest: i === 0, bias: (i % 4) / 6 - 0.2 });
    return chart.addBar(cells, f.bpm);
  }

  addDemoBar() {
    const chart = this.chart;
    const i = chart.bars.length;
    const v = this.demoCfg.vocab;
    const cells =
      i % 4 === 2 && i >= 2
        ? vary(chart.bars[i - 2].cells, v, chart.meter, this.demoRng)
        : rollBeats(v, chart.meter, this.demoRng, { noLeadingRest: i === 0 });
    return chart.addBar(cells, chart.bpm);
  }

  /**
   * Show `cfg` ({ key, meter, bpm, vocab }) on the self-playing staff behind
   * the menus. If another demo is running it fades out first.
   */
  setDemo(cfg) {
    let minGap = Infinity;
    for (const c of cfg.vocab) for (const it of c.items) minGap = Math.min(minGap, it.dur);
    cfg.minGap = Math.min(TPQ / 2, minGap);
    if (this.demo && this.state === 'playing') {
      if (this.demoCfg && cfg.key === this.demoCfg.key && !this.demoPending) return;
      this.demoPending = cfg;
      if (!this.demoOut) this.demoOut = performance.now();
      return;
    }
    this.startDemo(cfg, 1.2);
  }

  startDemo(cfg, lead) {
    this.demoCfg = cfg;
    this.demoPending = null;
    this.demoOut = 0;
    this.start({ chart: new Chart({ meter: cfg.meter, bpm: cfg.bpm, seed: (Math.random() * 1e9) | 0 }), mode: 'demo', lead });
  }

  // ---- input -------------------------------------------------------------------

  /** A tap at performance.now()-domain time `perfMs`. */
  press(perfMs) {
    if (this.state !== 'playing' || this.endAt !== null || this.demo) return;
    const vNow = audio.heardNow() - this.songStart;
    const t = audio.heardAt(perfMs) - this.songStart - this.inputOffset;
    this.sweep(t);
    const notes = this.chart.notes;
    let idx = -1;
    for (let i = this.nextNote; i < notes.length; i++) {
      const n = notes[i];
      const e = this.earlyWin(i);
      if (n.time - e > t) break;
      if (n.state === 0 && t <= n.time + this.lateWin(i)) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) return this.hit(idx, t, vNow);

    // not a note: was it a stray?
    const first = notes[0];
    if (!first || t < first.time - WINDOWS.good - 0.2) {
      // count-in taps are free, and still sound, so you can tap along
      if (this.settings.tapSound !== 'melody') audio.tap(this.settings.tapSound, 0.7);
      return;
    }
    if (this.chart.finished) {
      const last = notes[notes.length - 1];
      if (t > last.time + this.lateWin(notes.length - 1) + 0.05) return;
    }
    if (t < this.guardUntil) return; // replaying a rewound lead-in
    if (t - this.lastHitAt < 0.04) return; // key chatter / two keys at once
    this.stray(t, vNow);
  }

  earlyWin(i) {
    const n = this.chart.notes;
    if (i === 0) return WINDOWS.good;
    return Math.min(WINDOWS.good, (n[i].time - n[i - 1].time) / 2);
  }

  lateWin(i) {
    const n = this.chart.notes;
    if (i >= n.length - 1) return WINDOWS.good;
    return Math.min(WINDOWS.good, (n[i + 1].time - n[i].time) / 2);
  }

  sweep(t) {
    const notes = this.chart.notes;
    while (this.nextNote < notes.length) {
      const n = notes[this.nextNote];
      if (n.state !== 0) {
        this.nextNote++;
        continue;
      }
      if (t > n.time + this.lateWin(this.nextNote)) {
        this.miss(n);
        this.nextNote++;
        continue;
      }
      break;
    }
  }


  hit(i, t, vNow, silent = false) {
    const n = this.chart.notes[i];
    const off = t - n.time;
    const a = Math.abs(off);
    const judge = a <= WINDOWS.perfect ? 'perfect' : a <= WINDOWS.great ? 'great' : 'good';
    n.state = 1;
    n.judge = judge;
    n.offset = off;
    n.stateTime = vNow;
    this.points += POINTS[judge];
    this.counts[judge]++;
    this.combo++;
    this.comboT = vNow;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.lastHitAt = t;
    this.nextNote = Math.max(this.nextNote, i + 1);

    // sound, right now: the tap sound, a little softer the looser the hit, or
    // with Melody, the note's pitch
    if (silent) {
      /* demo backdrop */
    } else if (this.settings.tapSound === 'melody') {
      const len = (n.tiedTo ? n.tiedTo.endTime : n.endTime) - n.time;
      audio.pluck(n.pitch, 0, n.velocity * (judge === 'good' ? 0.75 : 1), len, judge === 'perfect' ? 0.4 : 0);
    } else {
      audio.tap(this.settings.tapSound, TAP_VEL[judge]);
    }

    // cursor hop: duration follows the gap, height follows the distance
    const cur = this.cursor;
    const fromTick = cur.tickAt(vNow);
    const distPx = Math.abs(n.tick - fromTick) * this.eng.ppt;
    const prev = this.chart.notes[i - 1];
    const gap = prev ? n.time - prev.time : 0.3;
    cur.go('hop', n.tick, vNow, clamp(gap * 0.55, 0.065, 0.15), clamp((distPx / this.sp) * 0.2, 0.35, 2.6));

    const col = this.rgb[judge];
    this.ripples.push({ tick: n.tick, t0: vNow, col, big: judge === 'perfect' });
    const milestone = this.combo > 0 && this.combo % 16 === 0;
    this.waves.push({ tick: n.tick, t0: vNow, amp: (judge === 'perfect' ? 2.4 : 1.6) * (milestone ? 2.2 : 1) * n.velocity });
    if (milestone) this.flashT = vNow;
    if (this.waves.length > 8) this.waves.shift();
    if (!silent) this.taps.push({ tick: this.chart.timeToTick(t), t0: vNow, col, judge });
  }

  miss(n) {
    const vNow = this.vt;
    n.state = 2;
    n.judge = 'miss';
    n.stateTime = vNow;
    this.counts.miss++;
    this.combo = 0;
    this.cursor.go('stumble', n.tick, vNow, 0.2);
    this.shake(1.6);
  }

  stray(t, vNow) {
    this.strays++;
    this.combo = 0;
    const tick = this.chart.timeToTick(t);
    const rests = this.chart.rests;
    for (let i = Math.max(0, this.restPtr - 4); i < rests.length; i++) {
      const r = rests[i];
      if (r.time > t) break;
      if (t < r.endTime) {
        r.state = 2;
        r.stateTime = vNow;
      }
    }
    this.taps.push({ tick, t0: vNow, col: this.rgb.miss, judge: 'stray', time: t });
    this.waves.push({ tick, t0: vNow, amp: -2.2, dull: true });
    audio.dud(this.settings.tapSound);
    this.shake(3);
  }

  shake(amp) {
    if (this.reduced) return;
    this.shakeT = this.vt;
    this.shakeAmp = amp;
  }

  // ---- frame -----------------------------------------------------------------

  _frame(now) {
    if (this.state !== 'playing') return;
    this._raf = requestAnimationFrame(this._frame);
    if (this.demo && this.demoPending && now - this.demoOut > DEMO_FADE) {
      this.startDemo(this.demoPending, 0.45);
      return;
    }
    let real;
    if (this.demo) real = now / 1000 - this.songStart;
    else {
      audio.sync();
      real = audio.heardNow() + VISUAL_LEAD - this.songStart;
    }
    this.vt = real;
    this.update(real);
    let shown = real;
    if (this.rewind) {
      const p = (now - this.rewind.t0) / 520;
      if (p >= 1) this.rewind = null;
      else shown = lerp(this.rewind.from, real, ease.inOutCubic(clamp(p, 0, 1)));
    }
    this.render(shown);
  }

  update(vt) {
    const chart = this.chart;
    const f = this.flow;

    if (f && !f.dead) {
      while (chart.totalTime < vt + 7) this.prepBar(this.addFlowBar());
    }

    if (this.demo) {
      while (chart.totalTime < vt + 7) this.prepBar(this.addDemoBar());
      const notes = chart.notes;
      while (this.nextNote < notes.length && notes[this.nextNote].time <= vt) {
        const i = this.nextNote;
        this.hit(i, notes[i].time, vt, true);
      }
      // after a few minutes, fade to a fresh chart so the demo can run forever
      if (chart.bars.length > 60 && !this.demoPending) {
        this.demoPending = this.demoCfg;
        this.demoOut = performance.now();
      }
    } else {
      this.schedule();
      this.sweep(vt - this.inputOffset);
    }

    // rests: light up as the playhead enters them
    const rests = chart.rests;
    while (this.restPtr < rests.length && rests[this.restPtr].time <= vt) {
      const r = rests[this.restPtr++];
      if (r.state === 0) {
        r.state = 3;
        r.stateTime = vt;
      }
      this.glideQueue.push(r);
    }
    while (this.glideQueue.length && this.nextNote >= this.glideQueue[0].notesBefore) {
      const r = this.glideQueue.shift();
      if (r.tick > this.cursor.to) {
        const dur = clamp((r.endTime - r.time) * 0.5, 0.12, 0.36);
        this.cursor.go('glide', r.tick, vt, dur);
      }
    }

    if (this.cursor.kind === 'follow') this.cursor.from = this.cursor.to = chart.timeToTick(vt);

    if (f) this.evaluateFlow(vt);

    // finish
    if (this.endAt === null) {
      const done =
        (chart.finished && this.nextNote >= chart.notes.length && vt > chart.totalTime + 0.4) ||
        (f && f.dead && vt > f.deadAt + 0.9);
      if (done) {
        this.endAt = vt;
        this.finish();
      }
    }

    // housekeeping
    while (this.ripples.length && vt - this.ripples[0].t0 > 0.8) this.ripples.shift();
    while (this.waves.length && vt - this.waves[0].t0 > 1.6) this.waves.shift();
  }

  schedule() {
    const m = this.meter;
    const horizon = audio.now + 0.22 - this.songStart;
    const chart = this.chart;
    const s = this.settings;
    for (let guard = 0; guard < 64; guard++) {
      const b = this.nextBeat;
      const bt = this.beatTime(b);
      if (bt === null || bt > horizon) break;
      const T = this.songStart + bt;
      if (b < 0) {
        audio.click(T, b === -this.countBeats ? 2 : 1, 1);
        if (m.compound) {
          audio.click(T + this.beatDur0 / 3, 0, 1);
          audio.click(T + (2 * this.beatDur0) / 3, 0, 1);
        }
      } else {
        const bar = chart.bars[Math.floor(b / m.beats)];
        const k = b % m.beats;
        const beatDur = 60 / bar.bpm;
        if (this.flow && this.flow.dead && bar.startTime > this.flow.deadAt) break;
        if (s.metronome) {
          audio.click(T, k === 0 ? 2 : 1, 1);
          if (m.compound || s.subdivide) {
            const n = m.compound ? 3 : 2;
            for (let j = 1; j < n; j++) audio.click(T + (j * beatDur) / n, 0, 1);
          }
        }
        if (k === 0 && s.tapSound === 'melody') audio.pad(bar.chord.pad, T, bar.endTime - bar.startTime);
      }
      this.nextBeat++;
    }
  }

  evaluateFlow(vt) {
    const f = this.flow;
    const bars = this.chart.bars;
    while (f.evalBar < bars.length && !f.dead) {
      const bar = bars[f.evalBar];
      if (vt - this.inputOffset < bar.endTime + WINDOWS.good + 0.02) break;
      let pts = 0;
      for (const n of bar.notes) pts += n.state === 1 ? POINTS[n.judge] : 0;
      let strays = 0;
      for (const tp of this.taps) if (tp.judge === 'stray' && tp.time >= bar.startTime && tp.time < bar.endTime) strays++;
      const denom = bar.notes.length + strays;
      const acc = denom ? pts / denom : 1;
      f.barAcc.push(acc);
      if (acc >= 0.92) f.d += 0.3;
      else if (acc >= 0.8) f.d += 0.1;
      else if (acc < 0.6) {
        f.d = Math.max(D_MIN, f.d - 0.4);
        f.lives--;
        f.cleanStreak = 0;
        this.flashT = vt;
      }
      if (acc >= 0.97) {
        f.cleanStreak++;
        if (f.cleanStreak >= 4 && f.lives < f.maxLives) {
          f.lives++;
          f.cleanStreak = 0;
        }
      }
      f.d = Math.min(f.d, D_MAX - 0.5);
      f.bpm = endlessTempo(f.d);
      f.peak = Math.max(f.peak, f.d);
      if (acc >= 0.6) f.barsCleared++;
      f.evalBar++;
      if (f.lives <= 0) {
        f.dead = true;
        f.deadAt = vt;
      }
    }
  }

  finish() {
    const notes = this.chart.notes.filter((n) => n.state !== 0 || !this.flow);
    const judged = notes.filter((n) => n.state !== 0);
    const hits = judged.filter((n) => n.state === 1);
    const offs = hits.map((n) => n.offset);
    const mean = offs.length ? offs.reduce((a, b) => a + b, 0) / offs.length : 0;
    const sd = offs.length ? Math.sqrt(offs.reduce((a, b) => a + (b - mean) ** 2, 0) / offs.length) : 0;
    const denom = judged.length + this.strays;
    const accuracy = denom ? this.points / denom : 0;
    const result = {
      mode: this.mode,
      chapter: this.chapter,
      play: this.play,
      chart: this.chart,
      bpm: this.chart.bpm,
      accuracy,
      counts: { ...this.counts },
      strays: this.strays,
      maxCombo: this.maxCombo,
      mean,
      sd,
      offsets: offs,
      notes: judged.length,
      flow: this.flow
        ? { bars: this.flow.barsCleared, peak: this.flow.peak, label: levelOf(this.flow.peak).name, bpm: this.flow.bpm }
        : null,
    };
    setTimeout(() => {
      this.state = 'ended';
      cancelAnimationFrame(this._raf);
      this.hooks.onEnd && this.hooks.onEnd(result);
    }, 650);
  }

  // ---- painting ---------------------------------------------------------------

  fadeAt(x) {
    const left = smoothstep(-this.sp * 2, this.nowX * 0.92, x);
    const right = 1 - smoothstep(this.W * 0.86, this.W + this.sp, x);
    return (0.12 + 0.88 * left) * right * this.globalFade;
  }

  paint(it) {
    const rgb = this.rgb;
    const src = it.tiedFrom || it;
    const o = this._p;
    const x = this.ox + it.tick * this.eng.ppt;
    o.a = this.fadeAt(x);
    o.s = 1;
    o.dy = 0;
    const age = this.vt - src.stateTime;
    let c = rgb.ink;
    if (!it.rest) {
      if (src.state === 1) {
        c = mixRgb(rgb.ink, rgb[src.judge], clamp(age / 0.07, 0, 1));
        if (it === src && !this.reduced) o.s = 1 + 0.42 * springKick(age, 4.6, 0.3);
      } else if (src.state === 2) {
        c = mixRgb(rgb.ink, rgb.miss, clamp(age / 0.1, 0, 1));
        o.dy = 0.32 * this.sp * ease.outCubic(clamp(age / 0.35, 0, 1));
        o.a *= lerp(1, 0.55, clamp(age / 0.6, 0, 1));
      }
    } else if (it.state === 3) {
      c = mixRgb(rgb.ink, rgb.rest, clamp(age / 0.3, 0, 1));
    } else if (it.state === 2) {
      c = rgb.miss;
      if (!this.reduced) o.s = 1 + 0.3 * springKick(age, 5, 0.3);
    }
    o.c = c === rgb.ink ? this.inkStr : rgba(c);
    return o;
  }

  seg(a, b) {
    const rgb = this.rgb;
    const sa = a.tiedFrom || a;
    const sb = b.tiedFrom || b;
    const o = this._s;
    o.a = this.fadeAt(this.ox + a.tick * this.eng.ppt);
    o.f = undefined;
    o.under = null;
    if (sa.state === 1 && sb.state === 1) {
      const age = this.vt - sb.stateTime;
      o.c = rgba(mixRgb(rgb[sa.judge], rgb[sb.judge], 0.5));
      const k = clamp(age / 0.08, 0, 1);
      if (k < 1) {
        o.f = ease.outCubic(k);
        o.under = this._u;
        this._u.c = this.inkStr;
        this._u.a = o.a;
      }
    } else if (sa.state === 2 || sb.state === 2) {
      o.c = rgba(mixRgb(rgb.ink, rgb.miss, 0.5));
      o.a *= 0.7;
    } else o.c = this.inkStr;
    return o;
  }

  stringDisp(x) {
    let d = 0;
    const vt = this.vt;
    const ppt = this.eng.ppt;
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      const age = vt - w.t0;
      if (age < 0) continue;
      const dist = Math.abs(x - (this.ox + w.tick * ppt));
      const front = 1500 * age;
      if (dist > front) continue;
      const k = w.dull ? 0.02 : 0.034;
      const env = Math.exp(-age * (w.dull ? 9 : 4.2)) * Math.exp(-dist / (this.W * 0.3));
      d += w.amp * env * Math.sin(dist * k - age * (w.dull ? 30 : 46)) * (1 - smoothstep(front * 0.75, front, dist));
    }
    return d;
  }

  // ---- render -------------------------------------------------------------------

  render(shown = this.vt) {
    const ctx = this.ctx;
    const { W, H, dpr, sp } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!this.chart) return;
    const vtReal = this.vt;
    this.vt = shown; // animate everything against the displayed time
    if (Math.abs(this.y0 - this.y0Target) > 0.3) this.y0 += (this.y0Target - this.y0) * 0.06;
    else this.y0 = this.y0Target;
    const rgb = this.rgb;
    const ink = this.inkStr;
    const chart = this.chart;
    const ppt = this.eng.ppt;

    // global fade-out at the end (the demo backdrop sits quietly behind menus)
    if (this.demo) {
      const out = this.demoOut ? 1 - clamp((performance.now() - this.demoOut) / DEMO_FADE, 0, 1) : 1;
      this.globalFade = (this.demoAlpha ?? 0.35) * clamp((vtReal - this.vStart) / this.demoLead, 0, 1) * out;
    } else if (this.endAt !== null) this.globalFade = 1 - clamp((vtReal - this.endAt) / 0.6, 0, 1);
    else this.globalFade = clamp((vtReal - this.vStart) / 0.45, 0, 1);

    let sx = 0;
    let sy = 0;
    const sAge = shown - this.shakeT;
    if (sAge >= 0 && sAge < 0.4) {
      const e = Math.exp(-sAge * 14) * this.shakeAmp;
      sx = Math.sin(sAge * 95) * e;
      sy = Math.cos(sAge * 71) * e * 0.4;
    }
    const y0 = this.y0 + sy;
    const nowX = this.nowX + sx;
    const vtTick = chart.timeToTick(shown);
    this.ox = nowX - vtTick * ppt;
    const ox = this.ox;

    // --- milestone / life-lost wash
    const fAge = shown - this.flashT;
    if (fAge >= 0 && fAge < 0.9) {
      ctx.globalAlpha = 0.06 * (1 - fAge / 0.9);
      ctx.fillStyle = this.flow && this.flow.lives < 3 && fAge < 0.9 && this.combo === 0 ? rgba(rgb.miss) : rgba(rgb.perfect);
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }

    // --- staff line (a plucked string)
    if (!this._grad) {
      const g = ctx.createLinearGradient(0, 0, W, 0);
      const c = rgb.staff;
      g.addColorStop(0, rgba(c, 0));
      g.addColorStop(0.08, rgba(c, 0.55));
      g.addColorStop(0.9, rgba(c, 0.55));
      g.addColorStop(1, rgba(c, 0));
      this._grad = g;
    }
    ctx.globalAlpha = this.globalFade;
    ctx.strokeStyle = this._grad;
    ctx.lineWidth = Math.max(1, 0.11 * sp);
    ctx.beginPath();
    if (this.waves.length && !this.reduced) {
      const step = 4;
      ctx.moveTo(0, y0 + this.stringDisp(0));
      for (let x = step; x <= W + step; x += step) ctx.lineTo(x, y0 + this.stringDisp(x));
    } else {
      ctx.moveTo(0, y0);
      ctx.lineTo(W, y0);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // --- now line, pulsing on the beat
    const beatAge = this.beatAge(shown);
    const pulse = Math.exp(-beatAge * 7);
    const lineTop = y0 - 8.5 * sp;
    const lineBot = y0 + 4 * sp;
    const lg = ctx.createLinearGradient(0, lineTop, 0, lineBot);
    const na = (0.1 + 0.22 * pulse) * this.globalFade;
    lg.addColorStop(0, rgba(rgb.ink, 0));
    lg.addColorStop(0.35, rgba(rgb.ink, na));
    lg.addColorStop(0.75, rgba(rgb.ink, na));
    lg.addColorStop(1, rgba(rgb.ink, 0));
    ctx.fillStyle = lg;
    ctx.fillRect(nowX - 0.5, lineTop, 1, lineBot - lineTop);

    // --- clef + time signature before bar one
    const headerX = ox;
    if (headerX > -2 * sp) this.eng.drawHeader(ctx, chart.meter, headerX, y0, ink, this.fadeAt(headerX - 4 * sp));

    // --- bars
    this.eng.begin(ctx, dpr);
    const margin = BAR_MARGIN_SP * sp;
    const tMin = (-margin - ox) / ppt;
    const tMax = (W + margin - ox) / ppt;
    const barPaint = { c: ink, a: 0.4 };
    const guides = this.settings.guides;
    for (const bar of chart.bars) {
      if (bar.startTick + bar.ticks < tMin) continue;
      if (bar.startTick > tMax) break;
      barPaint.a = 0.42 * this.fadeAt(ox + bar.startTick * ppt);
      this.eng.drawBar(ctx, bar, ox, y0, this.paint, this.seg, {
        ink,
        barPaint,
        guides,
        guideAlpha: this.fadeAt(ox + bar.startTick * ppt),
        beatTicks: chart.meter.beatTicks,
      });
    }
    this.eng.end(ctx);

    // --- tap marks: exactly where you pressed, under the staff
    const tapY = y0 + 3.55 * sp;
    for (let i = this.taps.length - 1; i >= 0; i--) {
      const tp = this.taps[i];
      const x = ox + tp.tick * ppt;
      if (x < -20) break;
      if (x > W + 20) continue;
      const age = shown - tp.t0;
      const a = this.fadeAt(x) * clamp(age / 0.05, 0, 1);
      ctx.globalAlpha = a * (tp.judge === 'stray' ? 0.9 : 0.75);
      ctx.fillStyle = rgba(tp.col);
      if (tp.judge === 'stray') {
        const r = 0.32 * sp;
        ctx.save();
        ctx.translate(x, tapY + 0.25 * sp);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-r, -0.05 * sp, 2 * r, 0.1 * sp);
        ctx.fillRect(-0.05 * sp, -r, 0.1 * sp, 2 * r);
        ctx.restore();
      } else {
        const h = (0.5 + 0.4 * ease.outBack(clamp(age / 0.2, 0, 1))) * sp;
        ctx.fillRect(x - 0.06 * sp, tapY, 0.12 * sp, h);
      }
    }
    ctx.globalAlpha = 1;

    // --- ripples
    for (const r of this.ripples) {
      const age = shown - r.t0;
      if (age < 0) continue;
      const p = clamp(age / (r.big ? 0.55 : 0.42), 0, 1);
      const x = ox + r.tick * ppt;
      ctx.globalAlpha = (1 - p) * (r.big ? 0.55 : 0.35) * this.globalFade;
      ctx.strokeStyle = rgba(r.col);
      ctx.lineWidth = Math.max(1, 0.1 * sp * (1 - p * 0.6));
      ctx.beginPath();
      ctx.arc(x, y0, (0.7 + ease.outCubic(p) * (r.big ? 2.6 : 1.8)) * sp, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    this.drawCursor(ctx, shown, ox, y0);
    if (!this.demo) {
      this.drawCountIn(ctx, shown, nowX, y0);
      this.drawHud(ctx, shown);
    }

    this.vt = vtReal;
  }

  beatAge(t) {
    if (t < -this.countIn) return 9;
    let b = this.nextBeat - 1;
    for (let k = 0; k < 6; k++) {
      const bt = this.beatTime(b);
      if (bt !== null && bt <= t) return t - bt;
      b--;
      if (b < -this.countBeats) break;
    }
    return 9;
  }

  drawCursor(ctx, vt, ox, y0) {
    const sp = this.sp;
    const cur = this.cursor;
    const ppt = this.eng.ppt;
    const baseY = y0 - 6.6 * sp;
    const r = 0.44 * sp;
    const ring = cur.ringAt(vt);
    const tintAge = vt - cur.tintT;
    const tint = tintAge >= 0 && tintAge < 0.6 ? 1 - tintAge / 0.6 : 0;
    const col = rgba(mixRgb(this.rgb.ink, this.rgb.miss, tint));
    const a = this.globalFade;
    // soft leash: short notes keep their full lag (so hops read), long notes
    // can't drag the cursor away from the playhead
    const nowX = this.nowX;
    const L = Math.min(nowX * 0.7, 12 * sp);
    const leash = (x) => {
      const d = nowX - x;
      return d <= 0 ? x : nowX - L * Math.tanh(d / L);
    };

    // motion trail while hopping
    if (cur.kind === 'hop' && !this.reduced) {
      for (let k = 4; k >= 1; k--) {
        const t = vt - k * 0.014;
        if (t < cur.t0) continue;
        const x = leash(ox + cur.tickAt(t) * ppt);
        const y = baseY - cur.liftAt(t) * sp;
        ctx.globalAlpha = 0.07 * (5 - k) * a;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(x, y, r * (1 - k * 0.12), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const x = leash(ox + cur.tickAt(vt) * ppt);
    const y = baseY - cur.liftAt(vt) * sp;
    const lAge = vt - cur.land;
    let sxk = 1;
    let syk = 1;
    if (!this.reduced) {
      if (lAge >= 0 && lAge < 0.6) {
        const k = springKick(lAge, 5.2, 0.34);
        sxk = 1 + 0.34 * k;
        syk = 1 - 0.3 * k;
      } else if (cur.kind === 'hop' && lAge < 0) {
        const p = clamp((vt - cur.t0) / cur.dur, 0, 1);
        sxk = 1 + 0.18 * Math.sin(Math.PI * p);
        syk = 1 - 0.1 * Math.sin(Math.PI * p);
      }
    }
    ctx.globalAlpha = a;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(x, y + (1 - syk) * r, r * sxk, r * syk, 0, 0, Math.PI * 2);
    if (ring > 0.02) ctx.ellipse(x, y + (1 - syk) * r, r * sxk * ring * 0.62, r * syk * ring * 0.62, 0, 0, Math.PI * 2, true);
    ctx.fill('evenodd');
    ctx.globalAlpha = 1;
  }

  drawCountIn(ctx, vt, nowX, y0) {
    if (vt > 0.6) return;
    const sp = this.sp;
    for (let b = -this.countBeats; b < 0; b++) {
      const bt = b * this.beatDur0;
      const age = vt - bt;
      if (age < 0 || age > this.beatDur0 * 1.6) continue;
      const k = 1 - clamp(age / (this.beatDur0 * 1.6), 0, 1);
      const s = 1 + (this.reduced ? 0 : 0.18 * springKick(age, 3.5, 0.4));
      ctx.save();
      ctx.translate(nowX, y0 - 11.5 * sp);
      ctx.scale(s, s);
      ctx.globalAlpha = k * k * 0.85;
      ctx.fillStyle = this.inkStr;
      ctx.font = `700 ${4.4 * sp}px ${SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(b + this.countBeats + 1), 0, 0);
      ctx.restore();
    }
  }

  drawHud(ctx, vt) {
    const { W, sp } = this;
    const pad = Math.max(18, Math.min(40, W * 0.03));
    const a = this.globalFade;
    const ink = this.inkStr;
    const chart = this.chart;
    const big = Math.round(clamp(sp * 1.2, 15, 20));
    const small = Math.round(clamp(sp * 0.85, 12, 14));
    const top = pad + 6;

    // progress hairline
    const total = this.flow ? null : chart.totalTime;
    ctx.fillStyle = ink;
    ctx.globalAlpha = 0.1 * a;
    ctx.fillRect(pad, pad - 8, W - pad * 2, 1);
    if (total) {
      ctx.globalAlpha = 0.55 * a;
      ctx.fillRect(pad, pad - 8, (W - pad * 2) * clamp(vt / total, 0, 1), 1);
    }

    // what you're playing (top left)
    const bpm = this.flow ? this.flow.bpm : chart.bpm;
    const beat = `${chart.meter.compound ? '♩.' : '♩'} = ${bpm}`;
    let title;
    let sub;
    if (this.flow) {
      title = 'Endless';
      sub = `${levelOf(this.flow.d).name} · ${beat}`;
    } else if (this.play) {
      title = this.play.name;
      sub = `Round ${this.play.round} · ${beat}`;
    } else {
      title = this.chapter.name;
      sub = `Chapter ${this.chapter.num} · ${beat}`;
    }
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.globalAlpha = 0.92 * a;
    ctx.font = `600 ${big}px ${SANS}`;
    ctx.fillText(title, pad, top + big);
    ctx.globalAlpha = 0.5 * a;
    ctx.font = `400 ${small}px ${SANS}`;
    ctx.fillText(sub, pad, top + big + small + 7);

    // accuracy (top right)
    const judged = this.counts.perfect + this.counts.great + this.counts.good + this.counts.miss;
    const denom = judged + this.strays;
    const acc = denom ? (this.points / denom) * 100 : 100;
    const accSize = Math.round(clamp(sp * 1.75, 22, 30));
    ctx.textAlign = 'right';
    ctx.globalAlpha = 0.92 * a;
    ctx.font = `700 ${accSize}px ${SANS}`;
    ctx.fillText(`${acc.toFixed(1)}%`, W - pad, top + accSize - 2);

    // streak
    if (this.combo >= 4) {
      const age = vt - this.comboT;
      const s = 1 + (this.reduced ? 0 : 0.14 * springKick(age, 5, 0.4));
      ctx.save();
      ctx.translate(W - pad, top + accSize + small + 5);
      ctx.scale(s, s);
      ctx.globalAlpha = 0.5 * a;
      ctx.font = `500 ${small}px ${SANS}`;
      ctx.fillText(`${this.combo} in a row`, 0, 0);
      ctx.restore();
    }

    // endless: lives as noteheads, bars survived
    if (this.flow) {
      const rx = Math.max(4, sp * 0.42);
      const ry = rx * 0.72;
      const y = top + big + small + 30;
      ctx.lineWidth = Math.max(1, rx * 0.28);
      for (let i = 0; i < this.flow.maxLives; i++) {
        const x = pad + rx + i * rx * 3;
        const on = i < this.flow.lives;
        ctx.globalAlpha = (on ? 0.85 : 0.3) * a;
        ctx.beginPath();
        ctx.ellipse(x, y, rx, ry, -0.35, 0, Math.PI * 2);
        if (on) ctx.fill();
        else {
          ctx.strokeStyle = ink;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 0.5 * a;
      ctx.textAlign = 'right';
      ctx.font = `500 ${small}px ${SANS}`;
      ctx.fillText(`Bar ${this.flow.barsCleared}`, W - pad, top + accSize + small * 2 + 14);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
  }
}
