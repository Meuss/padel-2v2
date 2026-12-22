/**
 * Client-side prediction for the local player's movement. Inputs are produced
 * on the server's fixed 60 Hz tick and applied here immediately through the
 * shared `stepPlayer`, so the player moves with no network delay. Each snapshot
 * carries the seq of the last input the server applied (`ack`): we restart from
 * the server's motion (position, velocity, dash) and replay the inputs it has not applied yet. Small
 * differences are hidden by an offset that decays to zero; large ones (serve
 * teleport, ends swap) snap. No DOM or Three.js here, so it is unit tested.
 */
import { TICK_DT, holdPlayer, stepPlayer, type Motion, type Vec2 } from "@padel/shared";

/** Most ticks run in one frame; a longer gap (hidden tab) drops the backlog. */
export const MAX_STEPS_PER_FRAME = 5;
/** Corrections larger than this (metres) snap instead of being smoothed. */
export const SNAP_DISTANCE = 1.5;
/** Exponential decay rate (1/s) of the smoothing offset. */
export const CORRECTION_RATE = 12;
/** Pending inputs kept for replay (~2 s); older ones can no longer matter. */
const MAX_PENDING = 120;

/** Split elapsed frame time (seconds) into whole simulation ticks. */
export function fixedSteps(
  accumulator: number,
  dt: number,
): { steps: number; accumulator: number } {
  let acc = accumulator + dt;
  let steps = Math.floor((acc + 1e-9) / TICK_DT);
  acc = Math.max(0, acc - steps * TICK_DT);
  if (steps > MAX_STEPS_PER_FRAME) {
    steps = MAX_STEPS_PER_FRAME;
    acc = 0;
  }
  return { steps, accumulator: acc };
}

export interface PredictedInput {
  seq: number;
  move: Vec2;
  dash: boolean;
}

/** One input's tick, exactly as the server runs it. */
function step(m: Motion, input: PredictedInput, side: -1 | 1, locked: boolean): Motion {
  return locked ? holdPlayer(m, TICK_DT) : stepPlayer(m, input.move, side, TICK_DT, input.dash);
}

export class Predictor {
  private state: Motion | null = null;
  private pending: PredictedInput[] = [];
  private offset: Vec2 = { x: 0, z: 0 };
  /** The point renderPosition returns, reused every frame (no per-frame allocation). */
  private drawn: Vec2 = { x: 0, z: 0 };

  /** Our movement as predicted now (velocity, dash and its recharge), or null before the first snapshot. */
  get motion(): Readonly<Motion> | null {
    return this.state;
  }

  /** Apply one tick of local input now and keep it for replay. */
  applyInput(input: PredictedInput, side: -1 | 1, locked: boolean): void {
    if (!this.state) return; // no authoritative start yet
    this.pending.push(input);
    if (this.pending.length > MAX_PENDING) this.pending.shift();
    this.state = step(this.state, input, side, locked);
  }

  /** Restart from the server's motion and replay the inputs it has not applied. */
  reconcile(server: Motion, ack: number | undefined, side: -1 | 1, locked: boolean): void {
    if (ack !== undefined) this.pending = this.pending.filter((p) => p.seq > ack);
    let next: Motion = {
      pos: { x: server.pos.x, z: server.pos.z },
      vel: { ...server.vel },
      dash: server.dash,
      dashCd: server.dashCd,
    };
    for (const p of this.pending) next = step(next, p, side, locked);
    const before = this.state;
    this.state = next;
    if (!before) return;
    const dx = before.pos.x - next.pos.x;
    const dz = before.pos.z - next.pos.z;
    if (Math.hypot(dx + this.offset.x, dz + this.offset.z) > SNAP_DISTANCE) {
      this.offset = { x: 0, z: 0 };
    } else {
      this.offset = { x: this.offset.x + dx, z: this.offset.z + dz };
    }
  }

  /**
   * Where to draw the player this frame; the correction offset decays. Allocates nothing: the
   * point returned is the same object every frame, valid until the next call.
   */
  renderPosition(dtSec: number): Vec2 | null {
    if (!this.state) return null;
    const k = Math.exp(-dtSec * CORRECTION_RATE);
    this.offset.x *= k;
    this.offset.z *= k;
    this.drawn.x = this.state.pos.x + this.offset.x;
    this.drawn.z = this.state.pos.z + this.offset.z;
    return this.drawn;
  }

  /** Forget everything (new connection or seat). */
  reset(): void {
    this.state = null;
    this.pending = [];
    this.offset = { x: 0, z: 0 };
  }
}
