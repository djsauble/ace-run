/**
 * Hiding body triangles under garments, shoes, and hair, so skin never pokes through a pose. A part
 * returns one mask per body triangle (nonzero = hidden); view.ts ORs the masks of every part and
 * rebuilds the body's index once. Hidden triangles are gone from the color and the shadow pass.
 *
 * Hide only what is surely covered in every pose: a garment edge that rides up (a sleeve in a
 * reach-back, a hem in a follow-through) must leave skin under it. Mode 'all' (every corner covered)
 * is the safe default; 'any' suits shoes and hair caps, whose edges do not move.
 */
import type { PartContext } from './types';

export function createHideMask(ctx: PartContext): Uint8Array {
  return new Uint8Array(ctx.body.triangles);
}

/** Hide the triangles for which pred(a, b, c, t) holds (a, b, c morph vertices). */
export function hideWhere(ctx: PartContext, mask: Uint8Array, pred: (a: number, b: number, c: number, t: number) => boolean): Uint8Array {
  const tris = ctx.trianglesWhere(pred);
  for (let t = 0; t < tris.length; t++) if (tris[t]) mask[t] = 1;
  return mask;
}

/** Hide triangles by a vertex mask (per morph vertex): when all three corners are set, or any. */
export function hideByVertices(ctx: PartContext, mask: Uint8Array, verts: Uint8Array, mode: 'all' | 'any' = 'all'): Uint8Array {
  return mode === 'all'
    ? hideWhere(ctx, mask, (a, b, c) => !!(verts[a] && verts[b] && verts[c]))
    : hideWhere(ctx, mask, (a, b, c) => !!(verts[a] || verts[b] || verts[c]));
}

/** Hide by a list of body vertices, such as a MakeHuman proxy's delete_verts (FittedProxy.deleteVerts). */
export function hideBodyVertices(ctx: PartContext, mask: Uint8Array, list: ArrayLike<number>, mode: 'all' | 'any' = 'any'): Uint8Array {
  const verts = new Uint8Array(ctx.body.nSkinned);
  for (let i = 0; i < list.length; i++) if (list[i] < verts.length) verts[list[i]] = 1;
  return hideByVertices(ctx, mask, verts, mode);
}

/** The body index with every masked triangle removed (view.ts). */
export function applyHide(index: Uint16Array, masks: readonly (Uint8Array | undefined)[]): Uint16Array {
  const live = masks.filter((m): m is Uint8Array => !!m);
  if (!live.length) return index;
  const n = index.length / 3;
  const out: number[] = [];
  for (let t = 0; t < n; t++) {
    let hidden = false;
    for (const m of live) if (m[t]) { hidden = true; break; }
    if (!hidden) out.push(index[t * 3], index[t * 3 + 1], index[t * 3 + 2]);
  }
  return Uint16Array.from(out);
}
