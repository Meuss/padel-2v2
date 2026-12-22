/**
 * Moves a player's body. Every frame it decides where the feet, hips, chest, eyes, racket and
 * free hand should be, from the player's ground movement, the ball, the shot being played and
 * the mood after a point, and poses the rig with IK. The legs follow strides
 * measured from motion capture (`gait`, `locomotion`, `strides`); the rest is computed.
 *
 * A stroke has three parts. The *take-back* starts as soon as the ball is seen coming. The
 * *forward swing* starts just before contact (the page learns of a shot about 100 ms before the
 * drawn ball reaches it) and passes the racket's sweet spot through the ball at that moment. The
 * *follow-through* carries on and settles back into the ready position.
 *
 * Frames: "world" is the court's; "local" is the pivot's: the feet's ground point, facing +z,
 * with the player's right at -x.
 */
import * as THREE from "three";
import { BALL, type ShotKind, type Vec3 } from "@padel/shared";
import { BallReader, type Intercept } from "./ballreader.js";
import { emotePose, type Emote, type EmotePose, EMOTE_S } from "./emotes.js";
import { Gait, wrap, type Foot } from "./gait.js";
import { basis, type Rig, type Side } from "./rig.js";
import { CARRY, chooseStroke, contactChest, stroke, type Key, type Rel, type StrokeName } from "./strokes.js";

/** From the grip to the middle of the racket's face (m). */
export const SWEET_SPOT_M = 0.3;
/** Shoulder to sweet spot with a comfortably long arm (m). */
const REACH_M = 0.83;
/** The most (m) the body leans, steps or lunges away from the player's true position to meet a ball. */
const MAX_SHIFT_M = 0.98;
/** Bending further at the waist (rad) covers what that leaves of the furthest reaches. */
const MAX_STRETCH = 0.7;
/** A reach this long (m) takes a lunge, unless the player is already running into it (m/s). */
const LUNGE_FROM_M = 0.32;
const LUNGE_BELOW = 4;
const MAX_JUMP_M = 0.62;
/** The lowest (m) the hips ever go below standing: a lunge, never a split. */
export const MAX_SINK_M = 0.2;
/** From take-off to the top of a jump (s), and the fastest rise (m/s) when it comes as a surprise. */
const JUMP_S = 0.27;
const MAX_RISE = 5;
/** The take-back starts this long before the ball arrives (s). */
const TAKE_BACK_S = 0.72;
/** Faster than anyone runs (m/s): the player is dashing. */
const DASH_SPEED = 8.2;
/** How long (s) a swing waits at the ball for a contact that is a little late. */
const MAX_WAIT_S = 0.06;
const DEG = Math.PI / 180;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (t: number): number => t * t * (3 - 2 * t);
/** Share of the way to go this frame for an exponential approach at `rate` (1/s). */
const ease = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);

/** What the avatar tells the motion each frame. */
export interface MotionInput {
  /** World position and aim of the player. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Smoothed ground velocity (m/s). */
  vx: number;
  vz: number;
  ball: BallReader | null;
  /** This player is the one of the pair who should take the ball, and where. */
  intercept: Intercept | null;
}

interface Spot {
  x: number;
  y: number;
  z: number;
}

type Phase = "none" | "prep" | "swing" | "follow";

const UP = new THREE.Vector3(0, 1, 0);
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const v4 = new THREE.Vector3();
const vShaft = new THREE.Vector3();
const vPalm = new THREE.Vector3();
const q1 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const q3 = new THREE.Quaternion();
const IDENTITY = new THREE.Quaternion();

/** A [right, up, forward] key vector into the local frame, turned with a chest yaw (rad). */
function fromRel(out: THREE.Vector3, r: Rel, chest: number): THREE.Vector3 {
  const c = Math.cos(chest);
  const s = Math.sin(chest);
  const x = -r[0];
  return out.set(x * c + r[2] * s, r[1], -x * s + r[2] * c);
}

export class PlayerMotion {
  readonly gait = new Gait();
  /** Facing of the body (world rad); the pivot turns with it. */
  private facing: number | null = null;
  /** Put both feet under the body at the next step. */
  private standStill = false;
  private hip = 0;
  private chest = 0;
  /** The hips turn into a run, but not for a step or two: 0 to 1, how much of a run this has become. */
  private haste = 0;
  /** Which way (1 left, -1 right) the body opens to run back. */
  private opens = 1;
  /**
   * What the stride does to the body this frame, from the measured one: the hips' offset (m) and
   * turn, the chest's lean and twist, the arms' swing. It gives way (`sway` to 0) as the racket
   * meets the ball.
   */
  private sway = 1;
  private lunging = false;
  private bob = new THREE.Vector3();
  private hipTurn = new THREE.Quaternion();
  private strideLeanX = 0;
  private strideLeanZ = 0;
  private twist = 0;
  private armSwing = 0;
  private leanX = 0;
  private leanZ = 0;
  private crouch = 0.03;
  /** How far (m) the stride pulls the hips down, smoothed: the feet come and go in steps. */
  private stride = 0;
  private pump = 0;
  private fist = 0;
  private pitch = 0;
  /** The chest's rotation from rest this frame. */
  private chestTurn = new THREE.Quaternion();
  private headYaw = 0;
  private headPitch = 0;
  /** Horizontal offset (world m) from the player's true position, to reach a ball. */
  private shiftX = 0;
  private shiftZ = 0;
  private shiftVx = 0;
  private shiftVz = 0;
  private lastVx = 0;
  private lastVz = 0;
  private accX = 0;
  private accZ = 0;
  /** 0 between points to 1 in play. */
  private alert = 0;
  private dash = 0;
  private hop = -1;
  private time = Math.random() * 10;

  /** The racket: grip point and rotation, local. */
  private grip = new THREE.Vector3(-0.2, 1, 0.3);
  private racketQ = new THREE.Quaternion();
  private free = new THREE.Vector3(0.25, 0.9, 0.2);

  // The stroke being played.
  private phase: Phase = "none";
  private name: StrokeName = "forehand";
  private nameHeldS = 0;
  private contact = new THREE.Vector3();
  private aim = new THREE.Vector3(0, 0, 1);
  /** Seconds to contact while swinging; seconds since contact in the follow-through. */
  private clock = 0;
  private forwardS = 0.16;
  private started = false;
  private sinceIntercept = 0;
  private fromGrip = new THREE.Vector3();
  private fromQ = new THREE.Quaternion();
  private fromChest = 0;
  private hitGrip = new THREE.Vector3();
  private hitQ = new THREE.Quaternion();
  private hitChest = 0;
  /**
   * What the body must do to have the strings on the ball at contact: its offset (world m), jump
   * (m), knees (m down) and bend at the waist (rad, local). Solved anew each frame of a swing.
   */
  private plan = { x: 0, z: 0, jump: 0, sink: 0, bendX: 0, bendZ: 0, stretch: 0 };
  private bendX = 0;
  private bendZ = 0;
  /** This frame is the contact. */
  private contactNow = false;
  /** The server has said when the ball is struck: hold the swing's last moment until it is. */
  private awaited = false;
  private jump = 0;
  private jumpY = 0;

