/** Title, Main, Settings, Controls, Loading, and Pause. */
import { DEFAULT_MUSIC_VOLUME } from '../audio';
import { TITLE } from '../core/constants';
import type { GraphicsQuality, ScreenId, Settings } from '../core/types';
import type { HintSpec, Screen, UiCtx } from './ctx';
import { h, setStyle, setText } from './dom';
import { CONTROL_ROWS } from './glyphs';
import { Nav } from './nav';
import { button, choice, slider, type Row } from './widgets';

export function screenShell(id: ScreenId, cls: string, title: string | null): { el: HTMLElement; head: HTMLElement; body: HTMLElement; foot: HTMLElement } {
  const head = h('header', 'screen__head');
  if (title) head.append(h('h1', 'screen__title', title));
  const body = h('div', 'screen__body');
  const foot = h('footer', 'screen__foot');
  const el = h('section', `screen screen--${id} ${cls}`.trim(), head, body, foot);
  el.dataset.screen = id;
  el.setAttribute('aria-label', title ?? id);
  el.hidden = true;
  return { el, head, body, foot };
}

const NAV_HINTS: HintSpec[] = [
  { action: ['menuUp', 'menuDown'], label: 'Move' },
  { action: 'confirm', label: 'Select' },
  { action: 'back', label: 'Back' },
];

/* ─────────────── Title ─────────────── */

export function titleScreen(ctx: UiCtx): Screen {
  const { el, body } = screenShell('title', 'screen--center', null);
  const name = h('h1', 'title__name', TITLE);
  const prompt = h('p', 'title__prompt', 'Press any button.');
  body.append(h('div', 'title', name, h('div', 'title__rule'), prompt));
  const nav = new Nav(el);
  // The whole card is one target, so a click anywhere starts.
  nav.add({ el: body, activate: () => ctx.show('main') });
  return {
    id: 'title',
    el,
    nav,
    enter() {
      nav.focus(nav.items[0], false);
    },
    back() {
      // Nothing behind the title.
    },
    hints: () => [],
  };
}

/* ─────────────── Main ─────────────── */

export interface MainActions {
  play(): void;
  practice(): void;
  online(): void;
}

export function mainScreen(ctx: UiCtx, actions: MainActions): Screen {
  const { el, body, foot } = screenShell('main', '', null);
  const nav = new Nav(el);
  const brand = h('div', 'main__brand', h('span', 'main__name', TITLE), h('span', 'main__rule'));
  const list = h('div', 'main__list');
  const blurb = h('p', 'main__blurb');
  const items: { label: string; blurb: string; act: () => void }[] = [
    { label: 'Play', blurb: 'A round for one to four on this screen. Pick a course and go.', act: actions.play },
    { label: 'Play online', blurb: 'Host a round and send friends the link. Everyone plays on their own screen.', act: actions.online },
    { label: 'Practice', blurb: 'One player, no pressure. Retry any throw.', act: actions.practice },
    { label: 'Settings', blurb: 'Units, graphics, sound, and pace of play.', act: () => ctx.show('settings') },
    { label: 'Controls', blurb: 'Every binding, for keyboard and for gamepad.', act: () => ctx.show('controls') },
  ];
  const blurbs = new Map<HTMLElement, string>();
  for (const it of items) {
    const b = button(nav, it.label, it.act, 'btn--big');
    blurbs.set(b.el, it.blurb);
    list.append(b.el);
  }
  nav.onFocus = (item) => setText(blurb, blurbs.get(item.el) ?? '');
  body.append(h('div', 'main', brand, list, blurb));
  void foot;
  return {
    id: 'main',
    el,
    nav,
    enter(from) {
      if (from === 'title' || from === 'none' || !nav.current()) nav.focusFirst();
      else nav.ensure();
    },
    back() {
      ctx.show('title');
    },
    hints: () => [
      { action: ['menuUp', 'menuDown'], label: 'Move' },
      { action: 'confirm', label: 'Select' },
      { action: 'back', label: 'Title' },
    ],
  };
}

/* ─────────────── Settings ─────────────── */

const QUALITIES: GraphicsQuality[] = ['low', 'medium', 'high', 'ultra'];
const QUALITY_LABEL: Record<GraphicsQuality, string> = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };

export function settingsScreen(ctx: UiCtx): Screen {
  const { el, body, foot } = screenShell('settings', '', 'Settings');
  const nav = new Nav(el);
  const rows: Row[] = [];
  const s = () => ctx.settings;
  const set = (patch: Partial<Settings>) => {
    ctx.changeSettings({ ...ctx.settings, ...patch });
    for (const r of rows) r.refresh();
  };
  const onOff = (v: boolean) => (v ? 'On' : 'Off');
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const toggle = (label: string, key: 'rumble' | 'cameraShake' | 'showTrail' | 'fastPlay', note: string) =>
    choice(nav, { label, value: () => onOff(s()[key]), adjust: () => set({ [key]: !s()[key] }), note: () => note });

  rows.push(
    choice(nav, {
      label: 'Units',
      value: () => (s().units === 'ft' ? 'Feet and mph' : 'Meters and km/h'),
      adjust: () => set({ units: s().units === 'ft' ? 'm' : 'ft' }),
    }),
    choice(nav, {
      label: 'Graphics',
      value: () => QUALITY_LABEL[s().graphics],
      adjust: (d) => {
        const i = QUALITIES.indexOf(s().graphics);
        set({ graphics: QUALITIES[Math.min(3, Math.max(0, i + d))] });
      },
      note: () => (s().graphics === 'ultra' ? 'For a strong graphics card.' : s().graphics === 'low' ? 'For older machines.' : ''),
    }),
    slider(nav, 'Resolution', () => s().resolutionScale, (v) => set({ resolutionScale: Math.max(0.5, v) }), pct, 0.5, 1, 0.05),
    // Older saves lack it; missing means on.
    choice(nav, {
      label: 'Adaptive resolution',
      value: () => onOff(s().adaptiveResolution !== false),
      adjust: () => set({ adaptiveResolution: s().adaptiveResolution === false }),
      note: () => 'Lowers the resolution when frames run long.',
    }),
    slider(nav, 'Master volume', () => s().masterVolume, (v) => set({ masterVolume: v }), pct),
    slider(nav, 'Effects volume', () => s().sfxVolume, (v) => set({ sfxVolume: v }), pct),
    slider(nav, 'Ambience volume', () => s().ambienceVolume, (v) => set({ ambienceVolume: v }), pct),
    // Older saves lack it; they read as the default, as the audio engine does.
    slider(nav, 'Music volume', () => s().musicVolume ?? DEFAULT_MUSIC_VOLUME, (v) => set({ musicVolume: v }), pct),
    toggle('Rumble', 'rumble', 'Joining, your turn, chains, trunks, and perfect swings.'),
    toggle('Camera shake', 'cameraShake', 'On hard hits.'),
    toggle('Flight trail', 'showTrail', 'A ribbon behind the disc.'),
    toggle('Fast play', 'fastPlay', 'Skips flyovers and celebrations.'),
    // Kept apart from Settings: it is a tool for reports, and F3 flips it anywhere.
    choice(nav, {
      label: 'Performance',
      value: () => onOff(ctx.perf.on),
      adjust: () => {
        ctx.perf.set(!ctx.perf.on);
        for (const r of rows) r.refresh();
      },
      note: () => 'Frame times and render size. F3 also shows it.',
    }),
  );
  const list = h('div', 'rows rows--settings');
  for (const r of rows) list.append(r.el);
  const done = button(nav, 'Done', () => ctx.show(ctx.returnTo()));
  body.append(list);
  foot.append(done.el);
  return {
    id: 'settings',
    el,
    nav,
    enter() {
      for (const r of rows) r.refresh();
      nav.focusFirst();
    },
    refresh() {
      for (const r of rows) r.refresh();
    },
    back() {
      ctx.show(ctx.returnTo());
    },
    hints: () => [
      { action: ['menuUp', 'menuDown'], label: 'Move' },
      { action: ['menuLeft', 'menuRight'], label: 'Change' },
      { action: 'back', label: 'Back' },
    ],
  };
}

/* ─────────────── Controls ─────────────── */

export function controlsScreen(ctx: UiCtx): Screen {
  const { el, body, foot } = screenShell('controls', '', 'Controls');
  const nav = new Nav(el);
  const half = Math.ceil(CONTROL_ROWS.length / 2);
  const table = (rows: typeof CONTROL_ROWS) => {
    const t = h('table', 'bindings');
    t.append(h('colgroup', null, h('col', 'bindings__col-action'), h('col'), h('col')));
    const head = h('tr', null, h('th', null, 'Action'), h('th', null, 'Keyboard and mouse'), h('th', null, 'Gamepad'));
    t.append(h('thead', null, head));
    const tb = h('tbody');
    for (const r of rows) tb.append(h('tr', null, h('th', null, r.action), h('td', null, r.kbm), h('td', null, r.pad)));
    t.append(tb);
    return t;
  };
  body.append(h('div', 'bindings-wrap', table(CONTROL_ROWS.slice(0, half)), table(CONTROL_ROWS.slice(half))));
  foot.append(button(nav, 'Done', () => ctx.show(ctx.returnTo())).el);
  return {
    id: 'controls',
    el,
    nav,
    enter() {
      nav.focusFirst();
    },
    back() {
      ctx.show(ctx.returnTo());
    },
    hints: () => [
      { action: 'confirm', label: 'Done' },
      { action: 'back', label: 'Back' },
    ],
  };
}

