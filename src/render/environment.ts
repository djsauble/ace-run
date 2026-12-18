/**
 * Sky, sun, image-based light, and fog (DESIGN §11 "Sky and light").
 *
 * One sky-only HDRI per theme and time lights the scene through PMREM. A sky dome shows the same
 * HDRI, sharpened with a 4k JPEG of it. The sun is found in the HDRI by code, cut out of the image
 * light, and re-added as a SunLight with cascaded shadows, so shadows and the visible sun agree.
 * Fog fades distance into the HDRI's own horizon color, brighter toward the sun.
 *
 * Global shader patches (installShaderPatches) make every built-in material, and any ShaderMaterial
 * that includes three's fog chunks, pick up the height fog and the 1..4 sun cascades with no work
 * from the material's owner.
 */
import {
  BackSide,
  BoxGeometry,
  ClampToEdgeWrapping,
  Color,
  CubeCamera,
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  FloatType,
  FogExp2,
  Frustum,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PMREMGenerator,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  ShaderChunk,
  ShaderLib,
  ShaderMaterial,
  UniformsLib,
  Vector3,
  Vector4,
  WebGLCubeRenderTarget,
  WebGLRenderTarget,
  type Camera,
  type IUniform,
  type Light,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from 'three';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { SunLightShadow } from 'three/addons/lights/SunLightShadow.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import type { ThemeId, TimeOfDayId, Vec3 } from '../core/types';
import { AssetLoadError, AssetMissingError, isAssetUnavailable, type AssetLoader } from './assets';

/* ───────────────────────────── Presets ───────────────────────────── */

export type SkyId = 'clear' | 'partlyCloudy' | 'golden' | 'overcast' | 'misty' | 'morning';

export interface SkyDef {
  id: SkyId;
  /** Poly Haven asset id (CC0). */
  source: string;
  /** 1k Radiance HDR for light, under public/assets/. */
  hdr: string;
  /** 4k tonemapped JPEG of the same image, for sky detail. */
  jpg: string;
  /** Floor for the sun's horizontal irradiance as a fraction of the sky's, for suns hidden by cloud. */
  minSunFraction: number;
  /** Multiplies the PCF radius: hazy suns cast softer shadows. */
  shadowSoftness: number;
  /**
   * Scales the sky's own light (the sun excluded) against the sun. A clear photographed sky beside
   * a sun it was exposed for is darker than the eye sees it: shade goes black and the sky navy.
   * Default 1.
   */
  skyGain?: number;
  /** The Sky shader stands in when the HDRI is missing. */
  fallback: { elevationDeg: number; turbidity: number; rayleigh: number; mie: number; mieG: number; clouds: number; sunRatio: number };
}

export const SKIES: Readonly<Record<SkyId, SkyDef>> = {
  clear: {
    id: 'clear', source: 'qwantani_noon_puresky', hdr: 'sky/clear_1k.hdr', jpg: 'sky/clear_4k.jpg',
    minSunFraction: 0, shadowSoftness: 1, skyGain: 2.8,
    fallback: { elevationDeg: 55, turbidity: 2.5, rayleigh: 1.2, mie: 0.004, mieG: 0.8, clouds: 0, sunRatio: 5 },
  },
  partlyCloudy: {
    id: 'partlyCloudy', source: 'kloofendal_48d_partly_cloudy_puresky', hdr: 'sky/partly_cloudy_1k.hdr', jpg: 'sky/partly_cloudy_4k.jpg',
    minSunFraction: 0, shadowSoftness: 1,
    fallback: { elevationDeg: 48, turbidity: 3, rayleigh: 1.2, mie: 0.005, mieG: 0.8, clouds: 0.35, sunRatio: 4 },
  },
  golden: {
    id: 'golden', source: 'quarry_01_puresky', hdr: 'sky/golden_1k.hdr', jpg: 'sky/golden_4k.jpg',
    minSunFraction: 0, shadowSoftness: 1.2,
    fallback: { elevationDeg: 10, turbidity: 6, rayleigh: 2.5, mie: 0.006, mieG: 0.85, clouds: 0.1, sunRatio: 3 },
  },
  overcast: {
    id: 'overcast', source: 'kloofendal_overcast_puresky', hdr: 'sky/overcast_1k.hdr', jpg: 'sky/overcast_4k.jpg',
    minSunFraction: 0.35, shadowSoftness: 6,
    fallback: { elevationDeg: 30, turbidity: 12, rayleigh: 0.6, mie: 0.02, mieG: 0.7, clouds: 0.95, sunRatio: 0.35 },
  },
  misty: {
    id: 'misty', source: 'kloofendal_28d_misty_puresky', hdr: 'sky/misty_1k.hdr', jpg: 'sky/misty_4k.jpg',
    minSunFraction: 0.5, shadowSoftness: 3,
    fallback: { elevationDeg: 25, turbidity: 10, rayleigh: 1, mie: 0.015, mieG: 0.8, clouds: 0.5, sunRatio: 0.8 },
  },
  morning: {
    id: 'morning', source: 'syferfontein_18d_clear_puresky', hdr: 'sky/morning_1k.hdr', jpg: 'sky/morning_4k.jpg',
    minSunFraction: 0, shadowSoftness: 1, skyGain: 2.8,
    fallback: { elevationDeg: 18, turbidity: 4, rayleigh: 1.8, mie: 0.005, mieG: 0.8, clouds: 0.05, sunRatio: 4 },
  },
};

export interface EnvPreset {
  sky: SkyId;
  /** Heading (DESIGN §2: 0 faces -Z, positive turns clockwise) of the sun. The HDRI is turned to put its sun there. */
  sunHeadingDeg: number;
  /** Haze extinction at the fog base height (1/m). */
  haze: number;
  /** Haze scale height (m): density falls by e over this rise. */
  hazeHeight: number;
  /** Exposure bias in stops. */
  ev: number;
  /** Ground albedo (linear RGB). Fills the HDRI's lower half so the image light carries ground bounce. */
  ground: [number, number, number];
  /** Camera white balance as RGB gains, like a daylight preset that leaves golden light golden. Normalized to unit luminance. */
  whiteBalance?: [number, number, number];
  /** Gains on the sun's color, luminance kept: a low sun through more air is redder than the photo's. */
  sunTint?: [number, number, number];
  /**
   * A glow low in the sky toward the sun, as a share of the horizon's own radiance per channel,
   * fading upward over about 9 degrees: the amber band of a low sun.
   */
  glow?: [number, number, number];
}

const WB_GOLDEN: [number, number, number] = [1.12, 1.0, 0.84];
/** Golden hour with the sun low ahead of play: warmer still, as the eye remembers it. */
const WB_GOLDEN_LOW: [number, number, number] = [1.2, 1.0, 0.74];
const GOLDEN_LOW: Pick<EnvPreset, 'sunTint' | 'glow'> = { sunTint: [1, 0.86, 0.66], glow: [1.6, 0.62, 0.1] };
const WB_MORNING: [number, number, number] = [1.04, 1.0, 0.94];
const WB_OVERCAST: [number, number, number] = [1.03, 1.0, 0.95];

const FOREST_GROUND: [number, number, number] = [0.05, 0.065, 0.035];
const LINKS_GROUND: [number, number, number] = [0.11, 0.13, 0.07];
const DESERT_GROUND: [number, number, number] = [0.3, 0.17, 0.1];
/** Mown lawns, paths, and the town around them. */
const URBAN_GROUND: [number, number, number] = [0.09, 0.1, 0.06];
/** Heather and peat, grey-green turf. */
const HIGHLANDS_GROUND: [number, number, number] = [0.075, 0.068, 0.045];
const WB_URBAN: [number, number, number] = [1.04, 1.0, 0.95];
const WB_URBAN_MORNING: [number, number, number] = [1.07, 1.0, 0.91];
const WB_URBAN_OVERCAST: [number, number, number] = [1.05, 1.0, 0.94];
const WB_COLD: [number, number, number] = [0.96, 1.0, 1.06];
const WB_HIGHLANDS: [number, number, number] = [0.99, 1.0, 1.02];
const WB_HIGHLANDS_OVERCAST: [number, number, number] = [0.97, 1.0, 1.05];

/** Holes open toward -Z, so a sun near ±90° lights the tee shot from the side. */
export const ENVIRONMENTS: Readonly<Record<ThemeId, Record<TimeOfDayId, EnvPreset>>> = {
  forest: {
    morning: { sky: 'misty', sunHeadingDeg: -55, haze: 0.0022, hazeHeight: 30, ev: 0, ground: FOREST_GROUND },
    midday: { sky: 'partlyCloudy', sunHeadingDeg: 145, haze: 0.0004, hazeHeight: 80, ev: 0, ground: FOREST_GROUND },
    golden: { sky: 'golden', sunHeadingDeg: -100, haze: 0.0005, hazeHeight: 60, ev: 0, ground: FOREST_GROUND, whiteBalance: WB_GOLDEN },
    overcast: { sky: 'overcast', sunHeadingDeg: 120, haze: 0.0008, hazeHeight: 80, ev: 0, ground: FOREST_GROUND, whiteBalance: WB_OVERCAST },
  },
  links: {
    morning: { sky: 'morning', sunHeadingDeg: -70, haze: 0.0005, hazeHeight: 60, ev: 0.5, ground: LINKS_GROUND, whiteBalance: WB_MORNING },
    midday: { sky: 'partlyCloudy', sunHeadingDeg: 160, haze: 0.0004, hazeHeight: 100, ev: 0, ground: LINKS_GROUND },
    golden: { sky: 'golden', sunHeadingDeg: 50, haze: 0.0005, hazeHeight: 70, ev: 0, ground: LINKS_GROUND, whiteBalance: WB_GOLDEN_LOW, ...GOLDEN_LOW },
    overcast: { sky: 'overcast', sunHeadingDeg: -130, haze: 0.0008, hazeHeight: 100, ev: 0, ground: LINKS_GROUND, whiteBalance: WB_OVERCAST },
  },
  desert: {
    morning: { sky: 'morning', sunHeadingDeg: 65, haze: 0.0003, hazeHeight: 120, ev: 0.5, ground: DESERT_GROUND, whiteBalance: WB_MORNING },
    midday: { sky: 'clear', sunHeadingDeg: -150, haze: 0.00022, hazeHeight: 200, ev: 0, ground: DESERT_GROUND },
    golden: { sky: 'golden', sunHeadingDeg: -95, haze: 0.0004, hazeHeight: 100, ev: 0, ground: DESERT_GROUND, whiteBalance: WB_GOLDEN },
    overcast: { sky: 'overcast', sunHeadingDeg: 110, haze: 0.0006, hazeHeight: 150, ev: 0, ground: DESERT_GROUND, whiteBalance: WB_OVERCAST },
  },
  // A city park: a little hazy and warm at every hour, the town's smoke in the air.
  urban: {
    morning: { sky: 'morning', sunHeadingDeg: 80, haze: 0.0011, hazeHeight: 70, ev: 0.35, ground: URBAN_GROUND, whiteBalance: WB_URBAN_MORNING },
    midday: { sky: 'partlyCloudy', sunHeadingDeg: -140, haze: 0.0008, hazeHeight: 110, ev: 0, ground: URBAN_GROUND, whiteBalance: WB_URBAN },
    golden: { sky: 'golden', sunHeadingDeg: -50, haze: 0.0009, hazeHeight: 80, ev: 0, ground: URBAN_GROUND, whiteBalance: WB_GOLDEN_LOW, ...GOLDEN_LOW },
    overcast: { sky: 'overcast', sunHeadingDeg: 135, haze: 0.0012, hazeHeight: 110, ev: 0, ground: URBAN_GROUND, whiteBalance: WB_URBAN_OVERCAST },
  },
  savanna: {
    morning: { sky: 'morning', sunHeadingDeg: 80, haze: 0.0011, hazeHeight: 70, ev: 0.35, ground: URBAN_GROUND, whiteBalance: WB_URBAN_MORNING },
    midday: { sky: 'partlyCloudy', sunHeadingDeg: -140, haze: 0.0008, hazeHeight: 110, ev: 0, ground: URBAN_GROUND, whiteBalance: WB_URBAN },
    golden: { sky: 'golden', sunHeadingDeg: -50, haze: 0.0009, hazeHeight: 80, ev: 0, ground: URBAN_GROUND, whiteBalance: WB_GOLDEN_LOW, ...GOLDEN_LOW },
    overcast: { sky: 'overcast', sunHeadingDeg: 135, haze: 0.0012, hazeHeight: 110, ev: 0, ground: URBAN_GROUND, whiteBalance: WB_URBAN_OVERCAST },
  },
  // Open moor: clear and cold in the morning, heavy and low under cloud, haze held in the glens.
  highlands: {
    morning: { sky: 'morning', sunHeadingDeg: -75, haze: 0.00028, hazeHeight: 35, ev: 0.3, ground: HIGHLANDS_GROUND, whiteBalance: WB_COLD },
    midday: { sky: 'partlyCloudy', sunHeadingDeg: 165, haze: 0.0003, hazeHeight: 90, ev: 0, ground: HIGHLANDS_GROUND, whiteBalance: WB_HIGHLANDS },
    golden: { sky: 'golden', sunHeadingDeg: 55, haze: 0.00035, hazeHeight: 60, ev: 0, ground: HIGHLANDS_GROUND, whiteBalance: WB_GOLDEN_LOW, ...GOLDEN_LOW },
    overcast: { sky: 'overcast', sunHeadingDeg: -120, haze: 0.0013, hazeHeight: 45, ev: -0.15, ground: HIGHLANDS_GROUND, whiteBalance: WB_HIGHLANDS_OVERCAST },
  },
};

/** A gray card under the scene's horizontal irradiance maps to scene-linear 0.18 times this. */
const EXPOSURE_KEY = Math.PI * 0.85;
/** Brightest the sun disc may be after exposure; keeps bloom in check. */
const SUN_DISC_CAP = 60;
/** Drawn sun radius. A little over the real 0.27° so it reads at game resolutions. */
const SUN_DISC_RAD = (0.32 * Math.PI) / 180;
/** Fog toward the sun is at most this many times brighter than away from it. */
const GLOW_CAP = 1.2;
/** Default fog curtain that hides the world's far edge (m from the camera, horizontally). */
export const FOG_EDGE_DEFAULT = { start: 360, end: 680 };

/* ───────────────────────────── Shader patches ───────────────────────────── */

/** Sun shadow cascades the shaders are built for. Tiers use 1..MAX_CASCADES. */
export const MAX_CASCADES = 4;

/*
 * Plain objects, not Vector4: UniformsUtils.clone copies three.js math objects but passes plain
 * objects through by reference, so every material's copy of these uniforms stays live.
 */
const FOG_HEIGHT = { x: 0, y: 0, z: 0, w: 0 }; // falloff (1/m), base height, edge start, edge end
const FOG_SUN = { x: 0, y: 0, z: -1, w: 8 }; // horizontal direction toward the sun, inscatter exponent
const FOG_INSCATTER = { x: 0, y: 0, z: 0 }; // linear RGB added toward the sun

const FOG_PARS_VERTEX = /* glsl */ `
#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vFogViewPosition;
#endif
`;

const FOG_VERTEX = /* glsl */ `
#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vFogViewPosition = mvPosition.xyz;
#endif
`;

const FOG_PARS_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vFogViewPosition;
	#ifdef FOG_EXP2
		uniform float fogDensity;
		uniform vec4 aceFogHeight;
		uniform vec4 aceFogSun;
		uniform vec3 aceFogInscatter;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif
`;

// Exact exponential height fog along the view ray, a distance curtain that hides the world's edge,
// and a tint toward the sun. Without the ace uniforms (w == 0) it is three's own FogExp2.
const FOG_FRAGMENT = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor;
		vec3 aceFogTint = fogColor;
		if ( aceFogHeight.w > 0.0 ) {
			vec3 aceRay = ( vec4( vFogViewPosition, 0.0 ) * viewMatrix ).xyz;
			float aceDist = length( aceRay );
			float aceRise = clamp( aceFogHeight.x * aceRay.y, - 30.0, 30.0 );
			float aceDepth = fogDensity * aceDist * exp( clamp( - aceFogHeight.x * ( cameraPosition.y - aceFogHeight.y ), - 30.0, 30.0 ) );
			aceDepth *= abs( aceRise ) > 1e-4 ? ( 1.0 - exp( - aceRise ) ) / aceRise : 1.0;
			float aceFlat = length( aceRay.xz );
			aceDepth += 4.0 * smoothstep( aceFogHeight.z, aceFogHeight.w, aceFlat );
			fogFactor = 1.0 - exp( - aceDepth );
			// The glow lies along the horizon toward the sun: a ray looking down at the ground has none,
			// or from overhead it fans out from the point under the camera as a wedge.
			vec2 aceHz = aceRay.xz / max( aceDist, 1e-3 );
			aceFogTint += aceFogInscatter * pow( max( dot( aceHz, aceFogSun.xz ), 0.0 ), aceFogSun.w );
		} else {
			fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
		}
		gl_FragColor.rgb = mix( gl_FragColor.rgb, aceFogTint, fogFactor );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	#endif
#endif
`;

let patched = false;

/**
 * Patch three's shader chunks once, before any material compiles. Idempotent. Runs on import of
 * this module and again in createGameRenderer.
 */
export function installShaderPatches(): void {
  if (patched) return;
  patched = true;

  ShaderChunk.fog_pars_vertex = FOG_PARS_VERTEX;
  ShaderChunk.fog_vertex = FOG_VERTEX;
  ShaderChunk.fog_pars_fragment = FOG_PARS_FRAGMENT;
  ShaderChunk.fog_fragment = FOG_FRAGMENT;

  const extra: Record<string, unknown> = { aceFogHeight: FOG_HEIGHT, aceFogSun: FOG_SUN, aceFogInscatter: FOG_INSCATTER };
  const addTo = (uniforms: Record<string, IUniform>) => {
    for (const [k, v] of Object.entries(extra)) uniforms[k] = { value: v };
  };
  addTo(UniformsLib.fog as unknown as Record<string, IUniform>);
  for (const shader of Object.values(ShaderLib) as { uniforms?: Record<string, IUniform> }[]) {
    if (shader.uniforms && 'fogColor' in shader.uniforms) addTo(shader.uniforms);
  }

  // Up to four cascades, each with its own normal offset (cascade.w holds its texel size in meters).
  ShaderChunk.shadowmap_pars_fragment = ShaderChunk.shadowmap_pars_fragment
    .replace('#define SUN_LIGHT_CASCADES 2', `#define SUN_LIGHT_CASCADES ${MAX_CASCADES}`)
    .replace(
      'sunShadowMatrix[ cascadeOffset + i ] * shadowWorldPosition',
      'sunShadowMatrix[ cascadeOffset + i ] * vec4( vSunShadowWorldPosition.xyz + vSunShadowWorldNormal * ( sunLightShadow.shadowNormalBias * ( cascade.w > 0.0 ? cascade.w : 1.0 ) ), 1.0 )',
    );
}

installShaderPatches();

/* ───────────────────────────── Sun cascades ───────────────────────────── */

interface ShadowInternals {
  _cameras: OrthographicCamera[];
  _matrices: Matrix4[];
  _frustums: Frustum[];
  _cascadeData: Vector4[];
  _cascadeSplits: number[];
  _viewports: Vector4[];
  _viewportCount: number;
  _frameExtents: { set(x: number, y: number): void };
  _updateMatrix(camera: OrthographicCamera, matrix: Matrix4, frustum: Frustum, viewport?: Vector4): void;
}

const _orient = new Matrix4();
const _viewToLight = new Matrix4();
const _lightDir = new Vector3();
const _up = new Vector3();
const _center = new Vector3();
const _origin = new Vector3();
const _near = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const _far = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const _corners = Array.from({ length: 8 }, () => new Vector3());
/** Culls every object: a cascade not redrawn this frame draws nothing. */
const NO_FRUSTUM = new Frustum();
for (const p of NO_FRUSTUM.planes) {
  p.normal.set(0, 0, 0);
  p.constant = -1e30;
}

/**
 * SunLightShadow with 1..4 cascades and a fixed shadow distance. Always reports MAX_CASCADES
 * viewports so the shader's uniform arrays stay full; unused cascades get an empty viewport and a
 * frustum that culls everything. Cascades are bounding spheres snapped to the texel grid, so
 * they do not shimmer as the camera moves or turns.
 */
export class CascadedSunShadow extends SunLightShadow {
  /** Cascades in use, 1..MAX_CASCADES. Call configure() to change. */
  cascades = 3;
  /** Shadows end this far from the camera (m). */
  distance = 250;
  /** Practical split weight: 0 is uniform, 1 is logarithmic. */
  splitLambda = 0.7;
  /** Fraction of each cascade's depth range that blends into the next. */
  fade = 0.12;
  /** How far beyond the view toward the sun casters may stand (m). Tall trees behind the camera. */
  casterReach = 150;
  /**
   * Bit i set: cascade i is drawn this frame. A cascade left out keeps last frame's depth and
   * matrices, which stay true while the camera and sun hold still. Set by the renderer, which also
   * clears only the drawn cascades.
   */
  updateMask = (1 << MAX_CASCADES) - 1;
  /**
   * Far cascades (all but the first) drawn now reach this much further than the view needs, as a
   * fraction of their radius, and as many meters deeper. Set by the renderer while the camera
   * moves, so a cascade that waits a frame or two for its next turn still covers the view.
   */
  margin = 0;

  constructor() {
    super();
    const s = this as unknown as ShadowInternals;
    s._cameras = [];
    s._matrices = [];
    s._frustums = [];
    s._cascadeData = [];
    s._viewports = [];
    for (let i = 0; i < MAX_CASCADES; i++) {
      s._cameras.push(new OrthographicCamera());
      s._matrices.push(new Matrix4());
      s._frustums.push(new Frustum());
      s._cascadeData.push(new Vector4());
      s._viewports.push(new Vector4());
    }
    s._cascadeSplits = new Array(MAX_CASCADES + 1).fill(0);
    s._viewportCount = MAX_CASCADES;
    this.configure(3, 2048, 250);
  }

  configure(cascades: number, mapSize: number, distance: number): void {
    this.cascades = Math.max(1, Math.min(MAX_CASCADES, Math.round(cascades)));
    this.distance = distance;
    this.mapSize.set(mapSize, mapSize);
    (this as unknown as ShadowInternals)._frameExtents.set(this.cascades, 1);
  }

  override getFrustum(cascadeIndex = 0): Frustum {
    if (!(this.updateMask & (1 << cascadeIndex))) return NO_FRUSTUM;
    return (this as unknown as ShadowInternals)._frustums[cascadeIndex];
  }

  /** View-depth bounds of each cascade in use, for debugging. */
  splits(): number[] {
    return (this as unknown as ShadowInternals)._cascadeSplits.slice(0, this.cascades + 1);
  }

  override updateMatrices(light: Light, viewCamera?: Camera): void {
    const s = this as unknown as ShadowInternals;
    const n = this.cascades;
    const view = viewCamera as PerspectiveCamera | OrthographicCamera | undefined;
    if (!view) return;

    const insetX = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.x);
    const insetY = Math.min(0.25, (Math.ceil(this.radius) + 1) / this.mapSize.y);
    for (let i = 0; i < MAX_CASCADES; i++) {
      if (i < n) s._viewports[i].set(i + insetX, insetY, 1 - 2 * insetX, 1 - 2 * insetY);
      else s._viewports[i].set(0, 0, 0, 0);
    }
    const resX = this.mapSize.x * (1 - 2 * insetX);
    const resY = this.mapSize.y * (1 - 2 * insetY);
    const resolution = Math.min(resX, resY);

    const camNear = view.near;
    const camFar = Math.max(camNear + 1e-3, Math.min(this.distance, view.far));
    const splits = s._cascadeSplits;
    splits[0] = camNear;
    for (let i = 1; i < n; i++) {
      const a = i / n;
      const uniform = camNear + (camFar - camNear) * a;
      const log = camNear > 0 ? camNear * Math.pow(camFar / camNear, a) : uniform;
      splits[i] = this.splitLambda * log + (1 - this.splitLambda) * uniform;
    }
    splits[n] = camFar;

    _lightDir.setFromMatrixPosition(light.matrixWorld).negate().normalize();
    _up.set(0, 1, 0);
    if (Math.abs(_up.dot(_lightDir)) > 0.99) _up.set(0, 0, 1);
    _orient.lookAt(_origin, _lightDir, _up);
    _viewToLight.copy(_orient).transpose().multiply(view.matrixWorld);

    const zNear = -1;
    let maxZ = -Infinity;
    for (let i = 0; i < 4; i++) {
      const x = i === 0 || i === 1 ? 1 : -1;
      const y = i === 0 || i === 3 ? 1 : -1;
      const nc = _near[i].set(x, y, zNear).applyMatrix4(view.projectionMatrixInverse);
      const fc = _far[i];
      if ((view as PerspectiveCamera).isPerspectiveCamera) fc.copy(nc).multiplyScalar(camFar / camNear);
      else fc.set(nc.x, nc.y, -camFar);
      nc.applyMatrix4(_viewToLight);
      fc.applyMatrix4(_viewToLight);
      maxZ = Math.max(maxZ, nc.z, fc.z);
    }
    maxZ += this.casterReach;

    const shadowNear = this.camera.near;
    const base = this.camera as OrthographicCamera & { _reversedDepth?: boolean; reversedDepth?: boolean };
    for (let i = 0; i < MAX_CASCADES; i++) {
      const cam = s._cameras[i] as OrthographicCamera & { _reversedDepth?: boolean };
      if (i >= n) {
        s._cascadeData[i].set(1e10, -1e10, 0, 0);
        for (const p of s._frustums[i].planes) {
          p.normal.set(0, 0, 0);
          p.constant = -1e30;
        }
        continue;
      }
      if (!(this.updateMask & (1 << i))) continue;
      const cNear = i === 0 ? splits[0] : s._cascadeData[i - 1].z;
      const cFar = splits[i + 1];
      const fadeStart = cFar - this.fade * (cFar - splits[i]);
      const nearA = (cNear - camNear) / (camFar - camNear);
      const farA = (cFar - camNear) / (camFar - camNear);
      _center.set(0, 0, 0);
      for (let j = 0; j < 4; j++) {
        _corners[j * 2].lerpVectors(_near[j], _far[j], nearA);
        _corners[j * 2 + 1].lerpVectors(_near[j], _far[j], farA);
        _center.add(_corners[j * 2]).add(_corners[j * 2 + 1]);
      }
      _center.multiplyScalar(1 / 8);
      let r2 = 0;
      let minZ = Infinity;
      for (let j = 0; j < 8; j++) {
        r2 = Math.max(r2, _corners[j].distanceToSquared(_center));
        minZ = Math.min(minZ, _corners[j].z);
      }
      // Round the radius up to a whole step so the texel size, and the snap grid, never wobble.
      let radius = Math.ceil(Math.sqrt(r2) * (i > 0 ? 1 + this.margin : 1) * 4) / 4;
      const extra = i > 0 && this.margin > 0 ? radius - Math.sqrt(r2) : 0;
      radius /= 1 - 1 / resolution;
      const tx = (2 * radius) / resX;
      const ty = (2 * radius) / resY;
      _center.x = Math.round(_center.x / tx) * tx;
      _center.y = Math.round(_center.y / ty) * ty;
      s._cascadeData[i].set(i === 0 ? -1e10 : cNear, cFar, fadeStart, Math.max(tx, ty));

      _center.z = maxZ + shadowNear;
      _center.applyMatrix4(_orient);
      cam.position.copy(_center);
      cam.quaternion.setFromRotationMatrix(_orient);
      cam.left = -radius;
      cam.right = radius;
      cam.top = radius;
      cam.bottom = -radius;
      cam.near = shadowNear;
      cam.far = maxZ - minZ + 2 * shadowNear + extra;
      cam.coordinateSystem = base.coordinateSystem;
      cam._reversedDepth = base.reversedDepth;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      s._updateMatrix(cam, s._matrices[i], s._frustums[i], s._viewports[i]);
    }
  }
}

