/**
 * English broadcast copy for the match graphics (score call, Banner); the team names stay AZUL / ROJO.
 * Pure: no DOM, so it is unit tested directly.
 */
import { MATCH, type BotLevel, type MatchEventKind, type MatchMsg, type PointTag, type Role, type ShotKind, type Slot, type Team } from "@padel/shared";

/** Spaced en dash, the separator in every score line. */
const DASH = " – ";

const POINT_WORDS: Record<string, string> = {
  "0": "LOVE",
  "15": "FIFTEEN",
  "30": "THIRTY",
  "40": "FORTY",
  // Only reachable with golden point turned off.
  Ad: "ADVANTAGE",
};

export function teamLabel(t: Team): "AZUL" | "ROJO" {
  return t === "A" ? "AZUL" : "ROJO";
}

function pointWord(label: string): string {
  return POINT_WORDS[label] ?? label.toUpperCase();
}

/** English score call, server's score first. pointServer/pointReceiver are MatchMsg point labels. */
export function scoreCall(pointServer: string, pointReceiver: string, tiebreak: boolean): string {
  if (tiebreak) return `${pointServer}${DASH}${pointReceiver}`;
  if (pointServer === pointReceiver) {
    return pointServer === "40" ? "GOLDEN POINT" : `${pointWord(pointServer)} ALL`;
  }
  return `${pointWord(pointServer)}${DASH}${pointWord(pointReceiver)}`;
}

export interface BannerCopy {
  title: string;
  sub: string | null;
  tone: "team" | "fault" | "neutral";
  team: Team | null;
}

/** The Banner for a point that makes it 40–40: the games, then the points (as in comp 3). */
export function goldenPointBanner(gamesA: number, gamesB: number): BannerCopy {
  return { title: "GOLDEN POINT", sub: `AZUL ${gamesA}${DASH}${gamesB} ROJO · 40${DASH}40`, tone: "neutral", team: null };
}

/** The Banner for a point that brings a team to its first match point: whose it is, and the score. */
export function matchPointBanner(team: Team, m: Pick<MatchMsg, "gamesA" | "gamesB" | "pointA" | "pointB">): BannerCopy {
  const [games, points] = [`${m.gamesA}${DASH}${m.gamesB}`, `${m.pointA}${DASH}${m.pointB}`];
  return { title: "MATCH POINT", sub: `AZUL ${games} ROJO · ${points}`, tone: "team", team };
}

const TAG_WORDS: Record<PointTag, string> = {
  ace: "ACE",
  smash: "SMASH WINNER",
  byThree: "BY THREE",
  drop: "DROP SHOT",
  longRally: "LONG RALLY",
};

/** What the page saw of the point that just ended: who struck the winner, and how many Shots it took. */
export interface PointContext {
  /** Short display name of the winning Team's last hitter; null when it was not seen. */
  hitter: string | null;
  shots: number;
}

/** What made a point special and whose doing it was ("ACE", "WAWRINKA"), or the length of a long rally. Pure. */
export function tagCopy(tag: PointTag, ctx: PointContext): { title: string; sub: string | null } {
  if (tag === "longRally") return { title: TAG_WORDS.longRally, sub: ctx.shots > 0 ? `${ctx.shots} SHOTS` : null };
  return { title: TAG_WORDS[tag], sub: ctx.hitter };
}

/** The caption for a point: its tag and the player's name, else the team and why the point ended. Pure. */
export function pointCaption(team: Team, tag: PointTag | null, reason: string | null, ctx: PointContext): BannerCopy {
  if (tag) return { ...tagCopy(tag, ctx), tone: "team", team };
  return { title: `POINT ${teamLabel(team)}`, sub: reason, tone: "team", team };
}

// ── What a point is worth ────────────────────────────────────────────────────

/** What hangs on the next point: `team` is who can win it; null when it decides for both. */
export interface Stake {
  kind: "match" | "golden" | "break";
  text: string;
  team: Team | null;
}

const other = (t: Team): Team => (t === "A" ? "B" : "A");

/** Whether `t` wins the set (so the Match) by taking the next point. */
function winsMatch(m: MatchMsg, t: Team): boolean {
  const [points, theirs] = t === "A" ? [m.pointA, m.pointB] : [m.pointB, m.pointA];
  if (m.tiebreak) {
    const [mine, them] = [Number(points) + 1, Number(theirs)];
    return mine >= MATCH.tiebreakTo && mine - them >= 2;
  }
  const [games, theirGames] = t === "A" ? [m.gamesA + 1, m.gamesB] : [m.gamesB + 1, m.gamesA];
  return points === "40" && games >= MATCH.gamesToWinSet && games - theirGames >= MATCH.setWinBy;
}

/**
 * The stake of the point being played or about to be: a match point outranks a golden point,
 * which outranks a break point. Null for an ordinary point, and outside a Match. Pure.
 */
