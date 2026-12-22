/**
 * Bot decisions: how a pair of Bots plays padel. The room calls `BotBrain.update` once per tick,
 * before integrating movement; a Bot writes its `input` and `shotRequested` exactly as a human's
 * inputs would arrive, and the room resolves them like any other swing.
 *
 * On each opponents' Shot, once its reaction time has passed, a team looks along the ball's
 * forecast and picks who meets it and where: a volley near the net, a Smash under a high ball,
 * after the bounce, or after the back glass when it is deep. The other player covers. Between
 * Shots the pair moves together: up to the net behind a good Lob or from the front court, back when lobbed.
 * What separates the levels (`BOT_SKILL`) is reading, legs, Timing and ideas, never the rules.
 */
import {
  BALL,
  BOT,
  BOT_SKILL,
  COURT,
  DASH,
  HEAT,
  PLAYER,
  SHOT,
  forecast,
  laneX,
  swingConnects,
  timeToClosest,
  tossApex,
  type BallMotion,
  type BotLevel,
  type BotSkill,
  type FlightSample,
  type InputMsg,
  type Motion,
  type RequestedShot,
  type ShotKind,
  type Slot,
  type Team,
  type Vec2,
  type Vec3,
} from "@padel/shared";
import type { MatchEngine } from "./match.js";
import type { Rng } from "./rng.js";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);

/** The part of a seated player that bot decisions read and write. */
export interface BotSeat extends Motion {
  readonly slot: Slot;
  readonly team: Team;
  side: -1 | 1;
  isBot: boolean;
  input: InputMsg | null;
  shotRequested: RequestedShot | null;
  serveReadyAt: number;
  /** Consecutive perfect Timings, 0 to HEAT.max. */
  heat: number;
}

/** What the bots see of the room this tick. */
export interface BotContext<S extends BotSeat> {
  /** Every seated player (humans too), in seat order. */
  seats: readonly S[];
  ball: BallMotion;
  /** Changes whenever the ball's flight does: a hit, a bounce, a wall, a placement. */
  flightSeq: number;
  /** Since the last hit: floor bounces, and whether the cage was touched. */
  bounces: number;
  offWall: boolean;
  /** Changes with each hit (or other flight set by fiat). */
  hitSeq: number;
  /** The last Shot of the rally: bots never swing at their own team's ball. */
  lastShot: { team: Team; kind: ShotKind } | null;
  match: Pick<MatchEngine, "phase" | "currentServer" | "tossElapsed" | "startToss" | "serviceBox" | "partnerStand" | "nextStands" | "pauseLeft">;
  level: BotLevel;
  /** Seeded, so a seeded room replays the same match. */
  rng: Rng;
  /** Strike the toss now, aimed at a ground point. */
  strikeServe(seat: S, now: number, aimPoint: Vec2): void;
  /** No Bot tosses before this time: the replay of a notable point is still showing. */
  serveNotBefore: number;
}

/** Where and when one player would meet the ball. */
export interface Meeting {
  /** Seconds from the start of the forecast. */
  t: number;
  ball: Vec3;
  /** 0 = in plenty of time, 1 = at full stretch. */
  stretch: number;
  /** Only a dash gets there. */
  needsDash: boolean;
  value: number;
}

/** A team's answer to the Shot coming at it. */
interface Plan {
  slot: Slot;
  meeting: Meeting;
  /** When the ball is met (simulation clock, ms). */
  at: number;
  /** Where to stand for it. */
  stand: Vec2;
}

interface TeamMind {
  plan: Plan | null;
  /** The pair's place: up at the net, or back near the glass. */
  up: boolean;
  /** When the team reads the latest opponents' Shot. */
  readsAt: number;
  /** The planned swing's point as a time to closest (s): 0 is perfect. Rolled once per Shot. */
  swingAt: number;
  /** It has swung at this Shot. */
  swung: boolean;
}

/** The part of a player `meetBall` needs. */
export type Runner = Pick<Motion, "pos" | "dashCd"> & { side: -1 | 1 };

/** A Bot's breath (ms) before its toss, once the serve is set up or a replay is skipped. */
export const SERVE_PAUSE_MS = 700;
/** Seconds a run takes on top of distance over speed: getting going and settling. */
const RUN_OVERHEAD_S = 0.12;
/** Metres a dash gains over running for the same time. */
const DASH_GAIN_M = (DASH.speed - PLAYER.speed) * DASH.durationS;
/** Between points: the slowest walk (share of full speed), and how early (s) to be in place. */
const WALK = 0.3;
const SETTLE_S = 0.4;
/** Share of the reach a Bot counts on. */
const SURE_REACH = 0.85;

