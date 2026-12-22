/**
 * Footwork. The legs move as real ones do (`locomotion`); this puts them on the turf. A foot is
 * either planted, the ball of the foot frozen where it landed so that it can never skate, or
 * swinging: it follows the measured path, bent so that it starts where the foot really left the
 * ground and lands where the body will need it. The same rule covers starts, stops, turns and
 * runs in any direction.
 *
 * Works on the ground plane in world coordinates. No Three.js scene, no allocation per step.
 */
import { Locomotion } from "./locomotion.js";

export interface Foot {
  /** The ball of the foot on the ground plane (world, m), and its height over where it stands. */
  x: number;
  z: number;
  lift: number;
  /** Which way the foot's frame points (world rad); `turn` (a rotation vector) is on top of it. */
  yaw: number;
  readonly turn: Float64Array;
  /** Bend of the toes against the foot (rad): negative is toes up. */
  toe: number;
  /** Which way the front of the thigh looks, in the frame of `yaw`. */
  readonly knee: Float64Array;
  planted: boolean;
}

/** Where the body is and what it does this step. */
export interface GaitInput {
  x: number;
  z: number;
  /** Ground velocity (m/s, world). */
  vx: number;
  vz: number;
  /** Which way the hips face (rad, 0 = +z). */
  hipYaw: number;
  /** Half the distance between the feet when standing (m). */
  halfWidth: number;
  /** Length of a leg, hip to ankle (m). */
  leg: number;
  /** How far ahead of the hips the balls of the feet are when standing (m). */
  ahead: number;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smooth = (t: number): number => t * t * (3 - 2 * t);
const ease = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);

/** Below this speed (m/s) the feet settle under the body and stop. */
const STILL = 0.55;
/** A settled foot this far (m) from where it belongs takes a step. */
const SETTLE_M = 0.15;
/** The hips turn this much (rad) over feet that stay put: eyes and hips follow the ball without a step each time. */
const SETTLE_YAW = 0.6;
/** Once stepping, it goes on until both feet are this close (m). */
const SETTLED_M = 0.08;
/** Steps on the spot: strides per second, and how much of a stride each foot is down. */
const SETTLE_RATE = 1.9;
const SETTLE_DUTY = 0.56;
/**
 * The furthest (m) the ball of a foot gets from the point below the hips, however the body
 * moves: at this distance a planted foot lets go, so the legs never split.
 */
export const MAX_SPLAY = 0.66;
/** The furthest ahead of the hips a foot lands (m): any further and the leg would be a brake. */
const MAX_AHEAD = 0.5;

/**
 * The fastest a foot swings over the ground (m/s), standing and for every m/s of the run. A step
 * cut short by a stop or a dash lands where it got to, and the next one makes up for it.
 */
const SWING_SPEED = 7;
const SWING_PER_SPEED = 1.7;

const newFoot = (): Foot => ({ x: 0, z: 0, lift: 0, yaw: 0, turn: new Float64Array(3), toe: 0, knee: new Float64Array([0, 0, 1]), planted: true });

/** What a foot carries over from one part of its stride into the next, faded out as it goes. */
interface Carry {
  /** The phase its swing began at, and the foot's phase a step ago. */
  phase: number;
  last: number;
  /** Where in the measured swing it began (a foot that must hurry skips the wind-up). */
  from: number;
  x: number;
  z: number;
  lift: number;
  yaw: number;
  turn: Float64Array;
  toe: number;
}
const newCarry = (): Carry => ({ phase: 0, last: 0, from: 0, x: 0, z: 0, lift: 0, yaw: 0, turn: new Float64Array(3), toe: 0 });

export class Gait {
  readonly left = newFoot();
  readonly right = newFoot();
  readonly loco = new Locomotion();
  /** Stride phase, 0 to 1: the left foot lands at 0. */
  phase = 0;
  /** 0 standing to 1 at a full run, smoothed. */
  run = 0;
  /** How much the body moves with the stride: 0 standing, 1 from a walk up. */
  stir = 0;
  private carry: [Carry, Carry] = [newCarry(), newCarry()];
  private moving = false;
  /** Feet that still stand where they stood when the player set off: the first waits for the second to land. */
  private waits = -1;
  /** The foot stepping out in a lunge (-1: none), where to, and how far into the step it is (s). */
  private lead = -1;
  private toX = 0;
  private toZ = 0;
  private stepT = 0;
  private stepS = 0.1;
  /** The velocity steps are laid out for: a dash or a turn bends a step under way, it does not break it. */
  private vx = 0;
  private vz = 0;
  private quiet = 0;
  private went = false;
  /** Just now it stopped or set off. */
  private turned = false;
  /** Which way the feet stand when the player does (rad). */
  private stance = 0;
  private ready = false;

