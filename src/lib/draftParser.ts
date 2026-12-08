import { validateJobInput } from '@/lib/scheduler';
import type { JobInput } from '@/types/energyshift';

export interface ParsedDraftResult {
  draft: JobInput;
  reasoning: string;
  warnings: string[];
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Normalizes and repairs raw LLM or heuristic draft fields to satisfy schema bounds
 * before the supervisor reviews and confirms adding the job.
 */
export function sanitizeJobDraft(
  raw: Partial<JobInput>,
  horizonSlots: number,
  fallbackId = 'DRAFT-01'
): { draft: JobInput; warnings: string[] } {
  const warnings: string[] = [];
  const safeHorizon = Math.max(1, Math.min(168, Math.round(horizonSlots || 24)));

  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0
      ? raw.id.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '-').slice(0, 24)
      : fallbackId;

  const name =
    typeof raw.name === 'string' && raw.name.trim().length > 0
      ? raw.name.trim().slice(0, 80)
      : 'Drafted Production Job';

  const duration = clampInt(
    typeof raw.duration === 'number' ? raw.duration : 2,
    1,
    safeHorizon
  );

  const energyRaw =
    typeof raw.energyPerSlot === 'number' &&
    Number.isFinite(raw.energyPerSlot) &&
    raw.energyPerSlot >= 0
      ? raw.energyPerSlot
      : 30;
  const energyPerSlot = Math.round(energyRaw * 100) / 100;

  let earliestStart = clampInt(
    typeof raw.earliestStart === 'number' ? raw.earliestStart : 0,
    0,
    Math.max(0, safeHorizon - duration)
  );

  let dueTime = clampInt(
    typeof raw.dueTime === 'number' ? raw.dueTime : safeHorizon,
    duration,
    safeHorizon
  );

  if (dueTime < earliestStart + duration) {
    const adjustedDue = Math.min(safeHorizon, earliestStart + duration);
    if (adjustedDue - duration < earliestStart) {
      earliestStart = Math.max(0, adjustedDue - duration);
    }
    dueTime = adjustedDue;
    warnings.push(
      `Adjusted window to [${earliestStart}, ${dueTime}) so a ${duration}-slot continuous block fits.`
    );
  }

  const locked = Boolean(raw.locked);
  const started = Boolean(raw.started);
  let fixedStartSlot: number | null = null;
  if (locked || started) {
    fixedStartSlot =
      typeof raw.fixedStartSlot === 'number' && Number.isInteger(raw.fixedStartSlot)
        ? clampInt(raw.fixedStartSlot, 0, Math.max(0, safeHorizon - duration))
        : earliestStart;
  }

  const draft: JobInput = {
    id,
    name,
    duration,
    energyPerSlot,
    earliestStart,
    dueTime,
    locked,
    started,
    fixedStartSlot,
    notes: typeof raw.notes === 'string' ? raw.notes.trim() : '',
  };

  const issues = validateJobInput(draft, safeHorizon);
  if (issues.length > 0) {
    warnings.push(...issues.map((i) => i.message));
  }

  return { draft, warnings };
}

export interface DraftMachineTiming {
  slotMinutes?: number;
  startHourOfDay?: number;
}

