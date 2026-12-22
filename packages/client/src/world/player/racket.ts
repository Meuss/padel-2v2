/**
 * The padel racket: a drilled carbon face, a frame with an edge guard, an open throat and a
 * wrapped grip. Its origin is in the grip, the face is up its +Y axis and faces ±Z. The
 * geometry is shared by every racket; the frame's material is each racket's own, so it can glow.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Team } from "@padel/shared";
import { PALETTE } from "../palette.js";

const KIT: Record<Team, string> = { A: PALETTE.azul, B: PALETTE.rojo };
/** Centre of the face above the origin (m), and the face's half sizes. */
const FACE_Y = 0.3;
const W = 0.128;
const H = 0.142;
const DEPTH = 0.036;
/** Rim glow per Heat level: nothing, a hint, warm, hot. */
const GLOW = [0, 0.08, 0.25, 0.95] as const;
const HOT = new THREE.Color("#ff9a3c");

/** The outline of the face, a rounded teardrop, `grow` metres larger all round. */
function outline(grow: number): THREE.Shape {
  const w = W + grow;
  const h = H + grow;
  const s = new THREE.Shape();
  s.moveTo(-w * 0.36, -h * 0.94);
  s.quadraticCurveTo(0, -h * 1.03, w * 0.36, -h * 0.94);
  s.bezierCurveTo(w * 0.86, -h * 0.72, w * 1.02, -h * 0.18, w, h * 0.16);
  s.bezierCurveTo(w * 0.97, h * 0.66, w * 0.56, h, 0, h);
  s.bezierCurveTo(-w * 0.56, h, -w * 0.97, h * 0.66, -w, h * 0.16);
  s.bezierCurveTo(-w * 1.02, -h * 0.18, -w * 0.86, -h * 0.72, -w * 0.36, -h * 0.94);
  return s;
}

function colored(g: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(color);
  const n = out.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  out.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return out;
}

interface Geometry {
  face: THREE.BufferGeometry;
  frame: THREE.BufferGeometry;
  handle: THREE.BufferGeometry;
}
let shared: Geometry | null = null;

function geometry(): Geometry {
  if (shared) return shared;
  // Face: a solid plate with drilled holes in rings, as the real ones have.
  const plate = outline(-0.004);
  for (let gy = -3; gy <= 3; gy++) {
    const odd = Math.abs(gy) % 2;
    for (let gx = -3; gx <= 3; gx++) {
      const x = (gx + odd * 0.5) * 0.031;
      const y = gy * 0.029 + 0.012;
      if (Math.hypot(x / 0.092, (y - 0.012) / 0.098) > 1) continue;
      const hole = new THREE.Path();
      hole.absarc(x, y, 0.0062, 0, Math.PI * 2, true);
      plate.holes.push(hole);
    }
  }
  const face = new THREE.ExtrudeGeometry(plate, { depth: DEPTH - 0.004, bevelEnabled: false, curveSegments: 8 });
  // UVs across the whole face, for the printed design.
  const pos = face.getAttribute("position");
  const uv = face.getAttribute("uv") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / (2 * W) + 0.5, pos.getY(i) / (2 * H) + 0.5);
  face.translate(0, FACE_Y, -(DEPTH - 0.004) / 2);

  // Frame: a rounded band round the edge, and the two arms of the throat.
  const ring = outline(0.006);
  ring.holes.push(new THREE.Path(outline(-0.012).getPoints(10).reverse()));
  const band = new THREE.ExtrudeGeometry(ring, {
    depth: DEPTH - 0.012,
    bevelEnabled: true,
    bevelThickness: 0.007,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 10,
  }).translate(0, FACE_Y, -(DEPTH - 0.012) / 2);
  const arm = (s: number): THREE.BufferGeometry => {
    const path = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.012, 0.085, 0),
      new THREE.Vector3(s * 0.03, 0.125, 0),
      new THREE.Vector3(s * 0.05, 0.172, 0),
    ]);
    return new THREE.TubeGeometry(path, 6, 0.0125, 8).scale(1, 1, 1.25).toNonIndexed();
  };
  const frame = mergeGeometries([band, arm(-1), arm(1)].map((g) => (g.index ? g.toNonIndexed() : g)))!;

  // Handle: overgrip with its wrap showing as ridges, a collar and the butt cap.
  const profile: THREE.Vector2[] = [];
  for (let i = 0; i <= 26; i++) {
    const t = i / 26;
    profile.push(new THREE.Vector2(0.0172 + 0.0022 * (i % 2) + 0.002 * (1 - t), -0.085 + t * 0.165));
  }
  const grip = colored(new THREE.LatheGeometry(profile, 12), "#e9ecf2");
  const collar = colored(new THREE.CylinderGeometry(0.0205, 0.0205, 0.018, 12).translate(0, 0.086, 0), "#14161b");
  const butt = colored(new THREE.CylinderGeometry(0.0235, 0.025, 0.018, 12).translate(0, -0.093, 0), "#14161b");
  const guard = colored(guardBand(), "#dfe5ee");
  const handle = mergeGeometries([grip, collar, butt, guard])!;
  shared = { face, frame, handle };
  return shared;
}

