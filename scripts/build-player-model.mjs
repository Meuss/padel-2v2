// Builds packages/client/public/models/player.glb: Microsoft Rocketbox avatars (MIT) skinned
// onto the Quaternius Universal Animation Library rig (CC0). The file holds one body in a plain
// kit and one head per seat; the client dresses it and moves it (no animation clips).
//
// Usage:
//   node scripts/build-player-model.mjs <ual.glb> <output.glb> <body-avatar-dir> <head-avatar-dir>...
//
// <ual.glb>          `Godot/AnimationLibrary_Godot_Standard.glb` from the UAL [Standard] zip.
// <*-avatar-dir>     One Rocketbox avatar: `<Name>.fbx` (the `Export/` file, not `_facial`) next to
//                    its `Textures/*.tga`. The body comes from the first; `Head_0`, `Head_1`…
//                    come from the others, in order.
//                    Body dir: `*_body_color`, `*_body_normal`.
//                    Head dirs: `*_head_color`, `*_head_normal`, and `*_opacity_color` if it has hair cards.
//
// How: the UAL skeleton is fitted to the avatar. Every UAL bone is moved onto the matching
// Rocketbox (3ds Max Biped) joint and swung so it points at the same child joint; the meshes
// are then bound to that fitted skeleton in their own A-pose, with each Biped weight moved to
// the matching UAL bone. Rocketbox adults share one skeleton, so any adult male head sits on
// the body's neck.
//
// The body (Sports_Male_02) wears a football kit. Its shirt, shorts and socks are painted flat
// here, and the high socks cut down to crew socks, so that the client can print each player's
// own kit over them (see KIT_UV in `src/world/player/kit.ts`: both must agree on the layout).
//
// Each head node carries `extras.skinTint`: its face's skin colour over the body avatar's own
// face (linear RGB), so the client can tint arms and legs to match.
//
// Textures are resized with macOS `sips`.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, quantize, weld } from '@gltf-transform/functions';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// three's loaders parse in Node with a stub DOM (images are never decoded here).
const stub = () => ({ addEventListener() {}, removeEventListener() {}, setAttribute() {}, style: {} });
globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
globalThis.document ??= { createElementNS: stub, createElement: stub };
// three is a client dependency; load it from there (its loaders import 'three' themselves).
const threeDir = new URL('../packages/client/node_modules/three/', import.meta.url);
const THREE = await import(new URL('build/three.module.js', threeDir).href);
const { FBXLoader } = await import(new URL('examples/jsm/loaders/FBXLoader.js', threeDir).href);
const { GLTFLoader } = await import(new URL('examples/jsm/loaders/GLTFLoader.js', threeDir).href);

const TEXTURE_PX = 1024;
const HAIR_TEXTURE_PX = 512;
const NORMAL_TEXTURE_PX = 512;

const [ualPath, output, rbDir, ...headDirs] = process.argv.slice(2);
if (!ualPath || !output || !rbDir || !headDirs.length) {
  console.error('Usage: node scripts/build-player-model.mjs <ual.glb> <output.glb> <body-avatar-dir> <head-avatar-dir>...');
  process.exit(1);
}

