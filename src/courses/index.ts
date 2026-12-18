import type { CourseDef } from '../core/types';
import { cedarHollow } from './cedar-hollow';
import { champoeg } from './champoeg';
import { copperMesa } from './copper-mesa';
import { foundryPark } from './foundry-park';
import { saltgrassLinks } from './saltgrass-links';
import { stagMoor } from './stag-moor';

/** In menu order: easiest first. */
export const COURSES: CourseDef[] = [foundryPark, saltgrassLinks, champoeg, cedarHollow, copperMesa, stagMoor];

export function courseById(id: string): CourseDef {
  const c = COURSES.find((course) => course.id === id);
  if (!c) throw new Error(`unknown course: ${id}`);
  return c;
}
