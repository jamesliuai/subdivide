// What gets played. Two sources of rhythm:
//
//  - Play: one pool of every rhythm cell, each rated 0–10 for difficulty. A
//    difficulty value d (0.5–12) weights the pool, so a round at d≈5.6 is
//    mostly sixteenths, triplets and dotted rhythms with the occasional
//    quintuplet. After each round d moves up or down with your accuracy.
//  - Learn: thirteen chapters, each introducing one idea with its own small
//    weighted vocabulary.

import { METERS, makeVocab } from './rhythm.js';

// ---------------------------------------------------------------------------
// Play

// [cell, rating, weight] – simple meters (the beat is a quarter note)
const POOL = [
  ['q', 0, 6],
  ['h', 0, 2],
  ['w', 0, 0.5],
  ['h.', 1, 0.5],
  ['qr', 0.8, 1.2],
  ['hr', 1.2, 0.35],
  ['e e', 1, 5],
  ['e er', 1.6, 1.2],
  ['q. e', 2, 2],
  ['er e', 2.2, 2],
  ['s s s s', 3.2, 4],
  ['e q e', 3.4, 1.4],
  ['e s s', 3.6, 3],
  ['s s e', 3.6, 3],
  ['er q e', 4, 0.8],
  ['e e~ e e', 4.2, 1],
  ['[3 e e e]', 4.4, 3],
  ['s e s', 4.6, 2.4],
  ['[3 q e]', 5.2, 1.2],
  ['e. s', 5.8, 3],
  ['[3 e er e]', 6, 1.2],
  ['e sr s', 6.2, 1.6],
  ['s e.', 6.4, 1.8],
  ['[3 er e e]', 6.4, 1],
  ['sr s e', 6.6, 1.4],
  ['sr s s s', 7, 1.8],
  ['[3 q q q]', 7, 0.8],
  ['s s sr s', 7.2, 1.2],
  ['s sr s s', 7.2, 1.2],
  ['[5 s s s s s]', 7.4, 2.4],
  ['[6 s s s s s s]', 7.6, 1.8],
  ['sr s sr s', 8, 1.4],
  ['[3 s s s] e', 8.2, 1],
  ['sr sr e', 8.2, 0.7],
  ['er [3 s s s]', 8.4, 1],
  ['t t s e', 8.6, 1],
  ['e t t s', 8.8, 0.8],
  ['s. t e', 9.2, 0.8],
  ['[5 s sr s s s]', 9.4, 0.9],
  ['[6 s s sr s s s]', 9.6, 0.7],
  ['t t t t s s', 9.6, 0.7],
  ['[5 sr s s sr s]', 9.8, 0.7],
  ['[7 s s s s s s s]', 10, 0.5],
];

// compound meters (the beat is a dotted quarter)
const POOL_COMPOUND = [
  ['q.', 0, 3],
  ['h.', 0.5, 0.8],
  ['q e', 1.2, 4],
  ['e e e', 1.5, 5],
  ['q.r', 1.5, 0.4],
  ['e q', 3, 1.5],
  ['er e e', 3.4, 1.5],
  ['e er e', 4, 1],
  ['s s e e', 4.2, 2],
  ['e e s s', 4.4, 1.5],
  ['e s s e', 4.6, 1.5],
  ['q s s', 5, 1.2],
  ['s s s s s s', 5.2, 1.5],
  ['e. s e', 5.4, 2],
  ['e s s s s', 5.4, 1],
  ['s s q', 5.6, 0.8],
  ['er s s e', 6, 0.8],
  ['s e s e', 6.5, 0.8],
  ['sr s e e', 7, 1],
  ['[2 e e]', 7.6, 1.2],
  ['[4 e e e e]', 8.6, 0.8],
];

export const D_MIN = 0.5;
export const D_MAX = 12;

export const PRESETS = [
  {
    id: 'easy',
    name: 'Easy',
    d: 2.5,
    blurb: 'Quarter notes, eighths, dotted quarters and a few rests.',
  },
  {
    id: 'medium',
    name: 'Medium',
    d: 5.6,
    blurb: 'Sixteenths, triplets, dotted rhythms, syncopation, and the odd group of five or six.',
  },
  {
    id: 'hard',
    name: 'Hard',
    d: 7.8,
    blurb: 'Dotted sixteenths, sixteenth rests, fives and sixes, and some thirty-second notes.',
  },
  {
    id: 'expert',
    name: 'Expert',
    d: 9.5,
    blurb: 'Everything at once, including groups of seven and broken quintuplets.',
  },
];

export const ENDLESS = {
  id: 'endless',
  name: 'Endless',
  d: 1.5,
  blurb: 'One piece that keeps going and gets harder while you play well. Miss too much in a bar and you lose a life. You have three.',
};

