/**
 * Two live numbers, as on TV. SpeedReadout: a strip on top of the score bug after a Smash, a serve
 * or a hot Shot ("SMASH · 118 KM/H" beside the hitter's name). RallyCounter: the Shot count in
 * the top-left corner once a rally gets long, growing with it.
 * rallyTier is pure (unit tested); the classes only draw.
 */
import type { ShotEvent } from "@padel/shared";
import { speedCall } from "./copy.js";

/** The rally counter appears at the first of these, and gains weight at each of the others. */
export const RALLY_TIERS = [8, 14, 22] as const;

/** 0 (hidden) to RALLY_TIERS.length. Pure. */
export function rallyTier(shots: number): number {
  return RALLY_TIERS.filter((n) => shots >= n).length;
}

/** How long a speed stays up. */
const SPEED_MS = 1900;

function el(cls: string, text = ""): HTMLSpanElement {
  const e = document.createElement("span");
  e.className = cls;
  e.textContent = text;
  return e;
}

export class SpeedReadout {
  private readonly label = el("sp-label");
  private readonly who = el("sp-who");
  private readonly kmh = el("sp-kmh");
  private timer: number | undefined;

  constructor(private readonly root: HTMLElement) {
    root.setAttribute("aria-hidden", "true"); // many a rally: not worth interrupting a screen reader for
    root.replaceChildren(el("sp-bar"), this.label, this.who, this.kmh, el("sp-unit", "km/h"));
  }

  /** A Shot was struck by `name` (user input: textContent only): show its speed if it earns it. */
  shot(shot: Pick<ShotEvent, "kind" | "slot"> & { speed?: number; hot?: boolean }, name: string): void {
    const call = speedCall(shot);
    if (!call) return;
    this.label.textContent = call.label;
    this.who.textContent = name;
    this.kmh.textContent = String(call.kmh);
    this.root.dataset.team = shot.slot.startsWith("A") ? "azul" : "rojo";
    this.root.classList.toggle("hot", shot.hot === true);
    this.root.classList.remove("show");
    void this.root.offsetWidth; // restart the wipe
    this.root.classList.add("show");
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.hide(), SPEED_MS);
  }

  hide(): void {
    window.clearTimeout(this.timer);
    this.root.classList.remove("show");
  }
}

export class RallyCounter {
  private readonly n = el("rc-n");
  private shown = 0;

  constructor(private readonly root: HTMLElement) {
    root.setAttribute("aria-hidden", "true");
    root.replaceChildren(el("rc-label", "Rally"), this.n);
  }

  set(shots: number): void {
    if (shots === this.shown) return;
    this.shown = shots;
    const tier = rallyTier(shots);
    this.root.classList.toggle("show", tier > 0);
    if (tier === 0) return;
    this.root.dataset.tier = String(tier);
    this.n.textContent = String(shots);
    this.n.classList.remove("flash");
    void this.n.offsetWidth; // restart the flash
    this.n.classList.add("flash");
  }
}