function resolveDraftSlotFromClockOrSlot(
  isExplicitSlot: boolean,
  hourOrSlot: number,
  minute: number,
  meridiem: string | undefined,
  horizonSlots: number,
  timing: DraftMachineTiming,
  boundary: 'start' | 'end',
  warnings: string[]
): number {
  const slotMinutes =
    typeof timing.slotMinutes === 'number' &&
    Number.isFinite(timing.slotMinutes) &&
    timing.slotMinutes > 0
      ? timing.slotMinutes
      : 60;
  const startMinutes = Math.round(
    (typeof timing.startHourOfDay === 'number' &&
    Number.isFinite(timing.startHourOfDay)
      ? timing.startHourOfDay
      : 0) * 60
  );

  if (isExplicitSlot) {
    return hourOrSlot;
  }

  let hour = hourOrSlot;
  if (meridiem) {
    const lower = meridiem.toLowerCase();
    if (hour >= 1 && hour <= 12) {
      hour = lower === 'am' ? (hour === 12 ? 0 : hour) : hour === 12 ? 12 : hour + 12;
    }
  }

  const clampedMinute = minute >= 0 && minute < 60 ? minute : 0;
  let offsetMinutes = hour * 60 + clampedMinute - startMinutes;
  if (
    (offsetMinutes < 0 || (boundary === 'end' && offsetMinutes === 0)) &&
    startMinutes > 0 &&
    hour >= 0 &&
    hour < 24
  ) {
    const wrapped = offsetMinutes + 1440;
    const wrappedSlot = wrapped / slotMinutes;
    if (
      wrapped >= 0 &&
      (boundary === 'end' ? wrappedSlot <= horizonSlots : wrappedSlot < horizonSlots)
    ) {
      offsetMinutes = wrapped;
    }
  }

  if (offsetMinutes < 0) {
    return 0;
  }

  const exactSlot = offsetMinutes / slotMinutes;
  const roundedSlot = Math.round(exactSlot);
  if (Math.abs(exactSlot - roundedSlot) > 1e-6) {
    warnings.push(
      `Time expression ${String(hour).padStart(2, '0')}:${String(clampedMinute).padStart(2, '0')} does not align cleanly to ${slotMinutes}-minute slots; rounded to slot ${roundedSlot}.`
    );
  }
  return roundedSlot;
}

/**
 * Deterministic rule-based natural-language parser used when Gemini is not configured
 * or fails, guaranteeing the draft assistant works offline without API dependencies.
 */
