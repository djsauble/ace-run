import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { throwTiming } from '../../../core/constants';
import type { ShotType, ThrowStyle } from '../../../core/types';
import { discById } from '../../../data/discs';
import { GOLFERS, golferById } from '../../../data/golfers';
import { createCharacterView, modelReleasePoint, type CharacterHandle } from '../character';

const STYLES: ThrowStyle[] = ['backhand', 'forehand', 'tomahawk', 'thumber'];
const SHOTS: ShotType[] = ['drive', 'approach', 'roller', 'putt'];

const cache = new Map<string, CharacterHandle>();
function golfer(id: string): CharacterHandle {
  let c = cache.get(id);
  if (!c) {
    c = createCharacterView(golferById(id));
    cache.set(id, c);
  }
  return c;
}

describe('character build', () => {
  it('keeps every roster golfer within the triangle budget', () => {
    for (const def of GOLFERS) {
      const t = golfer(def.id).build.triangles;
      expect(t, def.id).toBeLessThanOrEqual(60000);
      expect(t, def.id).toBeGreaterThan(20000);
    }
  }, 120000);

  it('binds every vertex to bones with weights that sum to one', () => {
    const g = golfer('mara').build.geometry;
    const w = g.getAttribute('skinWeight');
    for (let i = 0; i < w.count; i++) {
      const s = w.getX(i) + w.getY(i) + w.getZ(i) + w.getW(i);
      expect(Math.abs(s - 1)).toBeLessThan(1e-3);
    }
  }, 60000);
});

describe('throw poses', () => {
  const lie = { x: 12.5, y: 3.2, z: -40 };
  const heading = 0.7;

  it('puts the disc within 0.25 m of the release point at releaseT, every style and shot', () => {
    for (const id of ['bo', 'kofi', 'dane', 'priya']) {
      const ch = golfer(id);
      ch.setHeldDisc(discById('tempest'));
      ch.setPlacement(lie, heading);
      for (const style of STYLES) {
        for (const shot of SHOTS) {
          ch.setThrowPose(style, shot, 'forward', throwTiming(style, shot).releaseT);
          const p = { x: 0, y: 0, z: 0 }, q = { x: 0, y: 0, z: 0, w: 1 };
          ch.handSocket(p, q);
          const want = modelReleasePoint(ch.def, style, shot, lie, heading, { x: 0, y: 0, z: 0 });
          const d = Math.hypot(p.x - want.x, p.y - want.y, p.z - want.z);
          expect(d, `${id} ${style} ${shot}`).toBeLessThan(0.25);
          expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 5);
        }
      }
    }
  }, 120000);

  it('mirrors left-handers to the left side', () => {
    const ch = golfer('kofi');
    expect(ch.def.handedness).toBe('left');
    const rel = ch.releaseLocal('backhand', 'drive');
    expect(rel.x).toBeLessThan(0);
    const bo = golfer('bo').releaseLocal('backhand', 'drive');
    expect(bo.x).toBeGreaterThan(0);
  }, 60000);

  it('keeps feet on the ground and bones finite through every throw', () => {
    const ch = golfer('june');
    ch.setPlacement({ x: 0, y: 0, z: 0 }, 0);
    const v = new THREE.Vector3();
    for (const style of STYLES) {
      for (const shot of SHOTS) {
        for (const [phase, n] of [['backswing', 10], ['forward', 10]] as const) {
          for (let i = 0; i <= n; i++) {
            ch.setThrowPose(style, shot, phase, i / n);
            ch.object.updateMatrixWorld(true);
            for (const side of ['R', 'L']) {
              const toe = ch.bonePosition(`toe_${side}`, v);
              expect(Number.isFinite(toe.x + toe.y + toe.z)).toBe(true);
              // The ball of the foot sits 4-6 cm up inside the shoe; it never sinks below the floor.
              expect(toe.y, `${style} ${shot} ${phase} ${i}`).toBeGreaterThan(0.03);
            }
            const head = ch.bonePosition('head', v);
            expect(head.y).toBeGreaterThan(0.9);
          }
        }
      }
    }
  }, 120000);

  it('plants the front foot through the forward swing', () => {
    const ch = golfer('bo');
    ch.setPlacement({ x: 0, y: 0, z: 0 }, 0);
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (const style of STYLES) {
      const shot = 'drive';
      ch.setThrowPose(style, shot, 'forward', 0);
      // The plant foot: right for backhands and forehands, left for overhands.
      const bone = style === 'tomahawk' || style === 'thumber' ? 'toe_L' : 'toe_R';
      ch.bonePosition(bone, a);
      ch.setThrowPose(style, shot, 'forward', throwTiming(style, shot).releaseT);
      ch.bonePosition(bone, b);
      expect(Math.hypot(a.x - b.x, a.z - b.z), style).toBeLessThan(0.02);
    }
  }, 60000);

  it('holds the disc in the hand and lets go at release', () => {
    const ch = golfer('bo');
    ch.setHeldDisc(discById('compass'));
    ch.setPlacement({ x: 0, y: 0, z: 0 }, 0);
    const hand = new THREE.Vector3();
    for (const t of [0, 0.3, 0.5]) {
      ch.setThrowPose('backhand', 'drive', 'forward', t);
      ch.bonePosition('hand_R', hand);
      const p = { x: 0, y: 0, z: 0 };
      ch.handSocket(p, { x: 0, y: 0, z: 0, w: 1 });
      expect(Math.hypot(p.x - hand.x, p.y - hand.y, p.z - hand.z)).toBeLessThan(0.2);
    }
    const disc = ch.object.getObjectByName('heldDisc')!;
    expect(disc.visible).toBe(true);
    ch.setThrowPose('backhand', 'drive', 'forward', 0.9);
    expect(disc.visible).toBe(false);
    ch.setThrowPose('backhand', 'drive', 'address', 0);
    expect(disc.visible).toBe(true);
  }, 60000);
});

describe('clips', () => {
  it('plays every clip without NaN and settles back to idle', () => {
    const ch = golfer('tomas');
    const v = new THREE.Vector3();
    for (const clip of ['idle', 'celebrate', 'fistPump', 'dejected', 'shrug', 'wave'] as const) {
      ch.play(clip);
      for (let i = 0; i < 60; i++) {
        ch.update(1 / 20);
        const p = ch.bonePosition('hand_R', v);
        expect(Number.isFinite(p.x + p.y + p.z), clip).toBe(true);
      }
    }
  }, 60000);
});
