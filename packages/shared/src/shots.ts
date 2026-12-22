import { BALL, COURT, GRAVITY, HEAT, SHOT, TICK_DT, TOSS } from "./constants.js";
import { netHeightAt } from "./court.js";
import type { Vec2, Vec3 } from "./messages.js";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type ShotKind = "drive" | "lob" | "drop" | "smash" | "serve";
/** What a player can ask for; a Smash happens by itself on a high ball. */
export type RequestedShot = "drive" | "lob" | "drop";
/** Every Shot but the serve: what a swing in a Rally can become. */
export type RallyShot = Exclude<ShotKind, "serve">;
export type Timing = "early" | "perfect" | "late";

export interface ServiceBox {
  xMin: number;
  xMax: number;
  /** |z| of the near edge, measured from the net. */
  zNear: number;
  /** |z| of the far edge (the service line). */
  zFar: number;
  /** Sign of z on the half this box is on. */
  side: -1 | 1;
}

/** Signed time (s) until the ball is closest to the racket point; >0 = still approaching. rel = ball - racketPoint. */
export function timeToClosest(rel: Vec3, vel: Vec3): number {
  const vv = vel.x * vel.x + vel.y * vel.y + vel.z * vel.z;
  if (vv < 1e-9) return 0;
  return -(rel.x * vel.x + rel.y * vel.y + rel.z * vel.z) / vv;
}

/**
 * How badly a swing is mistimed, from its time to closest: 0 inside the perfect window, rising
 * linearly to 1 two windows beyond it (|tClosest| = 3·SHOT.perfectWindowS). Pure.
 */
export function offTimingSeverity(tClosest: number): number {
  const w = SHOT.perfectWindowS;
  return clamp((Math.abs(tClosest) - w) / (2 * w), 0, 1);
}

/** Timing from time-to-closest: still approaching beyond the window is early, already past is late. */
export function judgeTiming(tClosest: number): Timing {
  if (Math.abs(tClosest) <= SHOT.perfectWindowS) return "perfect";
  return tClosest > 0 ? "early" : "late";
}

/**
 * Which shot a swing becomes: a Smash if the ball is above SHOT.smashHeight (strictly) and
 * struck within SHOT.smashMaxDistM of the net, else the requested kind. A Drop stays a Drop at
 * any height: asking for touch on a high ball is a choice.
 */
export function resolveKind(
  requested: RequestedShot,
  ballHeight: number,
  distToNet: number,
): RallyShot {
  const smash = requested !== "drop" && ballHeight > SHOT.smashHeight && distToNet <= SHOT.smashMaxDistM;
  return smash ? "smash" : requested;
}

// ── Ballistics ───────────────────────────────────────────────────────────────
//
// The physics steps v = (v + g·dt) / (1 + c·dt), then p = p + v·dt. Summed over n steps that is exactly
//   p(t) = p0 + (v0 + g/c)·k(t) - (g/c)·t,   k(t) = (1 - e^{-λt}) / c,   λ = ln(1 + c·dt) / dt
// (g on y only), so launches solved with it land where the simulated ball does.

const DRAG = BALL.linearDamping;
const DECAY = Math.log(1 + DRAG * TICK_DT) / TICK_DT;

/** Metres covered in t seconds per m/s of launch speed, under the ball's drag. */
export function carry(t: number): number {
  return (1 - Math.exp(-DECAY * t)) / DRAG;
}

/** Seconds a ball launched at `speed` takes to cover `dist`; Infinity if the drag stops it first. */
export function timeToCover(dist: number, speed: number): number {
  const k = (DRAG * dist) / speed;
  return k < 1 ? -Math.log(1 - k) / DECAY : Infinity;
}

