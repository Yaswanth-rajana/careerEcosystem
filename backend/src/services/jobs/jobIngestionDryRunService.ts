/**
 * PATHWAY.ECO Jobs — Phase 3: Controlled ATS Ingestion Dry-Run Engine
 *
 * Implements a strictly zero-write dry-run orchestration path that reuses production
 * adapters, resilience utilities, Stage A eligibility validation, and Stage B taxonomy classification.
 *
 * CRITICAL SAFETY INVARIANTS:
 * 1. Zero database mutations: absolutely NO Prisma create, update, upsert, delete, or deleteMany.
 * 2. Zero lock writes: does NOT acquire database-backed locks in `job_sync_locks`.
 * 3. Zero audit log writes: does NOT write to `AuditLog`.
 * 4. Approved sources only: strictly restricted to the 5 approved employers (Razorpay, Thoughtworks, InMobi, CRED, Meesho).
 * 5. Bounded timeouts: supports AbortSignal cancellation and bounded per-employer execution budgets.
 */

import { GreenhouseAdapter } from './adapters/greenhouseAdapter';
import { LeverAdapter } from './adapters/leverAdapter';
import { getEmployerById } from './employerRegistry';
import { JobEligibilityValidator } from './jobEligibilityValidator';
import { TaxonomyClassifier, TaxonomyClassificationResult } from './taxonomy/taxonomyClassifier';
import { ExperienceLevelClassifier } from './experienceLevelClassifier';
import { JobIngestionService } from './jobIngestionService';
import { RawJobPayload, VerifiedEmployerConfig } from './types';

export const APPROVED_DRY_RUN_EMPLOYER_IDS = [
  'razorpay',
  'thoughtworks',
  'inmobi',
  'cred',
  'meesho',
] as const;

export type ApprovedDryRunEmployerId = (typeof APPROVED_DRY_RUN_EMPLOYER_IDS)[number];

export interface EmployerDryRunResult {
  employerId: string;
  employerName: string;
  provider: 'GREENHOUSE' | 'LEVER' | 'ADZUNA' | 'JOBVETTA';
  boardToken: string;
  httpStatus: number | string;
  fetchOutcome: 'SUCCESS' | 'FAILURE' | 'TIMEOUT';
  error?: string;
  totalFetched: number;
  duplicateCount: number;
  uniquePostingsCount: number;
  pagination: {
    pagesFetched: number;
    paginationCompleted: boolean;
    paginationFailed: boolean;
    failureReason?: string;
    retryCount: number;
    rateLimitEvents: number;
  };
  stageA: {
    eligibleCount: number;
    ineligibleCount: number;
    needsHumanReviewCount: number;
    ineligibleBreakdown: Record<string, number>;
    needsReviewBreakdown: Record<string, number>;
  };
  stageB: {
    autoClassifiedCount: number;
    needsHumanReviewCount: number;
    lowConfidenceCount: number;
    categoryDistribution: Record<string, number>;
    specializationDistribution: Record<string, number>;
  };
  dataQuality: {
    missingApplyUrl: number;
    invalidApplyUrl: number;
    missingPublishedAt: number;
    invalidPublishedAt: number;
    emptyTitle: number;
    emptyDescription: number;
    missingLocation: number;
  };
  durationMs: number;
  classifiedSamples?: Array<{
    externalId: string;
    title: string;
    location: string;
    stageAOutcome: string;
    stageBOutcome?: string;
    category?: string | null;
    specialization?: string | null;
    confidence?: number;
  }>;
}

export interface DryRunSummary {
  timestamp: string;
  totalDurationMs: number;
  employersTested: number;
  totalFetched: number;
  totalDuplicates: number;
  totalUnique: number;
  totalEligible: number;
  totalIneligible: number;
  totalStageANeedsReview: number;
  totalStageBAutoClassified: number;
  totalStageBNeedsReview: number;
  totalStageBLowConfidence: number;
  results: EmployerDryRunResult[];
}

export interface DryRunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  employerIds?: string[];
  maxSamplesPerEmployer?: number;
  customAdapters?: {
    greenhouse?: GreenhouseAdapter;
    lever?: LeverAdapter;
  };
}

