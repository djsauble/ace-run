/** Tiny DOM helpers. No framework, no virtual DOM: build once, then touch only what changed. */

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c);
  }
  return el;
}

/** Last value written per element, so repeat writes cost a map lookup and no DOM work. */
const lastText = new WeakMap<Node, string>();

export function setText(el: HTMLElement, text: string): void {
  if (lastText.get(el) === text) return;
  lastText.set(el, text);
  el.textContent = text;
}

const lastShown = new WeakMap<HTMLElement, boolean>();

export function setShown(el: HTMLElement, shown: boolean): void {
  if (lastShown.get(el) === shown) return;
  lastShown.set(el, shown);
  el.hidden = !shown;
}

const lastStyle = new WeakMap<HTMLElement, Map<string, string>>();

/** Set one style property only when it changed. For CSS custom properties pass the `--name`. */
export function setStyle(el: HTMLElement, prop: string, value: string): void {
  let m = lastStyle.get(el);
  if (!m) lastStyle.set(el, (m = new Map()));
  if (m.get(prop) === value) return;
  m.set(prop, value);
  el.style.setProperty(prop, value);
}

export function setClass(el: HTMLElement, cls: string, on: boolean): void {
  if (el.classList.contains(cls) !== on) el.classList.toggle(cls, on);
}

/** Device pixels per CSS pixel for this element, counting CSS zoom on its ancestors. */
export function pixelRatio(el: HTMLElement): number {
  const zoom = (el as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
  return Math.min(3, (window.devicePixelRatio || 1) * zoom);
}

/** Size a canvas backing store to its CSS box at the device pixel ratio. Returns true when it changed. */
export function fitCanvas(canvas: HTMLCanvasElement, cssW: number, cssH: number): boolean {
  const dpr = pixelRatio(canvas);
  const w = Math.max(1, Math.round(cssW * dpr));
  const hh = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width === w && canvas.height === hh) return false;
  canvas.width = w;
  canvas.height = hh;
  return true;
}
