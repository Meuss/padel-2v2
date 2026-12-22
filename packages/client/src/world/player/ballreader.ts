/**
 * Reads the ball the way a player does: where it is going, who should take it and when it can
 * be hit. The client only knows the drawn ball, so velocity comes from its last positions and
 * the flight ahead is a simple ballistic guess with bounces off the turf and the back glass. It
 * only drives anticipation (take-back, footwork, eyes), never play.
 */
import { BALL, COURT, GRAVITY, PLAYER, type Team, type Vec3 } from "@padel/shared";

/** How far ahead to look (s) and in what steps. */
const AHEAD_S = 1.25;
const STEP_S = 0.025;
const STEPS = Math.round(AHEAD_S / STEP_S);
/** A drawn ball that moves further than this (m) in one frame was placed, not hit. */
const JUMP_M = 1.6;
/** Heights (m) between which a player can meet the ball. */
const LOW_Y = 0.22;
const HIGH_Y = 2.75;

export interface Intercept {
  /** Seconds until the ball is there. */
  t: number;
  x: number;
  y: number;
  z: number;
  /** The horizontal distance (m) from the player to the ball then. */
  dist: number;
  /** The ball has not bounced yet by then. */
  volley: boolean;
}

export class BallReader {
  readonly pos: Vec3 = { x: 0, y: 1, z: 0 };
  readonly vel: Vec3 = { x: 0, y: 0, z: 0 };
  /** Seconds the ball has hung still in the air: a server is holding it. */
  heldS = 0;
  /** The ball went up from a server's hand (not merely put there, or dead). */
  tossed = false;
  /** The team that struck the ball last; null when it is dead or held. */
  lastTeam: Team | null = null;
  /** Whether the ball has bounced since it was last struck. */
  bounced = false;
  private path = Array.from({ length: STEPS + 1 }, () => ({ x: 0, y: 0, z: 0, bounces: 0 }));
  private seen = false;

  update(p: Vec3, dt: number): void {
    if (dt <= 0) return;
    const dx = p.x - this.pos.x;
    const dy = p.y - this.pos.y;
    const dz = p.z - this.pos.z;
    const moved = Math.hypot(dx, dy, dz);
    this.pos.x = p.x;
    this.pos.y = p.y;
    this.pos.z = p.z;
    if (p.y < 0.35 && this.vel.y < -0.5 && dy > 0) this.bounced = true;
    if (!this.seen || moved > JUMP_M) {
      this.seen = true;
      this.vel.x = this.vel.y = this.vel.z = 0;
    } else {
      // The drawn ball moves in straight 50 ms segments: smooth over about one of them.
      const k = Math.min(1, dt * 28);
      this.vel.x += (dx / dt - this.vel.x) * k;
      this.vel.y += (dy / dt - this.vel.y) * k;
      this.vel.z += (dz / dt - this.vel.z) * k;
    }
    // Up from a hand where it rested; one that is being placed crosses the court instead.
    if (this.heldS > 0.12) this.tossed = true;
    if (moved > 0.5) this.tossed = false;
    this.heldS = moved < 0.004 * (dt * 60) && p.y > 0.5 ? this.heldS + dt : 0;
    if (this.heldS > 0.1) this.lastTeam = null;
    this.trace();
  }

  /** The ball changes direction: `team` struck it, leaving at `v`. */
  struck(team: Team, v: Vec3 | null): void {
    this.lastTeam = team;
    this.tossed = false;
    this.bounced = false;
    if (v) {
      this.vel.x = v.x;
      this.vel.y = v.y;
      this.vel.z = v.z;
    }
    this.trace();
  }

  private trace(): void {
    let { x, y, z } = this.pos;
    let { x: vx, y: vy, z: vz } = this.vel;
    let bounces = 0;
    const wallX = COURT.width / 2 - BALL.radius;
    const wallZ = COURT.length / 2 - BALL.radius;
    for (let i = 0; i <= STEPS; i++) {
      const at = this.path[i]!;
      at.x = x;
      at.y = y;
      at.z = z;
      at.bounces = bounces;
      vy -= GRAVITY * STEP_S;
      x += vx * STEP_S;
      y += vy * STEP_S;
      z += vz * STEP_S;
      if (y < BALL.radius && vy < 0) {
        y = BALL.radius;
        vy *= -0.78;
        vx *= 0.8;
        vz *= 0.8;
        bounces++;
      }
      if (Math.abs(x) > wallX) {
        x = Math.sign(x) * wallX;
        vx *= -0.7;
      }
      if (Math.abs(z) > wallZ) {
        z = Math.sign(z) * wallZ;
        vz *= -0.7;
      }
    }
  }

  /** Where the ball will be `t` seconds from now. */
  at(t: number, out: Vec3): Vec3 {
    const p = this.path[Math.min(STEPS, Math.max(0, Math.round(t / STEP_S)))]!;
    out.x = p.x;
    out.y = p.y;
    out.z = p.z;
    return out;
  }

  /**
   * When a player at (x, z), moving at (vx, vz) on the half `side`, can best meet the ball: the
   * moment it passes closest to the racket, allowing for where the player is heading. False if
   * it never comes within `maxDist` (m).
   */
  intercept(x: number, z: number, vx: number, vz: number, side: -1 | 1, maxDist: number, out: Intercept): boolean {
    let best = Infinity;
    for (let i = 0; i <= STEPS; i++) {
      const p = this.path[i]!;
      if (p.bounces > 1) break;
      if (p.z * side < 0.1 || p.y < LOW_Y || p.y > HIGH_Y) continue;
      const t = i * STEP_S;
      const run = Math.min(t, 0.45);
      const dx = p.x - (x + vx * run);
      const dz = p.z - (z + vz * run);
      const flat = Math.hypot(dx, dz);
      if (flat > maxDist) continue;
      // Prefer the closest pass, at a comfortable height, and sooner over later.
      const cost = Math.hypot(flat, p.y - PLAYER.racketHeight) + t * 0.25;
      if (cost < best) {
        best = cost;
        out.t = t;
        out.x = p.x;
        out.y = p.y;
        out.z = p.z;
        out.dist = flat;
        out.volley = p.bounces === 0;
      }
    }
    return best < Infinity;
  }
}
