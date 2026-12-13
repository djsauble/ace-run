/**
 * A reaction clip laid out as a strip of frames: two rows from the front (three-quarter, from the
 * golfer's right front), two rows from the side (the golfer's right). `?clip=&golfer=&frames=12`,
 * `&body=first|human` (default human: the game's MakeHuman golfers, loaded as the game loads them),
 * `&from=&to=` to zoom into part of a clip (seconds), `&view=front|side|back` for one view in four rows,
 * `&zoom=head` to frame the head and hands (brims, lips, brows), `&zoom=waist` for hips and belly. The caption lists any frame whose elbow locks
 * (over 172 degrees) or whose wrist bends past 75 degrees, the usual signs of a bad key.
 */
import * as THREE from 'three';
import type { CharacterClip, CharacterView, DebugScene } from '../../core/types';
import { golferById } from '../../data/golfers';
import { createCharacter, preloadHumans, humansLoaded } from '../../render/character';
import { createCharacterView } from '../../render/character/character';
import { CLIPS } from '../../render/character/clips';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { clipFrameIssues } from '../../render/character/reactions-check';

type Posable = CharacterView & {
  setClipPose(clip: CharacterClip, time: number): void;
  bonePosition(name: string, out: THREE.Vector3): THREE.Vector3;
  readonly ready?: Promise<void>;
};

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const def = golferById(params.get('golfer') ?? 'bo');
  const clip = params.get('clip') ?? 'armsUpHop';
  const body = params.get('body') ?? 'human';
  let ch: Posable;
  if (body === 'first') {
    ch = createCharacterView(def);
  } else {
    await preloadHumans();
    if (!humansLoaded()) throw new Error('MakeHuman golfers did not load');
    ch = createCharacter(def) as Posable;
  }
  studio.scene.add(ch.object);
  const m = CLIPS[clip];
  const n = Math.max(2, Number(params.get('frames') ?? 12));
  const from = params.has('from') ? Number(params.get('from')) : m.start;
  const to = params.has('to') ? Number(params.get('to')) : m.end;
  const times = Array.from({ length: n }, (_, i) => from + ((to - from) * i) / (n - 1));
  const only = params.get('view');
  const views = only ? [only] : ['front', 'side'];
  const perRow = only ? Math.ceil(n / 4) : Math.ceil(n / 2);
  const rowsPerView = Math.ceil(n / perRow);
  const rows = rowsPerView * views.length;
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cw = Math.floor(W / perRow), chh = Math.floor(Hpx / rows);
  const cam = new THREE.PerspectiveCamera(24, cw / chh, 0.05, 100);
  const H = def.appearance.heightM;

  const pel = new THREE.Vector3(), head = new THREE.Vector3();
  const zoom = params.get('zoom') === 'head';
  const waist = params.get('zoom') === 'waist';
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    times.forEach((t, i) => {
      ch.setClipPose(clip, t);
      ch.object.updateMatrixWorld(true);
      ch.bonePosition('pelvis', pel);
      ch.bonePosition('head', head);
      views.forEach((v, vi) => {
        const col = i % perRow, row = vi * rowsPerView + Math.floor(i / perRow);
        const x = col * cw, y = Hpx - (row + 1) * chh;
        r.setViewport(x, y, cw, chh);
        r.setScissor(x, y, cw, chh);
        const target = zoom ? head.clone().add(new THREE.Vector3(0, 0.08, -0.05)) : waist ? pel.clone().add(new THREE.Vector3(0, 0.05, 0)) : new THREE.Vector3(0, H * 0.6, 0);
        const d = (zoom ? 2.2 : waist ? 2.8 : 5.6) * (H / 1.8);
        const cy = zoom || waist ? target.y + 0.15 : H * 0.62;
        if (v === 'front') cam.position.set(target.x + Math.sin(0.45) * d, cy, target.z - Math.cos(0.45) * d);
        else if (v === 'back') cam.position.set(target.x - Math.sin(0.3) * d, cy + 0.1, target.z + Math.cos(0.3) * d);
        else cam.position.set(target.x + d, cy, target.z + 0.15);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.aimShadow(new THREE.Vector3(0, H * 0.5, 0), 2.5);
        r.render(studio.scene, cam);
      });
    });
    r.setScissorTest(false);
  };
  draw();
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  times.forEach((t, i) => {
    views.forEach((_, vi) => {
      const col = i % perRow, row = vi * rowsPerView + Math.floor(i / perRow);
      const d = document.createElement('div');
      d.textContent = `${t.toFixed(2)}`;
      Object.assign(d.style, {
        position: 'absolute', left: `${(col / perRow) * 100}%`, top: `${(row / rows) * 100}%`,
        font: '13px Georgia, serif', color: '#343231', padding: '3px 6px',
      });
      labels.appendChild(d);
    });
  });
  root.appendChild(labels);
  const issues = clipFrameIssues(def, clip, 48);
  humanCaption(root, `${def.name} (${body === 'first' ? 'first' : 'MakeHuman'} body): ${clip}, ${m.start.toFixed(2)}–${m.end.toFixed(2)} s. Rows: ${views.join(', ')}.${issues.length ? `\n${issues.slice(0, 4).join('\n')}` : ''}`, 'bl');
  r.setAnimationLoop(() => draw());
  await (ch.ready ?? Promise.resolve());
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