  /** Stand both feet under the body at once (first frame, teleport). */
  reset(g: GaitInput): void {
    this.run = this.stir = this.vx = this.vz = 0;
    this.moving = false;
    this.waits = this.lead = -1;
    this.phase = 0;
    this.stance = g.hipYaw;
    this.ready = true;
    for (const i of FEET) {
      const f = i === 0 ? this.left : this.right;
      this.home(g, i);
      f.x = hx;
      f.z = hz;
      f.yaw = g.hipYaw;
      f.lift = f.toe = 0;
      f.turn.fill(0);
      f.knee[0] = f.knee[1] = 0;
      f.knee[2] = 1;
      f.planted = true;
      this.keep(f, i, 0);
    }
  }

  step(g: GaitInput, dt: number): void {
    if (!this.ready) this.reset(g);
    const speed = Math.hypot(g.vx, g.vz);
    const going = speed > STILL;
    if (this.lead >= 0) {
      this.lunging(g, dt);
      return;
    }
    const kv = ease(20, dt);
    this.vx += (g.vx - this.vx) * kv;
    this.vz += (g.vz - this.vz) * kv;
    this.run += (clamp((speed - 0.8) / 4.5, 0, 1) - this.run) * ease(9, dt);
    this.stir += (smooth(clamp((speed - 0.3) / 1.1, 0, 1)) - this.stir) * ease(speed > 1 ? 12 : 7, dt);

    const way = going ? wrap(Math.atan2(g.vx, g.vz) - g.hipYaw) : 0;
    if (going) this.loco.aim(speed / g.leg, way, this.moving ? ease(13, dt) : 1);

    if (going || Math.abs(wrap(g.hipYaw - this.stance)) > SETTLE_YAW) this.stance = g.hipYaw;
    this.quiet = this.offHome(g) ? this.quiet + dt : 0;
    // Set off; or, just stopped with both feet down, step back under the body at once.
    if ((!this.moving && (going || this.quiet > 0.06)) || (this.went && !going && this.left.planted && this.right.planted)) {
      this.moving = true;
      this.setOff(g, speed);
    }
    this.turned = this.went !== going;
    this.went = going;
    if (!this.moving) {
      for (const i of FEET) this.stand(i === 0 ? this.left : this.right, i, dt);
      return;
    }
    const { loco } = this;
    const rate = going ? loco.rate : SETTLE_RATE;
    this.phase = (this.phase + rate * dt) % 1;
    const offset = going ? loco.offset : 0.5;
    for (const i of FEET) {
      const phase = i === 0 ? this.phase : (this.phase - offset + 1) % 1;
      this.foot(i === 0 ? this.left : this.right, i, phase, g, speed, way, rate, dt);
    }
    if (!going && this.left.planted && this.right.planted && !this.offHome(g, SETTLED_M)) this.moving = false;
  }

  /**
   * Reach for a ball: one long step that puts a foot at (x, z) in `inS` seconds, while the other
   * stays behind and pushes. Called again with a better spot it bends the step. It holds until `recover`.
   */
  lunge(g: GaitInput, x: number, z: number, inS: number): void {
    if (this.lead < 0) {
      // The foot on that side steps; straight ahead, the one already on its way.
      const side = (x - g.x) * Math.cos(g.hipYaw) - (z - g.z) * Math.sin(g.hipYaw);
      const go = Math.hypot(x - g.x, z - g.z);
      this.lead = Math.abs(side) > 0.35 * go ? (side > 0 ? 0 : 1) : !this.right.planted && this.left.planted ? 1 : !this.left.planted && this.right.planted ? 0 : 1;
      const f = this.lead === 0 ? this.left : this.right;
      this.keep(f, this.lead as 0 | 1, 0, 0, 0, 0, 0);
      this.stepT = 0;
      this.stepS = Math.max(inS, 0.05);
      f.planted = false;
      const back = this.lead === 0 ? this.right : this.left;
      back.planted = true;
    } else if (this.stepT < this.stepS) this.stepS = Math.max(this.stepT + inS, 0.05);
    this.toX = x;
    this.toZ = z;
  }

