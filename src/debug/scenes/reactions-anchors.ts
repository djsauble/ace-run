/**
 * Where reaches land on each golfer: green dots for the head anchors (brim, crown, brow, mouth,
 * temple), red for the body anchors (heart, belly, hip, knee), on the golfer standing idle.
 * `?golfers=bo,nathan&body=first|human&part=head|body` (default: all twelve, human, head). `&d=` sets the
 * camera distance (m) for close-ups; `&side=1` makes the second row a view from the golfers' right.
 */
import * as THREE from 'three';
import type { CharacterView, DebugScene, GolferDef } from '../../core/types';
import { GOLFERS, golferById } from '../../data/golfers';
import { createCharacter, humansLoaded, preloadHumans } from '../../render/character';
import { createCharacterView } from '../../render/character/character';
import { CLIPS } from '../../render/character/clips';
import { evalMotion } from '../../render/character/motion';
import { createSolved, emptySpec, PoseSolver } from '../../render/character/pose';
import { anchorToRoot, type Anchor } from '../../render/character/reactions-reach';
import type { Rig } from '../../render/character/rig';
import { createHumanStudio, humanCaption } from '../../render/human/studio';

type WithRig = CharacterView & { build: { rig: Rig }; setClipPose(c: string, t: number): void; ready?: Promise<void> };

const HEAD: Anchor[] = ['brim', 'crown', 'brow', 'mouth', 'temple'];
const BODY: Anchor[] = ['heart', 'belly', 'hip', 'knee'];

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const studio = createHumanStudio(canvas);
  const r = studio.renderer;
  const defs: GolferDef[] = params.get('golfers') ? params.get('golfers')!.split(',').map(golferById) : GOLFERS;
  const human = params.get('body') !== 'first';
  const headPart = params.get('part') !== 'body';
  if (human) {
    await preloadHumans();
    if (!humansLoaded()) throw new Error('MakeHuman golfers did not load');
  }
  const gap = headPart ? 0.5 : 0.9;
  const views: WithRig[] = [];
  const dotG = new THREE.SphereGeometry(0.008, 10, 8);
  const green = new THREE.MeshBasicMaterial({ color: '#32CD32', depthTest: false });
  const red = new THREE.MeshBasicMaterial({ color: '#D23C3C', depthTest: false });
  defs.forEach((def, i) => {
    const v = (human ? createCharacter(def) : createCharacterView(def)) as WithRig;
    v.setClipPose('idle', 0);
    const x = (i - (defs.length - 1) / 2) * gap;
    v.object.position.set(x, 0, 0);
    studio.scene.add(v.object);
    views.push(v);
    // The same solve the renderers run, on this view's own rig.
    const rig = v.build.rig;
    const solver = new PoseSolver(rig);
    const spec = emptySpec();
    evalMotion(CLIPS.idle, 0, rig.H / 1.8, solver, spec);
    const sol = createSolved();
    solver.solve(spec, sol);
    for (const a of headPart ? HEAD : BODY) {
      for (const side of a === 'hip' || a === 'knee' || a === 'heart' || a === 'temple' ? (['R', 'L'] as const) : (['R'] as const)) {
        const p = anchorToRoot(rig, sol, a, side, null, new THREE.Vector3());
        const m = new THREE.Mesh(dotG, headPart ? green : red);
        m.renderOrder = 5;
        m.position.copy(p).add(v.object.position);
        studio.scene.add(m);
      }
    }
  });
  await Promise.all(views.map((v) => v.ready ?? Promise.resolve()));
  const W = r.domElement.width, Hpx = r.domElement.height;
  const cam = new THREE.PerspectiveCamera(headPart ? 12 : 22, W / (Hpx / 2), 0.05, 100);
  const span = defs.length * gap;
  const y = headPart ? 1.62 : 1.0;
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    for (let row = 0; row < 2; row++) {
      const vy = row === 0 ? Hpx / 2 : 0;
      r.setViewport(0, vy, W, Hpx / 2);
      r.setScissor(0, vy, W, Hpx / 2);
      const d = params.has('d') ? Number(params.get('d')) : Math.max(headPart ? 4 : 5, span * (headPart ? 2.4 : 1.4));
      if (row === 0) cam.position.set(0, y + 0.05, -d);
      else if (params.get('side') === '1') cam.position.set(d, y + 0.05, 0);
      else cam.position.set(d * 0.6, y + 0.05, -d * 0.8);
      cam.lookAt(row === 0 ? 0 : 0, y, 0);
      cam.updateProjectionMatrix();
      r.render(studio.scene, cam);
    }
    r.setScissorTest(false);
  };
  draw();
  humanCaption(root, `Reach anchors (${human ? 'MakeHuman' : 'first'} bodies): ${defs.map((d) => d.id).join(', ')}. Top: front. Bottom: three-quarter.`, 'bl');
  r.setAnimationLoop(draw);
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
