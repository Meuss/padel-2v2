/**
 * What a player wears and looks like: the team's kit printed for their seat (cut, shorts, name on
 * the back), their own face and matching skin, a wristband and a build.
 *
 * The model's body comes in a plain kit. A canvas in the body's own UV layout holds the print;
 * its alpha says what is cloth, so the shader dyes the cloth, tints the skin and gives each its
 * own sheen under the floodlights.
 */
import * as THREE from "three";
import type { Slot, Team } from "@padel/shared";

/** The short name (a Bot's surname) as printed on the shirt: uppercase, at most 10 characters including the ellipsis. Pure. */
export function shirtName(name: string): string {
  const n = name.trim().toUpperCase();
  return n.length > 10 ? `${n.slice(0, 9)}…` : n;
}

interface Colours {
  shirt: string;
  dark: string;
  light: string;
  /** The name on the back: letters, and the edge that lifts them off the print. */
  name: [string, string];
}

const TEAM: Record<Team, Colours> = {
  A: { shirt: "#86c8ff", dark: "#0c2350", light: "#f4f8ff", name: ["#0c2350", "#cfe8ff"] },
  B: { shirt: "#e0302f", dark: "#2a0a10", light: "#fff4f0", name: ["#ffffff", "#b01c20"] },
};

export interface Look {
  /** Which of the model's heads (`Head_0`…). */
  head: number;
  /** `sash`: a diagonal band. `yoke`: contrast sleeves and shoulders over a striped body. */
  cut: "sash" | "yoke";
  shorts: "light" | "dark";
  /** Height relative to the model. */
  tall: number;
  wristband: "light" | "dark" | "shirt";
}

/** The four players, each their own person. */
export const LOOK: Record<Slot, Look> = {
  A1: { head: 0, cut: "sash", shorts: "light", tall: 1, wristband: "light" },
  A2: { head: 1, cut: "yoke", shorts: "dark", tall: 1.035, wristband: "dark" },
  B1: { head: 2, cut: "sash", shorts: "dark", tall: 0.985, wristband: "light" },
  B2: { head: 3, cut: "yoke", shorts: "light", tall: 1.02, wristband: "dark" },
};

/**
 * Where the kit's pieces are on the body texture, as fractions from its top left. The sheet is
 * mirrored left to right. `scripts/build-player-model.mjs` paints the same areas plain.
 */
const KIT_UV = {
  shorts: { x0: 0, x1: 0.345, y0: 0, y1: 0.206 },
  shortsInside: { x0: 0.2875, x1: 0.345, y0: 0, y1: 0.3 },
  sleeve: { x0: 0.2615, x1: 0.345, y0: 0.3, y1: 0.625 },
  /** Upside down on the sheet: the hem is at y0, the collar at y1. */
  back: { x0: 0.345, x1: 0.655, y0: 0.075, y1: 0.47 },
  front: { x0: 0.328, x1: 0.672, y0: 0.47, y1: 0.845 },
  sock: { x0: 0, x1: 0.2615, y0: 0.47, y1: 0.572 },
} as const;

const SHEET_PX = 1024;

type Area = { x0: number; x1: number; y0: number; y1: number };

