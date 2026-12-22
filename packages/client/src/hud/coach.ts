/**
 * First-match coaching: one short prompt at a time, shown when the play makes it useful and gone
 * once the Player has done it. Lessons done are remembered, so a second visit is not taught again,
 * and T (or the button) ends the lessons for good.
 * Coach is pure (unit tested): facts in, the lesson to show out. CoachLine only draws it.
 */
import { HEAT, SHOT, type ContactSurface, type ShotKind, type Slot, type Vec2 } from "@padel/shared";
import { button } from "./button.js";
import { keycap, mouse, wasdKeys } from "./glyphs.js";

export const LESSONS = ["move", "aim", "hit", "glass", "lob", "dash", "drop", "heat", "smash"] as const;
export type Lesson = (typeof LESSONS)[number];

/** Remembers the lessons done, as a JSON list. */
export const COACH_KEY = "mpc-coached";

/** What happened, and what the court looks like, since the last frame. */
export interface CoachFacts {
  /** We may be taught now: on court, in warm-up or a rally, with nothing big on screen. */
  open: boolean;
  /** A Match rally is on (not the warm-up). */
  rally: boolean;
  /** Metres we moved, and the share of the screen the pointer crossed. */
  movedM: number;
  pointer: number;
  /** The ball is coming to our Side. */
  incoming: boolean;
  /** …deep enough to reach our back glass. */
  deep: boolean;
  /** Both opponents are at the net; both are deep. */
  rivalsAtNet: boolean;
  rivalsDeep: boolean;
  /** We are close enough to the net to smash a high ball. */
  atNet: boolean;
  /** A Shot of ours, and whether the ball had come off our glass first. */
  ownShot: ShotKind | null;
  offGlass: boolean;
  dashing: boolean;
  heat: number;
  heatMax: number;
}

/** How much of an action counts as done. */
const MOVE_M = 2.5;
const POINTER = 0.9;
/** A prompt whose moment has passed stays this long, so it can be read. */
const LINGER_S = 3;
/** Shown this long in all without being done, a lesson has been read: let it go. */
const PATIENCE_S = 16;
/** Breathing room between two prompts, and how long the "done" tick shows. */
const GAP_S = 1.4;
export const TICK_S = 0.9;

export class Coach {
  private readonly done: Set<Lesson>;
  private active: Lesson | null = null;
  private moved = 0;
  private pointed = 0;
  private lingering = 0;
  private gap = 0.6;
  private readonly shownS = new Map<Lesson, number>();
  /** The lesson just learnt, still on screen with its tick. */
  private ticked = 0;

  constructor(done: Iterable<Lesson> = []) {
    this.done = new Set(done);
  }

  get lessonsDone(): Lesson[] {
    return LESSONS.filter((l) => this.done.has(l));
  }

  get finished(): boolean {
    return this.done.size === LESSONS.length;
  }

  /** No more lessons. */
  skip(): void {
    for (const l of LESSONS) this.done.add(l);
    this.active = null;
    this.ticked = 0;
  }

  /** The prompt to show now, `learnt` while it says well done; null for none. */
  update(f: CoachFacts, dt: number): { lesson: Lesson; learnt: boolean } | null {
    this.learn(f);
    if (this.active) {
      if (this.ticked > 0) {
        this.ticked -= dt;
        if (this.ticked <= 0) this.end();
      } else if (this.done.has(this.active)) {
        this.ticked = TICK_S;
      } else {
        const shown = (this.shownS.get(this.active) ?? 0) + (f.open ? dt : 0);
        this.shownS.set(this.active, shown);
        this.lingering = this.due(this.active, f) ? 0 : this.lingering + dt;
        if (shown >= PATIENCE_S) {
          this.done.add(this.active);
          this.end();
        } else if (this.lingering >= LINGER_S) this.end();
      }
    } else if (f.open && !this.finished) {
      this.gap -= dt;
      if (this.gap <= 0) {
        this.active = LESSONS.find((l) => !this.done.has(l) && this.due(l, f)) ?? null;
        this.lingering = 0;
      }
    }
    return this.active && f.open ? { lesson: this.active, learnt: this.ticked > 0 } : null;
  }

