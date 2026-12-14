/**
 * Disc flight simulator (DESIGN §5). Fixed 1 ms steps. Linear state is position and velocity;
 * rotational state is the orientation quaternion and the world-frame angular momentum L, from
 * which ω is derived each step. That form stays stable at 1300 rpm, where explicit Euler on body
 * rates does not. Deterministic: all randomness comes from forks of createRng(opts.seed).
 */
import { GRAVITY } from '../core/constants';
import { degToRad } from '../core/math';
import { createRng } from '../core/rng';
import type {
  DiscDef, FlightEvent, HoleWorld, Quat, ReleaseState, SimOptions, SurfaceType, ThrowResult, Vec3, WindField,
} from '../core/types';
import { aeroCoeffs, aeroStep, createAeroOut } from './aero';
import { createBasketCollider } from './basket';
import { CourseColliders, DiscBody, intensityFor, type BodyCollider, type FlightEmitter } from './colliders';
import { createContactInfo, GroundSolver } from './ground';

/** Step length (s). */
export const SIM_DT = 0.001;
/** Wind changes slowly; sampling it every few steps saves time in previews. */
const WIND_EVERY = 4;
/** A disc is at rest after it stays slow and settled this long (s). */
const REST_HOLD = 0.3;
const REST_SPEED = 0.2;
const REST_SPIN = 2.5;
const WATER_REST_SPEED = 0.35;
/** Time off the ground (s) before the next touch counts as a new landing. */
const AIRBORNE_GAP = 0.08;
/** A liftoff is a skip once the disc has flown this far (m) without touching. */
const SKIP_MIN_M = 3;
/** Edge roll: tilt past this flatness (|n·N|), for this long, emits 'roll'. */
const EDGE_FLATNESS = 0.6;
const ROLL_EVENT_S = 0.5;
/** A pivot on the rim is not a roll: it must also cover this much ground (m). */
const ROLL_EVENT_M = 3;

/* ───────────────────────────── Release helper ───────────────────────────── */

/** A release described the way a thrower thinks of it. Angles follow DESIGN §2. */
export interface ReleaseAngles {
  position: Vec3;
  /** m/s. */
  speed: number;
  /** rad. direction = (sin h, 0, −cos h). */
  heading: number;
  /** Positive banks toward the fade side. */
  hyzerDeg: number;
  /** Velocity angle above level. */
  launchDeg: number;
  /** Disc pitch relative to the velocity. Negative is nose down. */
  noseDeg: number;
  /** Rim speed over forward speed. */
  spinRatio: number;
  spinSign: 1 | -1;
  /** Extra off-axis angular velocity, world (rad/s). */
  wobble?: Vec3;
}

/**
 * Build a ReleaseState from thrower angles. Orientation is yaw(heading) · pitch(launch + nose) ·
 * roll(bank about the disc's chord); bank toward the right is spinSign × hyzer. Spin is
 * spinSign × spinRatio × speed / radius about the disc normal.
 */
export function releaseFromAngles(disc: DiscDef, a: ReleaseAngles): ReleaseState {
  const h = a.heading;
  const launch = degToRad(a.launchDeg);
  const pitch = launch + degToRad(a.noseDeg);
  const bankRight = a.spinSign * degToRad(a.hyzerDeg);
  // yaw: about +Y by −h. pitch: about +X. roll: about −Z (the forward chord before yaw and pitch).
  const qy: Quat = { x: 0, y: Math.sin(-h / 2), z: 0, w: Math.cos(-h / 2) };
  const qp: Quat = { x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) };
  const qr: Quat = { x: 0, y: 0, z: -Math.sin(bankRight / 2), w: Math.cos(bankRight / 2) };
  const q = mul(qy, mul(qp, qr));
  const fx = Math.sin(h);
  const fz = -Math.cos(h);
  const cl = Math.cos(launch);
  const velocity = { x: a.speed * cl * fx, y: a.speed * Math.sin(launch), z: a.speed * cl * fz };
  const n = {
    x: 2 * (q.x * q.y - q.w * q.z),
    y: 1 - 2 * (q.x * q.x + q.z * q.z),
    z: 2 * (q.y * q.z + q.w * q.x),
  };
  const w = (a.spinSign * a.spinRatio * a.speed) / (disc.diameterM / 2);
  const wob = a.wobble ?? { x: 0, y: 0, z: 0 };
  return {
    position: { ...a.position },
    velocity,
    orientation: q,
    angularVelocity: { x: w * n.x + wob.x, y: w * n.y + wob.y, z: w * n.z + wob.z },
    spinSign: a.spinSign,
  };
}