// ── Bone correspondence ─────────────────────────────────────────────────────
// UAL bone (glTF name) → [Biped joint, Biped joint it points at (null: keep the parent's swing)].
const FIT = { 'DEF-hips': ['Pelvis', 'Spine'], 'DEF-spine.001': ['Spine', 'Spine1'], 'DEF-spine.002': ['Spine1', 'Spine2'], 'DEF-spine.003': ['Spine2', 'Neck'], 'DEF-neck': ['Neck', 'Head'], 'DEF-head': ['Head', null] };
/** UAL child each fitted bone points at, mirroring FIT's second column. */
const AIM = { 'DEF-hips': 'DEF-spine.001', 'DEF-spine.001': 'DEF-spine.002', 'DEF-spine.002': 'DEF-spine.003', 'DEF-spine.003': 'DEF-neck', 'DEF-neck': 'DEF-head' };
const DIGITS = { index: 1, middle: 2, ring: 3, pinky: 4 };
for (const s of ['L', 'R']) {
  const b = (n) => `${s}_${n}`;
  Object.assign(FIT, {
    [`DEF-shoulder.${s}`]: [b('Clavicle'), b('UpperArm')],
    [`DEF-upper_arm.${s}`]: [b('UpperArm'), b('Forearm')],
    [`DEF-forearm.${s}`]: [b('Forearm'), b('Hand')],
    [`DEF-hand.${s}`]: [b('Hand'), b('Finger2')],
    [`DEF-thigh.${s}`]: [b('Thigh'), b('Calf')],
    [`DEF-shin.${s}`]: [b('Calf'), b('Foot')],
    [`DEF-foot.${s}`]: [b('Foot'), b('Toe0')],
    [`DEF-toe.${s}`]: [b('Toe0'), null],
  });
  Object.assign(AIM, {
    [`DEF-shoulder.${s}`]: `DEF-upper_arm.${s}`,
    [`DEF-upper_arm.${s}`]: `DEF-forearm.${s}`,
    [`DEF-forearm.${s}`]: `DEF-hand.${s}`,
    [`DEF-hand.${s}`]: `DEF-f_middle.01.${s}`,
    [`DEF-thigh.${s}`]: `DEF-shin.${s}`,
    [`DEF-shin.${s}`]: `DEF-foot.${s}`,
    [`DEF-foot.${s}`]: `DEF-toe.${s}`,
  });
  const digits = [...Object.entries(DIGITS).map(([d, i]) => [`DEF-f_${d}`, `Finger${i}`]), ['DEF-thumb', 'Finger0']];
  for (const [ual, bip] of digits) {
    const seg = [1, 2, 3].map((k) => `${ual}.0${k}.${s}`);
    const joint = [b(bip), b(`${bip}1`), b(`${bip}2`)];
    seg.forEach((u, k) => {
      FIT[u] = [joint[k], joint[k + 1] ?? null];
      if (seg[k + 1]) AIM[u] = seg[k + 1];
    });
  }
}
const bip = (n) => `Bip01_${n}`;

// ── Load ────────────────────────────────────────────────────────────────────
const arrayBuffer = (p) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
function loadAvatar(dir) {
  const fbx = readdirSync(dir).find((f) => f.endsWith('.fbx') && !f.includes('_facial'));
  if (!fbx) throw new Error(`No .fbx in ${dir}`);
  const scene = new FBXLoader().parse(arrayBuffer(join(dir, fbx)), '');
  scene.updateMatrixWorld(true);
  let mesh = null;
  scene.traverse((o) => {
    if (o.isSkinnedMesh) mesh = o;
  });
  if (!mesh) throw new Error(`No skinned mesh in ${fbx}`);
  return { dir, mesh, mats: Array.isArray(mesh.material) ? mesh.material : [mesh.material] };
}
const CM = 0.01;
const body = loadAvatar(rbDir);
const rbBone = new Map(body.mesh.skeleton.bones.map((b) => [b.name, b]));
const rbJoint = (name) => {
  const b = rbBone.get(bip(name));
  if (!b) throw new Error(`Rocketbox joint ${name} missing`);
  return b.getWorldPosition(new THREE.Vector3()).multiplyScalar(CM);
};

const ual = await new GLTFLoader().parseAsync(arrayBuffer(ualPath), '');
const ualScene = ual.scene;
ualScene.updateMatrixWorld(true);
const san = (n) => THREE.PropertyBinding.sanitizeNodeName(n);
const ualBone = (name) => {
  const o = ualScene.getObjectByName(san(name));
  if (!o) throw new Error(`UAL bone ${name} missing`);
  return o;
};

