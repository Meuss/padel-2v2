/**
 * The hall around the court: the barrier with its LED boards, the stepped stands with their
 * stairways and seats, the hall's walls, the score screens, the rig overhead, and the furniture
 * between the cage and the barrier. Everything here is static; the LED boards' textures and the
 * shared light uniforms are what move.
 */
import * as THREE from "three";
import { LIGHT_GLSL, type ArenaUniforms } from "./arenalight.js";
import {
  AISLE_W, BARRIER, FRONT, ROW, SIDE_AISLES, STRAIGHT, STRETCHES, layoutBowl, mulberry32, planPoint, rowY,
  stretchLength, type Stretch,
} from "./bowl.js";
import type { Staff } from "./crowd.js";
import { Mold, type P3, type Paint } from "./mold.js";

const CONCRETE: Paint = { color: "#39435a" };
const RISER: Paint = { color: "#232b3d" };
const STAIR: Paint = { color: "#4a5570" };
const NAVY: Paint = { color: "#152038" };
const STEEL: Paint = { color: "#5c6880" };
const BLACK: Paint = { color: "#0e1118" };
const STEP_LIGHT: Paint = { color: "#ffd9a0", glow: 0.3 };
const EXIT_GREEN: Paint = { color: "#0fae63", glow: 0.8 };
const WHITE_LIT: Paint = { color: "#ffffff", glow: 0.9 };

/** The LED board on the barrier: its foot and height (m). */
export const LED = { y: 0.1, h: 0.74 } as const;
const BARRIER_TOP = LED.y + LED.h + 0.06;
/**
 * The score screens above each end stand. They fill the gap that every camera leaves: over the
 * heads and the Broadcast cam's view of the cage's top rail, under the Player cam's frame top.
 */
export const SCREEN = { y: 2.56, w: 7.2, h: 0.79, z: FRONT.z + ROW.depth * ROW.end + 0.55 } as const;
/** The hall's walls, this far behind the front row (m), and their height. */
const HALL_D = 11;
const HALL_H = 15;
const RIG_Y = 12.8;

const at = (s: Stretch, t: number, d: number, y: number): P3 => {
  const p = planPoint(s, t, d);
  return [p.x, y, p.z];
};
/** The walk from t=0 to its end runs clockwise or not, by quadrant: which way round a face must be wound. */
const flips = (s: Stretch): boolean =>
  s.kind === "side" ? s.sx > 0 : s.kind === "end" ? s.sz < 0 : s.sx * s.sz > 0;

/** Fractions along a stretch where its polyline breaks: corners are drawn in 8 facets. */
const cuts = (s: Stretch): number[] =>
  s.kind === "corner" ? Array.from({ length: 9 }, (_, i) => i / 8) : [0, 1];

/** A face swept along a stretch between two (d, y) lines, visible from the court or from above. */
function sweep(
  m: Mold, s: Stretch, lo: { d: number; y: number }, hi: { d: number; y: number }, paint: Paint, aoLo = 1, aoHi = 1,
): void {
  const c = cuts(s);
  const flip = flips(s);
  for (let i = 0; i < c.length - 1; i++) {
    const p = (f: number, l: { d: number; y: number }) => at(s, f * stretchLength(s, l.d), l.d, l.y);
    const [f0, f1] = flip ? [c[i]!, c[i + 1]!] : [c[i + 1]!, c[i]!];
    m.quad(p(f0, lo), p(f1, lo), p(f1, hi), p(f0, hi), paint, [aoLo, aoLo, aoHi, aoHi]);
  }
}

/** The centre lines of the stairways, as [stretch, metres along it at depth d]. */
function stairways(): { s: Stretch; t: (d: number) => number; rows: number }[] {
  const out: { s: Stretch; t: (d: number) => number; rows: number }[] = [];
  for (const s of STRETCHES) {
    if (s.kind === "side") for (const z of SIDE_AISLES) out.push({ s, t: () => z + STRAIGHT.z, rows: s.rows });
    if (s.kind === "corner") {
      out.push({ s, t: () => AISLE_W / 2, rows: s.rows });
      out.push({ s, t: (d) => stretchLength(s, d) - AISLE_W / 2, rows: s.rows });
    }
  }
  return out;
}