  private emote: Emote | null = null;
  private emoteT = 0;
  private emoteAim: { x: number; z: number } | null = null;
  private emoteOut: EmotePose = {
    grip: new THREE.Vector3(),
    shaft: new THREE.Vector3(),
    palm: new THREE.Vector3(),
    free: new THREE.Vector3(),
    chest: 0,
    lean: 0,
    headPitch: 0,
    headYaw: 0,
    hop: 0,
    fist: 0,
    look: true,
  };

  constructor(
    private rig: Rig,
    /** Child of the avatar's root, holding the body. */
    private pivot: THREE.Object3D,
  ) {}

  /** Forget momentum and stance (a teleport): the next frame starts from standing. */
  reset(): void {
    this.facing = null;
    this.standStill = true;
    this.hip = this.leanX = this.leanZ = this.dash = this.haste = this.armSwing = 0;
    this.hop = -1;
    this.emote = null;
    this.shiftX = this.shiftZ = this.shiftVx = this.shiftVz = 0;
    this.lastVx = this.lastVz = this.accX = this.accZ = 0;
    this.lunging = false;
    this.phase = "none";
    this.jump = this.jumpY = this.bendX = this.bendZ = 0;
  }

  /** The drawn ball is struck in this very frame: whatever the clock says, the racket is there. */
  meet(): void {
    if (this.phase === "swing") this.clock = 0;
    this.awaited = false;
  }

  /** The other pair struck the ball: a small hop to be ready to go either way. */
  splitStep(): void {
    if (this.phase === "none" || this.phase === "prep") this.hop = 0;
  }

  play(emote: Emote, toward: { x: number; z: number } | null): void {
    this.emote = emote;
    this.emoteT = 0;
    this.emoteAim = toward;
  }

  /** Whether a stroke is under way or just finished: a repeated trigger for the same shot is ignored. */
  get striking(): boolean {
    return this.phase === "swing" || (this.phase === "follow" && this.clock < 0.25);
  }

  /**
   * Meet the ball at `at` (world) in `eta` seconds, sending it along `dir`. Called again with
   * better numbers, it bends the swing already under way.
   */
  strike(kind: ShotKind, at: Vec3, eta: number, dir: { x: number; z: number }, volley: boolean, netYaw: number, px: number, pz: number, awaited = false): void {
    this.awaited = awaited;
    this.emote = null;
    this.alert = 1;
    const len = Math.hypot(dir.x, dir.z) || 1;
    // Which side: from where the player stands, facing the net.
    const dx = at.x - px;
    const dz = at.z - pz;
    const right = -(dx * Math.cos(netYaw) - dz * Math.sin(netYaw));
    const name = chooseStroke(kind, right, at.y, volley);
    // Keep the take-back's side when the ball is nearly in the middle.
    const keep = this.phase === "prep" && this.nameHeldS > 0.12 && Math.abs(right) < 0.25 && stroke(this.name).side !== "over";
    this.name = keep && name !== "overhead" ? chooseStroke(kind, stroke(this.name).side === "fore" ? 1 : -1, at.y, volley) : name;
    this.contact.set(at.x, at.y, at.z);
    this.aim.set(dir.x / len, stroke(this.name).loft, dir.z / len).normalize();
    this.phase = "swing";
    this.clock = Math.max(eta, 0.012);
    this.started = false;
  }

  update(input: MotionInput, dt: number): void {
    if (dt <= 0) return;
    const step = Math.min(dt, 0.05);
    this.time += step;
    this.senseMovement(input, step);
    this.advanceStroke(input, step);
    this.faceAndShift(input, step);
    this.stand(input, step);
    this.upperBody(input, step);
  }

  // ── Movement ───────────────────────────────────────────────────────────────

  private senseMovement(i: MotionInput, dt: number): void {
    const ax = clamp((i.vx - this.lastVx) / dt, -60, 60);
    const az = clamp((i.vz - this.lastVz) / dt, -60, 60);
    this.lastVx = i.vx;
    this.lastVz = i.vz;
    const k = ease(9, dt);
    this.accX += (ax - this.accX) * k;
    this.accZ += (az - this.accZ) * k;
    const speed = Math.hypot(i.vx, i.vz);
    this.haste += (smooth(clamp((speed - 2.2) / 2, 0, 1)) - this.haste) * ease(speed > 2.2 ? 9 : 6, dt);
    this.dash += ((speed > DASH_SPEED ? 1 : 0) - this.dash) * ease(speed > DASH_SPEED ? 22 : 6, dt);
    const live = i.ball !== null && (i.ball.lastTeam !== null || i.ball.heldS > 0.1) && this.emote === null;
    this.alert += ((live ? 1 : 0) - this.alert) * ease(live ? 5 : 1.6, dt);
    if (this.hop >= 0) {
      this.hop += dt / 0.34;
      if (this.hop >= 1) this.hop = -1;
    }
    if (this.emote) {
      this.emoteT += dt;
      if (this.emoteT > EMOTE_S || (i.ball && i.ball.heldS > 0.3 && this.emoteT > 1.2)) this.emote = null;
    }
  }

  private advanceStroke(i: MotionInput, dt: number): void {
    const s = stroke(this.name);
    if (this.contactNow) {
      this.contactNow = false;
      this.phase = "follow";
      this.clock = 0;
    }
    if (this.phase === "swing") {
      this.clock -= dt;
      if (this.awaited && this.clock > -MAX_WAIT_S) return;
      // One frame shows the contact itself, wherever the clock falls between two frames.
      if (this.clock <= 0) this.contactNow = true;
      return;
    }
    if (this.phase === "follow") {
      this.clock += dt;
      if (this.clock > s.followS + 0.06) this.phase = "none";
      return;
    }
    // Reading the ball: take the racket back in time.
    const hit = i.intercept;
    const coming = hit !== null && hit.t < TAKE_BACK_S && hit.dist < 2.3;
    this.sinceIntercept = coming ? 0 : this.sinceIntercept + dt;
    if (coming) {
      const net = this.netYaw(i);
      const dx = hit.x - i.x;
      const dz = hit.z - i.z;
      const right = -(dx * Math.cos(net) - dz * Math.sin(net));
      // Serving is known from the held ball (see BallReader): the toss goes up beside the server.
      const serving = i.ball !== null && i.ball.lastTeam === null;
      const name = serving ? "serve" : chooseStroke("drive", right, hit.y, hit.volley && Math.abs(i.z) < 5);
      this.nameHeldS += dt;
      if (this.phase === "none") {
        this.phase = "prep";
        this.name = name;
        this.nameHeldS = 0;
      } else if (name !== this.name && this.nameHeldS > 0.15) {
        this.name = name;
        this.nameHeldS = 0;
      }
      this.contact.set(hit.x, hit.y, hit.z);
    } else if (this.phase === "prep" && this.sinceIntercept > 0.2) {
      this.phase = "none";
    }
  }

