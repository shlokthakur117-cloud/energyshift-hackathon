import type { AcceptedScheduleRecord, ScenarioData } from '@/types/energyshift';

const SCENARIO_STORAGE_KEY = 'energyshift.activeScenario.v1';
const HISTORY_STORAGE_KEY = 'energyshift.acceptedHistory.v1';
const MAX_ACCEPTED_HISTORY = 25;

function getStorage(): Storage | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const VALID_PERSISTED_TIERS = new Set([
  'off-peak',
  'mid-peak',
  'shoulder',
  'peak',
  'custom',
]);

const VALID_OPTIMALITY_STATUSES = new Set([
  'proven_optimal',
  'heuristic_recommendation',
  'infeasible',
]);

function isValidWindowItem(value: unknown, horizonSlots: number, labelKey: 'label' | 'reason'): boolean {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value[labelKey] === 'string' &&
    typeof value.startSlot === 'number' &&
    Number.isInteger(value.startSlot) &&
    typeof value.endSlot === 'number' &&
    Number.isInteger(value.endSlot) &&
    value.startSlot >= 0 &&
    value.endSlot > value.startSlot &&
    value.endSlot <= horizonSlots
  );
}

function isValidScenarioShape(value: unknown): value is ScenarioData {
  if (!isPlainObject(value) || !isPlainObject(value.machine)) {
    return false;
  }
  const machine = value.machine;
  const horizonSlots = machine.horizonSlots;
  if (
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.description !== 'string' ||
    typeof value.updatedAt !== 'string' ||
    typeof value.isSampleData !== 'boolean' ||
    typeof machine.machineId !== 'string' ||
    typeof machine.machineName !== 'string' ||
    typeof machine.currencySymbol !== 'string' ||
    typeof horizonSlots !== 'number' ||
    !Number.isInteger(horizonSlots) ||
    horizonSlots < 1 ||
    horizonSlots > 168 ||
    typeof machine.slotMinutes !== 'number' ||
    !Number.isFinite(machine.slotMinutes) ||
    machine.slotMinutes <= 0 ||
    typeof machine.startHourOfDay !== 'number' ||
    !Number.isFinite(machine.startHourOfDay) ||
    machine.startHourOfDay < 0 ||
    machine.startHourOfDay >= 24 ||
    !Array.isArray(machine.workingWindows) ||
    !Array.isArray(machine.downtimeWindows) ||
    !Array.isArray(value.tariffs) ||
    value.tariffs.length !== horizonSlots ||
    !Array.isArray(value.jobs)
  ) {
    return false;
  }

  if (
    !machine.workingWindows.every((w) =>
      isValidWindowItem(w, horizonSlots, 'label')
    ) ||
    !machine.downtimeWindows.every((d) =>
      isValidWindowItem(d, horizonSlots, 'reason')
    )
  ) {
    return false;
  }

  for (let i = 0; i < value.tariffs.length; i += 1) {
    const slot = value.tariffs[i];
    if (
      !isPlainObject(slot) ||
      typeof slot.slot !== 'number' ||
      slot.slot !== i ||
      typeof slot.pricePerKwh !== 'number' ||
      !Number.isFinite(slot.pricePerKwh) ||
      slot.pricePerKwh < 0 ||
      typeof slot.periodLabel !== 'string' ||
      typeof slot.tier !== 'string' ||
      !VALID_PERSISTED_TIERS.has(slot.tier)
    ) {
      return false;
    }
  }

  return value.jobs.every(
    (job) =>
      isPlainObject(job) &&
      typeof job.id === 'string' &&
      job.id.trim().length > 0 &&
      typeof job.name === 'string' &&
      typeof job.duration === 'number' &&
      Number.isInteger(job.duration) &&
      job.duration >= 1 &&
      typeof job.energyPerSlot === 'number' &&
      Number.isFinite(job.energyPerSlot) &&
      job.energyPerSlot > 0 &&
      typeof job.earliestStart === 'number' &&
      Number.isInteger(job.earliestStart) &&
      typeof job.dueTime === 'number' &&
      Number.isInteger(job.dueTime) &&
      typeof job.locked === 'boolean' &&
      typeof job.started === 'boolean' &&
      (job.fixedStartSlot === null ||
        (typeof job.fixedStartSlot === 'number' &&
          Number.isInteger(job.fixedStartSlot))) &&
      (job.notes === undefined || typeof job.notes === 'string')
  );
}

function isValidPlacementShape(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    typeof value.jobId === 'string' &&
    typeof value.jobName === 'string' &&
    typeof value.startSlot === 'number' &&
    Number.isInteger(value.startSlot) &&
    typeof value.endSlot === 'number' &&
    Number.isInteger(value.endSlot) &&
    typeof value.duration === 'number' &&
    Number.isInteger(value.duration) &&
    typeof value.energyPerSlot === 'number' &&
    Number.isFinite(value.energyPerSlot) &&
    typeof value.totalEnergyKwh === 'number' &&
    Number.isFinite(value.totalEnergyKwh) &&
    typeof value.totalCost === 'number' &&
    Number.isFinite(value.totalCost) &&
    typeof value.avgPricePerKwh === 'number' &&
    Number.isFinite(value.avgPricePerKwh) &&
    Array.isArray(value.slotPrices) &&
    value.slotPrices.every((p) => typeof p === 'number' && Number.isFinite(p)) &&
    typeof value.earliestStart === 'number' &&
    Number.isInteger(value.earliestStart) &&
    typeof value.dueTime === 'number' &&
    Number.isInteger(value.dueTime) &&
    typeof value.slackSlots === 'number' &&
    Number.isInteger(value.slackSlots) &&
    typeof value.onTime === 'boolean' &&
    typeof value.locked === 'boolean' &&
    typeof value.started === 'boolean'
  );
}