export function parseDraftJobDeterministic(
  prompt: string,
  horizonSlots: number,
  timing: DraftMachineTiming = {}
): ParsedDraftResult {
  const cleanPrompt = prompt.trim();
  const warnings: string[] = [];
  const slotMinutes =
    typeof timing.slotMinutes === 'number' &&
    Number.isFinite(timing.slotMinutes) &&
    timing.slotMinutes > 0
      ? timing.slotMinutes
      : 60;

  // Duration: e.g. "3-slot", "3 slots", "2 hours", "4h"
  const durationMatch = cleanPrompt.match(
    /(\d+)\s*(?:-|\s)?(slots?|hours?|hrs?|h)\b/i
  );
  let duration = 2;
  if (durationMatch) {
    const count = Number.parseInt(durationMatch[1], 10);
    const unit = durationMatch[2].toLowerCase();
    duration = unit.startsWith('slot')
      ? count
      : Math.max(1, Math.round((count * 60) / slotMinutes));
  } else {
    warnings.push('Duration was not explicitly detected; defaulted to 2 slots.');
  }

  // Energy per slot: e.g. "65 kWh per slot", "42 kWh/slot", "80 kW"
  const energyMatch = cleanPrompt.match(
    /(\d+(?:\.\d+)?)\s*(?:kwh|kw)(?:\s*(?:per|\/)\s*(?:slot|hour|hr))?/i
  );
  const energyPerSlot = energyMatch ? Number.parseFloat(energyMatch[1]) : 35;
  if (!energyMatch) {
    warnings.push(
      'Energy per slot was not explicitly detected; defaulted to 35 kWh/slot.'
    );
  }

  // Earliest start: e.g. "earliest 10:00", "available from slot 4", "cannot start before 06:00"
  const earliestMatch = cleanPrompt.match(
    /(?:earliest(?:\s*start)?|available\s*from|start\s*(?:at|from|after)|ready\s*(?:at|by)?|cannot\s*start\s*before|not\s*before|after)\s*(slot\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i
  );
  const earliestStart = earliestMatch
    ? resolveDraftSlotFromClockOrSlot(
        Boolean(earliestMatch[1]),
        Number.parseInt(earliestMatch[2], 10),
        earliestMatch[3] ? Number.parseInt(earliestMatch[3], 10) : 0,
        earliestMatch[4],
        horizonSlots,
        timing,
        'start',
        warnings
      )
    : 5;
  if (!earliestMatch) {
    warnings.push(
      'Earliest start was not explicitly detected; defaulted to slot 5.'
    );
  }

  // Due time: e.g. "due by 22:00", "due slot 18", "finish before 23:00"
  const dueMatch = cleanPrompt.match(
    /(?:due(?:\s*(?:by|at|before))?|finish(?:\s*(?:by|before))?|deadline(?:\s*(?:at|by))?|complete\s*(?:by|before))\s*(slot\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i
  );
  const dueTime = dueMatch
    ? resolveDraftSlotFromClockOrSlot(
        Boolean(dueMatch[1]),
        Number.parseInt(dueMatch[2], 10),
        dueMatch[3] ? Number.parseInt(dueMatch[3], 10) : 0,
        dueMatch[4],
        horizonSlots,
        timing,
        'end',
        warnings
      )
    : Math.min(horizonSlots, Math.max(earliestStart + duration + 4, 22));
  if (!dueMatch) {
    warnings.push(
      `Due time was not explicitly detected; defaulted to slot ${dueTime}.`
    );
  }

  const started = /\b(?:started|already\s+running|in\s+progress)\b/i.test(
    cleanPrompt
  );
  const locked =
    started || /\b(?:locked|pin|pinned|fixed\s+at)\b/i.test(cleanPrompt);

  // Extract a readable operation name from the remaining descriptive phrase
  let name = cleanPrompt
    .replace(/(\d+)\s*(?:-|\s)?(?:slots?|hours?|hrs?|h)\b/gi, ' ')
    .replace(
      /(\d+(?:\.\d+)?)\s*(?:kwh|kw)(?:\s*(?:per|\/)\s*(?:slot|hour|hr))?/gi,
      ' '
    )
    .replace(
      /(?:earliest(?:\s*start)?|available\s*from|start\s*(?:at|from|after)|ready\s*(?:at|by)?|cannot\s*start\s*before|not\s*before)\s*(?:slot\s*)?\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?/gi,
      ' '
    )
    .replace(
      /(?:due(?:\s*(?:by|at|before))?|finish(?:\s*(?:by|before))?|deadline(?:\s*(?:at|by))?|complete\s*(?:by|before))\s*(?:slot\s*)?\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?/gi,
      ' '
    )
    .replace(/\b(?:add|create|schedule|a|an|the|job|run|at|by|for|before|after)\b/gi, ' ')
    .replace(/[,.;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (name.length < 3) {
    name = 'Supervisor Draft Operation';
  } else {
    name = name
      .split(' ')
      .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1) : w))
      .join(' ');
  }

  const sanitized = sanitizeJobDraft(
    {
      id: 'DRAFT-01',
      name,
      duration,
      energyPerSlot,
      earliestStart,
      dueTime,
      locked,
      started,
      fixedStartSlot: locked ? earliestStart : null,
      notes: 'Parsed via deterministic intake fallback',
    },
    horizonSlots
  );

  if (
    (sanitized.draft.locked || sanitized.draft.started) &&
    sanitized.draft.fixedStartSlot !== null
  ) {
    const maxStart = Math.max(
      sanitized.draft.earliestStart,
      sanitized.draft.dueTime - sanitized.draft.duration
    );
    if (
      sanitized.draft.fixedStartSlot < sanitized.draft.earliestStart ||
      sanitized.draft.fixedStartSlot > maxStart
    ) {
      sanitized.draft = {
        ...sanitized.draft,
        fixedStartSlot: sanitized.draft.earliestStart,
      };
    }
  }

  return {
    draft: sanitized.draft,
    reasoning:
      'Extracted duration, kWh/slot, release, and deadline parameters with the deterministic non-AI parser. Review fields before adding.',
    warnings: [...warnings, ...sanitized.warnings],
  };
}

export type ModelJobDraftValidationResult =
  | {
      ok: true;
      draft: JobInput;
      reasoning: string | null;
      warnings: string[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Strictly validates Gemini JSON job draft output without silently coercing invalid
 * numbers or out-of-horizon windows into fabricated job parameters.
 */
export function validateModelJobDraft(
  outputText: string,
  horizonSlots: number
): ModelJobDraftValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(outputText);
  } catch {
    return {
      ok: false,
      error:
        'Malformed model output: Gemini did not return valid JSON matching the job draft schema.',
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'Malformed model output: expected a JSON object.',
    };
  }

  const raw: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) {
    raw[k] = v;
  }

  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 24) : '';
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!id || !name) {
    return {
      ok: false,
      error: 'Malformed model output: job id and name must be non-empty strings.',
    };
  }

  const duration = raw.duration;
  const energyPerSlot = raw.energyPerSlot;
  const earliestStart = raw.earliestStart;
  const dueTime = raw.dueTime;

  if (
    typeof duration !== 'number' ||
    !Number.isInteger(duration) ||
    typeof energyPerSlot !== 'number' ||
    !Number.isFinite(energyPerSlot) ||
    typeof earliestStart !== 'number' ||
    !Number.isInteger(earliestStart) ||
    typeof dueTime !== 'number' ||
    !Number.isInteger(dueTime)
  ) {
    return {
      ok: false,
      error:
        'Malformed model output: duration, earliestStart, dueTime must be integers and energyPerSlot must be a finite number.',
    };
  }

  if (duration < 1 || duration > horizonSlots) {
    return {
      ok: false,
      error: `Model draft duration ${duration} is outside the valid range 1..${horizonSlots}.`,
    };
  }

  if (energyPerSlot <= 0 || energyPerSlot > 10_000) {
    return {
      ok: false,
      error: `Model draft energyPerSlot (${energyPerSlot}) must be > 0 and <= 10,000 kWh/slot.`,
    };
  }

  if (earliestStart < 0 || earliestStart >= horizonSlots) {
    return {
      ok: false,
      error: `Model draft earliestStart (${earliestStart}) is outside the ${horizonSlots}-slot horizon (0..${horizonSlots - 1}).`,
    };
  }

  if (dueTime <= earliestStart || dueTime > horizonSlots || dueTime - earliestStart < duration) {
    return {
      ok: false,
      error: `Model draft window [${earliestStart}, ${dueTime}) cannot fit a ${duration}-slot job within the ${horizonSlots}-slot horizon.`,
    };
  }

  if (raw.locked !== undefined && typeof raw.locked !== 'boolean') {
    return {
      ok: false,
      error: 'Malformed model output: locked must be a boolean.',
    };
  }
  if (raw.started !== undefined && typeof raw.started !== 'boolean') {
    return {
      ok: false,
      error: 'Malformed model output: started must be a boolean.',
    };
  }

  if (
    raw.fixedStartSlot !== undefined &&
    raw.fixedStartSlot !== null &&
    (typeof raw.fixedStartSlot !== 'number' || !Number.isInteger(raw.fixedStartSlot))
  ) {
    return {
      ok: false,
      error: 'Malformed model output: fixedStartSlot must be an integer or null.',
    };
  }

  const started = raw.started === true;
  const locked = started || raw.locked === true;
  let fixedStartSlot: number | null = null;
  if (locked) {
    fixedStartSlot =
      typeof raw.fixedStartSlot === 'number' ? raw.fixedStartSlot : earliestStart;
    if (
      fixedStartSlot < earliestStart ||
      fixedStartSlot + duration > dueTime
    ) {
      return {
        ok: false,
        error: `Model draft fixedStartSlot (${fixedStartSlot}) with duration ${duration} falls outside [${earliestStart}, ${dueTime}).`,
      };
    }
  } else if (typeof raw.fixedStartSlot === 'number') {
    return {
      ok: false,
      error:
        'Malformed model output: unlocked job must not specify a non-null fixedStartSlot.',
    };
  }

  const notes =
    typeof raw.notes === 'string' && raw.notes.trim().length > 0
      ? raw.notes.trim().slice(0, 160)
      : 'Drafted via Gemini structured assistant';

  const reasoning =
    typeof raw.reasoning === 'string' && raw.reasoning.trim().length > 0
      ? raw.reasoning.trim()
      : null;

  return {
    ok: true,
    draft: {
      id,
      name,
      duration,
      energyPerSlot: Math.round(energyPerSlot * 100) / 100,
      earliestStart,
      dueTime,
      locked,
      started,
      fixedStartSlot,
      notes,
    },
    reasoning,
    warnings: [],
  };
}
