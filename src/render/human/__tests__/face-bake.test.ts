import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GOLFERS } from '../../../data/golfers';
import type { HumanAsset } from '../asset';
import { besidePhoto, FACE_BAKE_JSON, FACE_BAKE_SOURCES, faceBakeKey, type FaceBake } from '../face-bake';

const ROOT = join(__dirname, '..', '..', '..', '..');
const AGAIN = 'run npm run faces to bake the friends\' faces again';

/** What faceBakeKey reads from the asset, from the manifest tools/human-import.mjs writes. */
function assetCounts(): HumanAsset {
  const man = JSON.parse(readFileSync(join(ROOT, 'public/assets/human/human.json'), 'utf8')) as { counts: { body: number }; targets: { name: string }[] };
  return { counts: man.counts, targets: new Map(man.targets.map((t) => [t.name, null])) } as unknown as HumanAsset;
}

function sourcesHash(): string {
  const h = createHash('sha256');
  for (const f of FACE_BAKE_SOURCES) h.update(readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'));
  return h.digest('hex');
}

const photoGolfers = GOLFERS.filter((g) => g.appearance.face);

// A build without friend photos (VITE_FRIEND_PHOTOS=0) has no photo faces, and nothing to check.
describe.skipIf(photoGolfers.length === 0)('baked photo faces', () => {
  for (const def of photoGolfers) {
    it(`${def.id}: the bake matches the data and the fit and warp code`, () => {
      const local = (url: string) => join(ROOT, 'public', url.replace(/^\/+/, ''));
      const path = local(besidePhoto(def.appearance.face!, FACE_BAKE_JSON));
      expect(existsSync(path), `${path} is missing; ${AGAIN}`).toBe(true);
      const bake = JSON.parse(readFileSync(path, 'utf8')) as FaceBake;
      expect(bake.sources, `the face fit or warp code (FACE_BAKE_SOURCES) changed since the bake; ${AGAIN}`).toBe(sourcesHash());
      expect(bake.key, `${def.id}'s face data, skin tone, or body changed since the bake; ${AGAIN}`).toBe(faceBakeKey(def, assetCounts()));
      const png = readFileSync(local(besidePhoto(def.appearance.face!, bake.photo.file)));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([bake.photo.width, bake.photo.height]);
    });
  }

  // The bake tool keys in Chrome and this test keys in Node, whose Math.log, sin, and cos can differ
  // in the last bit; a key that saw that would leave a new friend red however often it was baked.
  it('keys ignore a last-bit difference in any number', () => {
    const def = photoGolfers[0];
    const app = def.appearance;
    const face = app.face!;
    const bump = (v: number) => v * (1 + Number.EPSILON);
    const nudged = { ...def, appearance: { ...app, heightM: bump(app.heightM), face: { ...face, mouth: [bump(face.mouth[0]), face.mouth[1]] as [number, number] } } };
    expect(nudged.appearance.heightM).not.toBe(app.heightM);
    expect(faceBakeKey(nudged, assetCounts())).toBe(faceBakeKey(def, assetCounts()));
  });
});
