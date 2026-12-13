/**
 * A golfer's whole reaction set in their own clothes: one column per clip (the signature first, then
 * great, good, ok, bad, awful), three moments each: rising, at its peak, and on the way back.
 * `?golfer=&body=first|human` (default human). `?golfers=all` (or a list) instead shows each
 * golfer's signature at its peak and either side of it, twelve columns, to compare them.
 */
import * as THREE from 'three';
import type { CharacterClip, CharacterView, DebugScene, GolferDef, ReactionMood } from '../../core/types';
import { GOLFERS, golferById } from '../../data/golfers';
import { createCharacter, humansLoaded, preloadHumans } from '../../render/character';
import { createCharacterView } from '../../render/character/character';
import { CLIPS } from '../../render/character/clips';
import { MOODS, reactionChoices } from '../../render/character/reactions';
import { clipSampler, poseDistance } from '../../render/character/reactions-check';
import { createSolved } from '../../render/character/pose';
import { createHumanStudio, humanCaption } from '../../render/human/studio';

type Posable = CharacterView & { setClipPose(clip: CharacterClip, time: number): void; readonly ready?: Promise<void> };

/** The time a clip is furthest from idle, and points either side of it. */
function moments(def: GolferDef, clip: string): number[] {
  const s = clipSampler(def);
  const idle = createSolved();
  const src = s.at('idle', 0);
  for (let i = 0; i < src.pos.length; i++) idle.pos[i].copy(src.pos[i]);
  const m = CLIPS[clip];
  let best = m.start, bestD = -1;
  for (let i = 0; i <= 60; i++) {
    const t = m.start + ((m.end - m.start) * i) / 60;
    const d = poseDistance(s.at(clip, t), idle);
    if (d > bestD) { bestD = d; best = t; }
  }
  return [m.start + (best - m.start) * 0.55, best, best + (m.end - best) * 0.35];
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const human = params.get('body') !== 'first';
  if (human) {
    await preloadHumans();
    if (!humansLoaded()) throw new Error('MakeHuman golfers did not load');
  }
  const many = params.get('golfers');
  // Columns: [golfer, clip, label].
  const cols: [GolferDef, string, string][] = [];
  if (many) {
    const defs = many === 'all' ? GOLFERS : many.split(',').map(golferById);
    for (const g of defs) cols.push([g, reactionChoices(g, 'ace')[0], g.nickname || g.name]);
  } else {
    const g = golferById(params.get('golfer') ?? 'bo');
    const seen = new Set<string>();
    for (const mood of MOODS as ReactionMood[]) {
      for (const id of reactionChoices(g, mood)) {
        if (seen.has(id)) continue;
        seen.add(id);
        cols.push([g, id, `${mood}: ${id}`]);
      }
    }
  }
  const views = new Map<string, Posable>();
  for (const [g] of cols) {
    if (views.has(g.id)) continue;
    const v = (human ? createCharacter(g) : createCharacterView(g)) as Posable;
    studio.scene.add(v.object);
    views.set(g.id, v);
  }
  await Promise.all([...views.values()].map((v) => v.ready ?? Promise.resolve()));
  const times = cols.map(([g, id]) => moments(g, id));
  const W = r.domElement.width, Hpx = r.domElement.height;
  const n = cols.length;
  const cw = Math.floor(W / n), ch = Math.floor(Hpx / 3);
  const cam = new THREE.PerspectiveCamera(26, cw / ch, 0.05, 100);
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    cols.forEach(([g, id], i) => {
      const v = views.get(g.id)!;
      for (const o of views.values()) o.object.visible = o === v;
      const H = g.appearance.heightM;
      times[i].forEach((t, row) => {
        v.setClipPose(id, t);
        v.object.updateMatrixWorld(true);
        const x = i * cw, y = Hpx - (row + 1) * ch;
        r.setViewport(x, y, cw, ch);
        r.setScissor(x, y, cw, ch);
        // As the reaction shot sees them: from the front, three-quarter.
        const d = 6.2 * (H / 1.8);
        cam.position.set(Math.sin(0.6) * d, H * 0.62, -Math.cos(0.6) * d);
        cam.lookAt(0, H * 0.58, 0);
        cam.updateProjectionMatrix();
        studio.aimShadow(new THREE.Vector3(0, H * 0.5, 0), 2.5);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  draw();
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const [, , label] of cols) {
    const d = document.createElement('div');
    d.textContent = label;
    Object.assign(d.style, { flex: '1', font: '12px Georgia, serif', color: '#343231', padding: '3px 4px', overflow: 'hidden', whiteSpace: 'nowrap' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  humanCaption(root, many ? `Signatures (${human ? 'MakeHuman' : 'first'} bodies), each rising, at its peak, and settling.` : `${cols[0][0].name}: every reaction, signature first. Rows: rising, peak, settling.`, 'bl');
  r.setAnimationLoop(draw);
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