export function stakeOf(m: MatchMsg | null): Stake | null {
  if (!m || (m.phase !== "serve" && m.phase !== "rally" && m.phase !== "between")) return null;
  const golden = !m.tiebreak && m.pointA === "40" && m.pointB === "40";
  const a = winsMatch(m, "A");
  const b = winsMatch(m, "B");
  if (a || b) {
    const team = a && b ? null : a ? "A" : "B";
    return { kind: "match", text: golden ? "GOLDEN MATCH POINT" : "MATCH POINT", team };
  }
  if (golden) return { kind: "golden", text: "GOLDEN POINT", team: null };
  if (m.tiebreak || !m.serverSlot) return null;
  const receiver = other(m.serverSlot.startsWith("A") ? "A" : "B");
  return (receiver === "A" ? m.pointA : m.pointB) === "40" ? { kind: "break", text: "BREAK POINT", team: receiver } : null;
}

// ── Shot speed ───────────────────────────────────────────────────────────────

const SHOT_WORDS: Record<ShotKind, string> = { drive: "DRIVE", lob: "LOB", drop: "DROP", smash: "SMASH", serve: "SERVE" };

/** The speed readout for a Shot ("SMASH", 118), or null for a Shot that gets none: only Smashes, serves and hot Shots do. Pure. */
export function speedCall(shot: { kind: ShotKind; speed?: number; hot?: boolean }): { label: string; kmh: number } | null {
  if (!shot.speed || !(shot.hot || shot.kind === "smash" || shot.kind === "serve")) return null;
  const word = SHOT_WORDS[shot.kind];
  return { label: shot.hot ? `HOT ${word}` : word, kmh: Math.round(shot.speed * 3.6) };
}

/** The Bots' level as it is written on screen. */
export function botLevelLabel(level: BotLevel): string {
  return level.toUpperCase();
}

/**
 * The between-point Banner for a match event, or null when the event gets none (points only
 * update the score bug and the score call). A fault that hands a team the point is a double fault.
 */
export function bannerFor(
  kind: MatchEventKind,
  team: Team | null,
  gamesA: number,
  gamesB: number,
  reason: string | null,
): BannerCopy | null {
  switch (kind) {
    case "point":
      return null;
    case "game":
      return { title: "GAME", sub: `AZUL ${gamesA}${DASH}${gamesB} ROJO`, tone: "team", team };
    case "set": {
      if (team === null) {
        return { title: "SET & MATCH", sub: `AZUL ${gamesA}${DASH}${gamesB} ROJO`, tone: "team", team };
      }
      const [won, lost] = team === "A" ? [gamesA, gamesB] : [gamesB, gamesA];
      return { title: "SET & MATCH", sub: `${teamLabel(team)} WINS ${won}${DASH}${lost}`, tone: "team", team };
    }
    case "fault":
      return { title: team === null ? "FAULT" : "DOUBLE FAULT", sub: reason, tone: "fault", team };
    case "let":
      return { title: "LET", sub: "REPLAY THE SERVE", tone: "neutral", team: null };
    case "start":
      return { title: "MATCH", sub: "AZUL vs ROJO", tone: "neutral", team: null };
    case "reset":
      return { title: "RESET", sub: null, tone: "neutral", team: null };
  }
}

/**
 * The serve-prompt lower third: a line of text (after a key to press, and with the toss meter when
 * `meter` is set), or "<server's name> to serve" (`server`).
 */
export type ServePrompt = { text: string; key?: "SPACE" | "LMB"; meter?: true } | { server: Slot };

/**
 * What the serve-prompt lower third says: the toss and strike instructions for the server, the
 * server's name for everyone else, and, for a Player warming up with a seat open (a first solo
 * visit), that Bots are about to fill the court (or how to call them). Null hides it. Pure.
 */
export function servePrompt(
  m: Pick<MatchMsg, "phase" | "awaitingServe" | "tossing" | "serverSlot"> | null,
  role: Role,
  selfSlot: Slot | null,
  seatOpen: boolean,
  /** We cleared the Bots: they stay away until asked for. */
  botsAway = false,
): ServePrompt | null {
  if (!m) return null;
  if (m.phase === "warmup") {
    if (role !== "player" || !seatOpen) return null;
    return { text: botsAway ? "WARM-UP · PRESS B TO ADD A BOT" : "WARM-UP · THE BOTS ARE WALKING ON" };
  }
  if (m.phase !== "serve" || !m.awaitingServe || !m.serverSlot) return null;
  if (m.serverSlot === selfSlot) {
    return m.tossing ? { text: "Click at the top", key: "LMB", meter: true } : { text: "Toss the ball", key: "SPACE" };
  }
  return { server: m.serverSlot };
}

/** The longest name tag, in characters; a longer one ends in an ellipsis. */
export const NAME_TAG_MAX = 12;

/** A player's short display name: a Bot's last name uppercased ("Bot Stan Wawrinka" → "WAWRINKA", "Bot Fribourg-Gottéron" → "GOTTÉRON"), a person's nickname as typed. Pure. */
export function shortName(name: string, isBot: boolean): string {
  const words = name.trim().split(isBot ? /[\s-]+/ : /\s+/);
  return isBot ? (words.length > 1 ? words[words.length - 1]! : (words[0] ?? "")).toUpperCase() : name.trim();
}

/** A name tag's text: the short display name cut to NAME_TAG_MAX characters with an ellipsis. Pure. */
export function nameTagText(name: string, isBot: boolean): string {
  const short = shortName(name, isBot);
  const chars = Array.from(short);
  return chars.length > NAME_TAG_MAX ? `${chars.slice(0, NAME_TAG_MAX - 1).join("")}…` : short;
}