export class JobIngestionDryRunService {
  private greenhouse: GreenhouseAdapter;
  private lever: LeverAdapter;

  static readonly DEFAULT_EMPLOYER_TIMEOUT_MS = 60000; // 60 seconds per employer
  static readonly DEFAULT_GLOBAL_TIMEOUT_MS = 300000; // 5 minutes global budget

  constructor(options?: {
    greenhouse?: GreenhouseAdapter;
    lever?: LeverAdapter;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.greenhouse = options?.greenhouse || new GreenhouseAdapter({ sleepFn: options?.sleepFn });
    this.lever = options?.lever || new LeverAdapter({ sleepFn: options?.sleepFn });
  }

  /**
   * Validates whether an employer ID is in the approved panel.
   */
  static isApprovedEmployer(employerId: string): boolean {
    return APPROVED_DRY_RUN_EMPLOYER_IDS.includes(employerId as ApprovedDryRunEmployerId);
  }

  /**
   * Validates URL format to distinguish missing from invalid.
   */
  static validateUrl(url: string | undefined | null): 'VALID' | 'MISSING' | 'INVALID' {
    if (!url || !url.trim()) return 'MISSING';
    try {
      const parsed = new URL(url.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return 'VALID';
      }
      return 'INVALID';
    } catch {
      return 'INVALID';
    }
  }

  /**
   * Validates publication date to distinguish missing from invalid.
   */
  static validatePublicationDate(raw: RawJobPayload): 'VALID' | 'MISSING' | 'INVALID' {
    if (raw.postedAt instanceof Date && !isNaN(raw.postedAt.getTime())) {
      return 'VALID';
    }

    const rawJson = raw.rawJson || {};
    const rawVal =
      rawJson.first_published ||
      rawJson.first_published_at ||
      rawJson.created_at ||
      rawJson.published_at ||
      rawJson.createdAt;

    if (rawVal === undefined || rawVal === null || rawVal === '') {
      return 'MISSING';
    }

    const parsed = new Date(rawVal);
    if (!isNaN(parsed.getTime())) {
      return 'VALID';
    }

    return 'INVALID';
  }

  /**
   * Executes a controlled, read-only dry run for a single approved employer.
   */
  async dryRunEmployer(
    employerConfigOrId: string | VerifiedEmployerConfig,
    options?: { signal?: AbortSignal; timeoutMs?: number; maxSamples?: number }
  ): Promise<EmployerDryRunResult> {
    const startTime = Date.now();
    const employer = typeof employerConfigOrId === 'string'
      ? getEmployerById(employerConfigOrId)
      : employerConfigOrId;

    if (!employer) {
      throw new Error(`Employer "${employerConfigOrId}" not found in employer registry.`);
    }

    if (!JobIngestionDryRunService.isApprovedEmployer(employer.id)) {
      throw new Error(
        `Employer "${employer.id}" (${employer.name}) is NOT authorized for Phase 3 dry-run. ` +
        `Only the 5 approved employers are permitted: ${APPROVED_DRY_RUN_EMPLOYER_IDS.join(', ')}.`
      );
    }

    const timeoutLimit = options?.timeoutMs ?? JobIngestionDryRunService.DEFAULT_EMPLOYER_TIMEOUT_MS;
    const abortController = new AbortController();
    let timer: NodeJS.Timeout | undefined;

    if (options?.signal) {
      options.signal.addEventListener('abort', () => abortController.abort(options.signal?.reason));
    }

    if (timeoutLimit > 0) {
      timer = setTimeout(() => {
        abortController.abort(new Error(`Dry run for ${employer.name} timed out after ${timeoutLimit}ms`));
      }, timeoutLimit);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }

    let rawJobs: RawJobPayload[] = [];
    let httpStatus: number | string = 200;
    let fetchOutcome: 'SUCCESS' | 'FAILURE' | 'TIMEOUT' = 'SUCCESS';
    let errorMessage: string | undefined;

    try {
      if (employer.provider === 'GREENHOUSE') {
        rawJobs = await this.greenhouse.fetchJobsForEmployer(employer.boardToken, employer.name, {
          signal: abortController.signal,
          timeoutMs: timeoutLimit,
        });
      } else if (employer.provider === 'LEVER') {
        rawJobs = await this.lever.fetchJobsForEmployer(employer.boardToken, employer.name, {
          signal: abortController.signal,
          timeoutMs: timeoutLimit,
        });
      } else {
        throw new Error(`Unsupported provider "${employer.provider}" for employer ${employer.name}.`);
      }
    } catch (err: any) {
      errorMessage = err.message;
      if (err.name === 'AbortError' || err.message?.includes('timed out')) {
        fetchOutcome = 'TIMEOUT';
        httpStatus = 'TIMEOUT';
      } else {
        fetchOutcome = 'FAILURE';
        httpStatus = err.statusCode || (err.status ? err.status : 'ERROR');
      }
    } finally {
      if (timer) clearTimeout(timer);
    }

    const adapterMetrics =
      employer.provider === 'GREENHOUSE'
        ? this.greenhouse.getLastFetchMetrics?.() || {
            pagesFetched: fetchOutcome === 'SUCCESS' ? 1 : 0,
            paginationCompleted: fetchOutcome === 'SUCCESS',
            paginationFailed: fetchOutcome !== 'SUCCESS',
            retryCount: 0,
            rateLimitEvents: 0,
          }
        : this.lever.getLastFetchMetrics?.() || {
            pagesFetched: 0,
            paginationCompleted: false,
            paginationFailed: fetchOutcome !== 'SUCCESS',
            retryCount: 0,
            rateLimitEvents: 0,
          };

    // Tracking structures
    let duplicateCount = 0;
    const seenExternalIds = new Set<string>();
    const uniqueRawJobs: RawJobPayload[] = [];

    const dataQuality = {
      missingApplyUrl: 0,
      invalidApplyUrl: 0,
      missingPublishedAt: 0,
      invalidPublishedAt: 0,
      emptyTitle: 0,
      emptyDescription: 0,
      missingLocation: 0,
    };

    const stageA = {
      eligibleCount: 0,
      ineligibleCount: 0,
      needsHumanReviewCount: 0,
      ineligibleBreakdown: {} as Record<string, number>,
      needsReviewBreakdown: {} as Record<string, number>,
    };

    const stageB = {
      autoClassifiedCount: 0,
      needsHumanReviewCount: 0,
      lowConfidenceCount: 0,
      categoryDistribution: {} as Record<string, number>,
      specializationDistribution: {} as Record<string, number>,
    };

    const classifiedSamples: NonNullable<EmployerDryRunResult['classifiedSamples']> = [];
    const maxSamples = options?.maxSamples ?? 5;

    for (const raw of rawJobs) {
      // 1. Data Quality Check
      const urlStatus = JobIngestionDryRunService.validateUrl(raw.applyUrl);
      if (urlStatus === 'MISSING') dataQuality.missingApplyUrl++;
      else if (urlStatus === 'INVALID') dataQuality.invalidApplyUrl++;

      const pubStatus = JobIngestionDryRunService.validatePublicationDate(raw);
      if (pubStatus === 'MISSING') dataQuality.missingPublishedAt++;
      else if (pubStatus === 'INVALID') dataQuality.invalidPublishedAt++;

      if (!raw.title || !raw.title.trim()) dataQuality.emptyTitle++;
      if (!raw.descriptionRaw || !raw.descriptionRaw.trim()) dataQuality.emptyDescription++;
      if (!raw.locationRaw || !raw.locationRaw.trim()) dataQuality.missingLocation++;

      // 2. Deduplication Check
      if (seenExternalIds.has(raw.externalId)) {
        duplicateCount++;
        continue;
      }
      seenExternalIds.add(raw.externalId);
      uniqueRawJobs.push(raw);

      // 3. Stage A Eligibility Validation
      const eligibility = JobEligibilityValidator.validate(raw, employer);

      if (eligibility.outcome === 'ELIGIBLE') {
        stageA.eligibleCount++;

        // 4. Stage B Taxonomy Classification
        const cleanDesc = JobIngestionService.cleanHtml(raw.descriptionRaw);
        const responsibilities = JobIngestionService.extractBulletPoints(
          cleanDesc,
          /responsibilit|what you('ll| will) do|role overview|scope/i
        );
        const requirements = JobIngestionService.extractBulletPoints(
          cleanDesc,
          /requirement|what you('ll| will) need|qualifications|must have|skills/i
        );
        const skillsDetected = JobIngestionService.detectSkills(raw.title.toLowerCase() + ' ' + cleanDesc);

        const taxonomyResult = TaxonomyClassifier.classify({
          title: raw.title,
          description: cleanDesc,
          skills: skillsDetected,
          responsibilities,
          requirements,
        });

        if (taxonomyResult.status === 'AUTO_CLASSIFIED') {
          stageB.autoClassifiedCount++;
        } else if (taxonomyResult.status === 'NEEDS_HUMAN_REVIEW') {
          stageB.needsHumanReviewCount++;
        } else if (taxonomyResult.status === 'LOW_CONFIDENCE') {
          stageB.lowConfidenceCount++;
        }

        if (taxonomyResult.primaryCategory) {
          stageB.categoryDistribution[taxonomyResult.primaryCategory] =
            (stageB.categoryDistribution[taxonomyResult.primaryCategory] || 0) + 1;
        }
        if (taxonomyResult.primarySpecialization) {
          stageB.specializationDistribution[taxonomyResult.primarySpecialization] =
            (stageB.specializationDistribution[taxonomyResult.primarySpecialization] || 0) + 1;
        }

        if (classifiedSamples.length < maxSamples) {
          classifiedSamples.push({
            externalId: raw.externalId,
            title: raw.title,
            location: eligibility.geoData?.normalizedLocation || raw.locationRaw,
            stageAOutcome: eligibility.outcome,
            stageBOutcome: taxonomyResult.status,
            category: taxonomyResult.primaryCategory,
            specialization: taxonomyResult.primarySpecialization,
            confidence: taxonomyResult.confidence,
          });
        }
      } else if (eligibility.outcome === 'INELIGIBLE') {
        stageA.ineligibleCount++;
        const reason = eligibility.exclusionReason || 'UNKNOWN_EXCLUSION';
        stageA.ineligibleBreakdown[reason] = (stageA.ineligibleBreakdown[reason] || 0) + 1;

        if (classifiedSamples.length < maxSamples) {
          classifiedSamples.push({
            externalId: raw.externalId,
            title: raw.title,
            location: raw.locationRaw,
            stageAOutcome: `INELIGIBLE (${reason})`,
          });
        }
      } else if (eligibility.outcome === 'NEEDS_HUMAN_REVIEW') {
        stageA.needsHumanReviewCount++;
        const reason = eligibility.reviewReason || 'UNKNOWN_REVIEW_REASON';
        stageA.needsReviewBreakdown[reason] = (stageA.needsReviewBreakdown[reason] || 0) + 1;

        if (classifiedSamples.length < maxSamples) {
          classifiedSamples.push({
            externalId: raw.externalId,
            title: raw.title,
            location: raw.locationRaw,
            stageAOutcome: `NEEDS_HUMAN_REVIEW (${reason})`,
          });
        }
      }
    }

    const durationMs = Date.now() - startTime;

    return {
      employerId: employer.id,
      employerName: employer.name,
      provider: employer.provider,
      boardToken: employer.boardToken,
      httpStatus,
      fetchOutcome,
      error: errorMessage,
      totalFetched: rawJobs.length,
      duplicateCount,
      uniquePostingsCount: uniqueRawJobs.length,
      pagination: {
        pagesFetched: adapterMetrics.pagesFetched,
        paginationCompleted: adapterMetrics.paginationCompleted,
        paginationFailed: adapterMetrics.paginationFailed,
        failureReason: adapterMetrics.failureReason,
        retryCount: adapterMetrics.retryCount,
        rateLimitEvents: adapterMetrics.rateLimitEvents,
      },
      stageA,
      stageB,
      dataQuality,
      durationMs,
      classifiedSamples,
    };
  }

  /**
   * Runs the dry run sequentially across all approved active employers.
   */
  async dryRunAllApprovedEmployers(options?: DryRunOptions): Promise<DryRunSummary> {
    const startTime = Date.now();
    const targetEmployerIds = options?.employerIds || APPROVED_DRY_RUN_EMPLOYER_IDS;

    // Validate that every requested employer ID is strictly approved
    for (const empId of targetEmployerIds) {
      if (!JobIngestionDryRunService.isApprovedEmployer(empId)) {
        throw new Error(
          `Employer "${empId}" is NOT an approved employer for Phase 3 dry-run. ` +
          `Permitted employers: ${APPROVED_DRY_RUN_EMPLOYER_IDS.join(', ')}.`
        );
      }
    }

    const results: EmployerDryRunResult[] = [];
    const globalTimeout = options?.timeoutMs ?? JobIngestionDryRunService.DEFAULT_GLOBAL_TIMEOUT_MS;
    const globalDeadline = startTime + globalTimeout;

    for (const empId of targetEmployerIds) {
      const remainingTime = Math.max(0, globalDeadline - Date.now());
      if (remainingTime <= 0) {
        const emp = getEmployerById(empId);
        results.push({
          employerId: empId,
          employerName: emp?.name || empId,
          provider: emp?.provider || 'GREENHOUSE',
          boardToken: emp?.boardToken || 'unknown',
          httpStatus: 'SKIPPED_TIMEOUT',
          fetchOutcome: 'TIMEOUT',
          error: 'Skipped: Global execution budget exhausted',
          totalFetched: 0,
          duplicateCount: 0,
          uniquePostingsCount: 0,
          pagination: {
            pagesFetched: 0,
            paginationCompleted: false,
            paginationFailed: true,
            failureReason: 'Global execution budget exhausted',
            retryCount: 0,
            rateLimitEvents: 0,
          },
          stageA: {
            eligibleCount: 0,
            ineligibleCount: 0,
            needsHumanReviewCount: 0,
            ineligibleBreakdown: {},
            needsReviewBreakdown: {},
          },
          stageB: {
            autoClassifiedCount: 0,
            needsHumanReviewCount: 0,
            lowConfidenceCount: 0,
            categoryDistribution: {},
            specializationDistribution: {},
          },
          dataQuality: {
            missingApplyUrl: 0,
            invalidApplyUrl: 0,
            missingPublishedAt: 0,
            invalidPublishedAt: 0,
            emptyTitle: 0,
            emptyDescription: 0,
            missingLocation: 0,
          },
          durationMs: 0,
        });
        continue;
      }

      const employerTimeout = Math.min(
        JobIngestionDryRunService.DEFAULT_EMPLOYER_TIMEOUT_MS,
        remainingTime
      );

      const res = await this.dryRunEmployer(empId, {
        signal: options?.signal,
        timeoutMs: employerTimeout,
        maxSamples: options?.maxSamplesPerEmployer,
      });

      results.push(res);
    }

    const totalDurationMs = Date.now() - startTime;

    const summary: DryRunSummary = {
      timestamp: new Date().toISOString(),
      totalDurationMs,
      employersTested: results.length,
      totalFetched: results.reduce((acc, r) => acc + r.totalFetched, 0),
      totalDuplicates: results.reduce((acc, r) => acc + r.duplicateCount, 0),
      totalUnique: results.reduce((acc, r) => acc + r.uniquePostingsCount, 0),
      totalEligible: results.reduce((acc, r) => acc + r.stageA.eligibleCount, 0),
      totalIneligible: results.reduce((acc, r) => acc + r.stageA.ineligibleCount, 0),
      totalStageANeedsReview: results.reduce((acc, r) => acc + r.stageA.needsHumanReviewCount, 0),
      totalStageBAutoClassified: results.reduce((acc, r) => acc + r.stageB.autoClassifiedCount, 0),
      totalStageBNeedsReview: results.reduce((acc, r) => acc + r.stageB.needsHumanReviewCount, 0),
      totalStageBLowConfidence: results.reduce((acc, r) => acc + r.stageB.lowConfidenceCount, 0),
      results,
    };

    return summary;
  }
}
