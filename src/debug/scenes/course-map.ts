/**
 * One hole map, large, with a relief-shaded inset, the hole card, and the validator's findings.
 * ?course=<id>&hole=<n>[&tee=am][&units=ft][&lies=1]
 */
import { buildHoleWorld, drawHoleMap, drawReliefMap, validateHole, worldInternals } from '../../course';
import type { DebugScene } from '../../core/types';
import { el, findCourse, fmtElev, fmtM, fullCanvas, LIME, PAPER, SERIF } from './course-index';

const courseMap: DebugScene = ({ canvas, root, params, ready }) => {
  const course = findCourse(params.get('course'));
  const number = Number(params.get('hole') ?? '1');
  const hole = course.holes.find((h) => h.number === number);
  if (!hole) throw new Error(`${course.id} has no hole ${number}`);
  const world = buildHoleWorld(course, number);
  const inner = worldInternals(world)!;
  const check = validateHole(course, hole);
  const tee = params.get('tee') === 'am' ? 'am' : 'pro';
  const units = params.get('units') === 'ft' ? 'ft' : 'm';

  const { ctx, w, h, dpr } = fullCanvas(canvas);
  const pad = 16;
  // ?size=200 draws the map at a HUD-like size to check legibility.
  const size = params.get('size') ? Number(params.get('size')) : 0;
  const mapW = size || Math.round(w * 0.6) - pad * 1.5;
  const mapH = size || h - pad * 2;
  const demo = params.get('lies') === '1';
  const t0 = performance.now();
  drawHoleMap(ctx, world, {
    x: pad, y: pad, width: mapW, height: mapH, padding: 18, pixelRatio: dpr, tee, units,
    lies: demo ? [{ position: world.path[Math.floor(world.path.length * 0.45)], color: '#F2A541' }] : undefined,
    aim: demo ? { from: world.tees[tee], heading: world.tees[tee].heading, landing: world.path[Math.floor(world.path.length * 0.45)] } : undefined,
  });
  const mapMs = performance.now() - t0;
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = 1;
  ctx.strokeRect(pad + 0.5, pad + 0.5, mapW - 1, mapH - 1);

  const colX = size ? Math.round(w * 0.6) : pad + mapW + pad;
  const colW = w - colX - pad;
  const insetSize = Math.min(colW, Math.round(h * 0.42));
  const insetY = h - pad - insetSize;
  const relief = drawReliefMap(ctx, world, { x: colX, y: insetY, width: colW, height: insetSize, padding: 6, pixelRatio: dpr, tee, overlay: true });
  ctx.strokeStyle = PAPER;
  ctx.strokeRect(colX + 0.5, insetY + 0.5, colW - 1, insetSize - 1);

  const panel = el('div', {
    position: 'absolute', left: `${colX}px`, top: `${pad}px`, width: `${colW}px`, height: `${insetY - pad * 2}px`,
    overflow: 'hidden', fontFamily: SERIF, color: PAPER, fontVariantNumeric: 'lining-nums tabular-nums',
  });
  const head = el('div', { borderLeft: `5px solid ${LIME}`, paddingLeft: '12px' });
  head.append(el('div', { fontSize: '14px', opacity: '0.8' }, `${course.name} · ${course.theme}`));
  head.append(el('div', { fontSize: '26px', lineHeight: '1.15' }, `${hole.number}. ${hole.name}`));
  head.append(el('div', { fontSize: '17px', marginTop: '4px' },
    `Par ${hole.par} · ${fmtM(world.lengthM.pro)} pro · ${fmtM(world.lengthM.am)} am · ${fmtElev(world.basket.y - world.tees.pro.y)}`));
  head.append(el('div', { fontSize: '14px', marginTop: '4px', opacity: '0.85', fontStyle: 'italic' }, hole.tip));
  panel.append(head);
  const stats = el('div', { fontSize: '13px', marginTop: '10px', opacity: '0.85' },
    `Trees ${check.trees} · shrubs ${check.shrubs} · rocks ${check.rocks} · narrowest ${check.minWidthM.toFixed(0)} m · air ${check.airGapM.toFixed(1)} m · `
    + `built in ${inner.buildMs.toFixed(0)} ms · map ${mapMs.toFixed(0)} ms · relief ${relief.min.toFixed(1)} to ${relief.max.toFixed(1)} m, contours ${relief.interval} m`);
  panel.append(stats);
  const list = el('ul', { listStyle: 'none', padding: '0', margin: '10px 0 0', fontSize: '13px', lineHeight: '1.35' });
  const item = (kind: 'error' | 'warning', text: string) => {
    const li = el('li', { padding: '3px 8px', marginBottom: '3px', background: kind === 'error' ? '#7A2E24' : 'rgba(250,249,246,0.08)', borderLeft: `3px solid ${kind === 'error' ? '#E86A5A' : '#D9962B'}` });
    li.textContent = `${kind === 'error' ? 'Error' : 'Note'}: ${text}`;
    list.append(li);
  };
  check.errors.forEach((e) => item('error', e));
  check.warnings.forEach((m) => item('warning', m));
  if (!check.errors.length && !check.warnings.length) list.append(el('li', { color: LIME }, 'Validates clean.'));
  panel.append(list);
  root.replaceChildren(panel);
  ready();
};

export default courseMap;