/** The scuff tape over the head of the frame: a strip of the outline, a touch proud of it. */
function guardBand(): THREE.BufferGeometry {
  const pts = outline(0.0115)
    .getPoints(14)
    .filter((p) => p.y > H * 0.52)
    .sort((a, b) => a.x - b.x)
    .map((p) => new THREE.Vector3(p.x, p.y + FACE_Y, 0));
  const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.0035, 6);
  return tube.scale(1, 1, 3.4);
}

const faceMats = new Map<Team, THREE.Material>();
let handleMat: THREE.Material | null = null;

/** The printed face: carbon weave, a diagonal team flash and the club's letters. Null without a DOM. */
function faceTexture(team: Team): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 288;
  const c = canvas.getContext("2d");
  if (!c) return null;
  c.fillStyle = "#1b1e25";
  c.fillRect(0, 0, 256, 288);
  for (let y = 0; y < 288; y += 6) {
    for (let x = (y / 6) % 2 ? 6 : 0; x < 256; x += 12) {
      c.fillStyle = "#262a33";
      c.fillRect(x, y, 6, 6);
    }
  }
  const kit = KIT[team];
  c.save();
  c.translate(128, 144);
  c.rotate(-0.5);
  c.fillStyle = kit;
  c.fillRect(-220, 34, 440, 46);
  c.fillRect(-220, 90, 440, 12);
  c.globalAlpha = 0.9;
  c.fillStyle = "#f3f6fb";
  c.fillRect(-220, 24, 440, 5);
  c.restore();
  c.fillStyle = "#f3f6fb";
  c.font = "800 40px 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif";
  c.textAlign = "center";
  c.fillText("MEUSS", 128, 76);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export interface Racket {
  root: THREE.Group;
  /** Heat, 0 to 3: the frame warms up, then glows. `time` (s) makes a full meter breathe. */
  setHeat(level: number, time: number): void;
  dispose(): void;
}

/** A racket in the team's colours. */
export function makeRacket(team: Team): Racket {
  const geo = geometry();
  let faceMat = faceMats.get(team);
  if (!faceMat) {
    const map = faceTexture(team);
    faceMat = new THREE.MeshStandardMaterial({ color: map ? "#ffffff" : "#1b1e25", map, roughness: 0.38, metalness: 0.15 });
    faceMats.set(team, faceMat);
  }
  handleMat ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  const frameMat = new THREE.MeshStandardMaterial({ color: KIT[team], roughness: 0.3, metalness: 0.25, emissive: HOT, emissiveIntensity: 0 });
  const root = new THREE.Group();
  root.name = "racket";
  for (const [g, m] of [
    [geo.face, faceMat],
    [geo.frame, frameMat],
    [geo.handle, handleMat],
  ] as const) {
    const mesh = new THREE.Mesh(g, m);
    // The face alone casts the racket's shadow, near enough.
    mesh.castShadow = g !== geo.handle;
    root.add(mesh);
  }
  return {
    root,
    setHeat(level, time) {
      const l = Math.max(0, Math.min(GLOW.length - 1, Math.round(level)));
      frameMat.emissiveIntensity = GLOW[l]! * (l === GLOW.length - 1 ? 0.85 + 0.15 * Math.sin(time * 7) : 1);
    },
    dispose: () => frameMat.dispose(),
  };
}
