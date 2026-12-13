/** Builds the PartContext every part builder receives (see types.ts). */
import * as THREE from 'three';
import type { GolferDef } from '../../../core/types';
import { bi, BONE_COUNT } from '../../character/rig';
import type { HumanAsset } from '../asset';
import type { HumanBuild } from '../build';
import type { DqUniforms } from '../dq';
import type { BodyLandmarks, PartContext } from './types';

export function createPartContext(
  asset: HumanAsset, def: GolferDef, build: HumanBuild, bones: readonly THREE.Bone[], dq: DqUniforms, depthMaterial: THREE.Material,
): PartContext {
  const { rig, marks, skinned: sk } = build;
  const index = build.bodyIndex;
  const rIdx = asset.rIdx;
  const triangles = index.length / 3;
  const v3 = (name: string) => new THREE.Vector3(...rig.bind[bi(name)]);
  const eye = marks.eyeL.clone().add(marks.eyeR).multiplyScalar(0.5);
  const landmarks: BodyLandmarks = {
    H: rig.H,
    eyeL: marks.eyeL.clone(),
    eyeR: marks.eyeR.clone(),
    eye,
    crownY: marks.crownY,
    chinY: marks.chinY,
    neckBase: marks.neckBase.clone(),
    waistY: marks.waistY,
    hipY: marks.hipY,
    shoulder: v3('upperarm_R'),
    armDir: new THREE.Vector3(...rig.armDirR),
    hip: v3('thigh_R'),
    legDir: new THREE.Vector3(...rig.legDirR),
    ankleY: marks.ankleY,
    // The painted scalp was drawn on a head 0.115 m from eye line to crown.
    headK: (marks.crownY - eye.y) / 0.115,
  };
  const boneIndex = bi;
  const resolve = (list: readonly (string | number)[]) => new Set(list.map((b) => (typeof b === 'number' ? b : boneIndex(b))));
  const boneWeightIn = (v: number, set: Set<number>) => {
    let w = 0;
    for (let k = 0; k < 4; k++) if (set.has(sk.bones[v * 4 + k])) w += sk.weights[v * 4 + k];
    return w;
  };
  const headIndex = boneIndex('head');
  return {
    asset,
    def,
    app: def.appearance,
    params: build.params,
    rig,
    bones,
    boneIndex,
    body: {
      nBody: asset.counts.body,
      nSkinned: sk.count,
      pos: sk.pos,
      normal: sk.normal,
      bones: sk.bones,
      weights: sk.weights,
      arm: sk.arm,
      leg: sk.leg,
      head: sk.head,
      rIdx,
      uv: asset.uv,
      index,
      triangles,
      geometry: build.body,
    },
    marks: landmarks,
    head: { bone: bones[headIndex], index: headIndex, frame: build.head },
    skin: { dq, boneCount: BONE_COUNT, depthMaterial },
    boneWeight: (v, list) => boneWeightIn(v, resolve(list)),
    verticesByBones(list, min = 0.5) {
      const set = resolve(list);
      const out = new Uint8Array(sk.count);
      for (let v = 0; v < sk.count; v++) if (boneWeightIn(v, set) >= min) out[v] = 1;
      return out;
    },
    verticesByHeight(lo, hi) {
      const out = new Uint8Array(sk.count);
      for (let v = 0; v < sk.count; v++) {
        const y = sk.pos[v * 3 + 1];
        if (y >= lo && y <= hi) out[v] = 1;
      }
      return out;
    },
    trianglesWhere(pred) {
      const out = new Uint8Array(triangles);
      for (let t = 0; t < triangles; t++) {
        if (pred(rIdx[index[t * 3]], rIdx[index[t * 3 + 1]], rIdx[index[t * 3 + 2]], t)) out[t] = 1;
      }
      return out;
    },
  };
}
