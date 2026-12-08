// Notation: layout (beams, beamlets, tuplets, ties) and glyph drawing for a
// single-line percussion staff. All vertical geometry is in staff spaces (sp);
// horizontal positions are time-proportional (ticks * pxPerTick) + sp offsets.

export const STEM = 3.5; // default stem length in sp
const STEM_W = 0.12;
const HEAD_RX = 0.6;
const HEAD_RY = 0.43;
const HEAD_ROT = -0.35;
const STEM_X = 0.583; // right edge of the stem, relative to the notehead centre
const BEAM_T = 0.5;
const BEAM_GAP = 0.75;

// ---------------------------------------------------------------------------
// Glyph construction helpers

/** Catmull–Rom through [x,y,w] control points -> dense [x,y,w] samples. */
function spline(ctrl, steps = 10) {
  const out = [];
  const P = (i) => ctrl[Math.max(0, Math.min(ctrl.length - 1, i))];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = P(i - 1);
    const p1 = P(i);
    const p2 = P(i + 1);
    const p3 = P(i + 2);
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (k) =>
        0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      out.push([f(0), f(1), f(2)]);
    }
  }
  out.push(ctrl[ctrl.length - 1]);
  return out;
}

/** Add a variable-width ribbon along dense samples to a Path2D (+ round caps). */
function ribbon(path, pts, caps = true) {
  const L = [];
  const R = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    let tx = b[0] - a[0];
    let ty = b[1] - a[1];
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    const hw = pts[i][2] / 2;
    L.push([pts[i][0] - ty * hw, pts[i][1] + tx * hw]);
    R.push([pts[i][0] + ty * hw, pts[i][1] - tx * hw]);
  }
  // One consistent (clockwise on screen) winding for every subpath, so
  // overlapping parts union under the nonzero rule instead of cancelling.
  const poly = L.concat(R.reverse());
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  if (area < 0) poly.reverse();
  path.moveTo(poly[0][0], poly[0][1]);
  for (let i = 1; i < poly.length; i++) path.lineTo(poly[i][0], poly[i][1]);
  path.closePath();
  if (caps) {
    for (const p of [pts[0], pts[pts.length - 1]]) {
      if (p[2] > 0.02) {
        path.moveTo(p[0] + p[2] / 2, p[1]);
        path.arc(p[0], p[1], p[2] / 2, 0, Math.PI * 2, false);
      }
    }
  }
}

function ellipsePath(path, cx, cy, rx, ry, rot, ccw = false) {
  path.moveTo(cx + Math.cos(rot) * rx, cy + Math.sin(rot) * rx);
  path.ellipse(cx, cy, rx, ry, rot, 0, Math.PI * 2, ccw);
}

