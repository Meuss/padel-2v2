/**
 * Three.js rendering of the padel court. Builds static geometry from the
 * server-provided CourtConfig and exposes setters for the dynamic entities
 * (ball, players) that the network layer updates each frame.
 *
 * The court (`world/court.ts`) and the night arena around it (`world/arena.ts`)
 * are procedural; this class owns the renderer, camera and dynamic entities.
 */
import * as THREE from "three";
import {
  COURT,
  INTERP_DELAY_MS,
  type ContactEvent,
  type CourtConfig,
  type FaultHighlight,
  type RequestedShot,
  type ShotEvent,
  type ShotKind,
  type Slot,
  type Team,
  type Vec2,
  type Vec3,
} from "@padel/shared";
import { Arena } from "./world/arena.js";
import { broadcastCamPose, CameraRig, type BallAt, cutawaySide, stepFrameShift } from "./world/cameras.js";
import { AvatarFactory, glbModelSource, type Avatar } from "./world/avatar.js";
import { Crew } from "./world/player/crew.js";
import type { BoardState } from "./world/boards.js";
import { BallView } from "./world/ball.js";
import { buildCourt as buildCourtMeshes, type Court } from "./world/court.js";
import { ArenaCapture, GlassMirror, MIRROR_LAYER } from "./world/environment.js";
import { FaultFxPlayer, type FaultFx } from "./world/faultfx.js";
import { Feedback } from "./world/feedback.js";
import { Landing, type Incoming } from "./world/landing.js";
import { Lighting } from "./world/lighting.js";
import { Post } from "./world/post.js";
import { QualityMonitor, worldQuality, type QualityLevel } from "./world/quality.js";
import { Reticle } from "./world/reticle.js";
import { SelfMarker } from "./world/selfmarker.js";

/**
 * The drawing buffer per level: a pixel ratio cap and a budget in pixels, whichever is smaller, so
 * a Retina or 4K window costs no more than the machine was measured for.
 */
const BUFFER = {
  high: { ratio: 1.75, pixels: 2.9e6 },
  medium: { ratio: 1.25, pixels: 1.7e6 },
  low: { ratio: 1, pixels: 1.5e6 },
} as const;
/** The arena is captured for reflections once it is built, then again as its models and boards settle (s). */
const CAPTURE_AT_S = [0, 1.5, 6];
/** Ball speed (m/s) that gives the net or the glass its full-strength reaction. */
const FULL_HIT_MS = 18;
/** Players' feet: how far their contact shadows reach (m), and how dark they are. */
const FOOT = { radius: 0.17, strength: 0.6, ankleM: 0.1, fadeM: 0.12, bodyRadius: 0.5, bodyStrength: 0.22 } as const;

