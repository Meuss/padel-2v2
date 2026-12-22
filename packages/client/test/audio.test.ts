import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContactSurface, MatchMsg, ShotKind, Timing } from "@padel/shared";
import { Crowd, crowdReaction, isBigPoint, type CrowdVoice } from "../src/audio/crowd.js";
import { AudioEngine } from "../src/audio/engine.js";
import { fetchSound, markerShift } from "../src/audio/samples.js";
import { CROWD, HITS, MARKER_S, type Take } from "../src/audio/sprites.js";
import { Steps, type FootSound } from "../src/audio/steps.js";
import * as synth from "../src/audio/synth.js";
import {
  SOUND_STALE_MS,
  contactVoice,
  crowdBeds,
  crowdLevel,
  distanceMix,
  screenPan,
  shotVoice,
  shouldPlay,
} from "../src/audio/voices.js";

const SURFACES: ContactSurface[] = ["floor", "glass", "fence", "net"];
const KINDS: ShotKind[] = ["drive", "lob", "drop", "smash", "serve"];
const TIMINGS: Timing[] = ["early", "perfect", "late"];

describe("contactVoice", () => {
  it("is silent (null) below 1.5 m/s", () => {
    for (const s of SURFACES) {
      expect(contactVoice(s, 0)).toBeNull();
      expect(contactVoice(s, 1.49)).toBeNull();
      expect(contactVoice(s, 1.5)).not.toBeNull();
    }
  });

  it("gets louder and brighter, and never the reverse, with speed", () => {
    for (const s of SURFACES) {
      let prev = { gain: 0, cutoff: 0 };
      for (let v = 1.5; v <= 40; v += 0.5) {
        const p = contactVoice(s, v)!;
        expect(p.gain).toBeGreaterThanOrEqual(prev.gain);
        expect(p.cutoff).toBeGreaterThanOrEqual(prev.cutoff);
        expect(p.gain).toBeLessThanOrEqual(1);
        prev = p;
      }
      expect(contactVoice(s, 20)!.gain).toBeGreaterThan(contactVoice(s, 3)!.gain);
    }
  });
});

describe("shotVoice", () => {
  it("is loudest for a Smash and softest for a Drop", () => {
    const gain = (k: ShotKind) => shotVoice(k, "perfect").gain;
    expect(gain("smash")).toBeGreaterThan(gain("drive"));
    expect(gain("drive")).toBeGreaterThan(gain("lob"));
    expect(gain("lob")).toBeGreaterThan(gain("drop"));
    // Even a mistimed Smash outweighs a perfect Drive.
    expect(shotVoice("smash", "early").gain).toBeGreaterThan(gain("drive"));
  });

  it("is louder and brighter for perfect Timing, and never over full scale", () => {
    for (const k of KINDS) {
      for (const off of ["early", "late"] as const) {
        expect(shotVoice(k, "perfect").gain).toBeGreaterThan(shotVoice(k, off).gain);
        expect(shotVoice(k, "perfect").cutoff).toBeGreaterThan(shotVoice(k, off).cutoff);
      }
      expect(shotVoice(k, "perfect", 60, true).gain).toBeLessThanOrEqual(1);
    }
  });

  it("follows the ball's speed, and Heat", () => {
    expect(shotVoice("drive", "perfect", 20).gain).toBeGreaterThan(shotVoice("drive", "perfect", 10).gain);
    expect(shotVoice("drive", "perfect", 15, true).gain).toBeGreaterThan(shotVoice("drive", "perfect", 15).gain);
  });
});

describe("shotVoice's layers", () => {
  it("picks the recordings by how hard the ball is hit", () => {
    expect(KINDS.map((k) => shotVoice(k, "perfect").family)).toEqual(["firm", "soft", "soft", "smash", "firm"]);
  });

  it("gives perfect Timing its body, early the frame's clack, late a muffled face", () => {
    const [early, perfect, late] = TIMINGS.map((t) => shotVoice("drive", t));
    expect(perfect!.thump).toBeGreaterThan(0);
    expect(perfect!.rim).toBe(0);
    expect(early!.rim).toBeGreaterThan(0);
    expect(early!.floor).toBeGreaterThan(perfect!.floor);
    expect(late!.cutoff).toBeLessThan(early!.cutoff / 2);
    expect(late!.thump + late!.rim).toBe(0);
  });

  it("puts more weight under a Smash, and the most under a hot one", () => {
    const share = (v: ReturnType<typeof shotVoice>) => v.thump / v.gain;
    expect(share(shotVoice("smash", "perfect"))).toBeGreaterThan(share(shotVoice("drive", "perfect")));
    expect(share(shotVoice("smash", "perfect", 22, true))).toBeGreaterThan(share(shotVoice("smash", "perfect", 22)));
  });
});

