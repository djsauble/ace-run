/**
 * Walls, railings, lamp posts, and standing stones of a hole (DESIGN §11, Walls), drawn from
 * world.walls box for box (wallGeometry.ts), so what stops a disc is what shows.
 *
 * Draws: one merged mesh for everything solid (brick, stone, iron, glass, with a material id per
 * vertex), its shadow passes, one blended card mesh that stands in for railing iron past
 * NEAR_M, one mesh of standing stones and cairns, and one of lamp halos. A hole without walls
 * builds nothing.
 *
 * Lamps glow at golden hour and under cloud: the lantern glass turns emissive and a small soft
 * halo shows. No light, no shadow cost.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Group,
  Mesh,
  MeshDepthMaterial,
  MeshStandardMaterial,
  type PerspectiveCamera,
  RGBADepthPacking,
  ShaderMaterial,
  type Texture,
  Vector2,
  Vector3,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { HoleWorld, ThemeId, TimeOfDayId, WallBox } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { rockColorFor, rockSetFor, triplanarMaterial } from './rocks';
import { acquireSet, trySet, type SetRef } from './textures';
import {
  buildWalls, GRIME_SPAN, placeStone, RAIL_BAR_D_M, RAIL_BAR_PITCH_M, RAIL_BOTTOM_RISE_M, RAIL_POST_PITCH_M, RAIL_POST_W_M, RAIL_RAIL_H_M,
  RAIL_TOP_DROP_M, standingStoneGeometry, type WallBuild,
} from './wallGeometry';

/**
 * Railing iron is real geometry nearer than this; a card past it (m). The card fades in over the
 * last FADE_M on top of the iron, which then folds away: no dither to stipple a Low frame.
 */
export const NEAR_M = 24;
const FADE_M = 4;
/** Brick texture repeat (m, along and up): 30 courses of 75 mm, about 8.5 bricks of 225 mm. */
const BRICK_TILE = new Vector2(1.92, 2.25);
const STONE_TILE_M = 1.8;
/** Times of day the lamps are lit. */
const LIT: Record<TimeOfDayId, boolean> = { morning: false, midday: false, golden: true, overcast: true };
/** Lantern glass and halo brightness as displayed, before exposure. */
const GLASS_DISPLAY = 2.2;
const HALO_DISPLAY = 0.5;
const LAMP_COLOR = new Color(1.0, 0.72, 0.42);

export interface WallSystemStats {
  boxes: number;
  triangles: number;
  cards: number;
  stones: number;
  lamps: number;
  meshes: number;
  lit: boolean;
}

export interface WallSystem {
  readonly object: Group;
  readonly build: WallBuild;
  update(camera: PerspectiveCamera): void;
  stats(): WallSystemStats;
  dispose(): void;
}

/** Shared by the solid mesh, its shadows, and the cards. */
interface WallUniforms {
  uAceCam: { value: Vector3 };
  /** Meters per pixel at 1 m from the camera. */
  uAcePx: { value: number };
  uAceNear: { value: Vector2 };
}

const VERTEX_PARS = /* glsl */ `
attribute float aMat;
attribute vec2 aceUv;
attribute vec4 aTan;
attribute vec4 aAnchor;
attribute vec4 aThin;
uniform vec3 uAceCam;
uniform float uAcePx;
uniform vec2 uAceNear;
`;

/**
 * Railing iron folds to a point past the near range, and every thin part keeps at least a pixel
 * of width, so a bar never breaks into crawling dots.
 */
const VERTEX_BEGIN = /* glsl */ `
vec3 transformed = vec3( position );
float aceFade = 0.0;
if ( aAnchor.w > 0.5 ) {
  aceFade = smoothstep( uAceNear.x, uAceNear.y, distance( aAnchor.xyz, uAceCam ) );
  if ( aceFade >= 0.999 ) transformed = aAnchor.xyz;
}
if ( aThin.w > 0.0 && aceFade < 0.999 ) {
  float acePx = uAcePx * distance( transformed, uAceCam );
  transformed += aThin.xyz * ( max( 1.0, 0.5 * acePx / aThin.w ) - 1.0 );
}
`;

