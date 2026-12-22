/** The crowd's extras: camera flashes when something happens, and flags in the fans' pockets. */
import * as THREE from "three";
import { LIGHT_GLSL, type ArenaUniforms } from "./arenalight.js";
import { layoutBowl, mulberry32 } from "./bowl.js";

const FLASHES = 260;

/** Phones and cameras going off: points that spark for a frame or two, more of them the louder it is. */
export class Flashes {
  readonly points: THREE.Points;

  constructor(scene: THREE.Scene, uniforms: ArenaUniforms) {
    const rand = mulberry32(0xf1a5);
    const { seats } = layoutBowl();
    const pos: number[] = [];
    const seed: number[] = [];
    for (let i = 0; i < FLASHES; i++) {
      const s = seats[Math.floor(rand() * seats.length)]!;
      pos.push(s.x - s.nx * 0.5, s.y + 1.3 + rand() * 0.55, s.z - s.nz * 0.5);
      seed.push(rand());
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("seed", new THREE.Float32BufferAttribute(seed, 1));
    this.points = new THREE.Points(
      g,
      new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
attribute float seed;
uniform float uTime;
uniform float uCheer;
varying float vK;
float hash(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  // Each camera gets a new chance about five times a second, on its own beat.
  float beat = uTime * (4.0 + 2.5 * seed) + seed * 31.0;
  float tick = floor(beat);
  float chance = 0.0015 + 0.16 * uCheer * uCheer;
  float lit = step(1.0 - chance, hash(tick * 12.9898 + seed * 78.233));
  vK = lit * pow(1.0 - fract(beat), 5.0);
  vec4 mv = viewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = vK > 0.01 ? projectionMatrix[1][1] * 640.0 / -mv.z * (0.5 + 0.5 * vK) : 0.0;
  if (vK <= 0.01) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`,
        fragmentShader: /* glsl */ `
varying float vK;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  float star = exp(-r2 * 38.0) * 2.2 + exp(-r2 * 6.0) * 0.16 + 0.3 * exp(-abs(q.y) * 34.0) * exp(-q.x * q.x * 7.0);
  gl_FragColor = vec4(vec3(0.86, 0.93, 1.0) * star * vK * (1.0 - smoothstep(0.7, 1.0, r2)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    this.points.frustumCulled = false;
    scene.add(this.points);
  }
}

/** Where the flags are held: [x, z, Team], in the fans' pockets (see `fanTeam` in crowd.ts). */
const FLAGS: readonly [number, number, 1 | -1][] = [
  [-11.2, 5.4, 1], [-9.7, 6.8, 1], [11.6, -5.2, 1], [10.0, -7.4, 1], [7.6, 14.4, 1], [-7.6, -14.4, 1],
  [11.3, 5.5, -1], [9.8, 7.0, -1], [-11.6, -5.1, -1], [-10.0, -7.3, -1],
];

/** Flags on short poles: resting low during play, up and streaming when their Team wins one. */
export class FanFlags {
  readonly mesh: THREE.InstancedMesh;

  constructor(scene: THREE.Scene, uniforms: ArenaUniforms) {
    const { seats } = layoutBowl();
    const cloth = new THREE.PlaneGeometry(1.15, 0.74, 9, 4).translate(0.575, 0.95, 0);
    const hold: number[] = [];
    const m = new THREE.Matrix4();
    this.mesh = new THREE.InstancedMesh(
      cloth,
      new THREE.ShaderMaterial({
        uniforms,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
${LIGHT_GLSL}
attribute vec3 hold; // Team, phase, half of the bowl
uniform float uCheer;
uniform float uCheerTeam;
varying vec2 vUv;
varying vec3 vLight;
varying float vTeam;
varying float vDist;
void main() {
  float won = smoothstep(0.1, 0.5, uCheer) * step(0.0, hold.x * uCheerTeam + 0.5);
  float t = uTime * (1.6 + 4.2 * won) + hold.y;
  vec3 p = position;
  float a = p.x;
  float wave = sin(a * 5.5 - t * 2.2 + p.y * 1.4);
  p.z += wave * 0.11 * a * (0.8 + 0.5 * won);
  p.y -= (0.22 - 0.14 * won) * a * a;
  // The pole swings from the holder's hands.
  float swing = (0.10 + 0.42 * won) * sin(t * 0.62) - 0.18 * (1.0 - won);
  p.xy = mat2(cos(swing), sin(swing), -sin(swing), cos(swing)) * p.xy;
  p.y += 0.12 + 0.42 * won;
  vec4 world = instanceMatrix * vec4(p, 1.0);
  vec3 n = normalize(mat3(instanceMatrix) * vec3(-wave * 0.35, 0.25, 1.0));
  vec3 lit = arenaLight(world.xyz, n, 1.0);
  vLight = max(lit, arenaLight(world.xyz, -n, 1.0) * 0.8) * (0.82 + 0.18 * wave) * 1.15;
  vUv = uv;
  vTeam = hold.x;
  vec4 mv = viewMatrix * world;
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`,
        fragmentShader: /* glsl */ `
${LIGHT_GLSL}
varying vec2 vUv;
varying vec3 vLight;
varying float vTeam;
varying float vDist;
void main() {
  // A white ball on the Team's colour, under a pale stripe.
  vec3 team = vTeam > 0.0 ? vec3(0.05, 0.22, 0.62) : vec3(0.60, 0.035, 0.045);
  vec2 q = (vUv - vec2(0.5)) * vec2(1.55, 1.0);
  float disc = 1.0 - smoothstep(0.22, 0.235, length(q));
  float seam = 1.0 - smoothstep(0.018, 0.03, abs(length(q - vec2(0.33 * sign(q.x), 0.0)) - 0.24));
  vec3 c = mix(team, vec3(0.8), disc * (1.0 - seam * 0.85));
  c = mix(c, vec3(0.75), step(vUv.y, 0.1) + step(0.9, vUv.y));
  gl_FragColor = vec4(arenaHaze(c * vLight, vDist), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
      FLAGS.length,
    );
    FLAGS.forEach(([x, z, team], i) => {
      // Held by whoever sits closest.
      const s = seats.reduce((a, b) => (Math.hypot(a.x - x, a.z - z) <= Math.hypot(b.x - x, b.z - z) ? a : b));
      m.makeRotationY(Math.atan2(-s.nx, -s.nz) + (i % 3) * 0.5 - 0.5).setPosition(s.x - s.nx * 0.1, s.y + 0.55, s.z - s.nz * 0.1);
      this.mesh.setMatrixAt(i, m);
      hold.push(team, i * 2.1, 0);
    });
    cloth.setAttribute("hold", new THREE.InstancedBufferAttribute(new Float32Array(hold), 3));
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }
}
