/**
 * Sounds computed sample by sample into plain Float32Arrays: no files, no Web Audio, so they are
 * unit tested in Node. Three uses: the hall's reverb, the low thump that gives a hard hit its
 * weight, and stand-ins for the recordings of the court (`samples.ts`) while those are loading or
 * if they never arrive.
 *
 * Struck things (racket, turf, glass, mesh) are modal: a handful of decaying partials for the
 * body and shaped noise for the contact.
 */
import type { ShotKind, Timing } from "@padel/shared";

export type Rng = () => number;

/** Small seeded generator: a sound's variants are the same on every load. */
export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAU = Math.PI * 2;

/** One two-pole filter (RBJ cookbook), run a sample at a time. */
class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(
    private type: "low" | "high" | "band",
    freq: number,
    private q: number,
    private rate: number,
  ) {
    this.tune(freq);
  }

  tune(freq: number): void {
    const w = (TAU * Math.min(freq, this.rate * 0.45)) / this.rate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * this.q);
    const a0 = 1 + alpha;
    if (this.type === "band") {
      this.b0 = alpha / a0;
      this.b1 = 0;
      this.b2 = -alpha / a0;
    } else {
      const edge = this.type === "low" ? 1 - cos : 1 + cos;
      this.b0 = this.b2 = edge / 2 / a0;
      this.b1 = (this.type === "low" ? edge : -edge) / a0;
    }
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** A decaying partial: frequency (Hz), level, and the time (s) to fall to 1/e. */
type Mode = readonly [freq: number, level: number, decay: number];

/** Add struck partials at `at` seconds; the first `attack` seconds round the edge off. */
function addModes(out: Float32Array, rate: number, at: number, modes: readonly Mode[], gain: number, attack = 0.0006): void {
  const start = Math.floor(at * rate);
  for (const [freq, level, decay] of modes) {
    const w = (TAU * freq) / rate;
    const fall = Math.exp(-1 / (decay * rate));
    let env = level * gain;
    const n = Math.min(out.length - start, Math.ceil(decay * 8 * rate));
    for (let i = 0; i < n; i++) {
      const rise = Math.min(1, i / (attack * rate));
      // A struck body starts a shade sharp and settles: it reads as a hit, not a beep.
      const bend = 1 + 0.05 * Math.exp(-i / (0.006 * rate));
      out[start + i]! += Math.sin(w * i * bend) * env * rise;
      env *= fall;
    }
  }
}

interface NoiseHit {
  at?: number;
  /** Rise and fall (s) of the burst. */
  attack: number;
  decay: number;
  gain: number;
  low?: number;
  high?: number;
}

/** Add a burst of noise between `high` (its floor, Hz) and `low` (its ceiling, Hz). */
function addNoise(out: Float32Array, rate: number, rng: Rng, h: NoiseHit): void {
  const start = Math.floor((h.at ?? 0) * rate);
  const lp = h.low ? new Biquad("low", h.low, 0.7, rate) : null;
  const hp = h.high ? new Biquad("high", h.high, 0.7, rate) : null;
  const n = Math.min(out.length - start, Math.ceil((h.attack + h.decay * 7) * rate));
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = t < h.attack ? t / h.attack : Math.exp(-(t - h.attack) / h.decay);
    let v = rng() * 2 - 1;
    if (lp) v = lp.run(v);
    if (hp) v = hp.run(v);
    out[start + i]! += v * env * h.gain;
  }
}

/** Round the peaks over (warmth on a hard hit) and fade the last 5 ms, so no buffer ends in a click. */
function finish(out: Float32Array, rate: number, drive: number, peak: number): Float32Array {
  let max = 1e-9;
  for (let i = 0; i < out.length; i++) {
    const v = drive > 0 ? Math.tanh(out[i]! * drive) : out[i]!;
    out[i] = v;
    max = Math.max(max, Math.abs(v));
  }
  const fade = Math.min(out.length, Math.floor(0.005 * rate));
  for (let i = 0; i < out.length; i++) {
    out[i] = (out[i]! * peak * Math.min(1, (out.length - 1 - i) / fade)) / max;
  }
  return out;
}