function mul(a: Quat, b: Quat): Quat {
  return {
    x: a.x * b.w + a.w * b.x + a.y * b.z - a.z * b.y,
    y: a.y * b.w + a.w * b.y + a.z * b.x - a.x * b.z,
    z: a.z * b.w + a.w * b.z + a.x * b.y - a.y * b.x,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/* ───────────────────────────── Simulation ───────────────────────────── */

export function simulateThrow(world: HoleWorld, wind: WindField, disc: DiscDef, release: ReleaseState, opts?: SimOptions): ThrowResult {
  const basket = createBasketCollider(world) as BodyCollider | null | undefined;
  return simulateThrowWith(world, wind, disc, release, opts, basket ? [basket] : NO_COLLIDERS);
}

const NO_COLLIDERS: readonly BodyCollider[] = [];

/**
 * simulateThrow with explicit extra colliders (the basket, or none). Each collider runs every
 * step after ground and course contact; see BodyCollider.
 */
export function simulateThrowWith(
  world: HoleWorld,
  wind: WindField,
  disc: DiscDef,
  release: ReleaseState,
  opts: SimOptions | undefined,
  extraColliders: readonly BodyCollider[],
): ThrowResult {
  const seed = opts?.seed ?? 0;
  const maxTime = opts?.maxTime ?? 30;
  const ideal = opts?.ideal ?? false;
  const stopAtGround = opts?.stopAtGround ?? false;
  const sampleHz = Math.max(1, opts?.sampleHz ?? 120);
  const dt = SIM_DT;
  const g = GRAVITY;

  const rng = createRng(seed);
  const hasWalls = (world.walls?.length ?? 0) > 0;
  const course = new CourseColliders(world, ideal, rng.fork('trunk'), rng.fork('canopy'), hasWalls ? rng.fork('wall') : undefined);
  const extraRng = rng.fork('extra');
  const groundRng = rng.fork('ground');
  const extras = extraColliders;
  for (let i = 0; i < extras.length; i++) extras[i].reset?.();

  const body = DiscBody.fromDisc(disc);
  const coeffs = aeroCoeffs(disc);
  const aero = createAeroOut();
  const ground = new GroundSolver(world);
  const contact = createContactInfo();
  const windV: Vec3 = { x: 0, y: 0, z: 0 };

  const p = body.pos;
  const v = body.vel;
  const q = body.q;
  const L = body.L;
  p.x = release.position.x; p.y = release.position.y; p.z = release.position.z;
  v.x = release.velocity.x; v.y = release.velocity.y; v.z = release.velocity.z;
  const ql = Math.hypot(release.orientation.x, release.orientation.y, release.orientation.z, release.orientation.w) || 1;
  q.x = release.orientation.x / ql; q.y = release.orientation.y / ql; q.z = release.orientation.z / ql; q.w = release.orientation.w / ql;
  body.sync();
  body.setAngularVelocity(release.angularVelocity.x, release.angularVelocity.y, release.angularVelocity.z);
  course.begin(body);

  const releaseSpeed = body.speed();
  const spinRpm = (Math.abs(body.spin()) * 60) / (2 * Math.PI);

  /* Events. */
  const events: FlightEvent[] = [];
  let t = 0;
  const emit: FlightEmitter = (type, intensity, surface, treeId, wallId) => {
    const ev: FlightEvent = {
      type,
      t,
      position: { x: p.x, y: p.y, z: p.z },
      speed: body.speed(),
      intensity: intensity < 0 ? 0 : intensity > 1 ? 1 : intensity,
    };
    if (surface !== undefined) ev.surface = surface;
    if (treeId !== undefined) ev.treeId = treeId;
    if (wallId !== undefined) ev.wallId = wallId;
    events.push(ev);
  };
  emit('release', intensityFor(releaseSpeed));

  // A wall across the hand's path is struck at once, so the flight starts on the lie's side of it.
  if (hasWalls && release.from) course.sweepRelease(body, release.from, emit);

  const x0 = p.x, y0 = p.y, z0 = p.z;

  /* Samples, grown as needed. */
  let cap = Math.ceil(Math.min(maxTime, 12) * sampleHz) + 4;
  let buf = new Float32Array(cap * 7);
  let count = 0;
  const push = (px: number, py: number, pz: number, qx: number, qy: number, qz: number, qw: number) => {
    if (count >= cap) {
      cap *= 2;
      const nb = new Float32Array(cap * 7);
      nb.set(buf);
      buf = nb;
    }
    const o = count * 7;
    buf[o] = px; buf[o + 1] = py; buf[o + 2] = pz;
    buf[o + 3] = qx; buf[o + 4] = qy; buf[o + 5] = qz; buf[o + 6] = qw;
    count++;
  };
  push(p.x, p.y, p.z, q.x, q.y, q.z, q.w);
  let nextSample = 1;
  let nextSampleT = 1 / sampleHz;

  let apexY = y0;
  let apexDone = false;
  let firstGroundT = -1;
  let firstX = x0, firstZ = z0;
  let lastTouchT = -1;
  let liftX = 0, liftZ = 0;
  let pendingSkip = false;
  let rollTime = 0;
  let rollDist = 0;
  let rollDone = false;
  let restTimer = 0;
  let inBasket = false;
  let stoppedAtGround = false;
  let step = 0;
  let prevVy = v.y;

  // Previous step's pose, for interpolating samples.
  let ppx = p.x, ppy = p.y, ppz = p.z, pqx = q.x, pqy = q.y, pqz = q.z, pqw = q.w;

  const maxSteps = Math.ceil(maxTime / dt);
  while (step < maxSteps) {
    ppx = p.x; ppy = p.y; ppz = p.z; pqx = q.x; pqy = q.y; pqz = q.z; pqw = q.w;
    if (step % WIND_EVERY === 0) wind.sample(p.x, p.y, p.z, t, windV);
    step++;
    t = step * dt;

    /* Forces. */
    const wet = course.inWater;
    let ax = 0, ay = -g, az = 0;
    let tx = 0, ty = 0, tz = 0;
    if (!wet) {
      aeroStep(coeffs, body, windV, aero);
      ax += aero.fx * body.invMass;
      ay += aero.fy * body.invMass;
      az += aero.fz * body.invMass;
      tx = aero.tx; ty = aero.ty; tz = aero.tz;
    }
    v.x += ax * dt; v.y += ay * dt; v.z += az * dt;
    if (wet) CourseColliders.applyWater(body, dt, g);
    p.x += v.x * dt; p.y += v.y * dt; p.z += v.z * dt;
    L.x += tx * dt; L.y += ty * dt; L.z += tz * dt;
    body.syncOmega();

    rotateFree(body, dt);

    /* Ground. */
    const gy = world.heightAt(p.x, p.z);
    const touching = ground.solve(body, gy, dt, g, groundRng, contact);

    /* Trees, rocks, walls, water. */
    course.step(body, dt, emit);

    /* Extra colliders: the basket. */
    for (let i = 0; i < extras.length; i++) {
      if (extras[i].step(body, dt, t, extraRng, emit)) inBasket = true;
    }
    if (inBasket) break;

    /* Bookkeeping and events. */
    if (p.y - y0 > apexY - y0) apexY = p.y;
    if (!apexDone && firstGroundT < 0 && prevVy > 0 && v.y <= 0) {
      apexDone = true;
      emit('apex', 0);
    }
    prevVy = v.y;

    const speed = body.speed();
    if (touching) {
      if (firstGroundT < 0) {
        firstGroundT = t;
        firstX = p.x; firstZ = p.z;
        emit('ground', groundIntensity(contact.impactSpeed, speed), contact.surface);
        if (stopAtGround) { stoppedAtGround = true; break; }
      } else if (t - lastTouchT > AIRBORNE_GAP) {
        emit('ground', groundIntensity(contact.impactSpeed, speed), contact.surface);
      }
      lastTouchT = t;
      liftX = p.x; liftZ = p.z;
      pendingSkip = true;
      // Edge roll: on the rim, moving, not skidding much, and getting somewhere.
      if (contact.flatness < EDGE_FLATNESS && speed > 1 && contact.slip < 1.5) {
        rollTime += dt;
        rollDist += speed * dt;
        if (!rollDone && rollTime >= ROLL_EVENT_S && rollDist >= ROLL_EVENT_M) {
          rollDone = true;
          emit('roll', intensityFor(speed * 2), contact.surface);
        }
      } else if (contact.flatness > 0.8) {
        rollTime = 0;
        rollDist = 0;
      }
    } else if (pendingSkip && !course.inWater) {
      const hx = p.x - liftX, hz = p.z - liftZ;
      if (hx * hx + hz * hz >= SKIP_MIN_M * SKIP_MIN_M) {
        pendingSkip = false;
        rollTime = 0;
        rollDist = 0;
        emit('skip', intensityFor(speed), surfaceUnder(world, p));
      }
    }

    if (course.enteredWater && firstGroundT < 0) {
      firstGroundT = t;
      firstX = p.x; firstZ = p.z;
      if (stopAtGround) { stoppedAtGround = true; break; }
    }

    /* Rest. Anything slow and still for long enough is held by something: ground, rock, or a
       basket's band. A falling disc cannot stay this slow for REST_HOLD. */
    let settled = false;
    if (course.inWater) {
      settled = speed < WATER_REST_SPEED;
    } else if (speed < REST_SPEED) {
      const om = body.omega;
      settled = om.x * om.x + om.y * om.y + om.z * om.z < REST_SPIN * REST_SPIN;
    }
    restTimer = settled ? restTimer + dt : 0;

    /* Samples. */
    while (nextSampleT <= t + 1e-9) {
      const f = (nextSampleT - (t - dt)) / dt;
      pushInterp(ppx, ppy, ppz, pqx, pqy, pqz, pqw, p, q, f, push);
      nextSample++;
      nextSampleT = nextSample / sampleHz;
    }

    if (restTimer >= REST_HOLD) break;
  }

  // Rest pose: never under the ground, nor inside, on, or under a wall.
  if (!inBasket) course.clearOfWalls(body);
  if (!inBasket && !course.inWater) settleOnGround(body, world);
  push(p.x, p.y, p.z, q.x, q.y, q.z, q.w);

  const restSurface: SurfaceType = course.enteredWater && course.inWater ? 'water' : world.surfaceAt(p.x, p.z);
  if (!stoppedAtGround) emit('rest', 0, restSurface);

  const total = Math.hypot(p.x - x0, p.z - z0);
  const landed = firstGroundT >= 0;
  const samples = buf.slice(0, count * 7);
  return {
    sampleHz,
    count,
    samples,
    events,
    firstGround: landed ? Math.min(count - 1, Math.round(firstGroundT * sampleHz)) : -1,
    rest: {
      position: { x: p.x, y: p.y, z: p.z },
      orientation: { x: q.x, y: q.y, z: q.z, w: q.w },
      surface: restSurface,
      inBasket,
      inWater: course.enteredWater && course.inWater,
    },
    stats: {
      releaseSpeed,
      spinRpm,
      carry: landed ? Math.hypot(firstX - x0, firstZ - z0) : total,
      total,
      apex: apexY - y0,
      airTime: landed ? firstGroundT : t,
      totalTime: t,
    },
  };
}

/**
 * Advance the orientation by dt with L held fixed. ω = L/Ixx + (1/Izz − 1/Ixx)(L·n)n splits into a
 * precession about L at |L|/Ixx and a spin about n. Applying the two as exact axis-angle rotations
 * is the closed-form torque-free motion of an axisymmetric body, so nutation neither grows nor
 * decays numerically. A single rotation about the step's starting ω drifts and blows up within a
 * second or two at drive spin rates.
 */
function rotateFree(body: DiscBody, dt: number): void {
  const L = body.L;
  const n = body.n;
  const q = body.q;
  const Lm = Math.sqrt(L.x * L.x + L.y * L.y + L.z * L.z);
  if (Lm < 1e-12) return;
  // Spin about n first (it leaves n alone), then precession about L.
  const spin = (L.x * n.x + L.y * n.y + L.z * n.z) * (body.invIzz - body.invIxx) * dt * 0.5;
  const ss = Math.sin(spin), sc = Math.cos(spin);
  const ax = n.x * ss, ay = n.y * ss, az = n.z * ss, aw = sc;
  const pre = Lm * body.invIxx * dt * 0.5;
  const ps = Math.sin(pre) / Lm, pc = Math.cos(pre);
  const bx = L.x * ps, by = L.y * ps, bz = L.z * ps, bw = pc;
  // d = b · a
  const dx = bx * aw + bw * ax + by * az - bz * ay;
  const dy = by * aw + bw * ay + bz * ax - bx * az;
  const dz = bz * aw + bw * az + bx * ay - by * ax;
  const dw = bw * aw - bx * ax - by * ay - bz * az;
  // q = d · q
  const nx = dw * q.x + dx * q.w + dy * q.z - dz * q.y;
  const ny = dw * q.y + dy * q.w + dz * q.x - dx * q.z;
  const nz = dw * q.z + dz * q.w + dx * q.y - dy * q.x;
  const nw = dw * q.w - dx * q.x - dy * q.y - dz * q.z;
  const il = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
  q.x = nx * il; q.y = ny * il; q.z = nz * il; q.w = nw * il;
  body.sync();
}

function groundIntensity(impact: number, speed: number): number {
  return intensityFor(0.5 * speed + 2.5 * impact);
}

function surfaceUnder(world: HoleWorld, p: Vec3): SurfaceType {
  return world.surfaceAt(p.x, p.z);
}

function pushInterp(
  ax: number, ay: number, az: number, aqx: number, aqy: number, aqz: number, aqw: number,
  p: Vec3, q: Quat, f: number,
  push: (px: number, py: number, pz: number, qx: number, qy: number, qz: number, qw: number) => void,
): void {
  const g = 1 - f;
  // Shortest-path nlerp; a step turns the disc by well under a radian.
  const sgn = aqx * q.x + aqy * q.y + aqz * q.z + aqw * q.w < 0 ? -1 : 1;
  let qx = g * aqx + f * sgn * q.x;
  let qy = g * aqy + f * sgn * q.y;
  let qz = g * aqz + f * sgn * q.z;
  let qw = g * aqw + f * sgn * q.w;
  const il = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
  qx *= il; qy *= il; qz *= il; qw *= il;
  push(g * ax + f * p.x, g * ay + f * p.y, g * az + f * p.z, qx, qy, qz, qw);
}

const tmpN: Vec3 = { x: 0, y: 1, z: 0 };
const tmpS: Vec3 = { x: 0, y: 0, z: 0 };

/** Lift the disc so its lowest point sits on the ground. */
function settleOnGround(body: DiscBody, world: HoleWorld): void {
  const N = world.normalAt(body.pos.x, body.pos.z, tmpN);
  const s = body.support(-N.x, -N.y, -N.z, tmpS);
  const gy = world.heightAt(s.x, s.z);
  if (s.y < gy) body.pos.y += gy - s.y;
}

/* ───────────────────────────── Measuring a flight ───────────────────────────── */

export interface FlightShape {
  /** Horizontal distance release to rest, and to first ground contact (m). */
  total: number;
  carry: number;
  /** Largest offset right of the aim line before first contact (m). Negative if it never went right. */
  peakRight: number;
  /** Rest offset left of the aim line (m). Negative is right. */
  finalLeft: number;
  /** Highest point above the release (m). */
  apex: number;
  airTime: number;
  totalTime: number;
}

/** Shape of a throw relative to its release point and an aim heading. Left and right are for that heading. */
export function flightShape(result: ThrowResult, heading: number): FlightShape {
  const s = result.samples;
  const x0 = s[0], z0 = s[2];
  // Right of travel is (cos h, 0, sin h).
  const rx = Math.cos(heading), rz = Math.sin(heading);
  const end = result.firstGround >= 0 ? result.firstGround : result.count - 1;
  let peak = -Infinity;
  for (let i = 0; i <= end; i++) {
    const off = (s[i * 7] - x0) * rx + (s[i * 7 + 2] - z0) * rz;
    if (off > peak) peak = off;
  }
  const r = result.rest.position;
  return {
    total: result.stats.total,
    carry: result.stats.carry,
    peakRight: peak,
    finalLeft: -((r.x - x0) * rx + (r.z - z0) * rz),
    apex: result.stats.apex,
    airTime: result.stats.airTime,
    totalTime: result.stats.totalTime,
  };
}

export type { BodyCollider, FlightEmitter } from './colliders';