describe("distanceMix", () => {
  it("makes far sounds quieter, duller and wetter", () => {
    const near = distanceMix(12);
    const far = distanceMix(28);
    expect(far.gain).toBeLessThan(near.gain);
    expect(far.air).toBeLessThan(near.air);
    expect(far.wet).toBeGreaterThan(near.wet);
    expect(distanceMix(0).gain).toBe(1);
  });
});

// ── Timbres ──────────────────────────────────────────────────────────────────

const RATE = 24000;
const peak = (b: Float32Array) => b.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** Seconds until the sound stays 30 dB under its peak. */
function length(b: Float32Array): number {
  const floor = peak(b) / 31.6;
  let i = b.length - 1;
  while (i > 0 && Math.abs(b[i]!) < floor) i--;
  return i / RATE;
}
/** Zero crossings per second over the first `s` seconds: a cheap measure of brightness. */
function brightness(b: Float32Array, s = 0.02): number {
  const n = Math.min(b.length, Math.floor(s * RATE));
  let c = 0;
  for (let i = 1; i < n; i++) if (b[i - 1]! < 0 !== b[i]! < 0) c++;
  return c / (n / RATE) / 2;
}

describe("synth", () => {
  const struck: [string, (seed: number) => Float32Array][] = [
    ...KINDS.flatMap((k) => TIMINGS.map((t): [string, (s: number) => Float32Array] => [`${k} ${t}`, (s) => synth.strike(k, t, RATE, synth.seeded(s))])),
    ["turf", (s) => synth.turfBounce(RATE, synth.seeded(s))],
    ["glass", (s) => synth.glassHit(RATE, synth.seeded(s))],
    ["mesh", (s) => synth.meshHit(RATE, synth.seeded(s))],
    ["net", (s) => synth.netHit(RATE, synth.seeded(s))],
    ["step", (s) => synth.footstep(RATE, synth.seeded(s))],
    ["skid", (s) => synth.skid(RATE, synth.seeded(s))],
    ["whoosh", (s) => synth.whoosh(0.3, 300, 1500, 0.4, RATE, synth.seeded(s))],
  ];

  it.each(struck)("%s: full scale without clipping, starts and ends silent, two takes differ", (_name, make) => {
    const a = make(1);
    expect(a.every(Number.isFinite)).toBe(true);
    expect(peak(a)).toBeGreaterThan(0.9);
    expect(peak(a)).toBeLessThanOrEqual(1);
    expect(Math.abs(a[0]!)).toBeLessThan(0.35);
    expect(Math.abs(a[a.length - 1]!)).toBeLessThan(0.001);
    expect(make(2)).not.toEqual(a);
    expect(make(1)).toEqual(a);
  });

  it("gives each surface its own length: turf is a pat, glass rings, mesh chatters longest", () => {
    const rng = () => synth.seeded(3);
    const turf = length(synth.turfBounce(RATE, rng()));
    const glass = length(synth.glassHit(RATE, rng()));
    const mesh = length(synth.meshHit(RATE, rng()));
    expect(turf).toBeLessThan(0.1);
    expect(glass).toBeGreaterThan(2 * turf);
    expect(mesh).toBeGreaterThan(glass);
  });

  it("tells Timings apart by ear: early is thin and high, late is dull", () => {
    const b = (t: Timing) => brightness(synth.strike("drive", t, RATE, synth.seeded(5)));
    expect(b("early")).toBeGreaterThan(b("perfect"));
    expect(b("late")).toBeLessThan(b("perfect"));
  });
});

// ── Recordings ───────────────────────────────────────────────────────────────

