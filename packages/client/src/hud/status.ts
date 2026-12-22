/**
 * The Player's own meters, Heat and Dash, on a sliver of navy plate that follows them just under
 * their ring: close enough to read in peripheral vision while the eyes stay on the ball. Three Heat
 * pips fill with perfect Timings and turn optic together when the next Drive or Smash is hot; the
 * Dash bar empties on Shift and refills left to right.
 * statusModel and platePlace are pure (unit tested); PlayerStatus only draws them.
 */
import { DASH, HEAT } from "@padel/shared";
import type { Project } from "./overlays.js";

export interface StatusModel {
  /** Filled Heat pips, 0 to HEAT.max. */
  heat: number;
  hot: boolean;
  /** How much of the Dash bar is full, 0 (just used) to 1 (ready). */
  dash: number;
}

/** What the meters show for our Heat and our seconds until the next Dash (undefined before the first snapshot). Pure. */
export function statusModel(heat: number | undefined, dashCd: number | undefined): StatusModel {
  const pips = Math.min(HEAT.max, Math.max(0, Math.floor(heat ?? 0)));
  return { heat: pips, hot: pips >= HEAT.max, dash: Math.min(1, Math.max(0, 1 - (dashCd ?? 0) / DASH.cooldownS)) };
}

/** Clear of the player's ring (m from their feet toward the camera), and of the window's bottom edge (px). */
const RING_CLEAR_M = 0.85;
const EDGE_PX = 6;

/** Where the plate's top centre goes: under the ring at `ringY`, or as low as the window allows. Pure. */
export function platePlace(x: number, ringY: number, plateH: number, viewH: number): { x: number; y: number } {
  return { x: Math.round(x), y: Math.round(Math.min(ringY, viewH - plateH - EDGE_PX)) };
}

const SVG = "http://www.w3.org/2000/svg";

function icon(cls: string, d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

export class PlayerStatus {
  private readonly pips: HTMLSpanElement[] = [];
  private readonly bar = document.createElement("span");
  private drawnHeat = -1;
  private drawnDash = -1;
  private visible = false;
  /** Measured when it appears and on resize, never per frame. */
  private height = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly project: Project,
  ) {
    root.setAttribute("aria-hidden", "true");
    const heat = document.createElement("span");
    heat.className = "ps-heat";
    heat.append(icon("ps-icon", "M6.4.8C6.7 3 9.6 4.3 9.6 7.4A3.6 3.6 0 0 1 2.4 7.4C2.4 5.9 3.2 5 4 4.2 4.1 5.2 4.5 5.7 5 5.9 4.9 4 5.3 2.1 6.4.8Z"));
    for (let i = 0; i < HEAT.max; i++) {
      const pip = document.createElement("span");
      pip.className = "ps-pip";
      this.pips.push(pip);
      heat.append(pip);
    }
    const dash = document.createElement("span");
    dash.className = "ps-dash";
    const track = document.createElement("span");
    track.className = "ps-track";
    this.bar.className = "ps-bar";
    track.append(this.bar);
    dash.append(icon("ps-icon", "M1.5 2 5.5 6 1.5 10H3.7L7.7 6 3.7 2ZM5.9 2 9.9 6 5.9 10H8.1L12 6 8.1 2Z"), track);
    root.replaceChildren(heat, dash);
    window.addEventListener("resize", () => (this.height = 0));
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.root.classList.remove("show");
  }

  /** Once per frame while we are on court: follow our feet at (x, z), on the `side` half. */
  update(x: number, z: number, side: -1 | 1, heat: number | undefined, dashCd: number | undefined): void {
    const p = this.project(x, 0, z + side * RING_CLEAR_M);
    if (!this.visible) {
      this.visible = true;
      this.root.classList.add("show");
    }
    if (this.height === 0) this.height = this.root.offsetHeight;
    const at = platePlace(p.x, p.y, this.height, window.innerHeight);
    this.root.style.transform = `translate(${at.x}px, ${at.y}px) translateX(-50%)`;

    const m = statusModel(heat, dashCd);
    if (m.heat !== this.drawnHeat) {
      this.drawnHeat = m.heat;
      this.pips.forEach((pip, i) => pip.classList.toggle("on", i < m.heat));
      this.root.classList.toggle("hot", m.hot);
    }
    const dash = Math.round(m.dash * 100) / 100;
    if (dash !== this.drawnDash) {
      // Ready again: one short flash, felt more than read.
      this.root.classList.toggle("dash-ready", dash === 1);
      this.drawnDash = dash;
      this.bar.style.transform = `scaleX(${dash})`;
    }
  }
}
