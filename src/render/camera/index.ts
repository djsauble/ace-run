import type { CameraDirector, GameRenderer, Settings } from '../../core/types';
import { createAceCameraDirector } from './director';

export function createCameraDirector(gr: GameRenderer, settings: Settings): CameraDirector {
  return createAceCameraDirector(gr, settings);
}

export { createAceCameraDirector, type AceCameraDirector, type CameraDirectorOptions, type CameraPoseInfo } from './director';
export { flightPlan, type FlightPlan } from './flightPlan';
export { CAM } from './config';
