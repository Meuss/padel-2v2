import { describe, expect, it } from "vitest";
import {
  DASH,
  PLAYER,
  PLAYER_BOUNDS,
  TICK_DT,
  LANE_X,
  confineToHalf,
  holdPlayer,
  laneX,
  normalizeMove,
  standing,
  stepPlayer,
  swingConnects,
  type HalfBounds,
  type Motion,
  type Vec2,
} from "@padel/shared";

const BOUNDS: HalfBounds = { halfW: 4.6, halfL: 9.45, netGap: 0.5 };

describe("normalizeMove", () => {
  it("leaves sub-unit vectors unchanged", () => {
    expect(normalizeMove(0, 0)).toEqual({ x: 0, z: 0 });
    expect(normalizeMove(0.5, 0)).toEqual({ x: 0.5, z: 0 });
  });

  it("caps diagonal length to 1 so diagonals aren't faster", () => {
    const m = normalizeMove(1, 1);
    expect(Math.hypot(m.x, m.z)).toBeCloseTo(1, 6);
  });
});

describe("confineToHalf", () => {
  it("keeps a side<0 player on the negative-z half, off the net", () => {
    expect(confineToHalf({ x: 0, z: 0.2 }, -1, BOUNDS).z).toBe(-BOUNDS.netGap);
    expect(confineToHalf({ x: 0, z: -100 }, -1, BOUNDS).z).toBe(-BOUNDS.halfL);
  });

  it("keeps a side>0 player on the positive-z half, off the net", () => {
    expect(confineToHalf({ x: 0, z: -0.2 }, 1, BOUNDS).z).toBe(BOUNDS.netGap);
    expect(confineToHalf({ x: 0, z: 100 }, 1, BOUNDS).z).toBe(BOUNDS.halfL);
  });

  it("clamps x within the side walls", () => {
    expect(confineToHalf({ x: 50, z: -3 }, -1, BOUNDS).x).toBe(BOUNDS.halfW);
    expect(confineToHalf({ x: -50, z: -3 }, -1, BOUNDS).x).toBe(-BOUNDS.halfW);
  });
});

describe("swingConnects", () => {
  const ball = { x: 1, y: 1, z: 1 };
  it("connects when the ball is within reach of the racket", () => {
    expect(swingConnects(1, 1, 1, ball, 0.5)).toBe(true); // ball at racket
    expect(swingConnects(1, 1, 0.2, ball, 1.0)).toBe(true); // 0.8 away
  });
  it("misses when the ball is out of reach", () => {
    expect(swingConnects(1, 1, -2, ball, 1.0)).toBe(false); // 3 away
    expect(swingConnects(5, 5, 5, ball, 1.0)).toBe(false);
  });
});

