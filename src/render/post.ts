/**
 * The post chain (DESIGN §11 "Post"): scene into an HDR target with depth, GTAO from that depth,
 * low bloom, then one composite pass (bloom, AO, exposure, tone map, sRGB, faint vignette), then SMAA.
 *
 * AO and bloom run on pixel budgets (QualitySettings.aoMaxPixels, bloomMaxPixels), not fixed
 * fractions of the screen, so a 4K frame pays for them about what a 1440p frame does.
 *
 * The chain can render below the canvas's size (setScale, for adaptive resolution) and upscale in a
 * last pass. Resizing the canvas instead would make the browser wait for every frame the GPU still
 * has queued: 100-300 ms on a busy GPU. Resizing these targets does not.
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
  type IUniform,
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
import { aoScale, bloomScale, type QualitySettings } from './quality';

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
const BLUR_X = new Vector2(1, 0);
const BLUR_Y = new Vector2(0, 1);

// Catmull-Rom from five bilinear taps: an upscale that stays about as crisp as the image it is given.
const UPSCALE_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D tColor;
uniform vec2 size;
varying vec2 vUv;
void main() {
	vec2 p = vUv * size;
	vec2 t1 = floor( p - 0.5 ) + 0.5;
	vec2 f = p - t1;
	vec2 w0 = f * ( -0.5 + f * ( 1.0 - 0.5 * f ) );
	vec2 w1 = 1.0 + f * f * ( -2.5 + 1.5 * f );
	vec2 w2 = f * ( 0.5 + f * ( 2.0 - 1.5 * f ) );
	vec2 w3 = f * f * ( -0.5 + 0.5 * f );
	vec2 w12 = w1 + w2;
	vec2 t0 = ( t1 - 1.0 ) / size;
	vec2 t3 = ( t1 + 2.0 ) / size;
	vec2 t12 = ( t1 + w2 / w12 ) / size;
	vec3 c = texture2D( tColor, vec2( t12.x, t0.y ) ).rgb * ( w12.x * w0.y )
		+ texture2D( tColor, vec2( t0.x, t12.y ) ).rgb * ( w0.x * w12.y )
		+ texture2D( tColor, t12 ).rgb * ( w12.x * w12.y )
		+ texture2D( tColor, vec2( t3.x, t12.y ) ).rgb * ( w3.x * w12.y )
		+ texture2D( tColor, vec2( t12.x, t3.y ) ).rgb * ( w12.x * w3.y );
	float w = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
	gl_FragColor = vec4( clamp( c / w, 0.0, 1.0 ), 1.0 );
}
`;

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
uniform sampler2D tBloom;
uniform float bloomOn;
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
	// Added here rather than blended into the scene target: one full-resolution pass fewer.
	c.rgb += bloomOn * texture2D( tBloom, vUv ).rgb;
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
      tBloom: { value: null },
      bloomOn: { value: 0 },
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
  private bloomQuad = new FullScreenQuad();
  private clearColor = new Color();
  /** The canvas's drawing-buffer size; width and height are the size the chain renders at. */
  private outWidth = 1;
  private outHeight = 1;
  private scale = 1;
  /** SMAA's output below canvas size, for the upscale. Made when first needed. */
  private aaRT: WebGLRenderTarget | null = null;
  private upscale = new RawShaderMaterial({
    name: 'ace-upscale',
    uniforms: { tColor: { value: null }, size: { value: new Vector2(1, 1) } },
    vertexShader: COMPOSITE_VERTEX,
    fragmentShader: UPSCALE_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  });
  private upQuad = new FullScreenQuad(this.upscale);
  private white = whiteTexture();
  private quality: Readonly<QualitySettings>;
  private width = 1;
  private height = 1;
  private tone: ToneMapId;
  private disabled = new Set<'ao' | 'bloom'>();
  /** Debug: scene target samples whatever the tier says, or null. */
  private samplesOverride: number | null = null;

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
    this.ldrRT = this.makeLdrTarget();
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

  /** Debug: multisample the scene target with this many samples whatever the tier says (null: the tier's). For A/B timing. */
  setSamplesOverride(samples: number | null): void {
    this.samplesOverride = samples;
    this.setQuality(this.quality);
  }

  setQuality(q: Readonly<QualitySettings>): void {
    this.quality = q;
    const samples = this.samplesOverride ?? q.msaa;
    if (this.sceneRT.samples !== samples) {
      this.sceneRT.dispose();
      this.sceneRT.depthTexture?.dispose();
      this.sceneRT = this.makeSceneTarget(samples);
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
    this.setSize(this.outWidth, this.outHeight);
  }

  /** Drawing-buffer size in device pixels, and the fraction of it (0.25..1) to render at. */
  setSize(width: number, height: number, scale = this.scale): void {
    this.outWidth = Math.max(1, Math.floor(width));
    this.outHeight = Math.max(1, Math.floor(height));
    this.scale = Math.min(1, Math.max(0.25, scale));
    this.width = this.scale >= 1 ? this.outWidth : Math.max(1, Math.round(this.outWidth * this.scale));
    this.height = this.scale >= 1 ? this.outHeight : Math.max(1, Math.round(this.outHeight * this.scale));
    this.sceneRT.setSize(this.width, this.height);
    this.ldrRT.setSize(this.width, this.height);
    if (this.gtao) {
      const s = aoScale(this.quality, this.width, this.height);
      this.gtao.setSize(Math.max(1, Math.floor(this.width * s)), Math.max(1, Math.floor(this.height * s)));
    }
    if (this.bloom) {
      const k = bloomScale(this.quality, this.width, this.height);
      this.bloom.setSize(Math.max(2, Math.round(this.width * k)), Math.max(2, Math.round(this.height * k)));
    }
    this.smaa?.setSize(this.width, this.height);
    this.composite.uniforms.aspect.value = this.width / this.height;
    if (this.scaled()) {
      if (this.smaa) {
        this.aaRT ??= this.makeLdrTarget();
        this.aaRT.setSize(this.width, this.height);
      }
      (this.upscale.uniforms.size.value as Vector2).set(this.width, this.height);
    }
  }

  /**
   * Draw one frame below full size, so the programs only that path uses (SMAA into a target, the
   * upscale to the canvas) compile now. Compiled on first use they cost about 280 ms on the frame
   * adaptive resolution first steps down.
   */
  warm(exposure: number): void {
    const s = this.scale;
    this.setScale(0.5);
    this.render(exposure);
    this.setScale(s);
  }

  /** Render at this fraction (0.25..1) of the drawing buffer, upscaling at the end. Cheap to change: no canvas resize. */
  setScale(scale: number): void {
    this.setSize(this.outWidth, this.outHeight, scale);
  }

  /** The size the chain renders at, in device pixels. */
  renderSize(out: Vector2): Vector2 {
    return out.set(this.width, this.height);
  }

  private scaled(): boolean {
    return this.width !== this.outWidth || this.height !== this.outHeight;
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
    let bloom: Texture = this.white;
    if (this.bloom) {
      // Bloom runs on scene-linear values, before exposure; express its limits in exposed units.
      const e = Math.max(exposure, 1e-6);
      this.bloom.threshold = BLOOM_THRESHOLD / e;
      const hp = this.bloom.materialHighPassFilter.uniforms;
      hp.smoothWidth.value = (0.5 * BLOOM_THRESHOLD) / e;
      hp.bloomCap.value = BLOOM_CAP / e;
      bloom = this.renderBloom(this.bloom, this.sceneRT);
    }

    const u = this.composite.uniforms;
    u.tScene.value = this.sceneRT.texture;
    u.tBloom.value = bloom;
    u.bloomOn.value = this.bloom ? 1 : 0;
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
    if (this.scaled()) {
      r.setRenderTarget(this.ldrRT);
      this.quad.render(r);
      let out = this.ldrRT;
      if (this.smaa && this.aaRT) {
        this.smaa.renderToScreen = false;
        this.smaa.render(r, this.aaRT, this.ldrRT, 0, false);
        out = this.aaRT;
      }
      this.upscale.uniforms.tColor.value = out.texture;
      r.setRenderTarget(null);
      this.upQuad.render(r);
    } else if (this.smaa) {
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
      u.tBloom.value = this.white;
      u.bloomOn.value = 0;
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
    this.bloomQuad.dispose();
    this.aaRT?.dispose();
    this.upscale.dispose();
    this.upQuad.dispose();
    this.white.dispose();
  }

  /**
   * UnrealBloomPass's own render, less its last step: it would blend the bloom over the scene target
   * at full resolution; the composite adds it as it reads the scene instead. Returns the bloom texture.
   */
  private renderBloom(b: UnrealBloomPass, input: WebGLRenderTarget): Texture {
    const r = this.renderer;
    r.getClearColor(this.clearColor);
    const clearAlpha = r.getClearAlpha();
    const autoClear = r.autoClear;
    r.autoClear = false;
    r.setClearColor(b.clearColor, 0);
    const q = this.bloomQuad;

    const hp = b.highPassUniforms as Record<string, IUniform>;
    hp.tDiffuse.value = input.texture;
    hp.luminosityThreshold.value = b.threshold;
    q.material = b.materialHighPassFilter;
    r.setRenderTarget(b.renderTargetBright);
    r.clear();
    q.render(r);

    let src = b.renderTargetBright;
    for (let i = 0; i < b.nMips; i++) {
      const m = b.separableBlurMaterials[i];
      q.material = m;
      m.uniforms.colorTexture.value = src.texture;
      m.uniforms.direction.value = BLUR_X;
      r.setRenderTarget(b.renderTargetsHorizontal[i]);
      r.clear();
      q.render(r);
      m.uniforms.colorTexture.value = b.renderTargetsHorizontal[i].texture;
      m.uniforms.direction.value = BLUR_Y;
      r.setRenderTarget(b.renderTargetsVertical[i]);
      r.clear();
      q.render(r);
      src = b.renderTargetsVertical[i];
    }

    const c = b.compositeMaterial;
    c.uniforms.bloomStrength.value = b.strength;
    c.uniforms.bloomRadius.value = b.radius;
    c.uniforms.bloomTintColors.value = b.bloomTintColors;
    q.material = c;
    r.setRenderTarget(b.renderTargetsHorizontal[0]);
    r.clear();
    q.render(r);

    r.setClearColor(this.clearColor, clearAlpha);
    r.autoClear = autoClear;
    return b.renderTargetsHorizontal[0].texture;
  }

  private makeLdrTarget(): WebGLRenderTarget {
    const rt = new WebGLRenderTarget(1, 1, { type: UnsignedByteType, depthBuffer: false, colorSpace: NoColorSpace });
    rt.texture.minFilter = LinearFilter;
    rt.texture.generateMipmaps = false;
    return rt;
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
