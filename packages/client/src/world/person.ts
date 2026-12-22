/**
 * One spectator's body, posed entirely in the vertex shader.
 *
 * The geometry is authored standing at attention, hips at the origin and facing +Z, with a bone
 * and a colour slot per vertex. `PERSON_GLSL` then seats it, bends its arms and turns its head
 * from a handful of per-instance numbers, so a thousand people breathing, clapping and leaping
 * to their feet cost the CPU nothing.
 */
import * as THREE from "three";

/** Which joint moves a vertex. */
export const BONE = { torso: 0, head: 1, upperArm: 2, foreArm: 3, thigh: 4, shin: 5 } as const;
/** Which of the person's colours paints a vertex; the later ones only show on people who have that item. */
export const SLOT = {
  skin: 0, shirt: 1, trousers: 2, hair: 3, shoes: 4, foreArm: 5, shin: 6, beard: 7, eyes: 8,
  placket: 9, scarf: 10, longHair: 11, bun: 12, visor: 13, phone: 14, phoneScreen: 15,
} as const;

interface Ring {
  y: number;
  rx: number;
  rz: number;
  cx?: number;
  cz?: number;
}

class Builder {
  private pos: number[] = [];
  private part: number[] = [];
  private index: number[] = [];

  /** A closed tube through elliptical rings, bottom to top; `caps` close its ends with a fan. */
  tube(rings: Ring[], sides: number, bone: number, slot: number, caps: "none" | "top" | "both" = "none"): void {
    const base = this.pos.length / 3;
    for (const r of rings) {
      for (let i = 0; i < sides; i++) {
        const a = ((i + 0.5) / sides) * Math.PI * 2;
        this.pos.push((r.cx ?? 0) + Math.sin(a) * r.rx, r.y, (r.cz ?? 0) + Math.cos(a) * r.rz);
        this.part.push(bone, slot);
      }
    }
    for (let j = 0; j < rings.length - 1; j++) {
      for (let i = 0; i < sides; i++) {
        const a = base + j * sides + i;
        const b = base + j * sides + ((i + 1) % sides);
        this.index.push(a, b, b + sides, a, b + sides, a + sides);
      }
    }
    const top = base + (rings.length - 1) * sides;
    if (caps !== "none") for (let i = 1; i < sides - 1; i++) this.index.push(top, top + i, top + i + 1);
    if (caps === "both") for (let i = 1; i < sides - 1; i++) this.index.push(base, base + i + 1, base + i);
  }

