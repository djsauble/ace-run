/**
 * Flight chart: every catalog disc on the same throw, top view and side view.
 *
 *   /?scene=physics-flight-chart&power=75&hyzer=0&nose=-1&launch=9&wind=5&winddir=head&hand=right&disc=tempest,mirage
 *
 * winddir is head, tail, left, right (the way the wind blows toward), or degrees the wind blows
 * toward relative to the throw (0 tail, 90 right, 180 head).
 */
import type { DebugScene, DiscDef, SurfaceType, Vec3, WindField } from '../../core/types';
import { DISCS } from '../../data/discs';
import { flightShape, releaseFromAngles, simulateThrowWith, type FlightShape } from '../../physics/sim';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';

const INK = '#343231';
const PAPER = '#FAF9F6';
const LIME = '#32CD32';
const GRID = '#D8D5CE';
const GRID_FT = '#E9E6DF';
const FONT = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const FT = 3.28084;

interface Flight {
  disc: DiscDef;
  speed: number;
  shape: FlightShape;
  /** x (lateral, + right), d (downrange), y (height above ground) per sample. */
  pts: Float32Array;
  count: number;
  firstGround: number;
}

function num(p: URLSearchParams, k: string, d: number): number {
  const v = p.get(k);
  if (v === null || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** Full-drive release speed from DESIGN §6. */
function driveSpeed(disc: DiscDef, power: number): number {
  const t = TUNING.throw;
  const vDrive = t.driveBase + t.drivePerPower * power;
  return vDrive * (t.discFactorBase + t.discFactorSpan * Math.min(1, disc.speed / t.discFactorRefSpeed)) * t.shotFactor.drive;
}

function windRelDeg(s: string | null): number {
  switch (s ?? 'head') {
    case 'head': return 180;
    case 'tail': return 0;
    case 'right': return 90;
    case 'left': return -90;
    default: return Number.isFinite(Number(s)) ? Number(s) : 180;
  }
}

function constantWind(heading: number, speed: number): WindField {
  const wx = Math.sin(heading) * speed;
  const wz = -Math.cos(heading) * speed;
  return {
    state: { heading, speed, gust: 0 },
    sample(_x: number, _y: number, _z: number, _t: number, out: Vec3): Vec3 {
      out.x = wx; out.y = 0; out.z = wz;
      return out;
    },
  };
}

const chart: DebugScene = ({ canvas, params, ready }) => {
  const power = num(params, 'power', 75);
  const hyzer = num(params, 'hyzer', 0);
  const nose = num(params, 'nose', -1);
  const launch = num(params, 'launch', 9);
  const spin = num(params, 'spin', 0.5);
  const windSpeed = num(params, 'wind', 0);
  const windDir = windRelDeg(params.get('winddir'));
  const hand = params.get('hand') === 'left' ? 'left' : 'right';
  const forehand = params.get('style') === 'forehand';
  const surface = (params.get('surface') ?? 'fairway') as SurfaceType;
  const only = params.get('disc')?.split(',');
  const spinSign: 1 | -1 = (hand === 'right') !== forehand ? -1 : 1;

  const world = makeTestWorld({
    size: { minX: -200, maxX: 200, minZ: -320, maxZ: 40 },
    basket: { x: 0, z: -310 },
    surface,
    cell: 4,
  });
  const wind = constantWind((windDir * Math.PI) / 180, windSpeed);
  const discs = only ? DISCS.filter((d) => only.includes(d.id)) : DISCS;

  const flights: Flight[] = discs.map((disc) => {
    const speed = driveSpeed(disc, power);
    const release = releaseFromAngles(disc, {
      position: { x: 0, y: 1, z: 0 },
      speed,
      heading: 0,
      hyzerDeg: hyzer,
      launchDeg: launch,
      noseDeg: nose,
      spinRatio: spin,
      spinSign,
    });
    const r = simulateThrowWith(world, wind, disc, release, { seed: 1 }, []);
    const pts = new Float32Array(r.count * 3);
    for (let i = 0; i < r.count; i++) {
      pts[i * 3] = r.samples[i * 7];
      pts[i * 3 + 1] = -r.samples[i * 7 + 2];
      pts[i * 3 + 2] = r.samples[i * 7 + 1];
    }
    return { disc, speed, shape: flightShape(r, 0), pts, count: r.count, firstGround: r.firstGround };
  });

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);

  // Extents, rounded to the grid.
  let maxD = 60;
  let maxLat = 10;
  let maxH = 6;
  for (const f of flights) {
    for (let i = 0; i < f.count; i++) {
      maxD = Math.max(maxD, f.pts[i * 3 + 1]);
      maxLat = Math.max(maxLat, Math.abs(f.pts[i * 3]));
      maxH = Math.max(maxH, f.pts[i * 3 + 2]);
    }
  }
  maxD = Math.ceil((maxD + 5) / 20) * 20;
  maxLat = Math.ceil((maxLat + 3) / 10) * 10;
  maxH = Math.ceil((maxH + 1) / 2) * 2;

  /* Title. */
  ctx.fillStyle = INK;
  ctx.font = `600 20px ${FONT}`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Flight chart', 20, 30);
  ctx.font = `15px ${FONT}`;
  const windText = windSpeed > 0 ? `wind ${windSpeed} m/s ${params.get('winddir') ?? 'head'}` : 'no wind';
  ctx.fillText(
    `${hand === 'right' ? 'RH' : 'LH'}${forehand ? 'FH' : 'BH'} · power ${power} · hyzer ${hyzer}° · launch ${launch}° · nose ${nose}° · spin ${spin} · ${windText} · ${surface}`,
    150, 30,
  );

  /* Top view: downrange up the page, like a maker's chart. */
  const top = { x: 60, y: 60, w: 440, h: H - 100 };
  const tx = (lat: number) => top.x + top.w / 2 + (lat / maxLat) * (top.w / 2);
  const ty = (d: number) => top.y + top.h - (d / maxD) * top.h;
  ctx.save();
  ctx.font = `12px ${FONT}`;
  for (let ft = 0; ft <= maxD * FT; ft += 50) {
    const y = ty(ft / FT);
    line(ctx, top.x, y, top.x + top.w, y, GRID_FT, 1);
    ctx.fillStyle = '#8A867E';
    ctx.textAlign = 'left';
    ctx.fillText(`${ft} ft`, top.x + top.w + 6, y + 4);
  }
  for (let m = 0; m <= maxD; m += 10) {
    const y = ty(m);
    line(ctx, top.x, y, top.x + top.w, y, GRID, m % 50 === 0 ? 1.5 : 1);
    ctx.fillStyle = INK;
    ctx.textAlign = 'right';
    ctx.fillText(`${m} m`, top.x - 6, y + 4);
  }
  for (let l = -maxLat; l <= maxLat; l += 10) {
    const x = tx(l);
    line(ctx, x, top.y, x, top.y + top.h, l === 0 ? '#A9A59C' : GRID, l === 0 ? 1.5 : 1);
    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.abs(l)}${l === 0 ? '' : l < 0 ? ' L' : ' R'}`, x, top.y + top.h + 16);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.fillText('Top view. Lateral scale is stretched.', top.x, top.y - 8);
  ctx.restore();

  for (const f of flights) {
    path(ctx, f, (i) => tx(f.pts[i * 3]), (i) => ty(f.pts[i * 3 + 1]));
    const land = f.firstGround >= 0 ? f.firstGround : f.count - 1;
    dot(ctx, tx(f.pts[land * 3]), ty(f.pts[land * 3 + 1]), f.disc.color, 3);
    dot(ctx, tx(f.pts[(f.count - 1) * 3]), ty(f.pts[(f.count - 1) * 3 + 1]), f.disc.color, 4.5);
  }
  // Labels at the rest points, nudged apart.
  const labels = flights.map((f) => ({
    f,
    x: tx(f.pts[(f.count - 1) * 3]),
    y: ty(f.pts[(f.count - 1) * 3 + 1]),
  }));
  labels.sort((a, b) => a.y - b.y);
  const placed: { x: number; y: number; w: number }[] = [];
  ctx.font = `600 12px ${FONT}`;
  for (const l of labels) {
    const w = ctx.measureText(l.f.disc.name).width + 6;
    const left = l.x > top.x + top.w / 2;
    let lx = left ? l.x - w - 6 : l.x + 6;
    let ly = l.y - 6;
    for (let tries = 0; tries < 40; tries++) {
      const hit = placed.find((p) => Math.abs(p.y - ly) < 13 && lx < p.x + p.w && lx + w > p.x);
      if (!hit) break;
      ly = hit.y + 13;
    }
    lx = Math.max(top.x, Math.min(top.x + top.w - w, lx));
    placed.push({ x: lx, y: ly, w });
    if (Math.abs(ly - (l.y - 6)) > 2) line(ctx, l.x, l.y, left ? lx + w : lx, ly + 4, '#A9A59C', 1);
    ctx.fillStyle = 'rgba(250,249,246,0.85)';
    ctx.fillRect(lx - 1, ly - 6, w, 13);
    ctx.fillStyle = INK;
    ctx.textAlign = 'left';
    ctx.fillText(l.f.disc.name, lx + 2, ly + 4);
  }

  /* Side view. */
  const side = { x: 610, y: 60, w: W - 650, h: 210 };
  const sx = (d: number) => side.x + (d / maxD) * side.w;
  const sy = (h: number) => side.y + side.h - (h / maxH) * side.h;
  ctx.save();
  ctx.font = `12px ${FONT}`;
  for (let m = 0; m <= maxD; m += 10) {
    const x = sx(m);
    line(ctx, x, side.y, x, side.y + side.h, GRID, m % 50 === 0 ? 1.5 : 1);
    if (m % 20 === 0) {
      ctx.fillStyle = INK;
      ctx.textAlign = 'center';
      ctx.fillText(`${m} m`, x, side.y + side.h + 16);
      ctx.fillStyle = '#8A867E';
      ctx.fillText(`${Math.round(m * FT)} ft`, x, side.y + side.h + 30);
    }
  }
  for (let h = 0; h <= maxH; h += 2) {
    const y = sy(h);
    line(ctx, side.x, y, side.x + side.w, y, h === 0 ? '#A9A59C' : GRID, h === 0 ? 1.5 : 1);
    ctx.fillStyle = INK;
    ctx.textAlign = 'right';
    ctx.fillText(`${h} m`, side.x - 6, y + 4);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.fillText('Side view. Height above the ground.', side.x, side.y - 8);
  ctx.restore();
  for (const f of flights) path(ctx, f, (i) => sx(f.pts[i * 3 + 1]), (i) => sy(f.pts[i * 3 + 2]));

  /* Table. */
  const tb = { x: side.x - 20, y: side.y + side.h + 58 };
  const cols = [0, 22, 112, 222, 270, 378, 430, 494, 552, 606, 660];
  const head = ['', 'Disc', 'Numbers', 'm/s', 'Total', 'Carry', spinSign === -1 ? 'Drift R' : 'Drift L', spinSign === -1 ? 'End L' : 'End R', 'Apex', 'Air s'];
  ctx.font = `600 13px ${FONT}`;
  ctx.fillStyle = INK;
  head.forEach((h, i) => ctx.fillText(h, tb.x + cols[i], tb.y));
  line(ctx, tb.x, tb.y + 6, tb.x + cols[cols.length - 1] + 40, tb.y + 6, INK, 1);
  const rowH = Math.min(19, (H - tb.y - 30) / Math.max(1, flights.length));
  ctx.font = `13px ${FONT}`;
  const sorted = [...flights].sort((a, b) => b.shape.total - a.shape.total);
  sorted.forEach((f, r) => {
    const y = tb.y + 8 + (r + 1) * rowH - 4;
    ctx.fillStyle = f.disc.color;
    ctx.fillRect(tb.x + 2, y - 10, 14, 11);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    ctx.strokeRect(tb.x + 2.5, y - 9.5, 13, 10);
    ctx.fillStyle = INK;
    const drift = spinSign === -1 ? f.shape.peakRight : -minLateral(f);
    const end = spinSign === -1 ? f.shape.finalLeft : -f.shape.finalLeft;
    const cells = [
      '',
      f.disc.name,
      `${f.disc.speed} / ${f.disc.glide} / ${f.disc.turn} / ${f.disc.fade}`,
      f.speed.toFixed(1),
      `${f.shape.total.toFixed(0)} (${Math.round(f.shape.total * FT)} ft)`,
      f.shape.carry.toFixed(0),
      Math.max(0, drift).toFixed(1),
      end.toFixed(1),
      f.shape.apex.toFixed(1),
      f.shape.airTime.toFixed(1),
    ];
    cells.forEach((c, i) => ctx.fillText(c, tb.x + cols[i], y));
  });
  ctx.fillStyle = LIME;
  ctx.fillRect(20, H - 14, 60, 4);
  ctx.fillStyle = INK;
  ctx.font = `12px ${FONT}`;
  ctx.fillText('Small dot: first ground contact. Large dot: rest.', 90, H - 8);

  ready();
};

function minLateral(f: Flight): number {
  const end = f.firstGround >= 0 ? f.firstGround : f.count - 1;
  let m = 0;
  for (let i = 0; i <= end; i++) m = Math.min(m, f.pts[i * 3]);
  return m;
}

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string, w: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, r: number): void {
  ctx.fillStyle = color;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/** A dark casing under the disc color keeps pale and dark discs readable on paper. */
function path(ctx: CanvasRenderingContext2D, f: Flight, px: (i: number) => number, py: (i: number) => number): void {
  for (const [color, width] of [[INK, 4], [f.disc.color, 2.2]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(px(0), py(0));
    for (let i = 1; i < f.count; i++) ctx.lineTo(px(i), py(i));
    ctx.stroke();
  }
}

export default chart;
