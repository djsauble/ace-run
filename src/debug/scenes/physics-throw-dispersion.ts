/**
 * Drive dispersion: where a full drive lands at each difficulty when a casual player swings it.
 * Each throw goes through computeRelease with a 3-click press off by a Gaussian timing error and
 * a power press off by a Gaussian power error, then flies in still air.
 *
 *   /?scene=physics-throw-dispersion&golfer=bo&disc=tempest&style=backhand&n=150&timing=45&powersd=0.045
 *
 * timing is one sigma of the release press (ms); powersd is one sigma of the power press.
 */
import { clamp } from '../../core/math';
import { createRng, hashSeed } from '../../core/rng';
import type { DebugScene, DifficultyDef, LieInfo, SwingResult, ThrowStyle } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import { discById } from '../../data/discs';
import { golferById } from '../../data/golfers';
import { simulateThrow } from '../../physics/sim';
import { computeRelease, defaultSetup, perfectSwing } from '../../physics/throwModel';
import { STILL_AIR } from '../../physics/wind';
import { makeTestWorld } from '../../testing/worlds';
import { TUNING } from '../../tuning';

const INK = '#343231';
const PAPER = '#FAF9F6';
const GRID = '#DEDAD2';
const GRID_SOFT = '#ECE9E2';
const SOFT = '#8A867E';
const FONT = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

const ORDER: { id: keyof typeof DIFFICULTIES; color: string }[] = [
  { id: 'rookie', color: '#2E9E5B' },
  { id: 'amateur', color: '#2D7DD2' },
  { id: 'pro', color: '#F28C28' },
  { id: 'tour', color: '#B3202A' },
];

interface Landing { x: number; d: number; restX: number; restD: number }
interface Group { diff: DifficultyDef; color: string; pts: Landing[]; lateralSd: number; distSd: number; meanD: number; within: number }

