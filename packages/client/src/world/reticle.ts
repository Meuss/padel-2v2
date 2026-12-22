/**
 * The aim: a small mark on the turf where the Shot is meant to land, which is the pointer kept
 * inside what each Shot can do (`clampTarget`). Its form says which Shot: brackets for a Drive, a
 * full circle for a Lob, a bar along the net for a Drop, chevrons for a Smash.
 */
import * as THREE from "three";
import { COURT, SERVICE_LINE_DIST, clampTarget, serveTarget, tossApex, type RequestedShot, type Vec2 } from "@padel/shared";
import { MARK_Y, ease, turfMark, type TurfMark } from "./turfmark.js";

export type AimForm = RequestedShot | "smash" | "serve";

const FORMS: readonly AimForm[] = ["drive", "lob", "drop", "smash"];

/** After a Lob or a Drop the mark keeps its form this long (s), then falls back to the Drive's. */
const FORM_HOLD_S = 0.9;

/** Where the aim really is for the pointer at `target`, from `side` (our z-sign); `from` is our position. Pure. */
export function aimPoint(form: AimForm, target: Vec2, side: -1 | 1, from: Vec2): Vec2 {
  if (form !== "serve") return clampTarget(form, target, side);
  const right = from.x < 0; // serving from −x, into the +x box across the net
  const half = COURT.width / 2;
  const box = { xMin: right ? 0 : -half, xMax: right ? half : 0, zNear: 0, zFar: SERVICE_LINE_DIST, side: side === 1 ? (-1 as const) : (1 as const) };
  return serveTarget(target, box, tossApex());
}

const BODY = /* glsl */ `
  vec2 p = vM / uScale;
  float r = length(p);
  float dotA = fill((r - 0.05) * uScale);
  float side_ = smoothstep(0.55, 0.7, abs(p.x) / max(r, 1e-3));
  float drive = line((r - 0.3) * uScale, 0.04) * side_;
  float lob = line((r - 0.36) * uScale, 0.04);
  float drop = max(line(segment(p, vec2(-0.36, 0.0), vec2(0.36, 0.0)) * uScale, 0.04) * step(0.11, abs(p.x)),
                   line((abs(p.x) - 0.36) * uScale, 0.04) * step(abs(p.y), 0.08));
  float ax = abs(p.x);
  float ch = min(segment(vec2(ax, p.y), vec2(0.0, 0.34), vec2(0.24, 0.14)), segment(vec2(ax, p.y), vec2(0.0, 0.52), vec2(0.24, 0.32)));
  float smash = max(line(ch * uScale, 0.055), line((r - 0.3) * uScale, 0.04) * side_);
  a = max(dotA, dot(vec4(drive, lob, drop, smash), uForm)) * 0.95;
  // A whisper of shade under it, so white reads on a white line.
  float shade = (1.0 - smoothstep(0.1, 0.6, r)) * 0.16;
  col = mix(vec3(0.0), vec3(1.0), a / max(a + shade * (1.0 - a), 1e-4));
  a = a + shade * (1.0 - a);`;

export class Reticle {
  readonly root: TurfMark;
  private readonly form = new THREE.Vector4(1, 0, 0, 0);
  private held: AimForm = "drive";
  private holdLeft = 0;
  private pulse = 0;
  private shown = 0;

  constructor() {
    this.root = turfMark(
      "aim-reticle",
      2.2,
      MARK_Y.reticle,
      { uForm: { value: this.form }, uScale: { value: 1 } },
      "uniform vec4 uForm;\nuniform float uScale;",
      BODY,
      0,
    );
  }

  /** The player asked for a Shot: the mark answers with its form and a short pulse. */
  struck(kind: RequestedShot): void {
    this.held = kind;
    this.holdLeft = FORM_HOLD_S;
    this.pulse = 1;
  }

  /** Once per frame. `target` null hides it; `mode` "serve" while we serve, "smash" when the ball invites one. */
  update(dt: number, target: Vec2 | null, side: -1 | 1, from: Vec2, mode: "rally" | "serve" | "smash"): void {
    this.shown = ease(this.shown, target ? 1 : 0, dt, 0.08);
    this.root.visible = this.shown > 0.01;
    this.holdLeft -= dt;
    this.pulse = ease(this.pulse, 0, dt, 0.09);
    if (target) {
      const asked: AimForm = this.holdLeft > 0 ? this.held : "drive";
      const form: AimForm = mode === "serve" ? "serve" : mode === "smash" && asked !== "drop" ? "smash" : asked;
      const p = aimPoint(form, target, side, from);
      this.root.position.set(p.x, MARK_Y.reticle, p.z);
      // A Drop's bar lies along the net; the others point the way the ball will travel.
      this.root.rotation.y = form === "drop" ? (side === 1 ? Math.PI : 0) : Math.atan2(p.x - from.x, p.z - from.z);
      const k = 1 - Math.exp(-dt / 0.05);
      const f = form === "serve" ? "drive" : form;
      for (let i = 0; i < 4; i++) {
        this.form.setComponent(i, this.form.getComponent(i) + ((FORMS[i] === f ? 1 : 0) - this.form.getComponent(i)) * k);
      }
      // Further away it is drawn larger, or it would shrink to nothing past the net.
      const far = Math.min(1, Math.abs(p.z - from.z) / 16);
      this.root.material.uniforms.uScale!.value = (0.9 + 0.7 * far) * (1 + 0.35 * this.pulse);
    }
    this.root.material.uniforms.uOpacity!.value = 0.85 * this.shown;
  }
}