/**
 * The best place along the forecast for `who` to meet the ball from `elapsed` seconds on, or null
 * if none can be reached. `serve`: the ball must bounce first.
 */
export function meetBall(
  who: Runner,
  path: readonly FlightSample[],
  elapsed: number,
  skill: Pick<BotSkill, "speed" | "dashes">,
  serve: boolean,
): Meeting | null {
  let best: Meeting | null = null;
  const speed = PLAYER.speed * skill.speed;
  for (let i = 0; i < path.length; i += 2) {
    const s = path[i]!;
    const depth = s.pos.z * who.side;
    if (s.t <= elapsed || depth < 0.3 || (serve && s.bounces === 0) || s.bounces > 1) continue;
    const y = s.pos.y;
    const reach = Math.sqrt(Math.max(0, (PLAYER.reach * SURE_REACH) ** 2 - (y - PLAYER.racketHeight) ** 2));
    if (y < 0.2 || reach < 0.4) continue;
    const run = Math.max(0, dist(who.pos, s.pos) - Math.min(BOT.sideStep, reach));
    const time = s.t - elapsed;
    const can = Math.max(0, time - RUN_OVERHEAD_S) * speed;
    const spare = Math.max(0, reach - BOT.sideStep);
    let short = run - can;
    const needsDash = short > spare;
    if (needsDash) {
      if (!skill.dashes || who.dashCd > 0) continue;
      short -= DASH_GAIN_M;
      if (short > spare) continue;
    }
    const stretch = short <= 0 ? 0 : clamp(short / Math.max(0.2, spare), 0, 1);

    let value = -0.25 * s.t - stretch - (needsDash ? 0.7 : 0);
    // Waist high is easiest; digging one off the floor is not.
    value -= y < 0.7 ? (0.7 - y) * 1.6 : 0;
    if (y > SHOT.smashHeight + 0.05 && depth < SHOT.smashMaxDistM - 0.3) value += 1.4 + 0.5 * Math.min(1, y - SHOT.smashHeight);
    else if (y > 1.5) value -= (y - 1.5) * 0.8;
    if (s.bounces === 0) value += depth < 4.5 ? 0.6 : -0.9;
    // Off the back glass the ball sits up, and there is time.
    else if (s.offWall) value += 0.8;
    else if (depth > 7.8) value -= 0.5;
    if (!best || value > best.value) best = { t: s.t, ball: s.pos, stretch, needsDash, value };
  }
  return best;
}

export class BotBrain {
  private path: FlightSample[] = [];
  private pathAt = 0;
  private flightSeq = -1;
  private hitSeq = -1;
  private minds: Record<Team, TeamMind> = { A: newMind(), B: newMind() };
  /** Between points: where everyone starts the next one. */
  private next: ReturnType<MatchEngine["nextStands"]> = [];
  /** This toss's strike time (s after it starts): rolled once per toss. */
  private strikeAt: number | null = null;

  update<S extends BotSeat>(ctx: BotContext<S>, now: number): void {
    if (!ctx.seats.some((p) => p.isBot)) return;
    const skills = { A: this.skillOf(ctx, "A"), B: this.skillOf(ctx, "B") };
    const phase = ctx.match.phase;
    this.next = ctx.match.nextStands();
    if (phase === "rally") this.follow(ctx, now, skills);
    else for (const team of ["A", "B"] as const) this.minds[team] = newMind();
    if (phase !== "serve") {
      this.strikeAt = null;
      // Each serve gets its own pause, even from the Bot that served the last one.
      for (const ps of ctx.seats) ps.serveReadyAt = 0;
    }

    for (const ps of ctx.seats) {
      if (!ps.isBot) continue;
      const mind = this.minds[ps.team];
      const skill = skills[ps.team];
      const plan = mind.plan?.slot === ps.slot ? mind.plan : null;
      const input = this.moveFor(ctx, ps, mind, plan, now, skill);
      ps.input = input;
      if (plan && phase === "rally" && !mind.swung) this.swing(ctx, ps, mind, plan, input, now, skill);
      if (phase === "serve") this.serve(ctx, ps, now, skill);
    }
  }

  /** The room's level, except that a rookie Bot beside a human plays club: a first-timer needs a partner. */
  private skillOf<S extends BotSeat>(ctx: BotContext<S>, team: Team): BotSkill {
    const besideHuman = ctx.seats.some((p) => p.team === team && !p.isBot);
    return BOT_SKILL[ctx.level === "rookie" && besideHuman ? "club" : ctx.level];
  }

