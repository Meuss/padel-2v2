/** Pro Tour Broadcast palette, taken from the approved comp. Single source of colour for the world. */
export const PALETTE = {
  /** Cerulean, as in the comp: it renders about rgb(70, 135, 200) under the floodlights. */
  turf: "#2470b8",
  surround: "#12253f",
  lines: "#f4f7ff",
  /** Silica sand swept over the turf. */
  sand: "#c3ccd1",
  steel: "#2b323d",
  /** Zinc of the clamps and bolts that hold the glass. */
  clamp: "#8d96a3",
  /** Wire of the cage's mesh: bright galvanised metal, so the side walls read against dark stands. */
  mesh: "#b4c0cf",
  /** What the wire gives back whatever the angle: the glow of a lit hall on zinc. */
  meshSheen: "#2c3848",
  /** Rails that carry the mesh: a lighter steel than the posts, to draw the wall's outline. */
  rail: "#75839a",
  glassTint: "#9fc4dc",
  /** Polished edge of a tempered pane. */
  glassEdge: "#a9d6cf",
  /** The net's cord and its band. */
  net: "#14171d",
  tape: "#eceff4",
  ground: "#070a12",
  sky: "#05070d",
  ledBackground: "#0b1a3a",
  ledText: "#ffffff",
  azul: "#62b0ff",
  rojo: "#d8383a",
  ball: "#e4f23a",
  /** Timing arc and label: perfect is green; early and late share amber (the label tells them apart). */
  timingPerfect: "#7bd13a",
  timingEarly: "#f5a524",
  timingLate: "#f5a524",
} as const;
