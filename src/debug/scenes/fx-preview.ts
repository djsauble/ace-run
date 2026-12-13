/**
 * Flight effects check: the preview arc, landing ring, rest marker, blocked marker, trail, lie
 * markers, and putt line, against bright sky and dark trees.
 *
 *   /?scene=fx-preview&mode=full|noWind|landing|none&view=aim|target|side|sky|trees|map
 *
 * Params: course, hole, world=hilly, color (CSS hex), blocked=1 (a tree in the line), trail=1
 * (draw the thrown trail too), putt=1 (putt line and putt view), ob=1 (rest marked out of bounds),
 * time (sky), hud=0. Results land in window.__FX__.
 */
import { Timer, Vector3 } from 'three';
import { PLAYER_COLORS } from '../../core/constants';
import { headingToDir } from '../../core/math';
import { defaultSettings } from '../../core/storage';
import type { CameraShot, DebugScene, DifficultyDef, HoleWorld, TimeOfDayId } from '../../core/types';
import { courseById } from '../../courses';
import { buildHoleWorld } from '../../course';
import { createAceCameraDirector } from '../../render/camera';
import { buildWorldSet, fairwayHeading, golferMesh, makeThrow, predictionFrom } from '../../render/camera/debugSet';
import { makeHillyWorld } from '../../render/camera/testWorlds';
import { createAceFlightFx } from '../../render/fx';
import { createAceRenderer } from '../../render/renderer';
import { makeTestWorld } from '../../testing/worlds';

declare global {
  interface Window {
    __FX__?: Record<string, unknown>;
  }
}

const MODES: DifficultyDef['preview'][] = ['full', 'noWind', 'landing', 'none'];
const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];

