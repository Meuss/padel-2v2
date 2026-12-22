/** How rich a world module draws itself. */
export type Quality = "high" | "low";

/**
 * The picture's level, best first. "medium" is the "high" world at a lower resolution, without the
 * costliest finishing (ambient occlusion, mirrored players): the step an ordinary laptop lands on.
 */
export const QUALITY_LEVELS = ["high", "medium", "low"] as const;
export type QualityLevel = (typeof QUALITY_LEVELS)[number];

/** What the world modules draw at each level. */
export const worldQuality = (l: QualityLevel): Quality => (l === "low" ? "low" : "high");

const WARMUP_MS = 1500;
const WINDOW_MS = 3000;
/** Median frame time above which the picture drops a level (below ~45 fps)… */
const DROP_MS = 22;
/** …and above which it goes straight to "low": one step would not save it. */
const PLUNGE_MS = 40;
/** Median frame time under which it may climb back a level (60 Hz vsync is ~16.7 ms)… */
const RISE_MS = 18;
/** …for this many consecutive windows. */
const RISE_WINDOWS = 2;
/** After dropping from a level this many times, it is out of reach for the session. */
const MAX_DROPS = 2;
/**
 * Longer frames are stalls (hidden tab, GC, loading), not render cost: ignored entirely.
 * High enough that a machine rendering at 2–4 fps still gets judged.
 */
const STALL_MS = 1000;
/**
 * A window is judged only when its kept frames cover at least this share of its length,
 * so a window mostly spent in a stall is skipped rather than judged on a few frames.
 */
const MIN_COVERAGE = 0.5;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Decide quality from recent frame times (ms). Pure, with hysteresis. */
export class QualityMonitor {
  /** Index into QUALITY_LEVELS. */
  private q: number;
  /** The best level still allowed. */
  private ceiling = 0;
  private windowStart: number;
  private frames: number[] = [];
  /** Sum of `frames`, i.e. the window time they cover. */
  private covered = 0;
  private goodWindows = 0;
  private drops = QUALITY_LEVELS.map(() => 0);

  /** `startMs` is the construction time on the same clock as `sample`'s `nowMs`. */
  constructor(initial: QualityLevel, startMs: number = performance.now()) {
    this.q = QUALITY_LEVELS.indexOf(initial);
    this.windowStart = startMs + WARMUP_MS;
  }

  private get level(): QualityLevel {
    return QUALITY_LEVELS[this.q]!;
  }

  /** Feed one frame time; returns the quality to use now (may change at most once per 3 s window). */
  sample(frameMs: number, nowMs: number): QualityLevel {
    if (nowMs < this.windowStart) return this.level; // warm-up
    if (frameMs <= STALL_MS) {
      this.frames.push(frameMs);
      this.covered += frameMs;
    }
    const elapsed = nowMs - this.windowStart;
    if (elapsed < WINDOW_MS) return this.level;

    // The window is complete: judge it once (if its frames cover enough of it), then start the next one.
    const frames = this.frames;
    const covered = this.covered;
    this.resetWindow(nowMs);
    if (frames.length === 0 || covered < elapsed * MIN_COVERAGE) return this.level;
    const m = median(frames);
    const lowest = QUALITY_LEVELS.length - 1;
    if (m > DROP_MS) {
      this.goodWindows = 0;
      if (this.q < lowest) {
        if (++this.drops[this.q]! >= MAX_DROPS) this.ceiling = this.q + 1;
        this.q = m > PLUNGE_MS ? lowest : this.q + 1;
      }
    } else if (this.q > this.ceiling) {
      this.goodWindows = m < RISE_MS ? this.goodWindows + 1 : 0;
      if (this.goodWindows >= RISE_WINDOWS) {
        this.q--;
        this.goodWindows = 0;
      }
    }
    return this.level;
  }

  /** Discard the partial window and start a fresh one at `nowMs` (e.g. when a hidden tab becomes visible). */
  resetWindow(nowMs: number): void {
    this.frames = [];
    this.covered = 0;
    // Never cut the initial warm-up short.
    this.windowStart = Math.max(this.windowStart, nowMs);
  }
}
