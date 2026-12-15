/**
 * The in-round HUD (DESIGN §14). Built once. `update` compares the model with the last one it drew
 * and writes only what changed, so an unchanged model touches no DOM and draws no canvas.
 */
import type { DeviceId, HoleWorld, HudViewModel, InputAction, InputManager, MeterTrack, Standing, Vec3 } from '../core/types';
import { fitCanvas, h, pixelRatio, setClass, setShown, setStyle, setText } from './dom';
import {
  CLASS_LABEL, QUALITY_LABEL, SHOT_LABEL, STYLE_LABEL, degText, dist, elevationText, flightNumber, hyzerText, percent,
  speed, toPar, windText,
} from './format';
import { activeKind, deviceKind, glyphEl, glyphLabel } from './glyphs';
import {
  carrierBox, drawMeterOver, drawMeterUnder, fillClip, fillPower, markerScaleOf, meterGeom, needlePower, needleSvg,
  powerToX, sameFrame, trackTransform, type MeterFrame, type MeterGeom,
} from './meter';
import { drawWorldMap, loadCourseMap, prepareWorldMap, type MapLies } from './minimap';

interface Prev {
  units: string;
  phase: string;
  holeNumber: number;
  holePar: number;
  holeLen: number;
  holeName: string;
  pName: string;
  pColor: string;
  pToPar: number;
  pThrow: number;
  pFor: string;
  lieLabel: string;
  lieDist: number;
  lieElev: number;
  liePutt: boolean;
  windSpeed: number;
  windRel: number;
  discId: string;
  discIndex: number;
  discCount: number;
  style: string;
  shot: string;
  hyzer: number;
  launch: number;
  nose: number;
  predCarry: number;
  predTotal: number;
  make: number;
  caddie: string;
  flDist: number;
  flHeight: number;
  flSpeed: number;
  device: string;
  standingsKey: string;
}

function blankPrev(): Prev {
  return {
    units: '', phase: '', holeNumber: NaN, holePar: NaN, holeLen: NaN, holeName: '\0', pName: '\0', pColor: '', pToPar: NaN,
    pThrow: NaN, pFor: '\0', lieLabel: '\0', lieDist: NaN, lieElev: NaN, liePutt: false, windSpeed: NaN, windRel: NaN,
    discId: '', discIndex: NaN, discCount: NaN, style: '', shot: '', hyzer: NaN, launch: NaN, nose: NaN, predCarry: NaN,
    predTotal: NaN, make: NaN, caddie: '\0', flDist: NaN, flHeight: NaN, flSpeed: NaN, device: '',
    standingsKey: '\0',
  };
}

export interface Hud {
  el: HTMLElement;
  setVisible(v: boolean): void;
  update(vm: HudViewModel): void;
  setMap(world: HoleWorld | null, lies: { position: Vec3; color: string }[], aim: { from: Vec3; heading: number; landing: Vec3 | null } | null): void;
  /** Re-render glyphs after a device change. */
  refreshDevice(): void;
  /** Which side of the frame the golfer stands on; the swing meter takes the other bottom corner. */
  setGolferSide(side: 'left' | 'right'): void;
  /** True once after the Next hint was clicked. */
  takeNext(): boolean;
  /**
   * The next setMap's ground for this world, painted ahead a step at a time while the HUD is still
   * hidden (a hole's flyover), so a turn's first frame only copies it. Null when there is none to paint.
   */
  prepareMap(world: HoleWorld, lies: { position: Vec3; color: string }[]): Generator<void, void, void> | null;
}

/**
 * Moves one meter layer by transform alone. Given a track it hands the whole path to the Web
 * Animations API, keyed to the track's own times, so the compositor puts the layer where it belongs
 * at every displayed frame, through main-thread and GPU stalls, and no frame ever estimates it.
 * Without a track it sits where the state says. The transform is a fraction of the layer's own box
 * (trackTransform), so a resize or a zoom needs nothing redone.
 */
class Mover {
  private anim: Animation | null = null;
  private keys: MeterTrack['keys'] = [];
  private shown = '';
  private value = 0;

  constructor(
    private readonly el: HTMLElement,
    private readonly css: (v: number) => string,
  ) {}

