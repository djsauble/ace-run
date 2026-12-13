/**
 * Camera director check: every shot kind on a real hole (or a rolling test hole), with stand-in
 * scenery, a capsule golfer, a disc, and the flight effects.
 *
 *   /?scene=camera-shots&shot=aim|putt|target|map|flyover|flight|hold|orbit
 *
 * Params: course (default cedar-hollow), hole (default 1), world=hilly (test hole instead),
 * p (flyover progress 0..1; flight fraction of the throw 0..1), at=release|mid|apex|descent|rest
 * (flight moments), disc, hyzer, speed, launch, aim (heading offset, deg), time (sky),
 * live=1 (play the shot in real time and loop), fx=0, hud=0, shake=1 (shake at the end).
 * Orbit: from=<deg> starts it at that bearing (director.orbitFrom), frame=<deg> sets the basket off
 * center, blend=<s> swings round to it from the putt's end over that long (director.blendNext)
 * instead of cutting, and chains=1 uses the chains beat's distance and height.
 * Results land in window.__CAMERA__.
 */
import { Quaternion, Timer, Vector3 } from 'three';
import { headingToDir } from '../../core/math';
import { defaultSettings } from '../../core/storage';
import type { CameraShot, DebugScene, HoleWorld, ThrowResult, TimeOfDayId } from '../../core/types';
import { courseById } from '../../courses';
import { buildHoleWorld } from '../../course';
import { createAceCameraDirector } from '../../render/camera';
import { buildWorldSet, discMesh, fairwayHeading, golferMesh, makeThrow, predictionFrom } from '../../render/camera/debugSet';
import { flightPlan } from '../../render/camera/flightPlan';
import { makeHillyWorld } from '../../render/camera/testWorlds';
import { createAceFlightFx } from '../../render/fx';
import { createAceRenderer } from '../../render/renderer';
import { PLAYER_COLORS } from '../../core/constants';

declare global {
  interface Window {
    __CAMERA__?: Record<string, unknown>;
  }
}

const TIMES: TimeOfDayId[] = ['morning', 'midday', 'golden', 'overcast'];

function num(v: string | null, d: number): number {
  const n = v === null ? NaN : Number(v);
  return Number.isFinite(n) ? n : d;
}

