/**
 * A CharacterView over the MakeHuman body. Posing is the existing motion system unchanged:
 * throwMotion / CLIPS keys, PoseSolver IK, mirroring for left-handers. Only the mesh differs: it is
 * bound to the same rig at its own joint positions and skinned with dual quaternions on the GPU.
 *
 * Assembly: build the body, then run every part builder (parts/index.ts) with one shared context,
 * then composite their skin layers into the body material, drop the body triangles they hide, and
 * add their meshes (skinned to the root, rigid to their bones).
 */
import * as THREE from 'three';
import { RELEASE_HEIGHT, RELEASE_HEIGHT_REF_M, throwTiming } from '../../core/constants';
import type { CharacterClip, CharacterView, DiscDef, GolferDef, Quat, ShotType, ThrowPhase, ThrowStyle, Vec3 } from '../../core/types';
import { TUNING } from '../../tuning';
import { CLIPS } from '../character/clips';
import { blendSpec, evalMotion, solveMotion, type Motion } from '../character/motion';
import { applyToBones, createSolved, emptySpec, mirrorSolved, PoseSolver, type PoseSpec, type Solved } from '../character/pose';
import { bi, BONE_COUNT, BONE_NAMES, PARENT } from '../character/rig';
import { throwMotion } from '../character/throws';
import type { HumanAsset } from './asset';
import { buildHuman, type HumanBuild } from './build';
import { createDqDepthMaterial, createDqUniforms, writeDq } from './dq';
import { createHeldDisc } from './disc';
import { createBodyMaterial, createEyeMaterial, createHairCardMaterial } from './material';
import { createPartContext } from './parts/context';
import { applyHide } from './parts/hide';
import { CLOTHING_PARTS, PARTS } from './parts/index';
import type { PartBuilder, PartName, PartResult } from './parts/types';

export interface HumanView extends CharacterView {
  readonly def: GolferDef;
  readonly build: HumanBuild;
  bonePosition(name: string, out: THREE.Vector3): THREE.Vector3;
  setClipPose(clip: CharacterClip, time: number): void;
  releaseLocal(style: ThrowStyle, shot: ShotType): THREE.Vector3;
  /** The bind pose: arms straight at the rig's abduction, legs straight. For inspection. */
  setBindPose(): void;
  /** Resolves when every part has loaded what it loads later (photos, textures). */
  readonly ready: Promise<void>;
  /** What each part returned, by name; parts that failed or were skipped are absent. */
  readonly parts: Partial<Record<PartName, PartResult>>;
  /** Triangles drawn: the body after hiding, eyes, brows, lashes, and every part mesh. */
  triangles(): number;
}

const FADE_S = 0.22;
const LBS_MIX = 0.5;

/** Where the throw model releases the disc (DESIGN section 6), as character.ts computes it. */
export function releasePoint(def: GolferDef, style: ThrowStyle, shot: ShotType, lie: Vec3, heading: number, out: Vec3): Vec3 {
  const s = def.appearance.heightM / RELEASE_HEIGHT_REF_M;
  const key = shot === 'putt' ? 'putt' : style;
  const side = def.handedness === 'right' ? 1 : -1;
  const fwd = TUNING.throw.releaseForwardM * s;
  const lat = TUNING.throw.releaseSideM * s * side;
  out.x = lie.x + Math.sin(heading) * fwd + Math.cos(heading) * lat;
  out.y = lie.y + RELEASE_HEIGHT[key] * s;
  out.z = lie.z - Math.cos(heading) * fwd + Math.sin(heading) * lat;
  return out;
}

export interface HumanViewOptions {
  /** Debug only: no clothes or shoes parts, painted or meshed, for judging deformation. */
  bare?: boolean;
  /** Debug: color the weights of up to four rig bones (red, green, blue, yellow). */
  showBones?: string[];
  /** How much linear blending mixes into dual-quaternion skinning at the shoulders, 0..1. */
  lbsMix?: number;
  /** Shoulder skinning from the humerus and clavicle rather than the solver's swing bones. Default on. */
  shoulderSkin?: boolean;
  /** Debug: more builders, run after the fixed parts with the same context (probes, prototypes). */
  debugParts?: PartBuilder[];
}