function worldFor(params: URLSearchParams): HoleWorld {
  if (params.get('blocked') === '1') {
    // A straight test hole with one big tree right in the line.
    return makeTestWorld({
      basket: { x: 0, z: -110 },
      greenRadius: 9,
      halfWidth: 12,
      theme: 'forest',
      trees: [
        { x: 0.2, z: -40, species: 'snag', trunkRadius: 0.8, height: 22 },
        ...Array.from({ length: 40 }, (_, i) => ({ x: (i % 2 ? 1 : -1) * (16 + (i % 5) * 3), z: -5 - i * 3, species: 'fir' as const })),
      ],
    });
  }
  if (params.get('world') === 'hilly') return makeHillyWorld({ size: { minX: -120, maxX: 120, minZ: -240, maxZ: 50 }, basket: { x: 15, z: -170 }, amp: 6 });
  return buildHoleWorld(courseById(params.get('course') ?? 'cedar-hollow'), Number(params.get('hole') ?? 1));
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const mode = (MODES as string[]).includes(params.get('mode') ?? '') ? (params.get('mode') as DifficultyDef['preview']) : 'full';
  const view = params.get('view') ?? 'aim';
  const color = params.get('color') ?? PLAYER_COLORS[0];
  const world = worldFor(params);
  const settings = defaultSettings();
  const gr = await createAceRenderer(canvas, settings, { initialEnvironment: null });
  const time = (TIMES as string[]).includes(params.get('time') ?? '') ? (params.get('time') as TimeOfDayId) : 'midday';
  await gr.setEnvironment(world.theme, time);
  gr.setFogBaseHeight(world.tees.pro.y);
  gr.scene.add(buildWorldSet(world));

  const director = createAceCameraDirector(gr, settings);
  director.setHole(world);
  const fx = createAceFlightFx(gr);

  const tee = world.tees.pro;
  const heading = fairwayHeading(world) + (Number(params.get('aim') ?? 0) * Math.PI) / 180;
  const spec = { disc: params.get('disc') ?? 'ridgeline', from: { x: tee.x, y: tee.y, z: tee.z }, heading, speed: 24, hyzerDeg: 0, launchDeg: 10 };
  const ideal = makeThrow(world, spec, true).result;
  const pred = predictionFrom(world, ideal);
  if (params.get('ob') === '1') pred.restOb = true;
  const putt = params.get('putt') === '1';

  const golfer = golferMesh();
  const gd = headingToDir(heading);
  golfer.position.set(tee.x - gd.x * 0.5 + gd.z * 0.35, tee.y, tee.z - gd.z * 0.5 - gd.x * 0.35);
  golfer.rotation.y = -heading;
  gr.scene.add(golfer);

  // Putt: from 10 m out, straight at the pole.
  const b = world.basket;
  const back = headingToDir(heading + Math.PI);
  const puttLie = { x: b.x + back.x * 10, y: 0, z: b.z + back.z * 10 };
  puttLie.y = world.heightAt(puttLie.x, puttLie.z);
  if (putt) {
    fx.setPuttLine(puttLie, { x: b.x, y: b.y, z: b.z }, color);
    golfer.position.set(puttLie.x - gd.x * 0.5 + gd.z * 0.35, puttLie.y, puttLie.z - gd.z * 0.5 - gd.x * 0.35);
  } else {
    fx.setPrediction(pred, color, mode);
  }
  if (params.get('trail') === '1') {
    const real = makeThrow(world, { ...spec, hyzerDeg: 6 }).result;
    fx.setTrail(real, real.stats.totalTime, PLAYER_COLORS[3]);
  }
  fx.setLieMarkers([
    { position: { x: pred.landing.x - 7, y: world.heightAt(pred.landing.x - 7, pred.landing.z + 5), z: pred.landing.z + 5 }, color: PLAYER_COLORS[1] },
    { position: { x: pred.landing.x + 9, y: world.heightAt(pred.landing.x + 9, pred.landing.z - 6), z: pred.landing.z - 6 }, color: PLAYER_COLORS[2] },
  ]);

  const L = pred.landing;
  const shot = ((): CameraShot => {
    const lie = putt ? puttLie : { x: tee.x, y: tee.y, z: tee.z };
    switch (view) {
      case 'target': return { kind: 'target', lie, heading, landing: L };
      case 'map': return { kind: 'map' };
      // Low and looking up, so the arc crosses open sky.
      case 'sky': return { kind: 'aim', lie, heading, putt: false, look: { yaw: 0, pitch: 0.38 }, landing: L };
      // Side-on from the tree line, so the arc crosses dark trunks and crowns.
      case 'trees': {
        const mid = Math.floor(pred.count * 0.45);
        const m = { x: pred.points[mid * 3], y: pred.points[mid * 3 + 1], z: pred.points[mid * 3 + 2] };
        return { kind: 'hold', target: m, distance: 38, heading: heading - Math.PI / 2, height: 2 };
      }
      case 'side': {
        const mid = Math.floor(pred.count * 0.5);
        const m = { x: pred.points[mid * 3], y: pred.points[mid * 3 + 1] * 0.5, z: pred.points[mid * 3 + 2] };
        return { kind: 'hold', target: m, distance: 55, heading: heading + Math.PI / 2, height: 4 };
      }
      default: return { kind: 'aim', lie, heading: putt ? Math.atan2(b.x - lie.x, -(b.z - lie.z)) : heading, putt, look: { yaw: 0, pitch: 0 }, landing: putt ? null : L };
    }
  })();
  director.set(shot);
  director.cut();
  director.update(0);

  const hud = document.createElement('pre');
  Object.assign(hud.style, {
    position: 'absolute', left: '12px', bottom: '12px', margin: '0', padding: '8px 12px',
    background: 'var(--ink)', color: 'var(--paper)', borderLeft: '4px solid var(--lime)',
    font: '13px/1.35 ui-monospace, Menlo, monospace', whiteSpace: 'pre',
    display: params.get('hud') === '0' ? 'none' : 'block',
  });
  hud.textContent = `fx-preview mode=${mode} view=${view}${pred.blocked ? ' blocked' : ''}  carry ${pred.carry.toFixed(1)} m  total ${pred.total.toFixed(1)} m`;
  root.replaceChildren(hud);
  window.__FX__ = { mode, view, blocked: !!pred.blocked, count: pred.count, landing: pred.landing, rest: pred.rest };

  const timer = new Timer();
  let frame = 0;
  const tmp = new Vector3();
  const loop = (now: number) => {
    timer.update(now);
    const dt = Math.min(0.1, timer.getDelta());
    director.set(shot);
    director.update(dt);
    fx.update(dt, gr.camera);
    gr.render(dt);
    tmp.copy(gr.camera.position);
    frame++;
    if (frame === 4) ready();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
};

export default scene;
