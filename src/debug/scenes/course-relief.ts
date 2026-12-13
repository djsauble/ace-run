/**
 * Shaded relief with contour lines, so terrain shape can be judged, plus the height profile along
 * the centerline against the authored heights.
 * ?course=<id>&hole=<n>[&mode=slope][&trees=1][&interval=<m>]
 */
import { buildHoleWorld, drawReliefMap, SLOPE_CLASSES, worldInternals } from '../../course';
import type { DebugScene } from '../../core/types';
import { el, findCourse, fmtElev, fmtM, fullCanvas, LIME, PAPER, SERIF } from './course-index';

const courseRelief: DebugScene = ({ canvas, root, params, ready }) => {
  const course = findCourse(params.get('course'));
  const number = Number(params.get('hole') ?? '1');
  const hole = course.holes.find((h) => h.number === number);
  if (!hole) throw new Error(`${course.id} has no hole ${number}`);
  const world = buildHoleWorld(course, number);
  const inner = worldInternals(world)!;
  const mode = params.get('mode') === 'slope' ? 'slope' : 'relief';
  const interval = params.get('interval') ? Number(params.get('interval')) : undefined;

  const { ctx, w, h, dpr } = fullCanvas(canvas);
  const pad = 16;
  const mapW = Math.round(w * 0.58) - pad * 1.5;
  const mapH = h - pad * 2;
  const info = drawReliefMap(ctx, world, {
    x: pad, y: pad, width: mapW, height: mapH, padding: 8, pixelRatio: dpr, mode, interval, showTrees: params.get('trees') === '1',
  });
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = 1;
  ctx.strokeRect(pad + 0.5, pad + 0.5, mapW - 1, mapH - 1);

  // Height profile along the centerline, with authored control heights as rings.
  const colX = pad + mapW + pad;
  const colW = w - colX - pad;
  const chartH = Math.round(h * 0.34);
  const chartY = h - pad - chartH;
  ctx.fillStyle = 'rgba(250, 249, 246, 0.06)';
  ctx.fillRect(colX, chartY, colW, chartH);
  const L = world.lengthM.pro;
  let lo = Infinity, hi = -Infinity;
  for (const p of world.path) { lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); }
  const knots = hole.path.map((p, i) => ({ s: inner.path.knotS[i], y: i === 0 ? (p.y ?? 0) : p.y, feat: inner.ground.features(p.x, p.z) }));
  for (const k of knots) if (k.y !== undefined) { lo = Math.min(lo, k.y + k.feat); hi = Math.max(hi, k.y + k.feat); }
  const span = Math.max(4, hi - lo);
  lo -= span * 0.15;
  hi += span * 0.15;
  const cx = (s: number) => colX + 44 + ((colW - 56) * s) / L;
  const cy = (y: number) => chartY + chartH - 22 - ((chartH - 40) * (y - lo)) / (hi - lo);
  ctx.font = `12px ${SERIF}`;
  ctx.fillStyle = PAPER;
  ctx.strokeStyle = 'rgba(250, 249, 246, 0.18)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const step = span > 30 ? 10 : span > 12 ? 5 : span > 5 ? 2 : 1;
  for (let y = Math.ceil(lo / step) * step; y <= hi; y += step) {
    ctx.beginPath();
    ctx.moveTo(cx(0), cy(y));
    ctx.lineTo(cx(L), cy(y));
    ctx.stroke();
    ctx.fillText(`${y} m`, cx(0) - 6, cy(y));
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let s = 0; s <= L; s += L > 200 ? 50 : 25) ctx.fillText(`${s}`, cx(s), chartY + chartH - 18);
  ctx.beginPath();
  world.path.forEach((p, i) => {
    const s = (i / (world.path.length - 1)) * L;
    if (i === 0) ctx.moveTo(cx(s), cy(p.y)); else ctx.lineTo(cx(s), cy(p.y));
  });
  ctx.strokeStyle = LIME;
  ctx.lineWidth = 2;
  ctx.stroke();
  for (const k of knots) {
    if (k.y === undefined) continue;
    ctx.beginPath();
    ctx.arc(cx(k.s), cy(k.y + k.feat), 4, 0, Math.PI * 2);
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  const amS = L - world.lengthM.am;
  ctx.fillStyle = PAPER;
  for (const [s, label] of [[0, 'Pro'], [amS, 'Am']] as [number, string][]) {
    ctx.fillRect(cx(s) - 1, chartY + 8, 2, chartH - 30);
    ctx.textAlign = 'left';
    ctx.fillText(label, cx(s) + 4, chartY + 8);
  }

  const panel = el('div', {
    position: 'absolute', left: `${colX}px`, top: `${pad}px`, width: `${colW}px`, height: `${chartY - pad * 2}px`,
    overflow: 'hidden', fontFamily: SERIF, color: PAPER, fontVariantNumeric: 'lining-nums tabular-nums',
  });
  const head = el('div', { borderLeft: `5px solid ${LIME}`, paddingLeft: '12px' });
  head.append(el('div', { fontSize: '14px', opacity: '0.8' }, `${course.name} · ${course.theme} · ${mode === 'slope' ? 'slope' : 'relief'}`));
  head.append(el('div', { fontSize: '26px', lineHeight: '1.15' }, `${hole.number}. ${hole.name}`));
  head.append(el('div', { fontSize: '16px', marginTop: '4px' },
    `Par ${hole.par} · ${fmtM(L)} · tee ${fmtElev(world.tees.pro.y)} · basket ${fmtElev(world.basket.y)}`));
  panel.append(head);
  const legend = el('div', { fontSize: '14px', marginTop: '14px', lineHeight: '1.5' });
  if (mode === 'slope') {
    for (const c of SLOPE_CLASSES) {
      const row = el('div', { display: 'flex', alignItems: 'center', gap: '8px' });
      row.append(el('span', { display: 'inline-block', width: '22px', height: '12px', background: `rgb(${c.color.join(',')})` }));
      row.append(el('span', {}, c.label));
      legend.append(row);
    }
  } else {
    legend.append(el('div', {}, `Ground from ${fmtElev(info.min)} to ${fmtElev(info.max)} inside the bounds.`));
    legend.append(el('div', {}, `Contours every ${info.interval} m; the darker line every ${info.interval * 5} m.`));
    const bar = el('div', { height: '12px', marginTop: '6px', background: 'linear-gradient(90deg, rgb(70,112,88), rgb(124,154,100), rgb(198,196,140), rgb(190,150,104), rgb(236,226,214))' });
    legend.append(bar);
  }
  legend.append(el('div', { marginTop: '10px', opacity: '0.85' },
    'White lines are the fairway edges, the dashed line the centerline. Below: height along the centerline (lime) against the authored heights plus features (rings).'));
  panel.append(legend);
  root.replaceChildren(panel);
  ready();
};

export default courseRelief;
