/**
 * The playing court: the turf (`turf.ts`) and the floor around it, the regulation cage (tempered
 * glass, welded mesh and black steel, laid out by the shared `CAGE` the server also collides with),
 * and the net (`net.ts`). Static geometry is merged by material so the whole court costs a handful
 * of draw calls.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { CAGE, CAGE_GATES, cageTopAt, sideX, type CourtConfig } from "@padel/shared";
import { Glass, paneGeometry } from "./glass.js";
import { Net } from "./net.js";
import { PALETTE } from "./palette.js";
import type { Quality } from "./quality.js";
import { buildTurf, type Turf } from "./turf.js";
import { applyWire } from "./wire.js";

/** Section of the posts and rails: slim box steel standing just outside the glass and mesh. */
const POST = 0.08;
const RAIL = 0.06;
/** How far outside the wall's plane the steel's centre line runs, clear of the glass. */
const STEEL_OUT = POST / 2 + 0.012;
/** Section of a gate's frame bars, and of the channel the glass stands in. */
const GATE_BAR = 0.05;
const CHANNEL = 0.05;
/** Tempered panes are 2 m wide, with a gap between neighbours. */
const PANE_W = 2;
const PANE_GAP = 0.012;
/** Metres per cell of the welded mesh, and its wire's share of a cell. */
const FENCE_CELL = 0.05;
const FENCE_WIRE = 0.09;
/** Heights (m) of the clamps that hold a pane to its posts, as fractions of the pane. */
const CLAMPS = [0.12, 0.5, 0.88];
/** The floor around the turf. */
const SURROUND_M = 3;

/** Return `geo` moved to (x, y, z) after rotating it by `rotY` about +Y. */
function placed(geo: THREE.BufferGeometry, x: number, y: number, z: number, rotY = 0): THREE.BufferGeometry {
  if (rotY !== 0) geo.rotateY(rotY);
  return geo.translate(x, y, z);
}

/** A vertical panel whose UVs count cells, so one wire pattern fits any size. */
function cellPanel(w: number, h: number, cell: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h);
  const uv = g.getAttribute("uv") as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * w) / cell, (uv.getY(i) * h) / cell);
  return g;
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts);
  if (!g) throw new Error("court: geometry merge failed");
  for (const p of parts) p.dispose();
  return g;
}

const STEEL_TINT = new THREE.Color(PALETTE.steel);
const RAIL_TINT = new THREE.Color(PALETTE.rail);
const CLAMP_TINT = new THREE.Color(PALETTE.clamp);

/** Paint a whole piece one colour, so black steel and bright clamps share a mesh. */
function painted(geo: THREE.BufferGeometry, c: THREE.Color): THREE.BufferGeometry {
  const n = geo.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  geo.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return geo;
}

type Kind = "glass" | "fence" | "steel";

export interface Court {
  root: THREE.Group;
  endWalls: EndWalls;
  glass: Glass;
  /** The panes' meshes: hidden while the arena they reflect is captured. */
  panes: THREE.Mesh[];
  net: Net;
  turf: Turf;
}

