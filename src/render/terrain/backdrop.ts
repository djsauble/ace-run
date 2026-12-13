/**
 * Far scenery past the fog curtain (DESIGN §11, Ground: backdrop): forested ridges and a tree
 * line, low dunes with headlands and islands out to sea, or mesas and distant ranges.
 *
 * Each layer is a band of silhouette around the camera, drawn at infinity (it moves with the
 * camera, like the sky) and just in front of the sky's depth, so any real geometry hides it. Its
 * color is the haze's own color toward that direction, darkened by how much ridge shows through,
 * so it sits in the same air as the fogged terrain in front of it.
 */
import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, NoBlending, ShaderMaterial, UniformsLib, Vector3, Vector4, type IUniform } from 'three';
import { createNoise2D } from '../../core/noise';
import { hashSeed } from '../../core/rng';
import type { HoleWorld, ThemeId, Vec2 } from '../../core/types';
import type { AceRenderer } from '../renderer';

interface LayerDef {
  segments: number;
  /** Top elevation (degrees above the horizon) by azimuth (radians, heading convention). */
  profile: (a: number) => number;
  /** 0 clear .. 1 fully hazed. */
  haze: number;
  tint: [number, number, number];
}

const DEG = Math.PI / 180;

function ringNoise(seed: number) {
  const n = createNoise2D(seed);
  // Sample on a circle so the profile wraps without a seam.
  return (a: number, freq: number) => n(Math.cos(a) * freq, Math.sin(a) * freq);
}

function fbm(f: (a: number, freq: number) => number, a: number, base: number, oct: number): number {
  let s = 0;
  let amp = 1;
  let norm = 0;
  for (let k = 0; k < oct; k++) {
    s += f(a, base * 2 ** k) * amp;
    norm += amp;
    amp *= 0.5;
  }
  return s / norm;
}

