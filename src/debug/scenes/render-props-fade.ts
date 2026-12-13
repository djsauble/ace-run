/**
 * A level-of-detail boundary, frame by frame: one tree seen from a run of distances, each frame
 * zoomed so the tree keeps its size on screen, laid out in a strip. The crown should dissolve from
 * one level into the next over several frames, never change in one.
 *
 *   /?scene=render-props-fade&species=cedar&from=72&to=96&steps=7&quality=high
 *
 * Params: species, variant, from/to (m), steps, quality.
 */
import type { DebugScene, SpeciesId, TreeInstance } from '../../core/types';
import { SPECIES } from '../../course/species';
import { setupPropsScene } from '../../render/props/debugKit';
import { createTreeSystem } from '../../render/props/trees';

const scene: DebugScene = async (ctx) => {
  const s = await setupPropsScene(ctx, { theme: 'forest' });
  const p = ctx.params;
  const sp = (p.get('species') ?? 'cedar') as SpeciesId;
  const def = SPECIES[sp] ?? SPECIES.cedar;
  const mid = (r: [number, number]) => (r[0] + r[1]) / 2;
  const height = mid(def.height);
  const t: TreeInstance = {
    id: 1, species: sp, archetype: def.archetype, x: 0, y: 0, z: 0, height,
    trunkRadius: mid(def.trunkRadius), canopyRadius: def.archetype === 'snag' ? 0 : mid(def.canopyRadius),
    canopyBottom: def.archetype === 'snag' ? height : height * mid(def.canopyBottom),
    variant: Number(p.get('variant') ?? 0), rotation: 0.7,
  };
  const sys = await createTreeSystem(s.ace, [t]);
  s.ace.scene.add(sys.object);
  const from = Number(p.get('from') ?? 72);
  const to = Number(p.get('to') ?? 96);
  const steps = Math.max(2, Number(p.get('steps') ?? 7));
  const cam = s.camera;
  const gl = s.ace.three.domElement;
  const strip = document.createElement('canvas');
  const cellW = Math.floor(gl.width / steps);
  strip.width = cellW * steps;
  strip.height = gl.height;
  const c2 = strip.getContext('2d')!;
  const frames: unknown[] = [];
  for (let k = 0; k < steps; k++) {
    const d = from + ((to - from) * k) / (steps - 1);
    cam.position.set(0, height * 0.5, d);
    cam.lookAt(0, height * 0.5, 0);
    cam.fov = (2 * Math.atan((height * 0.62) / d) * 180) / Math.PI;
    cam.updateProjectionMatrix();
    sys.update(0, cam, s.wind);
    sys.rebin(cam);
    s.ace.render(0);
    frames.push({ d, stats: sys.stats(), splits: s.ace.stats().shadowSplits });
    // Copy now, while the frame is still in the drawing buffer.
    c2.drawImage(gl, (gl.width - cellW) / 2, 0, cellW, gl.height, k * cellW, 0, cellW, gl.height);
    c2.fillStyle = '#FAF9F6';
    c2.font = '14px ui-monospace, Menlo, monospace';
    c2.fillText(`${d.toFixed(0)} m`, k * cellW + 6, 18);
  }
  Object.assign(strip.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%' });
  ctx.root.replaceChildren(strip);
  s.out.frames = frames;
  ctx.ready();
};

export default scene;
