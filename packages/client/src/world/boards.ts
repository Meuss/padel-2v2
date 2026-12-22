/**
 * What the LED boards say (pure, tested) and how it is painted: the perimeter board, a
 * strip of messages that tiles round the barrier, and the score screens over the ends.
 */
import { PALETTE } from "./palette.js";

export interface BoardState {
  phase: "warmup" | "serve" | "rally" | "between" | "over";
  gamesA: number;
  gamesB: number;
  pointA: string;
  pointB: string;
  /** Seated player names, Azul first: [A1, A2, B1, B2], "" for an empty seat. */
  names: string[];
  /** Reaction id currently showing, or null. */
  reaction: string | null;
}

export const CLUB_NAME = "MEUSS PADEL CLUB";
/** The perimeter strip, about 21 m of a 0.8 m high board: drawn 1:1, never stretched. */
export const BOARD_W = 4096;
export const BOARD_H = 160;
/** One end's score screen. */
export const SCREEN_W = 2048;
export const SCREEN_H = 224;

/** The page's broadcast face; until it loads the fallback is drawn, then `Arena` redraws. */
const FAMILY = "'Barlow Condensed', 'Arial Narrow', sans-serif";
export const BOARD_FONT = `700 84px ${FAMILY}`;
/** Smallest space between two messages (px), split by the ball mark. */
const MIN_GAP = 200;
/** Long names shrink the type down to this before a message is left out. */
const MIN_SCALE = 0.72;

function team(names: string[]): string {
  return names
    .map((n) => n.trim().toUpperCase())
    .filter((n) => n !== "")
    .join(" · ");
}

/** Messages the LED ribbon cycles through, in order. Pure. */
export function boardMessages(s: BoardState): string[] {
  const out = [CLUB_NAME];
  if (s.phase === "warmup") {
    out.push("WARM-UP");
  } else {
    if (s.phase === "over") out.push("FINAL");
    out.push(`AZUL ${s.gamesA} · ${s.gamesB} ROJO`);
    out.push(`${s.pointA} – ${s.pointB}`);
    const azul = team(s.names.slice(0, 2));
    const rojo = team(s.names.slice(2));
    const vs = azul && rojo ? `${azul}  VS  ${rojo}` : azul || rojo;
    if (vs) out.push(vs);
  }
  const reaction = s.reaction?.trim();
  if (reaction) out.push(`${reaction.toUpperCase()}!`);
  return out;
}

export interface BoardLayout {
  /** Uniform type scale, 1 or slightly less: the letters are never squeezed. */
  scale: number;
  /** Which message starts where (px). */
  items: { message: number; x: number }[];
  /** Space after every message (px). */
  gap: number;
}

/**
 * Spread the messages (given their natural widths) over a strip `w` px wide that tiles: whole
 * cycles only, with the slack shared between the gaps. Type shrinks a little for long names;
 * past that, messages drop from the end. Pure.
 */
export function layoutBoard(widths: readonly number[], w: number): BoardLayout {
  let n = widths.length;
  if (n === 0) return { scale: 1, items: [], gap: 0 };
  const sum = (k: number) => widths.slice(0, k).reduce((a, b) => a + b, 0);
  const fit = (k: number) => (w - MIN_GAP * k) / sum(k);
  while (n > 1 && fit(n) < MIN_SCALE) n--;
  const scale = Math.min(1, fit(n));
  const text = sum(n) * scale;
  const cycles = Math.max(1, Math.floor(w / (text + MIN_GAP * n)));
  const gap = (w / cycles - text) / n;
  const items: BoardLayout["items"] = [];
  let x = gap / 2;
  for (let c = 0; c < cycles; c++) {
    for (let i = 0; i < n; i++) {
      items.push({ message: i, x });
      x += widths[i]! * scale + gap;
    }
  }
  return { scale, items, gap };
}

/** The club's mark: a ball with its seam. */
function ballMark(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.2;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x - r * 1.25, y, r * 1.05, -0.85, 0.85);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x + r * 1.25, y, r * 1.05, Math.PI - 0.85, Math.PI + 0.85);
  ctx.stroke();
  ctx.restore();
}

