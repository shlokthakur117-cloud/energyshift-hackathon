import { NextResponse } from 'next/server';
import { parseDraftJobDeterministic, sanitizeJobDraft } from '@/lib/draftParser';
import {
  GEMINI_MODEL_NAME,
  GEMINI_TIMEOUT_MS,
  createGeminiClient,
  formatSafeGeminiErrorReason,
  getConfiguredGeminiApiKey,
  readBoundedJsonBody,
} from '@/lib/geminiServer';
import { checkRateLimit, getClientIdentifier } from '@/lib/rateLimit';
import type { DraftJobResponse, JobInput } from '@/types/energyshift';

interface DraftJobRequestBody {
  prompt?: unknown;
  horizonSlots?: unknown;
}

interface GeminiJobSchemaOutput {
  id?: string;
  name?: string;
  duration?: number;
  energyPerSlot?: number;
  earliestStart?: number;
  dueTime?: number;
  locked?: boolean;
  started?: boolean;
  fixedStartSlot?: number | null;
  notes?: string;
  reasoning?: string;
}

export async function POST(
  request: Request
): Promise<NextResponse<DraftJobResponse>> {
  const clientIp = getClientIdentifier(request);
  const rate = checkRateLimit('draft-job', clientIp, {
    limit: 25,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: `Too many draft requests from this client. Please retry in ${rate.retryAfterSeconds}s.`,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(rate.retryAfterSeconds),
        },
      }
    );
  }

  const bodyRead = await readBoundedJsonBody<DraftJobRequestBody>(request, 16_000);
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
  if (!prompt || prompt.length > 1000) {
    return NextResponse.json(
      {
        ok: false,
        source: 'deterministic-fallback',
        error: 'Please enter a job description between 1 and 1000 characters.',
      },
      { status: 400 }
    );
  }

  const horizonRaw =
    typeof bodyRead.data.horizonSlots === 'number' ? bodyRead.data.horizonSlots : 24;
  const horizonSlots = Math.max(1, Math.min(168, Math.round(horizonRaw || 24)));

  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) {
    const fallback = parseDraftJobDeterministic(prompt, horizonSlots);
    return NextResponse.json({
      ok: true,
      source: 'deterministic-fallback',
      draft: fallback.draft,
      reasoning: fallback.reasoning,
      warnings: [
        'GEMINI_API_KEY is not configured; used deterministic fallback parser.',
        ...fallback.warnings,
      ],
    });
  }

  try {
    const client = createGeminiClient(apiKey);
    const interaction = await client.interactions.create(
      {
        model: GEMINI_MODEL_NAME,
        store: false,
        system_instruction: [
          'You convert a production supervisor job note into a structured EnergyShift single-machine job draft.',
          `The planning horizon has ${horizonSlots} discrete 1-hour slots indexed 0 to ${horizonSlots - 1}.`,
          'Clock times like "10:00" map to integer slot 10; "due by 22:00" means dueTime = 22 (exclusive completion boundary).',
          'Never claim the job is scheduled or approved; you only draft input parameters for supervisor review.',
          'Return strictly JSON matching the provided schema.',
        ].join(' '),
        input: prompt,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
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
        },
      },
      { timeout_ms: GEMINI_TIMEOUT_MS, maxRetries: 0 }
    );

    const outputText = interaction.output_text;
    if (!outputText) {
      throw new Error('Empty model response');
    }

    const parsed = JSON.parse(outputText) as GeminiJobSchemaOutput;
    const rawDraft: Partial<JobInput> = {
      id: parsed.id,
      name: parsed.name,
      duration: parsed.duration,
      energyPerSlot: parsed.energyPerSlot,
      earliestStart: parsed.earliestStart,
      dueTime: parsed.dueTime,
      locked: parsed.locked,
      started: parsed.started,
      fixedStartSlot: parsed.fixedStartSlot ?? null,
      notes: parsed.notes,
    };

    const sanitized = sanitizeJobDraft(rawDraft, horizonSlots);
    return NextResponse.json({
      ok: true,
      source: 'gemini',
      draft: sanitized.draft,
      reasoning:
        typeof parsed.reasoning === 'string' && parsed.reasoning.trim().length > 0
          ? parsed.reasoning.trim()
          : 'Draft extracted by Gemini 4 Hydrogen. Confirm fields before adding.',
      warnings: sanitized.warnings,
    });
  } catch (err) {
    const fallback = parseDraftJobDeterministic(prompt, horizonSlots);
    const safeReason = formatSafeGeminiErrorReason(err);
    return NextResponse.json({
      ok: true,
      source: 'deterministic-fallback',
      draft: fallback.draft,
      reasoning: fallback.reasoning,
      warnings: [
        `Gemini API fallback triggered (${safeReason.message}); parsed deterministically instead.`,
        ...fallback.warnings,
      ],
    });
  }
}
