import { db } from '../../db/client';
import {
  AutomatedJobVerificationService,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  SuppressionReasonCode,
} from './automatedJobVerificationService';
import { JobEligibilityValidator } from './jobEligibilityValidator';
import { TaxonomyClassifier } from './taxonomy/taxonomyClassifier';
import { AdzunaQuotaManager } from './adapters/adzunaAdapter';
import { JobvettaQuotaManager } from './adapters/jobvettaAdapter';

export type RetryQueueStatus =
  | 'AWAITING_RETRY'
  | 'RESOLVED_PUBLISHED'
  | 'PERMANENTLY_REJECTED';

export interface RetryQueueUpsertInput {
  jobId: string;
  source: string;
  externalId: string | null;
  title: string;
  company: string;
  location: string;
  publishedAt: Date | null;
  applyUrl: string | null;
  reasonCodes: SuppressionReasonCode[];
  evidence: Record<string, any>;
  duplicateOfId?: string | null;
}

export interface PipelineRunMetricsRecord {
  runId: string;
  provider: string;
  categoryOrBoard: string;
  fetchedCount: number;
  normalizedCount: number;
  verifiedCount: number;
  autoPublishedCount: number;
  suppressedRetryCount: number;
  rejectedCount: number;
  duplicateCount: number;
  failureCount: number;
  quotaUsage?: { used: number; max: number; remaining: number } | null;
  durationMs: number;
  failureReasons: string[];
  recordedAt: string;
}

export interface AutomatedDashboardMetrics {
  totalCandidateVisible: number;
  below100Alert: boolean;
  jobsFetchedToday: number;
  autoPublishedToday: number;
  suppressedAwaitingRetry: number;
  rejectedJobs: number;
  jobsPerProvider: Record<string, number>;
  categoryInventory: Record<string, number>;
  providerSuccessRate: Record<string, number>;
  duplicateDetectionCount: number;
  verificationFailureRate: number;
  jobsExpiringSoon: number;
  lastSuccessfulSyncPerProvider: Record<string, string | null>;
  apiQuotaRemaining: {
    ADZUNA: { used: number; max: number; remaining: number };
    JOBVETTA: { used: number; max: number; remaining: number };
  };
  automatedRetrySuccessRate: number;
  recentRuns: any[];
}

export class AdminJobReviewService {
  /**
   * Persist or update a suppressed listing in `automated_retry_queue`
   * with exponential backoff scheduling.
   */
  static async upsertRetryQueueItem(input: RetryQueueUpsertInput): Promise<void> {
    const now = new Date();
    const nowIso = now.toISOString();

    const existingRes: any = await db.$runCommandRaw({
      find: 'automated_retry_queue',
      filter: { _id: input.jobId },
      limit: 1,
      maxTimeMS: 5000,
    });
    const existing = existingRes?.cursor?.firstBatch?.[0];
    const currentAttempt = Number(existing?.attempt || 0) + 1;
    const maxAttempts = Number(existing?.maxAttempts || DEFAULT_MAX_RETRY_ATTEMPTS);
    const nextRetryAt = AutomatedJobVerificationService.computeNextRetryAt(currentAttempt, now);

    await db.$runCommandRaw({
      findAndModify: 'automated_retry_queue',
      query: { _id: input.jobId },
      update: {
        $set: {
          jobId: input.jobId,
          source: input.source,
          externalId: input.externalId,
          title: input.title,
          company: input.company,
          location: input.location,
          publishedAt: input.publishedAt ? input.publishedAt.toISOString() : null,
          applyUrl: input.applyUrl,
          reasonCodes: input.reasonCodes,
          evidence: input.evidence,
          duplicateOfId: input.duplicateOfId || null,
          status: 'AWAITING_RETRY',
          attempt: currentAttempt,
          maxAttempts,
          nextRetryAt: nextRetryAt.toISOString(),
          lastEvaluatedAt: nowIso,
          updatedAt: nowIso,
        },
        $setOnInsert: {
          createdAt: nowIso,
        },
      },
      upsert: true,
      new: true,
      maxTimeMS: 5000,
    });
  }

