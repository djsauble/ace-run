/**
 * The error panel: uncaught errors and rejected promises in the house style. It also sets
 * window.__ERROR__ (first error wins) so the screenshot and e2e tools fail loudly.
 */
import type { InputManager } from '../core/types';

export interface ErrorPanelActions {
  /** Leave the round and go to the main menu. */
  toMenu(): void;
}

export interface ErrorPanel {
  report(err: unknown, where?: string): void;
  /** True while the panel is up; the shell holds the game still meanwhile. */
  readonly open: boolean;
  /** Gamepad and keyboard driving through the action layer. Call every frame while open. */
  update(input: InputManager): void;
}

/** Browser noise that is not a fault in the game. */
const BENIGN = [/ResizeObserver loop/i];

export function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function createErrorPanel(root: HTMLElement, actions: ErrorPanelActions): ErrorPanel {
  let el: HTMLElement | null = null;
  let buttons: HTMLButtonElement[] = [];
  let focus = 0;

  function close(): void {
    el?.remove();
    el = null;
    buttons = [];
  }

  function focusAt(i: number): void {
    if (!buttons.length) return;
    focus = (i + buttons.length) % buttons.length;
    buttons[focus].focus();
  }

  function build(message: string, detail: string): void {
    close();
    el = document.createElement('section');
    el.className = 'shell-error';
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-labelledby', 'shell-error-title');
    Object.assign(el.style, {
      position: 'fixed', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
      width: 'min(640px, calc(100vw - 48px))', maxHeight: 'calc(100vh - 48px)', overflow: 'auto',
      padding: '28px 32px', background: 'var(--ink, #343231)', color: 'var(--paper, #FAF9F6)',
      borderTop: '6px solid var(--lime, #32CD32)', boxShadow: '0 0 0 2px #FAF9F6',
      fontFamily: 'var(--serif, Georgia, serif)', zIndex: '2000', pointerEvents: 'auto',
    } satisfies Partial<CSSStyleDeclaration>);

    const title = document.createElement('h2');
    title.id = 'shell-error-title';
    title.textContent = 'Something broke.';
    Object.assign(title.style, { fontSize: '28px', fontWeight: '400', margin: '0 0 12px' });

    const msg = document.createElement('p');
    msg.textContent = message;
    Object.assign(msg.style, { fontSize: '18px', margin: '0 0 12px' });

    const pre = document.createElement('pre');
    pre.textContent = detail;
    Object.assign(pre.style, {
      font: '13px/1.4 ui-monospace, Menlo, monospace', whiteSpace: 'pre-wrap', margin: '0 0 20px',
      padding: '12px', background: '#2a2827', maxHeight: '200px', overflow: 'auto',
    });
    if (!detail) pre.hidden = true;

    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', gap: '12px', flexWrap: 'wrap' });
    const make = (label: string, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      Object.assign(b.style, {
        padding: '10px 18px', fontSize: '17px', background: 'var(--paper, #FAF9F6)', color: 'var(--ink, #343231)',
        border: '2px solid var(--paper, #FAF9F6)', borderRadius: '2px', cursor: 'pointer',
      });
      b.addEventListener('click', run);
      b.addEventListener('focus', () => {
        focus = buttons.indexOf(b);
        b.style.outline = '4px solid var(--lime, #32CD32)';
        b.style.outlineOffset = '2px';
      });
      b.addEventListener('blur', () => {
        b.style.outline = 'none';
      });
      return b;
    };
    buttons = [
      make('Main menu', () => {
        close();
        actions.toMenu();
      }),
      make('Keep going', close),
      make('Reload', () => location.reload()),
    ];
    row.append(...buttons);
    el.append(title, msg, pre, row);
    root.appendChild(el);
    focusAt(0);
  }

  // The input layer swallows native Enter and Space on buttons, so the panel drives its own keys.
  document.addEventListener('keydown', (e) => {
    if (!el) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      buttons[focus]?.click();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      focusAt(focus + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      focusAt(focus - 1);
    }
  });

  const panel: ErrorPanel = {
    get open() {
      return el !== null;
    },
    report(err, where) {
      const message = messageOf(err);
      if (BENIGN.some((re) => re.test(message))) return;
      console.error(where ? `[${where}]` : '[error]', err);
      if (window.__ERROR__ === undefined) window.__ERROR__ = message;
      // Keep the first panel; later errors are usually fallout from it.
      if (el) return;
      const stack = err instanceof Error && err.stack ? err.stack : '';
      build(message, [where ? `In ${where}.` : '', stack].filter(Boolean).join('\n'));
    },
    update(input) {
      if (!el) return;
      // Pads only: keyboard keys already arrive through the keydown handler above.
      const pads = input.devices().filter((d) => d.kind === 'gamepad');
      for (const d of pads) {
        if (d.pressed('confirm')) {
          buttons[focus]?.click();
          return;
        }
        if (d.pressed('back')) {
          close();
          return;
        }
        if (d.repeat('menuRight') || d.repeat('menuDown')) focusAt(focus + 1);
        else if (d.repeat('menuLeft') || d.repeat('menuUp')) focusAt(focus - 1);
      }
    },
  };
  return panel;
}
