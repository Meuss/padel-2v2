import * as THREE from "three";
import { BALL, PLAYER, type ShotEvent, type ShotKind, type Slot } from "@padel/shared";
import { describe, expect, it, vi } from "vitest";
import { type Avatar } from "../src/world/avatar.js";
import { BallReader, type Intercept } from "../src/world/player/ballreader.js";
import { Crew } from "../src/world/player/crew.js";
import { MAX_SPLAY } from "../src/world/player/gait.js";
import { MAX_SINK_M, PlayerMotion, SWEET_SPOT_M, type MotionInput } from "../src/world/player/motion.js";
import { Rig } from "../src/world/player/rig.js";
import { chooseStroke } from "../src/world/player/strokes.js";
import { skeletonFixture } from "./rig-fixture.js";

const DT = 1 / 60;

function player(z = -6) {
  const root = new THREE.Group();
  root.position.set(0, 0, z);
  const pivot = new THREE.Group();
  const body = skeletonFixture();
  pivot.add(body);
  root.add(pivot);
  const rig = Rig.from(pivot, body)!;
  const motion = new PlayerMotion(rig, pivot);
  const input: MotionInput = { x: 0, y: 0, z, yaw: z < 0 ? 0 : Math.PI, vx: 0, vz: 0, ball: null, intercept: null };
  root.rotation.y = input.yaw;
  /** Where the middle of the strings is in the world. */
  const sweetSpot = (): THREE.Vector3 => {
    root.updateMatrixWorld(true);
    const hand = rig.get("DEF-hand.R").bone;
    return new THREE.Vector3(0, SWEET_SPOT_M, 0).applyQuaternion(rig.gripQ).add(rig.gripP).applyMatrix4(hand.matrixWorld);
  };
  return { motion, input, rig, sweetSpot };
}

describe("chooseStroke", () => {
  it("picks the side, the height and the shot", () => {
    expect(chooseStroke("drive", 0.6, 1, false)).toBe("forehand");
    expect(chooseStroke("drive", -0.6, 1, false)).toBe("backhand");
    expect(chooseStroke("drive", -0.6, 1.2, true)).toBe("backhandVolley");
    expect(chooseStroke("lob", 0.6, 0.5, false)).toBe("forehandLob");
    expect(chooseStroke("drop", -0.3, 0.9, true)).toBe("backhandDrop");
    expect(chooseStroke("lob", 0.4, 2.3, true)).toBe("overhead");
    expect(chooseStroke("smash", -0.4, 2.2, true)).toBe("overhead");
    expect(chooseStroke("serve", 0.5, 1, false)).toBe("serve");
  });
});

