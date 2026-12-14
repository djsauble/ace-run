/**
 * Input tester: live devices, every action, the axes, and both swing meters.
 * Plug in a pad and press things. Space, a left click, or A runs the 3-click meter. Pull the
 * right stick back and push it, or left-drag down and flick up, for the analog meter.
 *
 * "Pad timing" shows, per pad, how its presses are dated and why: what its timestamp was seen to
 * do (see src/input/padClock.ts), how often we read it, how often it polls itself, and how long
 * before we saw it the last press is thought to have happened. Press a few buttons and read it off.
 *
 * "Tap test" measures how a player's presses land against the screen. A needle sweeps at the
 * power fill's speed, on the compositor and the wall clock as the HUD's meter does, and the player
 * taps the swing button as it crosses the line. Each tap's dated time minus the crossing is shown
 * raw: nothing is subtracted from it, and the game judges a swing press at that same dated time.
 */
import type { DebugScene, DeviceId, DeviceState, InputAction, SwingContext, SwingController } from '../../core/types';
import { DIFFICULTIES } from '../../data/difficulty';
import {
  ACTIONS, AXES, actionGlyphs, axisGlyph, createInput, createSwingController, padInfo, powerCurve, type PadInfo, type TimedSwingInput,
} from '../../input';
import { TUNING } from '../../tuning';

const INK = '#343231';
const PAPER = '#FAF9F6';
const LIME = '#32CD32';
const SOFT = '#5a5755';
const DIM = '#8a8682';
const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif';
const IDS: DeviceId[] = ['kbm', 'pad0', 'pad1', 'pad2', 'pad3'];
const RESULT_HOLD_S = 1.8;
/** Taps before the tap test says anything, and the most it keeps per device. */
const TAPS_FIRST = 8;
const TAPS_KEPT = 40;
/** A tap farther than this from a crossing was not aimed at it (ms). */
const TAP_MISS_MS = 250;
/** Where the line sits on the tap track, as a fraction of it. */
const TAP_LINE = 0.75;

