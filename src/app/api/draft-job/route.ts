import { NextResponse } from 'next/server';
import {
  parseDraftJobDeterministic,
  validateModelJobDraft,
} from '@/lib/draftParser';
import {
  createGeminiClient,
  formatSafeGeminiErrorReason,
  type GeminiStructuredInteractionResult,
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
import { validateJobInput } from '@/lib/scheduler';
import type { DraftJobResponse } from '@/types/energyshift';

export async function POST(
  request: Request
): Promise<NextResponse<DraftJobResponse>> {
  const clientIp = getClientIdentifier(request);
  const rate = checkRateLimit('draft-job', clientIp, {
    limit: 25,
    windowMs: 60_000,
  });
  const rateHeaders = buildRateLimitHeaders(rate);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: `Too many draft requests from this client. Please retry in ${rate.retryAfterSeconds}s.`,
      },
      {
        status: 429,
        headers: rateHeaders,
      }
    );
  }

  const bodyRead = await readBoundedJsonBody(request, 16_000);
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
  if (!prompt || prompt.length > 1000) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: 'Please enter a job description between 1 and 1000 characters.',
      },
      { status: 400, headers: rateHeaders }
    );
  }

  const rawHorizon = bodyRead.data.horizonSlots;
  if (
    rawHorizon !== undefined &&
    (typeof rawHorizon !== 'number' ||
      !Number.isInteger(rawHorizon) ||
      rawHorizon < 1 ||
      rawHorizon > 168)
  ) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: 'Invalid horizonSlots; expected an integer between 1 and 168.',
      },
      { status: 400, headers: rateHeaders }
    );
  }
  const horizonSlots = typeof rawHorizon === 'number' ? rawHorizon : 24;

  const rawSlotMinutes = bodyRead.data.slotMinutes;
  if (
    rawSlotMinutes !== undefined &&
    (typeof rawSlotMinutes !== 'number' ||
      !Number.isInteger(rawSlotMinutes) ||
      rawSlotMinutes < 1 ||
      rawSlotMinutes > 1440)
  ) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: 'Invalid slotMinutes; expected an integer between 1 and 1440.',
      },
      { status: 400, headers: rateHeaders }
    );
  }
  const slotMinutes = typeof rawSlotMinutes === 'number' ? rawSlotMinutes : 60;

  const rawStartHour = bodyRead.data.startHourOfDay;
  if (
    rawStartHour !== undefined &&
    (typeof rawStartHour !== 'number' ||
      !Number.isFinite(rawStartHour) ||
      rawStartHour < 0 ||
      rawStartHour >= 24)
  ) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: 'Invalid startHourOfDay; expected a finite number in [0, 24).',
      },
      { status: 400, headers: rateHeaders }
    );
  }
  const startHourOfDay = typeof rawStartHour === 'number' ? rawStartHour : 0;

  const timing = { slotMinutes, startHourOfDay };

  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    const fallback = parseDraftJobDeterministic(prompt, horizonSlots, timing);
    return NextResponse.json(
      {
        ok: true,
        source: 'deterministic-fallback',
        draft: fallback.draft,
        reasoning: fallback.reasoning,
        warnings: [
          'GEMINI_API_KEY is not configured; used deterministic fallback parser.',
          ...fallback.warnings,
        ],
      },
      { headers: rateHeaders }
    );
  }

  let interactionResult: GeminiStructuredInteractionResult;
  try {
    const client = createGeminiClient(apiKey);
    const startHourStr = `${String(Math.floor(startHourOfDay)).padStart(2, '0')}:${String(Math.round((startHourOfDay % 1) * 60)).padStart(2, '0')}`;
    interactionResult = await runBoundedGeminiJsonInteraction(client, {
      systemInstruction: [
        'You convert a production supervisor job note into a structured EnergyShift single-machine job draft.',
        `The planning horizon has ${horizonSlots} discrete slots indexed 0 to ${horizonSlots - 1}, with slotMinutes=${slotMinutes} minutes per slot starting at startHourOfDay=${startHourOfDay} (${startHourStr}).`,
        'Map clock times to slot indices via slot = (clockMinutes - startHourOfDay * 60) / slotMinutes (wrapping +24h only when a post-midnight clock falls within the horizon); dueTime is an exclusive end-slot boundary.',
        'Never clamp invalid/out-of-horizon values; never claim the job is scheduled or approved; you only draft input parameters for supervisor review.',
        'Return strictly JSON matching the provided schema.',
      ].join(' '),
      input: prompt,
      schema: {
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
          reasoning: { type: 'string' },
        },
        required: [
          'id',
          'name',
          'duration',
          'energyPerSlot',
          'earliestStart',
          'dueTime',
          'reasoning',
        ],
        additionalProperties: false,
      },
    });
  } catch (err) {
    const fallback = parseDraftJobDeterministic(prompt, horizonSlots, timing);
    const safeReason = formatSafeGeminiErrorReason(err);
    return NextResponse.json(
      {
        ok: true,
        source: 'deterministic-fallback',
        draft: fallback.draft,
        reasoning: fallback.reasoning,
        warnings: [
          redactSensitiveText(
            `Gemini API fallback triggered (${safeReason.message}); parsed deterministically instead.`
          ),
          ...fallback.warnings,
        ],
      },
      { headers: rateHeaders }
    );
  }

  const { outputText, modelUsed, retriedTransient } = interactionResult;
  const validated = validateModelJobDraft(outputText, horizonSlots);
  if (!validated.ok) {
    return NextResponse.json(
      {
        ok: false,
        source: 'gemini',
        modelUsed,
        error: redactSensitiveText(validated.error),
      },
      { headers: rateHeaders }
    );
  }

  const schedulerIssues = validateJobInput(validated.draft, horizonSlots);
  if (schedulerIssues.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        source: 'gemini',
        modelUsed,
        error: redactSensitiveText(
          schedulerIssues.map((issue) => issue.message).join(' ')
        ),
      },
      { headers: rateHeaders }
    );
  }

  const warnings = retriedTransient
    ? [
        `Primary model hit a transient capacity error; completed via single bounded retry on ${modelUsed}.`,
        ...validated.warnings,
      ]
    : validated.warnings;

  return NextResponse.json(
    {
      ok: true,
      source: 'gemini',
      modelUsed,
      draft: validated.draft,
      reasoning:
        validated.reasoning ??
        `Draft extracted by ${modelUsed}. Confirm fields before adding.`,
      warnings,
    },
    { headers: rateHeaders }
  );
}
