/**
 * The stroke book: which stroke a shot calls for, and its key poses. Each stroke is three poses
 * (take-back, contact, follow-through); the contact pose is built from where the ball really is,
 * so only the other two are written down here. All pure.
 *
 * Key poses are in the chest's frame: `r` to the player's right, `u` up from the turf, `f`
 * forward (m); turning the chest carries them along. Players are right-handed.
 */
import type { ShotKind } from "@padel/shared";

/** [right, up, forward] */
export type Rel = readonly [number, number, number];

export interface Key {
  /** The grip (where the hand closes on the handle). */
  grip: Rel;
  /** Direction from the grip to the head of the racket. */
  shaft: Rel;
  /** Direction the palm (and the forehand face) looks. */
  palm: Rel;
  /** Chest turn (degrees): positive to the left, negative to the right. */
  chest: number;
  /** The free hand; null keeps it on the throat of the racket. */
  free: Rel | null;
}

export type StrokeName =
  | "forehand"
  | "backhand"
  | "forehandVolley"
  | "backhandVolley"
  | "forehandLob"
  | "backhandLob"
  | "forehandDrop"
  | "backhandDrop"
  | "overhead"
  | "serve";

export interface Stroke {
  side: "fore" | "back" | "over";
  back: Key;
  through: Key;
  /** Seconds from the end of the take-back to contact, and from contact to the end of the follow-through. */
  forwardS: number;
  followS: number;
  /** How far the face opens (up, positive) or closes at contact, as the vertical part of its aim. */
  loft: number;
}

const STROKES: Record<StrokeName, Stroke> = {
  forehand: {
    side: "fore",
    back: { grip: [0.5, 1.06, -0.12], shaft: [0.4, 0.62, -0.62], palm: [0.72, -0.1, 0.55], chest: -52, free: [0.02, 1.2, 0.46] },
    through: { grip: [-0.14, 1.4, 0.36], shaft: [-0.62, 0.52, -0.28], palm: [-0.5, -0.15, -0.75], chest: 34, free: [-0.34, 1.06, 0.16] },
    forwardS: 0.17,
    followS: 0.3,
    loft: 0.06,
  },
  backhand: {
    side: "back",
    back: { grip: [-0.1, 1.12, 0.3], shaft: [-0.72, 0.6, -0.2], palm: [0.35, -0.1, -0.9], chest: 62, free: null },
    through: { grip: [0.52, 1.32, 0.3], shaft: [0.72, 0.62, 0.1], palm: [0.4, 0.1, -0.85], chest: -8, free: [-0.42, 1.02, -0.12] },
    forwardS: 0.17,
    followS: 0.3,
    loft: 0.06,
  },
  forehandVolley: {
    side: "fore",
    back: { grip: [0.42, 1.16, 0.16], shaft: [0.34, 0.84, -0.2], palm: [0.3, 0.05, 0.92], chest: -30, free: [-0.12, 1.2, 0.42] },
    through: { grip: [0.12, 1.1, 0.5], shaft: [0.1, 0.72, 0.42], palm: [-0.55, 0.25, 0.75], chest: 8, free: [-0.3, 1.1, 0.26] },
    forwardS: 0.13,
    followS: 0.2,
    loft: 0.12,
  },
  backhandVolley: {
    side: "back",
    back: { grip: [-0.08, 1.18, 0.34], shaft: [-0.5, 0.82, -0.1], palm: [0.2, -0.05, -0.95], chest: 38, free: null },
    through: { grip: [0.24, 1.1, 0.5], shaft: [0.2, 0.75, 0.4], palm: [0.3, -0.25, -0.85], chest: 8, free: [-0.36, 1.08, 0.02] },
    forwardS: 0.13,
    followS: 0.2,
    loft: 0.12,
  },
  forehandLob: {
    side: "fore",
    back: { grip: [0.48, 0.86, -0.12], shaft: [0.45, -0.1, -0.7], palm: [0.55, 0.25, 0.7], chest: -46, free: [0.0, 1.14, 0.44] },
    through: { grip: [0.06, 1.62, 0.42], shaft: [-0.3, 0.9, 0.15], palm: [-0.55, 0.2, -0.55], chest: 24, free: [-0.34, 1.1, 0.16] },
    forwardS: 0.19,
    followS: 0.36,
    loft: 0.62,
  },
  backhandLob: {
    side: "back",
    back: { grip: [-0.12, 0.9, 0.28], shaft: [-0.75, -0.05, -0.1], palm: [0.3, -0.3, -0.8], chest: 56, free: null },
    through: { grip: [0.36, 1.6, 0.4], shaft: [0.35, 0.9, 0.12], palm: [0.4, 0.1, -0.7], chest: -4, free: [-0.42, 1.04, -0.08] },
    forwardS: 0.19,
    followS: 0.36,
    loft: 0.62,
  },
  forehandDrop: {
    side: "fore",
    back: { grip: [0.42, 1.12, 0.08], shaft: [0.4, 0.78, -0.3], palm: [0.4, 0.2, 0.85], chest: -30, free: [-0.1, 1.16, 0.42] },
    through: { grip: [0.2, 0.96, 0.5], shaft: [0.22, 0.42, 0.62], palm: [-0.25, 0.75, 0.35], chest: 2, free: [-0.32, 1.08, 0.24] },
    forwardS: 0.18,
    followS: 0.3,
    loft: 0.42,
  },
  backhandDrop: {
    side: "back",
    back: { grip: [-0.06, 1.14, 0.32], shaft: [-0.6, 0.75, -0.1], palm: [0.25, -0.2, -0.9], chest: 40, free: null },
    through: { grip: [0.2, 0.96, 0.52], shaft: [0.05, 0.4, 0.7], palm: [0.25, -0.75, -0.3], chest: 12, free: [-0.36, 1.06, 0.04] },
    forwardS: 0.18,
    followS: 0.3,
    loft: 0.42,
  },
  overhead: {
    side: "over",
    back: { grip: [0.36, 1.66, -0.12], shaft: [-0.12, 0.42, -0.85], palm: [-0.3, 0.75, 0.4], chest: -58, free: [-0.1, 1.95, 0.4] },
    through: { grip: [-0.1, 0.98, 0.42], shaft: [-0.5, -0.62, 0.35], palm: [-0.35, -0.5, -0.65], chest: 38, free: [-0.24, 1.04, 0.14] },
    forwardS: 0.18,
    followS: 0.32,
    loft: -0.3,
  },
  serve: {
    side: "fore",
    back: { grip: [0.46, 0.98, -0.2], shaft: [0.3, 0.3, -0.85], palm: [0.6, 0.0, 0.65], chest: -40, free: [0.12, 0.98, 0.44] },
    through: { grip: [-0.06, 1.34, 0.44], shaft: [-0.5, 0.7, 0.05], palm: [-0.65, -0.05, -0.6], chest: 26, free: [-0.32, 1.04, 0.16] },
    forwardS: 0.2,
    followS: 0.36,
    loft: 0.1,
  },
};

