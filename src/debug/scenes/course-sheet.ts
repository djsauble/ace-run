/**
 * Nine hole maps per page, each with its number, par, and length.
 * ?course=<id>&page=1|2[&units=ft]
 */
import { buildHoleWorld, drawHoleMap } from '../../course';
import type { DebugScene } from '../../core/types';
import { findCourse, fullCanvas, INK, LIME, PAPER, SERIF } from './course-index';

const courseSheet: DebugScene = ({ canvas, params, ready, root }) => {
  const course = findCourse(params.get('course'));
  const page = params.get('page') === '2' ? 2 : 1;
  const units = params.get('units') === 'ft' ? 'ft' : 'm';
  const holes = course.holes.filter((h) => h.number > (page - 1) * 9 && h.number <= page * 9);
  const { ctx, w, h, dpr } = fullCanvas(canvas);
  root.replaceChildren();
  const top = 44;
  const pad = 10;
  ctx.fillStyle = PAPER;
  ctx.font = `22px ${SERIF}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const par = course.holes.reduce((s, k) => s + k.par, 0);
  ctx.fillText(`${course.name} · holes ${(page - 1) * 9 + 1}–${page * 9} · course par ${par}`, pad + 4, top / 2);
  ctx.fillStyle = LIME;
  ctx.fillRect(pad, top - 6, 60, 3);

  // Holes are tall once turned tee-up, so a wide screen gets one row of nine.
  const wide = w / (h - top) > 1.4;
  const cols = wide ? 9 : 3;
  const rows = wide ? 1 : 3;
  const cellW = (w - pad * (cols + 1)) / cols;
  const cellH = (h - top - pad * (rows + 1)) / rows;
  const label = 30;
  if (holes.length === 0) {
    ctx.fillStyle = PAPER;
    ctx.font = `18px ${SERIF}`;
    ctx.fillText(`${course.name} has no holes on page ${page}.`, pad + 4, top + 40);
  }
  holes.forEach((hole, k) => {
    const c = k % cols;
    const r = Math.floor(k / cols);
    const x = pad + c * (cellW + pad);
    const y = top + pad + r * (cellH + pad);
    const world = buildHoleWorld(course, hole.number);
    ctx.fillStyle = PAPER;
    ctx.fillRect(x, y, cellW, label);
    ctx.fillStyle = INK;
    ctx.font = `bold 15px ${SERIF}`;
    ctx.textAlign = 'left';
    ctx.fillText(`${hole.number}`, x + 8, y + label / 2);
    ctx.font = `13px ${SERIF}`;
    ctx.textAlign = 'right';
    const len = units === 'ft' ? `${Math.round(world.lengthM.pro * 3.28084)} ft` : `${Math.round(world.lengthM.pro)} m`;
    ctx.fillText(`Par ${hole.par} · ${len}`, x + cellW - 8, y + label / 2);
    drawHoleMap(ctx, world, { x, y: y + label, width: cellW, height: cellH - label, padding: 8, pixelRatio: dpr, units });
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
  });
  ready();
};

export default courseSheet;