  /** This player holds the ball, about to toss it. */
  private serving(i: MotionInput): boolean {
    return i.ball !== null && i.ball.heldS > 0.1 && Math.hypot(i.ball.pos.x - i.x, i.ball.pos.z - i.z) < 1;
  }

  private netYaw(i: MotionInput): number {
    return i.z < 0 ? 0 : Math.PI;
  }

  /** Turn the body, and move it off the player's exact spot when the ball is out of the arm's reach. */
  private faceAndShift(i: MotionInput, dt: number): void {
    const net = this.netYaw(i);
    let want = net;
    if (this.emote && this.emoteAim) {
      want = Math.atan2(this.emoteAim.x - i.x, this.emoteAim.z - i.z);
    } else if (i.ball) {
      const toBall = wrap(Math.atan2(i.ball.pos.x - i.x, i.ball.pos.z - i.z) - net);
      const swinging = this.phase !== "none";
      if (swinging) {
        // Playing: half open to the target, the chest does the rest.
        want = net + clamp(wrap(i.yaw - net), -0.8, 0.8) * 0.4;
      } else {
        const limit = Math.abs(toBall) > 1.9 ? 1.25 : 0.7;
        want = net + clamp(toBall * 0.75, -limit, limit) * (0.4 + 0.6 * this.alert);
      }
    }
    // Between points, a player on the way somewhere looks where they are going.
    const speed = Math.hypot(i.vx, i.vz);
    if (this.phase === "none" && !(this.emote && this.emoteAim) && speed > 0.5) {
      const go = smooth(clamp((speed - 0.5) / 1.2, 0, 1)) * (1 - smooth(this.alert));
      want += wrap(Math.atan2(i.vx, i.vz) - want) * go;
    }
    // Running back, nobody only shuffles: the body opens to the side it runs to and the eyes stay on the ball.
    const from = wrap(Math.atan2(i.vx, i.vz) - net);
    if (this.haste < 0.05 || Math.abs(from) < 2.5) this.opens = speed > 0.5 ? (Math.abs(from) > 3 ? -1 : Math.sign(from) || 1) : this.opens;
    if (this.phase !== "swing" && speed > 0.5) want += this.opens * this.haste * smooth(clamp((Math.abs(from) - 1.7) / 0.8, 0, 1)) * this.alert * (this.phase === "none" ? 0.95 : 0.5);
    if (this.facing === null) this.facing = want;
    this.facing = wrap(this.facing + wrap(want - this.facing) * ease(this.phase === "swing" ? 5 : 8, dt));

    let sx = 0;
    let sz = 0;
    let jump = 0;
    let bx = 0;
    let bz = 0;
    const playing = this.phase === "prep" || this.phase === "swing";
    if (this.phase === "swing") {
      this.fit(i);
      sx = this.plan.x;
      sz = this.plan.z;
      jump = this.plan.jump;
      bx = this.plan.bendX;
      bz = this.plan.bendZ;
    } else if (this.phase === "prep") {
      this.shiftFor(i, v1);
      // Not sure of the ball yet: most of the way.
      const off = Math.hypot(v1.x, v1.z);
      const go = off > 0 ? (Math.min(off, 0.9) * 0.6) / off : 0;
      sx = v1.x * go;
      sz = v1.z * go;
      jump = v1.y;
    } else if (this.serving(i)) {
      // Lean in to where the ball is held, a little out of the free hand's reach.
      const dx = i.ball!.pos.x - i.x;
      const dz = i.ball!.pos.z - i.z;
      sx = dx * 0.28;
      sz = dz * 0.28;
    } else if (this.emote === "tap" && this.emoteAim) {
      // Partners step toward each other to tap rackets.
      const dx = this.emoteAim.x - i.x;
      const dz = this.emoteAim.z - i.z;
      const d = Math.hypot(dx, dz) || 1;
      const go = clamp((d - 1.25) / 2, 0, 0.75) * smooth(clamp(Math.min(this.emoteT / 0.4, (EMOTE_S - this.emoteT) / 0.5), 0, 1));
      sx = (dx / d) * go;
      sz = (dz / d) * go;
    }
    const left = this.phase === "swing" ? Math.max(this.clock, dt) : 0;
    const k = left > 0 ? Math.max(ease(9, dt), Math.min(1, dt / left)) : ease(playing ? 9 : this.lunging ? 1 : 5, dt);
    const dx = (sx - this.shiftX) * k;
    const dz = (sz - this.shiftZ) * k;
    this.shiftX += dx;
    this.shiftZ += dz;
    this.shiftVx += (clamp(dx / dt, -4, 4) - this.shiftVx) * ease(16, dt);
    this.shiftVz += (clamp(dz / dt, -4, 4) - this.shiftVz) * ease(16, dt);
    const kb = left > 0 ? Math.max(ease(9, dt), Math.min(1, dt / left)) : ease(6, dt);
    this.bendX += (bx - this.bendX) * kb;
    this.bendZ += (bz - this.bendZ) * kb;

    // A jump peaks at contact; seen coming, it starts before the swing does.
    let air = 1;
    if (this.phase === "swing") air = Math.max(0, this.clock) / JUMP_S;
    else if (this.phase === "follow") air = this.clock / JUMP_S;
    else if (this.phase === "prep" && i.intercept) air = i.intercept.t / JUMP_S;
    if (this.phase === "swing" || this.phase === "prep") this.jump = jump;
    else if (this.phase === "none") this.jump = 0;
    const height = this.jump * Math.max(0, 1 - air * air);
    this.jumpY = this.contactNow ? height : Math.min(height, this.jumpY + MAX_RISE * dt);
  }