export function buildCourt(scene: THREE.Scene, court: CourtConfig, quality: Quality): Court {
  const root = new THREE.Group();
  root.name = "court";
  const halfW = court.width / 2;
  const halfL = court.length / 2;

  // ── Turf and the floor around it ──
  const turf = buildTurf(court, quality);
  root.add(turf.mesh);
  const surround = new THREE.Mesh(
    new THREE.PlaneGeometry(court.width + SURROUND_M * 2, court.length + SURROUND_M * 2)
      .rotateX(-Math.PI / 2)
      .translate(0, -0.02, 0),
    new THREE.MeshStandardMaterial({ color: PALETTE.surround, roughness: 0.5 }),
  );
  surround.name = "surround";
  surround.receiveShadow = true;
  root.add(surround);

  // ── Cage, from the shared regulation layout (the same panels the server collides with) ──
  // Each end's back wall (and the corner returns within 2 m of it) is collected apart so it
  // can be faded when the camera sits behind it.
  const newParts = (): Record<Kind, THREE.BufferGeometry[]> => ({ glass: [], fence: [], steel: [] });
  const middle = newParts();
  const ends = [newParts(), newParts()] as const;
  /** The parts a piece at `z` goes to: its end's (faded with it) or the shared ones. */
  const partsAt = (z: number) => (Math.abs(z) >= halfL - 2 - 1e-6 ? ends[z < 0 ? 0 : 1] : middle);
  const steelAt = (z: number, geo: THREE.BufferGeometry, tint = STEEL_TINT) =>
    partsAt(z).steel.push(painted(geo, tint));

  for (const seg of CAGE) {
    const h = seg.y1 - seg.y0;
    const midY = (seg.y0 + seg.y1) / 2;
    const back = seg.side === "back";
    const len = back ? seg.x1 - seg.x0 : seg.z1 - seg.z0;
    const x = back ? (seg.x0 + seg.x1) / 2 : sideX(seg.side);
    const z = back ? seg.end * halfL : (seg.z0 + seg.z1) / 2;
    const rotY = back ? 0 : Math.PI / 2;
    // Outward from the court, to stand the steel clear of the wall's plane.
    const ox = back ? 0 : Math.sign(x);
    const oz = back ? seg.end : 0;
    const rail = (y: number, section: number, tint = STEEL_TINT) =>
      steelAt(
        z,
        placed(new THREE.BoxGeometry(len + (back ? STEEL_OUT * 2 : 0), section, section), x + ox * STEEL_OUT, y, z + oz * STEEL_OUT, rotY),
        tint,
      );
    // A rail along every panel's top: the glass/mesh seams and the stepped top of the cage.
    const mesh = seg.material === "mesh";
    rail(seg.y1, RAIL, mesh ? RAIL_TINT : STEEL_TINT);

    if (mesh) {
      partsAt(z).fence.push(placed(cellPanel(len, h, FENCE_CELL), x, midY, z, rotY));
      // Welded panels carry a horizontal stiffener half-way up the tall central runs.
      if (h > 2) rail(seg.y0 + h * 0.52, RAIL * 0.75, RAIL_TINT);
      continue;
    }

    // Glass: 2 m panes standing in a steel channel, clamped to the posts at their joints.
    steelAt(z, placed(new THREE.BoxGeometry(len, CHANNEL, CHANNEL), x, seg.y0 + CHANNEL / 2, z, rotY));
    const panes = Math.max(1, Math.round(len / PANE_W));
    for (let i = 0; i < panes; i++) {
      const along = -len / 2 + (len / panes) * (i + 0.5);
      const px = back ? x + along : x;
      const pz = back ? z : z + along;
      partsAt(z).glass.push(placed(paneGeometry(len / panes - PANE_GAP, h), px, midY, pz, rotY));
    }
    for (let i = 0; i <= panes; i++) {
      const along = -len / 2 + (len / panes) * i;
      for (const f of CLAMPS) {
        const cx = back ? x + along : x;
        const cz = back ? z : z + along;
        const cy = seg.y0 + h * f;
        // A plate gripping both panes, and its bolt head on the court side.
        steelAt(z, placed(new THREE.BoxGeometry(0.11, 0.07, 0.03), cx, cy, cz, rotY), CLAMP_TINT);
        steelAt(
          z,
          placed(
            new THREE.CylinderGeometry(0.014, 0.014, 0.012, 8).rotateX(Math.PI / 2),
            cx - ox * 0.02,
            cy,
            cz - oz * 0.02,
            rotY,
          ),
          CLAMP_TINT,
        );
      }
    }
  }

  // Posts every 2 m and at every panel boundary, each as tall as the cage there, on a base plate.
  const postAt = (x: number, z: number, ox: number, oz: number) => {
    const h = cageTopAt(x, z) + RAIL / 2;
    const px = x + ox * STEEL_OUT;
    const pz = z + oz * STEEL_OUT;
    steelAt(z, placed(new THREE.BoxGeometry(POST, h, POST), px, h / 2, pz));
    steelAt(z, placed(new THREE.BoxGeometry(POST * 2.2, 0.014, POST * 2.2), px, 0, pz));
  };
  const stops = (lo: number, hi: number, bounds: number[]) => {
    const all = new Set<number>(bounds);
    for (let v = lo; v <= hi + 1e-6; v += 2) all.add(Math.round(v * 1000) / 1000);
    return [...all];
  };
  const backBounds = CAGE.flatMap((s) => (s.side === "back" ? [s.x0, s.x1] : []));
  for (const x of stops(-halfW, halfW, backBounds)) {
    const corner = Math.abs(x) > halfW - 1e-6 ? Math.sign(x) : 0;
    postAt(x, -halfL, corner, -1);
    postAt(x, halfL, corner, 1);
  }
  for (const side of ["left", "right"] as const) {
    const bounds = CAGE.flatMap((s) => (s.side === side ? [s.z0, s.z1] : []));
    // The corners already have their back-wall post.
    for (const z of stops(-halfL, halfL, bounds)) {
      if (Math.abs(z) < halfL - 1e-6) postAt(sideX(side), z, Math.sign(sideX(side)), 0);
    }
  }

  // The access gates: a steel frame on the central mesh, with a latch bar at hand height.
  for (const gate of CAGE_GATES) {
    const gx = sideX(gate.side) - Math.sign(sideX(gate.side)) * 0.03; // just inside the mesh
    const bar = (len: number, y: number, z: number, vertical: boolean) =>
      steelAt(
        z,
        placed(
          vertical ? new THREE.BoxGeometry(GATE_BAR, len, GATE_BAR) : new THREE.BoxGeometry(GATE_BAR, GATE_BAR, len),
          gx,
          y,
          z,
        ),
      );
    for (const s of [-1, 1]) bar(gate.height, gate.height / 2, gate.z + (s * gate.width) / 2, true);
    for (const gy of [GATE_BAR / 2, gate.height, 1.0]) bar(gate.width, gy, gate.z, false);
    // The latch.
    steelAt(
      gate.z,
      placed(new THREE.BoxGeometry(0.075, 0.1, 0.035), gx, 1.06, gate.z - Math.sign(gate.z) * (gate.width / 2 - 0.08)),
      CLAMP_TINT,
    );
  }

  const glass = new Glass();
  const steelMat = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.55 });
  const fenceMat = () => {
    const m = new THREE.MeshStandardMaterial({ color: PALETTE.mesh, emissive: PALETTE.meshSheen, roughness: 0.45, metalness: 0.35 });
    applyWire(m, FENCE_WIRE, true);
    return m;
  };
  const panes: THREE.Mesh[] = [];
  const addGroup = (parts: Record<Kind, THREE.BufferGeometry[]>, name: string): EndMaterials => {
    const g = new THREE.Group();
    g.name = name;
    const mats = { steel: steelMat(), fence: fenceMat(), glass: glass.material() };
    const steel = new THREE.Mesh(merged(parts.steel), mats.steel);
    const fence = new THREE.Mesh(merged(parts.fence), mats.fence);
    const gl = new THREE.Mesh(merged(parts.glass), mats.glass);
    gl.renderOrder = 1; // after the mesh, so its reflections sit on top
    panes.push(gl);
    g.add(steel, fence, gl);
    root.add(g);
    return mats;
  };
  const endWalls = new EndWalls();
  addGroup(middle, "cage");
  endWalls.add(-1, addGroup(ends[0], "endWallNeg"));
  endWalls.add(1, addGroup(ends[1], "endWallPos"));

  const net = new Net(court.width);
  root.add(net.root);

  scene.add(root);
  return { root, endWalls, glass, panes, net, turf };
}

