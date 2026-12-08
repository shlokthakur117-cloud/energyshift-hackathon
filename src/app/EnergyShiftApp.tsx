'use client';

import React from 'react';
import { EnergyShiftWorkspace } from '@/components/EnergyShiftWorkspace';
import * as dataModule from '@/lib/data';
import { schedulerApi } from '@/lib/scheduler';
import type { DataModuleContract } from '@/lib/contracts';

const dataApi: DataModuleContract = {
  SAMPLE_SCENARIOS: dataModule.SAMPLE_SCENARIOS,
  getDefaultScenario: dataModule.getDefaultScenario,
  cloneScenario: dataModule.cloneScenario,
  computeInputFingerprint: dataModule.computeInputFingerprint,
  loadPersistedScenario: dataModule.loadPersistedScenario,
  savePersistedScenario: dataModule.savePersistedScenario,
  clearPersistedScenario: dataModule.clearPersistedScenario,
  loadAcceptedHistory: dataModule.loadAcceptedHistory,
  saveAcceptedRecord: dataModule.saveAcceptedRecord,
  clearAcceptedHistory: dataModule.clearAcceptedHistory,
  parseJobsCsv: dataModule.parseJobsCsv,
  parseTariffsCsv: dataModule.parseTariffsCsv,
  exportJobsCsvTemplate: dataModule.exportJobsCsvTemplate,
  exportTariffsCsvTemplate: dataModule.exportTariffsCsvTemplate,
  exportScheduleCsv: dataModule.exportScheduleCsv,
  exportScheduleJson: dataModule.exportScheduleJson,
};

export function EnergyShiftApp() {
  return <EnergyShiftWorkspace scheduler={schedulerApi} data={dataApi} />;
}
