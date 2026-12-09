// Screens, menus, input routing, settings, calibration and results.

import { audio } from './audio.js';
import { Game } from './game.js';
import {
  CHAPTERS,
  PRESETS,
  ENDLESS,
  LEVEL_BOUNDS,
  D_MAX,
  vocabFor,
  poolVocab,
  playTempo,
  endlessTempo,
  pickMeter,
  adapt,
  levelOf,
  tempoName,
} from './levels.js';
import { METERS, buildChart, Chart } from './rhythm.js';
import { store } from './storage.js';
import { drawTranscript, drawHistogram } from './sheets.js';
import { clamp, RNG, ease } from './util.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const S = store.settings;
const PLAY_ITEMS = [...PRESETS, ENDLESS];
const ENDLESS_I = PRESETS.length;
const ROUND_BARS = 8;
const DEMO_ALPHA = 0.5;
const rand = () => (Math.random() * 2 ** 31) | 0;

const ui = {
  screen: 'menu',
  modal: null,
  tab: store.data.tab,
  sel: {
    play: clamp(store.data.preset | 0, 0, ENDLESS_I),
    learn: clamp(store.data.lastChapter | 0, 0, CHAPTERS.length - 1),
  },
  run: null, // the Play run in progress: { d, round, nextD }
  last: null, // how to replay the last chart
  result: null,
  hintTimer: 0,
  setRow: -1, // the setting chosen with ↑ ↓, or -1 when Settings is used by pointer or Tab
};
const cur = () => ui.sel[ui.tab];

const game = new Game($('#stage'), { settings: S, onEnd: onGameEnd });

// ---------------------------------------------------------------------------
// theme + audio

const mq = matchMedia('(prefers-color-scheme: dark)');
const root = document.documentElement;
// A host page may set data-theme on the root; with theme "auto" we follow it.
let hostTheme = root.getAttribute('data-theme');
let wroteTheme = null;
const resolvedTheme = () => (S.theme !== 'auto' ? S.theme : hostTheme || (mq.matches ? 'dark' : 'light'));
new MutationObserver(() => {
  const v = root.getAttribute('data-theme');
  if (v !== wroteTheme) {
    hostTheme = v === 'light' || v === 'dark' ? v : null;
    applyTheme();
  }
}).observe(root, { attributes: true, attributeFilter: ['data-theme'] });

function applyTheme() {
  const t = resolvedTheme();
  wroteTheme = t;
  root.dataset.theme = t;
  $('meta[name="theme-color"]').content = t === 'dark' ? '#121212' : '#f4f4f1';
  game.setTheme(t);
  if (ui.screen === 'results' && ui.result) drawResultCanvases(ui.result);
  if (game.state !== 'playing') game.render();
}
mq.addEventListener?.('change', applyTheme);

let unlocked = false;
function unlock() {
  if (unlocked) return;
  unlocked = true;
  audio.init();
  audio.resume();
  applyVolumes();
  if (S.tapSound === 'melody') audio.ensureReverb();
  audio.takes(S.tapSound); // made ahead of time by audio.prepare, so this is quick
}

function applyVolumes() {
  audio.vol.metronome = S.metronomeVol;
  audio.vol.taps = S.tapVol;
  audio.applyVolumes();
}

/** What a tap sounds like with the current settings. */
function previewTap() {
  if (!audio.ready) return;
  if (S.tapSound === 'melody') audio.pluck(72, 0, 0.7, 0.4);
  else audio.tap(S.tapSound);
}

// ---------------------------------------------------------------------------
// screens

function setScreen(name) {
  ui.screen = name;
  document.body.dataset.screen = name;
  for (const id of ['menu', 'pause', 'results']) $('#' + id).classList.toggle('on', id === name);
  if (name !== 'results') $('#pb-burst').replaceChildren(); // no noteheads raining on the next round
  if (name === 'pause' || name === 'results') pick(0, { sound: false });
  else if (name === 'menu') $('#menu').focus({ preventScroll: true }); // so Tab starts from the top of the menu
  else document.activeElement?.blur?.(); // nothing left focused behind the score
}

function openModal(name) {
  ui.modal = name;
  $('#settings').classList.toggle('on', name === 'settings');
  $('#calib').classList.toggle('on', name === 'calib');
  // Settings starts with no control focused, so the first ↓ goes to its first
  // row and Enter presses Done; closing it hands Tab back to the menu
  if (name === 'settings') $('#settings').focus({ preventScroll: true });
  else if (!name && ui.screen === 'menu') $('#menu').focus({ preventScroll: true });
  else if (!name) document.activeElement?.blur?.();
  if (name) pick(0, { sound: false, focus: name === 'calib' });
}

// ---------------------------------------------------------------------------
// action rows: the filled button is the one Enter presses; ← → move the fill

/** The action row showing now: pause, results, settings or calibration. */
function actionRow() {
  const host = ui.modal ? $('#' + ui.modal) : ui.screen === 'pause' || ui.screen === 'results' ? $('#' + ui.screen) : null;
  return host && $('.actions', host);
}

const rowButtons = () => {
  const row = actionRow();
  return row ? [...row.querySelectorAll('button')].filter((b) => !b.hidden) : [];
};
const pickedIndex = () => rowButtons().findIndex((b) => b.classList.contains('sel'));

/** Fill button i of the action row (and give it focus, for screen readers). */
function pick(i, { sound = true, focus = true } = {}) {
  const row = actionRow();
  const bs = rowButtons();
  if (!bs.length) return;
  i = clamp(i, 0, bs.length - 1);
  const was = pickedIndex();
  for (const b of row.querySelectorAll('button')) b.classList.toggle('sel', b === bs[i]);
  if (focus) bs[i].focus({ preventScroll: true });
  if (sound && was >= 0 && i !== was) audio.blip(i * 2, 0.6);
}

/** Press the filled button. False if there isn't one. */
function pressPicked() {
  const b = rowButtons()[pickedIndex()];
  if (!b) return false;
  b.click();
  return true;
}

