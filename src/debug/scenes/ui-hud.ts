/**
 * The HUD over sky and grass blocks, to judge contrast.
 *   /?scene=ui-hud&phase=aim|swing|flight|result&players=2&device=kbm|pad0&putt=1&swing=backswing|forward|over|done
 * Extras: &callouts=1 stacks callouts, &card=1 shows the hole card, &live=1 runs a looping swing,
 * &label=0 drops the player chip's device line, &side=right puts the golfer on the right (the meter
 * then takes the left corner), and &perf=1 shows the performance overlay, as in the game.
 * &target=0.85 moves the caddie tick and &power=0.8 the needle (&lock=1 the lock notch when forward).
 * window.__hud.mutationsOnRepeat() feeds the same model again and counts DOM mutations (should be 0).
 */
import type { DebugScene, DeviceId, HudViewModel, SwingState } from '../../core/types';
import { makeTestWorld } from '../../testing/worlds';
import { createUI, deviceName, setHudGolferSide } from '../../ui';
import { debugInput, loadCourseModule, mockDeps, mockHud, type HudPhase } from '../../ui/debugSupport';

const scene: DebugScene = async ({ canvas, root, params, ready }) => {
  await loadCourseModule();
  const phase = (['aim', 'swing', 'flight', 'result'].includes(params.get('phase') ?? '') ? params.get('phase') : 'aim') as HudPhase;
  const players = Math.min(4, Math.max(1, Number(params.get('players') ?? 1)));
  const device = (params.get('device') ?? 'kbm') as DeviceId;
  const putt = params.get('putt') === '1';
  const swingStage = params.get('swing') ?? 'forward';

  drawBackdrop(canvas);
  window.addEventListener('resize', () => drawBackdrop(canvas));

  const { input } = debugInput(params.get('shim') === '1');
  const ui = createUI(root, mockDeps(input));
  ui.show('none');
  ui.hud.setVisible(true);
  if (params.get('side') === 'right') setHudGolferSide(ui, 'right');
  const vm = mockHud(phase, players, device, putt, swingStage);
  vm.player.deviceLabel = params.get('label') === '0' ? '' : deviceName(device);
  // &target puts the caddie tick anywhere, and &power the needle, to check the two never collide.
  const target = params.get('target');
  if (target !== null) vm.powerTarget = Number(target);
  const needle = params.get('power');
  if (needle !== null && vm.swing) {
    const p = Number(needle);
    vm.swing = vm.swing.phase === 'forward'
      ? { ...vm.swing, power: p, lockedPower: Number(params.get('lock') ?? 1), marker: null }
      : { ...vm.swing, phase: 'backswing', power: p, lockedPower: null, marker: null, result: null };
  }
  ui.hud.update(vm);

  const world = makeTestWorld({
    basket: putt ? { x: 4, z: -40 } : { x: 30, z: -180 },
    halfWidth: 12,
    trees: [
      { x: -18, z: -60 }, { x: 16, z: -90 }, { x: 22, z: -130 }, { x: -10, z: -150 }, { x: 40, z: -150 },
    ],
  });
  const lieA = { x: 0, y: 0, z: 0 };
  ui.hud.setMap(
    world,
    players > 1 ? [{ position: { x: 3, y: 0, z: -2 }, color: '#F2A541' }] : [],
    { from: lieA, heading: 0.12, landing: { x: 18, y: 0, z: -140 } },
  );

  if (params.get('callouts') === '1') {
    ui.callout('Parked.', 'good');
    ui.callout('Out of bounds. One stroke.', 'bad');
    ui.callout('Wood.', 'neutral');
    ui.callout('Ace.', 'epic');
  }
  if (params.get('card') === '1') {
    ui.holeCard({ courseName: 'Cedar Hollow', number: 7, name: 'Long Shadow', par: 4, lengthM: 196, tip: 'Three good throws. Do not get greedy on the second.', units: 'ft' });
  }

  // Count DOM writes when an identical model is fed again.
  const hudEl = root.querySelector('.hud') as HTMLElement;
  (window as unknown as { __hud: unknown }).__hud = {
    mutationsOnRepeat(): Promise<number> {
      return new Promise((resolve) => {
        let n = 0;
        const mo = new MutationObserver((recs) => (n += recs.length));
        mo.observe(hudEl, { subtree: true, childList: true, characterData: true, attributes: true });
        const copy: HudViewModel = JSON.parse(JSON.stringify(vm));
        copy.disc.def = vm.disc.def;
        for (let i = 0; i < 60; i++) ui.hud.update(i % 2 ? vm : copy);
        ui.hud.setMap(world, players > 1 ? [{ position: { x: 3, y: 0, z: -2 }, color: '#F2A541' }] : [], { from: { ...lieA }, heading: 0.12, landing: { x: 18, y: 0, z: -140 } });
        queueMicrotask(() => {
          mo.disconnect();
          resolve(n);
        });
      });
    },
  };

  // Optional: a scripted swing on a loop, to watch the meter move.
  const live = params.get('live') === '1';
  let t = 0;
  const sw: SwingState = { phase: 'backswing', power: 0, lockedPower: null, marker: null, perfectZone: 0.375, goodZone: 1, elapsed: 0, result: null };
  let last = performance.now();
  let frames = 0;
  const tick = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    input.update(dt);
    ui.update(dt);
    if (live && phase === 'swing') {
      t += dt;
      const lock = 0.8;
      const run = 0.55 + 0.45 * lock;
      if (t < lock * 1.25) {
        Object.assign(sw, { phase: 'backswing', power: t / 1.25, lockedPower: null, marker: null, result: null });
      } else if (t < lock * 1.25 + run) {
        const left = lock * 1.25 + run - t;
        Object.assign(sw, { phase: 'forward', power: lock, lockedPower: lock, marker: Math.max(-1.5, -left / 0.08) });
      } else if (t < lock * 1.25 + run + 1) {
        Object.assign(sw, { phase: 'done', marker: 0.1, result: { mechanic: 'threeClick', power: lock, timing: 0.1, path: 0, tempo: 0, quality: 'perfect' } });
      } else t = 0;
      sw.elapsed = t;
      vm.swing = { ...sw };
      ui.hud.update(vm);
    }
    if (++frames === 3) ready();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

/** Bright sky, pale haze, sunlit and shaded grass, and a dark tree band: the hard cases for contrast. */
function drawBackdrop(canvas: HTMLCanvasElement): void {
  const w = (canvas.width = window.innerWidth);
  const hh = (canvas.height = window.innerHeight);
  const g = canvas.getContext('2d');
  if (!g) return;
  const blocks: [number, number, number, number, string][] = [
    [0, 0, 0.5, 0.3, '#7fb0dc'],
    [0.5, 0, 0.5, 0.3, '#d9e6ef'],
    [0, 0.3, 1, 0.12, '#eef2f3'],
    [0, 0.42, 0.33, 0.1, '#2f4a2a'],
    [0.33, 0.42, 0.67, 0.1, '#46663a'],
    [0, 0.52, 0.5, 0.48, '#7aa34f'],
    [0.5, 0.52, 0.25, 0.48, '#a9c46f'],
    [0.75, 0.52, 0.25, 0.48, '#c9b98a'],
  ];
  for (const [x, y, bw, bh, c] of blocks) {
    g.fillStyle = c;
    g.fillRect(Math.floor(x * w), Math.floor(y * hh), Math.ceil(bw * w), Math.ceil(bh * hh));
  }
}

export default scene;
