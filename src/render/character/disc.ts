/** A small disc for the hand: a lathe profile from the catalog's dimensions. Local +Y is the top. */
import * as THREE from 'three';
import type { DiscDef } from '../../core/types';

export function createHeldDiscMesh(disc: DiscDef): THREE.Mesh {
  const r = disc.diameterM / 2;
  const h = disc.heightM;
  const rim = disc.rimWidthM;
  const prof = [
    new THREE.Vector2(0, h * 0.5),
    new THREE.Vector2(r * 0.5, h * 0.5 + 0.0015),
    new THREE.Vector2(r - rim, h * 0.5),
    new THREE.Vector2(r - rim * 0.25, h * 0.32),
    new THREE.Vector2(r, h * 0.02),
    new THREE.Vector2(r - rim * 0.12, -h * 0.5),
    new THREE.Vector2(r - rim * 0.55, -h * 0.5),
    new THREE.Vector2(r - rim, -h * 0.32),
    new THREE.Vector2(0, -h * 0.32),
  ];
  const geo = new THREE.LatheGeometry(prof, 48);
  const mat = new THREE.MeshPhysicalMaterial({
    color: disc.color,
    roughness: 0.42,
    clearcoat: 0.3,
    clearcoatRoughness: 0.35,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.name = 'heldDisc';
  return mesh;
}
