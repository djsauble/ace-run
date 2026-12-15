/**
 * Flight effects (DESIGN §13): the preview arc, landing ring and rest marker, the blocked marker,
 * the flight trail, lie markers, and the putt line. Everything is the given color inside a dark
 * edge, and markers differ by shape as well as color, so they read for color-blind players too.
 */
import { Color, Group, Vector2, type PerspectiveCamera } from 'three';
import type { DifficultyDef, FlightFx, FlightPrediction, GameRenderer, HoleWorld, ThrowResult, Vec3 } from '../../core/types';
import { fxColor } from './materials';
import { Decal, Icon, Ribbon, type FrameUniforms, type HeightFn } from './primitives';
import { onWorldChange, registeredWorld } from './registry';

/** Red for blocked shots and out-of-bounds rests; always paired with a cross shape. */
export const BLOCKED_COLOR = '#E8402F';

export const FX_STYLE = {
  arc: {
    worldWidth: 0.26, minPx: 5, maxPx: 11, edgePx: 1.7,
    alphaStart: 1, alphaEnd: 0.8, fadeNear: 50, fadeFar: 220, farAlpha: 0.55,
    dash: 7, dashSpeed: 0.7, depthBias: 0.0002,
  },
  trail: {
    worldWidth: 0.14, minPx: 4, maxPx: 8, edgePx: 1.4,
    alphaStart: 0.4, alphaEnd: 1, fadeNear: 80, fadeFar: 250, farAlpha: 0.7,
    dash: 0, dashSpeed: 0, depthBias: 0.0003,
  },
  ground: {
    worldWidth: 0.09, minPx: 4, maxPx: 9, edgePx: 1.4,
    alphaStart: 1, alphaEnd: 0.85, fadeNear: 30, fadeFar: 120, farAlpha: 0.7,
    dash: 1.4, dashSpeed: 0.6, depthBias: 0.0006,
  },
  /** Ring radius per meter of camera distance, and its limits (m). */
  ringPerM: 0.02, ringMin: 1.0, ringMax: 6,
  restPerM: 0.011, restMin: 0.45, restMax: 3,
  liePerM: 0.009, lieMin: 0.32, lieMax: 2.2,
  aimLineM: 12,
  /** Trail keeps every nth throw sample. */
  trailStride: 2,
} as const;

const ORDER = { decal: 880, ribbon: 900, icon: 950 };

/** The concrete effects object. setWorld is optional: the camera director's setHole shares it. */
export interface AceFlightFx extends FlightFx {
  setWorld(world: HoleWorld | null): void;
}

interface LieMarker {
  decal: Decal;
  icon: Icon;
  css: string;
  position: Vec3;
}

/** The renderer's exposure, duck-typed so effects work with any GameRenderer (and in tests). */
function exposureOf(gr: GameRenderer): number {
  const f = (gr as { exposure?: () => number }).exposure;
  const e = typeof f === 'function' ? f.call(gr) : 1;
  return Number.isFinite(e) && e > 0 ? e : 1;
}

export function createFlightFx(gr: GameRenderer): FlightFx {
  return createAceFlightFx(gr);
}

