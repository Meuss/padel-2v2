/**
 * The player's skeleton as the motion code sees it: joint positions and rotations in the
 * avatar's own frame (feet on y = 0, facing +z, so the player's right hand is at -x), two-bone
 * IK for arms and legs, and the grip that ties the racket to the right hand.
 *
 * Joints are posed by world-like rotations ("as if every parent were the avatar's root"); the
 * rig turns them into bone-local ones and keeps the children's positions up to date. Nothing
 * here allocates per frame.
 */
import * as THREE from "three";

const SPINE = ["DEF-spine.001", "DEF-spine.002", "DEF-spine.003"] as const;
/** Every joint the motion code reads or writes, parents first. The fingers are posed once and left alone. */
const JOINTS = [
  "DEF-hips",
  ...SPINE,
  "DEF-neck",
  "DEF-head",
  "DEF-shoulder.L",
  "DEF-upper_arm.L",
  "DEF-forearm.L",
  "DEF-hand.L",
  "DEF-shoulder.R",
  "DEF-upper_arm.R",
  "DEF-forearm.R",
  "DEF-hand.R",
  "DEF-thigh.L",
  "DEF-shin.L",
  "DEF-foot.L",
  "DEF-toe.L",
  "DEF-thigh.R",
  "DEF-shin.R",
  "DEF-foot.R",
  "DEF-toe.R",
] as const;
export type JointName = (typeof JOINTS)[number];
export type Side = "L" | "R";

/** Find a bone by its glTF name; three's loader strips the dots (`DEF-hand.R` → `DEF-handR`). */
export function findBone(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  const sanitized = THREE.PropertyBinding.sanitizeNodeName(name);
  let found: THREE.Object3D | undefined;
  root.traverse((o) => {
    if (!found && (o.name === name || o.name === sanitized)) found = o;
  });
  return found;
}

interface Joint {
  bone: THREE.Object3D;
  parent: number;
  /** Fixed transform from the parent joint (or the avatar root) to this bone's parent node. */
  preQ: THREE.Quaternion;
  preP: THREE.Vector3;
  p: THREE.Vector3;
  q: THREE.Quaternion;
  restP: THREE.Vector3;
  restQ: THREE.Quaternion;
  /** The bone's local position, at the avatar's scale. */
  localP: THREE.Vector3;
  /** Indices of every joint below this one, parents first. */
  below: number[];
}

interface Limb {
  a: number;
  b: number;
  c: number;
  lenA: number;
  lenB: number;
  /** inverse(rest basis) * rest rotation, for each of the two bones: see `basis`. */
  bindA: THREE.Quaternion;
  bindB: THREE.Quaternion;
}

const X = new THREE.Vector3();
const Y = new THREE.Vector3();
const Z = new THREE.Vector3();
const M = new THREE.Matrix4();

/** Rotation whose +y is `y` and whose +z is as close to `z` as it can be. */
export function basis(out: THREE.Quaternion, y: THREE.Vector3, z: THREE.Vector3): THREE.Quaternion {
  Y.copy(y).normalize();
  X.crossVectors(Y, z);
  if (X.lengthSq() < 1e-8) X.set(1, 0, 0).addScaledVector(Y, -Y.x);
  X.normalize();
  Z.crossVectors(X, Y);
  return out.setFromRotationMatrix(M.makeBasis(X, Y, Z));
}

const tAxis = new THREE.Vector3();
const tPole = new THREE.Vector3();
const tHinge = new THREE.Vector3();
const tDir = new THREE.Vector3();
const tEnd = new THREE.Vector3();
const tQ = new THREE.Quaternion();
const tQ2 = new THREE.Quaternion();

/** Finger curl (degrees) per joint for a hand closed on the grip, and for a relaxed one. */
const GRIP_CURL = [62, 78, 45] as const;
const RELAXED_CURL = [22, 28, 18] as const;

export class Rig {
  private joints: Joint[] = [];
  private index = new Map<JointName, number>();
  private limbs: { arm: Record<Side, Limb>; leg: Record<Side, Limb> };
  /** The racket's rotation and grip point in the right hand's frame. */
  readonly gripQ = new THREE.Quaternion();
  readonly gripP = new THREE.Vector3();
  private readonly fingers: { bone: THREE.Object3D; relaxed: THREE.Quaternion; fist: THREE.Quaternion }[] = [];
  /** The body's uniform scale: avatar metres per bone unit. */
  private readonly unit: number;

