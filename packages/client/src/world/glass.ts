/**
 * The cage's tempered glass. Real glass is almost invisible: what you see is what it reflects, the
 * faint green of its polished edges, and the smudges of a few hundred balls. So a pane here adds
 * reflections (the captured arena, corrected for where the pane stands, plus the players mirrored in
 * the far back wall) and takes away almost nothing, and `hit` makes those reflections shudder.
 */
import * as THREE from "three";
import { COURT } from "@padel/shared";
import { PALETTE } from "./palette.js";

const HITS = 3;
const SHUDDER_S = 0.9;

const VERTEX = /* glsl */ `
attribute vec4 aPane; // metres along and up the pane, and its size
varying vec4 vPane;
varying vec3 vWorld;
varying vec3 vN;
varying vec4 vMirror;
uniform mat4 uMirrorMatrix;
void main() {
  vPane = aPane;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  vN = normal;
  vMirror = uMirrorMatrix * w;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FRAGMENT = /* glsl */ `
varying vec4 vPane;
varying vec3 vWorld;
varying vec3 vN;
varying vec4 vMirror;
uniform samplerCube uEnv;
uniform float uHasEnv;
uniform vec3 uEnvPos;
uniform vec3 uBoxMin;
uniform vec3 uBoxMax;
uniform sampler2D uMirror;
uniform float uMirrorZ; // the back wall the mirror image belongs to; 0 = none
uniform vec4 uHits[${HITS}]; // position, age (s)
uniform float uHitStrength[${HITS}];
uniform float uPresence;
uniform float uReflect;
uniform vec3 uTint;
uniform vec3 uEdge;

float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

/** The arena seen from this point of the pane along r, not from the middle of the court. */
vec3 arena(vec3 r) {
  vec3 a = (uBoxMax - vWorld) / r;
  vec3 b = (uBoxMin - vWorld) / r;
  vec3 m = max(a, b);
  float t = min(min(m.x, m.y), m.z);
  return textureCube(uEnv, vWorld + r * max(t, 0.0) - uEnvPos).rgb;
}

