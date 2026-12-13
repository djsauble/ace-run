/**
 * The camera director (DESIGN §13). Each frame the caller sets the wanted shot; the director turns
 * it into a pose, keeps it out of the ground and the trees, blends shot changes by
 * inertialization, adds shake, and writes the result into gr.camera.
 */
import { Matrix4, Quaternion, Vector3, type PerspectiveCamera } from 'three';
import { angleDiff, degToRad, dirToHeading, headingToDir } from '../../core/math';
import type { CameraDirector, CameraShot, GameRenderer, HoleWorld, Settings } from '../../core/types';
import { registerWorld } from '../fx/registry';
import { approach, ScalarOffset, SignedOffset, VecOffset } from './blend';
import { CAM } from './config';
import { constrainDesired, constrainFinal, floorAt, foliageFraction, trunkSightFraction } from './constrain';
import { ClutterDodge, type AimFrame, type DodgeProfile } from './dodge';
import { buildHolePlan } from './holePlan';
import {
  aimPose, copyPose, flightPose, flyoverPose, holdPose, makePose, mapPose, orbitPose, targetPose,
  type Pose, type ShotState,
} from './shots';

export interface CameraPoseInfo {
  position: { x: number; y: number; z: number };
  target: { x: number; y: number; z: number };
  fov: number;
  shot: CameraShot['kind'] | null;
  blending: boolean;
  /** The move away from shrubs and rocks now: turn and lift round the subject (deg), and the fraction of the distance kept. */
  clutter: { yaw: number; elev: number; scale: number; cost: number };
}

/** The concrete director. Everything past CameraDirector is optional for the app. */
export interface AceCameraDirector extends CameraDirector {
  /** Swap the settings object; shake reads `cameraShake` from it. */
  setSettings(settings: Settings): void;
  /** +1 (default) sets aim cameras right of the line, for right-handed backhands; -1 for the mirror. */
  setAimSide(side: 1 | -1): void;
  /** The pose last written to the camera, without shake. */
  pose(): CameraPoseInfo;
  world(): HoleWorld | null;
  /** Shake amplitude now, 0 when calm or disabled. */
  shakeLevel(): number;
  /**
   * Start the next orbit at `heading`, the bearing the camera looks along toward the target (as a
   * hold's heading), instead of from wherever the camera is. Called while an orbit runs, it restarts
   * that orbit there (a blend, or call cut() for a cut). `frameDeg` turns the view that far right of
   * the target, which then sits left of center (negative: right of center); it lasts for that orbit.
   */
  orbitFrom(heading: number, frameDeg?: number): void;
  /**
   * The next shot change (or jump within a shot) blends over `seconds` instead of its default. A
   * change into a hold or an orbit swings round the subject at a steady distance. 0 cuts.
   */
  blendNext(seconds: number): void;
}

export interface CameraDirectorOptions {
  /** Treat the user as preferring reduced motion. Default: read the media query. */
  reducedMotion?: () => boolean;
}

const UP = new Vector3(0, 1, 0);

function defaultReducedMotion(): () => boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => false;
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  return () => mq.matches;
}

function sameKindData(a: CameraShot, b: CameraShot): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'flight' && b.kind === 'flight') return a.result === b.result && a.putt === b.putt;
  if (a.kind === 'aim' && b.kind === 'aim') return a.putt === b.putt;
  return true;
}

function blendTime(from: CameraShot['kind'], to: CameraShot['kind']): number {
  const B = CAM.blend;
  if (to === 'target') return B.toTarget;
  if (from === 'target') return B.fromTarget;
  if (to === 'map') return B.toMap;
  if (from === 'map') return B.fromMap;
  if (to === 'flight') return B.toFlight;
  if (to === 'hold' || to === 'orbit') return B.toHold;
  return B.default;
}

