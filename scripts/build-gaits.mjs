// Builds packages/client/src/world/player/strides.ts: one stride each of real walking, running,
// side-shuffling and backpedalling, measured from motion capture, for the players' legs.
//
// Usage:
//   node scripts/build-gaits.mjs <rocketbox-animations-dir> <rocketbox-body.fbx> <100style-dir> <output.ts>
//
// <rocketbox-animations-dir>  Microsoft Rocketbox `Assets/Animations/all_animations_max_motextr_xy/`
//                             (the `*.max.fbx` files named in CLIPS, saved as `<name>.fbx`).
// <rocketbox-body.fbx>        Any Rocketbox avatar's `Export/<Name>.fbx`: its bind pose is the rest pose.
// <100style-dir>              The 100STYLE `.bvh` files named in CLIPS.
//
// A clip is cut to one stride (left landing to left landing). Everything is measured in the
// frame of the hips' mean heading and divided by the leg's length, so that it fits any player:
//
//  - each foot by the ball of the foot, the part that stays put while the heel lands and peels off.
//    Its stance and its swing are sampled apart, so that clips with different contact times blend
//    stance with stance and swing with swing. Its path is split into the middle of its stance (`cx`,
//    `cz`), and the way from there along (`a`) and across (`c`) the direction of travel: the client
//    turns and stretches the path to the speed and direction it needs;
//  - the hips' sway, bob and rotation, and the chest's rotation, over the whole stride.
//
// Walking, running and backpedalling are made symmetrical (each stride averaged with its mirror
// image). A shuffle is not: its leading and trailing legs do different things. The client mirrors
// it to go the other way.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const stub = () => ({ addEventListener() {}, removeEventListener() {}, setAttribute() {}, style: {} });
globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
globalThis.document ??= { createElementNS: stub, createElement: stub };
const threeDir = new URL('../packages/client/node_modules/three/', import.meta.url);
const THREE = await import(new URL('build/three.module.js', threeDir).href);
const { FBXLoader } = await import(new URL('examples/jsm/loaders/FBXLoader.js', threeDir).href);

const [rbDir, rbBody, styleDir, output] = process.argv.slice(2);
if (!output) {
  console.error('Usage: node scripts/build-gaits.mjs <rocketbox-animations-dir> <rocketbox-body.fbx> <100style-dir> <output.ts>');
  process.exit(1);
}

/** `at`: the frame of a left landing at the start of the stride to take (100STYLE, 60 fps). */
const CLIPS = [
  { name: 'walk', way: 'forward', fbx: 'm_walk_neutral' },
  { name: 'jog', way: 'forward', fbx: 'm_run_slow_01' },
  { name: 'run', way: 'forward', fbx: 'm_run_neutral' },
  { name: 'sprint', way: 'forward', fbx: 'm_run_fast_01' },
  { name: 'sideStep', way: 'side', bvh: 'Neutral_SW', at: 603, frames: 70 },
  { name: 'shuffle', way: 'side', bvh: 'Neutral_SR', at: 549, frames: 43 },
  { name: 'quickShuffle', way: 'side', bvh: 'Rushed_SR', at: 1413, frames: 34 },
  { name: 'backWalk', way: 'back', bvh: 'Neutral_BW', at: 1119, frames: 72 },
  { name: 'backpedal', way: 'back', bvh: 'Neutral_BR', at: 1341, frames: 39 },
  { name: 'quickBackpedal', way: 'back', bvh: 'Rushed_BR', at: 619, frames: 41 },
];
/** Samples per stance, swing and whole stride. */
const STANCE = 10;
const SWING = 16;
const BODY = 24;
/** Dense samples per stride while measuring. */
const N = 240;

// ── Reading motion: a source gives, for any time, each joint's position (m) and turn from rest ──

const DEG = Math.PI / 180;
const AXIS = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };

function readBvh(file) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const joints = [];
  const stack = [];
  let i = 0;
  for (; !lines[i].startsWith('MOTION'); i++) {
    const w = lines[i].trim().split(/\s+/);
    if (w[0] === 'ROOT' || w[0] === 'JOINT') {
      joints.push({ name: w[1], parent: stack.length ? stack.at(-1) : -1, offset: null, channels: [] });
      stack.push(joints.length - 1);
    } else if (w[0] === 'End') stack.push(-1);
    else if (w[0] === 'OFFSET' && stack.at(-1) >= 0) joints[stack.at(-1)].offset = w.slice(1).map(Number);
    else if (w[0] === 'CHANNELS') joints[stack.at(-1)].channels = w.slice(2);
    else if (w[0] === '}') stack.pop();
  }
  const frameS = Number(lines[i + 2].split(':')[1]);
  const pose = (f) => {
    const v = lines[i + 3 + f].trim().split(/\s+/).map(Number);
    let k = 0;
    const out = {};
    const all = [];
    const turn = new THREE.Quaternion();
    for (const j of joints) {
      const p = new THREE.Vector3(...j.offset);
      const q = new THREE.Quaternion();
      for (const c of j.channels) {
        if (c.endsWith('position')) p[c[0].toLowerCase()] = v[k++];
        else q.multiply(turn.setFromAxisAngle(AXIS[c[0]], v[k++] * DEG));
      }
      if (j.parent >= 0) {
        p.applyQuaternion(all[j.parent].q).add(all[j.parent].p);
        q.premultiply(all[j.parent].q);
      }
      all.push({ p, q });
      out[j.name] = all.at(-1);
    }
    return out;
  };
  const at = (name) => joints.find((j) => j.name === name).offset;
  const down = ['LeftHip', 'LeftKnee', 'LeftAnkle', 'LeftToe'].reduce((s, n) => s - at(n)[1], 0);
  return { pose, frameS, leg: Math.hypot(...at('LeftKnee')) + Math.hypot(...at('LeftAnkle')), stand: down };
}

/** 100STYLE: the skeleton's zero pose stands straight, facing +z, feet flat. */
function styleStride({ bvh, at, frames }) {
  const m = readBvh(join(styleDir, `${bvh}.bvh`));
  const P = Array.from({ length: frames + 1 }, (_, i) => m.pose(at + i));
  const map = { hips: 'Hips', chest: 'Chest4', L: ['LeftHip', 'LeftAnkle', 'LeftToe'], R: ['RightHip', 'RightAnkle', 'RightToe'] };
  return stride(frames * m.frameS, m.leg * 0.01, m.stand * 0.01, (u) => {
    const f = Math.min(frames - 1e-9, u * frames);
    const [a, b, k] = [P[Math.floor(f)], P[Math.floor(f) + 1], f % 1];
    return (which, i) => {
      const n = i === undefined ? map[which] : map[which][i];
      const q = a[n].q.clone().slerp(b[n].q, k);
      // Its feet point straight ahead at rest, the player's a little outward: measure from there.
      if (i > 0) q.multiply(new THREE.Quaternion().setFromAxisAngle(AXIS.Y, which === 'L' ? -toeOut : toeOut));
      return { p: a[n].p.clone().lerp(b[n].p, k).multiplyScalar(0.01), q };
    };
  });
}

const loadFbx = (f) => {
  const b = readFileSync(f);
  const s = new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), '');
  s.updateMatrixWorld(true);
  return s;
};
const rest = loadFbx(rbBody);
const bone = (s, n) => s.getObjectByName(`Bip01_${n}`);
const jointAt = (s, n) => new THREE.Vector3().setFromMatrixPosition(bone(s, n).matrixWorld).multiplyScalar(0.01);
/** How far out the player's own feet point at rest (rad). */
const restFoot = jointAt(rest, 'L_Toe0').sub(jointAt(rest, 'L_Foot'));
const toeOut = Math.atan2(restFoot.x, restFoot.z);