function buildGlyphs() {
  const g = {};

  g.headBlack = new Path2D();
  ellipsePath(g.headBlack, 0, 0, HEAD_RX, HEAD_RY, HEAD_ROT);

  g.headHalf = new Path2D();
  ellipsePath(g.headHalf, 0, 0, HEAD_RX, HEAD_RY, HEAD_ROT);
  ellipsePath(g.headHalf, 0, 0, 0.47, 0.19, -0.62, true);

  g.headWhole = new Path2D();
  ellipsePath(g.headWhole, 0, 0, 0.8, 0.47, 0);
  ellipsePath(g.headWhole, 0, 0, 0.38, 0.27, 1.0, true);

  // Flag (stem-up) hanging from the stem top-left corner, origin (0,0).
  const flag = (len) => {
    const p = new Path2D();
    ribbon(
      p,
      spline(
        [
          [0.06, 0.0, 0.12],
          [0.32, 0.45 * len, 0.36],
          [0.78, 0.92 * len, 0.3],
          [0.98, 1.45 * len, 0.2],
          [0.86, 2.05 * len, 0.1],
          [0.7, 2.35 * len, 0.04],
        ],
        8,
      ),
      false,
    );
    return p;
  };
  g.flag = flag(1.25);
  g.flagShort = flag(0.92);

  // Quarter rest: three calligraphic strokes and a hook, unioned.
  g.restQuarter = new Path2D();
  ribbon(g.restQuarter, spline([[-0.24, -1.46, 0.07], [0.04, -1.1, 0.2], [0.3, -0.74, 0.28]], 6));
  ribbon(g.restQuarter, spline([[0.32, -0.72, 0.3], [0.06, -0.36, 0.44], [-0.2, 0.0, 0.3]], 6));
  ribbon(g.restQuarter, spline([[-0.2, 0.0, 0.2], [0.06, 0.32, 0.16], [0.3, 0.62, 0.11]], 6));
  ribbon(
    g.restQuarter,
    spline([[0.3, 0.62, 0.1], [-0.02, 0.56, 0.2], [-0.24, 0.8, 0.26], [-0.18, 1.12, 0.2], [0.1, 1.4, 0.05]], 8),
  );

  // Flagged rests (8th, 16th, 32nd): a slanted stem with n curled flags.
  const flaggedRest = (n) => {
    const p = new Path2D();
    const top = [0.5, -0.82 - (n - 1) * 0.5];
    const bottom = [-0.12 - (n - 1) * 0.16, 0.95 + (n - 1) * 0.42];
    ribbon(p, [[top[0], top[1], 0.13], [bottom[0], bottom[1], 0.11]], true);
    for (let k = 0; k < n; k++) {
      const t = (k * 0.95) / Math.max(1, n) / 1.15;
      const ax = top[0] + (bottom[0] - top[0]) * t;
      const ay = top[1] + (bottom[1] - top[1]) * t;
      const dx = ax - 0.78;
      const dy = ay + 0.12;
      ribbon(p, spline([[ax, ay, 0.1], [ax - 0.32, ay + 0.24, 0.12], [dx + 0.08, dy + 0.1, 0.12]], 6), false);
      p.moveTo(dx + 0.25, dy);
      p.arc(dx, dy, 0.25, 0, Math.PI * 2);
    }
    return p;
  };
  g.rest8 = flaggedRest(1);
  g.rest16 = flaggedRest(2);
  g.rest32 = flaggedRest(3);

  g.restHalf = new Path2D();
  g.restHalf.rect(-0.62, -0.52, 1.24, 0.52);
  g.restWhole = new Path2D();
  g.restWhole.rect(-0.62, 0, 1.24, 0.52);

  return g;
}

let GLYPHS = null;
export function glyphs() {
  if (!GLYPHS) GLYPHS = buildGlyphs();
  return GLYPHS;
}

// ---------------------------------------------------------------------------
// Layout (in ticks + sp). Computed once per bar; independent of zoom.

