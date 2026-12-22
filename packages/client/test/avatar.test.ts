import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AvatarFactory, type ModelSource } from "../src/world/avatar.js";
import { shirtName } from "../src/world/player/kit.js";

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A tiny skinned rig shaped like the real export: a body and four heads. */
function syntheticModel(): { scene: THREE.Object3D; main: THREE.Material } {
  const hips = new THREE.Bone();
  hips.name = "DEF-hips";
  const spine = new THREE.Bone();
  spine.name = "DEF-spine.003";
  spine.position.y = 1.2;
  const hand = new THREE.Bone();
  hand.name = "DEF-hand.R";
  hand.position.set(-0.3, 0.2, 0);
  hips.add(spine);
  spine.add(hand);

  const skinnedBox = (h: number, y: number): THREE.BufferGeometry => {
    const geo = new THREE.BoxGeometry(0.4, h, 0.3);
    geo.translate(0, y, 0);
    const n = geo.attributes.position!.count;
    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
    geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    return geo;
  };
  const skeleton = new THREE.Skeleton([hips, spine, hand]);
  const main = new THREE.MeshStandardMaterial({ name: "M_Body" });
  const body = new THREE.SkinnedMesh(skinnedBox(1.55, 0.775), main);
  body.name = "Body";
  body.bind(skeleton);
  const rig = new THREE.Group();
  rig.name = "Rig";
  rig.add(hips, body);
  for (let i = 0; i < 4; i++) {
    const head = new THREE.SkinnedMesh(skinnedBox(0.25, 1.675), new THREE.MeshStandardMaterial({ name: `M_Head_${i}` }));
    head.name = `Head_${i}`;
    head.userData.skinTint = [1, 1 - i * 0.2, 1 - i * 0.2];
    head.bind(skeleton);
    rig.add(head);
  }

  return { scene: rig, main };
}

describe("Avatar speed estimate", () => {
  it("resets to 0 on a teleport over 2 m instead of reading it as a run", () => {
    const avatar = new AvatarFactory({ load: () => new Promise(() => {}) }).create("A1", "A");
    const speed = () => Math.hypot(avatar.vx, avatar.vz);
    for (let i = 0; i <= 30; i++) avatar.setPose(0, 0, -5 + i * 0.05, 0, 1 / 60); // 3 m/s
    expect(speed()).toBeGreaterThan(2);
    avatar.setPose(0, 0, 5, 0, 1 / 60); // ends swap: ~8.5 m in one frame
    expect(speed()).toBe(0);
    avatar.setPose(0, 0, 5, 0, 1 / 60);
    expect(speed()).toBe(0);
    avatar.dispose();
  });

  it("reads a jump to the serve's spot, spread over a few frames, as no run at all; a dash still counts", () => {
    const avatar = new AvatarFactory({ load: () => new Promise(() => {}) }).create("A1", "A");
    const speed = () => Math.hypot(avatar.vx, avatar.vz);
    avatar.setPose(0, 0, -3, 0, 1 / 60);
    for (let i = 1; i <= 3; i++) {
      avatar.setPose(0, 0, -3 - (i * 5) / 3, 0, 1 / 60);
      expect(speed()).toBe(0);
    }
    for (let i = 1; i <= 12; i++) avatar.setPose((i * 13) / 60, 0, -8, 0, 1 / 60);
    expect(speed()).toBeGreaterThan(11);
    avatar.dispose();
  });
});