  /** The reach is over: the front foot pushes the body back into its normal steps. */
  recover(g: GaitInput): void {
    if (this.lead < 0) return;
    const lead = this.lead as 0 | 1;
    this.lead = -1;
    this.left.planted = this.right.planted = true;
    this.moving = true;
    this.went = false;
    this.phase = (Math.max(this.loco.duty[lead], 0.45) + (lead === 0 ? 0 : 0.5)) % 1;
    this.waits = lead === 0 ? 1 : 0;
    this.carry[0].last = this.phase;
    this.carry[1].last = (this.phase + 0.5) % 1;
    this.vx = g.vx;
    this.vz = g.vz;
  }

  private lunging(g: GaitInput, dt: number): void {
    const lead = this.lead as 0 | 1;
    const f = lead === 0 ? this.left : this.right;
    const back = lead === 0 ? this.right : this.left;
    const c = this.carry[lead];
    const way = clamp(wrap(Math.atan2(this.toX - g.x, this.toZ - g.z) - g.hipYaw), -1.3, 1.3);
    this.run += (0 - this.run) * ease(6, dt);
    this.stir += (0 - this.stir) * ease(10, dt);
    this.stepT += dt;
    const k = ease(26, dt);
    if (!f.planted) {
      const u = clamp(this.stepT / this.stepS, 0, 1);
      const go = smooth(u);
      // `keep` stored where the foot was: carry it from there to the spot.
      f.x = lerp(c.x, this.toX, go);
      f.z = lerp(c.z, this.toZ, go);
      f.yaw = c.yaw + wrap(g.hipYaw + way * 0.6 - c.yaw) * go;
      const arc = Math.sin(Math.PI * u);
      f.lift = c.lift * (1 - go) + arc * 0.07;
      // Heel first.
      const pitch = lerp(0.35, -0.3, smooth(clamp(u * 1.6, 0, 1)));
      f.turn[0]! += (pitch - f.turn[0]!) * k;
      if (u >= 1) f.planted = true;
    } else {
      f.lift -= f.lift * k;
      f.turn[0]! -= f.turn[0]! * k;
    }
    f.toe -= f.toe * k;
    // The other stays where it is, up on its toes; a long reach drags it along.
    let dx = back.x - g.x;
    let dz = back.z - g.z;
    const off = Math.hypot(dx, dz);
    if (off > MAX_SPLAY) {
      dx *= MAX_SPLAY / off;
      dz *= MAX_SPLAY / off;
      back.x = g.x + dx;
      back.z = g.z + dz;
      back.planted = false;
    } else back.planted = true;
    const heel = smooth(clamp((off - 0.2) / 0.45, 0, 1)) * 0.95;
    back.lift -= back.lift * k;
    back.turn[0]! += (heel - back.turn[0]!) * k;
    back.toe += (-heel * 0.7 - back.toe) * k;
    for (const i of FEET) {
      const q = i === 0 ? this.left : this.right;
      for (let n = 1; n < 3; n++) q.turn[n]! -= q.turn[n]! * k;
      for (let n = 0; n < 3; n++) q.knee[n]! += ((n === 2 ? 1 : 0) - q.knee[n]!) * k;
    }
  }

  /** Which foot goes first, and how soon: the one trailing the movement, and the faster the start the sooner it lands. */
  private setOff(g: GaitInput, speed: number): void {
    const { loco } = this;
    let first: 0 | 1;
    if (speed > STILL) {
      const l = (this.left.x - g.x) * g.vx + (this.left.z - g.z) * g.vz;
      const r = (this.right.x - g.x) * g.vx + (this.right.z - g.z) * g.vz;
      // Sideways the leading foot steps out; otherwise the one left behind swings through.
      const lead = Math.abs(Math.sin(Math.atan2(g.vx, g.vz) - g.hipYaw)) > 0.8;
      first = l <= r !== lead ? 0 : 1;
    } else {
      first = this.homeError(g, 0) >= this.homeError(g, 1) ? 0 : 1;
    }
    const duty = speed > STILL ? loco.duty[first] : SETTLE_DUTY;
    const own = speed > STILL ? Math.max(duty, 1 - 0.2 * loco.rate) : duty;
    this.phase = (own + (first === 0 ? 0 : speed > STILL ? loco.offset : 0.5)) % 1;
    this.waits = first === 0 ? 1 : 0;
  }

