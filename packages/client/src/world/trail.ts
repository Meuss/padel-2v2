/**
 * The ball's trail: a tapered ribbon through where it has just been, facing the camera. It is
 * the speed gauge of the picture: a slow ball leaves a breath, a hard one a streak whose heart
 * burns white, a hot one an ember edge.
 */
import * as THREE from "three";
import { PALETTE } from "./palette.js";
import { PREMULTIPLIED } from "./particles.js";

const TRAIL = {
  points: 26,
  /** A jump longer than this between frames is a teleport (new serve, held ball): restart the trail. */
  teleportM: 2.5,
} as const;

/** How the trail looks at a given ball speed. */
export interface TrailLook {
  /** Seconds a point stays visible. */
  fadeS: number;
  /** Half-width (m) at the ball; it tapers to zero at the tail. */
  halfWidth: number;
  opacity: number;
  /** 0 = pure optic, 1 = a white heart. */
  heat: number;
}

/** The slowest ball that leaves a trail, and the speed (m/s) of a full one. */
const SPEED = { from: 3, full: 26 } as const;

/** The trail for a ball at `speed` (m/s), written into `out`; a hot ball burns whatever its speed. Pure. */
export function trailLook(speed: number, hot: boolean, out: TrailLook): TrailLook {
  const t = Math.min(1, Math.max(0, (speed - SPEED.from) / (SPEED.full - SPEED.from)));
  const s = t * t * (3 - 2 * t);
  out.fadeS = 0.13 + 0.08 * s + (hot ? 0.12 : 0);
  out.halfWidth = 0.055 + 0.025 * s + (hot ? 0.035 : 0);
  out.opacity = Math.min(1, t * 5) * (0.3 + 0.32 * s + (hot ? 0.3 : 0));
  out.heat = hot ? 1 : Math.max(0, (s - 0.35) / 0.65);
  return out;
}

/** Opacity of a trail point `ageS` old: 1 → 0 over `fadeS`. Pure. */
export function trailOpacity(ageS: number, fadeS: number): number {
  return Math.min(1, Math.max(0, 1 - ageS / fadeS));
}

