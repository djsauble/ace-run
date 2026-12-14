import { describe, expect, it } from 'vitest';
import { throwTiming } from '../../../core/constants';
import { Motion, type V3 } from '../motion';
import { throwMotion } from '../throws';

/** The forehand pull's elbow pole before its keys were re-placed for the skinned shoulder. */
const OLD_PULL_POLE: V3 = [0.1, -0.6, -0.9];

/**
 * The forehand drive releases between its release key (u 1.6) and the follow-through (u 1.8), so a
 * pole key pins the release pose where it was before the pull's pole keys moved: the value the old
 * pull pole and the release-side keys interpolate to at release. Changing those keys without
 * re-deriving the pin would put a kink in the elbow right at release.
 */
describe('forehand release pole', () => {
  for (const shot of ['drive', 'roller'] as const) {
    it(`pins the ${shot}'s release pole to what its neighbouring keys give`, () => {
      const release = 1 + throwTiming('forehand', shot).releaseT;
      const re = throwMotion('forehand', shot).tracks.get('re')!;
      const at = (u: number): V3 => {
        const i = re.u.findIndex((k) => Math.abs(k - u) < 1e-9);
        expect(i, `a pole key at u=${u}`).toBeGreaterThanOrEqual(0);
        return re.v[i] as V3;
      };
      const pin = at(release);
      const derived = new Motion([1.3, 1.6, 1.8, 2.0].map((u) => ({ u, re: u === 1.3 ? OLD_PULL_POLE : at(u) })));
      const want = derived.tracks.get('re')!.eval(release, [0, 0, 0]);
      for (let k = 0; k < 3; k++) expect(pin[k]).toBeCloseTo(want[k], 4);
    });
  }
});
