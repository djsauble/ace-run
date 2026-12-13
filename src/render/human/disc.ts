/** A held disc: a lathe profile from the catalog dimensions. Local +Y is the flight plate. */
import * as THREE from 'three';
import type { DiscDef } from '../../core/types';

export function createHeldDisc(disc: DiscDef): THREE.Mesh {
  const r = disc.diameterM / 2, h = disc.heightM, rim = disc.rimWidthM;
  const prof = [
    [0, h * 0.5], [r * 0.5, h * 0.5 + 0.0015], [r - rim, h * 0.5], [r - rim * 0.25, h * 0.32], [r, h * 0.02],
    [r - rim * 0.12, -h * 0.5], [r - rim * 0.55, -h * 0.5], [r - rim, -h * 0.32], [0, -h * 0.32],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const mesh = new THREE.Mesh(
    new THREE.LatheGeometry(prof, 48),
    new THREE.MeshPhysicalMaterial({ color: disc.color, roughness: 0.42, clearcoat: 0.3, clearcoatRoughness: 0.35, side: THREE.DoubleSide }),
  );
  mesh.castShadow = true;
  mesh.name = 'heldDisc';
  return mesh;
}