describe("AvatarFactory", () => {
  it("shows a working fallback avatar when the model fails to load", async () => {
    const failing: ModelSource = { load: () => Promise.reject(new Error("offline")) };
    const avatar = new AvatarFactory(failing).create("A1", "A");
    expect(avatar.root.children.length).toBeGreaterThan(0);
    await flush();
    expect(avatar.root.children.length).toBeGreaterThan(0);
    const parent = new THREE.Group();
    parent.add(avatar.root);
    expect(() => {
      avatar.setPose(1, 0, -3, 0.5, 1 / 60);
      avatar.strike("drive", { x: 1.5, y: 1, z: -2.5 }, 0.1, { x: 0, z: 1 }, false);
      avatar.react("roar");
      avatar.setHeat(3);
      avatar.setName("Ana");
      avatar.update(1 / 60);
      avatar.update(0.5);
      avatar.dispose();
    }).not.toThrow();
    expect(avatar.root.parent).toBeNull();
  });

  it("upgrades to the cloned rig with its own team-coloured kit", async () => {
    const model = syntheticModel();
    const source: ModelSource = { load: () => Promise.resolve(model) };
    const avatar = new AvatarFactory(source).create("B2", "B");
    const parent = new THREE.Group();
    parent.add(avatar.root);
    await flush();

    const skinned: THREE.SkinnedMesh[] = [];
    avatar.root.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned.push(o as THREE.SkinnedMesh);
    });
    // The body plus the one head this seat wears (B2 → Head_3).
    expect(skinned.map((m) => m.name)).toEqual(["Body", "Head_3"]);
    expect(skinned[0]).not.toBe(model.scene.children[1]);
    const kit = skinned[0]!.material as THREE.MeshStandardMaterial;
    expect(kit.name).toBe("M_Body");
    expect(kit).not.toBe(model.main);
    // The kit shader gets this head's skin tint and the seat's own printed sheet.
    const shader = { uniforms: {}, fragmentShader: "#include <common>\n#include <map_fragment>", vertexShader: "" };
    kit.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    const uniforms = shader.uniforms as { skinTint: { value: THREE.Color }; kitSheet: { value: THREE.Texture } };
    const tint = uniforms.skinTint.value;
    expect([tint.r, tint.g, tint.b].map((c) => +c.toFixed(3))).toEqual([1, 0.4, 0.4]);
    expect(uniforms.kitSheet.value.isTexture).toBe(true);
    expect(shader.fragmentShader).toContain("kitCloth = dye.a");

    expect(() => {
      avatar.setPose(0, 0, 4, Math.PI, 1 / 60);
      avatar.setPose(0.1, 0, 4, Math.PI, 1 / 60);
      avatar.strike("smash", { x: 0, y: 2.6, z: 3.6 }, 0.1, { x: 0, z: -1 }, true);
      avatar.update(1 / 60);
      avatar.react("fistPump");
      avatar.update(3);
    }).not.toThrow();

    avatar.dispose();
    expect(avatar.root.parent).toBeNull();
    expect(parent.children).toHaveLength(0);
  });

  it("loads the model once for many avatars", async () => {
    let loads = 0;
    const model = syntheticModel();
    const source: ModelSource = {
      load: () => {
        loads++;
        return Promise.resolve(model);
      },
    };
    const factory = new AvatarFactory(source);
    const a = factory.create("A1", "A");
    const b = factory.create("A2", "A");
    await flush();
    expect(loads).toBe(1);
    const meshesOf = (root: THREE.Object3D) => {
      const out: THREE.Object3D[] = [];
      root.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) out.push(o);
      });
      return out;
    };
    expect(meshesOf(a.root)[0]).not.toBe(meshesOf(b.root)[0]);
  });
});

/** Skinned meshes under an avatar root: one once the mannequin is in, none on the fallback. */
/** A loaded avatar is two skinned meshes: the body and its seat's head. */
const LOADED = 2;

function skinnedOf(root: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) out.push(o);
  });
  return out;
}

describe("AvatarFactory recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("upgrades every waiting avatar when a later load succeeds", async () => {
    let loads = 0;
    const model = syntheticModel();
    const source: ModelSource = {
      load: () => (++loads === 1 ? Promise.reject(new Error("cold start")) : Promise.resolve(model)),
    };
    const factory = new AvatarFactory(source);
    const a = factory.create("A1", "A"); // first load fails
    await flush();
    expect(skinnedOf(a.root)).toHaveLength(0);
    const b = factory.create("B1", "B"); // retries the load, which succeeds
    await flush();
    expect(loads).toBe(2);
    expect(skinnedOf(a.root)).toHaveLength(LOADED);
    expect(skinnedOf(b.root)).toHaveLength(LOADED);
  });

  it("retries a failed load once after 5 s, without a new avatar, and upgrades all waiting avatars", async () => {
    vi.useFakeTimers();
    let loads = 0;
    const model = syntheticModel();
    const source: ModelSource = {
      load: () => (++loads === 1 ? Promise.reject(new Error("cold start")) : Promise.resolve(model)),
    };
    const factory = new AvatarFactory(source);
    const a = factory.create("A1", "A");
    const b = factory.create("A2", "A");
    await vi.advanceTimersByTimeAsync(4900);
    expect(loads).toBe(1);
    expect(skinnedOf(a.root)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(loads).toBe(2);
    expect(skinnedOf(a.root)).toHaveLength(LOADED);
    expect(skinnedOf(b.root)).toHaveLength(LOADED);
  });

  it("retries automatically only once", async () => {
    vi.useFakeTimers();
    let loads = 0;
    const factory = new AvatarFactory({
      load: () => {
        loads++;
        return Promise.reject(new Error("offline"));
      },
    });
    factory.create("A1", "A");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loads).toBe(2);
  });

  it("adds no body to an avatar disposed before the model arrives", async () => {
    const model = syntheticModel();
    let resolve!: (m: typeof model) => void;
    const source: ModelSource = { load: () => new Promise((r) => (resolve = r)) };
    const factory = new AvatarFactory(source);
    const avatar = factory.create("B2", "B");
    const parent = new THREE.Group();
    parent.add(avatar.root);
    avatar.dispose();
    resolve(model);
    await flush();
    expect(skinnedOf(avatar.root)).toHaveLength(0);
    expect(avatar.root.parent).toBeNull();
    expect(parent.children).toHaveLength(0);
    // A later avatar still gets the mannequin.
    expect(skinnedOf(factory.create("A1", "A").root)).toHaveLength(LOADED);
  });
});

describe("shirtName", () => {
  it("uppercases and caps the nickname at 10 characters with an ellipsis", () => {
    expect(shirtName(" ana ")).toBe("ANA");
    expect(shirtName("Bot Heidi")).toBe("BOT HEIDI");
    expect(shirtName("Bot Mr Bean")).toBe("BOT MR BE…");
    expect(shirtName("Bot Mr Bean")).toHaveLength(10);
  });
});