  /** Keep the forecast and each team's plan up with the ball. */
  private follow<S extends BotSeat>(ctx: BotContext<S>, now: number, skills: Record<Team, BotSkill>): void {
    const newHit = ctx.hitSeq !== this.hitSeq;
    const newFlight = newHit || ctx.flightSeq !== this.flightSeq;
    if (newFlight) {
      this.path = forecast(ctx.ball, 3.5, ctx.bounces, ctx.offWall);
      this.pathAt = now;
      this.flightSeq = ctx.flightSeq;
      this.hitSeq = ctx.hitSeq;
    }
    const hitter = ctx.lastShot?.team ?? null;
    for (const team of ["A", "B"] as const) {
      const mind = this.minds[team];
      const skill = skills[team];
      if (newHit) {
        mind.plan = null;
        mind.swung = false;
        mind.readsAt = now + skill.reactionS * 1000 * (0.8 + 0.4 * ctx.rng());
        mind.swingAt = NaN;
        if (hitter === team) this.moveUp(ctx, team, mind, skill);
      }
      if (hitter === team || now < mind.readsAt || mind.swung) continue;
      const missed = mind.plan !== null && now > mind.plan.at + 250;
      if (newFlight || missed || Number.isNaN(mind.swingAt)) this.makePlan(ctx, team, mind, now, skill);
    }
  }

  /** After our own Shot: earn the net with it, or stay back. */
  private moveUp<S extends BotSeat>(ctx: BotContext<S>, team: Team, mind: TeamMind, skill: BotSkill): void {
    const { kind } = ctx.lastShot!;
    const depth = Math.abs(ctx.ball.pos.z);
    const landing = this.path.find((s) => s.bounces > 0)?.pos ?? null;
    const deep = landing !== null && Math.abs(landing.z) > 6;
    const earned = kind === "serve" || kind === "drop" || (kind === "lob" && deep) || depth < 5.2;
    // A deep Drive at a pair already back is worth following in, now and then.
    const foes = ctx.seats.filter((p) => p.team !== team);
    const pinned = kind === "drive" && deep && foes.every((p) => Math.abs(p.pos.z) > BOT.oppDeepZ);
    mind.up = ctx.rng() < skill.netChance * (earned ? 1 : pinned ? BOT.followIn : 0);
  }

  private makePlan<S extends BotSeat>(ctx: BotContext<S>, team: Team, mind: TeamMind, now: number, skill: BotSkill): void {
    const elapsed = (now - this.pathAt) / 1000;
    const serve = ctx.lastShot?.kind === "serve";
    // Lobbed: the pair goes back together.
    const landing = this.path.find((s) => s.bounces > 0)?.pos;
    if (landing && ctx.lastShot?.kind === "lob" && Math.abs(landing.z) > 5) mind.up = false;
    const before = mind.plan?.slot;
    let pick: { ps: S; meeting: Meeting; score: number } | null = null;
    for (const ps of ctx.seats) {
      if (ps.team !== team) continue;
      const legs = ps.isBot ? skill : { speed: 1, dashes: false };
      const meeting = meetBall(ps, this.path, elapsed, legs, serve);
      if (!meeting) continue;
      // My side of the court, my ball; and no changing minds halfway.
      const mine = meeting.ball.x * laneX(ps.slot, ps.side) > 0 ? 0.5 : 0;
      const score = meeting.value + mine + (ps.slot === before ? 0.6 : 0) + (ps.isBot ? 0 : 0.3);
      if (!pick || score > pick.score) pick = { ps, meeting, score };
    }
    if (Number.isNaN(mind.swingAt)) mind.swingAt = gaussian(ctx.rng);
    if (!pick) {
      mind.plan = null;
      return;
    }
    const { ps, meeting } = pick;
    const from = ps.pos.x <= meeting.ball.x ? -1 : 1;
    let x = meeting.ball.x + from * BOT.sideStep;
    // No room between the ball and the side wall: take it from the other side.
    if (Math.abs(x) > COURT.width / 2 - 0.6) x = meeting.ball.x - from * BOT.sideStep;
    mind.plan = {
      slot: ps.slot,
      meeting,
      at: this.pathAt + meeting.t * 1000,
      stand: { x, z: meeting.ball.z },
    };
  }