  private end(): void {
    this.active = null;
    this.ticked = 0;
    this.gap = GAP_S;
  }

  /** Anything done counts, prompted or not. */
  private learn(f: CoachFacts): void {
    if (!f.open) return;
    this.moved += f.movedM;
    if (this.done.has("move")) this.pointed += f.pointer;
    if (this.moved >= MOVE_M) this.done.add("move");
    if (this.pointed >= POINTER) this.done.add("aim");
    if (f.ownShot && f.ownShot !== "serve") {
      this.done.add("hit");
      if (f.ownShot === "lob" || f.ownShot === "drop" || f.ownShot === "smash") this.done.add(f.ownShot);
      if (f.offGlass) this.done.add("glass");
    }
    if (f.dashing) this.done.add("dash");
    if (f.heat >= f.heatMax) this.done.add("heat");
  }

  /** Whether this is the moment for a lesson. The first three come in order, before any other. */
  private due(l: Lesson, f: CoachFacts): boolean {
    switch (l) {
      case "move":
        return true;
      case "aim":
        return this.done.has("move");
      case "hit":
        return this.done.has("aim") && f.incoming;
      default:
        if (!this.done.has("hit") || !f.rally) return false;
    }
    switch (l) {
      case "glass":
        return f.incoming && f.deep;
      case "lob":
        return f.rivalsAtNet;
      case "drop":
        return f.rivalsDeep;
      case "dash":
        return f.incoming && this.done.has("glass");
      case "heat":
        return f.heat > 0 && this.done.has("dash");
      case "smash":
        return f.incoming && f.atNet && this.done.has("lob");
    }
  }
}

/** The lessons done, from storage; anything unreadable means none. Pure. */
export function parseLessons(raw: string | null): Lesson[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(list) ? LESSONS.filter((l) => list.includes(l)) : [];
  } catch {
    return [];
  }
}

const LINES: Record<Lesson, { glyphs: () => Element[]; text: string }> = {
  move: { glyphs: () => [wasdKeys()], text: "Move to the ball" },
  aim: { glyphs: () => [mouse(null)], text: "Point at the court: the ball goes there" },
  hit: { glyphs: () => [mouse("left")], text: "Hit when the ring closes" },
  glass: { glyphs: () => [], text: "Deep ball: let it come off the glass" },
  lob: { glyphs: () => [mouse("right")], text: "They hold the net: lob over them" },
  dash: { glyphs: () => [keycap("SHIFT", "Shift")], text: "Too far? Dash" },
  drop: { glyphs: () => [keycap("Q")], text: "They are deep: drop it short" },
  heat: { glyphs: () => [], text: "Three perfect hits in a row: the next one is hot" },
  smash: { glyphs: () => [mouse("left")], text: "High ball at the net: point just past it and smash" },
};

export class CoachLine {
  private drawn: string | null = null;
  private readonly body = document.createElement("span");

  constructor(
    private readonly root: HTMLElement,
    onSkip: () => void,
  ) {
    root.setAttribute("role", "status");
    root.setAttribute("aria-live", "polite");
    this.body.className = "co-body";
    const skip = button("co-skip", "Skip tips", onSkip);
    skip.prepend(keycap("T", null));
    root.replaceChildren(this.body, skip);
  }

  render(view: { lesson: Lesson; learnt: boolean } | null): void {
    const key = view ? view.lesson : null;
    this.root.classList.toggle("learnt", view?.learnt ?? false);
    if (key === this.drawn) return;
    this.drawn = key;
    this.root.classList.toggle("show", view !== null);
    if (!view) return;
    const line = LINES[view.lesson];
    const text = document.createElement("span");
    text.className = "co-text";
    text.textContent = line.text;
    this.body.replaceChildren(...line.glyphs(), text);
  }
}

/** What the page sees each frame, before it is turned into facts. */
export interface CoachView {
  open: boolean;
  rally: boolean;
  slot: Slot;
  /** The half we defend. */
  side: -1 | 1;
  own: Vec2;
  pointer: { x: number; y: number };
  ball: Vec2;
  players: readonly { slot: Slot; pos: Vec2 }[];
  dashing: boolean;
  heat: number;
}

