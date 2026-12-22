/**
 * Instant replay rules shared by the client's director (which plays the replay) and the server
 * (which holds a Bot's toss until a replay would end, so a Bot never cuts one short).
 * Times are server time (ms), except where a function says otherwise.
 */
import type { PointTag } from "./messages.js";

/** How long after the point end the replay starts (after the Banner's entry). */
export const REPLAY_DELAY_MS = 1000;
/** The clip starts this long before the serve of a short point… */
export const REPLAY_LEAD_MS = 600;
/** …and shows at most this much of the point: a long one keeps only its end. */
export const REPLAY_MAX_MS = 4500;
/** It runs on this long after the point ended: the ball is still flying (out of the Cage, by three). */
export const REPLAY_TAIL_MS = 800;
/** Playback speed: slower than live, so the decisive shot reads. */
export const REPLAY_SPEED = 0.85;
/** A rally of at least this many shots (the serve included) is long: tagged "longRally", and notable. */
export const NOTABLE_RALLY_SHOTS = 20;

/**
 * Whether a point is worth a replay: a long rally, a special point (its tag), a golden point or
 * the match point. Smash winners are common, so a plain one counts only when it was hot.
 */
export function isNotable(p: {
  shots: number;
  /** What made the point special, as in the match update. */
  tag?: PointTag | null;
  /** The point's last Shot was struck with full Heat (`ShotEvent.hot`). */
  hot?: boolean;
  goldenPoint: boolean;
  matchPoint: boolean;
}): boolean {
  const special = p.tag === "smash" ? p.hot === true : (p.tag ?? null) !== null;
  return p.shots >= NOTABLE_RALLY_SHOTS || special || p.goldenPoint || p.matchPoint;
}

/** The recorded stretch to replay: from REPLAY_LEAD_MS before the serve, at most REPLAY_MAX_MS, then the tail. */
export function clipFor(pointStartMs: number | null, pointEndMs: number): { fromMs: number; toMs: number } {
  const earliest = pointEndMs - REPLAY_MAX_MS;
  const fromMs = pointStartMs === null ? earliest : Math.max(earliest, pointStartMs - REPLAY_LEAD_MS);
  return { fromMs, toMs: pointEndMs + REPLAY_TAIL_MS };
}

/** How long after its point ends the replay of a point is over: the start delay, then the clip at REPLAY_SPEED. */
export function replayLengthMs(pointStartMs: number | null, pointEndMs: number): number {
  const { fromMs, toMs } = clipFor(pointStartMs, pointEndMs);
  return REPLAY_DELAY_MS + (toMs - fromMs) / REPLAY_SPEED;
}
