/**
 * Plays the match's sounds through Web Audio. They are recordings (`samples.ts`): several takes of
 * each, never the same one twice running, each played at a slightly different pitch and level
 * through its own filters and panner into the sfx bus, with a send to one shared hall reverb. The
 * crowd is two looping beds crossfaded by how gripping the rally is, with its reactions on top, on
 * a bus that dips for a moment under every hit. Everything meets in a limiter and the master
 * (mute) gain.
 *
 * The recordings are fetched once the page has settled. Until they are decoded, or if they never
 * come, the court is voiced by computed stand-ins (`synth.ts`) and the crowd is silent.
 *
 * Nothing is created before `unlock()`, which must run on a user gesture (browser autoplay
 * rules). Without Web Audio (tests, old browsers) every method is a no-op.
 */
import type { ContactEvent, ContactSurface, ShotEvent } from "@padel/shared";
import type { CrowdVoice } from "./crowd.js";
import { decodeCrowd, decodeHits, fetchSound, type CrowdName, type HitName, type Sprite } from "./samples.js";
import { footstep, glassHit, hallImpulse, meshHit, netHit, seeded, skid, strike, thump, turfBounce, whoosh, type Rng } from "./synth.js";
import { contactVoice, crowdBeds, distanceMix, shotVoice, type HitFamily, type Place, type VoiceParams } from "./voices.js";

/** Sound types, plus bookkeeping: `crowd` level changes, `stolen` voices, `late` events skipped. */
export type SoundType =
  | "shot"
  | ContactSurface
  | "step"
  | "skid"
  | "dash"
  | "swing"
  | "cheer"
  | "ooh"
  | "gasp"
  | "clap"
  | "crowd"
  | "stolen"
  | "late";

/** A rally can trigger several sounds a second; beyond this the oldest voice is cut. */
const MAX_VOICES = 24;
/** Footfalls are the first to go when it gets busy: they stop short of the limit. */
const MAX_VOICES_FEET = 10;
const MASTER_GAIN = 0.9;
const SFX_GAIN = 1.6;
/** Bed gains at full level; the recordings sit at -23 and -20 dBFS. */
const CALM_GAIN = 0.085;
const HOT_GAIN = 0.135;
/** Seconds for the bed to settle ~63% of the way to a new crowd level: it gathers slowly, hushes fast. */
const CROWD_RISE_S = 1.1;
const CROWD_FALL_S = 0.4;
/** The beds' low-pass (Hz) at rest and at full voice: a hushed hall is also a duller one. */
const BED_CUTOFF = [2600, 7500] as const;
const ROAR_GAIN = 0.52;
const CHEER_GAIN = 0.52;
const APPLAUSE_GAIN = 0.52;
const OOH_GAIN = 0.36;
const GASP_GAIN = 0.34;
const CLAP_GAIN = 0.3;
/** Above this intensity a cheer is the whole hall on its feet, not a good part of it. */
const ROAR_FROM = 0.8;
/** Under a hit the crowd drops to this share (a Smash; softer hits dip less), and is back in ~0.3 s. */
const DUCK_TO = 0.5;
const DUCK_HOLD_S = 0.07;
const DUCK_BACK_S = 0.13;
const HALL_GAIN = 0.5;
const SURFACE_WET: Record<ContactSurface, number> = { floor: 0.6, glass: 1.4, fence: 1.2, net: 0.7 };
const SURFACE_STEREO = 0.7;
/** Each playing of a take: pitch and level vary by up to this much either way. */
const VARY_RATE = 0.03;
const VARY_GAIN = 0.12;
/** Cutting a stolen voice this fast avoids a click without letting it linger. */
const STEAL_FADE_S = 0.008;
/** Of the footfalls that could be heard: your own every other one, the others' one in four. */
const OWN_STEP_EVERY = 2;
const OTHER_STEP_EVERY = 4;
/** A shoe squeaks at most this often (s), and only on some of the hard stops. */
const SQUEAK_GAP_S = 5;
const SQUEAK_CHANCE = 0.35;
/** Takes of each stand-in. */
const SYNTH_TAKES = 3;
/** The recordings are fetched this long (ms) after the page has loaded, so the first frames come first. */
const LOAD_DELAY_MS = 600;
/** Failed downloads are tried again on a later gesture, at most this many times. */
const MAX_LOADS = 4;