const VARYINGS = /* glsl */ `
varying vec3 vAceW;
varying vec2 vAceUv;
varying float vAceMat;
varying vec4 vAceTan;
`;

const VERTEX_OUT = /* glsl */ `
vAceW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vAceUv = aceUv;
vAceMat = aMat;
vAceTan = aTan;
`;

const NOISE = /* glsl */ `
float aceHash( vec3 p ) {
  p = fract( p * 0.3183099 + 0.1 );
  p *= 17.0;
  return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
float aceNoise( vec3 x ) {
  vec3 i = floor( x );
  vec3 f = fract( x );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( mix( aceHash( i ), aceHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( aceHash( i + vec3( 0, 1, 0 ) ), aceHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
              mix( mix( aceHash( i + vec3( 0, 0, 1 ) ), aceHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( aceHash( i + vec3( 0, 1, 1 ) ), aceHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
`;

const FRAGMENT_PARS = /* glsl */ `
${VARYINGS}
${NOISE}
uniform sampler2D uBrickA;
uniform sampler2D uBrickN;
uniform sampler2D uBrickR;
uniform sampler2D uStoneA;
uniform sampler2D uStoneN;
uniform sampler2D uStoneR;
uniform vec2 uBrickTile;
uniform float uStoneTile;
uniform vec3 uStoneTint;
uniform vec3 uDressed;
uniform vec3 uKerb;
uniform float uLichen;
uniform vec3 uLampGlow;
`;

/** Material by id: 0 brick, 1 dressed stone, 2 rubble, 3 cope stones, 4 iron, 5 glass, 6 kerb. */
const FRAGMENT_MAP = /* glsl */ `
float aceM = floor( vAceMat + 0.5 );
// Soot and staining on brick and dressed stone ride in the fraction of the material id, and run
// down the wall in streaks.
float aceG = clamp( ( vAceMat - aceM ) / ${GRIME_SPAN.toFixed(3)}, 0.0, 1.0 );
float aceStain = 1.0;
if ( aceG > 0.0 ) aceStain -= aceG * ( 0.6 + 0.32 * aceNoise( vec3( vAceW.x * 5.0, vAceW.y * 0.35, vAceW.z * 5.0 ) ) );
// Texture gradients taken outside the branches, so each material samples only its own set and
// mip selection stays right at the edges between materials.
vec2 aceUvB = vAceUv / uBrickTile;
vec2 aceUvS = vAceUv / uStoneTile;
vec2 aceDxB = dFdx( aceUvB ), aceDyB = dFdy( aceUvB );
vec2 aceDxS = dFdx( aceUvS ), aceDyS = dFdy( aceUvS );
vec3 aceCol;
float aceRough;
float aceMetal = 0.0;
vec3 aceTn = vec3( 0.0, 0.0, 1.0 );
if ( aceM < 0.5 ) {
  // Weathered brick: slow patches of tone, and the texture's own brick-to-brick spread.
  vec3 aceBA = textureGrad( uBrickA, aceUvB, aceDxB, aceDyB ).rgb;
  float aceN1 = aceNoise( vAceW * 0.45 );
  float aceN2 = aceNoise( vAceW * 4.0 );
  aceCol = aceBA * ( 0.82 + 0.3 * aceN1 ) * mix( vec3( 1.0 ), vec3( 0.9, 0.95, 1.05 ), aceN2 * 0.5 ) * aceStain;
  aceRough = textureGrad( uBrickR, aceUvB, aceDxB, aceDyB ).g;
  aceTn = textureGrad( uBrickN, aceUvB, aceDxB, aceDyB ).xyz * 2.0 - 1.0;
} else if ( aceM < 1.5 || aceM > 5.5 ) {
  // Dressed sandstone (coping, lintels, sills) and granite kerbs: fine grain, a little wear.
  float lum = dot( textureGrad( uStoneA, aceUvS, aceDxS, aceDyS ).rgb, vec3( 0.3, 0.59, 0.11 ) );
  vec3 base = aceM > 5.5 ? uKerb : uDressed;
  aceCol = base * ( 0.72 + 0.16 * aceNoise( vAceW * 0.45 ) + 0.12 * aceNoise( vAceW * 4.0 ) + 0.1 * aceNoise( vAceW * 23.0 ) ) * ( 0.85 + 0.6 * lum ) * aceStain;
  aceRough = 0.88;
  aceTn = normalize( vec3( ( textureGrad( uStoneN, aceUvS, aceDxS, aceDyS ).xy * 2.0 - 1.0 ) * 0.18, 1.0 ) );
} else if ( aceM < 3.5 ) {
  // Field stone, grey, with pale lichen on the faces that catch the weather.
  vec3 aceSA = textureGrad( uStoneA, aceUvS, aceDxS, aceDyS ).rgb;
  float lum = dot( aceSA, vec3( 0.3, 0.59, 0.11 ) );
  aceCol = mix( vec3( lum ), aceSA, 0.28 ) * uStoneTint * ( 0.85 + 0.3 * aceNoise( vAceW * 0.45 ) );
  // Copes weather darker than the face under them, so the row reads as its own line.
  if ( aceM > 2.5 ) aceCol *= 0.86;
  float lm = 0.0;
  if ( uLichen > 0.0 ) {
    float lich = aceNoise( vAceW * 2.3 ) * 0.6 + aceNoise( vAceW * 8.7 ) * 0.4;
    float face = smoothstep( 0.02, 0.06, lum );
    lm = smoothstep( 0.54, 0.66, lich ) * face * ( aceM > 2.5 ? 1.0 : 0.65 ) * uLichen;
    aceCol = mix( aceCol, vec3( 0.3, 0.32, 0.27 ) * ( 0.8 + 0.4 * aceNoise( vAceW * 23.0 ) ), lm * 0.7 );
    float xan = smoothstep( 0.82, 0.88, aceNoise( vAceW * 5.3 + 17.0 ) ) * face * uLichen;
    aceCol = mix( aceCol, vec3( 0.36, 0.24, 0.07 ), xan * 0.3 );
  }
  aceRough = mix( textureGrad( uStoneR, aceUvS, aceDxS, aceDyS ).g, 0.95, lm );
  aceTn = textureGrad( uStoneN, aceUvS, aceDxS, aceDyS ).xyz * 2.0 - 1.0;
} else if ( aceM < 4.5 ) {
  // Painted cast iron.
  aceCol = vec3( 0.024, 0.024, 0.026 ) * ( 0.85 + 0.3 * aceNoise( vAceW * 23.0 ) );
  aceRough = 0.42 + 0.2 * aceNoise( vAceW * 4.0 );
  aceMetal = 0.25;
} else {
  aceCol = vec3( 0.32, 0.3, 0.26 );
  aceRough = 0.12;
}
diffuseColor.rgb *= aceCol;
`;

