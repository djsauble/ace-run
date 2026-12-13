/**
 * Quadric-error mesh simplification by half-edge collapse. Vertices never move, so they stay on the
 * field's surface and keep their field normals. Open-boundary vertices are locked, which keeps the
 * overlap between meshing regions intact.
 */

export interface Decimated {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export function decimate(positions: Float32Array, normals: Float32Array, indices: Uint32Array, targetTris: number): Decimated {
  const nv = positions.length / 3;
  let nf = indices.length / 3;
  if (nf <= targetTris) return { positions, normals, indices };
  const F = Int32Array.from(indices);
  const faceAlive = new Uint8Array(nf).fill(1);
  const vAlive = new Uint8Array(nv).fill(1);
  const Q = new Float64Array(nv * 10);
  const vfaces: number[][] = Array.from({ length: nv }, () => []);

  // Plane quadrics, area weighted.
  for (let f = 0; f < nf; f++) {
    const a = F[f * 3], b = F[f * 3 + 1], c = F[f * 3 + 2];
    vfaces[a].push(f); vfaces[b].push(f); vfaces[c].push(f);
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az;
    const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-14) continue;
    const area = len * 0.5;
    nx /= len; ny /= len; nz /= len;
    const d = -(nx * ax + ny * ay + nz * az);
    const q = [nx * nx, nx * ny, nx * nz, nx * d, ny * ny, ny * nz, ny * d, nz * nz, nz * d, d * d];
    for (const v of [a, b, c]) for (let k = 0; k < 10; k++) Q[v * 10 + k] += q[k] * area;
  }

  // Boundary vertices: on an edge used by one face.
  const locked = new Uint8Array(nv);
  const edgeCount = new Map<number, number>();
  const ekey = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
  for (let f = 0; f < nf; f++) {
    for (let e = 0; e < 3; e++) {
      const a = F[f * 3 + e], b = F[f * 3 + ((e + 1) % 3)];
      const k = ekey(a, b);
      edgeCount.set(k, (edgeCount.get(k) ?? 0) + 1);
    }
  }
  for (const [k, n] of edgeCount) {
    if (n !== 2) {
      locked[Math.floor(k / nv)] = 1;
      locked[k % nv] = 1;
    }
  }

  const quad = (o: number, x: number, y: number, z: number) =>
    Q[o] * x * x + 2 * Q[o + 1] * x * y + 2 * Q[o + 2] * x * z + 2 * Q[o + 3] * x
    + Q[o + 4] * y * y + 2 * Q[o + 5] * y * z + 2 * Q[o + 6] * y
    + Q[o + 7] * z * z + 2 * Q[o + 8] * z + Q[o + 9];
  const cost = (from: number, to: number): number => {
    const x = positions[to * 3], y = positions[to * 3 + 1], z = positions[to * 3 + 2];
    const s = quad(from * 10, x, y, z) + quad(to * 10, x, y, z);
    // Prefer short edges a little, so triangles stay well shaped.
    const dx = positions[from * 3] - x, dy = positions[from * 3 + 1] - y, dz = positions[from * 3 + 2] - z;
    return Math.max(0, s) + (dx * dx + dy * dy + dz * dz) * 1e-6;
  };