function buildStands(m: Mold): void {
  for (const s of STRETCHES) {
    // Barrier cap, its dark back, and the gangway up to the front row.
    sweep(m, s, { d: -0.5, y: BARRIER_TOP }, { d: -0.36, y: BARRIER_TOP }, STEEL);
    sweep(m, s, { d: -0.5, y: 0 }, { d: -0.5, y: LED.y }, BLACK);
    sweep(m, s, { d: -0.5, y: LED.y + LED.h }, { d: -0.5, y: BARRIER_TOP }, STEEL);
    sweep(m, s, { d: -0.36, y: 0.5 }, { d: 0, y: 0.5 }, RISER, 0.2, 0.3);
    for (let i = 0; i < s.rows; i++) {
      const d = i * ROW.depth;
      const y = rowY(i);
      sweep(m, s, { d, y: i === 0 ? 0.5 : rowY(i - 1) }, { d, y }, RISER, 0.3, 0.85);
      sweep(m, s, { d, y }, { d: d + ROW.depth, y }, CONCRETE, 0.9, 0.35);
      // A pale nosing: it draws the bowl's lines through the dark.
      sweep(m, s, { d: d - 0.012, y: y - 0.05 }, { d: d - 0.012, y: y + 0.004 }, STAIR);
    }
    const back = s.rows * ROW.depth;
    const top = rowY(s.rows - 1);
    if (s.kind === "corner") {
      // Concourse with standing room behind the low corner stands.
      sweep(m, s, { d: back, y: top }, { d: back, y: top + 0.12 }, STAIR);
      sweep(m, s, { d: back, y: top + 0.12 }, { d: HALL_D, y: top + 0.12 }, NAVY, 0.9, 0.5);
    } else {
      // A parapet closes the back row; at the ends it stays below the score screen.
      const parapet = top + (s.kind === "side" ? 1.15 : 0.75);
      sweep(m, s, { d: back, y: top }, { d: back, y: parapet }, NAVY, 0.4, 0.9);
      sweep(m, s, { d: back, y: parapet }, { d: back + 0.14, y: parapet }, STEEL);
      sweep(m, s, { d: back + 0.14, y: top + 0.2 }, { d: HALL_D, y: top + 0.2 }, NAVY, 0.4, 0.5);
    }
    if (s.kind === "side") {
      // The long side stands taller than the corners beside it: close its ends, with a rail on top.
      for (const [t, dir] of [[0, -1], [stretchLength(s, 0), 1]] as const) {
        const z = t - STRAIGHT.z;
        for (let i = 0; i < s.rows; i++) {
          const x0 = s.sx * (FRONT.x + i * ROW.depth);
          const x1 = s.sx * (FRONT.x + (i + 1) * ROW.depth);
          const y = rowY(i) + 0.32;
          const [a, b] = s.sx * dir > 0 ? [x1, x0] : [x0, x1];
          m.quad([a, 0, z], [b, 0, z], [b, y, z], [a, y, z], NAVY, [0.2, 0.2, 1, 1]);
          m.bar([x0, rowY(i) + 1.0, z], [x1, rowY(i) + 1.0 + ROW.rise, z], 0.022, STEEL);
          if (i % 2 === 0) m.bar([x0, y, z], [x0, rowY(i) + 1.0, z], 0.018, STEEL);
        }
      }
    }
  }
  for (const { s, t, rows } of stairways()) {
    for (let i = 0; i < rows; i++) {
      const d = i * ROW.depth;
      const p = planPoint(s, t(d + 0.6), d + 0.63);
      const yaw = Math.atan2(-p.nx, -p.nz);
      if (i < rows - 1) m.box(p.x, rowY(i), p.z, AISLE_W, ROW.rise / 2, 0.42, STAIR, yaw, 0.5);
      // Step lights at both edges of the tread's nosing.
      const e = planPoint(s, t(d), d - 0.02);
      for (const k of [-1, 1]) {
        const along = k * (AISLE_W / 2 - 0.09);
        m.box(e.x - e.nz * along, rowY(i) - 0.075, e.z + e.nx * along, 0.09, 0.022, 0.02, STEP_LIGHT, yaw);
      }
      // A handrail up the middle of the longer flights.
      if (s.kind === "side" && i > 0 && i < rows - 1) {
        const a = planPoint(s, t(d), d);
        const b = planPoint(s, t(d), d + ROW.depth);
        m.bar([a.x, rowY(i) + 0.9, a.z], [b.x, rowY(i) + 0.9 + ROW.rise, b.z], 0.02, STEEL);
        m.bar([a.x, rowY(i), a.z], [a.x, rowY(i) + 0.9, a.z], 0.018, STEEL);
      }
    }
  }
}

