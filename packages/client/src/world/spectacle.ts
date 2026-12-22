/**
 * A Smash that bounces and leaves the Cage (by three) stops the show: the ball tears a ring of
 * light in the air where it clears the rail, embers fall back inside, and the stands answer with
 * a storm of camera flashes. The flashes alone also greet a Game or a Set.
 */
import * as THREE from "three";
import { COURT } from "@padel/shared";
import { PALETTE } from "./palette.js";
import { PREMULTIPLIED, type Burst, type Particles } from "./particles.js";
import { ROW, STRETCHES, planPoint, rowY, stretchLength } from "./bowl.js";

const FLASHES = { count: 90, seconds: 2.6, sizeM: 0.85 } as const;
const RING = { durS: 0.75, radiusM: 2.6 } as const;

const EMBERS: Burst = {
  count: 70,
  vel: [0, 2.2, 0],
  spread: [3.2, 2.6, 3.2],
  radius: 0.15,
  life: [0.6, 1.5],
  size: [0.025, 0.06],
  grow: 0.3,
  gravity: 5,
  drag: 1.6,
  opacity: 1,
  glow: 1,
};

const FLASH_VERTEX = /* glsl */ `
attribute vec2 aWhen; // two moments (s) at which this camera fires
uniform float uAge;
uniform float uHeight;
uniform float uStrength;
varying float vA;
float pop(float at) { float t = uAge - at; return t < 0.0 ? 0.0 : exp(-t * 26.0); }
void main() {
  vec4 view = viewMatrix * vec4(position, 1.0);
  vA = max(pop(aWhen.x), pop(aWhen.y)) * uStrength;
  gl_Position = vA < 0.01 ? vec4(0.0, 0.0, 2.0, 1.0) : projectionMatrix * view;
  gl_PointSize = ${FLASHES.sizeM.toFixed(2)} * projectionMatrix[1][1] * 0.5 * uHeight / max(1.0, -view.z);
}`;
const FLASH_FRAGMENT = /* glsl */ `
varying float vA;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = length(d);
  if (r > 1.0) discard;
  // A hot core, a soft halo and the thin cross a lens draws on it.
  float star = exp(-abs(d.x) * 26.0) * exp(-abs(d.y) * 3.5) + exp(-abs(d.y) * 26.0) * exp(-abs(d.x) * 3.5);
  float a = (exp(-r * r * 60.0) * 2.4 + exp(-r * 5.0) * 0.35 + star * 0.8) * (1.0 - r) * vA;
  gl_FragColor = vec4(vec3(0.86, 0.93, 1.0) * a * 1.6, 0.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const RING_VERTEX = /* glsl */ `
varying vec2 vP;
void main() {
  vP = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const RING_FRAGMENT = /* glsl */ `
uniform float uT;
uniform vec3 uColor;
varying vec2 vP;
void main() {
  float r = length(vP);
  float front = 1.0 - pow(1.0 - uT, 3.0);
  float d = r - front * 0.92;
  // Sharp outside, a wake inside.
  float a = (exp(-max(d, 0.0) * 160.0) * exp(min(d, 0.0) * 55.0) + 0.12 * step(d, 0.0) * exp(d * 7.0)) * (1.0 - uT) * (1.0 - uT) * smoothstep(1.0, 0.94, r);
  a += exp(-r * r * 90.0) * exp(-uT * 14.0) * 1.5;
  gl_FragColor = vec4(mix(uColor, vec3(1.0), a * 0.6) * a * 1.5, 0.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Spectacle {
  private readonly flashes: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly ring: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private flashAge = Infinity;
  private ringAge = Infinity;
  private reduced = false;
  private readonly size = new THREE.Vector2();
  private readonly ember = new THREE.Color(PALETTE.ball).lerp(new THREE.Color(PALETTE.timingEarly), 0.45).multiplyScalar(1.6);

  constructor(
    scene: THREE.Scene,
    private readonly particles: Particles,
  ) {
    const g = new THREE.BufferGeometry();
    const at = new Float32Array(FLASHES.count * 3);
    const when = new Float32Array(FLASHES.count * 2);
    for (let i = 0; i < FLASHES.count; i++) {
      const s = STRETCHES[i % STRETCHES.length]!;
      const row = Math.floor(Math.random() * s.rows);
      const d = row * ROW.depth + 0.35;
      const p = planPoint(s, Math.random() * stretchLength(s, d), d);
      at.set([p.x, rowY(row) + 1.25, p.z], i * 3);
      // Thickest just after the moment, thinning out.
      const first = Math.random() ** 1.8 * (FLASHES.seconds - 0.4);
      when.set([first, first + 0.5 + Math.random()], i * 2);
    }
    g.setAttribute("position", new THREE.BufferAttribute(at, 3));
    g.setAttribute("aWhen", new THREE.BufferAttribute(when, 2));
    const material = new THREE.ShaderMaterial({
      vertexShader: FLASH_VERTEX,
      fragmentShader: FLASH_FRAGMENT,
      uniforms: { uAge: { value: 0 }, uHeight: { value: 900 }, uStrength: { value: 1 } },
      ...PREMULTIPLIED,
    });
    this.flashes = new THREE.Points(g, material);
    this.flashes.name = "camera-flashes";
    this.flashes.frustumCulled = false;
    this.flashes.visible = false;
    this.flashes.onBeforeRender = (renderer) => {
      const target = renderer.getRenderTarget();
      material.uniforms.uHeight!.value = target ? target.height : renderer.getDrawingBufferSize(this.size).y;
    };

    this.ring = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: RING_VERTEX,
        fragmentShader: RING_FRAGMENT,
        uniforms: { uT: { value: 0 }, uColor: { value: new THREE.Color(PALETTE.ball) } },
        side: THREE.DoubleSide,
        ...PREMULTIPLIED,
      }),
    );
    this.ring.scale.setScalar(RING.radiusM);
    this.ring.name = "by-three-ring";
    this.ring.visible = false;
    this.ring.renderOrder = 5;
    scene.add(this.flashes, this.ring);
  }

  /** Reduced motion: no flashing lights. */
  setReducedMotion(on: boolean): void {
    this.reduced = on;
  }

  /** The ball clears the Cage at (x, y, z). */
  byThree(x: number, y: number, z: number): void {
    // On the plane of the wall it crossed.
    const back = Math.abs(z) - COURT.length / 2 > Math.abs(x) - COURT.width / 2;
    this.ring.position.set(x, y, z);
    this.ring.rotation.y = back ? 0 : Math.PI / 2;
    this.ring.visible = true;
    this.ringAge = 0;
    this.particles.burst(EMBERS, x, y, z, this.ember);
    this.photographers(1);
  }

  /** Cameras go off all round the stands; `strength` 0…1. */
  photographers(strength: number): void {
    if (this.reduced) return;
    this.flashAge = 0;
    this.flashes.visible = true;
    this.flashes.material.uniforms.uStrength!.value = strength;
  }

  reset(): void {
    this.ring.visible = false;
  }

  update(dt: number): void {
    if (this.flashes.visible) {
      this.flashAge += dt;
      this.flashes.material.uniforms.uAge!.value = this.flashAge;
      if (this.flashAge > FLASHES.seconds + 1.5) this.flashes.visible = false;
    }
    if (this.ring.visible) {
      this.ringAge += dt;
      const t = this.ringAge / RING.durS;
      this.ring.visible = t < 1;
      this.ring.material.uniforms.uT!.value = Math.min(1, t);
          }
  }
}
