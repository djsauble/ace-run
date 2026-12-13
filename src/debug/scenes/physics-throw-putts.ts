/**
 * Putting lab: make chance against distance for a few golfers and difficulties, and where a
 * spread of human putts meets the basket, seen from above and from the front.
 *
 *   /?scene=physics-throw-putts&d=8&golfer=bo&difficulty=amateur&n=160&wind=0&winddir=90
 *
 * The basket views fly `n` putts from `d` meters with the casual timing and power spread that
 * makeChance uses. winddir is degrees the wind blows toward, relative to the putt (90 is right).
 */
import { BASKET } from '../../core/constants';
import type { DebugScene, DifficultyDef, GolferDef, HoleWorld, LieInfo, ThrowResult, WindField } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { BASKET_PARAMS } from '../../physics/basket';
import { puttSpread, solvePutt } from '../../physics/putt';
import { createWindField, STILL_AIR } from '../../physics/wind';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';

const INK = '#343231';
const PAPER = '#FAF9F6';
const LIME = '#32CD32';
const MISS = '#C8553D';
const GRID = '#DEDAD2';
const SOFT = '#8A867E';
const FONT = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

const DISTANCES = [2, 3, 4, 5, 6, 7.5, 9, 10, 12, 14, 16, 18, 20];

interface Series { label: string; golfer: GolferDef; diff: DifficultyDef; color: string; dash: number[]; values: number[] }

