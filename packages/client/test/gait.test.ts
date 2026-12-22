import { describe, expect, it } from "vitest";
import { Gait, MAX_SPLAY, type Foot, type GaitInput } from "../src/world/player/gait.js";
import { Locomotion } from "../src/world/player/locomotion.js";
import { STRIDES } from "../src/world/player/strides.js";

const DT = 1 / 60;
const LEG = 0.79;
const standing = (): GaitInput => ({ x: 0, z: 0, vx: 0, vz: 0, hipYaw: 0, halfWidth: 0.16, leg: LEG, ahead: 0.13 });

/** Walk a body along `velocity(t)` for `s` seconds and hand each frame to `see`. */
function travel(velocity: (t: number) => [number, number], s: number, see: (g: Gait, body: GaitInput, t: number) => void): { gait: Gait; body: GaitInput } {
  const gait = new Gait();
  const body = standing();
  gait.step(body, DT);
  for (let t = 0; t < s; t += DT) {
    [body.vx, body.vz] = velocity(t);
    body.x += body.vx * DT;
    body.z += body.vz * DT;
    gait.step(body, DT);
    see(gait, body, t);
  }
  return { gait, body };
}

describe("Gait", () => {
  const directions: Record<string, [number, number]> = {
    "running forward": [0, 6.5],
    "shuffling sideways": [2, 0],
    backpedalling: [0, -2.5],
    "running diagonally": [3, 4],
  };
  for (const [name, v] of Object.entries(directions)) {
    it(`never slides a planted foot: ${name}`, () => {
      const last = new Map<Foot, { x: number; z: number; planted: boolean }>();
      let steps = 0;
      travel(() => v, 3, (g, body, t) => {
        for (const f of [g.left, g.right]) {
          const was = last.get(f);
          if (was?.planted && f.planted) expect(Math.hypot(f.x - was.x, f.z - was.z)).toBe(0);
          if (was && !was.planted && f.planted) steps++;
          last.set(f, { x: f.x, z: f.z, planted: f.planted });
          // …and never leaves it so far behind that the leg would stretch.
          if (t > 0.5) expect(Math.hypot(f.x - body.x, f.z - body.z)).toBeLessThan(MAX_SPLAY + 0.12);
        }
      });
      expect(steps).toBeGreaterThan(6);
    });
  }

  it("keeps the feet from crossing in a shuffle, either way", () => {
    for (const vx of [2, -2]) {
      travel(() => [vx, 0], 3, (g, _b, t) => {
        if (t > 0.5) expect(g.left.x).toBeGreaterThan(g.right.x - 0.02);
      });
    }
  });

  it("brings both feet back under a body that stops, then leaves them alone", () => {
    const { gait, body } = travel((t) => (t < 1 ? [0, 5] : [0, 0]), 3, () => {});
    expect(gait.left.planted && gait.right.planted).toBe(true);
    expect(Math.abs(gait.left.z - gait.right.z)).toBeLessThan(0.26);
    const feet = (): number[] => [gait.left.x, gait.left.z, gait.right.x, gait.right.z];
    const at = feet();
    // Hips that follow the ball a little, or a body that drifts a few centimetres, take no step.
    for (let i = 0; i < 120; i++) {
      body.hipYaw = 0.4 * Math.sin(i / 20);
      body.x += 0.0004;
      gait.step(body, DT);
    }
    expect(feet()).toEqual(at);
  });

  it("always has a foot down while it gets going", () => {
    travel((t) => [0, Math.min(6.5, t * 20)], 0.12, (g) => expect(g.left.planted || g.right.planted).toBe(true));
  });

  it("reaches for a ball with one long step, landing on time while the other foot stays", () => {
    const gait = new Gait();
    const body = standing();
    gait.step(body, DT);
    const left = [gait.left.x, gait.left.z];
    // The player's right is at -x.
    for (let i = 0; i < 9; i++) {
      gait.lunge(body, -0.9, 0.1, 0.15 - i * DT);
      body.x -= 0.05;
      gait.step(body, DT);
    }
    expect(gait.right.planted).toBe(true);
    expect(gait.right.x).toBeCloseTo(-0.9, 5);
    expect([gait.left.x, gait.left.z]).toEqual(left);
    gait.recover(body);
    for (let i = 0; i < 90; i++) gait.step(body, DT);
    expect(Math.hypot(gait.right.x - body.x, gait.right.z - body.z)).toBeLessThan(0.35);
  });
});

describe("Locomotion", () => {
  const at = (speed: number, way: number): Locomotion => {
    const l = new Locomotion();
    l.aim(speed / LEG, way, 1);
    return l;
  };

  it("steps quicker and spends less time on the ground the faster the run", () => {
    expect(at(6, 0).rate).toBeGreaterThan(at(3, 0).rate);
    expect(at(3, 0).rate).toBeGreaterThan(at(1, 0).rate);
    expect(at(1, 0).duty[0]).toBeGreaterThan(0.5);
    expect(at(6.5, 0).duty[0]).toBeLessThan(0.4);
  });

  it("is each measured stride itself at that stride's own speed and direction", () => {
    for (const s of STRIDES) {
      const l = new Locomotion();
      l.aim(s.length / s.seconds, s.way === "forward" ? 0 : s.way === "side" ? Math.PI / 2 : Math.PI, 1);
      expect(l.rate).toBeCloseTo(1 / s.seconds, 3);
      expect(l.track(0, "stance", 0)[0]!).toBeCloseTo(s.L.stance[0]! / 1000, 5);
      expect(l.body(0)[1]!).toBeCloseTo(s.body[1]! / 1000, 5);
    }
  });

  it("mirrors a shuffle to go the other way", () => {
    const l = at(2, Math.PI / 2);
    const r = at(2, -Math.PI / 2);
    for (const u of [0, 0.3, 0.8]) {
      const a = [...l.track(0, "swing", u)];
      const b = [...r.track(1, "swing", u)];
      expect(b[0]).toBeCloseTo(a[0]!, 6);
      expect(b[1]).toBeCloseTo(-a[1]!, 6);
      expect(b[2]).toBeCloseTo(a[2]!, 6);
    }
    expect(r.cx[1]).toBeCloseTo(-l.cx[0], 6);
  });

  it("runs on without a break from one stride into the next", () => {
    const l = at(6, 0.2);
    expect([...l.track(0, "swing", 1)].map((v) => +v.toFixed(2))).toEqual([...l.track(0, "stance", 0)].map((v) => +v.toFixed(2)));
    const end = [...l.body(0.9999)];
    l.body(0).forEach((v, i) => expect(Math.abs(v - end[i]!)).toBeLessThan(0.01));
  });
});
