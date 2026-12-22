/**
 * The match as heard: turns what happens on court (shots, contacts, match updates, movement)
 * into engine sounds placed where they are on screen, and lets the crowd react. The one object
 * the page talks to for sound.
 */
import type { ContactEvent, MatchMsg, ShotEvent, Slot, Vec3 } from "@padel/shared";
import { Crowd } from "./crowd.js";
import { AudioEngine } from "./engine.js";
import { Steps } from "./steps.js";
import type { Place } from "./voices.js";

export class Soundscape {
  private crowd: Crowd;
  private steps: Steps;
  /** The local player's slot: their feet are louder than everyone else's. */
  private self: Slot | null = null;

  /** The crowd gasps, so the stands should show it; `intensity` 0…1. */
  onGasp: ((intensity: number) => void) | null = null;

  /** `locate` gives the place of a world position on screen; `now` a clock in seconds. */
  constructor(
    readonly engine: AudioEngine,
    private locate: (pos: Vec3) => Place,
    private now: () => number = () => performance.now() / 1000,
  ) {
    this.crowd = new Crowd(engine, (intensity) => this.onGasp?.(intensity));
    this.steps = new Steps((sound, slot, x, z, strength) =>
      engine.foot(sound, strength, slot === this.self, this.locate({ x, y: 0, z })),
    );
  }

  setSelf(slot: Slot | null): void {
    this.self = slot;
  }

  /** Play one snapshot's shots and contacts. `audible` false: too late to sound, but the crowd still counts. */
  events(shots: readonly ShotEvent[], contacts: readonly ContactEvent[], audible = true): void {
    const now = this.now();
    for (const e of shots) {
      this.crowd.shot(e.kind, e.slot.startsWith("A") ? "A" : "B", now);
      if (audible) this.engine.shot(e, this.locate(e.pos));
    }
    for (const e of contacts) {
      if (e.surface === "net") this.crowd.net(now);
      if (audible) this.engine.contact(e, this.locate(e.pos));
    }
    if (!audible) this.engine.skipLate(shots.length + contacts.length);
  }

  /** Shots and contacts of an Instant replay: heard again, but the crowd has moved on. */
  replayEvents(shots: readonly ShotEvent[], contacts: readonly ContactEvent[]): void {
    for (const e of shots) this.engine.shot(e, this.locate(e.pos));
    for (const e of contacts) this.engine.contact(e, this.locate(e.pos));
  }

  /** The local player swings. */
  swing(pos: { x: number; z: number }): void {
    this.engine.swing(this.locate({ x: pos.x, y: 1, z: pos.z }));
  }

  /** A match update; returns how hard the crowd on screen should cheer (0 for not at all). */
  match(m: MatchMsg): number {
    return this.crowd.match(m, this.now());
  }

  /** A Smash is leaving the Cage. */
  byThree(): void {
    this.crowd.byThree(this.now());
  }

  /** One frame of a player's movement. */
  move(slot: Slot, x: number, z: number, dt: number): void {
    this.steps.move(slot, x, z, dt);
  }

  forget(slot: Slot): void {
    this.steps.forget(slot);
  }

  /** Once per frame. */
  update(): void {
    this.crowd.update(this.now());
  }

  /** A new welcome. */
  reset(): void {
    this.crowd.reset();
  }
}
