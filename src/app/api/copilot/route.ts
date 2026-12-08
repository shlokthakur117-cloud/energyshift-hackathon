import { NextResponse } from 'next/server';
import {
  COPILOT_MAX_PROMPT_LENGTH,
  allowsLockedJobModification,
  detectUnsupportedCopilotRequest,
  parseAndValidateModelCopilotJson,
  parseScenarioPatchDeterministic,
  serializeCompactScenarioContext,
} from '@/lib/copilot';
import {
  createGeminiClient,
  formatSafeGeminiErrorReason,
  getConfiguredGeminiApiKey,
  readBoundedJsonBody,
  redactSensitiveText,
  runBoundedGeminiJsonInteraction,
} from '@/lib/geminiServer';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  getClientIdentifier,
} from '@/lib/rateLimit';
import { formatSlotRange } from '@/lib/scheduler';
import type { CopilotResponse, ScenarioData } from '@/types/energyshift';

const MAX_JOBS_IN_CONTEXT = 100;
const MAX_HORIZON_IN_CONTEXT = 168;
const MAX_WINDOWS_IN_CONTEXT = 32;
const VALID_TARIFF_TIERS = new Set([
  'off-peak',
  'mid-peak',
  'shoulder',
  'peak',
  'custom',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidSlotWindow(
  window: unknown,
  horizonSlots: number,
  labelField: 'label' | 'reason'
): boolean {
  if (!isPlainObject(window)) return false;
  const startSlot = window.startSlot;
  const endSlot = window.endSlot;
  if (
    typeof startSlot !== 'number' ||
    typeof endSlot !== 'number' ||
    !Number.isInteger(startSlot) ||
    !Number.isInteger(endSlot)
  ) {
    return false;
  }
  if (startSlot < 0 || startSlot >= endSlot || endSlot > horizonSlots) {
    return false;
  }
  if (window.id !== undefined && (typeof window.id !== 'string' || window.id.length > 64)) {
    return false;
  }
  const textValue = window[labelField];
  if (
    textValue !== undefined &&
    (typeof textValue !== 'string' || textValue.length > 200)
  ) {
    return false;
  }
  return true;
}

function isValidTariffItem(tariff: unknown, expectedSlot: number): boolean {
  if (!isPlainObject(tariff)) return false;
  if (
    typeof tariff.slot !== 'number' ||
    !Number.isInteger(tariff.slot) ||
    tariff.slot !== expectedSlot
  ) {
    return false;
  }
  if (
    typeof tariff.pricePerKwh !== 'number' ||
    !Number.isFinite(tariff.pricePerKwh) ||
    tariff.pricePerKwh < 0 ||
    tariff.pricePerKwh > 1000
  ) {
    return false;
  }
  if (
    tariff.tier !== undefined &&
    (typeof tariff.tier !== 'string' || !VALID_TARIFF_TIERS.has(tariff.tier))
  ) {
    return false;
  }
  if (
    tariff.periodLabel !== undefined &&
    (typeof tariff.periodLabel !== 'string' || tariff.periodLabel.length > 120)
  ) {
    return false;
  }
  return true;
}

function isValidJobItem(job: unknown, horizonSlots: number): boolean {
  if (!isPlainObject(job)) return false;
  if (
    typeof job.id !== 'string' ||
    job.id.trim().length === 0 ||
    job.id.length > 48 ||
    typeof job.name !== 'string' ||
    job.name.length > 120
  ) {
    return false;
  }
  if (
    typeof job.duration !== 'number' ||
    !Number.isInteger(job.duration) ||
    job.duration < 1 ||
    job.duration > horizonSlots ||
    typeof job.energyPerSlot !== 'number' ||
    !Number.isFinite(job.energyPerSlot) ||
    job.energyPerSlot < 0 ||
    job.energyPerSlot > 1_000_000 ||
    typeof job.earliestStart !== 'number' ||
    !Number.isInteger(job.earliestStart) ||
    job.earliestStart < 0 ||
    job.earliestStart >= horizonSlots ||
    typeof job.dueTime !== 'number' ||
    !Number.isInteger(job.dueTime) ||
    job.dueTime < 1 ||
    job.dueTime > horizonSlots
  ) {
    return false;
  }
  if (
    (job.locked !== undefined && typeof job.locked !== 'boolean') ||
    (job.started !== undefined && typeof job.started !== 'boolean')
  ) {
    return false;
  }
  if (
    job.fixedStartSlot !== undefined &&
    job.fixedStartSlot !== null &&
    (typeof job.fixedStartSlot !== 'number' ||
      !Number.isInteger(job.fixedStartSlot) ||
      job.fixedStartSlot < 0 ||
      job.fixedStartSlot >= horizonSlots)
  ) {
    return false;
  }
  if (
    job.notes !== undefined &&
    (typeof job.notes !== 'string' || job.notes.length > 2000)
  ) {
    return false;
  }
  return true;
}

function isScenarioPayloadValid(candidate: unknown): candidate is ScenarioData {
  if (!isPlainObject(candidate)) return false;
  if (!isPlainObject(candidate.machine)) return false;

  const machine = candidate.machine;
  if (
    typeof machine.horizonSlots !== 'number' ||
    !Number.isInteger(machine.horizonSlots) ||
    machine.horizonSlots < 1 ||
    machine.horizonSlots > MAX_HORIZON_IN_CONTEXT ||
    typeof machine.slotMinutes !== 'number' ||
    !Number.isFinite(machine.slotMinutes) ||
    machine.slotMinutes <= 0 ||
    machine.slotMinutes > 1440 ||
    typeof machine.startHourOfDay !== 'number' ||
    !Number.isFinite(machine.startHourOfDay) ||
    machine.startHourOfDay < 0 ||
    machine.startHourOfDay >= 24
  ) {
    return false;
  }

  if (
    machine.currencySymbol !== undefined &&
    (typeof machine.currencySymbol !== 'string' ||
      machine.currencySymbol.length > 8)
  ) {
    return false;
  }

  const horizonSlots = machine.horizonSlots;
  if (
    !Array.isArray(machine.workingWindows) ||
    machine.workingWindows.length === 0 ||
    machine.workingWindows.length > MAX_WINDOWS_IN_CONTEXT ||
    !machine.workingWindows.every((w) =>
      isValidSlotWindow(w, horizonSlots, 'label')
    )
  ) {
    return false;
  }

  if (
    !Array.isArray(machine.downtimeWindows) ||
    machine.downtimeWindows.length > MAX_WINDOWS_IN_CONTEXT ||
    !machine.downtimeWindows.every((d) =>
      isValidSlotWindow(d, horizonSlots, 'reason')
    )
  ) {
    return false;
  }

  if (
    !Array.isArray(candidate.jobs) ||
    candidate.jobs.length > MAX_JOBS_IN_CONTEXT ||
    !candidate.jobs.every((job) => isValidJobItem(job, horizonSlots))
  ) {
    return false;
  }

  if (
    !Array.isArray(candidate.tariffs) ||
    candidate.tariffs.length !== horizonSlots ||
    !candidate.tariffs.every((t, idx) => isValidTariffItem(t, idx))
  ) {
    return false;
  }

  return true;
}

const COPILOT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    status: {
      type: 'string',
      enum: ['proposal', 'unsupported'],
    },
    summary: { type: 'string' },
    explanation: { type: 'string' },
    unsupportedReason: { type: 'string' },
    warnings: {
      type: 'array',
      items: { type: 'string' },
    },
    operations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['update_tariff_range', 'update_job', 'add_job'],
          },
          startSlot: { type: 'integer' },
          endSlot: { type: 'integer' },
          pricePerKwh: { type: 'number' },
          tier: {
            type: 'string',
            enum: ['off-peak', 'mid-peak', 'shoulder', 'peak', 'custom'],
          },
          periodLabel: { type: 'string' },
          jobId: { type: 'string' },
          name: { type: 'string' },
          duration: { type: 'integer' },
          energyPerSlot: { type: 'number' },
          earliestStart: { type: 'integer' },
          dueTime: { type: 'integer' },
          locked: { type: 'boolean' },
          started: { type: 'boolean' },
          fixedStartSlot: { type: ['integer', 'null'] },
          job: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              duration: { type: 'integer' },
              energyPerSlot: { type: 'number' },
              earliestStart: { type: 'integer' },
              dueTime: { type: 'integer' },
              locked: { type: 'boolean' },
              started: { type: 'boolean' },
              fixedStartSlot: { type: ['integer', 'null'] },
              notes: { type: 'string' },
            },
            required: ['name', 'duration', 'energyPerSlot', 'earliestStart', 'dueTime'],
            additionalProperties: false,
          },
        },
        required: ['type'],
        additionalProperties: false,
      },
    },
  },
  required: ['status', 'summary', 'explanation'],
  additionalProperties: false,
};