/* ───────────────────────────── Sky analysis ───────────────────────────── */

const DEG = Math.PI / 180;
const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Equirect convention shared with three.js (common.glsl equirectUv): u = atan(z, x) / 2π + 0.5, row 0 at the zenith. */
function pixelDir(col: number, row: number, w: number, h: number, out: Vector3): Vector3 {
  const el = Math.PI / 2 - ((row + 0.5) * Math.PI) / h;
  const phi = ((col + 0.5) / w - 0.5) * 2 * Math.PI;
  return out.set(Math.cos(el) * Math.cos(phi), Math.sin(el), Math.cos(el) * Math.sin(phi));
}

export interface SkyAnalysis {
  /** Toward the sun, in the image's own frame. */
  sunDir: Vector3;
  /** True when a compact sun was found. Overcast skies have none; their brightest patch stands in. */
  sharpSun: boolean;
  /** Irradiance from the sun on a surface facing it, per channel, after the minimum floor. */
  sunIrradiance: Color;
  /** Irradiance from the sky (sun removed) on a level surface, per channel. */
  skyIrradiance: Color;
  /** Horizon radiance away from the sun, per channel. */
  horizon: Color;
  /** Extra horizon radiance toward the sun, per channel. */
  horizonGlow: Color;
  /** Falloff of the glow: glow × cos(Δazimuth)^exponent. */
  horizonExponent: number;
}