describe("sprites", () => {
  const files = [HITS, CROWD].map((f) => ({ ...f, path: fileURLToPath(new URL(`../public/audio/${f.file}`, import.meta.url)) }));

  it("are there, and small enough not to matter", () => {
    for (const f of files) expect(existsSync(f.path)).toBe(true);
    expect(files.reduce((n, f) => n + statSync(f.path).size, 0)).toBeLessThan(1.5e6);
  });

  it("hold takes that never overlap, all after the click", () => {
    for (const f of files) {
      const all = (Object.values(f.takes) as (readonly Take[])[]).flat().sort((a, b) => a[0] - b[0]);
      let end = 0.115;
      for (const [start, length] of all) {
        expect(start).toBeGreaterThan(end);
        expect(length).toBeGreaterThan(0.1);
        end = start + length;
      }
    }
  });

  it("have several takes of everything heard often", () => {
    for (const name of ["firm", "smash", "soft", "rim", "floor", "glass", "fence", "step"] as const) expect(HITS.takes[name].length).toBeGreaterThanOrEqual(4);
  });
});

describe("markerShift", () => {
  /** Silence with the files' opening click in it, `late` seconds late. */
  const opening = (late: number, rate: number) => {
    const d = new Float32Array(rate);
    const at = Math.round((MARKER_S + late) * rate);
    const n = Math.round((24 / 44100) * rate);
    for (let i = 0; i < n; i++) d[at + i] = 0.9 * Math.sin((Math.PI * i) / (n - 1)) ** 2;
    d[Math.floor(rate * 0.12)] = 1; // the first take, louder than the click
    return d;
  };

  it("finds how late a decoder is, to a fraction of a millisecond, at any rate", () => {
    for (const rate of [44100, 48000, 96000]) {
      for (const late of [-0.02, 0, 0.0131, 0.0251, 0.05]) expect(markerShift(opening(late, rate), rate)).toBeCloseTo(late, 4 - 1);
    }
  });

  it("shifts nothing when there is no click", () => {
    expect(markerShift(new Float32Array(48000), 48000)).toBe(0);
    expect(markerShift(new Float32Array(0), 48000)).toBe(0);
  });
});

describe("fetchSound", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks for the version the map was made for, and refuses an error page", async () => {
    const fetched = vi.fn(async (_url: string) => new Response(new Uint8Array([1, 2]), { status: 200 }));
    vi.stubGlobal("fetch", fetched);
    expect((await fetchSound("hits")).byteLength).toBe(2);
    expect(fetched.mock.calls[0]![0]).toContain(`audio/hits.mp3?v=${HITS.v}`);
    vi.stubGlobal("fetch", async () => new Response("no", { status: 404 }));
    await expect(fetchSound("crowd")).rejects.toThrow("404");
  });
});

describe("crowdLevel", () => {
  it("idles at 0.15 for the first shots and tops out at 0.6 from 12", () => {
    expect(crowdLevel(0)).toBeCloseTo(0.15);
    expect(crowdLevel(2)).toBeCloseTo(0.15);
    expect(crowdLevel(12)).toBeCloseTo(0.6);
    expect(crowdLevel(40)).toBeCloseTo(0.6);
  });

  it("rises monotonically and smoothly in between", () => {
    let prev = crowdLevel(0);
    for (let n = 0; n <= 20; n += 0.25) {
      const l = crowdLevel(n);
      expect(l).toBeGreaterThanOrEqual(prev);
      expect(l - prev).toBeLessThan(0.05); // no jumps
      prev = l;
    }
    expect(crowdLevel(7)).toBeGreaterThan(0.15);
    expect(crowdLevel(7)).toBeLessThan(0.6);
  });

  it("is higher through a point that matters", () => {
    for (const n of [0, 5, 14]) expect(crowdLevel(n, true)).toBeGreaterThan(crowdLevel(n));
  });
});

describe("crowdBeds", () => {
  it("brings the watching hall up over the talking one, and hushes both", () => {
    expect(crowdBeds(crowdLevel(0))).toEqual({ calm: 1, hot: 0 });
    const long = crowdBeds(crowdLevel(14));
    expect(long.hot).toBeCloseTo(1);
    expect(long.calm).toBeLessThan(1);
    const hush = crowdBeds(crowdLevel(0) * 0.3);
    expect(hush.calm).toBeLessThan(0.5);
    expect(hush.hot).toBe(0);
  });
});