  /** `space` is the node whose frame the rig works in; `body` (below it) holds the skeleton in its rest pose. */
  static from(space: THREE.Object3D, body: THREE.Object3D): Rig | null {
    const bones = JOINTS.map((n) => findBone(body, n));
    if (bones.some((b) => !b)) return null;
    return new Rig(space, body, bones as THREE.Object3D[]);
  }

  private constructor(space: THREE.Object3D, body: THREE.Object3D, bones: THREE.Object3D[]) {
    space.updateWorldMatrix(true, true);
    this.unit = body.scale.x;
    const toSpace = new THREE.Matrix4().copy(space.matrixWorld).invert();
    const scale = new THREE.Vector3();
    const rel = new THREE.Matrix4();
    bones.forEach((bone, i) => {
      let up = bone.parent!;
      let parent = -1;
      while (up !== space) {
        parent = bones.indexOf(up);
        if (parent >= 0) break;
        up = up.parent!;
      }
      const j: Joint = {
        bone,
        parent,
        preQ: new THREE.Quaternion(),
        preP: new THREE.Vector3(),
        p: new THREE.Vector3(),
        q: new THREE.Quaternion(),
        restP: new THREE.Vector3(),
        restQ: new THREE.Quaternion(),
        localP: new THREE.Vector3(),
        below: [],
      };
      // Nodes between two joints (or the root and the hips) never move: fold them in here.
      const from = parent < 0 ? toSpace : rel.copy(bones[parent]!.matrixWorld).invert();
      new THREE.Matrix4().multiplyMatrices(from, bone.parent!.matrixWorld).decompose(j.preP, j.preQ, scale);
      new THREE.Matrix4().multiplyMatrices(toSpace, bone.matrixWorld).decompose(j.restP, j.restQ, scale);
      j.localP.copy(bone.position).multiplyScalar(body.scale.x);
      j.preP.multiplyScalar(parent < 0 ? 1 : body.scale.x);
      j.p.copy(j.restP);
      j.q.copy(j.restQ);
      this.joints.push(j);
      this.index.set(JOINTS[i]!, i);
      for (let k = parent; k >= 0; k = this.joints[k]!.parent) this.joints[k]!.below.push(i);
    });

    const arm = (s: Side): Limb => this.limb(`DEF-upper_arm.${s}`, `DEF-forearm.${s}`, `DEF-hand.${s}`, null);
    const leg = (s: Side): Limb => this.limb(`DEF-thigh.${s}`, `DEF-shin.${s}`, `DEF-foot.${s}`, new THREE.Vector3(1, 0, 0));
    this.limbs = { arm: { L: arm("L"), R: arm("R") }, leg: { L: leg("L"), R: leg("R") } };
    this.poseHands(body);
  }

  /** Measure a two-bone limb. `hinge` fixes the bend axis; null takes it from the rest pose's own bend. */
  private limb(a: JointName, b: JointName, c: JointName, hinge: THREE.Vector3 | null): Limb {
    const [ja, jb, jc] = [this.get(a), this.get(b), this.get(c)];
    const dirA = jb.restP.clone().sub(ja.restP);
    const dirB = jc.restP.clone().sub(jb.restP);
    const h = hinge ?? new THREE.Vector3().crossVectors(dirA, dirB).normalize();
    const bind = (dir: THREE.Vector3, q: THREE.Quaternion) => basis(new THREE.Quaternion(), dir, h).invert().multiply(q);
    return {
      a: this.index.get(a)!,
      b: this.index.get(b)!,
      c: this.index.get(c)!,
      lenA: dirA.length(),
      lenB: dirB.length(),
      bindA: bind(dirA, ja.restQ),
      bindB: bind(dirB, jb.restQ),
    };
  }

