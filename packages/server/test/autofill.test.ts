import { describe, expect, it } from "vitest";
import { TICK_MS } from "@padel/shared";
import { AUTO_FILL_MS, Room } from "../src/room.js";
import { fakeClient } from "./fakes.js";

/** A human in A1 of a room that fills itself with Bots. */
async function lone(autoFill = true) {
  const room = await Room.create({ seed: 1, autoFill });
  const p = fakeClient("p1");
  room.addClient(p.client);
  room.claimSlot("p1", "Ana");
  const wait = (ms: number) => {
    for (let i = 0; i < ms / TICK_MS; i++) room.step();
  };
  const bots = () => p.last("roster")!.players.filter((s) => s.isBot).length;
  return { room, p, wait, bots };
}

describe("straight into a match", () => {
  it("Bots fill the empty Seats once a human has waited a moment, and the match starts", async () => {
    const { room, p, wait, bots } = await lone();
    wait(AUTO_FILL_MS - 200);
    expect(bots()).toBe(0);
    wait(400);
    expect(bots()).toBe(3);
    expect(p.last("match")!.phase).toBe("serve");
    room.stop();
  });

  it("never happens without autoFill, nor for a Spectator alone", async () => {
    const plain = await lone(false);
    plain.wait(AUTO_FILL_MS + 1000);
    expect(plain.bots()).toBe(0);
    plain.room.stop();

    const room = await Room.create({ autoFill: true });
    const w = fakeClient("w");
    room.addClient(w.client);
    for (let i = 0; i < (AUTO_FILL_MS + 1000) / TICK_MS; i++) room.step();
    expect(w.last("roster")!.players).toEqual([]);
    room.stop();
  });

  it("removing the Bots keeps them away, until a player adds one", async () => {
    const { room, wait, bots } = await lone();
    wait(AUTO_FILL_MS + 200);
    expect(room.clearBots("p1")).toBe(true);
    wait(AUTO_FILL_MS * 2);
    expect(bots()).toBe(0);
    room.addBot("p1");
    expect(bots()).toBe(1);
    wait(AUTO_FILL_MS + 200);
    expect(bots()).toBe(3);
    room.stop();
  });

  it("a new match brings them back", async () => {
    const { room, wait, bots } = await lone();
    const q = fakeClient("p2");
    room.addClient(q.client);
    room.claimSlot("p2", "Ben");
    room.clearBots("p1"); // two humans, one a side
    wait(AUTO_FILL_MS + 200);
    expect(bots()).toBe(0);
    room.requestResetVote("p1");
    room.requestResetVote("p2");
    wait(AUTO_FILL_MS + 200);
    expect(bots()).toBe(2);
    room.stop();
  });

  it("a Seat freed mid-match is filled after the same wait", async () => {
    const { room, wait, bots } = await lone();
    const q = fakeClient("p2");
    room.addClient(q.client);
    room.claimSlot("p2", "Ben");
    wait(AUTO_FILL_MS + 200);
    expect(bots()).toBe(2);
    room.removeClient("p2");
    wait(AUTO_FILL_MS + 200);
    expect(bots()).toBe(3);
    room.stop();
  });
});
