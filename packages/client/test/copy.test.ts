import { describe, expect, it } from "vitest";
import type { MatchMsg } from "@padel/shared";
import { bannerFor, NAME_TAG_MAX, nameTagText, pointCaption, scoreCall, servePrompt, speedCall, stakeOf, teamLabel } from "../src/hud/copy.js";

describe("teamLabel", () => {
  it("names team A AZUL and team B ROJO", () => {
    expect(teamLabel("A")).toBe("AZUL");
    expect(teamLabel("B")).toBe("ROJO");
  });
});

describe("scoreCall", () => {
  it.each([
    ["15", "0", "FIFTEEN – LOVE"],
    ["0", "30", "LOVE – THIRTY"],
    ["40", "15", "FORTY – FIFTEEN"],
    ["30", "40", "THIRTY – FORTY"],
  ])("calls %s-%s as %s", (s, r, call) => {
    expect(scoreCall(s, r, false)).toBe(call);
  });

  it("puts the server's score first", () => {
    expect(scoreCall("0", "15", false)).toBe("LOVE – FIFTEEN");
    expect(scoreCall("15", "0", false)).toBe("FIFTEEN – LOVE");
  });

  it("calls equal scores below 40 ALL", () => {
    expect(scoreCall("0", "0", false)).toBe("LOVE ALL");
    expect(scoreCall("15", "15", false)).toBe("FIFTEEN ALL");
    expect(scoreCall("30", "30", false)).toBe("THIRTY ALL");
  });

  it("calls deuce GOLDEN POINT", () => {
    expect(scoreCall("40", "40", false)).toBe("GOLDEN POINT");
  });

  it("calls a tiebreak in digits, server first, even when level", () => {
    expect(scoreCall("5", "3", true)).toBe("5 – 3");
    expect(scoreCall("2", "6", true)).toBe("2 – 6");
    expect(scoreCall("4", "4", true)).toBe("4 – 4");
  });
});

describe("bannerFor", () => {
  it("gives points no banner", () => {
    expect(bannerFor("point", "A", 0, 0, null)).toBeNull();
  });

  it("calls a game with the games line, Azul first", () => {
    expect(bannerFor("game", "A", 4, 3, null)).toEqual({
      title: "GAME",
      sub: "AZUL 4 – 3 ROJO",
      tone: "team",
      team: "A",
    });
    expect(bannerFor("game", "B", 2, 5, null)).toEqual({
      title: "GAME",
      sub: "AZUL 2 – 5 ROJO",
      tone: "team",
      team: "B",
    });
  });

  it("calls the set with the winner and the winner's games first", () => {
    expect(bannerFor("set", "B", 4, 6, null)).toEqual({
      title: "SET & MATCH",
      sub: "ROJO WINS 6 – 4",
      tone: "team",
      team: "B",
    });
    expect(bannerFor("set", "A", 7, 6, null)?.sub).toBe("AZUL WINS 7 – 6");
  });

  it("calls a first-serve fault FAULT with the reason", () => {
    expect(bannerFor("fault", null, 1, 1, "Into the net")).toEqual({
      title: "FAULT",
      sub: "Into the net",
      tone: "fault",
      team: null,
    });
  });

  it("calls a fault with a point winner DOUBLE FAULT", () => {
    expect(bannerFor("fault", "B", 1, 1, "SERVE LONG")).toEqual({
      title: "DOUBLE FAULT",
      sub: "SERVE LONG",
      tone: "fault",
      team: "B",
    });
  });

  it("calls a let LET, REPLAY THE SERVE", () => {
    expect(bannerFor("let", null, 0, 0, null)).toEqual({
      title: "LET",
      sub: "REPLAY THE SERVE",
      tone: "neutral",
      team: null,
    });
  });

  it("calls the match start MATCH, AZUL vs ROJO", () => {
    expect(bannerFor("start", null, 0, 0, null)).toEqual({
      title: "MATCH",
      sub: "AZUL vs ROJO",
      tone: "neutral",
      team: null,
    });
  });

  it("calls a set reset RESET with no sub line", () => {
    expect(bannerFor("reset", null, 0, 0, null)).toEqual({
      title: "RESET",
      sub: null,
      tone: "neutral",
      team: null,
    });
  });
});