function num(p: URLSearchParams, k: string, d: number): number {
  const v = p.get(k);
  if (v === null || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function green(d: number): HoleWorld {
  return makeTestWorld({ basket: { x: 0, z: -d }, size: 60, cell: 1, greenRadius: 25 });
}

function lieOn(world: HoleWorld): LieInfo {
  const d = Math.hypot(world.basket.x, world.basket.z);
  return {
    position: { x: 0, y: 0, z: 0 }, surface: 'green', onTee: false, distanceToBasket: d, elevationToBasket: 0,
    slopeDeg: 0, obstruction: 0, powerFactor: 1, errorFactor: 1, inCircle1: d <= 10, inCircle2: d <= 20,
  };
}

const scene: DebugScene = async ({ canvas, params, ready }) => {
  // Let the page finish loading before the long, synchronous solve.
  await new Promise((r) => window.setTimeout(r, 0));
  const dist = num(params, 'd', 8);
  const n = Math.max(10, Math.min(400, Math.round(num(params, 'n', 160))));
  const golfer = golferById(params.get('golfer') ?? 'bo');
  const diff = DIFFICULTIES[(params.get('difficulty') ?? 'amateur') as keyof typeof DIFFICULTIES] ?? DIFFICULTIES.amateur;
  const windSpeed = num(params, 'wind', 0);
  const windRel = (num(params, 'winddir', 90) * Math.PI) / 180;

  const windFor = (world: HoleWorld): WindField =>
    windSpeed > 0 ? createWindField({ heading: windRel, speed: windSpeed, gust: 0.3 }, world, 1) : STILL_AIR;

  /* Chart data. */
  const series: Series[] = [
    { label: 'Deadbolt, putting 95', golfer: golferById('priya'), diff: DIFFICULTIES.amateur, color: '#2D7DD2', dash: [], values: [] },
    { label: 'Steady, putting 75', golfer: golferById('bo'), diff: DIFFICULTIES.amateur, color: INK, dash: [], values: [] },
    { label: 'Southpaw, putting 66', golfer: golferById('kofi'), diff: DIFFICULTIES.amateur, color: '#B3202A', dash: [], values: [] },
    { label: 'Steady on Rookie', golfer: golferById('bo'), diff: DIFFICULTIES.rookie, color: '#2E9E5B', dash: [6, 4], values: [] },
    { label: 'Steady on Pro', golfer: golferById('bo'), diff: DIFFICULTIES.pro, color: '#F28C28', dash: [6, 4], values: [] },
    { label: 'Steady on Tour', golfer: golferById('bo'), diff: DIFFICULTIES.tour, color: '#6C4AB6', dash: [6, 4], values: [] },
  ];
  const t0 = performance.now();
  let solves = 0;
  for (const d of DISTANCES) {
    const world = green(d);
    const lie = lieOn(world);
    const wind = windFor(world);
    for (const s of series) {
      s.values.push(solvePutt(world, wind, s.golfer, discById(s.golfer.putterId), lie, s.diff).makeChance);
      solves++;
    }
  }
  const msPerSolve = (performance.now() - t0) / solves;

  /* Basket views. */
  const world = green(dist);
  const lie = lieOn(world);
  const wind = windFor(world);
  const disc = discById(golfer.putterId);
  const sol = solvePutt(world, wind, golfer, disc, lie, diff);
  const putts = puttSpread(world, wind, golfer, disc, lie, diff, sol.setup, sol.power, n);
  const made = putts.filter((r) => r.rest.inBasket).length;

  /* Canvas. */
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

  ctx.fillStyle = INK;
  ctx.font = `600 20px ${FONT}`;
  ctx.fillText('Putting', 20, 30);
  ctx.font = `15px ${FONT}`;
  const windText = windSpeed > 0 ? `wind ${windSpeed} m/s toward ${num(params, 'winddir', 90)}° off the line` : 'still air';
  ctx.fillText(
    `Make chance: ${TUNING.putt.makeChanceSamples} seeded putts, ${TUNING.putt.chanceTimingSdMs} ms timing and ${TUNING.putt.chancePowerSd} power spread · ${windText} · ${msPerSolve.toFixed(1)} ms per solve`,
    110, 30,
  );

  drawChart(ctx, series, { x: 70, y: 70, w: Math.min(560, W * 0.44), h: H - 170 });

  const right = 70 + Math.min(560, W * 0.44) + 70;
  const panelW = W - right - 30;
  const half = Math.min(panelW, (H - 130) / 2 - 10);
  ctx.fillStyle = INK;
  ctx.font = `600 15px ${FONT}`;
  ctx.fillText(`${golfer.nickname}, ${diff.label}, ${dist} m: ${made} of ${putts.length} holed (makeChance ${(sol.makeChance * 100).toFixed(0)}%)`, right, 62);
  ctx.font = `13px ${FONT}`;
  ctx.fillStyle = SOFT;
  ctx.fillText(`Solved: power ${(sol.power * 100).toFixed(0)}%, launch ${sol.setup.launchDeg.toFixed(1)}°. Lime holed, red missed.`, right, 80);
  drawTop(ctx, world, putts, { x: right, y: 92, w: panelW, h: half });
  drawFront(ctx, world, putts, { x: right, y: 92 + half + 24, w: panelW, h: H - (92 + half + 24) - 30 });

  ready();
};

interface Box { x: number; y: number; w: number; h: number }

function drawChart(ctx: CanvasRenderingContext2D, series: Series[], b: Box): void {
  const maxD = 20;
  const tx = (d: number) => b.x + (d / maxD) * b.w;
  const ty = (p: number) => b.y + b.h - p * b.h;

  // Balance targets for Amateur, casual, putting 75 (DESIGN §19).
  ctx.fillStyle = 'rgba(50, 205, 50, 0.12)';
  ctx.fillRect(tx(0), ty(1), tx(3.3) - tx(0), ty(0.97) - ty(1));
  ctx.fillRect(tx(3.3), ty(0.8), tx(10) - tx(3.3), ty(0.65) - ty(0.8));
  ctx.fillRect(tx(10), ty(0.35), tx(20) - tx(10), ty(0.18) - ty(0.35));

  ctx.font = `12px ${FONT}`;
  ctx.lineWidth = 1;
  for (let p = 0; p <= 1.0001; p += 0.1) {
    line(ctx, b.x, ty(p), b.x + b.w, ty(p), GRID, 1);
    ctx.fillStyle = INK;
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(p * 100)}%`, b.x - 6, ty(p) + 4);
  }
  for (let d = 0; d <= maxD; d += 2) {
    line(ctx, tx(d), b.y, tx(d), b.y + b.h, d === 10 || d === 20 ? '#B9B4AA' : GRID, d === 10 || d === 20 ? 1.5 : 1);
    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.fillText(`${d} m`, tx(d), b.y + b.h + 16);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = SOFT;
  ctx.fillText('Circle 1', tx(10) - 50, b.y + 14);
  ctx.fillText('Circle 2', tx(20) - 50, b.y + 14);
  ctx.fillText('Shaded: the balance targets for an Amateur, casual player, putting 75.', b.x, b.y + b.h + 36);

  for (const s of series) {
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.setLineDash(s.dash);
    ctx.beginPath();
    DISTANCES.forEach((d, i) => (i ? ctx.lineTo(tx(d), ty(s.values[i])) : ctx.moveTo(tx(d), ty(s.values[i]))));
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = s.color;
    DISTANCES.forEach((d, i) => {
      ctx.beginPath();
      ctx.arc(tx(d), ty(s.values[i]), 2.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // Legend, bottom left inside the plot where the curves are low.
  let ly = b.y + b.h - series.length * 18 - 8;
  const lx = b.x + 12;
  ctx.fillStyle = 'rgba(250, 249, 246, 0.9)';
  ctx.fillRect(lx - 6, ly - 14, 210, series.length * 18 + 8);
  ctx.font = `13px ${FONT}`;
  for (const s of series) {
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.setLineDash(s.dash);
    line(ctx, lx, ly - 4, lx + 22, ly - 4, s.color, 2);
    ctx.restore();
    ctx.fillStyle = INK;
    ctx.textAlign = 'left';
    ctx.fillText(s.label, lx + 30, ly);
    ly += 18;
  }
}

/** Where each putt first comes within reach of the basket, or crosses the pole plane, seen from above. */
function drawTop(ctx: CanvasRenderingContext2D, world: HoleWorld, putts: ThrowResult[], b: Box): void {
  const R = 0.8;
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const k = Math.min(b.w, b.h) / (2 * R);
  const px = (x: number) => cx + x * k;
  const pz = (z: number) => cy + z * k;
  ctx.fillStyle = '#F1EFE9';
  ctx.fillRect(cx - R * k, cy - R * k, 2 * R * k, 2 * R * k);
  ctx.strokeStyle = GRID;
  for (let g = -0.8; g <= 0.801; g += 0.2) {
    line(ctx, px(g), pz(-R), px(g), pz(R), GRID, 1);
    line(ctx, px(-R), pz(g), px(R), pz(g), GRID, 1);
  }
  const ring = (r: number, color: string, width: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(cx, cy, r * k, 0, Math.PI * 2);
    ctx.stroke();
  };
  ring(BASKET.trayRadius, '#8C8C8C', 2);
  ring(BASKET.bandRadius, '#D4A62A', 3);
  const heart = chainRadius(BASKET.chainTopRadius, 1.12);
  ring(heart, '#9A9A9A', 1);
  ring(chainRadius(BASKET.innerChainTopRadius, 1.12), '#B8B8B8', 1);
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(2, BASKET.poleRadius * k), 0, Math.PI * 2);
  ctx.fill();

  const bx = world.basket.x, bz = world.basket.z;
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - R * k, cy - R * k, 2 * R * k, 2 * R * k);
  ctx.clip();
  for (const r of putts) {
    // First touch of the basket; a clean miss shows where it crossed the pole plane.
    const touch = r.events.find((e) => e.type === 'chains' || e.type === 'pole' || e.type === 'band' || e.type === 'cage');
    let x = NaN, z = NaN;
    if (touch) {
      x = touch.position.x - bx;
      z = touch.position.z - bz;
    } else {
      const s = r.samples;
      for (let i = 1; i < r.count; i++) {
        const za = s[(i - 1) * 7 + 2] - bz, zb = s[i * 7 + 2] - bz;
        if (za > 0 && zb <= 0) {
          const f = za / (za - zb);
          x = s[(i - 1) * 7] + f * (s[i * 7] - s[(i - 1) * 7]) - bx;
          z = 0;
          break;
        }
      }
    }
    if (Number.isFinite(x)) dot(ctx, px(x), pz(z), r.rest.inBasket ? LIME : MISS, 3);
  }
  ctx.restore();
  // The putt comes from below.
  line(ctx, cx, pz(R) - 4, cx, pz(R) - 28, INK, 2);
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.moveTo(cx, pz(R) - 34);
  ctx.lineTo(cx - 5, pz(R) - 26);
  ctx.lineTo(cx + 5, pz(R) - 26);
  ctx.fill();
  ctx.fillStyle = SOFT;
  ctx.font = `12px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('Top view, putt travels up the page: first touch of the basket, or the pole plane for a clean miss. 20 cm grid.', b.x, b.y + b.h + 14);
}

/** Height and offset as each putt passes the front of the tray, looking down the putt. */
function drawFront(ctx: CanvasRenderingContext2D, world: HoleWorld, putts: ThrowResult[], b: Box): void {
  const xr = 0.8;
  const y0 = 0.4, y1 = 1.8;
  const k = Math.min(b.w / (2 * xr), b.h / (y1 - y0));
  const cx = b.x + b.w / 2;
  const px = (x: number) => cx + x * k;
  const py = (y: number) => b.y + b.h - (y - y0) * k;
  ctx.fillStyle = '#F1EFE9';
  ctx.fillRect(px(-xr), py(y1), 2 * xr * k, (y1 - y0) * k);
  // Silhouette: band, chains, tray, pole.
  ctx.fillStyle = '#D4A62A';
  ctx.fillRect(px(-BASKET.bandRadius), py(BASKET.bandTop), 2 * BASKET.bandRadius * k, (BASKET.bandTop - BASKET.bandBottom) * k);
  ctx.strokeStyle = '#9A9A9A';
  ctx.lineWidth = 1;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    for (let y = BASKET.chainBottomHeight; y <= BASKET.chainTopHeight + 1e-9; y += 0.02) {
      const r = chainRadius(BASKET.chainTopRadius, y) * side;
      if (y === BASKET.chainBottomHeight) ctx.moveTo(px(r), py(y));
      else ctx.lineTo(px(r), py(y));
    }
    ctx.stroke();
  }
  ctx.fillStyle = '#8C8C8C';
  ctx.fillRect(px(-BASKET.trayRadius), py(BASKET.trayRimHeight), 2 * BASKET.trayRadius * k, BASKET.trayDepth * k);
  ctx.fillRect(px(-0.012), py(BASKET.bandTop), 0.024 * k, (BASKET.bandTop - y0) * k);

  const bx = world.basket.x, by = world.basket.y, bz = world.basket.z;
  const front = BASKET.trayRadius;
  ctx.save();
  ctx.beginPath();
  ctx.rect(px(-xr), py(y1), 2 * xr * k, (y1 - y0) * k);
  ctx.clip();
  for (const r of putts) {
    const s = r.samples;
    for (let i = 1; i < r.count; i++) {
      const za = s[(i - 1) * 7 + 2] - bz, zb = s[i * 7 + 2] - bz;
      if (za > front && zb <= front) {
        const f = (za - front) / (za - zb);
        const x = s[(i - 1) * 7] + f * (s[i * 7] - s[(i - 1) * 7]) - bx;
        const y = s[(i - 1) * 7 + 1] + f * (s[i * 7 + 1] - s[(i - 1) * 7 + 1]) - by;
        dot(ctx, px(x), py(y), r.rest.inBasket ? LIME : MISS, 3);
        break;
      }
    }
  }
  ctx.restore();
  ctx.fillStyle = SOFT;
  ctx.font = `12px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('Front view, looking down the putt: where each putt crosses the front of the tray.', b.x, b.y + b.h + 14);
}

/** The basket's chain curtain radius at a height, as the collider sees it. */
function chainRadius(top: number, y: number): number {
  const f = Math.max(0, Math.min(1, (y - BASKET.chainBottomHeight) / (BASKET.chainTopHeight - BASKET.chainBottomHeight)));
  return BASKET.chainBottomRadius + (top - BASKET.chainBottomRadius) * Math.pow(f, BASKET_PARAMS.chainSag);
}

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string, width: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, r: number): void {
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.8;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

export default scene;
