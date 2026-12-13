/**
 * The post chain (DESIGN §11 "Post"): scene into an HDR target with depth, GTAO from that depth,
 * low bloom, then one composite pass (AO, exposure, tone map, sRGB, faint vignette), then SMAA.
 *
 * Passes from three's addons run by hand, not through EffectComposer, so the scene target and its
 * depth texture stay fixed: GTAO reads the depth the scene pass already wrote instead of drawing
 * the scene a second time for normals.
 */
import {
  AgXToneMapping,
  ACESFilmicToneMapping,
  Color,
  DataTexture,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  NeutralToneMapping,
  NoColorSpace,
  RawShaderMaterial,
  RGBAFormat,
  UnsignedByteType,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type PerspectiveCamera,
  type Scene,
  type Texture,
  type ToneMapping,
  type WebGLRenderer,
} from 'three';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { QualitySettings } from './quality';

export type ToneMapId = 'agx' | 'aces' | 'neutral';

const TONE_DEFINES: Record<ToneMapId, string> = {
  agx: 'AGX_TONE_MAPPING',
  aces: 'ACES_FILMIC_TONE_MAPPING',
  neutral: 'NEUTRAL_TONE_MAPPING',
};

export const TONE_MAPPINGS: Record<ToneMapId, ToneMapping> = {
  agx: AgXToneMapping,
  aces: ACESFilmicToneMapping,
  neutral: NeutralToneMapping,
};

/** Bloom starts at this exposed brightness: only the sun, glints, and the brightest cloud edges. */
const BLOOM_THRESHOLD = 5;
/** Most any pixel may feed the bloom, exposed. A hazy sky around a low sun would otherwise wash out everything in front of it. */
const BLOOM_CAP = 4;
const BLOOM_STRENGTH = 0.06;
const BLOOM_RADIUS = 0.35;
const AO_INTENSITY = 0.85;
/** GTAO's world-space radius (m). */
const AO_RADIUS = 0.6;
/**
 * GTAO reconstructs normals and horizons from the depth buffer. Once its radius spans only a few
 * AO texels, texel snapping on sloped or grazing ground reads as false occlusion: a dark stipple
 * in rows. So AO fades out as the radius shrinks below AO_FULL_PX and is gone at AO_MIN_PX.
 */
const AO_MIN_PX = 3;
const AO_FULL_PX = 6;
/** View depth (m) where AO starts to fade and where it is gone, whatever the resolution. */
const AO_FADE_START = 110;
const AO_FADE_END = 170;
const VIGNETTE = 0.16;