/* ─────────────── Loading ─────────────── */

export interface LoadingScreen extends Screen {
  set(progress: number, label: string): void;
}

export function loadingScreen(): LoadingScreen {
  const { el, body } = screenShell('loading', 'screen--center', null);
  const nav = new Nav(el);
  const fill = h('div', 'bar__fill');
  const bar = h('div', 'bar', fill);
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  const label = h('p', 'loading__label', 'Loading.');
  const pct = h('span', 'loading__pct', '0%');
  body.append(h('div', 'loading', h('div', 'loading__head', label, pct), bar));
  return {
    id: 'loading',
    el,
    nav,
    enter() {},
    back() {},
    hints: () => [],
    set(progress, text) {
      const p = Math.max(0, Math.min(1, progress));
      // Transform only: no layout per progress tick.
      setStyle(fill, 'transform', `scaleX(${p.toFixed(3)})`);
      bar.setAttribute('aria-valuenow', String(Math.round(p * 100)));
      setText(pct, `${Math.round(p * 100)}%`);
      setText(label, text);
    },
  };
}

/* ─────────────── Pause ─────────────── */

export function pauseScreen(ctx: UiCtx): Screen {
  const { el, body } = screenShell('pause', 'screen--overlay', null);
  const nav = new Nav(el);
  const panel = h('div', 'panel panel--menu');
  const title = h('h1', 'panel__title', 'Paused');
  const list = h('div', 'menu-list');
  const confirmBox = h('div', 'confirm');
  confirmBox.hidden = true;
  const confirmText = h('p', 'confirm__text');
  panel.append(title, list, confirmBox);
  body.append(panel);

  let pending: 'restart' | 'quit' | null = null;
  const resume = () => {
    ctx.show('none');
    ctx.emit('resume', undefined);
  };
  const ask = (what: 'restart' | 'quit') => {
    pending = what;
    const quit = ctx.online.round ? 'Leave this round? The others play on, and one of them plays your throws.' : 'Quit this round? The scores go with it.';
    setText(confirmText, what === 'quit' ? quit : 'Start this round over? The scores reset.');
    setText(yes.el, what === 'quit' ? 'Quit' : 'Restart');
    list.hidden = true;
    confirmBox.hidden = false;
    nav.focus(no.item);
    ctx.hintsChanged();
  };
  const cancelAsk = () => {
    pending = null;
    list.hidden = false;
    confirmBox.hidden = true;
    nav.focusFirst();
    ctx.hintsChanged();
  };
  const restart = button(nav, 'Restart round', () => ask('restart'));
  const buttons = [
    button(nav, 'Resume', resume),
    button(nav, 'Scorecard', () => ctx.show('scorecard')),
    button(nav, 'Settings', () => ctx.show('settings')),
    button(nav, 'Controls', () => ctx.show('controls')),
    restart,
    button(nav, 'Quit to menu', () => ask('quit')),
  ];
  for (const b of buttons) list.append(b.el);
  const yes = button(nav, 'Quit', () => {
    const what = pending;
    cancelAsk();
    if (what === 'quit') {
      ctx.show('main');
      ctx.emit('quitToMenu', undefined);
    } else if (what === 'restart') {
      ctx.show('none');
      ctx.emit('restartRound', undefined);
    }
  });
  const no = button(nav, 'Keep playing', cancelAsk);
  confirmBox.append(confirmText, h('div', 'actions actions--row', no.el, yes.el));

  return {
    id: 'pause',
    el,
    nav,
    enter(from) {
      if (pending) cancelAsk();
      // One screen cannot start everyone's round over, and the others do not stop while this one is paused.
      restart.el.hidden = ctx.online.round;
      setText(title, ctx.online.round ? 'Paused here' : 'Paused');
      if (from === 'none' || !nav.current()) nav.focusFirst();
      else nav.ensure();
    },
    back() {
      if (pending) cancelAsk();
      else resume();
    },
    hints: () => (pending ? NAV_HINTS : [...NAV_HINTS.slice(0, 2), { action: 'back', label: 'Resume' }]),
  };
}