const FRAGMENT_NORMAL = /* glsl */ `
{
  vec3 aceT = normalize( ( viewMatrix * vec4( vAceTan.xyz, 0.0 ) ).xyz );
  aceT = normalize( aceT - normal * dot( normal, aceT ) );
  vec3 aceB = cross( normal, aceT ) * vAceTan.w;
  normal = normalize( aceT * aceTn.x + aceB * aceTn.y + normal * aceTn.z );
}
`;

function patchSolidVertex(shader: WebGLProgramParametersWithUniforms, u: WallUniforms, varyings: boolean): void {
  Object.assign(shader.uniforms, u);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_PARS}\n${varyings ? VARYINGS : ''}`)
    .replace('#include <begin_vertex>', VERTEX_BEGIN);
  if (varyings) shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_OUT}`);
}

interface SolidTextures {
  brick: { a: Texture | null; n: Texture | null; r: Texture | null };
  stone: { a: Texture | null; n: Texture | null; r: Texture | null };
}

/** Look per theme: how grey the field stone is, how much lichen. */
const STONE_TINT: Record<ThemeId, [number, number, number]> = {
  forest: [2.1, 2.2, 2.3], links: [2.3, 2.3, 2.3], desert: [2.6, 2.3, 2.0], urban: [2.0, 2.0, 2.05], highlands: [1.8, 1.9, 2.05], savanna: [2.0, 2.0, 2.05],
};
const LICHEN: Record<ThemeId, number> = { forest: 0.8, links: 0.6, desert: 0.1, urban: 0.3, highlands: 1, savanna: 0.5 };

