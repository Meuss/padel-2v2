import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Particles, type Burst } from "../src/world/particles.js";

const GRAINS: Burst = {
  count: 6, vel: [0, 1, 0], spread: [1, 1, 1], radius: 0.05, life: [0.2, 0.5], size: [0.01, 0.03],
  grow: 1, gravity: 9.81, drag: 1, opacity: 0.8, glow: 0,
};

/** Grains the vertex shader would draw at `time`: it hides one before its birth or once age / life reaches 1. */
function drawn(p: Particles, time: number): number {
  const life = p.points.geometry.getAttribute("aLife");
  let n = 0;
  for (let i = 0; i < life.count; i++) {
    const age = time - life.getX(i);
    if (!(age < 0 || age / life.getY(i) >= 1)) n++;
  }
  return n;
}

describe("Particles", () => {
  it("draws nothing before the first burst", () => {
    expect(drawn(new Particles(16), 0)).toBe(0);
  });

  it("clear() leaves no grain for a later burst to bring back", () => {
    const p = new Particles(16);
    p.burst(GRAINS, 0, 0, 0, new THREE.Color("white"));
    expect(drawn(p, 0)).toBe(6);
    p.clear();
    expect(drawn(p, 0)).toBe(0);
    p.burst({ ...GRAINS, count: 2 }, 1, 0, 1, new THREE.Color("white"));
    expect(drawn(p, 0)).toBe(2);
  });
});
