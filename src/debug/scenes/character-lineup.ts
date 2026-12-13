/**
 * Every golfer in a row, roster then photo golfers. `?view=front` (default), `back`, or `side`.
 * `&clip=` and `&t=` pose them; `&tris=1` prints triangle counts; `&ids=a,b` picks golfers.
 * `&options=hair|facialHair|headwear|eyewear|frame|top|pattern|bottom|shoes` instead lines up one
 * golfer in every option of that kind. `&fit=1` frames the row tightly for wide screenshots.
 */
import * as THREE from 'three';
import type { CharacterClip, DebugScene, GolferAppearance, GolferDef } from '../../core/types';
import { GOLFERS } from '../../data/golfers';
import { createCharacterView, type CharacterHandle } from '../../render/character/character';
import { caption, createStudio, runLoop } from '../../render/character/studio';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createStudio(canvas);
  const view = params.get('view') ?? 'front';
  const clip = (params.get('clip') ?? 'idle') as CharacterClip;
  const t = Number(params.get('t') ?? '0.4');
  const head = params.get('zoom') === 'head';
  // Heads only need room for a brim; bodies need room for their arms.
  const gap = head ? 0.6 : 0.95;
  const chars: CharacterHandle[] = [];
  const t0 = performance.now();
  const kind = params.get('options');
  const ids = params.get('ids')?.split(',');
  const defs: GolferDef[] = kind ? optionDefs(kind, params.get('golfer') ?? 'bo') : ids ? GOLFERS.filter((g) => ids.includes(g.id)) : GOLFERS;
  defs.forEach((def, i) => {
    const ch = createCharacterView(def);
    ch.setClipPose(clip, t);
    const x = (i - (defs.length - 1) / 2) * gap * (view === 'back' ? 1 : -1);
    ch.object.position.set(x, 0, 0);
    if (view === 'side') ch.object.rotation.y = -Math.PI / 2;
    studio.scene.add(ch.object);
    chars.push(ch);
  });
  const buildMs = performance.now() - t0;
  await Promise.all(chars.map((c) => c.ready));

  const cam = studio.camera;
  cam.fov = 24;
  const dist = Math.max(11.5, defs.length * 1.2);
  // `&zoom=head` frames the heads, for hair, hats, and faces.
  const eyeY = head ? Math.max(...defs.map((d) => d.appearance.heightM)) * 0.93 : 0.98;
  const cy = head ? eyeY + 0.02 : 1.25;
  const back = view === 'back' ? 1 : -1;
  cam.position.set(head ? -0.4 * back : 0, cy, back * dist);
  cam.lookAt(0, eyeY, 0);
  if (head) {
    // Just wide enough for the row of heads.
    const halfW = ((defs.length - 1) / 2) * gap + 0.35;
    cam.fov = (2 * Math.atan(Math.max(0.3, halfW / cam.aspect) / dist) * 180) / Math.PI;
  }
  if (params.get('fit') && !head) {
    // Just wide enough for the row and just tall enough for the tallest golfer.
    const halfW = ((defs.length - 1) / 2) * gap + 0.6;
    const vHalf = Math.max(1.25, halfW / cam.aspect);
    cam.position.set(0, 1.0, back * dist);
    cam.lookAt(0, 1.0, 0);
    cam.fov = (2 * Math.atan(vHalf / dist) * 180) / Math.PI;
  }
  cam.updateProjectionMatrix();
  studio.aimShadow(new THREE.Vector3(0, 0.9, 0), 5);

  const lines = [kind ? `Options: ${kind}. ${defs.map((d) => d.nickname).join(', ')} (left to right).` : `Lineup, ${view}. Built in ${Math.round(buildMs)} ms.`];
  if (params.get('tris')) {
    for (const c of chars) lines.push(`${c.def.id}: ${Math.round(c.build.triangles)} triangles`);
  }
  caption(root, lines.join('\n'));
  runLoop(studio, ready);
};

export default scene;

const OPTIONS: Record<string, string[]> = {
  hair: ['bald', 'buzz', 'short', 'medium', 'long', 'ponytail', 'bun', 'curly', 'afro', 'braids'],
  facialHair: ['none', 'stubble', 'mustache', 'goatee', 'chinStrap', 'beard', 'beard:0.6', 'longBeard'],
  headwear: ['none', 'cap', 'capBackward', 'flatCap', 'beanie', 'visor', 'bucket', 'sunHat', 'fedora', 'headband'],
  eyewear: ['none', 'sunglasses', 'glasses'],
  frame: ['full', 'thin', 'halfRim'],
  top: ['tee', 'polo', 'longSleeve', 'buttonUp', 'hoodie', 'hoodie:up', 'tank', 'jersey'],
  pattern: ['solid', 'plaid', 'stripe'],
  bottom: ['shorts', 'pants', 'joggers'],
  shoes: ['runner', 'trail', 'canvas', 'boot'],
};

function optionDefs(kind: string, base: string): GolferDef[] {
  const g = GOLFERS.find((d) => d.id === base) ?? GOLFERS[0];
  return (OPTIONS[kind] ?? []).map((opt) => {
    const a: GolferAppearance = JSON.parse(JSON.stringify(g.appearance));
    if (kind !== 'headwear') a.headwear.style = 'none';
    const [o, extra] = opt.split(':');
    switch (kind) {
      case 'hair': a.hair.style = o as GolferAppearance['hair']['style']; break;
      case 'facialHair':
        a.facialHair.style = o as GolferAppearance['facialHair']['style'];
        if (extra) a.facialHair.length = Number(extra);
        break;
      case 'headwear': a.headwear.style = o as GolferAppearance['headwear']['style']; a.hair.style = 'short'; break;
      case 'eyewear': a.eyewear.style = o as GolferAppearance['eyewear']['style']; break;
      case 'frame': a.eyewear = { style: 'glasses', color: '#202022', frame: o as GolferAppearance['eyewear']['frame'] }; break;
      case 'top':
        a.top.style = o as GolferAppearance['top']['style'];
        if (o === 'buttonUp') a.top.under = '#ECEAE4';
        if (extra === 'up') a.top.hoodUp = true;
        break;
      case 'pattern':
        a.top = { ...a.top, style: 'buttonUp', color: '#2E5E8C', pattern: o as GolferAppearance['top']['pattern'], patternColor: '#173452', under: '#ECEAE4' };
        break;
      case 'bottom': a.bottom.style = o as GolferAppearance['bottom']['style']; break;
      case 'shoes': a.shoes = { ...a.shoes, style: o as GolferAppearance['shoes']['style'], sole: o === 'canvas' ? '#F0EEE8' : o === 'trail' ? '#C8924C' : undefined }; break;
    }
    return { ...g, id: `${g.id}-${kind}-${opt}`, nickname: opt, appearance: a };
  });
}
