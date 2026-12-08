import { NextResponse } from 'next/server';
import {
  COPILOT_MAX_PROMPT_LENGTH,
  allowsLockedJobModification,
  detectUnsupportedCopilotRequest,
  parseAndValidateModelCopilotJson,
  parseScenarioPatchDeterministic,
} from '@/lib/copilot';
import {
  GEMINI_MODEL_NAME,
  GEMINI_TIMEOUT_MS,
  createGeminiClient,
  formatSafeGeminiErrorReason,
  getConfiguredGeminiApiKey,
  readBoundedJsonBody,
} from '@/lib/geminiServer';
import { checkRateLimit, getClientIdentifier } from '@/lib/rateLimit';
import { formatSlotRange } from '@/lib/scheduler';
import type { CopilotResponse, ScenarioData } from '@/types/energyshift';

interface CopilotRequestBody {
  prompt?: unknown;
  scenario?: unknown;
}

const MAX_JOBS_IN_CONTEXT = 100;
const MAX_HORIZON_IN_CONTEXT = 168;

function isScenarioPayloadValid(candidate: unknown): candidate is ScenarioData {
  if (candidate === null || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return false;
  }
  const s = candidate as Partial<ScenarioData>;
  if (!s.machine || typeof s.machine !== 'object') return false;
  if (
    !Number.isInteger(s.machine.horizonSlots) ||
    s.machine.horizonSlots < 1 ||
    s.machine.horizonSlots > MAX_HORIZON_IN_CONTEXT
  ) {
    return false;
  }
  if (!Array.isArray(s.jobs) || s.jobs.length > MAX_JOBS_IN_CONTEXT) {
    return false;
  }
  if (!Array.isArray(s.tariffs) || s.tariffs.length !== s.machine.horizonSlots) {
    return false;
  }
  return true;
}

function serializeCompactScenarioContext(scenario: ScenarioData): string {
  const compact = {
    horizonSlots: scenario.machine.horizonSlots,
    slotMinutes: scenario.machine.slotMinutes,
    startHourOfDay: scenario.machine.startHourOfDay,
    horizonClockRange: formatSlotRange(0, scenario.machine.horizonSlots, scenario.machine),
    currencySymbol: scenario.machine.currencySymbol,
    workingWindows: scenario.machine.workingWindows.map((w) => ({
      label: w.label.slice(0, 60),
      startSlot: w.startSlot,
      endSlot: w.endSlot,
    })),
    downtimeWindows: scenario.machine.downtimeWindows.map((d) => ({
      reason: d.reason.slice(0, 60),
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
      name: j.name.slice(0, 80),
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

export async function POST(
  request: Request
): Promise<NextResponse<CopilotResponse>> {
  const clientIp = getClientIdentifier(request);
  const rate = checkRateLimit('copilot', clientIp, {
    limit: 25,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: `Too many copilot requests from this client. Please retry in ${rate.retryAfterSeconds}s.`,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(rate.retryAfterSeconds),
        },
      }
    );
  }

  const bodyRead = await readBoundedJsonBody<CopilotRequestBody>(request, 48_000);
  if (!bodyRead.ok) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: bodyRead.error,
      },
      { status: bodyRead.status }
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
      { status: 400 }
    );
  }

  if (!isScenarioPayloadValid(bodyRead.data.scenario)) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: 'Request must include a valid current scenario snapshot.',
      },
      { status: 400 }
    );
  }

  const scenario = bodyRead.data.scenario;

  const unsupportedEarly = detectUnsupportedCopilotRequest(prompt);
  if (unsupportedEarly) {
    return NextResponse.json({
      ok: false,
      source: 'deterministic-fallback',
      unsupported: true,
      error: unsupportedEarly,
    });
  }

  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    const fallback = parseScenarioPatchDeterministic(prompt, scenario);
    if (!fallback.ok) {
      return NextResponse.json(fallback);
    }
    return NextResponse.json({
      ok: true,
      source: 'deterministic-fallback',
      proposal: {
        ...fallback.proposal!,
        warnings: [
          'GEMINI_API_KEY is not configured; used deterministic copilot parser instead.',
          ...(fallback.proposal?.warnings ?? []),
        ],
      },
      warnings: [
        'GEMINI_API_KEY is not configured; used deterministic copilot parser instead.',
        ...(fallback.warnings ?? []),
      ],
    });
  }

  const pinnedJobsNote = scenario.jobs
    .filter((j) => (j.locked || j.started) && !allowsLockedJobModification(prompt, j))
    .map((j) => j.id);

  try {
    const client = createGeminiClient(apiKey);
    const horizon = scenario.machine.horizonSlots;
    const interaction = await client.interactions.create(
      {
        model: GEMINI_MODEL_NAME,
        store: false,
        system_instruction: [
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
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: COPILOT_RESPONSE_SCHEMA,
        },
      },
      { timeout_ms: GEMINI_TIMEOUT_MS, maxRetries: 0 }
    );

    const outputText = interaction.output_text;
    if (!outputText) {
      throw new Error('Empty model response');
    }

    const validated = parseAndValidateModelCopilotJson(
      outputText,
      scenario,
      prompt
    );
    if (!validated.ok) {
      return NextResponse.json({
        ok: false,
        source: 'gemini',
        unsupported: validated.unsupported,
        error: validated.error,
      });
    }

    return NextResponse.json({
      ok: true,
      source: 'gemini',
      proposal: validated.proposal,
      warnings: validated.proposal.warnings,
    });
  } catch (err) {
    const reason = formatSafeGeminiErrorReason(err);
    const fallback = parseScenarioPatchDeterministic(prompt, scenario);
    if (!fallback.ok) {
      return NextResponse.json({
        ok: false,
        source: 'deterministic-fallback',
        unsupported: fallback.unsupported,
        error: `${fallback.error} (Note: ${reason.message}; deterministic fallback was used.)`,
      });
    }

    const fallbackWarning = `${reason.message}; generated proposal with deterministic fallback instead.`;
    return NextResponse.json({
      ok: true,
      source: 'deterministic-fallback',
      proposal: {
        ...fallback.proposal!,
        warnings: [fallbackWarning, ...(fallback.proposal?.warnings ?? [])],
      },
      warnings: [fallbackWarning, ...(fallback.warnings ?? [])],
    });
  }
}