interface EndMaterials {
  steel: THREE.MeshStandardMaterial;
  fence: THREE.MeshStandardMaterial;
  /** `Glass.material()`; faded through its `uPresence`. */
  glass: THREE.ShaderMaterial;
}

const CUT_SECONDS = 0.3;
/** What is left of a cut-away end: a hint that the wall is there, never bars across the play. */
const CUT_OPACITY = { fence: 0.05, steel: 0.035, glass: 0.4 };

/** The two back walls, one of which is faded out while the camera sits behind it. */
export class EndWalls {
  private ends = new Map<-1 | 1, { mats: EndMaterials; cut: number }>();

  add(side: -1 | 1, mats: EndMaterials): void {
    this.ends.set(side, { mats, cut: 0 });
  }

  /** Cut-away amount (0 solid, 1 fully faded) of the end on `side`. */
  cutAmount(side: -1 | 1): number {
    return this.ends.get(side)?.cut ?? 0;
  }

  /** Fade the `cutSide` end out and the other in, over about 0.3 s (at once with an infinite `dtSec`). */
  update(cutSide: -1 | 1, dtSec: number): void {
    for (const [side, e] of this.ends) {
      const target = side === cutSide ? 1 : 0;
      const step = dtSec / CUT_SECONDS;
      e.cut = target > e.cut ? Math.min(target, e.cut + step) : Math.max(target, e.cut - step);
      const set = (m: THREE.Material & { opacity: number }, solid: number, faded: number) => {
        const transparent = e.cut > 0 || m.transparent;
        m.opacity = solid + (faded - solid) * e.cut;
        if (m.transparent !== transparent) {
          m.transparent = transparent;
          m.needsUpdate = true;
        }
      };
      set(e.mats.fence, 1, CUT_OPACITY.fence);
      set(e.mats.steel, 1, CUT_OPACITY.steel);
      // A ghost of a post must not cut slices out of the trail and the marks on the turf behind it.
      e.mats.steel.depthWrite = e.cut === 0;
      e.mats.glass.uniforms.uPresence!.value = 1 + (CUT_OPACITY.glass - 1) * e.cut;
    }
  }
}
