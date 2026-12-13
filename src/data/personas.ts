import type { BotPersona } from '../core/types';

export const PERSONAS: Record<BotPersona['id'], BotPersona> = {
  novice: { id: 'novice', label: 'Novice', timingSdMs: 75, powerSd: 0.07, pathSd: 0.45, tempoSd: 0.5, aimSlipChance: 0.35, aimSlipDeg: 6 },
  casual: { id: 'casual', label: 'Casual', timingSdMs: 45, powerSd: 0.045, pathSd: 0.3, tempoSd: 0.35, aimSlipChance: 0.15, aimSlipDeg: 3 },
  skilled: { id: 'skilled', label: 'Skilled', timingSdMs: 28, powerSd: 0.025, pathSd: 0.18, tempoSd: 0.2, aimSlipChance: 0.05, aimSlipDeg: 2 },
  expert: { id: 'expert', label: 'Expert', timingSdMs: 16, powerSd: 0.015, pathSd: 0.1, tempoSd: 0.12, aimSlipChance: 0, aimSlipDeg: 0 },
};
