/**
 * The Sound button and its key (M): mutes the audio engine and remembers the choice. Also unlocks
 * the audio, which browsers only allow after a user gesture.
 */
import type { AudioEngine } from "../audio/engine.js";
import { blurAfterClick } from "./button.js";

const MUTE_KEY = "mpc-muted";

export class SoundButton {
  constructor(
    private readonly root: HTMLElement,
    private readonly audio: Pick<AudioEngine, "muted" | "setMuted" | "unlock">,
  ) {
    try {
      audio.setMuted(localStorage.getItem(MUTE_KEY) === "1");
    } catch {
      // storage blocked: start unmuted
    }
    this.render();
    // Every gesture also resumes a suspended context.
    for (const ev of ["pointerdown", "keydown"] as const) {
      window.addEventListener(ev, () => audio.unlock(), { capture: true });
    }
    root.addEventListener("click", () => this.toggle());
    blurAfterClick(root);
  }

  toggle(): void {
    this.audio.setMuted(!this.audio.muted);
    try {
      localStorage.setItem(MUTE_KEY, this.audio.muted ? "1" : "0");
    } catch {
      // storage blocked (private mode): the choice lasts for this page only
    }
    this.render();
  }

  private render(): void {
    // The button is labelled "Sound": pressed means sound is on (the icon follows, in CSS).
    this.root.setAttribute("aria-pressed", String(!this.audio.muted));
  }
}