  follow(track: MeterTrack | null, value: number): void {
    const keys = track?.keys;
    if (keys && keys.length > 1 && keys[keys.length - 1].atMs > keys[0].atMs && typeof this.el.animate === 'function') {
      if (!this.anim || !sameKeys(this.keys, keys)) this.play(keys);
      return;
    }
    this.stop();
    // Without the Web Animations API a track is still exact, just sampled once a frame.
    const v = keys && keys.length > 0 ? trackAt(keys, performance.now()) : value;
    // Compared as a number first, so a layer at rest builds no string per frame.
    if (v === this.value && this.shown !== '') return;
    this.value = v;
    this.set(this.css(v));
  }

  stop(): void {
    if (!this.anim) return;
    this.anim.cancel();
    this.anim = null;
    this.keys = [];
  }

  private set(t: string): void {
    if (t === this.shown) return;
    this.shown = t;
    this.el.style.transform = t;
  }

  private play(keys: MeterTrack['keys']): void {
    this.stop();
    const t0 = keys[0].atMs;
    const span = keys[keys.length - 1].atMs - t0;
    const frames = keys.map((k) => ({ transform: this.css(k.value), offset: (k.atMs - t0) / span }));
    const anim = this.el.animate(frames, { duration: span, fill: 'both', easing: 'linear' });
    // The document timeline counts from the same origin as performance.now(), so the track's own
    // times place it: a layer created a frame late is still exactly where it should be.
    anim.startTime = t0;
    this.anim = anim;
    this.keys = keys.map((k) => ({ atMs: k.atMs, value: k.value }));
    this.shown = '';
  }
}

function sameKeys(a: MeterTrack['keys'], b: MeterTrack['keys']): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].atMs !== b[i].atMs || a[i].value !== b[i].value) return false;
  return true;
}

/** A track's value at `ms`: straight lines between keys, holding outside them. */
function trackAt(keys: MeterTrack['keys'], ms: number): number {
  if (!(ms > keys[0].atMs)) return keys[0].value;
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i];
    if (ms < b.atMs) {
      const a = keys[i - 1];
      return a.value + ((ms - a.atMs) / (b.atMs - a.atMs)) * (b.value - a.value);
    }
  }
  return keys[keys.length - 1].value;
}

function readout(label: string): { el: HTMLElement; value: HTMLElement } {
  const value = h('span', 'ro__value');
  return { el: h('div', 'ro', h('span', 'ro__label', label), value), value };
}