const BOUNDS = [4, 6.7, 8.65];
/** Where each preset's range starts and ends, for drawing the level meter. */
export const LEVEL_BOUNDS = [0, ...BOUNDS, D_MAX];

/** The preset a difficulty value falls under. */
export function levelOf(d) {
  let i = 0;
  while (i < BOUNDS.length && d >= BOUNDS[i]) i++;
  return PRESETS[i];
}

/** Tempo for a round: denser rhythms get a little more room. */
export function playTempo(d, meterKey = '4/4') {
  const bpm = 90 - 2 * Math.min(d, 10) + 6 * Math.max(0, d - 10);
  return Math.round(METERS[meterKey].compound ? bpm * 0.72 : bpm);
}

/** Endless gets faster as it gets harder. */
export function endlessTempo(d) {
  return Math.round(78 + 1.6 * d);
}

/** Meter for a round. Below Easy+ everything is 4/4 or 3/4. */
export function pickMeter(d, rng) {
  const r = rng.next();
  if (d < 3) return r < 0.8 ? '4/4' : '3/4';
  if (r < 0.7) return '4/4';
  if (r < 0.88) return '3/4';
  return '6/8';
}

/** Move d after a round, based on its accuracy. */
export function adapt(d, acc) {
  let delta;
  if (acc >= 0.96) delta = 0.8;
  else if (acc >= 0.9) delta = 0.45;
  else if (acc >= 0.8) delta = 0.15;
  else if (acc >= 0.7) delta = -0.2;
  else delta = -0.6;
  return Math.min(D_MAX, Math.max(D_MIN, Math.round((d + delta) * 100) / 100));
}

const vocabCache = new Map();

/**
 * Weight the pool for difficulty d. Cells at or a bit below d are common,
 * easier ones stay in rotation as breathing room, harder ones fade out fast.
 */
export function poolVocab(d, meterKey = '4/4') {
  const key = meterKey + ':' + d.toFixed(1);
  if (vocabCache.has(key)) return vocabCache.get(key);
  const meter = METERS[meterKey];
  const defs = [];
  for (const [src, rating, weight] of meter.compound ? POOL_COMPOUND : POOL) {
    const k = rating <= d ? Math.exp(-0.5 * ((d - rating) / 3.2) ** 2) : Math.exp(-0.5 * (rating - d) ** 2);
    if (weight * k > 0.02) defs.push([src, weight * k]);
  }
  const vocab = makeVocab(defs, meter);
  vocabCache.set(key, vocab);
  return vocab;
}

// ---------------------------------------------------------------------------
// Learn

