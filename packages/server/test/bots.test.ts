import { describe, expect, it } from "vitest";
import {
  BOT,
  BOT_LEVELS,
  BOT_SKILL,
  COURT,
  forecast,
  launchShot,
  type BotLevel,
  type BotSkill,
  type Vec2,
  type Vec3,
} from "@padel/shared";
import { chooseShot, gaussian, meetBall } from "../src/bots.js";
import { mulberry32 } from "../src/rng.js";
import { Room } from "../src/room.js";
import { fakeClient } from "./fakes.js";

describe("bot control", () => {
  it("only seated players can add or clear bots", async () => {
    const room = await Room.create();
    const player = fakeClient("p1");
    const watcher = fakeClient("w1");
    room.addClient(player.client);
    room.claimSlot("p1", "Ana");
    room.addClient(watcher.client); // connected, never seated

    expect(room.addBot("w1")).toBe(false);
    expect(player.last("roster")?.players).toHaveLength(1);

    expect(room.addBot("p1")).toBe(true);
    expect(player.last("roster")?.players).toHaveLength(2);

    expect(room.clearBots("w1")).toBe(false);
    expect(player.last("roster")?.players).toHaveLength(2);

    expect(room.clearBots("p1")).toBe(true);
    expect(player.last("roster")?.players).toHaveLength(1);
    room.stop();
  });

  it("refuses a bot when every seat is taken", async () => {
    const room = await Room.create();
    const p = fakeClient("p1");
    room.addClient(p.client);
    room.claimSlot("p1", "Ana");
    expect(room.addBot("p1")).toBe(true);
    expect(room.addBot("p1")).toBe(true);
    expect(room.addBot("p1")).toBe(true);
    expect(room.addBot("p1")).toBe(false);
    room.stop();
  });
});

/** A Runner standing at (x, z), dash ready. */
const runner = (x: number, z: number) => ({ pos: { x, z }, dashCd: 0, side: (z < 0 ? -1 : 1) as -1 | 1 });
/** The forecast of a Shot from (0, 1, -7) at the far half. */
const pathOf = (kind: "drive" | "lob" | "drop", target: Vec2) => {
  const from = { x: 0, y: 1, z: -7 };
  const l = launchShot(kind, from, target, -1);
  return forecast({ pos: from, vel: l.vel, spin: l.spin, bounce: l.bounce });
};

describe("meetBall: where a player can meet the ball", () => {
  const legs = { speed: 1, dashes: true };

  it("finds a comfortable place for a ball nearby, and none for one out of range", () => {
    const path = pathOf("drive", { x: 2, z: 7 });
    const near = meetBall(runner(2.5, 7.6), path, 0.2, legs, false)!;
    expect(near.stretch).toBe(0);
    expect(near.needsDash).toBe(false);
    expect(near.ball.z).toBeGreaterThan(0);
    // The other corner, with nearly all of the flight gone.
    expect(meetBall(runner(-4.4, 0.6), path, path.at(-1)!.t - 0.25, legs, false)).toBeNull();
  });

  it("lets a deep ball come off the back glass", () => {
    const m = meetBall(runner(1, 7.6), pathOf("drive", { x: 1, z: 7.5 }), 0.2, legs, false)!;
    const path = pathOf("drive", { x: 1, z: 7.5 });
    expect(path.find((s) => s.t === m.t)!.offWall).toBe(true);
  });

  it("only takes a serve after its bounce", () => {
    const path = pathOf("drive", { x: 2, z: 5 });
    const at = (serve: boolean) => path.find((s) => s.t === meetBall(runner(2, 3), path, 0, legs, serve)?.t);
    expect(at(true)!.bounces).toBe(1);
    expect(at(false)!.bounces).toBe(0); // in a Rally the same ball is a volley
  });

  it("a slower player, or one without a dash, reaches fewer balls", () => {
    const path = pathOf("drop", { x: 3, z: 1.5 });
    const reach = (skill: { speed: number; dashes: boolean }) => {
      let far = 0;
      for (let z = 1.5; z < 9; z += 0.25) if (meetBall(runner(-1, z), path, 0.5, skill, false)) far = z;
      return far;
    };
    const slow = reach({ speed: 0.7, dashes: false });
    const quick = reach({ speed: 1, dashes: false });
    expect(slow).toBeGreaterThan(0);
    expect(quick).toBeGreaterThan(slow);
    expect(reach({ speed: 1, dashes: true })).toBeGreaterThan(quick);
  });

  it("a well-timed Drop dies before a pair pushed back can run to it; a mistimed one sits up for them", () => {
    const from = { x: -1, y: 1.1, z: -2 };
    const { reactionS, ...club } = BOT_SKILL.club;
    const answer = (timing: number, z: number, dashes: boolean) => {
      const l = launchShot("drop", from, { x: 3.4, z: 1.2 }, -1, timing);
      const path = forecast({ pos: from, vel: l.vel, spin: l.spin, bounce: l.bounce });
      return meetBall(runner(2.5, z), path, reactionS, { ...club, dashes }, false);
    };
    expect(answer(0, BOT.backZ, false)).toBeNull();
    // Even a perfect one is no use against a player who is already up.
    expect(answer(0, 4, false)).not.toBeNull();
    const poor = answer(0.24, BOT.backZ, false)!;
    expect(poor.stretch).toBe(0);
    expect(poor.ball.y).toBeGreaterThan(0.6);
  });
});

