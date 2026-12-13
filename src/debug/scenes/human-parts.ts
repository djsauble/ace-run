/**
 * The part scaffolding of the MakeHuman golfer (src/render/human/parts) put to work by probe parts,
 * so each shared helper can be seen doing its job.
 *
 * `?probe=shell` (default): a fabric shell grown from the torso and upper arms with shellFromBody,
 * skinned with createSkinnedMesh, and the body hidden under it with hide.ts, through the throw's
 * hardest frames, side (top) and behind (bottom). `&offset=` (meters, default 0.006); `&hide=0`
 * keeps the body under the shell, so any skin that pokes through shows.
 * `probe=tights`: MakeHuman's tights helper surface, re-posed and weighted like the body, as a
 * skinned wireframe over it (fitted shoes and looser garments hang from it).
 * `probe=fitted&key=hair/short02` (a key or a kind in proxies.bin): that fitted mesh through fit.ts,
 * skinned, with the body under it hidden by its delete_verts.
 * `probe=head`: the first renderer's cap and glasses in canonicalHeadGroup, rigid on the head, on
 * every golfer (or `&golfer=a,b`), front over three-quarter: the head frame's calibration.
 * `&golfer=&style=&shot=&frames=` as in human-sheet.
 */
import * as THREE from 'three';
import { throwTiming } from '../../core/constants';
import type { DebugScene, GolferDef, ShotType, ThrowPhase, ThrowStyle } from '../../core/types';
import { GOLFERS, golferById } from '../../data/golfers';
import { buildAccessories } from '../../render/character/accessories';
import { loadHumanAsset } from '../../render/human/asset';
import { fitProxy } from '../../render/human/parts/fit';
import { createHideMask, hideBodyVertices, hideByVertices } from '../../render/human/parts/hide';
import { canonicalHeadGroup, createSkinnedMesh, shellFromBody, skinnedGeometry, weightsFromRefs } from '../../render/human/parts/skinned';
import type { PartBuilder, PartContext } from '../../render/human/parts/types';
import { createHumanStudio, humanCaption } from '../../render/human/studio';
import { createHumanView, type HumanView } from '../../render/human/view';

const TOP_BONES = ['spine1', 'spine2', 'spine3', 'neck', ...['clavicle', 'shoulderHelper', 'upperarm', 'upperarmTwist1', 'upperarmTwist2', 'upperarmFull'].flatMap((n) => [`${n}_R`, `${n}_L`])];

function shellProbe(offset: number, hide: boolean): PartBuilder {
  return (ctx: PartContext) => {
    // Torso and upper arms, below the neck: a long-sleeved shirt's worth of skin.
    const on = ctx.verticesByBones(TOP_BONES, 0.5);
    const low = ctx.verticesByHeight(ctx.marks.hipY - 0.02 * ctx.rig.H, ctx.marks.neckBase.y - 0.01 * ctx.rig.H);
    for (let v = 0; v < on.length; v++) on[v] &= low[v] & (ctx.body.head[v] < 0.2 ? 1 : 0);
    const tris = ctx.trianglesWhere((a, b, c) => !!(on[a] && on[b] && on[c]));
    const geo = skinnedGeometry(ctx, shellFromBody(ctx, tris, () => offset));
    const mat = new THREE.MeshStandardMaterial({ color: '#3A6EA5', roughness: 0.85, side: THREE.DoubleSide });
    const mesh = createSkinnedMesh(ctx, geo, mat, { name: 'probeShell' });
    return {
      objects: [mesh],
      hide: hide ? hideByVertices(ctx, createHideMask(ctx), on, 'all') : undefined,
      dispose() { geo.dispose(); mat.dispose(); },
    };
  };
}

const tightsProbe: PartBuilder = (ctx) => {
  const h = ctx.asset.helpers.tights;
  const n = h.rIdx.length;
  const pos = new Float32Array(n * 3);
  for (let r = 0; r < n; r++) for (let c = 0; c < 3; c++) pos[r * 3 + c] = ctx.body.pos[h.rIdx[r] * 3 + c];
  const w = weightsFromRefs(ctx, h.rIdx, new Float32Array(n).fill(1), 1);
  const geo = skinnedGeometry(ctx, { position: pos, uv: h.uv, index: h.index, bones: w.bones, weights: w.weights });
  const mat = new THREE.MeshBasicMaterial({ color: '#D2283C', wireframe: true });
  const mesh = createSkinnedMesh(ctx, geo, mat, { name: 'probeTights', castShadow: false });
  return { objects: [mesh], dispose() { geo.dispose(); mat.dispose(); } };
};