const scaled = (modes: readonly Mode[], pitch: number, decay: number): Mode[] =>
  modes.map(([f, l, d]) => [f * pitch, l, d * decay] as const);

// ── Racket ───────────────────────────────────────────────────────────────────

/** The hollow "pock" of a foam core behind a carbon face: a low body, a strong knock, a short snap. */
const POCK: readonly Mode[] = [
  [205, 0.55, 0.022],
  [468, 1, 0.017],
  [742, 0.75, 0.013],
  [1190, 0.5, 0.009],
  [1930, 0.3, 0.006],
];
/** The sweet spot: the face rings clear for a moment, a sixth above the knock. */
const SWEET: readonly Mode[] = [
  [785, 0.26, 0.042],
  [1568, 0.15, 0.05],
  [2352, 0.08, 0.034],
];
/** Off the frame: thin, stiff and out of tune. */
const FRAME: readonly Mode[] = [
  [1320, 0.85, 0.013],
  [2710, 0.6, 0.009],
  [3890, 0.25, 0.006],
];

interface Strike {
  pitch: number;
  /** Rise of the contact (s): a cushioned Lob or Drop has no edge. */
  attack: number;
  decay: number;
  snap: number;
  thump: number;
  brush: number;
  drive: number;
}

const STRIKES: Record<ShotKind, Strike> = {
  drive: { pitch: 1, attack: 0.0006, decay: 1, snap: 0.5, thump: 0.25, brush: 0, drive: 1.1 },
  serve: { pitch: 1.05, attack: 0.0006, decay: 0.95, snap: 0.55, thump: 0.2, brush: 0, drive: 1.1 },
  // Lifted from below: rounder, a little lower, with a trace of felt on the face.
  lob: { pitch: 0.88, attack: 0.0022, decay: 1.25, snap: 0.14, thump: 0.18, brush: 0.12, drive: 0.8 },
  // Cut under the ball: mostly felt, hardly any knock.
  drop: { pitch: 1.14, attack: 0.003, decay: 0.7, snap: 0.05, thump: 0, brush: 0.5, drive: 0.6 },
  smash: { pitch: 0.8, attack: 0.0004, decay: 1.55, snap: 1, thump: 1, brush: 0, drive: 2 },
};

/** The racket on the ball. Peak level 1; loudness is the engine's business. */
export function strike(kind: ShotKind, timing: Timing, rate: number, rng: Rng): Float32Array {
  const s = STRIKES[kind];
  const out = new Float32Array(Math.ceil((kind === "smash" ? 0.55 : 0.4) * rate));
  const pitch = s.pitch * (0.98 + 0.04 * rng()) * (timing === "late" ? 0.9 : timing === "early" ? 1.08 : 1);
  const clean = timing === "perfect";
  addModes(out, rate, 0, scaled(POCK, pitch, s.decay * (clean ? 1 : 0.72)), clean ? 1 : timing === "early" ? 0.55 : 0.8, s.attack);
  if (clean) addModes(out, rate, 0, scaled(SWEET, pitch, s.decay), kind === "drop" ? 0.4 : 1, 0.002);
  // Early catches the frame, late smothers the ball.
  if (timing === "early") addModes(out, rate, 0, scaled(FRAME, 0.95 + 0.1 * rng(), 1), 1);
  if (timing === "late") addNoise(out, rate, rng, { attack: 0.002, decay: 0.018, gain: 1.1, low: 420 });
  if (s.snap > 0) addNoise(out, rate, rng, { attack: 0.0003, decay: 0.0022, gain: s.snap * (clean ? 1.3 : 0.7), low: 7000, high: 1500 });
  if (s.brush > 0) addNoise(out, rate, rng, { attack: 0.006, decay: 0.022, gain: s.brush, low: 3400, high: 700 });
  if (s.thump > 0) addModes(out, rate, 0, [[92 * s.pitch + 18, 0.9, 0.045]], s.thump, 0.0015);
  if (kind === "smash") addNoise(out, rate, rng, { attack: 0.0004, decay: 0.012, gain: 0.55, low: 5200, high: 900 });
  return finish(out, rate, s.drive, 1);
}

