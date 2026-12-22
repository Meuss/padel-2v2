/**
 * The ball: optic-yellow felt with its white seam. It rolls with its flight, so the seam shows the
 * spin, and stretches slightly along its path at speed, as a camera's shutter would draw it.
 * Far away it is drawn a little larger than life, so it never gets lost at the other end.
 */
import * as THREE from "three";
import { BALL } from "@padel/shared";
import { PALETTE } from "./palette.js";

const TEX_W = 256;
const TEX_H = 128;
/** The stretch: length added per m/s of speed (a 1/180 s shutter), and its cap. */
const STRETCH_PER_MS = 0.032;
const STRETCH_MAX = 1.1;
/** Speed under which the ball is drawn round (a held or rolling ball). */
const STRETCH_FROM = 6;
/** A jump longer than this between frames is a teleport (new serve), not a flight. */
const TELEPORT_M = 2.5;
/** Seam rotation per metre travelled, as a share of pure rolling (a full roll would strobe). */
const SPIN_SHARE = 0.16;

/** How much longer than wide the ball is drawn at `speed` (m/s). Pure. */
export function ballStretch(speed: number): number {
  return 1 + Math.min(STRETCH_MAX, Math.max(0, speed - STRETCH_FROM) * STRETCH_PER_MS);
}

/** How much larger than life the ball is drawn `dist` metres from the camera. Pure. */
export function ballScaleAt(dist: number): number {
  return 1 + 0.45 * THREE.MathUtils.smoothstep(dist, 12, 30);
}

/** Felt and seam as an equirectangular map: the classic seam curve, by distance. */
function feltTexture(): THREE.DataTexture {
  const curve: [number, number, number][] = [];
  const a = 0.75;
  const b = 0.25;
  const c = 2 * Math.sqrt(a * b);
  for (let i = 0; i < 160; i++) {
    const t = (i / 160) * Math.PI * 2;
    curve.push([a * Math.cos(t) + b * Math.cos(3 * t), a * Math.sin(t) - b * Math.sin(3 * t), c * Math.sin(2 * t)]);
  }
  const felt = new THREE.Color(PALETTE.ball).convertLinearToSRGB();
  const seam = new THREE.Color("#fbfdf0").convertLinearToSRGB();
  const data = new Uint8Array(TEX_W * TEX_H * 4);
  let seed = 7;
  for (let y = 0; y < TEX_H; y++) {
    const phi = ((y + 0.5) / TEX_H) * Math.PI;
    for (let x = 0; x < TEX_W; x++) {
      const th = ((x + 0.5) / TEX_W) * Math.PI * 2;
      const p = [-Math.cos(th) * Math.sin(phi), Math.cos(phi), Math.sin(th) * Math.sin(phi)] as const;
      let dot = -1;
      for (const q of curve) dot = Math.max(dot, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]);
      const d = Math.acos(Math.min(1, dot));
      const s = 1 - THREE.MathUtils.smoothstep(d, 0.075, 0.125);
      const groove = 1 - 0.3 * Math.max(0, 1 - Math.abs(d - 0.13) / 0.05);
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const fuzz = 0.9 + 0.1 * (seed / 0x100000000);
      const i = ((TEX_H - 1 - y) * TEX_W + x) * 4;
      data[i] = 255 * Math.min(1, (felt.r + (seam.r - felt.r) * s) * groove * fuzz);
      data[i + 1] = 255 * Math.min(1, (felt.g + (seam.g - felt.g) * s) * groove * fuzz);
      data[i + 2] = 255 * Math.min(1, (felt.b + (seam.b - felt.b) * s) * groove * fuzz);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, TEX_W, TEX_H, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

const X = new THREE.Vector3(1, 0, 0);

export class BallView {
  /** Placed at the ball; its local +x points along the flight. */
  readonly root = new THREE.Group();
  private readonly felt: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
  private readonly spin = new THREE.Quaternion();
  private readonly at = new THREE.Vector3(0, 1, 0);
  private readonly vel = new THREE.Vector3();
  private readonly dir = new THREE.Vector3(1, 0, 0);
  private readonly axis = new THREE.Vector3();
  private readonly step = new THREE.Quaternion();

  constructor() {
    const map = feltTexture();
    this.felt = new THREE.Mesh(
      new THREE.SphereGeometry(BALL.radius, 28, 20),
      // The only optic-yellow object; a faint self-glow keeps it readable against the night.
      new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.42, roughness: 0.95 }),
    );
    // Fuzz: the felt's fibres catch light all round the silhouette.
    this.felt.material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `float fuzz = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.5);
        outgoingLight += diffuseColor.rgb * fuzz * 0.55;
        #include <opaque_fragment>`,
      );
    };
    this.felt.castShadow = true;
    this.root.name = "ball";
    this.root.position.copy(this.at);
    this.root.add(this.felt);
  }

  /** Which way along z the ball is travelling. */
  get headingZ(): -1 | 1 {
    return this.vel.z < 0 ? -1 : 1;
  }

  get speed(): number {
    return this.vel.length();
  }

  /** Move the ball; `dtSec` is the time since the last call, for its speed. */
  set(x: number, y: number, z: number, dtSec: number, camera: THREE.Vector3): void {
    const { at, vel, axis } = this;
    axis.set(x - at.x, y - at.y, z - at.z);
    const moved = axis.length();
    if (dtSec > 0) {
      if (moved > TELEPORT_M) vel.set(0, 0, 0);
      // Smoothed a little: the interpolated path has small steps at each snapshot.
      else vel.lerp(axis.divideScalar(dtSec), 1 - Math.exp(-dtSec * 40));
    }
    at.set(x, y, z);
    const speed = vel.length();
    if (speed > 0.5) this.dir.copy(vel).divideScalar(speed);

    // Topspin about the horizontal axis across the flight.
    if (moved <= TELEPORT_M && moved > 1e-5) {
      axis.set(this.dir.z, 0, -this.dir.x);
      if (axis.lengthSq() > 1e-4) {
        this.step.setFromAxisAngle(axis.normalize(), (moved / BALL.radius) * SPIN_SHARE);
        this.spin.premultiply(this.step);
      }
    }

    this.root.position.copy(at);
    this.root.quaternion.setFromUnitVectors(X, this.dir);
    const k = ballScaleAt(camera.distanceTo(at));
    const s = ballStretch(speed);
    // Slimmer as it lengthens, so the streak keeps the ball's weight.
    const thin = k / Math.pow(s, 0.2);
    this.root.scale.set(k * s, thin, thin);
    this.felt.quaternion.copy(this.root.quaternion).invert().multiply(this.spin);
  }
}
