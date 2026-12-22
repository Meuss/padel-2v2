import * as THREE from "three";
import { beforeAll, describe, expect, it } from "vitest";
import { HEAT, TICK_MS, type MatchMsg, type ServerMessage } from "@padel/shared";
import { Room } from "../../server/src/room.js";
import { fakeClient } from "../../server/test/fakes.js";
import { EventQueue } from "../src/events.js";
import { InterpBuffer } from "../src/interp.js";
import { ReplayController } from "../src/replay/controller.js";
import { ByThreeCue } from "../src/world/bythree.js";
import { Feedback, exitPoint } from "../src/world/feedback.js";

/** Physics and a whole replay. */
const TEST_MS = 20_000;

/** What a Room sends while a real Smash by three is struck, with the server time each message left at. */
let sent: { at: number; m: ServerMessage }[] = [];

beforeAll(async () => {
  const room = await Room.create({ seed: 3 });
  const watcher = fakeClient("watcher");
  room.addClient(watcher.client);
  room.debugAddBots(4);
  // The Room's own insides, to set up the Smash; it is struck, flown and judged by the Room.
  const inside = room as unknown as {
    match: { phase: string };
    bots: { update: () => void };
    lastShot: { team: string } | null;
    slots: Map<string, { team: string; side: number; heat: number; pos: { x: number; z: number }; input: unknown; shotRequested: string | null }>;
  };
  let seen = 0;
  const step = () => {
    room.step();
    for (const m of watcher.messages().slice(seen)) sent.push({ at: room.serverTime, m });
    seen = watcher.messages().length;
  };
  // Play on until someone has returned the serve.
  let shots = 0;
  for (let i = 0; i < 6000 && !(inside.match.phase === "rally" && shots >= 2); i++) {
    const n = sent.length;
    step();
    for (const { m } of sent.slice(n)) if (m.t === "snapshot") for (const s of m.shots ?? []) shots = s.kind === "serve" ? 1 : shots + 1;
  }
  inside.bots.update = () => {};
  const team = inside.lastShot!.team === "A" ? "B" : "A";
  const p = inside.slots.get(`${team}1`)!;
  for (const other of inside.slots.values()) other.input = null;
  const { side } = p;
  p.pos = { x: 0, z: side * 1.2 };
  p.heat = HEAT.max;
  p.input = { move: { x: 0, z: 0 }, aim: { x: 0, z: -side }, target: { x: 0, z: -side * 1.8 }, dash: false };
  room.debugPlaceBall({ x: 0, y: 2.8, z: side * 1.2 }, { x: 0, y: 0, z: 0 });
  p.shotRequested = "drive";
  for (let i = 0; i < 9000 / TICK_MS; i++) step();
}, TEST_MS);

/** The page's frame loop, as far as a by-three goes. */
function watch(opts: { cue: boolean; frameMs?: number; drop?: (m: ServerMessage) => boolean }) {
  const interp = new InterpBuffer();
  const events = new EventQueue();
  const feedback = new Feedback(new THREE.Scene(), "high");
  const cue = new ByThreeCue();
  const call = (due: boolean) => {
    if (!opts.cue) return;
    feedback.expectByThree();
    if (due) feedback.byThreeDue();
  };
  const fired: { live: number; replay: number; at: THREE.Vector3[] } = { live: 0, replay: 0, at: [] };
  const replay = new ReplayController({ setView: () => feedback.reset(), finalCardShowing: () => false, forceNotable: () => false });
  const ring = (feedback.spectacle as unknown as { ring: THREE.Object3D }).ring;
  feedback.onByThree = () => {
    fired[replay.showing ? "replay" : "live"]++;
    fired.at.push(ring.position.clone());
  };
  const heard: Parameters<EventQueue["drain"]>[1] = (_t, shots, contacts) => {
    for (const s of shots) feedback.shot(s, s.pos);
    for (const c of contacts) feedback.contact(c);
  };
  let match: MatchMsg | null = null;
  let i = 0;
  const dt = opts.frameMs ?? 1000 / 60;
  const end = sent.at(-1)!.at;
  for (let now = sent[0]!.at; now < end; now += dt) {
    for (; i < sent.length && sent[i]!.at <= now; i++) {
      const { m } = sent[i]!;
      if (opts.drop?.(m)) continue;
      if (m.t === "match") {
        replay.onMatch(m, match, now);
        cue.onMatch(m, match, interp.newestTime);
        match = m;
      } else if (m.t === "snapshot") {
        interp.add(m);
        replay.onSnapshot(m);
        events.schedule(m.serverTime, m.shots ?? [], m.contacts ?? []);
      }
    }
    interp.update(dt);
    replay.tick(now);
    events.drain(interp.renderTime, replay.showing ? () => {} : heard);
    const pose = replay.showing ? replay.pose(now, (t, shots, contacts) => heard(t, shots, contacts, 0)) : null;
    const ball = pose?.ball ?? interp.sample()?.ball;
    if (ball) feedback.setBall(ball.x, ball.y, ball.z);
    if (replay.showing) cue.replay(replay.clipMs, replay.clipEndMs, call);
    else cue.live(interp.renderTime, call);
    feedback.update(dt / 1000);
  }
  return fired;
}

