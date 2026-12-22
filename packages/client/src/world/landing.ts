/**
 * Reading the ball: where it will bounce, and where it goes from there. For a ball that is the
 * local player's to take, a ring on the turf closes on the spot until the ball drops into it; once
 * they stand where they can play it, only the spot is left and the clock takes over. When the ball
 * gets past them, or will, a dotted line shows its way to the glass and back out. It also works out when that ball comes to the racket, for the clock on the player's
 * own ring (`selfmarker.ts`). Quiet by design: white hairlines, gone as soon as they are spent.
 */
import * as THREE from "three";
import { COURT, PLAYER, SHOT, type Vec3 } from "@padel/shared";
import { Flight } from "./flight.js";
import { PREMULTIPLIED } from "./particles.js";
import { MARK_Y, ease, smooth, turfMark, type TurfMark } from "./turfmark.js";

/** What the landing marker needs to know, each frame. */
export interface Incoming {
  /** The ball in the last snapshot at or before the rendered time, and that snapshot's time (s). */
  pos: Vec3;
  vel: Vec3;
  at: number;
  /** The rendered time (s), same clock. */
  now: number;
  /** z-sign of our half. */
  side: -1 | 1;
  me: { x: number; z: number };
  partner: { x: number; z: number } | null;
}

const LANDING = {
  /** The ring closes from this far (m) out over the last `closeS` seconds. */
  from: 0.7,
  closeS: 0.95,
  opacity: 0.9,
  /** Our ball stays ours until the partner is this much (m) nearer to it. */
  holdM: 0.9,
  /** We meet the ball about this long (s) after its bounce. */
  meetS: 0.4,
  dots: 26,
  dotEveryM: 0.42,
  /** How far (s) past the wall the dots go on. */
  afterWallS: 0.55,
} as const;

const RING_BODY = /* glsl */ `
  float r = length(vM);
  a = fill(r - 0.055) * 0.95;
  a = max(a, line(r - 0.2, 0.026) * 0.9 * uFar);
  a = max(a, (1.0 - smoothstep(0.0, 0.2, r)) * 0.2);
  a = max(a, line(r - 0.2 - uGap, 0.022) * uGapA);`;

