/**
 * MakeHuman-based golfers (experimental, not wired into the game). Load the asset once with
 * loadHumanAsset(), then createHumanView(asset, def) builds a CharacterView synchronously; await
 * view.ready for anything its parts load later. Everything worn on the body is a part: see
 * parts/types.ts.
 */
export { loadHumanAsset, type HumanAsset } from './asset';
export { buildHuman, type HumanBuild } from './build';
export { inferFrame, shapeParams, targetWeights } from './shape';
export { createHumanView, releasePoint, type HumanView, type HumanViewOptions } from './view';
export { PARTS } from './parts/index';
export type { PartBuilder, PartContext, PartName, PartResult } from './parts/types';
