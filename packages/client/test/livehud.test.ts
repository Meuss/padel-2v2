import { DASH, HEAT, SERVE, TOSS, tossApex, tossOffset } from "@padel/shared";
import { describe, expect, it } from "vitest";
import { RALLY_TIERS, rallyTier } from "../src/hud/readout.js";
import { TossClock, tossMeter } from "../src/hud/servecue.js";
import { platePlace, statusModel } from "../src/hud/status.js";

describe("statusModel", () => {
  it("fills a pip per perfect Timing and is hot when full", () => {
    expect(statusModel(1, 0)).toEqual({ heat: 1, hot: false, dash: 1 });
    expect(statusModel(HEAT.max, 0).hot).toBe(true);
  });

  it("empties the Dash bar on use and refills it over the cooldown", () => {
    expect(statusModel(0, DASH.cooldownS).dash).toBe(0);
    expect(statusModel(0, DASH.cooldownS / 2).dash).toBeCloseTo(0.5);
  });

  it("shows a cold, ready player before the first snapshot", () => {
    expect(statusModel(undefined, undefined)).toEqual({ heat: 0, hot: false, dash: 1 });
  });
});

describe("platePlace", () => {
  it("sits under the ring, and stays inside the window at the baseline", () => {
    expect(platePlace(500.4, 600, 20, 900)).toEqual({ x: 500, y: 600 });
    expect(platePlace(500, 895, 20, 900).y).toBe(874);
  });
});

describe("rallyTier", () => {
  it("hides a short rally and gains weight at each threshold", () => {
    expect(rallyTier(0)).toBe(0);
    expect(rallyTier(RALLY_TIERS[0] - 1)).toBe(0);
    expect(RALLY_TIERS.map(rallyTier)).toEqual([1, 2, 3]);
  });
});

describe("the toss meter", () => {
  const START = 5_000;
  const y = (ms: number) => SERVE.height + (ms <= START ? 0 : tossOffset((ms - START) / 1000));

  it("finds the top of the toss from snapshots, whenever they fall", () => {
    const clock = new TossClock();
    for (const ms of [4_950, 4_990, 5_030, 5_070, 5_110]) clock.add(ms, y(ms));
    expect(clock.apexMs).toBeCloseTo(START + tossApex() * 1000, 3);
    clock.reset();
    expect(clock.apexMs).toBeNull();
  });

  it("says nothing while the ball is still in the hand", () => {
    const clock = new TossClock();
    for (const ms of [4_900, 4_950, 5_000]) clock.add(ms, y(ms));
    expect(clock.apexMs).toBeNull();
  });

  it("has its marker in the middle at the top, and is perfect exactly inside the serve's window", () => {
    expect(tossMeter(1000, 1000)).toEqual({ at: 0.5, perfect: true });
    const w = TOSS.perfectWindowS * 1000;
    expect(tossMeter(1000 + w - 1, 1000).perfect).toBe(true);
    expect(tossMeter(1000 + w + 1, 1000).perfect).toBe(false);
    expect(tossMeter(0, 1000).at).toBe(0);
  });
});