function buildSeats(m: Mold): void {
  const rand = mulberry32(0x5ea7);
  const shells = ["#1d3f78", "#1d3f78", "#234a8a", "#19376a"];
  for (const seat of layoutBowl().seats) {
    const yaw = Math.atan2(-seat.nx, -seat.nz);
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const p = (x: number, y: number, z: number): P3 => [seat.x + x * c + z * sn, seat.y + y, seat.z - x * sn + z * c];
    const paint: Paint = { color: shells[Math.floor(rand() * shells.length)]! };
    const w = 0.225;
    // Pan, its front lip, and a backrest with rounded shoulders.
    m.quad(p(-w, 0.41, 0.26), p(w, 0.41, 0.26), p(w, 0.39, -0.14), p(-w, 0.39, -0.14), paint, [1, 1, 0.5, 0.5]);
    m.quad(p(-w, 0.33, 0.25), p(w, 0.33, 0.25), p(w, 0.41, 0.26), p(-w, 0.41, 0.26), paint, [0.5, 0.5, 1, 1]);
    m.quad(p(-w, 0.4, -0.15), p(w, 0.4, -0.15), p(w, 0.72, -0.21), p(-w, 0.72, -0.21), paint, [0.45, 0.45, 1, 1]);
    m.quad(p(-w, 0.72, -0.21), p(w, 0.72, -0.21), p(w - 0.07, 0.8, -0.22), p(0.07 - w, 0.8, -0.22), paint);
  }
}

/** The steel overhead: a lattice truss ring with lamp panels, moving heads and speaker hangs. */
function buildRig(m: Mold): void {
  const chord = 0.035;
  const size = 0.34;
  const truss = (a: P3, b: P3) => {
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
    const ux = (b[0] - a[0]) / len;
    const uz = (b[2] - a[2]) / len;
    const p = (l: number, k: number, y: number): P3 => [a[0] + ux * l - uz * k * size, a[1] + y * size, a[2] + uz * l + ux * k * size];
    for (const k of [-1, 1]) for (const y of [-1, 1]) m.bar(p(0, k, y), p(len, k, y), chord, STEEL);
    const n = Math.round(len / 1.1);
    for (let i = 0; i < n; i++) {
      const l0 = (len * i) / n;
      const l1 = (len * (i + 1)) / n;
      const s = i % 2 ? 1 : -1;
      for (const k of [-1, 1]) m.bar(p(l0, k, s), p(l1, k, -s), 0.018, STEEL);
      m.bar(p(l0, -s, -1), p(l1, s, -1), 0.018, STEEL);
    }
  };
  const X = 7.2;
  const Z = 9.5;
  for (const x of [-X, X]) truss([x, RIG_Y, -Z], [x, RIG_Y, Z]);
  for (const z of [-Z, 0, Z]) truss([-X, RIG_Y, z], [X, RIG_Y, z]);
  const lamp: Paint = { color: "#f4f8ff", glow: 1.5 };
  const panel = (x: number, z: number, yaw: number) => {
    m.box(x, RIG_Y - 0.62, z, 1.3, 0.14, 0.62, BLACK, yaw);
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const p = (lx: number, lz: number): P3 => [x + lx * c + lz * s, RIG_Y - 0.625, z - lx * s + lz * c];
    m.quad(p(-0.58, -0.24), p(0.58, -0.24), p(0.58, 0.24), p(-0.58, 0.24), lamp);
  };
  for (const x of [-X, X]) for (let z = -8; z <= 8; z += 3.2) panel(x, z, Math.PI / 2);
  for (const z of [-Z, Z]) for (let x = -4.8; x <= 4.8; x += 3.2) panel(x, z, 0);
  for (const x of [-X, X]) for (const z of [-Z, Z]) {
    for (let i = 0; i < 6; i++) m.box(x * 1.12, RIG_Y - 1 - i * 0.34, z * 1.08, 0.9, 0.31, 0.5 + i * 0.03, BLACK, Math.atan2(x, z));
  }
}

