import { describe, expect, it } from "vitest";
import { COURT, SERVICE_LINE_DIST } from "@padel/shared";
import { Landing, isMine, type Incoming } from "../src/world/landing.js";
import { aimPoint } from "../src/world/reticle.js";
import { clockRing } from "../src/world/selfmarker.js";

describe("isMine", () => {
  const meet = { x: 1, z: -6 };
  it("goes to the nearer player", () => {
    expect(isMine(meet, { x: 2, z: -6 }, { x: -3, z: -6 }, false)).toBe(true);
    expect(isMine(meet, { x: -3, z: -6 }, { x: 2, z: -6 }, true)).toBe(false);
    expect(isMine(meet, { x: -3, z: -6 }, null, false)).toBe(true);
  });
  it("does not flicker when both are about as near", () => {
    const [me, partner] = [{ x: 2.6, z: -6 }, { x: -0.3, z: -6 }];
    expect(isMine(meet, me, partner, true)).toBe(true);
    expect(isMine(meet, me, partner, false)).toBe(false);
  });
});

describe("clockRing", () => {
  it("is absent without a ball, or while it is far", () => {
    expect(clockRing(null).alpha).toBe(0);
    expect(clockRing(2).alpha).toBe(0);
  });
  it("closes on the player's ring and turns green only inside the perfect window", () => {
    expect(clockRing(0.4).gap).toBeGreaterThan(clockRing(0.2).gap);
    expect(clockRing(0).gap).toBe(0);
    expect(clockRing(0.2).now).toBe(0);
    expect(clockRing(0.07).now).toBe(1);
    expect(clockRing(-0.07).now).toBe(1);
    expect(clockRing(-0.09).now).toBe(0);
  });
});

describe("aimPoint", () => {
  const far = { x: 40, z: 90 };
  it("stays inside the opponents' half for every Shot", () => {
    for (const kind of ["drive", "lob", "drop", "smash"] as const) {
      const p = aimPoint(kind, far, -1, { x: 0, z: -6 });
      expect(Math.abs(p.x)).toBeLessThanOrEqual(COURT.width / 2);
      expect(p.z).toBeGreaterThan(0);
      expect(p.z).toBeLessThanOrEqual(COURT.length / 2);
    }
  });
  it("puts a serve in the diagonal service box, from either end", () => {
    for (const side of [-1, 1] as const) {
      for (const x of [-2, 2]) {
        const p = aimPoint("serve", { x: x * 9, z: 0 }, side, { x, z: side * 8 });
        expect(Math.sign(p.x)).toBe(-Math.sign(x));
        expect(Math.sign(p.z)).toBe(-side);
        expect(Math.abs(p.z)).toBeLessThanOrEqual(SERVICE_LINE_DIST);
      }
    }
  });
});

describe("Landing", () => {
  /** A ball crossing the net toward our half (z < 0). */
  const coming = (over: Partial<Incoming> = {}): Incoming => ({
    pos: { x: 1, y: 1.6, z: 3 },
    vel: { x: 0, y: 3.5, z: -13 },
    at: 10,
    now: 10,
    side: -1,
    me: { x: 1, z: -8 },
    partner: { x: -3, z: -8 },
    ...over,
  });
  const ring = (l: Landing) => l.root.getObjectByName("landing-ring")!;

  it("marks the bounce of the opponents' ball on our half, and times it", () => {
    const l = new Landing();
    l.shot("drive", false);
    l.update(0.1, coming());
    expect(l.mine).toBe(true);
    expect(ring(l).visible).toBe(true);
    expect(ring(l).position.z).toBeLessThan(-1);
    expect(l.hitIn).toBeGreaterThan(0.2);
    const before = l.hitIn!;
    l.update(0.1, coming({ now: 10.1 }));
    expect(l.hitIn).toBeCloseTo(before - 0.1, 5);
  });

  it("says nothing for our own Shot, the partner's ball, or no rally", () => {
    const ours = new Landing();
    ours.shot("drive", true);
    ours.update(0.1, coming({ vel: { x: 0, y: 3.5, z: -13 } }));
    expect([ours.mine, ours.hitIn, ring(ours).visible]).toEqual([false, null, false]);

    const partners = new Landing();
    partners.shot("drive", false);
    partners.update(0.1, coming({ me: { x: -3, z: -8 }, partner: { x: 1, z: -8 } }));
    expect([partners.mine, partners.hitIn, ring(partners).visible]).toEqual([false, null, false]);

    const idle = new Landing();
    idle.shot("drive", false);
    idle.update(0.1, null);
    expect([idle.mine, ring(idle).visible]).toEqual([false, false]);
  });

  it("keeps the clock for a ball that will come back off the glass until it has met it", () => {
    // Deep and fast, and we stand by the back glass: it goes past and returns.
    const l = new Landing();
    l.shot("drive", false);
    const deep = coming({ pos: { x: 1, y: 1.2, z: -2 }, vel: { x: 0, y: -0.5, z: -14 }, me: { x: 1, z: -6 } });
    let now = 10;
    l.update(0.1, deep);
    expect([l.offGlass, l.clock !== null]).toEqual([false, true]); // the volley
    // The first chance has gone by.
    while (!l.offGlass && now < 12) l.update(1 / 60, { ...deep, now: (now += 1 / 60) });
    expect(l.offGlass).toBe(true);
    expect(l.hitIn).toBeGreaterThan(0);
    expect(l.clock).toBeNull();
    l.wall();
    l.update(1 / 60, { ...deep, now });
    expect(l.clock).toBeGreaterThan(0);
  });

  it("shows the way to the glass only once there is no chance before it", () => {
    const l = new Landing();
    l.shot("drive", false);
    const path = l.root.getObjectByName("landing-path")!;
    l.update(0.1, coming({ me: { x: 1, z: -5 } }));
    expect(l.hitIn).not.toBeNull();
    expect(path.visible).toBe(false);
  });

  it("forgets the last point's ball once play has stopped", () => {
    const l = new Landing();
    l.shot("drive", false);
    l.update(0.1, coming());
    l.update(0.1, null);
    l.update(0.1, coming({ at: 20, now: 20 }));
    expect([l.mine, l.clock]).toEqual([false, null]);
  });

  it("gives up after the second bounce", () => {
    const l = new Landing();
    l.shot("drive", false);
    l.update(0.1, coming());
    l.floor();
    l.floor();
    l.update(0.1, coming({ at: 11, now: 11 }));
    expect([l.mine, l.hitIn]).toEqual([false, null]);
  });
});
