/**
 * How each sound is played: pure mappings from what happened (a shot, a contact, a rally) to
 * loudness, brightness and pitch. The sounds themselves are recordings (`samples.ts`).
 */
import type { ContactSurface, ShotKind, Timing } from "@padel/shared";
import { isStale } from "../events.js";

/** How to play one sound. */
export interface VoiceParams {
  /** Linear gain on a sound whose peak is 1. */
  gain: number;
  /** Low-pass cutoff (Hz): soft hits are dull, hard ones open up. */
  cutoff: number;
  /** Playback rate: a harder hit sits a touch higher. */
  rate: number;
}

/** Where a sound comes from, as heard from the camera. */
export interface Place {
  /** −1 (left) to 1 (right). */
  pan: number;
  /** Metres from the camera. */
  distance: number;
}

/** Contacts slower than this (m/s) are inaudible: it filters the settling ball's dribble. */
const MIN_AUDIBLE_SPEED = 1.5;
/** Contacts at or above this speed (m/s) are at full loudness and brightness. */
const FULL_SPEED = 20;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 0…1 impact strength from ball speed. */
function impactStrength(speed: number): number {
  return clamp01((speed - MIN_AUDIBLE_SPEED) / (FULL_SPEED - MIN_AUDIBLE_SPEED));
}

const CONTACT_GAIN: Record<ContactSurface, number> = { floor: 0.46, glass: 0.6, fence: 0.46, net: 0.5 };
/** Cutoff (Hz) of the softest and the hardest contact. */
const CONTACT_CUTOFF: Record<ContactSurface, readonly [number, number]> = {
  floor: [1500, 7000],
  glass: [900, 7500],
  fence: [1800, 9000],
  net: [700, 4500],
};

/** The ball touching a surface at `speed` m/s, or null when it is too slow to hear. Pure. */
export function contactVoice(surface: ContactSurface, speed: number): VoiceParams | null {
  if (!(speed >= MIN_AUDIBLE_SPEED)) return null;
  const s = impactStrength(speed);
  const [dull, bright] = CONTACT_CUTOFF[surface];
  return {
    // Loudness rises fast at first, then flattens: a soft bounce is still clearly audible.
    gain: CONTACT_GAIN[surface] * (0.15 + 0.85 * s ** 0.7),
    cutoff: dull * (bright / dull) ** s,
    rate: 0.96 + 0.08 * s,
  };
}

const SHOT_GAIN: Record<ShotKind, number> = { drive: 0.66, serve: 0.64, lob: 0.54, drop: 0.4, smash: 0.88 };
/** Ball speed (m/s) each kind usually leaves at: louder and brighter above it, softer below. */
const SHOT_SPEED: Record<ShotKind, number> = { drive: 15, serve: 10, lob: 12, drop: 7, smash: 22 };
/** Early or late contact is off the sweet spot: quieter as well as thinner or duller. */
const OFF_TIMING_GAIN = 0.78;
/** A hot Shot is as loud as the mix allows. */
const HOT_GAIN = 1.15;

/** Which recordings a Shot uses: a touch, a full swing, or everything. */
export type HitFamily = "soft" | "firm" | "smash";

export interface ShotVoice extends VoiceParams {
  family: HitFamily;
  /** High-pass cutoff (Hz): what an early hit loses of its body. */
  floor: number;
  /** Gain of the frame's clack on top (early contact). */
  rim: number;
  /** Gain of the low thump underneath: a clean hit is full, a Smash has weight. */
  thump: number;
}

/** The racket on the ball. `speed` may be missing (an older server): the kind's usual speed. Pure. */
export function shotVoice(kind: ShotKind, timing: Timing, speed?: number, hot = false): ShotVoice {
  const power = Math.min(1.35, Math.max(0.6, (speed ?? SHOT_SPEED[kind]) / SHOT_SPEED[kind]));
  const clean = timing === "perfect";
  const gain = Math.min(1, SHOT_GAIN[kind] * (0.6 + 0.4 * power) * (clean ? 1 : OFF_TIMING_GAIN) * (hot ? HOT_GAIN : 1));
  const weight = kind === "smash" ? 0.3 : kind === "drop" ? 0 : 0.15;
  return {
    family: kind === "smash" ? "smash" : kind === "drop" || kind === "lob" ? "soft" : "firm",
    gain,
    cutoff: (clean ? 10000 : timing === "late" ? 1500 : 6000) * power,
    floor: timing === "early" ? 420 : 40,
    rate: (0.97 + 0.03 * power) * (timing === "early" ? 1.05 : timing === "late" ? 0.92 : 1),
    rim: timing === "early" ? 0.45 * gain : 0,
    thump: clean ? gain * weight * (hot ? 1.5 : 1) : 0,
  };
}

/** How distance changes a sound: quieter, duller, and more of the hall in it. Pure. */
export function distanceMix(distance: number): { gain: number; air: number; wet: number } {
  const d = Math.max(1, distance);
  const far = clamp01((d - 10) / 22);
  return { gain: Math.min(1, (13 / d) ** 0.7), air: 1 - 0.45 * far, wet: 0.16 + 0.2 * far };
}

/** The hall at rest. */
const CROWD_REST = 0.15;
/** How much livelier the hall is through a point that matters. */
const BIG_POINT_LIFT = 0.1;

/** Crowd ambience level from rally length (shots in the current rally) and the stakes. Pure. */
export function crowdLevel(rallyShots: number, bigPoint = false): number {
  const t = clamp01((rallyShots - 2) / 10);
  return CROWD_REST + 0.45 * t * t * (3 - 2 * t) + (bigPoint ? BIG_POINT_LIFT : 0); // smoothstep from 2 to 12 shots
}

/**
 * The two crowd beds at a level: `calm` (a hall full of people talking) is there throughout and
 * sinks a little as `hot` (the same hall watching a rally) comes up over it. 0…1 each. Pure.
 */
export function crowdBeds(level: number): { calm: number; hot: number } {
  const up = clamp01((level - CROWD_REST) / 0.45);
  return { calm: Math.min(1, level / CROWD_REST) * (1 - 0.4 * up), hot: up ** 1.2 };
}

/** Sounds firing later than this behind their event are dropped: they would sound off. */
export const SOUND_STALE_MS = 200;

/** Drop stale events (age > 200 ms). Pure. */
export function shouldPlay(eventServerTime: number, nowServerTime: number): boolean {
  return !isStale(eventServerTime, nowServerTime, SOUND_STALE_MS);
}

/** Stereo pan (−0.8…0.8) from an on-screen x position. Pure. */
export function screenPan(x: number, width: number): number {
  if (!(width > 0)) return 0;
  return Math.min(1, Math.max(-1, (x / width) * 2 - 1)) * 0.8;
}