// ── Fit the UAL skeleton ────────────────────────────────────────────────────
// Original UAL rest, captured before anything moves.
const restPos = new Map();
const restRot = new Map();
for (const name of Object.keys(FIT)) {
  const o = ualBone(name);
  restPos.set(name, o.getWorldPosition(new THREE.Vector3()));
  restRot.set(name, o.getWorldQuaternion(new THREE.Quaternion()));
}
const swing = new Map();
const order = [];
ualBone('DEF-hips').traverse((o) => {
  const name = Object.keys(FIT).find((n) => san(n) === o.name);
  if (name) order.push(name);
});
for (const name of order) {
  const [joint, aimJoint] = FIT[name];
  const o = ualBone(name);
  const parentName = Object.keys(FIT).find((n) => san(n) === o.parent.name);
  let delta;
  if (aimJoint && AIM[name]) {
    const from = restPos.get(AIM[name]).clone().sub(restPos.get(name)).normalize();
    const to = rbJoint(aimJoint).sub(rbJoint(joint)).normalize();
    delta = new THREE.Quaternion().setFromUnitVectors(from, to);
  } else {
    delta = parentName ? swing.get(parentName).clone() : new THREE.Quaternion();
  }
  swing.set(name, delta);
  const worldQ = delta.clone().multiply(restRot.get(name));
  const world = new THREE.Matrix4().compose(rbJoint(joint), worldQ, new THREE.Vector3(1, 1, 1));
  o.parent.updateWorldMatrix(true, false);
  const local = new THREE.Matrix4().copy(o.parent.matrixWorld).invert().multiply(world);
  local.decompose(o.position, o.quaternion, o.scale);
  o.updateMatrixWorld(true);
}
ualScene.updateMatrixWorld(true);

// ── Rebuild the glTF ────────────────────────────────────────────────────────
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(ualPath);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const skin = root.listSkins()[0];
const joints = skin.listJoints();
const jointIndex = new Map(joints.map((j, i) => [j.getName(), i]));

// Fitted rest transforms onto the nodes, and fresh inverse bind matrices.
const ibm = new Float32Array(joints.length * 16);
joints.forEach((node, i) => {
  const o = ualBone(node.getName());
  node.setTranslation(o.position.toArray()).setRotation(o.quaternion.toArray()).setScale(o.scale.toArray());
  new THREE.Matrix4().copy(o.matrixWorld).invert().toArray(ibm, i * 16);
});
skin.getInverseBindMatrices().setArray(ibm);

// Biped bone name → UAL joint index. Anything under the head (face rig) goes to the head.
const bipToUal = new Map();
for (const [ualName, [joint]] of Object.entries(FIT)) bipToUal.set(bip(joint), jointIndex.get(ualName));
bipToUal.set('Bip01', jointIndex.get('DEF-hips'));
const headIdx = jointIndex.get('DEF-head');
const ualJointOf = (bone) => {
  let o = bone;
  while (o && !bipToUal.has(o.name)) o = o.parent;
  if (!o) throw new Error(`Bone ${bone.name} has no UAL match`);
  return bipToUal.get(o.name) ?? headIdx;
};

// ── Textures ────────────────────────────────────────────────────────────────
const tmp = mkdtempSync(join(tmpdir(), 'player-tex-'));
const tgaPath = (dir, suffix) => {
  const f = readdirSync(dir).find((n) => n.endsWith(`${suffix}.tga`));
  return f ? join(dir, f) : null;
};
const texture = (dir, suffix, px, format, src = tgaPath(dir, suffix)) => {
  if (!src) throw new Error(`No *${suffix}.tga in ${dir}`);
  const out = join(tmp, `${dir.split('/').pop()}-${suffix}.${format === 'png' ? 'png' : 'jpg'}`);
  const opts = format === 'png' ? ['-s', 'format', 'png'] : ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82'];
  execFileSync('sips', [...opts, '-Z', String(px), src, '--out', out], { stdio: 'ignore' });
  return doc
    .createTexture(suffix)
    .setMimeType(format === 'png' ? 'image/png' : 'image/jpeg')
    .setImage(readFileSync(out))
    .setURI(out.split('/').pop());
};

/**
 * Paint areas of an uncompressed 24/32-bit TGA and save the result as `name`. `paint` gets
 * `area(x0, y0, x1, y1, pixel)`, which calls `pixel(x, y)` over an area given in fractions of the
 * texture from its top left, and over its mirror image (the body's sheet is mirrored); `at(x, y)`
 * is a pixel's offset in the buffer `b` (blue, green, red).
 */
