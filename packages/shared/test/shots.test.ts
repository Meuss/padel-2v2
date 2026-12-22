import { describe, expect, it } from "vitest";
import {
  BALL,
  COURT,
  HEAT,
  SHOT,
  TICK_DT,
  TOSS,
  clampTarget,
  heightAfter,
  heightOverNet,
  judgeTiming,
  launchServe,
  launchShot,
  netHeightAt,
  offTimingSeverity,
  resolveKind,
  serveTarget,
  serveTiming,
  timeToClosest,
  timeToCover,
  tossApex,
  tossOffset,
  velocityTo,
  type RallyShot,
  type Vec2,
  type Vec3,
} from "../src/index.js";
import { GRAVITY } from "../src/constants.js";

const box = { xMin: 0.4, xMax: 4.6, zNear: 0.5, zFar: 6.95, side: 1 as const };

describe("timeToClosest", () => {
  it("is positive while approaching", () => {
    expect(timeToClosest({ x: 0, y: 0, z: 2 }, { x: 0, y: 0, z: -10 })).toBeCloseTo(0.2);
  });
  it("is negative once past", () => {
    expect(timeToClosest({ x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: -10 })).toBeCloseTo(-0.1);
  });
  it("is 0 for a stationary ball", () => {
    expect(timeToClosest({ x: 1, y: 1, z: 1 }, { x: 0, y: 0, z: 0 })).toBe(0);
  });
});

describe("judgeTiming", () => {
  it("classifies", () => {
    expect(judgeTiming(0.05)).toBe("perfect");
    expect(judgeTiming(0.2)).toBe("early");
    expect(judgeTiming(-0.2)).toBe("late");
  });
  it("treats +-0.08 as perfect", () => {
    expect(judgeTiming(0.08)).toBe("perfect");
    expect(judgeTiming(-0.08)).toBe("perfect");
  });
});

describe("resolveKind", () => {
  it("smashes high balls near the net only", () => {
    expect(resolveKind("lob", 2.3, 3)).toBe("smash");
    expect(resolveKind("drive", 1.0, 3)).toBe("drive");
    expect(resolveKind("drive", 2.3, 8)).toBe("drive");
  });
  it("is not a smash exactly at smashHeight (the comparison is strict)", () => {
    expect(resolveKind("drive", SHOT.smashHeight, 1)).toBe("drive");
    expect(resolveKind("drive", SHOT.smashHeight + 1e-6, 1)).toBe("smash");
  });
  it("a Drop stays a Drop on a high ball", () => {
    expect(resolveKind("drop", 2.5, 1)).toBe("drop");
  });
  it("smashes up to and including smashMaxDistM from the net", () => {
    expect(resolveKind("lob", 2.5, SHOT.smashMaxDistM)).toBe("smash");
    expect(resolveKind("lob", 2.5, SHOT.smashMaxDistM + 1e-6)).toBe("lob");
  });
});

describe("toss", () => {
  it("has the expected kinematics", () => {
    expect(tossOffset(0)).toBe(0);
    expect(tossApex()).toBeCloseTo(0.326, 3);
    expect(tossOffset(tossApex())).toBeCloseTo(0.522, 3);
  });
  it("judges serve timing around the apex", () => {
    expect(serveTiming(tossApex())).toBe("perfect");
    expect(serveTiming(tossApex() + 0.2)).toBe("late");
    expect(serveTiming(tossApex() - 0.2)).toBe("early");
  });
  it("treats the edges of the 0.1 s window as perfect, just beyond as early or late", () => {
    const w = TOSS.perfectWindowS;
    expect(w).toBe(0.1);
    // A hair inside the window on each side (floating-point safe), then a hair outside.
    expect(serveTiming(tossApex() + w - 1e-9)).toBe("perfect");
    expect(serveTiming(tossApex() - w + 1e-9)).toBe("perfect");
    expect(serveTiming(tossApex() + w + 1e-6)).toBe("late");
    expect(serveTiming(tossApex() - w - 1e-6)).toBe("early");
  });
});

describe("serveTarget", () => {
  const aim = { x: 10, z: 10 };
  it("clamps a perfect serve 0.4 m inside the box", () => {
    const p = serveTarget(aim, box, tossApex());
    expect(p.x).toBeCloseTo(4.2);
    expect(p.z).toBeCloseTo(6.55);
  });
  it("late serves go long", () => {
    // 0.25 s late is 0.15 s past the window: the deepest aim (6.55) plus 0.15 s of drift.
    expect(serveTarget(aim, box, tossApex() + 0.25).z).toBeCloseTo(6.55 + 0.15 * TOSS.depthPerSecond);
  });
  it("early serves land short", () => {
    const short = 6.55 - 0.15 * TOSS.depthPerSecond;
    expect(serveTarget(aim, box, tossApex() - 0.25).z).toBeCloseTo(short);
    expect(serveTarget(aim, box, tossApex() - 0.32).z).toBeLessThan(short);
  });
  it("carries the side sign", () => {
    expect(serveTarget(aim, { ...box, side: -1 }, tossApex()).z).toBeCloseTo(-6.55);
  });
});

