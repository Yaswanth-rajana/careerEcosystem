/**
 * PATHWAY.ECO Jobs — Phase 3, Sub-Gate 3D: Ingestion Telemetry & Operational Monitoring
 *
 * Provides lightweight, structured, privacy-conscious telemetry for the job ingestion pipeline.
 *
 * Ground rules:
 * 1. Zero PII, zero candidate data, zero raw job descriptions or sensitive payloads.
 * 2. In-memory per-sync aggregation with structured JSON emission.
 * 3. Telemetry failures NEVER interrupt or modify classification, publishing, audit, or reconciliation.
 * 4. Stable event names and documented metric definitions.
 * 5. Clear separation between Stage A review and Stage B review.
 * 6. Isolated per-employer sync events; DIRECT jobs strictly excluded.
 */

import { RawJobPayload, VerifiedEmployerConfig, AdapterFetchMetrics } from '../types';
import { StageAEligibilityResult, StageAExclusionReason, StageAReviewReason } from '../jobEligibilityValidator';
import { TaxonomyClassificationResult } from '../taxonomy/taxonomyClassifier';

// ============================================================================
// Telemetry Data Types & Interfaces
// ============================================================================

export type IngestionEventName = 'job_ingestion.employer_sync.completed';

export interface ConfidenceBuckets {
  '0.00-0.49': number; // Low confidence (< 0.50)
  '0.50-0.69': number; // Moderate confidence / Stage B review [0.50, 0.70)
  '0.70-0.79': number; // Good confidence [0.70, 0.80)
  '0.80-0.89': number; // High confidence [0.80, 0.90)
  '0.90-1.00': number; // Very high confidence [0.90, 1.00]
}

export interface StageATelemetryBreakdown {
  totalEvaluated: number;
  eligibleCount: number;
  ineligibleCount: number;
  byExclusionReason: {
    FOREIGN_LOCATION: number;
    REMOTE_EXCLUDES_INDIA: number;
    NON_TECHNICAL: number;
    GOV_PSU_RECRUITMENT: number;
  };
  needsHumanReviewCount: number;
  byReviewReason: {
    AMBIGUOUS_EMPLOYER: number;
    AMBIGUOUS_LOCATION: number;
    CONFLICTING_GEOGRAPHY: number;
    INSUFFICIENT_METADATA: number;
  };
}

export interface StageBTelemetryBreakdown {
  totalEvaluated: number;
  autoClassifiedCount: number;
  needsHumanReviewCount: number; // Stage B ambiguous / near-tie review
  lowConfidenceCount: number;
  byPrimaryCategory: Record<string, number>;
  byPrimarySpecialization: Record<string, number>;
  confidenceBuckets: ConfidenceBuckets;
}

export interface IngestionOutcomesTelemetry {
  addedCount: number;
  updatedCount: number;
  closedCount: number;
  discardedCount: number; // Combined Stage A ineligible + Stage B low confidence
  staleCount: number; // Jobs missing 1 sync (marked stale)
  mandatoryAuditFailures: number;
  emergencyCloseFailures: number;
  raceCollisionRecoveries: number;
}

export interface DataQualityTelemetry {
  missingPostedAtCount: number;
  missingDescriptionCount: number;
  invalidApplyUrlCount: number;
  missingMetadataCount: number;
  paginationFailureCount: number;
}

export interface EmployerSyncTelemetry {
  eventId: string;
  eventName: IngestionEventName;
  timestamp: string; // ISO 8601

  // A. Employer Ingestion
  employer: {
    employerId: string;
    employerName: string;
    provider: string; // GREENHOUSE | LEVER
    boardToken: string;
  };
  timing: {
    startedAt: string;
    completedAt: string;
    durationMs: number;
  };
  fetch: {
    success: boolean;
    error?: string;
    totalFetched: number;
    pagination: {
      isPaginated: boolean;
      pagesFetched: number;
      completed: boolean;
      failed: boolean;
      failureReason?: string;
    };
    http: {
      retryCount: number;
      rateLimitEvents: number;
      lastRateLimitReset?: number;
    };
  };

  // B. Stage A Eligibility
  stageA: StageATelemetryBreakdown;

  // C. Stage B Taxonomy
  stageB: StageBTelemetryBreakdown;

  // D. Ingestion Outcomes
  outcomes: IngestionOutcomesTelemetry;

