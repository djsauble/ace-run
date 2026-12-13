/**
 * A grid of screenshots, for comparing many cameras or a before and after at once.
 *
 *   /?scene=render-terrain-sheet&imgs=/shots/a.png,/shots/b.png,/shots/c.png,/shots/d.png&cols=2
 *
 * imgs: comma-separated image URLs, drawn left to right, top to bottom, each labeled with its file
 * name. cols: columns (default 2). crop=x,y,w,h crops every image (source pixels).
 */
import type { DebugScene } from '../../core/types';

function load(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const scene: DebugScene = async ({ canvas, params, ready }) => {
  const srcs = (params.get('imgs') ?? '').split(',').filter(Boolean);
  const imgs = await Promise.all(srcs.map(load));
  const cols = Math.max(1, Number(params.get('cols') ?? 2));
  const rows = Math.max(1, Math.ceil(srcs.length / cols));
  const W = window.innerWidth;
  const H = window.innerHeight;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#343231';
  ctx.fillRect(0, 0, W, H);
  const pw = Math.floor(W / cols);
  const ph = Math.floor(H / rows);
  const first = imgs.find((i) => i);
  const crop = (params.get('crop') ?? `0,0,${first?.width ?? 1},${first?.height ?? 1}`).split(',').map(Number);
  const [cx, cy, cw, ch] = crop;
  const scale = Math.min(pw / cw, ph / ch);
  imgs.forEach((img, i) => {
    const x = (i % cols) * pw;
    const y = Math.floor(i / cols) * ph;
    if (img) ctx.drawImage(img, cx, cy, cw, ch, x, y, Math.floor(cw * scale), Math.floor(ch * scale));
    ctx.fillStyle = 'rgba(52, 50, 49, 0.8)';
    ctx.fillRect(x, y, Math.min(pw, 420), 20);
    ctx.fillStyle = img ? '#FAF9F6' : '#E86A92';
    ctx.font = '13px ui-monospace, Menlo, monospace';
    ctx.fillText((srcs[i].split('/').pop() ?? '') + (img ? '' : ' (missing)'), x + 6, y + 14);
  });
  ready();
};

export default scene;
