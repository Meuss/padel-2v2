import { describe, expect, it } from "vitest";
import { BOARD_W, boardMessages, layoutBoard, type BoardState } from "../src/world/boards.js";

const inMatch: BoardState = {
  phase: "rally",
  gamesA: 3,
  gamesB: 2,
  pointA: "30",
  pointB: "15",
  names: ["Ana", "Bot Heidi", "Leo", "Bot Mr Bean"],
  reaction: null,
};

describe("boardMessages", () => {
  it("shows the club name and warm-up before a match", () => {
    expect(
      boardMessages({ ...inMatch, phase: "warmup", gamesA: 0, gamesB: 0, pointA: "0", pointB: "0" }),
    ).toEqual(["MEUSS PADEL CLUB", "WARM-UP"]);
  });

  it("shows games, points and the seated names in a match", () => {
    expect(boardMessages(inMatch)).toEqual([
      "MEUSS PADEL CLUB",
      "AZUL 3 · 2 ROJO",
      "30 – 15",
      "ANA · BOT HEIDI  VS  LEO · BOT MR BEAN",
    ]);
  });

  it("appends the current reaction as a final shout", () => {
    const msgs = boardMessages({ ...inMatch, reaction: "gg" });
    expect(msgs.at(-1)).toBe("GG!");
    expect(msgs).toHaveLength(5);
  });

  it("puts FINAL right after the club name when the match is over", () => {
    const msgs = boardMessages({ ...inMatch, phase: "over" });
    expect(msgs[0]).toBe("MEUSS PADEL CLUB");
    expect(msgs[1]).toBe("FINAL");
    expect(msgs[2]).toBe("AZUL 3 · 2 ROJO");
  });

  it("uppercases names and never emits empty strings", () => {
    const msgs = boardMessages({ ...inMatch, names: ["ana", "", "  ", ""] });
    expect(msgs).not.toContain("");
    expect(msgs.at(-1)).toBe("ANA");
    expect(boardMessages({ ...inMatch, names: [] })).toEqual([
      "MEUSS PADEL CLUB",
      "AZUL 3 · 2 ROJO",
      "30 – 15",
    ]);
  });
});

describe("layoutBoard", () => {
  const end = (l: ReturnType<typeof layoutBoard>, widths: number[]) =>
    Math.max(...l.items.map((i) => i.x + widths[i.message]! * l.scale));

  it("repeats short messages in whole cycles that fill the strip exactly", () => {
    const widths = [600, 300];
    const l = layoutBoard(widths, BOARD_W);
    expect(l.scale).toBe(1);
    expect(l.items.length % widths.length).toBe(0);
    expect(l.items.length).toBeGreaterThan(widths.length);
    const drawn = l.items.reduce((n, i) => n + widths[i.message]! + l.gap, 0);
    expect(drawn).toBeCloseTo(BOARD_W, 6);
  });

  it("shrinks the type evenly for long names, and keeps them inside the strip", () => {
    const widths = [600, 400, 200, 2700];
    const l = layoutBoard(widths, BOARD_W);
    expect(l.scale).toBeLessThan(1);
    expect(l.items.map((i) => i.message)).toEqual([0, 1, 2, 3]);
    expect(end(l, widths)).toBeLessThanOrEqual(BOARD_W);
  });

  it("drops the last message rather than squeeze the type past reading", () => {
    const l = layoutBoard([600, 400, 200, 6000], BOARD_W);
    expect(l.items.some((i) => i.message === 3)).toBe(false);
    expect(l.scale).toBe(1);
  });

  it("has nothing to lay out without messages", () => {
    expect(layoutBoard([], BOARD_W).items).toEqual([]);
  });
});