/** Backs of the score screens, and the exits in the hall's corners. */
function buildHall(m: Mold): void {
  for (const k of [-1, 1]) {
    m.box(0, 0, k * (SCREEN.z + 0.55), 2 * STRAIGHT.x, SCREEN.y - 0.1, 1.0, NAVY, 0, 0.3);
    m.box(0, 0, k * (SCREEN.z + 0.2), SCREEN.w + 0.5, SCREEN.y + SCREEN.h + 0.14, 0.3, BLACK, 0, 0.3);
    for (const x of [-1, 1]) m.box(x * (SCREEN.w / 2 + 0.17), 0, k * (SCREEN.z + 0.02), 0.16, SCREEN.y + SCREEN.h + 0.2, 0.16, STEEL);
  }
  for (const s of STRETCHES) {
    if (s.kind !== "corner") continue;
    const y0 = rowY(ROW.corner - 1) + 0.12;
    const p = planPoint(s, stretchLength(s, HALL_D) / 2, HALL_D - 0.15);
    const yaw = Math.atan2(-p.nx, -p.nz);
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const q = (x: number, y: number, z: number): P3 => [p.x + x * c + z * sn, y, p.z - x * sn + z * c];
    const rect = (x0: number, x1: number, a: number, b: number, z: number, paint: Paint) =>
      m.quad(q(x0, a, z), q(x1, a, z), q(x1, b, z), q(x0, b, z), paint);
    // A lit doorway, and its sign.
    m.box(p.x, y0, p.z, 2.5, 2.35, 0.2, BLACK, yaw);
    for (const leaf of [-1, 1]) {
      const [a, b] = leaf < 0 ? [-1.05, -0.02] : [0.02, 1.05];
      rect(a, b, y0, y0 + 2.15, 0.11, { color: "#26324a" });
      const g = leaf < 0 ? -0.3 : 0.3;
      rect(g - 0.09, g + 0.09, y0 + 0.8, y0 + 1.85, 0.12, { color: "#ffc98a", glow: 0.35 });
    }
    rect(-0.62, 0.62, y0 + 2.5, y0 + 2.94, 0.05, EXIT_GREEN);
    const letter = 0.2;
    const glyph = (x: number, bars: [number, number, number, number][]) => {
      for (const [bx, by, w, h] of bars) rect(x + bx * letter, x + (bx + w) * letter, y0 + 2.59 + by * 0.26, y0 + 2.59 + (by + h) * 0.26, 0.06, WHITE_LIT);
    };
    glyph(-0.5, [[0, 0, 0.2, 1], [0.2, 0, 0.6, 0.18], [0.2, 0.41, 0.5, 0.18], [0.2, 0.82, 0.6, 0.18]]);
    for (const d of [-1, 1]) {
      m.quad(q(-0.17 - d * 0.075, y0 + 2.59, 0.06), q(-0.13 - d * 0.075, y0 + 2.59, 0.06), q(-0.13 + d * 0.075, y0 + 2.85, 0.06), q(-0.17 + d * 0.075, y0 + 2.85, 0.06), WHITE_LIT);
    }
    glyph(0.08, [[0, 0, 0.2, 1]]);
    glyph(0.22, [[0.32, 0, 0.2, 1], [0, 0.82, 0.84, 0.18]]);
  }
}

const UMPIRE = { x: -6.35, seat: 1.95 } as const;