// Replaces UnrealBloomPass's high-pass: a soft knee that subtracts the threshold, and a cap.
const BLOOM_PREFILTER = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float luminosityThreshold;
uniform float smoothWidth;
uniform float bloomCap;
varying vec2 vUv;
void main() {
	vec3 c = texture2D( tDiffuse, vUv ).rgb;
	float br = max( max( c.r, c.g ), c.b );
	float knee = clamp( br - luminosityThreshold + smoothWidth, 0.0, 2.0 * smoothWidth );
	knee = knee * knee / ( 4.0 * smoothWidth + 1e-5 );
	c *= max( knee, br - luminosityThreshold ) / max( br, 1e-5 );
	float m = max( max( c.r, c.g ), c.b );
	c *= min( 1.0, bloomCap / max( m, 1e-5 ) );
	gl_FragColor = vec4( c, 1.0 );
}
`;

const COMPOSITE_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
attribute vec3 position;
attribute vec2 uv;
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

const COMPOSITE_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tAO;
uniform highp sampler2D tDepth;
uniform float cameraNear;
uniform float cameraFar;
uniform float aoIntensity;
uniform vec2 aoFade;
uniform float aoPixels;
uniform float vignette;
uniform float aspect;
uniform float debugAO;
uniform vec3 whiteBalance;
#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
varying vec2 vUv;
void main() {
	vec4 c = texture2D( tScene, vUv );
	float aoWeight = aoIntensity;
	if ( aoWeight > 0.0 ) {
		// View depth from the perspective depth buffer (three's packing chunk needs GLSL 3).
		float z = texture2D( tDepth, vUv ).r;
		float depth = cameraNear * cameraFar / ( cameraFar - ( cameraFar - cameraNear ) * z );
		aoWeight *= 1.0 - smoothstep( aoFade.x, aoFade.y, depth );
		// aoPixels / depth is the GTAO radius in AO texels at this depth.
		aoWeight *= smoothstep( ${AO_MIN_PX.toFixed(1)}, ${AO_FULL_PX.toFixed(1)}, aoPixels / max( depth, 1e-3 ) );
	}
	float ao = mix( 1.0, texture2D( tAO, vUv ).r, aoWeight );
	c.rgb *= ao * whiteBalance;
	#if defined( AGX_TONE_MAPPING )
		c.rgb = AgXToneMapping( c.rgb );
	#elif defined( ACES_FILMIC_TONE_MAPPING )
		c.rgb = ACESFilmicToneMapping( c.rgb );
	#elif defined( NEUTRAL_TONE_MAPPING )
		c.rgb = NeutralToneMapping( c.rgb );
	#endif
	vec2 q = ( vUv - 0.5 ) * vec2( aspect, 1.0 );
	c.rgb *= 1.0 - vignette * smoothstep( 0.45, 1.25, length( q ) );
	if ( debugAO > 0.5 ) c = vec4( vec3( ao ), 1.0 );
	gl_FragColor = sRGBTransferOETF( clamp( c, 0.0, 1.0 ) );
}
`;

function whiteTexture(): DataTexture {
  const t = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  t.needsUpdate = true;
  return t;
}

function makeComposite(tone: ToneMapId): RawShaderMaterial {
  return new RawShaderMaterial({
    name: 'ace-composite',
    uniforms: {
      tScene: { value: null },
      tAO: { value: null },
      tDepth: { value: null },
      cameraNear: { value: 0.1 },
      cameraFar: { value: 1000 },
      aoIntensity: { value: 0 },
      aoFade: { value: new Vector2(AO_FADE_START, AO_FADE_END) },
      aoPixels: { value: 0 },
      vignette: { value: VIGNETTE },
      aspect: { value: 1 },
      debugAO: { value: 0 },
      whiteBalance: { value: new Color(1, 1, 1) },
      toneMappingExposure: { value: 1 },
    },
    defines: { [TONE_DEFINES[tone]]: '' },
    vertexShader: COMPOSITE_VERTEX,
    fragmentShader: COMPOSITE_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  });
}

export class PostChain {
  private sceneRT: WebGLRenderTarget;
  private ldrRT: WebGLRenderTarget;
  private gtao: GTAOPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  private smaa: SMAAPass | null = null;
  private composite: RawShaderMaterial;
  private quad: FullScreenQuad;
  private white = whiteTexture();
  private quality: Readonly<QualitySettings>;
  private width = 1;
  private height = 1;
  private tone: ToneMapId;
  private disabled = new Set<'ao' | 'bloom'>();

  constructor(
    private renderer: WebGLRenderer,
    private scene: Scene,
    private camera: PerspectiveCamera,
    quality: Readonly<QualitySettings>,
    tone: ToneMapId = 'aces',
  ) {
    this.quality = quality;
    this.tone = tone;
    this.sceneRT = this.makeSceneTarget(quality.msaa);
    this.ldrRT = new WebGLRenderTarget(1, 1, { type: UnsignedByteType, depthBuffer: false, colorSpace: NoColorSpace });
    this.ldrRT.texture.minFilter = LinearFilter;
    this.ldrRT.texture.generateMipmaps = false;
    this.composite = makeComposite(tone);
    this.quad = new FullScreenQuad(this.composite);
    this.setQuality(quality);
  }

  /** Scene color (linear HDR) and depth for the current frame. Valid after render(). */
  get target(): WebGLRenderTarget {
    return this.sceneRT;
  }

