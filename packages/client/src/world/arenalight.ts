/**
 * How light falls outside the court. The scene's lights are aimed at the court and Three.js
 * cannot keep them off the stands, so everything around the court is shaded here instead, by one
 * GLSL function shared by the stands, the crowd and the props: spill from the rig, the turf's
 * blue bounce fading with distance, a rim from the back lights, and two follow spots that sweep
 * the crowd when it celebrates. The court stays the brightest thing in the picture.
 */
import * as THREE from "three";

export const ARENA_HAZE = "#0a1226";

/** Uniforms shared (by reference) by every arena material. */
export function arenaUniforms() {
  return {
    uTime: { value: 0 },
    /** The ball, for the heads that follow it. */
    uBall: { value: new THREE.Vector3(0, 1, 0) },
    /** 0..1: how loud the celebration is now. */
    uCheer: { value: 0 },
    /** Seconds since the celebration began, and how long it lasts. */
    uCheerT: { value: 100 },
    uCheerLen: { value: 1 },
    /** +1 Azul won it, -1 Rojo, 0 nobody in particular. */
    uCheerTeam: { value: 0 },
    /** 0..1: the crowd holds its breath. */
    uGasp: { value: 0 },
    uSpotA: { value: new THREE.Vector3(0, 0, 0) },
    uSpotB: { value: new THREE.Vector3(0, 0, 0) },
    uSpotColor: { value: new THREE.Color(0, 0, 0) },
    uHaze: { value: new THREE.Color(ARENA_HAZE) },
  };
}
export type ArenaUniforms = ReturnType<typeof arenaUniforms>;

export const LIGHT_GLSL = /* glsl */ `
uniform float uTime;
uniform vec3 uSpotA;
uniform vec3 uSpotB;
uniform vec3 uSpotColor;
uniform vec3 uHaze;

/** Light arriving at p (world) on a surface facing n; ao darkens what neighbours hide. */
vec3 arenaLight(vec3 p, vec3 n, float ao) {
  // Bounce off the bright turf: from the nearest point of the court.
  vec3 toCourt = vec3(clamp(p.x, -4.0, 4.0), 0.4, clamp(p.z, -9.0, 9.0)) - p;
  float dc = length(toCourt);
  float bounce = max(0.0, dot(n, toCourt / dc) * 0.7 + 0.3) * 26.0 / (26.0 + dc * dc);
  // The rig over the court: full on the apron, only its spill past the barrier.
  vec3 toRig = vec3(clamp(p.x, -5.0, 5.0), 10.5, clamp(p.z, -8.0, 8.0)) - p;
  float dr = length(toRig.xz);
  float rig = max(0.0, dot(n, normalize(toRig)));
  float pool = mix(0.22, 1.0, 1.0 - smoothstep(1.6, 4.4, dr)) / (1.0 + 0.012 * dr * dr);
  // Back lights on the hall's walls: a cool rim on shoulders, hair and rails.
  vec3 outward = normalize(vec3(p.x, 0.0, p.z * 0.6) + 1e-4);
  float rim = pow(max(0.0, dot(n, normalize(outward * 0.9 + vec3(0.0, 0.75, 0.0)))), 2.0);
  vec3 light = vec3(0.030, 0.040, 0.075) * (0.6 + 0.4 * n.y);
  light += vec3(0.60, 0.74, 1.00) * bounce * 0.60;
  light += vec3(1.00, 0.93, 0.84) * rig * pool * 1.15;
  light += vec3(0.36, 0.50, 1.00) * rim * 0.20;
  // Celebration: soft-edged follow spots.
  float sa = exp(-dot(p.xz - uSpotA.xz, p.xz - uSpotA.xz) * 0.09);
  float sb = exp(-dot(p.xz - uSpotB.xz, p.xz - uSpotB.xz) * 0.09);
  light += uSpotColor * (sa + sb) * (0.45 + 0.55 * max(0.0, n.y));
  return light * ao;
}

/** Haze between the camera and p. */
vec3 arenaHaze(vec3 color, float dist) {
  float f = 1.0 - exp(-max(0.0, dist - 18.0) * 0.0105);
  return mix(color, uHaze, f);
}
`;
