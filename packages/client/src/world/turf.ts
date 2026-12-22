/**
 * The playing surface: blue artificial turf filled with silica sand. One plane and one material;
 * everything on it is computed in the shader from the world position, so it stays sharp and free of
 * moiré at any angle:
 *
 *   pile    a tiling normal/height map of leaning fibres, plus large-scale noise that hides the tiling
 *   sheen   the fibres lean one way per roll, so rolls catch the light slightly differently
 *   lines   inlaid white fibre (the same pile), filtered analytically to a pixel's footprint
 *   club    the wordmark painted behind each service line, always turned to face the camera
 *   sand    drifts swept toward the walls and corners, thin in the busy middle of each half
 *   contact soft occlusion along the walls, under the net, and under each player's feet
 */
import * as THREE from "three";
import { SERVICE_LINE_DIST, type CourtConfig } from "@padel/shared";
import { CLUB_NAME } from "./boards.js";
import { PALETTE } from "./palette.js";
import type { Quality } from "./quality.js";

/** World size (m) of one tile of the pile map, and its resolution. */
const PILE_M = 0.9;
const PILE_PX = 512;
const NOISE_PX = 256;
/** The painted wordmark: its size on the turf (m) and the distance of its centre from the net. */
const MARK_W = 5.6;
const MARK_H = 0.82;
const MARK_Z = 8.35;
/** Contact shadows the shader can hold: a body and two feet for each player. */
export const MAX_CONTACTS = 12;

export const LINE_WIDTH = 0.05;
/** The centre line runs this far past the service line (the regulation 20 cm). */
const CENTRE_OVERRUN = 0.2;

/** Deterministic random numbers in [0, 1): the turf is identical on every load. */
function randoms(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tiling value noise in [0, 1], `cells` lattice cells across `size` pixels, added into `out`. */
function addNoise(out: Float32Array, size: number, cells: number, gain: number, rand: () => number): void {
  const lattice = Float32Array.from({ length: cells * cells }, rand);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells;
    const y0 = Math.floor(fy);
    const ty = smooth(fy - y0);
    const r0 = (y0 % cells) * cells;
    const r1 = ((y0 + 1) % cells) * cells;
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const x0 = Math.floor(fx);
      const tx = smooth(fx - x0);
      const c0 = x0 % cells;
      const c1 = (x0 + 1) % cells;
      const a = lattice[r0 + c0]! * (1 - tx) + lattice[r0 + c1]! * tx;
      const b = lattice[r1 + c0]! * (1 - tx) + lattice[r1 + c1]! * tx;
      out[y * size + x]! += (a * (1 - ty) + b * ty) * gain;
    }
  }
}

/** Stretch `v` in place to span 0..1. */
function normalise(v: Float32Array): void {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of v) {
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  for (let i = 0; i < v.length; i++) v[i] = (v[i]! - lo) / (hi - lo || 1);
}