export function layoutBar(bar, meter) {
  const bt = meter.beatTicks;
  const notes = [];
  const rests = [];
  const beams = [];
  const beamlets = [];
  const ties = [];
  const tuplets = [];
  const nl = new Map();

  for (const it of bar.items) {
    if (it.rest) {
      rests.push({ it, kind: it.base, dots: it.dots });
    } else {
      const n = {
        it,
        head: it.base === 'w' ? 'whole' : it.base === 'h' ? 'half' : 'black',
        stem: it.base !== 'w',
        flags: it.flags,
        beamed: false,
        stemTop: it.flags >= 3 ? STEM + 0.5 : STEM,
        dots: it.dots,
      };
      notes.push(n);
      nl.set(it, n);
    }
  }

  // Beam groups: everything inside one beat; multi-beat tuplets as a unit.
  const groups = new Map();
  for (const it of bar.items) {
    const local = it.tick - bar.startTick;
    const b0 = Math.floor(local / bt);
    const b1 = Math.floor((local + it.dur - 1) / bt);
    let key = null;
    if (b0 === b1) key = 'b' + b0;
    else if (it.tuplet) key = it.tuplet;
    if (key === null) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }

  for (const items of groups.values()) {
    const beamable = items.filter((i) => !i.rest && i.flags >= 1);
    if (beamable.length < 2) continue;
    const top = Math.max(...beamable.map((i) => nl.get(i).stemTop));
    for (const i of beamable) {
      const n = nl.get(i);
      n.beamed = true;
      n.stemTop = top;
    }
    const first = beamable[0];
    const last = beamable[beamable.length - 1];
    beams.push({ a: first, b: last, level: 1, top, seg: beamable });
    const maxLevel = Math.max(...beamable.map((i) => i.flags));
    for (let k = 2; k <= maxLevel; k++) {
      let run = [];
      const flush = () => {
        if (run.length >= 2) beams.push({ a: run[0], b: run[run.length - 1], level: k, top, seg: run });
        else if (run.length === 1) {
          const it = run[0];
          const dir = it === first ? 1 : it === last ? -1 : -1;
          beamlets.push({ it, level: k, dir, top });
        }
        run = [];
      };
      for (const it of items) {
        if (!it.rest && it.flags >= k) run.push(it);
        else flush();
      }
      flush();
    }
  }

  // Ties
  for (const it of bar.items) if (it.tiedTo) ties.push({ a: it, b: it.tiedTo });

  // Tuplets
  const seen = new Set();
  for (const it of bar.items) {
    const t = it.tuplet;
    if (!t || seen.has(t)) continue;
    seen.add(t);
    const first = t.items[0];
    const last = t.items[t.items.length - 1];
    const allBeamed =
      !first.rest && !last.rest && t.items.every((i) => i.rest || (nl.get(i) && nl.get(i).beamed));
    const top = Math.max(...t.items.map((i) => (i.rest ? STEM : nl.get(i).stemTop)));
    tuplets.push({ t, first, last, n: t.n, bracket: !allBeamed, top });
  }

  bar.lay = { notes, rests, beams, beamlets, ties, tuplets, nl };
  return bar.lay;
}

// ---------------------------------------------------------------------------
// Drawing

export class Engraver {
  constructor() {
    this.g = glyphs();
    this.digitFont = '"Source Serif 4", Georgia, "Times New Roman", serif';
    this.setScale(12, 0.25); // px per sp, px per tick
  }

  setScale(sp, pxPerTick) {
    this.sp = sp;
    this.ppt = pxPerTick;
    // made here, not on every frame
    this.tupletFont = `italic 700 ${1.45 * sp}px ${this.digitFont}`;
    this.meterFont = `800 ${2.5 * sp}px ${this.digitFont}`;
  }

  x(tick, ox) {
    return ox + tick * this.ppt;
  }

  _glyph(ctx, path, x, y, scale = 1) {
    const s = this.sp * scale;
    ctx.setTransform(this._dpr * s, 0, 0, this._dpr * s, this._dpr * x, this._dpr * y);
    ctx.fill(path);
  }

  begin(ctx, dpr) {
    this._dpr = dpr;
    this._ctx = ctx;
  }

  end(ctx) {
    ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
  }

