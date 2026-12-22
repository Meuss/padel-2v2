/**
 * One client's connection: reads its messages and maps them onto room methods. Everything here
 * comes from the outside, so nothing it receives may throw past `receive`, and no socket can make
 * the room broadcast faster than its allowance.
 */
import { PROTOCOL_VERSION, decodeClient, encode, sanitizeName, type ClientMessage, type OutdatedMsg } from "@padel/shared";
import type { Client, Room } from "./room.js";

/** Largest message (bytes) a socket may send: an input is about 250. */
export const MAX_MESSAGE_BYTES = 4096;
/** Messages other than inputs a socket may send at once, and how many it earns back per second. */
const BURST = 12;
const REFILL_PER_S = 4;

export class Connection {
  private joined = false;
  private tokens = BURST;
  private refilledAt = 0;

  constructor(
    private readonly room: Room,
    private readonly client: Client,
  ) {
    room.addClient(client);
  }

  /** Handle one message as it came. `now` is any clock in ms. */
  receive(raw: string, now = performance.now()): void {
    try {
      const msg: unknown = decodeClient(raw);
      if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return;
      const known = msg as ClientMessage;
      if (known.t !== "input" && !this.allowed(now)) return;
      this.dispatch(known);
    } catch (err) {
      // Not JSON is a client's own trouble; anything else is a bug of ours, but never worth the room.
      if (!(err instanceof SyntaxError)) console.error(`[ws] ${this.client.id} message failed`, err);
    }
  }

  close(): void {
    this.room.removeClient(this.client.id);
  }

  private allowed(now: number): boolean {
    this.tokens = Math.min(BURST, this.tokens + (Math.max(0, now - this.refilledAt) / 1000) * REFILL_PER_S);
    this.refilledAt = now;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }

  private dispatch(msg: ClientMessage): void {
    const { room } = this;
    const { id } = this.client;
    if (msg.t === "join") {
      if (!this.joined) this.join(msg.version, msg.name, msg.watch === true);
      return;
    }
    // Nothing but a join counts before the join: no seat, vote or bot from an unnamed socket.
    if (!this.joined) return;
    // NB: the per-frame `input` stream is NOT counted as activity, so an AFK
    // player still idles out. Only deliberate signals refresh the idle timer.
    if (msg.t === "input") {
      room.handleInput(id, msg);
      return;
    }
    switch (msg.t) {
      case "activity":
        break;
      case "react":
        room.react(id, msg.id);
        break;
      case "votereset":
        room.requestResetVote(id);
        break;
      case "votedecline":
        room.declineVote(id);
        break;
      case "addbot":
        room.addBot(id);
        break;
      case "clearbots":
        room.clearBots(id);
        break;
      case "botlevel":
        room.setBotLevel(id, msg.level);
        break;
      case "takeseat":
        room.takeSeat(id);
        break;
      case "skipreplay":
        room.skipReplay(id);
        break;
      default:
        return;
    }
    room.markActivity(id);
  }

  private join(version: unknown, name: unknown, watch: boolean): void {
    const { room, client } = this;
    const { id, ws } = client;
    if (version !== PROTOCOL_VERSION) {
      const out: OutdatedMsg = { t: "outdated", serverVersion: PROTOCOL_VERSION };
      ws.send(encode(out));
      ws.close();
      console.log(`[ws] ${id} rejected: client protocol v${Number(version)}, server v${PROTOCOL_VERSION}`);
      return;
    }
    this.joined = true;
    room.markActivity(id);
    client.name = sanitizeName(name, `Player ${id}`);
    const ps = watch ? null : room.claimSlot(id, client.name);
    // Someone who came to play takes a Bot's Seat: now, or when the point under way ends.
    const seatPending = !ps && !watch && room.canTakeSeat(id);
    const welcome = room.welcomeMessage(id, seatPending);
    ws.send(encode(welcome));
    ws.send(encode(room.matchMessage()));
    ws.send(encode(room.voteMessage()));
    // The roster sent on connect reached the client before its Welcome; resend so it is current.
    room.broadcastRoster();
    if (seatPending) room.takeSeat(id);
    console.log(`[ws] ${id} joined as ${welcome.role}${ps ? ` ${ps.slot}` : ""}`);
  }
}