function createSolidMaterial(tex: SolidTextures, u: WallUniforms, theme: ThemeId): { material: MeshStandardMaterial; depth: MeshDepthMaterial; glow: { value: Color }; dispose(): void } {
  const material = new MeshStandardMaterial({ name: 'ace-walls', roughness: 1, metalness: 0 });
  const glow = { value: new Color(0, 0, 0) };
  // A missing texture set falls back to plain mid-grey, flat, and rough, so the wall still reads by its shape.
  const flat = [px(120, 110, 100), px(128, 128, 255), px(220, 220, 220)];
  const pick = (t: Texture | null, k: number) => ({ value: t ?? flat[k] });
  const st = STONE_TINT[theme];
  const extra = {
    uBrickA: pick(tex.brick.a, 0), uBrickN: pick(tex.brick.n, 1), uBrickR: pick(tex.brick.r, 2),
    uStoneA: pick(tex.stone.a, 0), uStoneN: pick(tex.stone.n, 1), uStoneR: pick(tex.stone.r, 2),
    uBrickTile: { value: BRICK_TILE }, uStoneTile: { value: STONE_TILE_M },
    uStoneTint: { value: new Vector3(st[0], st[1], st[2]) },
    uDressed: { value: new Color('#b4ab9a') },
    uKerb: { value: new Color('#9a9894') },
    uLichen: { value: LICHEN[theme] },
    uLampGlow: glow,
  };
  material.onBeforeCompile = (shader) => {
    patchSolidVertex(shader, u, true);
    Object.assign(shader.uniforms, extra);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', FRAGMENT_MAP)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = aceRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = aceMetal;')
      .replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL)
      .replace('#include <emissivemap_fragment>', 'if ( aceM > 4.5 && aceM < 5.5 ) totalEmissiveRadiance = uLampGlow;');
  };
  material.customProgramCacheKey = () => 'ace-walls';
  const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  depth.onBeforeCompile = (shader) => patchSolidVertex(shader, u, false);
  depth.customProgramCacheKey = () => 'ace-walls-depth';
  return {
    material,
    depth,
    glow,
    dispose() {
      material.dispose();
      depth.dispose();
      for (const t of flat) t.dispose();
    },
  };
}

function px(r: number, g: number, b: number): DataTexture {
  const t = new DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}

/** Filtered coverage of railing iron on a card: bars, two rails, and posts, seen at any angle. */
const CARD_FRAGMENT_PARS = /* glsl */ `
varying vec3 vAceW;
varying vec2 vAceUv;
varying vec4 vAceAnchor;
varying vec2 vAceSpan;
uniform vec3 uAceCam;
uniform vec2 uAceNear;
// Box-filtered pulse train: pulses of width w (period 1) centered on the integers, over [x - h, x + h].
float acePulseInt( float x, float w ) {
  float y = x + 0.5 * w;
  return floor( y ) * w + min( fract( y ), w );
}
float acePulses( float x, float w, float fw ) {
  float h = max( 0.5 * fw, 1e-4 );
  return clamp( ( acePulseInt( x + h, w ) - acePulseInt( x - h, w ) ) / ( 2.0 * h ), 0.0, 1.0 );
}
float aceBand( float y, float c, float hw, float fw ) {
  float h = max( 0.5 * fw, 1e-4 );
  return clamp( ( min( y + h, c + hw ) - max( y - h, c - hw ) ) / ( 2.0 * h ), 0.0, 1.0 );
}
`;