  /** Remember how far the foot is from the measured path `(x, z, yaw)` and pose it is about to follow. */
  private keep(f: Foot, i: 0 | 1, phase: number, from = 0, x = f.x, z = f.z, yaw = f.yaw, t: Float64Array | null = null): void {
    const c = this.carry[i];
    c.phase = phase;
    c.from = from;
    c.x = f.x - x;
    c.z = f.z - z;
    c.yaw = wrap(f.yaw - yaw);
    c.lift = f.lift - (t ? t[2]! : 0);
    c.toe = f.toe - (t ? t[6]! : 0);
    for (let k = 0; k < 3; k++) c.turn[k] = f.turn[k]! - (t ? t[3 + k]! : 0);
  }

  private foot(f: Foot, i: 0 | 1, phase: number, g: GaitInput, speed: number, way: number, rate: number, dt: number): void {
    const { loco } = this;
    const c = this.carry[i];
    const going = speed > STILL;
    const duty = going ? loco.duty[i] : SETTLE_DUTY;
    const other = i === 0 ? this.right : this.left;
    if (this.waits === (i === 0 ? 1 : 0) && f.planted && phase < duty) this.waits = -1;

    const stretched = Math.hypot(f.x - g.x, f.z - g.z) > MAX_SPLAY;
    // The blend shifts the right foot's phase a little: just down is not about to land again.
    if (f.planted && c.last < 0.1 && phase > 0.9) phase = 0;
    // Down once the stride comes round again; up at the end of the stance, or as soon as the body has left the foot behind.
    const landed = f.planted || c.last - phase > 0.5;
    c.last = phase;
    const held = this.waits === i && !other.planted;
    if (landed && (phase < duty || held) && !stretched) {
      if (!f.planted) {
        f.planted = true;
        if (this.waits >= 0 && this.waits !== i) this.waits = -1;
        this.keep(f, i, phase, 0, f.x, f.z, f.yaw, going ? this.scaled(i, "stance", 0) : null);
      }
      if (going) this.pose(f, c, this.scaled(i, "stance", held ? 0.75 : phase / duty), dt, 1);
      else this.stand(f, i, dt);
      return;
    }
    if (landed) {
      // Nothing to correct: a settling foot stays where it is.
      if (!going && this.homeError(g, i) < SETTLED_M * 0.8) {
        f.planted = true;
        this.stand(f, i, dt);
        return;
      }
      if (this.waits === i) this.waits = -1;
      f.planted = false;
      const from = going ? clamp((phase - duty) / (1 - duty), 0, 0.6) : 0;
      this.path(g, i, "swing", from, going, way, rate);
      this.keep(f, i, phase, from, tx, tz, tyaw, loco.foot);
    }
    let u = clamp((phase - c.phase) / Math.max(1e-3, 1 - c.phase), 0, 1);
    if (this.turned && !landed) {
      // Stopping or setting off with this foot in the air: it goes on from where it is to its new place.
      const from = c.from + (1 - c.from) * u;
      this.path(g, i, "swing", from, going, way, rate);
      this.keep(f, i, Math.min(phase, 0.98), from, tx, tz, tyaw, loco.foot);
      u = 0;
    }
    this.path(g, i, "swing", c.from + (1 - c.from) * u, going, way, rate);
    const left = 1 - smooth(u);
    const dx = tx + c.x * left - f.x;
    const dz = tz + c.z * left - f.z;
    const most = Math.min(1, ((SWING_SPEED + SWING_PER_SPEED * Math.hypot(this.vx, this.vz)) * dt) / Math.max(1e-6, Math.hypot(dx, dz)));
    f.x += dx * most;
    f.z += dz * most;
    f.yaw = tyaw + c.yaw * left;
    const off = Math.hypot(f.x - g.x, f.z - g.z);
    if (off > MAX_SPLAY) {
      f.x = g.x + ((f.x - g.x) * MAX_SPLAY) / off;
      f.z = g.z + ((f.z - g.z) * MAX_SPLAY) / off;
    }
    this.pose(f, c, loco.foot, dt, left);
  }

  /** The measured pose at `u`, its lift in metres, into `loco.foot`. */
  private scaled(i: 0 | 1, part: "stance" | "swing", u: number): Float64Array {
    const t = this.loco.track(i, part, u);
    t[2]! *= this.legM;
    return t;
  }
  private legM = 0.79;