const _d = new Vector3();

/**
 * Find the sun and measure the light. Works on a copy: removes the sun disc from `work` in place.
 * `knownSun` skips the search (the fallback sky knows where it put its sun).
 */
function analyzeSky(work: Float32Array, w: number, h: number, def: SkyDef, knownSun: Vector3 | null): SkyAnalysis {
  const dTh = Math.PI / h;
  const dPh = (2 * Math.PI) / w;
  const upper = h >> 1;

  let maxL = 0;
  let maxI = 0;
  const sample: number[] = [];
  for (let r = 0; r < upper; r++) {
    for (let c = 0; c < w; c++) {
      const i = (r * w + c) * 4;
      const L = lum(work[i], work[i + 1], work[i + 2]);
      if (L > maxL) {
        maxL = L;
        maxI = r * w + c;
      }
      if ((c & 7) === 0) sample.push(L);
    }
  }
  sample.sort((a, b) => a - b);
  const median = sample[sample.length >> 1] || 1e-6;

  const sunDir = new Vector3();
  let sharp = false;
  if (knownSun) {
    sunDir.copy(knownSun).normalize();
    sharp = true;
  } else if (maxL > 200 * median) {
    // A compact sun: luminance-weighted centroid of the peak, near the brightest pixel.
    sharp = true;
    const peak = pixelDir(maxI % w, Math.floor(maxI / w), w, h, new Vector3());
    const thr = Math.max(maxL * 0.05, median * 50);
    const cosNear = Math.cos(4 * DEG);
    for (let r = 0; r < upper; r++) {
      const el = Math.PI / 2 - (r + 0.5) * dTh;
      const dw = Math.cos(el) * dTh * dPh;
      for (let c = 0; c < w; c++) {
        const i = (r * w + c) * 4;
        const L = lum(work[i], work[i + 1], work[i + 2]);
        if (L <= thr) continue;
        pixelDir(c, r, w, h, _d);
        if (_d.dot(peak) < cosNear) continue;
        sunDir.addScaledVector(_d, (L - thr) * dw);
      }
    }
    sunDir.normalize();
  } else {
    sunDir.copy(brightestRegion(work, w, h));
  }

  const sunEl = Math.asin(Math.min(1, Math.max(-1, sunDir.y)));
  const rSun = (knownSun ? 1.5 : 2.5) * DEG;
  const cosIn = Math.cos(rSun);
  // Just outside the cut: the level the sun's aureole must meet with no step.
  const cosOut = Math.cos(1.3 * rSun);
  const ring = [0, 0, 0];
  let ringN = 0;
  const rowLo = Math.max(0, Math.floor((Math.PI / 2 - sunEl - 2.2 * rSun) / dTh));
  const rowHi = Math.min(h - 1, Math.ceil((Math.PI / 2 - sunEl + 2.2 * rSun) / dTh));
  for (let r = rowLo; r <= rowHi; r++) {
    for (let c = 0; c < w; c++) {
      const cs = pixelDir(c, r, w, h, _d).dot(sunDir);
      if (cs < cosIn && cs >= cosOut) {
        const i = (r * w + c) * 4;
        ring[0] += work[i];
        ring[1] += work[i + 1];
        ring[2] += work[i + 2];
        ringN++;
      }
    }
  }
  if (ringN > 0) for (let k = 0; k < 3; k++) ring[k] /= ringN;

  const sun = [0, 0, 0];
  if (sharp) {
    for (let r = rowLo; r <= rowHi; r++) {
      const el = Math.PI / 2 - (r + 0.5) * dTh;
      const dw = Math.cos(el) * dTh * dPh;
      for (let c = 0; c < w; c++) {
        const cs = pixelDir(c, r, w, h, _d).dot(sunDir);
        if (cs < cosIn) continue;
        const i = (r * w + c) * 4;
        // Cut the disc out of the image light; the SunLight carries it instead. What stays is a
        // smooth aureole that rises toward the sun, so the sky has no ring where the cut ends.
        const theta = Math.max(0.3 * DEG, Math.acos(Math.min(1, cs)));
        const env = Math.min(6, Math.pow(rSun / theta, 1.5));
        for (let k = 0; k < 3; k++) {
          const keep = Math.min(work[i + k], ring[k] * env);
          sun[k] += (work[i + k] - keep) * dw;
          work[i + k] = keep;
        }
      }
    }
  }

  if (sharp && !knownSun) removeLensStar(work, w, h, sunDir, 0.5 * rSun, 20 * DEG);

  // The sky's light against the sun's, before anything is measured from it.
  const gain = def.skyGain ?? 1;
  if (gain !== 1) for (let i = 0; i < upper * w * 4; i++) if ((i & 3) !== 3) work[i] *= gain;

  const sky = [0, 0, 0];
  for (let r = 0; r < upper; r++) {
    const el = Math.PI / 2 - (r + 0.5) * dTh;
    const wgt = Math.sin(el) * Math.cos(el) * dTh * dPh;
    for (let c = 0; c < w; c++) {
      const i = (r * w + c) * 4;
      sky[0] += work[i] * wgt;
      sky[1] += work[i + 1] * wgt;
      sky[2] += work[i + 2] * wgt;
    }
  }

  // Hidden or weak sun: give it a floor so the scene keeps a soft key light and readable shape.
  const sinEl = Math.max(0.15, Math.sin(sunEl));
  const skyL = lum(sky[0], sky[1], sky[2]);
  const sunL = lum(sun[0], sun[1], sun[2]);
  const floorL = (def.minSunFraction * skyL) / sinEl;
  if (sunL < floorL) {
    const tint = sunL > 1e-6 ? sun.map((v) => v / sunL) : ringN > 0 && lum(ring[0], ring[1], ring[2]) > 0
      ? ring.map((v) => v / lum(ring[0], ring[1], ring[2]))
      : [1, 1, 1];
    for (let k = 0; k < 3; k++) sun[k] = tint[k] * floorL;
  }

  const fit = fitHorizon(work, w, h, sunDir);
  return {
    sunDir,
    sharpSun: sharp,
    sunIrradiance: new Color(sun[0], sun[1], sun[2]),
    skyIrradiance: new Color(sky[0], sky[1], sky[2]),
    horizon: fit.horizon,
    horizonGlow: fit.glow,
    horizonExponent: fit.exponent,
  };
}

