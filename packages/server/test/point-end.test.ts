import { describe, expect, it } from "vitest";
import { MATCH, REPLAY_TAIL_MS, TICK_MS, isNotable, leftCage, type SnapshotMsg } from "@padel/shared";
import { Room } from "../src/room.js";
import { fakeClient, sendInput, stepUntil } from "./fakes.js";

const ticks = (ms: number) => Math.round(ms / TICK_MS);

/** Two humans (p1 in A1 serves, p2 in B1) in a rally just under way. */
async function rally() {
  const room = await Room.create({ seed: 5 });
  const p1 = fakeClient("p1");
  const p2 = fakeClient("p2");
  for (const c of [p1, p2]) {
    room.addClient(c.client);
    room.claimSlot(c.client.id, c.client.id);
  }
  room.step();
  sendInput(room, "p1", { serve: true });
  for (let i = 0; i < ticks(400); i++) room.step();
  sendInput(room, "p1", { shot: "drive", target: { x: 2, z: 5 } });
  const match = () => p1.last("match")!;
  expect(stepUntil(room, () => match().phase === "rally", 5)).not.toBeNull();
  const ball = () => p1.last("snapshot")!.ball.pos;
  return { room, p1, p2, match, ball };
}

describe("the ball once the point is over", () => {
  it("by three is seen flying out of the Cage and landing, not brought back", async () => {
    const { room, p1, match, ball } = await rally();
    // Bounced in, and on its way over the side fence.
    expect(stepUntil(room, () => p1.messages().some((m) => m.t === "snapshot" && m.contacts?.some((c) => c.surface === "floor")), 200)).not.toBeNull();
    room.debugPlaceBall({ x: 4.5, y: 4.2, z: 2 }, { x: 9, y: 2, z: 3 });
    expect(stepUntil(room, () => match().phase === "between", 60)).not.toBeNull();
    const from = p1.messages().length;
    for (let i = 0; i < ticks(REPLAY_TAIL_MS); i++) room.step();
    const seen = p1.messages().slice(from).filter((m): m is SnapshotMsg => m.t === "snapshot");
    expect(seen.length).toBeGreaterThan(12);
    for (const s of seen) expect(leftCage(s.ball.pos) || Math.abs(s.ball.pos.x) > 5).toBe(true);
    // There is ground out there.
    for (let i = 0; i < ticks(MATCH.betweenPointMs - REPLAY_TAIL_MS) - 2; i++) {
      room.step();
      expect(ball().y).toBeGreaterThan(0);
    }
    expect(stepUntil(room, () => match().phase === "serve", 10)).not.toBeNull();
    room.stop();
  });

  it("rolls on after a ball into the net, and nobody can play it", async () => {
    const { room, p2, match, ball } = await rally();
    room.debugPlaceBall({ x: 4, y: 0.5, z: -3 }, { x: 0, y: 0, z: 12 });
    expect(stepUntil(room, () => match().phase === "between", 200)).not.toBeNull();
    const score = match().pointB + match().pointA;
    const at = { ...ball() };
    for (let i = 0; i < 20; i++) room.step();
    expect(ball().x).toBeGreaterThan(2); // no jump to mid-court
    expect(Math.hypot(ball().x - at.x, ball().z - at.z)).toBeLessThan(2.5);
    room.debugPlaceBall({ x: -2, y: 1, z: 5 }, { x: 0, y: 0, z: 0 });
    const n = p2.messages().length;
    sendInput(room, "p2", { shot: "drive" });
    for (let i = 0; i < 20; i++) room.step();
    expect(p2.messages().slice(n).some((m) => m.t === "snapshot" && m.shots)).toBe(false);
    expect(match().pointB + match().pointA).toBe(score);
    room.stop();
  });
});

describe("skipping a replay", () => {
  it("lets the Bot serve after a short breath, instead of waiting for a replay nobody watches", async () => {
    const run = async (skip: boolean) => {
      const room = await Room.create({ seed: 4 });
      const p = fakeClient("p1");
      room.addClient(p.client);
      room.debugAddBots(3);
      room.claimSlot("p1", "Ana"); // B2: never serves here before a notable point
      const match = () => p.last("match")!;
      const notable = () => match().phase === "between" && isNotable({ shots: 0, tag: match().pointTag, hot: false, goldenPoint: false, matchPoint: false });
      expect(stepUntil(room, notable, 60 * 60 * 10)).not.toBeNull();
      stepUntil(room, () => match().phase === "serve", 200);
      if (match().serverSlot === "B2") throw new Error("pick another seed: a Bot must serve");
      const from = room.serverTime;
      if (skip) expect(room.skipReplay("p1")).toBe(true);
      expect(stepUntil(room, () => match().tossing, 60 * 12)).not.toBeNull();
      room.stop();
      return room.serverTime - from;
    };
    expect(await run(false)).toBeGreaterThan(1500);
    const skipped = await run(true);
    expect(skipped).toBeGreaterThan(400);
    expect(skipped).toBeLessThan(1000);
  }, 60_000);
});

describe("between points", () => {
  it("Bots walk to where the next point starts, so nobody pops into place", async () => {
    const room = await Room.create({ seed: 9 });
    const w = fakeClient("w");
    room.addClient(w.client);
    room.debugAddBots(4);
    let setups = 0;
    let jumps = 0;
    let prev: SnapshotMsg | null = null;
    let side = 0;
    let justSet = false;
    let read = 0;
    for (let i = 0; i < 60 * 180; i++) {
      room.step();
      const all = w.messages();
      for (; read < all.length; read++) {
        const m = all[read]!;
        if (m.t === "match" && m.phase === "serve" && !m.tossing) {
          // Changing ends is a walk around the net: that one is cut.
          justSet = m.sideA === side;
          if (justSet) setups++;
          side = m.sideA;
        }
        if (m.t !== "snapshot") continue;
        for (const p of (justSet && prev?.players) || []) {
          const now = m.players.find((q) => q.slot === p.slot)!;
          if (Math.hypot(now.pos.x - p.pos.x, now.pos.z - p.pos.z) > 0.4) jumps++;
        }
        prev = m;
        justSet = false;
      }
    }
    room.stop();
    expect(setups).toBeGreaterThan(8);
    expect(jumps / (setups * 4)).toBeLessThan(0.05);
  }, 60_000);
});
