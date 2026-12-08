// Rhythm model: a tiny notation language, a phrase-aware generator and the
// Chart, which turns cells into timed items (notes / rests) with pitches.
//
// Mini language (space separated):
//   w h q e s t      whole, half, quarter, eighth, sixteenth, thirty-second
//   suffix .  ..     dotted / double dotted
//   suffix r         rest            e.g.  qr  er  sr  q.r
//   suffix ~         tie into the next note
//   [n ...]          tuplet: n notes in the time of 2 (n=3), 3 (n=2,4: duplets and
//                    quadruplets in compound time) or 4 (n=5,6,7)

import { RNG } from './util.js';

export const TPQ = 840; // ticks per quarter: divisible by 2,3,4,5,6,7,8
const BASE = { w: 4 * TPQ, h: 2 * TPQ, q: TPQ, e: TPQ / 2, s: TPQ / 4, t: TPQ / 8 };
const FLAGS = { w: 0, h: 0, q: 0, e: 1, s: 2, t: 3 };
const TUPLET_NORMAL = { 2: 3, 3: 2, 4: 3, 5: 4, 6: 4, 7: 4 };

export const METERS = {
  '4/4': { key: '4/4', num: 4, den: 4, beatTicks: TPQ, beats: 4, compound: false },
  '3/4': { key: '3/4', num: 3, den: 4, beatTicks: TPQ, beats: 3, compound: false },
  '2/4': { key: '2/4', num: 2, den: 4, beatTicks: TPQ, beats: 2, compound: false },
  '5/4': { key: '5/4', num: 5, den: 4, beatTicks: TPQ, beats: 5, compound: false },
  '6/8': { key: '6/8', num: 6, den: 8, beatTicks: TPQ * 1.5, beats: 2, compound: true },
};
for (const m of Object.values(METERS)) m.barTicks = m.beatTicks * m.beats;

function parseToken(tok) {
  const m = /^([whqest])(\.{0,2})(r?)(~?)$/.exec(tok);
  if (!m) throw new Error(`Bad rhythm token "${tok}"`);
  const base = m[1];
  const dots = m[2].length;
  const dur = BASE[base] * (dots === 1 ? 1.5 : dots === 2 ? 1.75 : 1);
  return { base, dots, rest: m[3] === 'r', tie: m[4] === '~', dur, flags: FLAGS[base], tuplet: null };
}

const cellCache = new Map();
export function parseCell(src) {
  if (cellCache.has(src)) return cellCache.get(src);
  const items = [];
  const re = /\[(\d+)\s+([^\]]+)\]|(\S+)/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) {
      const n = +m[1];
      const normal = TUPLET_NORMAL[n];
      if (!normal) throw new Error(`Unsupported tuplet ${n}`);
      const tup = { n };
      for (const tok of m[2].trim().split(/\s+/)) {
        const it = parseToken(tok);
        it.dur = (it.dur * normal) / n;
        it.tuplet = tup;
        items.push(it);
      }
    } else items.push(parseToken(m[3]));
  }
  const ticks = items.reduce((a, it) => a + it.dur, 0);
  const notes = items.filter((i) => !i.rest).length;
  const rests = items.length - notes;
  const minDur = Math.min(...items.map((i) => i.dur));
  const cell = {
    src,
    items,
    ticks,
    notes,
    complexity:
      notes +
      rests * 0.7 +
      (items.some((i) => i.tuplet) ? 1.5 : 0) +
      (items.some((i) => i.dots && i.dur < TPQ) ? 1 : 0) +
      (minDur < TPQ / 4 ? 1.5 : 0) +
      (items.some((i) => i.tie) ? 1 : 0),
  };
  cellCache.set(src, cell);
  return cell;
}

/** Build a weighted vocabulary for a meter from [[src, weight], ...]. */
export function makeVocab(defs, meter) {
  const out = [];
  for (const [src, weight] of defs) {
    const c = parseCell(src);
    const beats = c.ticks / meter.beatTicks;
    if (Math.abs(beats - Math.round(beats)) > 1e-6) {
      console.warn(`Cell "${src}" is not a whole number of ${meter.key} beats`);
      continue;
    }
    out.push({ ...c, beats: Math.round(beats), weight });
  }
  return out;
}

