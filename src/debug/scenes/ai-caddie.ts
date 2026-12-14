/**
 * The caddie at work on one hole: the planned line of every throw in a perfect bot round, the
 * flight that actually happened, and a scatter of casual-persona drives from the tee.
 *
 *   /?scene=ai-caddie&course=cedar-hollow&hole=9&golfer=bo[&difficulty=amateur][&persona=casual][&n=60][&seed=1][&wind=default][&lie=x,z]
 *
 * Lime: the caddie's perfect line for each throw, ending at the planned rest. White dashes: the
 * throw as flown. Dots: casual drives from the tee, by outcome (a wall counts before a tree). With
 * `lie`, the caddie's plan from that spot too, in sky blue, with its note at the top of the panel.
 */
import { executePlan, PERFECT_PERSONA, planShot, simulateRoundWith, type ThrowTrace } from '../../ai';
import { PLAYER_COLORS } from '../../core/constants';
import { formatToPar } from '../../core/units';
import { createRng, hashSeed } from '../../core/rng';
import type { BotPersona, DebugScene, DifficultyId, RoundConfig, ThrowResult, Vec3, WindPresetId } from '../../core/types';
import { buildHoleWorld, drawHoleMap, holeMapFrame, type HoleMapOptions } from '../../course';
import { COURSES } from '../../courses';
import { DIFFICULTIES, golferById, PERSONAS } from '../../data';
import { makeLie } from '../../game';
import { simulateThrow } from '../../physics/sim';
import { computeRelease } from '../../physics/throwModel';

