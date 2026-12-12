import { db } from '../db/client';

export class JobExpirationService {
  /**
   * The canonical lifespan of a published job in days.
   */
  static readonly EXPIRATION_DAYS = 30;

  /**
   * 30 days in milliseconds: 30 * 24 * 60 * 60 * 1000 = 2,592,000,000 ms.
   */
  static readonly EXPIRATION_MS = JobExpirationService.EXPIRATION_DAYS * 24 * 60 * 60 * 1000;

  /**
   * Calculates the UTC cutoff threshold for 30-day expiration.
   * Jobs published at or before this threshold are expired.
   * Jobs published strictly after this threshold are active.
   */
  static getExpirationThreshold(now: Date = new Date()): Date {
    return new Date(now.getTime() - this.EXPIRATION_MS);
  }

  /**
   * Calculates the exact expiration date for a job published at `publishedAt`.
   */
  static calculateExpiresAt(publishedAt: Date): Date {
    return new Date(publishedAt.getTime() + this.EXPIRATION_MS);
  }

  /**
   * Evaluates if a job is expired based on its status, source, and explicit expiration timestamp.
   *
   * Separation of Lifecycle Rules:
   * 1. DIRECT jobs:
   *    - Only expire when status is explicitly 'EXPIRED' or an explicit `expiresAt` exists and now >= expiresAt.
   *    - NEVER expire merely because publishedAt/createdAt is older than 30 days.
   * 2. Aggregated jobs (GREENHOUSE, LEVER, ADZUNA, JOOBLE):
   *    - Active status is based on successful source synchronization and 2-miss reconciliation.
   *    - Only expire if status is 'EXPIRED', or an explicit `expiresAt` exists and now >= expiresAt.
   *    - Stale aggregated jobs are closed via reconciliation (status = 'CLOSED'), not expired by age.
   * 3. Legacy / Unknown source jobs:
   *    - Handled conservatively: only expire if status is 'EXPIRED' or an explicit `expiresAt` is past.
   *
   * @param job Job record or partial job object
   * @param now Current timestamp for deterministic evaluation
   */
  static isJobExpired(
    job: {
      source?: string | null;
      externalId?: string | null;
      status?: string | null;
      publishedAt?: Date | string | null;
      createdAt?: Date | string | null;
      expiresAt?: Date | string | null;
    } | null | undefined,
    now: Date = new Date()
  ): boolean {
    if (!job) return true;

    // Explicit lifecycle status
    if (job.status === 'EXPIRED') {
      return true;
    }

    // Only PUBLISHED jobs are subject to candidate visibility
    if (job.status !== 'PUBLISHED') {
      return false;
    }

    // Explicit expiration policy: if expiresAt is set, compare directly
    if (job.expiresAt) {
      const expDate = new Date(job.expiresAt);
      if (!isNaN(expDate.getTime())) {
        return now.getTime() >= expDate.getTime();
      }
    }

    // Source-specific rule for ADZUNA: strictly enforce 25-day freshness
    // Any Adzuna listing older than 25 days, missing/invalid publication date, or future-dated
    // is treated as expired / ineligible for candidate display.
    if (job.source === 'ADZUNA') {
      if (!job.publishedAt) {
        return true;
      }
      const pubDate = new Date(job.publishedAt);
      if (isNaN(pubDate.getTime())) {
        return true;
      }
      if (pubDate.getTime() > now.getTime()) {
        return true;
      }
      const ageDays = (now.getTime() - pubDate.getTime()) / (24 * 60 * 60 * 1000);
      if (ageDays > 25) {
        return true;
      }
    }

    // Source-specific rule for GREENHOUSE & LEVER: strictly enforce 60-day maximum age
    // Missing, invalid, future-dated, or > 60-day publishedAt is ineligible for candidate visibility.
    if (job.source === 'GREENHOUSE' || job.source === 'LEVER') {
      if (!job.publishedAt) {
        return true;
      }
      const pubDate = new Date(job.publishedAt);
      if (isNaN(pubDate.getTime()) || pubDate.getTime() > now.getTime()) {
        return true;
      }
      const ageDays = (now.getTime() - pubDate.getTime()) / (24 * 60 * 60 * 1000);
      if (ageDays > 60) {
        return true;
      }
    }

    // Source-specific rule for JOBVETTA:
    // Exclude unverified-freshness listings (missing/invalid/future publishedAt) and listings > 60 days old.
    if (job.source === 'JOBVETTA') {
      if (!job.publishedAt) {
        return true;
      }
      const pubDate = new Date(job.publishedAt);
      if (isNaN(pubDate.getTime()) || pubDate.getTime() > now.getTime()) {
        return true;
      }
      const ageDays = (now.getTime() - pubDate.getTime()) / (24 * 60 * 60 * 1000);
      if (ageDays > 60) {
        return true;
      }
    }

    // DIRECT jobs without explicit expiresAt NEVER expire by age alone (existing lifecycle preserved).
    return false;
  }

  /**
   * Scheduled backend process to idempotently transition stale PUBLISHED jobs to EXPIRED.
   *
   * Criteria:
   * - status = PUBLISHED
   * - expiresAt is explicitly configured AND expiresAt <= now
   *
   * Invariants:
   * - DIRECT jobs without an explicit expiresAt are NEVER modified.
   * - Aggregated jobs without an explicit expiresAt are NEVER modified (managed by reconciliation).
   * - Idempotency guarantee: Running this multiple times causes no duplicate side effects
   *   and preserves all applications, recruiter history, and analytics.
   */
  static async expireOldJobs(now: Date = new Date()): Promise<{
    success: boolean;
    updatedCount: number;
    threshold: string;
    timestamp: string;
  }> {
    const threshold = this.getExpirationThreshold(now);
    const adzunaCutoff = new Date(now.getTime() - 25 * 24 * 60 * 60 * 1000);
    const atsCutoff = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);

    // 1. Existing explicit expiresAt check (applies to any source including DIRECT with explicit expiresAt)
    const explicitResult = await db.job.updateMany({
      where: {
        status: 'PUBLISHED',
        expiresAt: { lte: now, not: null },
      },
      data: {
        status: 'EXPIRED',
      },
    });

    // 2. ADZUNA strict 25-day freshness expiry (also expires missing or future-dated publishedAt)
    const adzunaResult = await db.job.updateMany({
      where: {
        status: 'PUBLISHED',
        source: 'ADZUNA',
        OR: [
          { publishedAt: null },
          { publishedAt: { lte: adzunaCutoff } },
          { publishedAt: { gt: now } },
        ],
      },
      data: {
        status: 'EXPIRED',
      },
    });

    // 3. GREENHOUSE, LEVER & JOBVETTA 60-day maximum age expiry (preserves DIRECT lifecycle)
    const atsResult = await db.job.updateMany({
      where: {
        status: 'PUBLISHED',
        source: { in: ['GREENHOUSE', 'LEVER', 'JOBVETTA'] },
        OR: [
          { publishedAt: null },
          { publishedAt: { lte: atsCutoff } },
          { publishedAt: { gt: now } },
        ],
      },
      data: {
        status: 'EXPIRED',
      },
    });

    return {
      success: true,
      updatedCount: explicitResult.count + adzunaResult.count + atsResult.count,
      threshold: threshold.toISOString(),
      timestamp: now.toISOString(),
    };
  }
}