export function createAceCameraDirector(gr: GameRenderer, settings: Settings, opts: CameraDirectorOptions = {}): AceCameraDirector {
  const camera: PerspectiveCamera = gr.camera;
  const reducedMotion = opts.reducedMotion ?? defaultReducedMotion();
  let cfg = settings;

  const st: ShotState = {
    world: null,
    plan: null,
    aspect: camera.aspect,
    aimSide: 1,
    aimLookDist: CAM.aim.lookDist,
    lookYaw: 0,
    lookPitch: 0,
    orbitAngle0: 0,
    orbitTime: 0,
    orbitFrame: 0,
  };
  let orbitStart: number | null = null;
  let orbitStartFrame = 0;
  let nextBlend: number | null = null;

  let wanted: CameraShot | null = null;
  let active: CameraShot | null = null;
  let cutPending = true;
  let first = true;
  let time = 0;

  const desired = makePose();
  const prevDesired = makePose();
  let hasPrevDesired = false;
  const out = makePose();
  const prevOut = makePose();
  const outVel = new Vector3();
  const lookVel = new Vector3();
  const lastVel = new Vector3();
  const lastLookVel = new Vector3();
  const posOff = new VecOffset();
  const lookOff = new VecOffset();
  const fovOff = new ScalarOffset();
  const headOff = new ScalarOffset();
  // Blends into a hold or an orbit go round the subject, not through it: a straight line from the
  // far side would pass over the disc, looking straight down at the grass.
  let around = false;
  const angOff = new SignedOffset();
  const radOff = new SignedOffset();
  const riseOff = new SignedOffset();

  const viewDir = new Vector3(0, 0, -1);
  const dodge = new ClutterDodge();
  const aimView = makePose();
  const points: Vector3[] = Array.from({ length: 10 }, () => new Vector3());
  const pointList: Vector3[] = [];
  const framePts: Vector3[] = Array.from({ length: 18 }, () => new Vector3());
  const aimFrame: AimFrame = { points: framePts, meterSide: 0, far: new Vector3() };
  const aimPivot = new Vector3();
  let shakeAmp = 0;
  let sightPull = 1;
  const tmp = new Vector3();
  const tmp2 = new Vector3();
  const hint = new Vector3();
  const m4 = new Matrix4();
  const q = new Quaternion();
  const qs = new Quaternion();
  const eulerAxis = new Vector3();

  // Seed from wherever the camera is now, so the first blend starts there.
  out.pos.copy(camera.position);
  camera.getWorldDirection(tmp);
  out.look.copy(camera.position).addScaledVector(tmp, 50);
  out.fov = camera.fov;
  copyPose(out, prevOut);

  function computeDesired(shot: CameraShot, dt: number, isNew: boolean, snap: boolean): void {
    switch (shot.kind) {
      case 'aim': {
        const want = shot.landing
          ? Math.hypot(shot.landing.x - shot.lie.x, shot.landing.z - shot.lie.z)
          : CAM.aim.lookDist;
        const d = Math.min(CAM.aim.lookMax, Math.max(CAM.aim.lookMin, want));
        const a = approach(dt, CAM.aim.lookDistTau);
        const b = approach(dt, CAM.aim.lookOffsetTau);
        if (isNew) {
          st.aimLookDist = d;
          st.lookYaw = shot.look.yaw;
          st.lookPitch = shot.look.pitch;
        } else {
          st.aimLookDist += (d - st.aimLookDist) * a;
          st.lookYaw += (shot.look.yaw - st.lookYaw) * b;
          st.lookPitch += (shot.look.pitch - st.lookPitch) * b;
        }
        aimPose(st, { lie: shot.lie, heading: shot.heading, putt: shot.putt, lookDist: st.aimLookDist, yaw: st.lookYaw, pitch: st.lookPitch }, desired);
        break;
      }
      case 'target':
        targetPose(st, shot, desired);
        break;
      case 'map':
        mapPose(st, desired);
        break;
      case 'flyover':
        flyoverPose(st, shot.progress, desired);
        break;
      case 'flight':
        flightPose(st, shot, desired);
        break;
      case 'hold':
        holdPose(shot, desired);
        break;
      case 'orbit':
        if (orbitStart !== null) {
          st.orbitAngle0 = orbitStart;
          st.orbitFrame = orbitStartFrame;
          st.orbitTime = 0;
          orbitStart = null;
        } else if (isNew) {
          // Start the orbit from the camera's bearing now (last pose carried forward one step)
          // so it does not swing around first.
          const cx = out.pos.x + outVel.x * dt;
          const cz = out.pos.z + outVel.z * dt;
          st.orbitAngle0 = dirToHeading(shot.target.x - cx, shot.target.z - cz);
          st.orbitFrame = 0;
          st.orbitTime = 0;
        } else {
          st.orbitTime += dt;
        }
        orbitPose(st, shot, desired);
        break;
    }
    // Leaves or a trunk between the camera and what it follows: move in along the sight line,
    // smoothed (quick in, slow out) so the camera glides rather than pops as trees pass.
    if (st.world && desired.hasSubject) {
      const subj = desired.subject!;
      // The aim camera's subject is the release point, with the golfer just behind it: pulled in
      // far, the lens ends up at the golfer's ear.
      // The aim's and the target's spots are picked for clear air already; they give way only to real leaves.
      let want = shot.kind === 'aim' || shot.kind === 'target'
        ? foliageFraction(st.world, desired.pos, subj, CAM.aim.minPull, CAM.aim.crownMargin, false)
        : foliageFraction(st.world, desired.pos, subj, 0.3, undefined, false);
      if (shot.kind !== 'aim') {
        const f = trunkSightFraction(st.world, desired.pos, subj, false);
        if (f < 1) want = Math.min(want, Math.max(0.4, f - 1.2 / Math.max(1, desired.pos.distanceTo(subj))));
      }
      if (isNew) sightPull = want;
      else sightPull += (want - sightPull) * approach(dt, want < sightPull ? CAM.sight.inTau : CAM.sight.outTau);
      if (sightPull < 0.999) desired.pos.sub(subj).multiplyScalar(sightPull).add(subj);
    } else {
      sightPull = 1;
    }
    if (st.world && desired.hasSubject && shot.kind !== 'map' && shot.kind !== 'flyover') {
      dodgeClutter(shot, dt, snap);
    } else {
      dodge.reset();
    }
    if (st.world) constrainDesired(st.world, desired.pos, desired.hasSubject ? desired.subject : null);
    // Never look at a point inside the ground.
    if (st.world) {
      const g = floorAt(st.world, desired.look.x, desired.look.z);
      if (desired.look.y < g + 0.05 && shot.kind !== 'map') desired.look.y = g + 0.05;
    }
    // A camera pulled in close past leaves sees a disc falling out of a crown cross the frame fast.
    if (shot.kind === 'flight' && !shot.putt && desired.hasSubject) keepInFrame(desired);
  }

  /** Keep the wanted pose out of shrubs and rocks, and them out of the way of what it shows. */
  function dodgeClutter(shot: CameraShot, dt: number, snap: boolean): void {
    const world = st.world!;
    const C = CAM.clutter;
    let profile: DodgeProfile;
    let view = desired;
    pointList.length = 0;
    const subj = desired.subject!;
    switch (shot.kind) {
      case 'aim': {
        profile = C.aim;
        // Judge the line as set, so looking around does not move the camera.
        aimPose(st, { lie: shot.lie, heading: shot.heading, putt: shot.putt, lookDist: st.aimLookDist, yaw: 0, pitch: 0 }, aimView);
        aimView.pos.copy(desired.pos);
        view = aimView;
        // The golfer from the start of the run-up to the release, feet to head, on the body's side of the line.
        const d = headingToDir(shot.heading);
        const bx = d.z * 0.3 * st.aimSide, bz = -d.x * 0.3 * st.aimSide;
        let k = 0;
        for (const back of shot.putt ? [0.5, 0] : [CAM.aim.stanceBack, 0.9, 0]) {
          for (const h of [0.2, 1.0, 1.8]) {
            pointList.push(points[k++].set(shot.lie.x - d.x * back + bx, shot.lie.y + h, shot.lie.z - d.z * back + bz));
          }
        }
        // The whole motion must stay framed: feet to raised hand, the reach-back across the body.
        k = 0;
        const rx = -d.z * st.aimSide, rz = d.x * st.aimSide;
        for (const back of [shot.putt ? 0.5 : CAM.aim.stanceBack, 0.9, 0]) {
          for (const h of [0, 2.1]) {
            for (const lat of [-0.9, -0.3, 0.3]) {
              framePts[k++].set(shot.lie.x - d.x * back + rx * lat, shot.lie.y + h, shot.lie.z - d.z * back + rz * lat);
            }
          }
        }
        aimFrame.meterSide = st.aimSide;
        // The line's far end, where the view aims down it.
        aimFrame.far.copy(aimView.look);
        // Turn about the start of the run-up, the golfer's point nearest the lens and lowest on
        // screen: a lift about the release would tip those feet out of the bottom of the frame.
        const back = shot.putt ? 0.5 : CAM.aim.stanceBack;
        aimPivot.set(shot.lie.x - d.x * back + bx, shot.lie.y + 0.3, shot.lie.z - d.z * back + bz);
        dodge.choose(world, aimView, pointList, C.aim, st.aspect, dt, snap, aimFrame, aimPivot);
        dodge.apply(world, desired);
        return;
      }
      case 'target':
        profile = C.target;
        pointList.push(points[0].copy(subj));
        break;
      case 'flight':
        profile = C.flight;
        pointList.push(points[0].copy(subj));
        break;
      case 'orbit':
        profile = C.orbit;
        pointList.push(points[0].copy(subj));
        break;
      default:
        profile = C.hold;
        pointList.push(points[0].copy(subj), points[1].copy(subj).setY(subj.y + 0.5));
        break;
    }
    dodge.choose(world, view, pointList, profile, st.aspect, dt, snap);
    dodge.apply(world, desired);
  }

  /** Turn the look just enough that the subject sits inside CAM.flight.frameKeep of the half field of view. */
  function keepInFrame(p: Pose): void {
    tmp.subVectors(p.look, p.pos);
    const dist = tmp.length();
    tmp2.subVectors(p.subject!, p.pos);
    const sd = tmp2.length();
    if (dist < 1e-6 || sd < 1e-3) return;
    tmp.divideScalar(dist);
    tmp2.divideScalar(sd);
    const a = tmp.angleTo(tmp2);
    const maxA = degToRad(p.fov * 0.5 * CAM.flight.frameKeep);
    if (a <= maxA || a > Math.PI - 1e-4) return;
    const turn = a - maxA;
    eulerAxis.copy(tmp2).addScaledVector(tmp, -tmp.dot(tmp2)).normalize();
    tmp.multiplyScalar(Math.cos(turn)).addScaledVector(eulerAxis, Math.sin(turn)).normalize();
    p.look.copy(p.pos).addScaledVector(tmp, dist);
  }

  function jumped(): boolean {
    if (!hasPrevDesired) return false;
    const J = CAM.jump;
    if (desired.pos.distanceTo(prevDesired.pos) > J.pos) return true;
    if (Math.abs(desired.fov - prevDesired.fov) > J.fov) return true;
    tmp.subVectors(desired.look, desired.pos).normalize();
    tmp2.subVectors(prevDesired.look, prevDesired.pos).normalize();
    return tmp.dot(tmp2) < Math.cos(degToRad(J.lookDeg));
  }

  /** Blend from where the camera would be now had it kept going, so a blend never stalls it for a frame. */
  function startBlend(duration: number, dt: number, orbit: boolean): void {
    around = false;
    tmp.copy(prevOut.pos).addScaledVector(outVel, dt);
    if (orbit && desired.hasSubject && startAround(tmp, duration)) posOff.clear();
    else posOff.start(tmp.sub(desired.pos), outVel, duration);
    tmp.copy(prevOut.look).addScaledVector(lookVel, dt).sub(desired.look);
    lookOff.start(tmp, lookVel, duration);
    fovOff.start(prevOut.fov - desired.fov, duration);
    headOff.start(angleDiff(prevOut.heading, desired.heading), duration);
  }

  /**
   * Start a blend in cylindrical coordinates about the subject: bearing, ground distance, and
   * height each decay on their own, so the camera swings round at a steady distance. False when
   * either end sits nearly over the subject, where the bearing means nothing.
   */
  function startAround(from: Vector3, duration: number): boolean {
    const c = desired.subject!;
    const fx = from.x - c.x, fz = from.z - c.z;
    const dx = desired.pos.x - c.x, dz = desired.pos.z - c.z;
    const r0 = Math.hypot(fx, fz);
    const r1 = Math.hypot(dx, dz);
    if (r0 < 0.75 || r1 < 0.75) return false;
    // Bearing a = atan2(x, z); its rate is (z vx − x vz) / r².
    const rate = (fz * outVel.x - fx * outVel.z) / (r0 * r0);
    const radial = (fx * outVel.x + fz * outVel.z) / r0;
    angOff.start(angleDiff(Math.atan2(fx, fz), Math.atan2(dx, dz)), rate, duration);
    radOff.start(r0 - r1, radial, duration);
    riseOff.start(from.y - desired.pos.y, outVel.y, duration);
    around = true;
    return true;
  }

  /** Where the camera sits partway through a blend round the subject. */
  function applyAround(p: Vector3): void {
    if (!angOff.active() && !radOff.active() && !riseOff.active()) {
      around = false;
      return;
    }
    const c = desired.subject!;
    const dx = desired.pos.x - c.x, dz = desired.pos.z - c.z;
    const a = Math.atan2(dx, dz) + angOff.value();
    const r = Math.max(0.5, Math.hypot(dx, dz) + radOff.value());
    p.x = c.x + Math.sin(a) * r;
    p.z = c.z + Math.cos(a) * r;
    p.y = desired.pos.y + riseOff.value();
  }

  /**
   * Safety net for flights: the view never turns faster than CAM.flight.maxTurnDeg per second,
   * whatever the disc does. Other shots turn as their blends say.
   */
  function limitTurn(dt: number): void {
    tmp.subVectors(out.look, out.pos);
    const dist = tmp.length();
    if (dist < 1e-6) return;
    tmp.divideScalar(dist);
    const maxA = degToRad(CAM.flight.maxTurnDeg) * dt;
    const angle = viewDir.angleTo(tmp);
    if (dt > 0 && angle > maxA && angle < Math.PI - 1e-4) {
      // Rotate the last direction toward the wanted one by the most allowed this frame.
      tmp2.copy(tmp).addScaledVector(viewDir, -viewDir.dot(tmp)).normalize();
      viewDir.multiplyScalar(Math.cos(maxA)).addScaledVector(tmp2, Math.sin(maxA)).normalize();
      out.look.copy(out.pos).addScaledVector(viewDir, dist);
    } else {
      viewDir.copy(tmp);
    }
  }

  function clearBlend(): void {
    posOff.clear();
    lookOff.clear();
    fovOff.clear();
    headOff.clear();
    angOff.clear();
    radOff.clear();
    riseOff.clear();
    around = false;
  }

  function applyToCamera(dt: number): void {
    // Up hint: world up, except when looking nearly straight down, where the shot's heading
    // decides which way is up on screen. The horizon stays level otherwise.
    tmp.subVectors(out.look, out.pos);
    const len = tmp.length();
    if (len < 1e-4) tmp.set(0, 0, -1);
    else tmp.divideScalar(len);
    const down = -tmp.y;
    const s = down <= 0.9 ? 0 : down >= 0.995 ? 1 : (down - 0.9) / 0.095;
    const hd = headingToDir(out.heading);
    hint.set(hd.x * s, 1 - s, hd.z * s).normalize();
    if (Math.abs(hint.dot(tmp)) > 0.9999) hint.set(hd.x, 0, hd.z);
    m4.lookAt(out.pos, tmp2.copy(out.pos).add(tmp), hint);
    q.setFromRotationMatrix(m4);
    camera.position.copy(out.pos);

    // Shake: small rotations from a few incommensurate sines; amplitude falls off fast.
    shakeAmp *= Math.exp(-dt * CAM.shake.decay);
    if (shakeAmp < 1e-3) shakeAmp = 0;
    if (shakeAmp > 0 && shakeAllowed()) {
      const a = shakeAmp * shakeAmp;
      const T = time;
      const yaw = degToRad(CAM.shake.yawDeg) * a * (Math.sin(T * 71.3) * 0.6 + Math.sin(T * 113.9 + 1.3) * 0.4);
      const pitch = degToRad(CAM.shake.pitchDeg) * a * (Math.sin(T * 83.1 + 0.7) * 0.6 + Math.sin(T * 131.7 + 2.1) * 0.4);
      const roll = degToRad(CAM.shake.rollDeg) * a * Math.sin(T * 97.3 + 0.4);
      qs.setFromAxisAngle(eulerAxis.set(0, 1, 0), yaw);
      q.multiply(qs);
      qs.setFromAxisAngle(eulerAxis.set(1, 0, 0), pitch);
      q.multiply(qs);
      qs.setFromAxisAngle(eulerAxis.set(0, 0, 1), roll);
      q.multiply(qs);
      camera.position.addScaledVector(UP, CAM.shake.pos * a * Math.sin(T * 61.7 + 0.2));
    }
    camera.quaternion.copy(q);

    let changed = false;
    const fov = Math.min(100, Math.max(10, out.fov));
    if (Math.abs(camera.fov - fov) > 1e-4) {
      camera.fov = fov;
      changed = true;
    }
    // A high camera gets a far near plane for depth precision; one near the ground keeps it close.
    const hag = st.world ? out.pos.y - floorAt(st.world, out.pos.x, out.pos.z) : out.pos.y;
    const near = Math.min(5, Math.max(0.1, hag * 0.02));
    if (Math.abs(camera.near - near) > 1e-3) {
      camera.near = near;
      changed = true;
    }
    if (camera.far < 4000) {
      camera.far = 4000;
      changed = true;
    }
    if (changed) camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  function shakeAllowed(): boolean {
    return cfg.cameraShake !== false && !reducedMotion();
  }

  const director: AceCameraDirector = {
    setHole(world: HoleWorld) {
      st.world = world;
      st.plan = buildHolePlan(world);
      registerWorld(gr, world);
    },

    set(shot: CameraShot) {
      wanted = shot;
    },

    cut() {
      cutPending = true;
    },

    shake(intensity: number) {
      if (!shakeAllowed() || !(intensity > 0)) return;
      shakeAmp = Math.min(1.5, shakeAmp + Math.min(1, intensity));
    },

    update(dt: number) {
      const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;
      time += step;
      st.aspect = camera.aspect;
      posOff.advance(step);
      lookOff.advance(step);
      fovOff.advance(step);
      headOff.advance(step);
      angOff.advance(step);
      radOff.advance(step);
      riseOff.advance(step);
      if (!wanted) {
        applyToCamera(step);
        return;
      }
      const shot = wanted;
      const kindChanged = !active || !sameKindData(active, shot);
      computeDesired(shot, step, kindChanged, kindChanged || first || cutPending);
      if (!isFinitePose(desired)) {
        copyPose(prevOut, desired);
      }

      const orbit = shot.kind === 'hold' || shot.kind === 'orbit';
      const change = kindChanged || (shot.kind !== 'flyover' && shot.kind !== 'flight' && jumped());
      let asked = -1;
      if (change && nextBlend !== null) {
        asked = nextBlend;
        nextBlend = null;
        if (asked <= 0) cutPending = true;
      }
      if (first || cutPending) {
        clearBlend();
        outVel.set(0, 0, 0);
        lookVel.set(0, 0, 0);
      } else if (asked > 0) {
        startBlend(asked, step, orbit);
      } else if (kindChanged) {
        startBlend(blendTime(active!.kind, shot.kind), step, orbit);
      } else if (change) {
        startBlend(CAM.blend.jump, step, orbit);
      }
      const wasReset = first || cutPending;
      first = false;
      cutPending = false;
      active = shot;
      copyPose(desired, prevDesired);
      hasPrevDesired = true;

      copyPose(desired, out);
      if (around) applyAround(out.pos);
      out.pos.add(posOff.value(tmp));
      out.look.add(lookOff.value(tmp));
      out.fov += fovOff.value();
      out.heading += headOff.value();
      if (st.world) constrainFinal(st.world, out.pos, desired.hasSubject ? desired.subject : null);
      limitTurn(shot.kind === 'flight' && !wasReset ? step : 0);

      if (step > 0 && !wasReset) {
        // A backward difference lags half a step; extrapolate with the previous one so the
        // estimate belongs to now and blends start the same at any frame rate.
        tmp.subVectors(out.pos, prevOut.pos).divideScalar(step);
        outVel.copy(tmp).multiplyScalar(1.5).addScaledVector(lastVel, -0.5);
        lastVel.copy(tmp);
        tmp.subVectors(out.look, prevOut.look).divideScalar(step);
        lookVel.copy(tmp).multiplyScalar(1.5).addScaledVector(lastLookVel, -0.5);
        lastLookVel.copy(tmp);
      } else if (wasReset) {
        lastVel.set(0, 0, 0);
        lastLookVel.set(0, 0, 0);
      }
      copyPose(out, prevOut);
      applyToCamera(step);
    },

    setSettings(s: Settings) {
      cfg = s;
      if (!shakeAllowed()) shakeAmp = 0;
    },

    setAimSide(side: 1 | -1) {
      st.aimSide = side;
    },

    orbitFrom(heading: number, frameDeg = 0) {
      if (!Number.isFinite(heading)) return;
      orbitStart = heading;
      orbitStartFrame = Number.isFinite(frameDeg) ? degToRad(frameDeg) : 0;
    },

    blendNext(seconds: number) {
      nextBlend = Number.isFinite(seconds) ? Math.max(0, seconds) : null;
    },

    pose(): CameraPoseInfo {
      return {
        position: { x: out.pos.x, y: out.pos.y, z: out.pos.z },
        target: { x: out.look.x, y: out.look.y, z: out.look.z },
        fov: out.fov,
        shot: active?.kind ?? null,
        blending: posOff.active() || lookOff.active() || around,
        clutter: { yaw: (dodge.yaw * 180) / Math.PI, elev: (dodge.elev * 180) / Math.PI, scale: dodge.scale, cost: dodge.baseCost },
      };
    },

    world: () => st.world,
    shakeLevel: () => (shakeAllowed() ? shakeAmp : 0),
  };
  return director;
}

function isFinitePose(p: Pose): boolean {
  return Number.isFinite(p.pos.x + p.pos.y + p.pos.z + p.look.x + p.look.y + p.look.z + p.fov + p.heading);
}
