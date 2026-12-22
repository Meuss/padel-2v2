/**
 * Shared game constants. These define the single source of truth for the court
 * geometry and simulation timing, imported by both the authoritative server and
 * the rendering client so the two can never disagree about the world.
 *
 * Coordinate system (right-handed, metres):
 *   x  → court width   (left/right),   range [-WIDTH/2, +WIDTH/2]
 *   y  → up
 *   z  → court length  (towards/away from net), range [-LENGTH/2, +LENGTH/2]
 *   The net sits on the plane z = 0. Team A defends z < 0, Team B defends z > 0.
 */

import type { BotLevel } from "./messages.js";

export const PROTOCOL_VERSION = 6;

/** Gravity (m/s²), shared by the physics world and the kinematic toss/serve maths. */
export const GRAVITY = 9.81;

/** Real padel court is 20m × 10m. */
export const COURT = {
  length: 20, // along z
  width: 10, // along x
  wallHeight: 4, // the tallest part of the cage (CAGE_HEIGHT.top in court.ts)
  netHeight: 0.88, // at the centre; the net sags from the posts (see netHeightAt in court.ts)
  netPostHeight: 0.92, // the net's height at the posts, against the side walls
  glassHeight: 3, // the back-wall glass (CAGE_HEIGHT.glass); the side glass steps down to 2 m
} as const;

/** Simulation runs at a fixed timestep; snapshots are sent less often. */
export const TICK_RATE = 60;
export const TICK_MS = 1000 / TICK_RATE;
export const TICK_DT = 1 / TICK_RATE;

export const SNAPSHOT_RATE = 20;
export const SNAPSHOT_MS = 1000 / SNAPSHOT_RATE;

/** How far behind real time the client renders, to smooth interpolation (ms). */
export const INTERP_DELAY_MS = 100;

export const MAX_PLAYERS = 4;

/** Longest nickname, in Unicode code points. Matches the client's input maxlength. */
export const NAME_MAX_LENGTH = 16;

/**
 * How the cage's two materials return the ball (see `court.ts` for where each is). Rapier
 * averages these with the ball's own values. The mesh gives and grips: a lower, slower rebound.
 */
export const GLASS = { restitution: 0.55, friction: 0.5 } as const;
export const MESH = { restitution: 0.45, friction: 0.6 } as const;

/** The floor's surface, averaged with the ball's like the cage's. */
export const FLOOR = { restitution: 0.6, friction: 0.5 } as const;

export const BALL = {
  radius: 0.07,
  restitution: 0.92, // bouncy — high, lively rebounds
  linearDamping: 0.16, // light air resistance so the ball carries further
  friction: 0.5,
} as const;

export const PLAYER = {
  radius: 0.4,
  height: 1.8,
  speed: 6.5, // m/s
  /** Getting to speed or turning (m/s²): 0.1 s from rest to full speed. */
  accel: 65,
  /** Stopping, or shedding a dash's extra speed (m/s²): a little longer than starting. */
  brake: 45,
  /** Reach within which a swing can connect with the ball (from the racket point). */
  reach: 2.1,
  /** Height (m) of the racket point a swing reaches from, above the player's feet. */
  racketHeight: 1.0,
} as const;

/**
 * Consecutive perfect Timings build Heat; a full meter makes the next Drive or Smash hot: `power`
 * times faster, and allowed to skim the net by `clear` (m), without which it could not be faster from deep.
 */
export const HEAT = { max: 3, power: 1.18, clear: 0.08 } as const;

/** Shift: a short burst of speed to reach a ball that would be gone. */
export const DASH = { speed: 13, durationS: 0.22, cooldownS: 2.2 } as const;

export const SWING = {
  /** Cooldown between swings (ms). */
  cooldownMs: 300,
  /** A swing at nothing stays live this long (ms), so a click a moment too soon still meets the ball. */
  liveMs: 130,
} as const;

/** Distance from the net to each service line (regulation padel). */
export const SERVICE_LINE_DIST = 6.95;

export const SERVE = {
  height: 0.95, // launch height — below the waist
  /** The server's partner waits this far (m) from the net, in its own lane (see `laneX`). */
  partnerNetM: 3,
  /** The receiver waits this far (m) from the net, behind the service line, and its partner this far. */
  receiverM: 8,
  receiverPartnerM: 5.5,
  /** A receiver or partner already this close (m) to their place when the point is set up stays where they are. */
  standSlackM: 1,
  /** The ball is held and tossed this far (m) in front of the server, toward the net… */
  tossAheadM: 0.35,
  /** …and this far (m) to the server's right, the racket side, clear of the body. */
  tossRightM: 0.55,
} as const;

/** |x| (m) of the middle of each lane: the left and right halves across the court. */
export const LANE_X = 2.5;

/**
 * Every Shot is solved to land on a ground point, as flat and fast as its kind allows: at `speed`
 * (m/s, along the straight line to the target) if that passes `clear` (m) over the net tape, and
 * slower and higher if not. The target is clamped to [minDepth, maxDepth] metres past the net.
 */