/** Opponents nearer the net than this (m) hold it; further than that they are deep. */
const AT_NET_M = 4;
const DEEP_M = 6.5;
/** A frame-to-frame jump longer than this is a teleport (a serve set up), not our own legs. */
const TELEPORT_M = 0.6;

const sameTeam = (a: Slot, b: Slot) => a[0] === b[0];

/** Whether both opponents of `slot` satisfy `test` on their distance to the net; false unless both are there. Pure. */
export function bothRivals(players: CoachView["players"], slot: Slot, test: (netM: number) => boolean): boolean {
  const rivals = players.filter((p) => !sameTeam(p.slot, slot));
  return rivals.length === 2 && rivals.every((p) => test(Math.abs(p.pos.z)));
}

/** The coaching as the page uses it: watches our play, runs the Coach, draws its line, remembers. */
export class Coaching {
  private readonly coach: Coach;
  private readonly line: CoachLine;
  private last: { own: Vec2; pointer: { x: number; y: number }; ballZ: number } | null = null;
  private ownShot: ShotKind | null = null;
  private offGlass = false;
  /** The ball came off our own glass and nobody has hit it since. */
  private glassBall = false;
  private saved = "";

  /** `held` (dev only) keeps one lesson on screen; `fresh` ignores what was learnt before. */
  constructor(
    root: HTMLElement,
    private readonly held: Lesson | null = null,
    fresh = false,
  ) {
    let raw: string | null = null;
    try {
      raw = fresh ? null : localStorage.getItem(COACH_KEY);
    } catch {
      // storage blocked (private mode): taught again each visit
    }
    this.coach = new Coach(parseLessons(raw));
    this.saved = JSON.stringify(this.coach.lessonsDone);
    this.line = new CoachLine(root, () => this.skip());
  }

  skip(): void {
    this.coach.skip();
    this.save();
    this.line.render(null);
  }

  shot(shot: { slot: Slot; kind: ShotKind }, self: Slot | null): void {
    if (shot.slot === self) {
      this.ownShot = shot.kind;
      this.offGlass = this.glassBall;
    }
    this.glassBall = false;
  }

  contact(surface: ContactSurface, z: number, side: -1 | 1): void {
    if (surface === "glass" && z * side > 0) this.glassBall = true;
  }

  /** Once per frame; null while we have no Seat or a replay is on. */
  update(v: CoachView | null, dt: number): void {
    if (this.held) {
      this.line.render({ lesson: this.held, learnt: false });
      return;
    }
    if (!v) {
      this.last = null;
      this.line.render(null);
      return;
    }
    const { last } = this;
    const movedM = last ? Math.hypot(v.own.x - last.own.x, v.own.z - last.own.z) : 0;
    const toUs = last ? (v.ball.z - last.ballZ) * v.side > 0.02 : false;
    const view = this.coach.update(
      {
        open: v.open,
        rally: v.rally,
        movedM: movedM < TELEPORT_M ? movedM : 0,
        pointer: last ? Math.hypot(v.pointer.x - last.pointer.x, v.pointer.y - last.pointer.y) / 2 : 0,
        incoming: toUs,
        deep: v.ball.z * v.side > AT_NET_M,
        atNet: Math.abs(v.own.z) < SHOT.smashMaxDistM,
        rivalsAtNet: bothRivals(v.players, v.slot, (m) => m < AT_NET_M),
        rivalsDeep: bothRivals(v.players, v.slot, (m) => m > DEEP_M),
        ownShot: this.ownShot,
        offGlass: this.offGlass,
        dashing: v.dashing,
        heat: v.heat,
        heatMax: HEAT.max,
      },
      dt,
    );
    this.ownShot = null;
    this.offGlass = false;
    this.last = { own: { x: v.own.x, z: v.own.z }, pointer: { x: v.pointer.x, y: v.pointer.y }, ballZ: v.ball.z };
    this.line.render(view);
    this.save();
  }

  private save(): void {
    const now = JSON.stringify(this.coach.lessonsDone);
    if (now === this.saved) return;
    this.saved = now;
    try {
      localStorage.setItem(COACH_KEY, now);
    } catch {
      // storage blocked: remembered for this page only
    }
  }
}