function num(p: URLSearchParams, k: string, d: number): number {
  const v = p.get(k);
  if (v === null || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** A 3-click swing off by `ms` at the release line and `dp` at the power press. */
function swingFor(ms: number, dp: number, diff: DifficultyDef): SwingResult {
  const sw = TUNING.swing;
  const good = sw.goodMs * diff.sweetSpot;
  const perfect = sw.perfectMs * diff.sweetSpot;
  const timing = clamp(ms / good, -sw.timingClamp, sw.timingClamp);
  const a = Math.abs(ms);
  const quality = a <= perfect ? 'perfect' : a <= good ? 'good' : Math.abs(timing) <= sw.okLimit ? 'ok' : 'poor';
  return { mechanic: 'threeClick', power: clamp(1 + dp, 0, sw.maxPower), timing, path: 0, tempo: 0, quality };
}

const scene: DebugScene = async ({ canvas, params, ready }) => {
  // Let the page finish loading before the long, synchronous run.
  await new Promise((r) => window.setTimeout(r, 0));
  const golfer = golferById(params.get('golfer') ?? 'bo');
  const disc = discById(params.get('disc') ?? 'tempest');
  const style = (params.get('style') ?? golfer.preferredStyle) as ThrowStyle;
  const n = Math.max(10, Math.min(500, Math.round(num(params, 'n', 150))));
  const timingSd = num(params, 'timing', 45);
  const powerSd = num(params, 'powersd', 0.045);

  const world = makeTestWorld({ size: { minX: -150, maxX: 150, minZ: -260, maxZ: 40 }, basket: { x: 0, z: -250 }, cell: 4 });
  const lie: LieInfo = {
    position: { x: 0, y: 0, z: 0 }, surface: 'tee', onTee: true, distanceToBasket: 250, elevationToBasket: 0,
    slopeDeg: 0, obstruction: 0, powerFactor: 1, errorFactor: 1, inCircle1: false, inCircle2: false,
  };
  const setup = defaultSetup(golfer, disc, style, 'drive', 0);

  const t0 = performance.now();
  const ideal = simulateThrow(world, STILL_AIR, disc, computeRelease({ golfer, disc, setup, swing: perfectSwing(1), lie, difficulty: { ...DIFFICULTIES.amateur, errorScale: 0, noiseScale: 0 }, seed: 1 }), { seed: 1 });
  const idealLanding = ideal.events.find((e) => e.type === 'ground')!.position;
  const groups: Group[] = ORDER.map(({ id, color }) => {
    const diff = DIFFICULTIES[id];
    const pts: Landing[] = [];
    for (let i = 0; i < n; i++) {
      // The same human for every difficulty: only the game's response differs.
      const rng = createRng(hashSeed('dispersion', i));
      const swing = swingFor(rng.gauss() * timingSd, rng.gauss() * powerSd, diff);
      const release = computeRelease({ golfer, disc, setup, swing, lie, difficulty: diff, seed: hashSeed('dispersionRelease', i) });
      const r = simulateThrow(world, STILL_AIR, disc, release, { seed: i + 1, maxTime: 12 });
      const g = r.events.find((e) => e.type === 'ground')?.position ?? r.rest.position;
      pts.push({ x: g.x, d: -g.z, restX: r.rest.position.x, restD: -r.rest.position.z });
    }
    const mx = pts.reduce((s, p) => s + p.x, 0) / n;
    const md = pts.reduce((s, p) => s + p.d, 0) / n;
    const lateralSd = Math.sqrt(pts.reduce((s, p) => s + (p.x - mx) ** 2, 0) / n);
    const distSd = Math.sqrt(pts.reduce((s, p) => s + (p.d - md) ** 2, 0) / n);
    const within = pts.filter((p) => Math.hypot(p.x - idealLanding.x, p.d + idealLanding.z) <= 10).length / n;
    return { diff, color, pts, lateralSd, distSd, meanD: md, within };
  });
  const ms = (performance.now() - t0) / (n * ORDER.length + 1);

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
  ctx.fillText('Drive dispersion', 20, 30);
  ctx.font = `15px ${FONT}`;
  ctx.fillText(
    `${golfer.nickname} · ${disc.name} · ${style} drive · ${n} throws per difficulty · ${timingSd} ms timing and ${powerSd} power spread · ${ms.toFixed(2)} ms per throw`,
    190, 30,
  );

  // One shared top view: downrange up the page, the same scale both ways.
  const panels = ORDER.length;
  const gap = 18;
  const top = 64;
  const bottom = H - 150;
  const margin = 56;
  const pw = (W - margin - 20 - gap * (panels - 1)) / panels;
  let minD = Infinity, maxD = -Infinity, maxLat = 15;
  for (const g of groups) {
    for (const p of g.pts) {
      minD = Math.min(minD, p.d);
      maxD = Math.max(maxD, p.d);
      maxLat = Math.max(maxLat, Math.abs(p.x));
    }
  }
  minD = Math.floor((minD - 5) / 10) * 10;
  maxD = Math.ceil((maxD + 5) / 10) * 10;
  maxLat = Math.ceil(maxLat / 10) * 10;
  const scale = Math.min((bottom - top) / (maxD - minD), pw / (2 * maxLat));
  // Same scale both ways; center the landings vertically in whatever height is left.
  const midD = (minD + maxD) / 2;
  const viewLo = midD - (bottom - top) / (2 * scale);
  const viewHi = midD + (bottom - top) / (2 * scale);

  groups.forEach((g, k) => {
    const left = margin + k * (pw + gap);
    const cx = left + pw / 2;
    const tx = (x: number) => cx + x * scale;
    const ty = (d: number) => bottom - (d - viewLo) * scale;
    ctx.fillStyle = '#F3F1EB';
    ctx.fillRect(left, top, pw, bottom - top);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, pw, bottom - top);
    ctx.clip();
    const g0 = Math.ceil(viewLo / 10) * 10;
    for (let d = g0; d <= viewHi; d += 10) line(ctx, left, ty(d), left + pw, ty(d), d % 50 === 0 ? GRID : GRID_SOFT, 1);
    for (let x = -maxLat; x <= maxLat; x += 10) line(ctx, tx(x), top, tx(x), bottom, x === 0 ? '#B9B4AA' : GRID_SOFT, 1);
    // 10 m ring around the perfect landing.
    ctx.strokeStyle = INK;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(tx(idealLanding.x), ty(-idealLanding.z), 10 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = g.color;
    ctx.globalAlpha = 0.7;
    for (const p of g.pts) {
      ctx.beginPath();
      ctx.arc(tx(p.x), ty(p.d), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.moveTo(tx(idealLanding.x), ty(-idealLanding.z) - 6);
    ctx.lineTo(tx(idealLanding.x) + 6, ty(-idealLanding.z));
    ctx.lineTo(tx(idealLanding.x), ty(-idealLanding.z) + 6);
    ctx.lineTo(tx(idealLanding.x) - 6, ty(-idealLanding.z));
    ctx.fill();
    ctx.restore();

    ctx.font = `12px ${FONT}`;
    ctx.fillStyle = INK;
    ctx.textAlign = 'right';
    if (k === 0) for (let d = Math.ceil(viewLo / 20) * 20; d <= viewHi; d += 20) ctx.fillText(`${d} m`, left - 6, ty(d) + 4);
    ctx.textAlign = 'center';
    for (let x = -maxLat + 10; x < maxLat; x += 10) {
      if (x % 20 !== 0) continue;
      ctx.fillText(`${Math.abs(x)}${x < 0 ? ' L' : x > 0 ? ' R' : ''}`, tx(x), bottom + 15);
    }

    ctx.textAlign = 'left';
    ctx.font = `600 15px ${FONT}`;
    ctx.fillStyle = g.color;
    ctx.fillRect(left, bottom + 28, 12, 12);
    ctx.fillStyle = INK;
    ctx.fillText(g.diff.label, left + 18, bottom + 39);
    ctx.font = `13px ${FONT}`;
    const lines = [
      `error ×${g.diff.errorScale}, spread ×${g.diff.noiseScale}, sweet spot ×${g.diff.sweetSpot}`,
      `Landing spread: ${g.lateralSd.toFixed(1)} m sideways, ${g.distSd.toFixed(1)} m long`,
      `Mean carry ${g.meanD.toFixed(0)} m · ${(g.within * 100).toFixed(0)}% within 10 m of perfect`,
    ];
    lines.forEach((t, i) => ctx.fillText(t, left, bottom + 58 + i * 17));
  });

  ctx.fillStyle = SOFT;
  ctx.font = `12px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('First ground contact, top view, downrange up the page. Diamond: the perfect throw. Dashed ring: 10 m around it.', 30, H - 12);
  ready();
};

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string, width: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

export default scene;
