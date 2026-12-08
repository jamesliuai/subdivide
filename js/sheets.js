// Static drawings for the results screen: the transcript (what you played,
// engraved and coloured) and the timing plot.

import { Engraver } from './notation.js';
import { TPQ } from './rhythm.js';
import { rgba, mixRgb, clamp } from './util.js';
import { WINDOWS, SANS } from './game.js';

function fit(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h, dpr };
}

// A long Endless run would need a transcript canvas taller than browsers
// allow, and more memory than a phone has. Past this height it shows the most
// recent bars, and past this many pixels it draws them a little less sharp.
const MAX_TRANSCRIPT_H = 12000; // CSS px
const MAX_TRANSCRIPT_PX = 8e6; // canvas pixels

/** Every bar you just played, wrapped into lines, coloured by how you played it. */
export function drawTranscript(canvas, chart, rgb) {
  const w = canvas.clientWidth;
  const sp = clamp(w / 120, 5.5, 8);
  const ink = rgba(rgb.ink);
  const meter = chart.meter;
  let bars = chart.bars.filter((b) => b.notes.length === 0 || b.notes.some((n) => n.state !== 0) || b.items.some((i) => i.state !== 0));
  if (!bars.length) {
    canvas.style.height = '0px';
    return;
  }
  const minGap = isFinite(chart.minGapTicks) ? chart.minGapTicks : TPQ / 4;
  const left = 8 * sp;
  const usable = w - left - 2 * sp;
  let ppt = Math.max((10 * sp) / TPQ, (2.3 * sp) / minGap);
  const perRow = Math.max(1, Math.floor(usable / (meter.barTicks * ppt)));
  ppt = usable / (perRow * meter.barTicks);
  const rowH = 10.5 * sp;
  const maxRows = Math.max(1, Math.floor((MAX_TRANSCRIPT_H - 2 * sp) / rowH));
  if (bars.length > maxRows * perRow) bars = bars.slice(bars.length - maxRows * perRow);
  const rows = Math.ceil(bars.length / perRow);
  const h = rows * rowH + 2 * sp;
  const dpr = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(MAX_TRANSCRIPT_PX / (w * h)));
  canvas.style.height = h + 'px';
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const eng = new Engraver();
  eng.setScale(sp, ppt);
  eng.begin(ctx, dpr);
  const p = { c: ink, a: 1, s: 1, dy: 0 };
  const paint = (it) => {
    const src = it.tiedFrom || it;
    p.a = 1;
    p.c = ink;
    if (!it.rest) {
      if (src.state === 1) p.c = rgba(rgb[src.judge]);
      else if (src.state === 2) p.c = rgba(rgb.miss);
      else p.a = 0.3;
    } else if (it.state === 2) p.c = rgba(rgb.miss);
    else p.a = it.state === 3 ? 0.6 : 0.3;
    return p;
  };
  const sg = { c: ink, a: 1 };
  const seg = (a, b) => {
    const sa = a.tiedFrom || a;
    const sb = b.tiedFrom || b;
    sg.a = 1;
    if (sa.state === 1 && sb.state === 1) sg.c = rgba(mixRgb(rgb[sa.judge], rgb[sb.judge], 0.5));
    else if (sa.state === 2 || sb.state === 2) sg.c = rgba(mixRgb(rgb.ink, rgb.miss, 0.6));
    else {
      sg.c = ink;
      sg.a = 0.3;
    }
    return sg;
  };
  const barPaint = { c: ink, a: 0.35 };
  bars.forEach((bar, i) => {
    const row = Math.floor(i / perRow);
    const col = i % perRow;
    const y0 = sp * 6.2 + row * rowH;
    const x0 = left + col * meter.barTicks * ppt;
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = ink;
    ctx.fillRect(col === 0 ? 2 * sp : x0 - 1.25 * sp, y0 - 0.05 * sp, meter.barTicks * ppt + (col === 0 ? x0 - 2 * sp : 0), Math.max(1, 0.1 * sp));
    ctx.globalAlpha = 1;
    if (col === 0) {
      ctx.globalAlpha = 0.35;
      ctx.font = `500 ${Math.round(sp * 1.4)}px ${SANS}`;
      ctx.textAlign = 'left';
      ctx.fillStyle = ink;
      ctx.fillText(String(bar.index + 1), 2 * sp, y0 - 3.2 * sp);
      ctx.globalAlpha = 1;
    }
    const ox = x0 - bar.startTick * ppt;
    eng.drawBar(ctx, bar, ox, y0, paint, seg, { ink, barPaint, barline: col !== 0, finalBar: true });
  });
  eng.end(ctx);
}

/** Where your taps landed relative to the beat: a dot plot, early to late. */
export function drawHistogram(canvas, notes, rgb) {
  const { ctx, w, h } = fit(canvas);
  const ink = rgba(rgb.ink);
  const W = WINDOWS.good;
  const pad = 10;
  const cx = w / 2;
  const span = (w - pad * 2) / 2;
  const base = h - 22;
  // window bands
  const band = (lim, a) => {
    ctx.globalAlpha = a;
    ctx.fillStyle = ink;
    ctx.fillRect(cx - (lim / W) * span, base + 3, ((2 * lim) / W) * span, 2);
  };
  band(W, 0.08);
  band(WINDOWS.great, 0.1);
  band(WINDOWS.perfect, 0.16);
  ctx.globalAlpha = 0.5;
  ctx.fillRect(cx - 0.5, 8, 1, base - 4);

  const r = Math.max(2.2, Math.min(3.5, w / 160));
  const bin = r * 2 + 1;
  const stacks = new Map();
  const hits = notes.filter((n) => n.state === 1);
  for (const n of hits) {
    const x = cx + clamp(n.offset / W, -1, 1) * span;
    const b = Math.round(x / bin);
    const k = stacks.get(b) || 0;
    stacks.set(b, k + 1);
    const y = base - r - k * (r * 2 + 1);
    if (y < r) continue;
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = rgba(rgb[n.judge]);
    ctx.beginPath();
    ctx.arc(b * bin, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = ink;
  ctx.font = `400 12px ${SANS}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillText('Early', pad, h - 4);
  ctx.textAlign = 'right';
  ctx.fillText('Late', w - pad, h - 4);
  ctx.textAlign = 'center';
  ctx.fillText('On the beat', cx, h - 4);
  ctx.globalAlpha = 1;
}