  // Binary heap of candidate collapses (from -> to), invalidated by vertex stamps.
  const stamp = new Int32Array(nv);
  let hCost = new Float64Array(1024), hFrom = new Int32Array(1024), hTo = new Int32Array(1024), hStamp = new Int32Array(1024);
  let hn = 0;
  const grow = () => {
    const n = hCost.length * 2;
    const c = new Float64Array(n); c.set(hCost); hCost = c;
    const f = new Int32Array(n); f.set(hFrom); hFrom = f;
    const t = new Int32Array(n); t.set(hTo); hTo = t;
    const s = new Int32Array(n); s.set(hStamp); hStamp = s;
  };
  const swap = (i: number, j: number) => {
    const c = hCost[i]; hCost[i] = hCost[j]; hCost[j] = c;
    let u = hFrom[i]; hFrom[i] = hFrom[j]; hFrom[j] = u;
    u = hTo[i]; hTo[i] = hTo[j]; hTo[j] = u;
    u = hStamp[i]; hStamp[i] = hStamp[j]; hStamp[j] = u;
  };
  const push = (from: number, to: number) => {
    if (locked[from]) return;
    if (hn >= hCost.length) grow();
    let i = hn++;
    hCost[i] = cost(from, to); hFrom[i] = from; hTo[i] = to;
    hStamp[i] = stamp[from] * 65536 + (stamp[to] & 0xffff);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hCost[p] <= hCost[i]) break;
      swap(i, p);
      i = p;
    }
  };
  const pop = () => {
    hn--;
    swap(0, hn);
    let i = 0;
    for (;;) {
      const l = i * 2 + 1, r = l + 1;
      let m = i;
      if (l < hn && hCost[l] < hCost[m]) m = l;
      if (r < hn && hCost[r] < hCost[m]) m = r;
      if (m === i) break;
      swap(i, m);
      i = m;
    }
  };

  const neighbors = (v: number, out: Set<number>) => {
    out.clear();
    for (const f of vfaces[v]) {
      if (!faceAlive[f]) continue;
      for (let e = 0; e < 3; e++) {
        const u = F[f * 3 + e];
        if (u !== v) out.add(u);
      }
    }
    return out;
  };
  const nA = new Set<number>(), nB = new Set<number>();
  for (const k of edgeCount.keys()) {
    const a = Math.floor(k / nv), b = k % nv;
    push(a, b);
    push(b, a);
  }

  const faceNormal = (f: number, sub: number, by: number, out: number[]) => {
    let p0 = F[f * 3], p1 = F[f * 3 + 1], p2 = F[f * 3 + 2];
    if (p0 === sub) p0 = by;
    if (p1 === sub) p1 = by;
    if (p2 === sub) p2 = by;
    const ax = positions[p0 * 3], ay = positions[p0 * 3 + 1], az = positions[p0 * 3 + 2];
    const ux = positions[p1 * 3] - ax, uy = positions[p1 * 3 + 1] - ay, uz = positions[p1 * 3 + 2] - az;
    const vx = positions[p2 * 3] - ax, vy = positions[p2 * 3 + 1] - ay, vz = positions[p2 * 3 + 2] - az;
    out[0] = uy * vz - uz * vy; out[1] = uz * vx - ux * vz; out[2] = ux * vy - uy * vx;
    const l = Math.hypot(out[0], out[1], out[2]) || 1;
    out[0] /= l; out[1] /= l; out[2] /= l;
    return l;
  };
  const n0 = [0, 0, 0], n1 = [0, 0, 0];

  while (nf > targetTris && hn > 0) {
    const from = hFrom[0], to = hTo[0], st = hStamp[0];
    pop();
    if (!vAlive[from] || !vAlive[to]) continue;
    if (st !== stamp[from] * 65536 + (stamp[to] & 0xffff)) continue;
    // Link condition: an interior edge shares exactly two neighbors.
    neighbors(from, nA);
    neighbors(to, nB);
    if (!nA.has(to)) continue;
    let common = 0;
    for (const u of nA) if (nB.has(u)) common++;
    if (common !== 2) continue;
    // No folded or sliver faces.
    let ok = true;
    for (const f of vfaces[from]) {
      if (!faceAlive[f]) continue;
      const has = F[f * 3] === to || F[f * 3 + 1] === to || F[f * 3 + 2] === to;
      if (has) continue;
      faceNormal(f, -1, -1, n0);
      const l = faceNormal(f, from, to, n1);
      if (l < 1e-12 || n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < 0.3) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    // Collapse.
    for (const f of vfaces[from]) {
      if (!faceAlive[f]) continue;
      const has = F[f * 3] === to || F[f * 3 + 1] === to || F[f * 3 + 2] === to;
      if (has) {
        faceAlive[f] = 0;
        nf--;
      } else {
        for (let e = 0; e < 3; e++) if (F[f * 3 + e] === from) F[f * 3 + e] = to;
        vfaces[to].push(f);
      }
    }
    vAlive[from] = 0;
    for (let k = 0; k < 10; k++) Q[to * 10 + k] += Q[from * 10 + k];
    // Only edges touching `to` changed cost; the stamp retires their old entries.
    stamp[to]++;
    neighbors(to, nB);
    for (const u of nB) {
      push(u, to);
      push(to, u);
    }
    vfaces[to] = vfaces[to].filter((f) => faceAlive[f]);
  }

  // Compact.
  const remap = new Int32Array(nv).fill(-1);
  let count = 0;
  const outIdx: number[] = [];
  for (let f = 0; f < indices.length / 3; f++) {
    if (!faceAlive[f]) continue;
    for (let e = 0; e < 3; e++) {
      const v = F[f * 3 + e];
      if (remap[v] < 0) remap[v] = count++;
      outIdx.push(remap[v]);
    }
  }
  const p = new Float32Array(count * 3), n = new Float32Array(count * 3);
  for (let v = 0; v < nv; v++) {
    const r = remap[v];
    if (r < 0) continue;
    p[r * 3] = positions[v * 3]; p[r * 3 + 1] = positions[v * 3 + 1]; p[r * 3 + 2] = positions[v * 3 + 2];
    n[r * 3] = normals[v * 3]; n[r * 3 + 1] = normals[v * 3 + 1]; n[r * 3 + 2] = normals[v * 3 + 2];
  }
  return { positions: p, normals: n, indices: Uint32Array.from(outIdx) };
}