/** Launch velocity that takes the ball from `from` to `to` in `t` seconds. */
export function velocityTo(from: Vec3, to: Vec3, t: number): Vec3 {
  const k = carry(t);
  return {
    x: (to.x - from.x) / k,
    y: (to.y - from.y + (GRAVITY / DRAG) * t) / k - GRAVITY / DRAG,
    z: (to.z - from.z) / k,
  };
}

/** Height of a ball launched from y at vy, t seconds on. */
export function heightAfter(y: number, vy: number, t: number): number {
  return y + (vy + GRAVITY / DRAG) * carry(t) - (GRAVITY / DRAG) * t;
}

/** Height (m) at which the flight from `from` to `to` in `t` seconds crosses the net, or null if it does not. */
export function heightOverNet(from: Vec3, to: Vec3, t: number): number | null {
  if (from.z * to.z >= 0) return null;
  const v = velocityTo(from, to, t);
  return heightAfter(from.y, v.y, timeToCover(Math.abs(from.z), Math.abs(v.z)));
}

/** Longest flight (s) the solver considers: far beyond any Shot. */
const MAX_FLIGHT_S = 4;

/**
 * The quickest flight (s) from `from` to `to` that takes at least `minT` and crosses the net at
 * least `clear` above its tape. A longer flight between the same points always passes higher.
 */
