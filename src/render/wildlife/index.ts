/**
 * Wildlife: birds and animals that live on each hole, go about their business, and get out of the
 * way of a disc or a golfer. Cosmetic only: physics never sees them.
 *
 * buildHoleView adds one with createHoleWildlife and forwards update, setDisc, setGolfer, and
 * dispose. The director plays their calls with pumpWildlifeSounds once a frame.
 */
import { Vector3, type Object3D, type PerspectiveCamera } from 'three';
import type { AudioEngine, GameRenderer, HoleView, HoleWorld } from '../../core/types';
import { paced } from '../pace';
import { isAceRenderer } from '../renderer';
import { takeHabitat } from './habitat';
import type { WildlifeSound } from './sim';
import { createWildlifeView, wildlifeViewSteps, type WildlifeView, type WildlifeViewOptions } from './view';

export { createWildlifeView, type WildlifeView, type WildlifeStats, type WildlifeViewOptions } from './view';
export { WildlifeSim, type WildlifeSound } from './sim';
export { KINDS, type KindId } from './kinds';
export { castFor } from './spawn';

const VIEWS = new WeakMap<Object3D, WildlifeView>();

/** Sounds handed to the engine and dropped (swing, too far) since the page loaded. */
export const pumpStats = { played: 0, quiet: 0, far: 0 };

declare global {
  interface Window {
    /** Debug and test handle: the newest hole's wildlife and the sound counters. */
    __aceWildlife?: { view: WildlifeView; sounds: typeof pumpStats };
  }
}

/** The wildlife for a hole, sized to the renderer's quality tier. */
export function createHoleWildlife(gr: GameRenderer, world: HoleWorld, opts: Partial<WildlifeViewOptions> = {}): WildlifeView {
  const quality = opts.quality ?? (isAceRenderer(gr) ? gr.quality().id : 'high');
  const view = createWildlifeView(world, { ...opts, quality });
  VIEWS.set(view.object, view);
  if (typeof window !== 'undefined') window.__aceWildlife = { view, sounds: pumpStats };
  return view;
}

/**
 * The same wildlife as createHoleWildlife, built a piece at a time under pace() for a hole built in
 * the background, from the habitat data the worker made for it when there is some.
 */
export async function buildHoleWildlife(gr: GameRenderer, world: HoleWorld): Promise<WildlifeView> {
  const quality = isAceRenderer(gr) ? gr.quality().id : 'high';
  const view = await paced('build: wildlife', wildlifeViewSteps(world, { quality }, takeHabitat(world)));
  VIEWS.set(view.object, view);
  if (typeof window !== 'undefined') window.__aceWildlife = { view, sounds: pumpStats };
  return view;
}

/** The wildlife inside a hole view, if it has any. */
export function wildlifeIn(hole: HoleView | null | undefined): WildlifeView | null {
  if (!hole) return null;
  const kids = hole.object.children;
  for (let i = 0; i < kids.length; i++) {
    const v = VIEWS.get(kids[i]);
    if (v) return v;
  }
  return null;
}

let pumpAudio: AudioEngine | null = null;
let pumpCam: PerspectiveCamera | null = null;
let pumpQuiet = false;
const camRight = new Vector3();

function playOne(s: WildlifeSound): void {
  const cam = pumpCam;
  const audio = pumpAudio;
  if (!cam || !audio) return;
  if (pumpQuiet) {
    pumpStats.quiet++;
    return;
  }
  const dx = s.x - cam.position.x;
  const dy = s.y - cam.position.y;
  const dz = s.z - cam.position.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  // Wildlife is background: soft at any distance and gone past about 90 m.
  const gain = s.intensity / (1 + d / 14);
  if (gain < 0.05) {
    pumpStats.far++;
    return;
  }
  pumpStats.played++;
  const pan = d > 0.1 ? Math.max(-1, Math.min(1, (dx * camRight.x + dy * camRight.y + dz * camRight.z) / d)) : 0;
  audio.play(s.id, { intensity: Math.min(1, gain), pan: pan * 0.8 });
}

/**
 * Plays the calls and wingbeats queued since the last frame. With `quiet` (the swing, the
 * release) they are dropped, not saved for later.
 */
export function pumpWildlifeSounds(hole: HoleView | null | undefined, audio: AudioEngine, camera: PerspectiveCamera, quiet: boolean): void {
  const w = wildlifeIn(hole);
  if (!w) return;
  pumpAudio = audio;
  pumpCam = camera;
  pumpQuiet = quiet;
  camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  w.sim.drain(playOne);
  pumpAudio = null;
  pumpCam = null;
}