function cardFragment(): string {
  return /* glsl */ `
float aceIn = smoothstep( uAceNear.x, uAceNear.y, distance( vAceAnchor.xyz, uAceCam ) );
// A round bar seen obliquely covers more of the card: its width over the cosine (view space).
float aceCos = max( abs( dot( normalize( vViewPosition ), normalize( vNormal ) ) ), 0.06 );
float aceU = vAceUv.x;
float aceY = vAceUv.y;
float aceFwU = fwidth( aceU );
float aceFwY = fwidth( aceY );
float aceBars = acePulses( aceU / ${RAIL_BAR_PITCH_M.toFixed(4)}, min( 1.0, ${RAIL_BAR_D_M.toFixed(4)} / aceCos / ${RAIL_BAR_PITCH_M.toFixed(4)} ), aceFwU / ${RAIL_BAR_PITCH_M.toFixed(4)} );
float acePosts = acePulses( aceU / ${RAIL_POST_PITCH_M.toFixed(4)}, min( 1.0, ${RAIL_POST_W_M.toFixed(4)} / aceCos / ${RAIL_POST_PITCH_M.toFixed(4)} ), aceFwU / ${RAIL_POST_PITCH_M.toFixed(4)} );
float aceRails = aceBand( aceY, vAceSpan.y - ${RAIL_TOP_DROP_M.toFixed(4)}, ${(RAIL_RAIL_H_M / 2).toFixed(4)}, aceFwY );
if ( vAceSpan.y - vAceSpan.x > 0.45 ) aceRails = max( aceRails, aceBand( aceY, vAceSpan.x + ${RAIL_BOTTOM_RISE_M.toFixed(4)}, ${(RAIL_RAIL_H_M / 2).toFixed(4)}, aceFwY ) );
// Seen along the run, sky still shows between bars that do not quite line up.
float aceCover = min( 1.0 - ( 1.0 - aceBars ) * ( 1.0 - acePosts ) * ( 1.0 - aceRails ), 0.75 );
diffuseColor.a = aceCover * aceIn;
if ( diffuseColor.a < 0.004 ) discard;
diffuseColor.rgb *= vec3( 0.024, 0.024, 0.026 );
`;
}