const _e1 = new Vector3();
const _e2 = new Vector3();
const _q = new Vector3();

/**
 * Captured suns carry the camera's diffraction star: thin radial streaks fixed in the sky. Replace
 * each pixel near the sun with the median of its neighbors along the circle around the sun. Thin
 * streaks go; clouds, which are wide along that circle, stay.
 */
function removeLensStar(work: Float32Array, w: number, h: number, sun: Vector3, rIn: number, rOut: number): void {
  _e1.set(0, 1, 0);
  if (Math.abs(sun.y) > 0.9) _e1.set(1, 0, 0);
  _e1.addScaledVector(sun, -_e1.dot(sun)).normalize();
  _e2.crossVectors(sun, _e1);
  const sunEl = Math.asin(sun.y);
  const dTh = Math.PI / h;
  const rowLo = Math.max(0, Math.floor((Math.PI / 2 - sunEl - rOut) / dTh));
  const rowHi = Math.min(h - 1, Math.ceil((Math.PI / 2 - sunEl + rOut) / dTh));
  const cosOut = Math.cos(rOut);
  const cosIn = Math.cos(rIn);
  const pixArc = (2 * Math.PI) / w;
  const K = 7;
  const samples: { l: number; i: number }[] = Array.from({ length: 2 * K + 1 }, () => ({ l: 0, i: 0 }));
  const edits: { o: number; r: number; g: number; b: number }[] = [];
  const fetchIndex = (dir: Vector3) => {
    const el = Math.asin(Math.max(-1, Math.min(1, dir.y)));
    const phi = Math.atan2(dir.z, dir.x);
    const row = Math.min(h - 1, Math.max(0, Math.floor(((Math.PI / 2 - el) / Math.PI) * h)));
    const col = ((Math.floor(((phi / (2 * Math.PI)) + 0.5) * w) % w) + w) % w;
    return (row * w + col) * 4;
  };
  for (let r = rowLo; r <= rowHi; r++) {
    for (let c = 0; c < w; c++) {
      pixelDir(c, r, w, h, _d);
      const cs = _d.dot(sun);
      if (cs < cosOut || cs >= cosIn) continue;
      const theta = Math.acos(Math.min(1, cs));
      const psi = Math.atan2(_d.dot(_e2), _d.dot(_e1));
      const step = Math.min(0.1, (1.2 * pixArc) / Math.sin(theta));
      for (let j = -K; j <= K; j++) {
        const a = psi + j * step;
        _q.copy(sun).multiplyScalar(Math.cos(theta))
          .addScaledVector(_e1, Math.sin(theta) * Math.cos(a))
          .addScaledVector(_e2, Math.sin(theta) * Math.sin(a));
        const i = fetchIndex(_q);
        const sm = samples[j + K];
        sm.i = i;
        sm.l = lum(work[i], work[i + 1], work[i + 2]);
      }
      samples.sort((x, y) => x.l - y.l);
      const m = samples[K].i;
      const o = (r * w + c) * 4;
      // Fade out toward the outer edge so the patch leaves no ring.
      const t = smooth(cosOut, Math.cos(rOut * 0.8), cs);
      edits.push({
        o,
        r: work[o] + (Math.min(work[o], work[m]) - work[o]) * t,
        g: work[o + 1] + (Math.min(work[o + 1], work[m + 1]) - work[o + 1]) * t,
        b: work[o + 2] + (Math.min(work[o + 2], work[m + 2]) - work[o + 2]) * t,
      });
    }
  }
  for (const e of edits) {
    work[e.o] = e.r;
    work[e.o + 1] = e.g;
    work[e.o + 2] = e.b;
  }
}

