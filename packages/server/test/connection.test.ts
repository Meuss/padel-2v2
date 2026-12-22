import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, encode, type InputMsg } from "@padel/shared";
import { Connection } from "../src/connection.js";
import { Room } from "../src/room.js";
import { fakeClient, stepUntil } from "./fakes.js";

const JOIN = JSON.stringify({ t: "join", version: PROTOCOL_VERSION, name: "Ana" });
const INPUT: InputMsg = {
  t: "input", seq: 1, ts: 0, move: { x: 0, z: 1 }, aim: { x: 0, z: 1 }, target: { x: 0, z: 5 },
  shot: null, dash: false, view: 0, serve: false,
};

async function connect(room?: Room, id = "p1") {
  room ??= await Room.create({ seed: 2 });
  const c = fakeClient(id);
  return { room, c, conn: new Connection(room, c.client) };
}

beforeEach(() => vi.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe("what a socket sends", () => {
  it("is ignored unless it is a message object, before and after joining", async () => {
    const { room, c, conn } = await connect();
    const junk = ["null", "1", '"join"', "[]", "[null]", "{}", '{"t":null}', '{"t":"nope"}', "{", "", '{"t":"toString"}'];
    for (const text of junk) expect(() => conn.receive(text)).not.toThrow();
    conn.receive(JOIN, 60_000);
    expect(c.last("welcome")).toMatchObject({ role: "player", slot: "A1" });
    for (const text of [...junk, '{"t":"input"}', '{"t":"input","seq":1,"move":null}', '{"t":"react","id":{}}', '{"t":"botlevel"}']) {
      expect(() => conn.receive(text, 120_000)).not.toThrow();
    }
    for (let i = 0; i < 5; i++) room.step();
    expect(c.last("roster")!.players).toHaveLength(1);
  });

  it("never takes the room down, even when handling it fails", async () => {
    const { room, conn } = await connect();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    conn.receive(JOIN);
    vi.spyOn(room, "addBot").mockImplementation(() => {
      throw new Error("a bug");
    });
    expect(() => conn.receive('{"t":"addbot"}')).not.toThrow();
    expect(error).toHaveBeenCalledOnce();
  });

  it("of an input, only the known fields are kept", async () => {
    const { room, conn } = await connect();
    conn.receive(JOIN);
    conn.receive(JSON.stringify({ ...INPUT, move: { x: 0, z: 1, y: "x".repeat(500) }, junk: "x".repeat(500), shot: "smash", dash: "yes", ts: "now" }));
    const seat = [...(room as unknown as { slots: Map<string, { inputQueue: InputMsg[] }> }).slots.values()][0]!;
    expect(seat.inputQueue).toEqual([INPUT]);
  });

  it("other than inputs, is limited to a short burst and a few a second", async () => {
    const { room, conn } = await connect();
    conn.receive(JOIN, 0);
    const react = vi.spyOn(room, "react");
    for (let i = 0; i < 100; i++) conn.receive('{"t":"react","id":"gg"}', 0);
    expect(react.mock.calls.length).toBeGreaterThan(5);
    expect(react.mock.calls.length).toBeLessThan(15);
    react.mockClear();
    for (let i = 0; i < 100; i++) conn.receive('{"t":"react","id":"gg"}', 1000);
    expect(react.mock.calls.length).toBeGreaterThan(1);
    expect(react.mock.calls.length).toBeLessThan(6);
    // Inputs flow whatever else it sent.
    const input = vi.spyOn(room, "handleInput");
    for (let i = 0; i < 100; i++) conn.receive(encode({ ...INPUT, seq: i }), 1000);
    expect(input).toHaveBeenCalledTimes(100);
  });
});

describe("the Bots' level", () => {
  it("is broadcast only when it changes", async () => {
    const { room, c, conn } = await connect();
    conn.receive(JOIN);
    const rosters = () => c.messages().filter((m) => m.t === "roster").length;
    const n = rosters();
    expect(room.setBotLevel("p1", "club")).toBe(false);
    expect(rosters()).toBe(n);
    expect(room.setBotLevel("p1", "pro")).toBe(true);
    expect(rosters()).toBe(n + 1);
  });
});

describe("joining a full court to play", () => {
  it("says a Bot's Seat is coming, then gives it at the end of the point", async () => {
    const room = await Room.create({ seed: 2 });
    room.debugAddBots(4);
    const w = await connect(room, "w");
    w.conn.receive(JSON.stringify({ t: "join", version: PROTOCOL_VERSION, watch: true }));
    expect(w.c.last("welcome")).not.toHaveProperty("seatPending");
    expect(stepUntil(room, () => w.c.last("match")!.phase === "rally", 600)).not.toBeNull();
    const { c, conn } = await connect(room, "p");
    conn.receive(JOIN);
    expect(c.last("welcome")).toMatchObject({ role: "spectator", slot: null, seatPending: true });
    expect(stepUntil(room, () => c.last("welcome")!.role === "player", 60 * 60)).not.toBeNull();
    expect(c.last("welcome")).not.toHaveProperty("seatPending");
    expect(c.last("match")!.phase).not.toBe("rally");
  });
});
