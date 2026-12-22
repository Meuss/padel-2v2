/**
 * The people: seated spectators, standing ones on the concourse, the umpire, coaches, ball kids
 * and photographers. All of them are instances of one body (`person.ts`); only the blocks in the
 * picture are sent to the GPU, near blocks in full detail and far ones in a lighter body.
 */
import * as THREE from "three";
import { LIGHT_GLSL, type ArenaUniforms } from "./arenalight.js";
import { layoutBowl, mulberry32, planPoint, ROW, rowY, seatSpans, stretchLength, STRETCHES, type Seat } from "./bowl.js";
import { HEADGEAR, ITEM, PERSON_ATTRIBUTES, PERSON_GLSL, PERSON_STRIDE, personGeometry } from "./person.js";
import type { Quality } from "./quality.js";

const EMPTY_SEATS = 0.07;
/** Share of the crowd kept at "low". */
const LOW_CROWD = 0.6;
/** Blocks nearer than this (m, to the block's edge) get the detailed body. */
const NEAR_M = { high: 12.5, low: 0 } as const;
const SEAT_H = 0.42;

const SKIN = ["#f0c8a8", "#e6b592", "#d9a07a", "#c98d66", "#a86f4a", "#7d4f33", "#5a3826", "#3f281c"];
const HAIR = ["#15110f", "#1d1512", "#2b1c14", "#3d281a", "#5a3b22", "#7a5630", "#a88452", "#6e6a68", "#b9b5b0", "#6b2f1a"];
// An evening out: mostly dark and neutral, with enough mid-tones and pale shirts to separate one
// person from the next. Nothing near the ball's optic yellow.
const SHIRTS = [
  "#1b2233", "#222a3d", "#14161b", "#2d3036", "#3e4450", "#5b616c", "#8d929b", "#c9ccd2", "#e6e7ea", "#dcd5c8",
  "#2f4a6e", "#4c6f9c", "#8fb0cf", "#17443f", "#2f5b52", "#5a2230", "#7d3340", "#8a5a3a", "#b08c66", "#5c4a78",
  "#c78f8a", "#e0b9a8", "#36503a", "#46382e",
];
const LEGS = ["#151a26", "#1e2637", "#26344f", "#0f1013", "#2b2b2e", "#4b4a48", "#7d7264", "#9b8f7c", "#33486b"];
const CAPS = ["#e8e9ec", "#1a2338", "#101114", "#5a2230", "#2f4a6e", "#8d929b"];
const FAN = { azul: ["#2c6fb8", "#4a90d0", "#234f8a"], rojo: ["#a83034", "#bc4a48", "#7c2228"] } as const;

/** Resting poses, as [raise, spread, elbow, inward turn] for the left and right arm. */
type Arm = readonly [number, number, number, number];
const REST: readonly { w: number; l: Arm; r: Arm; lean: number; look?: number }[] = [
  { w: 5, l: [0.45, 0.08, 0.95, 0.5], r: [0.45, 0.08, 0.95, 0.5], lean: 0.02 }, // hands in the lap
  { w: 4, l: [0.55, 0.12, 0.55, 0.15], r: [0.55, 0.12, 0.55, 0.15], lean: 0.12 }, // hands on the knees
  { w: 3, l: [0.62, 0.05, 1.5, 1.15], r: [0.52, 0.05, 1.45, 1.2], lean: -0.06 }, // arms crossed
  { w: 3, l: [0.95, 0.02, 0.9, 0.55], r: [0.95, 0.02, 0.9, 0.55], lean: 0.42 }, // elbows on the knees, hands joined
  { w: 2, l: [0.45, 0.08, 1.0, 0.6], r: [1.0, 0.1, 2.25, 0.45], lean: 0.16 }, // chin in hand
  { w: 2, l: [0.1, 0.35, 0.35, 0.1], r: [0.5, 0.1, 1.2, 0.5], lean: -0.12 }, // slouched, an arm on the backrest
  { w: 2, l: [0.4, 0.1, 0.9, 0.45], r: [0.7, 0.16, 1.6, 0.25], lean: 0.0 }, // holding a drink
];
const PHONE_UP: Arm = [1.25, 0.08, 0.75, 0.2];
const PHONE_DOWN: Arm = [0.65, 0.05, 1.2, 0.35];
const STANDING: readonly { l: Arm; r: Arm }[] = [
  { l: [0.05, 0.08, 0.15, 0.1], r: [0.05, 0.08, 0.15, 0.1] },
  { l: [0.6, 0.05, 1.5, 1.15], r: [0.5, 0.05, 1.45, 1.2] },
  { l: [0.75, 0.12, 0.6, 0.1], r: [0.75, 0.12, 0.6, 0.1] }, // on the rail
  { l: [0.05, 0.1, 0.2, 0.1], r: [0.6, 0.12, 1.7, 0.3] },
];