/** Direction of the brightest broad patch of the upper sky: the sun's place in an overcast HDRI. */
function brightestRegion(work: Float32Array, w: number, h: number): Vector3 {
  const BW = 128;
  const BH = 32; // upper hemisphere only
  const bins = new Float32Array(BW * BH);
  const counts = new Float32Array(BW * BH);
  const upper = h >> 1;
  for (let r = 0; r < upper; r++) {
    const br = Math.min(BH - 1, Math.floor((r / upper) * BH));
    for (let c = 0; c < w; c++) {
      const bc = Math.min(BW - 1, Math.floor((c / w) * BW));
      const i = (r * w + c) * 4;
      bins[br * BW + bc] += lum(work[i], work[i + 1], work[i + 2]);
      counts[br * BW + bc]++;
    }
  }
  for (let i = 0; i < bins.length; i++) bins[i] /= Math.max(1, counts[i]);
  // Two box blurs, wrapping in azimuth.
  let src = bins;
  for (let pass = 0; pass < 2; pass++) {
    const dst = new Float32Array(src.length);
    for (let y = 0; y < BH; y++) {
      for (let x = 0; x < BW; x++) {
        let s = 0;
        let n = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= BH) continue;
          for (let dx = -3; dx <= 3; dx++) {
            s += src[yy * BW + ((x + dx + BW) % BW)];
            n++;
          }
        }
        dst[y * BW + x] = s / n;
      }
    }
    src = dst;
  }
  let best = 0;
  let bi = 0;
  // Skip the lowest bins: the horizon haze band is bright but is not the sun.
  for (let y = 0; y < BH - 2; y++) {
    for (let x = 0; x < BW; x++) {
      if (src[y * BW + x] > best) {
        best = src[y * BW + x];
        bi = y * BW + x;
      }
    }
  }
  const out = new Vector3();
  const bx = bi % BW;
  const by = Math.floor(bi / BW);
  for (let y = Math.max(0, by - 3); y <= Math.min(BH - 1, by + 3); y++) {
    for (let dx = -5; dx <= 5; dx++) {
      const x = (bx + dx + BW) % BW;
      const v = src[y * BW + x];
      if (v < best * 0.9) continue;
      const col = ((x + 0.5) / BW) * w - 0.5;
      const row = ((y + 0.5) / BH) * upper - 0.5;
      out.addScaledVector(pixelDir(col, row, w, h, _d), v - best * 0.9 + 1e-6);
    }
  }
  return out.normalize();
}

/** Horizon color away from the sun, plus a glow toward it: color(Δaz) = horizon + glow × max(cos Δaz, 0)^n. */
function fitHorizon(work: Float32Array, w: number, h: number, sunDir: Vector3): { horizon: Color; glow: Color; exponent: number } {
  const BINS = 72;
  const acc = new Float32Array(BINS * 3);
  const cnt = new Float32Array(BINS);
  const r0 = Math.floor((h / 2) * (1 - 5 / 90));
  const r1 = Math.floor((h / 2) * (1 - 0.5 / 90));
  for (let r = r0; r < r1; r++) {
    for (let c = 0; c < w; c++) {
      const b = Math.min(BINS - 1, Math.floor((c / w) * BINS));
      const i = (r * w + c) * 4;
      acc[b * 3] += work[i];
      acc[b * 3 + 1] += work[i + 1];
      acc[b * 3 + 2] += work[i + 2];
      cnt[b]++;
    }
  }
  for (let b = 0; b < BINS; b++) for (let k = 0; k < 3; k++) acc[b * 3 + k] /= Math.max(1, cnt[b]);
  const sunPhi = Math.atan2(sunDir.z, sunDir.x);
  const delta = (b: number) => {
    const phi = ((b + 0.5) / BINS - 0.5) * 2 * Math.PI;
    let d = phi - sunPhi;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return Math.abs(d);
  };
  const away = [0, 0, 0];
  const toward = [0, 0, 0];
  let na = 0;
  let nt = 0;
  for (let b = 0; b < BINS; b++) {
    const d = delta(b);
    if (d >= 100 * DEG) {
      for (let k = 0; k < 3; k++) away[k] += acc[b * 3 + k];
      na++;
    } else if (d <= 7.5 * DEG) {
      for (let k = 0; k < 3; k++) toward[k] += acc[b * 3 + k];
      nt++;
    }
  }
  for (let k = 0; k < 3; k++) {
    away[k] /= Math.max(1, na);
    toward[k] /= Math.max(1, nt);
  }
  const glow = toward.map((v, k) => Math.max(0, v - away[k]));
  const awayL = lum(away[0], away[1], away[2]);
  // A low sun's own halo spills into the band; past this the fog would glare over everything.
  const glowRaw = lum(glow[0], glow[1], glow[2]);
  const cap = GLOW_CAP * awayL;
  if (glowRaw > cap) for (let k = 0; k < 3; k++) glow[k] *= cap / glowRaw;
  const glow0 = lum(glow[0], glow[1], glow[2]);
  let exponent = 4;
  if (glow0 > 1e-6) {
    // Half-maximum width of the glow, averaged over both sides of the sun.
    const prof: { d: number; e: number }[] = [];
    for (let b = 0; b < BINS; b++) prof.push({ d: delta(b), e: lum(acc[b * 3], acc[b * 3 + 1], acc[b * 3 + 2]) - awayL });
    prof.sort((a, b) => a.d - b.d);
    let half = Math.PI / 2;
    for (let k = 1; k < prof.length; k += 2) {
      const e = (prof[k].e + (prof[k + 1]?.e ?? prof[k].e)) / 2;
      if (e <= glowRaw * 0.5) {
        half = prof[k].d;
        break;
      }
    }
    const ch = Math.cos(Math.min(half, 89 * DEG));
    exponent = Math.min(64, Math.max(1, Math.log(0.5) / Math.log(ch)));
  }
  return { horizon: new Color(away[0], away[1], away[2]), glow: new Color(glow[0], glow[1], glow[2]), exponent };
}