interface Graph {
  sfx: GainNode;
  hall: AudioNode;
  crowdBus: GainNode;
  duck: GainNode;
  master: GainNode;
  calm: GainNode;
  hot: GainNode;
  bedTone: BiquadFilterNode;
}

interface ActiveVoice {
  source: AudioBufferSourceNode;
  out: GainNode;
  end: number;
}

interface PlayOptions extends VoiceParams {
  place?: Place;
  wet?: number;
  bus?: "sfx" | "crowd";
  /** High-pass cutoff (Hz), if any. */
  floor?: number;
}

/** A stretch of a buffer to play. */
interface Clip {
  buffer: AudioBuffer;
  offset: number;
  duration: number;
}

type AudioContextCtor = new (o?: AudioContextOptions) => AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

const tabHidden = () => typeof document !== "undefined" && document.hidden;

/** An offline context to render into instead of the speakers (the level checks), and its clock. */
export interface OfflineTarget {
  context: OfflineAudioContext;
  /** Time (s) the next sound starts at. */
  now: () => number;
}

export class AudioEngine implements CrowdVoice {
  /** Sounds played, by type (dev stats: the shoot tool reads them). */
  readonly stats: Record<SoundType, number> = {
    shot: 0,
    floor: 0,
    glass: 0,
    fence: 0,
    net: 0,
    step: 0,
    skid: 0,
    dash: 0,
    swing: 0,
    cheer: 0,
    ooh: 0,
    gasp: 0,
    clap: 0,
    crowd: 0,
    stolen: 0,
    late: 0,
  };
  private ctx: BaseAudioContext | null = null;
  private graph: Graph | null = null;
  private _muted = false;
  private crowdTarget = 0;
  private voices: ActiveVoice[] = [];
  private bytes: { hits?: Promise<ArrayBuffer>; crowd?: Promise<ArrayBuffer> } = {};
  private hits: Sprite<HitName> | null = null;
  private crowdSounds: Sprite<CrowdName> | null = null;
  private loading: Promise<void> | null = null;
  private loads = 0;
  /** The take of each sound played last. */
  private lastTake = new Map<string, number>();
  /** Computed sounds, by name: the stand-ins and the thump. */
  private computed = new Map<string, AudioBuffer[]>();
  private ownSteps = 0;
  private otherSteps = 0;
  private squeakedAt = -Infinity;
  private rng = seeded(0x9ade1);

  constructor(private offline: OfflineTarget | null = null) {
    if (offline) {
      this.ctx = offline.context;
      this.graph = this.build(offline.context);
    } else if (audioContextCtor()) {
      const soon = () => setTimeout(() => void this.fetchAll(), LOAD_DELAY_MS);
      if (document.readyState === "complete") soon();
      else window.addEventListener("load", soon, { once: true });
    }
  }

  get muted(): boolean {
    return this._muted;
  }