function allowedAt(cell, pos, meter) {
  if (pos + cell.beats > meter.beats) return false;
  if (cell.beats === 1) return true;
  if (meter.beats === 4) {
    if (cell.beats === 2) return pos % 2 === 0;
    if (cell.beats === 3) return pos <= 1;
    return pos === 0;
  }
  return true;
}

function fillerFor(meter) {
  return { ...parseCell(meter.compound ? 'q.' : 'q'), beats: 1, weight: 1 };
}

/** Fill `beats` beats starting at beat `start` with weighted random cells. */
export function rollBeats(vocab, meter, rng, { start = 0, end = meter.beats, noLeadingRest = false, bias = 0 } = {}) {
  const cells = [];
  let pos = start;
  let prev = null;
  while (pos < end) {
    const cands = vocab.filter(
      (c) => allowedAt(c, pos, meter) && pos + c.beats <= end && !(noLeadingRest && pos === start && c.items[0].rest),
    );
    if (!cands.length) {
      cells.push(fillerFor(meter));
      pos += 1;
      continue;
    }
    const c = rng.weighted(cands, (x) => {
      let w = x.weight;
      if (x === prev) w *= 0.45;
      // bias < 0 favours simple cells, > 0 favours complex ones
      if (bias) w *= Math.pow(1 + x.complexity, bias * 0.6);
      // bars made purely of rests read badly – damp rest-only cells
      if (x.notes === 0) w *= 0.6;
      return w;
    });
    cells.push(c);
    pos += c.beats;
    prev = c;
  }
  return cells;
}

/**
 * Compose `count` bars in 4-bar phrases (A B A' C) so the rhythm has a little
 * musical shape: repetition you can recognise, variation you must read.
 */
export function composeBars(vocab, meter, count, rng, { startBar = 0, final = true } = {}) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const gi = startBar + i;
    const p = gi % 4;
    const ramp = count > 1 ? i / (count - 1) : 1; // 0..1 across the chart
    const bias = (ramp - 0.35) * 1.2; // ease in, then lean harder
    let cells;
    if (p === 2 && i >= 2 && rng.chance(0.8)) {
      cells = vary(bars[i - 2], vocab, meter, rng);
    } else {
      cells = rollBeats(vocab, meter, rng, { noLeadingRest: gi === 0, bias });
    }
    if (final && i === count - 1) cells = cadence(cells, vocab, meter, rng, bias);
    bars.push(cells);
  }
  return bars;
}

export function vary(cells, vocab, meter, rng) {
  const out = cells.slice();
  const singles = out.map((c, i) => (c.beats === 1 ? i : -1)).filter((i) => i >= 0);
  if (!singles.length) return rollBeats(vocab, meter, rng);
  const idx = rng.pick(singles);
  const opts = vocab.filter((c) => c.beats === 1 && c.src !== out[idx].src);
  if (opts.length) out[idx] = rng.weighted(opts, (c) => c.weight);
  return out;
}

function cadence(cells, vocab, meter, rng, bias) {
  // keep material up to the last beat (or two), then land on a long note
  const tailBeats = meter.beats >= 4 ? 2 : 1;
  const tailSrc = meter.compound ? 'q.' : tailBeats === 2 ? 'h' : 'q';
  const head = rollBeats(vocab, meter, rng, { end: meter.beats - tailBeats, bias });
  const tail = { ...parseCell(tailSrc), beats: tailBeats, weight: 1 };
  return [...head, tail];
}

// ---------------------------------------------------------------------------
// Harmony + melody: every pressable note gets a pitch, so a clean run plays a
// little tune over a slow pad. Chords change each bar.

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const PROGRESSIONS = [
  [0, 5, 3, 4],
  [0, 4, 5, 3],
  [5, 3, 0, 4],
  [0, 3, 5, 4],
  [3, 0, 4, 5],
  [0, 2, 3, 4],
];
const KEYS = [60, 62, 63, 65, 67, 57, 58]; // C D Eb F G A Bb (tonic midi)