  /** Turn passes off whatever the tier says. For debugging and A/B shots. */
  setDisabled(passes: ('ao' | 'bloom')[]): void {
    this.disabled = new Set(passes);
    this.setQuality(this.quality);
  }

  /** Show the AO as applied to the image (after the distance fade). For debugging. */
  setDebugAO(on: boolean): void {
    this.composite.uniforms.debugAO.value = on ? 1 : 0;
  }

  toneMapping(): ToneMapId {
    return this.tone;
  }

  setToneMapping(tone: ToneMapId): void {
    if (tone === this.tone) return;
    this.tone = tone;
    this.composite.defines = { [TONE_DEFINES[tone]]: '' };
    this.composite.needsUpdate = true;
  }

  setQuality(q: Readonly<QualitySettings>): void {
    const prev = this.quality;
    this.quality = q;
    if (prev.msaa !== q.msaa) {
      this.sceneRT.dispose();
      this.sceneRT.depthTexture?.dispose();
      this.sceneRT = this.makeSceneTarget(q.msaa);
      this.sceneRT.setSize(this.width, this.height);
      this.gtao?.dispose();
      this.gtao = null;
    }
    if (q.ao === 'off' || this.disabled.has('ao')) {
      this.gtao?.dispose();
      this.gtao = null;
    } else if (!this.gtao) {
      this.gtao = new GTAOPass(this.scene, this.camera, 1, 1, { depthTexture: this.sceneRT.depthTexture ?? undefined });
      this.gtao.output = GTAOPass.OUTPUT.Off;
      this.gtao.updateGtaoMaterial({ radius: AO_RADIUS, distanceExponent: 1.5, thickness: 1.2, distanceFallOff: 1, scale: 1, samples: 12 });
      this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    }
    const bloomOn = q.bloom && !this.disabled.has('bloom');
    if (bloomOn && !this.bloom) {
      this.bloom = new UnrealBloomPass(new Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
      const hp = this.bloom.materialHighPassFilter;
      hp.uniforms.bloomCap = { value: BLOOM_CAP };
      hp.fragmentShader = BLOOM_PREFILTER;
      hp.needsUpdate = true;
    } else if (!bloomOn && this.bloom) {
      this.bloom.dispose();
      this.bloom = null;
    }
    if (q.smaa && !this.smaa) this.smaa = new SMAAPass();
    else if (!q.smaa && this.smaa) {
      this.smaa.dispose();
      this.smaa = null;
    }
    this.setSize(this.width, this.height);
  }

  /** Drawing-buffer size in device pixels. */
  setSize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.sceneRT.setSize(this.width, this.height);
    this.ldrRT.setSize(this.width, this.height);
    if (this.gtao) {
      const s = this.quality.ao === 'half' ? 0.5 : 1;
      this.gtao.setSize(Math.max(1, Math.floor(this.width * s)), Math.max(1, Math.floor(this.height * s)));
    }
    this.bloom?.setSize(this.width, this.height);
    this.smaa?.setSize(this.width, this.height);
    this.composite.uniforms.aspect.value = this.width / this.height;
  }

