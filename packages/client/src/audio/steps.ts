/**
 * Feet: footfalls, hard stops and dashes, read off each player's movement on screen (so they
 * always match the picture, whoever moves the player). Pure: it reports what it hears.
 */
import type { Slot } from "@padel/shared";

export type FootSound = "step" | "skid" | "dash";
export type OnFoot = (sound: FootSound, slot: Slot, x: number, z: number, strength: number) => void;

const FEET = {
  /** Stride (m) = base + perSpeed × speed: about four footfalls a second flat out. */
  strideBase: 0.75,
  stridePerSpeed: 0.15,
  /** Slower than this (m/s) is a shuffle: silent. */
  minSpeed: 1.2,
  fullSpeed: 6.5,
  /** Faster than any run (m/s): a dash. */
  dashSpeed: 9,
  dashGapS: 0.6,
  /** A change of velocity (m/s) between "now" and "a moment ago" that makes the sole bite. */
  skidDelta: 5.2,
  skidGapS: 0.55,
  /** Time constants (s) of "now" and "a moment ago". */
  fastTau: 0.035,
  slowTau: 0.16,
  /** Further than this (m) in one frame is a new position, not a step. */
  teleportM: 1.2,
} as const;

interface Feet {
  x: number;
  z: number;
  fastX: number;
  fastZ: number;
  slowX: number;
  slowZ: number;
  travelled: number;
  skidIn: number;
  dashIn: number;
}

export class Steps {
  private feet = new Map<Slot, Feet>();

  constructor(private onFoot: OnFoot) {}

  /** One frame of a player at (x, z). */
  move(slot: Slot, x: number, z: number, dt: number): void {
    let f = this.feet.get(slot);
    if (!f) {
      f = { x, z, fastX: 0, fastZ: 0, slowX: 0, slowZ: 0, travelled: 0, skidIn: 0, dashIn: 0 };
      this.feet.set(slot, f);
      return;
    }
    if (dt <= 0) return;
    const dx = x - f.x;
    const dz = z - f.z;
    f.x = x;
    f.z = z;
    const d = Math.hypot(dx, dz);
    if (d > FEET.teleportM) {
      f.fastX = f.fastZ = f.slowX = f.slowZ = f.travelled = 0;
      return;
    }
    const kf = 1 - Math.exp(-dt / FEET.fastTau);
    const ks = 1 - Math.exp(-dt / FEET.slowTau);
    f.fastX += (dx / dt - f.fastX) * kf;
    f.fastZ += (dz / dt - f.fastZ) * kf;
    f.slowX += (f.fastX - f.slowX) * ks;
    f.slowZ += (f.fastZ - f.slowZ) * ks;
    f.skidIn -= dt;
    f.dashIn -= dt;

    const speed = Math.hypot(f.fastX, f.fastZ);
    if (speed > FEET.dashSpeed && f.dashIn <= 0) {
      f.dashIn = FEET.dashGapS;
      f.skidIn = FEET.skidGapS;
      this.onFoot("dash", slot, x, z, 1);
    }
    // Braking or turning, not setting off: "a moment ago" was the faster of the two directions.
    const was = Math.hypot(f.slowX, f.slowZ);
    const bite = Math.hypot(f.fastX - f.slowX, f.fastZ - f.slowZ);
    const against = f.fastX * f.slowX + f.fastZ * f.slowZ < 0.35 * was * was;
    if (bite > FEET.skidDelta * 0.6 && was > 3 && against && f.skidIn <= 0) {
      f.skidIn = FEET.skidGapS;
      this.onFoot("skid", slot, x, z, Math.min(1, bite / (2 * FEET.skidDelta)));
    }
    if (speed < FEET.minSpeed) {
      f.travelled = 0;
      return;
    }
    f.travelled += d;
    if (f.travelled >= FEET.strideBase + FEET.stridePerSpeed * speed) {
      f.travelled = 0;
      this.onFoot("step", slot, x, z, Math.min(1, speed / FEET.fullSpeed));
    }
  }

  forget(slot: Slot): void {
    this.feet.delete(slot);
  }
}