export const CHAPTERS = [
  {
    id: 'pulse',
    name: 'Pulse',
    blurb: 'Quarter, half and whole notes. Tap once per note, on the click. Long notes still get only one tap.',
    meters: ['4/4'],
    bpm: 76,
    bars: 8,
    cells: [
      ['q', 6],
      ['qr', 1.6],
      ['h', 2.2],
      ['hr', 0.4],
      ['w', 0.5],
    ],
  },
  {
    id: 'eighths',
    name: 'Eighths',
    blurb: 'Two notes per beat. Count “1 and 2 and 3 and 4 and”.',
    meters: ['4/4'],
    bpm: 84,
    bars: 8,
    cells: [
      ['q', 3.5],
      ['e e', 5],
      ['qr', 1.2],
      ['h', 1],
    ],
  },
  {
    id: 'offbeats',
    name: 'Offbeats',
    blurb: 'An eighth rest moves the note onto the “and”. Hear the click, wait, then tap.',
    meters: ['4/4'],
    bpm: 84,
    bars: 12,
    cells: [
      ['e e', 3],
      ['er e', 4],
      ['e er', 2],
      ['q', 2],
      ['qr', 0.8],
    ],
  },
  {
    id: 'dotted',
    name: 'Dotted notes',
    blurb: 'A dot makes a note half again as long. A dotted quarter and an eighth together fill two beats.',
    meters: ['4/4', '3/4'],
    bpm: 88,
    bars: 12,
    cells: [
      ['q. e', 4],
      ['q', 3],
      ['e e', 2.5],
      ['h.', 0.7],
      ['h', 1],
      ['qr', 0.8],
      ['er e', 1],
    ],
  },
  {
    id: 'sixteenths',
    name: 'Sixteenths',
    blurb: 'Four notes per beat. Count “1 e and a”. Keep them even.',
    meters: ['4/4'],
    bpm: 76,
    bars: 12,
    cells: [
      ['s s s s', 4],
      ['e e', 3],
      ['q', 2],
      ['qr', 0.6],
      ['er e', 0.8],
    ],
  },
  {
    id: 'gallop',
    name: 'Gallops',
    blurb: 'An eighth and two sixteenths, in either order: long short short, short short long.',
    meters: ['4/4'],
    bpm: 80,
    bars: 12,
    cells: [
      ['e s s', 4],
      ['s s e', 4],
      ['s e s', 2],
      ['s s s s', 2],
      ['e e', 1.4],
      ['q', 1.4],
    ],
  },
  {
    id: 'syncopation',
    name: 'Syncopation',
    blurb: 'Notes that start between the beats and last through them. A tie joins two notes into one tap.',
    meters: ['4/4'],
    bpm: 88,
    bars: 12,
    cells: [
      ['e q e', 3],
      ['s e s', 3.5],
      ['e e~ e e', 2],
      ['er e', 2],
      ['e e', 1.4],
      ['q', 1],
      ['q. e', 1.2],
      ['er q e', 1],
    ],
  },
  {
    id: 'triplets',
    name: 'Triplets',
    blurb: 'Three even notes in the time of two. Count “1 trip let 2 trip let”.',
    meters: ['4/4'],
    bpm: 84,
    bars: 12,
    cells: [
      ['[3 e e e]', 5],
      ['e e', 2.5],
      ['q', 2],
      ['[3 e er e]', 1.4],
      ['[3 q e]', 2],
      ['[3 er e e]', 1],
      ['[3 q q q]', 0.8],
    ],
  },
  {
    id: 'dotted16',
    name: 'Dotted sixteenths',
    blurb: 'A dotted eighth and a sixteenth: three quarters of the beat, then the last quarter. Long, short.',
    meters: ['4/4'],
    bpm: 80,
    bars: 12,
    cells: [
      ['e. s', 5],
      ['s e.', 3],
      ['s s s s', 2],
      ['e s s', 1.5],
      ['q', 1],
      ['e e', 1.5],
    ],
  },
  {
    id: 'sixteenthrests',
    name: 'Sixteenth rests',
    blurb: 'Gaps a sixteenth long. Keep counting “1 e and a” through the silence.',
    meters: ['4/4'],
    bpm: 76,
    bars: 12,
    cells: [
      ['sr s s s', 3],
      ['s sr s s', 2],
      ['s s sr s', 2],
      ['s s s sr', 1],
      ['sr s sr s', 2.5],
      ['sr s e', 2],
      ['e sr s', 2.5],
      ['s s s s', 1.5],
      ['q', 0.8],
    ],
  },
  {
    id: 'compound',
    name: 'Six-eight',
    blurb: 'Two beats per bar, each split into three eighths. The click marks the dotted quarter.',
    meters: ['6/8'],
    bpm: 58,
    bars: 12,
    cells: [
      ['e e e', 5],
      ['q e', 4],
      ['e q', 1.5],
      ['q.', 2.5],
      ['er e e', 1.5],
      ['s s e e', 2],
      ['e s s e', 1.5],
      ['e e s s', 1.5],
      ['e. s e', 2],
      ['q.r', 0.5],
      ['h.', 0.7],
    ],
  },
  {
    id: 'quintuplets',
    name: 'Fives and sixes',
    blurb: 'Five or six even notes in one beat. Too fast to count, so feel where the group starts and ends.',
    meters: ['4/4'],
    bpm: 66,
    bars: 12,
    cells: [
      ['[5 s s s s s]', 4],
      ['[6 s s s s s s]', 3],
      ['s s s s', 3],
      ['[3 e e e]', 2],
      ['e e', 1.5],
      ['q', 1],
    ],
  },
  {
    id: 'virtuoso',
    name: 'Everything',
    blurb: 'All of it, mixed: fives, dotted sixteenths, rests inside groups, thirty-second notes.',
    meters: ['4/4'],
    bpm: 66,
    bars: 16,
    cells: [
      ['[5 s s s s s]', 3],
      ['[6 s s s s s s]', 2],
      ['s s s s', 2],
      ['e. s', 2],
      ['s e.', 1.5],
      ['sr s sr s', 1.5],
      ['s sr s s', 1],
      ['[3 e e e]', 1.5],
      ['[5 s sr s s s]', 1],
      ['[5 sr s s sr s]', 0.8],
      ['t t s e', 1],
      ['e t t s', 0.8],
      ['er [3 s s s]', 1],
      ['[3 s s s] e', 1],
      ['s. t e', 0.8],
      ['qr', 0.4],
      ['sr sr e', 0.8],
    ],
  },
];

CHAPTERS.forEach((c, i) => {
  c.index = i;
  c.num = i + 1;
});

export function vocabFor(chapter, meterKey) {
  return makeVocab(chapter.cells, METERS[meterKey]);
}

export function tempoName(bpm) {
  if (bpm < 56) return 'Largo';
  if (bpm < 66) return 'Larghetto';
  if (bpm < 76) return 'Adagio';
  if (bpm < 92) return 'Andante';
  if (bpm < 112) return 'Moderato';
  if (bpm < 140) return 'Allegro';
  if (bpm < 168) return 'Vivace';
  return 'Presto';
}
