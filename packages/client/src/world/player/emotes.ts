/**
 * What players do when a point ends: short acted poses for the hands, chest and head, in the
 * chest's frame like the stroke book (but as local vectors: the player's right is -x). Pure.
 */
import type * as THREE from "three";

/** How long a reaction lasts (s). */
export const EMOTE_S = 2.5;

export const WINNER_EMOTES = ["fistPump", "roar", "salute"] as const;
export const LOSER_EMOTES = ["slump", "strings", "sky"] as const;
/** `tap`: partners close enough step in and touch rackets. */
export type Emote = (typeof WINNER_EMOTES)[number] | (typeof LOSER_EMOTES)[number] | "tap";

export interface EmotePose {
  grip: THREE.Vector3;
  shaft: THREE.Vector3;
  palm: THREE.Vector3;
  free: THREE.Vector3;
  chest: number;
  lean: number;
  headPitch: number;
  headYaw: number;
  /** Height off the ground (m). */
  hop: number;
  /** The free hand: 0 relaxed, 1 a fist. */
  fist: number;
  /** Eyes still follow the ball. */
  look: boolean;
}

const pulse = (t: number, from: number, len: number): number => {
  const u = (t - from) / len;
  return u <= 0 || u >= 1 ? 0 : Math.sin(Math.PI * u);
};

/** Pose of `emote` at `t` seconds, written into `o`. */
export function emotePose(emote: Emote, t: number, o: EmotePose): void {
  // A relaxed stance, racket low, unless the reaction says otherwise.
  o.grip.set(-0.33, 0.84, 0.12);
  o.shaft.set(-0.06, -0.5, 0.78);
  o.palm.set(0.98, 0, 0.1);
  o.free.set(0.32, 0.84, 0.08);
  o.chest = 0;
  o.lean = 0;
  o.headPitch = 0;
  o.headYaw = 0;
  o.hop = 0;
  o.fist = 0;
  o.look = false;
  switch (emote) {
    case "fistPump": {
      // Three pumps of the free fist, elbow bent, chest into it.
      const p = pulse(t, 0.15, 0.36) + pulse(t, 0.55, 0.34) + pulse(t, 0.93, 0.4);
      o.fist = 1;
      o.free.set(0.26, 1.5 - 0.36 * p, 0.3 + 0.06 * p);
      o.grip.set(-0.34, 1.0, 0.16);
      o.shaft.set(-0.1, 0.55, 0.7);
      o.chest = -0.25;
      o.lean = 0.04 + 0.16 * p;
      o.headPitch = 0.12 * p;
      break;
    }
    case "roar": {
      // Both arms thrown up, with two hops.
      // …then the arms come down, shaking.
      const down = Math.max(0, Math.min(1, (t - 1.25) / 0.6));
      const up = Math.min(1, t / 0.25) - 0.75 * down + 0.09 * Math.sin(t * 13) * Math.min(1, t / 0.4);
      o.fist = 1;
      o.grip.set(-0.36, 1.2 + 0.62 * up, 0.12);
      o.shaft.set(-0.2, 0.95, 0.05);
      o.palm.set(0.25, 0, 0.95);
      o.free.set(0.38, 1.2 + 0.66 * up, 0.1);
      o.lean = -0.1;
      o.headPitch = -0.3;
      o.hop = 0.2 * pulse(t, 0.2, 0.42) + 0.14 * pulse(t, 0.72, 0.38);
      break;
    }
    case "salute": {
      // The racket raised to the partner.
      const k = Math.sin(t * 6) * 0.03;
      o.grip.set(-0.24, 1.5 + k, 0.36);
      o.shaft.set(0, 0.92, 0.3);
      o.palm.set(0.9, 0, 0.2);
      o.free.set(0.3, 0.94, 0.14);
      o.chest = 0.2;
      o.headPitch = -0.05;
      break;
    }
    case "tap": {
      const out = Math.min(1, t / 0.35);
      const touch = pulse(t, 0.4, 0.22) + pulse(t, 0.7, 0.22);
      o.grip.set(-0.1, 1.12, 0.3 + 0.14 * out + 0.07 * touch);
      o.shaft.set(0.1, 0.72, 0.68);
      o.palm.set(0.95, 0, 0.1);
      o.free.set(0.3, 0.92, 0.12);
      break;
    }
    case "slump": {
      o.grip.set(-0.27, 0.78, 0.16);
      o.free.set(0.25, 0.78, 0.15);
      o.lean = 0.14;
      o.headPitch = 0.55;
      o.headYaw = 0.16 * Math.sin(t * 3.2) * Math.max(0, 1 - t / 2);
      break;
    }
    case "strings": {
      // Something must be wrong with the racket.
      o.grip.set(-0.12, 1.06, 0.3);
      o.shaft.set(0.55, 0.62, 0.3);
      o.palm.set(0.2, -0.35, 0.9);
      o.free.set(0.14, 1.12 + 0.02 * Math.sin(t * 9), 0.34);
      o.headPitch = 0.45;
      o.headYaw = 0.12;
      o.lean = 0.05;
      break;
    }
    case "sky": {
      // Free hand on the hip, a look at the roof, then down.
      o.free.set(0.24, 0.98, -0.02);
      o.lean = -0.05;
      o.headPitch = t < 1.2 ? -0.5 : 0.35;
      break;
    }
  }
}
