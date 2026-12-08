// Persistent settings + progress (localStorage, wrapped so it never throws).

const KEY = 'subdivide.v1';

export const DEFAULT_SETTINGS = {
  metronome: true,
  metronomeVol: 0.8,
  tapVol: 0.8,
  melody: false, // taps play the notes as a melody, with chords under them
  subdivide: false,
  guides: true,
  inputOffset: 0, // ms; positive = you tend to tap late
  spacing: 1,
  theme: 'auto',
  reducedMotion: false,
};

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

class Store {
  constructor() {
    const d = read() || {};
    this.data = {
      settings: { ...DEFAULT_SETTINGS, ...(d.settings || {}) },
      best: d.best || {}, // learn: chapter id -> { acc, bpm }
      playBest: d.playBest || {}, // play: level id -> { acc }
      tempo: d.tempo || {},
      flowBest: d.flowBest || null, // endless
      tab: d.tab === 'learn' ? 'learn' : 'play',
      preset: d.preset ?? 1,
      lastChapter: d.lastChapter ?? 0,
      plays: d.plays || 0,
    };
    // `music` was a volume for the melody, from before taps made their own
    // sound. Everyone starts on the snap; Melody is a setting now.
    delete this.data.settings.music;
    if (d.settings === undefined && typeof matchMedia !== 'undefined') {
      this.data.settings.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  }
  save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      /* private mode etc. – progress just won't persist */
    }
  }
  get settings() {
    return this.data.settings;
  }
  recordChapter(id, result) {
    const prev = this.data.best[id];
    let improved = false;
    if (!prev || result.accuracy > prev.acc + 1e-9 || (Math.abs(result.accuracy - prev.acc) < 1e-9 && result.bpm > prev.bpm)) {
      this.data.best[id] = { acc: result.accuracy, bpm: result.bpm, at: Date.now(), plays: (prev?.plays || 0) + 1 };
      improved = true;
    } else {
      prev.plays = (prev.plays || 0) + 1;
    }
    this.data.plays++;
    this.save();
    return { improved, prev };
  }
  recordRound(levelId, result) {
    const prev = this.data.playBest[levelId];
    let improved = false;
    if (!prev || result.accuracy > prev.acc + 1e-9) {
      this.data.playBest[levelId] = { acc: result.accuracy, at: Date.now() };
      improved = true;
    }
    this.data.plays++;
    this.save();
    return { improved, prev };
  }
  recordFlow(flow) {
    const prev = this.data.flowBest;
    let improved = false;
    if (!prev || flow.bars > prev.bars) {
      this.data.flowBest = { bars: flow.bars, peak: flow.peak, label: flow.label, at: Date.now() };
      improved = true;
    }
    this.data.plays++;
    this.save();
    return { improved, prev };
  }
}

export const store = new Store();
