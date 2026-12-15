/**
 * Draws a hole's wildlife: one instanced batch per kind present, packed each frame with the
 * animals in view and near enough to be more than a speck. Reads the sim; allocates nothing per
 * frame.
 */
import { Frustum, Group, Matrix4, Sphere, type PerspectiveCamera } from 'three';
import type { GraphicsQuality, HoleWorld, Vec3, WindState } from '../../core/types';
import { createAnimalBatch, type AnimalBatch } from './batch';
import { Habitat, type HabitatData } from './habitat';
import { reach, type KindDef, type KindId } from './kinds';
import { WildlifeSim } from './sim';
import { spawnWildlife } from './spawn';

/** Warm-up updates of the sim run between the steps of wildlifeViewSteps. */
const WARM_PER_STEP = 10;

export interface WildlifeStats {
  animals: number;
  drawn: number;
  batches: number;
  /** Mean and peak update time over the last 120 frames (ms). */
  updateMs: number;
  peakMs: number;
  byKind: Record<string, number>;
}

export interface WildlifeView {
  readonly object: Group;
  readonly sim: WildlifeSim;
  update(dt: number, camera: PerspectiveCamera, wind: WindState): void;
  setDisc(p: Vec3 | null): void;
  setGolfer(p: Vec3 | null): void;
  /** How fast the game clock runs (1 normal, 4 with the skip held). 1 until told. */
  setPace(k: number): void;
  stats(): WildlifeStats;
  dispose(): void;
}

export interface WildlifeViewOptions {
  quality: GraphicsQuality;
  seed?: number;
  only?: string[];
  /** Seconds of life to run before the first frame, so nobody starts mid-gesture. */
  warm?: number;
}

interface KindBatch {
  kind: KindDef;
  batch: AnimalBatch;
  /** The cheap shape, drawn past `farM`, when the kind has one. */
  far: AnimalBatch | null;
  farM: number;
  /** Members with role 1 wear the kind's variant part (a buck's antlers). */
  variants: boolean;
  /** Animal indices of this kind. */
  members: Int32Array;
  radius: number;
  /** Beyond this the animal's shadow is a speck and the batch stops casting (m). */
  shadowM: number;
}

export function createWildlifeView(world: HoleWorld, opts: WildlifeViewOptions): WildlifeView {
  const steps = wildlifeViewSteps(world, opts);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * The same view as createWildlifeView, made a piece per next(), so a build can spread it over
 * frames. `habitat`: the habitat's data made ahead for this world (the preview worker's).
 */
export function* wildlifeViewSteps(world: HoleWorld, opts: WildlifeViewOptions, habitat?: HabitatData | null): Generator<void, WildlifeView, void> {
  const batches: KindBatch[] = [];
  let made = false;
  try {
    const view = yield* makeView(world, opts, habitat ?? null, batches);
    made = true;
    return view;
  } finally {
    // A build that failed or was dropped part way leaves nothing behind.
    if (!made) {
      for (const kb of batches) {
        kb.batch.dispose();
        kb.far?.dispose();
      }
    }
  }
}