function repaint(file, name, paint) {
  const b = Buffer.from(readFileSync(file));
  const bpp = b[16] / 8;
  const w = b.readUInt16LE(12);
  const h = b.readUInt16LE(14);
  const topDown = (b[17] & 0x20) !== 0;
  if (b[2] !== 2) throw new Error(`${file}: only uncompressed TGA is supported`);
  const at = (x, y) => 18 + b[0] + ((topDown ? y : h - 1 - y) * w + x) * bpp;
  const area = (x0, y0, x1, y1, pixel) => {
    for (const [a, z] of [[x0, x1], [1 - x1, 1 - x0]]) {
      for (let y = Math.round(y0 * h); y < Math.round(y1 * h); y++) {
        for (let x = Math.round(a * w); x < Math.round(z * w); x++) pixel(x, y);
      }
    }
  };
  paint({ b, h, at, area });
  const out = join(tmp, name);
  writeFileSync(out, b);
  return out;
}

/** The football sock on the sheet, and where it is cut down to a crew sock. */
const SOCK = { x: 0.2615, top: 0.28, cut: 0.47, bottom: 0.572 };

/**
 * The body texture with a plain kit: fabric painted near white (the client prints over it), and
 * the football socks cut down to crew socks, the bared calf taking the skin just above them.
 */
const plainKit = (file) =>
  repaint(file, 'body-plain.tga', ({ b, h, at, area }) => {
    const FABRIC = 236;
    const KNEE = { from: 0.225, to: 0.268 };
    const flat = (x, y) => b.fill(FABRIC, at(x, y), at(x, y) + 3);
    area(0, 0, 0.345, 0.206, flat); // shorts
    area(0.2875, 0, 0.5, 0.3, flat); // their inside, and the shirt's back
    area(0.2615, 0.3, 0.5, 0.625, flat); // sleeve and shoulder
    area(0.328, 0.6, 0.5, 0.845, flat); // the shirt's front
    area(0, SOCK.cut, SOCK.x, SOCK.bottom, flat);
    // Skin over the upper sock: the knee's rows, folded back and forth down the calf.
    area(0, SOCK.top, SOCK.x, SOCK.cut, (x, y) => {
      const span = (KNEE.to - KNEE.from) * h;
      const d = (y - SOCK.top * h) % (2 * span);
      const from = Math.round(KNEE.to * h - (d < span ? d : 2 * span - d));
      b.copy(b, at(x, y), at(x, from), at(x, from) + 3);
    });
  });

/** The body normals without the folds of the upper sock, now bare calf. */
const plainNormals = (file) =>
  repaint(file, 'body-normal.tga', ({ b, at, area }) => {
    area(0, SOCK.top - 0.01, SOCK.x, SOCK.cut, (x, y) => b.set([255, 128, 128], at(x, y)));
  });

/** Mean linear colour of the skin-like pixels in an uncompressed 24/32-bit TGA. */
function skinColour(file) {
  const b = readFileSync(file);
  const idLen = b[0];
  const bpp = b[16] / 8;
  const w = b.readUInt16LE(12);
  const h = b.readUInt16LE(14);
  if (b[2] !== 2) throw new Error(`${file}: only uncompressed TGA is supported`);
  const sum = [0, 0, 0];
  let n = 0;
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const c = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < w * h; i += 7) {
    const o = 18 + idLen + i * bpp;
    const r = b[o + 2] / 255;
    const g = b[o + 1] / 255;
    const bl = b[o] / 255;
    c.setRGB(r, g, bl, THREE.LinearSRGBColorSpace).getHSL(hsl, THREE.LinearSRGBColorSpace);
    // Skin: orange-ish hue, moderate saturation, not too dark (hair) or bright (specular).
    if (!(hsl.h < 0.11 && hsl.s > 0.2 && hsl.s < 0.75 && hsl.l > 0.18 && hsl.l < 0.85 && r > g && g > bl)) continue;
    sum[0] += lin(r);
    sum[1] += lin(g);
    sum[2] += lin(bl);
    n++;
  }
  return sum.map((s) => s / Math.max(1, n));
}
// Faces read warmer and darker than limbs in the same avatar's textures, so each head's tint is
// relative to the body avatar's own face.
const ownFace = skinColour(tgaPath(rbDir, '_head_color'));