  /**
   * Record an immutable automated decision audit event (no manual review required).
   */
  static async recordAutomatedAuditEvent(event: {
    jobId: string;
    source: string;
    outcome: 'AUTO_PUBLISH' | 'SUPPRESS_AND_RETRY' | 'REJECT';
    reasonCodes: SuppressionReasonCode[];
    confidence: number;
    explanation: string;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    await db.$runCommandRaw({
      insert: 'automated_pipeline_audit',
      documents: [
        {
          jobId: event.jobId,
          source: event.source,
          outcome: event.outcome,
          reasonCodes: event.reasonCodes,
          confidence: event.confidence,
          explanation: event.explanation,
          recordedAt: nowIso,
        },
      ],
      maxTimeMS: 5000,
    });
  }

  /**
   * Process due suppressed listings without calling external provider APIs.
   * Re-evaluates stored/updated source data and either publishes automatically,
   * reschedules with exponential backoff, or permanently rejects after maxAttempts.
   */
  static async processDueRetries(limit = 50, now: Date = new Date()): Promise<{
    processed: number;
    autoPublished: number;
    rescheduled: number;
    permanentlyRejected: number;
  }> {
    const dueRes: any = await db.$runCommandRaw({
      find: 'automated_retry_queue',
      filter: {
        status: 'AWAITING_RETRY',
        nextRetryAt: { $lte: now.toISOString() },
      },
      sort: { nextRetryAt: 1 },
      limit,
      maxTimeMS: 5000,
    });

    const dueItems: any[] = dueRes?.cursor?.firstBatch || [];
    let processed = 0;
    let autoPublished = 0;
    let rescheduled = 0;
    let permanentlyRejected = 0;

    const activeCandidates = await db.job.findMany({
      where: { status: 'PUBLISHED', classificationOutcome: 'AUTO_CLASSIFIED' },
      select: { id: true, source: true, externalId: true, title: true, company: true, city: true },
    });

    for (const item of dueItems) {
      const job = await db.job.findUnique({ where: { id: item.jobId } });
      if (!job) continue;

      processed++;
      const eligibility = JobEligibilityValidator.validate({
        title: job.title,
        company: job.company,
        locationRaw: job.location,
        description: job.description,
        postedAt: job.publishedAt,
        source: job.source,
        applyUrl: job.applyUrl,
      } as any);

      const taxonomy = TaxonomyClassifier.classify({
        title: job.title,
        description: job.description,
        skills: job.skills || [],
        responsibilities: job.responsibilities || [],
        requirements: job.requirements || [],
      });

      const retryEval = AutomatedJobVerificationService.evaluateRetry(
        {
          raw: {
            source: job.source as any,
            externalId: job.externalId || job.id,
            sourceBoardToken: job.sourceBoardToken || '',
            title: job.title,
            companyName: job.company,
            locationRaw: job.location,
            descriptionRaw: job.description,
            applyUrl: job.applyUrl || '',
            postedAt: job.publishedAt,
          },
          resolvedCompanyName: job.company,
          cleanDescription: job.description,
          skills: job.skills || [],
          responsibilities: job.responsibilities || [],
          requirements: job.requirements || [],
          eligibility,
          taxonomy,
          existingActiveCandidates: activeCandidates,
        },
        Number(item.attempt || 1),
        Number(item.maxAttempts || DEFAULT_MAX_RETRY_ATTEMPTS),
        now
      );

      if (retryEval.action === 'AUTO_PUBLISH') {
        autoPublished++;
        await db.job.update({
          where: { id: job.id },
          data: {
            status: 'PUBLISHED',
            classificationOutcome: 'AUTO_CLASSIFIED',
            jobVerified: true,
            primaryCategory: taxonomy.primaryCategory,
            primarySpecialization: taxonomy.primarySpecialization,
            secondarySpecializations: taxonomy.secondarySpecializations,
            confidence: taxonomy.confidence,
            updatedAt: now,
          },
        });
        await db.$runCommandRaw({
          findAndModify: 'automated_retry_queue',
          query: { _id: job.id },
          update: {
            $set: {
              status: 'RESOLVED_PUBLISHED',
              resolvedAt: now.toISOString(),
              updatedAt: now.toISOString(),
            },
          },
          maxTimeMS: 5000,
        });
        await this.recordAutomatedAuditEvent({
          jobId: job.id,
          source: job.source,
          outcome: 'AUTO_PUBLISH',
          reasonCodes: [],
          confidence: taxonomy.confidence,
          explanation: 'Automated retry succeeded; all verification checks passed.',
        });
      } else if (retryEval.action === 'REJECT') {
        permanentlyRejected++;
        await db.job.update({
          where: { id: job.id },
          data: {
            status: 'CLOSED',
            classificationOutcome: 'REJECTED',
            jobVerified: false,
            updatedAt: now,
          },
        });
        await db.$runCommandRaw({
          findAndModify: 'automated_retry_queue',
          query: { _id: job.id },
          update: {
            $set: {
              status: 'PERMANENTLY_REJECTED',
              reasonCodes: retryEval.decision.reasonCodes,
              resolvedAt: now.toISOString(),
              updatedAt: now.toISOString(),
            },
          },
          maxTimeMS: 5000,
        });
        await this.recordAutomatedAuditEvent({
          jobId: job.id,
          source: job.source,
          outcome: 'REJECT',
          reasonCodes: retryEval.decision.reasonCodes,
          confidence: taxonomy.confidence,
          explanation: retryEval.decision.rejectionReason || 'Permanently rejected during automated retry.',
        });
      } else {
        rescheduled++;
        await db.$runCommandRaw({
          findAndModify: 'automated_retry_queue',
          query: { _id: job.id },
          update: {
            $set: {
              attempt: retryEval.attempt,
              nextRetryAt: retryEval.nextRetryAt?.toISOString() || null,
              reasonCodes: retryEval.decision.reasonCodes,
              lastEvaluatedAt: now.toISOString(),
              updatedAt: now.toISOString(),
            },
          },
          maxTimeMS: 5000,
        });
      }
    }

    return { processed, autoPublished, rescheduled, permanentlyRejected };
  }

  /**
   * Read-only inspection of suppressed/rejected pipeline records for admin visibility.
   */
  static async listPipelineRecords(params: {
    status?: RetryQueueStatus;
    page?: number;
    limit?: number;
  } = {}): Promise<{ items: any[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 25));
    const skip = (page - 1) * limit;
    const filter: any = params.status ? { status: params.status } : {};

    const findRes: any = await db.$runCommandRaw({
      find: 'automated_retry_queue',
      filter,
      sort: { updatedAt: -1 },
      skip,
      limit,
      maxTimeMS: 5000,
    });

    const countRes: any = await db.$runCommandRaw({
      count: 'automated_retry_queue',
      query: filter,
      maxTimeMS: 5000,
    });

    return {
      items: findRes?.cursor?.firstBatch || [],
      total: Number(countRes?.n || 0),
      page,
      limit,
    };
  }

