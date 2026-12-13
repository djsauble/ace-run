/**
 * Two screenshots side by side, for before-and-after checks, with an optional crop, zoom, and an
 * amplified difference.
 *
 *   /?scene=render-props-compare&a=/shots/x-before.png&b=/shots/x-after.png&crop=0,200,640,360&diff=1
 *
 * crop=x,y,w,h is in source pixels. diff=1 adds a third panel: |a - b| times `gain` (default 4).
 * stack=1 puts the panels above each other instead of side by side.
 */
import type { DebugScene } from '../../core/types';

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  const [a, b] = await Promise.all([load(params.get('a') ?? ''), load(params.get('b') ?? '')]);
  const crop = (params.get('crop') ?? `0,0,${a.width},${a.height}`).split(',').map(Number);
  const [cx, cy, cw, ch] = crop;
  const diff = params.get('diff') === '1';
  const stack = params.get('stack') === '1';
  const gain = Number(params.get('gain') ?? 4);
  const panels = diff ? 3 : 2;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const label = 18;
  const pw = stack ? W : Math.floor(W / panels);
  const ph = stack ? Math.floor(H / panels) - label : H - label;
  const scale = Math.min(pw / cw, ph / ch);
  const dw = Math.floor(cw * scale);
  const dh = Math.floor(ch * scale);
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#343231';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = scale < 1;
  const place = (i: number) => (stack ? { x: 0, y: i * (ph + label) } : { x: i * pw, y: 0 });
  const names = [params.get('la') ?? 'before', params.get('lb') ?? 'after', `difference x${gain}`];
  const draw = (img: CanvasImageSource, i: number) => {
    const p = place(i);
    ctx.drawImage(img, cx, cy, cw, ch, p.x, p.y + label, dw, dh);
    ctx.fillStyle = '#FAF9F6';
    ctx.font = '14px ui-monospace, Menlo, monospace';
    ctx.fillText(names[i], p.x + 6, p.y + 14);
  };
  draw(a, 0);
  draw(b, 1);
  if (diff) {
    const read = (img: HTMLImageElement) => {
      const c = document.createElement('canvas');
      c.width = cw;
      c.height = ch;
      const x = c.getContext('2d')!;
      x.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
      return x.getImageData(0, 0, cw, ch);
    };
    const da = read(a);
    const db = read(b);
    const out = new ImageData(cw, ch);
    let sum = 0;
    for (let i = 0; i < da.data.length; i += 4) {
      for (let k = 0; k < 3; k++) {
        const d = Math.abs(da.data[i + k] - db.data[i + k]);
        sum += d;
        out.data[i + k] = Math.min(255, d * gain);
      }
      out.data[i + 3] = 255;
    }
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    c.getContext('2d')!.putImageData(out, 0, 0);
    const p = place(2);
    ctx.drawImage(c, 0, 0, cw, ch, p.x, p.y + label, dw, dh);
    ctx.fillStyle = '#FAF9F6';
    ctx.font = '14px ui-monospace, Menlo, monospace';
    const mean = sum / (cw * ch * 3);
    ctx.fillText(`${names[2]} (mean ${mean.toFixed(2)})`, p.x + 6, p.y + 14);
    (window as unknown as { __COMPARE__: unknown }).__COMPARE__ = { mean };
  }
  root.replaceChildren();
  ready();
};

export default scene;
