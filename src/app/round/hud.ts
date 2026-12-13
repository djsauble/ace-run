/**
 * One HudViewModel for the whole round. The director writes into it every frame and hands the same
 * object to the HUD, which diffs field by field, so a still frame costs no allocation and no DOM.
 */
import { SURFACE_PROPS } from '../../core/constants';
import type { DiscDef, HudViewModel, LieInfo, ShotSetup, Standing } from '../../core/types';

export interface HudModel {
  vm: HudViewModel;
  prediction: { carryM: number; totalM: number };
  flight: { distanceM: number; heightM: number; speed: number };
}

export function createHudModel(disc: DiscDef): HudModel {
  const prediction = { carryM: 0, totalM: 0 };
  const flight = { distanceM: 0, heightM: 0, speed: 0 };
  const vm: HudViewModel = {
    units: 'ft',
    phase: 'aim',
    device: 'kbm',
    hole: { number: 1, par: 3, lengthM: 0, name: '' },
    player: { name: '', color: '#32CD32', toPar: 0, throwNumber: 1, forScore: '' },
    lie: { label: '', distanceM: 0, elevationM: 0, isPutt: false },
    wind: { speed: 0, rel: 0 },
    disc: { def: disc, index: 0, count: 1 },
    shot: { style: 'backhand', shot: 'drive', hyzerDeg: 0, launchDeg: 0, noseDeg: 0 },
    prediction: null,
    makeChance: null,
    swing: null,
    powerTarget: null,
    flight: null,
    standings: [],
    hints: [],
    caddieNote: '',
  };
  return { vm, prediction, flight };
}

export function lieLabel(lie: LieInfo): string {
  if (lie.onTee) return 'Tee';
  return SURFACE_PROPS[lie.surface]?.label ?? lie.surface;
}

export function writeLie(vm: HudViewModel, lie: LieInfo, isPutt: boolean): void {
  vm.lie.label = lieLabel(lie);
  vm.lie.distanceM = lie.distanceToBasket;
  vm.lie.elevationM = lie.elevationToBasket;
  vm.lie.isPutt = isPutt;
}

export function writeShot(vm: HudViewModel, s: ShotSetup, disc: DiscDef, index: number, count: number): void {
  vm.shot.style = s.style;
  vm.shot.shot = s.shot;
  vm.shot.hyzerDeg = s.hyzerDeg;
  vm.shot.launchDeg = s.launchDeg;
  vm.shot.noseDeg = s.noseDeg;
  vm.disc.def = disc;
  vm.disc.index = index;
  vm.disc.count = count;
}

/** The standings row for a player, or null. */
export function standingOf(standings: Standing[], playerIndex: number): Standing | null {
  for (const s of standings) if (s.playerIndex === playerIndex) return s;
  return null;
}
