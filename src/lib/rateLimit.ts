export interface RateLimitOptions {
  limit?: number;
  windowMs?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

const DEFAULT_LIMIT = 25;
const DEFAULT_WINDOW_MS = 60_000;
const MAX_BUCKETS = 2_000;

interface BucketEntry {
  timestamps: number[];
  lastSeen: number;
}

const buckets = new Map<string, BucketEntry>();

/**
 * Extracts a sanitized best-effort client identifier from proxy headers.
 * Note: Client-supplied `x-forwarded-for` values are not cryptographically
 * authenticated; rely on edge/platform WAF rules for strict IP enforcement.
 */
export function getClientIdentifier(request: Request): string {
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const firstIp = forwardedFor.split(',')[0]?.trim();
    if (firstIp) {
      return firstIp.replace(/[^a-zA-Z0-9.:_-]/g, '').slice(0, 64) || 'local-client';
    }
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) {
    return realIp.replace(/[^a-zA-Z0-9.:_-]/g, '').slice(0, 64) || 'local-client';
  }
  return 'local-client';
}

function setBucketLru(bucketKey: string, entry: BucketEntry): void {
  buckets.delete(bucketKey);
  buckets.set(bucketKey, entry);
}

function pruneOldBuckets(now: number, windowMs: number): void {
  if (buckets.size <= MAX_BUCKETS) return;
  for (const [key, entry] of buckets.entries()) {
    if (now - entry.lastSeen > windowMs) {
      buckets.delete(key);
    }
  }
  while (buckets.size > MAX_BUCKETS) {
    const oldestKey = buckets.keys().next().value;
    if (!oldestKey) break;
    buckets.delete(oldestKey);
  }
}

/**
 * Best-effort in-memory per-IP sliding-window rate limiter.
 *
 * Deployment limitation on Vercel serverless: because each cold start or warm
 * serverless isolate maintains independent process memory, this limiter only
 * bounds burst traffic hitting the same warm isolate and is NOT durable or
 * global across concurrent serverless instances. Use an external store (e.g.,
 * Upstash Redis) or Vercel WAF rate limiting for strict cross-instance quotas.
 */
export function checkRateLimit(
  namespace: string,
  clientKey: string,
  options?: RateLimitOptions
): RateLimitDecision {
  const limit = Math.max(1, Math.round(options?.limit ?? DEFAULT_LIMIT));
  const windowMs = Math.max(1_000, Math.round(options?.windowMs ?? DEFAULT_WINDOW_MS));
  const now = Date.now();
  const cutoff = now - windowMs;
  const bucketKey = `${namespace}:${clientKey}`;

  const existing = buckets.get(bucketKey);
  const recent = existing
    ? existing.timestamps.filter((ts) => ts > cutoff)
    : [];

  if (recent.length >= limit) {
    const oldestInWindow = recent[0] ?? now;
    const retryAfterMs = Math.max(1_000, oldestInWindow + windowMs - now);
    setBucketLru(bucketKey, { timestamps: recent, lastSeen: now });
    return {
      allowed: false,
      limit,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  recent.push(now);
  setBucketLru(bucketKey, { timestamps: recent, lastSeen: now });
  pruneOldBuckets(now, windowMs);

  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - recent.length),
    retryAfterSeconds: 0,
  };
}

export function buildRateLimitHeaders(
  decision: RateLimitDecision
): Record<string, string> {
  return {
    'X-RateLimit-Limit': String(decision.limit),
    'X-RateLimit-Remaining': String(decision.remaining),
    'X-RateLimit-Policy': 'in-memory-per-isolate; not-global',
    ...(decision.allowed ? {} : { 'Retry-After': String(decision.retryAfterSeconds) }),
  };
}

export function resetRateLimitStore(): void {
  buckets.clear();
}