export function flightTime(from: Vec3, to: Vec3, minT: number, clear: number): number {
  if (from.z * to.z >= 0) return minT;
  const crossX = from.x + ((to.x - from.x) * from.z) / (from.z - to.z);
  const need = netHeightAt(crossX) + BALL.radius + clear;
  if (heightOverNet(from, to, minT)! >= need) return minT;
  let lo = minT;
  let hi = MAX_FLIGHT_S;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (heightOverNet(from, to, mid)! >= need) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The ground target a Shot of this kind will really go for: inside the court, at a depth that suits it. */
export function clampTarget(kind: RallyShot, target: Vec2, side: -1 | 1): Vec2 {
  const { minDepth, maxDepth } = SHOT[kind];
  const maxX = COURT.width / 2 - SHOT.sideMargin;
  return { x: clamp(target.x, -maxX, maxX), z: -side * clamp(-side * target.z, minDepth, maxDepth) };
}

export interface Launch {
  vel: Vec3;
  /** Spin (rad/s), world axes. */
  spin: Vec3;
  /** The ball's restitution until the next hit. */
  bounce: number;
  /** Where the ball should first land. */
  landing: Vec2;
}

/**
 * How a Shot leaves the racket. `from` is the ball at the hit, `target` the ground point the
 * player pointed at, `side` the z-sign of their half. `tClosest` is the swing's time to closest
 * approach (0 = perfect): beyond the perfect window the Shot misses its target by its severity,
 * turned to one side and short (early) or long (late). A `hot` Shot is HEAT.power faster. Pure.
 */
export function launchShot(
  kind: RallyShot,
  from: Vec3,
  target: Vec2,
  side: -1 | 1,
  tClosest = 0,
  hot = false,
): Launch {
  const off = SHOT.offTiming;
  const severity = offTimingSeverity(tClosest);
  const early = tClosest > 0;
  const aim = clampTarget(kind, target, side);
  // Turn and stretch the line to the target. With x' = x·cos a - z·sin a, early turns by +a and late by -a.
  const a = ((early ? off.aimErrorDeg : -off.aimErrorDeg) * severity * Math.PI) / 180;
  const range = 1 + (early ? -off.short : off.long) * severity;
  const dx = (aim.x - from.x) * range;
  const dz = (aim.z - from.z) * range;
  const landing = {
    x: from.x + dx * Math.cos(a) - dz * Math.sin(a),
    z: from.z + dx * Math.sin(a) + dz * Math.cos(a),
  };
  const to = { x: landing.x, y: BALL.radius, z: landing.z };
  const minT = kind === "lob" ? lobTime(from.y) : timeAtSpeed(from, to, SHOT[kind].speed * (hot ? HEAT.power : 1));
  const sloppy = kind === "drop" ? SHOT.drop.sitUp : -off.net;
  const clear = hot ? HEAT.clear : SHOT[kind].clear;
  const t = flightTime(from, to, minT, clear + sloppy * severity);
  const bounce = bounceOf(kind, severity, hot);
  return { vel: velocityTo(from, to, t), spin: spinFor(kind, from, to), bounce, landing };
}

/** The ball's restitution after a Shot: a Drop dies unless mistimed, a Smash stays low unless hot. */
function bounceOf(kind: RallyShot, severity: number, hot: boolean): number {
  if (kind === "drop") return SHOT.drop.bounce + (BALL.restitution - SHOT.drop.bounce) * severity;
  if (kind === "smash") return hot ? SHOT.smash.hotBounce : SHOT.smash.bounce;
  return BALL.restitution;
}

/** Seconds from `from` to `to` for a ball struck at `speed` along the straight line between them. */
function timeAtSpeed(from: Vec3, to: Vec3, speed: number): number {
  const dist = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  return Math.max(TICK_DT, Math.min(1.5, timeToCover(dist, speed)));
}

/** Seconds a Lob struck at height y is in the air: up to SHOT.lob.apex, then down. */
function lobTime(y: number): number {
  const { apex } = SHOT.lob;
  return Math.sqrt((2 * Math.max(0.5, apex - y)) / GRAVITY) + Math.sqrt((2 * apex) / GRAVITY);
}

/** A Drop spins backwards about the horizontal axis across its flight; the other Shots are struck flat. */
function spinFor(kind: ShotKind, from: Vec3, to: Vec3): Vec3 {
  const len = Math.hypot(to.x - from.x, to.z - from.z);
  if (kind !== "drop" || len < 1e-6) return { x: 0, y: 0, z: 0 };
  // Rolling forward along d spins about up × d = (d.z, 0, -d.x): backspin is its opposite.
  const w = SHOT.drop.backspin / len;
  return { x: -(to.z - from.z) * w, y: 0, z: (to.x - from.x) * w };
}

/** Launch velocity of a serve struck at `from` to land on `landing`. */
export function launchServe(from: Vec3, landing: Vec2): Vec3 {
  const to = { x: landing.x, y: BALL.radius, z: landing.z };
  const t = flightTime(from, to, timeAtSpeed(from, to, SHOT.serve.speed), SHOT.serve.clear);
  return velocityTo(from, to, t);
}

/** Toss height above SERVE.height at t seconds after the toss starts (kinematic). */
export function tossOffset(t: number): number {
  return TOSS.vy * t - 0.5 * GRAVITY * t * t;
}

/** Seconds from toss start to apex. */
export function tossApex(): number {
  return TOSS.vy / GRAVITY;
}

/** Serve Timing from strike time t (s after toss start). */
export function serveTiming(t: number): Timing {
  const d = t - tossApex();
  if (Math.abs(d) <= TOSS.perfectWindowS) return "perfect";
  return d > 0 ? "late" : "early";
}


/**
 * Where a struck serve should land. The aim point is clamped TOSS.boxMargin inside the box; beyond the
 * perfect window the depth |z| shifts by depthPerSecond × (|t - apex| - window), longer if late,
 * shorter if early. x keeps the clamped aim. The result is not clamped back into the box.
 */
export function serveTarget(aimPoint: Vec2, box: ServiceBox, t: number): Vec2 {
  const margin = TOSS.boxMargin;
  const x = clamp(aimPoint.x, box.xMin + margin, box.xMax - margin);
  let depth = clamp(Math.abs(aimPoint.z), box.zNear + margin, box.zFar - margin);
  const d = t - tossApex();
  const excess = Math.abs(d) - TOSS.perfectWindowS;
  if (excess > 0) depth += (d > 0 ? 1 : -1) * TOSS.depthPerSecond * excess;
  return { x, z: box.side * depth };
}