const INK = '#343231';
const PAPER = '#FAF9F6';
const LIME = '#32CD32';
const SKY = '#7EC8E3';
const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const OUTCOME = {
  fairway: '#FAF9F6',
  rough: '#F2A541',
  tree: '#E86A92',
  wall: '#9B8CF2',
  ob: '#B8432F',
} as const;

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  // Let the page paint before the long synchronous work.
  await new Promise((r) => window.setTimeout(r, 0));
  const course = COURSES.find((c) => c.id === (params.get('course') ?? 'cedar-hollow')) ?? COURSES[0];
  const holeNo = Number(params.get('hole') ?? '1');
  const golfer = golferById(params.get('golfer') ?? 'bo');
  const diffId = (params.get('difficulty') ?? 'amateur') as DifficultyId;
  const persona: BotPersona = PERSONAS[(params.get('persona') ?? 'casual') as BotPersona['id']] ?? PERSONAS.casual;
  const n = Math.max(1, Math.min(300, Number(params.get('n') ?? '60')));
  const seed = Number(params.get('seed') ?? '1');
  const windParam = params.get('wind') ?? 'default';
  const wind = (windParam === 'default' ? course.defaultWind : windParam) as WindPresetId;

  const config: RoundConfig = {
    courseId: course.id,
    holes: [holeNo],
    mode: 'stroke',
    players: [{ name: 'Caddie', golferId: golfer.id, device: 'kbm', swing: 'threeClick', difficulty: diffId, tee: 'pro', color: PLAYER_COLORS[0] }],
    wind,
    timeOfDay: course.defaultTime,
    gimmeM: 3,
    maxOverPar: 4,
    seed,
  };

  // A perfect round: the caddie's own plan, thrown with no swing error.
  const t0 = performance.now();
  const traces: ThrowTrace[] = [];
  const caddieMs: number[] = [];
  let last = performance.now();
  const report = simulateRoundWith(config, [PERFECT_PERSONA], seed, (t) => {
    traces.push(t);
    caddieMs.push(performance.now() - last);
    last = performance.now();
  });
  const roundMs = performance.now() - t0;

  // Casual drives from the tee, all from the caddie's tee plan.
  const tee = traces[0].ctx;
  const plan = planShot(tee);
  const rng = createRng(hashSeed(seed, 'scatter'));
  const drives: { rest: Vec3; kind: keyof typeof OUTCOME }[] = [];
  const world = buildHoleWorld(course, holeNo);
  const disc = tee.bag.find((d) => d.id === plan.setup.discId)!;
  for (let i = 0; i < n; i++) {
    const play = executePlan(persona, rng, tee, plan, 'threeClick');
    const release = computeRelease({ golfer, disc, setup: play.setup, swing: play.swing, lie: tee.lie, difficulty: DIFFICULTIES[diffId], seed: hashSeed(seed, 'scatterRelease', i) });
    const r = simulateThrow(world, tee.wind, disc, release, { seed: hashSeed(seed, 'scatterSim', i) });
    const p = r.rest.position;
    const tree = r.events.some((e) => e.type === 'trunk' || e.type === 'foliage');
    const wall = r.events.some((e) => e.type === 'wall');
    const ob = r.rest.inWater || world.obAt(p.x, p.z) === 1;
    const s = r.rest.surface;
    drives.push({ rest: p, kind: ob ? 'ob' : wall ? 'wall' : tree ? 'tree' : s === 'fairway' || s === 'green' ? 'fairway' : 'rough' });
  }

  // The caddie from a spot the URL names, in the tee's wind.
  const lieParam = params.get('lie')?.split(',').map(Number);
  const extra = lieParam && lieParam.length === 2 && lieParam.every(Number.isFinite)
    ? planShot({ ...tee, lie: makeLie(tee.world, lieParam[0], lieParam[1], false, golfer) })
    : null;

  /* Canvas. */
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const pad = 16 * dpr;
  const mapW = Math.round(W * 0.62 * dpr) - pad;
  const mapH = canvas.height - pad * 2;
  const opts: HoleMapOptions = { x: pad, y: pad, width: mapW, height: mapH, padding: 24 * dpr, pixelRatio: 1, units: 'm' };
  drawHoleMap(ctx, world, opts);
  const frame = holeMapFrame(world, opts, canvas.width, canvas.height);
  const sc = (x: number, z: number) => frame.toScreen(x, z);

  // Scatter first, so the lines sit on top.
  for (const d of drives) {
    const p = sc(d.rest.x, d.rest.z);
    ctx.fillStyle = OUTCOME[d.kind];
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1 * dpr;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.2 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  traces.forEach((t, i) => {
    const pred = t.play.plan.prediction;
    // Planned air path, then on to the planned rest.
    ctx.strokeStyle = LIME;
    ctx.lineWidth = 3 * dpr;
    ctx.beginPath();
    for (let k = 0; k < pred.count; k++) {
      const p = sc(pred.points[k * 3], pred.points[k * 3 + 2]);
      if (k === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    const pr = sc(pred.rest.x, pred.rest.z);
    ctx.lineTo(pr.x, pr.y);
    ctx.stroke();
    ring(ctx, pr.x, pr.y, 5 * dpr, LIME);
    // The throw as flown.
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash([5 * dpr, 4 * dpr]);
    trail(ctx, t.result, sc);
    ctx.setLineDash([]);
    const ar = sc(t.result.rest.position.x, t.result.rest.position.z);
    ctx.fillStyle = PAPER;
    ctx.beginPath();
    ctx.arc(ar.x, ar.y, 3.5 * dpr, 0, Math.PI * 2);
    ctx.fill();
    // Throw number at the lie.
    const lp = sc(t.ctx.lie.position.x, t.ctx.lie.position.z);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(lp.x, lp.y, 9 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = LIME;
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
    ctx.fillStyle = PAPER;
    ctx.font = `600 ${11 * dpr}px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), lp.x, lp.y + 0.5 * dpr);
  });

  if (extra) {
    const pred = extra.prediction;
    ctx.strokeStyle = SKY;
    ctx.lineWidth = 3 * dpr;
    ctx.beginPath();
    for (let k = 0; k < pred.count; k++) {
      const p = sc(pred.points[k * 3], pred.points[k * 3 + 2]);
      if (k === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    const pr = sc(pred.rest.x, pred.rest.z);
    ctx.lineTo(pr.x, pr.y);
    ctx.stroke();
    ring(ctx, pr.x, pr.y, 5 * dpr, SKY);
    const lp = sc(lieParam![0], lieParam![1]);
    ctx.fillStyle = SKY;
    ctx.beginPath();
    ctx.arc(lp.x, lp.y, 6 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }

  /* Panel. */
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    position: 'absolute', left: `${Math.round(W * 0.62) + 8}px`, top: '16px', right: '16px', bottom: '16px', overflow: 'hidden',
    fontFamily: SERIF, color: PAPER, fontVariantNumeric: 'lining-nums tabular-nums', fontSize: '15px', lineHeight: '1.35',
  } satisfies Partial<CSSStyleDeclaration>);
  const head = document.createElement('div');
  Object.assign(head.style, { borderLeft: `5px solid ${LIME}`, paddingLeft: '12px', marginBottom: '12px' });
  const player = report.players[0];
  const hole = course.holes.find((h) => h.number === holeNo)!;
  head.innerHTML = `
    <div style="font-size:14px;opacity:.8">${course.name} · ${golfer.name} · ${DIFFICULTIES[diffId].label} · ${wind} wind</div>
    <div style="font-size:26px">${hole.number}. ${hole.name}</div>
    <div style="font-size:17px">Par ${hole.par} · ${world.lengthM.pro.toFixed(0)} m · perfect round ${player.scores[0]} (${formatToPar(player.toPar)})</div>`;
  panel.append(head);
  if (extra) {
    const e = document.createElement('div');
    Object.assign(e.style, { borderLeft: `5px solid ${SKY}`, paddingLeft: '12px', marginBottom: '12px' });
    e.innerHTML = `<span style="opacity:.75">From ${lieParam![0].toFixed(1)}, ${lieParam![1].toFixed(1)} · ${extra.kind} · ${(extra.power * 100).toFixed(0)}%</span><br>${escape(extra.note)}`;
    panel.append(e);
  }
  const list = document.createElement('ol');
  Object.assign(list.style, { margin: '0 0 14px 0', paddingLeft: '22px' });
  traces.forEach((t, i) => {
    const li = document.createElement('li');
    li.style.marginBottom = '7px';
    const r = t.record;
    li.innerHTML = `<span style="opacity:.75">${r.lieSurface}, ${r.distanceToBasket.toFixed(0)} m · ${r.disc} ${r.shot} at ${(r.plannedPower * 100).toFixed(0)}% · ${caddieMs[i].toFixed(0)} ms</span><br>${escape(t.play.plan.note)}<br><span style="opacity:.75">thrown ${r.distanceThrownM.toFixed(0)} m, ${r.distanceLeftM.toFixed(1)} m left${r.callouts.length ? ` · ${r.callouts.join(', ')}` : ''}</span>`;
    list.append(li);
  });
  panel.append(list);
  const counts = { fairway: 0, rough: 0, tree: 0, wall: 0, ob: 0 };
  let dist = 0;
  for (const d of drives) {
    counts[d.kind]++;
    dist += Math.hypot(d.rest.x - tee.lie.position.x, d.rest.z - tee.lie.position.z);
  }
  const sum = document.createElement('div');
  sum.innerHTML = `<div style="font-size:17px;margin-bottom:4px">${n} ${persona.label.toLowerCase()} drives: ${escape(plan.note)}</div>`
    + `<div>${legend(OUTCOME.fairway, `fairway or green ${counts.fairway}`)} ${legend(OUTCOME.rough, `rough ${counts.rough}`)} `
    + `${legend(OUTCOME.tree, `touched a tree ${counts.tree}`)} ${legend(OUTCOME.wall, `met a wall ${counts.wall}`)} ${legend(OUTCOME.ob, `out or wet ${counts.ob}`)}</div>`
    + `<div style="opacity:.75;margin-top:4px">mean ${(dist / n).toFixed(0)} m · round ${roundMs.toFixed(0)} ms</div>`;
  panel.append(sum);
  root.append(panel);
  ready();
};

function ring(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
}

function trail(ctx: CanvasRenderingContext2D, r: ThrowResult, sc: (x: number, z: number) => { x: number; y: number }): void {
  ctx.beginPath();
  for (let k = 0; k < r.count; k++) {
    const p = sc(r.samples[k * 7], r.samples[k * 7 + 2]);
    if (k === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
}

function legend(color: string, text: string): string {
  return `<span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:${color};border:1px solid ${PAPER};margin-right:5px;vertical-align:-1px"></span>${escape(text)}`;
}

function escape(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

export default scene;
