/**
 * Clipped hedges (DESIGN §11, Trees and props). In a park, shrubs that stand in a straight row
 * closer than their own width are a hedge, not a line of bushes: they are drawn as one clipped,
 * flat-topped run, as tall and as wide as their canopies (so it still matches what stops a disc),
 * with a gap wherever the row has one. The shrubs stay in the world; only their drawing changes.
 */
import { Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Sphere, Vector3 } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { HoleWorld, ThemeId, TreeInstance } from '../../core/types';

/** Themes whose rows of shrubs are clipped hedges. */
const HEDGE_THEMES: ThemeId[] = ['urban'];
/** Fewest shrubs that make a row, and how far one may stray off the row's line (m). */
const MIN_ROW = 4;
const LINE_TOL_M = 0.35;

export interface HedgeRun {
  /** Indices into world.trees, in order along the run. */
  members: number[];
}

/** Rows of shrubs, each split into runs at its gaps. Node-safe. */
export function findHedges(world: Pick<HoleWorld, 'theme' | 'trees'>): HedgeRun[] {
  if (!HEDGE_THEMES.includes(world.theme)) return [];
  const shrubs: number[] = [];
  world.trees.forEach((t, i) => { if (t.archetype === 'shrub') shrubs.push(i); });
  const T = world.trees;
  // Shrubs closer than their canopies' sum touch.
  const touch = (a: TreeInstance, b: TreeInstance) => Math.hypot(a.x - b.x, a.z - b.z) < 0.95 * (a.canopyRadius + b.canopyRadius);
  const adj = new Map<number, number[]>();
  for (let p = 0; p < shrubs.length; p++) {
    for (let q = p + 1; q < shrubs.length; q++) {
      const a = shrubs[p];
      const b = shrubs[q];
      if (!touch(T[a], T[b])) continue;
      (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
      (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
    }
  }
  const seen = new Set<number>();
  const runs: HedgeRun[] = [];
  for (const s of shrubs) {
    if (seen.has(s) || !adj.has(s)) continue;
    const comp: number[] = [];
    const stack = [s];
    seen.add(s);
    while (stack.length) {
      const c = stack.pop()!;
      comp.push(c);
      for (const n of adj.get(c) ?? []) if (!seen.has(n)) { seen.add(n); stack.push(n); }
    }
    if (comp.length < MIN_ROW) continue;
    // A row: every shrub near one straight line, and no shrub touching more than two others.
    if (comp.some((c) => (adj.get(c)?.length ?? 0) > 2)) continue;
    let mx = 0;
    let mz = 0;
    for (const c of comp) { mx += T[c].x / comp.length; mz += T[c].z / comp.length; }
    let sxx = 0, sxz = 0, szz = 0;
    for (const c of comp) {
      const dx = T[c].x - mx;
      const dz = T[c].z - mz;
      sxx += dx * dx; sxz += dx * dz; szz += dz * dz;
    }
    const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    const ux = Math.cos(ang);
    const uz = Math.sin(ang);
    if (comp.some((c) => Math.abs(-(T[c].x - mx) * uz + (T[c].z - mz) * ux) > LINE_TOL_M)) continue;
    comp.sort((a, b) => (T[a].x - mx) * ux + (T[a].z - mz) * uz - ((T[b].x - mx) * ux + (T[b].z - mz) * uz));
    runs.push({ members: comp });
  }
  return runs;
}

export interface HedgeSystem {
  readonly object: Group;
  readonly count: number;
  dispose(): void;
}

/** Leaves at three scales in world space, darker in the hedge's depths: a clipped, leafy face. */
const HEDGE_PARS_V = /* glsl */ `
varying vec3 vAceW;
`;
/** The rounded block ends shade like the face, so joins between blocks do not show as seams. */
const HEDGE_N = /* glsl */ `
#include <beginnormal_vertex>
if ( abs( objectNormal.x ) < 0.98 ) objectNormal = normalize( vec3( 0.0, objectNormal.y, objectNormal.z ) + vec3( 0.0, 1e-4, 0.0 ) );
`;
const HEDGE_V = /* glsl */ `
#ifdef USE_INSTANCING
  vAceW = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;
#else
  vAceW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
#endif
`;
const HEDGE_PARS_F = /* glsl */ `
varying vec3 vAceW;
float aceHH( vec3 p ) { return fract( sin( dot( p, vec3( 127.1, 311.7, 74.7 ) ) ) * 43758.5453 ); }
float aceHN( vec3 p ) {
  vec3 i = floor( p ), f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( mix( aceHH( i ), aceHH( i + vec3( 1, 0, 0 ) ), f.x ), mix( aceHH( i + vec3( 0, 1, 0 ) ), aceHH( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
    mix( mix( aceHH( i + vec3( 0, 0, 1 ) ), aceHH( i + vec3( 1, 0, 1 ) ), f.x ), mix( aceHH( i + vec3( 0, 1, 1 ) ), aceHH( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
`;
const HEDGE_F = /* glsl */ `
#include <color_fragment>
{
  float leaf = aceHN( vAceW * 9.0 ) * 0.5 + aceHN( vAceW * 23.0 ) * 0.3 + aceHN( vAceW * 2.2 ) * 0.2;
  diffuseColor.rgb *= 0.55 + 0.75 * leaf;
  // Broad patches of newer and older growth along the run.
  float growth = aceHN( vAceW * vec3( 0.45, 0.8, 0.45 ) + 3.7 );
  diffuseColor.rgb *= mix( vec3( 0.85, 0.9, 0.95 ), vec3( 1.12, 1.1, 0.92 ), growth );
}
`;

export function createHedges(world: HoleWorld, runs: HedgeRun[]): HedgeSystem {
  const root = new Group();
  root.name = 'ace-hedges';
  const count = runs.reduce((n, r) => n + r.members.length, 0);
  if (count === 0) return { object: root, count: 0, dispose: () => root.removeFromParent() };
  const geo = new RoundedBoxGeometry(1, 1, 1, 2, 0.12);
  const material = new MeshStandardMaterial({ name: 'ace-hedge', color: '#4a7431', roughness: 0.92 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${HEDGE_PARS_V}`)
      .replace('#include <beginnormal_vertex>', HEDGE_N)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${HEDGE_V}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HEDGE_PARS_F}`)
      .replace('#include <color_fragment>', HEDGE_F);
  };
  material.customProgramCacheKey = () => 'ace-hedge';
  const mesh = new InstancedMesh(geo, material, count);
  mesh.name = 'ace-hedge-blocks';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const T = world.trees;
  const m4 = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const pos = new Vector3();
  const sc = new Vector3();
  const pts: Vector3[] = [];
  let k = 0;
  for (const run of runs) {
    const m = run.members;
    // One block per shrub, reaching halfway to each neighbor; the ends stop at the canopy's edge.
    let width = 0;
    for (const i of m) width += (2 * T[i].canopyRadius) / m.length;
    for (let j = 0; j < m.length; j++) {
      const t = T[m[j]];
      const prev = j > 0 ? T[m[j - 1]] : null;
      const next = j < m.length - 1 ? T[m[j + 1]] : null;
      const a = prev ? { x: (prev.x + t.x) / 2, z: (prev.z + t.z) / 2 } : null;
      const b = next ? { x: (next.x + t.x) / 2, z: (next.z + t.z) / 2 } : null;
      const dx = (b ?? t).x - (a ?? t).x;
      const dz = (b ?? t).z - (a ?? t).z;
      const dl = Math.hypot(dx, dz) || 1;
      const ux = dx / dl;
      const uz = dz / dl;
      const x0 = a ? a.x : t.x - ux * t.canopyRadius * 0.9;
      const z0 = a ? a.z : t.z - uz * t.canopyRadius * 0.9;
      const x1 = b ? b.x : t.x + ux * t.canopyRadius * 0.9;
      const z1 = b ? b.z : t.z + uz * t.canopyRadius * 0.9;
      // Blocks overlap past their rounded ends, so the run reads as one clipped face.
      const len = Math.hypot(x1 - x0, z1 - z0) + (a && b ? 0.5 : a || b ? 0.25 : 0);
      const ground = Math.min(world.heightAt(x0, z0), world.heightAt(x1, z1), t.y) - 0.15;
      const h = t.y + t.height - ground;
      q.setFromAxisAngle(up, -Math.atan2(uz, ux));
      pos.set((x0 + x1) / 2, ground + h / 2, (z0 + z1) / 2);
      sc.set(len, h, width);
      m4.compose(pos, q, sc);
      mesh.setMatrixAt(k++, m4);
      pts.push(new Vector3(x0, ground, z0), new Vector3(x1, ground + h, z1));
    }
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.boundingSphere = new Sphere().setFromPoints(pts);
  mesh.boundingSphere.radius += 3;
  root.add(mesh);
  let disposed = false;
  return {
    object: root,
    count,
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      mesh.dispose();
      geo.dispose();
      material.dispose();
    },
  };
}
