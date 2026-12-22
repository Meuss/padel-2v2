/**
 * Player avatars: realistic padel players (`public/models/player.glb`, built by
 * `scripts/build-player-model.mjs`) in Azul/Rojo kits, each seat with its own face, build and
 * name on the back. How they move is in `player/`: `motion` (body, strokes, moods), `gait`
 * (footwork, from the measured `strides`), `strokes` (the stroke book), `ballreader` and `crew` (who takes the ball).
 *
 * The model loads asynchronously. Until it arrives (or if it never does), each
 * avatar shows the procedural V1 player, then swaps in the model in place.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { PLAYER, type ShotKind, type Slot, type Team, type Vec3 } from "@padel/shared";
import { PALETTE } from "./palette.js";
import type { BallReader, Intercept } from "./player/ballreader.js";
import type { Emote } from "./player/emotes.js";
import { keepHead, Kit, LOOK } from "./player/kit.js";
import { PlayerMotion } from "./player/motion.js";
import { makeRacket, type Racket } from "./player/racket.js";
import { findBone, Rig } from "./player/rig.js";

/** A jump further than this (m) between two poses is a teleport (ends swap, reconnect), not a run. */
const TELEPORT_M = 2;
/** So is a shorter one (m) at a speed (m/s) nobody moves at: a jump spread over the frames between two snapshots. */
const JUMP_M = 0.3;
const JUMP_SPEED = 22;

export interface ModelSource {
  load(): Promise<{ scene: THREE.Object3D }>;
}

let glbPromise: Promise<{ scene: THREE.Object3D }> | null = null;

/** The shipped player model, fetched once per page (a failed fetch is retried on the next call). */
export const glbModelSource: ModelSource = {
  load() {
    glbPromise ??= new GLTFLoader()
      .loadAsync(`${import.meta.env.BASE_URL}models/player.glb`)
      .then((g) => ({ scene: g.scene }))
      .catch((e: unknown) => {
        glbPromise = null;
        throw e;
      });
    return glbPromise;
  },
};

const KIT: Record<Team, string> = { A: PALETTE.azul, B: PALETTE.rojo };

// ── Procedural fallback (V1 player) ──────────────────────────────────────────

class FallbackBody {
  readonly group = new THREE.Group();
  private racketPivot = new THREE.Group();
  private swingLeft = 0;
  private jumpLeft = 0;
  private disposables: { dispose(): void }[] = [];

  constructor(team: Team) {
    const group = this.group;
    const skin = new THREE.MeshStandardMaterial({ color: 0xf2c9a0, roughness: 0.85 });
    const jersey = new THREE.MeshStandardMaterial({ color: KIT[team], roughness: 0.6 });
    const white = new THREE.MeshStandardMaterial({ color: 0xeef2f7, roughness: 0.7 });
    this.disposables.push(skin, jersey, white);
    const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      group.add(m);
      this.disposables.push(geo);
      return m;
    };
    for (const sx of [-0.12, 0.12]) {
      part(new THREE.CylinderGeometry(0.085, 0.075, 0.72, 12), skin, sx, 0.46, 0); // leg
      part(new THREE.BoxGeometry(0.16, 0.09, 0.3), white, sx, 0.05, 0.05); // shoe
    }
    part(new THREE.BoxGeometry(0.44, 0.26, 0.3), white, 0, 0.86, 0); // shorts
    part(new THREE.CylinderGeometry(0.21, 0.27, 0.62, 16), jersey, 0, 1.2, 0); // torso
    part(new THREE.SphereGeometry(0.21, 14, 12), jersey, 0, 1.48, 0).scale.set(1, 0.5, 1); // shoulders
    part(new THREE.SphereGeometry(0.17, 18, 14), skin, 0, 1.66, 0); // head
    part(new THREE.SphereGeometry(0.185, 18, 14, 0, Math.PI * 2, 0, Math.PI / 2), jersey, 0, 1.71, 0); // cap
    part(new THREE.BoxGeometry(0.34, 0.04, 0.16), jersey, 0, 1.69, 0.16); // cap brim

    // Paddle held out at the right hand; the pivot is what the swing rotates.
    const racket = makeRacket(team).root;
    racket.position.set(0.46, PLAYER.height * 0.5, 0.12);
    racket.rotation.set(-0.15, 0, -0.45);
    this.racketPivot.add(racket);
    group.add(this.racketPivot);
  }

  swing(): void {
    this.swingLeft = 0.32;
  }

  celebrate(): void {
    this.jumpLeft = 0.5;
  }

  update(dt: number): void {
    if (this.swingLeft > 0) {
      this.swingLeft = Math.max(0, this.swingLeft - dt);
      const p = 1 - this.swingLeft / 0.32;
      // Sweep the racket across the front (+1.7 → −1.7) with a forward dip.
      this.racketPivot.rotation.y = this.swingLeft > 0 ? 1.7 * Math.cos(p * Math.PI) : 0;
      this.racketPivot.rotation.x = this.swingLeft > 0 ? -0.5 * Math.sin(p * Math.PI) : 0;
    }
    if (this.jumpLeft > 0) {
      this.jumpLeft = Math.max(0, this.jumpLeft - dt);
      this.group.position.y = 0.35 * Math.sin((1 - this.jumpLeft / 0.5) * Math.PI);
    }
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const d of this.disposables) d.dispose();
  }
}

