/**
 * What the crowd does, decided from the match: a murmur that rises with the rally and hushes for
 * a toss, a gasp at a ball that is somehow still alive, cheers as big as the point deserves and
 * a slow hand-clap before the points that matter. Pure: it talks to a `CrowdVoice`, which the
 * audio engine implements, and is told the time.
 */
import type { MatchMsg, PointTag, ShotKind, Team } from "@padel/shared";
import { MATCH } from "@padel/shared";
import { crowdLevel } from "./voices.js";

export interface CrowdVoice {
  /** Ease the murmur to `level` (0…1). */
  crowd(level: number): void;
  /** Shouting and clapping; `intensity` 0…1, `applause` the share of clapping in it. */
  cheer(intensity: number, applause?: number): void;
  gasp(intensity: number): void;
  ooh(intensity?: number): void;
  clapBeat(intensity: number): void;
}

/** How much a point is worth, by what made it special. */
const TAG_CHEER: Record<PointTag, number> = { ace: 0.72, smash: 0.7, drop: 0.68, longRally: 0.85, byThree: 1 };
const POINT_CHEER = 0.42;

export type CrowdReaction = { kind: "cheer"; intensity: number; applause: number } | { kind: "ooh"; intensity: number };

/** How the crowd reacts to a match event. Pure. */
export function crowdReaction(m: Pick<MatchMsg, "eventKind" | "eventTeam" | "pointTag">): CrowdReaction | null {
  const tag = m.pointTag ? TAG_CHEER[m.pointTag] : 0;
  switch (m.eventKind) {
    case "point":
      return { kind: "cheer", intensity: Math.max(POINT_CHEER, tag), applause: tag > 0 ? 0.6 : 0.9 };
    case "game":
      return { kind: "cheer", intensity: Math.max(0.8, tag), applause: 0.8 };
    case "set":
      return { kind: "cheer", intensity: 1, applause: 1 };
    case "fault":
      // A double fault gives the point away: polite clapping, nobody shouts.
      return m.eventTeam ? { kind: "cheer", intensity: 0.22, applause: 1 } : { kind: "ooh", intensity: 0.4 };
    default:
      return null;
  }
}

/** The server is about to serve a point that can end the Set, or the Golden point. Pure. */
export function isBigPoint(m: Pick<MatchMsg, "pointA" | "pointB" | "gamesA" | "gamesB" | "tiebreak">): boolean {
  if (!m.tiebreak && m.pointA === "40" && m.pointB === "40") return true;
  const canWin = (own: string, other: string, games: number, otherGames: number): boolean => {
    if (m.tiebreak) return Number(own) >= MATCH.tiebreakTo - 1 && Number(own) > Number(other);
    const gamePoint = own === "Ad" || (own === "40" && other !== "40" && other !== "Ad");
    return gamePoint && games + 1 >= MATCH.gamesToWinSet && games + 1 - otherGames >= MATCH.setWinBy;
  };
  return canWin(m.pointA, m.pointB, m.gamesA, m.gamesB) || canWin(m.pointB, m.pointA, m.gamesB, m.gamesA);
}

/** The hand-clap: starts slow, tightens, and gives up if nobody serves. */
const CLAP = { delayS: 0.7, firstGapS: 0.62, lastGapS: 0.36, beats: 22 } as const;
/** During a toss the hall holds its breath: the murmur drops to this share. */
const HUSH = 0.3;
/** After a by-three the roar has already started when the point is called. */
const ROAR_S = 3;
/** A gasp is worth something only while it is rare: once a rally, and not in every rally. */
const GASP_GAP_S = 12;

export class Crowd {
  private rallyShots = 0;
  private lastKind: ShotKind | null = null;
  private lastTeam: Team | null = null;
  private lastEvent: string | null = null;
  private roaredAt = -Infinity;
  private gaspedAt = -Infinity;
  private gasped = false;
  /** Beats of the hand-clap done so far, and when the next is due; -1 when nobody is clapping. */
  private beat = -1;
  private nextBeat = 0;
  private hushed = false;
  /** The point being played can decide the Set (or is the Golden point). */
  private big = false;