describe("offTimingSeverity", () => {
  const W = SHOT.perfectWindowS;
  it("is 0 inside the perfect window and at its edge", () => {
    expect(offTimingSeverity(0)).toBe(0);
    expect(offTimingSeverity(W)).toBe(0);
    expect(offTimingSeverity(-W)).toBe(0);
  });
  it("grows linearly to 1 at three windows out, early or late, and stays there", () => {
    expect(offTimingSeverity(2 * W)).toBeCloseTo(0.5);
    expect(offTimingSeverity(-2 * W)).toBeCloseTo(0.5);
    expect(offTimingSeverity(3 * W)).toBeCloseTo(1);
    expect(offTimingSeverity(-10 * W)).toBe(1);
  });
});

/** Fly a launch with the physics' own integrator: its height over the net tape, and where it lands. */
function fly(from: Vec3, v: Vec3): { overNet: number; landing: Vec2 } {
  const p = { ...from };
  const vel = { ...v };
  let overNet = NaN;
  for (let i = 0; i < 6 / TICK_DT; i++) {
    const k = 1 / (1 + BALL.linearDamping * TICK_DT);
    vel.x *= k;
    vel.y = (vel.y - GRAVITY * TICK_DT) * k;
    vel.z *= k;
    const next = { x: p.x + vel.x * TICK_DT, y: p.y + vel.y * TICK_DT, z: p.z + vel.z * TICK_DT };
    if (p.z * next.z <= 0 && Number.isNaN(overNet)) {
      const f = p.z / (p.z - next.z);
      overNet = p.y + (next.y - p.y) * f - netHeightAt(p.x + (next.x - p.x) * f);
    }
    if (next.y <= BALL.radius) {
      const f = (p.y - BALL.radius) / (p.y - next.y);
      return { overNet, landing: { x: p.x + (next.x - p.x) * f, z: p.z + (next.z - p.z) * f } };
    }
    Object.assign(p, next);
  }
  throw new Error("never landed");
}

const KINDS: RallyShot[] = ["drive", "lob", "drop", "smash"];
const gap = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);

describe("ballistics", () => {
  it("velocityTo takes the ball where it says under the physics' drag", () => {
    const from = { x: -2, y: 1.1, z: -8 };
    const v = velocityTo(from, { x: 3, y: BALL.radius, z: 6 }, 1.2);
    expect(gap(fly(from, v).landing, { x: 3, z: 6 })).toBeLessThan(0.03);
    expect(heightAfter(from.y, v.y, 1.2)).toBeCloseTo(BALL.radius, 6);
  });
  it("timeToCover is Infinity when the drag stops the ball first", () => {
    expect(timeToCover(5, 20)).toBeGreaterThan(0.25);
    expect(timeToCover(100, 2)).toBe(Infinity);
  });
  it("heightOverNet is null for a flight that stays on one side", () => {
    expect(heightOverNet({ x: 0, y: 1, z: -5 }, { x: 0, y: 0, z: -1 }, 1)).toBeNull();
  });
});

describe("clampTarget", () => {
  it("keeps every Shot inside the opponents' half, at a depth that suits it", () => {
    for (const kind of KINDS) {
      const { minDepth, maxDepth } = SHOT[kind];
      for (const side of [-1, 1] as const) {
        const long = clampTarget(kind, { x: 40, z: -side * 40 }, side);
        expect(long).toEqual({ x: COURT.width / 2 - SHOT.sideMargin, z: -side * maxDepth });
        // Pointing at one's own half plays it as short as the kind allows.
        expect(clampTarget(kind, { x: 0, z: side * 5 }, side).z).toBeCloseTo(-side * minDepth);
      }
    }
  });
});

