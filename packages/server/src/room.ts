/**
 * The single global game room. Owns the physics world, the match engine, the
 * connected clients, and the fixed-timestep loop. Each tick it integrates player
 * movement, resolves swings, steps physics, feeds the match engine, and (at the
 * snapshot rate) broadcasts world + match state.
 *
 * Movement is server-side world-mapped: clients send input in their own frame
 * (strafe / forward) and the room converts it using which half the player
 * currently defends, so controls stay correct through ends-swaps.
 */
import type { WebSocket } from "ws";
import {
  BALL,
  BOT_LEVELS,
  COURT,
  HEAT,
  LAG,
  PLAYER,
  REACTIONS,
  SERVE,
  SNAPSHOT_RATE,
  SWING,
  TICK_DT,
  TICK_MS,
  TICK_RATE,
  encode,
  isNotable,
  replayLengthMs,
  judgeTiming,
  holdPlayer,
  resolveKind,
  launchServe,
  launchShot,
  standing,
  stepPlayer,
  swingConnects,
  timeToClosest,
  velocityTo,
  type BotLevel,
  type ContactEvent,
  type ContactSurface,
  type ReactionMsg,
  type RequestedShot,
  type ShotKind,
  type ReplaySkipMsg,
  type InputMsg,
  type KickedMsg,
  type MatchMsg,
  type Motion,
  type PlayerInfo,
  type PlayerState,
  type RosterMsg,
  type ShotEvent,
  type Slot,
  type SnapshotMsg,
  type Team,
  type Vec2,
  type Vec3,
  type VoteMsg,
  type WelcomeMsg,
} from "@padel/shared";
import { BotBrain, SERVE_PAUSE_MS, type BotSeat } from "./bots.js";
import { BallHistory, type BallSample } from "./history.js";
import { MatchEngine } from "./match.js";
import { mulberry32, type Rng } from "./rng.js";
import { MatchStatsTracker } from "./stats.js";
import { PhysicsWorld, type Contact } from "./world.js";

const SLOT_ORDER: Slot[] = ["A1", "B1", "A2", "B2"];
const TEAM_OF: Record<Slot, Team> = { A1: "A", A2: "A", B1: "B", B2: "B" };

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isFiniteVec2 = (v: unknown): v is Vec2 =>
  typeof v === "object" && v !== null && isFiniteNumber((v as Vec2).x) && isFiniteNumber((v as Vec2).z);

/** The fields of an input the room knows, and nothing else a client may have sent with them. */
function cleanInput(i: InputMsg): InputMsg {
  return {
    t: "input",
    seq: i.seq,
    ts: isFiniteNumber(i.ts) ? i.ts : 0,
    move: { x: i.move.x, z: i.move.z },
    aim: { x: i.aim.x, z: i.aim.z },
    target: { x: i.target.x, z: i.target.z },
    shot: REQUESTABLE.includes(i.shot) ? i.shot : null,
    dash: i.dash === true,
    view: i.view,
    serve: i.serve === true,
  };
}

/**
 * Whether every number the room reads from an input is usable: finite vectors and view (a hostile
 * client can send NaN), and a non-negative safe-integer seq (it is echoed to everyone as `ack`).
 */
function isValidInput(input: InputMsg): boolean {
  return (
    Number.isSafeInteger(input.seq) &&
    input.seq >= 0 &&
    isFiniteVec2(input.move) &&
    isFiniteVec2(input.aim) &&
    isFiniteVec2(input.target) &&
    isFiniteNumber(input.view)
  );
}

/** What a snapshot reports for a contact: a cage panel by its material (the mesh is the fence). */
function contactSurface(c: Contact): ContactSurface {
  return c.kind === "mesh" ? "fence" : c.kind;
}

/** Funny bot names — famous folks + Swiss / Lausanne flavour. */
const BOT_NAMES = [
  "Roger Federer", "Stan Wawrinka", "Rafael Nadal", "Novak Djokovic",
  "Donald Trump", "Elon Musk", "Julien Sprunger", "Fribourg-Gottéron",
  "Taylor Swift", "Lionel Messi", "Cristiano Ronaldo", "Mr Bean",
  "Guillaume Tell", "Heidi", "DJ Bobo", "Général Guisan",
  "Papet Vaudois", "Monsieur Léman", "Ouchy Express", "Le LHC",
  "Roger du Flon", "Toblerone",
];

/** A seated player. Its `Motion` (pos, vel, dash, dashCd) only changes through `stepPlayer`, `holdPlayer` and `standing`. */
interface PlayerSlot extends BotSeat, Motion {
  clientId: string;
  name: string;
  slot: Slot;
  team: Team;
  side: -1 | 1; // which half they currently defend
  yaw: number;
  /** Consecutive perfect Timings, 0 to HEAT.max. */
  heat: number;
  input: InputMsg | null;
  inputQueue: InputMsg[]; // humans: one is consumed per tick, in order
  ack: number | undefined; // seq of the last input applied (humans)
  stepCredit: number; // humans: token bucket limiting inputs consumed per second
  starvedTicks: number; // humans: consecutive ticks that found the input queue empty
  /** Shot requested since the last tick that consumed it (captured on arrival; bots write it). */
  shotRequested: RequestedShot | null;
  /** The `view` time of the input that requested it: the moment the player saw. */
  shotView: number;
  serveRequested: boolean;
  /** A swing that has met no ball yet: when it was asked for, and how far back its player sees. */
  swing: { requested: RequestedShot; at: number; rewindMs: number } | null;
  lastSwingMs: number;
  lastReactionMs: number;
  lastSkipMs: number;
}

export interface Client {
  id: string;
  ws: WebSocket;
  name: string;
  lastActivity: number; // Date.now() of the last real user interaction
}

