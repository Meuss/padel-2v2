/**
 * The four players as a group: reads the ball once per frame, decides which player of the
 * receiving pair takes it, hands each shot to its hitter ahead of time, and deals out reactions
 * when a point ends.
 */
import type { ShotEvent, ShotKind, Slot, Team, Vec3 } from "@padel/shared";
import type { Avatar } from "../avatar.js";
import { BallReader, type Intercept } from "./ballreader.js";
import { LOSER_EMOTES, WINNER_EMOTES } from "./emotes.js";

/** Close enough to the net (m) to take the ball before it bounces. */
const VOLLEY_ZONE_M = 5.5;
/** Partners closer than this (m) after a won point tap rackets. */
const TAP_M = 3.6;
/** A click meets the drawn ball about this much later (s): the snapshot delay. */
const CLICK_LEAD_S = 0.11;
/** Beyond this (m) from the player, a click swings at nothing. */
const CLICK_REACH_M = 2.4;

const at: Vec3 = { x: 0, y: 0, z: 0 };

export class Crew {
  private ball = new BallReader();
  private readonly plans = new Map<Slot, Intercept>();
  private readonly spare: Intercept = { t: 0, x: 0, y: 0, z: 0, dist: 0, volley: false };
  private turn = 0;

  constructor(private readonly players: ReadonlyMap<Slot, Avatar>) {}

  update(ball: Vec3, dt: number): void {
    this.ball.update(ball, dt);
    const taker: Record<Team, Slot | null> = { A: this.taker("A"), B: this.taker("B") };
    for (const [slot, a] of this.players) {
      a.update(dt, this.ball, taker[a.team] === slot ? this.plans.get(slot)! : null);
    }
  }

  /** Which player of a pair is best placed for the ball, if it is coming to them at all. */
  private taker(team: Team): Slot | null {
    if (this.ball.lastTeam === team) return null;
    let best = Infinity;
    let slot: Slot | null = null;
    for (const [s, a] of this.players) {
      if (a.team !== team) continue;
      const p = a.root.position;
      const side = p.z < 0 ? -1 : 1;
      // Held or just tossed: only the server beside it is involved.
      const range = this.ball.lastTeam === null ? 1.1 : 3;
      if (this.ball.lastTeam === null && (this.ball.heldS > 0 || !this.ball.tossed)) continue;
      if (!this.ball.intercept(p.x, p.z, a.vx, a.vz, side, range, this.spare)) continue;
      const cost = this.spare.dist + this.spare.t * 0.5;
      if (cost < best) {
        best = cost;
        slot = s;
        let plan = this.plans.get(s);
        if (!plan) this.plans.set(s, (plan = { ...this.spare }));
        Object.assign(plan, this.spare);
      }
    }
    return slot;
  }

  /** A shot that the drawn ball will reach in `inS` seconds, leaving at `vel`: swing in time to meet it. */
  announce(e: ShotEvent, inS: number, vel: Vec3 | null): void {
    const a = this.players.get(e.slot);
    if (!a) return;
    const flat = vel ? Math.hypot(vel.x, vel.z) : 0;
    const dir = vel && flat > 1 ? vel : aimOf(a);
    a.strike(e.kind, e.pos, inS, dir, this.isVolley(a, e.pos), true);
  }

  /** The drawn ball leaves the racket now. */
  struck(e: ShotEvent): void {
    // Nobody announced it (a late join, a dropped frame): swing now, a touch late.
    if (!this.players.get(e.slot)?.striking) this.announce(e, 0.03, null);
    this.players.get(e.slot)?.meet();
    const team: Team = e.slot.startsWith("A") ? "A" : "B";
    this.ball.struck(team, null);
    for (const p of this.players.values()) if (p.team !== team) p.splitStep();
  }

  /** The player asked for a shot (a click): swing at the ball if it is in reach, at the air if not. */
  swing(slot: Slot, kind: ShotKind): void {
    const a = this.players.get(slot);
    if (!a || a.striking) return;
    const p = a.root.position;
    const aim = aimOf(a);
    this.ball.at(CLICK_LEAD_S, at);
    const reachable = Math.hypot(at.x - p.x, at.z - p.z) < CLICK_REACH_M && at.y < 3.2;
    if (!reachable) {
      // Waist high, on the racket side.
      at.x = p.x + aim.x * 0.5 - aim.z * 0.6;
      at.z = p.z + aim.z * 0.5 + aim.x * 0.6;
      at.y = 1;
    }
    // The ball is up from their own hand: a serve, whichever shot the click asks for.
    const serve = reachable && this.ball.tossed;
    a.strike(serve ? "serve" : kind, at, CLICK_LEAD_S, aim, this.isVolley(a, at));
  }

  private isVolley(a: Avatar, p: Vec3): boolean {
    return !this.ball.bounced && Math.abs(p.z) < VOLLEY_ZONE_M && this.ball.lastTeam !== a.team;
  }

  /** `team` won the point: they celebrate, the others take it badly, each in their own way. */
  pointWon(team: Team): void {
    this.turn++;
    const pairs: Record<Team, Avatar[]> = { A: [], B: [] };
    for (const a of this.players.values()) pairs[a.team].push(a);
    const won = pairs[team];
    const [p, q] = won;
    const close = p && q && p.root.position.distanceTo(q.root.position) < TAP_M;
    won.forEach((a, i) => {
      const mate = won[1 - i];
      const emote = WINNER_EMOTES[(this.turn + i) % WINNER_EMOTES.length]!;
      if (close) a.react("tap", mate!.root.position);
      else a.react(emote, emote === "salute" && mate ? mate.root.position : null);
    });
    pairs[team === "A" ? "B" : "A"].forEach((a, i) => a.react(LOSER_EMOTES[(this.turn + i) % LOSER_EMOTES.length]!));
    this.ball.lastTeam = null;
  }

  setHeat(slot: Slot, level: number): void {
    this.players.get(slot)?.setHeat(level);
  }
}

function aimOf(a: Avatar): { x: number; z: number } {
  const yaw = a.root.rotation.y;
  return { x: Math.sin(yaw), z: Math.cos(yaw) };
}
