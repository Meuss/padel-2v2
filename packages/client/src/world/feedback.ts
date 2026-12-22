/**
 * Hit feedback: everything the ball does to the world, and the world to the ball. The flash and
 * felt at the racket, the Timing gauge at the hitter's feet, the trail, sand and scuffs on the
 * turf, rings in the glass, a shiver in the mesh, dust off the net, and the small shake and
 * hit-stop of a Smash. The by-three has its own module (`spectacle.ts`).
 *
 * Every mesh is built once and pooled; the per-frame paths (`setBall`, `update`) write into
 * existing buffers and allocate nothing.
 */
import * as THREE from "three";
import {
  BALL,
  COURT,
  cageTopAt,
  leftCage,
  surfaceAt,
  type ContactEvent,
  type ShotEvent,
  type ShotKind,
  type Timing,
  type Vec3,
} from "@padel/shared";
import { PALETTE } from "./palette.js";
import { PREMULTIPLIED, Particles, type Burst } from "./particles.js";
import type { Quality } from "./quality.js";
import { Spectacle } from "./spectacle.js";
import { Trail, trailLook, type TrailLook } from "./trail.js";
import { MARK_Y, turfMark, type TurfMark } from "./turfmark.js";

const HALF_W = COURT.width / 2;
const HALF_L = COURT.length / 2;

/** The gauge under the hitter: an arc read left to right as early, perfect, late. */
const ARC = {
  /** One per player is enough; a fifth shot reuses the oldest. */
  pool: 4,
  fadeS: 0.75,
  /** Where early and late sit on the arc (degrees from dead ahead). */
  offDeg: 34,
  /** The hitter's own gauge, and everyone else's. */
  ownOpacity: 1,
  othersOpacity: 0.5,
} as const;

const LABEL = {
  /** World size (m) of the word on the turf: tall, since the camera sees it at a slant. */
  w: 0.92,
  h: 0.5,
  /** It sits beside the hitter's feet, this far (m) out: clear of the body, and of a lunge's leg. */
  beside: 1.45,
  /** Hitters further than this (m) from the centre line are out wide. */
  wideM: 1.2,
  font: "700 92px 'Barlow Condensed', 'Arial Narrow', sans-serif",
} as const;

const TIMING_TEXT: Record<Timing, string> = { perfect: "PERFECT", early: "EARLY", late: "LATE" };

const FLASH = { pool: 4, durS: 0.13 } as const;
/** Size (m) of the flash at its peak, by Shot. */
const FLASH_SIZE: Record<ShotKind, number> = { drive: 0.95, serve: 0.95, lob: 0.7, drop: 0.5, smash: 1.7 };
const HALO = { pool: 3, durS: 0.26, toM: 1.15 } as const;
const PUFF = { pool: 6, durS: 0.55 } as const;
const SCUFF = { pool: 10, holdS: 5, fadeS: 3 } as const;
const WALL = { pool: 4, glassS: 0.95, meshS: 0.6, sizeM: 3.2 } as const;
const MARKER = { baseM: 0.2, perMetreM: 0.12, opacity: 0.55, fadePerMetre: 0.45 } as const;

/** Camera shake (m) at a Smash: a knock when it is ours, a nudge when it is not. */
const SHAKE = { own: 0.05, others: 0.022, hot: 1.4, decayS: 0.24 } as const;
/** Our own Smash holds the ball on the strings this long (s), then lets it catch up over `releaseS`. */
const HIT_STOP = { holdS: 0.045, releaseS: 0.13 } as const;

const FELT = new THREE.Color(PALETTE.ball).lerp(new THREE.Color("#ffffff"), 0.35);
const SAND = new THREE.Color(PALETTE.sand);
/** Embers run pale: pure orange light on blue turf turns pink and teal. */
const EMBER = new THREE.Color(PALETTE.timingEarly).lerp(new THREE.Color("#ffffff"), 0.3).multiplyScalar(1.4);
const HOT_FLASH = new THREE.Color(PALETTE.timingEarly).lerp(new THREE.Color("#ffffff"), 0.6);
const DUST = new THREE.Color("#dfe7ee");

