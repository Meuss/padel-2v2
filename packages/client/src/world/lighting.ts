/**
 * The floodlighting: four banks high over the corners of the court, like a show court's rig.
 * Each lights the whole court and casts a soft shadow, so a player stands in the middle of a
 * faint cross of four shadows instead of trailing one hard sun shadow. Only things that move
 * (players, ball) and the benches cast into the maps: the steel's own shadows would be a lattice
 * over the turf, and a real rig's many lamps wash them out.
 */
import * as THREE from "three";
import { COURT } from "@padel/shared";
import type { Quality } from "./quality.js";

const FLOOD = {
  color: "#fff6e8",
  /** Where each bank hangs (mirrored to the four corners) and the point on its side it aims at. */
  x: 9.5,
  y: 15,
  z: 9,
  aimZ: 2.5,
  /** Candela: about 1.2 units of irradiance on the turf from each bank, ~18 m away. */
  intensity: 400,
  /** The cone covers the court, its surround and little else: the stands stay in the dark. */
  angle: 0.84,
  penumbra: 0.35,
} as const;

/** Shadow maps per level: size, blur (texels) and how many banks cast. */
const SHADOW = {
  high: { size: 1536, radius: 2.6, banks: 4 },
  low: { size: 1024, radius: 2.2, banks: 2 },
} as const;

/** How much of its own light each bank's shadow removes. Fewer casting banks cast darker ones. */
const SHADOW_INTENSITY = { high: 0.95, low: 1 } as const;

export class Lighting {
  /** The four banks. The first and third (opposite corners) are the two that cast on "low". */
  readonly floods: THREE.SpotLight[] = [];
  /** Every light of the rig. */
  readonly lights: THREE.Light[] = [];
  private turn = 0;

  constructor(scene: THREE.Scene, quality: Quality) {
    const corners: [number, number][] = [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ];
    for (const [sx, sz] of corners) {
      const l = new THREE.SpotLight(FLOOD.color, FLOOD.intensity, 0, FLOOD.angle, FLOOD.penumbra, 2);
      l.position.set(sx * FLOOD.x, FLOOD.y, sz * FLOOD.z);
      l.target.position.set(0, 0, sz * -FLOOD.aimZ);
      l.shadow.camera.near = 6;
      l.shadow.camera.far = 34;
      l.shadow.bias = -0.0006;
      l.shadow.normalBias = 0.02;
      // Redrawn in turns: see `update`.
      l.shadow.autoUpdate = false;
      scene.add(l, l.target);
      this.floods.push(l);
    }

    // Skylight from the roof and bounce from the blue turf, then two soft fills for the stands.
    const sky = new THREE.HemisphereLight("#b9c8f2", "#1d3f70", 0.55);
    scene.add(sky);
    this.lights.push(...this.floods, sky);
    for (const s of [-1, 1]) {
      const fill = new THREE.DirectionalLight("#f2f6ff", 0.4);
      fill.position.set(s * -(COURT.width + 6), 18, s * (COURT.length + 4));
      scene.add(fill);
      this.lights.push(fill);
    }
    this.setQuality(quality);
  }

  /**
   * Before each frame: redraw half of the shadow maps, by turns. A soft shadow a frame old is
   * indistinguishable, and skinning four players four more times a frame is not free.
   */
  update(): void {
    this.turn ^= 1;
    this.floods.forEach((l, i) => {
      if (l.shadow.map === null || i >> 1 === this.turn) l.shadow.needsUpdate = true;
    });
  }

  setQuality(q: Quality): void {
    const s = SHADOW[q];
    this.floods.forEach((l, i) => {
      l.castShadow = s.banks === 4 || i % 2 === 0;
      l.shadow.radius = s.radius;
      l.shadow.intensity = SHADOW_INTENSITY[q];
      if (l.shadow.mapSize.x !== s.size) {
        l.shadow.mapSize.set(s.size, s.size);
        // The renderer reallocates the map at the new size on the next frame.
        l.shadow.map?.dispose();
        l.shadow.map = null;
      }
    });
  }
}