describe("shouldPlay", () => {
  it("drops events more than 200 ms old", () => {
    expect(SOUND_STALE_MS).toBe(200);
    expect(shouldPlay(1000, 1000)).toBe(true);
    expect(shouldPlay(1000, 1200)).toBe(true);
    expect(shouldPlay(1000, 1201)).toBe(false);
    expect(shouldPlay(1000, 5000)).toBe(false);
  });

  it("plays events that are not due yet", () => {
    expect(shouldPlay(1000, 900)).toBe(true);
  });
});

describe("screenPan", () => {
  it("maps the screen's x to -0.8…0.8", () => {
    expect(screenPan(0, 1000)).toBeCloseTo(-0.8);
    expect(screenPan(500, 1000)).toBeCloseTo(0);
    expect(screenPan(1000, 1000)).toBeCloseTo(0.8);
    expect(screenPan(-400, 1000)).toBeCloseTo(-0.8);
    expect(screenPan(3000, 1000)).toBeCloseTo(0.8);
    expect(screenPan(10, 0)).toBe(0);
  });
});

// ── The crowd ────────────────────────────────────────────────────────────────

const MATCH: MatchMsg = {
  t: "match",
  phase: "rally",
  pointA: "0",
  pointB: "0",
  gamesA: 0,
  gamesB: 0,
  tiebreak: false,
  sideA: -1,
  serverSlot: "A1",
  serveBox: "deuce",
  awaitingServe: false,
  tossing: false,
  event: null,
  eventKind: null,
  eventTeam: null,
  pointTag: null,
  reason: null,
  highlight: null,
  winner: null,
  stats: null,
};
const point = (over: Partial<MatchMsg>): MatchMsg => ({ ...MATCH, phase: "between", event: "POINT", eventKind: "point", eventTeam: "A", ...over });

function listen(onGasp?: (intensity: number) => void) {
  const heard: [string, number][] = [];
  const note = (name: string) => (v = 0) => void heard.push([name, v]);
  const voice: CrowdVoice = { crowd: note("crowd"), cheer: note("cheer"), gasp: note("gasp"), ooh: note("ooh"), clapBeat: note("clap") };
  const of = (name: string) => heard.filter((h) => h[0] === name).map((h) => h[1]);
  return { crowd: new Crowd(voice, onGasp), of };
}

describe("crowdReaction", () => {
  const intensity = (over: Partial<MatchMsg>) => {
    const r = crowdReaction(point(over));
    return r?.kind === "cheer" ? r.intensity : 0;
  };

  it("cheers as big as the point deserves", () => {
    const plain = intensity({});
    for (const pointTag of ["ace", "smash", "drop", "longRally"] as const) expect(intensity({ pointTag })).toBeGreaterThan(plain);
    expect(intensity({ pointTag: "byThree" })).toBe(1);
    expect(intensity({ eventKind: "game" })).toBeGreaterThan(plain);
    expect(intensity({ eventKind: "set" })).toBe(1);
  });

  it("goes 'ooh' on a Fault, claps politely at a double fault and stays quiet otherwise", () => {
    expect(crowdReaction(point({ eventKind: "fault", eventTeam: null }))?.kind).toBe("ooh");
    expect(intensity({ eventKind: "fault", eventTeam: "B" })).toBeLessThan(intensity({}));
    for (const eventKind of ["let", "reset", "start", null] as const) expect(crowdReaction(point({ eventKind }))).toBeNull();
  });
});

describe("isBigPoint", () => {
  it("is the Golden point, or a point that can win the Set", () => {
    expect(isBigPoint({ ...MATCH, pointA: "40", pointB: "40" })).toBe(true);
    expect(isBigPoint({ ...MATCH, pointA: "40", pointB: "15", gamesA: 5, gamesB: 3 })).toBe(true);
    expect(isBigPoint({ ...MATCH, pointA: "15", pointB: "40", gamesA: 5, gamesB: 3 })).toBe(false);
    expect(isBigPoint({ ...MATCH, pointA: "40", pointB: "15", gamesA: 5, gamesB: 5 })).toBe(false);
    expect(isBigPoint({ ...MATCH, pointA: "40", pointB: "15" })).toBe(false);
    expect(isBigPoint({ ...MATCH, tiebreak: true, gamesA: 6, gamesB: 6, pointA: "6", pointB: "4" })).toBe(true);
    expect(isBigPoint({ ...MATCH, tiebreak: true, gamesA: 6, gamesB: 6, pointA: "5", pointB: "4" })).toBe(false);
  });
});

