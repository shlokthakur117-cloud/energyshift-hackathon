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

/**
 * Deterministic rule-based natural-language parser used when Gemini is not configured
 * or fails, guaranteeing the draft assistant works offline without API dependencies.
 */
export function parseDraftJobDeterministic(
  prompt: string,
  horizonSlots: number
): ParsedDraftResult {
  const cleanPrompt = prompt.trim();
  const warnings: string[] = [];

  // Duration: e.g. "3-slot", "3 slots", "2 hours", "4h"
  const durationMatch = cleanPrompt.match(
    /(\d+)\s*(?:-|\s)?(?:slots?|hours?|hrs?|h)\b/i
  );
  const duration = durationMatch ? Number.parseInt(durationMatch[1], 10) : 2;
  if (!durationMatch) {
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
    /(?:earliest(?:\s*start)?|available\s*from|start\s*(?:at|from|after)|ready\s*(?:at|by)?|cannot\s*start\s*before|not\s*before|after)\s*(?:slot\s*)?(\d{1,2})(?::(\d{2}))?/i
  );
  const earliestStart = earliestMatch
    ? Number.parseInt(earliestMatch[1], 10)
    : 5;
  if (!earliestMatch) {
    warnings.push(
      'Earliest start was not explicitly detected; defaulted to slot 5 (05:00).'
    );
  }

  // Due time: e.g. "due by 22:00", "due slot 18", "finish before 23:00"
  const dueMatch = cleanPrompt.match(
    /(?:due(?:\s*(?:by|at|before))?|finish(?:\s*(?:by|before))?|deadline(?:\s*(?:at|by))?|complete\s*(?:by|before))\s*(?:slot\s*)?(\d{1,2})(?::(\d{2}))?/i
  );
  const dueTime = dueMatch
    ? Number.parseInt(dueMatch[1], 10)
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
      /(?:earliest(?:\s*start)?|available\s*from|start\s*(?:at|from|after)|ready\s*(?:at|by)?|cannot\s*start\s*before|not\s*before)\s*(?:slot\s*)?\d{1,2}(?::\d{2})?/gi,
      ' '
    )
    .replace(
      /(?:due(?:\s*(?:by|at|before))?|finish(?:\s*(?:by|before))?|deadline(?:\s*(?:at|by))?|complete\s*(?:by|before))\s*(?:slot\s*)?\d{1,2}(?::\d{2})?/gi,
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

  return {
    draft: sanitized.draft,
    reasoning:
      'Extracted duration, kWh/slot, release, and deadline parameters with the deterministic non-AI parser. Review fields before adding.',
    warnings: [...warnings, ...sanitized.warnings],
  };
}