function dataTexture(data: Uint8Array, size: number, anisotropy: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * The pile: fibres drawn as short leaning strokes into a height field. RG = surface normal (x, z),
 * B = height (dark between the fibres), A = each fibre's own tone.
 */
function pileTexture(anisotropy: number): THREE.DataTexture {
  const s = PILE_PX;
  const rand = randoms(0x7a5f1);
  const height = new Float32Array(s * s);
  const tone = new Float32Array(s * s).fill(0.5);
  // Tufts: the 2–6 cm clumping that is what a camera across the court actually resolves.
  const clump = new Float32Array(s * s);
  addNoise(clump, s, 16, 0.5, rand);
  addNoise(clump, s, 37, 0.8, rand);
  addNoise(clump, s, 74, 0.6, rand);
  normalise(clump);
  for (let n = 0; n < 15000; n++) {
    const len = 5 + rand() * 9;
    // Mostly combed along +z, with stragglers.
    const angle = Math.PI / 2 + (rand() + rand() + rand() - 1.5) * 1.5;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const x0 = rand() * s;
    const y0 = rand() * s;
    const own = rand();
    for (let i = 0; i < len; i++) {
      const px = Math.floor(x0 + dx * i) & (s - 1);
      const py = Math.floor(y0 + dy * i) & (s - 1);
      const k = py * s + px;
      const h = 0.35 + 0.65 * (i / len) + own * 0.2;
      if (h > height[k]!) {
        height[k] = h;
        tone[k] = own;
      }
    }
  }
  for (let i = 0; i < height.length; i++) height[i] = height[i]! * 0.55 + clump[i]! * 0.75;
  normalise(height);
  const data = new Uint8Array(s * s * 4);
  const at = (x: number, y: number) => height[(y & (s - 1)) * s + (x & (s - 1))]!;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const nx = (at(x - 1, y) - at(x + 1, y)) * 1.1;
      const nz = (at(x, y - 1) - at(x, y + 1)) * 1.1;
      const l = Math.hypot(nx, nz, 1);
      const i = (y * s + x) * 4;
      data[i] = 127.5 + (127.5 * nx) / l;
      data[i + 1] = 127.5 + (127.5 * nz) / l;
      data[i + 2] = 255 * at(x, y);
      data[i + 3] = 255 * tone[y * s + x]!;
    }
  }
  return dataTexture(data, s, anisotropy);
}

/** Four independent octave stacks of tiling noise, one per channel. */
function noiseTexture(anisotropy: number): THREE.DataTexture {
  const s = NOISE_PX;
  const rand = randoms(0x51ca);
  const data = new Uint8Array(s * s * 4);
  for (let c = 0; c < 4; c++) {
    const v = new Float32Array(s * s);
    for (const [cells, gain] of [[4, 1], [9, 0.6], [19, 0.36], [41, 0.24], [83, 0.16]] as const) {
      addNoise(v, s, cells, gain, rand);
    }
    normalise(v);
    for (let i = 0; i < v.length; i++) data[i * 4 + c] = 255 * v[i]!;
  }
  return dataTexture(data, s, anisotropy);
}

/** The club's name as white paint on black; drawn again once the broadcast face has loaded. */
function wordmarkTexture(anisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 128;
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = anisotropy;
  const font = "700 128px 'Barlow Condensed', 'Arial Narrow', sans-serif";
  const draw = () => {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = font;
    ctx.letterSpacing = "10px";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#fff";
    ctx.fillText(CLUB_NAME, canvas.width / 2 + 5, canvas.height / 2 + 8, canvas.width - 24);
    tex.needsUpdate = true;
  };
  draw();
  void document.fonts?.load(font).then(draw, () => {});
  return tex;
}

const PARS = /* glsl */ `
varying vec3 vTurfPos;
uniform sampler2D uPile;
uniform sampler2D uNoise;
uniform sampler2D uMark;
uniform vec3 uLine;
uniform vec3 uSand;
uniform vec2 uHalf;
uniform float uService;
uniform vec4 uContacts[MAX_CONTACTS];

/** Coverage of a band of half-width hw around d = 0, box-filtered over fw metres. */
float band(float d, float hw, float fw) {
  return clamp((hw + fw * 0.5 - abs(d)) / fw, 0.0, 1.0) * min(1.0, 2.0 * hw / fw);
}
`;

