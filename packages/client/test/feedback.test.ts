import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ContactEvent, ShotEvent } from "@padel/shared";
import { EventQueue } from "../src/events.js";
import { Feedback, hitStopShare, labelOffset, timingArcColor } from "../src/world/feedback.js";
import { trailLook, trailOpacity } from "../src/world/trail.js";
import { PALETTE } from "../src/world/palette.js";

const shot = (kind: ShotEvent["kind"], timing: ShotEvent["timing"] = "perfect"): ShotEvent => ({
  slot: "A1",
  kind,
  timing,
  pos: { x: 0, y: 1, z: -5 },
});

describe("timingArcColor", () => {
  it("is green for perfect and amber for early and late", () => {
    expect(timingArcColor("perfect")).toBe(PALETTE.timingPerfect);
    expect(timingArcColor("early")).toBe(PALETTE.timingEarly);
    expect(timingArcColor("late")).toBe(PALETTE.timingLate);
    expect(PALETTE.timingEarly).toBe(PALETTE.timingLate);
    expect(PALETTE.timingPerfect).not.toBe(PALETTE.timingEarly);
  });
});

describe("trail", () => {
  const look = () => ({ fadeS: 0, halfWidth: 0, opacity: 0, heat: 0 });

  it("fades from 1 to 0 over the look's fade time, clamping negative ages", () => {
    expect(trailOpacity(0, 0.2)).toBe(1);
    expect(trailOpacity(-0.1, 0.2)).toBe(1);
    expect(trailOpacity(0.1, 0.2)).toBeGreaterThan(0);
    expect(trailOpacity(0.1, 0.2)).toBeLessThan(1);
    expect(trailOpacity(0.2, 0.2)).toBe(0);
  });

  it("grows longer and brighter with speed, and hot shots burn", () => {
    const [slow, fast, hot] = [trailLook(6, false, look()), trailLook(28, false, look()), trailLook(28, true, look())];
    expect(fast.fadeS).toBeGreaterThan(slow.fadeS);
    expect(fast.opacity).toBeGreaterThan(slow.opacity);
    expect(hot.fadeS).toBeGreaterThan(fast.fadeS);
    expect(hot.heat).toBeGreaterThan(slow.heat);
  });
});

describe("labelOffset", () => {
  it("sits beside the hitter, away from the ball", () => {
    expect(labelOffset(0, 1)).toBeLessThan(-1);
    expect(labelOffset(0, -1)).toBeGreaterThan(1);
  });

  it("goes toward the middle for a hitter out wide, past the ball if it is there", () => {
    for (const x of [-4.6, -2.5, 2.5, 4.6]) {
      for (const reach of [-2, -0.6, 0.6, 2]) {
        const at = x + labelOffset(x, x + reach);
        expect(Math.abs(at)).toBeLessThan(Math.abs(x) + 1e-9);
        expect(Math.abs(at - x - reach)).toBeGreaterThan(0.6);
      }
    }
  });
});

describe("hitStopShare", () => {
  it("holds the ball on the strings, then catches up within a fifth of a second", () => {
    expect(hitStopShare(0)).toBe(0);
    expect(hitStopShare(0.04)).toBe(0);
    expect(hitStopShare(0.1)).toBeGreaterThan(0.4);
    expect(hitStopShare(0.2)).toBe(1);
  });
});

