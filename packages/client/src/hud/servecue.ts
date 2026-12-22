/**
 * The serve prompt: the key to press and what it does, and, while our toss is in the air, a meter
 * whose marker crosses the green window exactly when a click is a perfect serve.
 * TossClock and tossMeter are pure (unit tested); ServeCue only draws.
 */
import { GRAVITY, SERVE, TOSS, tossApex } from "@padel/shared";
import type { ServePrompt } from "./copy.js";
import { keycap, mouse } from "./glyphs.js";

/** The prompt keeps this far (px) from the sides of the window. */
const EDGE_PX = 12;
/** A tossed ball is at least this far (m) off the hand before its flight is read. */
const LIFTOFF_M = 0.01;

/**
 * Finds when the toss peaks, on the server's clock, from the ball's height in two snapshots: over
 * one step of a free flight the mean speed is the speed at mid-step, and gravity gives the rest.
 */
export class TossClock {
  private last: { t: number; y: number } | null = null;
  /** Server time (ms) of the top of the toss, or null until it can be told. */
  apexMs: number | null = null;

  add(serverTime: number, ballY: number): void {
    const { last } = this;
    if (last && serverTime > last.t && last.y > SERVE.height + LIFTOFF_M && ballY > SERVE.height) {
      const speed = ((ballY - last.y) * 1000) / (serverTime - last.t);
      this.apexMs = (serverTime + last.t) / 2 + (speed / GRAVITY) * 1000;
    }
    this.last = { t: serverTime, y: ballY };
  }

  reset(): void {
    this.last = null;
    this.apexMs = null;
  }
}

/** The perfect window's share of the meter, which runs from the toss to the hand, the top in the middle. */
export const PERFECT_SHARE = TOSS.perfectWindowS / tossApex();

/** Where the marker is (0 to 1) at the rendered server time `viewMs`, and whether a click now is perfect. Pure. */
export function tossMeter(viewMs: number, apexMs: number): { at: number; perfect: boolean } {
  const off = (viewMs - apexMs) / 1000;
  return { at: Math.min(1, Math.max(0, 0.5 + off / (2 * tossApex()))), perfect: Math.abs(off) <= TOSS.perfectWindowS };
}

export class ServeCue {
  private key: string | null = null;
  private mark: HTMLSpanElement | null = null;

  constructor(private readonly root: HTMLElement) {}

  /** Draw a prompt (null hides it); `nameOf` is the server's display name, user input. */
  render(prompt: ServePrompt | null, serverName: string): void {
    const key = prompt ? JSON.stringify(prompt) + serverName : null;
    if (key === this.key) return;
    this.key = key;
    this.root.classList.toggle("show", prompt !== null);
    if (!prompt) return;
    this.mark = null;
    if (!("text" in prompt)) {
      // The nickname is user input: textContent only.
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = serverName;
      this.root.replaceChildren(who, "to serve");
      return;
    }
    const parts: (Element | string)[] = [];
    if (prompt.key) parts.push(prompt.key === "SPACE" ? keycap("SPACE", "Space") : mouse("left"));
    parts.push(prompt.text);
    if (prompt.meter) {
      const meter = document.createElement("span");
      meter.className = "sv-meter";
      meter.style.setProperty("--sv-window", `${PERFECT_SHARE * 100}%`);
      const zone = document.createElement("span");
      zone.className = "sv-zone";
      this.mark = document.createElement("span");
      this.mark.className = "sv-mark";
      meter.append(zone, this.mark);
      parts.push(meter);
    }
    this.root.replaceChildren(...parts);
  }

  /**
   * Our own serve: stand the prompt on the player's head at (x, y) px, where the toss is watched,
   * instead of the lower third. Null puts it back.
   */
  place(at: { x: number; y: number } | null): void {
    this.root.classList.toggle("own", at !== null);
    if (!at) {
      this.root.style.removeProperty("transform");
      return;
    }
    const half = this.root.offsetWidth / 2 + EDGE_PX;
    const x = Math.round(Math.min(window.innerWidth - half, Math.max(half, at.x)));
    this.root.style.transform = `translate(${x}px, ${Math.round(at.y)}px) translate(-50%, -100%)`;
  }

  /** Once per frame while our toss is up. */
  tick(viewMs: number, apexMs: number | null): void {
    if (!this.mark) return;
    const m = apexMs === null ? { at: 0, perfect: false } : tossMeter(viewMs, apexMs);
    this.mark.style.left = `${m.at * 100}%`;
    this.root.classList.toggle("perfect", m.perfect);
  }
}