/** Rocketbox: turns are measured from the avatar's bind pose. */
function rocketStride({ fbx }) {
  const scene = loadFbx(join(rbDir, `${fbx}.fbx`));
  const map = { hips: 'Pelvis', chest: 'Spine2', L: ['L_Thigh', 'L_Foot', 'L_Toe0'], R: ['R_Thigh', 'R_Foot', 'R_Toe0'] };
  const leg = jointAt(rest, 'L_Thigh').distanceTo(jointAt(rest, 'L_Calf')) + jointAt(rest, 'L_Calf').distanceTo(jointAt(rest, 'L_Foot'));
  const clip = scene.animations[0];
  const mixer = new THREE.AnimationMixer(scene);
  mixer.clipAction(clip).play();
  const whole = (u) => {
    mixer.setTime(Math.min(u, 0.99999) * clip.duration);
    scene.updateMatrixWorld(true);
    const got = new Map();
    for (const n of [map.hips, map.chest, ...map.L, ...map.R]) {
      const q = bone(scene, n).getWorldQuaternion(new THREE.Quaternion());
      got.set(n, { p: jointAt(scene, n), q: q.multiply(bone(rest, n).getWorldQuaternion(new THREE.Quaternion()).invert()) });
    }
    return (which, i) => got.get(i === undefined ? map[which] : map[which][i]);
  };
  return stride(clip.duration, leg, jointAt(rest, 'Pelvis').y - jointAt(rest, 'L_Toe0').y, whole);
}

// ── Measuring ───────────────────────────────────────────────────────────────

const rotvec = (q) => {
  const s = q.w < 0 ? -1 : 1;
  const v = new THREE.Vector3(q.x * s, q.y * s, q.z * s);
  const l = v.length();
  return l < 1e-9 ? v.set(0, 0, 0) : v.multiplyScalar((2 * Math.atan2(l, q.w * s)) / l);
};
const mod = (a, n) => ((a % n) + n) % n;

/** The stride of a source as smooth periodic curves over N samples, in the heading's frame. */
function stride(seconds, leg, stand, whole) {
  const raw = Array.from({ length: N + 1 }, (_, i) => {
    const get = whole(i / N);
    return { hips: get('hips'), chest: get('chest'), L: [0, 1, 2].map((k) => get('L', k)), R: [0, 1, 2].map((k) => get('R', k)) };
  });
  // Where the hips face on average, and which way and how fast they travel.
  let [s, c] = [0, 0];
  for (const f of raw) {
    const across = f.L[0].p.clone().sub(f.R[0].p);
    const l = Math.hypot(across.x, across.z);
    s -= across.z / l;
    c += across.x / l;
  }
  const back = new THREE.Quaternion().setFromAxisAngle(AXIS.Y, -Math.atan2(s, c));
  const go = raw[N].hips.p.clone().sub(raw[0].hips.p).setY(0).applyQuaternion(back).divideScalar(leg);
  const mean = new THREE.Vector3();
  for (let i = 0; i < N; i++) mean.addScaledVector(raw[i].hips.p.clone().applyQuaternion(back).divideScalar(leg).addScaledVector(go, -i / N), 1 / N);
  const local = (p, i) => p.clone().applyQuaternion(back).divideScalar(leg).sub(mean).addScaledVector(go, -i / N).setY(p.y / leg);
  const turn = (q) => rotvec(back.clone().multiply(q));

  const curves = { hipsP: [], hipsR: [], chestR: [], L: { ball: [], rot: [], toe: [], knee: [] }, R: { ball: [], rot: [], toe: [], knee: [] } };
  for (let i = 0; i <= N; i++) {
    const f = raw[i];
    curves.hipsP.push(local(f.hips.p, i).toArray());
    curves.hipsR.push(turn(f.hips.q).toArray());
    curves.chestR.push(turn(f.chest.q).toArray());
    for (const side of ['L', 'R']) {
      const [thigh, foot, toe] = f[side];
      curves[side].ball.push(local(toe.p, i).toArray());
      curves[side].rot.push(turn(foot.q).toArray());
      curves[side].toe.push([rotvec(foot.q.clone().invert().multiply(toe.q)).x]);
      // The knee bends about an axis fixed in the thigh, so the thigh's own front says where it points.
      curves[side].knee.push(new THREE.Vector3(0, 0, 1).applyQuaternion(thigh.q).applyQuaternion(back).toArray());
    }
  }
  // The end meets the start: the small difference between them is spread over the stride.
  const loop = (a) => {
    const gap = a[N].map((v, k) => v - a[0][k]);
    return a.slice(0, N).map((v, i) => v.map((x, k) => x - gap[k] * (i / N - 0.5)));
  };
  for (const k of ['hipsP', 'hipsR', 'chestR']) curves[k] = loop(curves[k]);
  for (const side of ['L', 'R']) for (const k of Object.keys(curves[side])) curves[side][k] = loop(curves[side][k]);

  // Contact: the ball or the heel low and, over the ground, nearly still.
  const speed = Math.hypot(go.x, go.z) / seconds;
  const contact = (side) => {
    const { ball, rot } = curves[side];
    const heel = ball.map((b, i) => {
      const r = new THREE.Vector3(...rot[i]);
      const a = r.length();
      const q = new THREE.Quaternion().setFromAxisAngle(a > 1e-9 ? r.divideScalar(a) : AXIS.X, a);
      return new THREE.Vector3(0, 0, -0.24).applyQuaternion(q).add(new THREE.Vector3(...b)).toArray();
    });
    const low = (p) => Math.min(...p.map((v) => v[1]));
    const still = (p, i) => {
      const [a, b] = [p[mod(i - 3, N)], p[mod(i + 3, N)]];
      const t = (6 / N) * seconds;
      return Math.hypot((b[0] - a[0]) / t + go.x / seconds, (b[2] - a[2]) / t + go.z / seconds) < Math.max(0.35 * speed, 0.35);
    };
    const on = ball.map((_, i) => (ball[i][1] < low(ball) + 0.045 && still(ball, i)) || (heel[i][1] < low(heel) + 0.03 && still(heel, i)));
    // The longest run of contact, gaps of a few samples closed.
    let best = [0, 0];
    for (let i = 0; i < N; i++) {
      if (!on[i] || on[mod(i - 1, N)]) continue;
      let n = 0;
      let gap = 0;
      for (let k = 0; k < N && gap < 8; k++) {
        if (on[mod(i + k, N)]) {
          n = k + 1;
          gap = 0;
        } else gap++;
      }
      if (n > best[1]) best = [i, n];
    }
    return { land: best[0] / N, duty: best[1] / N, floor: low(ball) };
  };
  const [L, R] = [contact('L'), contact('R')];
  // The hips' height, from where they are when standing straight on that floor.
  for (const p of curves.hipsP) p[1] -= (L.floor + R.floor) / 2 + stand / leg;
  return { seconds, leg, go, curves, L, R };
}

