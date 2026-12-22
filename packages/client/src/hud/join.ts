/**
 * The join screen, a TV title card over the live arena: the wordmark across the foot of the frame,
 * then one row with the nickname, PLAY and the keys. JoinScreen draws its three views (the form, the
 * loading state, the reload state) and remembers the nickname, so a returning player needs one key.
 * roomLine, countsLine, statusUrl, parseStatus and nameCount are pure (unit tested); fetchRoomCounts
 * reads the server's GET /status before the player connects.
 */
import { NAME_MAX_LENGTH, sanitizeName } from "@padel/shared";
import type { ConnStatus } from "../net.js";
import { keycap, mouse, wasdKeys } from "./glyphs.js";

/** The room in people: humans seated, and everyone else connected. */
export interface RoomCounts {
  playing: number;
  watching: number;
}

/** "2v2 · 3 playing · 1 watching", or "2v2 · court is free" when nobody is there. Pure. */
export function countsLine({ playing, watching }: RoomCounts): string {
  if (playing === 0 && watching === 0) return "2v2 · court is free";
  return `2v2 · ${playing} playing · ${watching} watching`;
}

/** The room under the legend: "2v2 · 3 playing · 1 watching" from a roster, or the rule before one arrives. */
export function roomLine(roster: { players: readonly { isBot: boolean }[]; spectatorCount: number } | null): string {
  if (!roster) return "2v2 · first four play · the rest watch";
  // A bot's seat is anyone's for the taking: only people count as playing.
  return countsLine({ playing: roster.players.filter((p) => !p.isBot).length, watching: roster.spectatorCount });
}

