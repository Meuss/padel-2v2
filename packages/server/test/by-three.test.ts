import { describe, expect, it } from "vitest";
import { leftCage, launchShot } from "@padel/shared";
import { PhysicsWorld } from "../src/world.js";

/** Share of perfect Smashes, over a spread of contacts and targets, that bounce in and leave the Cage. */
async function byThreeShare(depth: number, hot: boolean): Promise<number> {
  const world = await PhysicsWorld.create();
  let out = 0;
  let n = 0;
  for (const y of [2.2, 2.6])
    for (const x of [-3, 0, 3])
      for (const tx of [-4, -1.4, 1.4, 4])
        for (const tz of [2, 4, 6, 8]) {
          const from = { x, y, z: -depth };
          const { vel, spin, bounce } = launchShot("smash", from, { x: tx, z: tz }, -1, 0, hot);
          world.placeBall(from, vel);
          world.strikeBall(vel, spin, bounce);
          let bounces = 0;
          for (let i = 0; i < 200 && bounces < 2; i++) {
            bounces += world.step().filter((c) => c.kind === "floor").length;
            if (bounces === 1 && leftCage(world.ballPosition())) {
              out++;
              break;
            }
          }
          n++;
        }
  return out / n;
}

describe("by three", () => {
  it("is for a hot Smash from up the court: an ordinary one seldom leaves the Cage", async () => {
    const plain = await byThreeShare(3, false);
    const hot = await byThreeShare(3, true);
    expect(plain).toBeLessThan(0.15);
    expect(hot).toBeGreaterThan(3 * plain);
    expect(hot).toBeLessThan(0.6); // where it is aimed still decides
  });

  it("is seldom on from the back of the Smash's range, even hot", async () => {
    expect(await byThreeShare(5.8, true)).toBeLessThan(0.3);
  });
});
