type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

/**
 * Sliding-window attempt counter.
 *
 * In-process only: each Node instance keeps its own map, so it does not
 * coordinate across a serverless or multi-instance deployment. It is a
 * second line of defence behind the database-level limits.
 */
export function tooManyAttempts(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const existing = buckets.get(key);
  if (!existing || existing.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  existing.count += 1;
  return existing.count > limit;
}

/** Clears the counter for a key, e.g. after a successful sign-in. */
export function clearAttempts(key: string) {
  buckets.delete(key);
}

/** Test hook: drops every bucket. */
export function resetAllAttempts() {
  buckets.clear();
}

/** Test hook: current count for a key, 0 when absent or expired. */
export function attemptCount(key: string) {
  const existing = buckets.get(key);
  if (!existing || existing.resetAt < Date.now()) return 0;
  return existing.count;
}
