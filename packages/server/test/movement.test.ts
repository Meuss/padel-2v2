import { describe, expect, it } from "vitest";
import { PLAYER, TICK_DT, standing, stepPlayer, type InputMsg, type Vec2 } from "@padel/shared";
import { INPUT_SURPLUS_KEEP, Room, STALL_TICKS } from "../src/room.js";
import { fakeClient } from "./fakes.js";

function input(seq: number, move: Vec2): InputMsg {
  return { t: "input", seq, ts: 0, move, aim: { x: 0, z: 1 }, target: { x: 0, z: 6 }, shot: null, dash: false, view: 0, serve: false };
}

/** A1's z after `n` inputs of running forward from its home spot. */
function forwardZ(n: number): number {
  let m = standing({ x: -2.5, z: -5 });
  for (let i = 0; i < n; i++) m = stepPlayer(m, { x: 0, z: 1 }, -1, TICK_DT);
  return m.pos.z;
}

async function seatedRoom() {
  const room = await Room.create();
  const p = fakeClient("p1");
  room.addClient(p.client);
  room.claimSlot("p1", "Ana"); // seat A1: defends z<0, starts at (-2.5, -5)
  const me = () => p.last("snapshot")!.players.find((s) => s.slot === "A1")!;
  return { room, p, me };
}