  // E. Data Quality
  dataQuality: DataQualityTelemetry;
}

// ============================================================================
// Helper Functions
// ============================================================================

export function getConfidenceBucket(confidence: number | null | undefined): keyof ConfidenceBuckets {
  if (confidence === null || confidence === undefined || isNaN(confidence) || confidence < 0.50) {
    return '0.00-0.49';
  }
  if (confidence < 0.70) {
    return '0.50-0.69';
  }
  if (confidence < 0.80) {
    return '0.70-0.79';
  }
  if (confidence < 0.90) {
    return '0.80-0.89';
  }
  return '0.90-1.00';
}

// ============================================================================
// Ingestion Telemetry Collector (Per-Sync In-Memory Aggregator)
// ============================================================================

export class IngestionTelemetryCollector {
  private eventId: string;
  private startedAt: Date;
  private employer: VerifiedEmployerConfig;

  // Fetch metrics
  private fetchSuccess: boolean = false;
  private fetchError?: string;
  private totalFetched: number = 0;
  private fetchMetrics: AdapterFetchMetrics = {
    pagesFetched: 0,
    paginationCompleted: true,
    paginationFailed: false,
    retryCount: 0,
    rateLimitEvents: 0,
  };

  // Stage A metrics
  private stageATotal: number = 0;
  private stageAEligible: number = 0;
  private stageAIneligible: number = 0;
  private stageAByExclusion: Record<StageAExclusionReason, number> = {
    FOREIGN_LOCATION: 0,
    REMOTE_EXCLUDES_INDIA: 0,
    NON_TECHNICAL: 0,
    GOV_PSU_RECRUITMENT: 0,
    EXCEEDS_25_DAY_LIMIT: 0,
    EXCEEDS_60_DAY_LIMIT: 0,
    INVALID_PUBLICATION_DATE: 0,
    FUTURE_DATED_REJECTED: 0,
  };
  private stageANeedsReview: number = 0;
  private stageAByReview: Record<StageAReviewReason, number> = {
    AMBIGUOUS_EMPLOYER: 0,
    AMBIGUOUS_LOCATION: 0,
    CONFLICTING_GEOGRAPHY: 0,
    INSUFFICIENT_METADATA: 0,
  };

  // Stage B metrics
  private stageBTotal: number = 0;
  private stageBAutoClassified: number = 0;
  private stageBNeedsReview: number = 0;
  private stageBLowConfidence: number = 0;
  private stageBByCategory: Record<string, number> = {};
  private stageBBySpecialization: Record<string, number> = {};
  private stageBConfidenceBuckets: ConfidenceBuckets = {
    '0.00-0.49': 0,
    '0.50-0.69': 0,
    '0.70-0.79': 0,
    '0.80-0.89': 0,
    '0.90-1.00': 0,
  };

  // Outcomes
  private addedCount: number = 0;
  private updatedCount: number = 0;
  private closedCount: number = 0;
  private staleCount: number = 0;
  private mandatoryAuditFailures: number = 0;
  private emergencyCloseFailures: number = 0;
  private raceCollisionRecoveries: number = 0;

  // Data quality
  private missingPostedAtCount: number = 0;
  private missingDescriptionCount: number = 0;
  private invalidApplyUrlCount: number = 0;
  private missingMetadataCount: number = 0;
  private paginationFailureCount: number = 0;

