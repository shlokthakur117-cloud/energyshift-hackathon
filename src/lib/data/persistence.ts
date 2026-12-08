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

function isValidScenarioShape(value: unknown): value is ScenarioData {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<ScenarioData>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.isSampleData === 'boolean' &&
    Boolean(candidate.machine) &&
    typeof candidate.machine?.horizonSlots === 'number' &&
    Array.isArray(candidate.tariffs) &&
    Array.isArray(candidate.jobs)
  );
}

function isValidAcceptedRecordShape(value: unknown): value is AcceptedScheduleRecord {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<AcceptedScheduleRecord>;
  return (
    typeof candidate.acceptanceId === 'string' &&
    typeof candidate.acceptedAt === 'string' &&
    typeof candidate.scenarioId === 'string' &&
    typeof candidate.inputFingerprint === 'string' &&
    Array.isArray(candidate.placements)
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