  /** Draw one frame to the canvas. `whiteBalance` is RGB gains applied before tone mapping. */
  render(exposure: number, whiteBalance?: Color): void {
    const r = this.renderer;
    // autoClear is on, so render() clears the target itself.
    r.setRenderTarget(this.sceneRT);
    r.render(this.scene, this.camera);

    let ao: Texture = this.white;
    if (this.gtao) {
      this.gtao.render(r, this.sceneRT, this.sceneRT, 0, false);
      ao = this.gtao.gtaoMap;
    }
    if (this.bloom) {
      // Bloom runs on scene-linear values, before exposure; express its limits in exposed units.
      const e = Math.max(exposure, 1e-6);
      this.bloom.threshold = BLOOM_THRESHOLD / e;
      const hp = this.bloom.materialHighPassFilter.uniforms;
      hp.smoothWidth.value = (0.5 * BLOOM_THRESHOLD) / e;
      hp.bloomCap.value = BLOOM_CAP / e;
      this.bloom.render(r, this.sceneRT, this.sceneRT, 0, false);
    }

    const u = this.composite.uniforms;
    u.tScene.value = this.sceneRT.texture;
    u.tAO.value = ao;
    u.aoIntensity.value = this.gtao ? AO_INTENSITY : 0;
    u.tDepth.value = this.sceneRT.depthTexture;
    u.cameraNear.value = this.camera.near;
    u.cameraFar.value = this.camera.far;
    // projectionMatrix[1][1] is 1 / tan(fov / 2): a radius r at depth d spans r * P11 * h / (2 d) texels.
    const aoHeight = this.gtao ? this.gtao.gtaoRenderTarget.height : 1;
    u.aoPixels.value = AO_RADIUS * this.camera.projectionMatrix.elements[5] * aoHeight * 0.5;
    u.vignette.value = VIGNETTE;
    u.toneMappingExposure.value = exposure;
    if (whiteBalance) (u.whiteBalance.value as Color).copy(whiteBalance);
    else (u.whiteBalance.value as Color).setRGB(1, 1, 1);
    if (this.smaa) {
      r.setRenderTarget(this.ldrRT);
      this.quad.render(r);
      this.smaa.renderToScreen = true;
      this.smaa.render(r, this.ldrRT, this.ldrRT, 0, false);
    } else {
      r.setRenderTarget(null);
      this.quad.render(r);
    }
  }

  /**
   * Render any scene to a PNG data URL at an exact size: HDR with 4x MSAA, then tone map and sRGB.
   * No AO, bloom, or vignette. `transparent` keeps the scene's alpha (clear to transparent).
   */
  snapshot(scene: Scene, camera: Camera, width: number, height: number, exposure: number, transparent: boolean): string {
    const r = this.renderer;
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    const hdr = new WebGLRenderTarget(w, h, { type: HalfFloatType, samples: 4 });
    const ldr = new WebGLRenderTarget(w, h, { type: UnsignedByteType, depthBuffer: false, colorSpace: NoColorSpace });
    const prevAlpha = r.getClearAlpha();
    const prevShadow = r.shadowMap.needsUpdate;
    try {
      r.setRenderTarget(hdr);
      r.setClearAlpha(transparent ? 0 : 1);
      r.shadowMap.needsUpdate = true;
      r.render(scene, camera);

      const u = this.composite.uniforms;
      u.tScene.value = hdr.texture;
      u.tAO.value = this.white;
      u.aoIntensity.value = 0;
      u.vignette.value = 0;
      u.aspect.value = w / h;
      u.toneMappingExposure.value = exposure;
      (u.whiteBalance.value as Color).setRGB(1, 1, 1);
      r.setRenderTarget(ldr);
      this.quad.render(r);

      const px = new Uint8Array(w * h * 4);
      r.readRenderTargetPixels(ldr, 0, 0, w, h, px);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D canvas unavailable for snapshot');
      const img = ctx.createImageData(w, h);
      // GL rows run bottom-up.
      for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      ctx.putImageData(img, 0, 0);
      return canvas.toDataURL('image/png');
    } finally {
      r.setRenderTarget(null);
      r.setClearAlpha(prevAlpha);
      r.shadowMap.needsUpdate = prevShadow;
      this.composite.uniforms.aspect.value = this.width / this.height;
      hdr.dispose();
      ldr.dispose();
    }
  }

  dispose(): void {
    this.sceneRT.dispose();
    this.sceneRT.depthTexture?.dispose();
    this.ldrRT.dispose();
    this.gtao?.dispose();
    this.bloom?.dispose();
    this.smaa?.dispose();
    this.composite.dispose();
    this.quad.dispose();
    this.white.dispose();
  }

  private makeSceneTarget(samples: number): WebGLRenderTarget {
    const rt = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType,
      samples,
      depthTexture: new DepthTexture(1, 1),
    });
    rt.texture.name = 'ace-scene';
    rt.texture.generateMipmaps = false;
    rt.texture.minFilter = LinearFilter;
    return rt;
  }
}