const COLOR = /* glsl */ `
vec2 tp = vTurfPos.xz;
vec2 tw = max(fwidth(tp), vec2(1e-4));
vec4 pile = texture2D(uPile, tp / PILE_M);
// A second, rotated and stretched read breaks up the tile's repeat.
vec4 pile2 = texture2D(uPile, mat2(0.829, 0.559, -0.559, 0.829) * tp / (PILE_M * 1.618));
// Large noise read off-axis, at scales that never line up with each other or with the court.
vec4 macro = texture2D(uNoise, mat2(0.866, 0.5, -0.5, 0.866) * tp / 11.7);
vec4 meso = texture2D(uNoise, mat2(0.454, 0.891, -0.891, 0.454) * tp / 3.1 + 0.37);
meso = mix(meso, texture2D(uNoise, mat2(0.945, -0.326, 0.326, 0.945) * tp / 4.7 + 0.11), 0.5);
float pileH = mix(pile.b, pile2.b, 0.45);

// The rolls run the length of the court, 2 m wide, laid alternately: their nap leans opposite ways.
float roll = tp.x * 0.5 + 0.5;
float nap = (mod(floor(roll), 2.0) < 0.5 ? 1.0 : -1.0);
float seamD = (abs(fract(roll) - 0.5) - 0.5) * 2.0;
float seam = band(seamD, 0.004, tw.x) * (0.65 + 0.35 * meso.r);

vec3 viewDirW = normalize(cameraPosition - vTurfPos);
float graze = 1.0 - clamp(viewDirW.y, 0.0, 1.0);

// ── Fibre ──
vec3 turfCol = diffuseColor.rgb;
turfCol *= 0.5 + 0.94 * pileH;
turfCol *= 0.94 + 0.12 * mix(pile.a, pile2.a, 0.5);
turfCol *= 0.9 + 0.2 * macro.r;
turfCol *= 0.95 + 0.1 * meso.g;
// Looking along the nap shows the fibres' lit sides; against it, the gaps.
turfCol *= 1.0 + nap * viewDirW.z * 0.045;
// Play polishes and lightens the ground where the pairs stand: at the net and behind the service line.
float busy = exp(-pow((abs(tp.y) - 7.6) / 1.5, 2.0)) + 0.7 * exp(-pow((abs(tp.y) - 2.6) / 1.1, 2.0));
busy *= exp(-pow((abs(tp.x) - 2.4) / 1.5, 2.0)) * smoothstep(0.25, 0.8, macro.g);
turfCol = mix(turfCol, turfCol * 1.1 + vec3(0.012, 0.014, 0.012), busy * 0.6);

// ── The club's name, painted thin enough that the pile and the play stay on top of it ──
float facing = cameraPosition.z < 0.0 ? -1.0 : 1.0;
float away = -facing * tp.y;
vec2 markUv = vec2(facing * tp.x / MARK_W, (away - sign(away) * MARK_Z) / MARK_H) + 0.5;
vec2 markIn = step(abs(markUv - 0.5), vec2(0.5));
float mark = texture2D(uMark, markUv).r * markIn.x * markIn.y;
turfCol = mix(turfCol, uLine * (0.6 + 0.4 * pileH), mark * (0.11 + 0.08 * meso.b));

// ── Lines: the same pile in white, its edge following the fibres up close ──
vec2 lp = tp + (pile.rg - 0.5) * 0.012;
float line = band(abs(lp.y) - uService, LINE_HW, tw.y);
line = max(line, band(lp.x, LINE_HW, tw.x) * clamp((uService + CENTRE_OVERRUN - abs(lp.y)) / tw.y + 0.5, 0.0, 1.0));
vec3 lineCol = uLine * (0.74 + 0.36 * pileH) * (0.92 + 0.12 * meso.b);
lineCol = mix(lineCol, turfCol, 0.12 * smoothstep(0.55, 0.9, meso.a));
turfCol = mix(turfCol, lineCol, line);
turfCol *= 1.0 - 0.28 * seam * (1.0 - 0.5 * line);

// ── Sand: swept into the corners and along the walls, sparse in the middle ──
vec2 toWall = uHalf - abs(tp);
float wallD = max(0.0, min(toWall.x, toWall.y));
float swept = exp(-wallD / 0.38) * 0.62 + 0.5 * exp(-length(max(toWall, 0.0)) / 1.1) + 0.06;
vec4 micro = texture2D(uNoise, tp / 0.83 + 0.21);
float drift = smoothstep(0.98 - swept * 0.75, 1.3 - swept * 0.55, macro.b * 0.45 + meso.r * 0.35 + micro.g * 0.32);
drift *= 0.55 + 0.9 * micro.a;
// Grains settle between the fibres, so the tips stay blue.
float sand = clamp(drift * (1.5 - pileH * 1.6), 0.0, 1.0) * 0.5;
// Everywhere else, single pale grains between the blades: detail up close, nothing from afar.
sand += 0.28 * smoothstep(0.88, 0.97, pile2.a) * (1.0 - smoothstep(0.35, 0.6, pileH)) * smoothstep(0.02, 0.004, tw.y);
turfCol = mix(turfCol, uSand * (0.8 + 0.35 * pile.a), sand);

// ── Occlusion ──
float occ = 1.0 - 0.42 * exp(-wallD / 0.28) - 0.12 * exp(-wallD / 1.1);
occ *= 1.0 - 0.3 * exp(-abs(tp.y) / 0.16) * step(abs(tp.x), uHalf.x);
for (int i = 0; i < MAX_CONTACTS; i++) {
  vec4 c = uContacts[i];
  if (c.w > 0.0) {
    vec2 d = tp - c.xy;
    occ *= 1.0 - c.w * exp(-dot(d, d) / (c.z * c.z));
  }
}
diffuseColor.rgb = turfCol * occ;
`;

