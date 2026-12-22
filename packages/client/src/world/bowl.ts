/**
 * The shape of the bowl around the court: a rounded rectangle of stepped rows, cut into
 * sectors by its aisles. Pure layout (no Three.js, no DOM): the stands' meshes, the seats and
 * the crowd all read the same numbers, so nobody sits in a stairway or floats over a step.
 */
import { COURT } from "@padel/shared";

/** Half-extents (m) of the barrier line: 3 m of apron all round the cage. */
export const BARRIER = { x: COURT.width / 2 + 3, z: COURT.length / 2 + 3, radius: 2.5 } as const;

/** Half-extents of the front row's leading edge, and the radius of its corners. */
export const FRONT = { x: BARRIER.x + 0.5, z: BARRIER.z + 0.5, radius: BARRIER.radius + 0.5 } as const;

export const ROW = {
  depth: 0.84,
  rise: 0.42,
  /** Height of the front row's floor: its heads clear the barrier. */
  base: 0.7,
  /** The long sides are tall; the corners step down to the ends, which stay under the screens. */
  side: 9,
  corner: 4,
  end: 2,
} as const;

export const SEAT_PITCH = 0.56;
export const AISLE_W = 1.1;
/** Centres of the two stairways that cut each long side. */
export const SIDE_AISLES = [-3.6, 3.6] as const;

/** Small deterministic PRNG so the layout is identical on every load. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A point on the bowl's plan, with the unit normal pointing away from the court. */
export interface PlanPoint {
  x: number;
  z: number;
  nx: number;
  nz: number;
}

/** One stretch of the bowl: a straight (a long side or an end) or a quarter-circle corner. */
export interface Stretch {
  kind: "side" | "end" | "corner";
  rows: number;
  /** Signs of the quadrant or side it stands on (0 along the axis it spans). */
  sx: number;
  sz: number;
}

/** Straight half-lengths: where the corners begin. */
export const STRAIGHT = { x: FRONT.x - FRONT.radius, z: FRONT.z - FRONT.radius } as const;

export const STRETCHES: readonly Stretch[] = [
  { kind: "side", rows: ROW.side, sx: 1, sz: 0 },
  { kind: "corner", rows: ROW.corner, sx: 1, sz: 1 },
  { kind: "end", rows: ROW.end, sx: 0, sz: 1 },
  { kind: "corner", rows: ROW.corner, sx: -1, sz: 1 },
  { kind: "side", rows: ROW.side, sx: -1, sz: 0 },
  { kind: "corner", rows: ROW.corner, sx: -1, sz: -1 },
  { kind: "end", rows: ROW.end, sx: 0, sz: -1 },
  { kind: "corner", rows: ROW.corner, sx: 1, sz: -1 },
];

/** Length (m) of a stretch along its line `d` metres behind the front edge. */
export function stretchLength(s: Stretch, d: number): number {
  if (s.kind === "side") return 2 * STRAIGHT.z;
  if (s.kind === "end") return 2 * STRAIGHT.x;
  return (Math.PI / 2) * (FRONT.radius + d);
}

/** The point `t` metres along a stretch, `d` metres behind the front edge (negative: in front of it). */
export function planPoint(s: Stretch, t: number, d: number): PlanPoint {
  if (s.kind === "side") return { x: s.sx * (FRONT.x + d), z: t - STRAIGHT.z, nx: s.sx, nz: 0 };
  if (s.kind === "end") return { x: t - STRAIGHT.x, z: s.sz * (FRONT.z + d), nx: 0, nz: s.sz };
  const r = FRONT.radius + d;
  const a = t / r; // 0 on the long side's edge, π/2 on the end's
  const nx = s.sx * Math.cos(a);
  const nz = s.sz * Math.sin(a);
  return { x: s.sx * STRAIGHT.x + nx * r, z: s.sz * STRAIGHT.z + nz * r, nx, nz };
}

/** Floor height of row `i`. */
export const rowY = (i: number): number => ROW.base + ROW.rise * i;

/** The seated spans [from, to] (m along the stretch) of a row, between its aisles. */
export function seatSpans(s: Stretch, d: number): [number, number][] {
  const len = stretchLength(s, d);
  if (s.kind === "side") {
    const cuts = SIDE_AISLES.map((z) => z + STRAIGHT.z);
    return [
      [0.1, cuts[0]! - AISLE_W / 2],
      [cuts[0]! + AISLE_W / 2, cuts[1]! - AISLE_W / 2],
      [cuts[1]! + AISLE_W / 2, len - 0.1],
    ];
  }
  // The corners carry a stairway at each edge; the ends between them are unbroken.
  if (s.kind === "corner") return [[AISLE_W, len - AISLE_W]];
  return [[0.05, len - 0.05]];
}

export interface Seat extends PlanPoint {
  /** Height of the floor under the seat. */
  y: number;
  row: number;
  /** Index into the bowl's sectors: a block of seats between two aisles. */
  sector: number;
}

export interface Bowl {
  seats: Seat[];
  sectors: number;
}

/** Every seat of the bowl, block by block. The seat's reference point is its hinge line. */
export function layoutBowl(): Bowl {
  const seats: Seat[] = [];
  let sector = 0;
  for (const s of STRETCHES) {
    const blocks = seatSpans(s, 0).length;
    for (let row = 0; row < s.rows; row++) {
      const d = ROW.depth * (row + 0.62);
      seatSpans(s, d).forEach(([a, b], block) => {
        const n = Math.max(0, Math.floor((b - a) / SEAT_PITCH));
        const start = (a + b) / 2 - ((n - 1) * SEAT_PITCH) / 2;
        for (let k = 0; k < n; k++) {
          seats.push({ ...planPoint(s, start + k * SEAT_PITCH, d), y: rowY(row), row, sector: sector + block });
        }
      });
    }
    sector += blocks;
  }
  return { seats, sectors: sector };
}