// Tab moves the fill along with the focus
document.addEventListener('focusin', (e) => {
  const b = e.target;
  if (b.tagName !== 'BUTTON' || b.classList.contains('sel') || !b.parentElement?.classList.contains('actions')) return;
  const i = rowButtons().indexOf(b);
  if (i >= 0) pick(i, { sound: false, focus: false });
});

function goMenu() {
  setScreen('menu');
  openModal(null);
  renderMenu(false);
  audio.blip(0, 0.6);
}

// ---------------------------------------------------------------------------
// menu

const HELP = {
  play: '↑ ↓ to choose, Enter to start, → for Learn. While playing, press any key on each note.',
  learn: '↑ ↓ to choose, − + to change the tempo, Enter to start, ← for Play. While playing, press any key on each note.',
};

function renderMenu(animate) {
  $('#menu').dataset.tab = ui.tab;
  $$('.tab').forEach((b) => {
    const on = b.dataset.tab === ui.tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on);
  });
  $('#help').textContent = HELP[ui.tab];
  buildList();
  renderDetail(animate);
  placeMarker(false);
  layoutDemo();
}

function buildList() {
  const ol = $('#list');
  ol.innerHTML = '';
  const learn = ui.tab === 'learn';
  (learn ? CHAPTERS : PLAY_ITEMS).forEach((it, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'item';
    b.dataset.i = i;
    b.setAttribute('role', 'option');
    if (learn) {
      const best = store.data.best[it.id];
      const sc = best ? `<span class="sc">${Math.floor(best.acc * 100)}%</span>` : '';
      b.innerHTML = `<span class="n">${it.num}</span><span class="nm">${it.name}</span>${sc}`;
    } else b.innerHTML = `<span class="nm">${it.name}</span>`;
    b.addEventListener('click', () => {
      unlock();
      if (cur() === i) begin();
      else select(i);
    });
    li.append(b);
    ol.append(li);
  });
  const mk = document.createElement('li');
  mk.className = 'marker';
  mk.setAttribute('aria-hidden', 'true');
  ol.append(mk);
  markSelected();
}

function markSelected() {
  $$('#list .item').forEach((b) => {
    const on = +b.dataset.i === cur();
    b.classList.toggle('sel', on);
    b.setAttribute('aria-selected', on);
  });
}

/** The notehead beside the selected item: hops there, squashes on landing. */
function placeMarker(animate) {
  const mk = $('#list .marker');
  const nm = $(`#list .item[data-i="${cur()}"] .nm`);
  if (!mk || !nm || !nm.offsetHeight) return;
  const y = nm.offsetTop + nm.offsetHeight * 0.6;
  if (!animate) {
    mk.style.transition = 'none';
    mk.style.setProperty('--y', `${y}px`);
    void mk.offsetWidth;
    mk.style.transition = '';
    return;
  }
  mk.style.setProperty('--y', `${y}px`);
  mk.classList.remove('land');
  void mk.offsetWidth;
  mk.classList.add('land');
}

function select(i) {
  const n = ui.tab === 'learn' ? CHAPTERS.length : PLAY_ITEMS.length;
  i = clamp(i, 0, n - 1);
  if (i === cur()) return;
  ui.sel[ui.tab] = i;
  if (ui.tab === 'learn') store.data.lastChapter = i;
  else store.data.preset = i;
  store.save();
  markSelected();
  placeMarker(true);
  renderDetail(true);
  audio.blip(ui.tab === 'learn' ? (i % 5) * 2 : i * 2, 0.8);
}

function setTab(tab) {
  if (tab === ui.tab) return;
  ui.tab = tab;
  store.data.tab = tab;
  store.save();
  renderMenu(true);
  audio.blip(tab === 'learn' ? 4 : 0, 0.7);
}

const chapterTempo = (ch) => store.data.tempo[ch.id] ?? ch.bpm;

function renderDetail(animate) {
  const i = cur();
  let kicker;
  let name = '';
  let blurb;
  let note = '';
  let bpm;
  let tName;
  let compound = false;
  let best;
  if (ui.tab === 'learn') {
    const ch = CHAPTERS[i];
    const b = store.data.best[ch.id];
    kicker = `Chapter ${ch.num} · ${ch.meters.join(' or ')}`;
    name = ch.name;
    blurb = ch.blurb;
    bpm = chapterTempo(ch);
    tName = tempoName(bpm);
    compound = METERS[ch.meters[0]].compound;
    best = b ? `Best <b>${(b.acc * 100).toFixed(1)}%</b>` : 'Not played yet';
  } else if (i === ENDLESS_I) {
    const f = store.data.flowBest;
    kicker = 'Until you run out of lives';
    blurb = ENDLESS.blurb;
    bpm = endlessTempo(ENDLESS.d);
    tName = 'and rising';
    best = f ? `Best <b>${f.bars} bars</b>` : 'Not played yet';
  } else {
    const p = PRESETS[i];
    const b = store.data.playBest[p.id];
    kicker = 'Eight bars, written fresh every round';
    blurb = p.blurb;
    note = 'Play well and the next round gets harder. Struggle and it gets easier.';
    bpm = playTempo(p.d);
    tName = tempoName(bpm);
    best = b ? `Best round <b>${(b.acc * 100).toFixed(1)}%</b>` : 'Not played yet';
  }
  $('#d-kicker').textContent = kicker;
  $('#d-name').textContent = name;
  $('#d-blurb').textContent = blurb;
  $('#d-note').textContent = note;
  $('#t-val').textContent = `${compound ? '♩.' : '♩'} = ${bpm}`;
  $('#t-name').textContent = tName;
  $('#d-best').innerHTML = best;
  if (animate) {
    const det = $('#detail');
    det.classList.remove('swap');
    void det.offsetWidth;
    det.classList.add('swap');
  }
  previewSelection();
}

function nudgeTempo(dir, fine) {
  if (ui.tab !== 'learn') return;
  const ch = CHAPTERS[cur()];
  store.data.tempo[ch.id] = clamp(Math.round(chapterTempo(ch) + dir * (fine ? 1 : 4)), 40, 208);
  store.save();
  renderDetail(false);
  const el = $('#t-val');
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
  audio.blip(dir > 0 ? 5 : 0, 0.6);
}