describe("PlayerMotion", () => {
  // [kind, right, up, forward] of the ball from the player's feet
  const balls: [ShotKind, number, number, number][] = [
    ["drive", 0.9, 0.9, 0.4],
    ["drive", -0.8, 0.95, 0.5],
    ["drive", 1.6, 0.6, 0.7],
    ["drive", 0.7, 0.3, 0.4],
    ["lob", 0.8, 0.7, -0.5],
    ["drop", -0.6, 1, 0.6],
    ["smash", 0.3, 2.5, 0.35],
    ["serve", 0.55, 1.4, 0.35],
  ];
  for (const z of [-6, 6]) {
    for (const [kind, r, u, f] of balls) {
      it(`has the strings on the ball at contact: ${kind} at ${r}, ${u}, ${f} from z = ${z}`, () => {
        const p = player(z);
        const side = z < 0 ? 1 : -1;
        const ball = { x: -r * side, y: u, z: z + f * side };
        for (let i = 0; i < 30; i++) p.motion.update(p.input, DT);
        p.motion.strike(kind, ball, 0.1, { x: 0, z: side }, false, p.input.yaw, 0, z);
        for (let i = 0; i < 6; i++) p.motion.update(p.input, DT);
        // The ball's radius, plus a hand's breadth for the hardest reaches.
        expect(p.sweetSpot().distanceTo(new THREE.Vector3(ball.x, ball.y, ball.z))).toBeLessThan(0.19);
      });
    }
  }

  it("keeps the body over the feet and the bones finite through a match's worth of moves", () => {
    const p = player();
    for (let i = 0; i < 600; i++) {
      const t = i * DT;
      p.input.vx = Math.sin(t * 2) * 6;
      p.input.vz = Math.cos(t * 1.3) * 5;
      p.input.x += p.input.vx * DT;
      p.input.z += p.input.vz * DT;
      if (i % 50 === 20) p.motion.strike(i % 100 === 20 ? "drive" : "smash", { x: p.input.x + 1, y: 1 + (i % 3), z: p.input.z }, 0.1, { x: 0, z: 1 }, false, 0, p.input.x, p.input.z);
      if (i % 170 === 100) p.motion.play("roar", null);
      p.motion.update(p.input, DT);
      const hips = p.rig.get("DEF-hips").p;
      expect(hips.y).toBeGreaterThan(0.55);
      expect(hips.y).toBeLessThan(1.5);
      expect(Number.isFinite(p.rig.get("DEF-hand.R").q.w)).toBe(true);
    }
  });

  /** The hips never sink into a split and the feet never spread wider than a runner's stride. */
  const sane = (p: ReturnType<typeof player>, what: string): void => {
    const { "DEF-hips": hips, l, r } = { "DEF-hips": p.rig.get("DEF-hips"), l: p.rig.get("DEF-foot.L").p, r: p.rig.get("DEF-foot.R").p };
    expect(hips.restP.y - hips.p.y, what).toBeLessThanOrEqual(MAX_SINK_M + 0.001);
    expect(Math.hypot(l.x - r.x, l.z - r.z), what).toBeLessThan(2 * MAX_SPLAY + 0.08);
    for (const f of [l, r]) expect(Math.hypot(f.x - hips.p.x, f.z - hips.p.z), what).toBeLessThan(MAX_SPLAY + 0.12);
  };

  it("never splits its legs or sits down, whatever the ground does under it: runs, dashes, stops and jumps in place", () => {
    for (let dir = 0; dir < 12; dir++) {
      const a = (dir * Math.PI) / 6;
      for (const [name, speedAt] of Object.entries({
        run: (t: number) => (t < 0.6 ? 6.5 : 0),
        dash: (t: number) => (t < 0.3 ? 6.5 : t < 0.52 ? 13 : 0),
        "stop and back": (t: number) => (t < 0.5 ? 13 : -6.5),
        // The serve's spots, 5 m away, spread over the frames between two snapshots.
        jump: (t: number) => (t > 0.3 && t < 0.35 ? 100 : 0),
      })) {
        const p = player();
        for (let i = 0; i < 90; i++) {
          const v = speedAt(i * DT);
          p.input.vx = Math.sin(a) * v;
          p.input.vz = Math.cos(a) * v;
          p.input.x += p.input.vx * DT;
          p.input.z += p.input.vz * DT;
          p.motion.update(p.input, DT);
          sane(p, `${name} at ${dir * 30}°, frame ${i}`);
        }
      }
    }
  });

  it("does not split for the furthest ball either", () => {
    for (let dir = 0; dir < 12; dir++) {
      const p = player();
      const a = (dir * Math.PI) / 6;
      for (let i = 0; i < 60; i++) {
        if (i === 20) p.motion.strike("drive", { x: Math.sin(a) * 1.95, y: 0.5, z: -6 + Math.cos(a) * 1.95 }, 0.1, { x: 0, z: 1 }, false, 0, 0, -6);
        p.motion.update(p.input, DT);
        sane(p, `reaching at ${dir * 30}°, frame ${i}`);
      }
    }
  });

  it("stands at once, feet under the body, after a reset", () => {
    const p = player();
    p.input.vz = 6.5;
    for (let i = 0; i < 40; i++) {
      p.input.z += 6.5 * DT;
      p.motion.update(p.input, DT);
    }
    p.input.x += 5;
    p.input.vz = 0;
    p.motion.reset();
    p.motion.update(p.input, DT);
    const [l, r] = [p.rig.get("DEF-foot.L").p, p.rig.get("DEF-foot.R").p];
    expect(Math.hypot(l.x - r.x, l.z - r.z)).toBeLessThan(0.5);
    expect(Math.abs(l.y - r.y)).toBeLessThan(0.02);
  });

  it("has the strings within 5 cm of nearly every ball the server lets a player hit", () => {
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let close = 0;
    const n = 400;
    for (let k = 0; k < n; k++) {
      const p = player();
      for (let i = 0; i < 15; i++) p.motion.update(p.input, DT);
      const y = 0.2 + random() * 2.5;
      const d = Math.sqrt(PLAYER.reach ** 2 - (y - PLAYER.racketHeight) ** 2) * Math.sqrt(random());
      const a = random() * Math.PI * 2;
      const ball = new THREE.Vector3(Math.sin(a) * d, y, -6 + Math.cos(a) * d);
      const kind = y > 2.05 ? "smash" : (["drive", "lob", "drop"] as const)[k % 3]!;
      p.motion.strike(kind, ball, 0.1, { x: 0, z: 1 }, false, 0, 0, -6, true);
      for (let i = 0; i < 6; i++) {
        if (i === 5) p.motion.meet();
        p.motion.update(p.input, DT);
      }
      if (p.sweetSpot().distanceTo(ball) < BALL.radius + 0.02 + 0.05) close++;
    }
    expect(close / n).toBeGreaterThan(0.93);
  });

  it("stands upright, never crouched, when nothing is going on", () => {
    const p = player();
    for (let i = 0; i < 120; i++) p.motion.update(p.input, DT);
    const hips = p.rig.get("DEF-hips");
    expect(hips.restP.y - hips.p.y).toBeLessThan(0.04);
  });
});

