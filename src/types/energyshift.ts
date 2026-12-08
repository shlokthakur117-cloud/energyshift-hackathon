export type TariffTier = 'off-peak' | 'mid-peak' | 'shoulder' | 'peak' | 'custom';

export interface WorkingWindow {
  id: string;
  label: string;
  startSlot: number; // inclusive
  endSlot: number;   // exclusive
}

export interface DowntimeWindow {
  id: string;
  reason: string;
  startSlot: number; // inclusive
  endSlot: number;   // exclusive
}

export interface MachineConfig {
  machineId: string;
  machineName: string;
  horizonSlots: number;
  slotMinutes: number;
  startHourOfDay: number;
  currencySymbol: string;
  workingWindows: WorkingWindow[];
  downtimeWindows: DowntimeWindow[];
}

export interface TariffSlot {
  slot: number;
  pricePerKwh: number;
  periodLabel: string;
  tier: TariffTier;
}

export interface TariffPeriodBlock {
  id: string;
  label: string;
  tier: TariffTier;
  startSlot: number; // inclusive
  endSlot: number;   // exclusive
  pricePerKwh: number;
}

export interface JobInput {
  id: string;
  name: string;
  duration: number;
  energyPerSlot: number;
  earliestStart: number;
  dueTime: number;
  locked: boolean;
  started: boolean;
  fixedStartSlot: number | null;
  notes?: string;
}

export interface ScheduledJobPlacement {
  jobId: string;
  jobName: string;
  startSlot: number; // inclusive
  endSlot: number;   // exclusive (startSlot + duration)
  duration: number;
  energyPerSlot: number;
  totalEnergyKwh: number;
  totalCost: number;
  avgPricePerKwh: number;
  slotPrices: number[];
  earliestStart: number;
  dueTime: number;
  slackSlots: number;
  onTime: boolean;
  locked: boolean;
  started: boolean;
}

export interface ScheduleMetrics {
  totalCost: number;
  totalEnergyKwh: number;
  onTimeJobs: number;
  totalJobs: number;
  peakEnergyKwh: number;
  peakCost: number;
  utilizationPct: number;
  makespanEndSlot: number;
}

export interface SchedulePlan {
  policyLabel: string;
  feasible: boolean;
  placements: ScheduledJobPlacement[];
  metrics: ScheduleMetrics;
}

export type OptimalityStatus =
  | 'proven_optimal'
  | 'heuristic_recommendation'
  | 'infeasible';

export type MoveCategory =
  | 'fixed_locked_or_started'
  | 'peak_avoidance'
  | 'cost_reduction'
  | 'displacement_tradeoff'
  | 'unchanged_optimal';

export interface JobMoveExplanation {
  jobId: string;
  jobName: string;
  category: MoveCategory;
  baselineStartSlot: number | null;
  baselineEndSlot: number | null;
  baselineCost: number | null;
  proposedStartSlot: number;
  proposedEndSlot: number;
  proposedCost: number;
  costDelta: number;
  slotShift: number;
  headline: string;
  detail: string;
}

export type BlockingConstraintType =
  | 'validation_error'
  | 'job_window_impossible'
  | 'downtime_or_working_window'
  | 'locked_job_conflict'
  | 'capacity_overflow'
  | 'subset_contention'
  | 'search_budget_exhausted';

export interface InfeasibilityDetail {
  code: BlockingConstraintType;
  title: string;
  description: string;
  affectedJobIds: string[];
  conflictingSlots: number[];
  suggestedFix: string;
}

export interface InfeasibilityReport {
  summary: string;
  details: InfeasibilityDetail[];
}

export interface ValidationIssue {
  field: string;
  jobId?: string;
  slot?: number;
  message: string;
}

export interface OptimizationResult {
  isSampleData: boolean;
  feasible: boolean;
  optimalityStatus: OptimalityStatus;
  algorithmName: string;
  algorithmNotes: string;
  searchStats: {
    nodesExplored: number;
    nodeBudget: number;
    elapsedMs: number;
    exhaustive: boolean;
  };
  validationIssues: ValidationIssue[];
  baseline: SchedulePlan | null;
  proposed: SchedulePlan | null;
  savings: {
    costDelta: number;
    costSavingsPct: number;
    peakEnergyAvoidedKwh: number;
    jobsMoved: number;
    jobsLockedOrStarted: number;
  } | null;
  explanations: {
    summaryBullets: string[];
    jobMoves: JobMoveExplanation[];
  } | null;
  infeasibility: InfeasibilityReport | null;
}

export interface ScenarioData {
  id: string;
  name: string;
  description: string;
  isSampleData: boolean;
  machine: MachineConfig;
  tariffs: TariffSlot[];
  jobs: JobInput[];
  updatedAt: string;
}

export interface AcceptedScheduleRecord {
  acceptanceId: string;
  acceptedAt: string;
  scenarioId: string;
  scenarioName: string;
  isSampleData: boolean;
  optimalityStatus: OptimalityStatus;
  baselineCost: number;
  acceptedCost: number;
  costSavings: number;
  costSavingsPct: number;
  totalEnergyKwh: number;
  onTimeJobs: number;
  totalJobs: number;
  placements: ScheduledJobPlacement[];
  summaryBullets: string[];
  inputFingerprint: string;
}

export interface CsvParseResult<T> {
  ok: boolean;
  rows: T[];
  errors: string[];
  warnings: string[];
}

export interface DraftJobResponse {
  ok: boolean;
  source: 'gemini' | 'deterministic-fallback';
  modelUsed?: string;
  draft?: JobInput;
  reasoning?: string;
  warnings?: string[];
  error?: string;
}

export interface CopilotUpdateTariffRangeOp {
  type: 'update_tariff_range';
  startSlot: number; // inclusive
  endSlot: number;   // exclusive
  pricePerKwh: number;
  tier?: TariffTier;
  periodLabel?: string;
}

export interface CopilotUpdateJobOp {
  type: 'update_job';
  jobId: string;
  name?: string;
  duration?: number;
  energyPerSlot?: number;
  earliestStart?: number;
  dueTime?: number;
  locked?: boolean;
  started?: boolean;
  fixedStartSlot?: number | null;
}

export interface CopilotAddJobOp {
  type: 'add_job';
  job: {
    id?: string;
    name: string;
    duration: number;
    energyPerSlot: number;
    earliestStart: number;
    dueTime: number;
    locked?: boolean;
    started?: boolean;
    fixedStartSlot?: number | null;
    notes?: string;
  };
}

export type CopilotPatchOperation =
  | CopilotUpdateTariffRangeOp
  | CopilotUpdateJobOp
  | CopilotAddJobOp;

export interface CopilotProposal {
  summary: string;
  explanation: string;
  operations: CopilotPatchOperation[];
  changePreviews: string[];
  warnings: string[];
}

export interface CopilotResponse {
  ok: boolean;
  source: 'gemini' | 'deterministic-fallback';
  modelUsed?: string;
  unsupported?: boolean;
  proposal?: CopilotProposal;
  warnings?: string[];
  error?: string;
}