// The self-playing staff under the menu previews whatever is selected.
function demoConfig() {
  if (ui.tab === 'learn') {
    const ch = CHAPTERS[cur()];
    const mk = ch.meters[0];
    const bpm = chapterTempo(ch);
    return { key: `learn:${ch.id}:${bpm}`, meter: METERS[mk], bpm, vocab: vocabFor(ch, mk) };
  }
  const i = cur();
  const d = i === ENDLESS_I ? 4.5 : PRESETS[i].d;
  const bpm = i === ENDLESS_I ? endlessTempo(d) : playTempo(d);
  return { key: `play:${i}`, meter: METERS['4/4'], bpm, vocab: poolVocab(d, '4/4') };
}

function previewSelection() {
  if (ui.screen === 'menu') game.setDemo(demoConfig());
}

/** Put the preview staff under the menu, or hide it when there's no room. */
function layoutDemo(snap = false) {
  if (ui.screen !== 'menu') return;
  const H = innerHeight;
  const sp = game.sp;
  const menu = $('#menu');
  const bottom = Math.max($('#list').getBoundingClientRect().bottom, $('#detail').getBoundingClientRect().bottom);
  let foot = 0;
  for (const el of [$('#help'), $('.rotate-hint')]) if (el.offsetParent) foot = Math.max(foot, el.offsetHeight);
  const y = Math.max(bottom + 10 * sp, H * 0.6);
  const fits = menu.scrollHeight <= menu.clientHeight + 1 && y + 5.2 * sp <= H - foot;
  game.setStaffY(fits ? y / H : 0.53, snap);
  game.demoAlpha = fits ? DEMO_ALPHA : 0;
}

// Was the focus moved with the keyboard (Tab), or by a click? A click focuses
// a button too, and once any key is pressed the browser styles it as if Tab
// had put it there, so this remembers which kind of input came last.
let lastInput = 'pointer';
let focusByKey = false;
window.addEventListener('keydown', () => (lastInput = 'key'), true);
window.addEventListener('pointerdown', () => (lastInput = 'pointer'), true);
document.addEventListener('focusin', () => (focusByKey = lastInput === 'key'), true);
const kbFocused = (el) => focusByKey && el === document.activeElement;

/** When Tab has put the focus in the list, it stays on the chosen item. */
function followFocus() {
  if (document.activeElement?.closest?.('#list')) $(`#list .item[data-i="${cur()}"]`)?.focus({ preventScroll: true });
}

function menuKey(e) {
  const k = e.key;
  if (k === 'ArrowDown') {
    e.preventDefault();
    select(cur() + 1);
    followFocus();
  } else if (k === 'ArrowUp') {
    e.preventDefault();
    select(cur() - 1);
    followFocus();
  } else if (k === 'ArrowRight' || k === 'ArrowLeft') {
    e.preventDefault();
    setTab(k === 'ArrowRight' ? 'learn' : 'play');
  } else if (k === '=' || k === '+') {
    nudgeTempo(1, k === '+');
  } else if (k === '-' || k === '_') {
    nudgeTempo(-1, k === '_');
  } else if (k === 'Enter' || k === ' ') {
    // a button reached with Tab (Settings, a tab, − or +) does what it says;
    // anywhere else, Enter starts what's chosen
    const b = e.target.closest?.('button');
    if (b && !b.classList.contains('item') && kbFocused(b)) return;
    e.preventDefault();
    begin();
  } else if (k.toLowerCase() === 's') {
    openSettings();
  } else if (k.toLowerCase() === 'p') {
    setTab('play');
  } else if (k.toLowerCase() === 'l') {
    setTab('learn');
  } else if (/^[1-9]$/.test(k)) {
    select(+k - 1);
    followFocus();
  } else if (k === '0') {
    select(9);
    followFocus();
  }
}

// Tab onto an item chooses it, so Enter starts the item that has the ring
$('#list').addEventListener('focusin', (e) => {
  const b = e.target.closest('.item');
  if (b && kbFocused(b)) select(+b.dataset.i);
});

// ---------------------------------------------------------------------------
// play

function begin() {
  if (ui.tab === 'learn') return startChapter(cur());
  if (cur() === ENDLESS_I) return startFlow();
  ui.run = { d: PRESETS[cur()].d, round: 1, nextD: null };
  startRound();
}

function startRound(seed = rand()) {
  const run = ui.run;
  const meterKey = pickMeter(run.d, new RNG(seed ^ 0x2545f491));
  const bpm = playTempo(run.d, meterKey);
  const chart = buildChart({ vocab: poolVocab(run.d, meterKey), meter: METERS[meterKey], bpm, bars: ROUND_BARS, seed });
  const level = levelOf(run.d);
  ui.last = { kind: 'round', seed };
  play({ chart, mode: 'play', play: { name: level.name, level, round: run.round, d: run.d } });
}

function startChapter(i, seed = rand()) {
  const ch = CHAPTERS[i];
  const rng = new RNG(seed);
  const meterKey = ch.meters[Math.floor(rng.next() * ch.meters.length)];
  const chart = buildChart({ vocab: vocabFor(ch, meterKey), meter: METERS[meterKey], bpm: chapterTempo(ch), bars: ch.bars, seed });
  ui.run = null;
  ui.last = { kind: 'chapter', i, seed };
  play({ chart, mode: 'chapter', chapter: ch });
}

function startFlow(seed = rand()) {
  const chart = new Chart({ meter: METERS['4/4'], bpm: endlessTempo(ENDLESS.d), seed });
  ui.run = null;
  ui.last = { kind: 'flow', seed };
  play({ chart, mode: 'flow' });
}

