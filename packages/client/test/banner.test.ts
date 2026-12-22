import { MATCH, type MatchMsg } from "@padel/shared";
import { describe, expect, it } from "vitest";
import { BANNER_MS, BannerQueue, bannerForMatch, type BannerItem } from "../src/hud/banner.js";

function msg(over: Partial<MatchMsg> = {}): MatchMsg {
  return {
    t: "match",
    phase: "serve",
    pointA: "0",
    pointB: "0",
    gamesA: 0,
    gamesB: 0,
    tiebreak: false,
    sideA: -1,
    serverSlot: "A1",
    serveBox: "deuce",
    awaitingServe: true,
    tossing: false,
    event: null,
    eventKind: null,
    eventTeam: null,
    pointTag: null,
    reason: null,
    highlight: null,
    winner: null,
    stats: null,
    ...over,
  };
}

const item = (title: string, durationMs = 1000): BannerItem => ({
  copy: { title, sub: null, tone: "neutral", team: null },
  size: "big",
  durationMs,
});

describe("BannerQueue", () => {
  it("shows nothing until a Banner arrives", () => {
    expect(new BannerQueue().current(0)).toBeNull();
  });

  it("holds a Banner for its duration, then expires it", () => {
    const q = new BannerQueue();
    const a = item("GAME", 2200);
    q.show(a, 1000);
    expect(q.current(1000)).toBe(a);
    expect(q.current(3199)).toBe(a);
    expect(q.current(3200)).toBeNull();
    expect(q.current(5000)).toBeNull();
  });

  it("replaces the Banner on screen and never stacks", () => {
    const q = new BannerQueue();
    const a = item("FAULT", 1600);
    const b = item("GAME", 2200);
    q.show(a, 0);
    q.show(b, 500);
    expect(q.current(600)).toBe(b);
    // The replacement runs its full duration from when it arrived…
    expect(q.current(2699)).toBe(b);
    // …and once it expires the earlier Banner does not come back.
    expect(q.current(2700)).toBeNull();
  });

  it("keeps a Banner with no end until it is replaced or cleared", () => {
    const q = new BannerQueue();
    const set = item("SET & MATCH", Infinity);
    q.show(set, 0);
    expect(q.current(600_000)).toBe(set);
    q.clear();
    expect(q.current(600_001)).toBeNull();
  });
});

describe("Banner durations", () => {
  it("is 1.6 s for a fault or let, 2.2 s for a start or reset, and a game is over before the next serve is set up", () => {
    expect(BANNER_MS.fault).toBe(1600);
    expect(BANNER_MS.let).toBe(1600);
    for (const k of ["game", "golden", "match", "tag", "point"] as const) {
      expect(BANNER_MS[k] + 180).toBeLessThan(MATCH.betweenPointMs); // 180 ms: the wipe out
    }
    expect(BANNER_MS.start).toBe(2200);
    expect(BANNER_MS.reset).toBe(2200);
  });

  it("keeps the Set Banner up until the Final card takes over", () => {
    expect(BANNER_MS.set).toBe(Infinity);
  });
});

