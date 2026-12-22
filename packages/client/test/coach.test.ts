import { describe, expect, it } from "vitest";
import { Coach, LESSONS, TICK_S, bothRivals, parseLessons, type CoachFacts, type Lesson } from "../src/hud/coach.js";

const IDLE: CoachFacts = {
  open: true,
  rally: false,
  movedM: 0,
  pointer: 0,
  incoming: false,
  deep: false,
  rivalsAtNet: false,
  rivalsDeep: false,
  atNet: false,
  ownShot: null,
  offGlass: false,
  dashing: false,
  heat: 0,
  heatMax: 3,
};
const facts = (over: Partial<CoachFacts> = {}): CoachFacts => ({ ...IDLE, ...over });

/** Run `s` seconds of the same facts; the last view. */
function run(c: Coach, s: number, over: Partial<CoachFacts> = {}) {
  let view = null as ReturnType<Coach["update"]>;
  for (let t = 0; t < s; t += 0.1) view = c.update(facts(over), 0.1);
  return view;
}

describe("Coach", () => {
  it("starts with moving, ticks it once done, then teaches to aim", () => {
    const c = new Coach();
    expect(run(c, 1)).toEqual({ lesson: "move", learnt: false });
    c.update(facts({ movedM: 3 }), 0.1);
    expect(c.lessonsDone).toEqual(["move"]);
    expect(run(c, TICK_S / 2)).toEqual({ lesson: "move", learnt: true });
    expect(run(c, 3)).toEqual({ lesson: "aim", learnt: false });
  });

  it("teaches the hit when a ball comes, then nothing new in the warm-up", () => {
    const c = new Coach(["move", "aim"]);
    expect(run(c, 2)).toBeNull();
    expect(run(c, 1, { incoming: true })?.lesson).toBe("hit");
    c.update(facts({ ownShot: "drive" }), 0.1);
    expect(run(c, 6, { incoming: true, deep: true, rivalsAtNet: true })).toBeNull();
  });

  it.each<[Lesson, Partial<CoachFacts>, Partial<CoachFacts>]>([
    ["glass", { incoming: true, deep: true }, { ownShot: "drive", offGlass: true }],
    ["lob", { rivalsAtNet: true }, { ownShot: "lob" }],
    ["smash", { incoming: true, atNet: true }, { ownShot: "smash" }],
    ["drop", { rivalsDeep: true }, { ownShot: "drop" }],
  ])("shows %s when the play calls for it, until it is done", (lesson, when, act) => {
    const c = new Coach(lesson === "smash" ? ["move", "aim", "hit", "lob"] : ["move", "aim", "hit"]);
    expect(run(c, 1.5, { rally: true, ...when })?.lesson).toBe(lesson);
    c.update(facts({ rally: true, ...act }), 0.1);
    expect(c.lessonsDone).toContain(lesson);
  });

  it("counts what was done without being asked", () => {
    const c = new Coach(["move", "aim", "hit"]);
    c.update(facts({ rally: true, dashing: true, heat: 3 }), 0.1);
    expect(c.lessonsDone).toEqual(expect.arrayContaining(["dash", "heat"]));
  });

  it("drops a prompt whose moment passed, without marking it done", () => {
    const c = new Coach(["move", "aim", "hit"]);
    run(c, 1.5, { rally: true, rivalsAtNet: true });
    expect(run(c, 3.5, { rally: true })).toBeNull();
    expect(c.lessonsDone).not.toContain("lob");
  });

  it("gives up on a prompt read for long enough", () => {
    const c = new Coach(["move", "aim", "hit"]);
    run(c, 18, { rally: true, rivalsAtNet: true });
    expect(c.lessonsDone).toContain("lob");
  });

  it("hides while something else has the screen, and for good once skipped", () => {
    const c = new Coach();
    run(c, 1);
    expect(c.update(facts({ open: false }), 0.1)).toBeNull();
    c.skip();
    expect(c.finished).toBe(true);
    expect(run(c, 5)).toBeNull();
  });
});

describe("parseLessons", () => {
  it("reads the lessons it knows, and nothing from anything else", () => {
    expect(parseLessons('["move","juggle","lob"]')).toEqual(["move", "lob"]);
    expect(parseLessons(null)).toEqual([]);
    expect(parseLessons("{oops")).toEqual([]);
    expect(parseLessons('"move"')).toEqual([]);
    expect(LESSONS).toHaveLength(9);
  });
});

describe("bothRivals", () => {
  const at = (slot: "A1" | "A2" | "B1" | "B2", z: number) => ({ slot, pos: { x: 0, z } });
  it("asks it of the two opponents only, wherever they stand", () => {
    const players = [at("A1", -9), at("A2", -9), at("B1", 2), at("B2", 3)];
    expect(bothRivals(players, "A1", (m) => m < 4)).toBe(true);
    expect(bothRivals(players, "B1", (m) => m < 4)).toBe(false);
    expect(bothRivals(players.slice(0, 3), "A1", (m) => m < 4)).toBe(false);
  });
});
