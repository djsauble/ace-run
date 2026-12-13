/**
 * Ponds, creek reaches, and the sea (DESIGN §11, Ground: water).
 *
 * Every body is a flat polygon at its own level, merged into one mesh. The shader reads the
 * ground height under each pixel, so depth drives the tint, the opacity, and a soft fade where
 * water meets the bank: no hard line and no z-fighting at the shore. Ripple normals scroll with
 * the wind. Reflections are the sky (Low, Medium) or a planar mirror of the scene (High, Ultra)
 * at the level of the body nearest the camera. The sea runs out to about 3 km and keeps its own,
 * longer fog curtain, so it meets the sky at a horizon instead of fading into haze at the
 * terrain's edge.
 */
import {
  BufferAttribute,
  BufferGeometry,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Plane,
  ShapeUtils,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type Camera,
  type DataTexture,
  type IUniform,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from 'three';
import type { HoleWorld, Vec2, WaterBody, WindState } from '../../core/types';
import type { AceRenderer } from '../renderer';
import { THEME_GROUND } from './layers';
import type { SplatData } from './splat';

const SEA_REACH = 3000;
/** While timing is critical (the swing), the mirror refreshes on one frame in this many. */
export const MIRROR_EVERY_CRITICAL = 3;
const KIND = { pond: 0, creek: 1, sea: 2 } as const;

/** The sea outline with its far vertices pushed out toward the horizon. The skirt uses it too. */
export function seaOutline(world: HoleWorld): { level: number; polygon: Vec2[]; coarse: Vec2[] } | null {
  const sea = world.water.find((w) => w.kind === 'sea');
  if (!sea) return null;
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const m = 300;
  const polygon = sea.polygon.map((p) => {
    const beyond = Math.max(b.minX - m - p.x, p.x - b.maxX - m, b.minZ - m - p.z, p.z - b.maxZ - m);
    if (beyond <= 0) return { x: p.x, z: p.z };
    const dx = p.x - cx;
    const dz = p.z - cz;
    const d = Math.hypot(dx, dz) || 1;
    const k = d < SEA_REACH ? SEA_REACH / d : 1;
    return { x: cx + dx * k, z: cz + dz * k };
  });
  // Far tests only need the coast's shape to a few meters.
  const coarse = polygon.filter((_, i) => i % 4 === 0);
  return { level: sea.level, polygon, coarse: coarse.length >= 3 ? coarse : polygon };
}

function bodyGeometry(bodies: { kind: WaterBody['kind']; level: number; polygon: Vec2[] }[]): BufferGeometry {
  const pos: number[] = [];
  const kind: number[] = [];
  for (const body of bodies) {
    const contour = dedupe(body.polygon).map((p) => new Vector2(p.x, p.z));
    if (contour.length < 3) continue;
    const tris = ShapeUtils.triangulateShape(contour, []);
    for (const t of tris) {
      const a = contour[t[0]];
      let b = contour[t[1]];
      let c = contour[t[2]];
      // Face up: (b - a) x (c - a) must point to +y, i.e. a clockwise turn in (x, z).
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (cross > 0) [b, c] = [c, b];
      for (const v of [a, b, c]) {
        pos.push(v.x, body.level, v.y);
        kind.push(KIND[body.kind]);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const nrm = new Float32Array(pos.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  geo.setAttribute('normal', new BufferAttribute(nrm, 3));
  geo.setAttribute('aKind', new BufferAttribute(new Float32Array(kind), 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

function dedupe(poly: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of poly) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 1e-4) out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].z - out[out.length - 1].z) <= 1e-4) out.pop();
  return out;
}

const WATER_VERTEX_PARS = /* glsl */ `
attribute float aKind;
uniform mat4 uReflectMatrix;
varying vec3 vWaterWorld;
varying float vWaterKind;
varying vec4 vReflectUv;
`;

const WATER_VERTEX = /* glsl */ `
vWaterWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
vWaterKind = aKind;
vReflectUv = uReflectMatrix * vec4( vWaterWorld, 1.0 );
`;

const WATER_FRAGMENT_PARS = /* glsl */ `
varying vec3 vWaterWorld;
varying float vWaterKind;
varying vec4 vReflectUv;
uniform sampler2D tWaterNormals;
uniform highp sampler2D tHeight;
uniform sampler2D tReflect;
uniform vec4 uGrid;
uniform vec2 uGridCell;
uniform vec4 uGridSize;
uniform vec4 uWaterWind;   // dir x, dir z, strength, time
uniform vec3 uScatter[ 3 ];
uniform float uAbsorb[ 3 ];
uniform vec4 uWaterLook;   // planar on, sea curtain start, sea curtain end, sine of the shore's skyline
uniform vec2 uSeaLook;     // haze scale over the sea, surf strength
float aceWaterDepth;
float aceWaterA;
vec3 aceWaterN;
float aceFoam;
float aceFar;

float aceWHash( vec2 p ) {
	return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
}
float aceWNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( aceWHash( i ), aceWHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( aceWHash( i + vec2( 0.0, 1.0 ) ), aceWHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}

float aceGroundBilinear( vec2 xz ) {
	vec2 f0 = ( xz - uGrid.xy ) / uGridCell.x;
	// Past the grid the bed keeps falling away from its edge, as the skirt's seabed does, so depth
	// (and the water's opacity) runs on without a seam at the bounds.
	vec2 f = clamp( f0, vec2( 0.0 ), uGridSize.xy - 1.0 );
	float past = length( f0 - f ) * uGridCell.x;
	vec2 c = clamp( floor( f ), vec2( 0.0 ), uGridSize.xy - 2.0 );
	vec2 t = f - c;
	ivec2 ic = ivec2( c );
	float a = texelFetch( tHeight, ic, 0 ).r;
	float b = texelFetch( tHeight, ic + ivec2( 1, 0 ), 0 ).r;
	float d = texelFetch( tHeight, ic + ivec2( 0, 1 ), 0 ).r;
	float e = texelFetch( tHeight, ic + ivec2( 1, 1 ), 0 ).r;
	return mix( mix( a, b, t.x ), mix( d, e, t.x ), t.y ) - past * 0.04;
}
`;

/** Replaces <map_fragment>: depth, body color, and the ripple normal. */
const WATER_FRAGMENT_MAIN = /* glsl */ `
{
	int kind = int( vWaterKind + 0.5 );
	vec2 xz = vWaterWorld.xz;
	float ground = aceGroundBilinear( xz );
	aceWaterDepth = max( 0.0, vWaterWorld.y - ground );
	float absorb = uAbsorb[ kind ];
	aceWaterA = 1.0 - exp( - aceWaterDepth * absorb );
	diffuseColor.rgb = uScatter[ kind ];

	// Two ripple layers drifting with the wind; creeks run faster and finer, ponds calmer.
	float t = uWaterWind.w;
	vec2 wdir = uWaterWind.xy;
	vec2 wside = vec2( - wdir.y, wdir.x );
	float sc = kind == 1 ? 1.6 : kind == 2 ? 0.55 : 1.0;
	float spd = kind == 1 ? 1.8 : 1.0;
	vec2 uv1 = xz * ( 0.11 * sc ) + wdir * t * 0.028 * spd;
	vec2 uv2 = vec2( dot( xz, wside ), dot( xz, wdir ) ) * ( 0.37 * sc ) - vec2( 0.3, 1.0 ) * t * 0.055 * spd;
	vec3 n1 = texture2D( tWaterNormals, uv1 ).xyz * 2.0 - 1.0;
	vec3 n2 = texture2D( tWaterNormals, uv2 ).xyz * 2.0 - 1.0;
	n2.xy = n2.x * wside + n2.y * wdir;
	float strength = ( kind == 2 ? 0.5 : kind == 1 ? 0.35 : 0.16 ) * ( 0.35 + uWaterWind.z );
	vec2 slope = ( n1.xy + n2.xy * 0.6 ) * strength;
	// Far water flattens so ripples do not alias into noise.
	float dist = length( vWaterWorld - cameraPosition );
	slope *= 1.0 / ( 1.0 + dist * 0.012 );
	// Ripples die out in the shallows at the shore.
	slope *= smoothstep( 0.0, 0.25, aceWaterDepth );
	aceWaterN = normalize( vec3( - slope.x, 1.0, - slope.y ) );

	aceFoam = 0.0;
	aceFar = 0.0;
	if ( kind == 2 ) {
		// Open water: past the near shore, waves too small to draw still tilt toward the eye, so the
		// sea reflects sky well above the horizon and reads deep blue, not as a mirror of the haze.
		aceFar = smoothstep( 40.0, 260.0, dist );
		vec3 toEye = cameraPosition - vWaterWorld;
		vec2 eh = normalize( toEye.xz + 1e-4 );
		aceWaterN = normalize( aceWaterN + vec3( eh.x, 0.0, eh.y ) * ( 0.1 + 0.16 * aceFar ) );
		// Surf: swells shoal and break in lines parallel to the shore, run in, and leave lace behind.
		// Deep and far water skips it; whole regions branch together, so the skip is cheap.
		float d = aceWaterDepth;
		if ( d < 1.4 && aceFar < 0.999 ) {
			float brk = smoothstep( 0.04, 0.12, d ) * ( 1.0 - smoothstep( 0.5, 1.3, d ) );
			float ph = d * 11.0 + t * 0.85 + ( aceWNoise( xz * 0.045 ) - 0.5 ) * 3.0 + ( aceWNoise( xz * 0.21 ) - 0.5 ) * 1.2;
			float s = fract( ph / 6.2831853 );
			float lace = aceWNoise( xz * 1.3 + vec2( t * 0.05, - t * 0.04 ) ) * aceWNoise( xz * 3.1 - vec2( t * 0.07, 0.0 ) );
			float line = smoothstep( 0.74, 0.93, s + 0.08 * lace ) * ( 1.0 - smoothstep( 0.95, 1.0, s ) );
			// Each line breaks here and there along its length, not all at once.
			float broken = smoothstep( 0.3, 0.7, aceWNoise( xz * vec2( 0.07, 0.11 ) + vec2( t * 0.03, floor( ph / 6.2831853 ) * 3.7 ) ) );
			float trail = smoothstep( 0.0, 0.74, s ) * ( 1.0 - smoothstep( 0.74, 0.8, s ) ) * smoothstep( 0.35, 0.75, lace ) * 0.4 * broken;
			aceFoam = ( line * ( 0.2 + 0.8 * broken ) * ( 0.6 + 0.4 * lace ) + trail ) * brk;
			// The swash: a lacy fringe right at the waterline.
			float swash = ( 1.0 - smoothstep( 0.0, 0.07, d - 0.02 * sin( t * 0.7 + xz.x * 0.05 ) ) ) * smoothstep( 0.0, 0.012, d );
			aceFoam = max( aceFoam, swash * smoothstep( 0.2, 0.6, lace + 0.25 ) );
			aceFoam = clamp( aceFoam * uSeaLook.y * ( 1.0 - aceFar ), 0.0, 1.0 );
			diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.78, 0.8, 0.8 ), aceFoam );
			aceWaterN = normalize( mix( aceWaterN, vec3( 0.0, 1.0, 0.0 ), aceFoam ) );
		}
	}
}
`;

const WATER_NORMAL = /* glsl */ `
normal = normalize( ( viewMatrix * vec4( aceWaterN, 0.0 ) ).xyz );
`;

/** After the image light: the planar mirror replaces the sky's radiance. */
const WATER_LIGHTS_MAPS = /* glsl */ `
#include <lights_fragment_maps>
#if defined( RE_IndirectSpecular )
if ( uWaterLook.x > 0.5 ) {
	vec2 ruv = vReflectUv.xy / vReflectUv.w;
	ruv += aceWaterN.xz * 0.06;
	// Far open sea keeps the image light's sky, seen along the tilted wave normal.
	radiance = mix( texture2D( tReflect, ruv ).rgb, radiance, aceFar );
} else {
	// Sky only: the low part of the reflected sky is really the shore, the tree line, or dunes.
	vec3 rv = reflect( - geometryViewDir, geometryNormal );
	float ry = ( vec4( rv, 0.0 ) * viewMatrix ).y;
	float open = smoothstep( uWaterLook.w - 0.06, uWaterLook.w + 0.2, ry );
	radiance *= mix( vec3( 0.16, 0.2, 0.15 ), vec3( 1.0 ), open );
}
#endif
`;

/** Opacity from depth and Fresnel; written unpremultiplied so fog can mix, then premultiplied. */
const WATER_OUTPUT = /* glsl */ `
{
	vec3 dif = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
	vec3 spc = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
	// A wide fade hides the 1 m mesh's polygonal waterline.
	float shore = smoothstep( 0.0, 0.16, aceWaterDepth );
	float nv = saturate( dot( normal, normalize( vViewPosition ) ) );
	float F = 0.02 + 0.98 * pow( 1.0 - nv, 5.0 );
	float a = max( aceWaterA * shore, aceFoam );
	float A = 1.0 - ( 1.0 - a ) * ( 1.0 - F * shore * ( 1.0 - aceFoam ) );
	vec3 premult = dif * a + spc * shore * ( 1.0 - aceFoam );
	gl_FragColor = vec4( premult / max( A, 1e-3 ), A );
}
`;

/** The renderer's fog, with the sea's own, farther distance curtain. */
const WATER_FOG = /* glsl */ `
#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor;
		vec3 aceFogTint = fogColor;
		if ( aceFogHeight.w > 0.0 ) {
			vec3 aceRay = ( vec4( vFogViewPosition, 0.0 ) * viewMatrix ).xyz;
			float aceDist = length( aceRay );
			float aceRise = clamp( aceFogHeight.x * aceRay.y, - 30.0, 30.0 );
			float aceDepth = fogDensity * ( vWaterKind > 1.5 ? uSeaLook.x : 1.0 ) * aceDist * exp( clamp( - aceFogHeight.x * ( cameraPosition.y - aceFogHeight.y ), - 30.0, 30.0 ) );
			aceDepth *= abs( aceRise ) > 1e-4 ? ( 1.0 - exp( - aceRise ) ) / aceRise : 1.0;
			float aceFlat = length( aceRay.xz );
			vec2 curtain = vWaterKind > 1.5 ? uWaterLook.yz : aceFogHeight.zw;
			aceDepth += 4.0 * smoothstep( curtain.x, curtain.y, aceFlat );
			fogFactor = 1.0 - exp( - aceDepth );
			vec2 aceHz = aceRay.xz / max( aceFlat, 1e-3 );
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

export interface WaterInputs {
  ace: AceRenderer;
  world: HoleWorld;
  splat: SplatData;
  normals: DataTexture;
  shared: Record<string, IUniform>;
  /** Objects to hide while the mirror renders (grass). */
  hideInReflection: Object3D[];
}

export interface WaterView {
  mesh: Mesh | null;
  setReflection(mode: 'sky' | 'planar', size: number): void;
  update(dt: number, camera: Camera, wind: WindState): void;
  dispose(): void;
}

export function createWater(inp: WaterInputs): WaterView {
  const { ace, world, splat } = inp;
  const sea = seaOutline(world);
  const bodies = world.water.map((w) => (w.kind === 'sea' && sea ? { kind: w.kind, level: w.level, polygon: sea.polygon } : w));
  if (bodies.length === 0) {
    return { mesh: null, setReflection() {}, update() {}, dispose() {} };
  }
  const look = THEME_GROUND[world.theme].water;
  const geo = bodyGeometry(bodies);
  const wind = new Vector4(1, 0, 0.3, 0);
  const reflectMatrix = new Matrix4();
  const uniforms: Record<string, IUniform> = {
    tWaterNormals: { value: inp.normals },
    tHeight: { value: splat.height },
    tReflect: { value: null },
    uReflectMatrix: { value: reflectMatrix },
    uGrid: inp.shared.uGrid,
    uGridCell: inp.shared.uGridCell,
    uGridSize: { value: new Vector4(splat.cols, splat.rows, 0, 0) },
    uWaterWind: { value: wind },
    uScatter: { value: [look.pond, look.creek, look.sea].map((l) => new Vector3(...l.scatter)) },
    uAbsorb: { value: [look.pond.absorb, look.creek.absorb, look.sea.absorb] },
    uWaterLook: { value: new Vector4(0, 2000, SEA_REACH * 0.95, world.theme === 'forest' ? 0.42 : world.theme === 'desert' ? 0.08 : 0.03) },
    uSeaLook: { value: new Vector2(THEME_GROUND[world.theme].fogScale, 1) },
  };
  // Depth is written so ambient occlusion sees the surface, not the bed under it.
  const material = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.05, metalness: 0, transparent: true, premultipliedAlpha: true, depthWrite: true });
  material.name = 'ace-water';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WATER_VERTEX_PARS}`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>\n${WATER_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WATER_FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', WATER_FRAGMENT_MAIN)
      .replace('#include <normal_fragment_maps>', WATER_NORMAL)
      .replace('#include <lights_fragment_maps>', WATER_LIGHTS_MAPS)
      .replace('#include <opaque_fragment>', WATER_OUTPUT)
      .replace('#include <fog_fragment>', WATER_FOG);
  };
  material.customProgramCacheKey = () => 'ace-water';
  const mesh = new Mesh(geo, material);
  mesh.name = 'ace-water';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  // Water is drawn after the opaque world, then grass and props behind it show through.
  mesh.renderOrder = 2;

  const mirror = new PlanarMirror(ace, inp.hideInReflection, mesh);
  let time = 0;
  let held: MirrorPass | null = null;
  mesh.onBeforeRender = (renderer, scene, camera) => {
    const level = mirror.enabled ? nearestLevel(bodies, camera) : null;
    if (level === null || !(camera as PerspectiveCamera).isPerspectiveCamera || camera === mirror.camera) {
      (uniforms.uWaterLook.value as Vector4).x = 0;
      held = null;
      return;
    }
    if (!mirrorDue(held, camera, level, ace.timingCritical())) {
      held!.age++;
      return;
    }
    const ok = mirror.render(renderer, scene, camera as PerspectiveCamera, level, reflectMatrix);
    (uniforms.uWaterLook.value as Vector4).x = ok ? 1 : 0;
    uniforms.tReflect.value = mirror.texture();
    held = ok ? { camera, level, age: 0 } : null;
  };

  return {
    mesh,
    setReflection(mode, size) {
      mirror.configure(mode === 'planar' && size > 0 ? size : 0);
      held = null;
    },
    update(dt, _camera, w) {
      time += dt;
      const s = Math.min(1, Math.max(0, w.speed) / 10);
      wind.set(Math.sin(w.heading), -Math.cos(w.heading), s, time);
    },
    dispose() {
      geo.dispose();
      material.dispose();
      mirror.dispose();
    },
  };
}

/** The last mirror pass: which view it served, at what level, and how many frames ago. */
export interface MirrorPass {
  camera: object;
  level: number;
  age: number;
}

/**
 * Whether the mirror must render this frame. It is a second pass over the whole scene. While a
 * swing is being timed the frames must stay cheap, and the aim camera holds still, so the last
 * reflection (sampled with its own matrix) stays true for a few frames. The ripples keep moving
 * every frame; only what they reflect refreshes less often. A new view, a new level, or the end of
 * the swing renders at once, from the current camera, so nothing snaps when the full rate resumes.
 */
export function mirrorDue(last: MirrorPass | null, camera: object, level: number, critical: boolean): boolean {
  return !(critical && last && last.camera === camera && last.level === level && last.age < MIRROR_EVERY_CRITICAL - 1);
}

/** Level of the body nearest the camera, or null if none is within reach. */
function nearestLevel(bodies: { level: number; polygon: Vec2[] }[], camera: Camera): number | null {
  const p = camera.position;
  let best: number | null = null;
  let bd = 400;
  for (const b of bodies) {
    if (p.y < b.level) continue;
    let d = Infinity;
    for (let i = 0; i < b.polygon.length; i += Math.max(1, Math.floor(b.polygon.length / 64))) {
      const v = b.polygon[i];
      d = Math.min(d, Math.hypot(v.x - p.x, v.z - p.z));
    }
    if (d < bd) {
      bd = d;
      best = b.level;
    }
  }
  return best;
}

/** A mirror camera over a horizontal plane, rendering the scene into its own target. */
class PlanarMirror {
  readonly camera = new PerspectiveCamera();
  private target: WebGLRenderTarget | null = null;
  private size = 0;
  private readonly plane = new Plane();
  private readonly clip = new Vector4();
  private readonly q = new Vector4();
  private readonly v = new Vector3();
  private readonly look = new Vector3();
  private readonly rot = new Matrix4();

  constructor(private readonly ace: AceRenderer, private readonly hide: Object3D[], private readonly self: Mesh) {
    this.camera.name = 'ace-water-mirror';
  }

  get enabled(): boolean {
    return this.size > 0;
  }

  configure(size: number): void {
    if (size === this.size) return;
    this.size = size;
    this.target?.dispose();
    this.target = null;
  }

  texture() {
    return this.target?.texture ?? null;
  }

  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, level: number, texMatrix: Matrix4): boolean {
    if (this.size <= 0) return false;
    const cam = camera;
    if (cam.position.y <= level + 0.02) return false;
    const aspect = cam.aspect || 1;
    const h = this.size;
    const w = Math.max(16, Math.round(this.size * Math.min(2.4, aspect)));
    if (!this.target || this.target.width !== w || this.target.height !== h) {
      this.target?.dispose();
      this.target = new WebGLRenderTarget(w, h, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: true });
      this.target.texture.name = 'ace-water-reflection';
      this.target.texture.generateMipmaps = false;
    }
    const rc = this.camera;
    rc.copy(cam, false);
    // Mirror the position and the view about y = level.
    rc.position.set(cam.position.x, 2 * level - cam.position.y, cam.position.z);
    this.rot.extractRotation(cam.matrixWorld);
    this.look.set(0, 0, -1).applyMatrix4(this.rot);
    this.look.y = -this.look.y;
    this.v.set(0, 1, 0).applyMatrix4(this.rot);
    this.v.y = -this.v.y;
    rc.up.copy(this.v);
    rc.lookAt(rc.position.x + this.look.x, rc.position.y + this.look.y, rc.position.z + this.look.z);
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(cam.projectionMatrix);
    rc.projectionMatrix.elements[8] *= -1;
    rc.projectionMatrix.elements[12] *= -1;

    texMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    texMatrix.multiply(rc.projectionMatrix);
    texMatrix.multiply(rc.matrixWorldInverse);

    // Oblique near plane on the water, so nothing under it reflects (Lengyel).
    this.plane.setFromNormalAndCoplanarPoint(this.v.set(0, 1, 0), this.look.set(0, level, 0));
    this.plane.applyMatrix4(rc.matrixWorldInverse);
    this.clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const pm = rc.projectionMatrix.elements;
    this.q.set((Math.sign(this.clip.x) + pm[8]) / pm[0], (Math.sign(this.clip.y) + pm[9]) / pm[5], -1, (1 + pm[10]) / pm[14]);
    this.clip.multiplyScalar(2 / this.clip.dot(this.q));
    pm[2] = this.clip.x;
    pm[6] = this.clip.y;
    pm[10] = this.clip.z + 1;
    pm[14] = this.clip.w;
    rc.projectionMatrixInverse.copy(rc.projectionMatrix).invert();

    const prevTarget = renderer.getRenderTarget();
    const vis = this.hide.map((o) => o.visible);
    for (const o of this.hide) o.visible = false;
    this.self.visible = false;
    renderer.setRenderTarget(this.target);
    renderer.state.buffers.depth.setMask(true);
    renderer.clear();
    renderer.render(scene, rc);
    renderer.setRenderTarget(prevTarget);
    this.self.visible = true;
    this.hide.forEach((o, i) => (o.visible = vis[i]));
    void this.ace;
    return true;
  }

  dispose(): void {
    this.target?.dispose();
    this.target = null;
  }
}
