/**
 * Reaction clips. `?clip=&t=` poses one golfer at a clip time; without `clip` all six clips show
 * side by side at `t` (default: the middle of each). `&golfer=` picks the golfer; `&play=1` animates.
 */
import * as THREE from 'three';
import type { CharacterClip, DebugScene } from '../../core/types';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { createCharacterView, type CharacterHandle } from '../../render/character/character';
import { CLIPS } from '../../render/character/clips';
import { caption, createStudio, runLoop } from '../../render/character/studio';

const ALL: CharacterClip[] = ['idle', 'celebrate', 'fistPump', 'dejected', 'shrug', 'wave'];

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createStudio(canvas);
  const def = golferById(params.get('golfer') ?? 'tomas');
  const one = params.get('clip') as CharacterClip | null;
  const clips = one ? [one] : ALL;
  const tParam = params.get('t');
  const play = params.get('play') === '1';
  const gap = 1.25;
  const chars: CharacterHandle[] = [];
  clips.forEach((c, i) => {
    const ch = createCharacterView(def);
    if (params.get('disc')) ch.setHeldDisc(discById(params.get('disc')!));
    const m = CLIPS[c];
    const t = tParam !== null ? Number(tParam) : (m.start + m.end) * 0.5;
    if (play) ch.play(c, true);
    else ch.setClipPose(c, t);
    // The camera faces the row from the front, so +X reads right to left.
    ch.object.position.set(-(i - (clips.length - 1) / 2) * gap, 0, 0);
    studio.scene.add(ch.object);
    chars.push(ch);
  });
  await Promise.all(chars.map((c) => c.ready));
  const cam = studio.camera;
  cam.fov = 26;
  const w = clips.length * gap;
  cam.position.set(-0.6, 1.3, -Math.max(4.2, w * 1.25));
  cam.lookAt(0, 1.0, 0);
  cam.updateProjectionMatrix();
  studio.aimShadow(new THREE.Vector3(0, 1, 0), Math.max(3, w));
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '60px', display: 'flex', justifyContent: 'space-around' });
  for (const c of clips) {
    const d = document.createElement('div');
    d.textContent = c;
    Object.assign(d.style, { font: '16px Georgia, serif', color: '#343231' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  caption(root, `${def.name}: clips${tParam !== null ? ` at ${tParam}s` : ''}`);
  runLoop(studio, ready, (dt) => {
    if (play) for (const c of chars) c.update(dt);
  });
};

export default scene;