export function pickWorld(params: URLSearchParams): HoleWorld {
  if (params.get('world') === 'hilly') {
    return makeHillyWorld({
      size: { minX: -120, maxX: 120, minZ: -240, maxZ: 50 },
      basket: { x: 15, z: -170 },
      amp: 7,
      halfWidth: 14,
      greenRadius: 9,
      trees: Array.from({ length: 70 }, (_, i) => ({
        x: (i % 2 ? 1 : -1) * (24 + ((i * 7) % 30)),
        z: -10 - ((i * 37) % 220),
        species: i % 3 ? 'fir' : 'maple',
      })),
    });
  }
  const course = courseById(params.get('course') ?? 'cedar-hollow');
  return buildHoleWorld(course, num(params.get('hole'), 1));
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const shotKind = params.get('shot') ?? 'aim';
  const world = pickWorld(params);
  const settings = { ...defaultSettings(), graphics: 'high' as const };
  const gr = await createAceRenderer(canvas, settings, { initialEnvironment: null });
  const time = (TIMES as string[]).includes(params.get('time') ?? '') ? (params.get('time') as TimeOfDayId) : 'midday';
  await gr.setEnvironment(world.theme, time);
  gr.setFogBaseHeight(world.tees.pro.y);

  gr.scene.add(buildWorldSet(world));
  const director = createAceCameraDirector(gr, settings);
  director.setHole(world);
  const fx = createAceFlightFx(gr);

  const color = PLAYER_COLORS[0];
  const tee = world.tees.pro;
  const discId = params.get('disc') ?? 'ridgeline';
  const spec = {
    disc: discId,
    from: { x: tee.x, y: tee.y, z: tee.z },
    heading: fairwayHeading(world),
    speed: num(params.get('speed'), 24),
    hyzerDeg: num(params.get('hyzer'), 0),
    launchDeg: num(params.get('launch'), 9),
  };
  // Without an explicit aim, play caddie: pick the aim that leaves the disc nearest the centerline.
  if (params.get('aim') !== null) {
    spec.heading += (num(params.get('aim'), 0) * Math.PI) / 180;
  } else {
    let best = Infinity;
    let bestH = spec.heading;
    for (let deg = -12; deg <= 12; deg += 2) {
      const h = spec.heading + (deg * Math.PI) / 180;
      const r = makeThrow(world, { ...spec, heading: h }, true).result.rest.position;
      const off = Math.abs(world.pathInfo(r.x, r.z).offset);
      if (off < best) {
        best = off;
        bestH = h;
      }
    }
    spec.heading = bestH;
  }
  const heading = spec.heading;
  const { result, real } = makeThrow(world, spec);
  const ideal = makeThrow(world, spec, true).result;
  const pred = predictionFrom(world, ideal);

  // Putt: a lie 9 m short of the basket along the line from the tee.
  const b = world.basket;
  const toTee = Math.atan2(tee.x - b.x, -(tee.z - b.z));
  const td = headingToDir(toTee);
  const puttLie = { x: b.x + td.x * 9, y: 0, z: b.z + td.z * 9 };
  puttLie.y = world.heightAt(puttLie.x, puttLie.z);
  const puttHeading = Math.atan2(b.x - puttLie.x, -(b.z - puttLie.z));
  const putt = shotKind === 'putt' || params.get('putt') === '1';
  const puttThrow: ThrowResult | null = putt
    ? makeThrow(world, { disc: 'anchor', from: puttLie, heading: puttHeading, speed: 8.5, hyzerDeg: 0, launchDeg: 3, noseDeg: 0 }).result
    : null;

  const golfer = golferMesh();
  const lie = putt ? puttLie : { x: tee.x, y: tee.y, z: tee.z };
  const lieHeading = putt ? puttHeading : heading;
  const gd = headingToDir(lieHeading);
  // Stand a little behind and to the left of the release, as a right-handed backhand would.
  golfer.position.set(lie.x - gd.x * 0.5 + gd.z * 0.35, lie.y, lie.z - gd.z * 0.5 - gd.x * 0.35);
  golfer.rotation.y = -lieHeading;
  gr.scene.add(golfer);
  const disc = discMesh(putt ? 'anchor' : discId);
  disc.visible = false;
  gr.scene.add(disc);

  const flightResult = putt && puttThrow ? puttThrow : result;
  const plan = flightPlan(flightResult, world);
  const apexT = flightResult.events.find((e) => e.type === 'apex')?.t ?? plan.tLand * 0.5;
  const moments: Record<string, number> = {
    release: 0.12,
    mid: apexT * 0.5,
    apex: apexT,
    descent: apexT + (plan.tLand - apexT) * 0.75,
    rest: plan.totalTime,
  };
  const at = params.get('at');
  const pParam = params.get('p');
  let flightT = at && at in moments ? moments[at] : num(pParam, 0.5) * plan.totalTime;
  const flyP = num(pParam, 0.5);

  const aimShot: CameraShot = { kind: 'aim', lie, heading: lieHeading, putt, look: { yaw: 0, pitch: 0 }, landing: putt ? null : pred.landing };
  const showFx = params.get('fx') !== '0';
  if (showFx) {
    fx.setLieMarkers([
      { position: { x: pred.landing.x - 8, y: world.heightAt(pred.landing.x - 8, pred.landing.z + 6), z: pred.landing.z + 6 }, color: PLAYER_COLORS[1] },
      { position: { x: pred.landing.x + 10, y: world.heightAt(pred.landing.x + 10, pred.landing.z - 4), z: pred.landing.z - 4 }, color: PLAYER_COLORS[2] },
    ]);
  }

  const restRes = flightResult.rest.position;
  const restHeading = plan.heading[plan.count - 1];
  const shotAt = (t: number): CameraShot => {
    switch (shotKind) {
      case 'flyover': return { kind: 'flyover', progress: t };
      case 'target': return { kind: 'target', lie, heading, landing: pred.landing };
      case 'map': return { kind: 'map' };
      case 'flight': return { kind: 'flight', result: flightResult, t, putt };
      case 'hold': return { kind: 'hold', target: restRes, distance: 6, heading: restHeading, height: 1.8 };
      case 'orbit': return params.get('chains') === '1'
        ? { kind: 'orbit', target: { x: b.x, y: b.y + 0.45, z: b.z }, distance: 3.2, height: 0.75, speed: 0.12 }
        : { kind: 'orbit', target: { x: b.x, y: b.y + 1, z: b.z }, distance: 9, height: 2.5, speed: 0.35 };
      default: return aimShot;
    }
  };

  const setFx = (kind: string, t: number) => {
    if (!showFx) return;
    const inAim = kind === 'aim' || kind === 'putt' || kind === 'target' || kind === 'map';
    fx.setPrediction(inAim && !putt ? pred : null, color, 'full');
    fx.setPuttLine(putt && inAim ? lie : null, putt && inAim ? { x: b.x, y: b.y, z: b.z } : null, color);
    fx.setTrail(kind === 'flight' || kind === 'hold' ? flightResult : null, kind === 'hold' ? plan.totalTime : t, color);
  };

  const s = flightResult.samples;
  const q = new Quaternion();
  const placeDisc = (t: number) => {
    const f = Math.min(flightResult.count - 1, t * flightResult.sampleHz);
    const i = Math.floor(f);
    disc.position.set(s[i * 7], s[i * 7 + 1], s[i * 7 + 2]);
    disc.quaternion.copy(q.set(s[i * 7 + 3], s[i * 7 + 4], s[i * 7 + 5], s[i * 7 + 6]));
    disc.visible = true;
  };

  // Settle: start from the aim view, then play the shot up to the moment to show.
  director.set(aimShot);
  director.cut();
  director.update(0);
  const dt = 1 / 60;
  if (shotKind === 'flight') {
    for (let t = 0; t < flightT; t += dt) {
      director.set(shotAt(t));
      director.update(dt);
    }
  } else if (shotKind === 'flyover') {
    director.set(shotAt(flyP));
    director.cut();
  } else if (shotKind === 'hold' || shotKind === 'orbit') {
    director.set({ kind: 'flight', result: flightResult, t: plan.totalTime, putt });
    director.update(dt);
    if (shotKind === 'orbit' && params.get('from') !== null) {
      director.orbitFrom((num(params.get('from'), 0) * Math.PI) / 180, num(params.get('frame'), 0));
      if (params.get('blend') !== null) director.blendNext(num(params.get('blend'), 0.5));
      else director.cut();
    }
    for (let i = 0; i < 150; i++) {
      director.set(shotAt(0));
      director.update(dt);
    }
  } else if (shotKind !== 'aim' && shotKind !== 'putt') {
    for (let i = 0; i < 90; i++) {
      director.set(shotAt(0));
      director.update(dt);
    }
  }
  if (shotKind === 'flight' || shotKind === 'hold') placeDisc(shotKind === 'hold' ? plan.totalTime : flightT);
  setFx(shotKind, flightT);

  const hud = document.createElement('pre');
  Object.assign(hud.style, {
    position: 'absolute', left: '12px', bottom: '12px', margin: '0', padding: '8px 12px',
    background: 'var(--ink)', color: 'var(--paper)', borderLeft: '4px solid var(--lime)',
    font: '13px/1.35 ui-monospace, Menlo, monospace', whiteSpace: 'pre',
    display: params.get('hud') === '0' ? 'none' : 'block',
  });
  root.replaceChildren(hud);

  const out: Record<string, unknown> = { shot: shotKind, world: world.courseId + ':' + world.number, realPhysics: real };
  window.__CAMERA__ = out;
  const live = params.get('live') === '1';
  let liveT = 0;
  const timer = new Timer();
  let frame = 0;
  const minClear = { v: Infinity };
  const loop = (now: number) => {
    timer.update(now);
    const step = Math.min(0.1, timer.getDelta());
    if (live) {
      liveT += step;
      if (shotKind === 'flyover') {
        const p = (liveT % 8) / 6;
        director.set(shotAt(Math.min(1, p)));
      } else if (shotKind === 'flight') {
        flightT = liveT % (plan.totalTime + 2);
        if (flightT < step) {
          director.set(aimShot);
          director.cut();
          director.update(0);
        }
        director.set(shotAt(Math.min(flightT, plan.totalTime)));
        placeDisc(Math.min(flightT, plan.totalTime));
        setFx('flight', Math.min(flightT, plan.totalTime));
      } else {
        director.set(shotAt(0));
      }
    } else if (shotKind === 'flight') {
      director.set(shotAt(flightT));
    } else {
      director.set(shotAt(flyP));
    }
    if (frame === 20 && params.get('shake') === '1') director.shake(1);
    director.update(step);
    fx.update(step, gr.camera);
    gr.render(step);
    const pose = director.pose();
    const c = gr.camera.position;
    const clear = c.y - world.heightAt(c.x, c.z);
    minClear.v = Math.min(minClear.v, clear);
    const right = new Vector3(1, 0, 0).applyQuaternion(gr.camera.quaternion);
    out.pose = pose;
    out.clearance = clear;
    out.minClearance = minClear.v;
    out.roll = right.y;
    out.flightT = flightT;
    hud.textContent = [
      `shot ${shotKind}${shotKind === 'flight' ? ` t=${flightT.toFixed(2)}s of ${plan.totalTime.toFixed(2)}s (land ${plan.tLand.toFixed(2)})` : ''}${shotKind === 'flyover' ? ` p=${flyP}` : ''}`,
      `hole ${world.courseId} ${world.number}  physics ${real ? 'real' : 'parabola'}`,
      `cam ${c.x.toFixed(1)} ${c.y.toFixed(1)} ${c.z.toFixed(1)}  fov ${gr.camera.fov.toFixed(1)}  above ground ${clear.toFixed(2)} m`,
    ].join('\n');
    frame++;
    if (frame === 4) ready();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
};

export default scene;