  /** Create/resume the AudioContext. Call from a user gesture (pointerdown, keydown). */
  unlock(): void {
    if (this.offline) return;
    if (!this.ctx) {
      const Ctor = audioContextCtor();
      if (!Ctor) return;
      try {
        this.ctx = new Ctor({ latencyHint: "interactive" });
        this.graph = this.build(this.ctx);
      } catch {
        this.ctx = null;
        this.graph = null;
        return;
      }
      // A hidden tab goes quiet; nothing queues up meanwhile (voices need a running context).
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) void (this.ctx as AudioContext | null)?.suspend().catch(() => {});
        else this.resume();
      });
    }
    this.resume();
    void this.load();
  }

  /** Fetch and decode the recordings, once. Resolves when that is over, however it went. */
  load(): Promise<void> {
    if (this.loading || !this.ctx || (this.hits && this.crowdSounds) || this.loads >= MAX_LOADS) return this.loading ?? Promise.resolve();
    this.loads++;
    const ctx = this.ctx;
    const { hits, crowd } = this.fetchAll();
    this.loading = (async () => {
      const done = await Promise.allSettled([
        this.hits ?? hits.then((b) => decodeHits(ctx, b)).then((s) => (this.hits = s)),
        this.crowdSounds ?? crowd.then((b) => decodeCrowd(ctx, b)).then((s) => this.startBeds((this.crowdSounds = s))),
      ]);
      // A decoded (or refused) download is used up: the next try starts over.
      this.bytes = {};
      this.loading = null;
      for (const d of done) if (d.status === "rejected") console.warn("[audio] a sound file did not load:", d.reason);
    })();
    return this.loading;
  }

  setMuted(m: boolean): void {
    this._muted = m;
    const ctx = this.ctx;
    if (ctx && this.graph) this.graph.master.gain.setTargetAtTime(m ? 0 : MASTER_GAIN, ctx.currentTime, 0.03);
  }

  /** The racket on the ball. */
  shot(e: Pick<ShotEvent, "kind" | "timing"> & Partial<Pick<ShotEvent, "speed" | "hot">>, place: Place): void {
    if (!this.live()) return;
    const v = shotVoice(e.kind, e.timing, e.speed, e.hot);
    const clip = this.recorded(v.family) ?? this.stand(`${e.kind}-${e.timing}`, (rate, rng) => strike(e.kind, e.timing, rate, rng));
    this.duck(v.gain);
    this.play("shot", clip, { ...this.vary(v), floor: v.floor, place });
    const rim = v.rim > 0 ? this.recorded("rim") : null;
    if (rim) this.layer(rim, { gain: v.rim, cutoff: 9000, rate: v.rate, place });
    if (v.thump > 0) this.layer(this.stand("thump", thump, 1), { gain: v.thump, cutoff: 2000, rate: v.rate, place, wet: 0 });
    if (e.hot) this.play("swing", this.recorded("swing") ?? this.stand("whip", whip), { gain: 0.5, cutoff: 9000, rate: 1.25, place });
  }

  /** The ball on a surface. */
  contact(e: Pick<ContactEvent, "surface" | "speed">, place: Place): void {
    if (!this.live()) return;
    const p = contactVoice(e.surface, e.speed);
    if (!p) return;
    const clip = this.recorded(e.surface) ?? this.stand(e.surface, SURFACE[e.surface]);
    if (e.surface === "glass" || e.surface === "fence") this.duck(p.gain * 0.7);
    this.play(e.surface, clip, { ...this.vary(p), place: { ...place, pan: place.pan * SURFACE_STEREO }, wet: SURFACE_WET[e.surface] });
  }

  /** The local player's racket cutting the air, whether or not it meets the ball. */
  swing(place: Place): void {
    if (!this.live()) return;
    this.play("swing", this.recorded("swing") ?? this.stand("whip", whip), { ...this.vary({ gain: 0.28, cutoff: 7000, rate: 1.05 }), place, wet: 0.5 });
  }

  /**
   * A footfall, a hard stop or a dash; `strength` 0…1, `own` for the local player's feet. Feet are
   * texture, not information: most footfalls are left out and the rest stay under everything else.
   */
  foot(sound: "step" | "skid" | "dash", strength: number, own: boolean, place: Place): void {
    if (!this.live()) return;
    const near = own ? 1 : 0.55;
    if (sound === "step") {
      const n = own ? this.ownSteps++ % OWN_STEP_EVERY : this.otherSteps++ % OTHER_STEP_EVERY;
      if (n !== 0 || this.voices.length > MAX_VOICES_FEET) return;
      this.play("step", this.recorded("step") ?? this.stand("step", footstep), {
        ...this.vary({ gain: 0.085 * near * (0.4 + 0.6 * strength), cutoff: 1800 + 2600 * strength, rate: 1 }),
        place,
        wet: 0.4,
      });
      return;
    }
    const scuff = this.recorded("skid") ?? this.stand("skid", skid);
    if (sound === "dash") {
      this.play("dash", scuff, { ...this.vary({ gain: 0.2 * near, cutoff: 3800, rate: 0.85 }), place, wet: 0.4 });
      return;
    }
    this.play("skid", scuff, { ...this.vary({ gain: 0.2 * near * (0.5 + 0.5 * strength), cutoff: 4800, rate: 1 }), place, wet: 0.4 });
    const now = this.now();
    const squeak = this.recorded("squeak");
    if (squeak && now - this.squeakedAt > SQUEAK_GAP_S && this.rng() < SQUEAK_CHANCE * near) {
      this.squeakedAt = now;
      this.layer(squeak, { ...this.vary({ gain: 0.18 * near, cutoff: 4500, rate: 1 }), place });
    }
  }

  /** Count `n` events not voiced because they arrived too late (see `shouldPlay`). */
  skipLate(n: number): void {
    this.stats.late += n;
  }

  /** Ease the beds to `level` (from `crowdLevel`): from people talking to a hall watching. */
  crowd(level: number): void {
    if (level === this.crowdTarget) return;
    const tc = level > this.crowdTarget ? CROWD_RISE_S : CROWD_FALL_S;
    this.crowdTarget = level;
    if (!this.ctx || !this.graph) return;
    this.setBeds(this.now(), tc);
    this.stats.crowd++;
  }

  cheer(intensity: number, clapping = 0.8): void {
    if (!this.live()) return;
    const roar = intensity >= ROAR_FROM;
    // Mostly clapping (a double fault, a call after the roar): nobody shouts.
    if (intensity > 0.3) {
      // A bigger cheer is brighter as well as louder: more of the hall has joined in.
      const p = { gain: (roar ? ROAR_GAIN : CHEER_GAIN) * intensity ** 1.2, cutoff: 3000 + 9000 * intensity, rate: 1 };
      this.play("cheer", this.recordedCrowd(roar ? "roar" : "cheer"), { ...this.vary(p), bus: "crowd" });
    }
    this.play("clap", this.recordedCrowd("applause"), {
      ...this.vary({ gain: APPLAUSE_GAIN * clapping * intensity ** 0.6, cutoff: 9000, rate: 1 }),
      bus: "crowd",
    });
  }

  ooh(intensity = 0.5): void {
    if (!this.live()) return;
    this.play("ooh", this.recordedCrowd("ooh"), { ...this.vary({ gain: OOH_GAIN * (0.4 + 0.6 * intensity), cutoff: 4200, rate: 1 }), bus: "crowd" });
  }

  gasp(intensity: number): void {
    if (!this.live()) return;
    this.play("gasp", this.recordedCrowd("gasp"), { ...this.vary({ gain: GASP_GAIN * intensity, cutoff: 6000, rate: 1 }), bus: "crowd" });
  }

  clapBeat(intensity: number): void {
    if (!this.live()) return;
    this.play("clap", this.recordedCrowd("clap"), { ...this.vary({ gain: CLAP_GAIN * intensity, cutoff: 7000, rate: 1 }), bus: "crowd" });
  }

  private now(): number {
    return this.offline ? this.offline.now() : this.ctx!.currentTime;
  }

  /** The context, if sound may play right now. */
  private live(): BaseAudioContext | null {
    const ctx = this.ctx;
    if (this.offline) return this._muted ? null : ctx;
    return ctx && ctx.state === "running" && !this._muted && !tabHidden() ? ctx : null;
  }

  private resume(): void {
    const ctx = this.ctx as AudioContext | null;
    if (ctx && ctx.state !== "running" && !tabHidden()) void ctx.resume().catch(() => {});
  }

  // ── Sounds ─────────────────────────────────────────────────────────────────

  /** Start both downloads, unless they are under way. A failure surfaces in `load`, not here. */
  private fetchAll(): { hits: Promise<ArrayBuffer>; crowd: Promise<ArrayBuffer> } {
    const start = (which: "hits" | "crowd") => {
      const p = fetchSound(which);
      p.catch(() => {});
      return p;
    };
    return { hits: (this.bytes.hits ??= start("hits")), crowd: (this.bytes.crowd ??= start("crowd")) };
  }

  /** Any take of `name` but the last one played. */
  private pick(name: string, count: number): number {
    const last = this.lastTake.get(name);
    const next = last === undefined ? Math.floor(this.rng() * count) : (last + 1 + Math.floor(this.rng() * (count - 1))) % count;
    this.lastTake.set(name, next);
    return next;
  }

  private clip<Name extends string>(s: Sprite<Name> | null, name: Name): Clip | null {
    if (!s) return null;
    const takes = s.takes[name];
    const [start, duration] = takes[this.pick(name, takes.length)]!;
    return { buffer: s.buffer, offset: Math.max(0, start + s.shift), duration };
  }

  private recorded(name: HitName | HitFamily): Clip | null {
    return this.clip(this.hits, name);
  }

  private recordedCrowd(name: CrowdName): Clip | null {
    return this.clip(this.crowdSounds, name);
  }

  /** A computed sound, made on first use. */
  private stand(name: string, make: (rate: number, rng: Rng) => Float32Array, count = SYNTH_TAKES): Clip {
    let buffers = this.computed.get(name);
    if (!buffers) {
      const rate = this.ctx!.sampleRate;
      buffers = Array.from({ length: count }, () => {
        const data = make(rate, this.rng);
        const b = this.ctx!.createBuffer(1, data.length, rate);
        b.getChannelData(0).set(data);
        return b;
      });
      this.computed.set(name, buffers);
    }
    const buffer = buffers[this.pick(`computed ${name}`, buffers.length)]!;
    return { buffer, offset: 0, duration: buffer.duration };
  }

  /** The same sound, played by a human: never quite as high or as loud as the last time. */
  private vary(p: VoiceParams): VoiceParams {
    return {
      cutoff: p.cutoff,
      rate: p.rate * (1 + VARY_RATE * (2 * this.rng() - 1)),
      gain: p.gain * (1 + VARY_GAIN * (2 * this.rng() - 1)),
    };
  }

  // ── Graph ──────────────────────────────────────────────────────────────────

  /** Count a sound and start it; nothing when its recording is not there. */
  private play(type: SoundType, clip: Clip | null, o: PlayOptions): void {
    if (!clip) return;
    this.stats[type]++;
    this.layer(clip, o);
  }

  /** Start one voice behind its own gain, tone and panner, stealing the oldest beyond MAX_VOICES. */
  private layer(clip: Clip, o: PlayOptions): void {
    const ctx = this.live();
    const g = this.graph;
    if (!ctx || !g) return;
    const now = this.now();
    let kept = 0;
    for (const v of this.voices) if (v.end > now) this.voices[kept++] = v;
    this.voices.length = kept;
    while (this.voices.length >= MAX_VOICES) this.steal(this.voices.shift()!, now);

    const mix = o.place ? distanceMix(o.place.distance) : null;
    const source = ctx.createBufferSource();
    source.buffer = clip.buffer;
    source.playbackRate.value = o.rate;
    const filter = (type: BiquadFilterType, hz: number): BiquadFilterNode => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.Q.value = 0.5;
      f.frequency.value = Math.min(ctx.sampleRate / 2.1, hz);
      return f;
    };
    let last: AudioNode = source.connect(filter("lowpass", o.cutoff * (mix?.air ?? 1)));
    if (o.floor) last = last.connect(filter("highpass", o.floor));
    const out = ctx.createGain();
    out.gain.value = o.gain * (mix?.gain ?? 1);
    last = last.connect(out);
    if (o.place) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, o.place.pan));
      last = last.connect(panner);
    }
    last.connect(o.bus === "crowd" ? g.crowdBus : g.sfx);
    if (mix && o.wet !== 0) {
      const send = ctx.createGain();
      send.gain.value = mix.wet * (o.wet ?? 1);
      last.connect(send).connect(g.hall);
    }
    source.start(now, clip.offset, clip.duration);
    source.onended = () => out.disconnect();
    this.voices.push({ source, out, end: now + clip.duration / o.rate });
  }

  private steal(v: ActiveVoice, now: number): void {
    const gain = v.out.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + STEAL_FADE_S);
    try {
      v.source.stop(now + STEAL_FADE_S + 0.002);
    } catch {
      // already stopped
    }
    this.stats.stolen++;
  }

  /** Make room for a hit of loudness `gain`: the crowd dips for a moment. */
  private duck(gain: number): void {
    const g = this.graph?.duck.gain;
    if (!g) return;
    const now = this.now();
    g.cancelScheduledValues(now);
    g.setTargetAtTime(1 - (1 - DUCK_TO) * Math.min(1, gain), now, 0.004);
    g.setTargetAtTime(1, now + DUCK_HOLD_S, DUCK_BACK_S);
  }

  private setBeds(at: number, tc: number): void {
    const g = this.graph!;
    const { calm, hot } = crowdBeds(this.crowdTarget);
    g.calm.gain.setTargetAtTime(calm * CALM_GAIN, at, tc);
    g.hot.gain.setTargetAtTime(hot * HOT_GAIN, at, tc);
    g.bedTone.frequency.setTargetAtTime(BED_CUTOFF[0] + (BED_CUTOFF[1] - BED_CUTOFF[0]) * hot, at, tc);
  }

  private build(ctx: BaseAudioContext): Graph {
    // The mix is balanced to stay clear of the limiter, which only catches a Smash landing on top
    // of a roar; what little gets past its attack is rounded off instead of clipped.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 3;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.09;
    const round = ctx.createWaveShaper();
    round.curve = softClip();
    const master = ctx.createGain();
    master.gain.value = this._muted ? 0 : MASTER_GAIN;
    limiter.connect(round).connect(master).connect(ctx.destination);

    const sfx = ctx.createGain();
    sfx.gain.value = SFX_GAIN;
    sfx.connect(limiter);
    const crowdBus = ctx.createGain();
    const duck = ctx.createGain();
    crowdBus.connect(duck).connect(limiter);

    const hall = ctx.createConvolver();
    const [l, r] = hallImpulse(ctx.sampleRate, this.rng);
    const impulse = ctx.createBuffer(2, l.length, ctx.sampleRate);
    impulse.getChannelData(0).set(l);
    impulse.getChannelData(1).set(r);
    hall.normalize = false;
    hall.buffer = impulse;
    const hallLevel = ctx.createGain();
    hallLevel.gain.value = HALL_GAIN;
    hall.connect(hallLevel).connect(limiter);
    // No bass in the hall: it would pile up into a rumble under a fast rally.
    const hallSend = ctx.createBiquadFilter();
    hallSend.type = "highpass";
    hallSend.Q.value = 0.5;
    hallSend.frequency.value = 240;
    hallSend.connect(hall);
    // The crowd's reactions were recorded close: they need to stand in the same hall.
    const crowdSend = ctx.createGain();
    crowdSend.gain.value = 0.35;
    duck.connect(crowdSend).connect(hallSend);

    const gain = (value: number): GainNode => {
      const n = ctx.createGain();
      n.gain.value = value;
      return n;
    };
    const bedTone = ctx.createBiquadFilter();
    bedTone.type = "lowpass";
    bedTone.Q.value = 0.5;
    bedTone.frequency.value = BED_CUTOFF[0];
    const calm = gain(0);
    const hot = gain(0);
    const breathe = gain(1);
    calm.connect(bedTone);
    hot.connect(bedTone);
    // Voices are strongest exactly where a racket's "pock" is: the beds leave it a gap.
    const gap = ctx.createBiquadFilter();
    gap.type = "peaking";
    gap.frequency.value = 850;
    gap.Q.value = 0.8;
    gap.gain.value = -5;
    bedTone.connect(gap).connect(breathe).connect(crowdBus);
    // Two slow, unrelated swells, so the loops never announce themselves.
    for (const [hz, depth] of [[0.13, 0.12], [0.047, 0.1]] as const) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = hz;
      lfo.connect(gain(depth)).connect(breathe.gain);
      lfo.start();
    }
    return { sfx, hall: hallSend, crowdBus, duck, master, calm, hot, bedTone };
  }

  /**
   * Start the beds and let them fade in. Each loop runs twice, at different speeds and from
   * different places, so the pair only repeats itself after many minutes.
   */
  private startBeds(s: Sprite<CrowdName>): void {
    const ctx = this.ctx!;
    const g = this.graph!;
    const now = this.now();
    for (const name of ["calm", "hot"] as const) {
      const [start, length] = s.takes[name][0]!;
      const from = start + s.shift;
      for (const [rate, at] of [[1, 0.1], [0.94, 0.6]] as const) {
        const src = ctx.createBufferSource();
        src.buffer = s.buffer;
        src.loop = true;
        src.loopStart = from;
        src.loopEnd = from + length;
        src.playbackRate.value = rate;
        src.connect(g[name]);
        src.start(now, from + length * at);
      }
    }
    this.setBeds(now, CROWD_RISE_S);
  }
}

/** Unity up to 0.8, then easing into 0.98: a limiter's overshoot without the crackle. */
function softClip(): Float32Array<ArrayBuffer> {
  const n = 2049;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (2 * i) / (n - 1) - 1;
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a <= 0.8 ? a : 0.8 + 0.18 * Math.tanh((a - 0.8) / 0.18));
  }
  return curve;
}

const whip = (rate: number, rng: Rng) => whoosh(0.2, 420, 1900, 0.7, rate, rng).map((v) => v * 0.15);

const SURFACE: Record<ContactSurface, (rate: number, rng: Rng) => Float32Array> = {
  floor: turfBounce,
  glass: glassHit,
  fence: meshHit,
  net: netHit,
};
