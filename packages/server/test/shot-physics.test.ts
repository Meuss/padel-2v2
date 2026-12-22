import { describe, expect, it } from "vitest";
import {
  BALL,
  SHOT,
  TICK_RATE,
  clampTarget,
  forecast,
  launchServe,
  launchShot,
  netHeightAt,
  type RallyShot,
  type Vec2,
  type Vec3,
} from "@padel/shared";
import { PhysicsWorld, type Contact } from "../src/world.js";

/** Several seconds of physics per test. */
const PHYSICS_TEST_MS = 15_000;

/** Strike the ball and step to its first contact: what it was, and its height over the net tape on the way. */
function strike(world: PhysicsWorld, from: Vec3, l: { vel: Vec3; spin?: Vec3; bounce?: number }) {
  world.placeBall(from, { x: 0, y: 0, z: 0 });
  world.strikeBall(l.vel, l.spin, l.bounce);
  let prev = world.ballPosition();
  let overNet: number | null = null;
  for (let i = 0; i < 5 * TICK_RATE; i++) {
    const first: Contact | undefined = world.step()[0];
    const p = world.ballPosition();
    if (prev.z * p.z <= 0 && overNet === null) overNet = (prev.y + p.y) / 2 - netHeightAt(p.x);
    if (first) return { kind: first.kind, pos: first.pos, overNet };
    prev = p;
  }
  throw new Error("the ball never touched anything");
}

const gap = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);

describe("Shots through the physics world", () => {
  const FROM: Record<RallyShot, Vec3[]> = {
    drive: [{ x: 0, y: 0.4, z: -9 }, { x: -4, y: 1.2, z: -6 }, { x: 3, y: 1, z: -2 }],
    lob: [{ x: 0, y: 0.4, z: -9 }, { x: 4, y: 1, z: -3 }],
    drop: [{ x: -3, y: 1, z: -6 }, { x: 2, y: 1.3, z: -2 }],
    smash: [{ x: 0, y: 2.2, z: -5.5 }, { x: 3, y: 2.7, z: -2 }],
  };

  it.each(["drive", "lob", "drop", "smash"] as const)("a perfect %s lands within 0.3 m of its target, over the net", async (kind) => {
    const world = await PhysicsWorld.create();
    for (const from of FROM[kind]) {
      for (const target of [{ x: -4, z: 8 }, { x: 0, z: 5 }, { x: 4.5, z: 1 }]) {
        const hit = strike(world, from, launchShot(kind, from, target, -1));
        expect(hit.kind).toBe("floor");
        expect(gap(hit.pos, clampTarget(kind, target, -1))).toBeLessThan(0.3);
        expect(hit.overNet!).toBeGreaterThan(BALL.radius);
      }
    }
  }, PHYSICS_TEST_MS);

  it("early and late Lobs from 9 m back land in the opponents' half, short and long", async () => {
    const world = await PhysicsWorld.create();
    const from = { x: 0, y: 0.5, z: -9 };
    const depth = (t: number) => {
      const hit = strike(world, from, launchShot("lob", from, { x: 0, z: 7 }, -1, t * SHOT.perfectWindowS));
      expect(hit.kind).toBe("floor");
      return hit.pos.z;
    };
    const [early, perfect, late] = [depth(2), depth(0), depth(-2)];
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(perfect);
    expect(late).toBeGreaterThan(perfect);
  }, PHYSICS_TEST_MS);

  it("a serve lands on its spot", async () => {
    const from = { x: 2, y: 1.47, z: -7.9 };
    const hit = strike(await PhysicsWorld.create(), from, { vel: launchServe(from, { x: -3, z: 5.5 }) });
    expect(hit.kind).toBe("floor");
    expect(gap(hit.pos, { x: -3, z: 5.5 })).toBeLessThan(0.3);
  }, PHYSICS_TEST_MS);

  it("a deep Drive comes off the back glass at a height and pace to play", async () => {
    const world = await PhysicsWorld.create();
    const from = { x: 0, y: 1, z: -7 };
    strike(world, from, launchShot("drive", from, { x: 1, z: 7.5 }, -1));
    let glass = false;
    let reached = 0; // furthest back toward the net at a playable height
    for (let i = 0; i < 2 * TICK_RATE; i++) {
      const contacts = world.step();
      if (contacts.some((c) => c.kind === "glass")) glass = true;
      else if (glass && contacts.some((c) => c.kind === "floor")) break;
      const p = world.ballPosition();
      if (glass && p.y > 0.4) reached = Math.max(reached, 10 - p.z);
    }
    expect(glass).toBe(true);
    expect(reached).toBeGreaterThan(1);
  }, PHYSICS_TEST_MS);

  it("the forecast follows the physics through a bounce and the glass", async () => {
    const world = await PhysicsWorld.create();
    for (const [kind, target] of [["drive", { x: 2, z: 7.5 }], ["lob", { x: -3, z: 7 }], ["drop", { x: 1, z: 2 }]] as const) {
      const from = { x: -1, y: 1, z: -6 };
      const l = launchShot(kind, from, target, -1);
      world.placeBall(from, { x: 0, y: 0, z: 0 });
      world.strikeBall(l.vel, l.spin, l.bounce);
      const path = forecast(world.ballMotion());
      expect(path.at(-1)!.bounces).toBe(2);
      let worst = 0;
      for (const s of path) {
        world.step();
        const p = world.ballPosition();
        worst = Math.max(worst, Math.hypot(p.x - s.pos.x, p.y - s.pos.y, p.z - s.pos.z));
      }
      expect(worst).toBeLessThan(0.5); // within a racket's width, seconds ahead
    }
  }, PHYSICS_TEST_MS);
});