const DOT_VERTEX = /* glsl */ `
attribute vec4 aDot; // x, z, time (s), strength
uniform float uNow;
varying vec2 vP;
varying float vA;
void main() {
  vP = position.xz;
  float ahead = aDot.z - uNow;
  vA = aDot.w * smoothstep(0.0, 0.06, ahead);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(aDot.x + position.x * 0.036, 0.0, aDot.y + position.z * 0.036, 1.0);
}`;
const DOT_FRAGMENT = /* glsl */ `
uniform float uOpacity;
varying vec2 vP;
varying float vA;
void main() {
  float r = length(vP);
  float a = (1.0 - smoothstep(1.0 - max(fwidth(r) * 1.5, 0.05), 1.0, r)) * vA * uOpacity;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(1.0) * a, a * 0.75);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Whether the ball is ours rather than the partner's: the nearer to where it will be met, with some stickiness. Pure. */
export function isMine(meet: { x: number; z: number }, me: { x: number; z: number }, partner: { x: number; z: number } | null, wasMine: boolean): boolean {
  if (!partner) return true;
  const d = Math.hypot(meet.x - me.x, meet.z - me.z) - Math.hypot(meet.x - partner.x, meet.z - partner.z);
  return d <= (wasMine ? LANDING.holdM : 0);
}

export class Landing {
  readonly root = new THREE.Group();
  /** Seconds until the ball is at our racket (negative just after), or null when it is not coming to us. */
  hitIn: number | null = null;
  /** The same for the clock on our ring: null while the chance is still behind a wall the ball has yet to meet. */
  clock: number | null = null;
  /** That chance is the ball coming back off the glass. */
  offGlass = false;
  /** The ball is ours to take. */
  mine = false;
  /** Struck where it is headed, a Drive would become a Smash. */
  overhead = false;

  private flight = new Flight();
  private ring: TurfMark;
  private wallMark: TurfMark;
  private dots: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private dotAttr: THREE.InstancedBufferAttribute;
  /** The Shot in flight: whether it came from the other side, was a serve, how it spins, and whether it has bounced. */
  private incoming = false;
  private serve = false;
  private spin = 0;
  private bounced = false;
  /** It has met a wall since the racket. */
  private walled = false;
  private predictedAt = -1;
  /** Predicted times (s, server clock) of the bounce and of the ball at our racket; -1 for none. */
  private bounceAt = -1;
  private hitAt = -1;
  private hitHeight = 0;
  private showRing = 0;
  private showPath = 0;
  private showGap = 0;
  private hasPath = false;

  constructor() {
    this.ring = turfMark("landing-ring", 2.7, MARK_Y.landing, { uGap: { value: 1 }, uGapA: { value: 0 }, uFar: { value: 1 } }, "uniform float uGap;\nuniform float uGapA;\nuniform float uFar;", RING_BODY, 0.35);
    this.wallMark = turfMark("landing-wall", 0.6, 0, {}, "", /* glsl */ `
  float r = length(vM);
  a = fill(r - 0.045) * 0.9;`, 0.35);
    // Pressed against a wall, not the turf.
    this.wallMark.material.polygonOffset = false;

    const g = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    g.setIndex(quad.index);
    g.setAttribute("position", quad.getAttribute("position"));
    this.dotAttr = new THREE.InstancedBufferAttribute(new Float32Array(LANDING.dots * 4), 4);
    this.dotAttr.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("aDot", this.dotAttr);
    g.instanceCount = 0;
    this.dots = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        vertexShader: DOT_VERTEX,
        fragmentShader: DOT_FRAGMENT,
        uniforms: { uNow: { value: 0 }, uOpacity: { value: 0 } },
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        ...PREMULTIPLIED,
      }),
    );
    this.dots.name = "landing-path";
    this.dots.position.y = MARK_Y.landing;
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 2;
    this.dots.visible = false;
    this.root.add(this.ring, this.wallMark, this.dots);
    this.root.name = "landing";
  }

  /** A Shot left a racket: `ours` when it came from our side. */
  shot(kind: string, ours: boolean): void {
    this.incoming = !ours;
    this.serve = kind === "serve";
    this.spin = kind === "drop" ? -SHOT.drop.backspin : 0;
    this.bounced = this.walled = this.offGlass = false;
    this.predictedAt = -1;
    this.bounceAt = this.hitAt = -1;
    this.mine = false;
    this.hasPath = false;
  }

  /** The ball met the floor. */
  floor(): void {
    if (this.bounced) this.incoming = false; // twice: dead
    this.bounced = true;
    this.predictedAt = -1;
  }

  /** The ball met the glass or the mesh. */
  wall(): void {
    this.walled = true;
    this.predictedAt = -1;
  }

  /** Once per frame; null when there is nothing to read (no rally, a replay, a spectator). */
  update(dt: number, i: Incoming | null): void {
    if (i && this.incoming) {
      if (i.at !== this.predictedAt) this.predict(i);
      // The clock follows our feet, so it is worked out every frame.
      this.time(i);
    } else {
      this.mine = false;
      this.hitAt = -1;
      // The next Rally is announced before its serve is on screen: the last point's ball must not count.
      if (!i) this.incoming = false;
    }
    const now = i?.now ?? 0;
    this.hitIn = i && this.mine && this.hitAt >= 0 ? this.hitAt - now : null;
    this.clock = this.offGlass && !this.walled ? null : this.hitIn;
    // A chance now, before any wall: the spot and the clock are enough.
    const inReach = this.hitIn !== null && !this.offGlass;
    this.overhead = this.hitIn !== null && this.hitHeight > SHOT.smashHeight && i !== null && Math.abs(i.me.z) <= SHOT.smashMaxDistM;

    const toBounce = this.bounceAt - now;
    const ringOn = this.mine && this.bounceAt >= 0 && toBounce > -0.02;
    this.showRing = ease(this.showRing, ringOn ? 1 : 0, dt, ringOn ? 0.08 : 0.05);
    this.ring.visible = this.showRing > 0.01;
    this.ring.material.uniforms.uOpacity!.value = LANDING.opacity * this.showRing;
    this.showGap = ease(this.showGap, inReach ? 0 : 1, dt, 0.08);
    if (ringOn) {
      const left = Math.min(1, Math.max(0, toBounce) / LANDING.closeS);
      this.ring.material.uniforms.uFar!.value = this.showGap;
      this.ring.material.uniforms.uGap!.value = LANDING.from * left;
      this.ring.material.uniforms.uGapA!.value = 0.75 * smooth(1 - left, 0, 0.35) * this.showGap;
    }

    const pathOn = this.mine && this.hasPath && !inReach;
    this.showPath = ease(this.showPath, pathOn ? 1 : 0, dt, 0.09);
    this.dots.visible = this.wallMark.visible = this.showPath > 0.01 && this.dots.geometry.instanceCount > 0;
    if (i) this.dots.material.uniforms.uNow!.value = now % 1000;
    this.dots.material.uniforms.uOpacity!.value = 0.62 * this.showPath;
    const wallLeft = this.wallAt - now;
    this.wallMark.material.uniforms.uOpacity!.value = 0.6 * this.showPath * smooth(wallLeft, -0.1, 0.05);
  }

  private wallAt = -1;

  /** Fly the ball on from the snapshot, and lay the marks where it goes. */
  private predict(i: Incoming): void {
    this.predictedAt = i.at;
    const f = this.flight;
    f.predict(i.pos, i.vel, this.bounced ? "rolling" : this.spin);
    if (this.bounced) return; // The marks were laid before the bounce; from here they only fade.
    const b = f.bounce;
    if (b.t < 0 || f.hitsNet || f.wallFirst || Math.sign(b.z) !== i.side) {
      this.mine = false;
      this.bounceAt = -1;
      this.hasPath = false;
      return;
    }
    this.bounceAt = i.at + b.t;
    this.ring.position.set(b.x, MARK_Y.landing, b.z);
    const end = f.second.t >= 0 ? f.second.t : Infinity;
    const k = Math.min(f.count - 1, Math.round(Math.min(b.t + LANDING.meetS, end) * 60)) * 3;
    MEET.x = f.path[k]!;
    MEET.z = f.path[k + 2]!;
    this.mine = isMine(MEET, i.me, i.partner, this.mine);
    this.hasPath = f.wall.t >= 0;
    if (this.hasPath) this.layPath(i.at);
  }

  /** Dots along the ground from the bounce to the wall and a little way back out. */
  private layPath(at: number): void {
    const f = this.flight;
    const w = f.wall;
    this.wallAt = at + w.t;
    const until = Math.min(w.t + LANDING.afterWallS, f.second.t >= 0 ? f.second.t : Infinity);
    let n = 0;
    let since = 0;
    for (let s = Math.ceil(f.bounce.t * 60) + 1; s < f.count && s / 60 < until && n < LANDING.dots; s++) {
      const x = f.path[s * 3]!;
      const z = f.path[s * 3 + 2]!;
      since += Math.hypot(x - f.path[s * 3 - 3]!, z - f.path[s * 3 - 1]!);
      if (since < LANDING.dotEveryM) continue;
      since -= LANDING.dotEveryM;
      const t = s / 60;
      // Bright on the way in, trailing off on the way out: that part is ours to judge.
      const strength = t < w.t ? 1 : 0.9 * (1 - (t - w.t) / LANDING.afterWallS);
      this.dotAttr.setXYZW(n++, x, z, (at + t) % 1000, strength);
    }
    this.dotAttr.needsUpdate = true;
    this.dots.geometry.instanceCount = n;
    const back = COURT.length / 2 - Math.abs(w.z) < COURT.width / 2 - Math.abs(w.x);
    this.wallMark.position.set(back ? w.x : Math.sign(w.x) * (COURT.width / 2 - 0.02), w.y, back ? Math.sign(w.z) * (COURT.length / 2 - 0.02) : w.z);
    this.wallMark.rotation.set(back ? Math.PI / 2 : 0, 0, back ? 0 : Math.PI / 2);
  }

  /** When the ball will be closest to our racket, from where we stand now. */
  private time(i: Incoming): void {
    const f = this.flight;
    const age = i.now - i.at;
    // A serve must bounce first. Look back a little, so the clock can run just past zero.
    const from = this.serve && !this.bounced ? f.bounce.t : Math.max(0, age - 0.12);
    const t = f.closest(i.me.x, PLAYER.racketHeight, i.me.z, from, PLAYER.reach);
    this.hitAt = t < 0 ? -1 : i.at + t;
    this.offGlass = this.walled || (t >= 0 && f.wall.t >= 0 && t > f.wall.t);
    if (t >= 0) this.hitHeight = f.path[Math.min(f.count - 1, Math.round(t * 60)) * 3 + 1]!;
  }
}

const MEET = { x: 0, z: 0 };