  private moveFor<S extends BotSeat>(
    ctx: BotContext<S>,
    ps: S,
    mind: TeamMind,
    plan: Plan | null,
    now: number,
    skill: BotSkill,
  ): InputMsg {
    const s = ps.side;
    const next = this.next.find((n) => n.slot === ps.slot);
    const to = plan ? plan.stand : (next ?? this.post(ctx, ps, mind));
    const dx = to.x - ps.pos.x;
    const dz = to.z - ps.pos.z;
    // Full pace until close, then ease in.
    const ease = Math.min(1, Math.hypot(dx, dz) * 2);
    let pace = ease * skill.speed * (plan ? 1 : 0.85);
    // Between points: a walk, or as much of a jog as it takes to be there for the serve.
    if (next) {
      const inTime = Math.hypot(dx, dz) / Math.max(0.2, ctx.match.pauseLeft(now) - SETTLE_S) / PLAYER.speed;
      pace = ease * clamp(inTime, WALK, 1);
    }
    const len = Math.hypot(dx, dz) || 1;
    const dash = plan?.meeting.needsDash === true && ps.dashCd === 0 && len > 1.2;
    return {
      t: "input",
      seq: 0,
      ts: now,
      move: { x: (dx / len) * pace * s, z: (-dz / len) * pace * s },
      aim: faceBall(ps, ctx.ball.pos),
      target: { x: 0, z: (-s * COURT.length) / 4 },
      shot: null,
      dash,
      view: now, // bots see the present
      serve: false,
    };
  }

  /** Where a player without the ball belongs. */
  private post<S extends BotSeat>(ctx: BotContext<S>, ps: S, mind: TeamMind): Vec2 {
    const { match } = ctx;
    const partnerStand = match.partnerStand();
    if (partnerStand?.slot === ps.slot) return partnerStand;
    // Before the serve everyone holds the place the point starts from.
    if (match.phase !== "rally") return ps.pos;
    const s = ps.side;
    const lane = laneX(ps.slot, s);
    const mates = ctx.seats.filter((p) => p.team === ps.team && p.slot !== ps.slot);
    const depth = mind.up ? BOT.netZ : BOT.backZ;
    let x = lane + clamp(ctx.ball.pos.x, -4, 4) * BOT.shift;
    if (mates.length === 0) x = ctx.ball.pos.x * 0.3;
    // The partner has come across for the ball: cover the side they left.
    const mate = mates[0];
    if (mind.plan && mate && mind.plan.slot === mate.slot && mind.plan.stand.x * lane > 0 && Math.abs(mind.plan.stand.x) > 1) {
      x = -lane * 0.8;
    }
    return { x: clamp(x, -4.2, 4.2), z: s * depth };
  }

  /** Swing when the ball's time to closest reaches the point rolled for this Shot. */
  private swing<S extends BotSeat>(
    ctx: BotContext<S>,
    ps: S,
    mind: TeamMind,
    plan: Plan,
    input: InputMsg,
    now: number,
    skill: BotSkill,
  ): void {
    if (now < plan.at - 350) return;
    const { pos: ball, vel } = ctx.ball;
    const racket = { x: ps.pos.x, y: PLAYER.racketHeight, z: ps.pos.z };
    if (!swingConnects(racket.x, racket.y, racket.z, ball, PLAYER.reach * 0.97)) return;
    const rel = { x: ball.x - racket.x, y: ball.y - racket.y, z: ball.z - racket.z };
    // Stretching, or a fast ball, costs Timing.
    const rush = clamp((Math.hypot(vel.x, vel.y, vel.z) - 12) / 14, 0, 1);
    const swingAt = mind.swingAt * skill.timingSd * (1 + 1.6 * plan.meeting.stretch + 0.9 * rush);
    if (timeToClosest(rel, vel) > swingAt) return;
    const { shot, target } = chooseShot(ps, ball, ctx.seats, plan.meeting.stretch, skill, ctx.rng, ps.heat >= HEAT.max);
    ps.shotRequested = shot;
    // A Drop is a short Shot: it strays less.
    const stray = skill.aimSd * (shot === "drop" ? 0.4 : 1);
    input.target = { x: target.x + gaussian(ctx.rng) * stray, z: target.z + gaussian(ctx.rng) * stray };
    mind.swung = true;
  }

  private serve<S extends BotSeat>(ctx: BotContext<S>, ps: S, now: number, skill: BotSkill): void {
    const { match, rng } = ctx;
    if (match.currentServer !== ps.slot) {
      ps.serveReadyAt = 0;
      return;
    }
    const t = match.tossElapsed(now);
    if (t !== null) {
      this.strikeAt ??= tossApex() + clamp(gaussian(rng) * skill.serveSd, -0.2, 0.2);
      if (t >= this.strikeAt) {
        this.strikeAt = null;
        const box = match.serviceBox();
        if (!box) return;
        const x = box.xMin + (box.xMax - box.xMin) * (0.15 + 0.7 * rng());
        ctx.strikeServe(ps, now, { x, z: box.side * box.zFar * (0.6 + 0.3 * rng()) });
      }
    } else if (ps.serveReadyAt === 0) ps.serveReadyAt = now + SERVE_PAUSE_MS;
    else if (now >= Math.max(ps.serveReadyAt, ctx.serveNotBefore)) match.startToss(ps.slot, now);
  }
}

