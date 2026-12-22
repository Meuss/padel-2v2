/**
 * The leg work of real people, blended for any speed and direction. `strides.ts` holds one
 * measured stride each of walking, running, side-shuffling and backpedalling; this mixes the ones
 * nearest to what the player is doing, in step with each other, and says where a foot should be
 * at any moment of its stance or swing and what the hips and chest do meanwhile. Pure: no
 * Three.js, no allocation per frame.
 *
 * Lengths are in leg lengths, turns are rotation vectors (rad), both in the frame of the hips
 * (+z ahead, +x to the left).
 */
import { BODY_N, STANCE_N, STRIDES, SWING_N } from "./strides.js";

/** One foot over a stride. Samples are thousandths of [along, across, lift, turn x, y, z, toe, knee x, y, z]. */
export interface FootTrack {
  /** Share of the stride spent on the ground. */
  duty: number;
  /** The ball of the foot at the middle of its stance; `along` and `across` the travel count from there. */
  cx: number;
  cz: number;
  stance: readonly number[];
  swing: readonly number[];
}

export interface Stride {
  name: string;
  way: "forward" | "side" | "back";
  seconds: number;
  /** Ground covered. */
  length: number;
  /** When the right foot lands; the left lands at 0. */
  offset: number;
  L: FootTrack;
  /** null: the mirror image of the left. A `side` stride goes to the left and is mirrored whole to go right. */
  R: FootTrack | null;
  /** Thousandths of [x, y, z, hips turn x, y, z, chest turn x, y, z]. */
  body: readonly number[];
}

export const FOOT_CH = 10;
export const BODY_CH = 9;
/** What changes sign in a mirror. */
const FOOT_MIRROR = [1, -1, 1, 1, -1, -1, 1, -1, 1, 1];
const BODY_MIRROR = [-1, 1, 1, 1, -1, -1, 1, -1, -1];

interface Clip {
  speed: number;
  rate: number;
  offset: number;
  feet: [FootTrack, FootTrack];
  /** This clip's stride starts this much later than the shared one's (its left foot lands at 0). */
  shift: number;
  body: readonly number[];
}

const flip = (a: readonly number[], signs: readonly number[]): number[] => a.map((v, i) => v * signs[i % signs.length]!);
const flipFoot = (f: FootTrack): FootTrack => ({ ...f, cx: -f.cx, stance: flip(f.stance, FOOT_MIRROR), swing: flip(f.swing, FOOT_MIRROR) });