async function play(opts) {
  unlock();
  openModal(null);
  setScreen('play');
  await audio.resume();
  applyVolumes();
  if (S.tapSound === 'melody') audio.ensureReverb();
  game.demoAlpha = 1;
  game.setStaffY(0.53);
  game.start(opts);
  clearTimeout(ui.hintTimer);
  const hint = $('#hint');
  if (store.data.plays < 3) {
    hint.classList.add('on');
    ui.hintTimer = setTimeout(() => hint.classList.remove('on'), (game.countIn + 2.2) * 1000);
  } else hint.classList.remove('on');
}

function pauseGame() {
  if (game.pause()) {
    $('#hint').classList.remove('on');
    setScreen('pause');
  }
}

function resumeGame() {
  setScreen('play');
  game.resume();
}

function restart() {
  const l = ui.last;
  if (!l) return;
  if (l.kind === 'flow') startFlow(l.seed);
  else if (l.kind === 'round') startRound(l.seed);
  else startChapter(l.i, l.seed);
}

async function quitToMenu() {
  game.stop();
  clearTimeout(ui.hintTimer);
  $('#hint').classList.remove('on');
  if (ui.run) {
    // the menu follows wherever the run got to
    const idx = PRESETS.indexOf(levelOf(ui.run.nextD ?? ui.run.d));
    ui.sel.play = idx;
    store.data.preset = idx;
    store.save();
    ui.run = null;
  }
  await audio.resume();
  goMenu();
}

// ---------------------------------------------------------------------------
// results

const GRADES = [
  [0.98, 'S'],
  [0.93, 'A'],
  [0.85, 'B'],
  [0.75, 'C'],
  [0, 'D'],
];

function onGameEnd(result) {
  ui.result = result;
  let rec;
  if (result.mode === 'flow') rec = store.recordFlow(result.flow);
  else if (result.mode === 'play') {
    rec = store.recordRound(result.play.level.id, result);
    ui.run.nextD = adapt(ui.run.d, result.accuracy);
  } else rec = store.recordChapter(result.chapter.id, result);
  setScreen('results');
  renderResults(result, rec);
  // the closing arpeggio is music too, so it only plays with Melody on;
  // a new best gets the whole run of it
  const quality = rec.improved && rec.prev ? 1 : result.mode === 'flow' ? 0.8 : result.accuracy;
  if (S.tapSound === 'melody') audio.flourish(result.chart.harmony.key, quality);
}

/** What a new best beat, in the score's units, and how to say so; null when
 * it isn't one. A first play has nothing to beat, so it isn't. */
function newBest(r, rec) {
  const prev = rec.prev;
  if (!rec.improved || !prev) return null;
  if (r.mode === 'flow') {
    const by = r.flow.bars - prev.bars;
    return { from: prev.bars, text: `Beat ${prev.bars} bars by ${by}` };
  }
  const was = (prev.acc * 100).toFixed(1);
  const by = (r.accuracy - prev.acc) * 100;
  if (by >= 0.05) return { from: prev.acc * 100, text: `Beat ${was}% by ${by.toFixed(1)}` };
  // a chapter also counts the same accuracy at a faster tempo
  if (r.mode === 'chapter' && r.bpm > prev.bpm) {
    const beat = r.chart.meter.compound ? '♩.' : '♩';
    return { from: prev.acc * 100, text: `Matched ${was}%, now at ${beat} = ${r.bpm}` };
  }
  return { from: prev.acc * 100, text: `Beat ${was}% by a hair` };
}

// The moment the count-up passes your old best: the score turns green with a
// kick, noteheads spray out of it, a "New best" tag stamps down and the tap
// sound plays a little fill, timed so its accent lands on the kick.

function celebrate(pb) {
  const acc = $('#r-acc');
  const best = $('#r-best');
  acc.classList.add('pb');
  best.innerHTML = `<span class="pb-tag">New best</span><span class="pb-was">${pb.text}</span>`;
  best.classList.toggle('still', S.reducedMotion);
  if (S.reducedMotion) return;
  acc.classList.remove('pop');
  void acc.offsetWidth;
  acc.classList.add('pop');
  burst(acc.getBoundingClientRect());
}

const NOTE_SHAPES = [
  // a notehead, a quarter and an eighth, drawn like the meter's notehead
  ['0 0 20 16', '<ellipse cx="10" cy="8" rx="7.6" ry="5.4" transform="rotate(-22 10 8)"/>'],
  ['0 0 24 44', '<ellipse cx="9" cy="36" rx="7.6" ry="5.4" transform="rotate(-22 9 36)"/><rect x="14.5" y="4" width="2" height="31"/>'],
  [
    '0 0 24 44',
    '<ellipse cx="9" cy="36" rx="7.6" ry="5.4" transform="rotate(-22 9 36)"/><rect x="14.5" y="4" width="2" height="31"/><path d="M16.5 4c.6 6.2 7.6 8.4 5.4 18.4.1-5.6-2.6-8.6-5.4-9.6z"/>',
  ],
];
const NOTE_COLOURS = ['var(--green)', 'var(--green)', 'var(--great)', 'var(--ink)'];

/** Throw a handful of notes up out of `rect`, to fall away under gravity. */
function burst(rect) {
  const layer = $('#pb-burst');
  layer.replaceChildren();
  const k = clamp(rect.height / 150, 0.55, 1.2); // smaller score, smaller throw
  const g = 2600 * k;
  const STEPS = 16;
  for (let n = 0; n < 18; n++) {
    const [box, body] = NOTE_SHAPES[n % 3 === 0 ? 0 : n % 3 === 1 ? 1 : Math.random() < 0.5 ? 2 : 0];
    const [, , bw, bh] = box.split(' ').map(Number);
    const h = (bh === 16 ? 13 + Math.random() * 6 : 34 + Math.random() * 12) * k;
    const w = (h * bw) / bh;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', box);
    svg.setAttribute('width', w.toFixed(1));
    svg.setAttribute('height', h.toFixed(1));
    svg.style.color = NOTE_COLOURS[(Math.random() * NOTE_COLOURS.length) | 0];
    svg.innerHTML = body;
    layer.append(svg);

    const x0 = rect.left + rect.width * (0.1 + 0.75 * Math.random()) - w / 2;
    const y0 = rect.top + rect.height * 0.45 - h / 2;
    const a = ((-90 + (Math.random() - 0.5) * 120) * Math.PI) / 180;
    const v = (560 + Math.random() * 520) * k;
    const vx = Math.cos(a) * v;
    const vy = Math.sin(a) * v;
    const r0 = (Math.random() - 0.5) * 50;
    const spin = (Math.random() - 0.5) * 600;
    const dur = 0.95 + Math.random() * 0.5;
    const frames = [];
    for (let i = 0; i <= STEPS; i++) {
      const f = i / STEPS;
      const t = f * dur;
      const x = x0 + vx * t;
      const y = y0 + vy * t + 0.5 * g * t * t;
      const s = Math.min(1, 0.3 + 7 * t);
      frames.push({
        transform: `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(r0 + spin * t).toFixed(1)}deg) scale(${s.toFixed(3)})`,
        opacity: f < 0.55 ? 1 : 1 - (f - 0.55) / 0.45,
      });
    }
    const anim = svg.animate(frames, { duration: dur * 1000, delay: Math.random() * 50, fill: 'both' });
    anim.onfinish = () => svg.remove();
  }
}

