import type {
  AcceptedScheduleRecord,
  CsvParseResult,
  JobInput,
  MachineConfig,
  OptimizationResult,
  ScenarioData,
  TariffPeriodBlock,
  TariffSlot,
  ValidationIssue,
} from '@/types/energyshift';

/**
 * Contract for `src/lib/scheduler/index.ts` (owned by Scheduler module).
 */
export interface SchedulerModuleContract {
  validateScenario: (scenario: ScenarioData) => ValidationIssue[];
  validateJobInput: (
    job: JobInput,
    horizonSlots: number
  ) => ValidationIssue[];
  optimizeSchedule: (
    scenario: ScenarioData,
    options?: { nodeBudget?: number; timeBudgetMs?: number }
  ) => OptimizationResult;
  formatSlotTime: (slot: number, machine: MachineConfig) => string;
  formatSlotRange: (
    startSlot: number,
    endSlot: number,
    machine: MachineConfig
  ) => string;
  getAvailableSlotMask: (machine: MachineConfig) => boolean[];
  groupTariffBlocks: (tariffs: TariffSlot[]) => TariffPeriodBlock[];
}

/**
 * Contract for `src/lib/data/index.ts` (owned by Sample Data & Persistence module).
 */
export interface DataModuleContract {
  SAMPLE_SCENARIOS: ScenarioData[];
  getDefaultScenario: () => ScenarioData;
  cloneScenario: (scenario: ScenarioData) => ScenarioData;
  computeInputFingerprint: (scenario: ScenarioData) => string;
  loadPersistedScenario: () => ScenarioData | null;
  savePersistedScenario: (scenario: ScenarioData) => void;
  clearPersistedScenario: () => void;
  loadAcceptedHistory: () => AcceptedScheduleRecord[];
  saveAcceptedRecord: (record: AcceptedScheduleRecord) => AcceptedScheduleRecord[];
  clearAcceptedHistory: () => void;
  parseJobsCsv: (csvText: string, horizonSlots: number) => CsvParseResult<JobInput>;
  parseTariffsCsv: (
    csvText: string,
    horizonSlots: number
  ) => CsvParseResult<TariffSlot>;
  exportJobsCsvTemplate: (jobs: JobInput[]) => string;
  exportTariffsCsvTemplate: (tariffs: TariffSlot[]) => string;
  exportScheduleCsv: (
    scenario: ScenarioData,
    result: OptimizationResult,
    acceptedRecord?: AcceptedScheduleRecord | null
  ) => string;
  exportScheduleJson: (
    scenario: ScenarioData,
    result: OptimizationResult,
    acceptedRecord?: AcceptedScheduleRecord | null
  ) => string;
}
