import { describe, expect, it } from "vitest";
import { TICK_DT, standing, stepPlayer, type Motion, type Vec2 } from "@padel/shared";
import { Room } from "../../server/src/room.js";
import { fakeClient, sendInput } from "../../server/test/fakes.js";
import { MAX_STEPS_PER_FRAME, Predictor, fixedSteps } from "../src/predict.js";

const FWD = { x: 0, z: 1 };
const at = (x: number, z: number): Motion => standing({ x, z });
/** `m` after `n` ticks of running forward from the half on `side`. */
function forward(m: Motion, n: number, side: -1 | 1 = -1): Motion {
  for (let i = 0; i < n; i++) m = stepPlayer(m, FWD, side, TICK_DT);
  return m;
}

describe("fixedSteps", () => {
  it("emits whole 60 Hz ticks and keeps the remainder", () => {
    const a = fixedSteps(0, TICK_DT * 2.5);
    expect(a.steps).toBe(2);
    expect(a.accumulator).toBeCloseTo(TICK_DT * 0.5, 10);
    const b = fixedSteps(a.accumulator, TICK_DT * 0.5);
    expect(b.steps).toBe(1);
  });

  it("caps a long frame (hidden tab) and drops the backlog", () => {
    const r = fixedSteps(0, 10);
    expect(r.steps).toBe(MAX_STEPS_PER_FRAME);
    expect(r.accumulator).toBe(0);
  });
});

describe("Predictor", () => {
  it("does nothing before the first server position", () => {
    const p = new Predictor();
    p.applyInput({ seq: 1, move: FWD, dash: false }, -1, false);
    expect(p.renderPosition(0)).toBeNull();
  });

  it("moves immediately on local input", () => {
    const p = new Predictor();
    p.reconcile(at(0, -5), undefined, -1, false);
    p.applyInput({ seq: 1, move: FWD, dash: false }, -1, false);
    p.applyInput({ seq: 2, move: FWD, dash: false }, -1, false);
    expect(p.renderPosition(0)!.z).toBeCloseTo(forward(at(0, -5), 2).pos.z, 10);
  });

  it("replays unacked inputs on reconcile with no visible correction", () => {
    const p = new Predictor();
    p.reconcile(at(0, -5), undefined, -1, false);
    p.applyInput({ seq: 1, move: FWD, dash: false }, -1, false);
    p.applyInput({ seq: 2, move: FWD, dash: false }, -1, false);
    // Server has applied seq 1 only.
    p.reconcile(forward(at(0, -5), 1), 1, -1, false);
    const r = p.renderPosition(0)!;
    expect(r.z).toBeCloseTo(forward(at(0, -5), 2).pos.z, 10);
    expect(r.x).toBeCloseTo(0, 10);
  });

  it("smooths a small misprediction instead of snapping", () => {
    const p = new Predictor();
    p.reconcile(at(0, -5), 0, -1, false);
    p.reconcile(at(0.3, -5), 0, -1, false);
    expect(p.renderPosition(0)!.x).toBeCloseTo(0, 10); // still drawn where it was
    expect(p.renderPosition(1)!.x).toBeCloseTo(0.3, 3); // converged after 1 s
  });

  it("snaps on a large jump such as the serve teleport", () => {
    const p = new Predictor();
    p.reconcile(at(0, -5), 0, -1, false);
    p.reconcile(at(3, -9), 0, -1, false);
    expect(p.renderPosition(0)).toEqual({ x: 3, z: -9 });
  });

  it("does not move while locked (waiting to serve)", () => {
    const p = new Predictor();
    p.reconcile(at(1, -9), 0, -1, true);
    p.applyInput({ seq: 1, move: FWD, dash: false }, -1, true);
    expect(p.renderPosition(0)).toEqual({ x: 1, z: -9 });
  });

  it("replays pending inputs with the side given at reconcile (ends swap)", () => {
    const p = new Predictor();
    p.reconcile(at(0, -5), 0, -1, false);
    p.applyInput({ seq: 1, move: FWD, dash: false }, -1, false);
    // Ends swapped: the server now has us at z = +5, seq 1 not yet applied.
    p.reconcile(at(0, 5), 0, 1, false);
    expect(p.renderPosition(0)!.z).toBeCloseTo(forward(at(0, 5), 1, 1).pos.z, 10); // forward is -z now
  });

  it("forgets everything on reset (reconnect)", () => {
    const p = new Predictor();
    p.reconcile(at(0, -5), 0, -1, false);
    p.applyInput({ seq: 1, move: FWD, dash: false }, -1, false);
    p.reset();
    expect(p.renderPosition(0)).toBeNull();
    p.reconcile(at(2, -3), 7, -1, false);
    expect(p.renderPosition(0)).toEqual({ x: 2, z: -3 });
  });

  it("draws without allocating: every frame returns the same point, updated in place", () => {
    const p = new Predictor();
    p.reconcile(at(0, -5), 0, -1, false);
    p.reconcile(at(0.3, -5), 0, -1, false); // a small correction: an offset to decay
    const first = p.renderPosition(0.016)!;
    const x1 = first.x;
    const second = p.renderPosition(0.016)!;
    expect(second).toBe(first);
    expect(second.x).toBeGreaterThan(x1); // the offset decayed toward the server's 0.3
  });
});