const NORMAL = /* glsl */ `
{
  vec2 n1 = pile.rg * 2.0 - 1.0;
  vec2 n2 = pile2.rg * 2.0 - 1.0;
  vec2 nxz = (n1 + n2 * 0.6) * 0.75;
  normal = normalize((viewMatrix * vec4(nxz.x, 1.0, nxz.y, 0.0)).xyz);
}
`;

/** Fibre sheen: thin plastic blades scatter light forward, a pale rim at low angles. */
const SHEEN = /* glsl */ `
{
  float rim = pow(graze, 4.0);
  float combed = 0.75 + 0.25 * nap * viewDirW.z;
  outgoingLight += (reflectedLight.directDiffuse * 0.28 + vec3(0.02, 0.026, 0.034)) * rim * combed * (0.7 + 0.6 * pileH);
}
`;

export interface Turf {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  /** Contact shadows as (x, z, radius, strength); strength 0 is unused. */
  contacts: THREE.Vector4[];
}

export function buildTurf(court: CourtConfig, quality: Quality): Turf {
  const anisotropy = quality === "high" ? 16 : 4;
  const contacts = Array.from({ length: MAX_CONTACTS }, () => new THREE.Vector4());
  const material = new THREE.MeshStandardMaterial({ color: PALETTE.turf, roughness: 0.88, metalness: 0 });
  // Sand and plastic: no mirror-like share of the arena.
  material.envMapIntensity = 0.6;
  material.defines = {
    ...material.defines,
    MAX_CONTACTS,
    PILE_M: PILE_M.toFixed(3),
    LINE_HW: (LINE_WIDTH / 2).toFixed(4),
    CENTRE_OVERRUN: CENTRE_OVERRUN.toFixed(3),
    MARK_W: MARK_W.toFixed(3),
    MARK_H: MARK_H.toFixed(3),
    MARK_Z: MARK_Z.toFixed(3),
  };
  const uniforms = {
    uPile: { value: pileTexture(anisotropy) },
    uMark: { value: wordmarkTexture(anisotropy) },
    uNoise: { value: noiseTexture(anisotropy) },
    uLine: { value: new THREE.Color(PALETTE.lines) },
    uSand: { value: new THREE.Color(PALETTE.sand) },
    uHalf: { value: new THREE.Vector2(court.width / 2, court.length / 2) },
    uService: { value: Math.min(court.length / 2 - 0.2, SERVICE_LINE_DIST) },
    uContacts: { value: contacts },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vTurfPos;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTurfPos = (modelMatrix * vec4(position, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${PARS}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\n${COLOR}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${NORMAL}`)
      .replace("#include <opaque_fragment>", `${SHEEN}\n#include <opaque_fragment>`);
  };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(court.width, court.length).rotateX(-Math.PI / 2), material);
  mesh.name = "turf";
  mesh.receiveShadow = true;
  return { mesh, contacts };
}