const at = (curve, u) => {
  const f = mod(u, 1) * N;
  const [i, k] = [Math.floor(f) % N, f % 1];
  return curve[i].map((v, c) => v + (curve[(i + 1) % N][c] - v) * k);
};

/** Resample to feet by stance and swing, and the body from the left landing. */
function sample(m) {
  const dir = Math.atan2(m.go.x, m.go.z);
  const [ux, uz] = [Math.sin(dir), Math.cos(dir)];
  const foot = (side) => {
    const { land, duty, floor } = m[side];
    const q = m.curves[side];
    const mid = at(q.ball, land + duty / 2);
    const one = (u) => {
      const b = at(q.ball, u);
      const [dx, dz] = [b[0] - mid[0], b[2] - mid[2]];
      return [dx * ux + dz * uz, dx * uz - dz * ux, Math.max(0, b[1] - floor), ...at(q.rot, u), ...at(q.toe, u), ...at(q.knee, u)];
    };
    return {
      duty,
      cx: mid[0],
      cz: mid[2],
      stance: Array.from({ length: STANCE }, (_, i) => one(land + (duty * i) / (STANCE - 1))),
      swing: Array.from({ length: SWING }, (_, i) => one(land + duty + ((1 - duty) * i) / (SWING - 1))),
    };
  };
  const body = Array.from({ length: BODY }, (_, i) => {
    const u = m.L.land + i / BODY;
    return [...at(m.curves.hipsP, u), ...at(m.curves.hipsR, u), ...at(m.curves.chestR, u)];
  });
  return { dir, seconds: m.seconds, length: Math.hypot(m.go.x, m.go.z), offset: mod(m.R.land - m.L.land, 1), L: foot('L'), R: foot('R'), body };
}

// ── Symmetry: left and right swapped, x negated ─────────────────────────────