export function stroke(name: StrokeName): Stroke {
  return STROKES[name];
}

/** A ball struck above this height (m) is met overhead. */
export const OVERHEAD_Y = 1.92;
/** A ball at least this far (m) to the right of the body's middle is a forehand. */
const FOREHAND_FROM_R = 0.02;

/**
 * The stroke for a shot: by its kind, the ball's height, which side of the body it is on (`r`,
 * metres to the player's right as they face the net) and whether it is struck before it bounces
 * close to the net (a volley).
 */
export function chooseStroke(kind: ShotKind, r: number, height: number, volley: boolean): StrokeName {
  if (kind === "serve") return "serve";
  if (kind === "smash" || height > OVERHEAD_Y) return "overhead";
  const fore = r >= FOREHAND_FROM_R;
  if (kind === "lob") return fore ? "forehandLob" : "backhandLob";
  if (kind === "drop") return fore ? "forehandDrop" : "backhandDrop";
  if (volley) return fore ? "forehandVolley" : "backhandVolley";
  return fore ? "forehand" : "backhand";
}

/** Chest turn (degrees, left positive) that lets the racket arm meet a ball `azimuth` degrees right of straight ahead. */
export function contactChest(side: Stroke["side"], azimuth: number): number {
  const c = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  if (side === "back") return c(-azimuth - 22, 4, 100);
  if (side === "over") return c(-(azimuth - 20) * 0.6, -50, 30);
  return c(-(azimuth - 48), -90, 18);
}

/** How the racket is carried when there is nothing to hit. */
export const CARRY = {
  /** Between shots in a rally: racket up in front, the free hand on its throat. */
  ready: { grip: [0.12, 1.06, 0.36], shaft: [-0.3, 0.86, 0.34], palm: [-0.95, -0.25, -0.1], chest: 0, free: null },
  /** On the run: the racket in the right hand, both arms pumping. */
  run: { grip: [0.34, 1.02, 0.2], shaft: [0.02, 0.72, 0.62], palm: [-0.98, 0.05, 0.1], chest: 0, free: [-0.32, 1.02, 0.18] },
  /** Between points: arms down, racket hanging. */
  relaxed: { grip: [0.31, 0.8, 0.1], shaft: [0.06, -0.6, 0.72], palm: [-0.98, 0.0, 0.1], chest: 0, free: [-0.3, 0.8, 0.07] },
  /** The server, ball in hand. */
  serveReady: { grip: [0.4, 0.98, 0.06], shaft: [0.1, 0.35, 0.8], palm: [-0.8, 0.0, 0.3], chest: -30, free: [0.12, 0.95, 0.4] },
} satisfies Record<string, Key>;