  /**
   * Work out the body's part of the contact by trying it: pose the swing's last moment, see how
   * far the strings are from the ball, and move the body by that much, a few times over.
   */
  private fit(i: MotionInput): void {
    const { rig, plan } = this;
    const facing = this.facing!;
    const was = [this.shiftX, this.shiftZ, this.jumpY, this.crouch, this.bendX, this.bendZ, this.chest] as const;
    const stride = [this.strideLeanX, this.strideLeanZ, this.twist, this.bob.y, this.armSwing] as const;
    this.strideLeanX = this.strideLeanZ = this.twist = this.bob.y = this.armSwing = 0;
    grip0.copy(this.grip);
    quat0.copy(this.racketQ);
    // Where the player will be when the ball is there.
    const left = Math.max(this.clock, 0);
    ahead.x = i.x + i.vx * left;
    ahead.y = i.y;
    ahead.z = i.z + i.vz * left;
    this.shiftFor(ahead, v1);
    plan.x = v1.x;
    plan.z = v1.z;
    plan.jump = v1.y;
    plan.sink = 0.04 + clamp((0.95 - this.contact.y) * 0.24, 0, 0.17);
    plan.stretch = 0;
    const hips = rig.get("DEF-hips");
    for (let n = 0; n < 12; n++) {
      this.shiftX = plan.x;
      this.shiftZ = plan.z;
      this.jumpY = plan.jump;
      this.crouch = plan.sink;
      // Bend at the waist for a low ball, and toward a far one.
      this.toLocal(v1, this.contact, ahead, facing, plan.x, plan.z);
      const flat = Math.hypot(v1.x, v1.z) || 1;
      const bend = clamp((1 - v1.y + plan.jump) * 0.55, 0, 0.42) + clamp(Math.hypot(plan.x, plan.z) * 0.12, 0, 0.14) + plan.stretch;
      this.bendX = plan.bendX = (v1.x / flat) * bend * (v1.x * v1.z < 0 && v1.z < 0 ? 0.6 : 1);
      this.bendZ = plan.bendZ = Math.max(-0.12, (v1.z / flat) * bend);
      this.contactPose(ahead, facing);
      v1.set(-this.leanX * 0.12, hips.restP.y - plan.sink + plan.jump, hips.restP.z - this.leanZ * 0.12);
      rig.setHips(v1);
      this.tilt(q1, 0.45, this.hip);
      rig.setRotation("DEF-hips", q1.multiply(hips.restQ));
      this.chest = this.hitChest;
      this.spine(0);
      this.grip.copy(this.hitGrip);
      this.racketQ.copy(this.hitQ);
      this.rightArm(1);
      this.sweetSpot(v2);
      // The strings are to be behind the ball, as `contactPose` has them.
      v3.set(0, SWEET_SPOT_M, 0).applyQuaternion(this.hitQ).add(this.hitGrip);
      v3.y += plan.jump - plan.sink;
      v3.sub(v2);
      if (v3.lengthSq() < 1e-4) break;
      const c = Math.cos(facing);
      const s = Math.sin(facing);
      plan.x += v3.x * c + v3.z * s;
      plan.z += -v3.x * s + v3.z * c;
      const off = Math.hypot(plan.x, plan.z);
      if (off > MAX_SHIFT_M) {
        plan.stretch = Math.min(MAX_STRETCH, plan.stretch + (off - MAX_SHIFT_M) * 1.6);
        plan.x *= MAX_SHIFT_M / off;
        plan.z *= MAX_SHIFT_M / off;
      }
      if (v3.y > 0) plan.jump = Math.min(MAX_JUMP_M, plan.jump + v3.y);
      else plan.sink = Math.min(MAX_SINK_M, plan.sink - v3.y);
    }
    [this.shiftX, this.shiftZ, this.jumpY, this.crouch, this.bendX, this.bendZ, this.chest] = was;
    [this.strideLeanX, this.strideLeanZ, this.twist, this.bob.y, this.armSwing] = stride;
    this.grip.copy(grip0);
    this.racketQ.copy(quat0);
  }

  /** The body offset (world x, z) and jump (y) that bring the sweet spot to the contact point. */
  private shiftFor(i: Spot, out: THREE.Vector3): void {
    const facing = this.facing!;
    this.toLocal(v2, this.contact, i, facing, 0, 0);
    const chest = this.chestAtContact(v2) * DEG;
    fromRel(v3, [0.21, 1.42, -0.02], chest);
    const dx = v2.x - v3.x;
    const dz = v2.z - v3.z;
    const dy = v2.y - v3.y;
    const flat = Math.hypot(dx, dz);
    const jump = clamp(dy - REACH_M * 0.96, 0, MAX_JUMP_M);
    const h = Math.min(Math.abs(dy) - jump, REACH_M * 0.92);
    const span = Math.sqrt(REACH_M * REACH_M - h * h);
    const near = span * 0.78;
    const go = flat > span ? Math.min(flat - span, MAX_SHIFT_M) : flat < near ? Math.max(flat - near, -0.45) : 0;
    const ux = flat > 1e-3 ? dx / flat : 0;
    const uz = flat > 1e-3 ? dz / flat : 1;
    const lx = ux * go;
    const lz = uz * go;
    const c = Math.cos(facing);
    const s = Math.sin(facing);
    out.set(lx * c + lz * s, jump, -lx * s + lz * c);
  }

  private chestAtContact(local: THREE.Vector3): number {
    return contactChest(stroke(this.name).side, Math.atan2(-local.x, local.z) / DEG);
  }

  /** World point → local frame of the pivot, with the body shifted by (sx, sz). */
  private toLocal(out: THREE.Vector3, w: Spot, i: Spot, facing: number, sx: number, sz: number): THREE.Vector3 {
    const x = w.x - i.x - sx;
    const z = w.z - i.z - sz;
    const c = Math.cos(facing);
    const s = Math.sin(facing);
    return out.set(x * c - z * s, w.y - i.y, x * s + z * c);
  }

  // ── Hips and legs ──────────────────────────────────────────────────────────

