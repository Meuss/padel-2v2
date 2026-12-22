/**
 * Graphics that lie on the turf, drawn the way a broadcaster keys them in: each is one flat quad
 * whose fragment shader draws hairlines from distances in metres, antialiased at any angle.
 */
import * as THREE from "three";
import { PREMULTIPLIED } from "./particles.js";

/** Heights (m) above the turf, bottom to top, so overlapping marks never fight. */
export const MARK_Y = { scuff: 0.012, ball: 0.015, landing: 0.018, self: 0.02, reticle: 0.022, arc: 0.024 } as const;

const VERTEX = /* glsl */ `
varying vec2 vM;
void main() {
  vM = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/** Shader helpers: `line` a stroke `w` wide around distance 0, `fill` the inside of a distance. */
const HELPERS = /* glsl */ `
varying vec2 vM; // metres from the mark's centre; +y is its forward
uniform float uOpacity;
float px;
float line(float d, float w) {
  // Far away a stroke keeps a pixel's width and gives up brightness instead.
  float half_ = max(w * 0.5, px * 0.6);
  return clamp((half_ - abs(d)) / px + 0.5, 0.0, 1.0) * min(1.0, w * 0.5 / half_ + 0.25);
}
float fill(float d) { return clamp(0.5 - d / px, 0.0, 1.0); }
float segment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}
`;

export type MarkUniforms = Record<string, THREE.IUniform>;
export type TurfMark = THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

/**
 * A square mark `size` metres wide. `body` is GLSL that sets `vec3 col` and `float a` from `vM`
 * and the declared `uniforms`; `glow` 0…1 is how much it adds light rather than covers.
 */
export function turfMark(name: string, size: number, y: number, uniforms: MarkUniforms, declarations: string, body: string, glow = 0.25): TurfMark {
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: `${HELPERS}
${declarations}
void main() {
  px = max(length(vec2(dFdx(vM.x), dFdy(vM.x))), length(vec2(dFdx(vM.y), dFdy(vM.y))));
  vec3 col = vec3(1.0);
  float a = 0.0;
  ${body}
  a = clamp(a, 0.0, 1.0) * uOpacity;
  if (a < 0.002) discard;
  gl_FragColor = vec4(col * a, a * ${(1 - glow).toFixed(2)});
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    uniforms: { uOpacity: { value: 0 }, ...uniforms },
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    ...PREMULTIPLIED,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), material);
  mesh.name = name;
  mesh.position.y = y;
  mesh.visible = false;
  mesh.renderOrder = 2;
  return mesh;
}

/** Exponential ease of `v` toward `to` with time constant `tau` (s). Pure. */
export const ease = (v: number, to: number, dt: number, tau: number): number => to + (v - to) * Math.exp(-dt / tau);

export const smooth = (x: number, a: number, b: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