function createCardMaterial(u: WallUniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ name: 'ace-wall-cards', roughness: 0.45, metalness: 0.25, transparent: true, depthWrite: false, side: DoubleSide });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec2 aceUv;\nattribute vec4 aAnchor;\nattribute vec2 aSpan;\nvarying vec3 vAceW;\nvarying vec2 vAceUv;\nvarying vec4 vAceAnchor;\nvarying vec2 vAceSpan;`)
      .replace('#include <project_vertex>', '#include <project_vertex>\nvAceW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;\nvAceUv = aceUv;\nvAceAnchor = aAnchor;\nvAceSpan = aSpan;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${CARD_FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', cardFragment());
  };
  m.customProgramCacheKey = () => 'ace-wall-cards';
  return m;
}

function createHaloMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    name: 'ace-lamp-halo',
    uniforms: { uColor: { value: new Color(0, 0, 0) }, uSize: { value: 0.55 } },
    vertexShader: /* glsl */ `
      attribute vec2 aCorner;
      uniform float uSize;
      varying vec2 vCorner;
      varying float vFade;
      void main() {
        vec4 mv = viewMatrix * vec4( position, 1.0 );
        // Toward the camera a little, so the lantern's own iron does not cut the glow.
        mv.xyz += normalize( - mv.xyz ) * 0.25;
        mv.xy += aCorner * uSize;
        vCorner = aCorner;
        vFade = 1.0 - smoothstep( 120.0, 260.0, - mv.z );
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying vec2 vCorner;
      varying float vFade;
      void main() {
        float d2 = dot( vCorner, vCorner );
        if ( d2 >= 1.0 ) discard;
        float a = exp( - d2 * 5.0 ) * ( 1.0 - d2 );
        gl_FragColor = vec4( uColor * a * vFade, 1.0 );
      }`,
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}

function attr(g: BufferGeometry, name: string, a: Float32Array, size: number): void {
  g.setAttribute(name, new BufferAttribute(a, size));
}

function boundsOf(g: BufferGeometry, pad: number): void {
  g.computeBoundingBox();
  g.boundingBox!.expandByScalar(pad);
  g.computeBoundingSphere();
  g.boundingSphere!.radius += pad;
}

export interface WallSystemOptions {
  /** Debug: where railing iron hands over to the card (m). */
  nearM?: number;
  /** Debug: false lets thin iron fall below a pixel wide. */
  minPixel?: boolean;
}

export async function createWallSystem(ace: AceRenderer, world: Pick<HoleWorld, 'walls' | 'theme' | 'heightAt'>, opts: WallSystemOptions = {}): Promise<WallSystem> {
  const root = new Group();
  root.name = 'ace-walls';
  const boxes: WallBox[] = world.walls;
  const build = buildWalls(boxes, { heightAt: (x, z) => world.heightAt(x, z) });
  const kinds = new Set(boxes.map((b) => b.kind));
  const refs: SetRef[] = [];
  const disposers: (() => void)[] = [];

  const near = opts.nearM ?? NEAR_M;
  const uniforms: WallUniforms = { uAceCam: { value: new Vector3() }, uAcePx: { value: 0.001 }, uAceNear: { value: new Vector2(near - FADE_M, near) } };

  try {
    // Textures only for what is on the hole.
    const want = async (base: string, needed: boolean) => {
      if (!needed) return null;
      const ref = acquireSet(ace, base);
      refs.push(ref);
      return trySet(ref);
    };
    const hasStone = boxes.some((b) => b.kind === 'stone') || kinds.has('brick') || kinds.has('railing');
    const heap = build.heap;
    const standing = build.stones.length > 0 || heap.count > 0;
    const [brick, stone, rock] = await Promise.all([
      want('props/wall/brick', kinds.has('brick')),
      want('props/wall/stone', hasStone),
      want(`props/rock/${rockSetFor(world.theme)}`, standing),
    ]);

    let solidTris = 0;
    let glow: { value: Color } | null = null;
    const s = build.solid;
    if (s.index.length > 0) {
      const g = new BufferGeometry();
      attr(g, 'position', s.position, 3);
      attr(g, 'normal', s.normal, 3);
      attr(g, 'aceUv', s.uv, 2);
      attr(g, 'aTan', s.tangent, 4);
      attr(g, 'aMat', s.mat, 1);
      attr(g, 'aAnchor', s.anchor, 4);
      attr(g, 'aThin', s.thin, 4);
      g.setIndex(new BufferAttribute(s.index, 1));
      // Thin parts widen to a pixel far off; leave room so culling never clips them.
      boundsOf(g, 0.1);
      const mats = createSolidMaterial({
        brick: { a: brick?.albedo ?? null, n: brick?.normal ?? null, r: brick?.roughness ?? null },
        stone: { a: stone?.albedo ?? null, n: stone?.normal ?? null, r: stone?.roughness ?? null },
      }, uniforms, world.theme);
      glow = mats.glow;
      const mesh = new Mesh(g, mats.material);
      mesh.name = 'ace-walls-solid';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.customDepthMaterial = mats.depth;
      root.add(mesh);
      solidTris = s.index.length / 3;
      disposers.push(() => {
        g.dispose();
        mats.dispose();
      });
    }

    let cards = 0;
    const c = build.card;
    if (c.index.length > 0) {
      const g = new BufferGeometry();
      attr(g, 'position', c.position, 3);
      attr(g, 'normal', c.normal, 3);
      attr(g, 'aceUv', c.uv, 2);
      attr(g, 'aAnchor', c.anchor, 4);
      attr(g, 'aSpan', c.span, 2);
      g.setIndex(new BufferAttribute(c.index, 1));
      boundsOf(g, 0.05);
      const m = createCardMaterial(uniforms);
      const mesh = new Mesh(g, m);
      mesh.name = 'ace-walls-cards';
      mesh.renderOrder = 1;
      root.add(mesh);
      cards = c.index.length / 6;
      disposers.push(() => {
        g.dispose();
        m.dispose();
      });
    }

    let stoneTris = 0;
    if (standing) {
      const variants = [0, 1, 2].map((v) => standingStoneGeometry(v));
      let nv = heap.position.length, ni = heap.index.length;
      for (const st of build.stones) {
        nv += variants[st.variant].position.length;
        ni += variants[st.variant].index.length;
      }
      const pos = new Float32Array(nv), nor = new Float32Array(nv), idx = new Uint32Array(ni);
      let pv = 0, pi = 0;
      for (const st of build.stones) {
        const v = variants[st.variant];
        placeStone(v, st, pos, nor, pv);
        for (let k = 0; k < v.index.length; k++) idx[pi + k] = v.index[k] + pv / 3;
        pv += v.position.length;
        pi += v.index.length;
      }
      // Cairns after the stones; only they need the shade in the gaps, as a vertex color.
      pos.set(heap.position, pv);
      nor.set(heap.normal, pv);
      for (let k = 0; k < heap.index.length; k++) idx[pi + k] = heap.index[k] + pv / 3;
      const g = new BufferGeometry();
      attr(g, 'position', pos, 3);
      attr(g, 'normal', nor, 3);
      if (heap.count > 0) {
        const col = new Float32Array(nv).fill(1);
        for (let k = 0; k < heap.shade.length; k++) col.fill(heap.shade[k], pv + k * 3, pv + k * 3 + 3);
        attr(g, 'color', col, 3);
      }
      // The material maps texture in world space; three still wants a uv for its map defines.
      attr(g, 'uv', new Float32Array((nv / 3) * 2), 2);
      g.setIndex(new BufferAttribute(idx, 1));
      boundsOf(g, 0);
      const m = triplanarMaterial({
        name: 'ace-standing-stones', map: rock?.albedo ?? null, normalMap: rock?.normal ?? null, roughnessMap: rock?.roughness ?? null,
        color: rock ? rockColorFor(world.theme) : '#8a8a84', tileM: 1.4, lichen: LICHEN[world.theme],
      });
      m.vertexColors = heap.count > 0;
      const mesh = new Mesh(g, m);
      mesh.name = 'ace-walls-standing';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // Its own depth material: three's shared one would keep this map bound after the hole goes.
      const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
      mesh.customDepthMaterial = depth;
      root.add(mesh);
      stoneTris = ni / 3;
      disposers.push(() => {
        g.dispose();
        m.dispose();
        depth.dispose();
      });
    }

    let halo: Mesh | null = null;
    const nl = build.lamps.length / 3;
    if (nl > 0) {
      const pos = new Float32Array(nl * 12), corner = new Float32Array(nl * 8), idx = new Uint32Array(nl * 6);
      for (let i = 0; i < nl; i++) {
        for (let k = 0; k < 4; k++) {
          pos.set(build.lamps.subarray(i * 3, i * 3 + 3), i * 12 + k * 3);
          corner.set([k === 0 || k === 3 ? -1 : 1, k < 2 ? -1 : 1], i * 8 + k * 2);
        }
        idx.set([0, 1, 2, 0, 2, 3].map((v) => v + i * 4), i * 6);
      }
      const g = new BufferGeometry();
      attr(g, 'position', pos, 3);
      attr(g, 'aCorner', corner, 2);
      g.setIndex(new BufferAttribute(idx, 1));
      boundsOf(g, 1);
      const m = createHaloMaterial();
      halo = new Mesh(g, m);
      halo.name = 'ace-walls-halo';
      halo.renderOrder = 2;
      halo.frustumCulled = true;
      root.add(halo);
      disposers.push(() => {
        g.dispose();
        m.dispose();
      });
    }

    // Lamps follow the time of day and the exposure.
    let lit = false;
    const light = () => {
      const info = ace.environmentInfo();
      lit = info ? LIT[info.time] : false;
      const ex = Math.max(1e-6, ace.exposure());
      if (glow) glow.value.copy(LAMP_COLOR).multiplyScalar(lit ? GLASS_DISPLAY / ex : 0);
      if (halo) {
        halo.visible = lit;
        ((halo.material as ShaderMaterial).uniforms.uColor.value as Color).copy(LAMP_COLOR).multiplyScalar(HALO_DISPLAY / ex);
      }
    };
    light();
    if (nl > 0) disposers.push(ace.onEnvironmentChange(light));

    const size = new Vector2();
    let disposed = false;
    return {
      object: root,
      build,
      update(camera) {
        if (disposed) return;
        uniforms.uAceCam.value.copy(camera.position);
        ace.renderSize(size);
        uniforms.uAcePx.value = opts.minPixel === false ? 0 : (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, size.y);
      },
      stats: () => ({ boxes: boxes.length, triangles: solidTris + cards * 2 + stoneTris + nl * 2, cards, stones: build.stones.length + heap.count, lamps: nl, meshes: root.children.length, lit }),
      dispose() {
        if (disposed) return;
        disposed = true;
        root.removeFromParent();
        for (const d of disposers) d();
        for (const r of refs) r.release();
      },
    };
  } catch (err) {
    for (const d of disposers) d();
    for (const r of refs) r.release();
    throw err;
  }
}