function isValidAcceptedRecordShape(value: unknown): value is AcceptedScheduleRecord {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.acceptanceId === 'string' &&
    typeof value.acceptedAt === 'string' &&
    typeof value.scenarioId === 'string' &&
    typeof value.scenarioName === 'string' &&
    typeof value.isSampleData === 'boolean' &&
    typeof value.optimalityStatus === 'string' &&
    VALID_OPTIMALITY_STATUSES.has(value.optimalityStatus) &&
    typeof value.baselineCost === 'number' &&
    Number.isFinite(value.baselineCost) &&
    typeof value.acceptedCost === 'number' &&
    Number.isFinite(value.acceptedCost) &&
    typeof value.costSavings === 'number' &&
    Number.isFinite(value.costSavings) &&
    typeof value.costSavingsPct === 'number' &&
    Number.isFinite(value.costSavingsPct) &&
    typeof value.totalEnergyKwh === 'number' &&
    Number.isFinite(value.totalEnergyKwh) &&
    typeof value.onTimeJobs === 'number' &&
    Number.isInteger(value.onTimeJobs) &&
    typeof value.totalJobs === 'number' &&
    Number.isInteger(value.totalJobs) &&
    Array.isArray(value.placements) &&
    value.placements.every(isValidPlacementShape) &&
    Array.isArray(value.summaryBullets) &&
    value.summaryBullets.every((b) => typeof b === 'string') &&
    typeof value.inputFingerprint === 'string'
  );
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function computeInputFingerprint(scenario: ScenarioData): string {
  const canonical = {
    machine: {
      machineId: scenario.machine.machineId,
      machineName: scenario.machine.machineName,
      horizonSlots: scenario.machine.horizonSlots,
      slotMinutes: scenario.machine.slotMinutes,
      startHourOfDay: scenario.machine.startHourOfDay,
      currencySymbol: scenario.machine.currencySymbol,
      workingWindows: [...scenario.machine.workingWindows]
        .map((w) => ({
          id: w.id,
          label: w.label,
          startSlot: w.startSlot,
          endSlot: w.endSlot,
        }))
        .sort((a, b) => a.startSlot - b.startSlot || a.endSlot - b.endSlot || a.id.localeCompare(b.id)),
      downtimeWindows: [...scenario.machine.downtimeWindows]
        .map((d) => ({
          id: d.id,
          reason: d.reason,
          startSlot: d.startSlot,
          endSlot: d.endSlot,
        }))
        .sort((a, b) => a.startSlot - b.startSlot || a.endSlot - b.endSlot || a.id.localeCompare(b.id)),
    },
    tariffs: [...scenario.tariffs]
      .map((t) => ({
        slot: t.slot,
        pricePerKwh: t.pricePerKwh,
        periodLabel: t.periodLabel,
        tier: t.tier,
      }))
      .sort((a, b) => a.slot - b.slot),
    jobs: scenario.jobs.map((j) => ({
      id: j.id,
      name: j.name,
      duration: j.duration,
      energyPerSlot: j.energyPerSlot,
      earliestStart: j.earliestStart,
      dueTime: j.dueTime,
      locked: j.locked,
      started: j.started,
      fixedStartSlot: j.fixedStartSlot,
      notes: j.notes ?? '',
    })),
  };

  const serialized = JSON.stringify(canonical);
  const h1 = fnv1a32(serialized, 0x811c9dc5);
  const h2 = fnv1a32(`${serialized.length}:${serialized.split('').reverse().join('')}`, 0x9e3779b9);
  return `esfp-${h1}${h2}`;
}

export function loadPersistedScenario(): ScenarioData | null {
  const storage = getStorage();
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(SCENARIO_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return isValidScenarioShape(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function savePersistedScenario(scenario: ScenarioData): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(SCENARIO_STORAGE_KEY, JSON.stringify(scenario));
  } catch {
    // Ignore storage quota or private-browsing errors safely.
  }
}

export function clearPersistedScenario(): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(SCENARIO_STORAGE_KEY);
  } catch {
    // Ignore storage access errors safely.
  }
}

export function loadAcceptedHistory(): AcceptedScheduleRecord[] {
  const storage = getStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isValidAcceptedRecordShape).slice(0, MAX_ACCEPTED_HISTORY);
  } catch {
    return [];
  }
}

export function saveAcceptedRecord(
  record: AcceptedScheduleRecord
): AcceptedScheduleRecord[] {
  const existing = loadAcceptedHistory();
  const updated = [
    record,
    ...existing.filter((entry) => entry.acceptanceId !== record.acceptanceId),
  ].slice(0, MAX_ACCEPTED_HISTORY);

  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage quota or private-browsing errors safely.
    }
  }

  return updated;
}

export function clearAcceptedHistory(): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(HISTORY_STORAGE_KEY);
  } catch {
    // Ignore storage access errors safely.
  }
}
