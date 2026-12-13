/**
 * Golfer parts: the contract between the MakeHuman body and everything worn on it.
 *
 * READ THIS FIRST. A golfer is the body (build.ts, bind.ts, material.ts) plus seven parts, each built
 * by one file in this folder behind one fixed signature:
 *
 *   export function buildX(ctx: PartContext): PartResult
 *
 *   face.ts        buildFace        photo face (appearance.face), warped into the skin
 *   hair.ts        buildHair        scalp hair (appearance.hair)
 *   facialHair.ts  buildFacialHair  stubble and beards (appearance.facialHair)
 *   clothes.ts     buildClothes     tops, bottoms, hood (appearance.top, appearance.bottom)
 *   shoes.ts       buildShoes       shoes and socks (appearance.shoes)
 *   headwear.ts    buildHeadwear    hats, caps, headbands (appearance.headwear)
 *   eyewear.ts     buildEyewear     glasses and sunglasses (appearance.eyewear)
 *
 * view.ts calls every builder once per golfer, in that order, synchronously, and assembles what they
 * return. A part owns its file and may add private files named after it (clothes-*.ts, hair-*.ts).
 * It does not edit the shared files (types.ts, layers.ts, skinned.ts, hide.ts, fit.ts, context.ts,
 * index.ts) or the body; ask for a change instead. If a builder throws, view.ts logs it and the golfer
 * is built without that part.
 *
 * What a part gets (PartContext):
 *   - the loaded asset, the GolferDef, and its shape parameters;
 *   - the built body in bind space (the pose the rig's bind is measured in: arms straight down and
 *     out at ARM_ABDUCTION, legs straight, facing -Z, feet at y = 0, golfer's right on +X):
 *     morph-vertex positions, normals, rig bone indices and weights, arm/leg/head shares, and the
 *     render mesh's UVs (MakeHuman UV space), render-to-morph map, and triangle index;
 *   - the rig and its THREE.Bone skeleton (bones never carry a bind rotation: all identity);
 *   - the head bone and a head frame calibrated to this skull, so anything built in the first
 *     renderer's canonical head space (accessories.ts, hats.ts, hood.ts, hair.ts) can be placed on
 *     it: see `head.frame` (head.ts) and `canonicalHeadGroup` in skinned.ts. Per-axis scale fits a
 *     crown to the skull's height and width; uniform scale keeps lenses round. The first renderer's
 *     hats leave room for its thick hair, so on these heads they sit loose until resized;
 *   - landmarks for painting and fitting (eye line, neck, shoulders, hips, ankles);
 *   - helpers to find body regions by bone or by height.
 *
 * What a part returns (PartResult). Everything is optional except dispose:
 *   - `objects`: meshes that deform with the body. Build them with createSkinnedMesh (skinned.ts):
 *     same dual-quaternion skinning, same shoulder handling, same shadow material as the body.
 *     Geometry is in bind space; view.ts adds them to the golfer's root.
 *   - `rigid`: objects that ride one bone rigidly (hats on 'head', a watch on 'hand_L'). Their
 *     geometry is in bind space too; view.ts parents them to the bone and undoes its bind offset.
 *   - `hide`: body triangles to drop because this part covers them, so skin never pokes through.
 *     Build the mask with hide.ts. view.ts ORs every part's mask into the body's index once.
 *   - `layers`: paint for the skin texture (layers.ts), in MakeHuman UV space or bind space. The body
 *     material composites all layers in its fragment shader, one pass, in a fixed order by stage,
 *     whatever order the parts return them in:
 *       base skin, then 'face' (photo face), 'hair' (painted scalp), 'stubble', then the painted
 *       fallbacks 'socks', 'clothes', and 'shoes'.
 *     A layer may sample its own texture at p.uv (a photo warped into UV space on a canvas, say).
 *   - `ready`: a promise for anything loaded later (a photo, a texture). Debug scenes and
 *     screenshots await HumanView.ready, which waits for every part's.
 *   - `update(dt)`: per-frame work, if any (hair sway). Called from HumanView.update.
 *   - `dispose()`: free every geometry, material, and texture the part made. Not the asset's.
 *
 * Fallbacks. Today's look is painted: sportswear by clothes.ts, the scalp by hair.ts, socks and
 * shoes by shoes.ts, each as a skin layer. When a part grows real geometry it drops (or trims) its
 * own painted layer and hides the body triangles beneath. The bare debug option (`bare: true` on
 * createHumanView) skips clothes and shoes entirely; it exists for judging deformation, never for
 * play.
 *
 * The eyes, brows, and lashes belong to the body (build.ts, view.ts), not to a part.
 *
 * Shared helpers: skinned.ts (skinned meshes, shells grown from the body, weights from references or
 * nearest body vertices, the canonical head group), fit.ts (MakeHuman proxies such as hair and
 * shoes, fitted and weighted), hide.ts (masks), layers.ts (paint). Fitted meshes arrive in
 * asset.fitted from proxies.json and proxies.bin (asset.ts documents the format; textures load with
 * loadFittedTexture); asset.helpers holds MakeHuman's tights, skirt, and hair helper surfaces, which
 * MakeHuman garments are fitted to and which re-pose and skin like the body.
 *
 * Checking your work: the human-lineup, human-sheet, human-compare, and human-head debug scenes show
 * every part as built. human-parts shows the helpers at work (a skinned shell with hiding, the tights
 * helper, a fitted proxy, the head frame). createHumanView's `debugParts` option runs extra builders
 * with the same context, for prototypes in a scene before they move into a part file.
 *
 * Rules. Bind space only; the view poses everything. No Math.random: use createRng(hashSeed(...))
 * from core/rng with the golfer id. Fitted meshes come from asset.fitted (proxies.bin); bundled
 * assets are CC0 only, credited under public/assets/credits/. Never port MakeHuman program code.
 */