/** Print the kit on the sheet. */
function print(c: CanvasRenderingContext2D, team: Team, look: Look, name: string): void {
  const S = SHEET_PX;
  const { shirt, dark, light, name: [ink, edge] } = TEAM[team];
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, S, S);
  const rect = (a: Area, color: string): void => {
    c.fillStyle = color;
    c.fillRect(a.x0 * S, a.y0 * S, (a.x1 - a.x0) * S, (a.y1 - a.y0) * S);
  };
  const both = (a: Area, color: string): void => {
    rect(a, color);
    rect({ ...a, x0: 1 - a.x1, x1: 1 - a.x0 }, color);
  };

  const shorts = look.shorts === "light" ? light : dark;
  const trim = look.shorts === "light" ? shirt : light;
  both(KIT_UV.shorts, shorts);
  both(KIT_UV.shortsInside, shorts);
  both({ ...KIT_UV.shorts, y0: KIT_UV.shorts.y1 - 0.016 }, trim);
  // A stripe down each side of the shorts.
  both({ x0: 0.168, x1: 0.186, y0: 0, y1: KIT_UV.shorts.y1 }, trim);

  both(KIT_UV.sock, light);
  both({ ...KIT_UV.sock, y0: KIT_UV.sock.y0 + 0.018, y1: KIT_UV.sock.y0 + 0.03 }, shirt);

  const yoke = look.cut === "yoke";
  const sleeve = yoke ? dark : shirt;
  both(KIT_UV.sleeve, sleeve);
  both({ ...KIT_UV.sleeve, x1: KIT_UV.sleeve.x0 + 0.02 }, yoke ? shirt : light);
  rect(KIT_UV.back, shirt);
  rect(KIT_UV.front, shirt);

  for (const [area, flip] of [
    [KIT_UV.front, false],
    [KIT_UV.back, true],
  ] as const) {
    c.save();
    c.beginPath();
    c.rect(area.x0 * S, area.y0 * S, (area.x1 - area.x0) * S, (area.y1 - area.y0) * S);
    c.clip();
    // Draw each side upright, with (0, 0) at the middle of the collar and y down to the hem.
    c.translate(0.5 * S, (flip ? area.y1 : area.y0) * S);
    if (flip) c.rotate(Math.PI);
    if (yoke) {
      c.fillStyle = dark;
      c.beginPath();
      c.moveTo(-220, -10);
      c.lineTo(220, -10);
      c.lineTo(220, 62);
      c.lineTo(0, 128);
      c.lineTo(-220, 62);
      c.fill();
      c.strokeStyle = light;
      c.lineWidth = 7;
      c.beginPath();
      c.moveTo(-220, 70);
      c.lineTo(0, 136);
      c.lineTo(220, 70);
      c.stroke();
      c.fillStyle = "rgba(255,255,255,0.13)";
      for (let x = -156; x <= 156; x += 26) c.fillRect(x - 4, 60, 8, 400);
    } else {
      c.save();
      c.rotate(flip ? 0.62 : -0.62);
      c.fillStyle = dark;
      c.fillRect(-420, 178, 840, 74);
      c.fillStyle = light;
      c.fillRect(-420, 166, 840, 9);
      c.fillRect(-420, 255, 840, 9);
      c.restore();
    }
    // Side panels and hem.
    c.fillStyle = dark;
    c.fillRect(-200, 90, 46, 320);
    c.fillRect(154, 90, 46, 320);
    c.fillStyle = light;
    c.fillRect(-200, (area.y1 - area.y0) * S - 34, 400, 9);
    if (!flip) label(c, "MEUSS", 0, yoke ? 176 : 118, 34, 190, ink, edge);
    c.restore();
  }
  // The name goes on last, over everything, across the shoulder blades.
  c.save();
  c.translate(0.5 * S, KIT_UV.back.y1 * S);
  c.rotate(Math.PI);
  label(c, shirtName(name), 0, yoke ? 80 : 104, 58, 184, yoke ? light : ink, yoke ? dark : edge);
  c.restore();
}

