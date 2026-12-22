// Measures how rallies play:
//   packages/server/node_modules/.bin/tsx scripts/sim-rallies.ts <seed> [maxWallSeconds] [rookie|club|pro] [human]
// Four seeded Bots play one match, watched by a fake client. Prints one JSON line; run several seeds in
// parallel. With a level as the fourth argument ("first-timer", "regular", "keen"), seat A1 is instead a crude
// human: late to read the ball, eight-way running, noisy Timing and aim, seen through network lag.
import { fakeClient, sendInput } from "../packages/server/test/fakes.js";
import { gaussian, meetBall } from "../packages/server/src/bots.js";
import { mulberry32 } from "../packages/server/src/rng.js";
import { Room } from "../packages/server/src/room.js";
import {
  TICK_MS, forecast, isNotable, tossApex,
  type BotLevel, type MatchMsg, type SnapshotMsg, type Vec2, type Vec3,
} from "../packages/shared/src/index.js";

const seed = Number(process.argv[2] ?? 1);
const maxWallMs = Number(process.argv[3] ?? 20) * 1000;
const level = (process.argv[4] ?? "club") as BotLevel;
/** reactionS: to read a new Shot. clickSd, clickBias (s): Timing of the click. aimSd (m). lag (s): what the screen shows is this old. */
const HUMANS = {
  "first-timer": { reactionS: 0.45, clickSd: 0.13, aimSd: 2.2, lag: 0.16, lapse: 0.12 },
  regular: { reactionS: 0.32, clickSd: 0.085, aimSd: 1.4, lag: 0.16, lapse: 0.05 },
  keen: { reactionS: 0.24, clickSd: 0.055, aimSd: 0.9, lag: 0.14, lapse: 0.02 },
};
const skill = HUMANS[process.argv[5] as keyof typeof HUMANS] ?? null;
const room = await Room.create({ seed });
const { client } = fakeClient("sim");
const sent: string[] = [];
(client.ws as unknown as { send: (d: string) => void }).send = (d) => sent.push(d);
room.addClient(client);
if (skill) room.claimSlot("sim", "Sim");
room.debugBotLevel(level);
room.debugAddBots(skill ? 3 : 4);

// ── The crude human ──────────────────────────────────────────────────────────
const rng = mulberry32(seed * 7919);
const screen: SnapshotMsg[] = [];
let match: MatchMsg | null = null;
let shown: SnapshotMsg | null = null;
/** What this Shot has touched so far on screen, and what the human has made of it. */
let bounces = 0;
let offWall = false;
let ours = false;
let serve = false;
let readAt = 0;
let clickOff = 0;
let clicked = false;
let toRead = false;
let lapse = false;
let meeting: { at: number; ball: Vec3 } | null = null;
let tossSeen = 0;
let ownShots = 0;

function human(now: number): void {
  if (!skill || !match) return;
  const view = now - skill.lag * 1000;
  const isNew: SnapshotMsg[] = [];
  while (screen.length > 0 && screen[0]!.serverTime <= view) isNew.push(screen.shift()!);
  for (const m of isNew) {
    // Look again whenever the ball turns: at the snapshot after, once it has.
    if (ours && !clicked && now >= readAt && toRead) {
      meeting = look(m, now, view);
      toRead = false;
    }
    for (const c of m.contacts ?? []) {
      toRead = true;
      if (c.surface === "floor") bounces++;
      else if (c.surface !== "net") offWall = true;
    }
    for (const e of m.shots ?? []) {
      bounces = 0;
      offWall = clicked = false;
      ours = e.slot.startsWith("B");
      serve = e.kind === "serve";
      readAt = now + skill.reactionS * 1000 * (0.7 + 0.6 * rng());
      clickOff = gaussian(rng) * skill.clickSd;
      lapse = rng() < skill.lapse;
      meeting = null;
      toRead = true;
    }
    shown = m;
  }
  const s = shown;
  // Our own player is predicted: no lag on it.
  const me = (room as unknown as { slots: Map<string, { pos: Vec2; dashCd: number }> }).slots.get("A1");
  if (!s || !me) return;
  const side = match.sideA;
  const target: Vec2 = { x: gaussian(rng) * 2.4, z: -side * (6 + gaussian(rng) * skill.aimSd) };
  if (match.phase === "serve" && match.serverSlot === "A1") {
    let shot: "drive" | null = null;
    if (!match.tossing) tossSeen = 0;
    else {
      tossSeen ||= now;
      if (now - tossSeen >= (tossApex() + skill.lag + clickOff * 0.7) * 1000) shot = "drive";
    }
    sendInput(room, "sim", { serve: rng() < 0.02, shot, target: { x: -Math.sign(me.pos.x) * 2.5, z: -side * 5 }, view });
    return;
  }
  let to: Vec2 = { x: side * 2.5, z: side * 6 };
  let click = false;
  if (meeting && match.phase === "rally") {
    to = { x: meeting.ball.x + (me.pos.x <= meeting.ball.x ? -0.75 : 0.75), z: meeting.ball.z };
    if (!clicked && !lapse && view >= meeting.at - clickOff * 1000) click = clicked = true;
  }
  const dx = (to.x - me.pos.x) * side;
  const dz = -(to.z - me.pos.z) * side;
  const move = { x: Math.abs(dx) > 0.3 ? Math.sign(dx) : 0, z: Math.abs(dz) > 0.3 ? Math.sign(dz) : 0 };
  sendInput(room, "sim", { move, target, shot: click ? (rng() < 0.15 ? "lob" : "drive") : null, view });
}