function newMind(): TeamMind {
  return { plan: null, up: false, readsAt: 0, swingAt: NaN, swung: false };
}

/** Unit ground direction from a player to the ball. */
function faceBall(ps: BotSeat, ball: Vec3): Vec2 {
  const dx = ball.x - ps.pos.x;
  const dz = ball.z - ps.pos.z;
  const len = Math.hypot(dx, dz);
  return len < 0.3 ? { x: 0, z: -ps.side } : { x: dx / len, z: dz / len };
}

/** A normal deviate (mean 0, standard deviation 1), from two rolls. */
export function gaussian(rng: Rng): number {
  return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
}

/**
 * Which Shot to play and the ground point to aim at, for a ball met at `ball`. The plain answers
 * are a deep Drive, a Lob under pressure, and a deep Smash; with `craft` come the open side, the
 * feet of a pair at the net, the Drop at a pair pushed back, and by three.
 */
export function chooseShot(
  ps: Pick<BotSeat, "team" | "side">,
  ball: Vec3,
  seats: readonly Pick<BotSeat, "team" | "pos">[],
  stretch: number,
  skill: Pick<BotSkill, "craft" | "margin" | "dropChance">,
  rng: Rng,
  hot = false,
): { shot: RequestedShot; target: Vec2 } {
  const far = -ps.side;
  const opponents = seats.filter((p) => p.team !== ps.team).map((p) => p.pos);
  const at = (x: number, depth: number): Vec2 => ({ x, z: far * depth });
  /** The candidate furthest from every opponent; without craft, any of them. */
  const open = (depth: number, xs: readonly number[]): Vec2 => {
    if (rng() >= skill.craft) return at(xs[Math.floor(rng() * xs.length)]!, depth);
    const room = (x: number) => Math.min(9, ...opponents.map((o) => dist(o, at(x, depth))));
    return at(xs.reduce((a, b) => (room(b) > room(a) ? b : a)), depth);
  };
  const bothNet = opponents.length > 0 && opponents.every((o) => Math.abs(o.z) < BOT.oppNetZ);
  const bothDeep = opponents.every((o) => Math.abs(o.z) > BOT.oppDeepZ);
  const depth = Math.abs(ball.z);
  /** As wide as it dares: a mistimed ball must still find the floor before the mesh. */
  const wide = COURT.width / 2 - skill.margin;
  const deep = COURT.length / 2 - skill.margin;
  /** A long diagonal misses by more: aim it shorter. */
  const long = (t: Vec2): Vec2 => at(t.x, Math.abs(t.z) - BOT.diagonalM * Math.abs(t.x - ball.x) * Math.min(1, depth / 8));

  if (ball.y > SHOT.smashHeight && depth <= SHOT.smashMaxDistM) {
    // By three needs the bounce of a hot Smash.
    if (hot && ball.y > BOT.byThreeHeight && depth < BOT.byThreeNetM && rng() < skill.craft) {
      return { shot: "drive", target: at(clamp(ball.x * 0.5, -1.5, 1.5), SHOT.smash.minDepth) };
    }
    return { shot: "drive", target: open(deep - 2.6 * rng(), [-wide, wide]) };
  }
  if (stretch > 0.6 || (bothNet && rng() < (ball.y < 0.9 ? 0.6 : 0.4))) return { shot: "lob", target: open(deep - 0.7, [-3.4, 3.4]) };
  if (bothDeep && depth < 5.5 && rng() < skill.dropChance) return { shot: "drop", target: open(1.3, [-3.8, 3.8]) };
  // From the net at a pair pushed back: the short angle, off the side mesh, is the one they cannot reach.
  if (bothDeep && depth < 5 && ball.y > 0.8) return { shot: "drive", target: open(4.2 + 0.8 * rng(), [-wide, wide]) };
  // At a pair at the net: their feet, or past them on the open side.
  if (bothNet) return { shot: "drive", target: long(open(rng() < 0.5 ? 4.2 : deep - 1, [-wide, 0, wide])) };
  if (rng() < 0.08) return { shot: "lob", target: open(deep - 0.7, [-3, 0, 3]) };
  return { shot: "drive", target: long(open(deep - 1.8 * rng(), rng() < 0.3 ? [-1, 0, 1] : [-wide, wide])) };
}
