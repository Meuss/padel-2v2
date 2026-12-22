import { describe, expect, it } from "vitest";
import { cardOffersReset, controlRows, escapeCloses, legendRows, nextLevel } from "../src/hud/controls.js";

const keysOf = (rows: { keys: string[] }[]) => rows.map((r) => r.keys.join("+"));

describe("controlRows", () => {
  it("gives a Player WASD and the arrow keys to move, and Shift to dash", () => {
    const { move } = controlRows("player");
    expect(keysOf(move)).toEqual(["WASD", "ARROWS", "SHIFT"]);
  });

  it("gives a Player left click for the Drive, right click for the Lob and Q for the Drop, then the automatic Smash", () => {
    const { hit } = controlRows("player");
    expect(hit[0]).toEqual({ keys: ["LMB"], label: "Drive" });
    expect(hit[1]).toEqual({ keys: ["RMB"], label: "Lob" });
    expect(hit[2]).toEqual({ keys: ["Q"], label: "Drop" });
    expect(hit.some((r) => r.keys.length === 0 && r.label === "A high ball near the net becomes a Smash")).toBe(true);
  });

  it("gives a Player the serve, react, sound, skip and bot keys", () => {
    const { other } = controlRows("player");
    expect(other[0]).toEqual({ keys: ["SPACE"], label: "Serve", note: "SPACE to toss · CLICK at the top" });
    expect(keysOf(other)).toEqual(["SPACE", "E", "M", "ENTER", "B+N"]);
    expect(other.map((r) => r.label)).toEqual(["Serve", "React", "Sound", "Skip replay", "Add / clear bots"]);
  });

  it("gives a Spectator only TAKE SEAT and M: nothing to move, hit or serve with", () => {
    const rows = controlRows("spectator");
    expect(rows.move).toEqual([]);
    expect(rows.hit).toEqual([]);
    expect(keysOf(rows.other)).toEqual(["TAKE SEAT", "M"]);
  });
});

describe("legendRows", () => {
  it("shows a Player the three Shots, the dash and the serve", () => {
    expect(legendRows("player")).toEqual([
      { keys: ["LMB"], label: "Drive" },
      { keys: ["RMB"], label: "Lob" },
      { keys: ["Q"], label: "Drop" },
      { keys: ["SHIFT"], label: "Dash" },
      { keys: ["SPACE"], label: "Serve" },
    ]);
  });

  it("shows a Spectator nothing beside the ? key", () => {
    expect(legendRows("spectator")).toEqual([]);
  });
});

describe("nextLevel", () => {
  it("steps through the Bots' levels and starts again", () => {
    expect(nextLevel("rookie")).toBe("club");
    expect(nextLevel("club")).toBe("pro");
    expect(nextLevel("pro")).toBe("rookie");
  });
});

describe("escapeCloses", () => {
  it("closes the controls card first, then the emote tray, else nothing", () => {
    expect(escapeCloses({ controlsCard: true, tray: true })).toBe("controls");
    expect(escapeCloses({ controlsCard: false, tray: true })).toBe("tray");
    expect(escapeCloses({ controlsCard: false, tray: false })).toBeNull();
  });
});

describe("cardOffersReset", () => {
  it("puts the Reset-the-set vote in the Players' card only", () => {
    expect(cardOffersReset("player")).toBe(true);
    expect(cardOffersReset("spectator")).toBe(false);
  });
});