/** The weight behind a hard hit: felt more than heard, under the recorded one. */
export function thump(rate: number): Float32Array {
  const out = new Float32Array(Math.ceil(0.22 * rate));
  addModes(out, rate, 0, [[92, 0.8, 0.032], [168, 1, 0.022]], 1, 0.0015);
  return finish(out, rate, 0.8, 1);
}

/** A racket (or a dashing player) moving a lot of air: a filtered noise swell that peaks `at` of the way in. */
export function whoosh(durS: number, from: number, to: number, at: number, rate: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(durS * rate));
  const f = new Biquad("band", from, 1.1, rate);
  for (let i = 0; i < out.length; i++) {
    const u = i / out.length;
    const bell = u < at ? u / at : 1 - (u - at) / (1 - at);
    if (i % 32 === 0) f.tune(from + (to - from) * bell);
    out[i] = f.run(rng() * 2 - 1) * bell * bell;
  }
  return finish(out, rate, 0, 1);
}

// ── Surfaces ─────────────────────────────────────────────────────────────────

/** Ball on sanded turf: a dull rubber pat with a breath of sand. */
export function turfBounce(rate: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(0.22 * rate));
  const p = 0.95 + 0.1 * rng();
  addModes(out, rate, 0, [[128 * p, 0.6, 0.018], [262 * p, 0.7, 0.013], [455 * p, 0.6, 0.009], [760 * p, 0.25, 0.006]], 1, 0.0012);
  addNoise(out, rate, rng, { attack: 0.001, decay: 0.009, gain: 0.9, low: 1500 });
  addNoise(out, rate, rng, { at: 0.002, attack: 0.004, decay: 0.024, gain: 0.3, high: 3000, low: 8000 });
  return finish(out, rate, 0.9, 1);
}

/** Ball on a bolted 10 mm glass panel: a deep, short "donk", then the pane humming. */
export function glassHit(rate: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(0.9 * rate));
  const p = 0.96 + 0.08 * rng();
  const pane: Mode[] = [
    [98, 0.5, 0.06],
    [163, 0.65, 0.08],
    [247, 0.75, 0.09],
    [391, 0.7, 0.08],
    [618, 0.5, 0.075],
    [987, 0.32, 0.085],
    [1493, 0.18, 0.1],
    [2287, 0.1, 0.08],
    [3420, 0.05, 0.05],
  ];
  addModes(out, rate, 0, scaled(pane, p, 1), 1, 0.0008);
  addNoise(out, rate, rng, { attack: 0.0006, decay: 0.006, gain: 0.7, low: 2600 });
  return finish(out, rate, 0.9, 1);
}

/** Ball on welded mesh: a frame clunk, then wires chattering against each other as they settle. */
export function meshHit(rate: number, rng: Rng): Float32Array {
  const dur = 0.62;
  const out = new Float32Array(Math.ceil(dur * rate));
  addModes(out, rate, 0, [[142, 0.5, 0.03], [318, 0.45, 0.022]], 0.6, 0.001);
  let at = 0;
  let level = 1;
  while (at < dur - 0.08) {
    const wires: Mode[] = [];
    for (let k = 0; k < 4; k++) wires.push([1150 + 3900 * rng() ** 1.4, 0.18 + 0.16 * rng(), 0.012 + 0.03 * rng()]);
    addModes(out, rate, at, wires, level);
    addNoise(out, rate, rng, { at, attack: 0.0004, decay: 0.004, gain: 0.35 * level, high: 1800, low: 7500 });
    at += 0.017 + 0.026 * rng();
    level *= 0.82;
  }
  return finish(out, rate, 0.8, 1);
}

