import { cloneScenario } from '@/lib/data';
import {
  formatSlotRange,
  formatSlotTime,
  validateJobInput,
  validateScenario,
} from '@/lib/scheduler';
import type {
  CopilotAddJobOp,
  CopilotPatchOperation,
  CopilotProposal,
  CopilotResponse,
  CopilotUpdateJobOp,
  CopilotUpdateTariffRangeOp,
  JobInput,
  MachineConfig,
  OptimizationResult,
  ScenarioData,
  TariffSlot,
  TariffTier,
} from '@/types/energyshift';

export const COPILOT_MAX_PROMPT_LENGTH = 1000;
export const COPILOT_MAX_OPERATIONS = 10;

const VALID_TIERS: ReadonlySet<string> = new Set<TariffTier>([
  'off-peak',
  'mid-peak',
  'shoulder',
  'peak',
  'custom',
]);

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  twentyfour: 24,
};

const TARIFF_RANGE_SOURCE =
  '(?:from|between)?\\s*(slots?\\s*-?\\d+|-?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)\\s*(?:to|and|-|–|until)\\s*(slots?\\s*-?\\d+|-?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)?)';

export interface CopilotSimulationComparison {
  previewScenario: ScenarioData;
  currentResult: OptimizationResult;
  projectedResult: OptimizationResult;
  changePreviews: string[];
}

export type CopilotErrorCode =
  | 'unsupported'
  | 'malformed_json'
  | 'tariff_range_mismatch'
  | 'validation_error';

