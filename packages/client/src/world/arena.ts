/**
 * The indoor arena around the court: the venue (stands, hall, rig, LED boards), the crowd in it,
 * and how both live through a match. The crowd follows the ball, claps a point, leaps up for a
 * big one and gasps at a fault; follow spots, camera flashes and the boards' colour go with it.
 */
import * as THREE from "three";
import type { Team } from "@padel/shared";
import { ARENA_HAZE, arenaUniforms, type ArenaUniforms } from "./arenalight.js";
import { BOARD_FONT, BOARD_H, BOARD_W, SCREEN_H, SCREEN_W, boardMessages, drawBoard, drawScreen, type BoardState } from "./boards.js";
import { Crowd } from "./crowd.js";
import { FanFlags, Flashes } from "./fans.js";
import type { Quality } from "./quality.js";
import { STAFF, Venue } from "./venue.js";

/** The perimeter strip's drift, in strips per second: a slow walk, readable and easy to ignore. */
const SCROLL = 0.022;
/** A celebration lasts this long at intensity 0, plus this much more at 1 (s). */
const CHEER_SEC = { base: 2.1, extra: 2.6 } as const;
const GASP_SEC = 1.5;
const SPOT = { azul: "#2f7fe0", rojo: "#e0363a", neutral: "#8fb2ff" } as const;
/** How fast the crowd's gaze and mood follow (1/s). */
const GAZE_RATE = 7;
const MOOD_RATE = 9;

function canvasTexture(w: number, h: number): { ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture } {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return { ctx: canvas.getContext("2d")!, tex };
}

export class Arena {
  private readonly uniforms: ArenaUniforms = arenaUniforms();
  private readonly strip = canvasTexture(BOARD_W, BOARD_H);
  private readonly screen = canvasTexture(SCREEN_W, SCREEN_H);
  private readonly venue: Venue;
  private readonly crowd: Crowd;
  private readonly flashes: Flashes;
  private readonly flags: FanFlags;
  private board: BoardState = { phase: "warmup", gamesA: 0, gamesB: 0, pointA: "0", pointB: "0", names: [], reaction: null };
  private stripKey = "";
  private screenKey = "";
  /** The camera that last drew the arena to the screen; culling works from it. */
  private camera: THREE.PerspectiveCamera | null = null;
  private readonly ball = new THREE.Vector3(0, 1, 0);
  private cheerLevel = 0;
  private readonly spotColor = new THREE.Color();
  private gaspLeft = 0;
  private gaspLevel = 0;
  /** Reduced motion: no camera flashes, no sweeping spots. */
  private calm = false;

  constructor(scene: THREE.Scene, quality: Quality) {
    scene.background = new THREE.Color(ARENA_HAZE).multiplyScalar(0.4);
    // For the scene's own materials; the arena's shaders carry their own haze.
    scene.fog = new THREE.Fog(ARENA_HAZE, 34, 130);

    this.strip.tex.wrapS = THREE.RepeatWrapping;
    this.venue = new Venue(scene, this.uniforms, this.strip.tex, this.screen.tex, BOARD_W / BOARD_H);
    this.crowd = new Crowd(scene, this.uniforms, STAFF);
    this.flashes = new Flashes(scene, this.uniforms);
    this.flags = new FanFlags(scene, this.uniforms);
    this.venue.stands.onBeforeRender = (renderer, _scene, camera) => {
      // Reflection captures draw into a cube with their own cameras: never cull for those.
      const cube = (renderer.getRenderTarget() as { isWebGLCubeRenderTarget?: boolean } | null)?.isWebGLCubeRenderTarget;
      if (!cube && camera instanceof THREE.PerspectiveCamera) this.camera = camera;
    };
    // Flashes and sweeping spots are left out for people who asked for less motion.
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const calm = (on: boolean) => {
      this.calm = on;
      this.flashes.points.visible = !on;
    };
    calm(reduced?.matches ?? false);
    reduced?.addEventListener("change", (e) => calm(e.matches));
    this.setQuality(quality);
    this.setBoards(this.board);

    // The boards use the page's broadcast face: redraw once it is there.
    void document.fonts
      ?.load(BOARD_FONT)
      .then(() => {
        this.stripKey = this.screenKey = "";
        this.setBoards(this.board);
      })
      .catch(() => {});
  }

