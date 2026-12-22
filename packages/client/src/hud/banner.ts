/**
 * The between-point Banner, in three sizes so its weight follows the moment. "big": the full lower
 * third (navy title band under a rule, then a sub band; docs/design/v2-comp-between-points.png) for a
 * game, a golden or match point, the set and a by-three. "tag": a two-part strip for a point worth a
 * name (ACE, SMASH WINNER…). "caption": one quiet line for an ordinary point, a fault or a let.
 * BannerQueue and bannerForMatch are pure (unit tested); Banner only draws the current item.
 */
import type { MatchMsg, MatchEventKind } from "@padel/shared";
import {
  bannerFor,
  goldenPointBanner,
  matchPointBanner,
  pointCaption,
  stakeOf,
  tagCopy,
  type BannerCopy,
  type PointContext,
} from "./copy.js";

export type BannerSize = "big" | "tag" | "caption";

export interface BannerItem {
  copy: BannerCopy;
  size: BannerSize;
  durationMs: number;
  /** It opens a match, over the first serve set-up: at the top of the frame, clear of the server. */
  top?: true;
}

/** "golden" makes it 40–40, "match" brings up a match point, "tag" is a special point; the rest are match events. */
export type BannerKind = MatchEventKind | "golden" | "match" | "tag";

/** How long each Banner holds: a point's is gone before the next serve is set up (`MATCH.betweenPointMs`). The Set Banner stays until the Final card replaces it. */
export const BANNER_MS: Record<BannerKind, number> = {
  point: 1300,
  tag: 1900,
  fault: 1600,
  let: 1600,
  game: 1950,
  start: 2200,
  reset: 2200,
  golden: 1950,
  match: 1950,
  set: Infinity,
};

/** One Banner at a time: a new one replaces the one on screen, never stacks behind it. Pure. */
export class BannerQueue {
  private item: BannerItem | null = null;
  private until = 0;

  show(item: BannerItem, nowMs: number): void {
    this.item = item;
    this.until = nowMs + item.durationMs;
  }

  current(nowMs: number): BannerItem | null {
    if (this.item && nowMs >= this.until) this.item = null;
    return this.item;
  }

  clear(): void {
    this.item = null;
  }
}

function eventKey(m: MatchMsg): string | null {
  return m.eventKind ? `${m.eventKind}|${m.eventTeam ?? ""}|${m.event ?? ""}` : null;
}

/** A point (or a double fault's point) that just made the score 40–40 outside a tiebreak. */
function isGoldenPoint(m: MatchMsg): boolean {
  const pointEvent = m.eventKind === "point" || (m.eventKind === "fault" && m.eventTeam !== null);
  return pointEvent && !m.tiebreak && m.pointA === "40" && m.pointB === "40";
}

const NO_CONTEXT: PointContext = { hitter: null, shots: 0 };

/**
 * The Banner for a match update, or null. Only a new event gets one (`prev` is the state before),
 * and never on the first state seen, so joining mid-break shows nothing stale. `ctx` is what the
 * page saw of the point. Pure.
 */
export function bannerForMatch(m: MatchMsg, prev: MatchMsg | null, ctx: PointContext = NO_CONTEXT): BannerItem | null {
  const key = eventKey(m);
  if (!prev || !m.eventKind || key === eventKey(prev)) return null;
  const tag = m.pointTag ?? null;
  const stake = stakeOf(m);
  if (isGoldenPoint(m)) return { copy: goldenPointBanner(m.gamesA, m.gamesB), size: "big", durationMs: BANNER_MS.golden };
  // The first match point of a game is a moment; the ones after it are ordinary points again.
  if (m.eventTeam && stake?.kind === "match" && stake.team && !isMatchPointFor(stake.team, prev)) {
    return { copy: matchPointBanner(stake.team, m), size: "big", durationMs: BANNER_MS.match };
  }
  if (m.eventKind === "point") {
    if (!m.eventTeam) return null;
    const size = tag === "byThree" ? "big" : tag ? "tag" : "caption";
    return { copy: pointCaption(m.eventTeam, tag, m.reason, ctx), size, durationMs: tag ? BANNER_MS.tag : BANNER_MS.point };
  }
  // The Rematch passed: the new match opens with MATCH, not RESET.
  if (m.eventKind === "reset" && prev.phase === "over" && m.phase !== "over") {
    return { copy: bannerFor("start", null, m.gamesA, m.gamesB, null)!, size: "big", durationMs: BANNER_MS.start, top: true };
  }
  const copy = bannerFor(m.eventKind, m.eventTeam, m.gamesA, m.gamesB, m.reason);
  if (!copy) return null;
  // How the game was won comes first: "ACE SHOOTER · AZUL 3 – 2 ROJO".
  if (m.eventKind === "game" && tag) {
    const won = tagCopy(tag, ctx);
    copy.sub = `${won.title}${won.sub ? ` ${won.sub}` : ""} · ${copy.sub}`;
  }
  const item: BannerItem = { copy, size: m.eventKind === "fault" || m.eventKind === "let" ? "caption" : "big", durationMs: BANNER_MS[m.eventKind] };
  if (m.eventKind === "start" || m.eventKind === "reset") item.top = true;
  return item;
}

function isMatchPointFor(team: string, m: MatchMsg): boolean {
  const s = stakeOf(m);
  return s?.kind === "match" && (s.team === null || s.team === team);
}

/** Draws the queue's current Banner; call `update` every frame. */
export class Banner {
  private readonly title: HTMLDivElement;
  private readonly sub: HTMLDivElement;
  private shown: BannerItem | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly queue: BannerQueue,
  ) {
    root.classList.add("banner");
    root.setAttribute("role", "status");
    root.setAttribute("aria-live", "polite");
    const rule = document.createElement("div");
    rule.className = "bn-rule";
    this.title = document.createElement("div");
    this.title.className = "bn-title";
    this.sub = document.createElement("div");
    this.sub.className = "bn-sub";
    root.replaceChildren(rule, this.title, this.sub);
  }

  /** The size of the Banner on screen, or null: only a big one sends the other graphics aside. */
  get showing(): BannerSize | null {
    return this.shown?.size ?? null;
  }

  update(nowMs: number): void {
    const item = this.queue.current(nowMs);
    if (item === this.shown) return;
    this.shown = item;
    if (item === null) {
      this.root.classList.replace("in", "out");
      return;
    }
    const { title, sub, tone, team } = item.copy;
    this.title.textContent = title;
    this.sub.textContent = sub ?? "";
    this.sub.hidden = sub === null;
    this.root.dataset.size = item.size;
    this.root.dataset.at = item.top ? "top" : "bottom";
    this.root.dataset.tone = tone;
    this.root.dataset.team = team === "A" ? "azul" : team === "B" ? "rojo" : "";
    // Restart the wipe from the left, also when a Banner replaces the one on screen.
    this.root.classList.remove("in", "out");
    void this.root.offsetWidth;
    this.root.classList.add("in");
  }
}
