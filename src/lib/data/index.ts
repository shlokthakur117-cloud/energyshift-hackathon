import type { DataModuleContract } from '@/lib/contracts';
import {
  exportJobsCsvTemplate,
  exportScheduleCsv,
  exportScheduleJson,
  exportTariffsCsvTemplate,
  parseJobsCsv,
  parseTariffsCsv,
} from './csv';
import {
  clearAcceptedHistory,
  clearPersistedScenario,
  computeInputFingerprint,
  loadAcceptedHistory,
  loadPersistedScenario,
  saveAcceptedRecord,
  savePersistedScenario,
} from './persistence';
import { cloneScenario, getDefaultScenario, SAMPLE_SCENARIOS } from './sampleScenarios';

export {
  SAMPLE_SCENARIOS,
  getDefaultScenario,
  cloneScenario,
  computeInputFingerprint,
  loadPersistedScenario,
  savePersistedScenario,
  clearPersistedScenario,
  loadAcceptedHistory,
  saveAcceptedRecord,
  clearAcceptedHistory,
  parseJobsCsv,
  parseTariffsCsv,
  exportJobsCsvTemplate,
  exportTariffsCsvTemplate,
  exportScheduleCsv,
  exportScheduleJson,
};

// Compile-time check ensuring exports match DataModuleContract 100%.
const _dataModuleContractCheck: DataModuleContract = {
  SAMPLE_SCENARIOS,
  getDefaultScenario,
  cloneScenario,
  computeInputFingerprint,
  loadPersistedScenario,
  savePersistedScenario,
  clearPersistedScenario,
  loadAcceptedHistory,
  saveAcceptedRecord,
  clearAcceptedHistory,
  parseJobsCsv,
  parseTariffsCsv,
  exportJobsCsvTemplate,
  exportTariffsCsvTemplate,
  exportScheduleCsv,
  exportScheduleJson,
};
void _dataModuleContractCheck;