void main() {
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 N = normalize(vN);
  if (dot(N, V) < 0.0) N = -N;
  float cosV = clamp(dot(N, V), 0.0, 1.0);

  // The shudder: rings of slope running out from each impact.
  vec3 slope = vec3(0.0);
  float ring = 0.0;
  for (int i = 0; i < ${HITS}; i++) {
    float age = uHits[i].w;
    vec3 d = vWorld - uHits[i].xyz;
    float r = length(d) + 1e-3;
    float a = uHitStrength[i] * exp(-age * 5.5 - r * 0.7) * step(r, age * 26.0 + 0.1);
    slope += (d / r) * a * sin(r * 17.0 - age * 70.0);
    ring += a;
  }
  // Tempered glass is never quite flat: a slow ripple bends what it reflects.
  vec2 wob = vec2(noise(vPane.xy * 1.3 + vWorld.zx) - 0.5, noise(vPane.yx * 1.1 + 7.0) - 0.5) * 0.012;
  vec3 T = normalize(vec3(-N.z, 0.0, N.x));
  vec3 Nr = normalize(N + slope * 0.09 + T * wob.x + vec3(0.0, wob.y, 0.0));

  // Two faces, so twice the reflectance of one.
  float F = 0.075 + 0.925 * pow(1.0 - cosV, 5.0);
  vec3 refl = uHasEnv > 0.5 ? arena(reflect(-V, Nr)) : vec3(0.02, 0.03, 0.05);
  if (abs(vWorld.z - uMirrorZ) < 0.2 && uMirrorZ != 0.0) {
    vec2 uv = vMirror.xy / vMirror.w + slope.xy * 0.02 + wob;
    vec4 m = texture2D(uMirror, uv);
    refl = mix(refl, m.rgb / max(m.a, 1e-3), m.a);
  }
  // Keep a lamp's reflection a glint, never a white-out.
  refl = refl / (1.0 + max(max(refl.r, refl.g), refl.b) * 0.12);
  vec3 col = refl * min(F, 0.55) * uReflect;

  // Smudges and dust, thicker low down where balls hit, catching the floodlights.
  float smear = noise(vPane.xy * vec2(2.2, 1.4) + vWorld.zx * 0.7) * noise(vPane.xy * vec2(9.0, 4.0) + 3.0);
  float dust = smoothstep(0.22, 0.75, smear) * (0.35 + 0.65 * exp(-vPane.y * 0.7));
  float haze = 0.008 + 0.034 * dust;
  col += vec3(0.80, 0.88, 0.95) * haze * 0.55;
  col += vec3(0.8, 0.9, 1.0) * ring * 0.05;

  // Polished edges: a bright green-white line all round the pane.
  vec2 e = min(vPane.xy, vPane.zw - vPane.xy);
  vec2 fw = max(fwidth(vPane.xy), vec2(1e-4));
  vec2 ec = clamp((0.012 + fw * 0.5 - e) / fw, 0.0, 1.0) * min(vec2(1.0), 0.012 / fw);
  // On a cut-away wall they would read as extra lines on the court.
  float edge = max(ec.x, ec.y) * uPresence * uPresence;
  col = mix(col, uEdge, edge * 0.55);

  float alpha = clamp(0.06 + haze * 0.7 + F * 0.35 + edge * 0.5, 0.0, 1.0);
  // Premultiplied: the tint darkens what is behind, the reflections add on top.
  // Drawn straight to the screen ("low"), it must be encoded before it is multiplied.
  gl_FragColor = vec4((col + uTint * 0.05) / alpha, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor *= alpha * uPresence;
}`;

/** Uniforms every pane shares: the arena, the mirror image and the impacts. */
interface SharedUniforms {
  [name: string]: THREE.IUniform;
}

/** A pane of glass as a quad with its own metric coordinates, for `Glass.material`. */
export function paneGeometry(w: number, h: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.getAttribute("uv") as THREE.BufferAttribute;
  const pane = new Float32Array(uv.count * 4);
  for (let i = 0; i < uv.count; i++) pane.set([uv.getX(i) * w, uv.getY(i) * h, w, h], i * 4);
  g.setAttribute("aPane", new THREE.BufferAttribute(pane, 4));
  return g;
}

export class Glass {
  private readonly shared: SharedUniforms;
  private readonly hits = Array.from({ length: HITS }, () => new THREE.Vector4(0, -99, 0, 99));
  private readonly strengths = new Array<number>(HITS).fill(0);
  private next = 0;

  constructor() {
    this.shared = {
      uEnv: { value: null },
      uHasEnv: { value: 0 },
      uEnvPos: { value: new THREE.Vector3() },
      // The room the reflections happen in: the turf, the stands around it and the roof.
      uBoxMin: { value: new THREE.Vector3(-COURT.width / 2 - 5, 0, -COURT.length / 2 - 6) },
      uBoxMax: { value: new THREE.Vector3(COURT.width / 2 + 5, 11, COURT.length / 2 + 6) },
      uMirror: { value: null },
      uMirrorZ: { value: 0 },
      uMirrorMatrix: { value: new THREE.Matrix4() },
      uHits: { value: this.hits },
      uHitStrength: { value: this.strengths },
      uTint: { value: new THREE.Color(PALETTE.glassTint) },
      uEdge: { value: new THREE.Color(PALETTE.glassEdge) },
    };
  }

  /** A glass material; `uPresence` (1 solid, 0 gone) is its own, everything else is shared. */
  material(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...this.shared, uPresence: { value: 1 }, uReflect: { value: 1.25 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
  }

  /** Reflect `env`, a cube map of the arena captured at `from`. */
  setEnvironment(env: THREE.CubeTexture, from: THREE.Vector3): void {
    this.shared.uEnv!.value = env;
    (this.shared.uEnvPos!.value as THREE.Vector3).copy(from);
    this.shared.uHasEnv!.value = 1;
  }

  /** Show the players mirrored in the back wall at `z` (null: no mirror image). */
  setMirror(texture: THREE.Texture | null, matrix: THREE.Matrix4 | null, z: number): void {
    this.shared.uMirror!.value = texture;
    this.shared.uMirrorZ!.value = texture ? z : 0;
    if (matrix) (this.shared.uMirrorMatrix!.value as THREE.Matrix4).copy(matrix);
  }

  /** The ball struck the glass at `pos`; `strength` is 0..1. */
  hit(pos: { x: number; y: number; z: number }, strength: number): void {
    this.hits[this.next]!.set(pos.x, pos.y, pos.z, 0);
    this.strengths[this.next] = Math.min(1, Math.max(0, strength));
    this.next = (this.next + 1) % HITS;
  }

  update(dtSec: number): void {
    this.hits.forEach((h, i) => {
      h.w = Math.min(99, h.w + dtSec);
      if (h.w > SHUDDER_S) this.strengths[i] = 0;
    });
  }
}