/** Ball into the net: a soft slap on the tape and the cords giving. */
export function netHit(rate: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(0.4 * rate));
  addModes(out, rate, 0, [[118, 0.5, 0.028], [231, 0.5, 0.018], [390, 0.25, 0.012]], 1, 0.004);
  addNoise(out, rate, rng, { attack: 0.004, decay: 0.035, gain: 1.4, low: 1700 });
  addNoise(out, rate, rng, { at: 0.03, attack: 0.03, decay: 0.05, gain: 0.25, low: 2600, high: 500 });
  return finish(out, rate, 0.8, 1);
}

/** One footfall on sanded turf: heel, then the sole dragging a little sand. */
export function footstep(rate: number, rng: Rng): Float32Array {
  const out = new Float32Array(Math.ceil(0.16 * rate));
  const p = 0.85 + 0.3 * rng();
  addModes(out, rate, 0, [[96 * p, 0.45, 0.014]], 1, 0.003);
  addNoise(out, rate, rng, { attack: 0.002, decay: 0.01, gain: 0.9, low: 1200 });
  addNoise(out, rate, rng, { at: 0.018 + 0.014 * rng(), attack: 0.008, decay: 0.02, gain: 0.55, low: 4600, high: 1300 });
  return finish(out, rate, 0, 1);
}

/** A sole braking hard: sand torn sideways, with a short rubber chirp inside it. */
export function skid(rate: number, rng: Rng): Float32Array {
  const dur = 0.2 + 0.06 * rng();
  const out = new Float32Array(Math.ceil(dur * rate));
  const f0 = 900 + 350 * rng();
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const u = i / out.length;
    // Stick-slip: the pitch climbs and shivers as the shoe bites.
    phase += (TAU * f0 * (1 + 0.28 * u + 0.012 * Math.sin(TAU * 38 * (i / rate)))) / rate;
    const chirp = Math.sin(phase) + 0.4 * Math.sin(2 * phase);
    out[i] = chirp * 0.16 * Math.sin(Math.PI * Math.min(1, u * 1.6)) ** 2;
  }
  addNoise(out, rate, rng, { attack: 0.03, decay: 0.045, gain: 0.75, low: 3600, high: 800 });
  return finish(out, rate, 0, 1);
}

// ── The hall ─────────────────────────────────────────────────────────────────

/**
 * Impulse response of the arena, for the reverb: a few early reflections off the glass and the
 * stands, then a tail that darkens as it dies. Two decorrelated channels.
 */
export function hallImpulse(rate: number, rng: Rng, seconds = 1.7): [Float32Array, Float32Array] {
  const make = (): Float32Array => {
    const out = new Float32Array(Math.ceil(seconds * rate));
    const pre = Math.floor(0.014 * rate);
    let lp = 0;
    for (let i = pre; i < out.length; i++) {
      const t = (i - pre) / rate;
      // Air and people take the top off first.
      const k = 0.5 * Math.exp(-t * 2.4) + 0.05;
      lp += k * (rng() * 2 - 1 - lp);
      out[i] = lp * Math.exp(-t * 4.1) * Math.min(1, t / 0.012);
    }
    for (let e = 0; e < 7; e++) {
      const at = pre + Math.floor((0.004 + 0.07 * rng()) * rate);
      out[at]! += (rng() < 0.5 ? -1 : 1) * 0.5 * (1 - e / 9);
    }
    // The ends of the tail and the energy: a convolver should not change the loudness.
    let sum = 0;
    for (const v of out) sum += v * v;
    const norm = 1 / Math.sqrt(sum);
    for (let i = 0; i < out.length; i++) out[i]! *= norm * Math.min(1, (out.length - i) / (0.1 * rate));
    return out;
  };
  return [make(), make()];
}
