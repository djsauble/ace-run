import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { GolferAppearance, GolferDef } from '../../../core/types';
import { golferById } from '../../../data/golfers';
import { FRIENDS } from '../../../data/friends';
import { buildAccessories, HAT_CUT } from '../accessories';
import { createCharacterView } from '../character';
import { beardMask, facialLength } from '../hair';

function variant(id: string, change: (a: GolferAppearance) => void): GolferDef {
  const base = golferById('bo');
  const a: GolferAppearance = JSON.parse(JSON.stringify(base.appearance));
  change(a);
  return { ...base, id: `bo-${id}`, appearance: a };
}

function finite(g: THREE.BufferGeometry): boolean {
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count * p.itemSize; i++) if (!Number.isFinite(p.array[i])) return false;
  return true;
}

describe('new appearance options build', () => {
  const cases: [string, (a: GolferAppearance) => void][] = [
    ['flatCap', (a) => { a.headwear = { style: 'flatCap', color: '#4B525E', accent: '#424852' }; }],
    ['fedora', (a) => { a.headwear = { style: 'fedora', color: '#161616', accent: '#262626', under: '#202020' }; }],
    ['sunHat', (a) => { a.headwear = { style: 'sunHat', color: '#B0A383', accent: '#8C8169', under: '#E3AE82' }; }],
    ['buttonUp', (a) => { a.top = { style: 'buttonUp', color: '#167271', accent: '#C8D2CC', pattern: 'plaid', patternColor: '#0D4446', under: '#1D2A5C' }; }],
    ['hoodUp', (a) => { a.top = { style: 'hoodie', color: '#585541', accent: '#3A382C', hoodUp: true }; a.headwear = { style: 'beanie', color: '#141416', accent: '#1E1E22' }; }],
    ['chinStrap', (a) => { a.facialHair = { style: 'chinStrap', color: '#7A6048', length: 0.6 }; }],
    ['longBeard', (a) => { a.facialHair = { style: 'beard', color: '#4A3526', length: 1 }; }],
    ['boot', (a) => { a.shoes = { style: 'boot', color: '#5A3E28', accent: '#2A1E14', sole: '#1E1A16' }; a.bottom.style = 'pants'; }],
    ['canvas', (a) => { a.shoes = { style: 'canvas', color: '#1C1C1E', accent: '#2C2C2E', sole: '#F0EEE8' }; }],
  ];
  for (const [name, change] of cases) {
    it(`${name}: within budget, finite, skinned`, () => {
      const ch = createCharacterView(variant(name, change));
      const b = ch.build;
      expect(b.triangles, name).toBeLessThanOrEqual(60000);
      expect(finite(b.geometry), name).toBe(true);
      for (const g of b.accessories.geometries) expect(finite(g), name).toBe(true);
      const w = b.geometry.getAttribute('skinWeight');
      for (let i = 0; i < w.count; i += 7) {
        expect(Math.abs(w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i) - 1)).toBeLessThan(1e-3);
      }
      ch.dispose();
    }, 60000);
  }

  it('the new hats have their own parts: a brim under the crown, and the sun hat a flap and a cord', () => {
    for (const style of ['flatCap', 'fedora', 'sunHat'] as const) {
      const a = variant(style, (x) => { x.headwear = { style, color: '#444444', accent: '#222222', under: '#AA7755' }; }).appearance;
      const acc = buildAccessories(a);
      const n = acc.group.children.length;
      expect(n, style).toBeGreaterThanOrEqual(style === 'sunHat' ? 7 : style === 'fedora' ? 4 : 3);
      // The underside material is its own color.
      const colors = acc.materials.map((m) => '#' + (m as THREE.MeshPhysicalMaterial).color.getHexString().toUpperCase());
      expect(colors, style).toContain('#AA7755');
      expect(HAT_CUT[style][0], style).toBeGreaterThan(HAT_CUT[style][1] - 0.02);
    }
  });

  it('a brim underside defaults to the hat color', () => {
    const a = variant('cap', (x) => { x.headwear = { style: 'fedora', color: '#123456', accent: '#654321' }; }).appearance;
    const acc = buildAccessories(a);
    const colors = new Set(acc.materials.map((m) => (m as THREE.MeshPhysicalMaterial).color.getHexString()));
    expect(colors.size).toBe(2);
  });
});

describe('eyewear', () => {
  it('centers every frame style on the eyes it is given', () => {
    for (const frame of ['full', 'thin', 'halfRim'] as const) {
      for (const eyeX of [0.03, 0.033]) {
        const a = variant(frame, (x) => { x.eyewear = { style: 'glasses', color: '#222222', frame }; x.headwear.style = 'none'; }).appearance;
        const acc = buildAccessories(a, eyeX);
        // Lens shapes are the flat meshes; their centers sit on the eye line, either side of the nose.
        const lenses = acc.group.children.filter((m) => (m as THREE.Mesh).geometry.type === 'ShapeGeometry') as THREE.Mesh[];
        expect(lenses, frame).toHaveLength(2);
        for (const l of lenses) {
          l.geometry.computeBoundingBox();
          const c = l.geometry.boundingBox!.getCenter(new THREE.Vector3());
          expect(Math.abs(Math.abs(c.x) - eyeX), `${frame} x`).toBeLessThan(0.004);
          expect(Math.abs(c.y), `${frame} y`).toBeLessThan(0.008);
        }
      }
    }
  });
});

describe('facial hair', () => {
  it('length defaults by style and stays in 0..1', () => {
    expect(facialLength({ style: 'beard', color: '#000000' })).toBeCloseTo(0.25);
    expect(facialLength({ style: 'longBeard', color: '#000000' })).toBeCloseTo(0.85);
    expect(facialLength({ style: 'beard', color: '#000000', length: 3 })).toBe(1);
  });

  it('a chin strap covers the jaw line and under the chin, but not the cheeks, lip, or nape', () => {
    const at = (x: number, y: number, z: number) => beardMask(x, y, z, 'chinStrap', 0.3);
    expect(at(0.066, -0.04, -0.005)).toBeGreaterThan(0.5); // jaw, below the ear
    expect(at(0, -0.12, -0.045)).toBeGreaterThan(0.5); // under the chin
    expect(at(0.04, -0.03, -0.07)).toBeLessThan(0.1); // cheek
    expect(at(0, -0.052, -0.1)).toBeLessThan(0.1); // upper lip
    expect(at(0, -0.106, 0.06)).toBeLessThan(0.05); // back of the neck
    // The front of the chin is painted, but the mesh leaves it to the photo.
    expect(at(0, -0.1, -0.075)).toBeGreaterThan(0.5);
    expect(beardMask(0, -0.1, -0.075, 'chinStrap', 0.3, true)).toBeLessThan(0.2);
  });
});

describe('friends', () => {
  it('build with every option they use', () => {
    for (const def of FRIENDS) {
      const ch = createCharacterView(def);
      expect(ch.build.triangles, def.id).toBeLessThanOrEqual(60000);
      expect(ch.build.accessories.geometries.length, def.id).toBeGreaterThan(0);
      ch.dispose();
    }
  }, 120000);
});
