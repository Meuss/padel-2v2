/**
 * Pure gameplay math shared by the server (authoritative) and used by the
 * client for prediction. No physics-engine or DOM dependencies, so these
 * are trivially unit-testable and identical on both sides.
 */
import type { Slot, Vec2, Vec3 } from "./messages.js";
import { COURT, DASH, LANE_X, PLAYER } from "./constants.js";

/**
 * A seat's lane, as world x (m), for a team defending the half on `side` (its z sign). Slot 1
 * plays its right (the deuce side it serves from first), slot 2 its left, as seen facing the
 * net, so a lane holds through ends changes. A player facing +z (side −1) has its right at −x.
 */
export function laneX(slot: Slot, side: -1 | 1): number {
  return (slot.endsWith("1") ? 1 : -1) * side * LANE_X;
}

/** Cap a move vector to unit length so diagonals aren't faster than cardinals. */
export function normalizeMove(x: number, z: number): Vec2 {
  const len = Math.hypot(x, z);
  if (len > 1) return { x: x / len, z: z / len };
  return { x, z };
}

export interface HalfBounds {
  halfW: number; // max |x|
  halfL: number; // max |z| (back wall)
  netGap: number; // min |z| from the net
}

/**
 * Clamp a player's position to the half they currently defend. `side` is the
 * z-sign of that half (-1 = z<0 end, +1 = z>0 end) — passed rather than the team
 * so it stays correct after an ends-swap.
 */
export function confineToHalf(pos: Vec2, side: number, b: HalfBounds): Vec2 {
  const x = clamp(pos.x, -b.halfW, b.halfW);
  const z =
    side < 0
      ? clamp(pos.z, -b.halfL, -b.netGap)
      : clamp(pos.z, b.netGap, b.halfL);
  return { x, z };
}

const PLAYER_MARGIN = PLAYER.radius + 0.15;

/** How far players may move inside their half: walls minus body radius, net gap. */
export const PLAYER_BOUNDS: HalfBounds = {
  halfW: COURT.width / 2 - PLAYER_MARGIN,
  halfL: COURT.length / 2 - PLAYER_MARGIN,
  netGap: PLAYER.radius + 0.1,
};

/** A player's movement state: all that `stepPlayer` reads and writes, and all a client needs to predict it. */
export interface Motion {
  pos: Vec2;
  /** Ground velocity (m/s, world axes). */
  vel: Vec2;
  /** Seconds left in the current dash; 0 when not dashing. */
  dash: number;
  /** Seconds until the next dash is ready; 0 = ready. */
  dashCd: number;
}

/** A player standing still at `pos`, dash ready. */
export function standing(pos: Vec2): Motion {
  return { pos: { x: pos.x, z: pos.z }, vel: { x: 0, z: 0 }, dash: 0, dashCd: 0 };
}

/** One tick of a player held in place (the server before the serve): the dash still recharges. */
export function holdPlayer(m: Motion, dt: number): Motion {
  return { pos: { x: m.pos.x, z: m.pos.z }, vel: { x: 0, z: 0 }, dash: 0, dashCd: countDown(m.dashCd, dt) };
}

/** A timer `dt` later. The last sliver of a tick counts as over, so float residue never adds a tick. */
const countDown = (t: number, dt: number): number => (t - dt > 1e-6 ? t - dt : 0);

/**
 * Advance a player by one movement step. This is the ONLY movement integrator:
 * the server runs it once per input and the client replays it for prediction, so
 * both must call it with identical states and inputs to agree. `move` is in the player's
 * frame (x = strafe right, z = toward the net); `side` is the z-sign of the half
 * they defend.
 *
 * The velocity closes on the wanted one at PLAYER.accel, or PLAYER.brake to stop, so a player has
 * weight without sliding. `dash` (Shift, on this tick) starts a burst at DASH.speed along `move`:
 * it needs a direction and a recharged dash, and holds its line until it is over.
 */
export function stepPlayer(m: Motion, move: Vec2, side: -1 | 1, dt: number, dash = false): Motion {
  const n = normalizeMove(move.x, move.z);
  const want = { x: n.x * side, z: -n.z * side };
  const len = Math.hypot(want.x, want.z);
  let vel = m.vel;
  let left = m.dash;
  let cd = m.dashCd;
  if (dash && cd === 0 && len > 1e-6) {
    left = DASH.durationS;
    cd = DASH.cooldownS;
    vel = { x: (want.x / len) * DASH.speed, z: (want.z / len) * DASH.speed };
  } else if (left === 0) {
    const tx = want.x * PLAYER.speed;
    const tz = want.z * PLAYER.speed;
    // The slack is wider than a snapshot's rounding, so a client starting from one takes the same branch.
    const slowing = Math.hypot(tx, tz) < Math.hypot(vel.x, vel.z) - 1e-2;
    const max = (slowing ? PLAYER.brake : PLAYER.accel) * dt;
    const dx = tx - vel.x;
    const dz = tz - vel.z;
    const d = Math.hypot(dx, dz);
    vel = d <= max ? { x: tx, z: tz } : { x: vel.x + (dx / d) * max, z: vel.z + (dz / d) * max };
  }
  const to = { x: m.pos.x + vel.x * dt, z: m.pos.z + vel.z * dt };
  const pos = confineToHalf(to, side, PLAYER_BOUNDS);
  return {
    pos,
    // Against a wall or the net there is no speed into it.
    vel: { x: pos.x === to.x ? vel.x : 0, z: pos.z === to.z ? vel.z : 0 },
    dash: countDown(left, dt),
    dashCd: countDown(cd, dt),
  };
}

/** Whether a swing at (px, racketY, pz) can reach the ball. */
export function swingConnects(
  px: number,
  racketY: number,
  pz: number,
  ball: Vec3,
  maxDist: number,
): boolean {
  const dx = ball.x - px;
  const dy = ball.y - racketY;
  const dz = ball.z - pz;
  return Math.hypot(dx, dy, dz) <= maxDist;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
