/**
 * The local player's own marker: a thin ring on the turf in the team colour, with a small chevron
 * on its rim pointing the way the player faces. The ring is also the game's clock: a hairline
 * closes on it as the ball comes to the racket, and the moment they meet is the moment to swing.
 * It is a solid line for the ball as it comes, and a dotted one for the ball coming back off the
 * glass. While a dash recharges the ring dims and refills.
 */
import * as THREE from "three";
import { SHOT, type Team } from "@padel/shared";
import { PALETTE } from "./palette.js";
import { MARK_Y, ease, smooth, turfMark, type TurfMark } from "./turfmark.js";

const KIT: Record<Team, string> = { A: PALETTE.azul, B: PALETTE.rojo };

const MARK = {
  opacity: 0.8,
  /** The ring closes from `clockFrom` metres outside the rim over the last `clockS` seconds. */
  clockS: 0.75,
  clockFrom: 1.15,
  /** Hold the last instant of the clock this long (s), so the eye sees the ring land. */
  afterS: 0.1,
} as const;

const DECLARATIONS = /* glsl */ `
uniform vec3 uTeam;
uniform vec3 uPerfect;
uniform float uReady;
uniform float uClock; // metres the closing ring still has to go
uniform float uClockA;
uniform float uNow;
uniform float uDots; // 1: the ball is coming back off the glass`;

const BODY = /* glsl */ `
  float r = length(vM);
  // The rim; while the dash recharges only its refilled part is bright, from the back round.
  float around = atan(vM.x, vM.y) / 6.2831853 + 0.5;
  float lit = mix(0.38, 1.0, step(around, uReady));
  float rim = line(r - 0.5, 0.05) * lit;
  // Chevron on the facing side.
  float chev = max(max(vM.y - 0.72 + abs(vM.x) * 1.15, -(vM.y - 0.605 + abs(vM.x) * 0.55)), abs(vM.x) - 0.11);
  float base = max(rim, fill(chev) * 0.95) * 0.75;
  col = mix(uTeam, uPerfect * 1.25, uNow);
  a = base + rim * uNow * 0.4;
  // A soft pool inside the ring grounds it, a touch stronger at the moment to swing.
  a = max(a, (1.0 - smoothstep(0.0, 0.5, r)) * (0.1 + 0.25 * uNow));

  float dots = smoothstep(0.3, 0.5, abs(fract(atan(vM.x, vM.y) * 3.8197) - 0.5) * 2.0);
  float clock = line(r - 0.5 - uClock, mix(0.035, 0.055, uDots)) * mix(1.0, dots, uDots) * uClockA;
  col = mix(col, mix(vec3(1.0), uPerfect * 1.25, uNow), clock);
  a = max(a, clock);`;

/** The closing ring for a ball `t` seconds from the racket (null: none coming). Pure. */
export function clockRing(t: number | null): { gap: number; alpha: number; now: number } {
  if (t === null || t > MARK.clockS || t < -MARK.afterS) return { gap: MARK.clockFrom, alpha: 0, now: 0 };
  const left = Math.max(0, t) / MARK.clockS;
  return {
    gap: MARK.clockFrom * left,
    alpha: 0.85 * smooth(1 - left, 0, 0.3) * (t < 0 ? 1 + t / MARK.afterS : 1),
    // Inside the perfect window: the ring turns green.
    now: Math.abs(t) <= SHOT.perfectWindowS ? 1 : 0,
  };
}

export class SelfMarker {
  readonly root: TurfMark;
  private readonly u: Record<string, THREE.IUniform>;
  private now = 0;

  constructor() {
    this.root = turfMark(
      "self-marker",
      3.6,
      MARK_Y.self,
      {
        uTeam: { value: new THREE.Color(PALETTE.azul) },
        uPerfect: { value: new THREE.Color(PALETTE.timingPerfect) },
        uReady: { value: 1 },
        uClock: { value: 0 },
        uClockA: { value: 0 },
        uNow: { value: 0 },
        uDots: { value: 0 },
      },
      DECLARATIONS,
      BODY,
    );
    this.u = this.root.material.uniforms;
    this.u.uOpacity!.value = MARK.opacity;
  }

  setTeam(team: Team): void {
    (this.u.uTeam!.value as THREE.Color).set(KIT[team]);
  }

  /** How much of the dash is back, 0 to 1. */
  setDash(ready: number): void {
    this.u.uReady!.value = ready >= 1 ? 1.01 : ready;
  }

  /** Follow the player's feet and facing; hidden when there is no player to follow. */
  follow(target: THREE.Object3D | null): void {
    this.root.visible = target !== null;
    if (!target) return;
    this.root.position.set(target.position.x, MARK_Y.self, target.position.z);
    this.root.rotation.y = target.rotation.y;
  }

  /** The clock for a ball `t` seconds from the racket (null: none coming); `offGlass`: it is on its way back from the glass. */
  setClock(t: number | null, offGlass: boolean, dt: number): void {
    const c = clockRing(t);
    this.u.uClock!.value = c.gap;
    this.u.uClockA!.value = c.alpha;
    // Green at once, then a short afterglow.
    this.now = c.now > 0 ? 1 : ease(this.now, 0, dt, 0.06);
    this.u.uNow!.value = this.now;
    if (c.alpha > 0) this.u.uDots!.value = offGlass ? 1 : 0;
  }
}
