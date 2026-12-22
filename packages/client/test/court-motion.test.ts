import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { BALL, COURT } from "@padel/shared";
import { BallView, ballScaleAt, ballStretch } from "../src/world/ball.js";
import { Glass, paneGeometry } from "../src/world/glass.js";
import { Net } from "../src/world/net.js";

describe("Net", () => {
  it("is at rest until it is hit, then settles again", () => {
    const net = new Net();
    expect(net.motion).toBe(0);
    net.hit(1, 1);
    net.update(1 / 60);
    const struck = net.motion;
    expect(struck).toBeGreaterThan(0.1);
    net.update(0.5);
    expect(net.motion).toBeLessThan(struck / 2);
    for (let i = 0; i < 120; i++) net.update(1 / 60);
    expect(net.motion).toBe(0);
  });

  it("gives more to a harder ball, and never more than a full hit", () => {
    const at = (strength: number) => {
      const net = new Net();
      net.hit(0, strength);
      return net.motion;
    };
    expect(at(0.8)).toBeGreaterThan(at(0.3));
    expect(at(5)).toBe(at(1));
    expect(at(-1)).toBe(0);
  });

  it("stands between the side walls, its band at regulation height", () => {
    const box = new THREE.Box3().setFromObject(new Net().root);
    expect(box.max.x).toBeLessThanOrEqual(COURT.width / 2 + 0.06);
    expect(box.min.y).toBeGreaterThanOrEqual(-0.001);
    expect(box.max.y).toBeGreaterThan(COURT.netPostHeight);
    expect(box.max.y).toBeLessThan(COURT.netPostHeight + 0.15);
  });
});

describe("Glass", () => {
  const strengths = (g: Glass) => g.material().uniforms.uHitStrength!.value as number[];

  it("shudders where it is hit and stops within a second", () => {
    const g = new Glass();
    g.hit({ x: 1, y: 1.5, z: 10 }, 0.7);
    expect(Math.max(...strengths(g))).toBeCloseTo(0.7);
    for (let i = 0; i < 60; i++) g.update(1 / 60);
    expect(Math.max(...strengths(g))).toBe(0);
  });

  it("fades one pane material without the others", () => {
    const g = new Glass();
    const a = g.material();
    const b = g.material();
    a.uniforms.uPresence!.value = 0.2;
    expect(b.uniforms.uPresence!.value).toBe(1);
    expect(a.uniforms.uHits!.value).toBe(b.uniforms.uHits!.value);
  });

  it("measures each pane in metres", () => {
    const pane = paneGeometry(2, 3).getAttribute("aPane");
    const us = Array.from({ length: pane.count }, (_, i) => pane.getX(i));
    const vs = Array.from({ length: pane.count }, (_, i) => pane.getY(i));
    expect(Math.max(...us)).toBeCloseTo(2);
    expect(Math.max(...vs)).toBeCloseTo(3);
  });
});

describe("BallView", () => {
  const eye = new THREE.Vector3(0, 8, -19);

  it("is round when slow and stretches with speed, up to a limit", () => {
    expect(ballStretch(0)).toBe(1);
    expect(ballStretch(5)).toBe(1);
    expect(ballStretch(25)).toBeGreaterThan(ballStretch(12));
    expect(ballStretch(1000)).toBeLessThanOrEqual(2.1);
  });

  it("is life-size near the camera and a little larger at the far end", () => {
    expect(ballScaleAt(5)).toBe(1);
    expect(ballScaleAt(30)).toBeGreaterThan(1.2);
    expect(ballScaleAt(300)).toBeLessThan(1.6);
  });

  it("follows the ball exactly and measures its flight", () => {
    const b = new BallView();
    for (let i = 0; i <= 30; i++) b.set(0, 1, -5 + i * 0.2, 1 / 60, eye);
    expect(b.root.position.z).toBeCloseTo(1);
    expect(b.speed).toBeCloseTo(12, 0);
    expect(b.headingZ).toBe(1);
    // Stretched along the flight only.
    expect(b.root.scale.x).toBeGreaterThan(b.root.scale.y);
    const along = new THREE.Vector3(1, 0, 0).applyQuaternion(b.root.quaternion);
    expect(along.z).toBeCloseTo(1, 3);
  });

  it("does not smear across a teleport", () => {
    const b = new BallView();
    b.set(0, 1, 0, 1 / 60, eye);
    b.set(0, 1, 9, 1 / 60, eye);
    expect(b.speed).toBe(0);
    expect(b.root.scale.x).toBeCloseTo(b.root.scale.y);
    expect(BALL.radius).toBeGreaterThan(0);
  });
});