const FUZZ: Burst = { count: 9, vel: [0, 0.5, 0], spread: [1.6, 1.4, 1.6], radius: 0.05, life: [0.25, 0.7], size: [0.014, 0.034], grow: 1, gravity: 1.6, drag: 4.5, opacity: 0.8, glow: 0.2 };
const GRAINS: Burst = { count: 16, vel: [0, 1.5, 0], spread: [1.2, 0.9, 1.2], radius: 0.05, life: [0.22, 0.55], size: [0.014, 0.036], grow: 1, gravity: 9.81, drag: 1.2, opacity: 0.85, glow: 0.05 };
const NET_DUST: Burst = { count: 16, vel: [0, 0.2, 0], spread: [0.7, 0.6, 0.5], radius: 0.16, life: [0.4, 1], size: [0.02, 0.07], grow: 2, gravity: 0.8, drag: 3, opacity: 0.4, glow: 0.1 };
const WALL_FUZZ: Burst = { ...FUZZ, count: 6, vel: [0, -0.1, 0], spread: [0.7, 0.7, 0.7], opacity: 0.6 };
const SPARKS: Burst = { count: 1, vel: [0, 0.4, 0], spread: [1.1, 1.1, 1.1], radius: 0.1, life: [0.2, 0.5], size: [0.02, 0.04], grow: 0.4, gravity: 2.5, drag: 2, opacity: 1, glow: 0.4 };
/** No Shot is this fast (m/s), even drawn across an uneven frame. */
const MAX_BALL_MS = 90;
/** A ball about to leave is at most this far (s) from the wall. */
const MAX_EXIT_S = 0.4;
/** A hot ball sheds an ember every this many metres. */
const SPARK_EVERY_M = 0.32;

/** Colour of the Timing gauge and its label. Pure. */
export function timingArcColor(t: Timing): string {
  return t === "perfect" ? PALETTE.timingPerfect : t === "early" ? PALETTE.timingEarly : PALETTE.timingLate;
}

/**
 * Where on screen the ball is drawn `ageS` after our Smash, as a share of the way from the racket
 * (0) to where it really is (1): held, then released to catch up. Pure.
 */
export function hitStopShare(ageS: number): number {
  const t = Math.min(1, Math.max(0, (ageS - HIT_STOP.holdS) / HIT_STOP.releaseS));
  return 1 - (1 - t) * (1 - t);
}

const EXIT: Vec3 = { x: 0, y: 0, z: 0 };

/** Where a ball at `p` moving at `v` clears the Cage: on along its way to the nearest wall it can reach, above the rail. Pure but for `out`. */
export function exitPoint(p: Readonly<Vec3>, v: Readonly<Vec3>, out: Vec3): Vec3 {
  const time = (at: number, speed: number, half: number) => (Math.abs(speed) < 0.5 ? Infinity : Math.max(0, (Math.sign(speed) * half - at) / speed));
  const tx = time(p.x, v.x, HALF_W);
  const tz = time(p.z, v.z, HALF_L);
  const t = Math.min(tx, tz);
  if (t <= MAX_EXIT_S) {
    out.x = p.x + v.x * t;
    out.y = p.y + v.y * t;
    out.z = p.z + v.z * t;
  } else {
    // Hardly moving: straight out over the nearest wall.
    const side = HALF_W - Math.abs(p.x) < HALF_L - Math.abs(p.z);
    out.x = side ? Math.sign(p.x) * HALF_W : p.x;
    out.y = p.y;
    out.z = side ? p.z : Math.sign(p.z || 1) * HALF_L;
  }
  out.y = Math.max(out.y, cageTopAt(out.x, out.z) + BALL.radius);
  return out;
}

/**
 * Where the Timing word goes, as a distance (m) along x from the hitter: beside them, away from the
 * ball, so neither it nor the body reaching for it covers the word. Out wide it goes toward the
 * middle instead, past the ball if it is there: the wall and the score bug are on the other side. Pure.
 */
export function labelOffset(x: number, ballX: number): number {
  const away = ballX > x ? -1 : 1;
  const side = Math.abs(x) > LABEL.wideM ? -Math.sign(x) : away;
  return side * (LABEL.beside + (side === away ? 0 : 0.7 * Math.abs(ballX - x)));
}

/** Canvas helpers return null where there is no DOM (tests). */
function makeCanvas(w: number, h: number): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext("2d");
}

function canvasTexture(ctx: CanvasRenderingContext2D): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** A soft white disc fading to transparent at the rim. */
function softDiscTexture(): THREE.CanvasTexture | null {
  const ctx = makeCanvas(64, 64);
  if (!ctx) return null;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.45, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return canvasTexture(ctx);
}

