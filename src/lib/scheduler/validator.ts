import type {
  JobInput,
  MachineConfig,
  ScenarioData,
  TariffPeriodBlock,
  TariffSlot,
  ValidationIssue,
} from '@/types/energyshift';

export const EPS = 1e-6;
export const LB_EPS = 1e-7;
export const MAX_HORIZON_SLOTS = 168;

/**
 * Rounds numeric calculations consistently to 4 decimal places to avoid IEEE-754 drift.
 */
export function round4(value: number): number {
  const rounded = Math.round((value + Number.EPSILON * Math.sign(value)) * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Returns a boolean mask of length `machine.horizonSlots` where slot `t` is true
 * iff it lies inside at least one workingWindow and outside every downtimeWindow.
 */
export function getAvailableSlotMask(machine: MachineConfig): boolean[] {
  const len =
    Number.isInteger(machine.horizonSlots) && machine.horizonSlots > 0
      ? machine.horizonSlots
      : 0;
  const mask = new Array<boolean>(len).fill(false);

  if (len === 0 || machine.workingWindows.length === 0) {
    return mask;
  }

  for (let t = 0; t < len; t++) {
    const inWorking = machine.workingWindows.some(
      (w) =>
        Number.isFinite(w.startSlot) &&
        Number.isFinite(w.endSlot) &&
        w.startSlot <= t &&
        t < w.endSlot
    );
    if (!inWorking) {
      continue;
    }

    const inDowntime = machine.downtimeWindows.some(
      (d) =>
        Number.isFinite(d.startSlot) &&
        Number.isFinite(d.endSlot) &&
        d.startSlot <= t &&
        t < d.endSlot
    );
    mask[t] = !inDowntime;
  }

  return mask;
}

function formatMinutesAs24h(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

/**
 * Converts a slot index into a crisp 24-hour clock string (e.g. "05:00", "05:30", "24:00").
 */
export function formatSlotTime(slot: number, machine: MachineConfig): string {
  const startMinutes = Math.round((Number.isFinite(machine.startHourOfDay) ? machine.startHourOfDay : 0) * 60);
  const slotMinutes =
    Number.isFinite(machine.slotMinutes) && machine.slotMinutes > 0
      ? machine.slotMinutes
      : 60;
  const rawMinutes = Math.round(startMinutes + slot * slotMinutes);

  if (
    rawMinutes > 0 &&
    rawMinutes % 1440 === 0 &&
    (slot === machine.horizonSlots || (rawMinutes === 1440 && startMinutes === 0))
  ) {
    return '24:00';
  }

  const normalized = ((rawMinutes % 1440) + 1440) % 1440;
  return formatMinutesAs24h(normalized);
}

/**
 * Formats a half-open slot range `[startSlot, endSlot)` into `"HH:MM - HH:MM"`.
 */
export function formatSlotRange(
  startSlot: number,
  endSlot: number,
  machine: MachineConfig
): string {
  const startHour = Number.isFinite(machine.startHourOfDay) ? machine.startHourOfDay : 0;
  const slotMinutes =
    Number.isFinite(machine.slotMinutes) && machine.slotMinutes > 0
      ? machine.slotMinutes
      : 60;

  const rawStart = Math.round(startHour * 60 + startSlot * slotMinutes);
  const rawEnd = Math.round(startHour * 60 + endSlot * slotMinutes);

  const startStr = formatMinutesAs24h(((rawStart % 1440) + 1440) % 1440);
  const endStr =
    endSlot > startSlot && rawEnd > 0 && rawEnd % 1440 === 0
      ? '24:00'
      : formatMinutesAs24h(((rawEnd % 1440) + 1440) % 1440);

  return `${startStr} - ${endStr}`;
}

/**
 * Merges consecutive tariff slots sharing `pricePerKwh`, `tier`, and `periodLabel`.
 */
export function groupTariffBlocks(tariffs: TariffSlot[]): TariffPeriodBlock[] {
  if (tariffs.length === 0) {
    return [];
  }

  const sorted = [...tariffs].sort((a, b) => a.slot - b.slot);
  const blocks: TariffPeriodBlock[] = [];

  let currentStart = sorted[0].slot;
  let currentEnd = sorted[0].slot + 1;
  let currentPrice = sorted[0].pricePerKwh;
  let currentTier = sorted[0].tier;
  let currentLabel = sorted[0].periodLabel;

  for (let i = 1; i < sorted.length; i++) {
    const slot = sorted[i];
    const isContiguous = slot.slot === currentEnd;
    const samePrice = Math.abs(slot.pricePerKwh - currentPrice) <= 1e-9;
    const sameTier = slot.tier === currentTier;
    const sameLabel = slot.periodLabel === currentLabel;

    if (isContiguous && samePrice && sameTier && sameLabel) {
      currentEnd = slot.slot + 1;
    } else {
      blocks.push({
        id: `tariff-block-${blocks.length + 1}-${currentStart}-${currentEnd}`,
        label: currentLabel,
        tier: currentTier,
        startSlot: currentStart,
        endSlot: currentEnd,
        pricePerKwh: currentPrice,
      });
      currentStart = slot.slot;
      currentEnd = slot.slot + 1;
      currentPrice = slot.pricePerKwh;
      currentTier = slot.tier;
      currentLabel = slot.periodLabel;
    }
  }

  blocks.push({
    id: `tariff-block-${blocks.length + 1}-${currentStart}-${currentEnd}`,
    label: currentLabel,
    tier: currentTier,
    startSlot: currentStart,
    endSlot: currentEnd,
    pricePerKwh: currentPrice,
  });

  return blocks;
}

/**
 * Validates a single job against structural constraints and horizon bounds.
 */
export function validateJobInput(
  job: JobInput,
  horizonSlots: number
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const jobId = typeof job.id === 'string' && job.id.trim().length > 0 ? job.id : undefined;

  if (typeof job.id !== 'string' || job.id.trim().length === 0) {
    issues.push({
      field: 'jobs.id',
      jobId,
      message: 'Job id must be a non-empty string.',
    });
  }

  if (typeof job.name !== 'string' || job.name.trim().length === 0) {
    issues.push({
      field: 'jobs.name',
      jobId,
      message: `Job "${job.id || '(unnamed)'}" must have a non-empty name.`,
    });
  }

  const validDuration = Number.isInteger(job.duration) && job.duration >= 1;
  if (!validDuration) {
    issues.push({
      field: 'jobs.duration',
      jobId,
      message: `Job "${job.name || job.id}" duration must be a positive integer (>= 1).`,
    });
  }

  if (!Number.isFinite(job.energyPerSlot) || job.energyPerSlot < 0) {
    issues.push({
      field: 'jobs.energyPerSlot',
      jobId,
      message: `Job "${job.name || job.id}" energyPerSlot must be a finite number >= 0.`,
    });
  }

  const validEarliest = Number.isInteger(job.earliestStart) && job.earliestStart >= 0;
  if (!validEarliest) {
    issues.push({
      field: 'jobs.earliestStart',
      jobId,
      message: `Job "${job.name || job.id}" earliestStart must be an integer >= 0.`,
    });
  }

  const validHorizon = Number.isInteger(horizonSlots) && horizonSlots >= 1;
  const validDue =
    Number.isInteger(job.dueTime) && (!validHorizon || job.dueTime <= horizonSlots);
  if (!validDue) {
    issues.push({
      field: 'jobs.dueTime',
      jobId,
      message: `Job "${job.name || job.id}" dueTime must be an integer <= ${horizonSlots}.`,
    });
  }

  if (validDuration && validEarliest && Number.isInteger(job.dueTime)) {
    if (job.dueTime < job.earliestStart + job.duration) {
      issues.push({
        field: 'jobs.dueTime',
        jobId,
        message: `Job "${job.name || job.id}" dueTime (${job.dueTime}) must be >= earliestStart + duration (${job.earliestStart + job.duration}).`,
      });
    }
  }

  if (job.locked || job.started) {
    if (job.fixedStartSlot === null || !Number.isInteger(job.fixedStartSlot)) {
      issues.push({
        field: 'jobs.fixedStartSlot',
        jobId,
        message: `Pinned job "${job.name || job.id}" requires an integer fixedStartSlot.`,
      });
    } else if (
      job.fixedStartSlot < 0 ||
      (validDuration && validHorizon && job.fixedStartSlot + job.duration > horizonSlots)
    ) {
      issues.push({
        field: 'jobs.fixedStartSlot',
        jobId,
        slot: job.fixedStartSlot,
        message: `Pinned job "${job.name || job.id}" fixedStartSlot (${job.fixedStartSlot}) with duration ${job.duration} must fit within [0, ${horizonSlots}].`,
      });
    }
  }

  return issues;
}

/**
 * Validates the complete scenario: machine parameters, working/downtime windows, tariffs, and jobs.
 */
export function validateScenario(scenario: ScenarioData): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { machine, tariffs, jobs } = scenario;

  const validHorizon =
    Number.isInteger(machine.horizonSlots) &&
    machine.horizonSlots >= 1 &&
    machine.horizonSlots <= MAX_HORIZON_SLOTS;
  if (!validHorizon) {
    issues.push({
      field: 'machine.horizonSlots',
      message: `Machine horizonSlots must be an integer between 1 and ${MAX_HORIZON_SLOTS}.`,
    });
  }

  if (!Number.isFinite(machine.slotMinutes) || machine.slotMinutes <= 0) {
    issues.push({
      field: 'machine.slotMinutes',
      message: 'Machine slotMinutes must be a finite number > 0.',
    });
  }

  if (!Number.isFinite(machine.startHourOfDay) || machine.startHourOfDay < 0) {
    issues.push({
      field: 'machine.startHourOfDay',
      message: 'Machine startHourOfDay must be a finite number >= 0.',
    });
  }

  if (machine.workingWindows.length === 0) {
    issues.push({
      field: 'machine.workingWindows',
      message: 'Define at least one machine working window.',
    });
  }

  const horizonCheckLimit = validHorizon ? machine.horizonSlots : MAX_HORIZON_SLOTS;

  for (const w of machine.workingWindows) {
    if (
      !Number.isInteger(w.startSlot) ||
      !Number.isInteger(w.endSlot) ||
      w.startSlot < 0 ||
      w.startSlot >= w.endSlot ||
      (validHorizon && w.endSlot > horizonCheckLimit)
    ) {
      issues.push({
        field: 'machine.workingWindows',
        slot: Number.isInteger(w.startSlot) ? w.startSlot : undefined,
        message: `Working window "${w.label || w.id}" must satisfy integer 0 <= startSlot < endSlot <= ${horizonCheckLimit}.`,
      });
    }
  }

  for (const d of machine.downtimeWindows) {
    if (
      !Number.isInteger(d.startSlot) ||
      !Number.isInteger(d.endSlot) ||
      d.startSlot < 0 ||
      d.startSlot >= d.endSlot ||
      (validHorizon && d.endSlot > horizonCheckLimit)
    ) {
      issues.push({
        field: 'machine.downtimeWindows',
        slot: Number.isInteger(d.startSlot) ? d.startSlot : undefined,
        message: `Downtime window "${d.reason || d.id}" must satisfy integer 0 <= startSlot < endSlot <= ${horizonCheckLimit}.`,
      });
    }
  }

  if (validHorizon && tariffs.length !== machine.horizonSlots) {
    issues.push({
      field: 'tariffs',
      message: `Tariffs length (${tariffs.length}) must equal horizonSlots (${machine.horizonSlots}).`,
    });
  }

  const checkTariffCount = validHorizon
    ? Math.min(tariffs.length, machine.horizonSlots)
    : tariffs.length;

  for (let i = 0; i < checkTariffCount; i++) {
    const t = tariffs[i];
    if (!Number.isInteger(t.slot) || t.slot !== i) {
      issues.push({
        field: 'tariffs',
        slot: Number.isInteger(t.slot) ? t.slot : i,
        message: `Tariff entry at index ${i} must have contiguous integer slot === ${i} (found ${t.slot}).`,
      });
    }
    if (!Number.isFinite(t.pricePerKwh) || t.pricePerKwh < 0) {
      issues.push({
        field: 'tariffs',
        slot: t.slot,
        message: `Tariff slot ${t.slot} pricePerKwh must be a finite number >= 0.`,
      });
    }
  }

  if (jobs.length === 0) {
    issues.push({
      field: 'jobs',
      message: 'Add at least one job to optimize.',
    });
  }

  const seenIds = new Set<string>();
  for (const job of jobs) {
    if (typeof job.id === 'string' && job.id.trim().length > 0) {
      if (seenIds.has(job.id)) {
        issues.push({
          field: 'jobs.id',
          jobId: job.id,
          message: `Duplicate job id "${job.id}"; each job must have a unique id.`,
        });
      }
      seenIds.add(job.id);
    }
    issues.push(...validateJobInput(job, machine.horizonSlots));
  }

  return issues;
}
