import { GoogleGenAI } from '@google/genai';

export const GEMINI_MODEL_NAME = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_MODEL_NAME = 'gemini-3.5-flash-lite';
export const GEMINI_ATTEMPT_TIMEOUT_MS = 12_000;
export const GEMINI_RETRY_BACKOFF_MS = 300;
export const DEFAULT_MAX_BODY_BYTES = 48_000;

export type BoundedBodyReadResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 413 | 415; error: string };

/**
 * Reads and parses a bounded UTF-8 JSON request payload without allocating
 * oversized request bodies or leaking parser details.
 */
export async function readBoundedJsonBody<T>(
  request: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES
): Promise<BoundedBodyReadResult<T>> {
  const contentType = request.headers.get('content-type');
  if (
    contentType &&
    !contentType.toLowerCase().includes('application/json') &&
    !contentType.toLowerCase().includes('text/plain')
  ) {
    return {
      ok: false,
      status: 415,
      error: 'Unsupported Content-Type. Expected application/json.',
    };
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, status: 400, error: 'Unable to read request body.' };
  }

  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: `Request payload exceeds the ${Math.round(maxBytes / 1024)} KB limit.`,
    };
  }

  if (!rawText.trim()) {
    return { ok: false, status: 400, error: 'Request body must not be empty.' };
  }

  try {
    const parsed = JSON.parse(rawText) as T;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'JSON request body must be an object.' };
    }
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON request body.' };
  }
}

export function getConfiguredGeminiApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

export function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey });
}

export interface SafeGeminiErrorInfo {
  kind: 'timeout' | 'rate_limit' | 'auth' | 'bad_request' | 'unavailable';
  transient: boolean;
  message: string;
}

class PreclassifiedGeminiError extends Error {
  readonly safeInfo: SafeGeminiErrorInfo;

  constructor(safeInfo: SafeGeminiErrorInfo) {
    super(safeInfo.message);
    this.name = 'PreclassifiedGeminiError';
    this.safeInfo = safeInfo;
  }
}

/**
 * Classifies Gemini SDK/HTTP errors into safe operator messages without exposing
 * secrets or stack frames, and determines whether a single bounded retry is safe.
 * Non-transient auth/permission/schema/unsupported-model errors are never retried.
 */
export function formatSafeGeminiErrorReason(err: unknown): SafeGeminiErrorInfo {
  if (err instanceof PreclassifiedGeminiError) {
    return err.safeInfo;
  }

  const rawMessage = err instanceof Error ? err.message : '';
  const name = err instanceof Error ? err.name : '';
  const status =
    typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : null;
  const normalized = `${name} ${rawMessage}`.toLowerCase();

  if (
    status === 401 ||
    status === 403 ||
    normalized.includes('401') ||
    normalized.includes('403') ||
    normalized.includes('api key') ||
    normalized.includes('permission') ||
    normalized.includes('unauthorized')
  ) {
    return {
      kind: 'auth',
      transient: false,
      message: 'Gemini API authentication failed on server',
    };
  }

  if (
    status === 400 ||
    status === 404 ||
    normalized.includes('400') ||
    normalized.includes('404') ||
    normalized.includes('invalid_argument') ||
    normalized.includes('schema') ||
    normalized.includes('unsupported') ||
    normalized.includes('not found') ||
    normalized.includes('empty model response')
  ) {
    return {
      kind: 'bad_request',
      transient: false,
      message: 'Gemini rejected the request or returned an empty response',
    };
  }

  if (
    normalized.includes('timeout') ||
    normalized.includes('timed out') ||
    normalized.includes('etimedout') ||
    normalized.includes('abort')
  ) {
    return {
      kind: 'timeout',
      transient: true,
      message: 'Gemini request timed out before returning a response',
    };
  }

  if (
    status === 429 ||
    normalized.includes('429') ||
    normalized.includes('rate limit') ||
    normalized.includes('quota')
  ) {
    return {
      kind: 'rate_limit',
      transient: true,
      message: 'Gemini API rate limit or quota exceeded',
    };
  }

  if (
    status === 503 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    normalized.includes('503') ||
    normalized.includes('high demand') ||
    normalized.includes('overloaded') ||
    normalized.includes('service unavailable') ||
    normalized.includes('econnreset')
  ) {
    return {
      kind: 'unavailable',
      transient: true,
      message: 'Gemini API is temporarily overloaded (503 high demand)',
    };
  }

  return {
    kind: 'unavailable',
    transient: false,
    message: 'Gemini API request could not be completed',
  };
}

export interface GeminiStructuredInteractionResult {
  outputText: string;
  modelUsed: string;
  retriedTransient: boolean;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a single bounded structured-output interaction on `gemini-4-hydrogen`
 * (`thinking_level: "low"`), retrying AT MOST ONCE after short backoff onto
 * `gemini-3.5-flash-lite` (`thinking_level: "minimal"`) only on transient errors.
 */
export async function runBoundedGeminiJsonInteraction(
  client: GoogleGenAI,
  params: {
    systemInstruction: string;
    input: string;
    schema: Record<string, unknown>;
    backoffMs?: number;
    timeoutMs?: number;
  }
): Promise<GeminiStructuredInteractionResult> {
  const timeoutMs = params.timeoutMs ?? GEMINI_ATTEMPT_TIMEOUT_MS;
  const backoffMs = params.backoffMs ?? GEMINI_RETRY_BACKOFF_MS;

  try {
    const primary = await client.interactions.create(
      {
        model: GEMINI_MODEL_NAME,
        store: false,
        system_instruction: params.systemInstruction,
        input: params.input,
        generation_config: {
          thinking_level: 'low',
          max_output_tokens: 1024,
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: params.schema,
        },
      },
      { timeout_ms: timeoutMs, maxRetries: 0 }
    );

    const outputText = primary.output_text;
    if (!outputText) {
      throw new Error('Empty model response');
    }

    return {
      outputText,
      modelUsed: GEMINI_MODEL_NAME,
      retriedTransient: false,
    };
  } catch (primaryErr) {
    const classified = formatSafeGeminiErrorReason(primaryErr);
    if (!classified.transient) {
      throw primaryErr;
    }

    if (backoffMs > 0) {
      await sleepMs(backoffMs);
    }

    try {
      const secondary = await client.interactions.create(
        {
          model: GEMINI_FALLBACK_MODEL_NAME,
          store: false,
          system_instruction: params.systemInstruction,
          input: params.input,
          generation_config: {
            thinking_level: 'minimal',
            max_output_tokens: 1024,
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: params.schema,
          },
        },
        { timeout_ms: timeoutMs, maxRetries: 0 }
      );

      const retryText = secondary?.output_text;
      if (!retryText) {
        throw new Error('Empty model response');
      }

      return {
        outputText: retryText,
        modelUsed: GEMINI_FALLBACK_MODEL_NAME,
        retriedTransient: true,
      };
    } catch (retryErr) {
      const secondaryInfo = formatSafeGeminiErrorReason(retryErr);
      throw new PreclassifiedGeminiError({
        kind: classified.kind,
        transient: secondaryInfo.transient,
        message: `${classified.message} (bounded retry on ${GEMINI_FALLBACK_MODEL_NAME}: ${secondaryInfo.message})`,
      });
    }
  }
}