describe("BallReader", () => {
  const fly = (from: [number, number, number], v: [number, number, number], frames = 12): BallReader => {
    const b = new BallReader();
    for (let i = 0; i < frames; i++) {
      const t = i * DT;
      b.update({ x: from[0] + v[0] * t, y: from[1] + v[1] * t - 4.9 * t * t, z: from[2] + v[2] * t }, DT);
    }
    return b;
  };
  const plan = (): Intercept => ({ t: 0, x: 0, y: 0, z: 0, dist: 0, volley: false });

  it("foresees when a ball reaches a player", () => {
    const b = fly([0, 1, 2], [0, 3, -10]);
    const out = plan();
    expect(b.intercept(0.5, -5, 0, 0, -1, 2, out)).toBe(true);
    expect(out.t).toBeGreaterThan(0.3);
    expect(out.t).toBeLessThan(0.8);
    expect(Math.abs(out.z + 5)).toBeLessThan(1.2);
  });

  it("sees nothing coming from a ball flying away", () => {
    expect(fly([0, 1, -2], [0, 3, 10]).intercept(0, -5, 0, 0, -1, 2, plan())).toBe(false);
  });

  it("tells a held ball from one in play", () => {
    const b = new BallReader();
    b.lastTeam = "A";
    for (let i = 0; i < 20; i++) b.update({ x: 1, y: 0.95, z: -7 }, DT);
    expect(b.heldS).toBeGreaterThan(0.2);
    expect(b.lastTeam).toBeNull();
  });
});

describe("Crew", () => {
  const fake = (team: "A" | "B", x: number, z: number) => {
    const root = new THREE.Group();
    root.position.set(x, 0, z);
    root.rotation.y = z < 0 ? 0 : Math.PI;
    return { root, team, vx: 0, vz: 0, striking: false, update: vi.fn(), strike: vi.fn(), meet: vi.fn(), splitStep: vi.fn(), react: vi.fn(), setHeat: vi.fn() };
  };
  const court = () => {
    const p = { A1: fake("A", -2.5, -5), A2: fake("A", 2.5, -5), B1: fake("B", 2.5, 5), B2: fake("B", -2.5, 5) };
    const crew = new Crew(new Map(Object.entries(p)) as unknown as Map<Slot, Avatar>);
    return { p, crew };
  };
  const shot = (slot: Slot): ShotEvent => ({ slot, kind: "drive", timing: "perfect", pos: { x: 2.5, y: 1, z: 4.5 }, speed: 15, hot: false });

  it("gives the coming ball to the better placed partner only", () => {
    const { p, crew } = court();
    crew.struck(shot("B1"));
    for (let i = 0; i < 12; i++) {
      const t = i * DT;
      crew.update({ x: 2.2, y: 1 + 3 * t - 4.9 * t * t, z: 3 - 11 * t }, DT);
    }
    expect(p.A2.update.mock.lastCall![2]).not.toBeNull();
    expect(p.A1.update.mock.lastCall![2]).toBeNull();
    expect(p.B1.update.mock.lastCall![2]).toBeNull();
  });

  it("swings on the announcement, once, and the other pair split-steps when the ball leaves", () => {
    const { p, crew } = court();
    crew.announce(shot("B1"), 0.1, { x: 0, y: 3, z: -12 });
    expect(p.B1.strike).toHaveBeenCalledWith("drive", { x: 2.5, y: 1, z: 4.5 }, 0.1, { x: 0, y: 3, z: -12 }, expect.any(Boolean), true);
    p.B1.striking = true;
    crew.struck(shot("B1"));
    expect(p.B1.strike).toHaveBeenCalledTimes(1);
    expect(p.B1.meet).toHaveBeenCalled();
    expect(p.A1.splitStep).toHaveBeenCalled();
    expect(p.B2.splitStep).not.toHaveBeenCalled();
  });

  it("takes the racket back for a toss, not for a ball being put in the server's hand", () => {
    const { p, crew } = court();
    const hand = { x: -3, y: 0.95, z: -4.65 };
    for (let i = 0; i < 4; i++) crew.update({ x: 3 - i * 1.5, y: 0.95, z: hand.z }, DT);
    for (let i = 0; i < 20; i++) {
      crew.update({ ...hand }, DT);
      expect(p.A1.update.mock.lastCall![2]).toBeNull();
    }
    for (let i = 1; i < 12; i++) crew.update({ ...hand, y: hand.y + 3.2 * i * DT - 4.9 * (i * DT) ** 2 }, DT);
    expect(p.A1.update.mock.lastCall![2]).not.toBeNull();
    crew.swing("A1", "drive");
    expect(p.A1.strike.mock.lastCall![0]).toBe("serve");
  });

  it("taps rackets when the winners are close, and gives each loser a mood of their own", () => {
    const { p, crew } = court();
    crew.pointWon("A");
    expect(p.A1.react.mock.lastCall![0]).not.toBe("tap");
    expect(p.B1.react.mock.lastCall![0]).not.toBe(p.B2.react.mock.lastCall![0]);
    p.A2.root.position.x = -1;
    crew.pointWon("A");
    expect(p.A1.react).toHaveBeenLastCalledWith("tap", p.A2.root.position);
  });
});
