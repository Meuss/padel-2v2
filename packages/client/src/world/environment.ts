/**
 * What shiny things reflect: the real arena, captured once from the middle of the court into a cube
 * map (sharp, for the glass) and its blurred version (for every other material), and on "high" a
 * live mirror image of the players in the far back glass.
 */
import * as THREE from "three";

const CUBE_PX = 512;
const MIRROR_PX = { w: 1024, h: 512 } as const;
/** Objects on this layer appear in the mirror image. */
export const MIRROR_LAYER = 3;

/** Where the arena is captured from: over the net's band, so the net hides nothing. */
const CAPTURE_AT = new THREE.Vector3(0, 2, 0);

export class ArenaCapture {
  private cube: THREE.WebGLCubeRenderTarget;
  private camera: THREE.CubeCamera;
  private pmrem: THREE.WebGLRenderTarget | null = null;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.cube = new THREE.WebGLCubeRenderTarget(CUBE_PX, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.camera = new THREE.CubeCamera(0.1, 120, this.cube);
    this.camera.position.copy(CAPTURE_AT);
    this.camera.updateMatrixWorld();
  }

  /** Capture `scene` with `hidden` left out, and light it with the result. Returns the sharp cube. */
  capture(scene: THREE.Scene, hidden: readonly THREE.Object3D[]): { env: THREE.CubeTexture; from: THREE.Vector3 } {
    const were = hidden.map((o) => o.visible);
    for (const o of hidden) o.visible = false;
    this.camera.update(this.renderer, scene);
    hidden.forEach((o, i) => (o.visible = were[i]!));

    const gen = new THREE.PMREMGenerator(this.renderer);
    const next = gen.fromCubemap(this.cube.texture);
    scene.environment = next.texture;
    this.pmrem?.dispose();
    this.pmrem = next;
    gen.dispose();
    return { env: this.cube.texture, from: CAPTURE_AT };
  }
}

/** Renders the mirror layer as seen in the plane z = `z`. */
export class GlassMirror {
  readonly target = new THREE.WebGLRenderTarget(MIRROR_PX.w, MIRROR_PX.h, { type: THREE.HalfFloatType });
  /** World position → the mirror image's UVs (projective). */
  readonly matrix = new THREE.Matrix4();
  private camera = new THREE.PerspectiveCamera();
  private readonly bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  private readonly eye = new THREE.Vector3();
  private readonly look = new THREE.Vector3();

  constructor(private renderer: THREE.WebGLRenderer) {
    this.camera.layers.set(MIRROR_LAYER);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, z: number): void {
    const c = this.camera;
    camera.updateMatrixWorld();
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(this.look).add(this.eye);
    c.position.set(this.eye.x, this.eye.y, 2 * z - this.eye.z);
    this.look.z = 2 * z - this.look.z;
    c.up.set(0, 1, 0);
    c.lookAt(this.look);
    c.projectionMatrix.copy(camera.projectionMatrix);
    // A mirrored view is flipped left to right: flip any sideways shift of the picture with it.
    c.projectionMatrix.elements[8]! *= -1;
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    c.updateMatrixWorld();
    this.matrix.multiplyMatrices(this.bias, c.projectionMatrix).multiply(c.matrixWorldInverse);

    const background = scene.background;
    const fog = scene.fog;
    scene.background = null;
    scene.fog = null;
    const old = this.renderer.getRenderTarget();
    const alpha = this.renderer.getClearAlpha();
    this.renderer.setClearAlpha(0);
    this.renderer.setRenderTarget(this.target);
    this.renderer.clear();
    this.renderer.render(scene, c);
    this.renderer.setRenderTarget(old);
    this.renderer.setClearAlpha(alpha);
    scene.background = background;
    scene.fog = fog;
  }

  dispose(): void {
    this.target.dispose();
  }
}