describe("Crowd", () => {
  it("murmurs louder as the rally goes on, and settles when the point ends", () => {
    const { crowd, of } = listen();
    for (let i = 0; i < 10; i++) crowd.shot("drive", i % 2 ? "B" : "A", i);
    const levels = of("crowd");
    expect(levels.at(-1)!).toBeGreaterThan(levels[0]!);
    crowd.match(point({}), 11);
    expect(of("crowd").at(-1)!).toBeCloseTo(levels[0]!);
  });

  it("gasps when a Smash comes back, but not on top of itself", () => {
    const { crowd, of } = listen();
    crowd.shot("smash", "A", 0);
    expect(of("gasp")).toHaveLength(0);
    crowd.shot("lob", "B", 1);
    crowd.net(1.2);
    expect(of("gasp")).toHaveLength(1);
  });

  it("gasps once in a rally, and shows each one in the stands", () => {
    const seen: number[] = [];
    const { crowd, of } = listen((i) => seen.push(i));
    for (let i = 0; i < 12; i++) crowd.shot("smash", i % 2 ? "B" : "A", i * 6);
    expect(of("gasp")).toHaveLength(1);
    expect(seen).toEqual(of("gasp"));
    crowd.match(point({}), 80);
    crowd.shot("smash", "A", 90);
    crowd.shot("lob", "B", 91);
    expect(of("gasp")).toHaveLength(2);
  });

  it("cheers each event once, however often the match is sent", () => {
    const { crowd, of } = listen();
    expect(crowd.match(point({}), 0)).toBeGreaterThan(0);
    expect(crowd.match(point({ awaitingServe: true }), 1)).toBe(0);
    expect(of("cheer")).toHaveLength(1);
  });

  it("roars at a by-three as it leaves, and only claps when the point is called", () => {
    const { crowd, of } = listen();
    crowd.byThree(10);
    crowd.byThree(10.1);
    crowd.match(point({ pointTag: "byThree" }), 10.5);
    expect(of("cheer")[0]).toBe(1);
    expect(of("cheer")).toHaveLength(2);
    expect(of("cheer")[1]!).toBeLessThan(0.6);
  });

  it("claps ever faster before a Golden point, hushes for the toss and stops", () => {
    const { crowd, of } = listen();
    const golden = { ...MATCH, phase: "serve" as const, pointA: "40", pointB: "40" };
    crowd.match(golden, 0);
    const at: number[] = [];
    for (let t = 0; t < 6; t += 1 / 60) {
      const n = of("clap").length;
      crowd.update(t);
      if (of("clap").length > n) at.push(t);
    }
    expect(at.length).toBeGreaterThan(8);
    expect(at.at(-1)! - at.at(-2)!).toBeLessThan(at[1]! - at[0]!);
    const before = of("clap").length;
    const level = of("crowd").at(-1) ?? crowdLevel(0);
    crowd.match({ ...golden, tossing: true }, 6);
    expect(of("crowd").at(-1)!).toBeLessThan(level / 2);
    for (let t = 6; t < 9; t += 1 / 60) crowd.update(t);
    expect(of("clap")).toHaveLength(before);
  });

  it("is livelier through a Golden point, until it is over", () => {
    const { crowd, of } = listen();
    const golden = { ...MATCH, phase: "serve" as const, pointA: "40", pointB: "40" };
    crowd.match(golden, 0);
    crowd.shot("drive", "A", 1);
    expect(of("crowd").at(-1)!).toBeCloseTo(crowdLevel(1, true));
    crowd.match(point({ eventKind: "game" }), 2);
    expect(of("crowd").at(-1)!).toBeCloseTo(crowdLevel(0));
  });

  it("does not clap before an ordinary point", () => {
    const { crowd, of } = listen();
    crowd.match({ ...MATCH, phase: "serve" }, 0);
    for (let t = 0; t < 5; t += 1 / 60) crowd.update(t);
    expect(of("clap")).toHaveLength(0);
  });
});

