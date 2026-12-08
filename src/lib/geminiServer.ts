import { GoogleGenAI } from '@google/genai';

export const GEMINI_MODEL_NAME = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_MODEL_NAME = 'gemini-3.5-flash-lite';
export const GEMINI_ATTEMPT_TIMEOUT_MS = 12_000;
export const GEMINI_RETRY_BACKOFF_MS = 300;
export const DEFAULT_MAX_BODY_BYTES = 48_000;

export type BoundedBodyReadResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: 400 | 413 | 415; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Redacts Google API keys (`AIza...`), bearer tokens, query key params,
 * configured server secrets, and stack-trace frames from text before logging or display.
 */
export function redactSensitiveText(text: string): string {
  let sanitized = text
    .replace(/\r?\n\s+at\s+[^\r\n]*/g, '')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_API_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(
      /([?&](?:key|api_key|token|access_token)=)(?!\[REDACTED)[^&\s]+/gi,
      '$1[REDACTED]'
    )
    .replace(
      /((?:x-goog-api-key|authorization)\s*[:=]\s*)(?!\[REDACTED)[^\s,;]+/gi,
      '$1[REDACTED]'
    );

  const configuredKey = getConfiguredGeminiApiKey();
  if (configuredKey && configuredKey.length >= 6) {
    sanitized = sanitized.split(configuredKey).join('[REDACTED_API_KEY]');
  }

  return sanitized;
}

async function readBoundedTextStream(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413; error: string }> {
  const declaredLengthHeader = request.headers.get('content-length');
  if (declaredLengthHeader) {
    const declaredBytes = Number(declaredLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Request payload exceeds the ${Math.round(maxBytes / 1024)} KB limit.`,
      };
    }
  }

  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            status: 413,
            error: `Request payload exceeds the ${Math.round(maxBytes / 1024)} KB limit.`,
          };
        }
        chunks.push(value);
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { ok: true, text: new TextDecoder('utf-8').decode(combined) };
    } catch {
      return { ok: false, status: 400, error: 'Unable to read request body.' };
    }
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

  return { ok: true, text: rawText };
}

/**
 * Reads and parses a bounded UTF-8 JSON request payload without allocating
 * oversized request bodies or leaking parser details.
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES
): Promise<BoundedBodyReadResult> {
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

  const readResult = await readBoundedTextStream(request, maxBytes);
  if (!readResult.ok) {
    return readResult;
  }

  if (!readResult.text.trim()) {
    return { ok: false, status: 400, error: 'Request body must not be empty.' };
  }

  try {
    const parsed: unknown = JSON.parse(readResult.text);
    if (!isPlainObject(parsed)) {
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

function extractHttpStatus(err: unknown): number | null {
  if (!isPlainObject(err)) return null;
  if (typeof err.status === 'number' && Number.isFinite(err.status)) {
    return err.status;
  }
  if (typeof err.statusCode === 'number' && Number.isFinite(err.statusCode)) {
    return err.statusCode;
  }
  return null;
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

  const rawMessage = err instanceof Error ? redactSensitiveText(err.message) : '';
  const name = err instanceof Error ? err.name : '';
  const status = extractHttpStatus(err);
  const normalized = `${name} ${rawMessage}`.toLowerCase();

  if (status === 401 || status === 403) {
    return {
      kind: 'auth',
      transient: false,
      message: 'Gemini API authentication failed on server',
    };
  }

  if (status === 429) {
    return {
      kind: 'rate_limit',
      transient: true,
      message: 'Gemini API rate limit or quota exceeded',
    };
  }

  if (status === 503 || status === 500 || status === 502 || status === 504) {
    return {
      kind: 'unavailable',
      transient: true,
      message: `Gemini API is temporarily overloaded (${status} high demand)`,
    };
  }

  if (status === 400 || status === 404) {
    return {
      kind: 'bad_request',
      transient: false,
      message: 'Gemini rejected the request or returned an empty response',
    };
  }

  if (
    /\b40[13]\b/.test(normalized) ||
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
    /\b429\b/.test(normalized) ||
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
    /\b50[0234]\b/.test(normalized) ||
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

  if (
    /\b40[04]\b/.test(normalized) ||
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

async function executeSingleGeminiInteraction(
  client: GoogleGenAI,
  params: {
    model: string;
    thinkingLevel: 'low' | 'minimal';
    systemInstruction: string;
    input: string;
    schema: Record<string, unknown>;
    timeoutMs: number;
  }
): Promise<string> {
  const response = await client.interactions.create(
    {
      model: params.model,
      store: false,
      system_instruction: params.systemInstruction,
      input: params.input,
      generation_config: {
        thinking_level: params.thinkingLevel,
        max_output_tokens: 1024,
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: params.schema,
      },
    },
    { timeout_ms: params.timeoutMs, retries: { strategy: 'none' } }
  );

  const outputText = response?.output_text;
  if (!outputText) {
    throw new Error('Empty model response');
  }
  return outputText;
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
    const outputText = await executeSingleGeminiInteraction(client, {
      model: GEMINI_MODEL_NAME,
      thinkingLevel: 'low',
      systemInstruction: params.systemInstruction,
      input: params.input,
      schema: params.schema,
      timeoutMs,
    });

    return {
      outputText,
      modelUsed: GEMINI_MODEL_NAME,
      retriedTransient: false,
    };
  } catch (primaryErr) {
    const classified = formatSafeGeminiErrorReason(primaryErr);
    if (!classified.transient) {
      throw new PreclassifiedGeminiError(classified);
    }

    if (backoffMs > 0) {
      await sleepMs(backoffMs);
    }

    try {
      const retryText = await executeSingleGeminiInteraction(client, {
        model: GEMINI_FALLBACK_MODEL_NAME,
        thinkingLevel: 'minimal',
        systemInstruction: params.systemInstruction,
        input: params.input,
        schema: params.schema,
        timeoutMs,
      });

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
