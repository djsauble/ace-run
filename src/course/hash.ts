/**
 * A fixed bucket grid for treesNear and rocksNear. An item is found when the distance to its
 * center is at most the search radius plus the item's own radius, as in makeTestWorld.
 */
export class ItemHash<T extends { x: number; z: number }> {
  private readonly ox: number;
  private readonly oz: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly start: Int32Array;
  private readonly items: T[];
  private readonly radius: Float64Array;
  private readonly maxR: number;

  constructor(
    list: T[],
    radiusOf: (t: T) => number,
    bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
    private readonly cell = 8,
  ) {
    this.ox = bounds.minX;
    this.oz = bounds.minZ;
    this.cols = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / cell) + 1);
    this.rows = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ) / cell) + 1);
    const nb = this.cols * this.rows;
    const bucketOf = list.map((t) => this.bucket(t.x, t.z));
    const count = new Int32Array(nb + 1);
    for (const b of bucketOf) count[b + 1]++;
    for (let i = 0; i < nb; i++) count[i + 1] += count[i];
    const fill = new Int32Array(nb);
    const items = new Array<T>(list.length);
    const radius = new Float64Array(list.length);
    let maxR = 0;
    list.forEach((t, i) => {
      const b = bucketOf[i];
      const k = count[b] + fill[b]++;
      items[k] = t;
      radius[k] = radiusOf(t);
      maxR = Math.max(maxR, radius[k]);
    });
    this.start = count;
    this.items = items;
    this.radius = radius;
    this.maxR = maxR;
  }

  near(x: number, z: number, r: number, out: T[]): T[] {
    out.length = 0;
    if (this.items.length === 0) return out;
    const reach = r + this.maxR;
    const c0 = Math.max(0, Math.floor((x - reach - this.ox) / this.cell));
    const c1 = Math.min(this.cols - 1, Math.floor((x + reach - this.ox) / this.cell));
    const r0 = Math.max(0, Math.floor((z - reach - this.oz) / this.cell));
    const r1 = Math.min(this.rows - 1, Math.floor((z + reach - this.oz) / this.cell));
    for (let row = r0; row <= r1; row++) {
      for (let col = c0; col <= c1; col++) {
        const b = row * this.cols + col;
        for (let k = this.start[b]; k < this.start[b + 1]; k++) {
          const t = this.items[k];
          const lim = r + this.radius[k];
          const dx = t.x - x;
          const dz = t.z - z;
          if (dx * dx + dz * dz <= lim * lim) out.push(t);
        }
      }
    }
    return out;
  }

  private bucket(x: number, z: number): number {
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor((x - this.ox) / this.cell)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor((z - this.oz) / this.cell)));
    return r * this.cols + c;
  }
}