  /** An open sheet: rows of points, wound so it faces the way the first row runs left to right seen from the front. */
  sheet(rows: [number, number, number][][], bone: number, slot: number): void {
    const base = this.pos.length / 3;
    const w = rows[0]!.length;
    for (const row of rows) for (const p of row) (this.pos.push(...p), this.part.push(bone, slot));
    for (let j = 0; j < rows.length - 1; j++) {
      for (let i = 0; i < w - 1; i++) {
        const a = base + j * w + i;
        this.index.push(a, a + 1, a + w + 1, a, a + w + 1, a + w);
      }
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("part", new THREE.Float32BufferAttribute(this.part, 2));
    g.setIndex(this.index);
    g.computeVertexNormals();
    weldNormals(g);
    return g;
  }
}

/** Parts of different colours meet on doubled vertices: share their normals, so no seam shows in the light. */
function weldNormals(g: THREE.BufferGeometry): void {
  const p = g.getAttribute("position");
  const n = g.getAttribute("normal");
  const part = g.getAttribute("part");
  const sums = new Map<string, THREE.Vector3>();
  const key = (i: number) => [p.getX(i), p.getY(i), p.getZ(i)].map((v) => v.toFixed(4)).join() + part.getX(i);
  for (let i = 0; i < p.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(n, i);
    const sum = sums.get(key(i));
    if (sum) sum.add(v);
    else sums.set(key(i), v);
  }
  for (let i = 0; i < p.count; i++) {
    const v = sums.get(key(i))!.clone().normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
}

const SHOULDER = { x: 0.182, y: 0.452 } as const;
const UPPER = 0.27;
const HIP_X = 0.095;
const THIGH = 0.43;
const SHIN = 0.42;
export const LEG = THIGH + SHIN + 0.06;

/** "near": ~540 triangles with a jaw, hands and shoes; "far": the same silhouette in ~210. */
export function personGeometry(detail: "near" | "far"): THREE.BufferGeometry {
  const near = detail === "near";
  const b = new Builder();
  const { torso, head, upperArm, foreArm, thigh, shin } = BONE;

  // ── Torso ──
  const body: Ring[] = near
    ? [
        { y: -0.02, rx: 0.166, rz: 0.13 },
        { y: 0.19, rx: 0.15, rz: 0.113, cz: 0.005 },
        { y: 0.35, rx: 0.178, rz: 0.122, cz: 0.008 },
        { y: 0.44, rx: 0.186, rz: 0.104 },
        { y: 0.492, rx: 0.148, rz: 0.086, cz: -0.006 },
        { y: 0.535, rx: 0.062, rz: 0.062, cz: -0.005 },
      ]
    : [
        { y: -0.02, rx: 0.165, rz: 0.13 },
        { y: 0.18, rx: 0.15, rz: 0.112 },
        { y: 0.43, rx: 0.19, rz: 0.115 },
        { y: 0.53, rx: 0.075, rz: 0.065 },
      ];
  b.tube(body, near ? 8 : 6, torso, SLOT.shirt);
  if (near) b.tube([{ y: -0.11, rx: 0.13, rz: 0.1 }, { y: 0.0, rx: 0.158, rz: 0.122 }], 7, torso, SLOT.trousers);
  if (near) {
    // An open jacket shows the shirt under it.
    b.sheet(
      [
        [[-0.03, 0.02, 0.122], [0.03, 0.02, 0.122]],
        [[-0.035, 0.2, 0.118], [0.035, 0.2, 0.118]],
        [[-0.05, 0.36, 0.13], [0.05, 0.36, 0.13]],
        [[-0.055, 0.5, 0.085], [0.055, 0.5, 0.085]],
      ],
      torso,
      SLOT.placket,
    );
  }
  b.tube([{ y: 0.5, rx: 0.05, rz: 0.052 }, { y: 0.63, rx: 0.046, rz: 0.05, cz: 0.012 }], near ? 5 : 4, torso, SLOT.skin);
  b.tube(
    [{ y: 0.485, rx: 0.1, rz: 0.094 }, { y: 0.575, rx: 0.072, rz: 0.074 }],
    near ? 7 : 4, torso, SLOT.scarf,
  );

  // ── Head: a narrower jaw than skull, face towards +Z ──
  const Y = 0.7;
  if (near) {
    const face: Ring[] = [
      { y: Y - 0.118, rx: 0.036, rz: 0.036, cz: 0.045 },
      { y: Y - 0.08, rx: 0.062, rz: 0.076, cz: 0.018 },
      { y: Y - 0.03, rx: 0.073, rz: 0.092, cz: 0.006 },
      { y: Y + 0.018, rx: 0.077, rz: 0.096, cz: 0.002 },
      { y: Y + 0.07, rx: 0.073, rz: 0.092 },
      { y: Y + 0.11, rx: 0.045, rz: 0.06, cz: -0.004 },
    ];
    b.tube(face.slice(0, 3), 10, head, SLOT.beard);
    b.tube(face.slice(2), 10, head, SLOT.skin, "top");
    // Eyes: a shallow shadow under the brow (sunglasses on some).
    for (const e of [-1, 1]) {
      const eye = (y: number): [number, number, number][] => {
        const row: [number, number, number][] = [[e * 0.03 - 0.016, y, 0.099 - (e < 0 ? 0.01 : 0)], [e * 0.03 + 0.016, y, 0.099 - (e > 0 ? 0.01 : 0)]];
        return row;
      };
      b.sheet([eye(Y + 0.012), eye(Y + 0.025)], head, SLOT.eyes);
    }
    // Nose.
    b.sheet(
      [
        [[-0.016, Y - 0.028, 0.095], [0, Y - 0.03, 0.124], [0.016, Y - 0.028, 0.095]],
        [[-0.007, Y + 0.022, 0.1], [0, Y + 0.022, 0.108], [0.007, Y + 0.022, 0.1]],
      ],
      head, SLOT.skin,
    );
  } else {
    b.tube(
      [
        { y: Y - 0.115, rx: 0.042, rz: 0.05, cz: 0.035 },
        { y: Y - 0.03, rx: 0.074, rz: 0.092, cz: 0.006 },
        { y: Y + 0.06, rx: 0.075, rz: 0.094 },
      ],
      6, head, SLOT.skin,
    );
  }
  // Hair (or a cap): a shell set back off the face, so the forehead shows under it.
  b.tube(
    near
      ? [
          { y: Y - 0.045, rx: 0.07, rz: 0.06, cz: -0.045 },
          { y: Y + 0.02, rx: 0.087, rz: 0.082, cz: -0.03 },
          { y: Y + 0.075, rx: 0.086, rz: 0.098, cz: -0.006 },
          { y: Y + 0.128, rx: 0.046, rz: 0.055, cz: -0.007 },
        ]
      : [
          { y: Y - 0.03, rx: 0.08, rz: 0.068, cz: -0.04 },
          { y: Y + 0.07, rx: 0.087, rz: 0.1, cz: -0.006 },
          { y: Y + 0.135, rx: 0.04, rz: 0.045, cz: -0.008 },
        ],
    near ? 8 : 6, head, SLOT.hair, "top",
  );
  const curtain = (y: number, w: number, z: number): [number, number, number][] =>
    near
      ? [[w, y, 0.03 + z * 0.3], [w * 0.95, y, -0.05 + z], [0, y, -0.1 + z], [-w * 0.95, y, -0.05 + z], [-w, y, 0.03 + z * 0.3]]
      : [[w, y, 0.02], [0, y, -0.1 + z], [-w, y, 0.02]];
  b.sheet([curtain(Y - 0.2, 0.082, -0.02), curtain(Y - 0.06, 0.092, -0.005), curtain(Y + 0.06, 0.086, 0)], head, SLOT.longHair);
  b.tube(
    near
      ? [{ y: Y + 0.05, rx: 0.02, rz: 0.02, cz: -0.115 }, { y: Y + 0.085, rx: 0.042, rz: 0.042, cz: -0.118 }, { y: Y + 0.13, rx: 0.02, rz: 0.02, cz: -0.112 }]
      : [{ y: Y + 0.055, rx: 0.045, rz: 0.045, cz: -0.115 }, { y: Y + 0.13, rx: 0.025, rz: 0.025, cz: -0.112 }],
    near ? 4 : 3, head, SLOT.bun, "top",
  );
  b.sheet(
    [
      [[-0.062, Y + 0.052, 0.17], [0.062, Y + 0.052, 0.17]],
      [[-0.075, Y + 0.07, 0.07], [0.075, Y + 0.07, 0.07]],
    ],
    head, SLOT.visor,
  );

  // ── Limbs, both sides ──
  const armSides = near ? 5 : 4;
  const legSides = near ? 5 : 4;
  for (const s of [-1, 1]) {
    const x = s * SHOULDER.x;
    const elbow = SHOULDER.y - UPPER;
    b.tube(
      near
        ? [{ y: elbow - 0.01, rx: 0.041, rz: 0.043, cx: x }, { y: SHOULDER.y - 0.02, rx: 0.054, rz: 0.058, cx: x }, { y: SHOULDER.y + 0.042, rx: 0.028, rz: 0.034, cx: x - s * 0.024 }]
        : [{ y: elbow, rx: 0.043, rz: 0.045, cx: x }, { y: SHOULDER.y + 0.03, rx: 0.046, rz: 0.05, cx: x }],
      armSides, upperArm, SLOT.shirt, "top",
    );
    b.tube(
      [{ y: elbow - 0.24, rx: 0.026, rz: 0.029, cx: x }, { y: elbow + 0.015, rx: 0.039, rz: 0.041, cx: x }],
      armSides, foreArm, SLOT.foreArm, near ? "top" : "none",
    );
    b.tube(
      near
        ? [{ y: elbow - 0.385, rx: 0.014, rz: 0.03, cx: x }, { y: elbow - 0.31, rx: 0.02, rz: 0.044, cx: x }, { y: elbow - 0.235, rx: 0.024, rz: 0.027, cx: x }]
        : [{ y: elbow - 0.38, rx: 0.018, rz: 0.038, cx: x }, { y: elbow - 0.235, rx: 0.024, rz: 0.03, cx: x }],
      near ? 4 : 3, foreArm, SLOT.skin,
    );
    const lx = s * HIP_X;
    b.tube(
      [{ y: -THIGH - 0.02, rx: 0.056, rz: 0.06, cx: lx }, { y: 0.02, rx: 0.084, rz: 0.09, cx: lx }],
      legSides, thigh, SLOT.trousers, near ? "both" : "none",
    );
    b.tube(
      near
        ? [{ y: -THIGH - SHIN, rx: 0.04, rz: 0.044, cx: lx }, { y: -THIGH - 0.14, rx: 0.052, rz: 0.06, cx: lx, cz: -0.012 }, { y: -THIGH + 0.03, rx: 0.053, rz: 0.057, cx: lx }]
        : [{ y: -THIGH - SHIN, rx: 0.044, rz: 0.048, cx: lx }, { y: -THIGH + 0.03, rx: 0.055, rz: 0.06, cx: lx }],
      legSides, shin, SLOT.shin, near ? "top" : "none",
    );
    b.tube(
      [{ y: -LEG, rx: 0.052, rz: 0.135, cx: lx, cz: 0.055 }, { y: -LEG + 0.085, rx: 0.04, rz: 0.075, cx: lx, cz: 0.012 }],
      near ? 5 : 3, shin, SLOT.shoes, "top",
    );
  }
  // A phone in the right hand: a lit screen towards the face, a dark back towards the court.
  const py = SHOULDER.y - UPPER - 0.4;
  const px = -SHOULDER.x + 0.03;
  b.sheet([[[px + 0.075, py - 0.04, -0.022], [px - 0.075, py - 0.04, -0.022]], [[px + 0.075, py + 0.04, -0.022], [px - 0.075, py + 0.04, -0.022]]], foreArm, SLOT.phoneScreen);
  b.sheet([[[px - 0.075, py - 0.04, -0.012], [px + 0.075, py - 0.04, -0.012]], [[px - 0.075, py + 0.04, -0.012], [px + 0.075, py + 0.04, -0.012]]], foreArm, SLOT.phone);
  return b.build();
}

/** Per-instance vec4s, in buffer order. */
export const PERSON_ATTRIBUTES = [
  /** World position of the seat's floor, and the way it faces. */
  "iPlace",
  /** Height scale, girth, random 0..1, enthusiasm 0..1 (below 0: on duty, never celebrates). */
  "iShape",
  /** Seated 0..1, forward lean, headgear (see HEADGEAR), Team (+1 Azul, -1 Rojo, 0 neutral). */
  "iBody",
  /** Raise, spread, elbow and inward turn of each arm at rest. */
  "iArmL",
  "iArmR",
  /** Shirt colour and pattern (0 plain, 1 hoops, 2 chest band, 3 colour block). */
  "iShirt",
  /** Trouser colour and item flags (see ITEM). */
  "iLegs",
  /** Skin colour and how closely the head follows the ball. */
  "iSkin",
  /** Hair or cap colour, and the seat height. */
  "iHair",
  /** Second shirt colour (pattern, placket, scarf). */
  "iAccent",
] as const;
export const PERSON_STRIDE = PERSON_ATTRIBUTES.length * 4;

export const HEADGEAR = { short: 0, long: 1, bun: 2, cap: 3, bald: 4, longCap: 5 } as const;
export const ITEM = { sleeves: 1, shorts: 2, beard: 4, shades: 8, phone: 16, scarf: 32, jacket: 64 } as const;

const f = (n: number): string => n.toFixed(4);

/** Poses `position`/`normal` into world space (pw, nw) and resolves the vertex's colour. */
export const PERSON_GLSL = /* glsl */ `
attribute vec2 part;
${PERSON_ATTRIBUTES.map((a) => `attribute vec4 ${a};`).join("\n")}
uniform vec3 uBall;
uniform float uCheer;
uniform float uCheerT;
uniform float uCheerLen;
uniform float uCheerTeam;
uniform float uGasp;

vec3 turnX(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c); }
vec3 turnY(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c + v.z * s, v.y, v.z * c - v.x * s); }
vec3 turnZ(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z); }
bool has(float flags, float bit) { return mod(floor(flags / bit), 2.0) > 0.5; }

/** How far this person has joined the celebration: a wave runs round the bowl, and fans of the losers sit it out. */
float personCheer() {
  float side = iBody.w * uCheerTeam;
  float will = iShape.w + 0.35 * side;
  float delay = 0.05 + 0.5 * iShape.z + 0.35 * abs(sin(atan(iPlace.z, iPlace.x) + 0.6));
  if (iShape.w < 0.0) return 0.0; // on duty
  float t = uCheerT - delay;
  float env = smoothstep(0.0, 0.35, t) * (1.0 - smoothstep(uCheerLen - 1.1 + iShape.z, uCheerLen - 0.4 + iShape.z, t));
  return env * smoothstep(1.02 - uCheer, 1.3 - uCheer, will + 0.25);
}

void posePerson(out vec3 pw, out vec3 nw, out vec3 color, out float glow) {
  vec3 p = position;
  vec3 n = normal;
  float bone = part.x;
  float slot = part.y;
  float rnd = iShape.z;
  float side = p.x < 0.0 ? -1.0 : 1.0;
  float ph = rnd * 47.0;
  glow = 0.0;

  // ── Colour, and the items this person does not have ──
  float gear = iBody.z;
  float items = iLegs.w;
  bool gone = false;
  color = iSkin.rgb;
  if (slot < 0.5) {}
  else if (slot < 1.5) color = iShirt.rgb;
  else if (slot < 2.5) color = iLegs.rgb;
  else if (slot < 3.5) { color = iHair.rgb; gone = gear > 3.5 && gear < 4.5; }
  else if (slot < 4.5) color = rnd > 0.6 ? vec3(0.55) : vec3(0.05);
  else if (slot < 5.5) { if (has(items, 1.0)) color = iShirt.rgb; }
  else if (slot < 6.5) { if (!has(items, 2.0)) color = iLegs.rgb; }
  else if (slot < 7.5) { if (has(items, 4.0)) color = mix(iSkin.rgb, iHair.rgb, 0.75); }
  else if (slot < 8.5) color = has(items, 8.0) ? vec3(0.012) : iSkin.rgb * 0.3;
  else if (slot < 9.5) { color = iAccent.rgb; gone = !has(items, 64.0); }
  else if (slot < 10.5) { color = iAccent.rgb; gone = !has(items, 32.0); }
  else if (slot < 11.5) { color = gear > 4.5 ? iAccent.rgb * 0.0 + vec3(0.06, 0.035, 0.02) : iHair.rgb; gone = !(gear > 0.5 && gear < 1.5 || gear > 4.5); }
  else if (slot < 12.5) { color = iHair.rgb; gone = !(gear > 1.5 && gear < 2.5); }
  else if (slot < 13.5) { color = iHair.rgb * 0.8; gone = !(gear > 2.5 && gear < 3.5 || gear > 4.5); }
  else if (slot < 14.5) { color = vec3(0.02); gone = !has(items, 16.0); }
  else { color = vec3(0.62, 0.78, 1.0); glow = 1.0; gone = !has(items, 16.0); }
  // Capless vertices fold into the neck: no pixels, no branch in the fragment shader.
  if (gone) { pw = iPlace.xyz; nw = vec3(0.0, 1.0, 0.0); return; }

  // ── What they are doing ──
  float cheer = personCheer();
  float gasp = uGasp * step(0.25, rnd);
  bool filming = has(items, 16.0);
  // Up on their feet for a big one; the polite clap sitting down.
  float up = cheer * smoothstep(0.45, 0.6, uCheer * (0.55 + 0.6 * iShape.w) + 0.1);
  float sit = iBody.x * (1.0 - up);
  float beat = uTime * (8.5 + 2.5 * rnd) + ph;
  float hop = up * uCheer * step(0.45, iShape.w) * abs(sin(uTime * (5.0 + rnd) + ph)) * 0.13;

  vec4 arm = side > 0.0 ? iArmL : iArmR;
  arm.x += 0.05 * sin(uTime * 0.7 + ph);
  vec4 clap = vec4(0.75 + 0.2 * rnd, 0.12, 1.35, 0.36 + 0.22 * sin(beat));
  vec4 vee = vec4(2.75 + 0.18 * sin(beat * 0.6), 0.32 + 0.2 * rnd, 0.35 + 0.25 * sin(beat * 0.6), 0.1);
  vec4 fist = side > 0.0 ? vec4(0.5, 0.15, 1.5, 0.5) : vec4(2.4 + 0.45 * sin(beat * 0.7), 0.1, 0.9, 0.2);
  float mood = fract(rnd * 7.13);
  vec4 joy = up > 0.3 && mood > 0.45 ? (mood > 0.75 ? fist : vee) : clap;
  if (!filming) {
    arm = mix(arm, joy, cheer);
    if (rnd > 0.55) arm = mix(arm, vec4(2.0, 0.55, 2.35, 0.75), gasp * (1.0 - cheer));
  }

  // ── Arms: elbow, then shoulder ──
  if (bone > 1.5 && bone < 3.5) {
    vec3 shoulder = vec3(side * ${f(SHOULDER.x)}, ${f(SHOULDER.y)}, 0.0);
    p -= shoulder;
    if (bone > 2.5) {
      vec3 elbow = vec3(0.0, ${f(-UPPER)}, 0.0);
      p = turnY(turnX(p - elbow, -arm.z), -side * arm.w) + elbow;
      n = turnY(turnX(n, -arm.z), -side * arm.w);
    }
    p = turnX(turnZ(p, side * arm.y), -arm.x) + shoulder;
    n = turnX(turnZ(n, side * arm.y), -arm.x);
  }

  // ── Head: towards the ball, within what a neck allows ──
  vec2 toBall = uBall.xz - iPlace.xz;
  float yaw = atan(toBall.x, toBall.y) - iPlace.w;
  yaw = clamp(mod(yaw + 3.14159, 6.28318) - 3.14159, -1.35, 1.35) * iSkin.w;
  if (bone > 0.5 && bone < 1.5) {
    vec3 neck = vec3(0.0, 0.58, 0.0);
    float nod = 0.1 + 0.05 * sin(uTime * 0.9 + ph) - 0.2 * up + (iSkin.w < 0.2 ? 0.38 : 0.0);
    float tilt = 0.09 * sin(ph * 3.0) + 0.02 * sin(uTime * 0.5 + ph);
    p = turnY(turnZ(turnX(p - neck, nod), tilt), yaw * 0.72) + neck;
    n = turnY(turnZ(turnX(n, nod), tilt), yaw * 0.72);
  }

  // ── Trunk: girth, breathing, lean and a half turn with the head ──
  if (bone < 3.5) {
    if (bone < 0.5) {
      p.xz *= iShape.y * (1.0 + 0.012 * sin(uTime * 1.6 + ph));
    } else if (bone > 1.5) p.x += side * (iShape.y - 1.0) * 0.16;
    float lean = mix(0.02, iBody.y, sit) + 0.2 * gasp * (1.0 - cheer) + 0.03 * sin(uTime * 0.33 + ph);
    p = turnY(turnX(p, lean), yaw * 0.28);
    n = turnY(turnX(n, lean), yaw * 0.28);
  }

  // ── Legs ──
  float fold = sit * (1.42 + 0.12 * sin(ph));
  if (bone > 3.5) {
    float apart = side * (0.05 + 0.22 * fract(rnd * 3.7)) * sit;
    vec3 hip = vec3(side * ${f(HIP_X)}, 0.0, 0.0);
    p -= hip;
    if (bone > 4.5) {
      vec3 knee = vec3(0.0, ${f(-THIGH)}, 0.0);
      float shin = fold - 0.25 * sit * sin(ph * 2.0 + side);
      p = turnX(p - knee, shin) + knee;
      n = turnX(n, shin);
    }
    p = turnY(turnX(p, -fold), apart) + hip;
    n = turnY(turnX(n, -fold), apart);
  }

  // ── Into the world ──
  float hipY = mix(${f(LEG)} * iShape.x, iHair.w, sit) + hop;
  p = p * iShape.x + vec3(0.0, hipY, 0.24 * (iBody.x - sit));
  pw = turnY(p, iPlace.w) + iPlace.xyz;
  nw = turnY(n, iPlace.w);
}
`;