  /**
   * Persist per-run ingestion pipeline observability metrics (zero secrets).
   */
  static async recordPipelineRunMetrics(metrics: PipelineRunMetricsRecord): Promise<void> {
    await db.$runCommandRaw({
      insert: 'pipeline_run_metrics',
      documents: [{ _id: metrics.runId, ...metrics }],
      maxTimeMS: 5000,
    });
  }

  /**
   * Automated pipeline monitoring dashboard summary (100% read-only).
   */
  static async getAutomatedDashboardMetrics(limit = 30): Promise<AutomatedDashboardMetrics> {
    const now = new Date();
    const utcDayPrefix = now.toISOString().slice(0, 10);

    const runsRes: any = await db.$runCommandRaw({
      find: 'pipeline_run_metrics',
      filter: {},
      sort: { recordedAt: -1 },
      limit,
      maxTimeMS: 5000,
    });
    const recentRuns: any[] = runsRes?.cursor?.firstBatch || [];

    let jobsFetchedToday = 0;
    let autoPublishedToday = 0;
    let duplicateDetectionCount = 0;
    let totalEvaluatedRuns = 0;
    let totalFailedEvaluations = 0;
    const providerTotals: Record<string, { total: number; succeeded: number }> = {};
    const lastSuccessfulSyncPerProvider: Record<string, string | null> = {
      ADZUNA: null,
      GREENHOUSE: null,
      LEVER: null,
      JOBVETTA: null,
    };

    for (const run of recentRuns) {
      const prov = run.provider || 'UNKNOWN';
      providerTotals[prov] = providerTotals[prov] || { total: 0, succeeded: 0 };
      providerTotals[prov].total++;
      if ((run.failureCount || 0) === 0) {
        providerTotals[prov].succeeded++;
        if (!lastSuccessfulSyncPerProvider[prov]) {
          lastSuccessfulSyncPerProvider[prov] = run.recordedAt || null;
        }
      }

      if (String(run.recordedAt || '').startsWith(utcDayPrefix)) {
        jobsFetchedToday += Number(run.fetchedCount || 0);
        autoPublishedToday += Number(run.autoPublishedCount || 0);
      }
      duplicateDetectionCount += Number(run.duplicateCount || 0);
      totalEvaluatedRuns += Number(run.fetchedCount || 0);
      totalFailedEvaluations += Number(run.suppressedRetryCount || 0) + Number(run.rejectedCount || 0);
    }

    const providerSuccessRate: Record<string, number> = {};
    for (const [prov, stats] of Object.entries(providerTotals)) {
      providerSuccessRate[prov] = stats.total > 0 ? Math.round((stats.succeeded / stats.total) * 100) : 0;
    }

    const [
      suppressedCountRes,
      resolvedCountRes,
      rejectedRetryRes,
      rejectedDbCount,
      adzunaExpiringSoon,
      atsExpiringSoon,
      adzunaQuota,
      jobvettaQuota,
      visibleByProviderRaw,
      visibleByCategoryRaw,
    ] =
      await Promise.all([
        db.$runCommandRaw({ count: 'automated_retry_queue', query: { status: 'AWAITING_RETRY' }, maxTimeMS: 5000 }) as Promise<any>,
        db.$runCommandRaw({ count: 'automated_retry_queue', query: { status: 'RESOLVED_PUBLISHED' }, maxTimeMS: 5000 }) as Promise<any>,
        db.$runCommandRaw({ count: 'automated_retry_queue', query: { status: 'PERMANENTLY_REJECTED' }, maxTimeMS: 5000 }) as Promise<any>,
        db.job.count({ where: { classificationOutcome: { in: ['REJECTED', 'LOW_CONFIDENCE'] } } }),
        db.job.count({
          where: {
            source: 'ADZUNA',
            status: 'PUBLISHED',
            classificationOutcome: 'AUTO_CLASSIFIED',
            publishedAt: {
              gte: new Date(now.getTime() - 25 * 24 * 60 * 60 * 1000),
              lte: new Date(now.getTime() - 22 * 24 * 60 * 60 * 1000),
            },
          },
        }),
        db.job.count({
          where: {
            source: { in: ['GREENHOUSE', 'LEVER', 'JOBVETTA'] },
            status: 'PUBLISHED',
            classificationOutcome: 'AUTO_CLASSIFIED',
            publishedAt: {
              gte: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
              lte: new Date(now.getTime() - 53 * 24 * 60 * 60 * 1000),
            },
          },
        }),
        AdzunaQuotaManager.getPersistentQuotaState(),
        JobvettaQuotaManager.getPersistentQuotaState(),
        db.job.groupBy({
          by: ['source'],
          where: { status: 'PUBLISHED', classificationOutcome: 'AUTO_CLASSIFIED' },
          _count: { _all: true },
        }),
        db.job.groupBy({
          by: ['primaryCategory'],
          where: { status: 'PUBLISHED', classificationOutcome: 'AUTO_CLASSIFIED' },
          _count: { _all: true },
        }),
      ]);

    const jobsPerProvider: Record<string, number> = {};
    let totalCandidateVisible = 0;
    for (const row of visibleByProviderRaw as any[]) {
      const cnt = Number(row?._count?._all || 0);
      jobsPerProvider[row.source || 'UNKNOWN'] = cnt;
      totalCandidateVisible += cnt;
    }

    const categoryInventory: Record<string, number> = {};
    for (const row of visibleByCategoryRaw as any[]) {
      categoryInventory[row.primaryCategory || 'uncategorized'] = Number(row?._count?._all || 0);
    }

    const suppressedAwaitingRetry = Number(suppressedCountRes?.n || 0);
    const resolvedRetries = Number(resolvedCountRes?.n || 0);
    const permanentlyRejectedRetries = Number(rejectedRetryRes?.n || 0);
    const totalCompletedRetries = resolvedRetries + permanentlyRejectedRetries;

    return {
      totalCandidateVisible,
      below100Alert: totalCandidateVisible < 100,
      jobsFetchedToday,
      autoPublishedToday,
      suppressedAwaitingRetry,
      rejectedJobs: rejectedDbCount,
      jobsPerProvider,
      categoryInventory,
      providerSuccessRate,
      duplicateDetectionCount,
      verificationFailureRate:
        totalEvaluatedRuns > 0 ? Math.min(100, Math.round((totalFailedEvaluations / totalEvaluatedRuns) * 100)) : 0,
      jobsExpiringSoon: adzunaExpiringSoon + atsExpiringSoon,
      lastSuccessfulSyncPerProvider,
      apiQuotaRemaining: {
        ADZUNA: {
          used: adzunaQuota.requestsMadeToday,
          max: adzunaQuota.maxDailyRequests,
          remaining: adzunaQuota.quotaRemaining,
        },
        JOBVETTA: {
          used: jobvettaQuota.requestsMadeToday,
          max: jobvettaQuota.maxDailyRequests,
          remaining: jobvettaQuota.quotaRemaining,
        },
      },
      automatedRetrySuccessRate:
        totalCompletedRetries > 0 ? Math.round((resolvedRetries / totalCompletedRetries) * 100) : 0,
      recentRuns,
    };
  }
}