describe("launchShot", () => {
  /** Hitting points across the player's half, from the floor to a Smash. */
  const FROM: Vec3[] = [
    { x: 0, y: 0.3, z: -9.3 },
    { x: -4, y: 1, z: -7 },
    { x: 3, y: 0.4, z: -3 },
    { x: 1, y: 1.4, z: -1.5 },
  ];
  const HIGH: Vec3[] = [
    { x: 0, y: 2.1, z: -5.9 },
    { x: -3, y: 2.7, z: -2 },
  ];
  const TARGETS: Vec2[] = [
    { x: -4.4, z: 8.5 },
    { x: 0, z: 5 },
    { x: 4.4, z: 1.5 },
  ];

  it("a perfect Shot of any kind lands on its clamped target and clears the net", () => {
    for (const kind of KINDS)
      for (const from of kind === "smash" ? HIGH : FROM)
        for (const target of TARGETS) {
          const l = launchShot(kind, from, target, -1);
          const { landing, overNet } = fly(from, l.vel);
          expect(gap(landing, clampTarget(kind, target, -1))).toBeLessThan(0.3);
          expect(overNet).toBeGreaterThan(BALL.radius + SHOT[kind].clear - 0.03);
        }
  });

  it("mirrors through an ends change", () => {
    const a = launchShot("drive", { x: 2, y: 1, z: -7 }, { x: -3, z: 7 }, -1, 0.2);
    const b = launchShot("drive", { x: -2, y: 1, z: 7 }, { x: 3, z: -7 }, 1, 0.2);
    expect(b.vel.x).toBeCloseTo(-a.vel.x);
    expect(b.vel.y).toBeCloseTo(a.vel.y);
    expect(b.vel.z).toBeCloseTo(-a.vel.z);
  });

  it("anywhere inside the perfect window is the same Shot", () => {
    const shot = (t: number) => launchShot("drive", FROM[1]!, TARGETS[0]!, -1, t);
    expect(shot(SHOT.perfectWindowS)).toEqual(shot(0));
    expect(shot(-SHOT.perfectWindowS)).toEqual(shot(0));
  });

  it("early lands short and late lands long, turned to opposite sides, by severity", () => {
    const from = { x: 0, y: 1, z: -7 };
    const target = { x: 0, z: 6 };
    const at = (t: number) => launchShot("drive", from, target, -1, t).landing;
    const early = at(3 * SHOT.perfectWindowS);
    const late = at(-3 * SHOT.perfectWindowS);
    expect(early.z).toBeLessThan(6);
    expect(late.z).toBeGreaterThan(6);
    expect(Math.sign(early.x)).toBe(-Math.sign(late.x));
    expect(gap(at(2 * SHOT.perfectWindowS), target)).toBeLessThan(gap(early, target));
  });

  it("a badly mistimed Drive from deep can find the net; a slightly mistimed one clears it", () => {
    const from = { x: 0, y: 0.3, z: -9 };
    const over = (t: number) => fly(from, launchShot("drive", from, { x: 0, z: 7 }, -1, t).vel).overNet;
    expect(over(1.2 * SHOT.perfectWindowS)).toBeGreaterThan(BALL.radius);
    expect(over(3 * SHOT.perfectWindowS)).toBeLessThan(BALL.radius);
  });

  it("a hot Shot is faster by HEAT.power, or nearly so from deep, and still lands on its target", () => {
    const speed = (v: Vec3) => Math.hypot(v.x, v.y, v.z);
    const gain = (kind: RallyShot, from: Vec3, target: Vec2) => {
      const hot = launchShot(kind, from, target, -1, 0, true);
      const { landing, overNet } = fly(from, hot.vel);
      expect(gap(landing, target)).toBeLessThan(0.3);
      expect(overNet).toBeGreaterThan(BALL.radius);
      return speed(hot.vel) / speed(launchShot(kind, from, target, -1).vel);
    };
    expect(gain("smash", { x: 0, y: 2.7, z: -2 }, { x: 2, z: 6 })).toBeCloseTo(HEAT.power, 1);
    expect(gain("drive", { x: 0, y: 1, z: -8 }, { x: 2, z: 8.5 })).toBeGreaterThan(1.1);
  });

  it("a Drop is spun backwards and dies; mistimed, it floats and bounces like any ball", () => {
    const from = { x: 0, y: 1, z: -3 };
    const good = launchShot("drop", from, { x: 0, z: 1.5 }, -1);
    const bad = launchShot("drop", from, { x: 0, z: 1.5 }, -1, 1);
    expect(good.spin.x).toBeCloseTo(-SHOT.drop.backspin); // rolling toward +z would be +x
    expect(good.bounce).toBe(SHOT.drop.bounce);
    expect(bad.bounce).toBeCloseTo(BALL.restitution);
    expect(fly(from, bad.vel).overNet).toBeGreaterThan(fly(from, good.vel).overNet + 0.4);
    expect(launchShot("drive", from, { x: 0, z: 6 }, -1).spin).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe("launchServe", () => {
  it("lands where asked, over the net", () => {
    const from = { x: 2, y: 1.47, z: -7.5 };
    const { landing, overNet } = fly(from, launchServe(from, { x: -3, z: 5.5 }));
    expect(gap(landing, { x: -3, z: 5.5 })).toBeLessThan(0.05);
    expect(overNet).toBeGreaterThan(BALL.radius + SHOT.serve.clear - 0.03);
  });
});