  private stand(i: MotionInput, dt: number): void {
    const rig = this.rig;
    const facing = this.facing!;
    const speed = Math.hypot(i.vx, i.vz);
    const c = Math.cos(facing);
    const s = Math.sin(facing);

    this.pivot.position.set(this.shiftX, 0, this.shiftZ).applyAxisAngle(UP, -i.yaw);
    this.pivot.quaternion.setFromAxisAngle(UP, facing - i.yaw);

    // At a run the hips turn into it, all but a little; the chest and the eyes stay with the ball.
    let heading = speed > 0.3 ? wrap(Math.atan2(i.vx, i.vz) - facing) : 0;
    if (Math.abs(heading) > 2.4 && Math.sign(heading) !== this.opens) heading += this.opens * 2 * Math.PI;
    let hip = Math.sign(heading) * clamp(Math.abs(heading) - 0.3, 0, 1.75) * this.haste;
    if (this.phase !== "none") {
      // Coming to the ball they line up with the stroke, less so when it is played on the run.
      const near = this.phase === "prep" ? 1 - smooth(clamp(((i.intercept?.t ?? 0) - 0.18) / 0.3, 0, 1)) : 1;
      hip = lerp(hip, hip * 0.45 + this.chest * 0.5, near * (1 - 0.4 * this.haste));
      hip = clamp(hip, this.chest - MAX_TWIST, this.chest + MAX_TWIST);
    }
    this.hip += wrap(hip - this.hip) * ease(this.phase === "swing" ? 14 : 10, dt);

    // Lean into acceleration, a little into speed, and hard into a dash.
    const lvx = i.vx * c - i.vz * s;
    const lvz = i.vx * s + i.vz * c;
    const lax = this.accX * c - this.accZ * s;
    const laz = this.accX * s + this.accZ * c;
    const lean = 0.0065;
    const k = ease(9, dt);
    this.leanX += (clamp(lax * lean, -0.24, 0.24) + this.dash * clamp(lvx * 0.02, -0.25, 0.25) - this.leanX) * k;
    this.leanZ += (clamp(laz * lean, -0.2, 0.24) + this.dash * clamp(lvz * 0.02, -0.1, 0.25) - this.leanZ) * k;

    // Knees: straight-ish between points, springy in play, deep for a low ball or a lunge.
    let crouch = lerp(0.012, 0.04, this.alert);
    crouch += this.dash * 0.09;
    if (this.phase === "swing" || this.phase === "prep" || (this.phase === "follow" && this.clock < 0.15)) {
      crouch += this.phase === "swing" ? 0 : clamp((0.85 - this.contact.y) * 0.24, 0, 0.17) + clamp(Math.hypot(this.shiftX, this.shiftZ) * 0.1, 0, 0.08);
      if (this.name === "overhead" && this.phase === "prep") crouch += 0.04;
    }
    let hopY = 0;
    let width = lerp(0.12, 0.17, this.alert);
    if (this.hop >= 0 && speed < 3.5) {
      hopY = Math.max(0, Math.sin(Math.PI * clamp((this.hop - 0.12) / 0.55, 0, 1))) * 0.055;
      crouch += this.hop > 0.6 ? 0.05 * Math.sin(Math.PI * ((this.hop - 0.6) / 0.4)) : 0;
      width += 0.05;
    }
    if (this.emote) hopY += this.emoteOut.hop;
    let kc = ease(14, dt);
    if (this.phase === "swing") {
      crouch = this.plan.sink;
      kc = Math.max(kc, Math.min(1, dt / Math.max(this.clock, dt)));
    }
    this.crouch += (Math.min(crouch, MAX_SINK_M) - this.crouch) * kc;

    const hips = rig.get("DEF-hips");
    const legs = hips.restP.y;
    gaitIn.x = i.x + this.shiftX;
    gaitIn.z = i.z + this.shiftZ;
    // The feet follow the body, its reach for the ball included.
    gaitIn.vx = i.vx + this.shiftVx;
    gaitIn.vz = i.vz + this.shiftVz;
    gaitIn.hipYaw = facing + this.hip;
    gaitIn.halfWidth = width;
    gaitIn.leg = rig.reach("leg", "L");
    gaitIn.ahead = rig.get("DEF-toe.L").restP.z - hips.restP.z;
    if (this.standStill) this.gait.reset(gaitIn);
    this.standStill = false;
    this.reachStep(i, speed);
    this.gait.step(gaitIn, dt);
    this.strideSway(gaitIn.leg, dt);

    const air = hopY + this.jumpY;
    // A waiting player bounces lightly.
    const bounce = this.alert * (1 - this.gait.stir) * Math.sin(this.time * 9.5) * 0.007;
    // Standing knees give a little; a stride has its own.
    let y = legs - this.crouch * (1 - 0.6 * this.gait.stir * this.sway) + this.bob.y + bounce;
    const max = gaitIn.leg * 0.99;
    let low = y;
    for (const side of SIDES) {
      const f = this.ankle(side, i, facing, 0);
      if (!f.planted) continue;
      const hx = (side === "L" ? 0.088 : -0.088) * Math.cos(this.hip) + this.bob.x;
      const flat = Math.hypot(v1.x - hx, v1.z - this.bob.z);
      low = Math.min(low, Math.max(v1.y + Math.sqrt(Math.max(0.05, max * max - flat * flat)), legs - MAX_SINK_M));
    }
    this.stride += (y - low - this.stride) * ease(y - low > this.stride ? 26 : 12, dt);
    y = Math.max(y - this.stride, legs - MAX_SINK_M);
    v1.set(this.bob.x - this.leanX * 0.12, y + air, hips.restP.z + this.bob.z - this.leanZ * 0.12);
    rig.setHips(v1);
    this.tilt(q1, 0.45, this.hip);
    rig.setRotation("DEF-hips", q1.multiply(this.hipTurn).multiply(hips.restQ));
    this.legs(i, facing, air);
  }

  /** Step out to a ball that is out of reach, and back once it is hit. */
  private reachStep(i: MotionInput, speed: number): void {
    const { gait, plan } = this;
    if (this.phase === "swing") {
      const far = Math.hypot(plan.x, plan.z);
      if (far < LUNGE_FROM_M || (!this.lunging && speed > LUNGE_BELOW)) return;
      this.lunging = true;
      // The foot lands past the body, on the way to the ball.
      const t = Math.max(this.clock, 0);
      const k = 1 + clamp(far * 0.5, 0.2, 0.42) / far;
      gait.lunge(gaitIn, i.x + i.vx * t + plan.x * k, i.z + i.vz * t + plan.z * k, t);
    } else if (this.lunging && (this.phase !== "follow" || this.clock > 0.14)) {
      this.lunging = false;
      gait.recover(gaitIn);
    }
  }

  /** Read what the measured stride does to the hips, chest and arms now. */
  private strideSway(leg: number, dt: number): void {
    const { gait } = this;
    if (this.phase === "swing") this.sway *= Math.max(0, 1 - dt / Math.max(this.clock, dt));
    else this.sway += (1 - this.sway) * ease(this.phase === "follow" ? 5 : 9, dt);
    const m = gait.stir * this.sway;
    const t = gait.loco.body(gait.phase);
    const c = Math.cos(this.hip);
    const s = Math.sin(this.hip);
    this.bob.set((t[0]! * c + t[2]! * s) * leg * m, t[1]! * leg * m, (-t[0]! * s + t[2]! * c) * leg * m);
    turnOf(this.hipTurn, t[3]! * m, t[4]! * m, t[5]! * m);
    // The chest leans with the run (in the hips' frame) and turns against them.
    const rx = t[6]! * m * CHEST_LEAN;
    const rz = t[8]! * m;
    this.strideLeanZ = rx * c + rz * s;
    this.strideLeanX = rx * s - rz * c;
    this.twist = t[7]! * m;
  }

  /** Lean by `share` of the body's tilt, over a turn of `yaw`. */
  private tilt(out: THREE.Quaternion, share: number, yaw: number, stride = 0): THREE.Quaternion {
    const lx = (this.leanX + this.bendX) * share + this.strideLeanX * stride;
    const lz = (this.leanZ + this.bendZ + this.pitch) * share + this.strideLeanZ * stride;
    const a = Math.hypot(lx, lz);
    if (a > 1e-5) out.setFromAxisAngle(v4.set(lz / a, 0, -lx / a), a);
    else out.copy(IDENTITY);
    return out.multiply(q3.setFromAxisAngle(UP, yaw));
  }