export function createAceFlightFx(gr: GameRenderer): AceFlightFx {
  const root = new Group();
  root.name = 'flight-fx';
  // Aids on the screen, not things in the world: the water's mirror leaves them out.
  root.userData.noMirror = true;
  gr.scene?.add(root);

  let world: HoleWorld | null = registeredWorld(gr);
  const offWorld = onWorldChange(gr, (w) => fx.setWorld(w));
  const height: HeightFn = (x, z) => {
    if (!world) return NaN;
    const h = world.heightAt(x, z);
    const w = world.waterLevelAt(x, z);
    return w > h ? w : h;
  };
  const heightFn = (): HeightFn | null => (world ? height : null);
  // Ghost cover is tested against the ground alone: water does not hide an effect as ground does.
  const ground: HeightFn = (x, z) => (world ? world.heightAt(x, z) : NaN);

  const arc = new Ribbon(FX_STYLE.arc, ORDER.ribbon);
  const trail = new Ribbon(FX_STYLE.trail, ORDER.ribbon + 2);
  const putt = new Ribbon(FX_STYLE.ground, ORDER.ribbon + 4);
  const aimLine = new Ribbon(FX_STYLE.ground, ORDER.ribbon + 6);
  const landRing = new Decal(0.72, 0.3, 0.3, ORDER.decal);
  const landIcon = new Icon('chevron', 28, ORDER.icon);
  const restDisc = new Decal(0, 0, 0.3, ORDER.decal + 2);
  const restIcon = new Icon('diamond', 17, ORDER.icon + 2);
  const blockIcon = new Icon('cross', 32, ORDER.icon + 4);
  landIcon.setOffset(0, 28);
  restIcon.setOffset(0, 18);
  const parts = [arc, trail, putt, aimLine, landRing, landIcon, restDisc, restIcon, blockIcon];
  const names = ['fx-arc', 'fx-trail', 'fx-putt-line', 'fx-aim-line', 'fx-landing-ring', 'fx-landing-icon', 'fx-rest-disc', 'fx-rest-icon', 'fx-blocked-icon'];
  parts.forEach((p, i) => (p.object.name = names[i]));
  for (const p of parts) {
    root.add(p.object);
    p.setVisible(false);
  }
  const lies: LieMarker[] = [];
  const ribbons = [arc, trail, putt, aimLine];
  const icons = [landIcon, restIcon, blockIcon];

  /** Fade ghosts that only near ground hides (cover.ts). Each part tests again only when it or the camera moved. */
  function updateCover(): void {
    const g = world ? ground : null;
    for (const r of ribbons) if (r.object.visible) r.updateCover(camPos.x, camPos.y, camPos.z, g);
    for (const i of icons) if (i.object.visible) i.updateCover(camPos.x, camPos.y, camPos.z, g);
    for (const m of lies) m.icon.updateCover(camPos.x, camPos.y, camPos.z, g);
  }

  const frame: FrameUniforms = { resolution: new Vector2(1280, 720), focal: 800, time: 0 };
  let exposure = 1;
  let predColor = '#32CD32';
  let trailColor = '#32CD32';
  let puttColor = '#32CD32';
  let restOb = false;
  let restShown = false;
  let landShown = false;
  const landing = { x: 0, y: 0, z: 0 };
  const rest = { x: 0, y: 0, z: 0 };
  const camPos = { x: 0, y: 0, z: 0 };
  const scratch = new Color();
  let arcBuf: Float32Array = new Float32Array(0);
  let trailBuf: Float32Array = new Float32Array(0);
  let groundBuf: Float32Array = new Float32Array(0);

  const grow = (buf: Float32Array, n: number) => (buf.length >= n ? buf : new Float32Array(Math.max(n, buf.length * 2)));

  function applyColors(): void {
    arc.setColor(fxColor(predColor, exposure, scratch));
    landRing.setColor(scratch);
    landIcon.setColor(scratch);
    aimLine.setColor(scratch);
    const rc = restOb ? BLOCKED_COLOR : predColor;
    restDisc.setColor(fxColor(rc, exposure, scratch));
    restIcon.setColor(scratch);
    blockIcon.setColor(fxColor(BLOCKED_COLOR, exposure, scratch));
    trail.setColor(fxColor(trailColor, exposure, scratch));
    putt.setColor(fxColor(puttColor, exposure, scratch));
    for (const m of lies) {
      m.decal.setColor(fxColor(m.css, exposure, scratch));
      m.icon.setColor(scratch);
    }
  }

  function distTo(p: { x: number; y: number; z: number }): number {
    return Math.hypot(p.x - camPos.x, p.y - camPos.y, p.z - camPos.z);
  }

  function clampR(d: number, per: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, d * per));
  }

  /** Size the ground markers for the current camera distance and lay them on the ground. */
  function placeAll(): void {
    const h = heightFn();
    if (landShown) {
      const r = clampR(distTo(landing), FX_STYLE.ringPerM, FX_STYLE.ringMin, FX_STYLE.ringMax);
      landRing.place(landing.x, landing.y, landing.z, r, h);
    }
    if (restShown) {
      const r = clampR(distTo(rest), FX_STYLE.restPerM, FX_STYLE.restMin, FX_STYLE.restMax);
      restDisc.place(rest.x, rest.y, rest.z, r, h);
    }
    for (const m of lies) {
      const r = clampR(distTo(m.position), FX_STYLE.liePerM, FX_STYLE.lieMin, FX_STYLE.lieMax);
      m.decal.place(m.position.x, m.position.y, m.position.z, r, h);
    }
  }

  /** A line on the ground from a to b, sampled so it follows the terrain. */
  function groundLine(r: Ribbon, ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
    const len = Math.hypot(bx - ax, bz - az);
    const n = Math.max(2, Math.min(400, Math.ceil(len / 0.25) + 1));
    groundBuf = grow(groundBuf, n * 3);
    const h = heightFn();
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1);
      const x = ax + (bx - ax) * f;
      const z = az + (bz - az) * f;
      groundBuf[i * 3] = x;
      groundBuf[i * 3 + 1] = (h ? h(x, z) : ay + (by - ay) * f) + 0.03;
      groundBuf[i * 3 + 2] = z;
    }
    r.setPoints(groundBuf, n);
  }

  const fx: AceFlightFx = {
    object: root,

    setWorld(w: HoleWorld | null) {
      world = w;
      landRing.invalidate();
      restDisc.invalidate();
      for (const m of lies) m.decal.invalidate();
      for (const p of parts) p.invalidateCover();
      for (const m of lies) m.icon.invalidateCover();
      placeAll();
    },

    setPrediction(p: FlightPrediction | null, color: string, mode: DifficultyDef['preview']) {
      predColor = color;
      for (const part of [arc, landRing, landIcon, restDisc, restIcon, blockIcon, aimLine]) part.setVisible(false);
      landShown = false;
      restShown = false;
      if (!p || p.count < 1) return;
      restOb = p.restOb;

      if (mode === 'none') {
        // A short aim line on the ground along the release direction.
        const k = Math.min(p.count - 1, Math.max(1, Math.floor(p.count / 6)));
        const x0 = p.points[0], y0 = p.points[1], z0 = p.points[2];
        let dx = p.points[k * 3] - x0;
        let dz = p.points[k * 3 + 2] - z0;
        const dl = Math.hypot(dx, dz) || 1;
        dx /= dl;
        dz /= dl;
        const L = FX_STYLE.aimLineM;
        const gy = heightFn() ? height(x0, z0) : y0 - 1;
        groundLine(aimLine, x0, gy, z0, x0 + dx * L, gy, z0 + dz * L);
        aimLine.setVisible(true);
        applyColors();
        return;
      }

      landing.x = p.landing.x; landing.y = p.landing.y; landing.z = p.landing.z;
      landShown = true;
      landRing.setVisible(true);
      landIcon.setVisible(true);
      landIcon.object.position.set(landing.x, landing.y, landing.z);

      if (mode === 'full' || mode === 'noWind') {
        // Stop the arc where it meets the obstacle.
        let n = p.count;
        if (p.blocked) {
          let best = Infinity;
          for (let i = 0; i < p.count; i++) {
            const d = Math.hypot(p.points[i * 3] - p.blocked.x, p.points[i * 3 + 1] - p.blocked.y, p.points[i * 3 + 2] - p.blocked.z);
            if (d < best) {
              best = d;
              n = i + 1;
            }
          }
        }
        arcBuf = grow(arcBuf, (n + 1) * 3);
        arcBuf.set(p.points.subarray(0, n * 3));
        if (p.blocked) {
          arcBuf[n * 3] = p.blocked.x;
          arcBuf[n * 3 + 1] = p.blocked.y;
          arcBuf[n * 3 + 2] = p.blocked.z;
          n++;
          blockIcon.object.position.set(p.blocked.x, p.blocked.y, p.blocked.z);
          blockIcon.setVisible(true);
        }
        arc.setPoints(arcBuf, n);
        arc.setVisible(true);

        rest.x = p.rest.x; rest.y = p.rest.y; rest.z = p.rest.z;
        const apart = Math.hypot(rest.x - landing.x, rest.z - landing.z);
        restShown = apart > 1.2 || p.restOb;
        restDisc.setVisible(restShown);
        restIcon.setVisible(restShown);
        restIcon.object.position.set(rest.x, rest.y, rest.z);
      }
      applyColors();
      placeAll();
    },

    setTrail(result: ThrowResult | null, t: number, color: string) {
      if (!result || result.count < 2 || !(t > 0)) {
        trail.setVisible(false);
        return;
      }
      trailColor = color;
      const s = result.samples;
      const f = Math.min(result.count - 1, t * result.sampleHz);
      const last = Math.floor(f);
      const stride = FX_STYLE.trailStride;
      const n = Math.floor(last / stride) + 2;
      trailBuf = grow(trailBuf, n * 3);
      let k = 0;
      for (let i = 0; i <= last; i += stride) {
        trailBuf[k * 3] = s[i * 7];
        trailBuf[k * 3 + 1] = s[i * 7 + 1];
        trailBuf[k * 3 + 2] = s[i * 7 + 2];
        k++;
      }
      // The head sits exactly at the disc.
      const j = Math.min(result.count - 1, last + 1);
      const w = f - last;
      trailBuf[k * 3] = s[last * 7] * (1 - w) + s[j * 7] * w;
      trailBuf[k * 3 + 1] = s[last * 7 + 1] * (1 - w) + s[j * 7 + 1] * w;
      trailBuf[k * 3 + 2] = s[last * 7 + 2] * (1 - w) + s[j * 7 + 2] * w;
      k++;
      trail.setPoints(trailBuf, k);
      trail.setColor(fxColor(color, exposure, scratch));
      trail.setVisible(k >= 2);
    },

    setLieMarkers(markers: { position: Vec3; color: string }[]) {
      while (lies.length > markers.length) {
        const m = lies.pop()!;
        root.remove(m.decal.object, m.icon.object);
        m.decal.dispose();
        m.icon.dispose();
      }
      while (lies.length < markers.length) {
        const decal = new Decal(0, 0, 0.32, ORDER.decal + 4);
        const icon = new Icon('dot', 13, ORDER.icon + 6);
        decal.object.name = 'fx-lie-disc';
        icon.object.name = 'fx-lie-icon';
        icon.setOffset(0, 14);
        root.add(decal.object, icon.object);
        lies.push({ decal, icon, css: '#ffffff', position: { x: 0, y: 0, z: 0 } });
      }
      markers.forEach((mk, i) => {
        const m = lies[i];
        m.css = mk.color;
        m.position = { ...mk.position };
        m.icon.object.position.set(mk.position.x, mk.position.y, mk.position.z);
      });
      applyColors();
      placeAll();
    },

    setPuttLine(from: Vec3 | null, to: Vec3 | null, color: string) {
      if (!from || !to) {
        putt.setVisible(false);
        return;
      }
      puttColor = color;
      groundLine(putt, from.x, from.y, from.z, to.x, to.y, to.z);
      putt.setColor(fxColor(color, exposure, scratch));
      putt.setVisible(true);
    },

    update(dt: number, camera: PerspectiveCamera) {
      frame.time += Number.isFinite(dt) ? dt : 0;
      const three = (gr as Partial<GameRenderer>).three;
      if (three) three.getSize(frame.resolution);
      frame.focal = frame.resolution.y / 2 / Math.tan(((camera.fov || 50) * Math.PI) / 360);
      camPos.x = camera.position.x;
      camPos.y = camera.position.y;
      camPos.z = camera.position.z;
      const e = exposureOf(gr);
      if (Math.abs(e - exposure) > 1e-5) {
        exposure = e;
        applyColors();
      }
      for (const p of parts) p.frame(frame);
      for (const m of lies) {
        m.decal.frame(frame);
        m.icon.frame(frame);
      }
      placeAll();
      updateCover();
    },

    dispose() {
      offWorld();
      root.removeFromParent();
      for (const p of parts) p.dispose();
      for (const m of lies) {
        m.decal.dispose();
        m.icon.dispose();
      }
      lies.length = 0;
    },
  };
  applyColors();
  return fx;
}