// ── Meshes ──────────────────────────────────────────────────────────────────
/**
 * Turn the football kit's shapes into padel ones, in place: boots lose their studs (nothing
 * reaches below the sole), and the lip of the long sock, now painted as skin, sinks into the
 * calf, lit as one round surface with it.
 */
function tidyBody(pos, nrm, uv) {
  const SOLE = 0.007;
  const LIP = { from: 0.28, edge: 0.3335, to: 0.34, sink: 0.006, drop: 0.012 };
  const lip = [];
  for (let i = 0; i < pos.length / 3; i++) {
    const y = pos[i * 3 + 1];
    if (y < SOLE) pos[i * 3 + 1] = SOLE;
    const [u, v] = [uv[i * 2], uv[i * 2 + 1]];
    if (Math.min(u, 1 - u) < SOCK.x && v > LIP.from && v < LIP.to && y > 0.4 && y < 0.47) lip.push(i);
  }
  for (const side of [1, -1]) {
    const ring = lip.filter((i) => pos[i * 3] * side > 0);
    const mean = (k) => ring.reduce((s, i) => s + pos[i * 3 + k], 0) / ring.length;
    const [cx, cz] = [mean(0), mean(2)];
    for (const i of ring) {
      const [dx, dz] = [pos[i * 3] - cx, pos[i * 3 + 2] - cz];
      const r = Math.hypot(dx, dz) || 1;
      nrm.set([dx / r, 0, dz / r], i * 3);
      if (uv[i * 2 + 1] < LIP.edge) continue;
      pos[i * 3] -= (dx / r) * LIP.sink;
      pos[i * 3 + 1] -= LIP.drop;
      pos[i * 3 + 2] -= (dz / r) * LIP.sink;
    }
  }
}

/** Attributes for the given vertex indices of an avatar's mesh, in metres, bound to the UAL joints. */
function attributes(avatar, verts) {
  const { mesh } = avatar;
  const g = mesh.geometry;
  const toUal = mesh.skeleton.bones.map(ualJointOf);
  const count = verts.length;
  const pos = new Float32Array(count * 3);
  const nrm = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const jnt = new Uint16Array(count * 4);
  const wgt = new Float32Array(count * 4);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  verts.forEach((src, i) => {
    mesh.getVertexPosition(src, v).applyMatrix4(mesh.matrixWorld).multiplyScalar(CM).toArray(pos, i * 3);
    n.fromBufferAttribute(g.attributes.normal, src).applyMatrix3(normalMatrix).normalize().toArray(nrm, i * 3);
    uv[i * 2] = g.attributes.uv.getX(src);
    uv[i * 2 + 1] = 1 - g.attributes.uv.getY(src); // three flips V on load; glTF stores it top-down
    const acc = new Map();
    for (let k = 0; k < 4; k++) {
      const w = g.attributes.skinWeight.getComponent(src, k);
      if (w <= 0) continue;
      const j = toUal[g.attributes.skinIndex.getComponent(src, k)];
      acc.set(j, (acc.get(j) ?? 0) + w);
    }
    const sorted = [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const total = sorted.reduce((s, [, w]) => s + w, 0) || 1;
    sorted.forEach(([j, w], k) => {
      jnt[i * 4 + k] = j;
      wgt[i * 4 + k] = w / total;
    });
  });
  if (avatar === body) tidyBody(pos, nrm, uv);
  const accessor = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  return {
    POSITION: accessor('VEC3', pos),
    NORMAL: accessor('VEC3', nrm),
    TEXCOORD_0: accessor('VEC2', uv),
    JOINTS_0: accessor('VEC4', jnt),
    WEIGHTS_0: accessor('VEC4', wgt),
  };
}

/** Vertex indices of an avatar's triangles whose material name matches `re` (FBX meshes are unindexed). */
function vertsOf(avatar, re) {
  const g = avatar.mesh.geometry;
  const groups = g.groups.length ? g.groups : [{ start: 0, count: g.attributes.position.count, materialIndex: 0 }];
  const out = [];
  for (const grp of groups) {
    if (!re.test(avatar.mats[grp.materialIndex].name)) continue;
    for (let i = grp.start; i < grp.start + grp.count; i++) out.push(i);
  }
  return out;
}

const meshNode = root.listNodes().find((nd) => nd.getMesh());
const rig = meshNode.getParentNode();
const oldMesh = meshNode.getMesh();
meshNode.dispose();
oldMesh.dispose();
for (const m of root.listMaterials()) m.dispose();

const skinnedNode = (name, mesh) => {
  const node = doc.createNode(name).setMesh(mesh).setSkin(skin);
  rig.addChild(node);
  return node;
};
const addPrim = (mesh, avatar, re, material) => {
  const verts = vertsOf(avatar, re);
  if (!verts.length) return;
  const prim = doc
    .createPrimitive()
    .setMaterial(material)
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(verts.length).map((_, i) => i)).setBuffer(buffer));
  for (const [k, a] of Object.entries(attributes(avatar, verts))) prim.setAttribute(k, a);
  mesh.addPrimitive(prim);
};