describe("servePrompt", () => {
  const serve = { phase: "serve" as const, awaitingServe: true, tossing: false, serverSlot: "A1" as const };
  const warmup = { phase: "warmup" as const, awaitingServe: false, tossing: false, serverSlot: null };

  it("tells a player warming up alone that the Bots are coming, or how to call them once cleared", () => {
    expect(servePrompt(warmup, "player", "A1", true)).toEqual({ text: "WARM-UP · THE BOTS ARE WALKING ON" });
    expect(servePrompt(warmup, "player", "A1", true, true)).toEqual({ text: "WARM-UP · PRESS B TO ADD A BOT" });
  });

  it("says nothing in warm-up to a spectator, or when no seat is open", () => {
    expect(servePrompt(warmup, "spectator", null, true)).toBeNull();
    expect(servePrompt(warmup, "player", "A1", false)).toBeNull();
  });

  it("gives the server the toss and strike instructions, and everyone else the server", () => {
    expect(servePrompt(serve, "player", "A1", false)).toEqual({ text: "Toss the ball", key: "SPACE" });
    expect(servePrompt({ ...serve, tossing: true }, "player", "A1", false)).toEqual({ text: "Click at the top", key: "LMB", meter: true });
    expect(servePrompt(serve, "player", "B1", false)).toEqual({ server: "A1" });
    expect(servePrompt(serve, "spectator", null, true)).toEqual({ server: "A1" });
  });

  it("is hidden once the serve is struck, and before any match state", () => {
    expect(servePrompt({ ...serve, phase: "rally", awaitingServe: false }, "player", "A1", false)).toBeNull();
    expect(servePrompt(null, "player", "A1", true)).toBeNull();
  });
});

describe("pointCaption", () => {
  const ctx = { hitter: "WAWRINKA", shots: 24 };

  it("gives an ordinary point its team and why it ended", () => {
    expect(pointCaption("B", null, "DOUBLE BOUNCE", ctx)).toEqual({ title: "POINT ROJO", sub: "DOUBLE BOUNCE", tone: "team", team: "B" });
  });

  it("gives a special point its name and the player's", () => {
    expect(pointCaption("A", "ace", "NOT RETURNED", ctx)).toMatchObject({ title: "ACE", sub: "WAWRINKA" });
    expect(pointCaption("A", "byThree", null, ctx)).toMatchObject({ title: "BY THREE", sub: "WAWRINKA" });
    expect(pointCaption("A", "smash", null, ctx).title).toBe("SMASH WINNER");
    expect(pointCaption("A", "drop", null, { hitter: null, shots: 5 })).toMatchObject({ title: "DROP SHOT", sub: null });
  });

  it("counts the Shots of a long rally instead of naming one player", () => {
    expect(pointCaption("A", "longRally", null, ctx)).toMatchObject({ title: "LONG RALLY", sub: "24 SHOTS" });
  });
});

