/** Collects flat-shaded, vertex-coloured faces into one mesh: the stands and everything on them. */
import * as THREE from "three";

export type P3 = readonly [number, number, number];

export interface Paint {
  color: string;
  /** Self-lit share: 0 for matter, above 0 for lamps (above 1 the bloom catches it). */
  glow?: number;
}

export class Mold {
  private pos: number[] = [];
  private normal: number[] = [];
  private color: number[] = [];
  /** Ambient occlusion, glow. */
  private aux: number[] = [];
  private index: number[] = [];
  private c = new THREE.Color();

  /** A quad a→b→c→d, anticlockwise seen from its front; `ao` per corner. */
  quad(a: P3, b: P3, c: P3, d: P3, paint: Paint, ao: readonly [number, number, number, number] = [1, 1, 1, 1]): void {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]] as const;
    let nx = u[1] * v[2] - u[2] * v[1];
    let ny = u[2] * v[0] - u[0] * v[2];
    let nz = u[0] * v[1] - u[1] * v[0];
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const base = this.pos.length / 3;
    this.c.set(paint.color);
    [a, b, c, d].forEach((p, i) => {
      this.pos.push(...p);
      this.normal.push(nx, ny, nz);
      this.color.push(this.c.r, this.c.g, this.c.b);
      this.aux.push(ao[i]!, paint.glow ?? 0);
    });
    this.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** A box of size (w, h, d) standing on `y`, turned by `yaw`; its foot is shaded to `foot`. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, paint: Paint, yaw = 0, foot = 1): void {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const p = (lx: number, ly: number, lz: number): P3 => [x + lx * c + lz * s, y + ly, z - lx * s + lz * c];
    const W = w / 2;
    const D = d / 2;
    const side: [number, number, number, number] = [foot, foot, 1, 1];
    this.quad(p(-W, 0, D), p(W, 0, D), p(W, h, D), p(-W, h, D), paint, side);
    this.quad(p(W, 0, -D), p(-W, 0, -D), p(-W, h, -D), p(W, h, -D), paint, side);
    this.quad(p(W, 0, D), p(W, 0, -D), p(W, h, -D), p(W, h, D), paint, side);
    this.quad(p(-W, 0, -D), p(-W, 0, D), p(-W, h, D), p(-W, h, -D), paint, side);
    this.quad(p(-W, h, D), p(W, h, D), p(W, h, -D), p(-W, h, -D), paint);
    this.quad(p(-W, 0, -D), p(W, 0, -D), p(W, 0, D), p(-W, 0, D), paint, [foot, foot, foot, foot]);
  }

  /** A square bar between two points. */
  bar(a: P3, b: P3, r: number, paint: Paint): void {
    const from = new THREE.Vector3(...a);
    const dir = new THREE.Vector3(...b).sub(from);
    const side = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) > 0.9 * dir.length() ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).setLength(r);
    const up = new THREE.Vector3().crossVectors(side, dir).setLength(r);
    const at = (end: number, i: number): P3 => {
      const su = i === 0 || i === 3 ? 1 : -1;
      const uu = i < 2 ? 1 : -1;
      return [
        from.x + dir.x * end + side.x * su + up.x * uu,
        from.y + dir.y * end + side.y * su + up.y * uu,
        from.z + dir.z * end + side.z * su + up.z * uu,
      ];
    };
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(at(0, j), at(0, i), at(1, i), at(1, j), paint);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normal, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.color, 3));
    g.setAttribute("aux", new THREE.Float32BufferAttribute(this.aux, 2));
    g.setIndex(this.index);
    return g;
  }
}