/** The server's GET /status address from its ws(s) address (http(s), same host); null if unreadable. Pure. */
export function statusUrl(serverUrl: string): string | null {
  const m = /^(wss?):\/\/([^/?#]+)/i.exec(serverUrl.trim());
  if (!m) return null;
  return `${m[1]!.toLowerCase() === "wss" ? "https" : "http"}://${m[2]}/status`;
}

/** The /status body if it is two non-negative whole counts, else null. Pure. */
export function parseStatus(body: unknown): RoomCounts | null {
  if (typeof body !== "object" || body === null) return null;
  const { playing, watching } = body as Record<string, unknown>;
  const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
  return count(playing) && count(watching) ? { playing, watching } : null;
}

/**
 * The room's counts from the server before connecting (null on any failure, silently). The request
 * also wakes a sleeping free-tier server while the player types a name.
 */
export async function fetchRoomCounts(serverUrl: string, timeoutMs = 4000): Promise<RoomCounts | null> {
  const url = statusUrl(serverUrl);
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    return res.ok ? parseStatus(await res.json()) : null;
  } catch {
    return null;
  }
}

/**
 * The join screen's /status readings: the request starts now (at page load, so it wakes a sleeping
 * server early) and the first visit gets that reading; each later visit (after a kick) asks afresh.
 */
export function roomCountsReader(fetchCounts: () => Promise<RoomCounts | null>): () => Promise<RoomCounts | null> {
  let atLoad: Promise<RoomCounts | null> | null = fetchCounts();
  return () => {
    const counts = atLoad ?? fetchCounts();
    atLoad = null;
    return counts;
  };
}

/** The field's cap: 16 code points, like the server's (maxlength would count UTF-16 units). Pure. */
export function capName(value: string): string {
  const points = Array.from(value);
  return points.length > NAME_MAX_LENGTH ? points.slice(0, NAME_MAX_LENGTH).join("") : value;
}

/** "7/16": counted by code point, like the server's cap, so an emoji counts once. */
export function nameCount(value: string): string {
  return `${Array.from(value).length}/${NAME_MAX_LENGTH}`;
}

/** Fills the legend list, in the order a point needs them: each a drawn glyph over its label. */
export function fillJoinLegend(list: HTMLElement): void {
  const items: [SVGSVGElement, string][] = [
    [wasdKeys(), "Move"],
    [keycap("SHIFT", "Shift"), "Dash"],
    [mouse("left"), "Drive"],
    [mouse("right"), "Lob"],
    [keycap("Q"), "Drop"],
    [keycap("SPACE", "Space"), "Serve"],
  ];
  list.replaceChildren(
    ...items.map(([glyph, label]) => {
      const li = document.createElement("li");
      const art = document.createElement("span");
      art.className = "jc-glyph";
      art.append(glyph);
      const name = document.createElement("span");
      name.className = "jc-label";
      name.textContent = label;
      li.append(art, name);
      return li;
    }),
  );
}

/** Remembers the last nickname played with. */
export const NAME_KEY = "mpc-name";

/** What the join screen shows; it is hidden while playing. */
export type JoinView = "form" | "loading" | "outdated";

/** What the join screen needs from the page. */
export interface JoinHost {
  /** PLAY, with a clean nickname. */
  onPlay(name: string): void;
  counts(): Promise<RoomCounts | null>;
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** The last nickname, or nothing when storage is blocked (private mode). */
function remembered(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export class JoinScreen {
  private readonly root = byId("join");
  private readonly input = byId<HTMLInputElement>("nick-input");
  private readonly go = byId("nick-go");
  private readonly msg = byId("nick-msg");
  private readonly count = byId("nick-count");
  private readonly room = byId("join-room");
  private readonly loadingTitle = byId("loading-title");
  private readonly loadingHint = byId("loading-hint");
  /** Whether the room line shows a live roster (which outranks a /status reading). */
  private fromRoster = false;

  constructor(private readonly host: JoinHost) {
    fillJoinLegend(byId("join-controls"));
    this.name = remembered();
    // A form, so Enter in the field and the PLAY button both submit.
    byId<HTMLFormElement>("join-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this.play();
    });
    this.input.addEventListener("input", () => (this.name = this.input.value));
  }

  get showing(): boolean {
    return this.root.classList.contains("show");
  }

  /** True while it asks for something (a nickname or a reload), not while it is loading. */
  get asking(): boolean {
    return this.showing && this.root.dataset.view !== "loading";
  }

  /** The nickname field, held to 16 code points (an emoji counts once), with its counter. */
  get name(): string {
    return this.input.value;
  }
  set name(value: string) {
    const capped = capName(value);
    if (capped !== this.input.value) this.input.value = capped;
    this.count.textContent = nameCount(capped);
    this.count.classList.toggle("full", Array.from(capped).length >= NAME_MAX_LENGTH);
  }

  play(): void {
    const typed = this.name.trim();
    try {
      if (typed) localStorage.setItem(NAME_KEY, typed);
      else localStorage.removeItem(NAME_KEY);
    } catch {
      // storage blocked: asked again next time
    }
    this.host.onPlay(sanitizeName(this.name, "Player"));
  }

  open(view: JoinView): void {
    this.root.dataset.view = view;
    this.root.classList.add("show");
    document.body.classList.add("join-up");
  }

  close(): void {
    this.root.classList.remove("show");
    document.body.classList.remove("join-up");
  }

  closeLoading(): void {
    if (this.root.dataset.view === "loading") this.close();
  }

  /** The nickname form, with why we are back at it (a kick). The last roster is stale by then. */
  openForm(message = ""): void {
    this.msg.textContent = message;
    this.setRoom(null);
    void this.host.counts().then((c) => {
      if (c && !this.fromRoster) this.room.textContent = countsLine(c);
    });
    this.open("form");
    this.input.focus();
  }

  openLoading(status: ConnStatus): void {
    this.loadingTitle.textContent = status === "reconnecting" ? "Reconnecting…" : "Waking up the server…";
    this.loadingHint.textContent =
      status === "open"
        ? "Connected — entering the court…"
        : status === "reconnecting"
          ? "The server went to sleep — waking it back up…"
          : "Connecting…";
    this.open("loading");
  }

  /** A newer client is live: a reload instead of the form. */
  openOutdated(): void {
    this.go.textContent = "Reload";
    this.msg.textContent = "A new version of Meuss Padel Club is out.";
    this.open("outdated");
    this.go.focus();
  }

  /** The room line; null before any roster (the socket only opens on PLAY). */
  setRoom(roster: { players: readonly { isBot: boolean }[]; spectatorCount: number } | null): void {
    this.fromRoster = roster !== null;
    this.room.textContent = roomLine(roster);
  }
}
