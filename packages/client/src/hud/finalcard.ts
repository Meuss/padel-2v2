/**
 * The Final card: a centred broadcast card once the match is over. A white "SET & MATCH" strip,
 * the winner in their team colour, the set score, the winners' names, the teams' stats side by side
 * with a bar for who had more of each, two facts about the whole match, and the Rematch vote in its
 * footer. It is revealed the way a TV card is: the plate, the winner, the score, then row by row.
 * finalModel is pure (unit tested); FinalCard only draws a model and the vote.
 */
import type { MatchMsg, MatchStats, Slot, Team } from "@padel/shared";
import { shortName, teamLabel } from "./copy.js";
import { button } from "./button.js";

export interface FinalRow {
  label: string;
  a: string;
  b: string;
  /** Azul's part of the two values together, 0 to 1 (0.5 when neither has any): the row's bar. */
  share: number;
}

export interface FinalModel {
  winner: Team;
  /** Winner's games first, as the Banner says it ("6 – 4"). */
  setScore: [number, number];
  /** The winning team's seated players, truncated for the card. */
  names: string[];
  rows: FinalRow[];
  /** Numbers for the whole match, shown once, across both columns. */
  facts: { label: string; value: string }[];
}

/** Longest name on the card, in characters (graphemes), the ellipsis included. */
export const NAME_MAX = 14;
const ELLIPSIS = "…";
/** A team without a shot has no percentage. */
const NO_VALUE = "–";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** `name` cut to NAME_MAX characters with an ellipsis; an emoji is never split. Pure. */
export function truncateName(name: string): string {
  const chars = Array.from(graphemes.segment(name), (s) => s.segment);
  return chars.length <= NAME_MAX ? name : chars.slice(0, NAME_MAX - 1).join("") + ELLIPSIS;
}

function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : NO_VALUE;
}

function ratio(t: { perfect: number; shots: number }): number {
  return t.shots > 0 ? t.perfect / t.shots : 0;
}

/** "10:42" from seconds. Pure. */
export function matchClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function statRow(label: string, a: number, b: number, show: (n: number) => string = String): FinalRow {
  return { label, a: show(a), b: show(b), share: a + b > 0 ? a / (a + b) : 0.5 };
}

/** The winner: the match's own, else more games, else more points won. */
function winnerOf(m: MatchMsg, stats: MatchStats): Team {
  if (m.winner) return m.winner;
  if (m.gamesA !== m.gamesB) return m.gamesA > m.gamesB ? "A" : "B";
  return stats.A.points >= stats.B.points ? "A" : "B";
}

const SLOT_ORDER: Slot[] = ["A1", "A2", "B1", "B2"];

/** The Final card for a match state, or null unless the match is over with its stats. Pure. */
export function finalModel(m: MatchMsg, names: Map<Slot, { name: string; team: Team; isBot?: boolean }>): FinalModel | null {
  const stats = m.stats;
  if (m.phase !== "over" || !stats) return null;
  const winner = winnerOf(m, stats);
  const won = winner === "A" ? m.gamesA : m.gamesB;
  const lost = winner === "A" ? m.gamesB : m.gamesA;
  const winners: string[] = [];
  for (const slot of SLOT_ORDER) {
    const p = names.get(slot);
    // The same short name as the name tags (a Bot's surname), cut to the card's own length.
    if (p && p.team === winner) winners.push(truncateName(shortName(p.name, p.isBot ?? false)));
  }
  const { A, B } = stats;
  const speed = (n: number) => (n > 0 ? String(n) : NO_VALUE);
  return {
    winner,
    setScore: [won, lost],
    names: winners,
    rows: [
      statRow("POINTS WON", A.points, B.points),
      { ...statRow("PERFECT TIMING", ratio(A), ratio(B)), a: percent(A.perfect, A.shots), b: percent(B.perfect, B.shots) },
      statRow("SMASHES", A.smashes, B.smashes),
      statRow("FASTEST SHOT KM/H", A.fastestKmh ?? 0, B.fastestKmh ?? 0, speed),
    ],
    facts: [
      { label: "LONGEST RALLY", value: `${stats.longestRally} SHOTS` },
      { label: "MATCH TIME", value: matchClock(stats.durationS) },
    ],
  };
}