describe("prediction and the server agree", () => {
  /** A small seeded PRNG (mulberry32), so a failure can be replayed. */
  const prng = (a: number) => () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  /** What the server sends of our player in one snapshot. */
  interface Seen {
    arrives: number;
    motion: Motion;
    ack: number | undefined;
  }

  it.each([1, 2, 3, 4])("over minutes of random runs, stops and dashes through a jittery network (seed %i)", async (seed) => {
    const rng = prng(seed);
    const room = await Room.create();
    const server = fakeClient("p1");
    room.addClient(server.client);
    room.claimSlot("p1", "Ana"); // alone: warm-up, so nothing but inputs moves the player
    const p = new Predictor();
    const uplink: { arrives: number; seq: number; move: Vec2; dash: boolean }[] = [];
    const downlink: Seen[] = [];
    /** Where the client predicted it would be after each input. */
    const predicted = new Map<number, Vec2>();
    let move: Vec2 = { x: 0, z: 0 };
    let seq = 0;
    let read = 0;
    let checked = 0;
    let dashes = 0;
    let worst = 0;
    for (let tick = 0; tick < 60 * 120; tick++) {
      server.client.lastActivity = Date.now();
      // Up to 60 ms of delay each way; TCP keeps the order, so a late packet holds back the next.
      const after = (q: { arrives: number }[], jitter: number) =>
        Math.max(q.at(-1)?.arrives ?? 0, tick + 2 + Math.floor(rng() * jitter));
      if (p.motion) {
        if (rng() < 0.08) move = { x: Math.round(rng() * 2 - 1), z: Math.round(rng() * 2 - 1) };
        const dash = rng() < 0.03;
        const cd = p.motion.dashCd;
        p.applyInput({ seq: ++seq, move, dash }, -1, false);
        if (p.motion.dashCd > cd) dashes++;
        predicted.set(seq, { ...p.motion.pos });
        uplink.push({ arrives: after(uplink, 3), seq, move, dash });
      }
      while (uplink[0] && uplink[0].arrives <= tick) {
        const i = uplink.shift()!;
        sendInput(room, "p1", { seq: i.seq, move: i.move, dash: i.dash });
      }
      room.step();
      const all = server.messages();
      for (; read < all.length; read++) {
        const m = all[read]!;
        const me = m.t === "snapshot" ? m.players.find((s) => s.slot === "A1") : undefined;
        if (!me) continue;
        const motion = { pos: { x: me.pos.x, z: me.pos.z }, vel: me.vel, dash: me.dash, dashCd: me.dashCd };
        downlink.push({ arrives: after(downlink, 3), motion, ack: me.ack });
      }
      while (downlink[0] && downlink[0].arrives <= tick) {
        const { motion, ack } = downlink.shift()!;
        if (ack !== undefined) {
          const then = predicted.get(ack)!;
          worst = Math.max(worst, Math.hypot(then.x - motion.pos.x, then.z - motion.pos.z));
          checked++;
        }
        p.reconcile(motion, ack, -1, false);
      }
    }
    room.stop();
    expect(checked).toBeGreaterThan(2000);
    expect(dashes).toBeGreaterThan(20);
    expect(worst).toBeLessThan(1e-3);
  }, 30_000);
});