function labelTexture(t: Timing): THREE.CanvasTexture | null {
  const ctx = makeCanvas(368, 128);
  if (!ctx) return null;
  ctx.font = LABEL.font;
  (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "4px";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = timingArcColor(t);
  ctx.fillText(TIMING_TEXT[t], 184, 68);
  return canvasTexture(ctx);
}

/** A fixed set of objects reused round-robin; each lives for `dur` seconds once spawned. */
class Pool<T extends THREE.Object3D> {
  private ages: number[];
  private durs: number[];
  private next = 0;

  constructor(readonly items: T[]) {
    this.ages = items.map(() => Infinity);
    this.durs = items.map(() => 1);
    for (const it of items) it.visible = false;
  }

  /** Index of the slot to use for a new burst (the oldest one). */
  spawn(durS: number): number {
    const i = this.next;
    this.next = (this.next + 1) % this.items.length;
    this.ages[i] = 0;
    this.durs[i] = durS;
    this.items[i]!.visible = true;
    return i;
  }

  clear(): void {
    for (const it of this.items) it.visible = false;
  }

  /** Age every live item and call `apply(i, t)` with t in [0, 1); items past their life are hidden. */
  update(dtSec: number, apply: (i: number, t: number) => void): void {
    for (let i = 0; i < this.items.length; i++) {
      if (!this.items[i]!.visible) continue;
      const age = this.ages[i]! + dtSec;
      this.ages[i] = age;
      const t = age / this.durs[i]!;
      if (t >= 1) this.items[i]!.visible = false;
      else apply(i, t);
    }
  }
}

// ── Shaders ──────────────────────────────────────────────────────────────────

const BILLBOARD_VERTEX = /* glsl */ `
uniform float uSize;
varying vec2 vP;
void main() {
  vP = position.xy * 2.0;
  vec4 view = viewMatrix * vec4(modelMatrix[3].xyz, 1.0);
  view.xy += position.xy * uSize;
  gl_Position = projectionMatrix * view;
}`;

/** The strike: a white-hot core and a few hair-thin rays, turned at random, gone in a blink. */
const FLASH_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uT;
uniform float uTurn;
uniform float uRays;
varying vec2 vP;
void main() {
  float r = length(vP);
  float ang = atan(vP.y, vP.x) + uTurn;
  float fade = (1.0 - uT) * (1.0 - uT);
  float core = exp(-r * r * mix(38.0, 90.0, uT)) * mix(0.55, 2.2, uRays);
  float halo = exp(-r * 6.5) * mix(0.2, 0.4, uRays);
  // Seven uneven rays.
  float k = ang * 3.5;
  float ray = pow(abs(cos(k)), 60.0) * (0.55 + 0.45 * sin(floor(k / 3.14159 + 0.5) * 2.3 + uTurn * 3.0));
  float reach = smoothstep(0.98, 0.1, r / (0.45 + 0.55 * uT));
  float a = (core + halo + ray * reach * uRays) * fade * smoothstep(1.0, 0.8, r);
  // Covers a little of what is behind it, so its colour does not mix with the turf's.
  gl_FragColor = vec4(mix(uColor, vec3(1.0), clamp(core, 0.0, 1.0)) * a * 1.4, min(a, 1.0) * 0.6);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The sweet spot: one clean ring snapping outward, thinning as it goes. */
const HALO_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uT;
varying vec2 vP;
void main() {
  float r = length(vP);
  float front = 0.12 + 0.8 * (1.0 - pow(1.0 - uT, 4.0));
  float w = mix(0.05, 0.012, uT);
  float a = exp(-pow((r - front) / w, 2.0)) * (1.0 - uT) * 1.2;
  a += exp(-pow((r - front * 0.72) / (w * 0.7), 2.0)) * (1.0 - uT) * (1.0 - uT) * 0.45;
  gl_FragColor = vec4(uColor * a, a * 0.1);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const WALL_VERTEX = /* glsl */ `
varying vec2 vM;
void main() {
  vM = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/**
 * A hit on the cage. Glass: rings run out through the pane from a bright bruise, and the felt
 * leaves its print. Mesh: the wires around the hit catch the light one after another.
 */
const WALL_FRAGMENT = /* glsl */ `
uniform float uAge;
uniform float uStrength;
uniform float uMesh;
uniform vec4 uBounds; // the panel's extent around the hit, in metres: left, right, bottom, top
varying vec2 vM;
void main() {
  if (vM.x < uBounds.x || vM.x > uBounds.y || vM.y < uBounds.z || vM.y > uBounds.w) discard;
  float r = length(vM);
  float a;
  vec3 col;
  if (uMesh < 0.5) {
    float front = uAge * 5.2;
    float rings = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float w = 0.018 + 0.02 * fi + uAge * 0.05;
      rings += exp(-pow((r - front + fi * 0.19) / w, 2.0)) * (1.0 - fi * 0.3);
    }
    rings *= exp(-uAge * 5.0) * exp(-r * 0.9);
    float print_ = smoothstep(0.085, 0.05, r) * (0.55 + 0.45 * sin(vM.x * 260.0) * sin(vM.y * 210.0));
    float bruise = exp(-r * r * 90.0) * exp(-uAge * 16.0) * 0.6;
    a = rings * 0.75 + bruise + print_ * 0.4 * (1.0 - uAge / ${WALL.glassS.toFixed(2)});
    col = vec3(0.86, 0.95, 1.0);
  } else {
    // The 5 cm weave, displaced as it shivers.
    vec2 q = vM + vec2(sin(vM.y * 21.0 - uAge * 95.0), cos(vM.x * 24.0 - uAge * 88.0)) * 0.012 * exp(-uAge * 7.0);
    vec2 g = abs(fract(q / 0.05) - 0.5);
    vec2 fw = fwidth(q / 0.05);
    float wire = max(1.0 - smoothstep(0.09, 0.09 + fw.x * 1.5, g.x), 1.0 - smoothstep(0.09, 0.09 + fw.y * 1.5, g.y));
    wire = mix(wire, 0.35, smoothstep(0.35, 0.9, max(fw.x, fw.y)));
    float front = uAge * 4.5;
    float wave = exp(-pow((r - front) / 0.16, 2.0)) + 0.6 * exp(-r * 3.4) * (0.5 + 0.5 * sin(uAge * 80.0));
    a = wire * wave * exp(-uAge * 5.0) * exp(-r * 0.7) * 1.0 + exp(-r * r * 90.0) * exp(-uAge * 20.0) * 0.5;
    col = vec3(0.95, 0.97, 1.0);
  }
  a *= uStrength;
  if (a < 0.003) discard;
  gl_FragColor = vec4(col * a, a * 0.25);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const ARC_BODY = /* glsl */ `
  float r = length(vM);
  float deg = degrees(atan(-vM.x, vM.y)); // positive to the player's right
  // The scale: a hairline with a tick dead ahead.
  float in_ = 1.0 - smoothstep(56.0, 60.0, abs(deg));
  float scale = line(r - uR, 0.02) * in_ * 0.4;
  scale = max(scale, line(vM.x, 0.02) * step(0.0, vM.y) * step(abs(r - uR), 0.07) * 0.5);
  // The mark, sweeping open from where the swing met the ball.
  float d = abs(deg - uAt);
  float bar = line(r - uR, 0.085) * (1.0 - smoothstep(uSpan - 1.5, uSpan, d));
  col = mix(vec3(1.0), uColor, step(scale, bar));
  a = max(scale, bar);
  a = max(a, line(r - uEcho, 0.022) * uEchoA * in_);
  col = mix(col, uColor, step(0.01, uEchoA));`;

type ShaderMesh = THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

function billboard(name: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>): ShaderMesh {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial({ vertexShader: BILLBOARD_VERTEX, fragmentShader, uniforms: { uSize: { value: 1 }, uT: { value: 0 }, ...uniforms }, ...PREMULTIPLIED }),
  );
  m.name = name;
  m.frustumCulled = false;
  m.renderOrder = 5;
  return m;
}

/** How a frame's effects feed back into the camera. */
export interface FeedbackFrame {
  /** Camera shake amplitude (m). */
  shake: number;
}

export class Feedback {
  /** Called as a by-three leaves the Cage. */
  onByThree: (() => void) | null = null;

  private time = 0;
  private shakeAge = Infinity;
  private shakeSize = 0;
  private out: FeedbackFrame = { shake: 0 };
  private reduced = false;

  // The ball as drawn: where, how fast, and what it last did.
  private ball = new THREE.Vector3();
  private vel = new THREE.Vector3();
  private seen = false;
  private sampledAt = 0;
  private hot = false;
  private sparkIn = 0;
  private lastKind: ShotKind = "drive";
  /** z-sign of the half the last Shot was struck from. */
  private lastSide = 0;
  /** The last Shot has bounced where it should. */
  private bouncedFar = false;
  /** Out of the Cage by three: the ball blazes on until it is moved. */
  private gone = false;
  /** The umpire called it by three: it leaves now, seen or not. */
  private called = false;
  /** This point's by-three has been shown. */
  private shown = false;
  private holdAge = Infinity;
  private holdAt = new THREE.Vector3();
  private look: TrailLook = { fadeS: 0.2, halfWidth: 0.05, opacity: 0, heat: 0 };

  private trail = new Trail();
  private particles = new Particles(420);
  readonly spectacle: Spectacle;
  private marker: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private arcs: Pool<TurfMark>;
  private arcTiming: Timing[];
  private arcOpacity: number[];
  /** Who each label walks along with, and on which side (m, world x). */
  private labelAt: { at: { x: number; z: number }; dx: number }[] = [];
  private held = false;
  private labels: Pool<THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>;
  private labelTextures: Record<Timing, THREE.CanvasTexture | null>;
  private flashes: Pool<ShaderMesh>;
  /** Peak size of each flash. */
  private flashTo: number[];
  private halos: Pool<ShaderMesh>;
  private puffs: Pool<THREE.Sprite>;
  private puffTo: number[];
  private scuffs: Pool<THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>;
  private walls: Pool<ShaderMesh>;
  private wallDur: number[];
  private readonly pools: readonly Pool<THREE.Object3D>[];

  /** Every effect is cheap enough for both levels (the ground marker in particular stays on "low"). */
  constructor(scene: THREE.Scene, _quality: Quality) {
    const disc = softDiscTexture();
    scene.add(this.trail.mesh, this.particles.points);
    this.spectacle = new Spectacle(scene, this.particles);

    this.marker = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x000000, map: disc, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }),
    );
    this.marker.name = "ball-marker";
    this.marker.visible = false;
    scene.add(this.marker);

    this.arcs = new Pool(
      Array.from({ length: ARC.pool }, () => {
        const m = turfMark(
          "timing-arc",
          3.2,
          MARK_Y.arc,
          { uColor: { value: new THREE.Color() }, uR: { value: 0.95 }, uAt: { value: 0 }, uSpan: { value: 0 }, uEcho: { value: 1 }, uEchoA: { value: 0 } },
          "uniform vec3 uColor;\nuniform float uR;\nuniform float uAt;\nuniform float uSpan;\nuniform float uEcho;\nuniform float uEchoA;",
          ARC_BODY,
          0.4,
        );
        return m;
      }),
    );
    this.arcTiming = this.arcs.items.map(() => "perfect");
    this.arcOpacity = this.arcs.items.map(() => 1);

    this.labelTextures = { perfect: labelTexture("perfect"), early: labelTexture("early"), late: labelTexture("late") };
    const labelGeo = new THREE.PlaneGeometry(LABEL.w, LABEL.h).rotateX(-Math.PI / 2).rotateY(Math.PI);
    this.labels = new Pool(
      Array.from({ length: 2 }, () => {
        const m = new THREE.Mesh(
          labelGeo,
          new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, toneMapped: false }),
        );
        m.name = "timing-label";
        m.renderOrder = 2;
        return m;
      }),
    );

    this.flashes = new Pool(
      Array.from({ length: FLASH.pool }, () =>
        billboard("impact-flash", FLASH_FRAGMENT, { uColor: { value: new THREE.Color() }, uTurn: { value: 0 }, uRays: { value: 1 } }),
      ),
    );
    this.flashTo = this.flashes.items.map(() => 1);
    this.halos = new Pool(
      Array.from({ length: HALO.pool }, () => billboard("perfect-halo", HALO_FRAGMENT, { uColor: { value: new THREE.Color(PALETTE.timingPerfect).lerp(new THREE.Color("#ffffff"), 0.35).multiplyScalar(1.5) } })),
    );

    this.puffs = new Pool(
      Array.from({ length: PUFF.pool }, () => {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: disc, color: SAND, transparent: true, depthWrite: false }));
        s.name = "dust-puff";
        return s;
      }),
    );
    this.puffTo = this.puffs.items.map(() => 1);

    const scuffGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.scuffs = new Pool(
      Array.from({ length: SCUFF.pool }, () => {
        // Sand knocked aside: the darker pile shows for a while.
        const m = new THREE.Mesh(
          scuffGeo,
          new THREE.MeshBasicMaterial({ map: disc, color: "#0c2c4f", transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }),
        );
        m.name = "turf-scuff";
        m.position.y = MARK_Y.scuff;
        return m;
      }),
    );

    this.walls = new Pool(
      Array.from({ length: WALL.pool }, () => {
        const m = new THREE.Mesh(
          new THREE.PlaneGeometry(WALL.sizeM, WALL.sizeM),
          new THREE.ShaderMaterial({
            vertexShader: WALL_VERTEX,
            fragmentShader: WALL_FRAGMENT,
            uniforms: { uAge: { value: 0 }, uStrength: { value: 1 }, uMesh: { value: 0 }, uBounds: { value: new THREE.Vector4() } },
            side: THREE.DoubleSide,
            ...PREMULTIPLIED,
          }),
        );
        m.name = "cage-ripple";
        m.renderOrder = 3;
        return m;
      }),
    );
    this.wallDur = this.walls.items.map(() => 1);

    this.pools = [this.arcs, this.labels, this.flashes, this.halos, this.puffs, this.scuffs, this.walls];
    for (const pool of this.pools) {
      for (const it of pool.items) scene.add(it);
    }
  }

  /** Reduced motion: no shake, no hit-stop, no camera flashes. */
  setReducedMotion(on: boolean): void {
    this.reduced = on;
    this.spectacle.setReducedMotion(on);
  }

  /** A Shot: flash and felt at the ball, the Timing gauge under the hitter, and the weight of a Smash. `own`: the local player struck it. */
  shot(e: ShotEvent, hitterPos: { x: number; z: number }, own = false): void {
    const facing = hitterPos.z < 0 ? 1 : -1;
    const perfect = e.timing === "perfect";
    const smash = e.kind === "smash";
    const hot = e.hot === true;
    this.lastKind = e.kind;
    this.lastSide = -facing;
    this.bouncedFar = false;
    this.gone = this.called = this.shown = false;
    this.hot = hot;

    this.gauge(e.timing, hitterPos, facing, own ? e.pos.x : null);

    const f = this.flashes.spawn(smash || hot ? FLASH.durS * 1.4 : FLASH.durS);
    const flash = this.flashes.items[f]!;
    flash.position.set(e.pos.x, e.pos.y, e.pos.z);
    flash.material.uniforms.uTurn!.value = Math.random() * Math.PI * 2;
    // Off the sweet spot there is a dull glow and no rays.
    flash.material.uniforms.uRays!.value = perfect ? 1 : 0.1;
    (flash.material.uniforms.uColor!.value as THREE.Color).copy(hot ? HOT_FLASH : FELT);
    this.flashTo[f] = FLASH_SIZE[e.kind] * (perfect ? 1 : 0.65) * (hot ? 1.25 : 1);
    if (perfect) {
      const h = this.halos.spawn(HALO.durS);
      this.halos.items[h]!.position.copy(flash.position);
    }

    // Felt knocked loose, carried along by the ball.
    const kick = Math.min(1, (e.speed ?? 12) / 22);
    this.throwBurst(FUZZ, e.pos.x, e.pos.y, e.pos.z, FELT, smash ? 2.2 : 0.7 + kick * 0.6, 0, 0, facing * 2.2 * kick);
    if (hot) this.throwBurst(SPARKS, e.pos.x, e.pos.y, e.pos.z, EMBER, 14, 0, 0.6, facing * 2.5);

    if (smash) {
      this.shakeAge = 0;
      this.shakeSize = (own ? SHAKE.own : SHAKE.others) * (hot ? SHAKE.hot : 1);
      if (own && !this.reduced) {
        this.holdAge = 0;
        this.holdAt.set(e.pos.x, e.pos.y, e.pos.z);
      }
    }
  }

  private gauge(timing: Timing, at: { x: number; z: number }, facing: number, ballX: number | null): void {
    const own = ballX !== null;
    const yaw = facing > 0 ? 0 : Math.PI;
    const a = this.arcs.spawn(ARC.fadeS);
    const arc = this.arcs.items[a]!;
    arc.position.set(at.x, MARK_Y.arc, at.z);
    arc.rotation.y = yaw;
    this.arcTiming[a] = timing;
    this.arcOpacity[a] = own ? ARC.ownOpacity : ARC.othersOpacity;
    const u = arc.material.uniforms;
    (u.uColor!.value as THREE.Color).set(timingArcColor(timing));
    const off = timing === "perfect" ? 0 : timing === "early" ? -ARC.offDeg : ARC.offDeg;
    u.uAt!.value = off;
    this.sweepArc(a, 0);
    if (!own) return;

    const l = this.labels.spawn(ARC.fadeS);
    const label = this.labels.items[l]!;
    this.labelAt[l] = { at, dx: labelOffset(at.x, ballX) };
    this.fadeLabel(l, 0);
    label.rotation.y = yaw;
    const tex = this.labelTextures[timing];
    if (label.material.map !== tex) {
      label.material.map = tex;
      label.material.needsUpdate = true;
    }
  }

  /** The ball touching a surface. */
  contact(e: ContactEvent): void {
    const hit = Math.min(1, Math.max(0.15, (e.speed ?? 8) / 20));
    const { x, y, z } = e.pos;
    if (e.surface === "floor") {
      if (Math.sign(z) === -this.lastSide) this.bouncedFar = true;
      const i = this.puffs.spawn(PUFF.durS * (0.7 + 0.5 * hit));
      const puff = this.puffs.items[i]!;
      puff.position.set(x + this.vel.x * 0.012, 0.07, z + this.vel.z * 0.012);
      this.puffTo[i] = 0.45 + 0.75 * hit;
      this.throwBurst(GRAINS, x, 0.02, z, SAND, 0.4 + hit, this.vel.x * 0.12, hit * 0.9, this.vel.z * 0.12);
      const s = this.scuffs.spawn(SCUFF.holdS + SCUFF.fadeS);
      const scuff = this.scuffs.items[s]!;
      scuff.position.set(x, MARK_Y.scuff, z);
      // Longer the flatter the ball came in.
      const flat = Math.hypot(this.vel.x, this.vel.z) / (Math.abs(this.vel.y) + 4);
      scuff.rotation.y = Math.atan2(this.vel.x, this.vel.z);
      scuff.scale.set(0.15 + 0.05 * hit, 1, 0.17 + 0.16 * Math.min(2, flat) * (0.5 + hit));
    } else if (e.surface === "net") {
      this.throwBurst(NET_DUST, x, y, z, DUST, 0.5 + hit, 0, 0, 0);
    } else {
      this.wallHit(e.pos, hit, e.surface === "fence");
      this.throwBurst(WALL_FUZZ, x, y, z, FELT, 0.5 + hit, 0, 0, 0);
    }
  }

  private wallHit(p: Vec3, hit: number, mesh: boolean): void {
    // The back wall if the ball is nearer the end than the side.
    const back = HALF_L - Math.abs(p.z) <= HALF_W - Math.abs(p.x);
    const dur = mesh ? WALL.meshS : WALL.glassS;
    const i = this.walls.spawn(dur);
    this.wallDur[i] = dur;
    const w = this.walls.items[i]!;
    const inset = mesh ? 0.02 : 0.025;
    const bx = Math.sign(p.x) * (HALF_W - inset);
    const bz = Math.sign(p.z) * (HALF_L - inset);
    w.rotation.set(0, back ? 0 : Math.PI / 2, 0);
    w.position.set(back ? p.x : bx, p.y, back ? bz : p.z);
    const u = w.material.uniforms;
    u.uStrength!.value = 0.35 + 0.65 * hit;
    u.uMesh!.value = mesh ? 1 : 0;
    // Keep the ripple inside its own material: up to where the glass ends, or from there up.
    let top = 0;
    let bottom = 0;
    if (mesh) {
      top = cageTopAt(p.x, p.z);
      bottom = p.y;
      while (bottom > 0 && surfaceAt(p.x, bottom - 0.05, p.z) === "mesh") bottom -= 0.05;
    } else {
      top = p.y;
      while (top < COURT.wallHeight && surfaceAt(p.x, top + 0.05, p.z) === "glass") top += 0.05;
    }
    const half = back ? HALF_W : HALF_L;
    // Local +x is world +x on a back wall and world −z on a side wall.
    const along = back ? p.x : -p.z;
    (u.uBounds!.value as THREE.Vector4).set(-half - along, half - along, bottom - p.y, top - p.y);
  }

  /** `b` with its count scaled and a push added, without a new object per hit. */
  private throwBurst(b: Burst, x: number, y: number, z: number, color: THREE.Color, count: number, px: number, py: number, pz: number): void {
    const vel = SCRATCH.vel;
    vel[0] = b.vel[0] + px;
    vel[1] = b.vel[1] + py;
    vel[2] = b.vel[2] + pz;
    Object.assign(SCRATCH, b, { vel, count: Math.max(1, Math.round(b.count * count)) });
    this.particles.burst(SCRATCH, x, y, z, color);
  }

  /** Where to draw the ball this frame: where it is, except for the blink our own Smash holds it on the strings. */
  drawAt(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    out.set(x, y, z);
    if (this.holdAge < HIT_STOP.holdS + HIT_STOP.releaseS) {
      if (out.distanceToSquared(this.holdAt) < 64) out.lerpVectors(this.holdAt, out, hitStopShare(this.holdAge));
      else this.holdAge = Infinity;
    }
    return out;
  }

  /** The rendered ball position this frame: feeds the trail, the ground marker and the by-three. */
  setBall(x: number, y: number, z: number): void {
    const { ball, vel } = this;
    const dt = this.time - this.sampledAt;
    const moved = Math.hypot(x - ball.x, y - ball.y, z - ball.z);
    // Faster than any Shot (bar our own Smash catching up): it was moved, not struck.
    const jumped = moved > 2.5 || (dt > 0 && moved / dt > MAX_BALL_MS && this.holdAge > 0.3);
    // The ball was taken away before a frame showed it outside: it left from where it last was.
    if (jumped && this.called) this.byThreeDue();
    if (this.held || !this.seen || jumped) {
      this.trail.reset();
      vel.set(0, 0, 0);
      if (this.seen) this.hot = this.gone = false; // a new ball
    } else if (dt > 0) {
      const k = 1 - Math.exp(-dt / 0.03);
      vel.x += ((x - ball.x) / dt - vel.x) * k;
      vel.y += ((y - ball.y) / dt - vel.y) * k;
      vel.z += ((z - ball.z) / dt - vel.z) * k;
    }
    this.sampledAt = this.time;
    ball.set(x, y, z);
    this.seen = true;
    trailLook(vel.length(), this.hot || this.gone, this.look);
    if (!this.held) this.trail.sample(x, y, z, this.time, this.look.fadeS);

    if ((this.hot || this.gone) && !this.reduced) {
      this.sparkIn -= moved;
      if (this.sparkIn <= 0) {
        this.sparkIn = SPARK_EVERY_M;
        this.throwBurst(SPARKS, x, y, z, EMBER, 1, vel.x * 0.12, 0, vel.z * 0.12);
      }
    }
    if (this.lastKind === "smash" && this.bouncedFar && leftCage(ball)) this.leave(ball);

    const h = Math.max(0, y - BALL.radius);
    const inside = Math.abs(x) < HALF_W && Math.abs(z) < HALF_L;
    this.marker.visible = inside;
    this.marker.position.set(x, MARK_Y.ball, z);
    this.marker.scale.setScalar(MARKER.baseM + MARKER.perMetreM * h);
    this.marker.material.opacity = MARKER.opacity / (1 + MARKER.fadePerMetre * h);
  }

  /** The ball is in the server's hand, or on its way there: no trail. */
  setHeld(on: boolean): void {
    this.held = on;
  }

  /** The point was called by three: watch for the ball leaving. Safe to repeat. */
  expectByThree(): void {
    this.called = true;
  }

  /** The ball must be out by now: if no frame showed it, it leaves from where it was heading. */
  byThreeDue(): void {
    if (this.seen && !this.shown) this.leave(exitPoint(this.ball, this.vel, EXIT));
  }

  /** Once per point (and once more in its replay). */
  private leave(at: Readonly<Vec3>): void {
    if (this.shown) return;
    this.shown = this.gone = true;
    // On the rail it cleared: a high ball is already above the Player cam's frame.
    this.spectacle.byThree(at.x, Math.min(at.y, cageTopAt(at.x, at.z) + 0.4), at.z);
    this.shakeAge = 0;
    this.shakeSize = SHAKE.own;
    this.onByThree?.();
  }

  /** The picture cuts (a replay starts or ends, a new welcome): nothing of the last one stays, and the ball starts afresh. */
  reset(): void {
    this.trail.reset();
    this.spectacle.reset();
    this.particles.clear();
    for (const pool of this.pools) pool.clear();
    this.marker.visible = false;
    this.seen = this.hot = this.gone = this.bouncedFar = this.called = this.shown = false;
    this.holdAge = Infinity;
  }

  /** Advance every effect; returns what the camera should do this frame. */
  update(dtSec: number): FeedbackFrame {
    this.time += dtSec;
    this.holdAge += dtSec;
    this.trail.update(this.time, this.look, this.hot || this.gone);
    this.particles.update(dtSec);
    this.spectacle.update(dtSec);
    this.arcs.update(dtSec, this.sweepArc);
    this.labels.update(dtSec, this.fadeLabel);
    this.flashes.update(dtSec, this.burstFlash);
    this.halos.update(dtSec, this.spreadHalo);
    this.puffs.update(dtSec, this.growPuff);
    this.scuffs.update(dtSec, this.fadeScuff);
    this.walls.update(dtSec, this.shiverWall);

    this.shakeAge += dtSec;
    const left = Math.max(0, 1 - this.shakeAge / SHAKE.decayS);
    this.out.shake = this.reduced ? 0 : this.shakeSize * left * left;
    return this.out;
  }

  /** Nothing changes with quality yet; kept so quality changes reach every world module. */
  setQuality(_q: Quality): void {}

  // Pool callbacks, bound once so `update` allocates nothing.
  private sweepArc = (i: number, t: number): void => {
    const u = this.arcs.items[i]!.material.uniforms;
    const perfect = this.arcTiming[i] === "perfect";
    const open = 1 - Math.pow(1 - Math.min(1, t * 5), 3);
    // Perfect fills the whole scale from the middle and sends an echo out; the others mark their spot.
    u.uSpan!.value = (perfect ? 58 : 13) * open;
    u.uEcho!.value = 0.95 + 0.5 * (1 - Math.pow(1 - t, 3));
    u.uEchoA!.value = perfect ? 0.8 * (1 - t) * (1 - t) * open : 0;
    u.uOpacity!.value = this.arcOpacity[i]! * (1 - Math.pow(Math.max(0, t - 0.35) / 0.65, 2));
  };

  private fadeLabel = (i: number, t: number): void => {
    const label = this.labels.items[i]!;
    const { at, dx } = this.labelAt[i]!;
    label.position.set(at.x + dx, MARK_Y.arc, at.z);
    label.material.opacity = Math.min(1, t * 12) * (1 - Math.pow(Math.max(0, t - 0.45) / 0.55, 2));
  };

  private burstFlash = (i: number, t: number): void => {
    const u = this.flashes.items[i]!.material.uniforms;
    u.uT!.value = t;
    u.uSize!.value = this.flashTo[i]!;
  };

  private spreadHalo = (i: number, t: number): void => {
    const u = this.halos.items[i]!.material.uniforms;
    u.uT!.value = t;
    u.uSize!.value = HALO.toM;
  };

  private growPuff = (i: number, t: number): void => {
    const s = this.puffs.items[i]!;
    const grow = 1 - (1 - t) * (1 - t);
    const size = 0.12 + (this.puffTo[i]! - 0.12) * grow;
    s.scale.set(size, size * 0.5, 1);
    s.position.y = 0.05 + size * 0.2;
    s.material.opacity = 0.42 * (1 - t) * (1 - t);
  };

  private fadeScuff = (i: number, t: number): void => {
    const hold = SCUFF.holdS / (SCUFF.holdS + SCUFF.fadeS);
    this.scuffs.items[i]!.material.opacity = 0.34 * (t < hold ? 1 : 1 - (t - hold) / (1 - hold));
  };

  private shiverWall = (i: number, t: number): void => {
    this.walls.items[i]!.material.uniforms.uAge!.value = t * this.wallDur[i]!;
  };
}

/** Reused by `throwBurst`. */
const SCRATCH: { -readonly [K in keyof Burst]: Burst[K] } & { vel: [number, number, number] } = { ...FUZZ, vel: [0, 0, 0] };
