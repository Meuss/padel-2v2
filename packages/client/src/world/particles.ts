/**
 * Dust, sand, felt and embers: one pool of soft points, thrown by the CPU and flown by the GPU.
 * A burst writes its launch state once; the vertex shader integrates gravity and drag from the
 * clock, so a hundred grains in the air cost a frame nothing but their pixels.
 */
import * as THREE from "three";

export interface Burst {
  count: number;
  /** Mean velocity (m/s), and how far each grain strays from it. */
  vel: readonly [number, number, number];
  spread: readonly [number, number, number];
  /** Radius (m) of the volume they start in. */
  radius: number;
  life: readonly [number, number];
  /** Diameter (m). */
  size: readonly [number, number];
  /** Growth over a life: 1 keeps the size, 3 billows. */
  grow: number;
  gravity: number;
  drag: number;
  opacity: number;
  /** 0 = matter lit by the hall, 1 = light. */
  glow: number;
}

const VERTEX = /* glsl */ `
attribute vec3 aVel;
attribute vec4 aLife; // birth (s), life (s), size (m), growth
attribute vec4 aPhys; // gravity, drag, opacity, glow
attribute vec3 aColor;
uniform float uTime;
uniform float uHeight; // of the drawing buffer (px)
varying vec3 vColor;
varying float vAlpha;
varying float vGlow;
void main() {
  float age = uTime - aLife.x;
  float u = age / aLife.y;
  if (age < 0.0 || u >= 1.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float k = max(aPhys.y, 0.01);
  float e = (1.0 - exp(-k * age)) / k;
  vec3 p = position + aVel * e;
  p.y -= aPhys.x * (age - e) / k;
  p.y = max(p.y, 0.012);
  float size = aLife.z * mix(1.0, aLife.w, 1.0 - (1.0 - u) * (1.0 - u));
  vec4 view = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * view;
  float px = size * projectionMatrix[1][1] * 0.5 * uHeight / -view.z;
  // Under a pixel and a half a point flickers: hold its size and thin it instead.
  gl_PointSize = max(px, 1.5);
  vAlpha = aPhys.z * pow(1.0 - u, 1.4) * min(1.0, u * 14.0 + 0.3) * min(1.0, px * px / 2.25);
  vColor = aColor;
  vGlow = aPhys.w;
}`;

const FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vGlow;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = dot(d, d);
  if (r > 1.0) discard;
  float a = (1.0 - r) * (1.0 - r) * vAlpha;
  gl_FragColor = vec4(vColor * a, a * (1.0 - vGlow));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Premultiplied blending: matter covers, light adds, in one draw. */
export const PREMULTIPLIED = {
  transparent: true,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
} as const;

export class Particles {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly attrs: Record<"position" | "aVel" | "aLife" | "aPhys" | "aColor", THREE.BufferAttribute>;
  private next = 0;
  private time = 0;
  /** Nothing is alive after this: the draw is skipped. */
  private aliveUntil = -1;
  private readonly size = new THREE.Vector2();

  constructor(private readonly capacity: number) {
    const g = new THREE.BufferGeometry();
    const attr = (n: number) => new THREE.BufferAttribute(new Float32Array(capacity * n), n).setUsage(THREE.DynamicDrawUsage) as THREE.BufferAttribute;
    this.attrs = { position: attr(3), aVel: attr(3), aLife: attr(4), aPhys: attr(4), aColor: attr(3) };
    for (const [name, a] of Object.entries(this.attrs)) g.setAttribute(name, a);
    this.killAll();
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uTime: { value: 0 }, uHeight: { value: 900 } },
      ...PREMULTIPLIED,
    });
    this.points = new THREE.Points(g, material);
    this.points.name = "particles";
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 4;
    this.points.onBeforeRender = (renderer) => {
      const target = renderer.getRenderTarget();
      material.uniforms.uHeight!.value = target ? target.height : renderer.getDrawingBufferSize(this.size).y;
    };
  }

  /** Throw a burst from (x, y, z). The oldest grains make room when the pool is full. */
  burst(b: Burst, x: number, y: number, z: number, color: THREE.Color): void {
    const { position, aVel, aLife, aPhys, aColor } = this.attrs;
    for (let n = 0; n < b.count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % this.capacity;
      const life = b.life[0] + (b.life[1] - b.life[0]) * Math.random();
      const tint = 0.85 + 0.3 * Math.random();
      position.setXYZ(i, x + spread(b.radius), Math.max(0.01, y + spread(b.radius)), z + spread(b.radius));
      aVel.setXYZ(i, b.vel[0] + spread(b.spread[0]), b.vel[1] + spread(b.spread[1]), b.vel[2] + spread(b.spread[2]));
      aLife.setXYZW(i, this.time, life, b.size[0] + (b.size[1] - b.size[0]) * Math.random(), b.grow);
      aPhys.setXYZW(i, b.gravity, b.drag, b.opacity * (0.6 + 0.4 * Math.random()), b.glow);
      aColor.setXYZ(i, color.r * tint, color.g * tint, color.b * tint);
    }
    for (const a of Object.values(this.attrs)) a.needsUpdate = true;
    this.aliveUntil = Math.max(this.aliveUntil, this.time + b.life[1]);
    this.points.visible = true;
  }

  /** Every grain gone at once. */
  clear(): void {
    this.killAll();
    this.points.visible = false;
  }

  /** Every grain born long ago with a short life. The life must stay positive: the shader hides a grain once age / life passes 1. */
  private killAll(): void {
    const { aLife } = this.attrs;
    for (let i = 0; i < this.capacity; i++) aLife.setXYZW(i, -99, 1, 0, 1);
    aLife.needsUpdate = true;
  }

  update(dtSec: number): void {
    if (!this.points.visible) return;
    this.time += dtSec;
    this.points.material.uniforms.uTime!.value = this.time;
    if (this.time > this.aliveUntil) this.points.visible = false;
  }
}

/** −r to r, bunched toward the middle. */
const spread = (r: number): number => (Math.random() + Math.random() - 1) * r;
