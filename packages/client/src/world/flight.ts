/**
 * Where the ball is going: a small, allocation-free stand-in for the server's physics, run on
 * the ball of one snapshot. It feeds the landing marker and the hit clock, so it only has to be
 * right for the next bounce, the wall after it and the bounce after that. `flight.test.ts`
 * holds it to the real `PhysicsWorld`.
 */
import { BALL, COURT, FLOOR, GLASS, GRAVITY, MESH, TICK_DT, cageTopAt, netHeightAt, surfaceAt, type Vec3 } from "@padel/shared";

const HALF_W = COURT.width / 2;
const HALF_L = COURT.length / 2;
/** Three seconds covers a high Lob, its bounce and the rebound off the glass. */
const MAX_STEPS = 180;

/** A predicted contact, `t` seconds after the state given to `predict`. */
export interface FlightMark {
  t: number;
  x: number;
  y: number;
  z: number;
}

const mark = (): FlightMark => ({ t: -1, x: 0, y: 0, z: 0 });

export class Flight {
  /** Ball centre every TICK_DT, xyz; sample 0 is the state given to `predict`. */
  readonly path = new Float32Array((MAX_STEPS + 1) * 3);
  /** Samples in `path`; 0 before the first prediction. */
  count = 0;
  /** The first floor bounce, the wall it then meets and the second bounce; t < 0 when there is none. */
  readonly bounce = mark();
  readonly wall = mark();
  readonly second = mark();
  /** The ball meets a wall before the floor, the net, or leaves over the cage. */
  wallFirst = false;
  hitsNet = false;
  leaves = false;

  private wx = 0;
  private wy = 0;
  private wz = 0;

  /**
   * Fly the ball from `pos` at `vel` until its second bounce (or it leaves). `spin` is how fast
   * it turns forward along its flight (rad/s): 0 as struck, negative for a Drop's backspin, and
   * "rolling" once it has bounced.
   */
  predict(pos: Readonly<Vec3>, vel: Readonly<Vec3>, spin: number | "rolling"): void {
    let { x, y, z } = pos;
    let { x: vx, y: vy, z: vz } = vel;
    const r = BALL.radius;
    const turn = spin === "rolling" ? 1 / r : spin / Math.max(1e-6, Math.hypot(vx, vz));
    this.wx = vz * turn;
    this.wy = 0;
    this.wz = -vx * turn;
    this.bounce.t = this.wall.t = this.second.t = -1;
    this.wallFirst = this.hitsNet = this.leaves = false;
    const p = this.path;
    p[0] = x;
    p[1] = y;
    p[2] = z;
    let n = 1;
    const keep = 1 / (1 + BALL.linearDamping * TICK_DT);
    for (let i = 1; i <= MAX_STEPS; i++) {
      vy -= GRAVITY * TICK_DT;
      vx *= keep;
      vy *= keep;
      vz *= keep;
      const z0 = z;
      x += vx * TICK_DT;
      y += vy * TICK_DT;
      z += vz * TICK_DT;
      const t = i * TICK_DT;

      if (z0 * z < 0 && y < netHeightAt(x) + r) {
        this.hitsNet = true;
        break;
      }
      const outX = Math.abs(x) > HALF_W - r;
      const outZ = Math.abs(z) > HALF_L - r;
      if (outX || outZ) {
        if (y > cageTopAt(x, z)) {
          this.leaves = true;
        } else {
          const glass = surfaceAt(x, Math.max(0, y), z) !== "mesh";
          if (this.bounce.t < 0) this.wallFirst = true;
          if (this.wall.t < 0) set(this.wall, t, x, y, z);
          const m = glass ? GLASS : MESH;
          const e = (m.restitution + BALL.restitution) / 2;
          const mu = (m.friction + BALL.friction) / 2;
          if (outX) {
            const s = Math.sign(x);
            x = s * (HALF_W - r);
            if (vx * s > 0) {
              const vn = Math.abs(vx);
              vx *= -e;
              // Slip at the contact point (s·r along x): v + ω × R.
              const uy = vy + this.wz * s * r;
              const uz = vz - this.wy * s * r;
              const k = grip(uy, uz, mu * (1 + e) * vn);
              vy -= k * uy;
              vz -= k * uz;
              this.wz -= ((2.5 * k) / r) * s * uy;
              this.wy += ((2.5 * k) / r) * s * uz;
            }
          }
          if (outZ) {
            const s = Math.sign(z);
            z = s * (HALF_L - r);
            if (vz * s > 0) {
              const vn = Math.abs(vz);
              vz *= -e;
              const ux = vx + this.wy * s * r;
              const uy = vy - this.wx * s * r;
              const k = grip(ux, uy, mu * (1 + e) * vn);
              vx -= k * ux;
              vy -= k * uy;
              this.wy -= ((2.5 * k) / r) * s * ux;
              this.wx += ((2.5 * k) / r) * s * uy;
            }
          }
        }
      }
      if (y < r && vy < 0 && !this.leaves) {
        y = r;
        const e = (FLOOR.restitution + BALL.restitution) / 2;
        const mu = (FLOOR.friction + BALL.friction) / 2;
        const vn = -vy;
        vy = e * vn;
        // Contact point at (0, -r, 0).
        const ux = vx + this.wz * r;
        const uz = vz - this.wx * r;
        const k = grip(ux, uz, mu * (1 + e) * vn);
        vx -= k * ux;
        vz -= k * uz;
        this.wz -= ((2.5 * k) / r) * ux;
        this.wx += ((2.5 * k) / r) * uz;
        if (this.bounce.t < 0) set(this.bounce, t, x, y, z);
        else set(this.second, t, x, y, z);
      }
      p[n * 3] = x;
      p[n * 3 + 1] = y;
      p[n * 3 + 2] = z;
      n++;
      if (this.second.t >= 0 || y < -1) break;
    }
    this.count = n;
  }

  /**
   * Seconds from the start of the path until the ball is next closest to the racket point
   * (px, py, pz), no earlier than `from`, and within `reach`; -1 when it never comes that close.
   * This is the moment the server judges a swing against: `timeToClosest` = 0.
   */
  closest(px: number, py: number, pz: number, from: number, reach: number): number {
    const p = this.path;
    const d2 = (i: number) => (p[i * 3]! - px) ** 2 + (p[i * 3 + 1]! - py) ** 2 + (p[i * 3 + 2]! - pz) ** 2;
    const reach2 = reach * reach;
    for (let i = Math.max(1, Math.floor(from / TICK_DT)); i < this.count - 1; i++) {
      const a = d2(i - 1);
      const b = d2(i);
      const c = d2(i + 1);
      if (b > a || b > c || b > reach2) continue;
      // Refine between samples with a parabola.
      const curve = a - 2 * b + c;
      const t = (i + (curve > 1e-9 ? (0.5 * (a - c)) / curve : 0)) * TICK_DT;
      if (t >= from) return t;
    }
    return -1;
  }
}

function set(m: FlightMark, t: number, x: number, y: number, z: number): void {
  m.t = t;
  m.x = x;
  m.y = y;
  m.z = z;
}

/** Share of the slip (ua, ub) a contact removes: up to full grip (2/7 for a solid ball), capped by friction. */
function grip(ua: number, ub: number, maxImpulse: number): number {
  const u = Math.hypot(ua, ub);
  return u < 1e-6 ? 0 : Math.min(2 / 7, maxImpulse / u);
}