describe("chooseShot", () => {
  const me = { team: "A" as const, side: -1 as const };
  const facing = (...at: [number, number][]) => at.map(([x, z]) => ({ team: "B" as const, pos: { x, z } }));
  const craft = { craft: 1, margin: 1, dropChance: 0.5 };
  /** What a crafty Bot does over many rolls. */
  const choices = (ball: Vec3, seats: ReturnType<typeof facing>, stretch = 0) => {
    const rng = mulberry32(3);
    return Array.from({ length: 200 }, () => chooseShot(me, ball, seats, stretch, craft, rng));
  };

  it("always aims into the opponents' half, inside the walls", () => {
    for (const ball of [{ x: 0, y: 1, z: -8 }, { x: -4, y: 2.6, z: -2 }, { x: 3, y: 0.5, z: -4 }])
      for (const seats of [facing([-2, 3], [2, 3]), facing([-2, 8], [2, 8]), facing()])
        for (const c of choices(ball, seats)) {
          expect(c.target.z).toBeGreaterThan(0);
          expect(c.target.z).toBeLessThan(COURT.length / 2);
          expect(Math.abs(c.target.x)).toBeLessThan(COURT.width / 2);
        }
  });

  it("Lobs at full stretch, and often over a pair at the net", () => {
    const ball = { x: 0, y: 1, z: -8 };
    expect(choices(ball, facing([-2, 8], [2, 8]), 0.9).every((c) => c.shot === "lob")).toBe(true);
    const lobs = (seats: ReturnType<typeof facing>) => choices(ball, seats).filter((c) => c.shot === "lob").length;
    expect(lobs(facing([-2, 3], [2, 3]))).toBeGreaterThan(2 * lobs(facing([-2, 8], [2, 8])));
  });

  it("Drops only at a pair pushed back, from up the court", () => {
    const drops = (z: number, seats: ReturnType<typeof facing>) =>
      choices({ x: 0, y: 1, z }, seats).filter((c) => c.shot === "drop").length;
    expect(drops(-3, facing([-2, 8], [2, 8]))).toBeGreaterThan(20);
    expect(drops(-3, facing([-2, 3], [2, 3]))).toBe(0);
    expect(drops(-8, facing([-2, 8], [2, 8]))).toBe(0);
  });

  it("finds the open side", () => {
    const smashes = choices({ x: 0, y: 2.3, z: -4 }, facing([3, 6], [2, 7]));
    expect(smashes.every((c) => c.target.x < 0)).toBe(true);
  });
});

describe("the Bots' level", () => {
  it("is set by a seated human only, to a level that exists, and is in the roster", async () => {
    const room = await Room.create();
    const player = fakeClient("p1");
    const watcher = fakeClient("w1");
    room.addClient(player.client);
    room.claimSlot("p1", "Ana");
    room.addClient(watcher.client);
    const level = () => watcher.last("roster")!.botLevel;
    expect(level()).toBe("club");
    expect(room.setBotLevel("w1", "pro")).toBe(false);
    expect(room.setBotLevel("p1", "legend" as BotLevel)).toBe(false);
    expect(level()).toBe("club");
    expect(room.setBotLevel("p1", "rookie")).toBe(true);
    expect(level()).toBe("rookie");
    room.stop();
  });

  it("each level reads sooner, times better and aims truer than the one below", () => {
    const [rookie, club, pro] = BOT_LEVELS.map((l) => BOT_SKILL[l]) as [BotSkill, BotSkill, BotSkill];
    for (const [a, b] of [[rookie, club], [club, pro]] as const) {
      expect(b.reactionS).toBeLessThan(a.reactionS);
      expect(b.timingSd).toBeLessThan(a.timingSd);
      expect(b.aimSd).toBeLessThan(a.aimSd);
      expect(b.craft).toBeGreaterThan(a.craft);
    }
  });

  it("gaussian has mean 0 and standard deviation 1", () => {
    const rng = mulberry32(1);
    const v = Array.from({ length: 5000 }, () => gaussian(rng));
    const mean = v.reduce((a, b) => a + b) / v.length;
    expect(mean).toBeCloseTo(0, 1);
    expect(Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length)).toBeCloseTo(1, 1);
  });
});
