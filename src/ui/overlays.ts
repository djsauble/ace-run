/** Hole card and callouts. Neither takes focus or input. */
import type { HoleCardViewModel } from '../core/types';
import { h, setText } from './dom';
import { dist } from './format';

export function createHoleCard(): { el: HTMLElement; set(vm: HoleCardViewModel | null): void } {
  const course = h('div', 'holecard__course');
  const num = h('div', 'holecard__num');
  const name = h('div', 'holecard__name');
  const meta = h('div', 'holecard__meta');
  const tip = h('p', 'holecard__tip');
  const el = h('aside', 'holecard', course, num, name, h('div', 'holecard__rule'), meta, tip);
  el.setAttribute('aria-live', 'polite');
  el.hidden = true;
  return {
    el,
    set(vm) {
      el.hidden = vm === null;
      el.parentElement?.classList.toggle('has-holecard', vm !== null);
      if (!vm) return;
      setText(course, vm.courseName);
      setText(num, `Hole ${vm.number}`);
      setText(name, vm.name);
      setText(meta, `Par ${vm.par} · ${dist(vm.lengthM, vm.units)}`);
      setText(tip, vm.tip);
    },
  };
}

export type Tone = 'good' | 'bad' | 'neutral' | 'epic';

/** Seconds on screen. Long enough to read twice, short enough not to linger. */
export const CALLOUT_LIFE_S = 2.6;
const MAX_CALLOUTS = 4;

export function createCallouts(): { el: HTMLElement; push(text: string, tone: Tone): void; update(dt: number): void; clear(): void } {
  const el = h('div', 'callouts');
  el.setAttribute('aria-live', 'polite');
  const live: { el: HTMLElement; age: number }[] = [];
  return {
    el,
    push(text, tone) {
      const c = h('div', `callout callout--${tone}`, h('span', 'callout__mark'), h('span', 'callout__text', text));
      el.append(c);
      live.push({ el: c, age: 0 });
      while (live.length > MAX_CALLOUTS) live.shift()!.el.remove();
    },
    update(dt) {
      // Aged by the frame loop, so a paused game keeps its callouts and nothing runs off-thread.
      for (let i = live.length - 1; i >= 0; i--) {
        live[i].age += dt;
        if (live[i].age >= CALLOUT_LIFE_S) {
          live[i].el.remove();
          live.splice(i, 1);
        }
      }
    },
    clear() {
      for (const c of live) c.el.remove();
      live.length = 0;
    },
  };
}