  /** Close the right hand on the racket's grip, relax the left one, and work out how the racket sits in it. */
  private poseHands(body: THREE.Object3D): void {
    const at = (n: string) => {
      const b = findBone(body, n);
      return b ? b.getWorldPosition(new THREE.Vector3()) : null;
    };
    for (const s of ["L", "R"] as const) {
      const hand = this.get(`DEF-hand.${s}`);
      const wrist = at(`DEF-hand.${s}`)!;
      const middle = at(`DEF-f_middle.01.${s}`);
      const index = at(`DEF-f_index.01.${s}`);
      const pinky = at(`DEF-f_pinky.01.${s}`);
      if (!middle || !index || !pinky) continue; // a rig without fingers: the racket keeps an identity grip
      const spaceQ = tQ.copy(body.parent!.getWorldQuaternion(new THREE.Quaternion())).invert();
      const along = (v: THREE.Vector3) => v.applyQuaternion(spaceQ).normalize();
      const fingers = along(middle.sub(wrist));
      const thumbSide = along(index.sub(pinky));
      thumbSide.addScaledVector(fingers, -thumbSide.dot(fingers)).normalize();
      const palm = new THREE.Vector3().crossVectors(thumbSide, fingers).multiplyScalar(s === "R" ? 1 : -1);
      const curl = s === "R" ? GRIP_CURL : RELAXED_CURL;
      // Turning the fingers toward the palm is a turn about the thumb side (mirrored on the left).
      const axis = new THREE.Vector3().crossVectors(fingers, palm).normalize();
      const open: THREE.Quaternion[] = [];
      for (const f of ["index", "middle", "ring", "pinky"]) {
        for (let k = 1; k <= 3; k++) {
          const bone = findBone(body, `DEF-f_${f}.0${k}.${s}`);
          if (!bone) break;
          open.push(bone.quaternion.clone());
          bendBone(bone, axis, curl[k - 1]!, body.parent!);
          if (s === "L") this.fingers.push({ bone, relaxed: bone.quaternion.clone(), fist: bone.quaternion.clone() });
        }
      }
      if (s === "L") {
        // The same fingers once more, closed: from open, so that each knuckle bends on from the last.
        this.fingers.forEach((f, i) => f.bone.quaternion.copy(open[i]!));
        this.fingers.forEach((f, i) => bendBone(f.bone, axis, GRIP_CURL[i % 3]!, body.parent!));
        for (const f of this.fingers) {
          f.fist.copy(f.bone.quaternion);
          f.bone.quaternion.copy(f.relaxed);
        }
      }
      if (s === "R") {
        // The thumb lies across the grip, over the curled fingers.
        const t1 = findBone(body, "DEF-thumb.01.R");
        const t2 = findBone(body, "DEF-thumb.02.R");
        const across = new THREE.Vector3().crossVectors(thumbSide, palm).normalize();
        if (t1) bendBone(t1, across, -18, body.parent!);
        if (t2) bendBone(t2, axis, 38, body.parent!);
        // The shaft runs across the palm and out on the thumb side, leaning toward the fingers.
        const shaft = thumbSide.clone().multiplyScalar(0.8).addScaledVector(fingers, 0.6).normalize();
        const inv = hand.restQ.clone().invert();
        this.gripQ.copy(inv).multiply(basis(new THREE.Quaternion(), shaft, palm));
        this.gripP.copy(fingers).multiplyScalar(0.082).addScaledVector(palm, 0.034).applyQuaternion(inv);
      }
    }
  }

  get(name: JointName): Readonly<Joint> {
    return this.joints[this.index.get(name)!]!;
  }

  private forward(i: number): void {
    const j = this.joints[i]!;
    j.p.copy(j.localP);
    j.q.copy(j.preQ).multiply(j.bone.quaternion);
    j.p.applyQuaternion(j.preQ).add(j.preP);
    if (j.parent >= 0) {
      const up = this.joints[j.parent]!;
      j.p.applyQuaternion(up.q).add(up.p);
      j.q.premultiply(up.q);
    }
  }

  /** Move the hips to `p`; everything follows. */
  setHips(p: THREE.Vector3): void {
    const j = this.joints[0]!;
    // hips.p = preP + preQ * localP
    j.localP.copy(p).sub(j.preP).applyQuaternion(tQ.copy(j.preQ).invert());
    j.bone.position.copy(j.localP).divideScalar(this.unit);
    this.forward(0);
    for (const k of j.below) this.forward(k);
  }

