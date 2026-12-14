import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GolferDef } from '../../../core/types';
import type { HumanAsset } from '../../human/asset';
import { bindBody } from '../../human/bind';
import { morph, shapeParams, targetWeights } from '../../human/shape';
import { bi, buildRig, type Rig } from '../rig';

/** The game's body asset, read from disk: only what binding a body needs. */
export function loadAssetFromDisk(): HumanAsset {
  const dir = join(__dirname, '..', '..', '..', '..', 'public', 'assets', 'human');
  const man = JSON.parse(readFileSync(join(dir, 'human.json'), 'utf8'));
  const b = readFileSync(join(dir, 'human.bin'));
  const buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  type Ctor<T> = new (buf: ArrayBuffer, offset: number, length: number) => T;
  const sec = <T,>(name: string, C: Ctor<T>) => new C(buf, man.sections[name].offset, man.sections[name].length);
  const tIdx = sec('tIdx', Uint16Array), tDelta = sec('tDelta', Int16Array);
  const targets = new Map();
  for (const t of man.targets) targets.set(t.name, { name: t.name, idx: tIdx.subarray(t.start, t.start + t.count), delta: tDelta.subarray(t.start * 3, (t.start + t.count) * 3), scale: t.scale });
  const boneIndex = new Map<string, number>(man.bones.map((x: { name: string }, i: number) => [x.name, i]));
  const bones = man.bones.map((x: { name: string; parent: string | null; head: number; tail: number }) => ({ name: x.name, parent: x.parent ? boneIndex.get(x.parent) : -1, head: x.head, tail: x.tail }));
  const skinIdx = sec('skinIdx', Uint8Array);
  return {
    counts: { ...man.counts, skinned: skinIdx.length / 4 }, jointBase: man.jointBase,
    pos: sec('pos', Float32Array), skinIdx, skinW: sec('skinW', Uint8Array), rIdx: sec('rIdx', Uint16Array), uv: sec('uv', Float32Array), index: sec('index', Uint16Array),
    targets, bones, boneIndex,
  } as unknown as HumanAsset;
}

/** Both renderers' rigs per golfer: the first renderer's and the game's bound body. */
export function bothRigs(): [string, (def: GolferDef) => Rig][] {
  const asset = loadAssetFromDisk();
  return [
    ['first', (def) => buildRig(def.appearance)],
    ['human', (def) => bindBody(asset, morph(asset, targetWeights(shapeParams(def.appearance, def.id))), def.appearance).rig],
  ];
}

/**
 * The drawn body around one bone, as an ellipsoid in that bone's bind space: centre relative to the
 * bone's bind position, and semi-axes (half-width, half-height, half-depth).
 */
export interface BodyBand {
  bone: 'pelvis' | 'spine1';
  center: [number, number, number];
  axes: [number, number, number];
}

/**
 * What clothes add over the skin, from the garment shells of the whole roster: up to about 4 cm at
 * the side of the hips (a top's hem flares there) and 3.5 cm in front.
 */
const CLOTH_SIDE = 0.042, CLOTH_FRONT = 0.036;

/**
 * The hips and waist of the game's bound body for a golfer, measured from its skin in the bind pose
 * (arms left out) and grown by what clothes add. Wide hips and a soft waist show up here; a capsule
 * sized by height alone misses them.
 */
export function bodyBands(def: GolferDef): BodyBand[] {
  const asset = (bandAsset ??= loadAssetFromDisk());
  const b = bindBody(asset, morph(asset, targetWeights(shapeParams(def.appearance, def.id))), def.appearance);
  const H = b.rig.H;
  const measure = (y0: number, y1: number) => {
    let w = 0, z0 = Infinity, z1 = -Infinity;
    for (let v = 0; v < b.nSkinned; v++) {
      const y = b.pos[v * 3 + 1];
      if (b.armness[v] > 0.05 || y < y0 || y > y1) continue;
      w = Math.max(w, Math.abs(b.pos[v * 3]));
      z0 = Math.min(z0, b.pos[v * 3 + 2]);
      z1 = Math.max(z1, b.pos[v * 3 + 2]);
    }
    return { w, d: (z1 - z0) / 2, zc: (z1 + z0) / 2 };
  };
  const band = (bone: BodyBand['bone'], y: number, halfH: number, m: ReturnType<typeof measure>, side: number): BodyBand => {
    const at = b.rig.bind[bi(bone)];
    return { bone, center: [-at[0], y - at[1], m.zc - at[2]], axes: [m.w + side, halfH, m.d + CLOTH_FRONT] };
  };
  // The hip band runs from the top of the thigh to just above the hip joint, where the hips are widest.
  const hipY = b.marks.hipY - 0.025 * H;
  return [
    band('pelvis', hipY, 0.07 * H, measure(b.marks.hipY - 0.06 * H, b.marks.hipY + 0.01 * H), CLOTH_SIDE),
    band('spine1', b.marks.waistY, 0.05 * H, measure(b.marks.waistY - 0.015 * H, b.marks.waistY + 0.015 * H), 0.75 * CLOTH_SIDE),
  ];
}
let bandAsset: HumanAsset | undefined;