function pointInPoly(x: number, z: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function layersFor(theme: ThemeId, world: HoleWorld, sea: { polygon: Vec2[] } | null): LayerDef[] {
  const seed = hashSeed(world.courseId, world.number, 'backdrop');
  const n1 = ringNoise(hashSeed(seed, 1));
  const n2 = ringNoise(hashSeed(seed, 2));
  const n3 = ringNoise(hashSeed(seed, 3));
  const n4 = ringNoise(hashSeed(seed, 4));
  if (theme === 'forest') {
    return [
      { segments: 512, haze: 0.8, tint: [0.07, 0.09, 0.08], profile: (a) => 4.2 + 2.6 * fbm(n1, a, 2.2, 4) },
      { segments: 768, haze: 0.64, tint: [0.05, 0.07, 0.05], profile: (a) => 2.6 + 1.9 * fbm(n2, a, 3.1, 4) },
      {
        segments: 6144, haze: 0.46, tint: [0.035, 0.055, 0.035],
        profile: (a) => {
          const ridge = 1.0 + 0.9 * fbm(n3, a, 4.5, 3);
          // Conifer crowns along the near ridge: spires of uneven height in uneven stands.
          const x = a * 140;
          const cell = Math.floor(x);
          const f = x - cell;
          const rnd = 0.5 + 0.5 * n4(cell * 0.71, 2.1);
          const stand = Math.max(0, 0.35 + fbm(n4, a, 14, 2));
          const spire = Math.max(0, 1 - Math.abs(f - 0.5) * 2.4);
          return ridge + spire * (0.15 + 0.7 * rnd) * Math.min(1, stand * 1.6);
        },
      },
    ];
  }
  if (theme === 'desert') {
    const mesa = (f: (a: number, freq: number) => number, g: (a: number, freq: number) => number, a: number, freq: number, top: number) => {
      // Flat tops at uneven heights, steep rims, a second tier on some, and a talus apron.
      const v = fbm(f, a, freq, 3);
      const rim = Math.min(1, Math.max(0, (v - 0.12) * 9));
      const tier = Math.min(1, Math.max(0, (v - 0.3) * 12));
      const talus = Math.min(1, Math.max(0, (v + 0.15) * 2.2));
      const height = top * (0.55 + 0.45 * (0.5 + 0.5 * g(a, freq * 0.7)));
      return height * (0.62 * rim * rim * (3 - 2 * rim) + 0.22 * tier * tier * (3 - 2 * tier) + 0.18 * talus);
    };
    return [
      { segments: 768, haze: 0.66, tint: [0.24, 0.15, 0.12], profile: (a) => 1.1 + 1.6 * Math.max(0, fbm(n1, a, 2.5, 5) + 0.3) },
      { segments: 2048, haze: 0.38, tint: [0.4, 0.17, 0.08], profile: (a) => 0.3 + mesa(n2, n4, a, 3.2, 3.4) },
      { segments: 2048, haze: 0.26, tint: [0.38, 0.15, 0.07], profile: (a) => 0.2 + mesa(n3, n1, a, 5.5, 2.2) },
    ];
  }
  // Links: low dunes inland; headlands and islands out to sea.
  const b = world.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cz = (b.minZ + b.maxZ) / 2;
  const seaAt = (a: number) => {
    if (!sea) return 0;
    let hits = 0;
    for (const r of [900, 1600, 2400]) if (pointInPoly(cx + Math.sin(a) * r, cz - Math.cos(a) * r, sea.polygon)) hits++;
    return hits / 3;
  };
  const SEA_STEPS = 360;
  const seaMask = Array.from({ length: SEA_STEPS }, (_, i) => seaAt((i / SEA_STEPS) * Math.PI * 2));
  const seaSmooth = (a: number) => {
    const f = (((a / (Math.PI * 2)) % 1) + 1) % 1 * SEA_STEPS;
    let s = 0;
    let w = 0;
    for (let k = -8; k <= 8; k++) {
      const wk = 1 - Math.abs(k) / 9;
      s += seaMask[(Math.floor(f) + k + SEA_STEPS) % SEA_STEPS] * wk;
      w += wk;
    }
    return s / w;
  };
  return [
    {
      segments: 1024, haze: 0.74, tint: [0.1, 0.11, 0.07],
      profile: (a) => {
        const s = seaSmooth(a);
        const land = 0.9 + 0.8 * fbm(n1, a, 3, 4);
        // Out to sea, only a few far islands break the horizon.
        const isle = Math.max(0, fbm(n2, a, 3, 3) - 0.42) * 7;
        return land * (1 - s) + isle * s - 0.4 * s;
      },
    },
    {
      segments: 1024, haze: 0.55, tint: [0.12, 0.12, 0.07],
      profile: (a) => {
        const s = seaSmooth(a);
        // Headlands where the coast runs off to the horizon: high where land and sea meet.
        const edge = 4 * s * (1 - s);
        const dunes = 0.35 + 0.35 * fbm(n3, a, 6, 3);
        const head = edge * (1.4 + 1.2 * fbm(n4, a, 4, 3));
        return Math.max(dunes * (1 - s), head) - 0.2 * s;
      },
    },
  ];
}

const VERTEX = /* glsl */ `
attribute vec2 aDir;   // azimuth (heading), elevation (radians)
attribute float aTop;  // 1 on the ridgeline, 0 at the base
uniform float uDepth;
varying vec3 vDir;
varying float vTop;
void main() {
	float c = cos( aDir.y );
	vec3 d = vec3( sin( aDir.x ) * c, sin( aDir.y ), - cos( aDir.x ) * c );
	vDir = d;
	vTop = aTop;
	vec4 p = projectionMatrix * viewMatrix * vec4( cameraPosition + d * 1000.0, 1.0 );
	// At infinity, just in front of the sky dome's depth; nearer layers a few depth steps nearer.
	p.z = p.w * uDepth;
	gl_Position = p;
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uFogColor;
uniform vec3 uInscatter;
uniform vec4 uSun;      // horizontal sun direction x, z, inscatter exponent, sun up 0..1
uniform vec3 uTint;     // albedo of the far slopes
uniform vec3 uSunIrr;   // sun color times irradiance
uniform float uHaze;
varying vec3 vDir;
varying float vTop;
void main() {
	vec2 hz = normalize( vDir.xz + 1e-6 );
	vec3 fogC = uFogColor + uInscatter * pow( max( dot( hz, uSun.xy ), 0.0 ), uSun.z );
	float lit = 1.0;
	// Haze is total at and below the horizon, where the fogged terrain meets it.
	float haze = mix( 1.0, uHaze, smoothstep( -0.002, 0.02, vDir.y ) * smoothstep( 0.0, 0.5, vTop ) );
	// Lit like distant ground: a share of the sun plus sky light about as bright as the horizon.
	float sunUp = clamp( uSun.w, 0.0, 1.0 );
	vec3 lightIn = uSunIrr * ( 0.25 + 0.35 * max( dot( hz, uSun.xy ), 0.0 ) ) * sunUp + uFogColor * 2.2;
	vec3 c = mix( uTint * lightIn * 0.3183, fogC, haze );
	gl_FragColor = vec4( c, 1.0 );
}
`;

export interface BackdropView {
  object: Mesh[];
  update(): void;
  dispose(): void;
}

export function createBackdrop(ace: AceRenderer, world: HoleWorld, sea: { polygon: Vec2[] } | null): BackdropView {
  const fogColor = new Color();
  const inscatter = new Vector3();
  const sun = new Vector4(0, -1, 8, 0);
  const sunIrr = new Color();
  const shared = {
    uFogColor: { value: fogColor },
    uInscatter: { value: inscatter },
    uSun: { value: sun },
    uSunIrr: { value: sunIrr },
  };
  const meshes: Mesh[] = [];
  const layers = layersFor(world.theme, world, sea);
  // Farthest first, so nearer ridges draw over them.
  layers.forEach((L, li) => {
    const n = L.segments;
    const dir = new Float32Array((n + 1) * 2 * 2);
    const top = new Float32Array((n + 1) * 2);
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const el = Math.max(-1, L.profile(a)) * DEG;
      dir.set([a, -3 * DEG, a, el], i * 4);
      top[i * 2] = 0;
      top[i * 2 + 1] = 1;
    }
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const b0 = i * 2;
      const t0 = b0 + 1;
      const b1 = b0 + 2;
      const t1 = b0 + 3;
      idx.push(b0, t0, b1, b1, t0, t1);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('aDir', new BufferAttribute(dir, 2));
    geo.setAttribute('aTop', new BufferAttribute(top, 1));
    // three wants a position attribute to count vertices; the shader ignores it.
    geo.setAttribute('position', new BufferAttribute(new Float32Array((n + 1) * 2 * 3), 3));
    geo.setIndex(idx);
    const uniforms: Record<string, IUniform> = {
      ...shared,
      uTint: { value: new Vector3(...L.tint) },
      uHaze: { value: L.haze },
      uDepth: { value: 1 - (2 + 3 * li) * 1e-6 },
    };
    // Drawn after the sky (transparent pass) and without depth, so ambient occlusion treats it as
    // sky; nearer layers draw later and cover farther ones.
    const mat = new ShaderMaterial({
      uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, fog: false,
      transparent: true, blending: NoBlending, depthWrite: false, side: DoubleSide,
    });
    mat.name = `ace-backdrop-${li}`;
    const mesh = new Mesh(geo, mat);
    mesh.name = `ace-backdrop-${li}`;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    mesh.renderOrder = -10 + li;
    meshes.push(mesh);
  });

  const fogUniforms = UniformsLib.fog as unknown as Record<string, IUniform<{ x: number; y: number; z: number; w?: number }>>;
  const sunDir = new Vector3();
  const tmp = new Color();
  const update = () => {
    ace.fogColor(fogColor);
    ace.sunColor(sunIrr).multiplyScalar(ace.sunIntensity());
    const sd = ace.sunDirection();
    const live = fogUniforms.aceFogSun?.value;
    const ins = fogUniforms.aceFogInscatter?.value;
    const up = Math.max(0, Math.min(1, sd.y * 4));
    if (live && ins) {
      sun.set(live.x, live.z, live.w ?? 8, up);
      inscatter.set(ins.x, ins.y, ins.z);
    } else {
      sunDir.set(sd.x, 0, sd.z).normalize();
      ace.fogColorToward({ x: sunDir.x, y: 0, z: sunDir.z }, tmp);
      sun.set(sunDir.x, sunDir.z, 8, up);
      inscatter.set(tmp.r - fogColor.r, tmp.g - fogColor.g, tmp.b - fogColor.b);
    }
  };
  update();

  return {
    object: meshes,
    update,
    dispose() {
      for (const m of meshes) {
        m.geometry.dispose();
        (m.material as ShaderMaterial).dispose();
      }
    },
  };
}
