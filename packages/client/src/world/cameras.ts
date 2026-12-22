import * as THREE from "three";

export interface CamPose {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
}

/** The ball as the cameras see it; without `y` it is taken to be near the ground. */
export interface BallAt {
  x: number;
  z: number;
  y?: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Depth (m from the net, on the player's own half) where the Player cam starts to open up… */
const DEEP_FROM = 6;
/** …and the depth (near the back glass) where it is fully open. */
const DEEP_FULL = 9.5;

/** Player cam: a high, long-lens view from behind the player's own end. Pure.
 *  `side` is the sign of the z half the player defends (-1: z<0). The framing holds the whole court
 *  from the foot of the own back glass to the far one, so rebounds never leave the picture and the
 *  camera hardly has to move: the aim is a point on the ground under the pointer, and a camera that
 *  swam after the ball would drag that point along with it. */
export function playerCamPose(
  player: { x: number; z: number },
  ball: { x: number; z: number } | null,
  side: -1 | 1,
): CamPose {
  const pos = new THREE.Vector3(clamp(player.x * 0.35, -3, 3), 7.9, side * 19.8);
  // How deep the play is on the player's own half: 0 up to 6 m from the net, 1 at the back glass.
  const depth = Math.max(side * player.z, ball ? side * ball.z : -Infinity);
  const deep = clamp((depth - DEEP_FROM) / (DEEP_FULL - DEEP_FROM), 0, 1);
  // In the player's frame (u grows toward the net): the ball draws the eye a little way.
  let u = -2.5;
  if (ball) u += clamp(-side * ball.z, -10, 10) * 0.025;
  u -= 0.4 * deep;
  const x = player.x * 0.2 + (ball ? clamp(ball.x, -5, 5) * 0.06 : 0);
  return { pos, look: new THREE.Vector3(x, 0.8, -side * u), fov: 32 + deep };
}

/** Broadcast cam for spectators: elevated, behind the z<0 end, gently tracking the ball. Pure. */
export function broadcastCamPose(ball: { x: number; z: number } | null): CamPose {
  const bx = ball?.x ?? 0;
  const bz = ball?.z ?? 0;
  return {
    pos: new THREE.Vector3(clamp(bx * 0.1, -1, 1), 12, -21),
    look: new THREE.Vector3(clamp(bx * 0.3, -1.5, 1.5), 0.3, 0.5 + clamp(bz * 0.1, -1, 1)),
    fov: 38,
  };
}

/**
 * Replay cam: an operator's camera behind the end the viewer already watches from (`side`), lower
 * than the live views and off to one side, following the ball while it tracks slowly along its
 * rail. It stands far enough back that a player against the near glass never fills the picture.
 * `t` is seconds into the replay. Pure.
 */
export function replayCamPose(ball: BallAt | null, t: number, side: -1 | 1): CamPose {
  const bx = clamp(ball?.x ?? 0, -6, 6);
  const by = clamp(ball?.y ?? 1, 0, 7);
  // In the camera's frame: +u away from it, so both ends give mirrored pictures.
  const u = clamp(-side * (ball?.z ?? 0), -11, 11);
  const travelled = 1 - Math.exp(-Math.max(0, t) * 0.3);
  const pos = new THREE.Vector3(side * (4.4 - 3 * travelled), 5.4, side * 16.4);
  // A longer lens as the play moves away.
  const fov = 39 - 0.55 * (u + 11);
  const look = new THREE.Vector3(bx * 0.5, 0.5 + by * 0.12, -side * (0.3 + u * 0.38));
  // Tilt after a Lob, or down to a ball dying at the near glass, so it stays inside the frame.
  const ahead = side * (pos.z - look.z);
  const tilt = Math.atan2(look.y - pos.y, ahead);
  const toBall = Math.atan2(by - pos.y, Math.max(1, side * (pos.z - (ball?.z ?? 0))));
  const room = (fov / 2) * 0.72 * THREE.MathUtils.DEG2RAD;
  look.y = pos.y + ahead * Math.tan(clamp(tilt, toBall - room, toBall + room));
  return { pos, look, fov };
}

/** A Smash's zoom punch: how much the lens tightens (degrees) and how fast it lets go (1/s). */
const PUNCH_DEG = 2.4;
const PUNCH_DECAY = 5.5;

export type CamMode = "player" | "broadcast" | "replay";

export class CameraRig {
  private mode: CamMode = "broadcast";
  /** Seconds since the mode was entered. */
  private modeTime = 0;
  /** The lens without the punch, and the punch left (0..1). */
  private lens: number;
  private punchLeft = 0;
  private cutting = false;
  private didCut = false;
  private player: { x: number; z: number } | null = null;
  private ball: BallAt | null = null;
  private side: -1 | 1 = -1;
  private look = new THREE.Vector3(0, 0.5, 2);
  /** Shake amplitude (m) requested for the next frame, and the offset applied this frame. */
  private shake = 0;
  private shakeOffset = new THREE.Vector3();

  constructor(private camera: THREE.PerspectiveCamera) {
    this.lens = camera.fov;
  }

  setMode(mode: CamMode): void {
    if (mode !== this.mode) this.modeTime = 0;
    this.mode = mode;
  }

  /** Cut, as television does: the next update draws the settled view, with no glide to it. */
  cut(): void {
    this.cutting = true;
  }

  /** True when the last update cut, so what fades with the camera can jump along with it. */
  get justCut(): boolean {
    return this.didCut;
  }

  /** Tighten the lens for a moment, `strength` 0..1: the weight of a Smash. */
  punch(strength = 1): void {
    this.punchLeft = Math.max(this.punchLeft, clamp(strength, 0, 1));
  }

  setTargets(
    player: { x: number; z: number } | null,
    ball: BallAt | null,
    side: -1 | 1,
  ): void {
    this.player = player;
    this.ball = ball;
    this.side = side;
  }

  private target(): CamPose {
    if (this.mode === "player" && this.player) return playerCamPose(this.player, this.ball, this.side);
    if (this.mode === "replay") return replayCamPose(this.ball, this.modeTime, this.side);
    return broadcastCamPose(this.ball);
  }

  /** The camera's current z, for choosing the end wall to cut away. */
  get cameraZ(): number {
    return this.camera.position.z;
  }

  /** Shake the camera by up to `amplitude` metres on the next update (an additive offset, one frame). */
  addShake(amplitude: number): void {
    this.shake += amplitude;
  }

  update(dtSec: number): void {
    // Undo last frame's shake so it never feeds the smoothing.
    this.camera.position.sub(this.shakeOffset);
    this.shakeOffset.set(0, 0, 0);
    this.modeTime += dtSec;
    const t = this.target();
    // Never fly through the court and its cage to the other end (a side change): cut.
    this.didCut = this.cutting || t.pos.z * this.camera.position.z < 0;
    this.cutting = false;
    if (this.didCut) this.punchLeft = 0;
    // The Replay cam's operator is quicker on the ball than the calm live views.
    const follow = this.mode === "replay" ? 8 : 4;
    const kp = this.didCut ? 1 : 1 - Math.exp(-dtSec * follow);
    const kf = this.didCut ? 1 : 1 - Math.exp(-dtSec * follow * 0.75);
    this.camera.position.lerp(t.pos, kp);
    this.look.lerp(t.look, kp);
    this.camera.lookAt(this.look);
    this.lens += (t.fov - this.lens) * kf;
    this.punchLeft *= Math.exp(-dtSec * PUNCH_DECAY);
    if (this.punchLeft < 0.002) this.punchLeft = 0;
    const fov = this.lens - PUNCH_DEG * this.punchLeft;
    if (Math.abs(fov - this.camera.fov) > 1e-4) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    if (this.shake > 0) {
      const a = this.shake;
      this.shakeOffset.set((Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a);
      this.camera.position.add(this.shakeOffset);
      this.shake = 0;
    }
  }
}

/** Which end wall to cut away: the one on the camera's side. */
export function cutawaySide(cameraZ: number): -1 | 1 {
  return cameraZ < 0 ? -1 : 1;
}

/** Time constant of the sideways frame shift: ~95% of the way in 250 ms. */
const FRAME_SHIFT_TAU = 0.08;

/** One frame of the frame shift's ease toward its target (exponential, frame-rate independent). Pure. */
export function stepFrameShift(current: number, target: number, dt: number): number {
  const next = target + (current - target) * Math.exp(-dt / FRAME_SHIFT_TAU);
  return Math.abs(next - target) < 0.0005 ? target : next;
}
