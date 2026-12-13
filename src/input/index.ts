/**
 * Input: devices, bindings, and swing controllers (DESIGN §7, §15).
 * The swing controllers and helpers are pure and safe to import in Node; createInput needs a window.
 */
export { createInput, holdOffPresses, padInfo } from './devices';
export type { PadInfo, PadPressInfo } from './devices';
export type { PadDating } from './padClock';
export { createSwingController, createMeterSwingController } from './swing';
export type { TimedSwingInput, DragSample, StickSample, ScaledSwingState, MeterKey, MeterTimeline, MeterSwingController } from './swing';
export {
  powerAt, powerCurve, timeToPower, releaseRunS, timingWindowsMs, timingMsFor, threeClickQuality,
  tempoWindowMs, tempoFromMs, tempoMsFor, analogQuality, evalKeys, powerKeys, runKeys, runScale, tempoKeys,
} from './swing';
export { simulateSwing, runThreeClick, runAnalog, analogPlanFor, threeClickPlanFor, analogTimeline } from './swingSim';
export type { SwingTimeline, SwingSimResult, ThreeClickPlan, AnalogPlan } from './swingSim';
export {
  ACTIONS, AXES, KBM_BINDINGS, PAD_BINDINGS, KBM_AXES, PAD_AXES, PAD, PAD_AXIS, INPUT_CONFIG, actionGlyphs, axisGlyph, padFamily,
} from './bindings';
export type { KbmBinding, PadBinding, PadFamily } from './bindings';
