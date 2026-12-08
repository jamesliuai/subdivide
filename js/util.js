// Small math + animation helpers shared across the game.

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : (v - a) / (b - a));
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export const ease = {
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  outQuart: (t) => 1 - Math.pow(1 - t, 4),
  outQuint: (t) => 1 - Math.pow(1 - t, 5),
  outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  outBack: (t, s = 1.70158) => 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2),
};

/**
 * Analytic under-damped spring step response: 0 -> 1 with a natural overshoot.
 * `freq` is in Hz, `zeta` is the damping ratio (0..1). Stateless, so it can be
 * evaluated from "seconds since event" every frame without accumulating error.
 */
export function springTo(t, freq = 3.2, zeta = 0.55) {
  if (t <= 0) return 0;
  const w = 2 * Math.PI * freq;
  if (zeta >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
  const wd = w * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t));
}

/** Damped impulse: starts at 0, kicks to ~1 quickly, rings out. Good for "pops". */
export function springKick(t, freq = 4, zeta = 0.38) {
  if (t <= 0) return 0;
  const w = 2 * Math.PI * freq;
  const wd = w * Math.sqrt(1 - zeta * zeta);
  // normalised so the first peak is ~1
  const peakT = Math.atan(wd / (zeta * w)) / wd;
  const norm = Math.exp(-zeta * w * peakT) * Math.sin(wd * peakT);
  return (Math.exp(-zeta * w * t) * Math.sin(wd * t)) / norm;
}

/** Critically-damped spring integrator for values that chase a moving target. */
export class Spring {
  constructor(value = 0, halfLife = 0.08) {
    this.value = value;
    this.target = value;
    this.vel = 0;
    this.halfLife = halfLife;
  }
  step(dt) {
    // exact critically damped solution (see "Spring-It-On", D. Holden)
    const y = (4 * 0.69314718056) / (this.halfLife + 1e-5) / 2;
    const j0 = this.value - this.target;
    const j1 = this.vel + j0 * y;
    const eydt = Math.exp(-y * dt);
    this.value = eydt * (j0 + j1 * dt) + this.target;
    this.vel = eydt * (this.vel - j1 * y * dt);
    return this.value;
  }
  snap(v) {
    this.value = this.target = v;
    this.vel = 0;
  }
}

// Deterministic PRNG so a seed reproduces a chart exactly.
export class RNG {
  constructor(seed = (Math.random() * 2 ** 32) >>> 0) {
    this.seed = seed >>> 0;
    this.s = this.seed || 1;
  }
  next() {
    let t = (this.s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a, b) {
    return a + (b - a) * this.next();
  }
  int(a, b) {
    return Math.floor(this.range(a, b + 1));
  }
  chance(p) {
    return this.next() < p;
  }
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }
  weighted(arr, weightOf) {
    let total = 0;
    for (const x of arr) total += Math.max(0, weightOf(x));
    if (total <= 0) return arr[0];
    let r = this.next() * total;
    for (const x of arr) {
      r -= Math.max(0, weightOf(x));
      if (r <= 0) return x;
    }
    return arr[arr.length - 1];
  }
}

// ---- colour helpers -------------------------------------------------------
export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function mixRgb(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}
export function rgba(c, a = 1) {
  return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
}

export const prefersReducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