export function createHumanView(asset: HumanAsset, def: GolferDef, opts: HumanViewOptions = {}): HumanView {
  const build = buildHuman(asset, def);
  const rig = build.rig;
  const app = def.appearance;
  const scale = rig.H / 1.8;
  const lefty = def.handedness === 'left';
  const solver = new PoseSolver(rig);

  const object = new THREE.Group();
  object.name = `golfer:${def.id}`;
  const bones: THREE.Bone[] = BONE_NAMES.map((n) => {
    const b = new THREE.Bone();
    b.name = n;
    return b;
  });
  for (let i = 0; i < BONE_COUNT; i++) {
    const p = PARENT[i];
    const bp = rig.bind[i];
    if (p < 0) {
      bones[i].position.set(bp[0], bp[1], bp[2]);
      object.add(bones[i]);
    } else {
      const pp = rig.bind[p];
      bones[i].position.set(bp[0] - pp[0], bp[1] - pp[1], bp[2] - pp[2]);
      bones[p].add(bones[i]);
    }
  }

  const dq = createDqUniforms(BONE_COUNT);
  dq.uLbsMix.value = opts.lbsMix ?? LBS_MIX;
  const shoulderSkin = opts.shoulderSkin ?? true;
  const depthMat = createDqDepthMaterial(dq, BONE_COUNT);

  // Parts, in a fixed order, from one shared context. A failing part is left out, loudly.
  const ctx = createPartContext(asset, def, build, bones, dq, depthMat);
  const parts: Partial<Record<PartName, PartResult>> = {};
  for (const p of PARTS) {
    if (opts.bare && CLOTHING_PARTS.has(p.name)) continue;
    try {
      parts[p.name] = p.build(ctx);
    } catch (err) {
      console.error(`human part ${p.name} failed for ${def.id}`, err);
    }
  }
  const built = Object.values(parts) as PartResult[];
  for (const b of opts.debugParts ?? []) built.push(b(ctx));
  build.body.setIndex(new THREE.BufferAttribute(applyHide(build.bodyIndex, built.map((r) => r.hide)), 1));
  const bodyMat = createBodyMaterial({
    asset, frame: build.params.frame, skinTone: app.skinTone, marks: ctx.marks, dq, boneCount: BONE_COUNT,
    layers: built.flatMap((r) => r.layers ?? []),
    showBones: (opts.showBones ?? []).map(bi),
  });
  const body = new THREE.Mesh(build.body, bodyMat);
  body.name = 'body';
  body.castShadow = true;
  body.receiveShadow = true;
  body.customDepthMaterial = depthMat;
  body.frustumCulled = false;
  object.add(body);

  // Eyes, brows, and lashes ride the head bone rigidly.
  const fem = build.params.frame === 'fem';
  const headGroup = new THREE.Group();
  const hb = rig.bind[bi('head')];
  headGroup.position.set(-hb[0], -hb[1], -hb[2]);
  bones[bi('head')].add(headGroup);
  const eyeMat = createEyeMaterial(asset, app.eyeColor);
  const browMat = createHairCardMaterial(fem ? asset.brows.fem : asset.brows.masc, app.eyebrowColor, 0.95);
  const lashMat = createHairCardMaterial(fem ? asset.lashes.fem : asset.lashes.masc, '#16110D');
  const eyes = new THREE.Mesh(build.eyes, eyeMat);
  const brows = new THREE.Mesh(build.brows, browMat);
  const lashes = new THREE.Mesh(build.lashes, lashMat);
  brows.renderOrder = 2;
  lashes.renderOrder = 3;
  for (const m of [eyes, brows, lashes]) {
    m.frustumCulled = false;
    headGroup.add(m);
  }

  for (const r of built) {
    for (const o of r.objects ?? []) object.add(o);
    for (const { bone, object: o } of r.rigid ?? []) {
      // Bind-space geometry: undo the bone's bind offset, as for the eyes above.
      const b = rig.bind[bi(bone)];
      const holder = new THREE.Group();
      holder.name = `rigid:${o.name || bone}`;
      holder.position.set(-b[0], -b[1], -b[2]);
      holder.add(o);
      bones[bi(bone)].add(holder);
    }
  }
  const ready = Promise.all(built.map((r) => r.ready)).then(() => undefined);

  const discHolder = new THREE.Group();
  discHolder.name = 'discSocket';
  object.add(discHolder);
  let heldDef: DiscDef | null = null;
  let heldMesh: THREE.Mesh | null = null;

  // Pose state, as in character.ts.
  const spec = emptySpec();
  const specB = emptySpec();
  const fromSpec = emptySpec();
  const lastSpec = emptySpec();
  const solvedR = createSolved();
  const solvedM = createSolved();
  let mode: 'clip' | 'throw' = 'clip';
  let clip: CharacterClip = 'idle';
  let clipLoop = true;
  let clipTime = 0;
  let fade = 0;
  let throwStyle: ThrowStyle = def.preferredStyle;
  let throwShot: ShotType = 'drive';
  let throwPhase: ThrowPhase = 'address';
  let throwT = 0;
  let lastBackT = 1;
  let placed: { lie: THREE.Vector3; heading: number } | null = null;
  const discP = new THREE.Vector3();
  const discQ = new THREE.Quaternion();
  const releaseCache = new Map<string, THREE.Vector3>();
  const tmpT = new THREE.Vector3();
  const bindV = rig.bind.map((p) => new THREE.Vector3(p[0], p[1], p[2]));

  const uFor = (phase: ThrowPhase, t: number) => (phase === 'address' ? 0 : phase === 'backswing' ? clamp01(t) : 1 + clamp01(t));

  const writeSkin = (sol: Solved) => {
    for (let i = 0; i < BONE_COUNT; i++) {
      const q = shoulderSkin ? skinRotation(sol, i) : sol.rot[i];
      tmpT.copy(bindV[i]).applyQuaternion(q);
      tmpT.subVectors(sol.pos[i], tmpT);
      writeDq(q, tmpT, dq.uDqReal.value, dq.uDqDual.value, i);
    }
  };

  /*
   * Skinning rotations for the shoulder chain. The solver's swing-only upper-arm bone and its
   * half-way helper are measured from the arms-down bind, and a throw takes the arm 160 to 180
   * degrees from there, where swing and twist come apart. For skin we instead keep the upper arm
   * rigid with the humerus (it turns at the joint, not along the bone) and put the helper on the
   * shortest arc between clavicle and humerus. Pivots stay where the solver put them.
   */
  const SH = (['R', 'L'] as const).map((S) => ({
    clav: bi(`clavicle_${S}`), helper: bi(`shoulderHelper_${S}`), ua: bi(`upperarm_${S}`),
    tw1: bi(`upperarmTwist1_${S}`), tw2: bi(`upperarmTwist2_${S}`), full: bi(`upperarmFull_${S}`),
  }));
  const skinQ = new THREE.Quaternion(), relQ = new THREE.Quaternion(), idQ = new THREE.Quaternion();
  const skinRotation = (sol: Solved, i: number): THREE.Quaternion => {
    for (const c of SH) {
      if (i !== c.helper && i !== c.ua && i !== c.tw1 && i !== c.tw2) continue;
      const rc = sol.rot[c.clav], rf = sol.rot[c.full];
      relQ.copy(rc).invert().multiply(rf);
      if (relQ.w < 0) relQ.set(-relQ.x, -relQ.y, -relQ.z, -relQ.w);
      const f = i === c.helper ? 0.5 : 1;
      return skinQ.copy(rc).multiply(relQ.slerp(idQ, 1 - f));
    }
    return sol.rot[i];
  };

  const solveAndApply = (s: PoseSpec, motion: Motion | null, solved = false) => {
    if (!solved) solver.solve(s, solvedR);
    const sol: Solved = lefty ? (mirrorSolved(solvedR, solvedM), solvedM) : solvedR;
    applyToBones(sol, bones, rig.bind);
    writeSkin(sol);
    solver.discFromHand(motion?.socket ?? 'bh', solvedR, discP, discQ);
    if (lefty) {
      discP.x = -discP.x;
      discQ.set(discQ.x, -discQ.y, -discQ.z, discQ.w);
    }
    discHolder.position.copy(discP);
    discHolder.quaternion.copy(discQ);
    blendSpec(s, s, 0, lastSpec);
  };

  const updateDiscVisibility = () => {
    if (!heldMesh) return;
    const released = mode === 'throw' && throwPhase === 'forward' && throwT >= throwTiming(throwStyle, throwShot).releaseT;
    heldMesh.visible = !released;
  };

  const poseThrow = () => {
    const m = throwMotion(throwStyle, throwShot);
    solveMotion(m, uFor(throwPhase, throwT), scale, solver, spec, solvedR);
    if (throwPhase === 'forward' && lastBackT < 0.97) {
      solveMotion(m, lastBackT, scale, solver, specB, solvedM);
      blendSpec(specB, spec, smoothstep(0, 0.32, throwT), spec);
      solveAndApply(spec, m);
    } else {
      solveAndApply(spec, m, true);
    }
    updateDiscVisibility();
  };

  const poseClip = (dtFade: number) => {
    const m = CLIPS[clip];
    let t = clipTime;
    if (!clipLoop && !m.loop) t = Math.min(t, m.end);
    evalMotion(m, t, scale, solver, spec);
    if (fade > 0) {
      fade = Math.max(0, fade - dtFade);
      blendSpec(spec, fromSpec, fade / FADE_S, spec);
    }
    solveAndApply(spec, null);
    updateDiscVisibility();
  };

  const releaseLocal = (style: ThrowStyle, shot: ShotType): THREE.Vector3 => {
    const key = `${style}:${shot}`;
    let v = releaseCache.get(key);
    if (!v) {
      const m = throwMotion(style, shot);
      const sol = createSolved();
      solveMotion(m, 1 + throwTiming(style, shot).releaseT, scale, solver, emptySpec(), sol);
      const p = new THREE.Vector3(), q = new THREE.Quaternion();
      solver.discFromHand(m.socket, sol, p, q);
      if (lefty) p.x = -p.x;
      v = p;
      releaseCache.set(key, v);
    }
    return v;
  };

  const applyPlacement = () => {
    if (!placed) return;
    const rel = releaseLocal(throwStyle, throwShot);
    const h = placed.heading;
    const side = lefty ? -1 : 1;
    const wx = TUNING.throw.releaseSideM * scale * side;
    const wz = -TUNING.throw.releaseForwardM * scale;
    const dx = wx - rel.x, dz = wz - rel.z;
    const c = Math.cos(h), s = Math.sin(h);
    object.rotation.set(0, -h, 0);
    object.position.set(placed.lie.x + dx * c - dz * s, placed.lie.y, placed.lie.z + dx * s + dz * c);
    object.updateMatrixWorld(true);
  };

  const view: HumanView = {
    def,
    build,
    object,
    ready,
    parts,
    triangles() {
      let n = 0;
      object.traverse((o) => {
        const g = (o as THREE.Mesh).isMesh ? (o as THREE.Mesh).geometry : null;
        if (g && o.name !== 'heldDisc') n += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
      });
      return n;
    },
    setPlacement(lie: Vec3, heading: number) {
      placed = { lie: new THREE.Vector3(lie.x, lie.y, lie.z), heading };
      applyPlacement();
    },
    setThrowPose(style: ThrowStyle, shot: ShotType, phase: ThrowPhase, t: number) {
      const changed = style !== throwStyle || shot !== throwShot;
      throwStyle = style;
      throwShot = shot;
      if (phase === 'backswing') lastBackT = clamp01(t);
      else if (phase === 'address') lastBackT = 1;
      throwPhase = phase;
      throwT = t;
      mode = 'throw';
      fade = 0;
      if (changed) applyPlacement();
      poseThrow();
    },
    play(c: CharacterClip, loop?: boolean) {
      blendSpec(lastSpec, lastSpec, 0, fromSpec);
      fade = FADE_S;
      clip = c;
      clipLoop = loop ?? CLIPS[c].loop;
      clipTime = 0;
      mode = 'clip';
      poseClip(0);
    },
    setClipPose(c: CharacterClip, time: number) {
      clip = c;
      clipLoop = CLIPS[c].loop;
      clipTime = time;
      fade = 0;
      mode = 'clip';
      poseClip(0);
    },
    handSocket(outPosition: Vec3, outOrientation: Quat) {
      object.updateMatrixWorld(true);
      const p = discHolder.getWorldPosition(_wp);
      const q = discHolder.getWorldQuaternion(_wq);
      outPosition.x = p.x; outPosition.y = p.y; outPosition.z = p.z;
      outOrientation.x = q.x; outOrientation.y = q.y; outOrientation.z = q.z; outOrientation.w = q.w;
    },
    setHeldDisc(disc: DiscDef | null) {
      if (disc && heldDef && disc.id === heldDef.id) return;
      if (heldMesh) {
        discHolder.remove(heldMesh);
        heldMesh.geometry.dispose();
        (heldMesh.material as THREE.Material).dispose();
        heldMesh = null;
      }
      heldDef = disc;
      if (disc) {
        heldMesh = createHeldDisc(disc);
        discHolder.add(heldMesh);
        updateDiscVisibility();
      }
    },
    update(dt: number) {
      for (const r of built) r.update?.(dt);
      if (mode !== 'clip') return;
      clipTime += dt;
      const m = CLIPS[clip];
      if (!clipLoop && clipTime > m.end + 0.6 && clip !== 'idle') {
        blendSpec(lastSpec, lastSpec, 0, fromSpec);
        fade = FADE_S;
        clip = 'idle';
        clipLoop = true;
        clipTime = 0;
      }
      poseClip(dt);
    },
    dispose() {
      build.body.dispose();
      build.eyes.dispose();
      build.brows.dispose();
      build.lashes.dispose();
      for (const m of [bodyMat, depthMat, eyeMat, browMat, lashMat]) m.dispose();
      for (const r of built) r.dispose();
      if (heldMesh) {
        heldMesh.geometry.dispose();
        (heldMesh.material as THREE.Material).dispose();
      }
      object.removeFromParent();
    },
    bonePosition(name: string, out: THREE.Vector3) {
      object.updateMatrixWorld(true);
      return bones[bi(name)].getWorldPosition(out);
    },
    releaseLocal,
    setBindPose() {
      for (let i = 0; i < BONE_COUNT; i++) {
        solvedR.rot[i].identity();
        solvedR.pos[i].copy(bindV[i]);
      }
      applyToBones(solvedR, bones, rig.bind);
      writeSkin(solvedR);
      if (heldMesh) heldMesh.visible = false;
    },
  };
  view.play('idle');
  return view;
}

const _wp = new THREE.Vector3();
const _wq = new THREE.Quaternion();
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}