describe("Feedback", () => {
  it("constructs without a DOM and has no shake at rest", () => {
    const f = new Feedback(new THREE.Scene(), "high");
    expect(f.update(1 / 60).shake).toBe(0);
  });

  it("knocks the camera on our own Smash, more than on another's, and settles within 0.25 s", () => {
    const f = new Feedback(new THREE.Scene(), "high");
    f.shot(shot("smash"), { x: 0, z: -5 }, true);
    const own = f.update(0).shake;
    expect(own).toBeCloseTo(0.05);
    const mid = f.update(0.1).shake;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(own);
    expect(f.update(0.15).shake).toBe(0);
    f.shot(shot("smash"), { x: 0, z: -5 }, false);
    const other = f.update(0).shake;
    expect(other).toBeGreaterThan(0);
    expect(other).toBeLessThan(own);
  });

  it("neither shakes nor holds the ball under reduced motion", () => {
    const f = new Feedback(new THREE.Scene(), "high");
    f.setReducedMotion(true);
    f.shot(shot("smash"), { x: 0, z: -5 }, true);
    expect(f.update(0).shake).toBe(0);
    expect(f.drawAt(1, 2, 3, new THREE.Vector3()).toArray()).toEqual([1, 2, 3]);
  });

  it("holds the ball only for our own Smash", () => {
    const f = new Feedback(new THREE.Scene(), "high");
    f.shot(shot("smash"), { x: 0, z: -5 }, false);
    expect(f.drawAt(1, 2, -3, new THREE.Vector3()).toArray()).toEqual([1, 2, -3]);
    f.shot(shot("smash"), { x: 0, z: -5 }, true);
    expect(f.drawAt(1, 2, -3, new THREE.Vector3()).toArray()).toEqual([0, 1, -5]);
    f.update(0.3);
    expect(f.drawAt(1, 2, -3, new THREE.Vector3()).toArray()).toEqual([1, 2, -3]);
  });

  it("writes the Timing on the turf for our own Shots only", () => {
    const scene = new THREE.Scene();
    const f = new Feedback(scene, "high");
    const shown = (name: string) => scene.children.filter((o) => o.name === name && o.visible).length;
    f.shot(shot("drive", "late"), { x: 0, z: -5 });
    expect([shown("timing-arc"), shown("timing-label")]).toEqual([1, 0]);
    f.shot(shot("drive", "late"), { x: 0, z: -5 }, true);
    expect([shown("timing-arc"), shown("timing-label")]).toEqual([2, 1]);
  });

  it("leaves no trail while a new ball is carried to the server", () => {
    const scene = new THREE.Scene();
    const f = new Feedback(scene, "high");
    const trail = scene.getObjectByName("ball-trail")!;
    f.setHeld(true);
    for (let i = 0; i < 6; i++) {
      f.setBall(0, 1, -i);
      f.update(1 / 60);
      expect(trail.visible).toBe(false);
    }
    f.setHeld(false);
    f.setBall(0, 1.2, -6);
    expect(trail.visible).toBe(true);
  });

  describe("by three", () => {
    /** Fly the ball from the far half up and over the back wall, after a bounce there or not. */
    const leave = (kind: ShotEvent["kind"], bounce: boolean) => {
      const f = new Feedback(new THREE.Scene(), "high");
      let n = 0;
      f.onByThree = () => n++;
      f.shot(shot(kind), { x: 0, z: -5 });
      if (bounce) f.contact({ surface: "floor", pos: { x: 0, y: 0, z: 6 }, speed: 20 });
      for (let i = 0; i <= 30; i++) {
        f.setBall(0, 1 + i * 0.2, 6 + i * 0.3);
        f.update(1 / 60);
      }
      return n;
    };

    it("fires once as a Smash that bounced in leaves the Cage", () => {
      expect(leave("smash", true)).toBe(1);
    });

    it("does not fire without the bounce, or for another Shot", () => {
      expect(leave("smash", false)).toBe(0);
      expect(leave("lob", true)).toBe(0);
    });
  });

  it("reset hides the ball trail and ground marker until the ball is seen again", () => {
    const scene = new THREE.Scene();
    const f = new Feedback(scene, "high");
    const trail = scene.getObjectByName("ball-trail")!;
    const marker = scene.getObjectByName("ball-marker")!;
    f.setBall(1, 1, 2);
    expect(trail.visible && marker.visible).toBe(true);
    f.reset();
    f.update(1 / 60);
    expect(trail.visible).toBe(false);
    expect(marker.visible).toBe(false);
    f.setBall(-3, 0.5, 4);
    expect(trail.visible && marker.visible).toBe(true);
  });

  it("does not shake for a drive, lob or serve", () => {
    const f = new Feedback(new THREE.Scene(), "low");
    f.shot(shot("drive", "early"), { x: 0, z: -5 });
    f.shot(shot("lob", "late"), { x: 0, z: -5 });
    f.shot(shot("serve"), { x: 0, z: -5 });
    expect(f.update(0).shake).toBe(0);
  });

  it("adds a bounded number of objects to the scene however many events arrive", () => {
    const scene = new THREE.Scene();
    const f = new Feedback(scene, "high");
    const count = () => {
      let n = 0;
      scene.traverse(() => n++);
      return n;
    };
    const before = count();
    const floor: ContactEvent = { surface: "floor", pos: { x: 1, y: 0, z: 2 }, speed: 10 };
    const mesh: ContactEvent = { surface: "fence", pos: { x: 1, y: 3.5, z: 10 }, speed: 10 };
    const net: ContactEvent = { surface: "net", pos: { x: 1, y: 0.8, z: 0 }, speed: 10 };
    const glass: ContactEvent = { surface: "glass", pos: { x: 1, y: 1.5, z: 10 }, speed: 10 };
    for (let i = 0; i < 50; i++) {
      f.shot(shot("smash"), { x: 0, z: -5 });
      f.contact(floor);
      f.contact(glass);
      f.contact(mesh);
      f.contact(net);
      f.spectacle.byThree(0, 4, 10);
      f.setBall(i * 0.1, 1, 0);
      f.update(1 / 60);
    }
    expect(count()).toBe(before);
  });
});