  /** A foot as it stands or swings: its ankle into v1 and its turn into qFoot, local, over ground `air` below the body. */
  private ankle(side: Side, i: MotionInput, facing: number, air: number): Foot {
    const f = side === "L" ? this.gait.left : this.gait.right;
    const foot = this.rig.get(`DEF-foot.${side}`);
    const toe = this.rig.get(`DEF-toe.${side}`);
    this.toLocal(v1, footWorld(f, i.y), i, facing, this.shiftX, this.shiftZ);
    qFoot.setFromAxisAngle(UP, f.yaw - facing).multiply(turnOf(q2, f.turn[0]! + clamp(air * 4, 0, 0.7), f.turn[1]!, f.turn[2]!));
    // From the ball of the foot, which carries it, up to the ankle.
    v1.y = toe.restP.y + f.lift + air;
    v1.add(v2.copy(foot.restP).sub(toe.restP).applyQuaternion(qFoot));
    // The heel never goes through the turf.
    v1.y = Math.max(v1.y, v2.set(0, HEEL_UNDER, -HEEL_BEHIND).applyQuaternion(qFoot).y * -1 + 0.004 + air);
    return f;
  }

  private legs(i: MotionInput, facing: number, air: number): void {
    const rig = this.rig;
    for (const side of SIDES) {
      const f = this.ankle(side, i, facing, air);
      // The knee bends the way the front of the thigh looks, as measured.
      v3.set(f.knee[0]!, f.knee[1]!, f.knee[2]!).applyQuaternion(q1.setFromAxisAngle(UP, lerp(this.hip, f.yaw - facing, 0.5)));
      rig.solve("leg", side, v1, v3);
      rig.setRotation(`DEF-foot.${side}`, q1.copy(qFoot).multiply(rig.get(`DEF-foot.${side}`).restQ));
      q1.copy(qFoot).multiply(q2.setFromAxisAngle(v3.set(1, 0, 0), f.toe));
      rig.setRotation(`DEF-toe.${side}`, q1.multiply(rig.get(`DEF-toe.${side}`).restQ));
    }
  }

  // ── Chest, head and arms ───────────────────────────────────────────────────

  private upperBody(i: MotionInput, dt: number): void {
    const rig = this.rig;
    const facing = this.facing!;
    const s = stroke(this.name);
    const run = this.gait.run;
    // The arms swing against the legs; smoothed, as the stride can start over.
    this.pump += (Math.cos(2 * Math.PI * this.gait.phase) - this.pump) * ease(45, dt);
    const swinging = this.phase === "none" && !this.emote ? smooth(clamp((run - 0.15) * 1.6, 0, 1)) * this.sway : 0;
    this.armSwing += (swinging - this.armSwing) * ease(9, dt);

    // 1. Where the racket, the free hand and the chest want to be.
    let chest: number;
    let pitch = 0.05 * this.alert * (1 - this.gait.stir);
    let rate = 9;
    let snapped = false;
    if (this.phase === "prep" || (this.phase === "swing" && this.clock > s.forwardS)) {
      chest = s.back.chest * DEG;
      this.key(s.back, chest, v1, q1, v2);
      rate = this.phase === "swing" ? 18 : 10;
      if (this.name === "serve" && i.ball && this.serving(i)) this.toLocal(v2, i.ball.pos, i, facing, this.shiftX, this.shiftZ).add(v3.set(0, -0.07, 0));
      this.grip.lerp(v1, ease(rate, dt));
      this.racketQ.slerp(q1, ease(rate, dt));
      this.free.lerp(v2, ease(12, dt));
      this.chest += (chest - this.chest) * ease(rate, dt);
      snapped = true;
    } else if (this.phase === "swing") {
      if (!this.started) {
        this.started = true;
        this.forwardS = Math.max(this.clock + dt, 1e-3);
        this.fromGrip.copy(this.grip);
        this.fromQ.copy(this.racketQ);
        this.fromChest = this.chest;
      }
      const u = clamp(1 - this.clock / this.forwardS, 0, 1);
      this.contactPose(i, facing);
      // The chest leads, the arm follows, the racket head comes through last.
      this.chest = lerp(this.fromChest, this.hitChest, smooth(Math.min(1, u * 1.15)));
      const a = Math.pow(u, 1.5);
      this.toLocalDir(v3, this.aim, facing);
      v2.copy(this.hitGrip).addScaledVector(v3, -0.28);
      bezier(this.grip, this.fromGrip, v2, this.hitGrip, a);
      this.racketQ.slerpQuaternions(this.fromQ, this.hitQ, Math.pow(u, 1.9));
      fromRel(v1, s.through.free ?? CARRY.run.free!, this.chest);
      this.free.lerp(v1, ease(9, dt));
      snapped = true;
    } else if (this.phase === "follow") {
      const u = clamp(this.clock / s.followS, 0, 1);
      const a = 1 - Math.pow(1 - u, 2.4);
      const through = s.through.chest * DEG;
      this.chest = lerp(this.hitChest, through, a);
      this.key(s.through, this.chest, v1, q1, v2);
      this.toLocalDir(v3, this.aim, facing);
      v4.copy(this.hitGrip).addScaledVector(v3, 0.3);
      bezier(this.grip, this.hitGrip, v4, v1, a);
      this.racketQ.slerpQuaternions(this.hitQ, q1, smooth(Math.min(1, u * 1.1)));
      this.free.lerp(v2, ease(10, dt));
      snapped = true;
    }
    if (this.phase !== "none") {
      if (this.name === "overhead") pitch += this.phase === "follow" ? 0.28 * smooth(clamp(this.clock / s.followS, 0, 1)) : -0.12;
    }
    if (!snapped) {
      // Nothing to hit: carry the racket, or act out the point's end.
      if (this.emote) {
        const e = this.emoteOut;
        emotePose(this.emote, this.emoteT, e);
        chest = e.chest;
        turnBy(v1.copy(e.grip), chest);
        basis(q1, turnBy(vShaft.copy(e.shaft), chest), turnBy(vPalm.copy(e.palm), chest));
        turnBy(v2.copy(e.free), chest);
        pitch += e.lean;
        rate = 11;
      } else {
        chest = this.carry(i, facing, run);
      }
      this.grip.lerp(v1, ease(rate, dt));
      this.racketQ.slerp(q1, ease(rate, dt));
      this.free.lerp(v2, ease(rate, dt));
      this.chest += (chest - this.chest) * ease(8, dt);
    }
    this.pitch += (pitch - this.pitch) * ease(12, dt);

    // 2. Spine: share the turn from hips to chest across its three bones.
    const breath = Math.sin(this.time * (1.9 + run)) * 0.012;
    this.spine(breath);
    this.look(i, facing, dt);

    // 3. Arms.
    const near = this.phase === "swing" ? 1 - this.clock / this.forwardS : this.phase === "follow" ? 1 - this.clock / 0.05 : 0;
    this.rightArm(this.started ? near : 0);
    this.leftArm();
    const fist = this.emote ? this.emoteOut.fist : 0;
    if (Math.abs(fist - this.fist) > 0.01) {
      this.fist += (fist - this.fist) * ease(14, dt);
      rig.fist(this.fist);
    }
  }

  private spine(breath: number): void {
    for (let k = 0; k < 3; k++) {
      const name = SPINE_NAMES[k]!;
      const f = (k + 1) / 3;
      const j = this.rig.get(name);
      this.tilt(q1, 0.45 + 0.65 * f, lerp(this.hip, this.chest, f) + this.twist * f, f);
      if (k === 2) q1.multiply(q2.setFromAxisAngle(v3.set(1, 0, 0), -breath));
      if (k === 2) this.chestTurn.copy(q1);
      this.rig.setRotation(name, q1.multiply(j.restQ));
    }
  }