/** Judge from the screen where to meet the ball; a ball that is clearly the partner's is left. */
function look(s: SnapshotMsg, now: number, view: number): typeof meeting {
  const me = (room as unknown as { slots: Map<string, { pos: Vec2; dashCd: number }> }).slots.get("A1")!;
  const side = match!.sideA;
  const path = forecast({ ...s.ball, spin: { x: 0, y: 0, z: 0 } }, 3, bounces, offWall);
  const m = meetBall({ ...me, side }, path, (now - view) / 1000, { speed: 0.95, dashes: false }, serve);
  return m && m.ball.x * side > -0.8 ? { at: s.serverTime + m.t * 1000, ball: m.ball } : null;
}

// ── Measuring ────────────────────────────────────────────────────────────────
const rallies: number[] = [];
const lengthsS: number[] = [];
const count = (o: Record<string, number>, k: string) => (o[k] = (o[k] ?? 0) + 1);
const kinds: Record<string, number> = {};
const timings: Record<string, number> = {};
const reasons: Record<string, number> = {};
const tags: Record<string, number> = {};
const contacts: Record<string, number> = {};
let shots = 0;
let hot = 0;
let lastHot = false;
let lastShot = { team: "", kind: "" };
/** Points by the last Shot: its kind, and whether it won the point or lost it. */
const ends: Record<string, number> = {};
/** Shots played after the ball had come off the cage since the last Shot, and rallies with one. */
let offGlass = 0;
let glassShots = 0;
let glassRallies = 0;
let glassInRally = false;
let glassSince = false;
let notable = 0;
let allShots = 0;
let golden = false;
let start = 0;
let phase = "";
let steps = 0;
let endWinner = "";
const pointsWon = { A: 0, B: 0 };
const t0 = Date.now();
let simWall = 0;
while (Date.now() - t0 < maxWallMs) {
  client.lastActivity = Date.now();
  human(room.serverTime);
  const s0 = performance.now();
  room.step();
  simWall += performance.now() - s0;
  steps++;
  for (const raw of sent.splice(0)) {
    const m = JSON.parse(raw);
    if (m.t === "snapshot") {
      if (skill) screen.push(m);
      for (const e of m.shots ?? []) {
        if (e.kind === "serve") { shots = 0; start = m.serverTime; glassInRally = false; }
        else if (glassSince) offGlass++;
        glassSince = false;
        shots++;
        allShots++;
        if (e.slot === "A1") ownShots++;
        if (e.hot) hot++;
        lastHot = e.hot;
        lastShot = { team: e.slot[0], kind: e.kind };
        count(kinds, e.kind);
        count(timings, e.timing);
      }
      for (const c of m.contacts ?? []) {
        count(contacts, c.surface);
        if ((c.surface === "glass" || c.surface === "fence") && phase === "rally") {
          if (!glassSince) glassShots++;
          glassSince = glassInRally = true;
        }
      }
    } else if (m.t === "match") {
      match = m;
      if (phase === "serve") golden = !m.tiebreak && m.pointA === "40" && m.pointB === "40";
      if (phase === "rally" && m.phase !== "rally") {
        rallies.push(shots);
        lengthsS.push((room.serverTime - start) / 1000);
        if (glassInRally) glassRallies++;
        count(reasons, m.reason ?? "LET");
        if (m.pointTag) count(tags, m.pointTag);
        if (isNotable({ shots, tag: m.pointTag, hot: lastHot, goldenPoint: golden, matchPoint: m.phase === "over" })) notable++;
        if (m.eventTeam && m.eventKind !== "let") pointsWon[m.eventTeam as "A" | "B"]++;
        if (m.eventTeam) count(ends, `${lastShot.kind} ${m.eventTeam === lastShot.team ? "won" : "lost"}`);
        glassSince = false;
      }
      phase = m.phase;
      if (m.winner) endWinner = `${m.winner} ${m.gamesA}-${m.gamesB}`;
    }
  }
  if (phase === "over") break;
}
const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.floor(p * (xs.length - 1))] ?? 0;
const pct = (n: number, of: number) => Math.round((100 * n) / Math.max(1, of));
console.log(JSON.stringify({
  seed, level, simMin: +(steps / 3600).toFixed(1), over: phase === "over", won: endWinner, points: pointsWon, rallies: rallies.length,
  shots: { p25: q(rallies, 0.25), median: q(rallies, 0.5), p90: q(rallies, 0.9), max: Math.max(0, ...rallies) },
  seconds: { median: +q(lengthsS, 0.5).toFixed(1), p90: +q(lengthsS, 0.9).toFixed(1) },
  // "Touched": shots after which the ball met the cage. "Off": shots played after it had.
  glass: { touchedPct: pct(glassShots, allShots), offPct: pct(offGlass, allShots), ralliesPct: pct(glassRallies, rallies.length) },
  winPct: { smash: pct((tags.smash ?? 0) + (tags.byThree ?? 0), rallies.length), drop: pct(tags.drop ?? 0, rallies.length), notable: pct(notable, rallies.length) },
  hot, kinds, timings, contacts, tags, reasons, ends, ...(skill && { human: { ownShots } }),
  msPerSimSecond: +(simWall / (steps * TICK_MS / 1000)).toFixed(2),
}));
process.exit(0);
