/** Ribbons, screen icons, and ground decals, each drawn twice: once normally, once as a faint ghost where hidden. */
import {
  BufferAttribute, BufferGeometry, Color, Group, Mesh, PlaneGeometry, Uint32BufferAttribute, type ShaderMaterial, type Vector2,
} from 'three';
import { decalMaterial, iconMaterial, ribbonMaterial, type IconShape, type RibbonStyle } from './materials';

export type HeightFn = (x: number, z: number) => number;

/** Frame data every effect shader reads. */
export interface FrameUniforms {
  resolution: Vector2;
  focal: number;
  time: number;
}

abstract class Pair {
  readonly object = new Group();
  protected readonly mats: ShaderMaterial[] = [];
  readonly color = new Color(1, 1, 1);

  protected addPair(geometry: BufferGeometry, main: ShaderMaterial, ghost: ShaderMaterial | null, order: number): void {
    for (const [m, o] of [[main, order], [ghost, order + 1]] as const) {
      if (!m) continue;
      const mesh = new Mesh(geometry, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = o;
      mesh.raycast = () => {};
      this.object.add(mesh);
      this.mats.push(m);
    }
  }

  setVisible(v: boolean): void {
    this.object.visible = v;
  }

  setColor(linear: Color): void {
    this.color.copy(linear);
    for (const m of this.mats) m.uniforms.uColor.value.copy(linear);
  }

  frame(f: FrameUniforms): void {
    for (const m of this.mats) {
      m.uniforms.uResolution.value.copy(f.resolution);
      m.uniforms.uTime.value = f.time;
      if (m.uniforms.uFocal) m.uniforms.uFocal.value = f.focal;
    }
  }

  dispose(): void {
    for (const m of this.mats) m.dispose();
  }
}

const RIBBON_ATTRS = ['position', 'aPrev', 'aNext', 'aSide', 'aU', 'aT'] as const;

/** A polyline drawn as a screen-facing strip of a given pixel width. */
export class Ribbon extends Pair {
  private readonly geo = new BufferGeometry();
  private capacity = 0;
  private pos!: Float32Array;
  private prev!: Float32Array;
  private next!: Float32Array;
  private side!: Float32Array;
  private u!: Float32Array;
  private t!: Float32Array;
  /** Total length of the last polyline (m). */
  length = 0;

  constructor(style: RibbonStyle, order: number, ghost = true) {
    super();
    this.ensure(64);
    this.addPair(this.geo, ribbonMaterial(style, false), ghost ? ribbonMaterial(style, true) : null, order);
  }

  private ensure(n: number): void {
    if (n <= this.capacity) return;
    let cap = Math.max(64, this.capacity);
    while (cap < n) cap *= 2;
    this.capacity = cap;
    const v = cap * 2;
    this.pos = new Float32Array(v * 3);
    this.prev = new Float32Array(v * 3);
    this.next = new Float32Array(v * 3);
    this.side = new Float32Array(v);
    this.u = new Float32Array(v);
    this.t = new Float32Array(v);
    const idx = new Uint32Array((cap - 1) * 6);
    for (let i = 0; i < cap - 1; i++) {
      const a = i * 2;
      idx.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6);
    }
    this.geo.setAttribute('position', new BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aPrev', new BufferAttribute(this.prev, 3));
    this.geo.setAttribute('aNext', new BufferAttribute(this.next, 3));
    this.geo.setAttribute('aSide', new BufferAttribute(this.side, 1));
    this.geo.setAttribute('aU', new BufferAttribute(this.u, 1));
    this.geo.setAttribute('aT', new BufferAttribute(this.t, 1));
    this.geo.setIndex(new Uint32BufferAttribute(idx, 1));
  }

