/**
 * Where the ball is going: the physics world's flight and bounces, simplified enough to look a
 * few seconds ahead for next to nothing. Bots read it to choose where to meet the ball. It only
 * predicts; the ball itself always follows the server's physics.
 */
import { BALL, COURT, FLOOR, GLASS, GRAVITY, MESH, TICK_DT } from "./constants.js";
import { netHeightAt, surfaceAt } from "./court.js";
import type { Vec3 } from "./messages.js";

/** A moving ball: position, velocity and spin (rad/s), world axes. */
export interface BallMotion {
  pos: Vec3;
  vel: Vec3;
  spin: Vec3;
  /** Its restitution; BALL.restitution unless a Drop has deadened it. */
  bounce?: number;
}

/** The ball at one moment of a forecast. */
export interface FlightSample {
  /** Seconds from the start of the forecast. */
  t: number;
  pos: Vec3;
  vel: Vec3;
  /** Floor bounces so far. */
  bounces: number;
  /** The cage has been touched. */
  offWall: boolean;
}

interface Surface {
  restitution: number;
  friction: number;
}

const KEEP = 1 / (1 + BALL.linearDamping * TICK_DT);
const HALF_W = COURT.width / 2 - BALL.radius;
const HALF_L = COURT.length / 2 - BALL.radius;

/**
 * Bounce off a plane whose inward normal is `sign` along `axis`. The surface's grip acts on the
 * ball's skin, so it trades sliding speed for spin, up to rolling (a solid ball keeps 5/7 of its speed).
 */
function bounce(b: BallMotion, axis: "x" | "y" | "z", sign: number, s: Surface): void {
  const into = -b.vel[axis] * sign;
  if (into <= 0) return;
  const e = (s.restitution + (b.bounce ?? BALL.restitution)) / 2;
  const mu = (s.friction + BALL.friction) / 2;
  b.vel[axis] = e * into * sign;
  // Skin velocity at the contact: v + ω × (-r·n), along the surface.
  const r = BALL.radius;
  const n = { x: 0, y: 0, z: 0 };
  n[axis] = sign;
  const { vel: v, spin: w } = b;
  const slip = {
    x: axis === "x" ? 0 : v.x - r * (w.y * n.z - w.z * n.y),
    y: axis === "y" ? 0 : v.y - r * (w.z * n.x - w.x * n.z),
    z: axis === "z" ? 0 : v.z - r * (w.x * n.y - w.y * n.x),
  };
  const speed = Math.hypot(slip.x, slip.y, slip.z);
  if (speed < 1e-6) return;
  const dv = Math.min(mu * (1 + e) * into, (2 / 7) * speed);
  const j = { x: (-slip.x / speed) * dv, y: (-slip.y / speed) * dv, z: (-slip.z / speed) * dv };
  v.x += j.x;
  v.y += j.y;
  v.z += j.z;
  // Torque of that push at -r·n, over the inertia of a solid ball (2/5 m r²).
  const k = 5 / (2 * r);
  w.x -= k * (n.y * j.z - n.z * j.y);
  w.y -= k * (n.z * j.x - n.x * j.z);
  w.z -= k * (n.x * j.y - n.y * j.x);
}

/**
 * The ball's path from `ball` (which may have bounced, or touched the cage, already), one sample per tick, for up to `maxS` seconds. It ends early at the
 * second bounce, over the top of the cage, or in the net: play is over there, or beyond guessing.
 */
export function forecast(ball: BallMotion, maxS = 3.5, bounced = 0, touchedWall = false): FlightSample[] {
  const b: BallMotion = { pos: { ...ball.pos }, vel: { ...ball.vel }, spin: { ...ball.spin }, bounce: ball.bounce ?? BALL.restitution };
  const { pos: p, vel: v } = b;
  const out: FlightSample[] = [];
  let bounces = bounced;
  let offWall = touchedWall;
  for (let t = TICK_DT; t <= maxS; t += TICK_DT) {
    const z0 = p.z;
    v.x *= KEEP;
    v.y = (v.y - GRAVITY * TICK_DT) * KEEP;
    v.z *= KEEP;
    p.x += v.x * TICK_DT;
    p.y += v.y * TICK_DT;
    p.z += v.z * TICK_DT;
    if (z0 * p.z < 0 && p.y < netHeightAt(p.x) + BALL.radius) return out;
    if (p.y < BALL.radius) {
      p.y = BALL.radius;
      bounce(b, "y", 1, FLOOR);
      bounces++;
    }
    for (const [axis, half] of [["x", HALF_W], ["z", HALF_L]] as const) {
      if (Math.abs(p[axis]) <= half) continue;
      const material = surfaceAt(p.x, p.y, p.z);
      if (material === null) return out;
      const sign = p[axis] > 0 ? -1 : 1;
      p[axis] = -sign * half;
      bounce(b, axis, sign, material === "glass" ? GLASS : MESH);
      offWall = true;
    }
    out.push({ t, pos: { ...p }, vel: { ...v }, bounces, offWall });
    if (bounces >= 2) return out;
  }
  return out;
}
