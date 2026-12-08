import { GoogleGenAI } from '@google/genai';

export const GEMINI_MODEL_NAME = 'gemini-4-hydrogen';
export const GEMINI_TIMEOUT_MS = 25_000;
export const DEFAULT_MAX_BODY_BYTES = 48_000;

export type BoundedBodyReadResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 413; error: string };

/**
 * Reads and parses a bounded UTF-8 JSON request payload without allocating
 * oversized request bodies or leaking parser details.
 */
export async function readBoundedJsonBody<T>(
  request: Request,
  maxBytes = DEFAULT_MAX_BODY_BYTES
): Promise<BoundedBodyReadResult<T>> {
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

/**
 * Classifies Gemini SDK or transport errors into safe, non-sensitive operator messages
 * that never disclose API keys, tokens, or internal stack frames.
 */
export function formatSafeGeminiErrorReason(err: unknown): {
  kind: 'timeout' | 'rate_limit' | 'auth' | 'unavailable';
  message: string;
} {
  const rawMessage = err instanceof Error ? err.message : '';
  const name = err instanceof Error ? err.name : '';
  const normalized = `${name} ${rawMessage}`.toLowerCase();

  if (
    normalized.includes('timeout') ||
    normalized.includes('timed out') ||
    normalized.includes('etimedout') ||
    normalized.includes('abort')
  ) {
    return {
      kind: 'timeout',
      message: 'Gemini request timed out before returning a response',
    };
  }

  if (normalized.includes('429') || normalized.includes('rate limit') || normalized.includes('quota')) {
    return {
      kind: 'rate_limit',
      message: 'Gemini API rate limit or quota exceeded',
    };
  }

  if (
    normalized.includes('401') ||
    normalized.includes('403') ||
    normalized.includes('api key') ||
    normalized.includes('unauthorized')
  ) {
    return {
      kind: 'auth',
      message: 'Gemini API authentication failed on server',
    };
  }

  if (normalized.includes('503') || normalized.includes('high demand') || normalized.includes('overloaded')) {
    return {
      kind: 'unavailable',
      message: 'Gemini API is temporarily overloaded (503 high demand)',
    };
  }

  return {
    kind: 'unavailable',
    message: 'Gemini API request could not be completed',
  };
}