// ── Model preparation (once per factory) ─────────────────────────────────────

interface PreparedModel {
  scene: THREE.Object3D;
  scale: number;
}

function prepare(model: { scene: THREE.Object3D }): PreparedModel {
  model.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model.scene, true);
  const height = box.max.y - box.min.y;
  const scale = Number.isFinite(height) && height > 0.01 ? PLAYER.height / height : 1;
  return { scene: model.scene, scale };
}

/** Wait after a failed model load before the one automatic retry. */
const RETRY_MS = 5000;

export class AvatarFactory {
  private model: PreparedModel | null = null;
  private loading = false;
  private retried = false;
  /** Live avatars still on the fallback body, upgraded together when the model arrives. */
  private waiting = new Set<Avatar>();

  constructor(private source: ModelSource) {}

  /** Returns immediately: a fallback avatar now, upgraded in place when the model resolves. Never throws. */
  create(slot: Slot, team: Team): Avatar {
    const avatar = new Avatar(slot, team, () => this.waiting.delete(avatar));
    if (this.model) {
      avatar.upgrade(this.model);
    } else {
      this.waiting.add(avatar);
      this.load();
    }
    return avatar;
  }

  /** Start a load unless one is running. On success every waiting avatar is upgraded. */
  private load(): void {
    if (this.loading || this.model) return;
    this.loading = true;
    let p: Promise<PreparedModel>;
    try {
      p = this.source.load().then(prepare);
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (m) => {
        this.loading = false;
        this.model = m;
        for (const avatar of this.waiting) avatar.upgrade(m);
        this.waiting.clear();
      },
      (e: unknown) => {
        // Keep the fallback players. The next avatar created retries the load, and so
        // does one automatic retry a few seconds later (a Render cold start, a blip).
        this.loading = false;
        if (import.meta.env.MODE !== "test") console.warn("Player model unavailable, using fallback avatars", e);
        if (!this.retried) {
          this.retried = true;
          setTimeout(() => this.load(), RETRY_MS);
        }
      },
    );
  }
}

/** From the head bone's origin (base of the skull) to the top of the head, in metres. */
const HEAD_ABOVE_BONE = 0.26;

export class Avatar {
  readonly root = new THREE.Group();
  /** Holds the loaded body; the motion turns and shifts it about the player's true position. */
  private pivot = new THREE.Group();
  private fallback: FallbackBody | null;
  private body: THREE.Object3D | null = null;
  private rig: Rig | null = null;
  private motion: PlayerMotion | null = null;
  private racket: Racket | null = null;
  private kit: Kit | null = null;
  private skeletons: THREE.Skeleton[] = [];
  private name = "";
  private heat = 0;
  private time = 0;
  private disposed = false;

  private hasLast = false;
  /** Smoothed ground velocity (m/s, world). */
  vx = 0;
  vz = 0;

  constructor(
    readonly slot: Slot,
    readonly team: Team,
    /** Called once from `dispose` (the factory stops tracking the avatar). */
    private onDispose: () => void = () => {},
  ) {
    this.root.name = `player-${slot}`;
    this.pivot.name = "pivot";
    this.fallback = new FallbackBody(team);
    this.root.add(this.fallback.group, this.pivot);
  }

  setPose(x: number, y: number, z: number, yaw: number, dtSec: number): void {
    const p = this.root.position;
    const dx = x - p.x;
    const dz = z - p.z;
    const far = Math.hypot(dx, dz);
    if (!this.hasLast || far > TELEPORT_M || (far > JUMP_M && far > JUMP_SPEED * dtSec)) {
      this.vx = this.vz = 0; // a teleport (the serve's spots, ends swap, reconnect) is not a run
      this.motion?.reset();
    } else if (dtSec > 0) {
      const k = 1 - Math.exp(-dtSec * 20);
      this.vx += (dx / dtSec - this.vx) * k;
      this.vz += (dz / dtSec - this.vz) * k;
    }
    this.hasLast = true;
    p.set(x, y, z);
    this.root.rotation.y = yaw;
  }

