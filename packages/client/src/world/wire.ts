/**
 * Wire grids (the cage's mesh, the net) as a filtered pattern rather than a texture: each pixel
 * gets the exact share of it the wires cover, so a grid seen from across the court dissolves into
 * an even veil instead of crawling with moiré, and up close it is crisp square wire.
 */
import * as THREE from "three";

const GRID = /* glsl */ `
/** Share of the pixel covered by wires \`w\` cells thick (upright, level); \`uv\` counts cells. */
float wireCoverage(vec2 uv, vec2 w) {
  vec2 fw = max(fwidth(uv), vec2(1e-4));
  vec2 d = 0.5 - abs(fract(uv) - 0.5);
  vec2 c = clamp((w * 0.5 + fw * 0.5 - d) / fw, 0.0, 1.0) * min(vec2(1.0), w / fw);
  // Once a pixel spans a good part of a cell the average is the honest answer.
  c = mix(c, w, clamp(fw * 2.0 - 0.6, 0.0, 1.0));
  return 1.0 - (1.0 - c.x) * (1.0 - c.y);
}
`;

/** The densest a fence gets along a wall seen edge-on: the stands stay visible through it. */
const GRAZING_MAX = 0.22;
/** A fence's heavier wires: one in this many, this share of their own wider cell; they still show as a grid from across the court. */
const HEAVY_EVERY = 4;
const HEAVY_WIRE = 0.065;

/**
 * Turn `material` (with UVs counting cells) into a wire grid `wire` cells thick. With `round`, the
 * upright wires keep their thickness while the gaps between them narrow with the angle, as a real
 * fence closes up when you look along it.
 */
export function applyWire(material: THREE.MeshStandardMaterial, wire: number, round = false): void {
  material.transparent = true;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  material.defines = { ...material.defines, USE_UV: "", WIRE: wire.toFixed(4) };
  const before = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    const cover = round
      ? `
        float facing = max(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.05);
        float fine = wireCoverage(vUv, vec2(min(${GRAZING_MAX}, WIRE / facing), WIRE));
        float heavy = wireCoverage(vUv / ${HEAVY_EVERY.toFixed(1)}, vec2(min(${GRAZING_MAX}, ${HEAVY_WIRE} / facing), ${HEAVY_WIRE}));
        diffuseColor.a *= (1.0 - (1.0 - fine) * (1.0 - heavy)) * mix(1.0, 0.55, smoothstep(0.5, 1.0, facing)); // thinner square-on: the score screens show through`
      : "diffuseColor.a *= wireCoverage(vUv, vec2(WIRE));";
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${GRID}`)
      .replace("#include <alphamap_fragment>", cover);
  };
  material.customProgramCacheKey = () => `wire:${wire}:${round}:${before.toString().length}`;
}