const VERTEX = /* glsl */ `
attribute vec3 aDir;
attribute float aSide;
attribute float aTaper;
attribute float aAlpha;
uniform float uHalfWidth;
varying float vAlpha;
varying float vSide;
varying float vTaper;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  // Widen across the direction of travel, facing the camera; never so thin that its heart falls between pixels.
  vec3 to = cameraPosition - world.xyz;
  vec3 across = cross(aDir, to);
  float len = length(across);
  float width = max(uHalfWidth * aTaper, length(to) * 0.0011);
  if (len > 1e-6) world.xyz += across / len * aSide * width;
  vAlpha = aAlpha;
  vSide = aSide;
  vTaper = aTaper;
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uEmber;
uniform float uHeat;
uniform float uHot;
varying float vAlpha;
varying float vSide;
varying float vTaper;
void main() {
  float across = 1.0 - vSide * vSide;
  float heart = across * across * vTaper * vTaper;
  // Hot: the colour cools from the ball back, optic to ember.
  vec3 body = mix(uColor, uEmber, uHot * (1.0 - vTaper * across * 0.8));
  vec3 col = mix(body, vec3(1.0, 1.0, 0.72) * 1.15, heart * (0.05 + 0.45 * uHeat));
  float a = vAlpha * across;
  // Mostly light, with a little body so it still reads over a white line.
  gl_FragColor = vec4(col * a, a * 0.45);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const EMBER = new THREE.Color(PALETTE.timingEarly).multiplyScalar(1.5);

export class Trail {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  /** Sample 0 is always the ball; 1.. are older samples, newest first. */
  private pts = new Float32Array(TRAIL.points * 3);
  private stamps = new Float64Array(TRAIL.points);
  private pos: THREE.BufferAttribute;
  private dir: THREE.BufferAttribute;
  private alpha: THREE.BufferAttribute;
  private started = false;

  constructor() {
    const n = TRAIL.points;
    const g = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3);
    this.dir = new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3);
    this.alpha = new THREE.BufferAttribute(new Float32Array(n * 2), 1);
    for (const a of [this.pos, this.dir, this.alpha]) a.setUsage(THREE.DynamicDrawUsage);
    const side = new Float32Array(n * 2);
    const taper = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      side[i * 2] = -1;
      side[i * 2 + 1] = 1;
      taper[i * 2] = taper[i * 2 + 1] = 1 - i / (n - 1);
    }
    const index: number[] = [];
    for (let i = 0; i < n - 1; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    g.setAttribute("position", this.pos);
    g.setAttribute("aDir", this.dir);
    g.setAttribute("aAlpha", this.alpha);
    g.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
    g.setAttribute("aTaper", new THREE.BufferAttribute(taper, 1));
    g.setIndex(index);
    this.mesh = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        uniforms: {
          uColor: { value: new THREE.Color(PALETTE.ball) },
          uEmber: { value: EMBER },
          uHalfWidth: { value: 0.05 },
          uHeat: { value: 0 },
          uHot: { value: 0 },
        },
        side: THREE.DoubleSide,
        ...PREMULTIPLIED,
      }),
    );
    this.mesh.name = "ball-trail";
    // The vertices move every frame; the bounding sphere would always be stale.
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 3;
  }

  /** Record the ball at `now`; older samples are kept every `fadeS / (points - 1)` seconds. */
  sample(x: number, y: number, z: number, now: number, fadeS: number): void {
    const p = this.pts;
    const jump = Math.hypot(x - p[0]!, y - p[1]!, z - p[2]!);
    if (!this.started || jump > TRAIL.teleportM) {
      for (let i = 0; i < TRAIL.points; i++) {
        p[i * 3] = x;
        p[i * 3 + 1] = y;
        p[i * 3 + 2] = z;
        this.stamps[i] = now;
      }
      this.started = true;
      this.mesh.visible = true;
      return;
    }
    if (now - this.stamps[1]! >= fadeS / (TRAIL.points - 1)) {
      p.copyWithin(6, 3, (TRAIL.points - 1) * 3);
      this.stamps.copyWithin(2, 1, TRAIL.points - 1);
      p[3] = x;
      p[4] = y;
      p[5] = z;
      this.stamps[1] = now;
    }
    p[0] = x;
    p[1] = y;
    p[2] = z;
    this.stamps[0] = now;
  }

  /** Forget the ball: hidden until the next sample starts a fresh trail. */
  reset(): void {
    this.started = false;
    this.mesh.visible = false;
  }

  /** Rebuild the ribbon's vertices for `now`. */
  update(now: number, look: TrailLook, hot: boolean): void {
    if (!this.started) return;
    const n = TRAIL.points;
    const p = this.pts;
    const pos = this.pos.array as Float32Array;
    const dir = this.dir.array as Float32Array;
    const alpha = this.alpha.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const prev = Math.max(0, i - 1) * 3;
      const next = Math.min(n - 1, i + 1) * 3;
      const dx = p[prev]! - p[next]!;
      const dy = p[prev + 1]! - p[next + 1]!;
      const dz = p[prev + 2]! - p[next + 2]!;
      const a = trailOpacity(now - this.stamps[i]!, look.fadeS) * look.opacity;
      for (let s = 0; s < 2; s++) {
        const v = i * 2 + s;
        pos[v * 3] = p[i * 3]!;
        pos[v * 3 + 1] = p[i * 3 + 1]!;
        pos[v * 3 + 2] = p[i * 3 + 2]!;
        dir[v * 3] = dx;
        dir[v * 3 + 1] = dy;
        dir[v * 3 + 2] = dz;
        alpha[v] = a;
      }
    }
    this.pos.needsUpdate = true;
    this.dir.needsUpdate = true;
    this.alpha.needsUpdate = true;
    const u = this.mesh.material.uniforms;
    u.uHalfWidth!.value = look.halfWidth;
    u.uHeat!.value = look.heat;
    u.uHot!.value = hot ? 1 : 0;
  }
}