/** One block of people drawn or skipped together. */
interface Block {
  /** `PERSON_STRIDE` floats per person; the ones kept at "low" come first. */
  data: Float32Array;
  count: number;
  lowCount: number;
  bounds: THREE.Sphere;
}

interface Look {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

const linear = (() => {
  const cache = new Map<string, [number, number, number]>();
  const c = new THREE.Color();
  return (hex: string): [number, number, number] => {
    let v = cache.get(hex);
    if (!v) cache.set(hex, (v = c.set(hex).toArray() as [number, number, number]));
    return v;
  };
})();

const pick = <T>(rand: () => number, xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;

/** Which Team's fans fill this part of the bowl, if any: a pocket for each, across the court from the other. */
function fanTeam(rand: () => number, p: { x: number; z: number }): number {
  const pocket = (x: number, z: number) => Math.exp(-((p.x - x) ** 2 + (p.z - z) ** 2) / 11);
  const azul = 0.03 + 0.5 * (pocket(-11, 5) + pocket(11, -5) + pocket(4, 15.5) + pocket(-4, -15.5));
  const rojo = 0.03 + 0.5 * (pocket(11, 5) + pocket(-11, -5) + pocket(-4, 15.5) + pocket(4, -15.5));
  const r = rand();
  return r < azul ? 1 : r < azul + rojo ? -1 : 0;
}

/** Writes one spectator. `standing` people stay on their feet. */
function spectator(rand: () => number, at: Look, standing: boolean): number[] {
  const team = fanTeam(rand, at);
  const woman = rand() < 0.47;
  const child = !standing && rand() < 0.06;
  const scale = child ? 0.74 + rand() * 0.12 : (woman ? 0.93 : 1.0) + (rand() - 0.4) * 0.09;
  const girth = child ? 0.88 : (woman ? 0.9 : 1.03) + rand() ** 2 * 0.24;

  let items = 0;
  if (rand() < 0.55) items |= ITEM.sleeves;
  if (rand() < 0.16) items |= ITEM.shorts;
  if (!woman && !child && rand() < 0.35) items |= ITEM.beard;
  if (rand() < 0.07) items |= ITEM.shades;
  const jacket = team === 0 && rand() < 0.3;
  if (jacket) items |= ITEM.jacket | ITEM.sleeves;
  if (team !== 0 && rand() < 0.4) items |= ITEM.scarf;

  let gear: number;
  const g = rand();
  if (woman) gear = g < 0.62 ? HEADGEAR.long : g < 0.84 ? HEADGEAR.bun : g < 0.9 ? HEADGEAR.longCap : HEADGEAR.short;
  else gear = g < 0.13 ? HEADGEAR.cap : !child && g < 0.24 ? HEADGEAR.bald : HEADGEAR.short;
  const capped = gear === HEADGEAR.cap || gear === HEADGEAR.longCap;

  const colours = team > 0 ? FAN.azul : team < 0 ? FAN.rojo : null;
  const wears = colours !== null && rand() < 0.75;
  const shirt = wears ? pick(rand, colours) : pick(rand, SHIRTS);
  const accent = colours && (!wears || items & ITEM.scarf) ? pick(rand, colours) : pick(rand, ["#e6e7ea", "#c9ccd2", "#1b2233", "#8fb0cf", "#dcd5c8"]);
  const patterned = jacket ? 0 : rand() < 0.06 ? 1 : rand() < 0.08 ? 2 : rand() < 0.07 ? 3 : 0;
  // Most people keep to the middle of the skin range; both ends are there.
  const skin = SKIN[Math.min(SKIN.length - 1, Math.floor(rand() ** 1.25 * SKIN.length))]!;
  const hair = capped ? (colours && rand() < 0.6 ? pick(rand, colours) : pick(rand, CAPS)) : pick(rand, HAIR);

  const phone = !child && rand() < 0.075;
  const filming = phone && rand() < 0.45;
  if (phone) items |= ITEM.phone;
  let l: Arm;
  let r: Arm;
  let lean = 0;
  if (standing) {
    ({ l, r } = pick(rand, STANDING));
  } else {
    let w = rand() * REST.reduce((a, p) => a + p.w, 0);
    const pose = REST.find((p) => (w -= p.w) < 0) ?? REST[0]!;
    ({ l, r, lean } = pose);
  }
  if (phone) {
    r = filming ? PHONE_UP : PHONE_DOWN;
    l = filming && rand() < 0.5 ? PHONE_UP : l;
  }
  const jitter = (a: Arm): number[] => a.map((v) => v + (rand() - 0.5) * 0.22);
  const look = phone && !filming ? 0.1 : 0.7 + rand() * 0.3;

  return [
    at.x, at.y, at.z, at.yaw + (rand() - 0.5) * (standing ? 0.7 : 0.24),
    scale, girth, rand(), rand(),
    standing ? 0 : 1, lean + (rand() - 0.5) * 0.12, gear, team,
    ...jitter(l), ...jitter(r),
    ...linear(shirt), patterned,
    ...linear(pick(rand, LEGS)), items,
    ...linear(skin), look,
    ...linear(hair), SEAT_H + 0.09 * scale,
    ...linear(accent), 0,
  ];
}

/** Someone with a job: the umpire, a coach, a ball kid, a photographer. */
export interface Staff extends Look {
  role: "umpire" | "coach" | "ballkid" | "photographer";
  /** Height of the seat they are on; omit for standing. */
  seat?: number;
}

function staffMember(rand: () => number, s: Staff): number[] {
  const sits = s.seat !== undefined;
  const shirt = { umpire: "#1c3f73", coach: rand() < 0.5 ? "#e6e7ea" : "#222a3d", ballkid: "#dfe3ea", photographer: "#23262d" }[s.role];
  const legs = { umpire: "#d9d4c6", coach: "#151a26", ballkid: "#1c2a4a", photographer: "#2b2b2e" }[s.role];
  const pose: { l: Arm; r: Arm; lean: number } =
    s.role === "photographer"
      ? { l: [1.35, 0.05, 1.55, 0.5], r: [1.35, 0.05, 1.55, 0.5], lean: 0.12 }
      : s.role === "ballkid"
        ? { l: [-0.25, 0.05, 0.5, 0.6], r: [-0.25, 0.05, 0.5, 0.6], lean: 0 }
        : { l: REST[s.role === "umpire" ? 0 : 3]!.l, r: REST[s.role === "umpire" ? 0 : 3]!.r, lean: s.role === "umpire" ? 0.05 : 0.35 };
  const items =
    (s.role === "ballkid" ? ITEM.shorts : 0) | (s.role === "umpire" || s.role === "photographer" ? ITEM.sleeves : 0);
  return [
    s.x, s.y, s.z, s.yaw,
    s.role === "ballkid" ? 0.88 : 1, s.role === "ballkid" ? 0.9 : 1.04, rand() * 0.5, -1,
    sits ? 1 : 0, pose.lean, s.role === "ballkid" ? HEADGEAR.cap : pick(rand, [HEADGEAR.short, HEADGEAR.short, HEADGEAR.bun, HEADGEAR.cap]), 0,
    ...pose.l, ...pose.r,
    ...linear(shirt), s.role === "ballkid" ? 2 : 0,
    ...linear(legs), items,
    ...linear(pick(rand, SKIN.slice(1, 6))), s.role === "photographer" ? 0.5 : 1,
    ...linear(s.role === "ballkid" ? "#1c2a4a" : pick(rand, HAIR)), (s.seat ?? SEAT_H) + 0.09,
    ...linear("#2f4a6e"), 0,
  ];
}

function makeBlock(people: { data: number[]; low: boolean }[]): Block {
  const ordered = [...people.filter((p) => p.low), ...people.filter((p) => !p.low)];
  const data = new Float32Array(ordered.length * PERSON_STRIDE);
  const points: THREE.Vector3[] = [];
  ordered.forEach((p, i) => {
    data.set(p.data, i * PERSON_STRIDE);
    points.push(new THREE.Vector3(p.data[0], p.data[1]! + 0.9, p.data[2]));
  });
  const bounds = new THREE.Sphere().setFromPoints(points);
  bounds.radius += 1.2;
  return { data, count: ordered.length, lowCount: people.filter((p) => p.low).length, bounds };
}

const faceCourt = (p: { nx: number; nz: number }): number => Math.atan2(-p.nx, -p.nz);

/** The seated crowd by block, then the people standing on the concourse behind the low stands. */
export function crowdBlocks(seats: readonly Seat[], sectors: number): Block[] {
  const rand = mulberry32(0xc0ffee);
  const people = Array.from({ length: sectors }, (): { data: number[]; low: boolean }[] => []);
  for (const s of seats) {
    if (rand() < EMPTY_SEATS) continue;
    people[s.sector]!.push({ data: spectator(rand, { ...s, yaw: faceCourt(s) }, false), low: rand() < LOW_CROWD });
  }
  const blocks = people.map(makeBlock);
  for (const s of STRETCHES) {
    if (s.kind !== "corner") continue;
    const d = ROW.depth * s.rows + 0.55;
    const len = stretchLength(s, d);
    const row: { data: number[]; low: boolean }[] = [];
    for (let t = 0.5; t < len - 0.4; t += 0.52 + rand() * rand() * 1.6) {
      const p = planPoint(s, t, d + rand() * 0.25);
      row.push({ data: spectator(rand, { ...p, y: rowY(s.rows - 1) + 0.12, yaw: faceCourt(p) }, true), low: rand() < LOW_CROWD });
    }
    blocks.push(makeBlock(row));
  }
  return blocks;
}

const VERTEX = /* glsl */ `
${LIGHT_GLSL}
${PERSON_GLSL}
varying vec3 vColor;
varying vec3 vLight;
varying vec3 vAccent;
varying vec3 vPattern; // height on the chest, side, pattern
varying float vDist;
void main() {
  vec3 pw, nw, color;
  float glow;
  posePerson(pw, nw, color, glow);
  nw = normalize(nw);
  // Laps and shins sit in the shade of the row in front.
  float h = (pw.y - iPlace.y) / iShape.x;
  float ao = mix(0.22, 1.0, smoothstep(0.1, 0.95, h));
  vColor = color;
  vLight = glow > 0.5 ? vec3(0.9) : arenaLight(pw, nw, ao);
  vAccent = iAccent.rgb;
  vPattern = vec3(position.y, position.x, part.y > 0.5 && part.y < 1.5 ? iShirt.w : 0.0);
  vec4 mv = viewMatrix * vec4(pw, 1.0);
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const FRAGMENT = /* glsl */ `
${LIGHT_GLSL}
varying vec3 vColor;
varying vec3 vLight;
varying vec3 vAccent;
varying vec3 vPattern;
varying float vDist;
void main() {
  vec3 c = vColor;
  if (vPattern.z > 2.5) c = vPattern.x > 0.3 ? vAccent : c;
  else if (vPattern.z > 1.5) c = abs(vPattern.x - 0.31) < 0.045 ? vAccent : c;
  else if (vPattern.z > 0.5) c = fract(vPattern.x * 15.0) > 0.6 ? vAccent : c;
  gl_FragColor = vec4(arenaHaze(c * vLight, vDist), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** An instanced body whose instance buffer is refilled when the blocks in view change. */
class Bodies {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private buffer: THREE.InstancedInterleavedBuffer;

  constructor(body: THREE.BufferGeometry, material: THREE.ShaderMaterial, capacity: number) {
    const g = new THREE.InstancedBufferGeometry();
    g.index = body.index;
    for (const name of ["position", "normal", "part"]) g.setAttribute(name, body.getAttribute(name));
    this.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * PERSON_STRIDE), PERSON_STRIDE);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    PERSON_ATTRIBUTES.forEach((name, i) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4)));
    g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false; // culled block by block, below
    this.mesh.matrixAutoUpdate = false;
  }

