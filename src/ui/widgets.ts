/** Menu building blocks: buttons and option rows. Each returns its element and a refresh. */
import { h, setText } from './dom';
import type { Nav, NavItem } from './nav';

export interface Row {
  el: HTMLElement;
  item: NavItem;
  refresh(): void;
}

export function button(nav: Nav, label: string, activate: () => void, cls = ''): Row {
  const el = h('button', `btn ${cls}`.trim(), label);
  el.type = 'button';
  const item = nav.add({ el, activate });
  return { el, item, refresh: () => {} };
}

export interface ChoiceOpts {
  label: string;
  value: () => string;
  adjust: (dir: -1 | 1) => void;
  /** Extra line under the value, such as a blurb. */
  note?: () => string;
  disabled?: () => boolean;
  /** Called on confirm instead of stepping forward. */
  activate?: () => void;
  cls?: string;
}

/** "Label   ‹ Value ›". Left and right step the value; a click on an arrow does the same. */
export function choice(nav: Nav, o: ChoiceOpts): Row {
  const valueEl = h('span', 'row__value');
  const prev = h('span', 'row__step', '‹');
  prev.dataset.step = '-1';
  prev.setAttribute('aria-hidden', 'true');
  const next = h('span', 'row__step', '›');
  next.dataset.step = '1';
  next.setAttribute('aria-hidden', 'true');
  const noteEl = o.note ? h('span', 'row__note') : null;
  const el = h(
    'div',
    `row ${o.cls ?? ''}`.trim(),
    h('span', 'row__label', o.label),
    h('span', 'row__control', prev, valueEl, next),
    noteEl,
  );
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', o.label);
  const refresh = () => {
    setText(valueEl, o.value());
    if (noteEl && o.note) setText(noteEl, o.note());
    const off = o.disabled ? o.disabled() : false;
    el.classList.toggle('is-disabled', off);
    el.setAttribute('aria-disabled', String(off));
  };
  const item = nav.add({
    el,
    adjust: (dir) => {
      o.adjust(dir);
    },
    activate: o.activate,
    disabled: o.disabled,
  });
  refresh();
  return { el, item, refresh };
}

/** A 0..1 value in tenths, drawn as ten segments beside the number. */
export function slider(
  nav: Nav,
  label: string,
  get: () => number,
  set: (v: number) => void,
  fmt: (v: number) => string,
  min = 0,
  max = 1,
  step = 0.1,
): Row {
  const segs: HTMLElement[] = [];
  const bar = h('span', 'segs');
  bar.setAttribute('aria-hidden', 'true');
  const count = Math.round((max - min) / step);
  for (let i = 0; i < count; i++) {
    const s = h('span', 'seg');
    segs.push(s);
    bar.append(s);
  }
  const valueEl = h('span', 'row__value row__value--num');
  const prev = h('span', 'row__step', '‹');
  prev.dataset.step = '-1';
  const next = h('span', 'row__step', '›');
  next.dataset.step = '1';
  const el = h('div', 'row row--slider', h('span', 'row__label', label), h('span', 'row__control', prev, bar, valueEl, next));
  el.setAttribute('role', 'slider');
  el.setAttribute('aria-label', label);
  const refresh = () => {
    const v = get();
    const filled = Math.round((v - min) / step);
    segs.forEach((s, i) => s.classList.toggle('is-on', i < filled));
    setText(valueEl, fmt(v));
    el.setAttribute('aria-valuetext', fmt(v));
  };
  const item = nav.add({
    el,
    adjust: (dir) => {
      const v = Math.round((get() + dir * step) / step) * step;
      set(Math.min(max, Math.max(min, Number(v.toFixed(4)))));
    },
  });
  refresh();
  return { el, item, refresh };
}
