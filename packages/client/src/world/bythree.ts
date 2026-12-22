/**
 * When a by-three must be on screen. The umpire's call can beat the picture (snapshots are drawn
 * INTERP_DELAY_MS late), and the ball can be taken away before any frame shows it outside, so the
 * call itself guarantees the moment: once in live play and once in that point's replay. Pure: it
 * is told the time of the picture (server ms) and says `call(due)` (see `PadelScene.callByThree`).
 */
import { INTERP_DELAY_MS, type MatchMsg } from "@padel/shared";

/** The ball normally shows outside by itself within this long (ms) of the call. */
const GRACE_MS = 70;
/** At the latest this long (ms) before a replay cuts back to live. */
const CLIP_END_MS = 50;
/** A clip that ends later than this (ms) after the call is another point's. */
const SAME_POINT_MS = 2500;

export class ByThreeCue {
  /** Server time (ms) of the last call, or null. */
  private at: number | null = null;
  /** Live play has yet to show it. */
  private pending = false;

  /** On every match update; `newestMs` is the time of the newest snapshot. */
  onMatch(m: Pick<MatchMsg, "phase" | "pointTag">, prev: Pick<MatchMsg, "phase"> | null, newestMs: number | null): void {
    // Not on the first update after a (re)connect: that point ended before we were watching.
    if (m.pointTag !== "byThree" || prev?.phase !== "rally" || m.phase === "rally" || newestMs === null) return;
    this.at = newestMs;
    this.pending = true;
  }

  /** Each frame of live play, drawn at `renderMs`. */
  live(renderMs: number, call: (due: boolean) => void): void {
    if (this.at === null || !this.pending || renderMs < this.at - INTERP_DELAY_MS) return;
    const due = renderMs >= this.at + GRACE_MS;
    if (due) this.pending = false;
    call(due);
  }

  /** Each frame of a replay, drawn at `clipMs` of a clip that ends at `endMs`. */
  replay(clipMs: number, endMs: number, call: (due: boolean) => void): void {
    if (this.at === null || Math.abs(endMs - this.at) > SAME_POINT_MS || clipMs < this.at - INTERP_DELAY_MS) return;
    call(clipMs >= Math.min(this.at + GRACE_MS, endMs - CLIP_END_MS));
  }

  /** A new welcome: the server's clock may have started again. */
  reset(): void {
    this.at = null;
    this.pending = false;
  }
}
