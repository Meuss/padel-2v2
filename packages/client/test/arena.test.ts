import { COURT } from "@padel/shared";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { arenaUniforms } from "../src/world/arenalight.js";
import { AISLE_W, BARRIER, SIDE_AISLES, STRETCHES, layoutBowl, planPoint, stretchLength } from "../src/world/bowl.js";
import { broadcastCamPose, playerCamPose, replayCamPose, type CamPose } from "../src/world/cameras.js";
import { Crowd, crowdBlocks } from "../src/world/crowd.js";
import { PERSON_STRIDE, personGeometry } from "../src/world/person.js";
import { SCREEN, STAFF, Venue } from "../src/world/venue.js";

const { seats, sectors } = layoutBowl();

const cameraAt = (p: CamPose): THREE.PerspectiveCamera => {
  const cam = new THREE.PerspectiveCamera(p.fov, 16 / 9, 0.1, 300);
  cam.position.copy(p.pos);
  cam.lookAt(p.look);
  cam.updateMatrixWorld();
  return cam;
};
const triangles = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;

describe("the bowl", () => {
  it("is one unbroken line: every stretch begins where its neighbour ends", () => {
    for (const d of [-0.5, 0, 3]) {
      const ends = STRETCHES.flatMap((s) => [planPoint(s, 0, d), planPoint(s, stretchLength(s, d), d)]);
      for (const p of ends) {
        const meeting = ends.filter((q) => Math.hypot(p.x - q.x, p.z - q.z) < 1e-6);
        expect(meeting).toHaveLength(2);
      }
    }
  });

  it("seats people behind the barrier, facing the court, and never in a stairway", () => {
    expect(seats.length).toBeGreaterThan(700);
    for (const s of seats) {
      expect(Math.abs(s.x) > BARRIER.x - BARRIER.radius || Math.abs(s.z) > BARRIER.z).toBe(true);
      expect(s.x * s.nx + s.z * s.nz).toBeGreaterThan(0);
      if (s.nz === 0) for (const z of SIDE_AISLES) expect(Math.abs(s.z - z)).toBeGreaterThan(AISLE_W / 2);
    }
  });

  it("leaves everyone in a row their own seat", () => {
    const rows = new Map<string, typeof seats>();
    for (const s of seats) {
      const key = `${s.sector}/${s.row}`;
      rows.set(key, [...(rows.get(key) ?? []), s]);
    }
    for (const row of rows.values()) {
      for (let i = 1; i < row.length; i++) {
        expect(Math.hypot(row[i]!.x - row[i - 1]!.x, row[i]!.z - row[i - 1]!.z)).toBeGreaterThan(0.5);
      }
    }
  });
});

describe("the crowd", () => {
  const blocks = crowdBlocks(seats, sectors);

  it("fills most seats, thins at low, and is the same on every load", () => {
    const people = blocks.reduce((n, b) => n + b.count, 0);
    expect(people).toBeGreaterThan(seats.length * 0.88);
    for (const b of blocks) {
      expect(b.data.length).toBe(b.count * PERSON_STRIDE);
      expect(b.lowCount).toBeLessThan(b.count);
      expect(b.data.every(Number.isFinite)).toBe(true);
    }
    expect(crowdBlocks(seats, sectors).map((b) => b.data)).toEqual(blocks.map((b) => b.data));
  });

  it("has no two people alike", () => {
    const looks = blocks.flatMap((b) =>
      Array.from({ length: b.count }, (_, i) => b.data.subarray(i * PERSON_STRIDE + 4, (i + 1) * PERSON_STRIDE).join()),
    );
    expect(new Set(looks).size).toBe(looks.length);
  });

  it("draws only the blocks in the picture, within the triangle budget, from every camera", () => {
    const scene = new THREE.Scene();
    const crowd = new Crowd(scene, arenaUniforms(), STAFF);
    const meshes = scene.children as THREE.Mesh<THREE.InstancedBufferGeometry>[];
    const drawn = () => meshes.reduce((n, m) => n + m.geometry.instanceCount * triangles(m.geometry), 0);
    const total = blocks.reduce((n, b) => n + b.count, 0) + STAFF.length;
    const poses = [playerCamPose({ x: 2, z: 7 }, null, 1), playerCamPose({ x: 2, z: -7 }, null, -1), broadcastCamPose(null), replayCamPose(null, 2, -1), replayCamPose(null, 2, 1)];
    for (const pose of poses) {
      const cam = cameraAt(pose);
      crowd.setQuality("high");
      crowd.cull(cam);
      const people = meshes.reduce((n, m) => n + m.geometry.instanceCount, 0);
      expect(people).toBeGreaterThan(100);
      expect(people).toBeLessThan(total);
      const high = drawn();
      expect(high).toBeLessThan(220_000);
      crowd.setQuality("low");
      crowd.cull(cam);
      expect(drawn()).toBeLessThan(high * 0.75);
    }
  });

  it("gives the far body a third of the near one's triangles or so", () => {
    expect(triangles(personGeometry("near"))).toBeLessThan(560);
    expect(triangles(personGeometry("far"))).toBeLessThan(230);
  });
});

describe("the venue", () => {
  const scene = new THREE.Scene();
  const tex = new THREE.Texture();
  new Venue(scene, arenaUniforms(), tex, tex, 25.6);

  it("stays within a few draw calls and a light structure", () => {
    const meshes = scene.children as THREE.Mesh[];
    expect(meshes.length).toBeLessThanOrEqual(8);
    expect(meshes.reduce((n, m) => n + triangles(m.geometry), 0)).toBeLessThan(40_000);
  });

  it("keeps the apron's staff between the cage and the barrier", () => {
    for (const s of STAFF) {
      const outsideCage = Math.abs(s.x) > COURT.width / 2 + 0.5 || Math.abs(s.z) > COURT.length / 2 + 0.5;
      expect(outsideCage && Math.abs(s.x) < BARRIER.x && Math.abs(s.z) < BARRIER.z).toBe(true);
    }
  });

  it("shows the far score screen whole in the Player cam, however deep the play", () => {
    for (const z of [4, 7, 9.5]) {
      const cam = cameraAt(playerCamPose({ x: 0, z }, { x: 0, z }, 1));
      const top = new THREE.Vector3(0, SCREEN.y + SCREEN.h, -SCREEN.z).project(cam);
      expect(top.y).toBeLessThan(1);
    }
  });
});