import type * as THREE from 'three';
import type { GolferAppearance, GolferDef } from '../../../core/types';
import type { Rig } from '../../character/rig';
import type { HumanAsset } from '../asset';
import type { DqUniforms } from '../dq';
import type { HeadFrame } from '../head';
import type { ShapeParams } from '../shape';
import type { SkinLayer } from './layers';

export type { HeadFrame } from '../head';
export type { LayerStage, SkinLayer } from './layers';

export type PartName = 'face' | 'hair' | 'facialHair' | 'clothes' | 'shoes' | 'headwear' | 'eyewear';

/**
 * The body in bind space. "Morph vertices" are MakeHuman's own vertices: the body's first (indices
 * below `nBody`, the same as base.obj), then the kept helpers (tights, skirt, hair, eye and lash
 * helpers) up to `nSkinned`, then joint points. Every per-vertex array below is indexed by morph
 * vertex. The render mesh splits vertices along UV seams: render vertex r is morph vertex rIdx[r].
 */
export interface PartBody {
  nBody: number;
  nSkinned: number;
  /** Positions, three per morph vertex (joint points included past nSkinned). */
  pos: Float32Array;
  /** Smooth unit normals, three per skinned morph vertex (seams welded; helpers from their own faces). */
  normal: Float32Array;
  /** Rig bone indices and weights, four per skinned morph vertex, weights summing to 1. */
  bones: Uint16Array;
  weights: Float32Array;
  /** Per skinned morph vertex: share of weight on the arm chains, the leg chains, and the head bone. */
  arm: Float32Array;
  leg: Float32Array;
  head: Float32Array;
  /** Render mesh: morph vertex per render vertex, MakeHuman UVs (two per render vertex, v up). */
  rIdx: Uint16Array;
  uv: Float32Array;
  /** Body triangles over render vertices, three per triangle. `hide` masks are per triangle. */
  index: Uint16Array;
  triangles: number;
  /** The body's render geometry, for reading only. view.ts owns it and rewrites its index. */
  geometry: THREE.BufferGeometry;
}

/** Bind-space landmarks, meters. Right-side values; mirror x for the left. */
export interface BodyLandmarks {
  H: number;
  eyeL: THREE.Vector3;
  eyeR: THREE.Vector3;
  /** Midpoint of the eyes. */
  eye: THREE.Vector3;
  crownY: number;
  chinY: number;
  neckBase: THREE.Vector3;
  /** Natural waist (spine04) and the hip joints' height. */
  waistY: number;
  hipY: number;
  /** Shoulder joint (upperarm_R) and unit bind direction of the right arm. */
  shoulder: THREE.Vector3;
  armDir: THREE.Vector3;
  /** Hip joint (thigh_R) and unit bind direction of the right leg. */
  hip: THREE.Vector3;
  legDir: THREE.Vector3;
  ankleY: number;
  /** Head size relative to the painted-scalp design head (eye to crown over 0.115 m). */
  headK: number;
}

export interface PartContext {
  asset: HumanAsset;
  def: GolferDef;
  app: GolferAppearance;
  /** Shape parameters the body was morphed with (frame, gender, muscle, weight, face detail). */
  params: ShapeParams;
  rig: Rig;
  /** One THREE.Bone per rig bone (BONE_NAMES order), parented as rig.ts says. */
  bones: readonly THREE.Bone[];
  /** Rig bone index by name; throws on an unknown name. */
  boneIndex(name: string): number;
  body: PartBody;
  marks: BodyLandmarks;
  head: {
    bone: THREE.Bone;
    index: number;
    /** Canonical head space fitted to this skull. rig.headOrigin and rig.headScale agree with it. */
    frame: HeadFrame;
  };
  /** The body's skinning state, shared by every skinned part. Use skinned.ts rather than these directly. */
  skin: {
    dq: DqUniforms;
    boneCount: number;
    depthMaterial: THREE.Material;
  };
  /* Regions. Masks are Uint8Array per skinned morph vertex (vertex masks) or per body triangle. */
  /** Sum of a vertex's weight on the named bones (or bone indices). */
  boneWeight(v: number, bones: readonly (string | number)[]): number;
  /** Vertices with at least `min` weight on the named bones. */
  verticesByBones(bones: readonly (string | number)[], min?: number): Uint8Array;
  /** Vertices with lo <= y <= hi in bind space. */
  verticesByHeight(lo: number, hi: number): Uint8Array;
  /** Body triangles for which pred(a, b, c) holds; a, b, c are morph vertices, t the triangle. */
  trianglesWhere(pred: (a: number, b: number, c: number, t: number) => boolean): Uint8Array;
}

export interface RigidPart {
  /** Rig bone name, e.g. 'head'. */
  bone: string;
  /** In bind space; view.ts parents it to the bone and offsets it by the bone's bind position. */
  object: THREE.Object3D;
}

export interface PartResult {
  objects?: THREE.Object3D[];
  rigid?: RigidPart[];
  /** Per body triangle, nonzero to hide. Length ctx.body.triangles. */
  hide?: Uint8Array;
  layers?: SkinLayer[];
  ready?: Promise<void>;
  update?(dt: number): void;
  dispose(): void;
}

export type PartBuilder = (ctx: PartContext) => PartResult;