  fill(chunks: Float32Array[]): void {
    let at = 0;
    for (const c of chunks) {
      (this.buffer.array as Float32Array).set(c, at);
      at += c.length;
    }
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, at);
    this.buffer.needsUpdate = true;
    this.mesh.geometry.instanceCount = at / PERSON_STRIDE;
    this.mesh.visible = at > 0;
  }
}

export class Crowd {
  private blocks: Block[];
  private near: Bodies;
  private far: Bodies;
  private quality: Quality = "high";
  private shown = "";
  private frustum = new THREE.Frustum();
  private matrix = new THREE.Matrix4();

  constructor(scene: THREE.Scene, uniforms: ArenaUniforms, staff: readonly Staff[]) {
    const bowl = layoutBowl();
    this.blocks = crowdBlocks(bowl.seats, bowl.sectors);
    const rand = mulberry32(0xba11);
    this.blocks.push(makeBlock(staff.map((s) => ({ data: staffMember(rand, s), low: true }))));
    const total = this.blocks.reduce((n, b) => n + b.count, 0);
    const material = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide });
    this.near = new Bodies(personGeometry("near"), material, total);
    this.far = new Bodies(personGeometry("far"), material, total);
    scene.add(this.near.mesh, this.far.mesh);
  }

  setQuality(q: Quality): void {
    this.quality = q;
    this.shown = "";
  }

  /** Send the blocks in the camera's picture to the GPU; a no-op while the same ones are in view. */
  cull(camera: THREE.Camera): void {
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.matrix);
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const near: Float32Array[] = [];
    const far: Float32Array[] = [];
    let key = "";
    for (const b of this.blocks) {
      // A camera standing in the seats looks over that end of the bowl, never through it.
      const behindLens = Math.abs(eye.z) > 14 && b.bounds.center.z * Math.sign(eye.z) > 13;
      if (behindLens || !this.frustum.intersectsSphere(b.bounds)) {
        key += "-";
        continue;
      }
      const n = this.quality === "high" ? b.count : b.lowCount;
      const close = eye.distanceTo(b.bounds.center) - b.bounds.radius < NEAR_M[this.quality];
      (close ? near : far).push(b.data.subarray(0, n * PERSON_STRIDE));
      key += close ? "N" : "F";
    }
    if (key === this.shown) return;
    this.shown = key;
    this.near.fill(near);
    this.far.fill(far);
  }
}