class Harmony {
  constructor(rng) {
    this.rng = rng;
    this.key = rng.pick(KEYS);
    this.prog = rng.pick(PROGRESSIONS);
    // melodic ladder: major pentatonic + chord tones, roughly C5..E6
    this.low = this.key + 10;
    this.high = this.key + 29;
    this.cur = this.key + 16;
    this.dir = 1;
  }
  chord(barIndex) {
    const deg = this.prog[barIndex % this.prog.length];
    const tone = (d) => {
      const o = Math.floor(d / 7);
      return MAJOR[((d % 7) + 7) % 7] + 12 * o;
    };
    const rel = [tone(deg), tone(deg + 2), tone(deg + 4), tone(deg + 6)];
    return {
      degree: deg,
      root: this.key - 12 + rel[0],
      pad: [this.key - 24 + rel[0], this.key - 12 + rel[1], this.key - 12 + rel[2], this.key - 12 + rel[3]],
      pcs: rel.slice(0, 3).map((x) => (((this.key + x) % 12) + 12) % 12),
    };
  }
  _ladder(chord, chordOnly) {
    const out = [];
    const penta = [0, 2, 4, 7, 9].map((x) => (this.key + x) % 12);
    for (let m = this.low; m <= this.high; m++) {
      const pc = m % 12;
      if (chord.pcs.includes(pc) || (!chordOnly && penta.includes(pc))) out.push(m);
    }
    return out;
  }
  pitchFor(item, chord, strong, phrasePos) {
    const rng = this.rng;
    const ladder = this._ladder(chord, strong);
    // contour: rise through the first half of a 2-bar phrase, fall after
    this.dir = phrasePos < 0.5 ? 1 : -1;
    let best = ladder[0];
    let bestScore = Infinity;
    const leap = strong ? rng.pick([0, 2, 3, 4, 5]) : rng.pick([1, 2, 2, 3]);
    const want = this.cur + this.dir * leap * (rng.chance(0.25) ? -1 : 1);
    for (const m of ladder) {
      const s = Math.abs(m - want) + (m === this.cur ? 2.5 : 0) + rng.next() * 0.8;
      if (s < bestScore) {
        bestScore = s;
        best = m;
      }
    }
    this.cur = best;
    return best;
  }
  finalPitch() {
    let m = this.key + 12;
    while (m < this.low) m += 12;
    this.cur = m;
    return m;
  }
}

// ---------------------------------------------------------------------------

export class Chart {
  constructor({ meter, bpm, seed = (Math.random() * 2 ** 32) >>> 0 }) {
    this.meter = meter;
    this.bpm = bpm;
    this.seed = seed;
    this.rng = new RNG(seed);
    this.harmony = new Harmony(new RNG(seed ^ 0x9e3779b9));
    this.bars = [];
    this.items = [];
    this.notes = [];
    this.rests = [];
    this.totalTicks = 0;
    this.totalTime = 0;
    this.minGapTicks = Infinity;
    this._last = null;
    this.finished = false;
  }

  secPerTick(bpm) {
    return 60 / (bpm * this.meter.beatTicks);
  }