export const SHOT = {
  /** Ball height (m) at contact above which (strictly) a swing becomes a Smash. */
  smashHeight: 2.05,
  /** A high ball becomes a Smash only when struck at most this far (m) from the net. */
  smashMaxDistM: 6,
  /** |time to closest approach| (s) within which Timing is "perfect". */
  perfectWindowS: 0.08,
  /** Targets are kept this far (m) from the side walls. */
  sideMargin: 0.5,
  drive: { speed: 22, clear: 0.28, minDepth: 3, maxDepth: 8.8 },
  /** A Lob is solved for the height of its top (m), not its speed. */
  lob: { apex: 4.8, clear: 0.6, minDepth: 6, maxDepth: 8.8 },
  /**
   * `backspin` (rad/s) makes a Drop bite, and `bounce` (in place of BALL.restitution, until the
   * next hit) makes it die. Mistimed, it floats up to `sitUp` metres higher and bounces like any other ball.
   */
  drop: { speed: 9, clear: 0.1, minDepth: 1, maxDepth: 2.4, backspin: 110, bounce: 0.2, sitUp: 0.95 },
  /**
   * Struck flat, a Smash skids off low (`bounce`), so it stays in the cage unless it is steep. A hot
   * one kicks up (`hotBounce`): that is the one that goes by three.
   */
  smash: { speed: 31, clear: 0.15, minDepth: 1.8, maxDepth: 8.8, bounce: 0.56, hotBounce: 0.65 },
  serve: { speed: 16.5, clear: 0.2 },
  /**
   * What an early or late Timing costs at full severity: the aim turns by aimErrorDeg, the ball
   * lands short (early) or long (late) by a share of its range, and it is struck `net` metres
   * lower over the tape, so a badly mistimed Drive can find the net.
   */
  offTiming: { aimErrorDeg: 7, short: 0.16, long: 0.07, net: 0.5 },
} as const;

/** How well a Bot plays, per level. Bots obey the same physics, reach and Timing rules as humans. */
export interface BotSkill {
  /** Seconds before it reads where an opponent's Shot is going. */
  reactionS: number;
  /** Share of PLAYER.speed it runs at. */
  speed: number;
  /** Standard deviation (s) of its swing's Timing when well placed; the perfect window is SHOT.perfectWindowS. */
  timingSd: number;
  /** Standard deviation (s) of its serve's Timing. */
  serveSd: number;
  /** Standard deviation (m) of where it aims, around the spot it chose. */
  aimSd: number;
  /** Metres it keeps between its target and the walls. */
  margin: number;
  /** Chance of a Drop, from up the court at a pair pushed back. */
  dropChance: number;
  /** Chance, each time it earns the net, that it takes it. */
  netChance: number;
  /** Chance it plays the best option it sees (the open side, a Drop, by three), instead of the plain one. */
  craft: number;
  dashes: boolean;
}

export const BOT_SKILL: Readonly<Record<BotLevel, BotSkill>> = {
  rookie: { reactionS: 0.52, speed: 0.72, timingSd: 0.17, serveSd: 0.08, aimSd: 1.4, margin: 1.0, netChance: 0.3, craft: 0.1, dropChance: 0.04, dashes: false },
  club: { reactionS: 0.32, speed: 0.84, timingSd: 0.12, serveSd: 0.05, aimSd: 0.8, margin: 1.3, netChance: 0.8, craft: 0.6, dropChance: 0.34, dashes: true },
  pro: { reactionS: 0.2, speed: 0.84, timingSd: 0.09, serveSd: 0.03, aimSd: 0.45, margin: 1.0, netChance: 1, craft: 0.9, dropChance: 0.26, dashes: true },
};

/** Where Bots stand and how they choose, at every level. */
export const BOT = {
  /** Distance (m) from the net a pair holds when attacking, and when defending. */
  netZ: 2.9,
  backZ: 7.6,
  /** How far a pair slides across with the ball, as a share of its x. */
  shift: 0.28,
  /** It lets the ball pass this far (m) to its side: about an arm and a racket. */
  sideStep: 0.75,
  /** Opponents closer than this (m) to the net count as at the net; further than `deepZ`, deep. */
  oppNetZ: 4.5,
  oppDeepZ: 6,
  /** By three is on for a Smash struck above this height (m), within this distance (m) of the net. */
  byThreeHeight: 2.5,
  byThreeNetM: 2.4,
  /** Share of `netChance` it follows a deep Drive in with, against a pair pushed back. */
  followIn: 1,
  /** How much shorter it aims a Drive from the back, per metre the ball travels across the court. */
  diagonalM: 0.18,
} as const;

export const TOSS = {
  vy: 3.2, // m/s upward from SERVE.height
  expireS: 0.75, // toss falls back below the hand → "Missed the toss"
  perfectWindowS: 0.1, // |t - apex| for a clean serve
  depthPerSecond: 18, // metres of depth error per second beyond the window (late → long, early → short)
  boxMargin: 0.4, // the aim point is clamped this far (m) inside the service box
} as const;

/**
 * Lag compensation: how far back a swing may be judged, how much ball history the server
 * keeps, and how far (m) a held ball must jump to count as a teleport (a new flight).
 */
export const LAG = { maxRewindMs: 250, historyMs: 600, teleportM: 0.5 } as const;

export const MATCH = {
  gamesToWinSet: 6,
  setWinBy: 2,
  tiebreakAt: 6, // 6-6 → tiebreak
  tiebreakTo: 7,
  tiebreakEndsEvery: 6, // the teams change ends every six points of it
  goldenPoint: true, // sudden-death point at deuce (modern padel)
  /** Pause (ms) between a point ending and the next serve being set up. */
  betweenPointMs: 2200,
} as const;

export const DEFAULT_SERVER_PORT = 8080;
