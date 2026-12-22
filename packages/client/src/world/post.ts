/**
 * The picture's finishing on "high": the scene is drawn once into a multisampled HDR buffer, then
 *
 *   occlusion  half-resolution ambient occlusion from the depth buffer alone (no second scene pass)
 *   bloom      a small mip pyramid, so lamps and LEDs glow without smearing the court
 *   develop    tone mapping, a gentle grade, a vignette and a trace of grain
 *
 * "low" never builds this: it draws straight to the screen with the same tone mapping.
 */
import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

const BLOOM = { threshold: 0.95, knee: 0.35, strength: 0.2, levels: 5 } as const;
const AO = { radiusM: 0.5, strength: 0.85, samples: 10, fadeFromM: 26, fadeToM: 44 } as const;

const QUAD_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const VIEW_POS = /* glsl */ `
uniform highp sampler2D tDepth;
uniform mat4 uProjInv;
vec3 viewPos(vec2 uv) {
  vec4 p = uProjInv * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
`;

const AO_FRAGMENT = /* glsl */ `
varying vec2 vUv;
${VIEW_POS}
uniform vec2 uTexel; // of the depth buffer
uniform float uFocal; // projection scale: metres at 1 m to half-heights
uniform float uAspect;
void main() {
  vec3 p = viewPos(vUv);
  float dist = -p.z;
  float fade = 1.0 - smoothstep(${AO.fadeFromM.toFixed(1)}, ${AO.fadeToM.toFixed(1)}, dist);
  if (fade <= 0.0) { gl_FragColor = vec4(1.0, dist, 0.0, 1.0); return; }
  // The flatter neighbour on each axis gives a clean normal at silhouettes.
  vec3 r = viewPos(vUv + vec2(uTexel.x, 0.0)) - p;
  vec3 l = p - viewPos(vUv - vec2(uTexel.x, 0.0));
  vec3 u = viewPos(vUv + vec2(0.0, uTexel.y)) - p;
  vec3 d = p - viewPos(vUv - vec2(0.0, uTexel.y));
  vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));

  float radius = uFocal * ${AO.radiusM.toFixed(2)} / dist * 0.5;
  float phi = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  float occ = 0.0;
  for (int i = 0; i < ${AO.samples}; i++) {
    float k = (float(i) + 0.5) / ${AO.samples.toFixed(1)};
    float a = phi + float(i) * 2.399963;
    vec2 o = vec2(cos(a) / uAspect, sin(a)) * radius * k;
    vec3 v = viewPos(vUv + o) - p;
    float vv = dot(v, v);
    float vn = dot(v, n) - 0.012 - dist * 0.0012;
    float f = max(0.0, ${(AO.radiusM * AO.radiusM).toFixed(4)} - vv);
    occ += f * f * f * max(0.0, vn / (vv + 0.004));
  }
  float r6 = pow(${AO.radiusM.toFixed(2)}, 6.0);
  float ao = max(0.0, 1.0 - occ * 1.1 / r6 / ${AO.samples.toFixed(1)} * ${AO.radiusM.toFixed(2)});
  gl_FragColor = vec4(mix(1.0, ao, fade), dist, 0.0, 1.0);
}`;

