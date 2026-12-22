/**
 * The recorded sounds: two MP3 files (racket and court; crowd), each holding every take one after
 * the other. MP3 decoders disagree on how much silence they leave at the start (none to 50 ms,
 * which would be heard as lag), so each file opens with a click at a known time and every take is
 * read relative to where that click turned up.
 */
import { CROWD, HITS, MARKER_S, type Take } from "./sprites.js";

export type HitName = keyof typeof HITS.takes;
export type CrowdName = keyof typeof CROWD.takes;

/** A decoded file; `shift` (s) is how late the decoder made everything in it. */
export interface Sprite<Name extends string> {
  buffer: AudioBuffer;
  shift: number;
  takes: Readonly<Record<Name, readonly Take[]>>;
}

/** The first take starts well after this (s): only the click is before it. */
const MARKER_WINDOW_S = 0.115;
/** The click's middle is this long (s) after its start: 24 samples at 44.1 kHz. */
const MARKER_HALF_S = 12 / 44100;

/** How late (s) the opening click is; 0 when there is none to be found. Pure. */
export function markerShift(data: Float32Array, rate: number): number {
  const n = Math.min(data.length, Math.floor(MARKER_WINDOW_S * rate));
  let at = 0;
  for (let i = 1; i < n; i++) if (Math.abs(data[i]!) > Math.abs(data[at]!)) at = i;
  if (n === 0 || Math.abs(data[at]!) < 0.2) return 0;
  return at / rate - MARKER_S - MARKER_HALF_S;
}

/** The bytes of a sound file. Throws when it cannot be had. */
export async function fetchSound(which: "hits" | "crowd"): Promise<ArrayBuffer> {
  const { file, v } = which === "hits" ? HITS : CROWD;
  const r = await fetch(`${import.meta.env.BASE_URL}audio/${file}?v=${v}`);
  if (!r.ok) throw new Error(`${file}: ${r.status}`);
  return r.arrayBuffer();
}

export async function decodeHits(ctx: BaseAudioContext, bytes: ArrayBuffer): Promise<Sprite<HitName>> {
  const buffer = await ctx.decodeAudioData(bytes);
  return { buffer, shift: markerShift(buffer.getChannelData(0), buffer.sampleRate), takes: HITS.takes };
}

export async function decodeCrowd(ctx: BaseAudioContext, bytes: ArrayBuffer): Promise<Sprite<CrowdName>> {
  const buffer = await ctx.decodeAudioData(bytes);
  return { buffer, shift: markerShift(buffer.getChannelData(0), buffer.sampleRate), takes: CROWD.takes };
}