  /** "low" thins the crowd, uses its lighter bodies, and drops the haze beams and the flags. */
  setQuality(q: Quality): void {
    this.crowd.setQuality(q);
    this.venue.setBeams(q === "high");
    this.flags.mesh.visible = q === "high";
  }

  /** Update the LED boards. Cheap: a canvas is only redrawn when what it says changes. */
  setBoards(s: BoardState): void {
    this.board = s;
    const messages = boardMessages(s);
    const stripKey = messages.join("\n");
    if (stripKey !== this.stripKey) {
      this.stripKey = stripKey;
      drawBoard(this.strip.ctx, messages);
      this.strip.tex.needsUpdate = true;
    }
    const screenKey = JSON.stringify([s.phase === "warmup", s.gamesA, s.gamesB, s.pointA, s.pointB, s.names]);
    if (screenKey !== this.screenKey) {
      this.screenKey = screenKey;
      drawScreen(this.screen.ctx, s);
      this.screen.tex.needsUpdate = true;
    }
  }

  /** Where the crowd looks. */
  setBall(x: number, y: number, z: number): void {
    this.ball.set(x, y, z);
  }

  /**
   * The crowd celebrates: polite applause at a low `intensity`, on its feet near 1. With a `team`,
   * its fans lead, and the boards and follow spots take its colour.
   */
  cheer(intensity: number, team?: Team): void {
    const k = Math.min(1, Math.max(0, intensity));
    if (k === 0) return;
    const u = this.uniforms;
    const live = u.uCheerT.value < u.uCheerLen.value;
    this.cheerLevel = live ? Math.max(this.cheerLevel, k) : k;
    const len = CHEER_SEC.base + CHEER_SEC.extra * k;
    // Already up: they stay up for longer, rather than sitting down to start again.
    if (live) u.uCheerLen.value = Math.max(u.uCheerLen.value, u.uCheerT.value + len);
    else {
      u.uCheerT.value = 0;
      u.uCheerLen.value = len;
    }
    u.uCheerTeam.value = team === "A" ? 1 : team === "B" ? -1 : 0;
    u.uSpotColor.value.set(team === "A" ? SPOT.azul : team === "B" ? SPOT.rojo : SPOT.neutral);
    this.spotColor.copy(u.uSpotColor.value);
    if (team) {
      for (const m of [this.venue.perimeter, this.venue.screens]) {
        m.uniforms.uWipe.value = 0;
        m.uniforms.uWipeColor.value.set(team === "A" ? "#1c62c4" : "#b5232a");
      }
    }
  }

  /** The crowd catches its breath: a fault, a ball off the tape. `intensity` is 0..1. */
  gasp(intensity: number): void {
    this.gaspLevel = Math.min(1, Math.max(0, intensity));
    this.gaspLeft = GASP_SEC;
  }

  update(dtSec: number): void {
    const dt = Math.min(dtSec, 0.1);
    const u = this.uniforms;
    u.uTime.value += dt;
    u.uCheerT.value += dt;
    this.gaspLeft = Math.max(0, this.gaspLeft - dt);
    const ease = 1 - Math.exp(-dt * MOOD_RATE);
    const cheering = u.uCheerT.value < u.uCheerLen.value + 0.8;
    u.uCheer.value += ((cheering ? this.cheerLevel : 0) - u.uCheer.value) * ease;
    u.uGasp.value += ((this.gaspLeft > 0 ? this.gaspLevel : 0) - u.uGasp.value) * ease * 0.7;
    u.uBall.value.lerp(this.ball, 1 - Math.exp(-dt * GAZE_RATE));

    // Two follow spots cross over the stands while it lasts.
    const t = u.uTime.value;
    const fade = Math.min(1, u.uCheerT.value * 3) * Math.min(1, Math.max(0, u.uCheerLen.value - u.uCheerT.value));
    u.uSpotColor.value.copy(this.spotColor).multiplyScalar(this.calm ? 0 : fade * this.cheerLevel * 1.1);
    u.uSpotA.value.set(12 * Math.cos(t * 1.1), 0, 14.5 * Math.sin(t * 1.1));
    u.uSpotB.value.set(12 * Math.cos(2.4 - t * 0.9), 0, 14.5 * Math.sin(2.4 - t * 0.9));

    this.venue.perimeter.uniforms.uScroll.value = (t * SCROLL) % 1;
    for (const m of [this.venue.perimeter, this.venue.screens]) m.uniforms.uWipe.value += dt;
    if (this.camera) this.crowd.cull(this.camera);
  }
}