// ── Feet ─────────────────────────────────────────────────────────────────────

describe("Steps", () => {
  /** Run a player along x with the given speed over time; returns what was heard. */
  function run(seconds: number, speed: (t: number) => number): FootSound[] {
    const heard: FootSound[] = [];
    const s = new Steps((sound) => heard.push(sound));
    let x = 0;
    for (let t = 0; t < seconds; t += 1 / 60) {
      x += speed(t) / 60;
      s.move("A1", x, 0, 1 / 60);
    }
    return heard;
  }

  it("hears about four footfalls a second at a run, and none standing still", () => {
    const steps = run(2, () => 6.5).filter((s) => s === "step").length;
    expect(steps).toBeGreaterThanOrEqual(6);
    expect(steps).toBeLessThanOrEqual(10);
    expect(run(2, () => 0)).toEqual([]);
    expect(run(2, () => 6.5)).not.toContain("skid");
  });

  it("skids once when the player turns back at speed, and not when setting off", () => {
    expect(run(1.4, (t) => (t < 0.8 ? 6.5 : -6.5)).filter((s) => s === "skid")).toHaveLength(1);
    expect(run(1, (t) => (t < 0.3 ? 0 : 6.5))).not.toContain("skid");
  });

  it("hears one dash per dash, and ignores a jump to a new position", () => {
    expect(run(1.2, (t) => (t > 0.4 && t < 0.62 ? 13 : 5)).filter((s) => s === "dash")).toHaveLength(1);
    const heard: FootSound[] = [];
    const s = new Steps((sound) => heard.push(sound));
    s.move("B1", 0, 0, 1 / 60);
    s.move("B1", 4, 5, 1 / 60);
    s.move("B1", 4, 5, 1 / 60);
    expect(heard).toEqual([]);
  });
});

describe("AudioEngine without Web Audio", () => {
  it("constructs and ignores every call", () => {
    const a = new AudioEngine();
    const here = { pan: 0.3, distance: 12 };
    expect(() => {
      a.unlock();
      a.shot({ kind: "smash", timing: "perfect" }, here);
      a.contact({ surface: "glass", speed: 10 }, here);
      a.foot("step", 1, true, here);
      a.swing(here);
      a.crowd(0.4);
      a.cheer(1);
      a.ooh();
      a.gasp(1);
      a.clapBeat(1);
      a.setMuted(true);
    }).not.toThrow();
    expect(a.muted).toBe(true);
    a.setMuted(false);
    expect(a.muted).toBe(false);
    expect(Object.values(a.stats).every((n) => n === 0)).toBe(true);
  });
});

// ── The engine on a fake Web Audio ───────────────────────────────────────────

/** Enough of Web Audio for the engine to run: nodes record what is started. */
function fakeAudio() {
  const started: { buffer: unknown; offset: number; at: number; loop: boolean; rate: number }[] = [];
  const param = (value = 0) => ({ value, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} });
  const node = (extra: object = {}): object => ({ connect: (to: unknown) => to, disconnect() {}, gain: param(1), frequency: param(), Q: param(), pan: param(), ...extra });
  const buffer = (channels: number, length: number, sampleRate: number) => {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return { duration: length / sampleRate, sampleRate, getChannelData: (c: number) => data[c]! };
  };
  const state = { state: "running", decode: true };
  class Context {
    currentTime = 10;
    sampleRate = 8000;
    destination = {};
    get state() {
      return state.state;
    }
    async resume() {
      state.state = "running";
    }
    async suspend() {
      state.state = "suspended";
    }
    createGain = () => node();
    createBiquadFilter = () => node();
    createStereoPanner = () => node();
    createConvolver = () => node();
    createWaveShaper = () => node();
    createOscillator = () => node({ start() {} });
    createDynamicsCompressor = () => node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
    createBuffer = buffer;
    createBufferSource = () => {
      const s = { buffer: null as unknown, loop: false, playbackRate: param(1), connect: (to: unknown) => to, stop() {}, start: (at: number, offset = 0) => void started.push({ buffer: s.buffer, offset, at, loop: s.loop, rate: s.playbackRate.value }) };
      return s;
    };
    async decodeAudioData() {
      if (!state.decode) throw new Error("cannot decode");
      return { ...buffer(2, 8000, 8000), recorded: true };
    }
  }
  const listeners: Record<string, () => void> = {};
  const doc = { hidden: false, readyState: "loading", addEventListener: (n: string, f: () => void) => void (listeners[n] = f) };
  vi.stubGlobal("window", { AudioContext: Context, addEventListener() {} });
  vi.stubGlobal("document", doc);
  const fetched = vi.fn(async () => new Response(new Uint8Array(4)));
  vi.stubGlobal("fetch", fetched);
  return { started, state, doc, listeners, fetched };
}

