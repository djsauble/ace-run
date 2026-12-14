/**
 * Index of every course and hole with links to the course scenes. Also holds small helpers the
 * other course-* scenes share.
 */
import { STRESS_THEMES, stressCourse } from '../../course';
import type { CourseDef, DebugScene } from '../../core/types';
import { COURSES } from '../../courses';

export const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
export const INK = '#343231';
export const PAPER = '#FAF9F6';
export const LIME = '#32CD32';

// Made once: worlds are cached per course object.
const STRESS = STRESS_THEMES.map((t) => stressCourse(t));

export function allCourses(): CourseDef[] {
  return [...COURSES, ...STRESS];
}

export function findCourse(id: string | null): CourseDef {
  const list = allCourses();
  if (!id) return list[0];
  const c = list.find((k) => k.id === id);
  if (!c) throw new Error(`No course "${id}". Known: ${list.map((k) => k.id).join(', ')}.`);
  return c;
}

/** Size the shared canvas to the window and return a context that draws in CSS pixels. */
export function fullCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number; dpr: number } {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, w, h);
  return { ctx, w, h, dpr };
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, style: Partial<CSSStyleDeclaration> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e.style, style);
  if (text !== undefined) e.textContent = text;
  return e;
}

export function fmtM(m: number): string {
  return `${Math.round(m)} m`;
}

export function fmtElev(m: number): string {
  if (Math.abs(m) < 0.05) return '0.0 m';
  return `${m > 0 ? '+' : '−'}${Math.abs(m).toFixed(1)} m`;
}

const courseIndex: DebugScene = ({ canvas, root, ready }) => {
  fullCanvas(canvas);
  const wrap = el('div', { position: 'absolute', inset: '0', overflow: 'auto', padding: '28px 36px', fontFamily: SERIF, color: PAPER });
  wrap.append(el('h1', { fontSize: '30px', fontWeight: '400', marginBottom: '18px' }, 'Courses'));
  for (const c of allCourses()) {
    const sec = el('section', { marginBottom: '20px', borderLeft: `4px solid ${LIME}`, paddingLeft: '14px' });
    sec.append(el('h2', { fontSize: '20px', fontWeight: '400' }, `${c.name} · ${c.theme} · ${c.holes.length} hole${c.holes.length === 1 ? "" : "s"}`));
    const links = el('p', { marginTop: '6px', lineHeight: '1.7' });
    const a = (href: string, text: string) => {
      const k = el('a', { marginRight: '12px', color: PAPER }, text);
      k.href = href;
      return k;
    };
    links.append(a(`?scene=course-sheet&course=${c.id}&page=1`, 'Sheet 1–9'));
    if (c.holes.length > 9) links.append(a(`?scene=course-sheet&course=${c.id}&page=2`, 'Sheet 10–18'));
    for (const hole of c.holes) {
      links.append(a(`?scene=course-map&course=${c.id}&hole=${hole.number}`, `${hole.number}`));
      links.append(a(`?scene=course-relief&course=${c.id}&hole=${hole.number}`, `${hole.number}r`));
    }
    sec.append(links);
    wrap.append(sec);
  }
  root.replaceChildren(wrap);
  ready();
};

export default courseIndex;