/** The Rematch vote as the card's footer shows it. */
export interface FinalVote {
  /** A vote is open (Rematch, or a reset someone started). */
  active: boolean;
  accepted: number;
  needed: number;
  /** We are a seated Player (spectators wait). */
  canVote: boolean;
  /** We already accepted this vote. */
  acceptedByMe: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const DASH = "–";

/** Draws the Final card into its root; the root wipes in on `show` and out on `hide`. */
export class FinalCard {
  private readonly winnerEl = el("div", "fc-winner");
  private readonly scoreWon = el("span", "fc-games");
  private readonly scoreLost = el("span", "fc-games");
  private readonly namesEl = el("div", "fc-names");
  private readonly statsBody = el("tbody", "");
  private readonly factsEl = el("div", "fc-facts");
  private readonly countEl = el("div", "fc-count");
  private readonly countN = el("span", "fc-count-n");
  private readonly accept: HTMLButtonElement;
  private readonly decline: HTMLButtonElement;
  private readonly actions = el("div", "fc-actions");
  private readonly wait = el("div", "fc-wait", "Waiting for the players…");
  private shown = false;

  constructor(
    private readonly root: HTMLElement,
    handlers: { accept: () => void; decline: () => void },
  ) {
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", "Final");

    const head = el("div", "fc-head", "SET & MATCH");
    const score = el("div", "fc-score");
    score.append(this.scoreWon, el("span", "fc-dash", DASH), this.scoreLost);
    const top = el("div", "fc-top");
    this.winnerEl.setAttribute("aria-live", "polite");
    top.append(this.winnerEl, score, this.namesEl);

    const table = el("table", "fc-stats");
    const headRow = el("tr", "");
    const thA = el("th", "fc-team azul");
    thA.scope = "col";
    thA.append(el("span", "fc-dot"), "AZUL");
    const thLabel = el("th", "fc-label");
    thLabel.scope = "col";
    const thB = el("th", "fc-team rojo");
    thB.scope = "col";
    thB.append(el("span", "fc-dot"), "ROJO");
    headRow.append(thA, thLabel, thB);
    const thead = el("thead", "");
    thead.append(headRow);
    table.append(thead, this.statsBody);

    this.accept = button("primary-btn", "Accept", handlers.accept);
    this.decline = button("ghost-btn", "Decline", handlers.decline);
    this.actions.append(this.accept, this.decline);
    this.countEl.append(this.countN, el("span", "fc-count-label", "accepted"));
    const foot = el("div", "fc-foot");
    foot.append(el("div", "fc-q", "REMATCH?"), this.countEl, this.actions, this.wait);

    root.replaceChildren(head, top, table, this.factsEl, foot);
  }

  get showing(): boolean {
    return this.shown;
  }

  show(m: FinalModel): void {
    const team = m.winner === "A" ? "azul" : "rojo";
    this.root.dataset.team = team;
    this.winnerEl.textContent = `${teamLabel(m.winner)} WINS`;
    this.scoreWon.textContent = String(m.setScore[0]);
    this.scoreLost.textContent = String(m.setScore[1]);
    // Nicknames are user input: textContent only.
    const names: (HTMLElement | string)[] = [];
    m.names.forEach((n, i) => {
      if (i > 0) names.push(el("span", "fc-sep", "·"));
      names.push(el("span", "fc-name", n));
    });
    this.namesEl.replaceChildren(...names);
    this.namesEl.hidden = m.names.length === 0;
    this.statsBody.replaceChildren(...m.rows.map(row));
    this.factsEl.replaceChildren(
      ...m.facts.map((f) => {
        const fact = el("div", "fc-fact", f.label);
        fact.append(el("span", "fc-fact-v", f.value));
        return fact;
      }),
    );
    if (this.shown) return;
    this.shown = true;
    this.root.classList.remove("out");
    void this.root.offsetWidth;
    this.root.classList.add("in");
  }

  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.root.classList.replace("in", "out");
  }

  setVote(v: FinalVote): void {
    this.countEl.hidden = !v.active;
    this.countN.textContent = `${v.accepted}/${v.needed}`;
    this.actions.hidden = !v.canVote;
    this.wait.hidden = v.canVote;
    // With no vote open, Accept opens one; Decline only answers an open vote.
    this.accept.disabled = v.active && v.acceptedByMe;
    this.accept.textContent = v.active && v.acceptedByMe ? "Accepted" : "Accept";
    this.decline.disabled = !v.active;
  }
}

function row(r: FinalRow, i: number): HTMLTableRowElement {
  const tr = el("tr", "fc-row");
  tr.style.setProperty("--i", String(i));
  const label = el("th", "fc-label", r.label);
  label.scope = "row";
  // The bar under the label: Azul's part from the left, Rojo's from the right.
  const bar = el("span", "fc-split");
  bar.setAttribute("aria-hidden", "true");
  const azul = el("span", "fc-split-a");
  azul.style.flexGrow = String(r.share);
  const rojo = el("span", "fc-split-b");
  rojo.style.flexGrow = String(1 - r.share);
  bar.append(azul, rojo);
  label.append(bar);
  const value = (text: string, leads: boolean) => el("td", leads ? "fc-val" : "fc-val behind", text);
  tr.append(value(r.a, r.share >= 0.5), label, value(r.b, r.share <= 0.5));
  return tr;
}
