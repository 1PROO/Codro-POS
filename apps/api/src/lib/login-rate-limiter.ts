export interface RateLimitConfig {
  usernameMaxAttempts: number;
  ipMaxAttempts: number;
  windowMs: number;
  lockoutBaseMs: number;
  lockoutMaxMs: number;
  maxEntries?: number;
  now?: () => number;
}

interface AttemptBucket {
  failures: number;
  windowStartMs: number;
  lockedUntilMs: number;
  lockoutCount: number;
  lastSeenMs: number;
}

export type RateLimitCheckResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; reason: 'ip' | 'username' };

export class LoginRateLimiter {
  private readonly buckets = new Map<string, AttemptBucket>();
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly config: RateLimitConfig;

  constructor(config: RateLimitConfig) {
    this.config = config;
    this.maxEntries = config.maxEntries ?? 10_000;
    this.now = config.now ?? (() => Date.now());
  }

  check(ip: string, username: string): RateLimitCheckResult {
    const currentMs = this.now();
    const ipResult = this.checkBucket(`ip:${ip}`, currentMs);
    if (!ipResult.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: ipResult.retryAfterSeconds,
        reason: 'ip',
      };
    }

    const userResult = this.checkBucket(`user:${username}`, currentMs);
    if (!userResult.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: userResult.retryAfterSeconds,
        reason: 'username',
      };
    }

    return { allowed: true };
  }

  recordFailure(ip: string, username: string): void {
    const currentMs = this.now();
    this.evictIfNeeded(currentMs);
    this.incrementBucket(`ip:${ip}`, this.config.ipMaxAttempts, currentMs);
    this.incrementBucket(
      `user:${username}`,
      this.config.usernameMaxAttempts,
      currentMs,
    );
  }

  recordSuccess(username: string): void {
    this.buckets.delete(`user:${username}`);
  }

  private checkBucket(
    key: string,
    currentMs: number,
  ): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const bucket = this.buckets.get(key);
    if (!bucket) return { allowed: true };

    if (bucket.lockedUntilMs > currentMs) {
      const remainingMs = bucket.lockedUntilMs - currentMs;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      };
    }

    return { allowed: true };
  }

  private incrementBucket(
    key: string,
    maxAttempts: number,
    currentMs: number,
  ): void {
    const existing = this.buckets.get(key);
    if (!existing) {
      const shouldLock = maxAttempts <= 1;
      this.buckets.set(key, {
        failures: shouldLock ? 0 : 1,
        windowStartMs: currentMs,
        lockedUntilMs: shouldLock ? currentMs + this.config.lockoutBaseMs : 0,
        lockoutCount: shouldLock ? 1 : 0,
        lastSeenMs: currentMs,
      });
      return;
    }

    existing.lastSeenMs = currentMs;

    if (existing.lockedUntilMs > currentMs) {
      return;
    }

    if (
      existing.lockedUntilMs === 0 &&
      currentMs - existing.windowStartMs > this.config.windowMs
    ) {
      existing.failures = 0;
      existing.windowStartMs = currentMs;
      existing.lockoutCount = 0;
    }

    existing.failures += 1;
    if (existing.failures >= maxAttempts) {
      existing.lockoutCount += 1;
      const exponent = Math.min(existing.lockoutCount - 1, 10);
      const lockoutMs = Math.min(
        this.config.lockoutBaseMs * 2 ** exponent,
        this.config.lockoutMaxMs,
      );
      existing.lockedUntilMs = currentMs + lockoutMs;
      existing.failures = 0;
      existing.windowStartMs = currentMs;
    }
  }

  private evictIfNeeded(currentMs: number): void {
    if (this.buckets.size < this.maxEntries) return;

    for (const [key, bucket] of this.buckets.entries()) {
      const expiredLock =
        bucket.lockedUntilMs > 0 && bucket.lockedUntilMs <= currentMs;
      const staleWindow =
        currentMs - bucket.lastSeenMs > this.config.windowMs * 2;
      if (expiredLock && staleWindow) {
        this.buckets.delete(key);
      } else if (bucket.lockedUntilMs === 0 && staleWindow) {
        this.buckets.delete(key);
      }
    }

    while (this.buckets.size >= this.maxEntries) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey === undefined) break;
      this.buckets.delete(firstKey);
    }
  }
}