  /**
   * Draw one bar. `paint(item)` returns {c:'css colour', a:alpha, s:scale, dy:px}.
   * `seg(a,b)` returns a css colour for a beam segment between two notes.
   */
  drawBar(ctx, bar, ox, y0, paint, seg, opts = {}) {
    const sp = this.sp;
    const g = this.g;
    const lay = bar.lay;
    const X = (tick) => ox + tick * this.ppt;
    const dpr = this._dpr;
    const reset = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // bar line
    if (opts.barline !== false) {
      const bx = X(bar.startTick) - 1.25 * sp;
      const p = opts.barPaint || { c: opts.ink, a: 0.5 };
      ctx.globalAlpha = p.a;
      ctx.fillStyle = p.c;
      ctx.fillRect(bx - 0.06 * sp, y0 - 2 * sp, 0.12 * sp, 4 * sp);
    }
    if (bar.isFinal && opts.finalBar !== false) {
      const ex = X(bar.startTick + bar.ticks) - 1.25 * sp;
      const p = opts.barPaint || { c: opts.ink, a: 0.5 };
      ctx.globalAlpha = p.a;
      ctx.fillStyle = p.c;
      ctx.fillRect(ex - 0.9 * sp, y0 - 2 * sp, 0.12 * sp, 4 * sp);
      ctx.fillRect(ex - 0.5 * sp, y0 - 2 * sp, 0.5 * sp, 4 * sp);
    }

    // beat guides
    if (opts.guides) {
      const bt = opts.beatTicks;
      ctx.fillStyle = opts.ink;
      for (let t = 0; t < bar.ticks; t += bt) {
        const gx = X(bar.startTick + t);
        ctx.globalAlpha = (t === 0 ? 0.22 : 0.12) * (opts.guideAlpha ?? 1);
        ctx.fillRect(gx - 0.05 * sp, y0 + 2.35 * sp, 0.1 * sp, (t === 0 ? 0.75 : 0.5) * sp);
      }
    }

    // rests
    for (const r of lay.rests) {
      const p = paint(r.it);
      if (p.a <= 0.003) continue;
      const x = X(r.it.tick);
      ctx.globalAlpha = p.a;
      ctx.fillStyle = p.c;
      const path =
        r.kind === 'w' ? g.restWhole : r.kind === 'h' ? g.restHalf : r.kind === 'q' ? g.restQuarter : r.kind === 'e' ? g.rest8 : r.kind === 's' ? g.rest16 : g.rest32;
      this._glyph(ctx, path, x, y0 + (p.dy || 0), p.s || 1);
      if (r.dots) {
        reset();
        ctx.beginPath();
        ctx.arc(x + 1.0 * sp, y0 - 0.5 * sp, 0.2 * sp, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    reset();

    // beams
    for (const b of lay.beams) {
      const xa = X(b.a.tick) + (STEM_X - STEM_W) * sp;
      const xb = X(b.b.tick) + STEM_X * sp;
      const yt = y0 - b.top * sp + (b.level - 1) * BEAM_GAP * sp;
      // per-segment colour so the beam "fills" as notes are hit
      const s = b.seg;
      for (let i = 0; i < s.length - 1; i++) {
        const c = seg(s[i], s[i + 1]);
        ctx.globalAlpha = c.a;
        ctx.fillStyle = c.c;
        const x1 = i === 0 ? xa : X(s[i].tick) + (STEM_X - STEM_W) * sp;
        const x2 = i === s.length - 2 ? xb : X(s[i + 1].tick) + STEM_X * sp;
        // fill fraction (animated) from left
        const w = (x2 - x1) * (c.f ?? 1);
        ctx.fillRect(x1, yt, w, BEAM_T * sp);
        if (c.f !== undefined && c.f < 1 && c.under) {
          ctx.globalAlpha = c.under.a;
          ctx.fillStyle = c.under.c;
          ctx.fillRect(x1 + w, yt, x2 - x1 - w, BEAM_T * sp);
        }
      }
    }
    for (const b of lay.beamlets) {
      const p = paint(b.it);
      ctx.globalAlpha = p.a;
      ctx.fillStyle = p.c;
      const sx = X(b.it.tick) + (b.dir > 0 ? STEM_X - STEM_W : STEM_X) * sp;
      const yt = y0 - b.top * sp + (b.level - 1) * BEAM_GAP * sp;
      const len = 1.15 * sp;
      ctx.fillRect(b.dir > 0 ? sx : sx - len, yt, len, BEAM_T * sp);
    }

    // notes: stems, flags, heads, dots
    for (const n of lay.notes) {
      const it = n.it;
      const p = paint(it);
      if (p.a <= 0.003) continue;
      const x = X(it.tick);
      ctx.globalAlpha = p.a;
      ctx.fillStyle = p.c;
      if (n.stem) {
        const sx = x + (STEM_X - STEM_W) * sp;
        const top = y0 - n.stemTop * sp;
        ctx.fillRect(sx, top, STEM_W * sp, y0 - 0.1 * sp - top);
        if (!n.beamed && n.flags > 0) {
          for (let k = 0; k < n.flags; k++) {
            this._glyph(ctx, n.flags > 1 ? g.flagShort : g.flag, sx, top + k * 0.78 * sp);
          }
          reset();
        }
      }
      const head = n.head === 'whole' ? g.headWhole : n.head === 'half' ? g.headHalf : g.headBlack;
      this._glyph(ctx, head, x, y0 + (p.dy || 0), p.s || 1);
      reset();
      if (n.dots) {
        ctx.beginPath();
        ctx.arc(x + (n.head === 'whole' ? 1.25 : 1.05) * sp, y0 - 0.5 * sp, 0.2 * sp, 0, Math.PI * 2);
        if (n.dots > 1) ctx.arc(x + 1.65 * sp, y0 - 0.5 * sp, 0.2 * sp, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ties (under the noteheads, stems are up)
    for (const t of lay.ties) {
      const p = paint(t.a);
      ctx.globalAlpha = p.a;
      ctx.fillStyle = p.c;
      const x1 = X(t.a.tick) + 0.35 * sp;
      const x2 = X(t.b.tick) - 0.35 * sp;
      const y = y0 + 0.72 * sp;
      const sag = Math.min(1.1, 0.35 + (x2 - x1) / sp / 10) * sp;
      const mx = (x1 + x2) / 2;
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.quadraticCurveTo(mx, y + sag * 1.6, x2, y);
      ctx.quadraticCurveTo(mx, y + sag * 1.6 - 0.32 * sp, x1, y);
      ctx.fill();
    }

    // tuplet numbers / brackets
    if (lay.tuplets.length) {
      ctx.font = this.tupletFont;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const tp of lay.tuplets) {
        const p = paint(tp.first.rest ? tp.last : tp.first);
        ctx.globalAlpha = p.a * 0.9;
        ctx.fillStyle = p.c;
        const x1 = X(tp.first.tick) - 0.3 * sp;
        const x2 = X(tp.last.tick) + (STEM_X + 0.3) * sp;
        const yNum = y0 - (tp.top + 1.15) * sp;
        const mx = (x1 + x2) / 2;
        ctx.fillText(String(tp.n), mx, yNum);
        if (tp.bracket) {
          const gap = 0.85 * sp;
          const w = 0.09 * sp;
          ctx.fillRect(x1, yNum, mx - gap - x1, w);
          ctx.fillRect(mx + gap, yNum, x2 - mx - gap, w);
          ctx.fillRect(x1, yNum, w, 0.55 * sp);
          ctx.fillRect(x2 - w, yNum, w, 0.55 * sp);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Percussion clef + time signature just before tick `tick`. */
  drawHeader(ctx, meter, xStart, y0, color, alpha = 1) {
    const sp = this.sp;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    const cx = xStart - 7.2 * sp;
    ctx.fillRect(cx - 0.5 * sp, y0 - 1 * sp, 0.36 * sp, 2 * sp);
    ctx.fillRect(cx + 0.14 * sp, y0 - 1 * sp, 0.36 * sp, 2 * sp);
    const tx = xStart - 3.9 * sp;
    ctx.font = this.meterFont;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(meter.num), tx, y0 - 0.12 * sp);
    ctx.fillText(String(meter.den), tx, y0 + 1.82 * sp);
    ctx.globalAlpha = 1;
  }
}

/** Horizontal extent (in sp) a bar's glyphs may spill past its tick range. */
export const BAR_MARGIN_SP = 4;