function renderResults(r, rec) {
  const isFlow = r.mode === 'flow';
  const beat = r.chart.meter.compound ? '♩.' : '♩';
  if (r.mode === 'play') $('#r-head').textContent = `Round ${r.play.round} · ${r.play.name} · ${r.chart.meter.key} · ${beat} = ${r.bpm}`;
  else if (isFlow) $('#r-head').textContent = `Endless · got as far as ${r.flow.label} · ${beat} = ${r.flow.bpm}`;
  else $('#r-head').textContent = `Chapter ${r.chapter.num}, ${r.chapter.name} · ${r.chart.meter.key} · ${beat} = ${r.bpm}`;

  const accEl = $('#r-acc');
  const bestEl = $('#r-best');
  accEl.classList.remove('pb', 'pop');
  bestEl.replaceChildren();
  $('#pb-burst').replaceChildren();
  const pb = newBest(r, rec);
  const target = isFlow ? r.flow.bars : r.accuracy * 100;
  // a new best counts up a little slower, and celebrates as it passes the old
  // one (once the screen has faded in, if that's sooner)
  const dur = pb ? 1300 : 900;
  let at = Infinity;
  if (pb) {
    const pass = pb.from >= target ? 1 : 1 - Math.pow(1 - pb.from / target, 1 / 4); // inverse of outQuart
    at = Math.max(pass * dur, 380);
  }
  const t0 = performance.now();
  if (pb && S.tapSound !== 'melody') audio.fill(S.tapSound, audio.heardAt(t0 + at));
  const tick = (now) => {
    const p = clamp((now - t0) / dur, 0, 1);
    const v = target * ease.outQuart(p);
    accEl.innerHTML = isFlow ? `${Math.round(v)}<small> bars</small>` : `${v.toFixed(1)}<small>%</small>`;
    if (now - t0 >= at) {
      at = Infinity;
      celebrate(pb);
    }
    if ((p < 1 || at < Infinity) && ui.screen === 'results') requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  $('#r-grade').textContent = isFlow ? '' : GRADES.find(([min]) => r.accuracy >= min)[1];

  const c = r.counts;
  const th = game.theme;
  const stats = [
    ['Perfect', c.perfect, th.perfect],
    ['Great', c.great, th.great],
    ['Good', c.good, th.good],
    ['Missed', c.miss, th.miss],
    ['Extra taps', r.strays, th.miss],
    ['Longest run', r.maxCombo, null],
  ];
  if (isFlow) stats.unshift(['Accuracy', `${(r.accuracy * 100).toFixed(1)}%`, null]);
  $('#r-stats').innerHTML = stats
    .map(([k, v, col]) => `<div><dt>${col ? `<i style="background:${col}"></i>` : ''}${k}</dt><dd>${v}</dd></div>`)
    .join('');

  const hits = c.perfect + c.great + c.good;
  const ms = Math.round(r.mean * 1000);
  const sd = Math.round(r.sd * 1000);
  let note;
  if (hits < 4) note = 'Not enough notes to say much about your timing.';
  else if (Math.abs(ms) <= 8) note = `On average you were right on the beat. Your taps spread about ±${sd} ms.`;
  else note = `On average you were ${Math.abs(ms)} ms ${ms > 0 ? 'late' : 'early'}. Your taps spread about ±${sd} ms.`;
  if (hits >= 8 && Math.abs(ms) > 30) note += ' If that feels wrong, calibrate in Settings.';
  $('#r-note').textContent = note;

  $('#r-level').hidden = r.mode !== 'play';
  if (r.mode === 'play') renderLevel(ui.run.d, ui.run.nextD);

  let next;
  if (r.mode === 'play') next = 'Next round';
  else if (isFlow) next = 'Play again';
  else next = r.chapter.index < CHAPTERS.length - 1 ? 'Next chapter' : 'Back to Play';
  $('#r-next').textContent = next;
  $('#results').scrollTop = 0;
  drawResultCanvases(r);
}

/** Where on the level meter a difficulty value sits (segments have 5px gaps). */
function meterPos(d) {
  d = clamp(d, 0, D_MAX);
  let gaps = 0;
  for (let k = 1; k < LEVEL_BOUNDS.length - 1; k++) if (d >= LEVEL_BOUNDS[k]) gaps++;
  const frac = d / D_MAX;
  const n = LEVEL_BOUNDS.length - 2;
  return `calc(${frac.toFixed(4)} * (100% - ${n * 5}px) + ${gaps * 5}px)`;
}

function renderLevel(from, to) {
  const track = $('#m-track');
  if (!track.children.length) {
    PRESETS.forEach((p, i) => {
      const seg = document.createElement('div');
      seg.className = 'm-seg';
      seg.style.flex = `${LEVEL_BOUNDS[i + 1] - LEVEL_BOUNDS[i]} 1 0`;
      seg.innerHTML = `<span>${p.name}</span>`;
      track.append(seg);
    });
  }
  const segs = [...track.children];
  const light = (lv) => segs.forEach((s, i) => s.classList.toggle('on', PRESETS[i] === lv));
  const a = levelOf(from);
  const b = levelOf(to);
  const delta = Math.round((to - from) * 100) / 100;
  const word =
    delta >= 0.4 ? 'harder' : delta > 0 ? 'a little harder' : delta === 0 ? 'the same difficulty' : delta > -0.3 ? 'a little easier' : 'easier';
  $('#r-level-text').innerHTML = `Next round is ${word}${a !== b ? ` <span>· now ${b.name}</span>` : ''}`;

  const meter = $('#meter');
  meter.classList.remove('go');
  meter.style.setProperty('--w', meterPos(from));
  light(a);
  void meter.offsetWidth;
  clearTimeout(renderLevel.t);
  renderLevel.t = setTimeout(() => {
    meter.classList.add('go');
    meter.style.setProperty('--w', meterPos(to));
    light(b);
  }, 500);
}

function drawResultCanvases(r) {
  drawHistogram($('#r-hist'), r.chart.notes, game.rgb);
  drawTranscript($('#r-trans'), r.chart, game.rgb);
}

function nextFromResults() {
  const r = ui.result;
  if (!r) return;
  if (r.mode === 'flow') return startFlow();
  if (r.mode === 'play') {
    ui.run.d = ui.run.nextD ?? ui.run.d;
    ui.run.nextD = null;
    ui.run.round++;
    return startRound();
  }
  const ni = r.chapter.index + 1;
  if (ni < CHAPTERS.length) {
    ui.sel.learn = ni;
    store.data.lastChapter = ni;
    store.save();
    startChapter(ni);
  } else {
    ui.tab = 'play';
    store.data.tab = 'play';
    store.save();
    quitToMenu();
  }
}

// ---------------------------------------------------------------------------
// settings

function openSettings() {
  leaveSetKeys();
  syncSettingsUI();
  openModal('settings');
}

function closeSettings() {
  leaveSetKeys();
  openModal(null);
  if (ui.screen === 'menu') renderMenu(false);
}

// With the arrow keys, ↑ ↓ choose a setting (a notehead marks it, as in the
// menu) and ← → change it: a switch goes off and on, a slider steps, a choice
// moves along. Enter flips a switch or presses a button.

const setItems = () => [...$$('#settings .rows > .row'), $('#settings .actions')];

function setRow(i, animate) {
  const sheet = $('#settings');
  const row = setItems()[i];
  const was = ui.setRow;
  ui.setRow = i;
  const target = row.classList.contains('actions') ? rowButtons()[Math.max(0, pickedIndex())] : row.querySelector('input, .seg button.on, button');
  target?.focus({ preventScroll: true });
  // the ends scroll all the way, to show the title or the key help as well
  const last = setItems().length - 1;
  if (i === 0 || i === last) sheet.scrollTop = i ? sheet.scrollHeight : 0;
  else row.scrollIntoView({ block: 'nearest' });
  // level with the setting's name (its first line, when it has a note under it)
  const mk = $('.set-mk', sheet);
  const name = row.classList.contains('actions') ? null : row.firstElementChild;
  const y = name ? name.offsetTop + Math.min(name.offsetHeight, parseFloat(getComputedStyle(name).lineHeight) || 1e9) / 2 : row.offsetTop + row.offsetHeight / 2;
  mk.style.setProperty('--y', `${y}px`);
  if (!animate || !sheet.classList.contains('kb')) {
    // appear in place rather than sliding in from wherever it last was
    mk.style.transition = 'opacity 0.2s';
    void mk.offsetWidth;
    mk.style.transition = '';
  } else if (i !== was) {
    mk.classList.remove('land');
    void mk.offsetWidth;
    mk.classList.add('land');
  }
  sheet.classList.add('kb');
  if (animate && i !== was) audio.blip(i % 6, 0.5);
}

function leaveSetKeys() {
  ui.setRow = -1;
  $('#settings').classList.remove('kb');
}

function settingsKey(e) {
  const k = e.key;
  if (k === 'Tab') return leaveSetKeys(); // Tab moves focus the usual way, with its ring
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const items = setItems();
  if (k === 'ArrowDown' || k === 'ArrowUp') {
    e.preventDefault();
    unlock();
    const d = k === 'ArrowDown' ? 1 : -1;
    let to = ui.setRow + d;
    if (ui.setRow < 0) {
      // carry on from wherever Tab or a click left the focus
      const at = items.findIndex((row) => row.contains(document.activeElement));
      to = at >= 0 ? at + d : d > 0 ? 0 : items.length - 1;
    }
    setRow(clamp(to, 0, items.length - 1), true);
    return;
  }
  const dir = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : 0;
  if (ui.setRow < 0) {
    // nothing chosen with the arrows: keys work as they do on any page, and
    // with no control focused, Enter presses Done
    if ((k === 'Enter' || k === ' ') && !e.target.closest?.('button, input')) {
      e.preventDefault();
      if (!e.repeat) pressPicked();
    }
    return;
  }
  if (!dir && k !== 'Enter' && k !== ' ') return;
  e.preventDefault();
  if (e.repeat && !dir) return;
  unlock();
  const row = items[ui.setRow];
  if (row.classList.contains('actions')) {
    if (dir) pick(pickedIndex() + dir);
    else pressPicked();
    return;
  }
  const box = row.querySelector('input[type="checkbox"]');
  const range = row.querySelector('input[type="range"]');
  const seg = row.querySelector('[data-seg]');
  if (box) {
    const on = dir ? dir > 0 : !box.checked;
    if (box.checked !== on) {
      box.checked = on;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
  } else if (range) {
    if (!dir) return;
    const before = range.value;
    if (dir > 0) range.stepUp();
    else range.stepDown();
    if (range.value !== before) range.dispatchEvent(new Event('input', { bubbles: true }));
  } else if (seg) {
    if (!dir) return;
    const bs = [...seg.querySelectorAll('button')];
    const j = bs.findIndex((b) => b.classList.contains('on'));
    const next = bs[clamp(j + dir, 0, bs.length - 1)];
    if (next === bs[j]) return;
    next.click();
    next.focus({ preventScroll: true });
  } else if (!dir) row.querySelector('button')?.click(); // Calibrate
}

function syncSettingsUI() {
  $$('[data-set]').forEach((inp) => {
    const key = inp.dataset.set;
    if (inp.type === 'checkbox') inp.checked = !!S[key];
    else inp.value = S[key];
  });
  $$('[data-seg]').forEach((seg) => {
    for (const b of seg.querySelectorAll('button')) b.classList.toggle('on', b.dataset.val === S[seg.dataset.seg]);
  });
  const o = S.inputOffset | 0;
  $('#off-val').textContent = o === 0 ? 'None set' : `${o > 0 ? '+' : ''}${o} ms: you tend to tap ${o > 0 ? 'late' : 'early'}`;
}

function bindSettings() {
  $$('[data-set]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const key = inp.dataset.set;
      S[key] = inp.type === 'checkbox' ? inp.checked : +inp.value;
      store.save();
      unlock();
      if (key === 'metronomeVol' || key === 'metronome' || key === 'tapVol') {
        applyVolumes();
        if (key === 'metronomeVol' && audio.ctx) audio.click(audio.now + 0.01, 2, 1);
        if (key === 'tapVol') previewTap();
      }
      if (key === 'spacing') game.updateScale();
      if (key === 'reducedMotion') game.reduced = S.reducedMotion;
    });
  });
  $$('[data-seg] button').forEach((b) =>
    b.addEventListener('click', () => {
      const key = b.parentElement.dataset.seg;
      S[key] = b.dataset.val;
      store.save();
      syncSettingsUI();
      if (key === 'theme') applyTheme();
      if (key === 'tapSound') {
        unlock();
        previewTap();
      }
    }),
  );
}