const outside = (m: ServerMessage) => m.t === "snapshot" && (Math.abs(m.ball.pos.z) > 10 || Math.abs(m.ball.pos.x) > 5);

describe("a by-three from the Room to the screen", () => {
  it("is what the Room called", () => {
    expect(sent.some(({ m }) => m.t === "match" && m.pointTag === "byThree")).toBe(true);
  });

  it.each([1000 / 144, 1000 / 60, 1000 / 30])("fires once live and once in the replay, at the wall (%f ms frames)", (frameMs) => {
    const fired = watch({ cue: true, frameMs });
    expect([fired.live, fired.replay]).toEqual([1, 1]);
    for (const p of fired.at) {
      expect(Math.max(Math.abs(p.z) - 10, Math.abs(p.x) - 5)).toBeGreaterThan(-0.5);
      expect(Math.max(Math.abs(p.z) - 10, Math.abs(p.x) - 5)).toBeLessThan(1.5);
      expect(p.y).toBeGreaterThan(2.9);
      expect(p.y).toBeLessThan(5);
    }
  }, TEST_MS);

  it("still fires when no snapshot shows the ball outside", () => {
    const fired = watch({ cue: true, drop: outside });
    expect([fired.live, fired.replay]).toEqual([1, 1]);
    for (const p of fired.at) expect(Math.max(Math.abs(p.z) - 10, Math.abs(p.x) - 5)).toBeCloseTo(0, 1);
  }, TEST_MS);
});

describe("the cue", () => {
  it("is needed: without it a ball never shown outside is never celebrated", () => {
    expect(watch({ cue: false, drop: outside })).toMatchObject({ live: 0, replay: 0 });
  }, TEST_MS);

  it("leaves another point's replay alone, and a point that ended before we joined", () => {
    const calls: boolean[] = [];
    const cue = new ByThreeCue();
    cue.onMatch({ phase: "between", pointTag: "byThree" }, null, 1000);
    cue.live(5000, (due) => calls.push(due));
    expect(calls).toEqual([]);
    cue.onMatch({ phase: "between", pointTag: "byThree" }, { phase: "rally" }, 1000);
    cue.replay(20_000, 20_000, (due) => calls.push(due));
    expect(calls).toEqual([]);
    cue.live(1100, (due) => calls.push(due));
    cue.live(1200, (due) => calls.push(due));
    expect(calls).toEqual([true]);
  });
});

describe("exitPoint", () => {
  const at = { x: 0, y: 0, z: 0 };
  it("goes on to the wall the ball is heading for, over the rail", () => {
    exitPoint({ x: 1, y: 4.5, z: 8 }, { x: 2, y: 1, z: 10 }, at);
    expect(at.z).toBeCloseTo(10);
    expect(at.x).toBeCloseTo(1.4);
    expect(at.y).toBeCloseTo(4.7);
    exitPoint({ x: 1, y: 2, z: 9 }, { x: 0, y: 0, z: 10 }, at);
    expect(at.y).toBeGreaterThan(3);
  });
  it("takes the nearest wall for a ball that hardly moves", () => {
    exitPoint({ x: -4.5, y: 5, z: 3 }, { x: 0, y: 0, z: 0 }, at);
    expect([at.x, at.z]).toEqual([-5, 3]);
  });
});