  /**
   * Meet the ball at `at` in `eta` seconds, sending it along `dir` (world). Safe to call again
   * as better numbers arrive. `awaited`: `meet` will say when the ball is really struck.
   */
  strike(kind: ShotKind, at: Vec3, eta: number, dir: { x: number; z: number }, volley: boolean, awaited = false): void {
    const p = this.root.position;
    if (this.motion) this.motion.strike(kind, at, eta, dir, volley, p.z < 0 ? 0 : Math.PI, p.x, p.z, awaited);
    else if (this.fallback) this.fallback.swing();
  }

  /** The announced shot is struck now. */
  meet(): void {
    this.motion?.meet();
  }

  /** A stroke is under way or just finished. */
  get striking(): boolean {
    return this.motion?.striking ?? false;
  }

  splitStep(): void {
    this.motion?.splitStep();
  }

  /** Act out the end of a point; `toward` turns the player to face a spot (their partner). */
  react(emote: Emote, toward: { x: number; z: number } | null = null): void {
    if (this.motion) this.motion.play(emote, toward);
    else if (this.fallback && (emote === "fistPump" || emote === "roar")) this.fallback.celebrate();
  }

  /** Heat (0 to 3) shows as a glow on the racket's frame. */
  setHeat(level: number): void {
    this.heat = level;
  }

  /**
   * World height (m) of the top of the head as posed last frame, so a stroke or a run that dips
   * the head reads lower than PLAYER.height. Falls back to PLAYER.height.
   */
  headTopY(): number {
    if (!this.rig) return this.root.position.y + PLAYER.height;
    return this.root.position.y + this.rig.get("DEF-head").p.y + HEAD_ABOVE_BONE;
  }

  setName(name: string): void {
    this.name = name;
    this.kit?.setName(name);
  }

  update(dtSec: number, ball: BallReader | null = null, intercept: Intercept | null = null): void {
    this.time += dtSec;
    this.fallback?.update(dtSec);
    this.racket?.setHeat(this.heat, this.time);
    if (!this.motion || !this.hasLast) return;
    const { position: p, rotation } = this.root;
    motionIn.x = p.x;
    motionIn.y = p.y;
    motionIn.z = p.z;
    motionIn.yaw = rotation.y;
    motionIn.vx = this.vx;
    motionIn.vz = this.vz;
    motionIn.ball = ball;
    motionIn.intercept = intercept;
    this.motion.update(motionIn, dtSec);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose();
    this.root.removeFromParent();
    this.fallback?.dispose();
    this.fallback = null;
    this.motion = null;
    this.racket?.dispose();
    this.kit?.dispose();
    for (const s of this.skeletons) s.dispose();
  }

  /** Swap the fallback for a clone of the loaded model. Called by the factory. */
  upgrade(model: PreparedModel): void {
    if (this.disposed || this.body) return;
    const body = SkeletonUtils.clone(model.scene);
    const look = LOOK[this.slot];
    const scale = model.scale * look.tall;
    body.scale.setScalar(scale);
    const skinTint = keepHead(body, this.slot);

    const dressed = new Map<THREE.Material, THREE.Material>();
    const dress = (m: THREE.Material): THREE.Material => {
      let c = dressed.get(m);
      if (!c) {
        if (m.name === "M_Body" && m instanceof THREE.MeshStandardMaterial) {
          this.kit = new Kit(m, this.team, look, skinTint, this.name);
          c = this.kit.body;
        } else c = this.kit?.head(m) ?? m;
        dressed.set(m, c);
      }
      return c;
    };
    body.traverse((o) => {
      if (!(o instanceof THREE.SkinnedMesh)) return;
      o.material = Array.isArray(o.material) ? o.material.map(dress) : dress(o.material);
      o.castShadow = true;
      o.receiveShadow = false;
      // The motion moves the body well off its rest pose: its rest bounds would cull it wrongly.
      o.frustumCulled = false;
      this.skeletons.push(o.skeleton);
    });
    this.pivot.add(body);
    this.rig = Rig.from(this.pivot, body);

    const hand = findBone(body, "DEF-hand.R");
    if (hand) {
      this.racket = makeRacket(this.team);
      if (this.rig) {
        this.racket.root.position.copy(this.rig.gripP).divideScalar(scale);
        this.racket.root.quaternion.copy(this.rig.gripQ);
      }
      hand.add(this.racket.root);
    }
    const forearm = findBone(body, "DEF-forearm.R");
    if (forearm && hand && this.kit) {
      const band = this.kit.wristband();
      band.position.copy(hand.position).multiplyScalar(0.8);
      band.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), hand.position.clone().normalize());
      forearm.add(band);
    }

    this.fallback?.dispose();
    this.fallback = null;
    this.body = body;
    if (this.rig) this.motion = new PlayerMotion(this.rig, this.pivot);
  }
}

/** Reused every frame. */
const motionIn: Parameters<PlayerMotion["update"]>[0] = {
  x: 0,
  y: 0,
  z: 0,
  yaw: 0,
  vx: 0,
  vz: 0,
  ball: null,
  intercept: null,
};
