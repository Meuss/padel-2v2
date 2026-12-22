import { describe, expect, it } from "vitest";
import { MATCH, SERVE, TOSS, type Slot, type Team } from "@padel/shared";
import { MatchEngine } from "../src/match.js";

const SLOTS: { slot: Slot; team: Team }[] = [
  { slot: "A1", team: "A" },
  { slot: "B1", team: "B" },
  { slot: "A2", team: "A" },
  { slot: "B2", team: "B" },
];
const other = (t: Team): Team => (t === "A" ? "B" : "A");

/** An engine with a clock of its own, whose points are won by missed tosses and double hits. */
function engine() {
  const m = new MatchEngine();
  let now = 1000;
  m.setRoster(SLOTS, now);
  const tick = () => m.tick(now, { x: 0, y: 1, z: 0 }, 5, []);
  const pause = () => {
    now += MATCH.betweenPointMs + 1;
    tick();
  };
  const missToss = () => {
    m.startToss(m.toMessage().serverSlot!, now);
    now += TOSS.expireS * 1000 + 50;
    tick();
  };
  /** Play one point for `winner`, up to the next set-up. */
  const win = (winner: Team) => {
    const server = m.toMessage().serverSlot!;
    m.startToss(server, now);
    now += 400;
    m.strikeServe(server, now, { x: 0, z: 0 });
    const receiver = other(server[0] as Team);
    m.hit(`${receiver}1`, receiver, now);
    if (winner === receiver) m.hit(`${server[0]}1` as Slot, server[0] as Team, now);
    m.hit(`${other(winner)}1`, other(winner), now); // the loser strikes twice
    if (m.phase === "between") pause();
  };
  const game = (winner: Team) => {
    for (let i = 0; i < 4; i++) win(winner);
  };
  return { m, win, game, missToss, pause, now: () => now };
}

describe("a match started over", () => {
  it("in the pause after a game, begins on the first server's first point, not a game later", () => {
    const e = engine();
    for (let i = 0; i < 3; i++) e.win("B");
    // The last point of the game, left in its pause.
    e.missToss();
    e.pause();
    e.missToss();
    expect(e.m.toMessage()).toMatchObject({ phase: "between", eventKind: "game", gamesB: 1 });
    e.m.resetMatch(e.now());
    e.win("A");
    expect(e.m.toMessage()).toMatchObject({ serverSlot: "A1", pointA: "15", gamesA: 0, serveBox: "ad", sideA: -1 });
  });

  it("in the pause after a Fault, the next point starts on a first serve", () => {
    const e = engine();
    e.missToss();
    expect(e.m.toMessage()).toMatchObject({ eventKind: "fault", eventTeam: null });
    e.m.resetMatch(e.now());
    e.win("B");
    // The next point, from the other side; a Fault there is only a first one.
    expect(e.m.toMessage()).toMatchObject({ pointB: "15", serveBox: "ad" });
    e.missToss();
    expect(e.m.toMessage()).toMatchObject({ eventKind: "fault", eventTeam: null });
  });
});

describe("the tiebreak", () => {
  it("one serve, then two each in rotation from the ad court, with a change of ends every six points", () => {
    const e = engine();
    for (let i = 0; i < 6; i++) {
      e.game("A");
      e.game("B");
    }
    expect(e.m.toMessage()).toMatchObject({ tiebreak: true, gamesA: 6, gamesB: 6 });
    const seen: string[] = [];
    const sides: number[] = [];
    for (let i = 0; i < 13; i++) {
      const s = e.m.toMessage();
      seen.push(`${s.serverSlot} ${s.serveBox}`);
      sides.push(s.sideA);
      const stand = e.m.serverStand()!;
      expect(Math.sign(stand.z)).toBe(s.serverSlot![0] === "A" ? s.sideA : -s.sideA);
      e.win(i % 2 ? "B" : "A");
    }
    expect(seen).toEqual([
      "A1 deuce",
      "B1 ad", "B1 deuce",
      "A2 ad", "A2 deuce",
      "B2 ad", "B2 deuce",
      "A1 ad", "A1 deuce",
      "B1 ad", "B1 deuce",
      "A2 ad", "A2 deuce",
    ]);
    const start = sides[0]!;
    expect(sides).toEqual([...Array(6).fill(start), ...Array(6).fill(-start), start]);
  });

  it("a rematch after it starts from the first server again", () => {
    const e = engine();
    for (let i = 0; i < 6; i++) {
      e.game("A");
      e.game("B");
    }
    for (let i = 0; i < 7; i++) e.win("B");
    expect(e.m.toMessage()).toMatchObject({ phase: "over", winner: "B", gamesB: 7 });
    e.m.resetMatch(e.now());
    expect(e.m.toMessage()).toMatchObject({ serverSlot: "A1", serveBox: "deuce", tiebreak: false, sideA: -1 });
    e.game("B");
    expect(e.m.toMessage().serverSlot).toBe("B1");
  });
});

describe("where the next point starts", () => {
  it("is known in the pause before it, and is where it then starts", () => {
    const e = engine();
    e.missToss();
    e.pause();
    e.missToss();
    expect(e.m.phase).toBe("between");
    const next = e.m.nextStands();
    expect(e.m.phase).toBe("between");
    e.pause();
    expect(next).toEqual([e.m.serverStand(), e.m.receiverStand(), e.m.partnerStand(), e.m.receiverPartnerStand()]);
    expect(Math.abs(next[1]!.z)).toBe(SERVE.receiverM);
  });
});