/** Centred condensed capitals, squeezed to fit `max` px, with an outline in the cloth's colour to lift them off the print. */
function label(c: CanvasRenderingContext2D, text: string, x: number, y: number, px: number, max: number, fill: string, edge: string): void {
  if (!text) return;
  c.save();
  c.font = `800 ${px}px 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.translate(x, y);
  c.scale(Math.min(1, max / Math.max(1, c.measureText(text).width)), 1);
  c.lineJoin = "round";
  c.lineWidth = px / 5;
  c.strokeStyle = edge;
  c.strokeText(text, 0, 0);
  c.fillStyle = fill;
  c.fillText(text, 0, 0);
  c.restore();
}

/** Skin and cloth catch the light at a grazing angle: warm on skin, the dye's own colour on cloth. */
const RIM_GLSL = /* glsl */ `
#include <lights_fragment_end>
{
  float kitRim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);
  vec3 kitRimColor = mix(vec3(0.16, 0.06, 0.035) * (0.35 + diffuseColor.rgb), diffuseColor.rgb * 0.42 + 0.02, kitCloth);
  reflectedLight.indirectDiffuse += kitRim * kitRimColor;
}`;

export class Kit {
  readonly body: THREE.MeshStandardMaterial;
  private readonly sheet: THREE.Texture;
  private readonly ctx: CanvasRenderingContext2D | null = null;
  private readonly others: THREE.Material[] = [];

  /** `source` is the model's body material; `skinTint` matches its skin to the head (linear RGB). */
  constructor(
    source: THREE.MeshStandardMaterial,
    private readonly team: Team,
    private readonly look: Look,
    skinTint: THREE.Color,
    name: string,
  ) {
    this.body = source.clone();
    if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = SHEET_PX;
      this.ctx = canvas.getContext("2d");
      this.sheet = new THREE.CanvasTexture(canvas);
      this.sheet.anisotropy = 8;
    } else {
      this.sheet = new THREE.DataTexture(new Uint8Array(4), 1, 1); // no DOM (tests): bare plain kit
    }
    this.sheet.colorSpace = THREE.SRGBColorSpace;
    this.sheet.flipY = false; // glTF UVs run from the top
    const sheet = this.sheet;
    this.body.onBeforeCompile = (shader) => {
      shader.uniforms.kitSheet = { value: sheet };
      shader.uniforms.skinTint = { value: skinTint };
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D kitSheet;\nuniform vec3 skinTint;\nfloat kitCloth = 0.0;")
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
          {
            vec4 dye = texture2D(kitSheet, vMapUv);
            kitCloth = dye.a;
            // Skin is the only thing off the cloth that is orange; the shoes stay as they are.
            vec3 src = diffuseColor.rgb;
            float top = max(src.r, max(src.g, src.b));
            float sat = (top - min(src.r, min(src.g, src.b))) / (top + 1e-4);
            float skin = smoothstep(0.18, 0.34, sat) * step(src.b, src.r) * (1.0 - kitCloth);
            vec3 cloth = dye.rgb * (0.35 + 0.65 * src / 0.84);
            diffuseColor.rgb = mix(src * mix(vec3(1.0), skinTint, skin), cloth, kitCloth);
          }`,
        )
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(0.52, 0.86, kitCloth);")
        .replace("#include <lights_fragment_end>", RIM_GLSL);
    };
    this.body.customProgramCacheKey = () => "kit";
    this.setName(name);
  }

  /** The head's materials (face, hair) with the same rim light as the body's skin. */
  head(source: THREE.Material): THREE.Material {
    const m = source.clone();
    if (m instanceof THREE.MeshStandardMaterial) {
      const hair = m.name.startsWith("M_Hair");
      m.roughness = hair ? 0.6 : 0.5;
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nfloat kitCloth = 0.0;")
          .replace("#include <lights_fragment_end>", RIM_GLSL);
      };
      m.customProgramCacheKey = () => "kit-head";
    }
    this.others.push(m);
    return m;
  }

  /** A towelling wristband for the racket arm, to hang on the forearm bone. */
  wristband(): THREE.Mesh {
    const { shirt, dark, light } = TEAM[this.team];
    const color = { shirt, dark, light }[this.look.wristband];
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.95 });
    this.others.push(m);
    const mesh = new THREE.Mesh(BAND, m);
    mesh.name = "wristband";
    return mesh;
  }

  setName(name: string): void {
    if (!this.ctx) return;
    print(this.ctx, this.team, this.look, name);
    this.sheet.needsUpdate = true;
  }

  dispose(): void {
    this.body.dispose();
    this.sheet.dispose();
    for (const m of this.others) m.dispose();
  }
}

/** Shared by every wristband: a soft-edged ring along +y. */
const BAND = new THREE.LatheGeometry(
  [
    [0.029, -0.032],
    [0.035, -0.027],
    [0.036, 0],
    [0.037, 0.027],
    [0.031, 0.032],
  ].map(([r, y]) => new THREE.Vector2(r, y)),
  14,
);

/**
 * Keep the seat's head and drop the others. Returns the head's skin tint for the body
 * (`extras.skinTint`, linear RGB; white when the model has none).
 */
export function keepHead(body: THREE.Object3D, slot: Slot): THREE.Color {
  const heads: THREE.Object3D[] = [];
  body.traverse((o) => {
    // A head with hair is a group of two meshes; take the outermost object with the name.
    if (/^Head_\d+$/.test(o.name) && !heads.includes(o.parent!)) heads.push(o);
  });
  heads.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const keep = heads.length ? heads[LOOK[slot].head % heads.length] : undefined;
  for (const h of heads) if (h !== keep) h.removeFromParent();
  const t: unknown = keep?.userData.skinTint;
  return Array.isArray(t) && t.length === 3 ? new THREE.Color(t[0], t[1], t[2]) : new THREE.Color(1, 1, 1);
}