/** Millimetres (and mm/s, and milliradians) are plenty on the wire, for a third of the bytes. */
const round3 = (v: number) => Math.round(v * 1000) / 1000;
/** Finer for what the client's prediction starts from, so it stays within a millimetre of ours. */
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;
const roundVec3 = (v: Vec3): Vec3 => ({ x: round3(v.x), y: round3(v.y), z: round3(v.z) });

/** What a player can ask for, to check a client's `shot`. */
const REQUESTABLE: readonly unknown[] = ["drive", "lob", "drop"] satisfies RequestedShot[];
/** An empty Seat beside a seated human is filled with a Bot after this long (rooms with `autoFill`). */
export const AUTO_FILL_MS = 2500;

/** Where a seeded room's clock starts (ms). */
const SEEDED_START_MS = 1_000_000;
const IDLE_KICK_MS = 60_000;
const VOTE_TIMEOUT_MS = 30_000;
const REMATCH_TIMEOUT_MS = 45_000;
/** Who opens the Rematch vote, as its initiator. */
const CLUB_NAME = "MEUSS PADEL CLUB";
/** A player can skip a replay at most once per this many ms. */
const SKIP_REPLAY_COOLDOWN_MS = 1000;
/** Max inputs buffered per player (~133 ms at 60 Hz); older ones are dropped. */
const MAX_QUEUED_INPUTS = 8;
/** Longest backlog (ticks) the loop catches up on in one timer callback. */
const MAX_CATCHUP_STEPS = 5;
/** A queue longer than this is drained two inputs per tick. */
const DRAIN_THRESHOLD = 2;
/** Most step credit a human can bank (also the burst size after a stall). */
const MAX_STEP_CREDIT = 3;
/**
 * Inputs kept when a backlog arrives after a stall; the older surplus is dropped.
 * The client already predicted those steps and replays only inputs past `ack`,
 * so it snaps to the server position instead of the server lagging behind.
 */
export const INPUT_SURPLUS_KEEP = 3;
/**
 * Consecutive ticks without a queued input that count as a stall (100 ms): shorter gaps, such as
 * ordinary Wi-Fi jitter, are absorbed by draining two inputs per tick instead of dropping any.
 */
export const STALL_TICKS = 6;

/** A player's Heat after a Shot: a perfect Timing adds one, a hot Shot spends it all, an early or late one loses it. */
function heatAfter(heat: number, shot: ShotEvent): number {
  if (shot.hot || shot.timing !== "perfect") return 0;
  return Math.min(HEAT.max, heat + 1);
}

const TICKS_PER_SNAPSHOT = Math.max(1, Math.round(TICK_RATE / SNAPSHOT_RATE));

export class Room {
  private clients = new Map<string, Client>();
  private slots = new Map<Slot, PlayerSlot>();
  private tick = 0;
  private timer: NodeJS.Timeout | null = null;
  /**
   * Simulation clock (ms): advances exactly TICK_MS per step, so match timings follow the ticks.
   * Anchored at the wall clock so it keeps increasing across server restarts; a seeded room starts at
   * a fixed time, since rounding in the ticks' sums would otherwise depend on when it was created.
   */
  private clock: number;
  /** Recent ball states, so swings are judged against the ball the player saw. */
  private history = new BallHistory();
  /** Bumped whenever the ball's flight changes by fiat: a hit, a serve, a relaunch, a placement. */
  private hitSeq = 0;
  /** Events since the last snapshot, sent with the next one. */
  private pendingShots: ShotEvent[] = [];
  private pendingContacts: ContactEvent[] = [];
  private lastSetupId = -1;
  private warmupIdle = 0;
  private botCounter = 0;
  /** The last serve or rally hit: bots never swing at their own team's ball. */
  private lastShot: { team: Team; kind: ShotKind } | null = null;
  /** Bumped at every ball contact, for the Bots' forecast (with `hitSeq`). */
  private flightSeq = 0;
  /** The ball touched something in the last step. */
  private touched = false;
  /** What the ball has touched since the last hit. */
  private sinceHit = { bounces: 0, offWall: false };
  private bots = new BotBrain();
  private vote: {
    kind: "reset" | "rematch";
    accepted: Set<string>;
    startedAt: number;
    initiator: string;
  } | null = null;
  /** Statistics of the current match, and the match id they belong to. */
  private stats: MatchStatsTracker;
  private statsMatchId = -1;
  /** The match id whose end has been handled (stats frozen, Rematch vote opened). */
  private endedMatchId = -1;
  /**
   * The current point, for its replay: when it was served, its shots, and the score it is played
   * at. A new one starts at each serve set-up (`pointSetupId` is the set-up it belongs to).
   */
  private point: { startMs: number | null; shots: number; hot: boolean; golden: boolean } = {
    startMs: null,
    shots: 0,
    hot: false,
    golden: false,
  };
  private pointSetupId = -1;
  /** Bots toss no earlier than this: clients are showing the replay of a notable point until then. */
  private replayHoldUntil = 0;
  /** Spectators who asked to Take seat during a rally or a toss, oldest first: seated at the next point break. */
  private pendingSeats: string[] = [];
  private botLevel: BotLevel = "club";
  /** Since when a seated human has been short of players (clock, ms), for the auto-fill; null when not. */
  private shortSince: number | null = null;
  /** A human removed the Bots: no auto-fill until someone asks for one, or a new match. */
  private botsDeclined = false;

  private constructor(
    private physics: PhysicsWorld,
    private match: MatchEngine,
    /** Bot decisions and the warm-up ball: seeded, so a seeded room replays the same match. */
    private rng: Rng,
    /** Bots join a seated human by themselves. Off by default, so tests choose who plays. */
    private autoFill: boolean,
    startMs: number,
  ) {
    this.clock = startMs;
    this.stats = new MatchStatsTracker(startMs);
  }