/* ───────────────────────────── Sky dome ───────────────────────────── */

const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
	vDir = position;
	// Rotation only: the sky sits at infinity. A hair inside the far plane so a depth test of LessEqual passes on cleared depth.
	vec4 p = projectionMatrix * vec4( mat3( viewMatrix ) * position, 1.0 );
	gl_Position = vec4( p.xy, p.w * 0.999999, p.w );
}
`;

const SKY_FRAGMENT = /* glsl */ `
uniform sampler2D skyMap;
uniform sampler2D detailMap;
uniform float detailAmount;
uniform float detailGamma;
uniform float detailLod;
uniform float detailYaw;
uniform vec3 sunDir;
uniform vec3 sunDisc;
uniform vec2 sunSize;
uniform vec3 horizonColor;
uniform vec3 horizonGlow;
uniform vec4 horizonSun;
varying vec3 vDir;

vec2 skyUv( vec3 d ) {
	return vec2( atan( d.z, d.x ) * 0.15915494309189535 + 0.5, asin( clamp( d.y, - 1.0, 1.0 ) ) * 0.3183098861837907 + 0.5 );
}

void main() {
	vec3 d = normalize( vDir );
	vec2 uv = skyUv( d );
	vec3 sky = texture2D( skyMap, uv ).rgb;

	if ( detailAmount > 0.0 ) {
		// Detail from the 4k JPEG: the ratio of its sharp and blurred values, applied to the HDR.
		vec2 duv = vec2( uv.x - detailYaw, uv.y );
		vec2 alt = vec2( fract( duv.x + 0.5 ), duv.y );
		vec2 dx = dFdx( duv );
		vec2 dy = dFdy( duv );
		vec2 dxa = dFdx( alt );
		vec2 dya = dFdy( alt );
		// The atan seam jumps by 1 in u; take the gradient from the copy without a seam here.
		if ( dot( dxa, dxa ) + dot( dya, dya ) < dot( dx, dx ) + dot( dy, dy ) ) { dx = dxa; dy = dya; }
		vec3 fine = textureGrad( detailMap, duv, dx, dy ).rgb;
		vec3 coarse = textureLod( detailMap, duv, detailLod ).rgb;
		vec3 ratio = pow( ( fine + 0.003 ) / ( coarse + 0.003 ), vec3( detailGamma ) );
		// The photo's lens star around the sun is not sky: near the sun, detail may darken (cloud
		// edges) but not brighten (streaks).
		float c0 = dot( d, sunDir );
		float away = smoothstep( 0.97815, 0.90631, c0 );
		ratio = clamp( ratio, 0.25, mix( 1.0, 4.0, away ) );
		sky *= mix( vec3( 1.0 ), ratio, detailAmount * smoothstep( 0.99985, 0.99863, c0 ) );
	}

	float c = dot( d, sunDir );
	sky += sunDisc * smoothstep( sunSize.y, sunSize.x, c );

	// Below the horizon the sky is the fog's own color, so far terrain fades into it with no seam.
	vec2 hz = d.xz / max( length( d.xz ), 1e-4 );
	vec3 fogCol = horizonColor + horizonGlow * pow( max( dot( hz, horizonSun.xz ), 0.0 ), horizonSun.w );
	sky = mix( fogCol, sky, smoothstep( - 0.03, 0.015, d.y ) );

	gl_FragColor = vec4( sky, 1.0 );
}
`;

export class SkyDome extends Mesh<BoxGeometry, ShaderMaterial> {
  constructor() {
    const material = new ShaderMaterial({
      name: 'ace-sky',
      uniforms: {
        skyMap: { value: null },
        detailMap: { value: null },
        detailAmount: { value: 0 },
        detailGamma: { value: 1.25 },
        detailLod: { value: 2 },
        detailYaw: { value: 0 },
        sunDir: { value: new Vector3(0, 1, 0) },
        sunDisc: { value: new Color(0, 0, 0) },
        sunSize: { value: { x: Math.cos(SUN_DISC_RAD * 0.8), y: Math.cos(SUN_DISC_RAD) } },
        horizonColor: { value: new Color(0.5, 0.6, 0.7) },
        horizonGlow: { value: new Color(0, 0, 0) },
        horizonSun: { value: new Vector4(0, 0, -1, 8) },
      },
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: BackSide,
      depthWrite: false,
      fog: false,
    });
    super(new BoxGeometry(2, 2, 2), material);
    this.name = 'ace-sky';
    this.frustumCulled = false;
    // Last among opaques: early depth rejects every pixel something else already covered.
    this.renderOrder = 1e9;
    this.matrixAutoUpdate = false;
    this.castShadow = false;
    this.receiveShadow = false;
  }

  override raycast(): void {}
}

/* ───────────────────────────── Environment controller ───────────────────────────── */

export interface EnvironmentInfo {
  theme: ThemeId;
  time: TimeOfDayId;
  sky: SkyId;
  /** 'hdri' when the Poly Haven sky loaded, 'fallback' for the Sky shader. */
  source: 'hdri' | 'fallback';
  exposure: number;
  sunElevationDeg: number;
  /** Heading of the sun (DESIGN §2 convention). */
  sunHeadingDeg: number;
  /** True when the HDRI had a compact sun; false for overcast, where the brightest patch stands in. */
  sharpSun: boolean;
}

interface Built {
  data: Float32Array;
  w: number;
  h: number;
  analysis: SkyAnalysis;
  sunDir: Vector3;
  shift: number;
  detail: Texture | null;
  source: 'hdri' | 'fallback';
}

const _tmp = new Vector3();

/**
 * The sky HDRI is optional: the Sky shader stands in when the file is missing, when the network
 * fails on it, or when it will not decode, so a dropped connection on a multi-MB file does not stop
 * the round. Any other error is a bug and is thrown.
 */
export async function optionalSky<T>(id: string, load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (err) {
    if (err instanceof AssetMissingError) {
      console.warn(`Sky "${id}" is missing (${err.url}). Using the Sky shader. Run npm run assets.`);
      return null;
    }
    if (err instanceof AssetLoadError) {
      console.warn(`Sky "${id}" did not load: ${err.message}. Using the Sky shader.`);
      return null;
    }
    throw err;
  }
}

export class EnvironmentController {
  readonly sun: SunLight;
  readonly shadow: CascadedSunShadow;
  readonly dome = new SkyDome();
  readonly fog = new FogExp2(0xbfcad3, 0.0008);

  private pmrem: PMREMGenerator;
  private envTarget: WebGLRenderTarget | null = null;
  private skyTexture: DataTexture | null = null;
  private detailPath: string | null = null;
  private current: Built | null = null;
  private infoValue: EnvironmentInfo | null = null;
  private exposureValue = 1;
  private wb = new Color(1, 1, 1);
  private sunDirWorld = new Vector3(0, 1, 0);
  private sunColorValue = new Color(1, 1, 1);
  private sunIrradianceLum = 1;
  private token = 0;
  private baseShadowRadius = 1.5;
  private softness = 1;
  private listeners = new Set<(info: EnvironmentInfo) => void>();

  constructor(
    private renderer: WebGLRenderer,
    private scene: Scene,
    private assets: AssetLoader,
  ) {
    installShaderPatches();
    this.pmrem = new PMREMGenerator(renderer);
    this.sun = new SunLight(0xffffff, 1);
    this.sun.name = 'ace-sun';
    this.shadow = new CascadedSunShadow();
    this.sun.shadow = this.shadow;
    this.sun.castShadow = true;
    this.shadow.bias = -0.00004;
    this.shadow.normalBias = 1.2;
    this.scene.add(this.sun);
    this.scene.add(this.dome);
    this.scene.fog = this.fog;
    this.setFogEdge(FOG_EDGE_DEFAULT.start, FOG_EDGE_DEFAULT.end);
  }

  /**
   * Load and apply the sky for a theme and time. Later calls win over earlier ones still loading.
   * `forceFallback` skips the HDRI and uses the Sky shader (for tests).
   */
  async set(theme: ThemeId, time: TimeOfDayId, opts: { forceFallback?: boolean } = {}): Promise<void> {
    const token = ++this.token;
    const preset = ENVIRONMENTS[theme]?.[time] ?? ENVIRONMENTS.links.midday;
    const def = SKIES[preset.sky];
    let built = opts.forceFallback ? null : await optionalSky(def.id, () => this.buildFromHdri(def, preset));
    if (token !== this.token) {
      if (built && built.detail && built.detail !== this.current?.detail) this.releaseDetail(built);
      return;
    }
    if (!built) built = this.buildFallback(def, preset);
    this.apply(built, theme, time, preset, def);
  }

  info(): EnvironmentInfo | null {
    return this.infoValue;
  }

  exposure(): number {
    return this.exposureValue;
  }

  /** White-balance gains for the composite (unit luminance). */
  whiteBalance(out = new Color()): Color {
    return out.copy(this.wb);
  }

  /** Unit vector toward the sun, world space. */
  sunDirection(out = new Vector3()): Vector3 {
    return out.copy(this.sunDirWorld);
  }

  /** Sun color (linear, max channel 1). Multiply by sunIntensity() for irradiance. */
  sunColor(out = new Color()): Color {
    return out.copy(this.sunColorValue);
  }

  sunIntensity(): number {
    return this.sun.intensity;
  }

  /** Fog color away from the sun (linear). */
  fogColor(out = new Color()): Color {
    return out.copy(this.fog.color);
  }

  /** Fog color a view ray fades to, for this direction (linear). Matches the sky just above the horizon. */
  fogColorToward(dir: Vec3, out = new Color()): Color {
    out.copy(this.fog.color);
    const len = Math.hypot(dir.x, dir.z);
    if (len < 1e-6) return out;
    const d = Math.max(0, (dir.x * FOG_SUN.x + dir.z * FOG_SUN.z) / len);
    const k = Math.pow(d, FOG_SUN.w);
    return out.setRGB(out.r + FOG_INSCATTER.x * k, out.g + FOG_INSCATTER.y * k, out.b + FOG_INSCATTER.z * k);
  }

  /** Where the distance curtain starts and where it is opaque (m, horizontal from the camera). */
  setFogEdge(start: number, end: number): void {
    FOG_HEIGHT.z = Math.max(0, Math.min(start, end - 1));
    FOG_HEIGHT.w = Math.max(1, end);
  }

  fogEdge(): { start: number; end: number } {
    return { start: FOG_HEIGHT.z, end: FOG_HEIGHT.w };
  }

  /** World height where haze is densest (m). Set it near the hole's ground level. */
  setFogBaseHeight(y: number): void {
    FOG_HEIGHT.y = y;
  }

  /** PMREM of the current sky (null before the first set). */
  envMap(): Texture | null {
    return this.envTarget?.texture ?? null;
  }

  /** The processed equirect sky (sun removed, ground filled), linear HDR. For water and other reflections. */
  skyMap(): Texture | null {
    return this.skyTexture;
  }

  setShadowRadius(texels: number): void {
    this.baseShadowRadius = texels;
    this.shadow.radius = texels * this.softness;
  }

  onChange(cb: (info: EnvironmentInfo) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** After a lost WebGL context comes back: the PMREM lived in a render target, so rebuild it. */
  restoreAfterContextLoss(): void {
    // The old generator and target died with the context. Disposing them would ask WebGL to delete
    // objects from the lost context, so they are dropped instead.
    this.pmrem = new PMREMGenerator(this.renderer);
    if (!this.skyTexture) return;
    this.envTarget = this.pmrem.fromEquirectangular(this.skyTexture);
    this.scene.environment = this.envTarget.texture;
  }

  dispose(): void {
    this.token++;
    this.listeners.clear();
    this.envTarget?.dispose();
    this.skyTexture?.dispose();
    if (this.current) this.releaseDetail(this.current);
    this.pmrem.dispose();
    this.dome.geometry.dispose();
    this.dome.material.dispose();
    this.sun.dispose();
    this.scene.remove(this.sun, this.dome);
    if (this.scene.environment === this.envTarget?.texture) this.scene.environment = null;
    if (this.scene.fog === this.fog) this.scene.fog = null;
  }

  /* ── building ── */

  private async buildFromHdri(def: SkyDef, preset: EnvPreset): Promise<Built> {
    const [hdri, detail] = await Promise.all([
      this.assets.hdri(def.hdr),
      this.assets.texture(def.jpg, { color: true, wrap: ['repeat', 'clamp'], anisotropy: 4 }).catch((err: unknown) => {
        // The sky still works without the detail layer.
        if (isAssetUnavailable(err)) return null;
        throw err;
      }),
    ]);
    const work = hdri.data.slice();
    // The floats are only needed to build the sky; a revisit re-reads them from the HTTP cache.
    this.assets.releaseHdri(def.hdr);
    const analysis = analyzeSky(work, hdri.width, hdri.height, def, null);
    return this.finish(work, hdri.width, hdri.height, analysis, preset, detail, 'hdri');
  }

  private buildFallback(def: SkyDef, preset: EnvPreset): Built {
    const f = def.fallback;
    const head = preset.sunHeadingDeg * DEG;
    const el = f.elevationDeg * DEG;
    const sunDir = new Vector3(Math.sin(head) * Math.cos(el), Math.sin(el), -Math.cos(head) * Math.cos(el));
    const { data, w, h } = renderSkyShader(this.renderer, def, sunDir);
    const analysis = analyzeSky(data, w, h, { ...def, minSunFraction: 0 }, sunDir);
    // The Sky shader's disc is too small to measure at this size; set the sun from the sky.
    const skyL = lum(analysis.skyIrradiance.r, analysis.skyIrradiance.g, analysis.skyIrradiance.b);
    const sunL = (f.sunRatio * skyL) / Math.max(0.15, Math.sin(el));
    const tint = sunTint(f.elevationDeg);
    analysis.sunIrradiance.setRGB(tint[0], tint[1], tint[2]).multiplyScalar(sunL / lum(tint[0], tint[1], tint[2]));
    return this.finish(data, w, h, analysis, preset, null, 'fallback');
  }

  /** Turn the sky so its sun sits at the preset heading, then fill the lower half with ground bounce. */
  private finish(work: Float32Array, w: number, h: number, an: SkyAnalysis, preset: EnvPreset, detail: Texture | null, source: 'hdri' | 'fallback'): Built {
    const head = preset.sunHeadingDeg * DEG;
    const targetPhi = Math.atan2(-Math.cos(head), Math.sin(head));
    const sunPhi = Math.atan2(an.sunDir.z, an.sunDir.x);
    const shift = source === 'fallback' ? 0 : Math.round(((targetPhi - sunPhi) / (2 * Math.PI)) * w);
    const used = (shift / w) * 2 * Math.PI;
    const horiz = Math.hypot(an.sunDir.x, an.sunDir.z);
    const sunDir = new Vector3(horiz * Math.cos(sunPhi + used), an.sunDir.y, horiz * Math.sin(sunPhi + used)).normalize();

    const sinEl = Math.max(0, sunDir.y);
    const g = preset.ground;
    const irr = [
      an.sunIrradiance.r * sinEl + an.skyIrradiance.r,
      an.sunIrradiance.g * sinEl + an.skyIrradiance.g,
      an.sunIrradiance.b * sinEl + an.skyIrradiance.b,
    ];
    const groundRad = [(g[0] * irr[0]) / Math.PI, (g[1] * irr[1]) / Math.PI, (g[2] * irr[2]) / Math.PI];
    const hzSun = new Vector3(sunDir.x, 0, sunDir.z).normalize();

    // The preset's own warmth: the sun's color, and a glow along the horizon toward it.
    let anOut = an;
    const glow = preset.glow;
    if (glow || preset.sunTint) {
      anOut = { ...an, sunIrradiance: an.sunIrradiance.clone(), horizonGlow: an.horizonGlow.clone() };
      const t = preset.sunTint;
      if (t) {
        const s = anOut.sunIrradiance;
        const l0 = lum(s.r, s.g, s.b);
        s.setRGB(s.r * t[0], s.g * t[1], s.b * t[2]);
        s.multiplyScalar(l0 / Math.max(lum(s.r, s.g, s.b), 1e-9));
      }
    }
    const hl = lum(an.horizon.r, an.horizon.g, an.horizon.b);
    const add = glow ? [glow[0] * hl, glow[1] * hl, glow[2] * hl] : null;
    if (add) anOut.horizonGlow.setRGB(an.horizonGlow.r + add[0], an.horizonGlow.g + add[1], an.horizonGlow.b + add[2]);
    const glowW = 9 * DEG;

    const out = new Float32Array(w * h * 4);
    for (let r = 0; r < h; r++) {
      const el = Math.PI / 2 - ((r + 0.5) * Math.PI) / h;
      for (let c = 0; c < w; c++) {
        const o = (r * w + c) * 4;
        if (el >= 0) {
          const src = (r * w + ((((c - shift) % w) + w) % w)) * 4;
          out[o] = work[src];
          out[o + 1] = work[src + 1];
          out[o + 2] = work[src + 2];
          if (add) {
            pixelDir(c, r, w, h, _tmp);
            const hz = Math.hypot(_tmp.x, _tmp.z) || 1;
            const k = Math.pow(Math.max(0, (_tmp.x * hzSun.x + _tmp.z * hzSun.z) / hz), an.horizonExponent) * Math.exp(-el / glowW);
            out[o] += add[0] * k;
            out[o + 1] += add[1] * k;
            out[o + 2] += add[2] * k;
          }
        } else {
          pixelDir(c, r, w, h, _tmp);
          const hl = Math.hypot(_tmp.x, _tmp.z) || 1;
          const k = Math.pow(Math.max(0, (_tmp.x * hzSun.x + _tmp.z * hzSun.z) / hl), an.horizonExponent);
          const t = smooth(0, -10 * DEG, el);
          const g = anOut.horizonGlow;
          out[o] = an.horizon.r + g.r * k + (groundRad[0] - an.horizon.r - g.r * k) * t;
          out[o + 1] = an.horizon.g + g.g * k + (groundRad[1] - an.horizon.g - g.g * k) * t;
          out[o + 2] = an.horizon.b + g.b * k + (groundRad[2] - an.horizon.b - g.b * k) * t;
        }
        out[o + 3] = 1;
      }
    }
    return { data: out, w, h, analysis: anOut, sunDir, shift, detail, source };
  }

  private apply(b: Built, theme: ThemeId, time: TimeOfDayId, preset: EnvPreset, def: SkyDef): void {
    const an = b.analysis;

    const half = new Uint16Array(b.data.length);
    for (let i = 0; i < b.data.length; i++) half[i] = DataUtils.toHalfFloat(Math.min(b.data[i], 65000));
    const tex = new DataTexture(half, b.w, b.h, RGBAFormat, HalfFloatType);
    tex.flipY = true;
    tex.mapping = EquirectangularReflectionMapping;
    tex.colorSpace = LinearSRGBColorSpace;
    tex.wrapS = RepeatWrapping;
    tex.wrapT = ClampToEdgeWrapping;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    const envTarget = this.pmrem.fromEquirectangular(tex);

    const oldTarget = this.envTarget;
    const oldTex = this.skyTexture;
    const old = this.current;
    this.envTarget = envTarget;
    this.skyTexture = tex;
    // Keep what later steps need, not the 8 MB of floats.
    this.current = { ...b, data: new Float32Array(0) };
    this.scene.environment = envTarget.texture;
    this.scene.environmentIntensity = 1;
    oldTarget?.dispose();
    oldTex?.dispose();
    if (old && old.detail && old.detail !== b.detail) this.releaseDetail(old);

    // Sun.
    const sunE = an.sunIrradiance;
    const maxC = Math.max(sunE.r, sunE.g, sunE.b, 1e-6);
    this.sunColorValue.setRGB(sunE.r / maxC, sunE.g / maxC, sunE.b / maxC);
    this.sun.color.copy(this.sunColorValue);
    this.sun.intensity = maxC;
    this.sunIrradianceLum = lum(sunE.r, sunE.g, sunE.b);
    this.sunDirWorld.copy(b.sunDir);
    this.sun.position.copy(b.sunDir);
    this.sun.updateMatrixWorld();
    this.softness = def.shadowSoftness;
    this.shadow.radius = this.baseShadowRadius * this.softness;

    // Expose for the light on level ground and on upright things (golfers, trunks) alike, so a
    // low sun does not push exposure up until everything facing it blows out.
    const sky = an.skyIrradiance;
    const sinEl = Math.max(0, b.sunDir.y);
    const eh = this.sunIrradianceLum * (0.5 * sinEl + 0.5 * Math.sqrt(1 - sinEl * sinEl)) + lum(sky.r, sky.g, sky.b);
    this.exposureValue = (EXPOSURE_KEY * Math.pow(2, preset.ev)) / Math.max(eh, 1e-4);
    const wb = preset.whiteBalance ?? [1, 1, 1];
    const wbL = lum(wb[0], wb[1], wb[2]);
    this.wb.setRGB(wb[0] / wbL, wb[1] / wbL, wb[2] / wbL);

    // Fog.
    const hzSun = _tmp.set(b.sunDir.x, 0, b.sunDir.z).normalize();
    this.fog.color.copy(an.horizon);
    this.fog.density = preset.haze;
    FOG_HEIGHT.x = 1 / Math.max(1, preset.hazeHeight);
    FOG_SUN.x = hzSun.x;
    FOG_SUN.y = 0;
    FOG_SUN.z = hzSun.z;
    FOG_SUN.w = an.horizonExponent;
    FOG_INSCATTER.x = an.horizonGlow.r;
    FOG_INSCATTER.y = an.horizonGlow.g;
    FOG_INSCATTER.z = an.horizonGlow.b;
    this.scene.fog = this.fog;

    // Dome.
    const u = this.dome.material.uniforms;
    u.skyMap.value = tex;
    u.detailMap.value = b.detail;
    u.detailAmount.value = b.detail ? 1 : 0;
    if (b.detail) {
      const img = b.detail.image as { width: number } | null;
      u.detailLod.value = img ? Math.max(0, Math.log2(img.width / b.w)) : 2;
    }
    u.detailYaw.value = b.shift / b.w;
    (u.sunDir.value as Vector3).copy(b.sunDir);
    const omega = 2 * Math.PI * (1 - Math.cos(SUN_DISC_RAD));
    const discL = Math.min(this.sunIrradianceLum / omega, SUN_DISC_CAP / this.exposureValue);
    (u.sunDisc.value as Color).copy(this.sunColorValue).multiplyScalar(an.sharpSun ? discL : 0);
    (u.horizonColor.value as Color).copy(an.horizon);
    (u.horizonGlow.value as Color).copy(an.horizonGlow);
    (u.horizonSun.value as Vector4).set(hzSun.x, 0, hzSun.z, an.horizonExponent);

    const heading = Math.atan2(b.sunDir.x, -b.sunDir.z) / DEG;
    this.infoValue = {
      theme,
      time,
      sky: def.id,
      source: b.source,
      exposure: this.exposureValue,
      sunElevationDeg: Math.asin(b.sunDir.y) / DEG,
      sunHeadingDeg: heading,
      sharpSun: an.sharpSun,
    };
    for (const cb of this.listeners) cb(this.infoValue);
  }

  private releaseDetail(b: Built): void {
    if (!b.detail) return;
    const def = Object.values(SKIES).find((s) => b.detail?.name?.endsWith(s.jpg));
    if (def) this.assets.releaseTexture(def.jpg, true);
  }
}

/** Rough color of direct sunlight by elevation, for the fallback sky. */
function sunTint(elDeg: number): [number, number, number] {
  if (elDeg < 6) return [1, 0.58, 0.28];
  if (elDeg < 12) return [1, 0.72, 0.45];
  if (elDeg < 25) return [1, 0.85, 0.66];
  return [1, 0.95, 0.88];
}

/** Render three's Sky shader to an equirect float image (row 0 at the zenith), the same shape as an HDRI. */
function renderSkyShader(renderer: WebGLRenderer, def: SkyDef, sunDir: Vector3): { data: Float32Array; w: number; h: number } {
  const W = 1024;
  const H = 512;
  const f = def.fallback;
  const sky = new Sky();
  sky.scale.setScalar(1000);
  const u = sky.material.uniforms;
  u.turbidity.value = f.turbidity;
  u.rayleigh.value = f.rayleigh;
  u.mieCoefficient.value = f.mie;
  u.mieDirectionalG.value = f.mieG;
  u.sunPosition.value.copy(sunDir);
  u.cloudCoverage.value = f.clouds;
  u.cloudDensity.value = f.clouds > 0.8 ? 0.9 : 0.5;
  const scene = new Scene();
  scene.add(sky);

  const cubeRT = new WebGLCubeRenderTarget(256, { type: HalfFloatType });
  const cubeCam = new CubeCamera(1, 5000, cubeRT);
  const prevTarget = renderer.getRenderTarget();
  cubeCam.update(renderer, scene);

  const eqRT = new WebGLRenderTarget(W, H, { type: FloatType, depthBuffer: false });
  const quad = new FullScreenQuad(
    new ShaderMaterial({
      uniforms: { cube: { value: cubeRT.texture } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */ `
        uniform samplerCube cube;
        varying vec2 vUv;
        void main() {
          float phi = ( vUv.x - 0.5 ) * 6.283185307;
          float el = ( vUv.y - 0.5 ) * 3.141592654;
          vec3 d = vec3( cos( el ) * cos( phi ), sin( el ), cos( el ) * sin( phi ) );
          gl_FragColor = vec4( textureCube( cube, d ).rgb, 1.0 );
        }`,
      depthTest: false,
      depthWrite: false,
    }),
  );
  renderer.setRenderTarget(eqRT);
  quad.render(renderer);
  const raw = new Float32Array(W * H * 4);
  renderer.readRenderTargetPixels(eqRT, 0, 0, W, H, raw);
  renderer.setRenderTarget(prevTarget);

  // GL rows run bottom-up; HDRIs run top-down.
  const data = new Float32Array(W * H * 4);
  for (let r = 0; r < H; r++) data.set(raw.subarray((H - 1 - r) * W * 4, (H - r) * W * 4), r * W * 4);

  quad.material.dispose();
  quad.dispose();
  eqRT.dispose();
  cubeRT.dispose();
  sky.geometry.dispose();
  sky.material.dispose();
  return { data, w: W, h: H };
}