  /** Give a joint a rotation in the avatar's frame; its children keep their local pose. */
  setRotation(name: JointName | number, q: THREE.Quaternion): void {
    const i = typeof name === "number" ? name : this.index.get(name)!;
    const j = this.joints[i]!;
    tQ2.copy(j.preQ);
    if (j.parent >= 0) tQ2.premultiply(this.joints[j.parent]!.q);
    j.bone.quaternion.copy(tQ2.invert()).multiply(q).normalize();
    this.forward(i);
    for (const k of j.below) this.forward(k);
  }

  /** Close the free hand: 0 relaxed, 1 a fist. */
  fist(amount: number): void {
    for (const f of this.fingers) f.bone.quaternion.slerpQuaternions(f.relaxed, f.fist, amount);
  }

  /** Straight length of a limb (m). */
  reach(kind: "arm" | "leg", side: Side): number {
    const l = this.limbs[kind][side];
    return l.lenA + l.lenB;
  }

  /**
   * Put a limb's end (wrist or ankle) at `target`, bending the middle joint toward `pole` (a
   * direction). A target out of reach is met as closely as a nearly straight limb can.
   */
  solve(kind: "arm" | "leg", side: Side, target: THREE.Vector3, pole: THREE.Vector3): void {
    const l = this.limbs[kind][side];
    const a = this.joints[l.a]!;
    tAxis.copy(target).sub(a.p);
    const max = (l.lenA + l.lenB) * 0.995;
    const min = Math.abs(l.lenA - l.lenB) + 0.08;
    const d = THREE.MathUtils.clamp(tAxis.length(), min, max);
    if (tAxis.lengthSq() < 1e-10) tAxis.set(0, -1, 0);
    tAxis.normalize();
    tPole.copy(pole).addScaledVector(tAxis, -pole.dot(tAxis));
    if (tPole.lengthSq() < 1e-6) tPole.set(0, 0, 1).addScaledVector(tAxis, -tAxis.z);
    tPole.normalize();
    const cos = THREE.MathUtils.clamp((l.lenA * l.lenA + d * d - l.lenB * l.lenB) / (2 * l.lenA * d), -1, 1);
    const sin = Math.sqrt(1 - cos * cos);
    tHinge.crossVectors(tPole, tAxis);
    tEnd.copy(a.p).addScaledVector(tAxis, d);
    tDir.copy(tAxis).multiplyScalar(cos).addScaledVector(tPole, sin);
    this.setRotation(l.a, basis(tQ, tDir, tHinge).multiply(l.bindA));
    tDir.copy(tEnd).sub(this.joints[l.b]!.p);
    this.setRotation(l.b, basis(tQ, tDir, tHinge).multiply(l.bindB));
  }

  /** Turn the forearm about its own axis (radians), carrying the hand. */
  twistForearm(side: Side, angle: number): void {
    const l = this.limbs.arm[side];
    const b = this.joints[l.b]!;
    tDir.copy(this.joints[l.c]!.p).sub(b.p).normalize();
    this.setRotation(l.b, tQ.setFromAxisAngle(tDir, angle).multiply(b.q));
  }

  /** The hand's rotation when it simply continues the forearm, as in the rest pose. */
  neutralHand(side: Side, out: THREE.Quaternion): THREE.Quaternion {
    const l = this.limbs.arm[side];
    const b = this.joints[l.b]!;
    return out.copy(b.q).multiply(tQ.copy(b.restQ).invert()).multiply(this.joints[l.c]!.restQ);
  }
}

const bendP = new THREE.Quaternion();
const bendS = new THREE.Quaternion();
const bendD = new THREE.Quaternion();

/** Rotate a bone by `deg` about `axis` (given in `space`'s frame), on top of its present pose. */
function bendBone(bone: THREE.Object3D, axis: THREE.Vector3, deg: number, space: THREE.Object3D): void {
  bone.parent!.updateWorldMatrix(true, false);
  bone.parent!.getWorldQuaternion(bendP);
  space.getWorldQuaternion(bendS);
  // The parent has already turned: carry the axis along, so each knuckle bends on from the last.
  const a = axis.clone().applyQuaternion(bendS);
  bendD.setFromAxisAngle(a, THREE.MathUtils.degToRad(deg));
  bone.quaternion.premultiply(bendP.clone().invert().multiply(bendD).multiply(bendP));
  bone.updateMatrix();
}
