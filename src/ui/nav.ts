/**
 * Focus for one screen. Items sit in a list; up and down walk it and wrap. Left and right change
 * the focused row's value when it has one, else they walk the list too. Mouse hover moves the
 * focus and a click acts at once, so every device sees the same focus ring.
 */
import { setClass } from './dom';

export interface NavItem {
  el: HTMLElement;
  /** Confirm. */
  activate?: () => void;
  /** Left and right. */
  adjust?: (dir: -1 | 1) => void;
  /** Skipped by navigation while true. */
  disabled?: () => boolean;
  /** A click on a `[data-pick]` child inside the item. */
  pick?: (value: string) => void;
}

export class Nav {
  items: NavItem[] = [];
  private index = -1;
  /** Set by the owner so a moved focus can, say, update a description line. */
  onFocus: ((item: NavItem) => void) | null = null;

  constructor(public readonly owner: HTMLElement) {}

  /** Register an item and wire its mouse behavior. Order of calls is navigation order. */
  add(item: NavItem): NavItem {
    this.items.push(item);
    item.el.classList.add('nav-item');
    item.el.setAttribute('tabindex', '-1');
    item.el.addEventListener('pointermove', (e) => {
      if (e.movementX === 0 && e.movementY === 0) return;
      if (!this.usable(item)) return;
      this.focus(item);
    });
    item.el.addEventListener('click', (e) => {
      if (!this.usable(item)) return;
      this.focus(item);
      const t = e.target as HTMLElement;
      const pickEl = t.closest('[data-pick]') as HTMLElement | null;
      const step = t.closest('[data-step]') as HTMLElement | null;
      if (pickEl && item.pick) item.pick(pickEl.dataset.pick ?? '');
      else if (step && item.adjust) item.adjust(step.dataset.step === '-1' ? -1 : 1);
      else if (item.activate) item.activate();
      else if (item.adjust) item.adjust(1);
    });
    return item;
  }

  clear(): void {
    this.items = [];
    this.index = -1;
  }

  current(): NavItem | null {
    return this.index >= 0 ? (this.items[this.index] ?? null) : null;
  }

  usable(item: NavItem): boolean {
    return !(item.disabled && item.disabled()) && item.el.isConnected && !item.el.closest('[hidden]');
  }

  focus(item: NavItem | null, scroll = true): void {
    const prev = this.current();
    if (prev && prev !== item) setClass(prev.el, 'is-focus', false);
    this.index = item ? this.items.indexOf(item) : -1;
    if (!item) return;
    setClass(item.el, 'is-focus', true);
    // Real focus too, for screen readers; native key activation is blocked at the root.
    if (document.activeElement !== item.el) item.el.focus({ preventScroll: true });
    if (scroll) item.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.onFocus?.(item);
  }

  focusFirst(): void {
    const first = this.items.find((i) => this.usable(i)) ?? null;
    this.focus(first);
  }

  /** Re-apply the ring after a rebuild, or fall back to the first usable item. */
  ensure(): void {
    const cur = this.current();
    if (cur && this.usable(cur)) {
      setClass(cur.el, 'is-focus', true);
      return;
    }
    this.focusFirst();
  }

  move(dir: -1 | 1): void {
    const n = this.items.length;
    if (n === 0) return;
    let i = this.index;
    for (let k = 0; k < n; k++) {
      i = (((i + dir) % n) + n) % n;
      if (this.usable(this.items[i])) {
        this.focus(this.items[i]);
        return;
      }
    }
  }

  side(dir: -1 | 1): void {
    const cur = this.current();
    if (cur && cur.adjust && this.usable(cur)) cur.adjust(dir);
    else this.move(dir);
  }

  activate(): void {
    const cur = this.current();
    if (!cur || !this.usable(cur)) return;
    if (cur.activate) cur.activate();
    else if (cur.adjust) cur.adjust(1);
  }
}