describe("stakeOf", () => {
  const at = (over: Partial<MatchMsg>) =>
    ({ phase: "serve", serverSlot: "A1", pointA: "0", pointB: "0", gamesA: 0, gamesB: 0, tiebreak: false, ...over }) as MatchMsg;

  it("is nothing for an ordinary point, a game point of the server's, the warm-up or a finished match", () => {
    expect(stakeOf(null)).toBeNull();
    expect(stakeOf(at({ pointA: "30", pointB: "30" }))).toBeNull();
    expect(stakeOf(at({ pointA: "40", pointB: "15" }))).toBeNull();
    expect(stakeOf(at({ phase: "over", gamesA: 5, pointA: "40" }))).toBeNull();
    expect(stakeOf(at({ phase: "warmup" }))).toBeNull();
  });

  it("is a break point when the receivers are a point from the game", () => {
    expect(stakeOf(at({ pointA: "15", pointB: "40" }))).toEqual({ kind: "break", text: "BREAK POINT", team: "B" });
    expect(stakeOf(at({ serverSlot: "B2", pointA: "40", pointB: "30" }))?.team).toBe("A");
  });

  it("is a match point when the game would win the set by two", () => {
    expect(stakeOf(at({ gamesA: 5, gamesB: 3, pointA: "40", pointB: "15" }))).toEqual({ kind: "match", text: "MATCH POINT", team: "A" });
    expect(stakeOf(at({ gamesA: 5, gamesB: 5, pointA: "40" }))).toBeNull();
    expect(stakeOf(at({ gamesA: 5, gamesB: 6, pointB: "40" }))).toMatchObject({ kind: "match", team: "B" });
  });

  it("is golden at 40–40, and golden for the match when one team would win it", () => {
    expect(stakeOf(at({ pointA: "40", pointB: "40" }))).toEqual({ kind: "golden", text: "GOLDEN POINT", team: null });
    expect(stakeOf(at({ gamesA: 5, gamesB: 4, pointA: "40", pointB: "40" }))).toEqual({ kind: "match", text: "GOLDEN MATCH POINT", team: "A" });
  });

  it("reads a tiebreak in points, two clear", () => {
    const tb = { tiebreak: true, gamesA: 6, gamesB: 6 };
    expect(stakeOf(at({ ...tb, pointA: "6", pointB: "5" }))).toMatchObject({ kind: "match", team: "A" });
    expect(stakeOf(at({ ...tb, pointA: "6", pointB: "6" }))).toBeNull();
    expect(stakeOf(at({ ...tb, pointA: "40", pointB: "3" }))?.kind).toBe("match");
  });
});

describe("speedCall", () => {
  it("shows Smashes, serves and hot Shots in km/h, and nothing else", () => {
    expect(speedCall({ kind: "smash", speed: 32.8, hot: false })).toEqual({ label: "SMASH", kmh: 118 });
    expect(speedCall({ kind: "serve", speed: 15, hot: false })).toEqual({ label: "SERVE", kmh: 54 });
    expect(speedCall({ kind: "drive", speed: 20, hot: true })).toEqual({ label: "HOT DRIVE", kmh: 72 });
    expect(speedCall({ kind: "drive", speed: 20, hot: false })).toBeNull();
    expect(speedCall({ kind: "smash" })).toBeNull();
  });
});

describe("nameTagText", () => {
  it("shows a Bot's surname, uppercased", () => {
    expect(nameTagText("Bot Stan Wawrinka", true)).toBe("WAWRINKA");
    expect(nameTagText("Bot Mr Bean", true)).toBe("BEAN");
    expect(nameTagText("Bot Monsieur Léman", true)).toBe("LÉMAN");
    expect(nameTagText("Bot Heidi", true)).toBe("HEIDI");
    expect(nameTagText("Bot Fribourg-Gottéron", true)).toBe("GOTTÉRON");
  });

  it("shows a person's nickname as typed", () => {
    expect(nameTagText("Thomas", false)).toBe("Thomas");
    expect(nameTagText("Bot Fan", false)).toBe("Bot Fan");
  });

  it("cuts a long name with an ellipsis, at NAME_TAG_MAX characters", () => {
    expect(nameTagText("Bot Rosti Kartoffelpuffer", true)).toBe("KARTOFFELPU…");
    expect(nameTagText("Bot Rosti Kartoffelpuffer", true)).toHaveLength(NAME_TAG_MAX);
    expect(nameTagText("Supercalifragilistic", false)).toBe("Supercalifr…");
    expect(nameTagText("Twelve chars", false)).toBe("Twelve chars");
  });
});