  constructor(employer: VerifiedEmployerConfig) {
    this.eventId = `sync_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    this.startedAt = new Date();
    this.employer = employer;
  }

  recordFetchResult(payloads: RawJobPayload[], metrics?: AdapterFetchMetrics): void {
    try {
      this.fetchSuccess = true;
      this.totalFetched = payloads.length;
      if (metrics) {
        this.fetchMetrics = { ...metrics };
        if (metrics.paginationFailed) {
          this.paginationFailureCount++;
        }
      } else {
        this.fetchMetrics.pagesFetched = 1;
        this.fetchMetrics.paginationCompleted = true;
      }
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording fetch result:', err);
    }
  }

  recordFetchFailure(error: string, metrics?: AdapterFetchMetrics): void {
    try {
      this.fetchSuccess = false;
      this.fetchError = error;
      if (metrics) {
        this.fetchMetrics = { ...metrics };
        if (metrics.paginationFailed) {
          this.paginationFailureCount++;
        }
      }
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording fetch failure:', err);
    }
  }

  recordDataQuality(raw: RawJobPayload): void {
    try {
      if (!raw.postedAt) {
        this.missingPostedAtCount++;
      }
      if (!raw.descriptionRaw || raw.descriptionRaw.trim().length === 0) {
        this.missingDescriptionCount++;
      }
      if (!raw.applyUrl || !raw.applyUrl.startsWith('http')) {
        this.invalidApplyUrlCount++;
      }
      if (!raw.title || raw.title.trim().length === 0 || !raw.companyName) {
        this.missingMetadataCount++;
      }
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording data quality:', err);
    }
  }

  recordStageA(raw: RawJobPayload, eligibility: StageAEligibilityResult): void {
    try {
      this.stageATotal++;
      if (eligibility.outcome === 'ELIGIBLE') {
        this.stageAEligible++;
      } else if (eligibility.outcome === 'INELIGIBLE') {
        this.stageAIneligible++;
        const reason = eligibility.exclusionReason as StageAExclusionReason | undefined;
        if (reason && this.stageAByExclusion[reason] !== undefined) {
          this.stageAByExclusion[reason]++;
        }
      } else if (eligibility.outcome === 'NEEDS_HUMAN_REVIEW') {
        this.stageANeedsReview++;
        const reason = eligibility.reviewReason as StageAReviewReason | undefined;
        if (reason && this.stageAByReview[reason] !== undefined) {
          this.stageAByReview[reason]++;
        }
      }
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording Stage A:', err);
    }
  }

  recordStageB(raw: RawJobPayload, taxonomyResult: TaxonomyClassificationResult): void {
    try {
      this.stageBTotal++;
      if (taxonomyResult.status === 'AUTO_CLASSIFIED') {
        this.stageBAutoClassified++;
      } else if (taxonomyResult.status === 'NEEDS_HUMAN_REVIEW') {
        this.stageBNeedsReview++;
      } else if (taxonomyResult.status === 'LOW_CONFIDENCE') {
        this.stageBLowConfidence++;
      }

      if (taxonomyResult.primaryCategory) {
        this.stageBByCategory[taxonomyResult.primaryCategory] =
          (this.stageBByCategory[taxonomyResult.primaryCategory] || 0) + 1;
      }

      if (taxonomyResult.primarySpecialization) {
        this.stageBBySpecialization[taxonomyResult.primarySpecialization] =
          (this.stageBBySpecialization[taxonomyResult.primarySpecialization] || 0) + 1;
      }

      const bucket = getConfidenceBucket(taxonomyResult.confidence);
      this.stageBConfidenceBuckets[bucket]++;
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording Stage B:', err);
    }
  }

  recordOutcome(type: 'added' | 'updated' | 'closed' | 'stale'): void {
    try {
      if (type === 'added') this.addedCount++;
      else if (type === 'updated') this.updatedCount++;
      else if (type === 'closed') this.closedCount++;
      else if (type === 'stale') this.staleCount++;
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording outcome:', err);
    }
  }

  recordMandatoryAuditFailure(externalId: string, err: any): void {
    try {
      this.mandatoryAuditFailures++;
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording audit failure:', err);
    }
  }

  recordEmergencyCloseFailure(externalId: string, err: any): void {
    try {
      this.emergencyCloseFailures++;
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording emergency close failure:', err);
    }
  }

  recordRaceCollisionRecovery(externalId: string): void {
    try {
      this.raceCollisionRecoveries++;
    } catch (err: any) {
      console.error('[IngestionTelemetryCollector] Error recording race collision recovery:', err);
    }
  }

  buildTelemetry(syncError?: string): EmployerSyncTelemetry {
    const completedAt = new Date();
    const durationMs = completedAt.getTime() - this.startedAt.getTime();

    const discardedCount = this.stageAIneligible + this.stageBLowConfidence;

    return {
      eventId: this.eventId,
      eventName: 'job_ingestion.employer_sync.completed',
      timestamp: completedAt.toISOString(),
      employer: {
        employerId: this.employer.id,
        employerName: this.employer.name,
        provider: this.employer.provider,
        boardToken: this.employer.boardToken,
      },
      timing: {
        startedAt: this.startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
        durationMs,
      },
      fetch: {
        success: this.fetchSuccess,
        ...(this.fetchError || syncError ? { error: this.fetchError || syncError } : {}),
        totalFetched: this.totalFetched,
        pagination: {
          isPaginated: this.employer.provider === 'LEVER',
          pagesFetched: this.fetchMetrics.pagesFetched,
          completed: this.fetchMetrics.paginationCompleted,
          failed: this.fetchMetrics.paginationFailed,
          ...(this.fetchMetrics.failureReason ? { failureReason: this.fetchMetrics.failureReason } : {}),
        },
        http: {
          retryCount: this.fetchMetrics.retryCount,
          rateLimitEvents: this.fetchMetrics.rateLimitEvents,
          ...(this.fetchMetrics.lastRateLimitReset !== undefined
            ? { lastRateLimitReset: this.fetchMetrics.lastRateLimitReset }
            : {}),
        },
      },
      stageA: {
        totalEvaluated: this.stageATotal,
        eligibleCount: this.stageAEligible,
        ineligibleCount: this.stageAIneligible,
        byExclusionReason: { ...this.stageAByExclusion },
        needsHumanReviewCount: this.stageANeedsReview,
        byReviewReason: { ...this.stageAByReview },
      },
      stageB: {
        totalEvaluated: this.stageBTotal,
        autoClassifiedCount: this.stageBAutoClassified,
        needsHumanReviewCount: this.stageBNeedsReview,
        lowConfidenceCount: this.stageBLowConfidence,
        byPrimaryCategory: { ...this.stageBByCategory },
        byPrimarySpecialization: { ...this.stageBBySpecialization },
        confidenceBuckets: { ...this.stageBConfidenceBuckets },
      },
      outcomes: {
        addedCount: this.addedCount,
        updatedCount: this.updatedCount,
        closedCount: this.closedCount,
        discardedCount,
        staleCount: this.staleCount,
        mandatoryAuditFailures: this.mandatoryAuditFailures,
        emergencyCloseFailures: this.emergencyCloseFailures,
        raceCollisionRecoveries: this.raceCollisionRecoveries,
      },
      dataQuality: {
        missingPostedAtCount: this.missingPostedAtCount,
        missingDescriptionCount: this.missingDescriptionCount,
        invalidApplyUrlCount: this.invalidApplyUrlCount,
        missingMetadataCount: this.missingMetadataCount,
        paginationFailureCount: this.paginationFailureCount,
      },
    };
  }
}

// ============================================================================
// Ingestion Telemetry Service (Singleton Registry & Structured Emitter)
// ============================================================================

export class IngestionTelemetryService {
  private static readonly MAX_HISTORY_SIZE = 100;
  private static syncHistory: EmployerSyncTelemetry[] = [];
  private static isLoggingEnabled = true;

  static setLoggingEnabled(enabled: boolean): void {
    this.isLoggingEnabled = enabled;
  }

  static createCollector(employer: VerifiedEmployerConfig): IngestionTelemetryCollector {
    return new IngestionTelemetryCollector(employer);
  }

  /**
   * Emits structured JSON log and saves to in-memory circular buffer.
   * Guaranteed never to throw an exception to callers.
   */
  static recordSync(telemetry: EmployerSyncTelemetry): void {
    try {
      // 1. Maintain in-memory circular history buffer
      this.syncHistory.push(telemetry);
      if (this.syncHistory.length > this.MAX_HISTORY_SIZE) {
        this.syncHistory.shift();
      }

      // 2. Emit structured log entry for observability pipelines
      if (this.isLoggingEnabled) {
        console.info(
          `[TELEMETRY] [job_ingestion.employer_sync.completed] ${JSON.stringify(telemetry)}`
        );
      }
    } catch (err: any) {
      console.error('[IngestionTelemetryService] Failed to record sync telemetry:', err);
    }
  }

  static getRecentHistory(limit: number = 20): EmployerSyncTelemetry[] {
    try {
      return this.syncHistory.slice(-limit).reverse();
    } catch {
      return [];
    }
  }

  static getLatestForEmployer(employerId: string): EmployerSyncTelemetry | null {
    try {
      for (let i = this.syncHistory.length - 1; i >= 0; i--) {
        if (this.syncHistory[i].employer.employerId === employerId) {
          return this.syncHistory[i];
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  static clearHistory(): void {
    this.syncHistory = [];
  }
}