let resetArmed = 0;
function resetProgress() {
  const el = $('[data-act="reset"]');
  if (performance.now() - resetArmed > 3000) {
    resetArmed = performance.now();
    el.textContent = 'Press again to erase all scores';
    setTimeout(() => {
      if (resetArmed && performance.now() - resetArmed >= 2900) el.textContent = 'Reset scores';
    }, 3000);
    return;
  }
  resetArmed = 0;
  store.data.best = {};
  store.data.playBest = {};
  store.data.flowBest = null;
  store.data.tempo = {};
  store.save();
  el.textContent = 'Scores erased';
  setTimeout(() => (el.textContent = 'Reset scores'), 1800);
}

// ---------------------------------------------------------------------------
// calibration: tap along to 20 clicks; median offset of taps after the 4th

const calib = { running: false, t0: 0, period: 0.6, count: 20, taps: [], raf: 0, result: 0 };

function openCalib() {
  openModal('calib');
  calib.running = false;
  calib.taps = [];
  $('#c-result').textContent = '';
  $('#c-msg').textContent = 'Tap any key along with the clicks. Listen rather than watch.';
  $('#c-start').hidden = false;
  $('#c-start').textContent = 'Start';
  $('#c-apply').hidden = true;
  pick(0, { sound: false }); // now that Start is back, if a run was cut short
  drawCalibScale();
}

