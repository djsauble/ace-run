import type { CourseDef } from '../core/types';
import { cedarHollow } from './cedar-hollow';
import { copperMesa } from './copper-mesa';
import { saltgrassLinks } from './saltgrass-links';

/** In menu order: easiest first. */
export const COURSES: CourseDef[] = [saltgrassLinks, cedarHollow, copperMesa];

export function courseById(id: string): CourseDef {
  const c = COURSES.find((course) => course.id === id);
  if (!c) throw new Error(`unknown course: ${id}`);
  return c;
}