export class PadelScene {
  readonly scene = new THREE.Scene();
  /** Hit feedback: Timing arcs, ball trail, impact flashes, ground marker, Smash shake. */
  private feedback = new Feedback(this.scene, "high");
  /** Fault animations: what lost the point, drawn where it happened. */
  private faultFx = new FaultFxPlayer(this.scene);
  private renderer: THREE.WebGLRenderer;
  private camera: THREE.PerspectiveCamera;
  private ball = new BallView();
  private avatars = new AvatarFactory(glbModelSource);
  private players = new Map<Slot, Avatar>();
  private crew = new Crew(this.players);
  /** How fast the players' time runs: below 1 while an Instant replay is in slow motion. */
  private playRate = 1;
  private names = new Map<Slot, string>();
  /** Duration of the frame being built, for avatar speed (set before the frame callback). */
  private frameDt = 1 / 60;
  private court: CourtConfig | null = null;
  /** Sideways picture shift, a fraction of the width, easing toward its target (setFrameShift). */
  private frameShift = 0;
  private frameShiftTarget = 0;
  private rig: CameraRig;
  private surfaces: Court | null = null;
  private camTeam: Team = "A";
  private camPlayer: { x: number; z: number } | null = null;
  private camBall: BallAt | null = null;
  private camSide: -1 | 1 = -1;
  private camMode: "player" | "broadcast" = "broadcast";
  /** An Instant replay is on screen: the Broadcast cam, whatever the seat. */
  private replaying = false;
  /** The local player's ring and chevron (Player cam only). */
  private selfMarker = new SelfMarker();
  /** Where the ball coming to us will land, and where our Shot is aimed (Player cam only). */
  private landing = new Landing();
  private reticle = new Reticle();
  /** This frame's reading of the ball and aim, or null (see `readBall`, `setAim`). */
  private incoming: Incoming | null = null;
  private aim: { target: Vec2; side: -1 | 1; serving: boolean } | null = null;
  private drawnBall = new THREE.Vector3();
  private reducedMotion = false;
  private selfSlot: Slot | null = null;
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private arena: Arena;
  private lighting: Lighting;
  private lastRender = performance.now();
  private quality: QualityLevel = "high";
  /** Picks the quality from real frame times; null once a level is forced. */
  private monitor: QualityMonitor | null = new QualityMonitor("high");
  /** HDR finishing (occlusion, bloom, grade); null on "low", which draws straight to the screen. */
  private post: Post | null = null;
  private capture: ArenaCapture;
  private captures = 0;
  /** The arena's and the rig's objects: always there, so they may appear in captured reflections. */
  private readonly fixtures = new Set<THREE.Object3D>();
  private age = 0;
  private frame = 0;
  private feet = new WeakMap<Avatar, THREE.Object3D[]>();
  private footAt = new THREE.Vector3();
  /** The players mirrored in the far back glass ("high" only). */
  private mirror: GlassMirror | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, BUFFER.high.ratio));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    // Each frame is several render() calls: count them all, reset per frame.
    this.renderer.info.autoReset = false;
    container.appendChild(this.renderer.domElement);

    // Shadow maps are drawn once per frame, not once per render call (the mirror is another one).
    this.renderer.shadowMap.autoUpdate = false;

    this.capture = new ArenaCapture(this.renderer);
    // The captured arena is mostly dark stands: a lift gives the players a little rim from the lamps.
    this.scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 300);
    const start = broadcastCamPose(null);
    this.camera.position.copy(start.pos);
    this.camera.lookAt(start.look);
    this.rig = new CameraRig(this.camera);

    const before = new Set(this.scene.children);
    this.arena = new Arena(this.scene, "high");
    this.lighting = new Lighting(this.scene, "high");
    for (const o of this.scene.children) if (!before.has(o)) this.fixtures.add(o);

    this.scene.add(this.ball.root);
    this.scene.add(this.selfMarker.root, this.landing.root, this.reticle.root);

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (reduced) {
      this.setReducedMotion(reduced.matches);
      reduced.addEventListener("change", (e) => this.setReducedMotion(e.matches));
    }

    this.applyQuality("high");
    window.addEventListener("resize", this.onResize);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  /** A hidden tab stalls the frame loop: start a fresh quality window once it is visible again. */
  private onVisibilityChange = (): void => {
    if (document.visibilityState === "visible") this.monitor?.resetWindow(performance.now());
  };

  private setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
    this.faultFx.setReducedMotion(on);
    this.feedback.setReducedMotion(on);
  }

  /** Called as a Smash that bounced in leaves the Cage (by three), in time with the picture. */
  set onByThree(fn: () => void) {
    this.feedback.onByThree = fn;
  }

  /** The point was called by three; `due`: the picture has reached the moment the ball leaves, seen or not. */
  callByThree(due: boolean): void {
    this.feedback.expectByThree();
    if (due) this.feedback.byThreeDue();
  }

  /** Read the ball for the local player this frame: the landing marker and the clock on their ring. Null: nothing to read. */
  readBall(i: Incoming | null): void {
    this.incoming = i;
  }

  /** Where the local player is aiming this frame (null: no aim to show). */
  setAim(aim: { target: Vec2; side: -1 | 1; serving: boolean } | null): void {
    this.aim = aim;
  }

  /** The local player asked for a Shot: the aim mark takes its form. */
  askShot(kind: RequestedShot): void {
    this.reticle.struck(kind);
  }

  /** The server is holding the ball before a toss: a ball carried back to them leaves no trail. */
  setBallHeld(on: boolean): void {
    this.feedback.setHeld(on);
  }

  /** How much of the local player's dash is back, 0 to 1. */
  setDash(ready: number): void {
    this.selfMarker.setDash(ready);
  }

  /** Pin the quality level and stop the automatic fallback (dev `?quality=` param). */
  forceQuality(q: QualityLevel): void {
    this.monitor = null;
    this.applyQuality(q);
  }

  /**
   * The one place quality changes land. "high" draws through `Post` with every finish at a pixel
   * ratio up to 1.75; "medium" keeps the same world at a lower resolution without occlusion or
   * mirrored players; "low" draws directly, with two casting lights and a thinner crowd.
   */
  private applyQuality(q: QualityLevel): void {
    this.quality = q;
    const world = worldQuality(q);
    this.arena.setQuality(world);
    this.lighting.setQuality(world);
    this.feedback.setQuality(world);
    if (q === "low") {
      this.post?.dispose();
      this.post = null;
    } else {
      this.post ??= new Post(this.renderer);
      this.post.occlusion = q === "high";
    }
    if (q === "high") this.mirror ??= new GlassMirror(this.renderer);
    else {
      this.mirror?.dispose();
      this.mirror = null;
      this.surfaces?.glass.setMirror(null, null, 0);
    }
    this.onResize();
  }

  buildCourt(court: CourtConfig): void {
    // The court is static and a Welcome arrives on every (re)connect: build once.
    if (this.court) return;
    this.court = court;
    this.surfaces = buildCourtMeshes(this.scene, court, "high");
  }

  /** Update the LED boards (redraws only when their messages change). */
  setBoards(s: BoardState): void {
    this.arena.setBoards(s);
  }

  /** Make the crowd cheer; `intensity` is 0..1, `team` whoever it is for. */
  cheer(intensity: number, team?: Team): void {
    this.arena.cheer(intensity, team);
    // A Game, a Set or a great point: the phones come out.
    if (intensity >= 0.8) this.feedback.spectacle.photographers(0.6);
  }

  /** The stands catch their breath, along with the sound of it; `intensity` is 0..1. */
  gasp(intensity: number): void {
    this.arena.gasp(intensity);
  }

  /** Lazily create and return the avatar for a slot. */
  private avatar(slot: Slot): Avatar {
    let a = this.players.get(slot);
    if (a) return a;
    const team: Team = slot.startsWith("A") ? "A" : "B";
    a = this.avatars.create(slot, team);
    a.setName(this.names.get(slot) ?? "");
    this.scene.add(a.root);
    this.players.set(slot, a);
    return a;
  }

  /** World height of the top of a slot's head as last drawn, or null without an avatar. */
  playerHeadTopY(slot: Slot): number | null {
    return this.players.get(slot)?.headTopY() ?? null;
  }

  /** Nickname printed on the back of a slot's shirt. */
  setPlayerName(slot: Slot, name: string): void {
    this.names.set(slot, name);
    this.players.get(slot)?.setName(name);
  }

  /** `team` won a point or game: they celebrate, the other pair takes it badly. */
  celebrate(team: Team): void {
    this.crew.pointWon(team);
  }

  /**
   * Shots the drawn ball reaches in `inS` seconds, leaving at `vel`: their hitters start the
   * swing now, so the racket meets the ball on time.
   */
  announceShots(shots: readonly ShotEvent[], inS: number, vel: Vec3 | null): void {
    for (const e of shots) this.crew.announce(e, inS, vel);
  }

  /** Match the players' movements to how fast the replay plays (1: live). */
  setPlayRate(rate: number): void {
    this.playRate = Math.min(1.5, Math.max(0.05, rate));
  }

  /** A player's Heat (0 to HEAT.max), shown on the frame of their racket. */
  setHeat(slot: Slot, level: number): void {
    this.crew.setHeat(slot, level);
  }

  /** Render counters from the last frame (used by the shoot tool and quality checks). */
  stats(): { quality: QualityLevel; calls: number; triangles: number; geometries: number; textures: number } {
    const i = this.renderer.info;
    return {
      quality: this.quality,
      calls: i.render.calls,
      triangles: i.render.triangles,
      geometries: i.memory.geometries,
      textures: i.memory.textures,
    };
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Project a world point to CSS pixel coords for HTML overlays (name labels). */
  projectToScreen(x: number, y: number, z: number): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const w = this.renderer.domElement.clientWidth;
    const h = this.renderer.domElement.clientHeight;
    return {
      x: (v.x * 0.5 + 0.5) * w,
      y: (-v.y * 0.5 + 0.5) * h,
      visible: v.z < 1 && v.x >= -1 && v.x <= 1 && v.y >= -1 && v.y <= 1,
    };
  }

  /** Metres from the camera to a world point (sounds fade with it). */
  cameraDistance(x: number, y: number, z: number): number {
    const c = this.camera.position;
    return Math.hypot(c.x - x, c.y - y, c.z - z);
  }

  /**
   * World-space aim direction (XZ, unit) from the player toward the point on the
   * court under the mouse pointer. Falls back to facing the net if the ray
   * misses the ground or the pointer sits on the player.
   */
  aimFromPointer(ndcX: number, ndcY: number, px: number, pz: number): Vec2 {
    const fallback: Vec2 = { x: 0, z: this.camTeam === "A" ? 1 : -1 };
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, hit)) return fallback;
    const dx = hit.x - px;
    const dz = hit.z - pz;
    const len = Math.hypot(dx, dz);
    if (len < 0.01) return fallback;
    return { x: dx / len, z: dz / len };
  }

  /** The ground point under the pointer; above the horizon, the far end of the court along that column. */
  groundFromPointer(ndcX: number, ndcY: number): Vec2 {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const { origin, direction } = this.raycaster.ray;
    const endZ = (Math.sign(direction.z) * COURT.length) / 2;
    const toEnd = (endZ - origin.z) / direction.z;
    const down = direction.y < -1e-6 ? -origin.y / direction.y : Infinity;
    const t = toEnd > 0 ? Math.min(down, toEnd) : down;
    if (!Number.isFinite(t)) return { x: 0, z: endZ };
    return { x: origin.x + direction.x * t, z: origin.z + direction.z * t };
  }

  /** A slot asked for a shot (a click): swing now, at the ball if it is within reach. */
  triggerSwing(slot: Slot, kind: ShotKind = "drive"): void {
    this.crew.swing(slot, kind);
  }

  /** Shots and ball contacts, played when the rendered ball reaches them. */
  onEvents(shots: readonly ShotEvent[], contacts: readonly ContactEvent[]): void {
    for (const e of shots) this.crew.struck(e);
    const own = this.replaying ? null : this.selfSlot;
    for (const e of shots) {
      this.feedback.shot(e, this.players.get(e.slot)?.root.position ?? e.pos, e.slot === own);
      this.landing.shot(e.kind, own !== null && e.slot[0] === own[0]);
    }
    for (const e of contacts) {
      this.feedback.contact(e);
      if (e.surface === "floor") this.landing.floor();
      else if (e.surface !== "net") this.landing.wall();
    }
    if (!this.reducedMotion && shots.some((e) => e.kind === "smash")) this.rig.punch();
    for (const e of contacts) {
      const strength = Math.min(1, (e.speed ?? 8) / FULL_HIT_MS);
      if (e.surface === "net") {
        this.netHit(e.pos.x, strength, e.pos.y);
      } else if (e.surface === "glass") this.glassHit(e.pos, strength);
    }
  }

  /** The net gives where the ball struck it; `strength` is 0..1. */
  netHit(x: number, strength: number, y = 0.6): void {
    this.surfaces?.net.hit(x, strength, y, this.ball.headingZ);
  }

  /** The pane at `pos` shudders, and what it reflects with it; `strength` is 0..1. */
  glassHit(pos: { x: number; y: number; z: number }, strength: number): void {
    this.surfaces?.glass.hit(pos, strength);
  }

  /** Clear the ball trail, the ground marker and any fault animation (a new Welcome: the old ball is gone). */
  resetFeedback(): void {
    this.feedback.reset();
    this.faultFx.stop();
  }

  /**
   * Animate what lost the point. It starts `delayMs` from now: the match update arrives about
   * INTERP_DELAY_MS before the rendered ball reaches the fault. A double hit is marked around
   * the offending player's avatar.
   */
  showFault(h: FaultHighlight, delayMs = INTERP_DELAY_MS): void {
    this.faultFx.play(this.faultFxFor(h), delayMs);
    this.arena.gasp(0.8);
  }

  /** Dev only: play `h` at once and, with `freezeMs`, hold it that far in. */
  devFault(h: FaultHighlight, freezeMs: number | null): void {
    this.faultFx.freeze(freezeMs);
    this.faultFx.play(this.faultFxFor(h), 0);
  }

  private faultFxFor(h: FaultHighlight): FaultFx {
    let points = h.points ?? [];
    const avatar = h.kind === "player" && h.slot ? this.players.get(h.slot) : undefined;
    if (avatar) points = [{ x: avatar.root.position.x, y: 0, z: avatar.root.position.z }];
    const fx: FaultFx = { kind: h.kind, points };
    if (h.surface) fx.surface = h.surface;
    if (h.box) fx.box = h.box;
    return fx;
  }

  setSpectatorCamera(): void {
    this.camMode = "broadcast";
    this.rig.setMode("broadcast");
  }

  setPlayerCamera(team: Team): void {
    this.camTeam = team;
    this.camMode = "player";
    this.rig.setMode(this.replaying ? "replay" : this.camMode);
  }

  /**
   * Enter or leave an Instant replay: a cut to the Replay cam and a cut back, and no own marker.
   * Back live, the very next frame is the settled Player cam: a toss may be waiting on us.
   The ball jumps between the live and recorded play, so the trail starts afresh.
   */
  setReplay(on: boolean): void {
    this.playRate = 1;
    this.replaying = on;
    this.rig.setMode(on ? "replay" : this.camMode);
    this.rig.cut();
    this.feedback.reset();
    // The replay re-shows the rally: the live fault animation must not linger over it.
    this.faultFx.stop();
  }

  /** Mark the local player's avatar (null: nobody). Shown in the Player cam only, rallies included, never in a replay. */
  setSelfMarker(slot: Slot | null): void {
    this.selfSlot = slot;
    if (slot) this.selfMarker.setTeam(slot.startsWith("A") ? "A" : "B");
  }

  /** Stores the local player's position; the side comes from the player's z so it stays
   *  correct after an ends-swap. */
  focusCamera(x: number, _y: number, z: number): void {
    this.camPlayer = { x, z };
    this.camSide = z < 0 ? -1 : 1;
    this.rig.setTargets(this.camPlayer, this.camBall, this.camSide);
  }

  setBallTarget(x: number, z: number): void {
    // The height as drawn: `setBall` comes first.
    this.camBall = { x, z, y: this.drawnBall.y };
    this.rig.setTargets(this.camPlayer, this.camBall, this.camSide);
  }

  setBall(x: number, y: number, z: number): void {
    const at = this.feedback.drawAt(x, y, z, this.drawnBall);
    this.ball.set(at.x, at.y, at.z, this.frameDt, this.camera.position);
    this.feedback.setBall(at.x, at.y, at.z);
    this.arena.setBall(x, y, z);
  }

  setPlayer(slot: Slot, x: number, y: number, z: number, yaw: number): void {
    this.avatar(slot).setPose(x, y, z, yaw, this.frameDt * this.playRate);
  }

  removePlayer(slot: Slot): void {
    this.players.get(slot)?.dispose();
    this.players.delete(slot);
  }

  /**
   * Slides the picture left by a fraction of its width, so the court sits in the part of the
   * screen an overlay leaves open (the join screen's panel covers the right); 0 recentres it.
   * It eases there over ~250 ms (render), so opening or closing the overlay never snaps.
   */
  setFrameShift(fraction: number): void {
    this.frameShiftTarget = fraction;
  }

  private applyFrameShift(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    // Both update the projection matrix.
    if (this.frameShift !== 0) this.camera.setViewOffset(w, h, this.frameShift * w, 0, w, h);
    else this.camera.clearViewOffset();
  }

  private onResize = (): void => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    // updateStyle=true: set the canvas CSS size to the window size while the
    // drawing buffer scales by devicePixelRatio. Without this, the canvas is
    // displayed at buffer size (2× on Retina) and only a corner is visible.
    const limit = BUFFER[this.quality];
    const budget = Math.sqrt(limit.pixels / Math.max(1, w * h));
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, limit.ratio, budget));
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.applyFrameShift();
    const buffer = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.post?.setSize(buffer.x, buffer.y);
  };

  /** Capture the arena for reflections: what is built in, less the panes; no players, ball or effects. */
  private captureArena(): void {
    const s = this.surfaces;
    if (!s) return;
    const passing = this.scene.children.filter((o) => o !== s.root && !this.fixtures.has(o));
    const hidden = [...s.panes, ...passing];
    const { env, from } = this.capture.capture(this.scene, hidden);
    s.glass.setEnvironment(env, from);
  }

  /** Ground the players: a faint pool of occlusion under each body and a tight one under each planted foot. */
  private updateContacts(): void {
    const contacts = this.surfaces?.turf.contacts;
    if (!contacts) return;
    let i = 0;
    for (const a of this.players.values()) {
      const p = a.root.position;
      contacts[i++]?.set(p.x, p.z, FOOT.bodyRadius, FOOT.bodyStrength);
      for (const foot of this.feetOf(a)) {
        const at = foot.getWorldPosition(this.footAt);
        const lift = Math.max(0, at.y - FOOT.ankleM);
        contacts[i++]?.set(at.x, at.z, FOOT.radius + lift * 0.5, FOOT.strength * Math.exp(-lift / FOOT.fadeM));
      }
    }
    for (; i < contacts.length; i++) contacts[i]!.w = 0;
  }

  /** An avatar's foot bones, found once its model is in (it loads after the avatar is created). */
  private feetOf(a: Avatar): THREE.Object3D[] {
    let feet = this.feet.get(a);
    if (!feet) {
      const found: THREE.Object3D[] = [];
      a.root.traverse((o) => {
        if ((o as THREE.Bone).isBone && /foot/i.test(o.name)) found.push(o);
      });
      if (found.length === 0) return found;
      this.feet.set(a, (feet = found));
    }
    return feet;
  }

  /** Mirror the players and the ball in the far back glass. */
  private renderMirror(): void {
    const s = this.surfaces;
    if (!this.mirror || !s) return;
    const z = -Math.sign(this.camera.position.z) * (this.court!.length / 2);
    for (const a of this.players.values()) a.root.traverse(this.addToMirror);
    this.ball.root.traverse(this.addToMirror);
    for (const l of this.lighting.lights) l.layers.enable(MIRROR_LAYER);
    this.mirror.render(this.scene, this.camera, z);
    s.glass.setMirror(this.mirror.target.texture, this.mirror.matrix, z);
  }

  private addToMirror = (o: THREE.Object3D): void => o.layers.enable(MIRROR_LAYER);

  render(): void {
    const now = performance.now();
    const frameMs = now - this.lastRender;
    const dt = frameMs / 1000;
    this.lastRender = now;
    if (this.monitor) {
      const q = this.monitor.sample(frameMs, now);
      if (q !== this.quality) this.applyQuality(q);
    }
    this.arena.update(dt);
    this.crew.update(this.ball.root.position, dt * this.playRate);
    const marked = this.camMode === "player" && !this.replaying && this.selfSlot ? this.players.get(this.selfSlot) : undefined;
    this.selfMarker.follow(marked?.root ?? null);
    this.faultFx.update(dt);
    const mine = marked ? this.incoming : null;
    this.landing.update(dt, mine);
    this.selfMarker.setClock(this.landing.clock, this.landing.offGlass, dt);
    const aim = marked ? this.aim : null;
    // Aim matters when there is a ball to play: ours to take, or to serve.
    this.reticle.update(dt, aim && (aim.serving || this.landing.mine) ? aim.target : null, aim?.side ?? -1, marked?.root.position ?? this.drawnBall, aim?.serving ? "serve" : this.landing.overhead ? "smash" : "rally");
    this.rig.addShake(this.feedback.update(dt * this.playRate).shake);
    this.rig.update(dt);
    if (this.frameShift !== this.frameShiftTarget) {
      this.frameShift = stepFrameShift(this.frameShift, this.frameShiftTarget, dt);
      this.applyFrameShift();
    }
    const s = this.surfaces;
    if (s) {
      s.endWalls.update(cutawaySide(this.rig.cameraZ), this.rig.justCut ? Infinity : dt);
      s.net.update(dt);
      s.glass.update(dt);
      this.updateContacts();
    }
    this.renderer.info.reset();
    this.lighting.update();
    this.renderer.shadowMap.needsUpdate = true;
    this.age += dt;
    if (s && this.captures < CAPTURE_AT_S.length && this.age >= CAPTURE_AT_S[this.captures]!) {
      this.captures++;
      this.captureArena();
    }
    // Every other frame: the image keeps the matrix it was drawn with, so it stays in place.
    if ((this.frame ^= 1)) this.renderMirror();
    if (this.post) this.post.render(this.scene, this.camera, dt);
    else this.renderer.render(this.scene, this.camera);
  }

  start(frame: (dt: number) => void): void {
    let last = performance.now();
    this.renderer.setAnimationLoop(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      this.frameDt = dt;
      frame(dt);
      this.render();
    });
  }
}