/** The first fitted mesh in proxies.bin of a kind (or the one with a key): fitted, skinned, hiding its delete_verts. */
function fittedProbe(match: string): PartBuilder {
  return (ctx) => {
    const list = [...ctx.asset.fitted.values()].filter((p) => p.kind === match || p.key === match).slice(0, 1);
    const meshes: THREE.Mesh[] = [];
    const hide = createHideMask(ctx);
    for (const p of list) {
      const geo = skinnedGeometry(ctx, fitProxy(ctx, p));
      const mesh = createSkinnedMesh(ctx, geo, new THREE.MeshStandardMaterial({ color: '#D2283C', roughness: 0.7, side: THREE.DoubleSide }), { name: p.key });
      meshes.push(mesh);
      if (p.deleteVerts) hideBodyVertices(ctx, hide, p.deleteVerts);
    }
    return {
      objects: meshes,
      hide,
      dispose() { for (const m of meshes) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } },
    };
  };
}

const headProbe: PartBuilder = (ctx) => {
  const none = { headwear: { style: 'none' as const, color: '#000', accent: '#000' }, eyewear: { style: 'none' as const, color: '#000' } };
  const f = ctx.head.frame;
  // Canonical eye half-spacing for this skull, so the lenses sit over the eyes.
  const eyeX = (Math.abs(f.eyeR.x - f.eyeL.x) / 2) / f.scale;
  // The cap stretches to the skull per axis; the glasses keep their lenses round (uniform).
  const cap = buildAccessories({ ...ctx.app, ...none, headwear: { style: 'cap', color: '#2F4858', accent: '#F2C14E' } }, eyeX);
  const glasses = buildAccessories({ ...ctx.app, ...none, eyewear: { style: 'glasses', color: '#1C1C1C', frame: 'full' } }, eyeX);
  const capSpace = canonicalHeadGroup(ctx, true);
  capSpace.add(cap.group);
  const glassSpace = canonicalHeadGroup(ctx);
  glassSpace.add(glasses.group);
  return {
    rigid: [{ bone: 'head', object: capSpace }, { bone: 'head', object: glassSpace }],
    dispose() {
      for (const a of [cap, glasses]) {
        for (const g of a.geometries) g.dispose();
        for (const m of a.materials) m.dispose();
      }
    },
  };
};

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const probe = params.get('probe') ?? 'shell';
  const studio = createHumanStudio(canvas, probe === 'head' ? '#D9D6CE' : '#C9CCC8');
  const r = studio.renderer;
  const asset = await loadHumanAsset();
  const W = r.domElement.width, Hpx = r.domElement.height;

  if (probe === 'head') {
    const one = params.get('golfer');
    const defs: GolferDef[] = one ? one.split(',').map(golferById) : GOLFERS;
    const views: HumanView[] = defs.map((def, i) => {
      const v = createHumanView(asset, def, { debugParts: [headProbe] });
      v.setClipPose('idle', 0);
      v.object.position.x = i * 3;
      studio.scene.add(v.object);
      return v;
    });
    const angles = [0, 50];
    const cw = Math.floor(W / defs.length), ch = Math.floor(Hpx / angles.length);
    const cam = new THREE.PerspectiveCamera(17, cw / ch, 0.05, 50);
    const head = new THREE.Vector3();
    const draw = () => {
      r.setScissorTest(true);
      r.autoClear = false;
      r.setClearColor('#D9D6CE');
      r.clear();
      views.forEach((v, i) => {
        v.bonePosition('head', head);
        const target = new THREE.Vector3(head.x, (v.build.marks.eyeL.y + v.build.marks.eyeR.y) / 2 + 0.01, head.z);
        angles.forEach((deg, row) => {
          r.setViewport(i * cw, Hpx - (row + 1) * ch, cw, ch);
          r.setScissor(i * cw, Hpx - (row + 1) * ch, cw, ch);
          const th = (deg * Math.PI) / 180;
          cam.position.set(target.x + Math.sin(th) * 1.4, target.y + 0.12, target.z - Math.cos(th) * 1.4);
          cam.lookAt(target);
          cam.updateProjectionMatrix();
          studio.key.position.set(target.x - 1.2, target.y + 1.4, target.z - 2.0);
          studio.key.target.position.copy(target);
          r.render(studio.scene, cam);
        });
      });
      r.setScissorTest(false);
    };
    r.setAnimationLoop(draw);
    const fr = views.map((v) => `${v.def.id} ${v.build.head.scale.toFixed(3)}`).join('  ');
    (window as unknown as { __headFrames: unknown }).__headFrames = views.map((v) => {
      const f = v.build.head;
      const e = f.eyeL.clone().add(f.eyeR).multiplyScalar(0.5);
      const r = (x: number) => Math.round(x * 1000) / 1000;
      return { id: v.def.id, eyeToCrown: r(f.crownY - e.y), back: r(f.backZ - e.z), fore: r(f.foreheadZ - e.z), halfW: r(f.halfWidth), eyeHalf: r(Math.abs(f.eyeR.x - f.eyeL.x) / 2), chin: r(f.chinY - e.y), scale3: f.scale3.toArray().map(r), originZminusEye: r(f.origin.z - e.z) };
    });
    humanCaption(root, `Head frame probe: the first renderer's cap and glasses in canonicalHeadGroup. Head scale: ${fr}`, 'bl');
    await Promise.all(views.map((v) => v.ready));
    requestAnimationFrame(() => requestAnimationFrame(ready));
    return;
  }

  const def = golferById(params.get('golfer') ?? 'bo');
  const style = (params.get('style') ?? def.preferredStyle) as ThrowStyle;
  const shot = (params.get('shot') ?? 'drive') as ShotType;
  const rel = throwTiming(style, shot).releaseT;
  const builder = probe === 'tights' ? tightsProbe
    : probe === 'fitted' ? fittedProbe(params.get('key') ?? 'hair')
      : shellProbe(Number(params.get('offset') ?? '0.006'), params.get('hide') !== '0');
  const ch = createHumanView(asset, def, { debugParts: [builder] });
  studio.scene.add(ch.object);
  ch.setPlacement({ x: 0, y: 0, z: 0 }, 0);
  const list = (params.get('frames') ?? `a0,b0.6,b1,f0.25,f${rel},f1`).split(',');
  const frames = list.map((s) => ({ phase: (s[0] === 'a' ? 'address' : s[0] === 'b' ? 'backswing' : 'forward') as ThrowPhase, t: Number(s.slice(1) || '0'), label: s }));
  const cw = Math.floor(W / frames.length), chh = Math.floor(Hpx / 2);
  const cam = new THREE.PerspectiveCamera(22, cw / chh, 0.05, 100);
  const side = def.handedness === 'left' ? -1 : 1;
  const H = def.appearance.heightM;
  const pel = new THREE.Vector3();
  const draw = () => {
    r.setScissorTest(true);
    r.autoClear = false;
    r.setClearColor('#C9CCC8');
    r.clear();
    frames.forEach((f, i) => {
      ch.setThrowPose(style, shot, f.phase, f.t);
      ch.object.updateMatrixWorld(true);
      ch.bonePosition('pelvis', pel);
      for (let row = 0; row < 2; row++) {
        r.setViewport(i * cw, row === 0 ? chh : 0, cw, chh);
        r.setScissor(i * cw, row === 0 ? chh : 0, cw, chh);
        const target = new THREE.Vector3(pel.x, H * 0.6, pel.z);
        if (row === 0) cam.position.set(target.x + side * 5, H * 0.62, target.z - 0.4);
        else cam.position.set(target.x + 0.3 * side, H * 0.66, target.z + 5);
        cam.lookAt(target);
        cam.updateProjectionMatrix();
        studio.aimShadow(new THREE.Vector3(pel.x, H * 0.5, pel.z), 2.5);
        r.render(studio.scene, cam);
      }
    });
    r.setScissorTest(false);
  };
  r.setAnimationLoop(draw);
  const labels = document.createElement('div');
  Object.assign(labels.style, { position: 'absolute', left: '0', right: '0', top: '0', display: 'flex' });
  for (const f of frames) {
    const d = document.createElement('div');
    d.textContent = f.label;
    Object.assign(d.style, { flex: '1', font: '13px Georgia, serif', color: '#343231', padding: '4px 6px' });
    labels.appendChild(d);
  }
  root.appendChild(labels);
  const fitted = probe === 'fitted' ? ` Fitted meshes loaded: ${asset.fitted.size ? [...asset.fitted.keys()].join(', ') : 'none (no proxies.json)'}.` : '';
  humanCaption(root, `${def.name}, ${probe} probe: ${style} ${shot}. Top: side. Bottom: behind. ${ch.triangles()} triangles.${fitted}`, 'bl');
  await ch.ready;
  requestAnimationFrame(() => requestAnimationFrame(ready));
};

export default scene;