const bodyMat = doc
  .createMaterial('M_Body')
  .setBaseColorTexture(texture(rbDir, '_body_color', TEXTURE_PX, 'jpeg', plainKit(tgaPath(rbDir, '_body_color'))))
  .setNormalTexture(texture(rbDir, '_body_normal', TEXTURE_PX, 'jpeg', plainNormals(tgaPath(rbDir, '_body_normal'))))
  .setRoughnessFactor(0.78)
  .setMetallicFactor(0);
const bodyMesh = doc.createMesh('Body');
addPrim(bodyMesh, body, /body/i, bodyMat);
skinnedNode('Body', bodyMesh);

headDirs.forEach((dir, i) => {
  const avatar = loadAvatar(dir);
  const headMat = doc
    .createMaterial(`M_Head_${i}`)
    .setBaseColorTexture(texture(dir, '_head_color', TEXTURE_PX))
    .setNormalTexture(texture(dir, '_head_normal', NORMAL_TEXTURE_PX))
    .setRoughnessFactor(0.62)
    .setMetallicFactor(0);
  const mesh = doc.createMesh(`Head_${i}`);
  addPrim(mesh, avatar, /head/i, headMat);
  if (tgaPath(dir, '_opacity_color')) {
    const hairMat = doc
      .createMaterial(`M_Hair_${i}`)
      .setBaseColorTexture(texture(dir, '_opacity_color', HAIR_TEXTURE_PX, 'png'))
      .setAlphaMode('MASK')
      .setAlphaCutoff(0.2)
      .setDoubleSided(true)
      .setRoughnessFactor(0.7)
      .setMetallicFactor(0);
    addPrim(mesh, avatar, /opacity/i, hairMat);
  }
  const face = skinColour(tgaPath(dir, '_head_color'));
  const tint = face.map((c, k) => +Math.min(2.5, Math.max(0.2, c / ownFace[k])).toFixed(3));
  skinnedNode(`Head_${i}`, mesh).setExtras({ skinTint: tint });
  console.log(`Head_${i}: ${dir.split('/').pop()} skinTint ${tint.join(', ')}`);
});

// The client poses the skeleton itself: no clips.
for (const anim of root.listAnimations()) {
  for (const c of anim.listChannels()) c.dispose();
  for (const smp of anim.listSamplers()) smp.dispose();
  anim.dispose();
}

await doc.transform(weld(), dedup(), prune(), quantize());
await io.write(output, doc);

let triangles = 0;
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) triangles += p.getIndices().getCount() / 3;
console.log(`bytes: ${statSync(output).size}`);
console.log(`triangles: ${triangles}`);