  /** A key pose's grip, rotation and free hand, local. */
  private key(k: Key, chest: number, grip: THREE.Vector3, q: THREE.Quaternion, free: THREE.Vector3): void {
    fromRel(grip, k.grip, chest);
    basis(q, fromRel(vShaft, k.shaft, chest), fromRel(vPalm, k.palm, chest));
    if (k.free) fromRel(free, k.free, chest);
    else this.throat(free, grip, q);
  }

  /** Where the free hand holds the racket: around its throat. */
  private throat(out: THREE.Vector3, grip: THREE.Vector3, q: THREE.Quaternion): void {
    out.set(0, 0.15, 0).applyQuaternion(q).add(grip);
    // The wrist sits a hand's length back toward the left shoulder.
    out.x += 0.07;
    out.y -= 0.05;
    out.z -= 0.03;
  }

  /** The racket at rest, ready or on the run: into v1, q1, v2. Returns the chest turn. */
  private carry(i: MotionInput, facing: number, run: number): number {
    // The chest half follows the hips, half the ball.
    let chest = this.hip * 0.45;
    if (i.ball) {
      this.toLocal(v3, i.ball.pos, i, facing, this.shiftX, this.shiftZ);
      chest += clamp(Math.atan2(v3.x, v3.z), -0.6, 0.6) * 0.3 * this.alert * (1 - run * 0.5);
    }
    const serving = this.serving(i);
    const still = serving ? CARRY.serveReady : CARRY.ready;
    if (serving) chest = still.chest * DEG;
    this.key(CARRY.relaxed, chest, v1, q1, v2);
    this.key(still, chest, v3, q2, v4);
    if (serving && i.ball) {
      // The ball rests in the free hand until the toss.
      this.toLocal(v4, i.ball.pos, i, facing, this.shiftX, this.shiftZ);
      v4.y -= BALL.radius + 0.02;
    }
    const a = smooth(this.alert);
    v1.lerp(v3, a);
    q1.slerp(q2, a);
    v2.lerp(v4, a);
    // Quick small steps keep the racket up; only a real run lets the arms go.
    const r = smooth(clamp((run - 0.22) * 2, 0, 1));
    if (r > 0) {
      this.key(CARRY.run, chest, v3, q2, v4);
      v1.lerp(v3, r);
      q1.slerp(q2, r);
      v2.lerp(v4, r);
    }
    return chest;
  }

  /** Build the contact pose for where the ball is now: into hitGrip, hitQ and hitChest. */
  private contactPose(i: Spot, facing: number): void {
    const s = stroke(this.name);
    this.toLocal(v1, this.contact, i, facing, this.shiftX, this.shiftZ);
    this.hitChest = this.chestAtContact(v1) * DEG;
    this.toLocalDir(v2, this.aim, facing);
    // The strings meet the back of the ball.
    v1.addScaledVector(v2, -(BALL.radius + 0.02));
    v1.y -= this.jumpY;
    fromRel(v3, [0.21, 1.42 - this.crouch, 0], this.hitChest);
    vShaft.copy(v1).sub(v3).normalize();
    if (s.side === "over") {
      vShaft.y += 0.9;
      vShaft.x += 0.12;
    } else {
      // Head of the racket out to the side and a little above the wrist; upright for a shoulder-high ball.
      const out = s.side === "fore" ? -0.55 : 0.55;
      vShaft.x += out * Math.cos(this.hitChest);
      vShaft.z += -out * Math.sin(this.hitChest);
      vShaft.y += v1.y > 0.7 ? lerp(0.45, 1.3, clamp((v1.y - 1.1) / 0.35, 0, 1)) : 0.1;
    }
    vShaft.addScaledVector(v2, -vShaft.dot(v2)).normalize();
    vPalm.copy(v2).multiplyScalar(s.side === "back" ? -1 : 1);
    basis(this.hitQ, vShaft, vPalm);
    this.hitGrip.copy(v1).addScaledVector(vShaft, -SWEET_SPOT_M);
    // Written for a player standing tall: the arms are lowered with the body when posed.
    this.hitGrip.y += this.crouch;
  }

  private toLocalDir(out: THREE.Vector3, w: THREE.Vector3, facing: number): THREE.Vector3 {
    const c = Math.cos(facing);
    const s = Math.sin(facing);
    return out.set(w.x * c - w.z * s, w.y, w.x * s + w.z * c);
  }

  /** Eyes on the ball, as far as a neck turns. */
  private look(i: MotionInput, facing: number, dt: number): void {
    const rig = this.rig;
    const head = rig.get("DEF-head");
    let yaw = this.chest * 0.6;
    let pitch = 0;
    if (i.ball && !(this.emote && !this.emoteOut.look)) {
      this.toLocal(v1, i.ball.pos, i, facing, this.shiftX, this.shiftZ);
      const flat = Math.hypot(v1.x, v1.z);
      if (flat > 0.25) {
        yaw = this.chest + clamp(wrap(Math.atan2(v1.x, v1.z) - this.chest), -1.2, 1.2);
        pitch = clamp(Math.atan2(head.p.y + 0.08 - v1.y, flat), -0.75, 0.6);
      }
    }
    if (this.emote) {
      if (!this.emoteOut.look) {
        yaw = this.chest + this.emoteOut.headYaw;
        pitch = this.emoteOut.headPitch;
      } else pitch += this.emoteOut.headPitch;
    }
    const k = ease(11, dt);
    this.headYaw += (yaw - this.headYaw) * k;
    this.headPitch += (pitch - this.headPitch) * k;
    for (const [name, share] of NECK) {
      const j = rig.get(name);
      q1.setFromAxisAngle(UP, lerp(this.chest, this.headYaw, share)).multiply(q2.setFromAxisAngle(v3.set(1, 0, 0), this.headPitch * share));
      rig.setRotation(name, q1.multiply(j.restQ));
    }
  }

  /** Middle of the strings as posed, local. */
  private sweetSpot(out: THREE.Vector3): void {
    const hand = this.rig.get("DEF-hand.R");
    out.set(0, SWEET_SPOT_M, 0).applyQuaternion(this.rig.gripQ).add(this.rig.gripP).applyQuaternion(hand.q).add(hand.p);
  }