/** Writes `text` with the Teams' names in their colours. Returns the width drawn. */
function teamText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, ink: string): number {
  let at = x;
  for (const word of text.split(/(AZUL|ROJO)/)) {
    if (word === "") continue;
    ctx.fillStyle = word === "AZUL" ? PALETTE.azul : word === "ROJO" ? "#ff6a66" : ink;
    ctx.fillText(word, at, y);
    at += ctx.measureText(word).width;
  }
  return at - x;
}

/** Paint the perimeter strip. Only runs when the text changes; scrolling is the texture's offset. */
export function drawBoard(ctx: CanvasRenderingContext2D, messages: string[]): void {
  const { width: w, height: h } = ctx.canvas;
  ctx.fillStyle = PALETTE.ledBackground;
  ctx.fillRect(0, 0, w, h);
  ctx.font = BOARD_FONT;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.letterSpacing = "3px";
  const { scale, items, gap } = layoutBoard(messages.map((m) => ctx.measureText(m).width), w);
  const cap = 59 * scale; // cap height of the face at this size
  const baseline = h / 2 + cap / 2;
  for (const { message, x } of items) {
    const text = messages[message]!;
    const width = ctx.measureText(text).width * scale;
    if (message === 0) {
      // The club's own panel: a lighter field with slanted edges.
      ctx.fillStyle = "#14336b";
      ctx.beginPath();
      ctx.moveTo(x - 62, 0);
      ctx.lineTo(x + width + 92, 0);
      ctx.lineTo(x + width + 58, h);
      ctx.lineTo(x - 96, h);
      ctx.fill();
    }
    ctx.save();
    ctx.translate(x, baseline);
    ctx.scale(scale, scale);
    teamText(ctx, text, 0, 0, message === 0 ? "#ffffff" : "#b4c4e2");
    ctx.restore();
    ballMark(ctx, (x + width + gap / 2) % w, h / 2, 17, message === 0 || message === items.at(-1)!.message ? "#4d6ea8" : "#3b5787");
  }
}

/** Paint an end's score screen: Teams at the edges, games and points meeting in the middle. */
export function drawScreen(ctx: CanvasRenderingContext2D, s: BoardState): void {
  const { width: w, height: h } = ctx.canvas;
  const mid = w / 2;
  ctx.fillStyle = "#081530";
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = "alphabetic";
  ctx.letterSpacing = "0px";
  const base = (px: number) => h / 2 + px * 0.35;

  if (s.phase === "warmup") {
    ctx.textAlign = "center";
    ctx.letterSpacing = "10px";
    ctx.font = `700 150px ${FAMILY}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(CLUB_NAME, mid, base(150));
    const half = ctx.measureText(CLUB_NAME).width / 2;
    for (const k of [-1, 1]) ballMark(ctx, mid + k * (half + 90), h / 2, 38, PALETTE.azul);
    return;
  }
  for (const k of [-1, 1] as const) {
    const azul = k < 0;
    const colour = azul ? "#2f7fd6" : "#c4343a";
    const names = team(azul ? s.names.slice(0, 2) : s.names.slice(2));
    // Team block, from the edge inwards.
    ctx.fillStyle = colour;
    ctx.fillRect(azul ? 0 : w - 30, 0, 30, h);
    ctx.textAlign = azul ? "left" : "right";
    const edge = azul ? 70 : w - 70;
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 ${names ? 112 : 150}px ${FAMILY}`;
    ctx.fillText(azul ? "AZUL" : "ROJO", edge, names ? 118 : base(150));
    if (names) {
      ctx.font = `600 58px ${FAMILY}`;
      ctx.fillStyle = "#b9c9e6";
      const room = 560;
      const nw = ctx.measureText(names).width;
      ctx.save();
      ctx.translate(edge, 188);
      const fit = Math.min(1, room / nw);
      ctx.scale(fit, fit);
      ctx.fillText(names, 0, 0);
      ctx.restore();
    }
    // Games, then the point on a white plate beside the centre line.
    ctx.textAlign = "center";
    ctx.font = `700 170px ${FAMILY}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(String(azul ? s.gamesA : s.gamesB), mid + k * 330, base(170));
    ctx.fillStyle = "#e9eefa";
    ctx.fillRect(azul ? mid - 236 : mid + 16, 24, 220, h - 48);
    ctx.fillStyle = "#0b1a3a";
    ctx.fillText(azul ? s.pointA : s.pointB, mid + k * 126, base(170));
  }
}