/** Furniture on the apron, between the cage and the barrier. Casts shadows. */
function buildApron(m: Mold): void {
  const x = UMPIRE.x;
  const frame: Paint = { color: "#d7dce6" };
  // Umpire's chair: splayed legs, rungs, a seat with arms and a small desk.
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    m.bar([x + sx * 0.42, 0, sz * 0.42], [x + sx * 0.24, UMPIRE.seat, sz * 0.27], 0.022, frame);
  }
  for (let i = 1; i < 5; i++) {
    const y = i * 0.38;
    const f = 0.42 - 0.18 * (y / UMPIRE.seat);
    m.bar([x + f, y, -f], [x + f, y, f], 0.016, frame);
  }
  m.box(x - 0.02, UMPIRE.seat - 0.05, 0, 0.56, 0.06, 0.6, { color: "#17407c" });
  m.box(x - 0.29, UMPIRE.seat, 0, 0.05, 0.62, 0.58, { color: "#17407c" });
  for (const sz of [-1, 1]) m.box(x, UMPIRE.seat + 0.24, sz * 0.31, 0.5, 0.04, 0.05, frame);
  // Player benches either side of it, with bags, towels and bottles.
  for (const k of [-1, 1]) {
    const z = k * 3.1;
    const bx = -7.05;
    m.box(bx, 0.4, z, 0.42, 0.07, 1.9, { color: "#dfe4ec" });
    m.box(bx - 0.22, 0.55, z, 0.05, 0.38, 1.9, { color: k < 0 ? "#2a69b4" : "#a8323a" });
    for (const e of [-0.8, 0.8]) m.box(bx, 0, z + e, 0.36, 0.4, 0.06, STEEL, 0, 0.5);
    m.box(bx + 0.1, 0, z + k * 1.45, 0.34, 0.32, 0.72, { color: k < 0 ? "#1b3f73" : "#6e2028" }, 0.25, 0.6);
    m.box(bx + 0.02, 0.475, z + k * 0.62, 0.36, 0.05, 0.42, { color: "#eef1f6" }, 0.1);
    // Cool box.
    m.box(bx, 0, z - k * 1.35, 0.44, 0.46, 0.5, { color: "#c9d2de" }, 0, 0.6);
    m.box(bx, 0.46, z - k * 1.35, 0.46, 0.06, 0.52, { color: "#1e58a6" });
    for (let i = 0; i < 3; i++) m.box(bx + 0.34, 0, z - 0.3 + i * 0.13, 0.065, 0.23, 0.065, { color: "#9fd0ec" });
  }
  // Ball baskets by the far side's ball kids.
  for (const k of [-1, 1]) {
    const bx = 6.9;
    const z = k * 6.2;
    for (const e of [-1, 1]) for (const f of [-1, 1]) m.bar([bx + e * 0.17, 0, z + f * 0.17], [bx + e * 0.2, 0.78, z + f * 0.2], 0.012, frame);
    m.box(bx, 0.44, z, 0.38, 0.28, 0.38, { color: "#7d8796" });
    m.box(bx, 0.7, z, 0.34, 0.05, 0.34, { color: "#3d431f" });
  }
}

/** Who is on the apron. */
export const STAFF: readonly Staff[] = [
  { role: "umpire", x: UMPIRE.x, y: 0, z: 0, yaw: Math.PI / 2, seat: UMPIRE.seat },
  { role: "coach", x: -7.05, y: 0, z: -3.4, yaw: Math.PI / 2, seat: 0.46 },
  { role: "coach", x: -7.05, y: 0, z: 3.3, yaw: Math.PI / 2, seat: 0.46 },
  { role: "ballkid", x: 6.5, y: 0, z: -5.4, yaw: -Math.PI / 2 },
  { role: "ballkid", x: 6.5, y: 0, z: 5.4, yaw: -Math.PI / 2 },
  { role: "ballkid", x: -6.6, y: 0, z: -9.2, yaw: Math.PI / 2 + 0.5 },
  { role: "ballkid", x: -6.6, y: 0, z: 9.2, yaw: Math.PI / 2 - 0.5 },
  ...[-1, 1].flatMap((k): Staff[] => [
    { role: "photographer", x: 6.3, y: 0, z: k * 11.4, yaw: Math.atan2(-6.3, -k * 9), seat: 0.36 },
    { role: "photographer", x: 7.05, y: 0, z: k * 10.7, yaw: Math.atan2(-7, -k * 8), seat: 0.36 },
    { role: "photographer", x: -6.7, y: 0, z: k * 11.3, yaw: Math.atan2(6.7, -k * 9), seat: 0.36 },
  ]),
];