describe("stepPlayer", () => {
  const FWD = { x: 0, z: 1 };
  const STILL = { x: 0, z: 0 };
  const speed = (m: Motion) => Math.hypot(m.vel.x, m.vel.z);
  const run = (m: Motion, move: Vec2, side: -1 | 1, ticks: number, dashFirst = false) => {
    for (let i = 0; i < ticks; i++) m = stepPlayer(m, move, side, TICK_DT, dashFirst && i === 0);
    return m;
  };

  it("moves in the player's frame: forward is toward the net, right is the player's right", () => {
    const p = run(standing({ x: 0, z: -5 }), { x: 1, z: 1 }, -1, 10);
    expect(p.pos.z).toBeGreaterThan(-5);
    expect(p.pos.x).toBeLessThan(0);
    const q = run(standing({ x: 0, z: 5 }), { x: 1, z: 1 }, 1, 10);
    expect(q.pos.z).toBeLessThan(5);
    expect(q.pos.x).toBeGreaterThan(0);
  });

  it("takes about 0.1 s to reach full speed, and a little longer to stop", () => {
    const ticksUntil = (m: Motion, move: Vec2, done: (m: Motion) => boolean) => {
      let n = 0;
      while (!done(m) && n < 60) {
        m = stepPlayer(m, move, -1, TICK_DT);
        n++;
      }
      return { m, s: n * TICK_DT };
    };
    const up = ticksUntil(standing({ x: 0, z: -9 }), FWD, (m) => speed(m) >= PLAYER.speed - 1e-9);
    const down = ticksUntil(up.m, STILL, (m) => speed(m) === 0);
    expect(up.s).toBeGreaterThan(0.05);
    expect(up.s).toBeLessThan(0.13);
    expect(down.s).toBeGreaterThan(up.s);
    expect(down.s).toBeLessThan(0.2);
  });

  it("is no faster on diagonals", () => {
    expect(speed(run(standing({ x: 0, z: -8 }), { x: 1, z: 1 }, -1, 20))).toBeCloseTo(PLAYER.speed);
  });

  it("keeps the player inside their half, with no speed left into the wall", () => {
    const p = run(standing({ x: 0, z: -1 }), FWD, -1, 60);
    expect(p.pos.z).toBe(-PLAYER_BOUNDS.netGap);
    expect(p.vel.z).toBe(0);
    const q = stepPlayer(standing({ x: 0, z: -5 }), STILL, 1, TICK_DT); // side just swapped
    expect(q.pos.z).toBe(PLAYER_BOUNDS.netGap);
  });

  it("does not change the state it is given", () => {
    const m = standing({ x: 0, z: -5 });
    stepPlayer(m, FWD, -1, TICK_DT, true);
    expect(m).toEqual(standing({ x: 0, z: -5 }));
  });

  describe("dash", () => {
    it("covers more ground than running, holds its line, and then recharges", () => {
      const start = standing({ x: 0, z: -9 });
      const ticks = Math.round(DASH.durationS / TICK_DT);
      const dashed = run(start, FWD, -1, ticks, true);
      expect(dashed.pos.z).toBeGreaterThan(run(start, FWD, -1, ticks).pos.z + 1);
      // Steering is ignored until it is over.
      const steered = run(stepPlayer(start, FWD, -1, TICK_DT, true), { x: 1, z: 0 }, -1, 5);
      expect(steered.pos.x).toBe(0);
      expect(speed(steered)).toBeCloseTo(DASH.speed);
      expect(dashed.dashCd).toBeGreaterThan(0);
    });

    it("needs a direction and a recharged dash", () => {
      expect(stepPlayer(standing({ x: 0, z: -5 }), STILL, -1, TICK_DT, true).dashCd).toBe(0);
      let m = stepPlayer(standing({ x: 0, z: -9 }), FWD, -1, TICK_DT, true);
      let dashes = 1;
      const ticks = Math.ceil(DASH.cooldownS / TICK_DT) + 2;
      for (let i = 1; i < ticks; i++) {
        const next = stepPlayer(m, { x: i % 2 ? 1 : -1, z: 0 }, -1, TICK_DT, true); // Shift mashed
        if (next.dashCd > m.dashCd) dashes++;
        m = next;
      }
      expect(dashes).toBe(2); // the second only once the first had recharged
    });

    it("recharges while held in place before a serve", () => {
      const m = holdPlayer({ ...standing({ x: 1, z: -8 }), vel: { x: 3, z: 0 }, dash: 0.1, dashCd: 1 }, TICK_DT);
      expect(m).toEqual({ pos: { x: 1, z: -8 }, vel: { x: 0, z: 0 }, dash: 0, dashCd: 1 - TICK_DT });
    });
  });
});

describe("laneX", () => {
  it("puts slot 1 on its right and slot 2 on its left, facing the net from either half", () => {
    // Facing +z (side −1) the right hand is at −x; facing −z (side +1) it is at +x.
    expect(laneX("A1", -1)).toBe(-LANE_X);
    expect(laneX("A2", -1)).toBe(LANE_X);
    expect(laneX("B1", 1)).toBe(LANE_X);
    expect(laneX("B2", 1)).toBe(-LANE_X);
  });

  it("follows the team through an ends change: the same hand, the other world x", () => {
    expect(laneX("A1", 1)).toBe(-laneX("A1", -1));
  });
});