async function calibStart() {
  unlock();
  await audio.resume();
  audio.sync();
  calib.period = 60 / 100;
  calib.t0 = audio.now + 0.8;
  calib.taps = [];
  calib.running = true;
  for (let i = 0; i < calib.count; i++) audio.click(calib.t0 + i * calib.period, i % 4 === 0 ? 2 : 1, 1);
  $('#c-start').hidden = true;
  $('#c-apply').hidden = true;
  $('#c-result').textContent = '';
  $('#c-msg').textContent = 'Join in when you feel the pulse.';
  const orb = $('#c-orb');
  const loop = () => {
    audio.sync();
    const t = audio.heardNow() - calib.t0;
    const ph = t / calib.period;
    const frac = ph - Math.floor(ph);
    orb.style.setProperty('--pulse', ph < 0 ? 0.6 : (0.6 + 0.4 * Math.exp(-frac * 7)).toFixed(3));
    if (t > calib.count * calib.period + 0.4) return calibFinish();
    calib.raf = requestAnimationFrame(loop);
  };
  cancelAnimationFrame(calib.raf);
  calib.raf = requestAnimationFrame(loop);
}

function calibTap(perfMs) {
  if (!calib.running) return;
  const t = audio.heardAt(perfMs);
  const rel = (t - calib.t0) / calib.period;
  const n = Math.round(rel);
  if (n < 3 || n >= calib.count) return;
  calib.taps.push((t - (calib.t0 + n * calib.period)) * 1000);
  drawCalibScale();
}

function calibFinish() {
  calib.running = false;
  $('#c-orb').style.setProperty('--pulse', 0.6);
  const taps = calib.taps.slice().sort((a, b) => a - b);
  $('#c-start').hidden = false;
  $('#c-start').textContent = 'Again';
  if (taps.length < 6) {
    $('#c-msg').textContent = 'Not enough taps to measure. Try again.';
    pick(0, { sound: false });
    return;
  }
  calib.result = Math.round(taps[taps.length >> 1]);
  const ms = calib.result;
  $('#c-msg').textContent = 'From your taps:';
  $('#c-result').textContent = Math.abs(ms) < 4 ? 'Right on time' : `${Math.abs(ms)} ms ${ms > 0 ? 'late' : 'early'}`;
  $('#c-apply').hidden = false;
  pick(0, { sound: false });
}

function drawCalibScale() {
  const cv = $('#c-scale');
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (!w) return;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ink = game.theme.ink;
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.25;
  ctx.fillRect(0, h / 2, w, 1);
  ctx.globalAlpha = 0.6;
  ctx.fillRect(w / 2 - 0.5, h / 2 - 12, 1, 24);
  const span = 150;
  calib.taps.forEach((ms, i) => {
    const x = w / 2 + clamp(ms / span, -1, 1) * (w / 2 - 6);
    ctx.globalAlpha = 0.3 + 0.7 * ((i + 1) / calib.taps.length);
    ctx.fillStyle = game.theme.perfect;
    ctx.fillRect(x - 1, h / 2 - 8, 2, 16);
  });
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = ink;
  ctx.font = '400 12px "Host Grotesk", system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('Early', 0, h - 4);
  ctx.textAlign = 'right';
  ctx.fillText('Late', w, h - 4);
}

