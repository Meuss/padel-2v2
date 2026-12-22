/**
 * The net: knotted black cord hung from a cable under a white band, held down by a centre strap,
 * between two steel posts with a tensioning crank. It is cloth: `hit` sends a ripple out from where
 * the ball struck. The ripple is a vertex displacement shared by every part, so the band, the strap
 * and the cord move together.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { COURT, netHeightAt } from "@padel/shared";
import { PALETTE } from "./palette.js";
import { applyWire } from "./wire.js";

const TAPE_H = 0.06;
const TAPE_D = 0.022;
const STRAP_W = 0.05;
const POST_R = 0.045;
const CELL = 0.045;
const CORD = 0.14; // of a cell
const SEGMENTS_X = 72;
const SEGMENTS_Y = 8;

/** Seconds a ripple lives; two can overlap (a ball that catches the band and drops back in). */
const RIPPLE_S = 1.6;
const HITS = 2;
/** Displacement (m) at the point of impact for a full-strength hit. */
const PUSH_M = 0.2;

const RIPPLE = /* glsl */ `
uniform vec4 uNetHits[${HITS}]; // x, y, signed push (m), age (s)
float netRipple(vec2 p) {
  float z = 0.0;
  for (int i = 0; i < ${HITS}; i++) {
    vec4 h = uNetHits[i];
    float r = length((p - h.xy) * vec2(1.0, 1.3));
    float wave = cos(min(h.w * 17.0 - r * 5.5, 60.0)) * step(r * 5.5, h.w * 17.0 + 1.6);
    z += h.z * wave * exp(-h.w * 3.0 - r * 1.15) * smoothstep(0.0, 0.05, h.w);
  }
  // Tied at the posts; the cable holds the top much tighter than the cord hangs below it.
  float tied = 1.0 - pow(abs(p.x) / ${(COURT.width / 2).toFixed(1)}, 6.0);
  return z * tied * mix(1.0, 0.4, smoothstep(0.55, 0.9, p.y)) * mix(0.55, 1.0, smoothstep(0.0, 0.3, p.y));
}
`;

/** `geo` (spanning x across the net) with each vertex raised by the net's sag at its x. */
function sagged(geo: THREE.BufferGeometry, scaleY: boolean): THREE.BufferGeometry {
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const lift = netHeightAt(pos.getX(i));
    // A panel from the floor scales up to the sag; the band moves up by it.
    pos.setY(i, scaleY ? (pos.getY(i) * lift) / COURT.netHeight : pos.getY(i) + lift);
  }
  return geo;
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts);
  if (!g) throw new Error("net: geometry merge failed");
  for (const p of parts) p.dispose();
  return g;
}

export class Net {
  readonly root = new THREE.Group();
  private readonly hits = Array.from({ length: HITS }, () => new THREE.Vector4(0, 0, 0, 99));
  private next = 0;

  constructor(width: number = COURT.width) {
    this.root.name = "net";

    const cordH = COURT.netHeight - TAPE_H / 2;
    const cordGeo = new THREE.PlaneGeometry(width - POST_R * 2, cordH, SEGMENTS_X, SEGMENTS_Y).translate(0, cordH / 2, 0);
    const uv = cordGeo.getAttribute("uv") as THREE.BufferAttribute;
    const pos = cordGeo.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i) / CELL, pos.getY(i) / CELL);
    const cordMat = this.rippling(new THREE.MeshStandardMaterial({ color: PALETTE.net, roughness: 0.9 }));
    applyWire(cordMat, CORD);
    const cord = new THREE.Mesh(sagged(cordGeo, true), cordMat);

    // The band folded over the cable, and the strap that pulls its centre down to regulation height.
    const strapH = COURT.netHeight - TAPE_H * 0.3;
    const band = merged([
      sagged(new THREE.BoxGeometry(width - POST_R * 2, TAPE_H, TAPE_D, SEGMENTS_X, 1, 1), false),
      new THREE.BoxGeometry(STRAP_W, strapH, TAPE_D * 0.6, 1, SEGMENTS_Y, 1).translate(0, strapH / 2, 0),
      new THREE.BoxGeometry(STRAP_W * 1.25, 0.05, TAPE_D * 1.7).translate(0, 0.2, 0), // the strap's buckle
    ]);
    const tape = new THREE.Mesh(
      band,
      this.rippling(new THREE.MeshStandardMaterial({ color: PALETTE.tape, roughness: 0.82 })),
    );
    tape.castShadow = true;

    const steelParts: THREE.BufferGeometry[] = [];
    const postH = COURT.netPostHeight + TAPE_H;
    for (const s of [-1, 1]) {
      const x = s * (width / 2 - POST_R);
      steelParts.push(
        new THREE.CylinderGeometry(POST_R, POST_R, postH, 16).translate(x, postH / 2, 0),
        new THREE.CylinderGeometry(POST_R * 1.25, POST_R * 1.25, 0.025, 16).translate(x, postH + 0.01, 0),
        new THREE.CylinderGeometry(POST_R * 2.1, POST_R * 2.1, 0.018, 20).translate(x, 0.009, 0),
        // The crank that tensions the cable, on the near face of the post.
        new THREE.BoxGeometry(0.05, 0.13, 0.05).translate(x, 0.62, -0.06),
        new THREE.CylinderGeometry(0.012, 0.012, 0.13, 8).rotateZ(Math.PI / 2).translate(x - s * 0.03, 0.66, -0.095),
      );
    }
    const posts = new THREE.Mesh(
      merged(steelParts),
      new THREE.MeshStandardMaterial({ color: PALETTE.steel, roughness: 0.38, metalness: 0.7 }),
    );
    posts.castShadow = true;

    this.root.add(cord, tape, posts);
  }

  /** Displace `m`'s vertices with the shared ripple. */
  private rippling(m: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uNetHits = { value: this.hits };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${RIPPLE}`)
        .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed.z += netRipple(position.xy);");
    };
    m.customProgramCacheKey = () => "net";
    return m;
  }

  /**
   * The ball struck the net at `x` and height `y`. `strength` is 0..1; `dir` is the way it was
   * travelling along z.
   */
  hit(x: number, strength: number, y = 0.6, dir: -1 | 1 = 1): void {
    this.hits[this.next]!.set(x, y, dir * PUSH_M * Math.min(1, Math.max(0, strength)), 0);
    this.next = (this.next + 1) % HITS;
  }

  /** Furthest the cloth is pushed (m) right now, ignoring the wave: 0 at rest. */
  get motion(): number {
    return Math.max(...this.hits.map((h) => Math.abs(h.z) * Math.exp(-h.w * 3)));
  }

  update(dtSec: number): void {
    for (const h of this.hits) {
      h.w = Math.min(99, h.w + dtSec);
      if (h.w > RIPPLE_S) h.z = 0;
    }
  }
}