const AO_BLUR_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tAo;
uniform vec2 uStep;
void main() {
  vec2 c = texture2D(tAo, vUv).rg;
  float sum = c.r;
  float w = 1.0;
  for (int i = 1; i <= 3; i++) {
    for (int s = -1; s <= 1; s += 2) {
      vec2 t = texture2D(tAo, vUv + uStep * float(i * s)).rg;
      float k = exp(-float(i * i) * 0.16) * exp(-abs(t.g - c.g) * 9.0);
      sum += t.r * k;
      w += k;
    }
  }
  gl_FragColor = vec4(sum / w, c.g, 0.0, 1.0);
}`;

/** 13-tap downsample; the first level also keeps only what is brighter than the threshold. */
const DOWN_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uPrefilter;
vec3 s(float x, float y) {
  vec3 c = texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb;
  // One bad pixel (NaN) would spread through the whole pyramid.
  return c == c ? min(c, vec3(12.0)) : vec3(0.0);
}
void main() {
  vec3 inner = s(-1.0, -1.0) + s(1.0, -1.0) + s(-1.0, 1.0) + s(1.0, 1.0);
  vec3 cross4 = s(-2.0, 0.0) + s(2.0, 0.0) + s(0.0, -2.0) + s(0.0, 2.0);
  vec3 corner = s(-2.0, -2.0) + s(2.0, -2.0) + s(-2.0, 2.0) + s(2.0, 2.0);
  vec3 c = s(0.0, 0.0) * 0.125 + inner * 0.125 + cross4 * 0.0625 + corner * 0.03125;
  if (uPrefilter > 0.5) {
    float b = max(c.r, max(c.g, c.b));
    float soft = clamp(b - ${(BLOOM.threshold - BLOOM.knee).toFixed(3)}, 0.0, ${(BLOOM.knee * 2).toFixed(3)});
    soft = soft * soft / ${(BLOOM.knee * 4).toFixed(3)};
    c *= max(soft, b - ${BLOOM.threshold.toFixed(3)}) / max(b, 1e-4);
  }
  gl_FragColor = vec4(c, 1.0);
}`;

/** 9-tap tent upsample, added onto the next finer level. */
const UP_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tSrc;
uniform vec2 uTexel;
vec3 s(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 c = s(0.0, 0.0) * 4.0
    + (s(-1.0, 0.0) + s(1.0, 0.0) + s(0.0, -1.0) + s(0.0, 1.0)) * 2.0
    + s(-1.0, -1.0) + s(1.0, -1.0) + s(-1.0, 1.0) + s(1.0, 1.0);
  gl_FragColor = vec4(c / 16.0 * 0.85, 1.0);
}`;

const DEVELOP_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform sampler2D tAo;
uniform float uAo;
uniform float uTime;
uniform float uAspect;
void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  float ao = mix(1.0, texture2D(tAo, vUv).r, uAo * ${AO.strength.toFixed(2)});
  // Lamps and LEDs make their own light: occlusion leaves them alone. It tints cool, not black.
  float lit = smoothstep(0.75, 1.2, max(c.r, max(c.g, c.b)));
  c *= mix(mix(vec3(0.03, 0.05, 0.1), vec3(1.0), ao), vec3(1.0), lit);
  c += texture2D(tBloom, vUv).rgb * ${BLOOM.strength.toFixed(3)};

  // Vignette, in light rather than in ink.
  vec2 q = (vUv - 0.5) * vec2(mix(1.0, uAspect, 0.35), 1.0);
  c *= 1.0 - 0.42 * smoothstep(0.32, 0.95, length(q));

  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>

  // Grade: a touch of contrast around mid grey, cool shadows, warm highlights.
  vec3 g = gl_FragColor.rgb;
  float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
  g = mix(vec3(l), g, 1.07);
  g += vec3(-0.004, 0.0, 0.009) * (1.0 - smoothstep(0.0, 0.35, l));
  g *= mix(vec3(1.0), vec3(1.025, 1.005, 0.965), smoothstep(0.35, 0.95, l));
  gl_FragColor.rgb = max(g, 0.0);
  #include <colorspace_fragment>
  vec3 s = gl_FragColor.rgb;
  s = mix(s, s * s * (3.0 - 2.0 * s), 0.16);

  // Grain: strongest in the mid tones, and it dithers the dark gradients of the arena.
  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  s += n * mix(0.012, 0.022, 4.0 * l * (1.0 - min(l, 1.0)));
  gl_FragColor = vec4(s, 1.0);
}`;

function pass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, extra: THREE.ShaderMaterialParameters = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: QUAD_VERTEX,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    ...extra,
  });
}

const target = () =>
  new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter });

export class Post {
  /** Ambient occlusion on or off (the "medium" level drops it). */
  occlusion = true;
  private readonly main: THREE.WebGLRenderTarget;
  private readonly ao = [target(), target()] as const;
  private readonly mips = Array.from({ length: BLOOM.levels }, target);
  private readonly quad = new FullScreenQuad();
  private time = 0;