  /** Reach the racket hand to the grip; the nearer the contact (`near` to 1), the more the sweet spot itself is aimed. */
  private rightArm(near: number): void {
    // The racket moves with the body: its poses are written for a player standing tall.
    v1.copy(this.grip);
    v1.y += this.jumpY - this.crouch * (1 - 0.6 * this.gait.stir * this.sway) + this.bob.y + (this.emote ? this.emoteOut.hop : 0);
    this.swingArm(v1, 1);
    this.shoulder("R", v1);
    this.reachHand(v1);
    if (near > 0.15) {
      reach0.copy(v1);
      // Aim the sweet spot itself: a wrist at its limit moves it off the line.
      vShaft.set(0, SWEET_SPOT_M, 0).applyQuaternion(this.racketQ).add(v1);
      for (let n = 0; n < 4; n++) {
        this.sweetSpot(v3);
        v2.copy(vShaft).sub(v3);
        if (v2.lengthSq() < 1e-4) break;
        v1.add(v2);
        this.reachHand(v1);
      }
      // Eased in over the swing.
      const w = smooth(clamp((near - 0.15) / 0.8, 0, 1));
      if (w < 1) this.reachHand(v1.lerpVectors(reach0, v1, w));
    }
  }

  /** IK the right wrist so the grip lands on `grip` with the racket's rotation, within what a wrist can do. */
  private reachHand(grip: THREE.Vector3): void {
    const rig = this.rig;
    const hand = rig.get("DEF-hand.R");
    q1.copy(this.racketQ).multiply(q2.copy(rig.gripQ).invert());
    v4.copy(rig.gripP).applyQuaternion(q1);
    wrist.copy(grip).sub(v4);
    this.elbowPole(v3, "R", wrist);
    rig.solve("arm", "R", wrist, v3);
    // The forearm rolls with the racket (up to a point); the wrist takes the rest.
    handWant.copy(q1);
    rig.neutralHand("R", q2);
    q3.copy(q2).invert().premultiply(handWant); // want * neutral^-1
    if (q3.w < 0) q3.set(-q3.x, -q3.y, -q3.z, -q3.w);
    const fore = rig.get("DEF-forearm.R");
    v4.copy(hand.p).sub(fore.p).normalize();
    const twist = 2 * Math.atan2(q3.x * v4.x + q3.y * v4.y + q3.z * v4.z, q3.w);
    rig.twistForearm("R", clamp(wrap(twist) * 0.7, -1.5, 1.5));
    rig.neutralHand("R", q2);
    const off = q2.angleTo(handWant);
    if (off > MAX_WRIST) handWant.copy(q2.slerp(handWant, MAX_WRIST / off));
    rig.setRotation("DEF-hand.R", handWant);
  }

  /** Swing a hand with the stride: forward and up, back and down, against the leg on its side. */
  private swingArm(hand: THREE.Vector3, way: number): void {
    const p = this.pump * way;
    const reach = 0.15 * this.armSwing;
    hand.x += Math.sin(this.chest) * p * reach;
    hand.z += Math.cos(this.chest) * p * reach;
    hand.y += (0.35 * p + 0.25) * reach;
  }

  private leftArm(): void {
    const rig = this.rig;
    v1.copy(this.free);
    v1.y += this.jumpY - this.crouch * (1 - 0.6 * this.gait.stir * this.sway) + this.bob.y + (this.emote ? this.emoteOut.hop : 0);
    this.swingArm(v1, -1.35);
    this.shoulder("L", v1);
    this.elbowPole(v3, "L", v1);
    rig.solve("arm", "L", v1, v3);
    // Palm turned in, as it hangs or holds the throat.
    rig.twistForearm("L", 0.35);
  }

  /** The collarbone gives a little toward a far or high hand. */
  private shoulder(side: Side, hand: THREE.Vector3): void {
    const rig = this.rig;
    const clav = rig.get(`DEF-shoulder.${side}`);
    const arm = rig.get(`DEF-upper_arm.${side}`);
    // From its place on the chest, not from where last frame left it.
    rig.setRotation(`DEF-shoulder.${side}`, q1.copy(this.chestTurn).multiply(clav.restQ));
    v2.copy(arm.p).sub(clav.p).normalize();
    v3.copy(hand).sub(clav.p).normalize();
    q1.setFromUnitVectors(v2, v3);
    q2.copy(IDENTITY).slerp(q1, hand.y > arm.p.y ? 0.22 : 0.08);
    rig.setRotation(`DEF-shoulder.${side}`, q2.multiply(q1.copy(clav.q)));
  }

  /** Which way the elbow points: down and out when the hand is low, out to the side overhead. */
  private elbowPole(out: THREE.Vector3, side: Side, hand: THREE.Vector3): void {
    const sh = this.rig.get(`DEF-upper_arm.${side}`).p;
    const high = clamp((hand.y - sh.y + 0.1) / 0.4, 0, 1);
    const across = clamp(((side === "R" ? 1 : -1) * (hand.x - sh.x) * Math.cos(this.chest)) / 0.4, 0, 1);
    const r = lerp(lerp(0.45, 0.75, across), 0.95, high) * (side === "R" ? 1 : -1);
    fromRel(out, [r, lerp(-0.85, -0.25, high), lerp(-0.35, 0.05, Math.max(high, across))], this.chest);
  }
}

const SIDES = ["L", "R"] as const;
const SPINE_NAMES = ["DEF-spine.001", "DEF-spine.002", "DEF-spine.003"] as const;
const NECK = [
  ["DEF-neck", 0.45],
  ["DEF-head", 1],
] as const;
/** How far (rad) the wrist bends from straight. */
const MAX_WRIST = 1.15;
/** How far (rad) the hips and the chest turn against each other. */
const MAX_TWIST = 1.15;
/** Share of the measured runners' forward lean the chest takes. */
const CHEST_LEAN = 0.8;
/** From the ankle to the underside of the heel (m). */
const HEEL_UNDER = -0.095;
const HEEL_BEHIND = 0.06;
const qFoot = new THREE.Quaternion();
const wrist = new THREE.Vector3();
const handWant = new THREE.Quaternion();
const reach0 = new THREE.Vector3();
const grip0 = new THREE.Vector3();
const quat0 = new THREE.Quaternion();
const ahead = { x: 0, y: 0, z: 0 };
const gaitIn = { x: 0, z: 0, vx: 0, vz: 0, hipYaw: 0, halfWidth: 0.15, leg: 0.8, ahead: 0.13 };
const footPoint = { x: 0, y: 0, z: 0 };

function footWorld(f: Foot, y: number): { x: number; y: number; z: number } {
  footPoint.x = f.x;
  footPoint.y = y;
  footPoint.z = f.z;
  return footPoint;
}

/** Rotation vector (rad) to quaternion. */
function turnOf(out: THREE.Quaternion, x: number, y: number, z: number): THREE.Quaternion {
  const a = Math.hypot(x, y, z);
  if (a < 1e-6) return out.identity();
  const s = Math.sin(a / 2) / a;
  return out.set(x * s, y * s, z * s, Math.cos(a / 2));
}

function turnBy(v: THREE.Vector3, yaw: number): THREE.Vector3 {
  return v.applyAxisAngle(UP, yaw);
}

function bezier(out: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, t: number): void {
  const s = 1 - t;
  out.set(0, 0, 0).addScaledVector(a, s * s).addScaledVector(b, 2 * s * t).addScaledVector(c, t * t);
}