function calibApply() {
  S.inputOffset = calib.result | 0;
  store.save();
  syncSettingsUI();
  backToSettings();
}

function calibClose() {
  cancelAnimationFrame(calib.raf);
  calib.running = false;
  backToSettings();
}

/** From calibration back to Settings, with the keyboard marker where it was. */
function backToSettings() {
  openModal('settings');
  if (ui.setRow >= 0) setRow(ui.setRow, false);
}

// ---------------------------------------------------------------------------
// input

const PASS_KEYS = new Set(['Tab', 'Shift', 'Meta', 'Control', 'Alt', 'CapsLock', 'ContextMenu', 'OS', 'Fn']);

function onKey(e) {
  const k = e.key;
  if (ui.screen === 'play' && !ui.modal) {
    if (k === 'Escape') {
      e.preventDefault();
      pauseGame();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || PASS_KEYS.has(k) || /^F\d+$/.test(k)) return;
    e.preventDefault();
    if (!e.repeat) game.press(e.timeStamp);
    return;
  }

  if (ui.modal === 'calib') {
    if (k === 'Escape') {
      e.preventDefault();
      calibClose();
    } else if (calib.running) {
      e.preventDefault();
      if (!e.repeat) calibTap(e.timeStamp);
    } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      e.preventDefault();
      pick(pickedIndex() + (k === 'ArrowRight' ? 1 : -1));
    } else if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      if (!e.repeat && !pressPicked()) calibStart();
    }
    return;
  }
  if (ui.modal === 'settings') {
    if (k === 'Escape' || (k.toLowerCase() === 's' && e.target.type !== 'text')) {
      e.preventDefault();
      closeSettings();
    } else settingsKey(e);
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const repeatable = k.startsWith('Arrow') || k === '=' || k === '+' || k === '-' || k === '_';
  if (e.repeat && !repeatable) return;
  unlock();

  switch (ui.screen) {
    case 'menu':
      menuKey(e);
      break;
    case 'pause':
      if (k === 'ArrowLeft' || k === 'ArrowRight') {
        e.preventDefault();
        pick(pickedIndex() + (k === 'ArrowRight' ? 1 : -1));
      } else if (k === ' ' || k === 'Enter') {
        e.preventDefault();
        if (!pressPicked()) resumeGame();
      } else if (k.toLowerCase() === 'r') restart();
      else if (k === 'Escape' || k.toLowerCase() === 'q') quitToMenu();
      break;
    case 'results':
      // ↑ ↓ are left alone: they scroll the results
      if (k === 'ArrowLeft' || k === 'ArrowRight') {
        e.preventDefault();
        pick(pickedIndex() + (k === 'ArrowRight' ? 1 : -1));
      } else if (k === 'Enter' || k === ' ') {
        e.preventDefault();
        if (!pressPicked()) nextFromResults();
      } else if (k.toLowerCase() === 'r') restart();
      else if (k === 'Escape') quitToMenu();
      break;
  }
}

// A Space press handled here mustn't also press the focused button when the
// key comes back up: Firefox clicks on keyup even if keydown was cancelled.
let spaceTaken = false;
window.addEventListener(
  'keydown',
  (e) => {
    onKey(e);
    if (e.key === ' ') spaceTaken = e.defaultPrevented;
  },
  true,
);
window.addEventListener(
  'keyup',
  (e) => {
    if (e.key !== ' ' || !spaceTaken) return;
    spaceTaken = false;
    e.preventDefault();
  },
  true,
);

$('#stage').addEventListener('pointerdown', (e) => {
  if (ui.screen === 'play' && !ui.modal) {
    e.preventDefault();
    game.press(e.timeStamp);
  }
});
$('#settings').addEventListener('pointerdown', leaveSetKeys);
$('#calib').addEventListener('pointerdown', (e) => {
  if (calib.running && !e.target.closest('button')) calibTap(e.timeStamp);
});

document.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab && tab.classList.contains('tab')) {
    unlock();
    setTab(tab.dataset.tab);
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  unlock();
  const fine = e.shiftKey;
  ({
    settings: openSettings,
    'close-settings': closeSettings,
    reset: resetProgress,
    calibrate: openCalib,
    'c-start': calibStart,
    'c-apply': calibApply,
    'c-close': calibClose,
    slower: () => nudgeTempo(-1, fine),
    faster: () => nudgeTempo(1, fine),
    play: begin,
    pause: pauseGame,
    resume: resumeGame,
    restart,
    retry: restart,
    next: nextFromResults,
    quit: quitToMenu,
  })[el.dataset.act]?.();
});

const pauseIfPlaying = () => {
  if (ui.screen === 'play' && !game.demo) pauseGame();
};
document.addEventListener('visibilitychange', () => document.hidden && pauseIfPlaying());
window.addEventListener('blur', pauseIfPlaying);

let resizeRaf = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    game.resize();
    if (ui.screen === 'menu') {
      placeMarker(false);
      layoutDemo(true);
    }
    if (ui.screen === 'results' && ui.result) drawResultCanvases(ui.result);
  });
});

// ---------------------------------------------------------------------------
// boot

bindSettings();
applyTheme();
setScreen('menu');
renderMenu(false);
layoutDemo(true);
// Melody's stray taps use the wood; nothing is made during a round
audio.prepare(S.tapSound === 'melody' ? 'wood' : S.tapSound, () => ui.screen !== 'play');
document.fonts?.ready.then(() => {
  if (ui.screen !== 'menu') return;
  placeMarker(false);
  layoutDemo(true);
});

// exposed for debugging in the console
window.__subdivide = { game, audio, store, ui };