const STRUCTURE_VERTEX = /* glsl */ `
attribute vec2 aux;
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vColor;
varying vec2 vAux;
varying float vDist;
void main() {
  vPos = position;
  vNormal = normal;
  vColor = color;
  vAux = aux;
  vec4 mv = viewMatrix * vec4(position, 1.0);
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
const STRUCTURE_FRAGMENT = /* glsl */ `
${LIGHT_GLSL}
varying vec3 vPos;
varying vec3 vNormal;
varying vec3 vColor;
varying vec2 vAux;
varying float vDist;
void main() {
  vec3 c = vColor * (arenaLight(vPos, normalize(vNormal), vAux.x) * step(vAux.y, 0.0) + vAux.y);
  gl_FragColor = vec4(vAux.y > 0.0 ? c : arenaHaze(c, vDist), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** The hall's wall: tall cladding washed from below, cool all round with a warmer Rojo quarter opposite Azul's. */
const WALL_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vPos;
void main() {
  vUv = uv;
  vPos = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const WALL_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uCheer;
uniform vec3 uSpotColor;
varying vec2 vUv; // metres along the wall, height
varying vec3 vPos;
void main() {
  float lamp = fract(vUv.x / 4.2) - 0.5;
  float up = max(0.0, vUv.y - 2.2);
  // A fan of light opening upwards from each wall washer.
  float spread = 0.10 + 0.055 * up;
  float fan = exp(-(lamp * lamp) / (spread * spread)) * exp(-up * 0.34) * smoothstep(0.0, 0.5, up);
  float rib = 0.72 + 0.28 * smoothstep(0.0, 0.06, abs(fract(vUv.x / 0.7) - 0.5));
  vec3 cool = vec3(0.045, 0.125, 0.42);
  vec3 deep = vec3(0.13, 0.055, 0.34);
  float id = floor(vUv.x / 4.2);
  vec3 hue = mix(cool, deep, 0.5 + 0.5 * sin(id * 2.4));
  vec3 c = vec3(0.0065, 0.011, 0.028) + hue * fan * (0.85 + 1.2 * uCheer) + uSpotColor * fan * 0.25;
  gl_FragColor = vec4(c * rib, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** LED tiles: the picture, a pixel grid you only see up close, and the winning Team's colour running round. */
const LED_VERTEX = /* glsl */ `
attribute float run;
varying vec2 vUv;
varying float vRun;
varying float vDist;
void main() {
  vUv = uv;
  vRun = run;
  vec4 mv = viewMatrix * vec4(position, 1.0);
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
const LED_FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform float uScroll;
uniform float uLevel;
uniform vec2 uGrid;
uniform float uWipe; // seconds since the point was won
uniform vec3 uWipeColor;
varying vec2 vUv;
varying float vRun; // 0 at the net, 1 behind the back glass
varying float vDist;
void main() {
  vec3 c = texture2D(uMap, vec2(vUv.x + uScroll, vUv.y)).rgb;
  float ink = smoothstep(0.25, 0.9, dot(c, vec3(0.33)));
  // The wash runs from the net to both ends, holds, then drains the same way.
  float front = uWipe * 1.9 - vRun;
  float tail = (uWipe - 1.5) * 1.5 - vRun;
  float on = smoothstep(0.0, 0.12, front) * (1.0 - smoothstep(0.0, 0.25, tail));
  float crest = exp(-front * front * 90.0) * step(0.0, uWipe) * step(uWipe, 2.0);
  vec3 wash = uWipeColor * (0.5 + 0.16 * sin((vRun - uWipe * 0.6) * 60.0));
  c = mix(c, wash + ink * 0.75, on) + uWipeColor * crest;
  vec2 cell = vUv * uGrid;
  vec2 fw = fwidth(cell);
  vec2 dot2 = smoothstep(0.5, 0.3, abs(fract(cell) - 0.5));
  float fade = clamp(1.0 - max(fw.x, fw.y) * 2.6, 0.0, 1.0);
  c *= mix(1.0, 0.45 + 0.75 * dot2.x * dot2.y, fade);
  gl_FragColor = vec4(c * uLevel, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const BEAM_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vView;
void main() {
  vUv = uv;
  vec4 mv = viewMatrix * vec4(position, 1.0);
  vN = mat3(viewMatrix) * normal;
  vView = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;
const BEAM_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uCheer;
uniform vec3 uSpotColor;
varying vec2 vUv; // round the cone, from the lamp (0) to the end (1)
varying vec3 vN;
varying vec3 vView;
void main() {
  float core = abs(dot(normalize(vN), normalize(vView)));
  float k = pow(core, 3.0) * pow(max(0.0, 1.0 - vUv.y), 1.6) * smoothstep(0.0, 0.03, vUv.y);
  float drift = 0.85 + 0.15 * sin(vUv.y * 9.0 - uTime * 0.35 + vUv.x * 12.0);
  gl_FragColor = vec4((vec3(0.45, 0.62, 1.0) * 0.10 + uSpotColor * 0.10) * k * drift, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export interface LedUniforms {
  uMap: { value: THREE.Texture };
  uScroll: { value: number };
  uLevel: { value: number };
  uGrid: { value: THREE.Vector2 };
  uWipe: { value: number };
  uWipeColor: { value: THREE.Color };
}

function ledMaterial(map: THREE.Texture, level: number, grid: THREE.Vector2): THREE.ShaderMaterial & { uniforms: LedUniforms } {
  const uniforms: LedUniforms = {
    uMap: { value: map },
    uScroll: { value: 0 },
    uLevel: { value: level },
    uGrid: { value: grid },
    uWipe: { value: 100 },
    uWipeColor: { value: new THREE.Color(0, 0, 0) },
  };
  return new THREE.ShaderMaterial({
    uniforms: uniforms as unknown as Record<string, THREE.IUniform>,
    vertexShader: LED_VERTEX,
    fragmentShader: LED_FRAGMENT,
  }) as unknown as THREE.ShaderMaterial & { uniforms: LedUniforms };
}

/** Metres of barrier covered by one copy of the perimeter strip (its canvas aspect kept). */
export function perimeterTiles(stripAspect: number): number {
  const total = STRETCHES.reduce((n, s) => n + stretchLength(s, -0.5), 0);
  return Math.max(1, Math.round(total / (LED.h * stripAspect)));
}

/** The LED boards on the barrier's court side; U runs on round every corner so the strip never breaks. */
function perimeterGeometry(tiles: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const run: number[] = [];
  const index: number[] = [];
  const d = -0.51;
  const total = STRETCHES.reduce((n, s) => n + stretchLength(s, d), 0);
  // Walk so that text reads left to right from the court: clockwise seen from above.
  let u = 0;
  const walk = (s: Stretch, f: number) => (flips(s) ? f : 1 - f) * stretchLength(s, d);
  const order = [...STRETCHES];
  for (const s of order) {
    const c = cuts(s);
    const len = stretchLength(s, d);
    for (let i = 0; i < c.length - 1; i++) {
      const base = pos.length / 3;
      for (const f of [c[i]!, c[i + 1]!]) {
        const p = planPoint(s, walk(s, f), d);
        const uu = ((u + f * len) / total) * tiles;
        pos.push(p.x, LED.y, p.z, p.x, LED.y + LED.h, p.z);
        uv.push(uu, 0, uu, 1);
        const r = Math.min(1, (Math.abs(p.z) + Math.max(0, BARRIER.x - Math.abs(p.x)) * (Math.abs(p.z) > 9 ? 1 : 0)) / (BARRIER.z + BARRIER.x));
        run.push(r, r);
      }
      index.push(base, base + 2, base + 3, base, base + 3, base + 1);
    }
    u += len;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("run", new THREE.Float32BufferAttribute(run, 1));
  g.setIndex(index);
  return g;
}

function screensGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (const k of [-1, 1]) {
    const b = pos.length / 3;
    const z = k * (SCREEN.z + 0.03);
    // Facing the court: seen from there, "left" is +x at the far (+z) end.
    for (const [x, y, u, v] of [[-1, 0, 0, 0], [1, 0, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]] as const) {
      pos.push(((-k * x) * SCREEN.w) / 2, SCREEN.y + y * SCREEN.h, z);
      uv.push(u, v);
    }
    index.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("run", new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(0.4), 1));
  g.setIndex(index);
  return g;
}

function wallGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  let u = 0;
  for (const s of STRETCHES) {
    const c = cuts(s);
    const len = stretchLength(s, HALL_D);
    for (let i = 0; i < c.length - 1; i++) {
      const base = pos.length / 3;
      for (const f of [c[i]!, c[i + 1]!]) {
        const p = planPoint(s, (flips(s) ? f : 1 - f) * len, HALL_D);
        pos.push(p.x, 0, p.z, p.x, HALL_H, p.z);
        uv.push(u + f * len, 0, u + f * len, HALL_H);
      }
      index.push(base, base + 2, base + 3, base, base + 3, base + 1);
    }
    u += len;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

/** Soft shafts from the rig, out over the stands: haze you notice only against the dark. */
function beamsGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const SIDES = 14;
  const heads: { from: THREE.Vector3; to: THREE.Vector3; r: number }[] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    heads.push({ from: new THREE.Vector3(sx * 7.2, RIG_Y - 0.5, sz * 9.4), to: new THREE.Vector3(sx * 13, 1.5, sz * 16.5), r: 1.7 });
    heads.push({ from: new THREE.Vector3(sx * 7.2, RIG_Y - 0.5, sz * 4.5), to: new THREE.Vector3(sx * 15, 3, sz * 6.5), r: 1.5 });
    heads.push({ from: new THREE.Vector3(sx * 3.2, RIG_Y - 0.5, sz * 9.4), to: new THREE.Vector3(sx * 6.5, 2, sz * 18), r: 1.5 });
  }
  const v = new THREE.Vector3();
  for (const { from, to, r } of heads) {
    const axis = to.clone().sub(from);
    const a = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 0, 1)).normalize();
    const b = new THREE.Vector3().crossVectors(axis, a).normalize();
    const base = pos.length / 3;
    for (let i = 0; i <= SIDES; i++) {
      const t = (i / SIDES) * Math.PI * 2;
      const dir = a.clone().multiplyScalar(Math.cos(t)).addScaledVector(b, Math.sin(t));
      for (const [k, rad] of [[0, 0.12], [1, r]] as const) {
        v.copy(from).addScaledVector(axis, k).addScaledVector(dir, rad);
        pos.push(v.x, v.y, v.z);
        normal.push(dir.x, dir.y, dir.z);
        uv.push(i / SIDES, k);
      }
      if (i < SIDES) {
        const j = base + i * 2;
        index.push(j, j + 1, j + 3, j, j + 3, j + 2);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

export class Venue {
  readonly perimeter: THREE.ShaderMaterial & { uniforms: LedUniforms };
  readonly screens: THREE.ShaderMaterial & { uniforms: LedUniforms };
  /** The structure is always in the picture: its draw call also tells the arena which camera is live. */
  readonly stands: THREE.Mesh;
  private beams: THREE.Mesh;

  constructor(scene: THREE.Scene, uniforms: ArenaUniforms, strip: THREE.Texture, screen: THREE.Texture, stripAspect: number) {
    const structure = new THREE.ShaderMaterial({
      uniforms, vertexShader: STRUCTURE_VERTEX, fragmentShader: STRUCTURE_FRAGMENT, vertexColors: true,
    });
    const m = new Mold();
    buildStands(m);
    buildSeats(m);
    buildHall(m);
    buildRig(m);
    // The hall's floor, under and past the court's surround.
    const F = 30;
    m.quad([-F, -0.05, F], [F, -0.05, F], [F, -0.05, -F], [-F, -0.05, -F], { color: "#1b2742" });
    this.stands = new THREE.Mesh(m.build(), structure);
    this.stands.frustumCulled = false;

    const apron = new Mold();
    buildApron(apron);
    const furniture = new THREE.Mesh(apron.build(), structure);
    furniture.castShadow = true;

    const wall = new THREE.Mesh(
      wallGeometry(),
      new THREE.ShaderMaterial({ uniforms, vertexShader: WALL_VERTEX, fragmentShader: WALL_FRAGMENT }),
    );

    const tiles = perimeterTiles(stripAspect);
    this.perimeter = ledMaterial(strip, 0.44, new THREE.Vector2(20 * stripAspect, 20));
    this.screens = ledMaterial(screen, 0.8, new THREE.Vector2(200, 22));
    const boards = new THREE.Mesh(perimeterGeometry(tiles), this.perimeter);
    const screens = new THREE.Mesh(screensGeometry(), this.screens);

    this.beams = new THREE.Mesh(
      beamsGeometry(),
      new THREE.ShaderMaterial({
        uniforms, vertexShader: BEAM_VERTEX, fragmentShader: BEAM_FRAGMENT,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      }),
    );
    scene.add(this.stands, furniture, wall, boards, screens, this.beams);
  }

  setBeams(on: boolean): void {
    this.beams.visible = on;
  }
}
