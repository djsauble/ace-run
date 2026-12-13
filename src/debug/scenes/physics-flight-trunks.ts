/**
 * Trunk shapes: the drawn trunk of every variant (grey), the physics trunk (lime), and the old
 * full-height cylinder (dashed), for one mid-size tree of each species. Radius is exaggerated.
 *
 *   /?scene=physics-flight-trunks&size=0.5
 */
import type { DebugScene, SpeciesId, TreeInstance } from '../../core/types';
import { SPECIES } from '../../course/species';
import { trunkRadiusAt } from '../../physics/colliders';
import { fitPoint, fitTree } from '../../render/props/treeFit';
import { needsEz, treeVariant, variantCount } from '../../render/props/treeVariants';

const INK = '#343231';
const PAPER = '#FAF9F6';
const LIME = '#32CD32';
const GREY = '#9C978F';
const FONT = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';

/** Drawn trunk rings (height, radius) in meters, from the variant fitted to the instance. */
function drawn(ez: unknown, species: SpeciesId, v: number, inst: TreeInstance): { y: number; r: number }[] {
  const geo = treeVariant(needsEz(species) ? (ez as Parameters<typeof treeVariant>[0]) : null, species, v);
  const fit = fitTree(geo.metrics, inst);
  const w = geo.lods[0].wood!;
  const p = { x: 0, y: 0, z: 0 };
  const c = { x: 0, y: 0, z: 0 };
  const rings: { y: number; r: number }[] = [];
  for (let i = 0; i < w.position.length / 3; i++) {
    if (w.wood[i * 2] !== 1) continue;
    fitPoint(fit, w.position[i * 3], w.position[i * 3 + 1], w.position[i * 3 + 2], w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], 1, 1, false, p);
    fitPoint(fit, w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], w.center[i * 3], w.center[i * 3 + 1], w.center[i * 3 + 2], 1, 1, false, c);
    const r = Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z);
    const last = rings[rings.length - 1];
    if (last && Math.abs(last.y - c.y) < 1e-6) last.r = Math.max(last.r, r);
    else rings.push({ y: c.y, r });
  }
  return rings.filter((g) => g.y >= 0).sort((a, b) => a.y - b.y);
}

const scene: DebugScene = async ({ canvas, params, ready }) => {
  const ez = await import('@dgreenheck/ez-tree');
  const size = Math.max(0, Math.min(1, Number(params.get('size') ?? 0.5)));
  const species = (Object.keys(SPECIES) as SpeciesId[]).filter((s) => SPECIES[s].archetype !== 'shrub');

  const W = window.innerWidth;
  const H = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.scale(dpr, dpr);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = INK;
  ctx.font = `20px ${FONT}`;
  ctx.fillText('Trunk shapes: drawn variants (grey), physics (lime), old cylinder (dashed)', 24, 34);
  ctx.font = `14px ${FONT}`;
  ctx.fillText(`Mid-size trees (size ${size}). Width exaggerated: each panel spans ±1.5 × trunkRadius.`, 24, 56);

  const cols = 5;
  const rows = Math.ceil(species.length / cols);
  const top = 76;
  const pw = (W - 48) / cols;
  const ph = (H - top - 16) / rows;

  species.forEach((id, i) => {
    const sp = SPECIES[id];
    const lerp = (r: [number, number]) => r[0] + (r[1] - r[0]) * size;
    const height = lerp(sp.height);
    const inst: TreeInstance = {
      id: 0, species: id, archetype: sp.archetype, x: 0, y: 0, z: 0, height,
      trunkRadius: lerp(sp.trunkRadius), canopyRadius: lerp(sp.canopyRadius),
      canopyBottom: sp.archetype === 'snag' ? height : height * lerp(sp.canopyBottom), variant: 0, rotation: 0,
    };
    const x0 = 24 + (i % cols) * pw;
    const y0 = top + Math.floor(i / cols) * ph;
    const cx = x0 + pw / 2;
    const base = y0 + ph - 28;
    const sy = (ph - 56) / height;
    const sx = (pw * 0.42) / (1.5 * inst.trunkRadius);
    const Y = (y: number) => base - y * sy;

    ctx.strokeStyle = '#E3E0D9';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 4, y0 + 4, pw - 8, ph - 8);
    // Crown band, for reference.
    if (sp.archetype !== 'snag') {
      ctx.fillStyle = '#EEF3E6';
      ctx.fillRect(x0 + 5, Y(height), pw - 10, Y(inst.canopyBottom) - Y(height));
    }

    ctx.globalAlpha = 0.45;
    for (let v = 0; v < variantCount(id); v++) {
      const rings = drawn(ez, id, v, inst);
      ctx.beginPath();
      rings.forEach((g, k) => (k ? ctx.lineTo(cx - g.r * sx, Y(g.y)) : ctx.moveTo(cx - g.r * sx, Y(g.y))));
      for (let k = rings.length - 1; k >= 0; k--) ctx.lineTo(cx + rings[k].r * sx, Y(rings[k].y));
      ctx.closePath();
      ctx.fillStyle = GREY;
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Old: a cylinder of trunkRadius to the full height.
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1;
    ctx.strokeRect(cx - inst.trunkRadius * sx, Y(height), 2 * inst.trunkRadius * sx, Y(0) - Y(height));
    ctx.setLineDash([]);

    // New: the tapered column.
    ctx.strokeStyle = LIME;
    ctx.lineWidth = 2.5;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      let last = 0;
      for (let k = 0; k <= 200; k++) {
        const y = (k / 200) * height;
        const r = trunkRadiusAt(inst, y);
        if (r <= 0) break;
        last = y;
        if (k === 0) ctx.moveTo(cx + side * r * sx, Y(y));
        else ctx.lineTo(cx + side * r * sx, Y(y));
      }
      ctx.lineTo(cx, Y(last));
      ctx.stroke();
    }

    ctx.fillStyle = INK;
    ctx.font = `16px ${FONT}`;
    ctx.fillText(`${sp.label}`, x0 + 12, y0 + 24);
    ctx.font = `13px ${FONT}`;
    ctx.fillText(`${height.toFixed(1)} m, r ${inst.trunkRadius.toFixed(2)} m`, x0 + 12, base + 20);
  });

  ready();
};

export default scene;