  private readonly aoMat = pass(AO_FRAGMENT, {
    tDepth: { value: null },
    uProjInv: { value: new THREE.Matrix4() },
    uTexel: { value: new THREE.Vector2() },
    uFocal: { value: 1 },
    uAspect: { value: 1 },
  });
  private readonly aoBlur = pass(AO_BLUR_FRAGMENT, { tAo: { value: null }, uStep: { value: new THREE.Vector2() } });
  private readonly down = pass(DOWN_FRAGMENT, {
    tSrc: { value: null },
    uTexel: { value: new THREE.Vector2() },
    uPrefilter: { value: 0 },
  });
  private readonly up = pass(
    UP_FRAGMENT,
    { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
    { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, transparent: true },
  );
  private readonly develop = pass(
    DEVELOP_FRAGMENT,
    {
      tScene: { value: null },
      tBloom: { value: null },
      tAo: { value: null },
      uAo: { value: 1 },
      uTime: { value: 0 },
      uAspect: { value: 1 },
    },
    { toneMapped: true },
  );

  constructor(private renderer: THREE.WebGLRenderer) {
    this.main = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.main.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  }

  /** `w` × `h` in drawing-buffer pixels. */
  setSize(w: number, h: number): void {
    this.main.setSize(w, h);
    const half = (n: number, by: number) => Math.max(1, Math.round(n / by));
    for (const t of this.ao) t.setSize(half(w, 2), half(h, 2));
    this.mips.forEach((t, i) => t.setSize(half(w, 2 ** (i + 1)), half(h, 2 ** (i + 1))));
  }

  private draw(material: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(to);
    this.quad.render(this.renderer);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, dtSec: number): void {
    const r = this.renderer;
    const autoClear = r.autoClear;
    r.setRenderTarget(this.main);
    r.render(scene, camera);
    r.autoClear = false;

    if (this.occlusion) {
      const u = this.aoMat.uniforms;
      u.tDepth!.value = this.main.depthTexture;
      u.uProjInv!.value.copy(camera.projectionMatrixInverse);
      u.uTexel!.value.set(1 / this.main.width, 1 / this.main.height);
      u.uFocal!.value = camera.projectionMatrix.elements[5]!;
      u.uAspect!.value = this.main.width / this.main.height;
      this.draw(this.aoMat, this.ao[0]);
      const b = this.aoBlur.uniforms;
      b.tAo!.value = this.ao[0].texture;
      b.uStep!.value.set(1 / this.ao[0].width, 0);
      this.draw(this.aoBlur, this.ao[1]);
      b.tAo!.value = this.ao[1].texture;
      b.uStep!.value.set(0, 1 / this.ao[0].height);
      this.draw(this.aoBlur, this.ao[0]);
    }

    let src: THREE.WebGLRenderTarget = this.main;
    this.mips.forEach((mip, i) => {
      const u = this.down.uniforms;
      u.tSrc!.value = src.texture;
      u.uTexel!.value.set(1 / src.width, 1 / src.height);
      u.uPrefilter!.value = i === 0 ? 1 : 0;
      this.draw(this.down, mip);
      src = mip;
    });
    for (let i = this.mips.length - 1; i > 0; i--) {
      const from = this.mips[i]!;
      this.up.uniforms.tSrc!.value = from.texture;
      this.up.uniforms.uTexel!.value.set(1 / from.width, 1 / from.height);
      this.draw(this.up, this.mips[i - 1]!);
    }

    this.time += dtSec;
    const d = this.develop.uniforms;
    d.tScene!.value = this.main.texture;
    d.tBloom!.value = this.mips[0]!.texture;
    d.tAo!.value = this.ao[0].texture;
    d.uAo!.value = this.occlusion ? 1 : 0;
    d.uTime!.value = this.time;
    d.uAspect!.value = this.main.width / this.main.height;
    this.draw(this.develop, null);
    r.autoClear = autoClear;
  }

  dispose(): void {
    this.main.depthTexture?.dispose();
    this.main.dispose();
    for (const t of [...this.ao, ...this.mips]) t.dispose();
    for (const m of [this.aoMat, this.aoBlur, this.down, this.up, this.develop]) m.dispose();
    this.quad.dispose();
  }
}