function* makeView(world: HoleWorld, opts: WildlifeViewOptions, given: HabitatData | null, batches: KindBatch[]): Generator<void, WildlifeView, void> {
  const habitat = yield* Habitat.steps(world, given);
  yield;
  const sim = new WildlifeSim(world, { quality: opts.quality, seed: opts.seed, only: opts.only, habitat });
  spawnWildlife(sim, opts.only);
  const root = new Group();
  root.name = 'ace-wildlife';
  const byKind = new Map<KindId, number[]>();
  sim.animals.forEach((a, i) => {
    const list = byKind.get(a.kind.id) ?? [];
    list.push(i);
    byKind.set(a.kind.id, list);
  });
  for (const [id, list] of byKind) {
    // A kind's first batch on the page builds its shapes.
    yield;
    const kind = sim.animals[list[0]].kind;
    const batch = createAnimalBatch(kind.spec, list.length, `ace-wildlife-${id}`);
    root.add(batch.mesh);
    const far = kind.farM ? createAnimalBatch(kind.spec, list.length, `ace-wildlife-${id}-far`, true) : null;
    if (far) root.add(far.mesh);
    const r = reach(kind.spec);
    const variants = kind.spec.rig === 'mammal' && !!kind.spec.form?.antlers;
    // Deer are placed to be seen from 47 to 80 m off, and one on sunlit ground with no shadow looks pasted on.
    const shadowM = kind.wary ? 90 : Math.min(120, Math.max(25, r * 250));
    batches.push({ kind, batch, far, farM: kind.farM ?? Infinity, variants, members: Int32Array.from(list), radius: r, shadowM });
  }
  const warm = opts.warm ?? 4;
  const calm: WindState = { heading: 0, speed: 3, gust: 0.2 };
  let n = 0;
  for (let t = 0; t < warm; t += 0.1) {
    if (n > 0 && n % WARM_PER_STEP === 0) yield;
    n++;
    sim.update(0.1, calm);
  }
  // The trees' sway clock starts with the view; keep perched birds on the same beat.
  sim.time = 0;

  const frustum = new Frustum();
  const pv = new Matrix4();
  const sphere = new Sphere();
  const times = new Float32Array(120);
  let ti = 0;
  let drawn = 0;
  let disposed = false;

  return {
    object: root,
    sim,
    update(dt, camera, wind) {
      if (disposed) return;
      const t0 = performance.now();
      sim.setViewer(camera.position.x, camera.position.y, camera.position.z);
      sim.update(dt, wind);
      camera.updateMatrixWorld();
      pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(pv);
      const cp = camera.position;
      const P = sim.poses;
      drawn = 0;
      for (let b = 0; b < batches.length; b++) {
        const kb = batches[b];
        const lim = kb.kind.drawM;
        const farM2 = kb.farM * kb.farM;
        let n = 0;
        let nf = 0;
        let near = Infinity;
        let nearF = Infinity;
        for (let m = 0; m < kb.members.length; m++) {
          const a = sim.animals[kb.members[m]];
          if (a.hidden) continue;
          const dx = a.x - cp.x;
          const dy = a.y - cp.y;
          const dz = a.z - cp.z;
          if (dx * dx + dy * dy + dz * dz > lim * lim) continue;
          // A bird overhead can cast a shadow into view while out of it: grow its sphere by its height.
          const lift = a.air ? Math.max(0, a.y - sim.airFloor(a.x, a.z)) : 0;
          sphere.center.set(a.x, a.y - lift * 0.5, a.z);
          sphere.radius = kb.radius * a.s + lift * 0.6 + 0.2;
          if (!frustum.intersectsSphere(sphere)) continue;
          let fx: number, fy: number, fz: number, ux: number, uy: number, uz: number;
          if (a.basis) {
            fx = a.fx;
            fy = a.fy;
            fz = a.fz;
            ux = a.ux;
            uy = a.uy;
            uz = a.uz;
          } else {
            const sy = Math.sin(a.yaw);
            const cy = Math.cos(a.yaw);
            const sp = Math.sin(a.pitch);
            const cpch = Math.cos(a.pitch);
            fx = sy * cpch;
            fy = -sp;
            fz = cy * cpch;
            // Up after pitch, then rolled about forward: up·cos(roll) − left·sin(roll).
            const sr = Math.sin(a.roll);
            const cr = Math.cos(a.roll);
            ux = sy * sp * cr - cy * sr;
            uy = cpch * cr;
            uz = cy * sp * cr + sy * sr;
          }
          // Canopy shade, fading out with height: a bird atop a fir is in the open.
          const above = a.air ? a.y - sim.airFloor(a.x, a.z) : a.y - sim.habitat.groundY(a.x, a.z);
          const shade = sim.habitat.shadeAt(a.x, a.z) * (above < 3 ? 1 : above > 10 ? 0 : (10 - above) / 7);
          const d2 = dx * dx + dy * dy + dz * dz;
          const variant = kb.variants && a.role === 1;
          if (kb.far && d2 > farM2) {
            kb.far.set(nf, a.x, a.y, a.z, fx, fy, fz, ux, uy, uz, a.s, P, a.o, shade, variant);
            nf++;
            if (d2 < nearF) nearF = d2;
          } else {
            kb.batch.set(n, a.x, a.y, a.z, fx, fy, fz, ux, uy, uz, a.s, P, a.o, shade, variant);
            n++;
            if (d2 < near) near = d2;
          }
        }
        kb.batch.commit(n);
        drawn += n + nf;
        // A shadow only shows while the animal is a fair size on screen: about 250 body lengths.
        if (n > 0) kb.batch.mesh.castShadow = near < kb.shadowM * kb.shadowM;
        if (kb.far) {
          kb.far.commit(nf);
          if (nf > 0) kb.far.mesh.castShadow = nearF < kb.shadowM * kb.shadowM;
        }
      }
      times[ti % times.length] = performance.now() - t0;
      ti++;
    },
    setDisc(p) {
      sim.setDisc(p);
    },
    setGolfer(p) {
      sim.setGolfer(p);
    },
    setPace(k) {
      sim.setPace(k);
    },
    stats() {
      let sum = 0;
      let peak = 0;
      const n = Math.min(ti, times.length);
      for (let i = 0; i < n; i++) {
        sum += times[i];
        peak = Math.max(peak, times[i]);
      }
      const kinds: Record<string, number> = {};
      for (const kb of batches) kinds[kb.kind.id] = kb.members.length;
      return { animals: sim.animals.length, drawn, batches: batches.reduce((x, kb) => x + (kb.far ? 2 : 1), 0), updateMs: n ? sum / n : 0, peakMs: peak, byKind: kinds };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      for (const kb of batches) {
        kb.batch.dispose();
        kb.far?.dispose();
      }
    },
  };
}