  /** Where the measured path has the foot at `u` of a part of the stride: into tx, tz, tyaw and `loco.foot`. */
  private path(g: GaitInput, i: 0 | 1, part: "stance" | "swing", u: number, going: boolean, way: number, rate: number): void {
    const { loco } = this;
    this.legM = g.leg;
    const t = this.scaled(i, part, u);
    this.home(g, i);
    tyaw = g.hipYaw;
    if (!going) {
      tyaw = this.stance;
      // A small step on the spot: the foot is picked up, moved and put down.
      const arc = Math.sin(Math.PI * u);
      t.fill(0);
      t[2] = arc * 0.045;
      t[3] = arc * lerp(0.4, 0.1, u);
      t[9] = 1;
      tx = hx;
      tz = hz;
      return;
    }
    const speed = Math.max(1e-3, Math.hypot(this.vx, this.vz));
    // From standing to a full step as the player gets going.
    const full = clamp(speed / 1.1, 0, 1);
    const c = Math.cos(g.hipYaw);
    const s = Math.sin(g.hipYaw);
    const mx = loco.cx[i] * g.leg;
    const mz = loco.cz[i] * g.leg;
    const x = lerp(hx, g.x + mx * c + mz * s, full);
    const z = lerp(hz, g.z - mx * s + mz * c, full);
    // The path is as long as the ground that passes under the foot while it is down.
    const lands = loco.lands[i];
    const want = (speed * loco.duty[i]) / rate;
    const ahead = mz * Math.cos(way) + mx * Math.sin(way);
    let k = want / ((lands - loco.leaves[i]) * g.leg);
    k = Math.min(k, (MAX_AHEAD - ahead) / (lands * g.leg)) * g.leg;
    const [vx, vz] = [this.vx / speed, this.vz / speed];
    const across = t[1]! * g.leg * full;
    tx = x + vx * t[0]! * k + vz * across;
    tz = z + vz * t[0]! * k - vx * across;
    // Running a little off straight, the feet point between the hips and the way.
    tyaw = g.hipYaw + clamp(wrap(Math.atan2(this.vx, this.vz) - g.hipYaw), -0.8, 0.8) * 0.6 * loco.ahead * full;
    if (full < 1) {
      for (let n = 2; n < 7; n++) t[n]! *= full;
    }
  }

  /** Follow the measured pose `t`, plus what is `left` of the carried difference. */
  private pose(f: Foot, c: Carry, t: Float64Array, dt: number, left: number): void {
    if (f.planted) {
      // On the ground the difference fades with time instead.
      left = 1;
      const k = 1 - ease(22, dt);
      c.lift *= k;
      c.toe *= k;
      for (let n = 0; n < 3; n++) c.turn[n]! *= k;
    }
    f.lift = Math.max(0, t[2]! + c.lift * left);
    f.toe = t[6]! + c.toe * left;
    for (let n = 0; n < 3; n++) f.turn[n] = t[3 + n]! + c.turn[n]! * left;
    const k = ease(28, dt);
    for (let n = 0; n < 3; n++) f.knee[n]! += (t[7 + n]! - f.knee[n]!) * k;
  }

  /** Flat on the ground. */
  private stand(f: Foot, i: 0 | 1, dt: number): void {
    const k = ease(14, dt);
    f.lift -= f.lift * k;
    f.toe -= f.toe * k;
    for (let n = 0; n < 3; n++) {
      f.turn[n]! -= f.turn[n]! * k;
      f.knee[n]! += ((n === 2 ? 1 : 0) - f.knee[n]!) * k;
    }
    this.keep(f, i, 0);
  }

  private home(g: GaitInput, i: 0 | 1): void {
    // The left foot is on +x when facing +z.
    const s = i === 0 ? g.halfWidth : -g.halfWidth;
    const c = Math.cos(this.stance);
    const n = Math.sin(this.stance);
    hx = g.x + c * s + n * g.ahead;
    hz = g.z - n * s + c * g.ahead;
  }

  private homeError(g: GaitInput, i: 0 | 1): number {
    this.home(g, i);
    const f = i === 0 ? this.left : this.right;
    return Math.max(Math.hypot(f.x - hx, f.z - hz), Math.abs(wrap(this.stance - f.yaw)) > SETTLE_YAW ? SETTLE_M * 1.01 : 0);
  }

  private offHome(g: GaitInput, by = SETTLE_M): boolean {
    return this.homeError(g, 0) > by || this.homeError(g, 1) > by;
  }
}

const FEET = [0, 1] as const;
/** Results of `home` and `path`, reused. */
let hx = 0;
let hz = 0;
let tx = 0;
let tz = 0;
let tyaw = 0;

/** Wrap an angle to (-π, π]. */
export function wrap(a: number): number {
  let d = a % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}