describe("bannerForMatch", () => {
  const rally = msg({ phase: "rally", awaitingServe: false });

  it("is null without a new event", () => {
    expect(bannerForMatch(msg(), rally)).toBeNull();
    const fault = msg({ phase: "between", event: "FAULT", eventKind: "fault", reason: "Into the net" });
    // The same event re-sent (another field changed) is not a new Banner.
    expect(bannerForMatch({ ...fault, awaitingServe: false }, fault)).toBeNull();
  });

  it("waits for a previous state, so joining mid-break shows no stale Banner", () => {
    expect(bannerForMatch(msg({ event: "GAME — AZUL", eventKind: "game", eventTeam: "A", gamesA: 1 }), null)).toBeNull();
  });

  it("gives a game its Banner and duration", () => {
    const b = bannerForMatch(msg({ event: "GAME — AZUL", eventKind: "game", eventTeam: "A", gamesA: 3, gamesB: 2 }), rally);
    expect(b).toEqual({
      copy: { title: "GAME", sub: "AZUL 3 – 2 ROJO", tone: "team", team: "A" },
      size: "big",
      durationMs: BANNER_MS.game,
    });
  });

  it("gives a fault the short duration", () => {
    const b = bannerForMatch(msg({ phase: "between", event: "FAULT", eventKind: "fault", reason: "Into the net" }), rally);
    expect(b?.copy.title).toBe("FAULT");
    expect(b?.copy.tone).toBe("fault");
    expect(b?.size).toBe("caption");
    expect(b?.durationMs).toBe(1600);
  });

  it("gives a plain point only a short caption: who won it and why", () => {
    const m = msg({ phase: "between", event: "POINT — AZUL", eventKind: "point", eventTeam: "A", pointA: "30", pointB: "15", reason: "INTO THE NET" });
    expect(bannerForMatch(m, rally)).toEqual({
      copy: { title: "POINT AZUL", sub: "INTO THE NET", tone: "team", team: "A" },
      size: "caption",
      durationMs: BANNER_MS.point,
    });
    expect(BANNER_MS.point).toBeLessThan(BANNER_MS.game);
  });

  it("names a special point and its player, and keeps the big Banner for a by-three", () => {
    const won = { phase: "between", event: "POINT — AZUL", eventKind: "point", eventTeam: "A", pointA: "15" } as const;
    const ctx = { hitter: "WAWRINKA", shots: 7 };
    expect(bannerForMatch(msg({ ...won, pointTag: "smash" }), rally, ctx)).toMatchObject({ copy: { title: "SMASH WINNER", sub: "WAWRINKA" }, size: "tag" });
    expect(bannerForMatch(msg({ ...won, pointTag: "byThree" }), rally, ctx)).toMatchObject({ copy: { title: "BY THREE", sub: "WAWRINKA" }, size: "big" });
  });

  it("says how a game was won when the winning point was special", () => {
    const m = msg({ event: "GAME — AZUL", eventKind: "game", eventTeam: "A", gamesA: 3, gamesB: 2, pointTag: "ace" });
    expect(bannerForMatch(m, rally, { hitter: "Ana", shots: 1 })?.copy.sub).toBe("ACE Ana · AZUL 3 – 2 ROJO");
  });

  it("announces a team's first match point of a game, then treats the next ones as points", () => {
    const at = { phase: "between", eventKind: "point", gamesA: 5, gamesB: 2, pointA: "40" } as const;
    const first = msg({ ...at, event: "POINT — AZUL", eventTeam: "A", pointB: "15" });
    expect(bannerForMatch(first, msg({ ...rally, gamesA: 5, gamesB: 2, pointA: "30", pointB: "15" }))).toMatchObject({
      copy: { title: "MATCH POINT", sub: "AZUL 5 – 2 ROJO · 40 – 15", team: "A" },
      size: "big",
    });
    const saved = msg({ ...at, event: "POINT — ROJO", eventTeam: "B", pointB: "30" });
    expect(bannerForMatch(saved, msg({ ...rally, gamesA: 5, gamesB: 2, pointA: "40", pointB: "15" }))?.size).toBe("caption");
  });

  it("calls GOLDEN POINT when a point makes it 40–40", () => {
    const m = msg({
      phase: "between",
      event: "POINT — ROJO",
      eventKind: "point",
      eventTeam: "B",
      pointA: "40",
      pointB: "40",
      gamesA: 5,
      gamesB: 4,
    });
    expect(bannerForMatch(m, rally)).toEqual({
      copy: { title: "GOLDEN POINT", sub: "AZUL 5 – 4 ROJO · 40 – 40", tone: "neutral", team: null },
      size: "big",
      durationMs: BANNER_MS.golden,
    });
  });

  it("calls GOLDEN POINT when a double fault makes it 40–40", () => {
    const m = msg({ event: "DOUBLE FAULT", eventKind: "fault", eventTeam: "B", pointA: "40", pointB: "40" });
    expect(bannerForMatch(m, rally)?.copy.title).toBe("GOLDEN POINT");
  });

  it("does not call GOLDEN POINT in a tiebreak", () => {
    const m = msg({ event: "POINT — AZUL", eventKind: "point", eventTeam: "A", pointA: "40", pointB: "40", tiebreak: true });
    expect(bannerForMatch(m, rally)?.copy.title).not.toBe("GOLDEN POINT");
  });

  it("opens the new match with MATCH when the Rematch passes after the Final card", () => {
    const over = msg({ phase: "over", event: "SET & MATCH", eventKind: "set", eventTeam: "A", winner: "A" });
    const rematch = msg({ event: "RESET", eventKind: "reset" });
    expect(bannerForMatch(rematch, over)).toEqual({
      copy: { title: "MATCH", sub: "AZUL vs ROJO", tone: "neutral", team: null },
      size: "big",
      durationMs: BANNER_MS.start,
      top: true,
    });
    // A reset mid-match stays RESET.
    expect(bannerForMatch(rematch, rally)?.copy.title).toBe("RESET");
  });
});