  addBar(cells, bpm = this.bpm, { isFinal = false } = {}) {
    const m = this.meter;
    const spt = this.secPerTick(bpm);
    const bar = {
      index: this.bars.length,
      startTick: this.totalTicks,
      ticks: m.barTicks,
      bpm,
      spt,
      startTime: this.totalTime,
      endTime: this.totalTime + m.barTicks * spt,
      items: [],
      notes: [],
      cells,
      chord: this.harmony.chord(this.bars.length),
      isFinal,
    };
    let t = bar.startTick;
    for (const cell of cells) {
      const tups = new Map();
      for (const tpl of cell.items) {
        const it = {
          base: tpl.base,
          dots: tpl.dots,
          rest: tpl.rest,
          tie: tpl.tie,
          dur: tpl.dur,
          flags: tpl.flags,
          tuplet: null,
          tick: t,
          bar,
          time: bar.startTime + (t - bar.startTick) * spt,
          endTime: bar.startTime + (t + tpl.dur - bar.startTick) * spt,
          // runtime state
          state: 0, // 0 pending, 1 hit, 2 missed / broken, 3 rest ok
          stateTime: 0,
          judge: null,
          offset: 0,
          pitch: 0,
          tiedFrom: null,
          tiedTo: null,
          index: -1,
        };
        if (tpl.tuplet) {
          let tp = tups.get(tpl.tuplet);
          if (!tp) {
            tp = { n: tpl.tuplet.n, items: [] };
            tups.set(tpl.tuplet, tp);
          }
          it.tuplet = tp;
          tp.items.push(it);
        }
        t += tpl.dur;
        if (this._last && this._last.tie && !it.rest && !this._last.rest) {
          it.tiedFrom = this._last.tiedFrom || this._last;
          this._last.tiedTo = it;
        }
        bar.items.push(it);
        this.items.push(it);
        this._last = it;
      }
    }

    // pressable notes + pitches
    const h = this.harmony;
    for (const it of bar.items) {
      if (it.rest) {
        this.rests.push(it);
        continue;
      }
      if (it.tiedFrom) continue;
      const local = it.tick - bar.startTick;
      const strong = local % m.beatTicks === 0 || it.dur >= m.beatTicks;
      const phrasePos = ((bar.index % 2) * m.barTicks + local) / (2 * m.barTicks);
      it.pitch = isFinal && it === lastNote(bar) ? h.finalPitch() : h.pitchFor(it, bar.chord, strong, phrasePos);
      it.velocity = local === 0 ? 1 : local % m.beatTicks === 0 ? 0.86 : 0.7;
      it.index = this.notes.length;
      const prev = this.notes[this.notes.length - 1];
      if (prev) this.minGapTicks = Math.min(this.minGapTicks, it.tick - prev.tick);
      this.notes.push(it);
      bar.notes.push(it);
    }
    for (let i = 1; i < bar.items.length; i++) {
      this.minGapTicks = Math.min(this.minGapTicks, bar.items[i].tick - bar.items[i - 1].tick);
    }

    this.totalTicks += m.barTicks;
    this.totalTime = bar.endTime;
    this.bars.push(bar);
    if (isFinal) this.finished = true;
    return bar;
  }

  /** Song time (s) -> ticks, extrapolating before the first / after the last bar. */
  timeToTick(time) {
    const bars = this.bars;
    if (!bars.length) return (time * this.bpm * this.meter.beatTicks) / 60;
    if (time <= bars[0].startTime) return bars[0].startTick + (time - bars[0].startTime) / bars[0].spt;
    let lo = 0;
    let hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].startTime <= time) lo = mid;
      else hi = mid - 1;
    }
    const b = bars[lo];
    return b.startTick + (time - b.startTime) / b.spt;
  }

  tickToTime(tick) {
    const bars = this.bars;
    if (!bars.length) return (tick * 60) / (this.bpm * this.meter.beatTicks);
    let b = bars[0];
    if (tick > b.startTick) {
      let lo = 0;
      let hi = bars.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (bars[mid].startTick <= tick) lo = mid;
        else hi = mid - 1;
      }
      b = bars[lo];
    }
    return b.startTime + (tick - b.startTick) * b.spt;
  }
}

function lastNote(bar) {
  for (let i = bar.items.length - 1; i >= 0; i--) {
    const it = bar.items[i];
    if (!it.rest && !it.tiedFrom) return it;
  }
  return null;
}

/** Convenience: a complete, finished chart from a vocabulary. */
export function buildChart({ vocab, meter, bpm, bars, seed }) {
  const chart = new Chart({ meter, bpm, seed });
  const cellsPerBar = composeBars(vocab, meter, bars, chart.rng);
  cellsPerBar.forEach((cells, i) => chart.addBar(cells, bpm, { isFinal: i === bars - 1 }));
  return chart;
}