describe("EventQueue", () => {
  const contact: ContactEvent = { surface: "floor", pos: { x: 0, y: 0, z: 0 }, speed: 5 };

  it("fires events once the render time reaches their server time, in order", () => {
    const q = new EventQueue();
    const fired: number[] = [];
    const handler = (serverTime: number) => fired.push(serverTime);
    q.schedule(1100, [shot("drive")], []);
    q.schedule(1000, [], [contact]);
    q.drain(999, handler);
    expect(fired).toEqual([]);
    q.drain(1000, handler);
    expect(fired).toEqual([1000]);
    q.drain(2000, handler);
    expect(fired).toEqual([1000, 1100]);
    q.drain(3000, handler);
    expect(fired).toEqual([1000, 1100]);
  });

  it("passes the events and how late they fire", () => {
    const q = new EventQueue();
    const s = shot("lob");
    q.schedule(500, [s], [contact]);
    let got: { shots: readonly ShotEvent[]; contacts: readonly ContactEvent[]; lateMs: number } | null = null;
    q.drain(530, (_t, shots, contacts, lateMs) => (got = { shots, contacts, lateMs }));
    expect(got).toEqual({ shots: [s], contacts: [contact], lateMs: 30 });
  });

  it("discards events later than maxLateMs without handling them", () => {
    const q = new EventQueue();
    q.schedule(1000, [shot("drive")], []);
    q.schedule(1800, [], [contact]);
    q.schedule(1950, [shot("lob")], []);
    const fired: number[] = [];
    q.drain(2000, (t) => fired.push(t), 200);
    expect(fired).toEqual([1800, 1950]); // 1000 was 1000 ms late: dropped
    expect(q.size).toBe(0);
    q.schedule(3000, [shot("smash")], []);
    q.drain(3200, (t) => fired.push(t), 200); // exactly at the limit still fires
    expect(fired).toEqual([1800, 1950, 3000]);
  });

  it("has no lateness limit unless one is given", () => {
    const q = new EventQueue();
    q.schedule(0, [shot("drive")], []);
    let n = 0;
    q.drain(1e9, () => n++);
    expect(n).toBe(1);
  });

  it("ignores snapshots without events, and clear() drops everything pending", () => {
    const q = new EventQueue();
    q.schedule(100, [], []);
    expect(q.size).toBe(0);
    q.schedule(200, [shot("drive")], []);
    expect(q.size).toBe(1);
    q.clear();
    let n = 0;
    q.drain(10_000, () => n++);
    expect(n).toBe(0);
  });
});