// Positions are read off a snapshot, which rounds them: compared to the millimetre.
describe("server input queue", () => {
  it("applies one queued input per tick and acks its seq", async () => {
    const { room, me } = await seatedRoom();
    for (let seq = 1; seq <= 3; seq++) room.handleInput("p1", input(seq, { x: 0, z: 1 }));
    room.step();
    room.step();
    room.step(); // a snapshot goes out every 3rd tick
    expect(me().ack).toBe(3);
    expect(me().pos.z).toBeCloseTo(forwardZ(3), 3);
    room.stop();
  });

  it("does not move when no input is queued", async () => {
    const { room, me } = await seatedRoom();
    room.handleInput("p1", input(1, { x: 0, z: 1 }));
    for (let i = 0; i < 3; i++) room.step(); // short of a stall: the late input is waited for
    expect(me().ack).toBe(1);
    expect(me().pos.z).toBeCloseTo(forwardZ(1), 3);
    room.stop();
  });

  it("caps the queue so a flood cannot build up lag", async () => {
    const { room, me } = await seatedRoom();
    for (let seq = 1; seq <= 20; seq++) room.handleInput("p1", input(seq, { x: 0, z: 1 }));
    // The eight kept inputs drain two at a time: read them before the queue has been dry for a stall.
    for (let i = 0; i < 9; i++) room.step();
    expect(me().ack).toBe(20);
    expect(me().pos.z).toBeCloseTo(forwardZ(8), 3);
    room.stop();
  });

  it("ignores input from a connection without a seat", async () => {
    const { room, p, me } = await seatedRoom();
    const w = fakeClient("w1");
    room.addClient(w.client);
    room.handleInput("w1", input(1, { x: 1, z: 1 }));
    room.step();
    room.step();
    room.step();
    expect(me().ack).toBeUndefined();
    expect(p.last("snapshot")!.players).toHaveLength(1);
    room.stop();
  });

  it("drains a backed-up queue and applies every input exactly once", async () => {
    const { room, me } = await seatedRoom();
    for (let seq = 1; seq <= 6; seq++) room.handleInput("p1", input(seq, { x: 0, z: 1 }));
    for (let i = 0; i < 6; i++) room.step(); // two inputs per tick while the queue is > 2
    expect(me().ack).toBe(6);
    expect(me().pos.z).toBeCloseTo(forwardZ(6), 3);
    room.stop();
  });

  it("cannot exceed one step per tick on average by flooding inputs", async () => {
    const { room, me } = await seatedRoom();
    let seq = 0;
    for (let i = 0; i < 60; i++) {
      for (let k = 0; k < 4; k++) room.handleInput("p1", input(++seq, { x: 0, z: 1 }));
      room.step();
    }
    const moved = me().pos.z - -5; // 60 steps: a snapshot went out on the last tick
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThanOrEqual((60 + 3) * PLAYER.speed * TICK_DT + 1e-6);
    room.stop();
  });

  it("keeps the queue bounded when the client sends one input per tick", async () => {
    const { room, me } = await seatedRoom();
    let seq = 0;
    for (let i = 1; i <= 300; i++) {
      room.handleInput("p1", input(++seq, { x: 1, z: 0 }));
      room.step();
      if (i % 3 === 0) expect(seq - me().ack!).toBeLessThanOrEqual(3);
    }
    room.stop();
  });

  it("drops the stale input surplus after a stall, keeping the newest inputs", async () => {
    const { room } = await seatedRoom();
    const a1 = (room as unknown as { slots: Map<string, { inputQueue: InputMsg[]; ack: number | undefined }> }).slots.get(
      "A1",
    )!;
    for (let i = 0; i < STALL_TICKS; i++) room.step(); // stall: nothing arrives for STALL_TICKS ticks
    for (let seq = 1; seq <= 9; seq++) room.handleInput("p1", input(seq, { x: 0, z: 1 }));
    room.step();
    expect(a1.inputQueue.length).toBeLessThanOrEqual(INPUT_SURPLUS_KEEP + 1);
    // The newest inputs survive: ack is the last one applied, the rest are still queued in order.
    expect(a1.ack).toBe(9 - a1.inputQueue.length);
    expect(a1.inputQueue.at(-1)?.seq ?? a1.ack).toBe(9); // the newest input survives the drop
    expect(a1.inputQueue.map((m) => m.seq)).toEqual(
      Array.from({ length: a1.inputQueue.length }, (_, i) => a1.ack! + 1 + i),
    );
    room.stop();
  });

  it("absorbs a gap shorter than a stall by draining, without dropping any input", async () => {
    const { room, me } = await seatedRoom();
    const a1 = (room as unknown as { slots: Map<string, { inputQueue: InputMsg[] }> }).slots.get("A1")!;
    for (let i = 0; i < STALL_TICKS - 1; i++) room.step(); // jitter: a gap just short of a stall
    const n = STALL_TICKS - 1;
    for (let seq = 1; seq <= n; seq++) room.handleInput("p1", input(seq, { x: 0, z: 1 }));
    for (let i = 0; i < n; i++) room.step();
    expect(a1.inputQueue).toEqual([]);
    expect(me().ack).toBe(n);
    expect(me().pos.z).toBeCloseTo(forwardZ(n), 3); // every input applied once
    room.stop();
  });

  it("drops inputs whose seq is not a non-negative safe integer", async () => {
    const { room, p, me } = await seatedRoom();
    const bad: unknown[] = [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "7", { evil: true }, null];
    for (const seq of bad) room.handleInput("p1", { ...input(1, { x: 0, z: 1 }), seq: seq as number });
    room.step();
    room.step();
    room.step();
    expect(me().ack).toBeUndefined();
    expect(me().pos).toEqual({ x: -2.5, y: 0, z: -5 });
    expect(p.messages().some((m) => m.t === "snapshot" && m.players.some((s) => s.ack !== undefined))).toBe(false);

    room.handleInput("p1", input(0, { x: 0, z: 1 }));
    room.step();
    room.step();
    room.step();
    expect(me().ack).toBe(0);
    room.stop();
  });

  it("drops inputs whose move, aim, target or view is not a finite number", async () => {
    const { room, p, me } = await seatedRoom();
    const bad: InputMsg[] = [
      { ...input(1, { x: Number.NaN, z: 1 }) },
      { ...input(2, { x: 0, z: Number.POSITIVE_INFINITY }) },
      { ...input(3, { x: 0, z: 1 }), aim: { x: Number.NaN, z: 1 } },
      { ...input(4, { x: 0, z: 1 }), view: Number.NaN, shot: "drive" },
      // A hostile client can send anything that parses as JSON.
      { ...input(5, { x: 0, z: 1 }), aim: null as unknown as Vec2 },
      { ...input(6, { x: 0, z: 1 }), view: "soon" as unknown as number },
      { ...input(7, { x: 0, z: 1 }), target: { x: 0, z: Number.NaN } },
      { ...input(8, { x: 0, z: 1 }), target: undefined as unknown as Vec2 },
    ];
    for (const b of bad) room.handleInput("p1", b);
    room.step();
    room.step();
    room.step();
    expect(me().ack).toBeUndefined();
    expect(me().pos).toEqual({ x: -2.5, y: 0, z: -5 });
    expect(p.last("snapshot")!.shots).toBeUndefined();

    room.handleInput("p1", input(9, { x: 0, z: 1 }));
    room.step();
    room.step();
    room.step();
    expect(me().ack).toBe(9);
    room.stop();
  });

  it("brakes a player whose inputs stop arriving, instead of freezing them at speed", async () => {
    const { room, me } = await seatedRoom();
    for (let seq = 1; seq <= 8; seq++) {
      room.handleInput("p1", input(seq, { x: 0, z: 1 }));
      room.step();
    }
    room.step(); // tick 9: a snapshot
    expect(me().vel.z).toBeCloseTo(PLAYER.speed);
    for (let i = 0; i < 18; i++) room.step();
    expect(me().vel).toEqual({ x: 0, z: 0 });
    room.stop();
  });

  it("a dash moves the player further, only on the tick it is asked for, and reports its recharge", async () => {
    const { room, me } = await seatedRoom();
    for (let seq = 1; seq <= 12; seq++) {
      // Anything but `true` is not a dash.
      const dash = seq === 1 ? true : ("yes" as unknown as boolean);
      room.handleInput("p1", { ...input(seq, { x: 0, z: 1 }), dash });
      room.step();
    }
    expect(me().pos.z).toBeGreaterThan(forwardZ(12) + 0.8);
    expect(me().dash).toBeGreaterThan(0);
    expect(me().dashCd).toBeGreaterThan(1.9);
    room.stop();
  });
});