  /** `seed` makes bot decisions reproducible (tests); the default is random. */
  static async create(opts: { seed?: number; autoFill?: boolean } = {}): Promise<Room> {
    const seed = opts.seed ?? Math.floor(Math.random() * 2 ** 32);
    const startMs = opts.seed === undefined ? Date.now() : SEEDED_START_MS;
    return new Room(await PhysicsWorld.create(), new MatchEngine(), mulberry32(seed), opts.autoFill ?? false, startMs);
  }

  start(): void {
    if (this.timer) return;
    // Drift-free: setInterval alone runs slower than TICK_MS, so run however
    // many ticks are due by the wall clock (capped so a stall cannot spiral).
    let last = performance.now();
    let acc = 0;
    this.timer = setInterval(() => {
      const now = performance.now();
      acc += now - last;
      last = now;
      let steps = Math.floor(acc / TICK_MS);
      acc -= steps * TICK_MS;
      if (steps > MAX_CATCHUP_STEPS) {
        steps = MAX_CATCHUP_STEPS;
        acc = 0;
      }
      for (let i = 0; i < steps; i++) this.step();
    }, TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The simulation clock (ms): the units of snapshot `serverTime` and of `InputMsg.view`. */
  get serverTime(): number {
    return this.clock;
  }

  /** The ball's flight was just set by fiat: a hit, a serve, a placement. */
  private newFlight(): void {
    this.hitSeq++;
    this.sinceHit = { bounces: 0, offWall: false };
  }

  /** Test only: the given team wins the set at once and the match ends. */
  debugEndMatch(winner: Team): void {
    this.match.debugEndMatch(winner);
  }

  /** Test and dev only: teleport the ball and give it a velocity. Counts as a new flight. */
  debugPlaceBall(pos: Vec3, vel: Vec3): void {
    this.physics.placeBall(pos, vel);
    this.newFlight();
  }

  addClient(client: Client): void {
    this.clients.set(client.id, client);
    // The spectator count is derived from the connected-client set, so any
    // connection change must rebroadcast the roster — even when no slot moves.
    this.broadcastRoster();
  }

  claimSlot(clientId: string, name: string): PlayerSlot | null {
    return this.fillSlot(clientId, name, false);
  }

  /** Spawn an AI bot into a free seat. Only a seated human may ask. */
  addBot(requesterId: string): boolean {
    if (!this.isSeated(requesterId)) return false;
    this.botsDeclined = false;
    return this.spawnBot();
  }

  /** Set how well every Bot plays. Only a seated human may ask. */
  setBotLevel(requesterId: string, level: BotLevel): boolean {
    if (!this.isSeated(requesterId) || !BOT_LEVELS.includes(level) || level === this.botLevel) return false;
    this.botLevel = level;
    this.broadcastRoster();
    return true;
  }

  /** Test and tools only: set the Bots' level without a human. */
  debugBotLevel(level: BotLevel): void {
    this.botLevel = level;
  }

  /** Fill the empty Seats with Bots once a human has been short of players for AUTO_FILL_MS. */
  private fillWithBots(now: number): void {
    const short = this.humanPlayerIds().length > 0 && this.slots.size < SLOT_ORDER.length;
    if (!this.autoFill || !short || this.botsDeclined || this.match.phase === "over") {
      this.shortSince = null;
      return;
    }
    this.shortSince ??= now;
    if (now - this.shortSince < AUTO_FILL_MS) return;
    while (this.spawnBot());
  }

  /** Test only: seat up to `n` bots without a human. */
  debugAddBots(n: number): void {
    for (let i = 0; i < n && this.spawnBot(); i++);
  }

  private spawnBot(): boolean {
    const used = new Set(
      [...this.slots.values()].filter((p) => p.isBot).map((p) => p.name),
    );
    const choices = BOT_NAMES.filter((n) => !used.has(`Bot ${n}`));
    this.botCounter++;
    const name = choices.length
      ? `Bot ${choices[Math.floor(Math.random() * choices.length)]!}`
      : `Bot ${this.botCounter}`;
    const ps = this.fillSlot(`bot-${this.botCounter}`, name, true);
    if (ps) console.log(`[bot] spawned ${ps.name} as ${ps.slot}`);
    return ps !== null;
  }

  /** Remove all AI bots. Only a seated human may ask. */
  clearBots(requesterId: string): boolean {
    if (!this.isSeated(requesterId)) return false;
    this.botsDeclined = true;
    let removed = false;
    for (const [slot, ps] of [...this.slots]) {
      if (ps.isBot) {
        this.slots.delete(slot);
        removed = true;
      }
    }
    if (removed) {
      this.syncMatchRoster();
      this.broadcastRoster();
    }
    return removed;
  }

  /** Whether this connection holds a seat (bots never count as requesters). */
  private isSeated(clientId: string): boolean {
    return this.seatOf(clientId) !== null;
  }

  /** Seat a player in `seat` (replacing whoever holds it), by default the first free seat. */
  private fillSlot(
    clientId: string,
    name: string,
    isBot: boolean,
    seat: Slot | undefined = SLOT_ORDER.find((s) => !this.slots.has(s)),
  ): PlayerSlot | null {
    // One seat per connection: a repeated claim (or a join after a take seat) keeps the seat held.
    const held = isBot ? null : this.seatOf(clientId);
    if (held) return held;
    if (!seat) return null;
    const team = TEAM_OF[seat];
    const ps: PlayerSlot = {
      clientId,
      name,
      slot: seat,
      team,
      side: this.match.sideOf(team),
      ...standing(this.homePosition(seat, this.match.sideOf(team))),
      heat: 0,
      yaw: this.match.sideOf(team) < 0 ? 0 : Math.PI,
      input: null,
      inputQueue: [],
      ack: undefined,
      stepCredit: 0,
      starvedTicks: 0,
      shotRequested: null,
      shotView: 0,
      serveRequested: false,
      swing: null,
      lastSwingMs: 0,
      isBot,
      serveReadyAt: 0,
      lastReactionMs: 0,
      lastSkipMs: 0,
    };
    this.slots.set(seat, ps);
    this.syncMatchRoster();
    this.broadcastRoster();
    // A human sitting into a finished match with no vote open gets the Rematch vote (bots-only ends open none).
    if (!isBot && this.match.phase === "over" && !this.vote) this.openRematchVote();
    return ps;
  }

  /**
   * A Spectator asks for a Seat: a free one first, else a Bot's (on the team with fewer humans).
   * Outside a rally they are seated at once; during one (or a toss) the request waits for the
   * point to end, and is dropped if no Seat is open by then. Returns whether the request was seated or queued.
   */
  takeSeat(clientId: string): boolean {
    if (!this.canTakeSeat(clientId)) return false;
    if (!this.seatingDeferred()) return this.seatTaker(clientId);
    if (!this.pendingSeats.includes(clientId)) this.pendingSeats.push(clientId);
    return true;
  }

  /** Whether `takeSeat` would seat or queue this connection. */
  canTakeSeat(clientId: string): boolean {
    return this.clients.has(clientId) && !this.seatOf(clientId) && this.seatOpen();
  }

  /** A seated player skips the replay for everyone (at most once a second each). */
  skipReplay(clientId: string): boolean {
    const ps = this.seatOf(clientId);
    if (!ps) return false;
    const now = Date.now();
    if (now - ps.lastSkipMs < SKIP_REPLAY_COOLDOWN_MS) return false;
    ps.lastSkipMs = now;
    this.sendAll(encode({ t: "replayskip" } satisfies ReplaySkipMsg));
    // Nobody is watching it any more: a Bot may serve.
    this.replayHoldUntil = Math.min(this.replayHoldUntil, this.clock + SERVE_PAUSE_MS);
    return true;
  }

  /** The Welcome for a connection: a player with their seat, or a spectator. */
  welcomeMessage(clientId: string, seatPending = false): WelcomeMsg {
    const ps = this.seatOf(clientId);
    return {
      t: "welcome",
      selfId: clientId,
      role: ps ? "player" : "spectator",
      slot: ps?.slot ?? null,
      team: ps?.team ?? null,
      court: { ...COURT },
      tickRate: TICK_RATE,
      snapshotRate: SNAPSHOT_RATE,
      ...(seatPending && { seatPending }),
    };
  }

  /** Whether a Spectator could take a Seat now: one is free or held by a Bot. */
  private seatOpen(): boolean {
    return SLOT_ORDER.some((s) => this.slots.get(s)?.isBot ?? true);
  }

  /** The seat a Spectator takes: a free one first, else a Bot's on the team with fewer humans. */
  private seatForTaker(): Slot | null {
    const free = SLOT_ORDER.find((s) => !this.slots.has(s));
    if (free) return free;
    const humans = (team: Team) =>
      [...this.slots.values()].filter((p) => p.team === team && !p.isBot).length;
    const botSeats = SLOT_ORDER.filter((s) => this.slots.get(s)?.isBot);
    // Stable sort: on a tie, seat order decides.
    return botSeats.sort((a, b) => humans(TEAM_OF[a]) - humans(TEAM_OF[b]))[0] ?? null;
  }

  /** Seat a Spectator now, replacing a Bot where it stands, and send them a player Welcome. */
  private seatTaker(clientId: string): boolean {
    const client = this.clients.get(clientId);
    if (!client || this.seatOf(clientId)) return false;
    const slot = this.seatForTaker();
    if (!slot) return false;
    const bot = this.slots.get(slot);
    const ps = this.fillSlot(clientId, client.name, false, slot)!;
    if (bot) {
      // Take over where the Bot stood: no teleport.
      Object.assign(ps, standing(bot.pos));
      ps.yaw = bot.yaw;
      console.log(`[seat] ${client.name} replaced ${bot.name} as ${slot}`);
    }
    // As on join: the Welcome, then the match and the vote, so the new player's HUD is current.
    try {
      if (client.ws.readyState === client.ws.OPEN) {
        client.ws.send(encode(this.welcomeMessage(clientId)));
        client.ws.send(encode(this.matchMessage()));
        client.ws.send(encode(this.voteMessage()));
      }
    } catch {
      /* ignore */
    }
    // A new human voter changes what the current vote needs.
    if (this.vote) this.broadcastVote();
    return true;
  }

  /** Whether a Take seat must wait: a rally, or a toss in the air (a swap would void the serve). */
  private seatingDeferred(): boolean {
    return this.match.phase === "rally" || this.match.tossElapsed(this.clock) !== null;
  }

  /** At a point break, seat the Spectators who asked during the rally, oldest first. */
  private seatPending(): void {
    const pending = this.pendingSeats;
    this.pendingSeats = [];
    for (const id of pending) this.seatTaker(id);
  }

  /** The seat a human connection holds (bots never match). */
  private seatOf(clientId: string): PlayerSlot | null {
    for (const ps of this.slots.values()) {
      if (ps.clientId === clientId && !ps.isBot) return ps;
    }
    return null;
  }

  removeClient(id: string): void {
    this.clients.delete(id);
    this.pendingSeats = this.pendingSeats.filter((p) => p !== id);
    let freed = false;
    for (const [slot, ps] of [...this.slots]) {
      if (ps.clientId === id) {
        this.slots.delete(slot);
        freed = true;
      }
    }
    // The last human left: the bots go too (no CPU spent on an empty court, no stale bots-only Final).
    if (freed && this.humanPlayerIds().length === 0) {
      for (const [slot, ps] of [...this.slots]) if (ps.isBot) this.slots.delete(slot);
      this.botsDeclined = false;
    }
    if (freed) this.syncMatchRoster();
    // Always rebroadcast: removing a spectator changes the count without
    // freeing a slot, and freeing a slot also changes it.
    this.broadcastRoster();
    // Drop them from any active vote and re-check / refresh it.
    if (this.vote) {
      this.vote.accepted.delete(id);
      this.tryPassVote();
      this.broadcastVote();
    }
  }

  handleInput(clientId: string, msg: InputMsg): void {
    if (!isValidInput(msg)) return;
    const input = cleanInput(msg);
    for (const ps of this.slots.values()) {
      if (ps.clientId === clientId) {
        ps.inputQueue.push(input);
        if (ps.inputQueue.length > MAX_QUEUED_INPUTS) ps.inputQueue.shift();
        if (input.shot !== null) {
          ps.shotRequested = input.shot;
          ps.shotView = input.view;
        }
        if (input.serve) ps.serveRequested = true;
        return;
      }
    }
  }

  get clientCount(): number {
    return this.clients.size;
  }

  /** The room at a glance for GET /status: humans seated, and the connections watching. */
  status(): { playing: number; watching: number } {
    const playing = this.humanPlayerIds().length;
    return { playing, watching: Math.max(0, this.clients.size - playing) };
  }

  matchMessage(): MatchMsg {
    const msg = this.match.toMessage();
    if (msg.phase === "over") msg.stats = this.currentStats().snapshot(this.clock);
    return msg;
  }

  voteMessage(): VoteMsg {
    const needed = this.humanPlayerIds().length;
    return this.vote
      ? {
          t: "vote",
          active: true,
          kind: this.vote.kind,
          initiator: this.vote.initiator,
          accepted: this.vote.accepted.size,
          needed,
        }
      : { t: "vote", active: false, kind: "reset", initiator: "", accepted: 0, needed };
  }

  markActivity(id: string): void {
    const c = this.clients.get(id);
    if (c) c.lastActivity = Date.now();
  }

  /** Broadcast an emote reaction from a player (rate-limited). */
  react(clientId: string, id: string): void {
    if (!REACTIONS.includes(id as (typeof REACTIONS)[number])) return;
    const ps = [...this.slots.values()].find((p) => p.clientId === clientId);
    if (!ps) return; // only players (with an avatar) can react
    const now = Date.now();
    if (now - ps.lastReactionMs < 800) return;
    ps.lastReactionMs = now;
    this.sendAll(encode({ t: "reaction", slot: ps.slot, id } satisfies ReactionMsg));
  }

  /** Human (non-bot) players — the only ones who vote. */
  private humanPlayerIds(): string[] {
    return [...this.slots.values()].filter((p) => !p.isBot).map((p) => p.clientId);
  }

  requestResetVote(id: string): void {
    if (!this.humanPlayerIds().includes(id)) return;
    if (!this.vote) {
      this.vote = {
        kind: "reset",
        accepted: new Set([id]),
        startedAt: Date.now(),
        initiator: this.clients.get(id)?.name ?? "Player",
      };
    } else {
      this.vote.accepted.add(id);
    }
    this.tryPassVote();
    this.broadcastVote();
  }

  declineVote(id: string): void {
    if (this.vote && this.humanPlayerIds().includes(id)) {
      this.vote = null;
      this.broadcastVote();
    }
  }

  private tryPassVote(): void {
    if (!this.vote) return;
    const needed = this.humanPlayerIds();
    if (needed.length > 0 && needed.every((pid) => this.vote!.accepted.has(pid))) {
      this.vote = null;
      this.botsDeclined = false;
      this.match.resetMatch(this.clock);
      this.broadcastMatch();
    }
  }

  private broadcastVote(): void {
    this.sendAll(encode(this.voteMessage()));
  }

  /** The match ended: open the Rematch vote for the seated humans (replacing any reset vote). */
  private openRematchVote(): void {
    if (this.humanPlayerIds().length === 0) return; // nobody to vote
    this.vote = { kind: "rematch", accepted: new Set(), startedAt: Date.now(), initiator: CLUB_NAME };
    this.broadcastVote();
  }

  /** This match's stats tracker: a fresh one whenever a new match has started. */
  private currentStats(): MatchStatsTracker {
    const id = this.match.currentMatchId;
    if (id !== this.statsMatchId) {
      this.statsMatchId = id;
      this.stats = new MatchStatsTracker(this.clock);
    }
    return this.stats;
  }

  /** After the match engine has run: count the point just won, and handle the end of a match. */
  private trackMatch(): void {
    const stats = this.currentStats();
    const winner = this.match.takePointWinner();
    if (winner) {
      stats.point(winner);
      this.holdForReplay();
    }
    const id = this.match.currentMatchId;
    if (this.match.phase === "over" && this.endedMatchId !== id) {
      this.endedMatchId = id;
      stats.finish(this.clock);
      this.openRematchVote();
    }
  }

  /**
   * A point was won: if clients will replay it (the same rules as their director), hold Bots'
   * tosses until that replay is over. Humans can still cut it short by tossing.
   */
  private holdForReplay(): void {
    const { shots, hot, startMs, golden } = this.point;
    const matchPoint = this.match.phase === "over";
    if (isNotable({ shots, tag: this.match.lastPointTag, hot, goldenPoint: golden, matchPoint })) {
      this.replayHoldUntil = this.clock + replayLengthMs(startMs, this.clock);
    }
  }

  /**
   * A serve was just set up (a new point, a second serve, a let, or a new server): start a fresh
   * point, so a point with no serve struck (a double missed toss) never reads the last one's shots.
   */
  private trackPointSetup(): void {
    if (this.match.phase !== "serve" || this.match.currentSetupId === this.pointSetupId) return;
    this.pointSetupId = this.match.currentSetupId;
    const m = this.match.toMessage(); // the score this point is played at
    this.point = { startMs: null, shots: 0, hot: false, golden: !m.tiebreak && m.pointA === "40" && m.pointB === "40" };
  }

  /** Report a Shot in the next snapshot, and count it in the point and the match stats (unless warming up). */
  private recordShot(ps: PlayerSlot, shot: ShotEvent): void {
    this.pendingShots.push(shot);
    ps.heat = heatAfter(ps.heat, shot);
    if (this.match.phase === "warmup") return;
    if (shot.kind === "serve") this.point.startMs = this.clock;
    this.point.shots++;
    this.point.hot = shot.hot;
    this.currentStats().shot(ps.team, shot);
  }

  /** Per-tick session upkeep: vote timeout and idle auto-kick. */
  private maintainSession(): void {
    const now = Date.now();
    const timeout = this.vote?.kind === "rematch" ? REMATCH_TIMEOUT_MS : VOTE_TIMEOUT_MS;
    if (this.vote && now - this.vote.startedAt > timeout) {
      this.vote = null;
      this.broadcastVote();
    }
    const idle = [...this.clients.values()].filter(
      (c) => now - c.lastActivity > IDLE_KICK_MS,
    );
    for (const c of idle) this.kick(c, "Kicked for inactivity");
  }

  private kick(c: Client, reason: string): void {
    try {
      if (c.ws.readyState === c.ws.OPEN) {
        c.ws.send(encode({ t: "kicked", reason } satisfies KickedMsg));
      }
    } catch {
      /* ignore */
    }
    this.removeClient(c.id);
    try {
      c.ws.close();
    } catch {
      /* ignore */
    }
  }

  private syncMatchRoster(): void {
    this.match.setRoster(
      [...this.slots.values()].map((p) => ({ slot: p.slot, team: p.team })),
      this.clock,
    );
  }

  private homePosition(slot: Slot, side: -1 | 1): { x: number; z: number } {
    const x = slot.endsWith("1") ? -2.5 : 2.5;
    return { x, z: side * COURT.length * 0.25 };
  }

  // ── Loop ───────────────────────────────────────────────────────────────────

  /** Advance the room by one fixed tick (called by the loop; public for tests). */
  step(): void {
    const now = this.clock;
    this.clock += TICK_MS;
    this.trackPointSetup(); // a set-up between ticks (a roster change, a reset vote)
    // Take seat requests made during a rally or a toss wait for the point to end.
    if (this.pendingSeats.length > 0 && !this.seatingDeferred()) this.seatPending();
    this.fillWithBots(now);
    // Keep each player's defended side in sync with the match (handles swaps).
    for (const ps of this.slots.values()) ps.side = this.match.sideOf(ps.team);

    this.bots.update(
      {
        seats: [...this.slots.values()],
        ball: this.physics.ballMotion(),
        flightSeq: this.flightSeq,
        ...this.sinceHit,
        hitSeq: this.hitSeq,
        lastShot: this.lastShot,
        level: this.botLevel,
        match: this.match,
        rng: this.rng,
        strikeServe: (ps, at, aimPoint) => this.strikeServe(ps, at, aimPoint),
        serveNotBefore: this.replayHoldUntil,
      },
      now,
    );
    this.integratePlayers();
    // After integration, so a strike uses the aim of the input applied this tick.
    this.handleServeRequests(now);
    if (this.match.phase === "rally" || this.match.phase === "warmup") {
      this.resolveSwings(now);
    }

    const contacts = this.physics.step();
    // The physics reports a contact a tick before the ball has turned: the new flight starts after that.
    if (this.touched) this.flightSeq++;
    this.touched = contacts.length > 0;
    for (const c of contacts) {
      if (c.kind === "floor") this.sinceHit.bounces++;
      else if (c.kind !== "net") this.sinceHit.offWall = true;
    }
    for (const c of contacts) {
      this.pendingContacts.push({ surface: contactSurface(c), pos: c.pos, speed: c.speed });
    }
    const action = this.match.tick(
      now,
      this.physics.ballPosition(),
      this.physics.ballSpeed(),
      contacts,
    );
    if (action.hold) this.holdBall(action.hold);
    this.trackPointSetup(); // a set-up by the engine this tick
    this.trackMatch();
    if (this.match.phase === "warmup") this.warmupBall(now);
    this.placeServeAvatars();
    // The ball as it is at the end of this tick: the state the snapshot shows at `clock`.
    this.history.push({ time: this.clock, ...this.physics.ballState(), hitSeq: this.hitSeq });

    this.tick++;
    // Match first: a snapshot on an ends-swap tick must be read with the new sides.
    if (this.match.consumeDirty()) this.broadcastMatch();
    if (this.tick % TICKS_PER_SNAPSHOT === 0) this.broadcastSnapshot();
    if (this.tick % 15 === 0) this.maintainSession(); // ~4×/s
  }

  /**
   * Space starts the server's toss; a click while it is in the air strikes it. The strike
   * is timed at the moment the player saw (their `view`), not when the click arrived.
   */
  private handleServeRequests(now: number): void {
    const serving = this.match.phase === "serve";
    const server = this.match.currentServer;
    for (const ps of this.slots.values()) {
      if (ps.isBot || ps.slot !== server) {
        ps.serveRequested = false;
        // A receiver's click before the serve must not swing at it on the strike tick.
        if (serving) ps.shotRequested = null;
        continue;
      }
      if (ps.serveRequested) {
        ps.serveRequested = false;
        // A click from before the toss must not strike it at once.
        if (this.match.startToss(ps.slot, now)) ps.shotRequested = null;
      }
      if (ps.shotRequested && this.match.tossElapsed(now) !== null) {
        ps.shotRequested = null;
        const strikeTime = now - clamp(now - ps.shotView, 0, LAG.maxRewindMs);
        this.strikeServe(ps, strikeTime, this.targetOf(ps));
      }
    }
  }

  /** The ground point the player is pointing at (the middle of the far half before their first input). */
  private targetOf(ps: PlayerSlot): Vec2 {
    return ps.input?.target ?? { x: 0, z: -ps.side * COURT.length * 0.25 };
  }

  /** `strikeTime` is when the strike happened: rewound for humans, the present for bots. */
  private strikeServe(ps: PlayerSlot, strikeTime: number, aimPoint: Vec2): void {
    const struck = this.match.strikeServe(ps.slot, strikeTime, aimPoint);
    if (!struck) return;
    this.physics.placeBall(struck.from, launchServe(struck.from, struck.landing));
    this.newFlight();
    this.lastShot = { team: ps.team, kind: "serve" };
    this.recordShot(ps, {
      slot: ps.slot,
      kind: "serve",
      timing: struck.timing,
      pos: this.physics.ballPosition(),
      speed: this.physics.ballSpeed(),
      hot: false,
    });
  }

  private integratePlayers(): void {
    const server = this.match.currentServer;
    for (const ps of this.slots.values()) {
      // Humans consume one queued input per tick (two when the queue has
      // backed up) and do NOT move when it is empty. Each input is exactly one
      // stepPlayer call, so the client can replay the same steps. Bots write
      // `ps.input` directly every tick.
      const locked = this.match.phase === "serve" && ps.slot === server;
      if (ps.isBot) {
        this.applyMove(ps, ps.input, locked);
      } else {
        // Token bucket: +1 credit per tick (capped), -1 per consumed input, so a
        // client flooding inputs cannot sustain more than one step per tick.
        ps.stepCredit = Math.min(MAX_STEP_CREDIT, ps.stepCredit + 1);
        // After a stall the backlog is stale: keep only the newest few inputs.
        if (ps.starvedTicks >= STALL_TICKS && ps.inputQueue.length > INPUT_SURPLUS_KEEP) {
          ps.inputQueue.splice(0, ps.inputQueue.length - INPUT_SURPLUS_KEEP);
        }
        let consumed = false;
        for (let k = 0; k < 2 && ps.stepCredit >= 1; k++) {
          if (k === 1 && ps.inputQueue.length <= DRAIN_THRESHOLD) break;
          const next = ps.inputQueue.shift();
          if (!next) break;
          ps.stepCredit -= 1;
          consumed = true;
          ps.input = next;
          ps.ack = next.seq;
          this.applyMove(ps, next, locked);
        }
        ps.starvedTicks = consumed ? 0 : ps.starvedTicks + 1;
        // A late input is only late: wait for it as we are, so the client's prediction still holds.
        // In a stall nobody is steering: brake.
        if (ps.starvedTicks >= STALL_TICKS) this.applyMove(ps, null, locked);
      }
      const aim = ps.input?.aim;
      if (aim && (aim.x !== 0 || aim.z !== 0)) ps.yaw = Math.atan2(aim.x, aim.z);
    }
  }

  /** One movement step under `input` (null: hands off). The serving player is locked at the serve spot until they serve. */
  private applyMove(ps: PlayerSlot, input: InputMsg | null, locked: boolean): void {
    const next = locked
      ? holdPlayer(ps, TICK_DT)
      : stepPlayer(ps, input?.move ?? { x: 0, z: 0 }, ps.side, TICK_DT, input?.dash === true);
    Object.assign(ps, next);
  }

  /**
   * Resolve the swings under way, each judged against the ball as the player saw it: rewound
   * to their `view` (at most LAG.maxRewindMs; bots see the present). A swing at a ball that
   * someone has hit since that moment misses. Reach, Smash height and Timing come from the
   * seen ball; the new velocity goes onto the live one.
   *
   * A swing that finds nothing in reach stays live for SWING.liveMs, so a click just before the
   * ball arrives still meets it. Its Timing is the click's, so it is as early as it was.
   */
  private resolveSwings(now: number): void {
    const inRally = this.match.phase === "rally";
    for (const ps of this.slots.values()) {
      if (ps.shotRequested !== null) {
        const requested = ps.shotRequested;
        ps.shotRequested = null;
        if (now - ps.lastSwingMs >= SWING.cooldownMs) {
          ps.lastSwingMs = now;
          ps.swing = { requested, at: now, rewindMs: ps.isBot ? 0 : clamp(now - ps.shotView, 0, LAG.maxRewindMs) };
        }
      }
      const swing = ps.swing;
      if (!swing) continue;
      const elapsedMs = now - swing.at;
      if (elapsedMs > SWING.liveMs) {
        ps.swing = null;
        continue;
      }

      const live = this.physics.ballState();
      const present: BallSample = { time: now, ...live, hitSeq: this.hitSeq };
      const seen = swing.rewindMs > 0 ? (this.history.at(now - swing.rewindMs) ?? present) : present;
      if (seen.hitSeq !== present.hitSeq) {
        ps.swing = null;
        continue;
      }

      const racket = { x: ps.pos.x, y: PLAYER.racketHeight, z: ps.pos.z };
      if (!swingConnects(racket.x, racket.y, racket.z, seen.pos, PLAYER.reach + BALL.radius)) continue;
      ps.swing = null;

      // A ball reached across the net is struck at it.
      const ownSide = Math.sign(seen.pos.z) === ps.side;
      const kind = resolveKind(swing.requested, seen.pos.y, ownSide ? Math.abs(seen.pos.z) : 0);
      // In a rally, only a legal hit actually moves the ball (an illegal one —
      // hitting your own serve, or a double touch — must not).
      if (inRally && !this.match.hit(ps.slot, ps.team, now, kind)) continue;

      const rel = { x: seen.pos.x - racket.x, y: seen.pos.y - racket.y, z: seen.pos.z - racket.z };
      const tClosest = timeToClosest(rel, seen.vel) + elapsedMs / 1000;
      const hot = ps.heat >= HEAT.max && (kind === "drive" || kind === "smash");
      const { vel, spin, bounce } = launchShot(kind, live.pos, this.targetOf(ps), ps.side, tClosest, hot);
      this.physics.strikeBall(vel, spin, bounce);
      this.newFlight();
      if (inRally) this.lastShot = { team: ps.team, kind };
      this.recordShot(ps, {
        slot: ps.slot,
        kind,
        timing: judgeTiming(tClosest),
        pos: live.pos,
        speed: Math.hypot(vel.x, vel.y, vel.z),
        hot,
      });
    }
  }

  /** Put the server, the receiver and their partners in place when a point is set up (Bots have walked
   *  there; whoever is close enough stays put), and keep the server pinned at the serve spot while awaiting the serve. */
  private placeServeAvatars(): void {
    if (this.match.phase !== "serve") return;
    if (this.match.currentSetupId !== this.lastSetupId) {
      this.lastSetupId = this.match.currentSetupId;
      for (const stand of [this.match.receiverStand(), this.match.partnerStand(), this.match.receiverPartnerStand()]) {
        const ps = stand && this.slots.get(stand.slot);
        if (ps && Math.hypot(ps.pos.x - stand.x, ps.pos.z - stand.z) > SERVE.standSlackM) Object.assign(ps, { ...standing(stand), dashCd: ps.dashCd });
      }
    }
    const s = this.match.serverStand();
    if (s) {
      const ps = this.slots.get(s.slot);
      if (ps) {
        ps.pos = { x: s.x, z: s.z };
        ps.yaw = ps.side < 0 ? 0 : Math.PI;
      }
    }
  }

  /**
   * Hold the ball where the match wants it. A jump of more than LAG.teleportM is a teleport:
   * it starts a new flight, so a rewound swing can't hit a position lerped across it.
   */
  private holdBall(pos: Vec3): void {
    const p = this.physics.ballPosition();
    if (Math.hypot(pos.x - p.x, pos.y - p.y, pos.z - p.z) > LAG.teleportM) this.newFlight();
    this.physics.holdBall(pos);
  }

  /** Keep a ball in play during warm-up so solo players can knock about. */
  private warmupBall(now: number): void {
    const p = this.physics.ballPosition();
    const resting = this.physics.ballSpeed() < 0.6 && p.y < BALL.radius + 0.05;
    this.warmupIdle = resting ? this.warmupIdle + 1 : 0;
    if (this.warmupIdle >= 90) {
      this.warmupIdle = 0;
      this.newFlight();
      const from = { x: 0, y: 3, z: 0 };
      const to = { x: (this.rng() - 0.5) * 6, y: BALL.radius, z: (this.rng() - 0.5) * 12 };
      this.physics.placeBall(from, velocityTo(from, to, 1.1));
    }
  }

  // ── Broadcasting ─────────────────────────────────────────────────────────────

  private buildPlayerStates(): PlayerState[] {
    const out: PlayerState[] = [];
    for (const ps of this.slots.values()) {
      out.push({
        slot: ps.slot,
        pos: { x: round4(ps.pos.x), y: 0, z: round4(ps.pos.z) },
        yaw: round3(ps.yaw),
        vel: { x: round4(ps.vel.x), z: round4(ps.vel.z) },
        // Whole: a rounded timer would end a tick early or late in the client's prediction.
        dash: ps.dash,
        dashCd: ps.dashCd,
        heat: ps.heat,
        ...(ps.ack !== undefined && { ack: ps.ack }),
      });
    }
    return out;
  }

  private broadcastSnapshot(): void {
    const shots = this.pendingShots;
    const contacts = this.pendingContacts;
    this.pendingShots = [];
    this.pendingContacts = [];
    if (this.clients.size === 0) return;
    const ball = this.physics.ballState();
    const snapshot: SnapshotMsg = {
      t: "snapshot",
      tick: this.tick,
      serverTime: round3(this.clock),
      ball: { pos: roundVec3(ball.pos), vel: roundVec3(ball.vel) },
      players: this.buildPlayerStates(),
      ...(shots.length > 0 && { shots: shots.map((s) => ({ ...s, pos: roundVec3(s.pos), speed: round3(s.speed) })) }),
      ...(contacts.length > 0 && { contacts: contacts.map((c) => ({ ...c, pos: roundVec3(c.pos), speed: round3(c.speed) })) }),
    };
    this.sendAll(encode(snapshot));
  }

  private broadcastMatch(): void {
    this.sendAll(encode(this.matchMessage()));
  }

  /** Public so a fresh connection can be sent the roster again once its Welcome is out. */
  broadcastRoster(): void {
    const players: PlayerInfo[] = [];
    let humanPlayers = 0;
    for (const ps of this.slots.values()) {
      players.push({ id: ps.clientId, name: ps.name, slot: ps.slot, team: ps.team, isBot: ps.isBot });
      if (!ps.isBot) humanPlayers++;
    }
    const roster: RosterMsg = {
      t: "roster",
      players,
      // Spectators are connected humans not occupying a player slot.
      spectatorCount: Math.max(0, this.clients.size - humanPlayers),
      seatOpen: this.seatOpen(),
      botLevel: this.botLevel,
    };
    this.sendAll(encode(roster));
  }

  private sendAll(data: string): void {
    for (const c of this.clients.values()) {
      if (c.ws.readyState === c.ws.OPEN) c.ws.send(data);
    }
  }
}
