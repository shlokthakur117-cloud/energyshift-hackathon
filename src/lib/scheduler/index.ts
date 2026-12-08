import type { SchedulerModuleContract } from '@/lib/contracts';
import { computeBaselineSchedule } from './baseline';
import { buildDeterministicExplanations } from './explainer';
import { optimizeSchedule } from './optimizer';
import {
  formatSlotRange,
  formatSlotTime,
  getAvailableSlotMask,
  groupTariffBlocks,
  validateJobInput,
  validateScenario,
} from './validator';

export {
  validateScenario,
  validateJobInput,
  optimizeSchedule,
  formatSlotTime,
  formatSlotRange,
  getAvailableSlotMask,
  groupTariffBlocks,
  computeBaselineSchedule,
  buildDeterministicExplanations,
};

export const schedulerApi: SchedulerModuleContract = {
  validateScenario,
  validateJobInput,
  optimizeSchedule,
  formatSlotTime,
  formatSlotRange,
  getAvailableSlotMask,
  groupTariffBlocks,
};