  /** `pts` holds `count` xyz triples. */
  setPoints(pts: ArrayLike<number>, count: number): void {
    if (count < 2) {
      this.geo.setDrawRange(0, 0);
      this.length = 0;
      return;
    }
    this.ensure(count);
    let acc = 0;
    for (let i = 0; i < count; i++) {
      if (i > 0) {
        const dx = pts[i * 3] - pts[i * 3 - 3];
        const dy = pts[i * 3 + 1] - pts[i * 3 - 2];
        const dz = pts[i * 3 + 2] - pts[i * 3 - 1];
        acc += Math.sqrt(dx * dx + dy * dy + dz * dz);
      }
      const p = Math.max(0, i - 1);
      const n = Math.min(count - 1, i + 1);
      for (let s = 0; s < 2; s++) {
        const v = i * 2 + s;
        for (let c = 0; c < 3; c++) {
          this.pos[v * 3 + c] = pts[i * 3 + c];
          this.prev[v * 3 + c] = pts[p * 3 + c];
          this.next[v * 3 + c] = pts[n * 3 + c];
        }
        this.side[v] = s === 0 ? -1 : 1;
        this.u[v] = acc;
      }
    }
    this.length = acc;
    const inv = acc > 0 ? 1 / acc : 0;
    for (let v = 0; v < count * 2; v++) this.t[v] = this.u[v] * inv;
    for (const name of RIBBON_ATTRS) {
      const a = this.geo.getAttribute(name) as BufferAttribute;
      a.needsUpdate = true;
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * 2 * a.itemSize);
    }
    this.geo.setDrawRange(0, (count - 1) * 6);
  }

  override dispose(): void {
    super.dispose();
    this.geo.dispose();
  }
}

const quad = new PlaneGeometry(1, 1);

/** A fixed-pixel-size shape pinned to a world point. */
export class Icon extends Pair {
  constructor(shape: IconShape, sizePx: number, order: number) {
    super();
    this.addPair(quad, iconMaterial(shape, sizePx, false), iconMaterial(shape, sizePx, true), order);
  }

  /** Screen offset in pixels; +y is up. */
  setOffset(x: number, y: number): void {
    for (const m of this.mats) m.uniforms.uOffsetPx.value.set(x, y);
  }

  setSize(px: number): void {
    for (const m of this.mats) m.uniforms.uSizePx.value = px;
  }
}

const SEGMENTS = 56;

/** A ring or a filled disc laid on the ground. */
export class Decal extends Pair {
  private readonly geo = new BufferGeometry();
  private readonly pos = new Float32Array((SEGMENTS + 1) * 2 * 3);
  private readonly last = new Float64Array([NaN, NaN, NaN, NaN, NaN]);
  private lastHeight: HeightFn | null = null;

  /** innerFrac 0 makes a filled disc. Edge fractions are of the band width. */
  constructor(private innerFrac: number, innerEdge: number, outerEdge: number, order: number) {
    super();
    const r = new Float32Array((SEGMENTS + 1) * 2);
    const idx: number[] = [];
    for (let i = 0; i <= SEGMENTS; i++) {
      r[i * 2] = 0;
      r[i * 2 + 1] = 1;
      if (i < SEGMENTS) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    this.geo.setAttribute('position', new BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aR', new BufferAttribute(r, 1));
    this.geo.setIndex(idx);
    this.addPair(this.geo, decalMaterial(innerEdge, outerEdge), null, order);
  }

  /** Forget the last placement, so the next place() lays it again (the ground changed). */
  invalidate(): void {
    this.last[0] = NaN;
  }

  /** Lay the shape at (x, z) with outer radius `radius`, hugging `height`. */
  place(x: number, y: number, z: number, radius: number, height: HeightFn | null): void {
    const k = this.last;
    const hk = height ? 1 : 0;
    // Re-lay only when it moved or resized noticeably; the ring follows the camera distance.
    if (Math.abs(k[0] - x) < 0.01 && Math.abs(k[1] - y) < 0.01 && Math.abs(k[2] - z) < 0.01 && Math.abs(k[3] - radius) < radius * 0.02 && k[4] === hk && height === this.lastHeight) return;
    k[0] = x; k[1] = y; k[2] = z; k[3] = radius; k[4] = hk;
    this.lastHeight = height;
    const ri = radius * this.innerFrac;
    const lift = 0.04 + radius * 0.01;
    for (let i = 0; i <= SEGMENTS; i++) {
      const a = (i / SEGMENTS) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      for (let k = 0; k < 2; k++) {
        const r = k === 0 ? ri : radius;
        const px = x + c * r;
        const pz = z + s * r;
        const v = (i * 2 + k) * 3;
        this.pos[v] = px;
        this.pos[v + 1] = (height ? height(px, pz) : y) + lift;
        this.pos[v + 2] = pz;
      }
    }
    (this.geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
  }

  override dispose(): void {
    super.dispose();
    this.geo.dispose();
  }
}