describe("AudioEngine", () => {
  afterEach(() => vi.unstubAllGlobals());
  const here = { pan: 0, distance: 12 };
  const recorded = (s: { buffer: unknown }) => (s.buffer as { recorded?: boolean }).recorded === true;

  it("plays stand-ins until the recordings are in, then takes that never repeat back to back", async () => {
    const { started } = fakeAudio();
    const a = new AudioEngine();
    a.unlock();
    a.shot({ kind: "drive", timing: "perfect" }, here);
    a.cheer(1);
    expect(started.length).toBeGreaterThan(0);
    expect(started.some(recorded)).toBe(false);
    expect(a.stats.cheer).toBe(0);
    await a.load();
    // Two loops, each running twice.
    expect(started.filter((s) => s.loop)).toHaveLength(4);
    started.length = 0;
    for (let i = 0; i < 30; i++) a.contact({ surface: "floor", speed: 10 }, here);
    const offsets = started.map((s) => s.offset);
    expect(started.every(recorded)).toBe(true);
    expect(new Set(offsets).size).toBe(HITS.takes.floor.length);
    for (let i = 1; i < offsets.length; i++) expect(offsets[i]).not.toBe(offsets[i - 1]);
    expect(started.every((s) => s.at === 10)).toBe(true);
    expect(new Set(started.map((s) => s.rate)).size).toBeGreaterThan(20);
  });

  it("keeps the stand-ins when the files do not come, and tries again on a later gesture, not for ever", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { started, state, fetched } = fakeAudio();
    state.decode = false;
    const a = new AudioEngine();
    a.unlock();
    await a.load();
    a.shot({ kind: "smash", timing: "perfect" }, here);
    expect(a.stats.shot).toBe(1);
    for (let i = 0; i < 9; i++) {
      a.unlock();
      await a.load();
    }
    expect(fetched.mock.calls.length).toBeLessThanOrEqual(8);
    expect(started.some(recorded)).toBe(false);
    warn.mockRestore();
  });

  it("recovers when a second try works", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { started, state } = fakeAudio();
    state.decode = false;
    const a = new AudioEngine();
    a.unlock();
    await a.load();
    state.decode = true;
    a.unlock();
    await a.load();
    a.shot({ kind: "drive", timing: "perfect" }, here);
    expect(started.some(recorded)).toBe(true);
    warn.mockRestore();
  });

  it("starts nothing while muted or hidden, and comes back", async () => {
    const { started, state, doc, listeners } = fakeAudio();
    const a = new AudioEngine();
    a.unlock();
    await a.load();
    started.length = 0;
    a.setMuted(true);
    a.shot({ kind: "drive", timing: "perfect" }, here);
    a.cheer(1);
    a.setMuted(false);
    doc.hidden = true;
    listeners.visibilitychange!();
    expect(state.state).toBe("suspended");
    a.shot({ kind: "drive", timing: "perfect" }, here);
    expect(started).toHaveLength(0);
    doc.hidden = false;
    listeners.visibilitychange!();
    a.shot({ kind: "drive", timing: "perfect" }, here);
    expect(started.length).toBeGreaterThan(0);
  });

  it("hears few footfalls, fewest of all other people's", async () => {
    fakeAudio();
    const a = new AudioEngine();
    a.unlock();
    await a.load();
    for (let i = 0; i < 8; i++) a.foot("step", 1, true, here);
    expect(a.stats.step).toBe(4);
    for (let i = 0; i < 8; i++) a.foot("step", 1, false, here);
    expect(a.stats.step).toBe(6);
  });
});