const inputTester: DebugScene = ({ canvas, root, params, ready }) => {
  const input = createInput(window);
  const difficulty = DIFFICULTIES[(params.get('difficulty') as keyof typeof DIFFICULTIES) ?? 'amateur'] ?? DIFFICULTIES.amateur;
  const swingCtx: SwingContext = { difficulty, shot: params.get('shot') === 'putt' ? 'putt' : 'drive', powerTarget: 0.8, forgiveness: 1 };
  const meters = [
    { ctl: createSwingController('threeClick'), restartIn: 0, last: '' },
    { ctl: createSwingController('analog'), restartIn: 0, last: '' },
  ];
  for (const m of meters) m.ctl.start(swingCtx);
  // The needle crosses the track as the power fill does at this difficulty: 0 to 115% at the climb's speed.
  const tapPeriodMs = 1.15 * powerCurve(swingCtx).climb * 1000;

  canvas.style.background = INK;
  const g = canvas.getContext('2d')!;

  /* ── DOM: devices, actions, axes. Built once; frames only flip classes and text. ── */
  const panel = el('div', `position:absolute;inset:0;padding:24px 28px;color:${PAPER};font-family:${SERIF};pointer-events:none;display:grid;grid-template-columns:270px 1fr 380px;grid-template-rows:auto 1fr;gap:18px 24px`);
  const style = document.createElement('style');
  style.textContent = `
    .it-h{font-size:15px;letter-spacing:.08em;text-transform:uppercase;color:${DIM};border-bottom:2px solid ${SOFT};padding-bottom:4px;margin:0 0 8px}
    .it-dev{display:grid;grid-template-columns:54px 1fr;gap:0 8px;font-size:16px;padding:3px 8px;border-left:4px solid transparent}
    .it-dev.on{border-left-color:${PAPER}}
    .it-dev.active{border-left-color:${LIME}}
    .it-dev .s{grid-column:2;color:${DIM};font-size:14px}
    .it-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
    .it-a{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;gap:6px;padding:5px 8px;font-size:16px;border:2px solid ${SOFT};min-height:34px}
    .it-a .n{white-space:nowrap}
    .it-a .k{font-size:14px;color:${DIM};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right}
    .it-a.held{background:${LIME};color:${INK};border-color:${LIME}}
    .it-a.held .k{color:${INK}}
    .it-a.held .n::before{content:'● '}
    .it-a.flash{border-color:${PAPER}}
    .it-ax{display:grid;grid-template-columns:64px 1fr 52px;gap:8px;align-items:center;font-size:16px;margin:2px 0}
    .it-bar{position:relative;height:12px;border:2px solid ${SOFT}}
    .it-bar i{position:absolute;top:0;bottom:0;background:${LIME}}
    .it-bar b{position:absolute;left:50%;top:-4px;bottom:-4px;width:2px;background:${SOFT}}
    .it-num{text-align:right;font-variant-numeric:tabular-nums lining-nums}
  `;
  panel.append(style);

  const header = el('div', 'grid-column:1 / -1;display:flex;align-items:baseline;gap:20px;border-bottom:2px solid ' + SOFT + ';padding-bottom:10px');
  const title = el('h1', 'font-size:30px;font-weight:400;margin:0;white-space:nowrap');
  title.textContent = 'Input tester';
  const hint = el('p', `font-size:16px;color:${DIM};margin:0`);
  hint.textContent = `Space, click, or A for the 3-click meter. Left-drag down and flick up, or pull the right stick back and push, for analog. ${difficulty.label}, ${swingCtx.shot}.`;
  // Pointer events on this alone, and the press kept from the window, so a click to copy is not a tap.
  const copyBtn = el('button', `margin-left:auto;flex:none;white-space:nowrap;pointer-events:auto;font:inherit;font-size:16px;color:${INK};background:${PAPER};border:0;padding:4px 14px;cursor:pointer`);
  copyBtn.type = 'button';
  copyBtn.tabIndex = -1;
  copyBtn.textContent = 'Copy readout';
  copyBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
  header.append(title, hint, copyBtn);
  panel.append(header);

  // Left column: devices, then the axes of the active device.
  const left = el('div', '');
  left.append(heading('Devices'));
  const devRows = IDS.map((id) => {
    const row = el('div', '');
    row.className = 'it-dev';
    const name = el('span', 'font-weight:600');
    name.textContent = id;
    const label = el('span', '');
    const sub = el('span', '');
    sub.className = 's';
    row.append(name, label, sub);
    left.append(row);
    return { row, label, sub };
  });
  const axHead = heading('Axes');
  axHead.style.marginTop = '16px';
  left.append(axHead);
  const axRows = AXES.map((ax) => {
    const row = el('div', '');
    row.className = 'it-ax';
    const name = el('span', '');
    name.textContent = ax;
    const bar = el('div', '');
    bar.className = 'it-bar';
    const fill = document.createElement('i');
    bar.append(document.createElement('b'), fill);
    const num = el('span', '');
    num.className = 'it-num';
    row.append(name, bar, num);
    left.append(row);
    return { fill, num, name, ax };
  });
  const pointerLine = el('p', `font-size:14px;color:${DIM};margin:6px 0 0`);
  left.append(pointerLine);

  // Tap test: a track the needle sweeps, the line, and what the taps say.
  const tapHead = heading('Tap test');
  tapHead.style.marginTop = '10px';
  const tapTrack = el('div', `position:relative;height:30px;border:2px solid ${PAPER};margin-top:4px`);
  const tapLine = el('div', `position:absolute;top:-6px;bottom:-6px;width:4px;margin-left:-2px;background:${LIME};left:${TAP_LINE * 100}%`);
  const tapNeedle = el('div', `position:absolute;top:0;bottom:0;left:0;width:3px;margin-left:-1px;background:${PAPER};will-change:transform`);
  tapTrack.append(tapLine, tapNeedle);
  const tapText = el('div', 'font-size:14px;line-height:1.3;margin-top:6px;white-space:pre-wrap;font-variant-numeric:tabular-nums lining-nums');
  left.append(tapHead, tapTrack, tapText);
  panel.append(left);

  // Middle: every action.
  const mid = el('div', '');
  const actHead = heading('Actions');
  mid.append(actHead);
  const grid = el('div', '');
  grid.className = 'it-grid';
  const flashUntil = new Float64Array(ACTIONS.length);
  const cells = ACTIONS.map((a) => {
    const cell = el('div', '');
    cell.className = 'it-a';
    const n = el('span', '');
    n.className = 'n';
    n.textContent = a;
    const k = el('span', '');
    k.className = 'k';
    cell.append(n, k);
    grid.append(cell);
    return { cell, k, a };
  });
  mid.append(grid);
  const legend = el('p', `font-size:14px;color:${DIM};margin-top:8px`);
  legend.textContent = 'Filled with a dot: held. White edge: just pressed. Keys show for the active device.';
  mid.append(legend);
  const timingHead = heading('Pad timing');
  timingHead.style.marginTop = '14px';
  mid.append(timingHead);
  const timingBox = el('div', 'font-size:13px;line-height:1.4;white-space:pre-wrap;font-variant-numeric:tabular-nums lining-nums');
  mid.append(timingBox);
  panel.append(mid);

  // Right: the meters are drawn on the canvas behind this column.
  const right = el('div', '');
  right.append(heading('Swing meters'));
  const meterText = meters.map(() => {
    const p = el('p', 'font-size:16px;margin:0;min-height:44px');
    return p;
  });
  const slot1 = el('div', 'height:170px');
  const slot2 = el('div', 'height:270px');
  right.append(slot1, meterText[0], slot2, meterText[1]);
  panel.append(right);
  root.replaceChildren(panel);

  /* ── Tap test. ── */
  interface Taps { raw: number[]; missed: number }
  const taps = new Map<DeviceId, Taps>();
  let tapDev: DeviceId | null = null;
  // The needle runs on the wall clock from here: the crossings are tapT0 + (k + TAP_LINE) × period.
  const tapT0 = performance.now();
  let tapAnim: Animation | null = null;
  let tapWidth = 0;
  const playTapNeedle = () => {
    const w = tapTrack.clientWidth;
    if (w === tapWidth && tapAnim) return;
    tapWidth = w;
    tapAnim?.cancel();
    tapAnim = tapNeedle.animate([{ transform: 'translateX(0px)' }, { transform: `translateX(${w}px)` }], {
      duration: tapPeriodMs, iterations: Infinity, easing: 'linear',
    });
    tapAnim.startTime = tapT0;
  };

  function tap(id: DeviceId, dev: DeviceState): void {
    const inp = dev.swingInput() as TimedSwingInput;
    const at = inp.pressAtMs && inp.pressAtMs > 0 ? inp.pressAtMs : inp.atMs ?? performance.now();
    const k = Math.round((at - tapT0) / tapPeriodMs - TAP_LINE);
    const off = at - (tapT0 + (k + TAP_LINE) * tapPeriodMs);
    let t = taps.get(id);
    if (!t) {
      t = { raw: [], missed: 0 };
      taps.set(id, t);
    }
    tapDev = id;
    if (Math.abs(off) > TAP_MISS_MS) {
      t.missed++;
      return;
    }
    t.raw.push(off);
    if (t.raw.length > TAPS_KEPT) t.raw.shift();
  }

  const devName = (id: DeviceId) => (id === 'kbm' ? 'Keyboard and mouse' : `Controller ${Number(id.slice(3)) + 1}`);
  const signed = (v: number) => `${v >= 0 ? '+' : '\u2212'}${Math.abs(v).toFixed(1)} ms`;

  /** The tap test's lines, for the screen and the copy. */
  function tapLines(): string[] {
    const t = tapDev ? taps.get(tapDev) : undefined;
    if (!tapDev || !t) return ['Tap A, Space, or click as the', 'needle crosses the line.'];
    const n = t.raw.length;
    const lines = [`${devName(tapDev)}, ${n} tap${n === 1 ? '' : 's'}${t.missed ? `, ${t.missed} missed` : ''}.`];
    if (n < TAPS_FIRST) {
      lines.push(`Tap ${TAPS_FIRST - n} more as it crosses.`);
      return lines;
    }
    const raw = meanSpread(t.raw);
    lines.push(`Taps land ${signed(raw.mean)}, spread ${raw.spread.toFixed(1)} ms.`);
    return lines;
  }

  function copyText(): string {
    const out = ['Ace Run input tester', `Tap test: ${tapLines().join(' ')}`];
    const t = tapDev ? taps.get(tapDev) : undefined;
    if (tapDev && t && t.raw.length) {
      const raw = meanSpread(t.raw);
      out.push(
        `Tap minus crossing for ${devName(tapDev)}: mean ${raw.mean.toFixed(1)} ms, spread ${raw.spread.toFixed(1)} ms`,
        `Taps (ms from the line): ${t.raw.map((v) => v.toFixed(1)).join(' ')}`,
      );
    }
    for (const pid of IDS) {
      const info = pid === 'kbm' ? null : padInfo(input, pid);
      if (info) out.push(...timingLines(info).map((l) => l.trim()));
    }
    out.push(`Browser: ${navigator.userAgent}`);
    return out.join('\n');
  }

  copyBtn.addEventListener('click', () => {
    const text = copyText();
    navigator.clipboard.writeText(text).then(
      () => (copyBtn.textContent = 'Copied.'),
      () => (copyBtn.textContent = 'Copy failed.'),
    );
    setTimeout(() => (copyBtn.textContent = 'Copy readout'), 1500);
  });
  (window as unknown as { __tapTest?: object }).__tapTest = { periodMs: tapPeriodMs, t0: tapT0, line: TAP_LINE, taps, lines: tapLines, copy: copyText };

  /* ── Frame loop. ── */
  let lastT = performance.now();
  let frames = 0;
  let clock = 0;
  let lastFamilyKey = '';
  let timingAt = 0;

  const frame = (now: number) => {
    const dt = Math.min(0.1, Math.max(0, (now - lastT) / 1000));
    lastT = now;
    clock += dt;
    input.update(dt);

    const activeId = input.lastActive();
    const active = input.device(activeId);
    const any = input.any();

    playTapNeedle();
    for (const id of IDS) {
      const d = input.device(id);
      if (d.connected && d.pressed('swing')) tap(id, d);
    }

    for (let i = 0; i < IDS.length; i++) {
      const d = input.device(IDS[i]);
      const r = devRows[i];
      r.row.classList.toggle('on', d.connected);
      r.row.classList.toggle('active', d.connected && IDS[i] === activeId);
      r.label.textContent = d.connected ? d.label : 'Not connected';
      r.sub.textContent = !d.connected ? '' : IDS[i] === activeId ? 'Active now' : d.kind === 'kbm' ? 'Ready' : 'Connected';
    }

    // Glyph text only changes with the active device.
    const fam = active.kind === 'gamepad' ? padInfo(input, activeId)?.family ?? 'xbox' : 'xbox';
    const famKey = `${activeId}:${fam}`;
    if (famKey !== lastFamilyKey) {
      lastFamilyKey = famKey;
      const kind = active.kind === 'gamepad' ? 'gamepad' : 'kbm';
      for (const c of cells) c.k.textContent = actionGlyphs(c.a, kind, fam).join(' · ');
      for (const r of axRows) r.name.title = axisGlyph(r.ax, kind, fam);
      actHead.textContent = `Actions · ${active.kind === 'kbm' ? 'keyboard and mouse' : active.label}`;
    }

    for (let i = 0; i < cells.length; i++) {
      const a: InputAction = cells[i].a;
      if (any.pressed(a)) flashUntil[i] = clock + 0.25;
      cells[i].cell.classList.toggle('held', any.held(a));
      cells[i].cell.classList.toggle('flash', clock < flashUntil[i]);
    }

    for (const r of axRows) {
      const v = active.axis(r.ax);
      const left = v < 0 ? 50 + v * 50 : 50;
      r.fill.style.left = `${left}%`;
      r.fill.style.width = `${Math.abs(v) * 50}%`;
      r.num.textContent = v.toFixed(2);
    }
    // A few times a second: fast enough to follow a press, slow enough to read.
    if (clock >= timingAt) {
      timingAt = clock + 0.25;
      const lines: string[] = [];
      for (const id of IDS) {
        const info = id === 'kbm' ? null : padInfo(input, id);
        if (info) lines.push(...timingLines(info));
      }
      const text = lines.length ? lines.join('\n') : 'No pad yet. Press a button on one.';
      if (timingBox.textContent !== text) timingBox.textContent = text;
    }
    const tapNow = tapLines().join('\n');
    if (tapText.textContent !== tapNow) tapText.textContent = tapNow;

    const p = input.device('kbm').pointer!;
    pointerLine.textContent = `Pointer ${p.x.toFixed(0)}, ${p.y.toFixed(0)}  ${p.left ? 'L ' : ''}${p.right ? 'R ' : ''}wheel ${p.wheel}`;

    // Both meters read the active device, so a pad or the mouse can drive either.
    const sw = active.swingInput();
    for (let i = 0; i < meters.length; i++) {
      const m = meters[i];
      const st = m.ctl.state;
      if (st.phase === 'done' || st.phase === 'cancelled') {
        if (m.restartIn <= 0) {
          m.restartIn = RESULT_HOLD_S;
          const r = st.result;
          m.last = r
            ? `${r.quality[0].toUpperCase()}${r.quality.slice(1)}. Power ${(r.power * 100).toFixed(0)}%, ` +
              (r.mechanic === 'threeClick' ? `timing ${fmt(r.timing)}.` : `path ${fmt(r.path)}, tempo ${fmt(r.tempo)}.`)
            : 'Cancelled.';
        }
        m.restartIn -= dt;
        if (m.restartIn <= 0) m.ctl.start(swingCtx);
      } else {
        m.ctl.update(dt, sw);
      }
      meterText[i].textContent = m.last || (i === 0 ? 'Ready. Press to start the backswing.' : 'Ready. Pull back to start.');
    }

    draw(slot1.getBoundingClientRect(), slot2.getBoundingClientRect(), active, sw.stickX, sw.stickY);
    if (++frames === 3) ready();
    requestAnimationFrame(frame);
  };

  function draw(r1: DOMRect, r2: DOMRect, active: DeviceState, sx: number, sy: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(window.innerWidth * dpr);
    const h = Math.round(window.innerHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = INK;
    g.fillRect(0, 0, window.innerWidth, window.innerHeight);
    drawThreeClick(g, r1, meters[0].ctl);
    drawAnalog(g, r2, meters[1].ctl, sx, sy, active.kind === 'kbm');
  }

  requestAnimationFrame(frame);
};

function drawThreeClick(g: CanvasRenderingContext2D, r: DOMRect, ctl: SwingController): void {
  const s = ctl.state;
  const x0 = r.left + 4;
  const w = r.width - 8;
  const max = TUNING.swing.maxPower;
  const px = (p: number) => x0 + (p / max) * w;
  // Power bar: 0 on the left is the release line, 100% and overswing to the right.
  const y = r.top + 14;
  const bh = 38;
  g.lineWidth = 2;
  g.strokeStyle = PAPER;
  g.strokeRect(x0, y, w, bh);
  g.fillStyle = SOFT;
  g.fillRect(px(1), y, px(max) - px(1), bh);
  g.fillStyle = PAPER;
  g.fillRect(x0, y, Math.max(0, px(s.power) - x0), bh);
  if (s.lockedPower !== null) {
    g.fillStyle = LIME;
    g.fillRect(px(s.lockedPower) - 2, y - 6, 4, bh + 12);
  }
  // Caddie tick.
  g.fillStyle = PAPER;
  g.fillRect(px(0.8) - 1, y, 2, bh);
  label(g, `Power · ${phaseLabel(s.phase)}`, x0, y - 6);
  label(g, 'Caddie', px(0.8) - 22, y - 6);
  label(g, '100', px(1) - 12, y + bh + 16);
  label(g, 'Line', x0, y + bh + 16);

  // Timing strip: ±1.5 with the good and perfect zones.
  const ty = y + bh + 40;
  const th = 34;
  const tx = (m: number) => x0 + ((m + 1.5) / 3) * w;
  g.strokeStyle = PAPER;
  g.strokeRect(x0, ty, w, th);
  g.fillStyle = SOFT;
  g.fillRect(tx(-s.goodZone || -1), ty, tx(s.goodZone || 1) - tx(-s.goodZone || -1), th);
  g.fillStyle = LIME;
  const pz = s.perfectZone || 0.375;
  g.fillRect(tx(-pz), ty, tx(pz) - tx(-pz), th);
  if (s.marker !== null) {
    g.fillStyle = PAPER;
    g.fillRect(tx(s.marker) - 2, ty - 6, 4, th + 12);
  }
  label(g, 'Timing', x0, ty - 6);
  label(g, 'Early', x0, ty + th + 16);
  label(g, 'Late', x0 + w - 30, ty + th + 16);
}

function drawAnalog(g: CanvasRenderingContext2D, r: DOMRect, ctl: SwingController, sx: number, sy: number, mouse: boolean): void {
  const s = ctl.state;
  const t = TUNING.swing;
  // Stick gauge: a square with the swing lines across it.
  const size = 150;
  const gx = r.left + 4;
  const gy = r.top + 18;
  g.lineWidth = 2;
  g.strokeStyle = PAPER;
  g.strokeRect(gx, gy, size, size);
  const yOf = (v: number) => gy + size / 2 - (v * size) / 2;
  const xOf = (v: number) => gx + size / 2 + (v * size) / 2;
  const line = (v: number, c: string, name: string) => {
    g.fillStyle = c;
    g.fillRect(gx, yOf(v) - 1, size, 2);
    label(g, name, gx + size + 6, yOf(v) + 5);
  };
  line(t.analogFinishY, LIME, `Finish ${t.analogFinishY}`);
  line(t.analogLockY, PAPER, `Lock ${t.analogLockY}`);
  line(t.analogStartY, SOFT, `Start ${t.analogStartY}`);
  g.fillStyle = PAPER;
  g.beginPath();
  g.arc(xOf(sx), yOf(sy), 7, 0, Math.PI * 2);
  g.fill();
  label(g, mouse ? 'Mouse: drag reads as flick' : 'Right stick', gx, gy - 6);

  // Power bar beside the gauge, filling upward.
  const bx = r.right - 4 - 28;
  const bw = 28;
  const max = t.maxPower;
  g.strokeStyle = PAPER;
  g.strokeRect(bx, gy, bw, size);
  const ph = (p: number) => (p / max) * size;
  g.fillStyle = SOFT;
  g.fillRect(bx, gy, bw, size - ph(1));
  g.fillStyle = s.lockedPower !== null ? LIME : PAPER;
  g.fillRect(bx, gy + size - ph(s.power), bw, ph(s.power));
  label(g, 'Power', bx - 22, gy - 6);

  // Tempo strip under the gauge: lazy on the left, rushed on the right.
  const tx0 = gx;
  const tw = r.right - 4 - tx0;
  const ty = gy + size + 30;
  g.strokeStyle = PAPER;
  g.strokeRect(tx0, ty, tw, 24);
  const tX = (v: number) => tx0 + ((v + 1) / 2) * tw;
  g.fillStyle = SOFT;
  g.fillRect(tX(-s.goodZone), ty, tX(s.goodZone) - tX(-s.goodZone), 24);
  g.fillStyle = LIME;
  g.fillRect(tX(-s.perfectZone), ty, tX(s.perfectZone) - tX(-s.perfectZone), 24);
  if (s.marker !== null) {
    g.fillStyle = PAPER;
    g.fillRect(tX(s.marker) - 2, ty - 5, 4, 34);
  }
  label(g, `Tempo · ${phaseLabel(s.phase)}`, tx0, ty - 6);
  label(g, 'Lazy', tx0, ty + 42);
  label(g, 'Rushed', tx0 + tw - 48, ty + 42);
}

/** What the pad's presses are dated by: one-way, once its stamp has moved with nothing new. */
function dating(i: PadInfo): string {
  return i.stampMovesAlone ? 'between reads (its stamp is not a record of changes)' : 'at its stamp, or between reads if it has none';
}

/** Mean and spread (sample standard deviation) of a list of ms. */
function meanSpread(v: readonly number[]): { mean: number; spread: number } {
  const n = v.length;
  if (n === 0) return { mean: NaN, spread: NaN };
  let sum = 0;
  for (const x of v) sum += x;
  const mean = sum / n;
  let sq = 0;
  for (const x of v) sq += (x - mean) * (x - mean);
  return { mean, spread: n > 1 ? Math.sqrt(sq / (n - 1)) : 0 };
}

function ms(v: number): string {
  return Number.isFinite(v) ? `${v.toFixed(1)} ms` : '\u2013';
}

/** The pad timing readout for one pad: three short lines, so four pads fit. */
function timingLines(i: PadInfo): string[] {
  const p = i.lastPress;
  return [
    `${i.id} \u00b7 ${i.label} \u00b7 ${i.standard ? 'standard' : `mapping "${i.mapping}"`}, ${i.buttons} buttons, ${i.axes} axes`,
    `   Presses ${dating(i)} \u00b7 read every ${ms(i.readGapMs)} \u00b7 pad polls ${ms(i.intervalMs)} \u00b7 lag ${ms(i.lagMs)}`,
    `   Last press ${p ? `${p.by === 'stamp' ? 'at its stamp' : 'between reads'}, ${ms(p.ageMs)} before seen, \u00b1${ms(p.spreadMs)}, button ${p.button}` : 'none yet'}`,
  ];
}

function phaseLabel(p: string): string {
  return p === 'ready' ? 'Ready' : p === 'backswing' ? 'Backswing' : p === 'forward' ? 'Forward' : p === 'done' ? 'Done' : 'Cancelled';
}

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  g.font = `15px ${SERIF}`;
  g.fillStyle = DIM;
  g.fillText(text, x, y);
}

function fmt(v: number): string {
  return (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, css: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (css) e.style.cssText = css;
  return e;
}

function heading(text: string): HTMLElement {
  const h = el('h2', '');
  h.className = 'it-h';
  h.textContent = text;
  return h;
}

export default inputTester;
