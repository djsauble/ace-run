/**
 * The camera director (DESIGN §13). Each frame the caller sets the wanted shot; the director turns
 * it into a pose, keeps it out of the ground and the trees, blends shot changes by
 * inertialization, adds shake, and writes the result into gr.camera.
 */
import { Matrix4, Quaternion, Vector3, type PerspectiveCamera } from 'three';
import { angleDiff, degToRad, dirToHeading, headingToDir } from '../../core/math';
import type { CameraDirector, CameraShot, GameRenderer, HoleWorld, Settings, WallBox } from '../../core/types';
import { registerWorld } from '../fx/registry';
import { approach, ScalarOffset, SignedOffset, VecOffset } from './blend';
import { CAM } from './config';
import { constrainDesired, constrainFinal, floorAt, foliageFraction, trunkSightFraction } from './constrain';
import { ClutterDodge, type AimFrame, type DodgeProfile, type WallView } from './dodge';
import { discAt, flightPlan, sampleAt } from './flightPlan';
import { buildHolePlan } from './holePlan';
import {
  aimPose, copyPose, flightPose, flyoverPose, holdPose, makePose, mapPose, orbitPose, targetPose,
  type Pose, type ShotState,
} from './shots';
import { aimLinePoints, clearRunUp, LieView, SIGHT_DISC, SIGHT_LIE, SIGHT_REAL, wallHides, wallsGap, type LieWalls } from './walls';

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
  const linePts: Vector3[] = [new Vector3()];
  const lineSoftPts: Vector3[] = [];
  const linePool = new Vector3();
  const bodyPts: [Vector3, Vector3] = [new Vector3(), new Vector3()];
  const wallPool: Vector3[] = Array.from({ length: 24 }, () => new Vector3());
  const wallPts: Vector3[] = [];
  const wallSoft: Vector3[] = [];
  const wallView: WallView = { points: wallPts, soft: wallSoft, softWeight: CAM.walls.far.weight, sight: SIGHT_REAL, source: null, lensMargin: CAM.walls.lensMargin, cover: true };
  const wallScratch: WallBox[] = [];
  const blendWalls: WallBox[] = [];
  const lieView = new LieView();
  const aheadArr = new Float32Array(3);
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
    // Never look at a point inside the ground. A putt's pitch frames the golfer's feet and the
    // chains, so its look point (aim, and the flight that keeps that view) only gives the direction.
    const putt = (shot.kind === 'aim' || shot.kind === 'flight') && shot.putt;
    if (st.world && !putt) {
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
        const stance = shot.putt ? 0.5 : CAM.aim.stanceBack;
        // A wall behind the lie cuts the run-up short.
        // The walls as the golfer stands among them: whole, but for a doorway they stand in.
        const lw = world.walls.length ? lieView.at(world, shot.lie.x, shot.lie.y + 1, shot.lie.z) : null;
        const runUp = lw ? clearRunUp(world, shot.lie.x, shot.lie.y, shot.lie.z, d.x, d.z, stance, lw) : stance;
        let k = 0;
        // Clamp only where a wall cuts the run-up: elsewhere these points are what they always were.
        const cut = runUp < stance;
        for (const b of shot.putt ? [0.5, 0] : [CAM.aim.stanceBack, 0.9, 0]) {
          const back = cut ? Math.min(b, runUp) : b;
          for (const h of [0.2, 1.0, 1.8]) {
            pointList.push(points[k++].set(shot.lie.x - d.x * back + bx, shot.lie.y + h, shot.lie.z - d.z * back + bz));
          }
        }
        // The whole motion must stay framed: feet to raised hand, the reach-back across the body.
        k = 0;
        const rx = -d.z * st.aimSide, rz = d.x * st.aimSide;
        for (const b of [stance, 0.9, 0]) {
          const back = cut ? Math.min(b, runUp) : b;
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
        const back = Math.min(stance, runUp);
        aimPivot.set(shot.lie.x - d.x * back + bx, shot.lie.y + 0.3, shot.lie.z - d.z * back + bz);
        const walls = lw ? aimWalls(world, lw, shot.lie, d.x, d.z, bx, bz, back, shot.putt) : undefined;
        if (walls) {
          // Round a wall the view still looks down the line: its first stretch, or the basket on a putt.
          const ly = shot.lie.y + CAM.walls.line.height;
          lineSoftPts.length = 0;
          linePts.length = 1;
          if (shot.putt) {
            // The putt's line runs to the chains, as far out as the view aims.
            const P = CAM.putt;
            const bd = Math.min(P.maxDist, Math.max(P.minDist, Math.hypot(world.basket.x - shot.lie.x, world.basket.z - shot.lie.z)));
            linePts[0].set(shot.lie.x + d.x * P.minDist, ly, shot.lie.z + d.z * P.minDist);
            linePts.push(linePool.set(shot.lie.x + d.x * bd, world.basket.y + P.chainsY, shot.lie.z + d.z * bd));
          } else {
            linePts[0].set(shot.lie.x + d.x * CAM.walls.line.length, ly, shot.lie.z + d.z * CAM.walls.line.length);
            lineSoftPts.push(linePool.set(shot.lie.x + d.x * CAM.walls.far.length, ly, shot.lie.z + d.z * CAM.walls.far.length));
          }
          // And where the view aims down it.
          lineSoftPts.push(aimFrame.far);
          aimFrame.line = linePts;
          aimFrame.lineSoft = lineSoftPts;
          bodyPts[0].set(shot.lie.x - d.x * back + bx, shot.lie.y, shot.lie.z - d.z * back + bz);
          bodyPts[1].set(shot.lie.x + bx, shot.lie.y, shot.lie.z + bz);
          aimFrame.body = bodyPts;
        } else {
          aimFrame.line = undefined;
          aimFrame.lineSoft = undefined;
          aimFrame.body = undefined;
        }
        dodge.choose(world, aimView, pointList, walls ? CAM.walls.aim : C.aim, st.aspect, dt, snap, aimFrame, aimPivot, walls);
        dodge.apply(world, desired);
        if (dodge.cut) cutPending = true;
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
    let walls: WallView | undefined;
    if (world.walls.length && world.wallsNear(subj.x, subj.z, view.pos.distanceTo(subj) + CAM.walls.reach, wallScratch).length) {
      const W = CAM.walls;
      profile = shot.kind === 'target' ? W.target : shot.kind === 'flight' ? W.flight : shot.kind === 'orbit' ? W.orbit : W.hold;
      wallPts.length = 0;
      for (const p of pointList) wallPts.push(p);
      wallSoft.length = 0;
      if (shot.kind === 'flight') {
        // The disc itself, not the smoothed track the camera follows, which trails it round a corner;
        // and where it will be in a moment, so the camera moves before a wall comes between, if it can.
        const plan = flightPlan(shot.result, world);
        wallPts.push(discAt(plan, shot.t, wallPool[0]));
        sampleAt(plan.track, 3, plan, shot.t + CAM.walls.lookAhead, aheadArr);
        wallSoft.push(wallPool[1].set(aheadArr[0], aheadArr[1], aheadArr[2]));
      }
      wallView.softWeight = CAM.walls.lookAheadWeight;
      // A hold is the lie's view after the throw (the golfer's reaction, the disc at rest): it goes
      // round a high wall as the aim does. The rest follow the disc over walls at their real heights.
      wallView.sight = shot.kind === 'hold' ? SIGHT_LIE : shot.kind === 'flight' ? SIGHT_DISC : SIGHT_REAL;
      wallView.source = shot.kind === 'hold' ? lieView.at(world, subj.x, subj.y + 0.1, subj.z) : null;
      // A moving camera may pass close by a wall, as through a gateway; a held one keeps its distance.
      wallView.lensMargin = shot.kind === 'hold' ? CAM.walls.lensMargin : 0;
      wallView.cover = shot.kind === 'hold';
      walls = wallView;
    }
    dodge.choose(world, view, pointList, profile, st.aspect, dt, snap, undefined, undefined, walls);
    dodge.apply(world, desired);
    if (dodge.cut) cutPending = true;
  }

  /**
   * What walls must leave in sight at the lie: the golfer, from the hips up along the run-up and
   * from the knees up where they stand, the release, and the first stretch of the aim line.
   * Undefined with no wall near, so the search stays as it was.
   */
  function aimWalls(
    world: HoleWorld, lw: LieWalls, lie: { x: number; y: number; z: number }, dx: number, dz: number, bx: number, bz: number, back: number, putt: boolean,
  ): WallView | undefined {
    const reach = aimView.pos.distanceTo(aimPivot) + CAM.walls.reach;
    if (!lw.wallsNear(aimPivot.x, aimPivot.z, reach, wallScratch).length) return undefined;
    wallPts.length = 0;
    wallSoft.length = 0;
    let k = 0;
    for (const h of LIE_HEIGHTS) k = addWallPoint(lie.x + bx, lie.y + h, lie.z + bz, k, wallPts);
    k = addWallPoint(lie.x, lie.y + CAM.walls.line.height, lie.z, k, wallPts);
    // The start of the run-up, and its middle on a drive. A golfer standing in a doorway runs up
    // from one side of the wall and throws to the other, and no view sees both: the golfer where
    // they stand and the line come first.
    const runTo = lw instanceof LieView ? wallSoft : wallPts;
    for (let i = 0; i < (putt ? 1 : 2); i++) {
      const b = i === 0 ? back : Math.min(0.9, back);
      if (b <= 0.05) continue;
      for (const h of RUN_HEIGHTS) k = addWallPoint(lie.x - dx * b + bx, lie.y + h, lie.z - dz * b + bz, k, runTo);
    }
    const L = CAM.walls.line, F = CAM.walls.far;
    k = aimLinePoints(world, lw, lie.x, lie.y, lie.z, dx, dz, 0, L.length, L.steps, wallPool, k, wallPts);
    aimLinePoints(world, lw, lie.x, lie.y, lie.z, dx, dz, L.length, F.length, F.steps, wallPool, k, wallSoft);
    wallView.softWeight = F.weight;
    wallView.sight = SIGHT_LIE;
    wallView.source = lw;
    wallView.lensMargin = CAM.walls.lensMargin;
    wallView.cover = true;
    return wallView;
  }

  /** Adds a point walls must not hide, unless it is inside one (a lie hard by a wall), where no view could show it. */
  function addWallPoint(x: number, y: number, z: number, k: number, to: Vector3[]): number {
    if (k >= wallPool.length || wallsGap(wallScratch, x, y, z) <= 0.05) return k;
    to.push(wallPool[k].set(x, y, z));
    return k + 1;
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

  /**
   * True when walls would hide the subject from the lens for longer than CAM.walls.blendHiddenS
   * along the blend just started, the new shot's pose held as it is now.
   */
  function blendHidden(dur: number): boolean {
    const c = desired.subject!;
    const W = CAM.walls;
    // Where the blend starts: the camera as it was, carried on a step.
    const reach = Math.max(prevOut.pos.distanceTo(c), desired.pos.distanceTo(c)) + 2;
    st.world!.wallsNear(c.x, c.z, reach, blendWalls);
    if (blendWalls.length === 0) return false;
    const dx = desired.pos.x - c.x, dz = desired.pos.z - c.z;
    const a0 = Math.atan2(dx, dz), r0 = Math.hypot(dx, dz);
    let run = 0;
    for (let t = 0; t <= dur + 1e-6; t += W.blendStepS) {
      if (around) {
        const a = a0 + angOff.valueAt(t);
        const r = Math.max(0.5, r0 + radOff.valueAt(t));
        tmp.set(c.x + Math.sin(a) * r, desired.pos.y + riseOff.valueAt(t), c.z + Math.cos(a) * r);
      } else {
        posOff.valueAt(t, tmp).add(desired.pos);
      }
      if (wallHides(blendWalls, tmp, c.x, c.y, c.z, SIGHT_DISC)) {
        run += W.blendStepS;
        if (run > W.blendHiddenS) return true;
      } else {
        run = 0;
      }
    }
    return false;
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
      if (!first && !cutPending && change) {
        const dur = asked > 0 ? asked : kindChanged ? blendTime(active!.kind, shot.kind) : CAM.blend.jump;
        startBlend(dur, step, orbit);
        // A change of shot whose blend would leave a wall between the lens and what the new shot
        // shows is cut instead. Within a shot the dodge already decides between easing and cutting.
        if ((kindChanged || asked > 0) && st.world && st.world.walls.length && desired.hasSubject && shot.kind !== 'map' && shot.kind !== 'flyover' && blendHidden(dur)) {
          cutPending = true;
        }
      }
      if (first || cutPending) {
        clearBlend();
        outVel.set(0, 0, 0);
        lookVel.set(0, 0, 0);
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

/** Heights over the lie walls must leave in sight where the golfer stands, and along the run-up (m). */
const LIE_HEIGHTS = [0.7, 1.2, 1.8] as const;
const RUN_HEIGHTS = [1.2, 1.8] as const;

function isFinitePose(p: Pose): boolean {
  return Number.isFinite(p.pos.x + p.pos.y + p.pos.z + p.look.x + p.look.y + p.look.z + p.fov + p.heading);
}
