/** The CharacterView: skinned golfer, pose playback, placement, the held disc, and the face texture. */
import * as THREE from 'three';
import { RELEASE_HEIGHT, RELEASE_HEIGHT_REF_M, throwTiming } from '../../core/constants';
import type { CharacterClip, CharacterView, DiscDef, GolferDef, Quat, ShotType, ThrowPhase, ThrowStyle, Vec3 } from '../../core/types';
import { TUNING } from '../../tuning';
import { buildCharacter, buildCharacterShell, type CharacterBuild } from './build';
import { CLIPS } from './clips';
import { createHeldDiscMesh } from './disc';
import { createDqsDepthMaterial } from './materials';
import { canvasAvailable, loadImage, paintFace, photoFace } from './face';
import { blendFromShortReach, blendSpec, evalMotion, reachBackTop, solveMotion, type Motion } from './motion';
import { applyToBones, createSolved, emptySpec, mirrorSolved, PoseSolver, type PoseSpec, type Solved } from './pose';
import { bi, BONE_COUNT, BONE_NAMES, PARENT } from './rig';
import { throwMotion } from './throws';

export interface CharacterHandle extends CharacterView {
  readonly def: GolferDef;
  readonly build: CharacterBuild;
  /** Resolves once the face texture (photo or painted) is on. */
  readonly ready: Promise<void>;
  /** World position of a named bone. */
  bonePosition(name: string, out: THREE.Vector3): THREE.Vector3;
  /** Pose at a clip time without advancing playback. */
  setClipPose(clip: CharacterClip, time: number): void;
  /** Local (character space) disc position at release for a style and shot. */
  releaseLocal(style: ThrowStyle, shot: ShotType): THREE.Vector3;
}

const FADE_S = 0.22;

/** Meshing is the slow part; golfers recur (portraits, rounds), so keep recent geometry. */
const BUILD_CACHE = new Map<string, CharacterBuild>();
const CACHE_MAX = 12;

function buildCached(def: GolferDef): CharacterBuild {
  const key = `${def.id}|${JSON.stringify({ ...def.appearance, face: undefined })}`;
  let base = BUILD_CACHE.get(key);
  if (!base) {
    base = buildCharacter(def);
    BUILD_CACHE.set(key, base);
    if (BUILD_CACHE.size > CACHE_MAX) BUILD_CACHE.delete(BUILD_CACHE.keys().next().value!);
  }
  // Each view owns its geometry, materials, and accessories so it can dispose them freely.
  const fresh = buildCharacterShell(def, base);
  return fresh;
}

/**
 * Where the throw model releases the disc (DESIGN §6): over the lie at RELEASE_HEIGHT scaled by
 * height, a little forward and toward the throwing side.
 */
export function modelReleasePoint(def: GolferDef, style: ThrowStyle, shot: ShotType, lie: Vec3, heading: number, out: Vec3): Vec3 {
  const s = def.appearance.heightM / RELEASE_HEIGHT_REF_M;
  const key = shot === 'putt' ? 'putt' : style;
  const side = def.handedness === 'right' ? 1 : -1;
  const fwd = TUNING.throw.releaseForwardM * s;
  const lat = TUNING.throw.releaseSideM * s * side;
  // Forward is (sin h, 0, -cos h); the right side is (cos h, 0, sin h).
  out.x = lie.x + Math.sin(heading) * fwd + Math.cos(heading) * lat;
  out.y = lie.y + RELEASE_HEIGHT[key] * s;
  out.z = lie.z - Math.cos(heading) * fwd + Math.sin(heading) * lat;
  return out;
}

