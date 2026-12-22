import { describe, expect, it } from "vitest";
import { NOTABLE_RALLY_SHOTS, TICK_MS, TOSS, launchServe, launchShot, type ShotKind, type Vec2, type Vec3 } from "@padel/shared";
import { MatchEngine } from "../src/match.js";
import { MatchStatsTracker } from "../src/stats.js";
import { PhysicsWorld } from "../src/world.js";

/** A few seconds of physics per test. */
const PHYSICS_TEST_MS = 15_000;
const APEX_MS = (TOSS.vy / 9.81) * 1000;

/** A1 has served; then `hits` alternate from B1, the last one of `kind`. Returns the engine and the time. */
function rally(hits: number, kind: ShotKind) {
  const engine = new MatchEngine();
  engine.setRoster([{ slot: "A1", team: "A" }, { slot: "B1", team: "B" }], 0);
  engine.startToss("A1", 0);
  engine.strikeServe("A1", APEX_MS, { x: 2, z: 3 });
  let now = APEX_MS;
  for (let i = 0; i < hits; i++) {
    now += 500;
    const team = i % 2 === 0 ? "B" : "A";
    expect(engine.hit(`${team}1`, team, now, i === hits - 1 ? kind : "drive")).toBe(true);
  }
  return { engine, now };
}

/** Let the last hit's ball fly until the point ends. */
async function finish({ engine, now }: ReturnType<typeof rally>, pos: Vec3, vel: Vec3) {
  const world = await PhysicsWorld.create();
  world.placeBall(pos, vel);
  for (let i = 0; i < 600 && engine.phase === "rally"; i++) {
    now += TICK_MS;
    const contacts = world.step();
    engine.tick(now, world.ballPosition(), world.ballSpeed(), contacts);
  }
  return engine.toMessage();
}

/** B1 (side +1) strikes from `from` at `target`, perfectly. */
const bShot = (kind: "drive" | "drop" | "smash", from: Vec3, target: Vec2) => launchShot(kind, from, target, 1).vel;

describe("what made the point special", () => {
  it("by three: a Smash that lands in and leaves the cage wins the point", async () => {
    const from = { x: 0, y: 2.8, z: 1.2 };
    const m = await finish(rally(1, "smash"), from, bShot("smash", from, { x: 0, z: -1.8 }));
    expect(m).toMatchObject({ eventTeam: "B", pointTag: "byThree", reason: "BY THREE — SMASHED OUT OF THE CAGE" });
  }, PHYSICS_TEST_MS);

  it("by three is special: the same Smash from the back of its range stays in the cage", async () => {
    const from = { x: 0, y: 2.3, z: 5 };
    const m = await finish(rally(1, "smash"), from, bShot("smash", from, { x: 0, z: -6 }));
    expect(m).toMatchObject({ eventTeam: "B", pointTag: "smash" });
  }, PHYSICS_TEST_MS);

  it("any other Shot that hops out is a plain winner, not by three", async () => {
    const m = await finish(rally(1, "drive"), { x: 0, y: 2, z: -6 }, { x: 0, y: -12, z: -6 });
    expect(m).toMatchObject({ eventTeam: "B", pointTag: null, reason: "OUT OFF THE BOUNCE" });
  }, PHYSICS_TEST_MS);

  it("a Smash straight over the cage loses the point and tags nothing", async () => {
    const m = await finish(rally(1, "smash"), { x: 0, y: 3, z: 2 }, { x: 0, y: 8, z: -20 });
    expect(m).toMatchObject({ eventTeam: "A", pointTag: null, reason: "OUT — OVER THE CAGE" });
  }, PHYSICS_TEST_MS);

  it("an untouched serve is an ace, an unreturned Drop is a drop", async () => {
    const serve = { x: -2.5, y: 1.4, z: -9 };
    const ace = await finish(rally(0, "serve"), serve, launchServe(serve, { x: 2.5, z: 5 }));
    expect(ace).toMatchObject({ eventTeam: "A", pointTag: "ace" });
    const from = { x: 0, y: 1, z: 3 };
    const drop = await finish(rally(1, "drop"), from, bShot("drop", from, { x: 1, z: -1.5 }));
    expect(drop).toMatchObject({ eventTeam: "B", pointTag: "drop" });
  }, PHYSICS_TEST_MS);

  it(`a Rally of ${NOTABLE_RALLY_SHOTS} Shots, the serve included, is long however it ends`, async () => {
    const intoNet = [{ x: 0, y: 0.5, z: 2 }, { x: 0, y: 0, z: -10 }] as const;
    // An odd number of hits after the serve ends with B's, from B's side.
    expect(NOTABLE_RALLY_SHOTS % 2).toBe(0);
    expect((await finish(rally(NOTABLE_RALLY_SHOTS - 1, "drive"), ...intoNet)).pointTag).toBe("longRally");
    expect((await finish(rally(NOTABLE_RALLY_SHOTS - 3, "drive"), ...intoNet)).pointTag).toBeNull();
  }, PHYSICS_TEST_MS);
});

describe("the fastest Shot", () => {
  it("is each team's quickest, in whole km/h", () => {
    const stats = new MatchStatsTracker(0);
    stats.shot("A", { kind: "serve", timing: "perfect", speed: 16 });
    stats.shot("A", { kind: "smash", timing: "late", speed: 27.03 });
    stats.shot("A", { kind: "lob", timing: "perfect", speed: 11 });
    expect(stats.snapshot(0).A.fastestKmh).toBe(97);
    expect(stats.snapshot(0).B.fastestKmh).toBe(0);
  });
});