/** Clips by family, slowest first. */
const forward: number[] = [];
const back: number[] = [];
const toLeft: number[] = [];
const toRight: number[] = [];
const CLIPS: Clip[] = [];
for (const s of STRIDES) {
  const R = s.R ?? flipFoot(s.L);
  const base = { speed: s.length / s.seconds, rate: 1 / s.seconds };
  (s.way === "forward" ? forward : s.way === "back" ? back : toLeft).push(CLIPS.length);
  CLIPS.push({ ...base, offset: s.offset, feet: [s.L, R], shift: 0, body: s.body });
  if (s.way !== "side") continue;
  toRight.push(CLIPS.length);
  CLIPS.push({ ...base, offset: 1 - s.offset, feet: [flipFoot(R), flipFoot(s.L)], shift: s.offset, body: flip(s.body, BODY_MIRROR) });
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smooth = (t: number): number => t * t * (3 - 2 * t);
const DEG = Math.PI / 180;

/** The most strides per second legs manage, whatever the speed: beyond it they reach further instead. */
const MAX_RATE = 2.35;

/** Strides per second of a family at `speed` (leg lengths per second): as measured, and beyond that quicker and longer alike. */
function familyRate(family: readonly number[], speed: number): number {
  const first = CLIPS[family[0]!]!;
  const last = CLIPS[family[family.length - 1]!]!;
  if (speed <= first.speed) return first.rate * Math.max(0.75, Math.sqrt(speed / first.speed));
  if (speed >= last.speed) return Math.min(MAX_RATE, last.rate * Math.pow(speed / last.speed, 0.45));
  for (let i = 1; i < family.length; i++) {
    const [a, b] = [CLIPS[family[i - 1]!]!, CLIPS[family[i]!]!];
    if (speed <= b.speed) return a.rate + ((b.rate - a.rate) * (speed - a.speed)) / (b.speed - a.speed);
  }
  return last.rate;
}

/** Spread `w` over the two clips of a family around `speed`. */
function spread(out: Float64Array, family: readonly number[], speed: number, w: number): void {
  if (w <= 0) return;
  let i = 1;
  while (i < family.length - 1 && speed > CLIPS[family[i]!]!.speed) i++;
  const [a, b] = [family[i - 1]!, family[i]!];
  const k = clamp((speed - CLIPS[a]!.speed) / (CLIPS[b]!.speed - CLIPS[a]!.speed), 0, 1);
  out[a]! += w * (1 - k);
  out[b]! += w * k;
}

export class Locomotion {
  /** Strides per second, share of a stride on the ground per foot (left, right) and when the right foot lands. */
  rate = 1;
  readonly duty: [number, number] = [0.6, 0.6];
  offset = 0.5;
  /** The middle of each foot's stance, from the hips. */
  readonly cx: [number, number] = [0.1, -0.1];
  readonly cz: [number, number] = [0.17, 0.17];
  /** How far ahead of there each foot lands, and how far behind it leaves, in the clips as measured. */
  readonly lands: [number, number] = [0.5, 0.5];
  readonly leaves: [number, number] = [-0.5, -0.5];
  /** Share of the blend that runs forward. */
  ahead = 1;
  /** Results of `stance` or `swing`, and of `body`. */
  readonly foot = new Float64Array(FOOT_CH);
  readonly trunk = new Float64Array(BODY_CH);
  private w = new Float64Array(CLIPS.length);
  private to = new Float64Array(CLIPS.length);

  constructor() {
    this.w[forward[0]!] = 1;
    this.measure(0);
  }

  /**
   * Aim the blend at travelling at `speed` (leg lengths per second), `way` radians left of where
   * the hips face; `k` is how much of the way there to go now (1: all of it).
   */
  aim(speed: number, way: number, k: number): void {
    const { to, w } = this;
    to.fill(0);
    const off = Math.abs(way) / DEG;
    // A foot path turned a little off straight still looks right, so each family covers a wide angle.
    const side = smooth(clamp((off - 32) / 40, 0, 1)) * (1 - smooth(clamp((off - 108) / 37, 0, 1)));
    const ahead = off < 90 ? 1 - side : 0;
    spread(to, forward, speed, ahead);
    spread(to, way > 0 ? toLeft : toRight, speed, side);
    spread(to, back, speed, 1 - side - ahead);
    for (let i = 0; i < w.length; i++) w[i]! += (to[i]! - w[i]!) * k;
    this.measure(speed);
  }

  /** The blend's timing and footprint at its present weights. */
  private measure(speed: number): void {
    const { w } = this;
    let sum = 0;
    for (const v of w) sum += v;
    this.offset = 0;
    this.duty[0] = this.duty[1] = 0;
    this.cx[0] = this.cx[1] = this.cz[0] = this.cz[1] = 0;
    this.lands[0] = this.lands[1] = this.leaves[0] = this.leaves[1] = 0;
    for (let i = 0; i < w.length; i++) {
      const k = (w[i]! /= sum);
      if (k < 1e-4) continue;
      const c = CLIPS[i]!;
      this.offset += c.offset * k;
      for (let f = 0; f < 2; f++) {
        const t = c.feet[f]!;
        this.duty[f]! += t.duty * k;
        this.cx[f]! += t.cx * k;
        this.cz[f]! += t.cz * k;
        this.lands[f]! += t.stance[0]! * 0.001 * k;
        this.leaves[f]! += t.swing[0]! * 0.001 * k;
      }
    }
    this.ahead = this.share(forward);
    this.rate =
      this.ahead * familyRate(forward, speed) +
      this.share(back) * familyRate(back, speed) +
      (this.share(toLeft) + this.share(toRight)) * familyRate(toLeft, speed);
  }

  private share(family: readonly number[]): number {
    let s = 0;
    for (const i of family) s += this.w[i]!;
    return s;
  }

  /** Foot `f` (0 left, 1 right) at `u` (0 to 1) of its stance or its swing, into `foot`. */
  track(f: 0 | 1, part: "stance" | "swing", u: number): Float64Array {
    const n = part === "stance" ? STANCE_N : SWING_N;
    const x = clamp(u, 0, 1) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    const k = x - i;
    this.foot.fill(0);
    for (let c = 0; c < this.w.length; c++) {
      const w = this.w[c]! * 0.001;
      if (w < 1e-7) continue;
      const a = CLIPS[c]!.feet[f]![part];
      for (let ch = 0; ch < FOOT_CH; ch++) {
        const p = a[i * FOOT_CH + ch]!;
        this.foot[ch]! += w * (p + (a[(i + 1) * FOOT_CH + ch]! - p) * k);
      }
    }
    return this.foot;
  }

  /** What the hips and chest do at `phase` of the stride, into `trunk`. */
  body(phase: number): Float64Array {
    this.trunk.fill(0);
    for (let c = 0; c < this.w.length; c++) {
      const w = this.w[c]! * 0.001;
      if (w < 1e-7) continue;
      const { body, shift } = CLIPS[c]!;
      const x = ((phase + shift + 1) % 1) * BODY_N;
      const i = Math.floor(x) % BODY_N;
      const j = (i + 1) % BODY_N;
      const k = x % 1;
      for (let ch = 0; ch < BODY_CH; ch++) {
        const p = body[i * BODY_CH + ch]!;
        this.trunk[ch]! += w * (p + (body[j * BODY_CH + ch]! - p) * k);
      }
    }
    return this.trunk;
  }
}