const mean = (a, b) => a.map((v, i) => (Array.isArray(v) ? mean(v, b[i]) : (v + b[i]) / 2));
/** [along, across, lift, rx, ry, rz, toe, kx, ky, kz] */
const FOOT_MIRROR = [1, -1, 1, 1, -1, -1, 1, -1, 1, 1];
/** [x, y, z, hips rx, ry, rz, chest rx, ry, rz] */
const BODY_MIRROR = [-1, 1, 1, 1, -1, -1, 1, -1, -1];
const flip = (rows, signs) => rows.map((r) => r.map((v, i) => v * signs[i]));

function symmetrical(s) {
  const other = { ...s.R, cx: -s.R.cx, stance: flip(s.R.stance, FOOT_MIRROR), swing: flip(s.R.swing, FOOT_MIRROR) };
  const L = {
    duty: (s.L.duty + other.duty) / 2,
    cx: (s.L.cx + other.cx) / 2,
    cz: (s.L.cz + other.cz) / 2,
    stance: mean(s.L.stance, other.stance),
    swing: mean(s.L.swing, other.swing),
  };
  const half = s.body.map((_, i) => s.body[(i + BODY / 2) % BODY]);
  const R = { ...L, cx: -L.cx, stance: flip(L.stance, FOOT_MIRROR), swing: flip(L.swing, FOOT_MIRROR) };
  return { ...s, offset: 0.5, L, R, body: mean(s.body, flip(half, BODY_MIRROR)) };
}

/** A shuffle to the right becomes one to the left, its left foot still landing first. */
function towardLeft(s) {
  if (s.dir > 0) return s;
  const swap = (f) => ({ ...f, cx: -f.cx, stance: flip(f.stance, FOOT_MIRROR), swing: flip(f.swing, FOOT_MIRROR) });
  const body = flip(s.body, BODY_MIRROR);
  const shift = (i) => at24(body, i / BODY + s.offset);
  return { ...s, dir: -s.dir, offset: 1 - s.offset, L: swap(s.R), R: swap(s.L), body: body.map((_, i) => shift(i)) };
}
const at24 = (rows, u) => {
  const f = mod(u, 1) * BODY;
  const [i, k] = [Math.floor(f) % BODY, f % 1];
  return rows[i].map((v, c) => v + (rows[(i + 1) % BODY][c] - v) * k);
};

// ── Writing ─────────────────────────────────────────────────────────────────

const strides = CLIPS.map((clip) => {
  const s = sample(clip.fbx ? rocketStride(clip) : styleStride(clip));
  const out = clip.way === 'side' ? towardLeft(s) : symmetrical(s);
  const f = (v) => v.toFixed(2);
  console.log(`${clip.name}: ${f(out.length / out.seconds)} legs/s, ${f(1 / out.seconds)} strides/s, contact ${f(out.L.duty)}/${f(out.R.duty)}, right lands at ${f(out.offset)}, heading ${(out.dir / DEG).toFixed(0)}°`);
  return { name: clip.name, way: clip.way, ...out };
});

const ints = (rows) => `[${rows.flat().map((v) => Math.round(v * 1000)).join(',')}]`;
const n3 = (v) => String(Number(v.toFixed(3)));
const footText = (f) => `{ duty: ${n3(f.duty)}, cx: ${n3(f.cx)}, cz: ${n3(f.cz)}, stance: ${ints(f.stance)}, swing: ${ints(f.swing)} }`;
const text = `// Generated by scripts/build-gaits.mjs: do not edit. Sources and licences: public/models/SOURCE.md
// (Microsoft Rocketbox, MIT; 100STYLE by Ian Mason et al., CC BY 4.0, adapted).
import type { Stride } from "./locomotion.js";

/** Samples per stance, swing and whole stride. Numbers are thousandths, lengths in leg lengths. */
export const STANCE_N = ${STANCE};
export const SWING_N = ${SWING};
export const BODY_N = ${BODY};

// prettier-ignore
export const STRIDES: readonly Stride[] = [
${strides
  .map(
    (s) =>
      `  { name: "${s.name}", way: "${s.way}", seconds: ${n3(s.seconds)}, length: ${n3(s.length)}, offset: ${n3(s.offset)},\n    L: ${footText(s.L)},\n    R: ${s.way === 'side' ? footText(s.R) : 'null'},\n    body: ${ints(s.body)} },`,
  )
  .join('\n')}
];
`;
writeFileSync(output, text);
console.log(`bytes: ${text.length}`);
