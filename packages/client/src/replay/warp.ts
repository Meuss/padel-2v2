/**
 * The replay's sense of time. A clip lasts exactly as long on screen as it would at REPLAY_SPEED
 * (the server holds a Bot's toss for that long), but not evenly: play runs a touch faster than live,
 * then drops to SLOW_RATE around the winning shot and eases back out of it.
 * Pure; built once per replay, read every frame without allocating.
 */
import { REPLAY_SPEED } from "@padel/shared";

/** Speed through the winning shot, and the most the rest of the clip may be hurried to pay for it. */
export const SLOW_RATE = 0.38;
export const FAST_RATE = 1.15;
/** The slow stretch leads into the hit by this share of its length: the rest shows the ball go. */
const BEFORE_HIT = 0.35;
/** Share of the slow stretch spent easing in, and again easing out. */
const RAMP = 0.25;
const STEPS = 120;

export interface TimeWarp {
  /** Clip time (server ms) at `elapsedMs` (local) after the replay started. */
  at(elapsedMs: number): number;
  /** 0 in ordinary play, up to 1 in full slow motion. */
  slowness(elapsedMs: number): number;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** How slow (0 to 1) clip time `ms` plays, in a slow stretch [a, b]. */
function depth(ms: number, a: number, b: number): number {
  const ramp = (b - a) * RAMP;
  if (ms <= a || ms >= b || ramp <= 0) return 0;
  return smooth(Math.min(1, (ms - a) / ramp, (b - ms) / ramp));
}

/** The warp for a clip; without a winning shot (`hitMs` null, or outside the clip) it plays evenly. */
export function timeWarp(fromMs: number, toMs: number, hitMs: number | null): TimeWarp {
  const length = toMs - fromMs;
  if (hitMs === null || hitMs <= fromMs || hitMs >= toMs) {
    return { at: (e) => fromMs + e * REPLAY_SPEED, slowness: () => 0 };
  }
  // Mean cost (screen ms per clip ms) of a slow stretch, ramps included: found numerically.
  const rate = (d: number) => FAST_RATE + (SLOW_RATE - FAST_RATE) * d;
  let cost = 0;
  for (let i = 0; i < STEPS; i++) cost += 1 / rate(depth((i + 0.5) / STEPS, 0, 1)) / STEPS;
  // The stretch as long as the budget allows: fast·(L − W) + cost·W = L / REPLAY_SPEED.
  const width = (length * (1 / REPLAY_SPEED - 1 / FAST_RATE)) / (cost - 1 / FAST_RATE);
  const a = Math.min(Math.max(fromMs, hitMs - width * BEFORE_HIT), toMs - width);
  const b = a + width;

  // Screen time reached at each step of clip time, scaled so the clip ends exactly on time.
  const screen = new Float64Array(STEPS + 1);
  for (let i = 0; i < STEPS; i++) {
    const mid = fromMs + ((i + 0.5) * length) / STEPS;
    screen[i + 1] = screen[i]! + length / STEPS / rate(depth(mid, a, b));
  }
  const total = length / REPLAY_SPEED;
  const fit = total / screen[STEPS]!;
  for (let i = 0; i <= STEPS; i++) screen[i]! *= fit;

  const at = (elapsedMs: number): number => {
    if (elapsedMs <= 0) return fromMs + elapsedMs;
    if (elapsedMs >= total) return toMs + (elapsedMs - total) * REPLAY_SPEED;
    let lo = 0;
    let hi = STEPS;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (screen[m]! <= elapsedMs) lo = m;
      else hi = m;
    }
    const t = (elapsedMs - screen[lo]!) / (screen[hi]! - screen[lo]!);
    return fromMs + ((lo + t) * length) / STEPS;
  };
  return { at, slowness: (e) => depth(at(e), a, b) };
}
