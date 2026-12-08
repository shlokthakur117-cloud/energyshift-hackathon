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

interface BucketEntry {
  timestamps: number[];
  lastSeen: number;
}

const DEFAULT_LIMIT = 25;
const DEFAULT_WINDOW_MS = 60_000;
const MAX_BUCKETS = 2_000;

const buckets = new Map<string, BucketEntry>();

export function getClientIdentifier(request: Request): string {
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const firstIp = forwardedFor.split(',')[0]?.trim();
    if (firstIp) return firstIp.slice(0, 64);
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);
  return 'local-client';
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
 * In-memory per-IP sliding window rate limiter suitable for single-instance or
 * low-volume hackathon API routes without external paid dependencies.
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
    buckets.set(bucketKey, { timestamps: recent, lastSeen: now });
    return {
      allowed: false,
      limit,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }

  recent.push(now);
  buckets.set(bucketKey, { timestamps: recent, lastSeen: now });
  pruneOldBuckets(now, windowMs);

  return {
    allowed: true,
    limit,
    remaining: Math.max(0, limit - recent.length),
    retryAfterSeconds: 0,
  };
}

export function resetRateLimitStore(): void {
  buckets.clear();
}