export type CopilotValidationOutcome =
  | {
      ok: true;
      proposal: CopilotProposal;
    }
  | {
      ok: false;
      unsupported?: boolean;
      errorCode?: CopilotErrorCode;
      error: string;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseValidTier(value: unknown): TariffTier | null {
  if (typeof value !== 'string' || !VALID_TIERS.has(value)) {
    return null;
  }
  switch (value) {
    case 'off-peak':
    case 'mid-peak':
    case 'shoulder':
    case 'peak':
    case 'custom':
      return value;
    default:
      return null;
  }
}

function inferTierForPrice(pricePerKwh: number): TariffTier {
  if (pricePerKwh >= 0.35) return 'peak';
  if (pricePerKwh >= 0.2) return 'shoulder';
  if (pricePerKwh >= 0.14) return 'mid-peak';
  return 'off-peak';
}

function tierDefaultLabel(tier: TariffTier): string {
  switch (tier) {
    case 'off-peak':
      return 'Off-Peak';
    case 'mid-peak':
      return 'Mid-Peak';
    case 'shoulder':
      return 'Shoulder';
    case 'peak':
      return 'Peak';
    case 'custom':
      return 'Copilot Custom Rate';
  }
}

function parseWordOrDigitCount(token: string): number | null {
  const cleaned = token.toLowerCase().replace(/[-\s]+/g, '');
  if (/^\d+$/.test(cleaned)) {
    return Number.parseInt(cleaned, 10);
  }
  return NUMBER_WORDS[cleaned] ?? null;
}

function sanitizeCopilotJobId(rawId: unknown): string | undefined {
  if (typeof rawId !== 'string' || rawId.trim().length === 0) {
    return undefined;
  }
  const normalized = rawId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-')
    .slice(0, 24);
  return /[A-Z0-9]/.test(normalized) ? normalized : undefined;
}

function generateNextCopilotJobId(existingJobs: JobInput[]): string {
  const used = new Set(existingJobs.map((j) => j.id.trim().toUpperCase()));
  let maxJobNum = 100;
  for (const job of existingJobs) {
    const match = job.id.trim().match(/^JOB-(\d+)$/i);
    if (match) {
      const n = Number.parseInt(match[1], 10);
      if (Number.isFinite(n) && n > maxJobNum) {
        maxJobNum = n;
      }
    }
  }

  let candidateNum = maxJobNum + 1;
  while (used.has(`JOB-${candidateNum}`)) {
    candidateNum += 1;
  }
  return `JOB-${candidateNum}`;
}

function applyTariffRangeToSlots(
  tariffs: TariffSlot[],
  op: CopilotUpdateTariffRangeOp
): TariffSlot[] {
  const nextTier = op.tier ?? inferTierForPrice(op.pricePerKwh);
  const nextLabel = op.periodLabel?.trim() || tierDefaultLabel(nextTier);
  const roundedPrice = Math.round(op.pricePerKwh * 10000) / 10000;

  return tariffs.map((t) =>
    t.slot >= op.startSlot && t.slot < op.endSlot
      ? {
          ...t,
          pricePerKwh: roundedPrice,
          tier: nextTier,
          periodLabel: nextLabel,
        }
      : t
  );
}

function sanitizeCompactText(value: string, maxLength: number): string {
  return value
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/**
 * Serializes only scheduling-essential fields for Gemini:
 * omits free-text job notes, machine/scenario descriptions, window labels,
 * downtime reasons, and tariff period labels.
 */
export function serializeCompactScenarioContext(scenario: ScenarioData): string {
  const compact = {
    horizonSlots: scenario.machine.horizonSlots,
    slotMinutes: scenario.machine.slotMinutes,
    startHourOfDay: scenario.machine.startHourOfDay,
    horizonClockRange: formatSlotRange(
      0,
      scenario.machine.horizonSlots,
      scenario.machine
    ),
    currencySymbol:
      sanitizeCompactText(scenario.machine.currencySymbol || '$', 4) || '$',
    workingWindows: scenario.machine.workingWindows.map((w) => ({
      startSlot: w.startSlot,
      endSlot: w.endSlot,
    })),
    downtimeWindows: scenario.machine.downtimeWindows.map((d) => ({
      startSlot: d.startSlot,
      endSlot: d.endSlot,
    })),
    tariffs: scenario.tariffs.map((t) => ({
      slot: t.slot,
      pricePerKwh: t.pricePerKwh,
      tier: t.tier,
    })),
    jobs: scenario.jobs.map((j) => ({
      id: j.id,
      name: sanitizeCompactText(j.name, 60),
      duration: j.duration,
      energyPerSlot: j.energyPerSlot,
      earliestStart: j.earliestStart,
      dueTime: j.dueTime,
      locked: j.locked,
      started: j.started,
      fixedStartSlot: j.fixedStartSlot,
      modifiableWithoutExplicitMention: !j.locked && !j.started,
    })),
  };
  return JSON.stringify(compact);
}

/**
 * Checks whether a supervisor request asks for constraints or behaviors that
 * EnergyShift's single-machine continuous-block Branch-and-Bound solver cannot model.
 */
export function detectUnsupportedCopilotRequest(prompt: string): string | null {
  const text = prompt.trim();
  if (!text) return null;

  if (
    /\b(?:second\s+machine|another\s+machine|two\s+machines|parallel\s+machines?|multi-?machine|other\s+line|machine\s+b|press\s+line\s+b)\b/i.test(
      text
    )
  ) {
    return 'EnergyShift optimizes a single bottleneck machine only. Multi-machine routing or parallel line capacity cannot be modeled without misrepresenting the solver.';
  }

  if (
    /\b(?:split|preempt|interrupt|pause\s+and\s+resume|break\s+up|half\s+before|two\s+parts)\b/i.test(
      text
    )
  ) {
    return 'Jobs must execute in one continuous block without preemption. Splitting a job across downtime or non-adjacent slots is not supported by the scheduler.';
  }

  if (
    /(?:run|schedule|place|do|keep)\s+.*\b(?:before|after)\b\s+.*(?:JOB-\d+|[A-Z]{2,}-\d+)/i.test(
      text
    ) ||
    /\b(?:precedence|sequence[-\s]?dependent|changeover|setup\s+time|setup\s+buffer|buffer\s+between\s+jobs|cooldown\s+between)\b/i.test(
      text
    )
  ) {
    return 'Job-to-job ordering (precedence) and sequence-dependent changeover/setup buffers are not represented in the single-machine cost optimizer. Use earliestStart and dueTime windows if you want to restrict timing manually.';
  }

  if (
    /\b(?:carbon|co2|emissions?|demand\s+charge|max(?:imum)?\s+(?:kw|power|load)|power\s+cap|kw\s+cap|cap\s+energy\s+at)\b/i.test(
      text
    )
  ) {
    return 'Carbon intensity minimization and peak kW demand-charge caps are not directly modeled in the solver objective (the optimizer minimizes hourly $/kWh energy cost). You can approximate high-grid hours by raising tariff prices.';
  }

  if (
    /\b(?:compute\s+the\s+schedule\s+yourself|pick\s+the\s+best\s+schedule\s+without|auto[-\s]?accept|auto[-\s]?export|skip\s+optimizer|ignore\s+downtime|bypass\s+constraints?)\b/i.test(
      text
    )
  ) {
    return 'The Scenario Copilot only proposes editable scenario inputs for supervisor review. Schedules are always computed deterministically after you click Apply, and acceptance/export require manual approval.';
  }

  return null;
}

/**
 * Locked and started jobs stay untouched unless the supervisor explicitly names
 * that job (or explicitly requests unlocking/unpinning/moving locked or started jobs).
 */
export function allowsLockedJobModification(prompt: string, job: JobInput): boolean {
  const normalizedPrompt = prompt.toLowerCase();
  const jobIdPattern = new RegExp(
    `\\b${job.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
    'i'
  );
  if (jobIdPattern.test(prompt)) {
    return true;
  }

  const trimmedName = job.name.trim().toLowerCase();
  if (trimmedName.length >= 5 && normalizedPrompt.includes(trimmedName)) {
    return true;
  }

  return /\b(?:unlock|unpin|unmark|release)\b.*\b(?:locked|started|pinned)\s+jobs?\b/i.test(
    prompt
  );
}

function getDefaultEarliestFromMachine(machine: MachineConfig): number {
  const validStarts = machine.workingWindows
    .map((w) => w.startSlot)
    .filter((s) => Number.isInteger(s) && s >= 0 && s < machine.horizonSlots);
  return validStarts.length > 0 ? Math.min(...validStarts) : 0;
}

function validatePinnedJobWindow(job: JobInput): string | null {
  if (
    (job.locked || job.started) &&
    job.fixedStartSlot !== null &&
    (job.fixedStartSlot < job.earliestStart ||
      job.fixedStartSlot + job.duration > job.dueTime)
  ) {
    return `Pinned job "${job.id}" fixed start slot ${job.fixedStartSlot} with duration ${job.duration} falls outside its [${job.earliestStart}, ${job.dueTime}) window.`;
  }
  return null;
}

/**
 * Parses a time expression such as "16:00", "23:00", "24:00", "slot 16", or "8pm"
 * into an integer slot index or an explicit validation error message.
 */
export function parseTimeTokenToSlot(
  rawToken: string,
  machine: MachineConfig,
  boundary: 'start' | 'end'
): { ok: true; slot: number } | { ok: false; error: string } {
  const horizon = machine.horizonSlots;
  const startMinutes = Math.round(machine.startHourOfDay * 60);
  const slotMinutes = machine.slotMinutes > 0 ? machine.slotMinutes : 60;
  const cleaned = rawToken.trim().toLowerCase();

  const slotMatch = cleaned.match(/^slots?\s*(-?\d+)$/i);
  if (slotMatch) {
    const slotNum = Number.parseInt(slotMatch[1], 10);
    if (boundary === 'start' && (slotNum < 0 || slotNum >= horizon)) {
      return {
        ok: false,
        error: `Start slot ${slotNum} is out of range for the ${horizon}-slot horizon (0 to ${horizon - 1}).`,
      };
    }
    if (boundary === 'end' && (slotNum <= 0 || slotNum > horizon)) {
      return {
        ok: false,
        error: `End slot ${slotNum} is out of range for the ${horizon}-slot horizon (1 to ${horizon}).`,
      };
    }
    return { ok: true, slot: slotNum };
  }

  const amPmMatch = cleaned.match(/^(-?\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
  const hhMmMatch = cleaned.match(/^(-?\d{1,2}):(\d{2})$/);
  const bareHourMatch = cleaned.match(/^(-?\d{1,2})$/);

  let hour: number | null = null;
  let minute = 0;

  if (amPmMatch) {
    const rawH = Number.parseInt(amPmMatch[1], 10);
    minute = amPmMatch[2] ? Number.parseInt(amPmMatch[2], 10) : 0;
    const meridiem = amPmMatch[3].toLowerCase();
    if (rawH < 1 || rawH > 12 || minute < 0 || minute >= 60) {
      return { ok: false, error: `Clock time "${rawToken}" is invalid.` };
    }
    hour =
      meridiem === 'am'
        ? rawH === 12
          ? 0
          : rawH
        : rawH === 12
          ? 12
          : rawH + 12;
  } else if (hhMmMatch) {
    hour = Number.parseInt(hhMmMatch[1], 10);
    minute = Number.parseInt(hhMmMatch[2], 10);
    if (minute < 0 || minute >= 60) {
      return {
        ok: false,
        error: `Clock time "${rawToken}" has invalid minutes.`,
      };
    }
  } else if (bareHourMatch) {
    hour = Number.parseInt(bareHourMatch[1], 10);
  }

  if (hour === null) {
    return { ok: false, error: `Could not interpret time "${rawToken}".` };
  }

  let offsetMinutes = hour * 60 + minute - startMinutes;
  const isClockToken = Boolean(amPmMatch || hhMmMatch || bareHourMatch);
  if (
    isClockToken &&
    startMinutes > 0 &&
    hour >= 0 &&
    hour < 24 &&
    (offsetMinutes < 0 || (boundary === 'end' && offsetMinutes === 0))
  ) {
    const wrappedOffset = offsetMinutes + 1440;
    if (wrappedOffset >= 0 && wrappedOffset % slotMinutes === 0) {
      const wrappedSlot = wrappedOffset / slotMinutes;
      const inBounds =
        boundary === 'start'
          ? wrappedSlot >= 0 && wrappedSlot < horizon
          : wrappedSlot > 0 && wrappedSlot <= horizon;
      if (inBounds) {
        offsetMinutes = wrappedOffset;
      }
    }
  }

  if (offsetMinutes < 0) {
    return {
      ok: false,
      error: `Time "${rawToken}" is earlier than horizon start ${formatSlotTime(0, machine)}.`,
    };
  }
  if (offsetMinutes % slotMinutes !== 0) {
    return {
      ok: false,
      error: `Time "${rawToken}" does not align to ${slotMinutes}-minute slots.`,
    };
  }

  const slot = offsetMinutes / slotMinutes;
  if (boundary === 'start' && (slot < 0 || slot >= horizon)) {
    return {
      ok: false,
      error: `Start time "${rawToken}" (slot ${slot}) is outside the valid ${horizon}-slot horizon (${formatSlotRange(0, horizon, machine)}).`,
    };
  }
  if (boundary === 'end' && (slot <= 0 || slot > horizon)) {
    return {
      ok: false,
      error: `End/due time "${rawToken}" (slot ${slot}) is outside the valid ${horizon}-slot horizon (${formatSlotRange(0, horizon, machine)}).`,
    };
  }

  return { ok: true, slot };
}

function describeTariffChange(
  op: CopilotUpdateTariffRangeOp,
  currentTariffs: TariffSlot[],
  machine: MachineConfig
): string {
  const currency = machine.currencySymbol || '$';
  const existingPrices = currentTariffs
    .filter((t) => t.slot >= op.startSlot && t.slot < op.endSlot)
    .map((t) => t.pricePerKwh);
  const uniqueBefore = [...new Set(existingPrices.map((p) => p.toFixed(2)))];
  const beforeStr =
    existingPrices.length === 0
      ? 'N/A'
      : uniqueBefore.length === 1
        ? `${currency}${uniqueBefore[0]}/kWh`
        : `${currency}${Math.min(...existingPrices).toFixed(2)}–${currency}${Math.max(...existingPrices).toFixed(2)}/kWh`;
  const nextTier = op.tier ?? inferTierForPrice(op.pricePerKwh);
  return `Tariff ${formatSlotRange(op.startSlot, op.endSlot, machine)} (slots ${op.startSlot}–${op.endSlot - 1}): ${beforeStr} -> ${currency}${op.pricePerKwh.toFixed(2)}/kWh (${nextTier})`;
}

function describeJobUpdate(
  before: JobInput,
  after: JobInput,
  machine: MachineConfig
): string {
  const diffs: string[] = [];
  if (after.name !== before.name) {
    diffs.push(`name "${before.name}" -> "${after.name}"`);
  }
  if (after.duration !== before.duration) {
    diffs.push(`duration ${before.duration} -> ${after.duration} slots`);
  }
  if (after.energyPerSlot !== before.energyPerSlot) {
    diffs.push(`energy ${before.energyPerSlot} -> ${after.energyPerSlot} kWh/slot`);
  }
  if (after.earliestStart !== before.earliestStart) {
    diffs.push(
      `earliest ${formatSlotTime(before.earliestStart, machine)} (slot ${before.earliestStart}) -> ${formatSlotTime(after.earliestStart, machine)} (slot ${after.earliestStart})`
    );
  }
  if (after.dueTime !== before.dueTime) {
    diffs.push(
      `due by ${formatSlotTime(before.dueTime, machine)} (slot ${before.dueTime}) -> ${formatSlotTime(after.dueTime, machine)} (slot ${after.dueTime})`
    );
  }
  if (
    after.locked !== before.locked ||
    after.started !== before.started ||
    after.fixedStartSlot !== before.fixedStartSlot
  ) {
    const beforePin =
      before.locked || before.started
        ? `Pinned @ slot ${before.fixedStartSlot}`
        : 'Flexible';
    const afterPin =
      after.locked || after.started
        ? `Pinned @ slot ${after.fixedStartSlot}`
        : 'Flexible';
    diffs.push(`pinning ${beforePin} -> ${afterPin}`);
  }
  return `Update ${after.id} (${after.name}): ${
    diffs.length > 0
      ? diffs.join(', ')
      : 'values already match requested target (no change needed)'
  }`;
}

function describeJobAdd(job: JobInput, machine: MachineConfig): string {
  return `Add ${job.id} (${job.name}): ${job.duration} slot${job.duration === 1 ? '' : 's'}, ${job.energyPerSlot} kWh/slot, Earliest ${formatSlotTime(job.earliestStart, machine)} (slot ${job.earliestStart}), Due ${formatSlotTime(job.dueTime, machine)} (slot ${job.dueTime})`;
}

/**
 * Applies a validated proposal cleanly onto a scenario clone and returns both the
 * updated scenario and supervisor-readable change previews.
 */
export function applyCopilotProposal(
  scenario: ScenarioData,
  proposal: CopilotProposal
): { nextScenario: ScenarioData; changePreviews: string[] } {
  const working = cloneScenario(scenario);
  const changePreviews: string[] = [];

  for (const op of proposal.operations) {
    if (op.type === 'update_tariff_range') {
      changePreviews.push(
        describeTariffChange(op, working.tariffs, working.machine)
      );
      working.tariffs = applyTariffRangeToSlots(working.tariffs, op);
    } else if (op.type === 'update_job') {
      const index = working.jobs.findIndex(
        (j) => j.id.trim().toLowerCase() === op.jobId.trim().toLowerCase()
      );
      if (index >= 0) {
        const current = working.jobs[index];
        const nextLocked = op.locked !== undefined ? op.locked : current.locked;
        const nextStarted = op.started !== undefined ? op.started : current.started;
        let nextFixed =
          op.fixedStartSlot !== undefined ? op.fixedStartSlot : current.fixedStartSlot;
        if (!nextLocked && !nextStarted) {
          nextFixed = null;
        }
        const updated: JobInput = {
          ...current,
          ...(op.name !== undefined ? { name: op.name.trim() } : {}),
          ...(op.duration !== undefined ? { duration: op.duration } : {}),
          ...(op.energyPerSlot !== undefined
            ? { energyPerSlot: op.energyPerSlot }
            : {}),
          ...(op.earliestStart !== undefined
            ? { earliestStart: op.earliestStart }
            : {}),
          ...(op.dueTime !== undefined ? { dueTime: op.dueTime } : {}),
          locked: nextLocked,
          started: nextStarted,
          fixedStartSlot: nextFixed,
        };
        changePreviews.push(describeJobUpdate(current, updated, working.machine));
        working.jobs[index] = updated;
      }
    } else if (op.type === 'add_job') {
      const assignedId =
        sanitizeCopilotJobId(op.job.id) ?? generateNextCopilotJobId(working.jobs);
      const locked = Boolean(op.job.locked);
      const started = Boolean(op.job.started);
      const created: JobInput = {
        id: assignedId,
        name: op.job.name.trim(),
        duration: op.job.duration,
        energyPerSlot: Math.round(op.job.energyPerSlot * 100) / 100,
        earliestStart: op.job.earliestStart,
        dueTime: op.job.dueTime,
        locked,
        started,
        fixedStartSlot:
          locked || started
            ? op.job.fixedStartSlot ?? op.job.earliestStart
            : null,
        notes: op.job.notes?.trim() || 'Added via Scenario Copilot proposal',
      };
      changePreviews.push(describeJobAdd(created, working.machine));
      working.jobs = [...working.jobs, created];
    }
  }

  working.updatedAt = new Date().toISOString();
  return { nextScenario: working, changePreviews };
}

/**
 * Simulates a validated copilot proposal against the deterministic scheduler
 * without mutating the caller's scenario state.
 */
export function simulateCopilotProposal(
  scenario: ScenarioData,
  proposal: CopilotProposal,
  optimizeFn: (s: ScenarioData) => OptimizationResult
): CopilotSimulationComparison {
  const currentResult = optimizeFn(scenario);
  const { nextScenario, changePreviews } = applyCopilotProposal(scenario, proposal);
  const projectedResult = optimizeFn(nextScenario);
  return {
    previewScenario: nextScenario,
    currentResult,
    projectedResult,
    changePreviews,
  };
}

function validateTariffRangeOperation(
  op: Record<string, unknown>,
  working: ScenarioData
): { ok: true; op: CopilotUpdateTariffRangeOp } | { ok: false; error: string } {
  const startSlot = op.startSlot;
  const endSlot = op.endSlot;
  const pricePerKwh = op.pricePerKwh;
  const horizon = working.machine.horizonSlots;

  if (
    typeof startSlot !== 'number' ||
    !Number.isInteger(startSlot) ||
    typeof endSlot !== 'number' ||
    !Number.isInteger(endSlot)
  ) {
    return {
      ok: false,
      error: 'Malformed tariff operation: startSlot and endSlot must be integers.',
    };
  }
  if (startSlot < 0 || endSlot > horizon || startSlot >= endSlot) {
    return {
      ok: false,
      error: `Tariff slot range [${startSlot}, ${endSlot}) is outside the ${horizon}-slot horizon or empty.`,
    };
  }
  if (
    typeof pricePerKwh !== 'number' ||
    !Number.isFinite(pricePerKwh) ||
    pricePerKwh < 0 ||
    pricePerKwh > 1000
  ) {
    return {
      ok: false,
      error: `Tariff price "${String(pricePerKwh)}" must be a finite number between 0 and 1000.`,
    };
  }

  const tier = parseValidTier(op.tier) ?? inferTierForPrice(pricePerKwh);
  const normalized: CopilotUpdateTariffRangeOp = {
    type: 'update_tariff_range',
    startSlot,
    endSlot,
    pricePerKwh: Math.round(pricePerKwh * 10000) / 10000,
    tier,
    ...(typeof op.periodLabel === 'string' && op.periodLabel.trim()
      ? { periodLabel: op.periodLabel.trim().slice(0, 48) }
      : {}),
  };

  working.tariffs = applyTariffRangeToSlots(working.tariffs, normalized);
  return { ok: true, op: normalized };
}

function validateOptionalJobNumber(
  value: unknown,
  fieldName: string,
  jobId: string,
  mustBeInteger: boolean
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (mustBeInteger && !Number.isInteger(value))
  ) {
    return {
      ok: false,
      error: `Invalid ${fieldName} value "${String(value)}" for job ${jobId}.`,
    };
  }
  return { ok: true, value };
}

function validateOptionalFixedStart(
  value: unknown,
  jobId: string
): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    return { ok: true, value };
  }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return { ok: true, value };
  }
  return {
    ok: false,
    error: `Invalid lock or fixedStartSlot flags for job ${jobId}.`,
  };
}

function validateUpdateJobOperation(
  op: Record<string, unknown>,
  working: ScenarioData,
  originalPrompt: string,
  validationWarnings: string[]
): { ok: true; op: CopilotUpdateJobOp } | { ok: false; error: string } {
  if (typeof op.jobId !== 'string' || !op.jobId.trim()) {
    return {
      ok: false,
      error: 'Malformed job update operation: jobId is required.',
    };
  }

  const trimmedJobId = op.jobId.trim();
  const targetIndex = working.jobs.findIndex(
    (j) => j.id.trim().toLowerCase() === trimmedJobId.toLowerCase()
  );
  if (targetIndex < 0) {
    const knownIds = working.jobs.map((j) => j.id).join(', ');
    return {
      ok: false,
      error: `Unknown job ID "${trimmedJobId}". Available jobs: ${knownIds || 'none'}.`,
    };
  }

  const existing = working.jobs[targetIndex];
  if (
    (existing.locked || existing.started) &&
    !allowsLockedJobModification(originalPrompt, existing)
  ) {
    return {
      ok: false,
      error: `Job "${existing.id}" is ${
        existing.started ? 'started' : 'locked'
      } and is preserved by default. Mention "${existing.id}" explicitly if you intend to modify or unlock it.`,
    };
  }

  const durationCheck = validateOptionalJobNumber(op.duration, 'duration', existing.id, true);
  if (!durationCheck.ok) return durationCheck;
  const energyCheck = validateOptionalJobNumber(
    op.energyPerSlot,
    'energyPerSlot',
    existing.id,
    false
  );
  if (!energyCheck.ok) return energyCheck;
  const earliestCheck = validateOptionalJobNumber(
    op.earliestStart,
    'earliestStart',
    existing.id,
    true
  );
  if (!earliestCheck.ok) return earliestCheck;
  const dueCheck = validateOptionalJobNumber(op.dueTime, 'dueTime', existing.id, true);
  if (!dueCheck.ok) return dueCheck;

  if (
    (op.locked !== undefined && typeof op.locked !== 'boolean') ||
    (op.started !== undefined && typeof op.started !== 'boolean')
  ) {
    return {
      ok: false,
      error: `Invalid lock or fixedStartSlot flags for job ${existing.id}.`,
    };
  }
  const fixedCheck = validateOptionalFixedStart(op.fixedStartSlot, existing.id);
  if (!fixedCheck.ok) return fixedCheck;

  const hasSpecifiedField =
    op.name !== undefined ||
    durationCheck.value !== undefined ||
    energyCheck.value !== undefined ||
    earliestCheck.value !== undefined ||
    dueCheck.value !== undefined ||
    op.locked !== undefined ||
    op.started !== undefined ||
    fixedCheck.value !== undefined;

  if (!hasSpecifiedField) {
    return {
      ok: false,
      error: `Proposed update for ${existing.id} did not specify any editable fields.`,
    };
  }

  const nextLocked = typeof op.locked === 'boolean' ? op.locked : existing.locked;
  const nextStarted = typeof op.started === 'boolean' ? op.started : existing.started;
  let nextFixed =
    fixedCheck.value !== undefined ? fixedCheck.value : existing.fixedStartSlot;
  if (!nextLocked && !nextStarted) {
    nextFixed = null;
  }

  const nextName =
    typeof op.name === 'string' && op.name.trim()
      ? op.name.trim().slice(0, 80)
      : existing.name;
  const nextEnergy =
    energyCheck.value !== undefined
      ? Math.round(energyCheck.value * 100) / 100
      : existing.energyPerSlot;

  const updated: JobInput = {
    ...existing,
    name: nextName,
    ...(durationCheck.value !== undefined ? { duration: durationCheck.value } : {}),
    energyPerSlot: nextEnergy,
    ...(earliestCheck.value !== undefined
      ? { earliestStart: earliestCheck.value }
      : {}),
    ...(dueCheck.value !== undefined ? { dueTime: dueCheck.value } : {}),
    locked: nextLocked,
    started: nextStarted,
    fixedStartSlot: nextFixed,
  };

  const hasChange =
    updated.name !== existing.name ||
    updated.duration !== existing.duration ||
    updated.energyPerSlot !== existing.energyPerSlot ||
    updated.earliestStart !== existing.earliestStart ||
    updated.dueTime !== existing.dueTime ||
    updated.locked !== existing.locked ||
    updated.started !== existing.started ||
    updated.fixedStartSlot !== existing.fixedStartSlot;

  if (!hasChange) {
    validationWarnings.push(
      `${existing.id} already matches those parameter values; applying will leave the schedule unchanged.`
    );
  }

  const horizon = working.machine.horizonSlots;
  const jobIssues = validateJobInput(updated, horizon);
  if (jobIssues.length > 0) {
    return {
      ok: false,
      error: jobIssues.map((i) => i.message).join(' '),
    };
  }

  const pinnedErr = validatePinnedJobWindow(updated);
  if (pinnedErr) {
    return {
      ok: false,
      error: pinnedErr,
    };
  }

  working.jobs[targetIndex] = updated;
  return {
    ok: true,
    op: {
      type: 'update_job',
      jobId: existing.id,
      ...(op.name !== undefined ? { name: updated.name } : {}),
      ...(durationCheck.value !== undefined ? { duration: updated.duration } : {}),
      ...(energyCheck.value !== undefined
        ? { energyPerSlot: updated.energyPerSlot }
        : {}),
      ...(earliestCheck.value !== undefined
        ? { earliestStart: updated.earliestStart }
        : {}),
      ...(dueCheck.value !== undefined ? { dueTime: updated.dueTime } : {}),
      ...(op.locked !== undefined ? { locked: updated.locked } : {}),
      ...(op.started !== undefined ? { started: updated.started } : {}),
      ...(fixedCheck.value !== undefined
        ? { fixedStartSlot: updated.fixedStartSlot }
        : {}),
    },
  };
}

function validateAddJobOperation(
  op: Record<string, unknown>,
  working: ScenarioData
): { ok: true; op: CopilotAddJobOp } | { ok: false; error: string } {
  if (!isPlainObject(op.job)) {
    return {
      ok: false,
      error: 'Malformed add_job operation: missing job payload.',
    };
  }

  const rawJob = op.job;
  const assignedId =
    sanitizeCopilotJobId(rawJob.id) ?? generateNextCopilotJobId(working.jobs);

  if (
    working.jobs.some(
      (j) => j.id.trim().toLowerCase() === assignedId.toLowerCase()
    )
  ) {
    return {
      ok: false,
      error: `Cannot add job "${assignedId}": a job with that ID already exists.`,
    };
  }

  if (
    typeof rawJob.duration !== 'number' ||
    !Number.isInteger(rawJob.duration) ||
    typeof rawJob.energyPerSlot !== 'number' ||
    !Number.isFinite(rawJob.energyPerSlot) ||
    typeof rawJob.earliestStart !== 'number' ||
    !Number.isInteger(rawJob.earliestStart) ||
    typeof rawJob.dueTime !== 'number' ||
    !Number.isInteger(rawJob.dueTime)
  ) {
    return {
      ok: false,
      error:
        'Malformed add_job fields: duration, earliestStart, dueTime must be integers and energyPerSlot must be finite.',
    };
  }

  if (
    rawJob.fixedStartSlot !== undefined &&
    rawJob.fixedStartSlot !== null &&
    (typeof rawJob.fixedStartSlot !== 'number' || !Number.isInteger(rawJob.fixedStartSlot))
  ) {
    return {
      ok: false,
      error: 'Malformed add_job field: fixedStartSlot must be an integer or null.',
    };
  }

  const name =
    typeof rawJob.name === 'string' && rawJob.name.trim().length > 0
      ? rawJob.name.trim().slice(0, 80)
      : `Copilot Job (${rawJob.duration}h)`;
  const locked = rawJob.locked === true;
  const started = rawJob.started === true;
  const fixedStartSlot =
    locked || started
      ? typeof rawJob.fixedStartSlot === 'number'
        ? rawJob.fixedStartSlot
        : rawJob.earliestStart
      : null;

  const created: JobInput = {
    id: assignedId,
    name,
    duration: rawJob.duration,
    energyPerSlot: Math.round(rawJob.energyPerSlot * 100) / 100,
    earliestStart: rawJob.earliestStart,
    dueTime: rawJob.dueTime,
    locked,
    started,
    fixedStartSlot,
    notes:
      typeof rawJob.notes === 'string' && rawJob.notes.trim()
        ? rawJob.notes.trim().slice(0, 160)
        : 'Added via Scenario Copilot proposal',
  };

  const jobIssues = validateJobInput(created, working.machine.horizonSlots);
  if (jobIssues.length > 0) {
    return {
      ok: false,
      error: jobIssues.map((i) => i.message).join(' '),
    };
  }

  const pinnedErr = validatePinnedJobWindow(created);
  if (pinnedErr) {
    return {
      ok: false,
      error: pinnedErr,
    };
  }

  working.jobs = [...working.jobs, created];
  return {
    ok: true,
    op: {
      type: 'add_job',
      job: {
        id: created.id,
        name: created.name,
        duration: created.duration,
        energyPerSlot: created.energyPerSlot,
        earliestStart: created.earliestStart,
        dueTime: created.dueTime,
        locked: created.locked,
        started: created.started,
        fixedStartSlot: created.fixedStartSlot,
        notes: created.notes,
      },
    },
  };
}

function validateSingleCopilotOperation(
  rawOp: unknown,
  working: ScenarioData,
  originalPrompt: string,
  validationWarnings: string[]
): { ok: true; op: CopilotPatchOperation } | { ok: false; error: string } {
  if (!isPlainObject(rawOp)) {
    return {
      ok: false,
      error: 'Malformed copilot output: each operation must be an object.',
    };
  }

  if (rawOp.type === 'update_tariff_range') {
    return validateTariffRangeOperation(rawOp, working);
  }
  if (rawOp.type === 'update_job') {
    return validateUpdateJobOperation(
      rawOp,
      working,
      originalPrompt,
      validationWarnings
    );
  }
  if (rawOp.type === 'add_job') {
    return validateAddJobOperation(rawOp, working);
  }

  return {
    ok: false,
    error: `Unsupported operation type "${String(rawOp.type)}".`,
  };
}

/**
 * Strictly validates and normalizes raw copilot output (from Gemini or structured tests)
 * against scenario bounds, existing job IDs, locked/started preservation rules, and
 * scheduling validators. Rejects malformed, unknown, out-of-range, or unsupported items.
 */
export function validateCopilotPayload(
  rawPayload: unknown,
  scenario: ScenarioData,
  originalPrompt: string
): CopilotValidationOutcome {
  const unsupportedFromPrompt = detectUnsupportedCopilotRequest(originalPrompt);
  if (unsupportedFromPrompt) {
    return {
      ok: false,
      unsupported: true,
      errorCode: 'unsupported',
      error: unsupportedFromPrompt,
    };
  }

  if (!isPlainObject(rawPayload)) {
    return {
      ok: false,
      errorCode: 'validation_error',
      error: 'Malformed copilot output: expected a JSON object.',
    };
  }

  const status = rawPayload.status;
  if (status !== 'proposal' && status !== 'unsupported') {
    return {
      ok: false,
      errorCode: 'validation_error',
      error:
        'Malformed copilot output: status must be "proposal" or "unsupported".',
    };
  }

  if (status === 'unsupported') {
    const reason =
      typeof rawPayload.unsupportedReason === 'string' &&
      rawPayload.unsupportedReason.trim()
        ? rawPayload.unsupportedReason.trim()
        : typeof rawPayload.explanation === 'string' &&
            rawPayload.explanation.trim()
          ? rawPayload.explanation.trim()
          : 'This request asks for a scheduling rule or preference that EnergyShift cannot represent.';
    return {
      ok: false,
      unsupported: true,
      errorCode: 'unsupported',
      error: reason,
    };
  }

  if (!Array.isArray(rawPayload.operations) || rawPayload.operations.length === 0) {
    return {
      ok: false,
      errorCode: 'validation_error',
      error:
        'Malformed copilot output: proposal must include at least one structured scenario operation.',
    };
  }

  if (rawPayload.operations.length > COPILOT_MAX_OPERATIONS) {
    return {
      ok: false,
      errorCode: 'validation_error',
      error: `Proposal exceeds maximum allowed operations (${COPILOT_MAX_OPERATIONS}).`,
    };
  }

  const working = cloneScenario(scenario);
  const normalizedOps: CopilotPatchOperation[] = [];
  const validationWarnings: string[] = Array.isArray(rawPayload.warnings)
    ? rawPayload.warnings
        .filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
        .map((w) => w.trim())
    : [];

  for (const rawOp of rawPayload.operations) {
    const opResult = validateSingleCopilotOperation(
      rawOp,
      working,
      originalPrompt,
      validationWarnings
    );
    if (!opResult.ok) {
      return {
        ok: false,
        errorCode: 'validation_error',
        error: opResult.error,
      };
    }
    normalizedOps.push(opResult.op);
  }

  const scenarioIssues = validateScenario(working);
  if (scenarioIssues.length > 0) {
    return {
      ok: false,
      errorCode: 'validation_error',
      error: scenarioIssues.map((i) => i.message).join(' '),
    };
  }

  const baseProposal: CopilotProposal = {
    summary:
      typeof rawPayload.summary === 'string' && rawPayload.summary.trim()
        ? rawPayload.summary.trim().slice(0, 180)
        : `Proposed ${normalizedOps.length} scenario update${normalizedOps.length === 1 ? '' : 's'}`,
    explanation:
      typeof rawPayload.explanation === 'string' && rawPayload.explanation.trim()
        ? rawPayload.explanation.trim().slice(0, 400)
        : 'Review these input edits, then click Apply to recompute the schedule deterministically.',
    operations: normalizedOps,
    changePreviews: [],
    warnings: validationWarnings,
  };

  const { changePreviews } = applyCopilotProposal(scenario, baseProposal);
  return {
    ok: true,
    proposal: {
      ...baseProposal,
      changePreviews,
    },
  };
}

function parseTariffRangeMatch(
  rangeMatch: RegExpMatchArray,
  machine: MachineConfig
): { ok: true; startSlot: number; endSlot: number } | { ok: false; error: string } {
  const rawStart = rangeMatch[1].trim();
  const rawEndTrimmed = rangeMatch[2].trim();
  const hasSlotPrefix = /^slots?\b/i.test(rawStart);
  const normalizedEnd =
    hasSlotPrefix && /^-?\d+$/.test(rawEndTrimmed)
      ? `slot ${rawEndTrimmed}`
      : rawEndTrimmed;

  const parsedStart = parseTimeTokenToSlot(rawStart, machine, 'start');
  if (!parsedStart.ok) {
    return parsedStart;
  }

  const parsedEnd = parseTimeTokenToSlot(normalizedEnd, machine, 'end');
  if (!parsedEnd.ok) {
    return parsedEnd;
  }

  if (parsedEnd.slot <= parsedStart.slot) {
    return {
      ok: false,
      error: `Invalid tariff window: end time (${rangeMatch[2]}) must be after start time (${rangeMatch[1]}).`,
    };
  }

  return { ok: true, startSlot: parsedStart.slot, endSlot: parsedEnd.slot };
}

function isRelativeTariffPrompt(cleanPrompt: string): boolean {
  return (
    /\b(?:increase|decrease|raise|lower|add|subtract|reduce|bump|drop|adjust)\b.*\bby\b/i.test(
      cleanPrompt
    ) ||
    /[+-]\s*[$€£]?\d+(?:\.\d+)?/.test(cleanPrompt)
  );
}

function isTariffPromptText(cleanPrompt: string): boolean {
  return (
    /\b(?:tariff|price|rate|cost|kwh|cents?)\b/i.test(cleanPrompt) &&
    !/\b(?:add|create|new\s+job)\b/i.test(cleanPrompt) &&
    !/\b(?:[A-Za-z]+-\d+)\b/.test(cleanPrompt)
  );
}

function verifyExplicitTariffMatch(
  proposal: CopilotProposal,
  scenario: ScenarioData,
  originalPrompt: string
): CopilotValidationOutcome | null {
  const cleanPrompt = originalPrompt.trim();
  if (!isTariffPromptText(cleanPrompt)) {
    return null;
  }

  const rangeMatches = [
    ...cleanPrompt.matchAll(new RegExp(TARIFF_RANGE_SOURCE, 'gi')),
  ];
  if (rangeMatches.length !== 1) {
    return null;
  }

  const expectedRange = parseTariffRangeMatch(rangeMatches[0], scenario.machine);
  if (!expectedRange.ok) {
    return null;
  }

  const actualTariffOps = proposal.operations.filter(
    (operation): operation is CopilotUpdateTariffRangeOp =>
      operation.type === 'update_tariff_range'
  );
  const actual = actualTariffOps.length === 1 ? actualTariffOps[0] : null;
  if (
    !actual ||
    actual.startSlot !== expectedRange.startSlot ||
    actual.endSlot !== expectedRange.endSlot
  ) {
    return {
      ok: false,
      errorCode: 'tariff_range_mismatch',
      error: `Gemini tariff proposal did not match the explicit request. Expected slots [${expectedRange.startSlot}, ${expectedRange.endSlot}).`,
    };
  }

  const relative = isRelativeTariffPrompt(cleanPrompt);
  if (!relative) {
    const afterRangePrompt = cleanPrompt.replace(rangeMatches[0][0], ' ');
    const expectedPrice = extractTariffPricePerKwh(cleanPrompt, afterRangePrompt);
    if (
      Number.isFinite(expectedPrice) &&
      expectedPrice >= 0 &&
      Math.abs(actual.pricePerKwh - expectedPrice) > 1e-4
    ) {
      return {
        ok: false,
        errorCode: 'tariff_range_mismatch',
        error: `Gemini tariff proposal price (${actual.pricePerKwh}/kWh) did not match the requested ${expectedPrice}/kWh.`,
      };
    }
  }

  const explicitTier = extractExplicitTariffTier(cleanPrompt);
  if (explicitTier !== null && actual.tier !== explicitTier) {
    return {
      ok: false,
      errorCode: 'tariff_range_mismatch',
      error: `Gemini tariff proposal tier ("${actual.tier ?? 'none'}") did not match the requested tier ("${explicitTier}").`,
    };
  }

  return null;
}

/**
 * Parses and validates raw JSON string returned by Gemini Interactions API.
 */
export function parseAndValidateModelCopilotJson(
  outputText: string,
  scenario: ScenarioData,
  originalPrompt: string
): CopilotValidationOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(outputText);
  } catch {
    return {
      ok: false,
      errorCode: 'malformed_json',
      error:
        'Malformed model output: Gemini did not return valid JSON matching the copilot schema.',
    };
  }

  const validated = validateCopilotPayload(parsed, scenario, originalPrompt);
  if (!validated.ok) return validated;

  const tariffMismatch = verifyExplicitTariffMatch(
    validated.proposal,
    scenario,
    originalPrompt
  );
  if (tariffMismatch) return tariffMismatch;

  return validated;
}

function wrapDeterministicOutcome(
  rawPayload: Record<string, unknown>,
  scenario: ScenarioData,
  cleanPrompt: string
): CopilotResponse {
  const validated = validateCopilotPayload(rawPayload, scenario, cleanPrompt);
  return validated.ok
    ? {
        ok: true,
        source: 'deterministic-fallback',
        proposal: validated.proposal,
        warnings: validated.proposal.warnings,
      }
    : {
        ok: false,
        source: 'deterministic-fallback',
        unsupported: validated.unsupported,
        error: validated.error,
      };
}

function extractTariffPricePerKwh(
  cleanPrompt: string,
  afterRangePrompt: string
): number {
  const centsMatch = cleanPrompt.match(/(-?\d+(?:\.\d+)?)\s*cents?\b/i);
  if (centsMatch) {
    return Number.parseFloat(centsMatch[1]) / 100;
  }

  const priceMatch =
    cleanPrompt.match(/[$€£]\s*(-?\d+(?:\.\d+)?)/i) ??
    cleanPrompt.match(/(-?\d+(?:\.\d+)?)\s*(?:usd|dollars?)\b/i) ??
    cleanPrompt.match(/(-?\d+(?:\.\d+)?)\s*(?:per|\/)\s*kwh\b/i) ??
    afterRangePrompt.match(/\b(?:to|at|=)\s*[$€£]?\s*(-?\d+(?:\.\d+)?)\b/i);

  return priceMatch ? Number.parseFloat(priceMatch[1]) : Number.NaN;
}

function extractExplicitTariffTier(cleanPrompt: string): TariffTier | null {
  if (/\boff[-\s]?peak\b/i.test(cleanPrompt)) return 'off-peak';
  if (/\bmid[-\s]?peak\b/i.test(cleanPrompt)) return 'mid-peak';
  if (/\bshoulder\b/i.test(cleanPrompt)) return 'shoulder';
  if (/\bpeak\b/i.test(cleanPrompt)) return 'peak';
  if (/\bcustom\b/i.test(cleanPrompt)) return 'custom';
  return null;
}

function inferExplicitTariffTier(
  cleanPrompt: string,
  priceRaw: number
): TariffTier {
  return extractExplicitTariffTier(cleanPrompt) ?? inferTierForPrice(priceRaw);
}

function parseDeterministicTariffRequest(
  cleanPrompt: string,
  scenario: ScenarioData,
  warnings: string[]
): CopilotResponse {
  const machine = scenario.machine;
  const rangeMatch = cleanPrompt.match(new RegExp(TARIFF_RANGE_SOURCE, 'i'));
  const afterRangePrompt = rangeMatch
    ? cleanPrompt.replace(rangeMatch[0], ' ')
    : cleanPrompt;
  const priceRaw = extractTariffPricePerKwh(cleanPrompt, afterRangePrompt);

  if (!rangeMatch || !Number.isFinite(priceRaw)) {
    return {
      ok: false,
      source: 'deterministic-fallback',
      unsupported: true,
      error:
        'Could not extract both a time range and price per kWh from that tariff request (example: "Set the tariff from 16:00 to 20:00 to $0.50 per kWh.").',
    };
  }

  const parsedRange = parseTariffRangeMatch(rangeMatch, machine);
  if (!parsedRange.ok) {
    return {
      ok: false,
      source: 'deterministic-fallback',
      error: parsedRange.error,
    };
  }

  let resolvedPrice = priceRaw;
  if (isRelativeTariffPrompt(cleanPrompt)) {
    const isDecrease = /\b(?:decrease|lower|subtract|reduce|drop)\b/i.test(
      cleanPrompt
    );
    const delta = isDecrease ? -Math.abs(priceRaw) : priceRaw;
    const bandSlots = scenario.tariffs.filter(
      (t) => t.slot >= parsedRange.startSlot && t.slot < parsedRange.endSlot
    );
    const distinctPrices = [
      ...new Set(bandSlots.map((t) => Math.round(t.pricePerKwh * 10000) / 10000)),
    ];
    if (distinctPrices.length !== 1) {
      return {
        ok: false,
        source: 'deterministic-fallback',
        unsupported: true,
        error:
          'Relative tariff adjustment spans multiple existing rate bands; specify an explicit target price per kWh or narrow the range.',
      };
    }
    resolvedPrice = Math.round((distinctPrices[0] + delta) * 10000) / 10000;
    if (resolvedPrice <= 0) {
      return {
        ok: false,
        source: 'deterministic-fallback',
        error: `Adjusted tariff price (${resolvedPrice.toFixed(2)}/kWh) must remain greater than zero.`,
      };
    }
  }

  const tier = inferExplicitTariffTier(cleanPrompt, resolvedPrice);
  return wrapDeterministicOutcome(
    {
      status: 'proposal',
      summary: `Set tariff ${formatSlotRange(parsedRange.startSlot, parsedRange.endSlot, machine)} to ${machine.currencySymbol || '$'}${resolvedPrice.toFixed(2)}/kWh`,
      explanation:
        'Updates the specified hourly Time-of-Use tariff band so the deterministic optimizer can re-evaluate job placements.',
      operations: [
        {
          type: 'update_tariff_range',
          startSlot: parsedRange.startSlot,
          endSlot: parsedRange.endSlot,
          pricePerKwh: resolvedPrice,
          tier,
        },
      ],
      warnings,
    },
    scenario,
    cleanPrompt
  );
}

function parseDeterministicUpdateJobRequest(
  cleanPrompt: string,
  scenario: ScenarioData,
  matchedExistingJob: JobInput,
  warnings: string[]
): CopilotResponse {
  const machine = scenario.machine;

  if (
    (matchedExistingJob.locked || matchedExistingJob.started) &&
    !/\b(?:unlock|unpin|unmark|lock|pin|fixed)\b/i.test(cleanPrompt) &&
    !allowsLockedJobModification(cleanPrompt, matchedExistingJob)
  ) {
    return {
      ok: false,
      source: 'deterministic-fallback',
      error: `Job "${matchedExistingJob.id}" is locked/started and preserved unless explicitly requested.`,
    };
  }

  const op: CopilotUpdateJobOp = {
    type: 'update_job',
    jobId: matchedExistingJob.id,
  };

  const dueMatch = cleanPrompt.match(
    /(?:due(?:\s*time|\s*by|\s*at|\s*before)?|deadline(?:\s*(?:to|at|by))?|finish(?:\s*(?:by|before))?)\s*(?:to|at|by|:)?\s*(slots?\s*-?\d+|-?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i
  );
  if (dueMatch) {
    const parsed = parseTimeTokenToSlot(dueMatch[1], machine, 'end');
    if (!parsed.ok) {
      return { ok: false, source: 'deterministic-fallback', error: parsed.error };
    }
    op.dueTime = parsed.slot;
  }

  const earliestMatch = cleanPrompt.match(
    /(?:earliest(?:\s*start)?|release(?:\s*time)?|available(?:\s*from)?|start\s*(?:not\s*before|after|from))\s*(?:to|at|from|:)?\s*(slots?\s*-?\d+|-?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i
  );
  if (earliestMatch) {
    const parsed = parseTimeTokenToSlot(earliestMatch[1], machine, 'start');
    if (!parsed.ok) {
      return { ok: false, source: 'deterministic-fallback', error: parsed.error };
    }
    op.earliestStart = parsed.slot;
  }

  const durationMatch = cleanPrompt.match(
    /(?:duration(?:\s*to)?\s*)?(an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|-?\d+)\s*(?:-|\s)?(?:slots?|hours?|hrs?|h)\b/i
  );
  if (durationMatch && !/time/i.test(durationMatch[0])) {
    const token = durationMatch[1];
    const parsedDur = /^-?\d+$/.test(token)
      ? Number.parseInt(token, 10)
      : parseWordOrDigitCount(token);
    if (parsedDur !== null) {
      op.duration = parsedDur;
    }
  }

  const energyMatch = cleanPrompt.match(
    /(-?\d+(?:\.\d+)?)\s*(?:kwh|kw)(?:\s*(?:per|\/)\s*(?:slot|hour|hr))?/i
  );
  if (energyMatch) {
    op.energyPerSlot = Number.parseFloat(energyMatch[1]);
  }

  if (/\b(?:unlock|unpin)\b/i.test(cleanPrompt)) {
    op.locked = false;
    if (
      matchedExistingJob.started &&
      /\bunmark|not\s+started|unpin\b/i.test(cleanPrompt)
    ) {
      op.started = false;
    } else if (matchedExistingJob.started) {
      op.started = false;
      warnings.push(
        `Marked ${matchedExistingJob.id} as flexible (cleared started/locked pin).`
      );
    }
    op.fixedStartSlot = null;
  } else if (/\b(?:lock|pin)\b/i.test(cleanPrompt)) {
    const atMatch = cleanPrompt.match(
      /(?:at|to)\s*(slot\s*-?\d+|-?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i
    );
    if (atMatch) {
      const parsedFixed = parseTimeTokenToSlot(atMatch[1], machine, 'start');
      if (!parsedFixed.ok) {
        return {
          ok: false,
          source: 'deterministic-fallback',
          error: parsedFixed.error,
        };
      }
      op.locked = true;
      op.fixedStartSlot = parsedFixed.slot;
    }
  }

  return wrapDeterministicOutcome(
    {
      status: 'proposal',
      summary: `Update ${matchedExistingJob.id} (${matchedExistingJob.name})`,
      explanation:
        'Applies the requested constraint update to the existing job and recalculates the deterministic schedule once approved.',
      operations: [op],
      warnings,
    },
    scenario,
    cleanPrompt
  );
}

function parseDeterministicAddJobRequest(
  cleanPrompt: string,
  scenario: ScenarioData,
  explicitJobIdMatches: string[],
  warnings: string[]
): CopilotResponse {
  const machine = scenario.machine;
  const allTimeTokens = [
    ...cleanPrompt.matchAll(
      /\bslots?\s*(-?\d+)\b|(?:^|[^0-9A-Za-z])(-?\d{1,2}:\d{2}(?:\s*(?:am|pm))?)\b/gi
    ),
  ].map((m) => (m[1] ? `slot ${m[1]}` : m[2]));

  for (const tok of allTimeTokens) {
    const startCheck = parseTimeTokenToSlot(tok, machine, 'start');
    const endCheck = parseTimeTokenToSlot(tok, machine, 'end');
    if (!startCheck.ok && !endCheck.ok) {
      return {
        ok: false,
        source: 'deterministic-fallback',
        error: tok.startsWith('slot ') ? startCheck.error : endCheck.error,
      };
    }
  }

  const durationMatch = cleanPrompt.match(
    /(an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|-?\d+)\s*(?:-|\s)?(?:slots?|hours?|hrs?|h)\b/i
  );
  const duration = durationMatch
    ? /^-?\d+$/.test(durationMatch[1])
      ? Number.parseInt(durationMatch[1], 10)
      : parseWordOrDigitCount(durationMatch[1]) ?? 2
    : 2;
  if (!durationMatch) {
    warnings.push('Duration was not specified; defaulted to 2 slots.');
  }

  const energyMatch = cleanPrompt.match(
    /(-?\d+(?:\.\d+)?)\s*(?:kwh|kw)(?:\s*(?:per|\/)\s*(?:slot|hour|hr))?/i
  );
  const energyPerSlot = energyMatch ? Number.parseFloat(energyMatch[1]) : 40;
  if (!energyMatch) {
    warnings.push(
      'Energy draw per slot was not specified; defaulted to 40 kWh/slot.'
    );
  }

  const earliestMatch = cleanPrompt.match(
    /(?:earliest(?:\s*start)?|available\s*from|start\s*(?:at|from|after)|ready\s*(?:at|by)?|not\s*before)\s*(?:slots?\s*)?(-?\d{1,2}(?::\d{2})?\s*(?:am|pm)?|slots?\s*-?\d+)/i
  );
  let earliestStart = getDefaultEarliestFromMachine(machine);
  if (earliestMatch) {
    const parsedEarliest = parseTimeTokenToSlot(
      earliestMatch[1],
      machine,
      'start'
    );
    if (!parsedEarliest.ok) {
      return {
        ok: false,
        source: 'deterministic-fallback',
        error: parsedEarliest.error,
      };
    }
    earliestStart = parsedEarliest.slot;
  } else {
    warnings.push(
      `Earliest start was not specified; defaulted to plant opening ${formatSlotTime(earliestStart, machine)} (slot ${earliestStart}).`
    );
  }

  const dueMatch = cleanPrompt.match(
    /(?:due(?:\s*(?:by|at|before|time))?|finish(?:\s*(?:by|before))?|deadline(?:\s*(?:at|by))?)\s*(?:to|at|by|:)?\s*(slots?\s*-?\d+|-?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i
  );
  let dueTime = machine.horizonSlots;
  if (dueMatch) {
    const parsedDue = parseTimeTokenToSlot(dueMatch[1], machine, 'end');
    if (!parsedDue.ok) {
      return {
        ok: false,
        source: 'deterministic-fallback',
        error: parsedDue.error,
      };
    }
    dueTime = parsedDue.slot;
  } else {
    warnings.push(
      `Due time was not specified; defaulted to horizon end ${formatSlotTime(dueTime, machine)} (slot ${dueTime}).`
    );
  }

  const assignedId =
    explicitJobIdMatches[0]?.toUpperCase() ??
    generateNextCopilotJobId(scenario.jobs);

  return wrapDeterministicOutcome(
    {
      status: 'proposal',
      summary: `Add ${assignedId} (${duration}h, ${energyPerSlot} kWh/slot, due ${formatSlotTime(dueTime, machine)})`,
      explanation:
        'Adds a flexible job to the scenario queue so the deterministic Branch-and-Bound solver can place it in an available lower-cost block.',
      operations: [
        {
          type: 'add_job',
          job: {
            id: assignedId,
            name: `Copilot Batch (${duration}h, ${energyPerSlot} kWh)`,
            duration,
            energyPerSlot,
            earliestStart,
            dueTime,
            locked: false,
            started: false,
            fixedStartSlot: null,
            notes: 'Added via Scenario Copilot',
          },
        },
      ],
      warnings,
    },
    scenario,
    cleanPrompt
  );
}

/**
 * Deterministic rule-based Scenario Copilot parser used when GEMINI_API_KEY is
 * absent or Gemini is unreachable/times out. Covers explicit tariff changes, job
 * updates, and new job additions without inventing unsupported rules.
 */
export function parseScenarioPatchDeterministic(
  prompt: string,
  scenario: ScenarioData
): CopilotResponse {
  const cleanPrompt = prompt.trim();
  const unsupported = detectUnsupportedCopilotRequest(cleanPrompt);
  if (unsupported) {
    return {
      ok: false,
      source: 'deterministic-fallback',
      unsupported: true,
      error: unsupported,
    };
  }

  const warnings: string[] = [];
  const isTariffRequest = isTariffPromptText(cleanPrompt);

  if (isTariffRequest) {
    return parseDeterministicTariffRequest(cleanPrompt, scenario, warnings);
  }

  const explicitJobIdMatches = [
    ...cleanPrompt.matchAll(/\b([A-Za-z]{2,12}-\d+)\b/g),
  ].map((m) => m[1]);
  const matchedExistingJob = scenario.jobs.find(
    (j) =>
      explicitJobIdMatches.some(
        (id) => id.toLowerCase() === j.id.trim().toLowerCase()
      ) ||
      (j.name.trim().length >= 5 &&
        cleanPrompt.toLowerCase().includes(j.name.trim().toLowerCase()))
  );

  const isAddIntent =
    /\b(?:add|create|insert|new)\b.*\bjob\b/i.test(cleanPrompt) ||
    /\badd\s+(?:a|an)\s+/i.test(cleanPrompt);

  if (!isAddIntent && explicitJobIdMatches.length > 0 && !matchedExistingJob) {
    const knownIds = scenario.jobs.map((j) => j.id).join(', ');
    return {
      ok: false,
      source: 'deterministic-fallback',
      error: `Unknown job ID "${explicitJobIdMatches[0].toUpperCase()}". Available jobs: ${knownIds || 'none'}.`,
    };
  }

  if (matchedExistingJob && !isAddIntent) {
    return parseDeterministicUpdateJobRequest(
      cleanPrompt,
      scenario,
      matchedExistingJob,
      warnings
    );
  }

  if (isAddIntent) {
    return parseDeterministicAddJobRequest(
      cleanPrompt,
      scenario,
      explicitJobIdMatches,
      warnings
    );
  }

  return {
    ok: false,
    source: 'deterministic-fallback',
    unsupported: true,
    error:
      'Could not map that request to a supported scenario change (tariff range edit, existing job update, or adding a new job). Try phrasing it like one of the example prompts.',
  };
}