export function createCharacterView(def: GolferDef): CharacterHandle {
  const build = buildCached(def);
  const rig = build.rig;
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
  object.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const mats: THREE.Material[] = [build.bodyMat.material];
  if (build.hairMat) mats.push(build.hairMat);
  const depthMat = createDqsDepthMaterial();
  const mesh = new THREE.SkinnedMesh(build.geometry, mats);
  mesh.name = 'body';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.bind(skeleton, new THREE.Matrix4());
  mesh.customDepthMaterial = depthMat;
  object.add(mesh);

  // Hats and glasses ride the head bone.
  const acc = build.accessories.group;
  acc.scale.setScalar(rig.headScale);
  const hb = rig.bind[bi('head')];
  acc.position.set(rig.headOrigin[0] - hb[0], rig.headOrigin[1] - hb[1], rig.headOrigin[2] - hb[2]);
  bones[bi('head')].add(acc);

  // Held disc.
  const discHolder = new THREE.Group();
  discHolder.name = 'discSocket';
  object.add(discHolder);
  let heldDef: DiscDef | null = null;
  let heldMesh: THREE.Mesh | null = null;

  // Face.
  let faceTex: THREE.Texture | null = null;
  let disposed = false;
  const setFace = (canvas: HTMLCanvasElement) => {
    if (disposed) return;
    faceTex?.dispose();
    faceTex = new THREE.CanvasTexture(canvas);
    faceTex.colorSpace = THREE.SRGBColorSpace;
    faceTex.anisotropy = 4;
    faceTex.needsUpdate = true;
    build.bodyMat.setFaceMap(faceTex);
    build.bodyMat.material.userData.faceCanvas = canvas;
  };
  let ready: Promise<void> = Promise.resolve();
  if (canvasAvailable()) {
    const app = def.appearance;
    if (app.face) {
      const face = app.face;
      ready = loadImage(face.url)
        .then((img) => {
          const shaven = app.facialHair.style === 'none' || app.facialHair.style === 'stubble' || app.facialHair.style === 'chinStrap';
          setFace(photoFace(img, face, 1024, build.body.eyeX, {
            skin: app.skinTone,
            glasses: app.eyewear.style === 'glasses',
            noseY: shaven ? build.body.noseY : undefined,
          }));
        })
        .catch((err) => {
          // A broken photo falls back to painted features rather than a blank head.
          console.warn(err);
          setFace(paintFace(app, 512, build.body.eyeX));
        });
    } else {
      setFace(paintFace(app, 512, build.body.eyeX));
    }
  }

  // Pose state.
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

  const uFor = (phase: ThrowPhase, t: number) => (phase === 'address' ? 0 : phase === 'backswing' ? Math.max(0, Math.min(1, t)) : 1 + Math.max(0, Math.min(1, t)));

  const solveAndApply = (s: PoseSpec, motion: Motion | null, solved = false) => {
    if (!solved) solver.solve(s, solvedR);
    const sol: Solved = lefty ? (mirrorSolved(solvedR, solvedM), solvedM) : solvedR;
    applyToBones(sol, bones, rig.bind);
    solver.discFromHand(motion?.socket ?? 'bh', solvedR, discP, discQ);
    if (lefty) {
      discP.x = -discP.x;
      discQ.set(discQ.x, -discQ.y, -discQ.z, discQ.w);
    }
    discHolder.position.copy(discP);
    discHolder.quaternion.copy(discQ);
    copySpec(s, lastSpec);
  };

  const poseThrow = () => {
    const m = throwMotion(throwStyle, throwShot);
    solveMotion(m, uFor(throwPhase, throwT), scale, solver, spec, solvedR);
    if (throwPhase === 'forward' && lastBackT < 0.97) {
      // The backswing stopped short: ease out of where it stopped.
      solveMotion(m, lastBackT, scale, solver, specB, solvedM);
      const w = smoothstep(0, 0.32, throwT);
      blendFromShortReach(specB, spec, w, spec, reachBackTop(m, scale, solver));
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

  const updateDiscVisibility = () => {
    if (!heldMesh) return;
    const released = mode === 'throw' && throwPhase === 'forward' && throwT >= throwTiming(throwStyle, throwShot).releaseT;
    heldMesh.visible = !released;
  };

  const releaseLocal = (style: ThrowStyle, shot: ShotType): THREE.Vector3 => {
    const key = `${style}:${shot}`;
    let v = releaseCache.get(key);
    if (!v) {
      const m = throwMotion(style, shot);
      const tmp = emptySpec();
      const sol = createSolved();
      solveMotion(m, 1 + throwTiming(style, shot).releaseT, scale, solver, tmp, sol);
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
    // Wanted release offset in character space: forward is -Z, the throwing side is +X (right).
    const wx = TUNING.throw.releaseSideM * scale * side;
    const wz = -TUNING.throw.releaseForwardM * scale;
    const dx = wx - rel.x, dz = wz - rel.z;
    const c = Math.cos(h), s = Math.sin(h);
    // Rotation by -h about Y maps local (x, z) to world (x c - z s... ) per the heading convention.
    object.rotation.set(0, -h, 0);
    object.position.set(placed.lie.x + dx * c - dz * s, placed.lie.y, placed.lie.z + dx * s + dz * c);
    object.updateMatrixWorld(true);
  };

  const view: CharacterHandle = {
    def,
    build,
    get ready() {
      return ready;
    },
    object,
    setPlacement(lie: Vec3, heading: number) {
      placed = { lie: new THREE.Vector3(lie.x, lie.y, lie.z), heading };
      applyPlacement();
    },
    setThrowPose(style: ThrowStyle, shot: ShotType, phase: ThrowPhase, t: number) {
      const changed = style !== throwStyle || shot !== throwShot;
      throwStyle = style;
      throwShot = shot;
      if (phase === 'backswing') lastBackT = Math.max(0, Math.min(1, t));
      else if (phase === 'address') lastBackT = 1;
      throwPhase = phase;
      throwT = t;
      mode = 'throw';
      fade = 0;
      if (changed) applyPlacement();
      poseThrow();
    },
    play(c: CharacterClip, loop?: boolean) {
      copySpec(lastSpec, fromSpec);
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
        heldMesh = createHeldDiscMesh(disc);
        discHolder.add(heldMesh);
        updateDiscVisibility();
      }
    },
    update(dt: number) {
      if (mode !== 'clip') return;
      clipTime += dt;
      const m = CLIPS[clip];
      if (!clipLoop && clipTime > m.end + 0.6 && clip !== 'idle') {
        // A finished reaction settles back into idle.
        copySpec(lastSpec, fromSpec);
        fade = FADE_S;
        clip = 'idle';
        clipLoop = true;
        clipTime = 0;
      }
      poseClip(dt);
    },
    dispose() {
      disposed = true;
      build.geometry.dispose();
      build.bodyMat.material.dispose();
      build.hairMat?.dispose();
      depthMat.dispose();
      for (const g of build.accessories.geometries) g.dispose();
      for (const m of build.accessories.materials) m.dispose();
      faceTex?.dispose();
      if (heldMesh) {
        heldMesh.geometry.dispose();
        (heldMesh.material as THREE.Material).dispose();
      }
      skeleton.dispose();
      object.removeFromParent();
    },
    bonePosition(name: string, out: THREE.Vector3) {
      object.updateMatrixWorld(true);
      return bones[bi(name)].getWorldPosition(out);
    },
    releaseLocal,
  };
  view.play('idle');
  return view;
}

const _wp = new THREE.Vector3();
const _wq = new THREE.Quaternion();

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function copySpec(a: PoseSpec, out: PoseSpec): void {
  blendSpec(a, a, 0, out);
}