export function createHud(input: InputManager): Hud {
  let prev = blankPrev();
  let visible = false;

  // Top left: hole and player.
  const holeNum = h('span', 'hud-hole__num');
  const holePar = h('span', 'hud-hole__meta');
  const holeName = h('div', 'hud-hole__name');
  const pName = h('span', 'hud-player__name');
  const pToPar = h('span', 'hud-player__topar');
  const pThrow = h('div', 'hud-player__throw');
  // Which controller plays this turn, so a shared couch knows whose hands it is in.
  const pDevice = h('div', 'hud-player__device');
  const player = h('div', 'hud-player', h('div', 'hud-player__top', pName, pToPar), pThrow, pDevice);
  const holePanel = h('section', 'panel hud-hole', h('div', 'hud-hole__line', holeNum, holePar), holeName, player);
  holePanel.setAttribute('aria-label', 'Hole');

  // Top center: standings.
  const standings = h('ol', 'hud-standings');

  // Top right: wind and map.
  const arrow = h('span', 'wind-arrow');
  arrow.innerHTML =
    '<svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><path d="M20 3 L31 18 L23 18 L23 37 L17 37 L17 18 L9 18 Z" fill="currentColor"/></svg>';
  const windSpeed = h('span', 'hud-wind__speed');
  const windDir = h('span', 'hud-wind__dir');
  const windPanel = h('section', 'panel hud-wind', arrow, h('div', 'hud-wind__text', windSpeed, windDir));
  windPanel.setAttribute('aria-label', 'Wind');
  const mapCanvas = h('canvas', 'hud-map__canvas');
  const mapPanel = h('section', 'panel hud-map', mapCanvas);
  mapPanel.setAttribute('aria-label', 'Hole map');

  // Bottom left: disc card.
  const discSwatch = h('span', 'disc-swatch');
  const discName = h('span', 'hud-disc__name');
  const discClass = h('div', 'hud-disc__class');
  const discNums = h('div', 'flight-nums');
  const numEls: HTMLElement[] = [];
  for (const k of ['Speed', 'Glide', 'Turn', 'Fade']) {
    const v = h('span', 'flight-nums__v');
    numEls.push(v);
    discNums.append(h('span', 'flight-nums__cell', v, h('span', 'flight-nums__k', k)));
  }
  const discCount = h('div', 'hud-disc__count');
  const discPanel = h('section', 'panel hud-disc', h('div', 'hud-disc__head', discSwatch, discName), discClass, discNums, discCount);
  discPanel.setAttribute('aria-label', 'Disc');

  // Bottom center: lie, preview, swing meter, flight.
  const lieSurface = h('span', 'hud-lie__surface');
  const lieDist = h('span', 'hud-lie__dist');
  const lieElev = h('span', 'hud-lie__elev');
  const pred = h('div', 'hud-lie__pred');
  const make = h('div', 'hud-lie__make');
  const caddie = h('div', 'hud-lie__caddie');
  const liePanel = h('section', 'panel hud-lie', h('div', 'hud-lie__line', lieSurface, lieDist, lieElev), pred, make, caddie);
  liePanel.setAttribute('aria-label', 'Lie');

  const meterPower = h('span', 'hud-meter__power');
  const meterLabel = h('span', 'hud-meter__label', 'Power');
  // Still parts on two canvases, under and over the fill. The moving parts only ever change
  // transform (see Mover). In the backswing the fill and the needle on its edge are one layer, the
  // carrier, so nothing can draw them apart; after the lock the fill stays and the run needle goes on.
  const meterCanvas = h('canvas', 'hud-meter__canvas');
  const meterOver = h('canvas', 'hud-meter__canvas hud-meter__canvas--over');
  const meterFill = h('div', 'hud-meter__fill');
  const meterHead = h('div', 'hud-meter__head-needle');
  const meterCarrier = h('div', 'hud-meter__carrier', meterFill, meterHead);
  const meterLane = h('div', 'hud-meter__lane', meterCarrier);
  const meterRun = h('div', 'hud-meter__run');
  const meterGauge = h('div', 'hud-meter__gauge', meterCanvas, meterLane, meterOver, meterRun);
  // While swinging the meter is the only bottom panel, so it carries the swing's hints.
  const meterHints = h('div', 'hud-meter__hints');
  const meterPanel = h('section', 'panel hud-meter', h('div', 'hud-meter__head', meterLabel, meterPower), meterGauge, meterHints);
  meterPanel.setAttribute('aria-label', 'Swing meter');

  const flDist = readout('Distance');
  const flHeight = readout('Height');
  const flSpeed = readout('Speed');
  const flightPanel = h('section', 'panel hud-flight', flDist.el, flHeight.el, flSpeed.el);
  flightPanel.setAttribute('aria-label', 'Flight');

  // Bottom right: shot readouts and hints.
  const roStyle = readout('Style');
  const roShot = readout('Shot');
  const roHyzer = readout('Angle');
  const roLaunch = readout('Launch');
  const roNose = readout('Nose');
  const shotGrid = h('div', 'ro-grid', roStyle.el, roShot.el, roHyzer.el, roLaunch.el, roNose.el);
  const hintList = h('div', 'hud-hints');
  const shotPanel = h('section', 'panel hud-shot', shotGrid, hintList);
  shotPanel.setAttribute('aria-label', 'Shot');

  // While swinging the meter sits alone in the bottom corner away from the golfer (CSS, by the
  // golfer-left and golfer-right classes): the whole motion, x-step and all, must show.
  const el = h(
    'div',
    'hud',
    h('div', 'hud-row hud-row--top', holePanel, standings, h('div', 'hud-tr', windPanel, mapPanel)),
    h('div', 'hud-row hud-row--bottom', discPanel, meterPanel, h('div', 'hud-center', liePanel, flightPanel), shotPanel),
  );
  el.hidden = true;
  el.classList.add('golfer-left');

  // The meter follows its box. Layout is read on resize and once when the meter is shown, never per frame.
  let geom: MeterGeom = meterGeom(520, 92);
  const meterIn: MeterFrame = { locked: null, scale: null, perfect: 0, good: 0, target: null };
  let meterDrawn: MeterFrame | null = null;
  // Percentages of track-wide boxes, never pixel lengths: a pixel translate is what a zoomed
  // ancestor, a device pixel ratio, or the compositor can scale differently from the canvases.
  const fillMover = new Mover(meterCarrier, trackTransform);
  const needleMover = new Mover(meterRun, trackTransform);
  // Device pixels per CSS pixel of the meter's canvases. Each canvas is exactly its backing store
  // at this ratio, never stretched to the box, so a mark drawn on a device pixel shows on one.
  let meterPx = 1;
  const fitMeterCanvas = (c: HTMLCanvasElement, w: number, hh: number): boolean => {
    const changed = fitCanvas(c, w, hh);
    meterPx = pixelRatio(c);
    setStyle(c, 'width', `${c.width / meterPx}px`);
    setStyle(c, 'height', `${c.height / meterPx}px`);
    return changed;
  };
  const layoutMeter = (w: number, hh: number) => {
    geom = meterGeom(w, hh);
    fitMeterCanvas(meterCanvas, w, hh);
    fitMeterCanvas(meterOver, w, hh);
    const box = carrierBox(geom);
    const n = needleSvg(geom);
    setStyle(meterLane, 'clip-path', fillClip(geom));
    for (const el of [meterCarrier, meterRun]) {
      setStyle(el, 'left', `${box.left}px`);
      setStyle(el, 'width', `${box.width}px`);
    }
    // The fill is as long as the whole power range and ends at the carrier's right edge; the lane's
    // clip cuts it at the release line.
    const x0 = powerToX(0, geom.padX, geom.tw);
    setStyle(meterFill, 'top', `${geom.top}px`);
    setStyle(meterFill, 'width', `${geom.padX + geom.tw - x0}px`);
    setStyle(meterFill, 'height', `${geom.fillH}px`);
    for (const el of [meterHead, meterRun]) {
      setStyle(el, 'top', `${n.top}px`);
      el.innerHTML = n.svg;
      const svg = el.firstElementChild as SVGElement | null;
      if (svg) {
        svg.style.left = `calc(100% + ${n.left}px)`;
        svg.style.top = '0px';
      }
    }
    meterDrawn = null;
  };
  /** The gauge's width in its own CSS pixels, fractions kept (clientWidth rounds), so the track fits the real box. */
  const gaugeWidth = (): number => {
    const zoom = (meterGauge as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
    const w = meterGauge.getBoundingClientRect().width / zoom;
    return w > 0 ? w : meterGauge.clientWidth;
  };
  /** Canvas backing stores follow the device pixel ratio and the UI zoom, which change without a resize of the box. */
  const refit = () => {
    const w = gaugeWidth();
    const hh = meterGauge.clientHeight;
    if (w > 0 && hh > 0) {
      const under = fitMeterCanvas(meterCanvas, w, hh);
      if ((fitMeterCanvas(meterOver, w, hh) || under) && !meterPanel.hidden) redrawMeter();
    }
    const mw = mapCanvas.clientWidth;
    const mh = mapCanvas.clientHeight;
    if (mw > 0 && mh > 0) mapSized = true;
    if (mw > 0 && mh > 0 && fitCanvas(mapCanvas, mw, mh)) redrawMap();
  };
  /** Read the meter's box now; true when it has one. */
  const measureMeter = (): boolean => {
    const w = gaugeWidth();
    const hh = meterGauge.clientHeight;
    if (w <= 0 || hh <= 0) return false;
    if (w !== geom.w || hh !== geom.h || meterCanvas.width === 0 || meterDrawn === null) layoutMeter(w, hh);
    return true;
  };
  const redrawMeter = () => {
    const under = meterCanvas.getContext('2d');
    const over = meterOver.getContext('2d');
    if (!under || !over) return;
    const px = meterPx;
    for (const ctx of [under, over]) ctx.setTransform(px, 0, 0, px, 0, 0);
    drawMeterUnder(under, geom, meterIn, px);
    drawMeterOver(over, geom, meterIn, px);
    meterDrawn = { ...meterIn };
  };
  const ro = new ResizeObserver(() => {
    const w = gaugeWidth();
    const hh = meterGauge.clientHeight;
    if (w > 0 && hh > 0) {
      layoutMeter(w, hh);
      if (!meterPanel.hidden) redrawMeter();
    }
    const mw = mapCanvas.clientWidth;
    const mh = mapCanvas.clientHeight;
    if (mw > 0 && mh > 0) mapSized = true;
    if (mw > 0 && mh > 0 && fitCanvas(mapCanvas, mw, mh)) redrawMap();
  });
  ro.observe(meterGauge);
  ro.observe(mapCanvas);
  window.addEventListener('resize', refit);
  // A window moved to a screen of another pixel ratio fires no resize.
  const watchRatio = () => {
    const q = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    q?.addEventListener('change', () => {
      refit();
      watchRatio();
    }, { once: true });
  };
  watchRatio();

  // Map state.
  /** The map's canvas has been sized to its box at least once. */
  let mapSized = false;
  let mapWorld: HoleWorld | null = null;
  const mapExtra: MapLies = { lies: [], aim: null };
  let mapUnits: 'ft' | 'm' = 'ft';
  function redrawMap(): void {
    const ctx = mapCanvas.getContext('2d');
    if (!mapWorld) {
      ctx?.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
      return;
    }
    drawWorldMap(mapCanvas, mapWorld, mapExtra, mapUnits);
  }

  // Redraw once the course module's map arrives.
  void loadCourseMap().then((ok) => {
    if (ok && mapWorld) redrawMap();
  });

  let lastDevice: DeviceId = 'kbm';
  let lastHints: HudViewModel['hints'] = [];
  let hintsInMeter = false;
  let nextClicked = false;

  function renderHints(device: DeviceId, hints: HudViewModel['hints']): void {
    const seatKind = deviceKind(input, device);
    // Any controller may press skip, not only the seat's, so it names whichever was used last.
    const anyone = activeKind(input);
    const nodes: HTMLElement[] = [];
    for (const hnt of hints) {
      const skip = hnt.action === 'skip';
      const kind = skip ? anyone.kind : seatKind;
      // A hint may name its own glyph: the analog swing is a stick or a drag, not a button.
      const label = hnt.glyph || glyphLabel(input, hnt.action as InputAction, skip ? anyone.id : device);
      if (hnt.action === 'skip' && hnt.label === 'Next') {
        // A mouse-only player has no B or Enter to hand, so Next is also a button to click.
        const btn = h('button', 'hint hint--button', glyphEl(label, kind), h('span', 'hint__label', hnt.label));
        btn.type = 'button';
        btn.addEventListener('click', () => {
          nextClicked = true;
        });
        nodes.push(btn);
        continue;
      }
      nodes.push(h('span', 'hint', glyphEl(label, kind), h('span', 'hint__label', hnt.label)));
    }
    (hintsInMeter ? meterHints : hintList).replaceChildren(...nodes);
    (hintsInMeter ? hintList : meterHints).replaceChildren();
  }

  // Element-wise compares: building keys would allocate every frame.
  let shownHints: { action: string; label: string; glyph: string }[] = [];
  function sameHints(hints: HudViewModel['hints']): boolean {
    if (hints.length !== shownHints.length) return false;
    for (let i = 0; i < hints.length; i++) {
      const a = hints[i];
      const b = shownHints[i];
      if (a.action !== b.action || a.label !== b.label || (a.glyph ?? '') !== b.glyph) return false;
    }
    return true;
  }

  let shownStandings: Standing[] = [];
  function sameStandings(list: Standing[]): boolean {
    if (list.length !== shownStandings.length) return false;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const b = shownStandings[i];
      if (
        a.playerIndex !== b.playerIndex || a.name !== b.name || a.color !== b.color || a.toPar !== b.toPar ||
        a.thru !== b.thru || a.rank !== b.rank || a.detail !== b.detail
      ) return false;
    }
    return true;
  }

  function renderStandings(list: Standing[], current: string): void {
    const items: HTMLElement[] = [];
    const sorted = [...list].sort((a, b) => a.rank - b.rank || a.playerIndex - b.playerIndex);
    for (const s of sorted) {
      const chip = h(
        'li',
        'chip',
        h('span', 'chip__rank', String(s.rank)),
        h('span', 'chip__swatch'),
        h('span', 'chip__name', s.name),
        h('span', 'chip__score', s.detail || toPar(s.toPar)),
        h('span', 'chip__thru', s.thru >= 18 ? 'F' : `thru ${s.thru}`),
      );
      chip.style.setProperty('--pc', s.color);
      if (s.name === current) chip.classList.add('is-active');
      items.push(chip);
    }
    standings.replaceChildren(...items);
  }

  function update(vm: HudViewModel): void {
    const p = prev;
    const u = vm.units;
    const unitsChanged = p.units !== u;
    if (unitsChanged) {
      p.units = u;
      mapUnits = u;
    }
    if (p.phase !== vm.phase) {
      p.phase = vm.phase;
      const flying = vm.phase === 'flight' || vm.phase === 'result';
      const swinging = vm.phase === 'swing';
      setShown(meterPanel, swinging);
      setShown(flightPanel, flying);
      // While swinging the golfer, the meter, and the line are all that matter: the meter stands
      // alone, with its hints, and nothing else sits at the bottom.
      setShown(liePanel, vm.phase === 'aim');
      setShown(discPanel, vm.phase === 'aim');
      setShown(shotPanel, !swinging);
      setShown(shotGrid, !flying);
      setClass(el, 'is-flight', flying);
      setClass(el, 'is-swing', swinging);
      if (hintsInMeter !== swinging) {
        hintsInMeter = swinging;
        // Never equal to a real list, so the hints redraw into their new home.
        shownHints = [{ action: '', label: '', glyph: '\0' }];
      }
      // At rest only the distance thrown still means something.
      setShown(flHeight.el, vm.phase === 'flight');
      setShown(flSpeed.el, vm.phase === 'flight');
      setText(flDist.el.firstElementChild as HTMLElement, vm.phase === 'flight' ? 'Distance' : 'Thrown');
      if (swinging) {
        meterDrawn = null;
      } else {
        fillMover.stop();
        needleMover.stop();
      }
    }

    // Hole.
    if (unitsChanged || p.holeNumber !== vm.hole.number || p.holePar !== vm.hole.par || p.holeLen !== vm.hole.lengthM) {
      p.holeNumber = vm.hole.number;
      p.holePar = vm.hole.par;
      p.holeLen = vm.hole.lengthM;
      setText(holeNum, `Hole ${vm.hole.number}`);
      setText(holePar, `Par ${vm.hole.par} · ${dist(vm.hole.lengthM, u)}`);
    }
    if (p.holeName !== vm.hole.name) {
      p.holeName = vm.hole.name;
      setText(holeName, vm.hole.name);
    }

    // Player.
    if (p.pName !== vm.player.name) {
      p.pName = vm.player.name;
      setText(pName, vm.player.name);
      p.standingsKey = '\0';
    }
    if (p.pColor !== vm.player.color) {
      p.pColor = vm.player.color;
      setStyle(player, '--pc', vm.player.color);
    }
    if (p.pToPar !== vm.player.toPar) {
      p.pToPar = vm.player.toPar;
      setText(pToPar, toPar(vm.player.toPar));
    }
    if (p.pThrow !== vm.player.throwNumber || p.pFor !== vm.player.forScore) {
      p.pThrow = vm.player.throwNumber;
      p.pFor = vm.player.forScore;
      setText(pThrow, vm.player.forScore ? `Throw ${vm.player.throwNumber}, ${vm.player.forScore}` : `Throw ${vm.player.throwNumber}`);
    }
    // setText and setShown skip unchanged values, so a repeat model still touches no DOM.
    setText(pDevice, vm.player.deviceLabel ?? '');
    setShown(pDevice, !!vm.player.deviceLabel);

    // Standings.
    if (vm.standings.length > 1) {
      if (p.standingsKey !== vm.player.name || !sameStandings(vm.standings)) {
        p.standingsKey = vm.player.name;
        shownStandings = vm.standings.map((s) => ({ ...s }));
        renderStandings(vm.standings, vm.player.name);
      }
      setShown(standings, true);
    } else setShown(standings, false);

    // Wind.
    if (unitsChanged || p.windSpeed !== vm.wind.speed || p.windRel !== vm.wind.rel) {
      p.windSpeed = vm.wind.speed;
      p.windRel = vm.wind.rel;
      setText(windSpeed, speed(vm.wind.speed, u));
      setText(windDir, windText(vm.wind.speed, vm.wind.rel));
      setStyle(arrow, 'transform', `rotate(${Math.round((vm.wind.rel * 180) / Math.PI)}deg)`);
      setClass(arrow, 'is-calm', vm.wind.speed < 0.5);
    }

    // Disc.
    const d = vm.disc.def;
    if (p.discId !== d.id) {
      p.discId = d.id;
      setText(discName, d.name);
      setText(discClass, `${CLASS_LABEL[d.class]} · ${d.maker}`);
      setText(numEls[0], flightNumber(d.speed));
      setText(numEls[1], flightNumber(d.glide));
      setText(numEls[2], flightNumber(d.turn));
      setText(numEls[3], flightNumber(d.fade));
      setStyle(discSwatch, '--disc', d.color);
      setStyle(discSwatch, '--rim', d.rimColor);
    }
    if (p.discIndex !== vm.disc.index || p.discCount !== vm.disc.count) {
      p.discIndex = vm.disc.index;
      p.discCount = vm.disc.count;
      setText(discCount, `Disc ${vm.disc.index + 1} of ${vm.disc.count}`);
    }

    // Lie.
    if (p.lieLabel !== vm.lie.label) {
      p.lieLabel = vm.lie.label;
      setText(lieSurface, vm.lie.label);
    }
    if (unitsChanged || p.lieDist !== vm.lie.distanceM || p.lieElev !== vm.lie.elevationM) {
      p.lieDist = vm.lie.distanceM;
      p.lieElev = vm.lie.elevationM;
      setText(lieDist, `${dist(vm.lie.distanceM, u)} to the pin`);
      setText(lieElev, elevationText(vm.lie.elevationM, u));
    }
    const carry = vm.prediction ? vm.prediction.carryM : -1;
    const total = vm.prediction ? vm.prediction.totalM : -1;
    if (unitsChanged || p.predCarry !== carry || p.predTotal !== total) {
      p.predCarry = carry;
      p.predTotal = total;
      setShown(pred, vm.prediction !== null);
      if (vm.prediction) setText(pred, `Carry ${dist(carry, u)} · Rest ${dist(total, u)}`);
    }
    const mk = vm.makeChance ?? -1;
    if (p.make !== mk) {
      p.make = mk;
      setShown(make, mk >= 0);
      if (mk >= 0) setText(make, `Make chance ${percent(mk)}`);
    }
    if (p.caddie !== vm.caddieNote) {
      p.caddie = vm.caddieNote;
      setShown(caddie, vm.caddieNote.length > 0);
      setText(caddie, vm.caddieNote);
    }

    // Shot.
    if (p.style !== vm.shot.style) {
      p.style = vm.shot.style;
      setText(roStyle.value, STYLE_LABEL[vm.shot.style]);
    }
    if (p.shot !== vm.shot.shot) {
      p.shot = vm.shot.shot;
      setText(roShot.value, SHOT_LABEL[vm.shot.shot]);
    }
    if (p.hyzer !== vm.shot.hyzerDeg) {
      p.hyzer = vm.shot.hyzerDeg;
      setText(roHyzer.value, hyzerText(vm.shot.hyzerDeg));
    }
    if (p.launch !== vm.shot.launchDeg) {
      p.launch = vm.shot.launchDeg;
      setText(roLaunch.value, degText(vm.shot.launchDeg));
    }
    if (p.nose !== vm.shot.noseDeg) {
      p.nose = vm.shot.noseDeg;
      setText(roNose.value, degText(vm.shot.noseDeg, 1));
    }

    // Flight.
    if (vm.flight) {
      const f = vm.flight;
      if (unitsChanged || p.flDist !== f.distanceM || p.flHeight !== f.heightM || p.flSpeed !== f.speed) {
        p.flDist = f.distanceM;
        p.flHeight = f.heightM;
        p.flSpeed = f.speed;
        setText(flDist.value, dist(f.distanceM, u));
        setText(flHeight.value, dist(f.heightM, u));
        setText(flSpeed.value, speed(f.speed, u));
      }
    }

    // Hints.
    if (p.device !== vm.device || !sameHints(vm.hints)) {
      p.device = vm.device;
      shownHints = vm.hints.map((x) => ({ action: x.action, label: x.label, glyph: x.glyph ?? '' }));
      lastDevice = vm.device;
      lastHints = vm.hints;
      renderHints(vm.device, vm.hints);
    }

    // Swing meter.
    if (vm.phase === 'swing' && vm.swing) {
      const s = vm.swing;
      meterIn.locked = s.lockedPower;
      // Analog zones belong to the follow-through; once it is judged only the result is left.
      meterIn.scale = s.goodZone > 0 && (!s.result || s.result.mechanic === 'threeClick') ? markerScaleOf(s) : null;
      meterIn.perfect = s.perfectZone;
      meterIn.good = s.goodZone;
      meterIn.target = vm.powerTarget;
      if (!meterDrawn || !sameFrame(meterDrawn, meterIn)) {
        // A newly shown meter is measured now, so its first draw is not at whatever size it last had.
        if (!meterDrawn) measureMeter();
        redrawMeter();
      }
      // The moving parts: along the director's tracks when it gives them, else where the state says.
      const tracks = vm.meterTracks ?? null;
      const live = s.phase !== 'ready' && s.phase !== 'cancelled';
      const climbing = s.phase === 'backswing';
      // The backswing's needle rides the carrier with the fill; from the lock the run needle takes over.
      setShown(meterHead, climbing);
      setShown(meterRun, live && !climbing);
      fillMover.follow(climbing ? tracks?.power ?? null : null, live ? fillPower(s) : 0);
      needleMover.follow(s.phase === 'forward' ? tracks?.marker ?? null : null, needlePower(s));
      const quality = s.result ? QUALITY_LABEL[s.result.quality] : '';
      setText(meterPower, `${Math.round(fillPower(s) * 100)}%`);
      setText(meterLabel, quality || (s.lockedPower !== null ? 'Power locked' : 'Power'));
      setClass(meterLabel, 'is-result', quality !== '');
      setClass(meterLabel, 'is-good', !!s.result && (s.result.quality === 'perfect' || s.result.quality === 'good'));
    }
  }

  return {
    el,
    setVisible(v) {
      if (v === visible) return;
      visible = v;
      el.hidden = !v;
      if (v) {
        prev = blankPrev();
        shownHints = [];
        shownStandings = [];
        meterDrawn = null;
      } else {
        fillMover.stop();
        needleMover.stop();
      }
    },
    update,
    setMap(world, lies, aim) {
      // Compare by value so a director that calls this every frame redraws only on change.
      let same = world === mapWorld && lies.length === mapExtra.lies.length;
      if (same) {
        for (let i = 0; i < lies.length; i++) {
          const a = lies[i];
          const b = mapExtra.lies[i];
          if (a.color !== b.color || a.position.x !== b.position.x || a.position.z !== b.position.z) {
            same = false;
            break;
          }
        }
      }
      const pa = mapExtra.aim;
      if (same) {
        if (!aim !== !pa) same = false;
        else if (aim && pa) {
          same =
            aim.heading === pa.heading && aim.from.x === pa.from.x && aim.from.z === pa.from.z &&
            (aim.landing === null) === (pa.landing === null) &&
            (!aim.landing || !pa.landing || (aim.landing.x === pa.landing.x && aim.landing.z === pa.landing.z));
        }
      }
      if (same) return;
      mapWorld = world;
      mapExtra.lies = lies.map((l) => ({ position: { ...l.position }, color: l.color }));
      mapExtra.aim = aim ? { from: { ...aim.from }, heading: aim.heading, landing: aim.landing ? { ...aim.landing } : null } : null;
      setShown(mapPanel, world !== null);
      redrawMap();
    },
    refreshDevice() {
      renderHints(lastDevice, lastHints);
    },
    setGolferSide(side) {
      setClass(el, 'golfer-left', side === 'left');
      setClass(el, 'golfer-right', side === 'right');
    },
    takeNext() {
      const was = nextClicked;
      nextClicked = false;
      return was;
    },
    prepareMap(world, lies) {
      if (!mapSized && el.hidden) {
        // Never shown yet: lay the HUD out unseen for a moment to size the canvas as its first showing would.
        const vis = el.style.visibility;
        el.style.visibility = 'hidden';
        el.hidden = false;
        const mw = mapCanvas.clientWidth;
        const mh = mapCanvas.clientHeight;
        if (mw > 0 && mh > 0) {
          mapSized = true;
          fitCanvas(mapCanvas, mw, mh);
        }
        el.hidden = true;
        el.style.visibility = vis;
      }
      if (!mapSized) return null;
      return prepareWorldMap(mapCanvas, world, { lies, aim: null });
    },
  };
}
