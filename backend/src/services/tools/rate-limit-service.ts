import { ToolError } from './errors';
import { db } from '../../db/client';

export interface RateLimitCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
}

export interface RateLimitProvider {
  checkRateLimit(identifier: string, limit: number, windowMs: number): Promise<RateLimitCheckResult>;
}

export class MemoryRateLimitProvider implements RateLimitProvider {
  private readonly store = new Map<string, { count: number; resetAt: number }>();

  public async checkRateLimit(
    identifier: string,
    limit: number,
    windowMs: number
  ): Promise<RateLimitCheckResult> {
    const now = Date.now();
    const record = this.store.get(identifier);

    if (!record || now > record.resetAt) {
      const resetAt = now + windowMs;
      this.store.set(identifier, { count: 1, resetAt });
      return {
        allowed: true,
        limit,
        remaining: limit - 1,
        resetMs: windowMs,
      };
    }

    if (record.count >= limit) {
      return {
        allowed: false,
        limit,
        remaining: 0,
        resetMs: Math.max(0, record.resetAt - now),
      };
    }

    record.count += 1;
    return {
      allowed: true,
      limit,
      remaining: limit - record.count,
      resetMs: Math.max(0, record.resetAt - now),
    };
  }
}

/**
 * Atomic MongoDB-backed rate limiter for multi-instance serverless safety.
 * Uses findAndModify on `rate_limits` collection without requiring schema migrations.
 */
export class MongoRateLimitProvider implements RateLimitProvider {
  private readonly fallback = new MemoryRateLimitProvider();

  public async checkRateLimit(
    identifier: string,
    limit: number,
    windowMs: number
  ): Promise<RateLimitCheckResult> {
    try {
      const now = new Date();
      const nowMs = now.getTime();
      const nextReset = new Date(nowMs + windowMs);

      // Try incrementing an active non-expired window first
      const incRes: any = await db.$runCommandRaw({
        findAndModify: 'rate_limits',
        query: { _id: identifier, resetAt: { $gt: now } },
        update: { $inc: { count: 1 } },
        new: true,
        maxTimeMS: 3000,
      });

      if (incRes?.value) {
        const count = Number(incRes.value.count || 1);
        const resetAtMs = new Date(incRes.value.resetAt).getTime();
        const resetMs = Math.max(0, resetAtMs - nowMs);
        if (count > limit) {
          return { allowed: false, limit, remaining: 0, resetMs };
        }
        return { allowed: true, limit, remaining: Math.max(0, limit - count), resetMs };
      }

      // Window missing or expired: reset/insert atomically
      try {
        const resetRes: any = await db.$runCommandRaw({
          findAndModify: 'rate_limits',
          query: { _id: identifier, resetAt: { $lte: now } },
          update: { $set: { count: 1, resetAt: nextReset } },
          upsert: true,
          new: true,
          maxTimeMS: 3000,
        });

        const count = Number(resetRes?.value?.count || 1);
        const resetAtMs = resetRes?.value?.resetAt
          ? new Date(resetRes.value.resetAt).getTime()
          : nextReset.getTime();
        const resetMs = Math.max(0, resetAtMs - nowMs);

        return {
          allowed: count <= limit,
          limit,
          remaining: Math.max(0, limit - count),
          resetMs,
        };
      } catch (upsertErr: any) {
        // Handle rare concurrent upsert collision by falling back to $inc retry once
        if (upsertErr?.code === 11000 || String(upsertErr?.message || '').includes('11000')) {
          const retryRes: any = await db.$runCommandRaw({
            findAndModify: 'rate_limits',
            query: { _id: identifier },
            update: { $inc: { count: 1 } },
            new: true,
            maxTimeMS: 3000,
          });
          const count = Number(retryRes?.value?.count || 1);
          const resetAtMs = retryRes?.value?.resetAt
            ? new Date(retryRes.value.resetAt).getTime()
            : nextReset.getTime();
          const resetMs = Math.max(0, resetAtMs - nowMs);
          return {
            allowed: count <= limit,
            limit,
            remaining: Math.max(0, limit - count),
            resetMs,
          };
        }
        throw upsertErr;
      }
    } catch {
      // If DB is offline (e.g. unit tests without MongoDB), degrade cleanly in dev/test
      if (process.env.NODE_ENV === 'production') {
        throw new ToolError('RATE_LIMITED', 'Rate limiter temporarily unavailable. Please try again shortly.');
      }
      return this.fallback.checkRateLimit(identifier, limit, windowMs);
    }
  }
}

export class RateLimitService {
  private static provider: RateLimitProvider | null = null;

  private static getDefaultProvider(): RateLimitProvider {
    if (process.env.NODE_ENV === 'test') {
      return new MemoryRateLimitProvider();
    }
    return new MongoRateLimitProvider();
  }

  private static resolveProvider(): RateLimitProvider {
    if (!this.provider) {
      this.provider = this.getDefaultProvider();
    }
    return this.provider;
  }

  public static setProvider(provider: RateLimitProvider): void {
    this.provider = provider;
  }

  public static reset(): void {
    this.provider = new MemoryRateLimitProvider();
  }

  public static extractClientIp(request: Request): string {
    const xff = request.headers.get('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first;
    }
    const realIp = request.headers.get('x-real-ip')?.trim();
    return realIp || 'unknown';
  }

  /**
   * General purpose rate limit enforcement across auth, password reset, and resume upload routes.
   */
  public static async enforceLimit(
    scope: string,
    identifier: string,
    limit: number,
    windowMs: number
  ): Promise<RateLimitCheckResult> {
    const result = await this.resolveProvider().checkRateLimit(
      `${scope}:${identifier}`,
      limit,
      windowMs
    );

    if (!result.allowed) {
      const retrySec = Math.max(1, Math.ceil(result.resetMs / 1000));
      const err = new ToolError(
        'RATE_LIMITED',
        `Too many requests. Please try again in ${retrySec}s.`
      ) as ToolError & { resetMs?: number };
      err.resetMs = result.resetMs;
      throw err;
    }

    return result;
  }

  /**
   * Enforces conversion rate limits.
   * Authenticated: 5 requests / min
   * Guest: 3 requests / min
   */
  public static async enforceRateLimit(identifier: string, isAuthenticated: boolean): Promise<RateLimitCheckResult> {
    const limit = isAuthenticated ? 5 : 3;
    const windowMs = 60 * 1000; // 1 minute window

    const result = await this.resolveProvider().checkRateLimit(`tools:conversion:${identifier}`, limit, windowMs);

    if (!result.allowed) {
      throw new ToolError('RATE_LIMITED');
    }

    return result;
  }
}