function withFallbackWarning(
  fallback: CopilotResponse,
  warning: string
): CopilotResponse {
  const safeWarning = redactSensitiveText(warning);
  if (!fallback.ok || !fallback.proposal) {
    return fallback;
  }
  const warnings = [safeWarning, ...fallback.proposal.warnings];
  return {
    ok: true,
    source: 'deterministic-fallback',
    proposal: {
      ...fallback.proposal,
      warnings,
    },
    warnings,
  };
}

export async function POST(
  request: Request
): Promise<NextResponse<CopilotResponse>> {
  const clientIp = getClientIdentifier(request);
  const rate = checkRateLimit('copilot', clientIp, {
    limit: 25,
    windowMs: 60_000,
  });
  const rateHeaders = buildRateLimitHeaders(rate);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: `Too many copilot requests from this client. Please retry in ${rate.retryAfterSeconds}s.`,
      },
      {
        status: 429,
        headers: rateHeaders,
      }
    );
  }

  const bodyRead = await readBoundedJsonBody(request, 48_000);
  if (!bodyRead.ok) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: bodyRead.error,
      },
      { status: bodyRead.status, headers: rateHeaders }
    );
  }

  const prompt =
    typeof bodyRead.data.prompt === 'string' ? bodyRead.data.prompt.trim() : '';
  if (!prompt || prompt.length > COPILOT_MAX_PROMPT_LENGTH) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: `Please enter a scenario request between 1 and ${COPILOT_MAX_PROMPT_LENGTH} characters.`,
      },
      { status: 400, headers: rateHeaders }
    );
  }

  if (!isScenarioPayloadValid(bodyRead.data.scenario)) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: 'Request must include a valid current scenario snapshot.',
      },
      { status: 400, headers: rateHeaders }
    );
  }

  const scenario = bodyRead.data.scenario;

  const unsupportedEarly = detectUnsupportedCopilotRequest(prompt);
  if (unsupportedEarly) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        unsupported: true,
        error: unsupportedEarly,
      },
      { headers: rateHeaders }
    );
  }

  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    const fallback = parseScenarioPatchDeterministic(prompt, scenario);
    return NextResponse.json(
      withFallbackWarning(
        fallback,
        'GEMINI_API_KEY is not configured; used deterministic copilot parser instead.'
      ),
      { headers: rateHeaders }
    );
  }

  const pinnedJobsNote = scenario.jobs
    .filter((j) => (j.locked || j.started) && !allowsLockedJobModification(prompt, j))
    .map((j) => j.id);

  try {
    const client = createGeminiClient(apiKey);
    const horizon = scenario.machine.horizonSlots;
    const { outputText, modelUsed, retriedTransient } =
      await runBoundedGeminiJsonInteraction(client, {
        systemInstruction: [
          'You are the EnergyShift Scenario Copilot translating a production supervisor what-if request into a strictly validated structured patch for a single-machine continuous-block scheduler.',
          `The planning horizon has ${horizon} discrete slots indexed 0 to ${horizon - 1} (${formatSlotRange(0, horizon, scenario.machine)}).`,
          'Clock times map via startHourOfDay and slotMinutes (e.g. "16:00" to "20:00" means startSlot=16, endSlot=20; "due by 23:00" means dueTime=23 exclusive).',
          'CRITICAL RULES:',
          '1. You NEVER compute or propose a machine schedule or slot placement for jobs, and NEVER accept/export a schedule. Only propose input edits (update_tariff_range, update_job, add_job).',
          `2. Preserve locked and started jobs (${pinnedJobsNote.join(', ') || 'none'}) unless the supervisor explicitly asked to modify or unlock that specific job.`,
          '3. Never invent unknown job IDs and never clamp invalid/out-of-horizon times like 27:00 or slot -1: if a request asks for an unknown job, out-of-range time, multi-machine routing, job splitting/preemption, job-to-job ordering/precedence, changeover buffers, power caps, or carbon limits, set status="unsupported" and explain the exact limitation in unsupportedReason.',
          '4. Return strictly valid JSON matching the schema.',
        ].join(' '),
        input: [
          `CURRENT_SCENARIO_JSON=${serializeCompactScenarioContext(scenario)}`,
          `SUPERVISOR_REQUEST=${prompt}`,
        ].join('\n'),
        schema: COPILOT_RESPONSE_SCHEMA,
      });

    const validated = parseAndValidateModelCopilotJson(
      outputText,
      scenario,
      prompt
    );
    if (!validated.ok) {
      if (validated.errorCode === 'tariff_range_mismatch') {
        const fallback = parseScenarioPatchDeterministic(prompt, scenario);
        if (fallback.ok && fallback.proposal) {
          return NextResponse.json(
            withFallbackWarning(
              fallback,
              `Gemini's proposal did not pass request validation (${validated.error}); used the deterministic parser instead.`
            ),
            { headers: rateHeaders }
          );
        }
      }

      return NextResponse.json(
        {
          ok: false,
          source: 'gemini',
          modelUsed,
          unsupported: validated.unsupported,
          error: redactSensitiveText(validated.error),
        },
        { headers: rateHeaders }
      );
    }

    const warnings = retriedTransient
      ? [
          `Primary model hit a transient capacity error; completed via single bounded retry on ${modelUsed}.`,
          ...validated.proposal.warnings,
        ]
      : validated.proposal.warnings;

    return NextResponse.json(
      {
        ok: true,
        source: 'gemini',
        modelUsed,
        proposal: {
          ...validated.proposal,
          warnings,
        },
        warnings,
      },
      { headers: rateHeaders }
    );
  } catch (err) {
    const reason = formatSafeGeminiErrorReason(err);
    const fallback = parseScenarioPatchDeterministic(prompt, scenario);
    if (!fallback.ok) {
      return NextResponse.json(
        {
          ok: false,
          source: 'deterministic-fallback',
          unsupported: fallback.unsupported,
          error: redactSensitiveText(
            `${fallback.error} (Note: ${reason.message}; deterministic fallback was used.)`
          ),
        },
        { headers: rateHeaders }
      );
    }

    return NextResponse.json(
      withFallbackWarning(
        fallback,
        `${reason.message}; generated proposal with deterministic fallback instead.`
      ),
      { headers: rateHeaders }
    );
  }
}
