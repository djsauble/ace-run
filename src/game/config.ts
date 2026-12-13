import { DEFAULT_GIMME_M, DEFAULT_MAX_OVER_PAR, PLAYER_COLORS } from '../core/constants';
import type { RoundConfig } from '../core/types';
import { COURSES } from '../courses';
import { DEFAULT_DIFFICULTY } from '../data/difficulty';

/** One player, the first course, all its holes, stroke play, and the course's own wind and light. */
export function defaultRoundConfig(): RoundConfig {
  const course = COURSES[0];
  return {
    courseId: course.id,
    holes: course.holes.map((h) => h.number),
    mode: 'stroke',
    players: [
      {
        name: 'Player 1',
        golferId: 'bo',
        device: 'kbm',
        swing: 'threeClick',
        difficulty: DEFAULT_DIFFICULTY,
        tee: 'pro',
        color: PLAYER_COLORS[0],
      },
    ],
    wind: course.defaultWind,
    timeOfDay: course.defaultTime,
    gimmeM: DEFAULT_GIMME_M,
    maxOverPar: DEFAULT_MAX_OVER_PAR,
    seed: 1,
  };
}