  /** `onGasp`: the stands should be seen to gasp too. */
  constructor(
    private voice: CrowdVoice,
    private onGasp: (intensity: number) => void = () => {},
  ) {}

  /** Shots so far in the current rally. */
  get shots(): number {
    return this.rallyShots;
  }

  shot(kind: ShotKind, team: Team, now: number): void {
    this.beat = -1;
    // Somebody got a Smash (or a Drop) back.
    const saved = team !== this.lastTeam && (this.lastKind === "smash" || this.lastKind === "drop");
    if (saved) this.gasp(this.lastKind === "smash" ? 0.8 : 0.45, now);
    this.lastKind = kind;
    this.lastTeam = team;
    this.rallyShots++;
    this.settle();
  }

  /** The ball clipped the net in play. */
  net(now: number): void {
    if (this.rallyShots > 1) this.gasp(0.55, now);
  }

  /** A Smash has just bounced and left the Cage: nobody waits for the umpire. */
  byThree(now: number): void {
    if (now - this.roaredAt < ROAR_S) return;
    this.roaredAt = now;
    this.voice.cheer(1, 0.5);
  }

  /** Every match update. Returns the cheer it started (0…1), for the crowd on screen; 0 if none. */
  match(m: MatchMsg, now: number): number {
    const hush = m.tossing && m.phase === "serve";
    if (hush !== this.hushed) {
      this.hushed = hush;
      this.settle();
    }
    if (m.phase === "serve" && isBigPoint(m) !== this.big) {
      this.big = !this.big;
      this.settle();
    }
    if (m.phase === "serve" && !m.tossing && this.big) {
      if (this.beat < 0) {
        this.beat = 0;
        this.nextBeat = now + CLAP.delayS;
      }
    } else this.beat = -1;

    const key = m.eventKind ? `${m.eventKind}|${m.eventTeam ?? ""}|${m.event ?? ""}|${m.gamesA}${m.gamesB}${m.pointA}${m.pointB}` : null;
    if (key === this.lastEvent) return 0;
    this.lastEvent = key;
    if (!key) return 0;
    this.rallyShots = 0;
    this.gasped = false;
    if (m.phase !== "serve") this.big = false;
    this.lastKind = this.lastTeam = null;
    this.settle();
    const r = crowdReaction(m);
    if (!r) return 0;
    if (r.kind === "ooh") {
      this.voice.ooh(r.intensity);
      return 0;
    }
    // The by-three's roar is still going: only the clapping joins it.
    if (now - this.roaredAt < ROAR_S) this.voice.cheer(0.45, 1);
    else {
      this.voice.cheer(r.intensity, r.applause);
      // The call can come just before the picture shows the ball going: one roar, not two.
      if (m.pointTag === "byThree") this.roaredAt = now;
    }
    return r.intensity;
  }

  /** Once per frame: keeps the hand-clap going. */
  update(now: number): void {
    if (this.beat < 0 || now < this.nextBeat) return;
    const u = Math.min(1, this.beat / 14);
    const tail = this.beat > CLAP.beats - 5 ? (CLAP.beats - this.beat) / 5 : 1;
    if (tail <= 0) return;
    this.voice.clapBeat((0.35 + 0.65 * u) * tail);
    this.beat++;
    // From the beat that was due, so the tempo does not wander with the frame rate.
    const gap = CLAP.firstGapS + (CLAP.lastGapS - CLAP.firstGapS) * u;
    this.nextBeat = Math.max(this.nextBeat + gap, now + gap * 0.5);
  }

  /** A new welcome: whatever was going on is over. */
  reset(): void {
    this.rallyShots = 0;
    this.gasped = false;
    this.lastKind = this.lastTeam = null;
    this.beat = -1;
    this.hushed = false;
    this.big = false;
    this.settle();
  }

  private gasp(intensity: number, now: number): void {
    if (this.gasped || now - this.gaspedAt < GASP_GAP_S) return;
    this.gaspedAt = now;
    this.gasped = true;
    this.voice.gasp(intensity);
    this.onGasp(intensity);
  }

  private settle(): void {
    this.voice.crowd(crowdLevel(this.rallyShots, this.big) * (this.hushed ? HUSH : 1));
  }
}
