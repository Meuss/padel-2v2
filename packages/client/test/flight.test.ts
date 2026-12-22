import { describe, expect, it } from "vitest";
import { COURT, TICK_DT, type Vec3 } from "@padel/shared";
import { PhysicsWorld } from "../../server/src/world.js";
import { Flight } from "../src/world/flight.js";

/** Typical balls: [what, from, velocity]. */
const BALLS: [string, Vec3, Vec3][] = [
  ["a Drive from the back", { x: 1, y: 1, z: -8 }, { x: 0.8, y: 4.2, z: 12 }],
  ["a crossing Drive", { x: -3, y: 0.8, z: -6 }, { x: 4, y: 4, z: 11 }],
  ["a Lob", { x: 2, y: 1.1, z: -7 }, { x: -0.8, y: 9.5, z: 7.8 }],
  ["a Smash", { x: 0, y: 2.6, z: -3 }, { x: 2, y: -1.2, z: 16 }],
  ["a Drop", { x: 0, y: 1, z: -4 }, { x: 0.5, y: 4.6, z: 5 }],
];

async function truth(pos: Vec3, vel: Vec3) {
  const world = await PhysicsWorld.create();
  world.placeBall(pos, vel);
  const out: { kind: string; t: number; pos: Vec3 }[] = [];
  for (let i = 1; i <= 180; i++) for (const c of world.step()) out.push({ kind: c.kind, t: i * TICK_DT, pos: c.pos });
  return out;
}

describe("Flight against the server's physics", () => {
  it.each(BALLS)("%s: first bounce within 15 cm and 30 ms", async (_name, pos, vel) => {
    const real = await truth(pos, vel);
    const f = new Flight();
    f.predict(pos, vel, 0);
    const b = real.find((c) => c.kind === "floor")!;
    expect(Math.hypot(f.bounce.x - b.pos.x, f.bounce.z - b.pos.z)).toBeLessThan(0.15);
    expect(Math.abs(f.bounce.t - b.t)).toBeLessThan(0.03);
  });

  it.each(BALLS)("%s: the wall and the second bounce within 60 cm", async (_name, pos, vel) => {
    const real = await truth(pos, vel);
    const f = new Flight();
    f.predict(pos, vel, 0);
    const first = real.findIndex((c) => c.kind === "floor");
    const after = real.slice(first + 1);
    const second = after.findIndex((c) => c.kind === "floor");
    const wall = after.slice(0, second < 0 ? undefined : second).find((c) => c.kind === "glass" || c.kind === "mesh");
    expect(f.wall.t >= 0).toBe(wall !== undefined);
    if (wall) expect(Math.hypot(f.wall.x - wall.pos.x, f.wall.y - wall.pos.y, f.wall.z - wall.pos.z)).toBeLessThan(0.3);
    if (second >= 0) {
      const s = after[second]!.pos;
      expect(Math.hypot(f.second.x - s.x, f.second.z - s.z)).toBeLessThan(0.6);
    }
  });
});

describe("Flight", () => {
  it("sees a ball that will not clear the net, and one that leaves over the cage", () => {
    const f = new Flight();
    f.predict({ x: 0, y: 0.6, z: -4 }, { x: 0, y: 0, z: 10 }, 0);
    expect(f.hitsNet).toBe(true);
    f.predict({ x: 0, y: 3, z: 2 }, { x: 0, y: 12, z: 15 }, 0);
    expect(f.leaves).toBe(true);
    expect(f.bounce.t).toBe(-1);
  });

  it("finds when the ball passes closest to the racket, and nothing out of reach", () => {
    const f = new Flight();
    f.predict({ x: 0, y: 1.2, z: -6 }, { x: 0, y: 3.6, z: 12 }, 0);
    const t = f.closest(0.5, 1, 4, 0, 2.8);
    expect(t).toBeGreaterThan(0.6);
    expect(t).toBeLessThan(1.4);
    const i = Math.round(t / TICK_DT);
    expect(Math.abs(f.path[i * 3 + 2]! - 4)).toBeLessThan(0.6);
    expect(f.closest(COURT.width, 1, 4, 0, 2.8)).toBe(-1);
    // Already past: no second chance on this path from here on.
    expect(f.closest(0.5, 1, 4, t + 0.2, 1)).toBe(-1);
  });
});
