/**
 * The Instant replay, put together for the page: the recorder (fed every snapshot), the director
 * (fed every match update, a tick each frame and skips) and the player that poses the recorded
 * play. It tells the page when the replay view goes on or off, and whether the Final card may open.
 */
import { isNotable, type MatchMsg, type SnapshotMsg, type Team } from "@padel/shared";
import { isPlaying, nextState, pointOutcome, type DirectorEvent, type DirectorState } from "./director.js";
import { ReplayPlayer, type AheadHandler, type ReplayEventHandler, type ReplayPose } from "./player.js";
import { ReplayRecorder, type PointSummary } from "./recorder.js";
import { timeWarp, type TimeWarp } from "./warp.js";

/** The Final card comes this long after the Set Banner (or when the match-point replay ends). */
export const FINAL_DELAY_MS = 1200;

/**
 * Whether the Final card, due at `dueAt` (local clock; null when none is waiting), opens now: its
 * delay is over and no replay is held or playing (the match point's replay plays first). Pure.
 */
export function finalDue(dueAt: number | null, nowMs: number, directorLive: boolean): boolean {
  return dueAt !== null && nowMs >= dueAt && directorLive;
}

/** What the controller needs from the page. */
export interface ReplayHost {
  /** The replay view (Broadcast cam, recorded play, REPLAY tag) goes on or off. */
  setView(on: boolean): void;
  /** The Final card is up: no replay starts over it. */
  finalCardShowing(): boolean;
  /** Dev only: every point counts as notable. */
  forceNotable(): boolean;
}

const LIVE: DirectorState = { mode: "live" };
const TICK: DirectorEvent = { t: "tick" };
const SKIP: DirectorEvent = { t: "skip" };

export class ReplayController {
  /** The last seconds of play, recorded as snapshots arrive. */
  private readonly recorder = new ReplayRecorder();
  private readonly player = new ReplayPlayer(this.recorder);
  private director: DirectorState = LIVE;
  private shown = false;
  /** Clip time per screen time over the last frame (below 1 in slow motion). */
  rate = 1;
  private lastNowMs = 0;
  private lastClipMs = 0;
  /** The held or playing clip's time: slow around the winning shot. */
  private warp: TimeWarp | null = null;

  constructor(private readonly host: ReplayHost) {}

  /** Whether the replay view is on screen. */
  get showing(): boolean {
    return this.shown;
  }

  /** Server time (ms) of the recorded play on screen, and of the end of the clip. */
  get clipMs(): number {
    return this.lastClipMs;
  }

  get clipEndMs(): number {
    return this.director.mode === "replay" ? this.director.toMs : Infinity;
  }

  /** No replay is held or playing. */
  get live(): boolean {
    return this.director.mode === "live";
  }

  /** What was seen of the current point (or the one that just ended), from `winner`'s side. */
  pointSummary(winner: Team): PointSummary {
    return this.recorder.pointSummary(winner);
  }

  /** How deep in slow motion the replay is now, 0 to 1 (0 when none is showing). */
  slowness(nowMs: number): number {
    if (!this.shown || !this.warp || this.director.mode !== "replay") return 0;
    return this.warp.slowness(nowMs - this.director.startedAtMs);
  }

  onSnapshot(msg: SnapshotMsg): void {
    this.recorder.add(msg);
  }

  /** A new Welcome: forget the recording (a restarted server's clock starts elsewhere) and go live. */
  reset(nowMs: number): void {
    this.recorder.reset();
    this.director = LIVE;
    this.sync(nowMs);
  }

  /**
   * On each match update: a point that just ended may queue a replay of its clip (notable
   * points only), and a toss or a rally start cuts a replay back to live.
   */
  onMatch(m: MatchMsg, prev: MatchMsg | null, nowMs: number): void {
    const outcome = pointOutcome(m, prev);
    const end = this.recorder.newestMs;
    if (outcome && end !== null) {
      const summary = this.recorder.pointSummary(outcome.winner);
      const point = { ...summary, ...outcome, tag: m.pointTag ?? null };
      const notable = this.host.forceNotable() || isNotable(point);
      const pointStartMs = this.recorder.pointStartMs;
      const ev: DirectorEvent = { t: "pointEnd", notable, pointStartMs, pointEndMs: end, finalCard: this.host.finalCardShowing() };
      const before = this.director;
      this.director = nextState(before, ev, nowMs);
      if (this.director !== before && this.director.mode === "replay") {
        this.warp = timeWarp(this.director.fromMs, this.director.toMs, summary.winnerShotMs);
      }
    }
    this.director = nextState(this.director, { t: "phase", phase: m.phase, tossing: m.tossing }, nowMs);
    this.sync(nowMs);
  }

  /** A Player skipped (us, or anyone through the server): back to live at once. */
  skip(nowMs: number): void {
    this.director = nextState(this.director, SKIP, nowMs);
    this.sync(nowMs);
  }

  /** Once per frame, before anything is drawn: a clip that is over ends, a held one starts. */
  tick(nowMs: number): void {
    this.director = nextState(this.director, TICK, nowMs);
    this.sync(nowMs);
  }

  /**
   * While the replay view is on: the recorded pose at this frame, handing `onEvents` the recorded
   * events the clip has reached and `onAhead` the shots it is about to reach. Null when no replay
   * is showing or nothing is recorded there.
   */
  pose(nowMs: number, onEvents: ReplayEventHandler, onAhead?: AheadHandler): ReplayPose | null {
    if (!this.shown || !this.warp || this.director.mode !== "replay") return null;
    const clipMs = this.warp.at(nowMs - this.director.startedAtMs);
    if (nowMs > this.lastNowMs) this.rate = Math.max(0, clipMs - this.lastClipMs) / (nowMs - this.lastNowMs);
    this.lastNowMs = nowMs;
    this.lastClipMs = clipMs;
    if (onAhead) this.player.lookAhead(clipMs, onAhead);
    return this.player.advance(clipMs, onEvents) ? this.player.pose : null;
  }

  /** Show or leave the replay view to match the director (after every director change). */
  private sync(nowMs: number): void {
    const on = isPlaying(this.director, nowMs);
    if (on === this.shown) return;
    this.shown = on;
    if (on && this.director.mode === "replay") {
      this.player.start(this.director.fromMs);
      this.lastNowMs = nowMs;
      this.lastClipMs = this.director.fromMs;
      this.rate = 1;
    }
    this.host.setView(on);
  }
}
