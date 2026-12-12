import { StageAEligibilityResult } from './jobEligibilityValidator';
import {
  TaxonomyClassificationResult,
} from './taxonomy/taxonomyClassifier';
import { DescriptionCompleteness, assessDescriptionCompleteness } from './jobDescriptionNormalizer';
import { RawJobPayload } from './types';

// ============================================================================
// Structured Reason Codes & Automated Pipeline Outcomes (Zero Human Review)
// ============================================================================

export type SuppressionReasonCode =
  | 'MISSING_DESCRIPTION'
  | 'DESCRIPTION_INCOMPLETE'
  | 'LOW_CLASSIFICATION_CONFIDENCE'
  | 'EMPLOYER_UNVERIFIED'
  | 'LOCATION_UNVERIFIED'
  | 'INVALID_APPLICATION_DESTINATION'
  | 'POSSIBLE_DUPLICATE'
  | 'AMBIGUOUS_RESPONSIBILITIES'
  | 'MAX_RETRY_ATTEMPTS_EXHAUSTED';

export type PipelineDecisionOutcome =
  | 'AUTO_PUBLISH'
  | 'SUPPRESS_AND_RETRY'
  | 'REJECT';

export const DEFAULT_MAX_RETRY_ATTEMPTS = 5;
export const BASE_RETRY_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour
export const MAX_RETRY_BACKOFF_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface UrlValidationResult {
  valid: boolean;
  reason?: string;
}

export interface EmployerVerificationResult {
  verified: boolean;
  isAggregatorOrStaffing: boolean;
  reason?: string;
}

export interface DuplicateCandidate {
  id: string;
  source: string;
  externalId: string | null;
  title: string;
  company: string;
  city: string | null;
}

export interface AutomatedVerificationInput {
  raw: RawJobPayload;
  resolvedCompanyName: string;
  cleanDescription: string;
  skills: string[];
  responsibilities: string[];
  requirements: string[];
  eligibility: StageAEligibilityResult;
  taxonomy: TaxonomyClassificationResult;
  existingActiveCandidates?: DuplicateCandidate[];
  skipUrlCheck?: boolean;
}

export interface AutomatedVerificationDecision {
  outcome: PipelineDecisionOutcome;
  classificationOutcome: 'AUTO_CLASSIFIED' | 'SUPPRESSED_RETRY' | 'REJECTED';
  targetStatus: 'PUBLISHED' | 'SUPPRESSED' | 'CLOSED';
  jobVerified: boolean;
  reasonCodes: SuppressionReasonCode[];
  rejectionReason?: string;
  duplicateOfId?: string;
  evidence: {
    technologyVerified: boolean;
    employerVerified: boolean;
    indiaEligible: boolean;
    freshnessValid: boolean;
    applyUrlValid: boolean;
    duplicateDetected: boolean;
    confidence: number;
    primaryCategory: string | null;
    primarySpecialization: string | null;
    explanation: string;
  };
}

export interface RetryEvaluationResult {
  action: 'AUTO_PUBLISH' | 'RESCHEDULE' | 'REJECT';
  attempt: number;
  nextRetryAt: Date | null;
  decision: AutomatedVerificationDecision;
}

// ============================================================================
// Aggregator & Staffing Agency Patterns (Stage C)
// ============================================================================

const THIRD_PARTY_AGGREGATOR_COMPANY_PATTERNS = [
  /\bjobgether\b/i,
  /\btalent\.com\b/i,
  /\bjooble\b/i,
  /\bwhatjobs\b/i,
  /\bsimplyhired\b/i,
];

const STAFFING_AGENCY_COMPANY_PATTERNS = [
  /\bhr\s+solutions\b/i,
  /\bstaffing\b/i,
  /\brecruitment\s+(services|solutions|agency|partners)\b/i,
  /\bmanpower\b/i,
  /\bplacement\s+services\b/i,
  /\btalent\s+(acquisition\s+partners|solutions)\b/i,
];

const UNDISCLOSED_EMPLOYER_DESCRIPTION_PATTERNS = [
  /\blisted\s+on\s+behalf\s+of\s+a\s+partner\s+company\b/i,
  /\bon\s+behalf\s+of\s+(our|a)\s+(client|confidential\s+client|partner)\b/i,
  /\bundisclosed\s+(client|employer)\b/i,
];

const SUSPICIOUS_URL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  'example.com',
  'example.org',
  'test.com',
  'invalid',
]);

// ============================================================================
// Automated Job Verification Service
// ============================================================================

export class AutomatedJobVerificationService {
  /**
   * Computes next exponential-backoff retry timestamp with a minimum cooldown
   * of 1 hour and a maximum backoff cap of 24 hours.
   */
  static computeNextRetryAt(attempt: number, now: Date = new Date()): Date {
    const safeAttempt = Math.max(1, Math.floor(attempt));
    const delayMs = Math.min(
      MAX_RETRY_BACKOFF_MS,
      BASE_RETRY_COOLDOWN_MS * Math.pow(2, safeAttempt - 1)
    );
    return new Date(now.getTime() + delayMs);
  }

  /**
   * Stage C: Verify employer identity and detect third-party aggregators or
   * staffing agencies listing on behalf of undisclosed employers.
   */
  static verifyEmployer(companyName: string, cleanDescription: string): EmployerVerificationResult {
    const trimmed = (companyName || '').trim();
    if (!trimmed || trimmed.length < 2 || /^(unknown|confidential|n\/a|na|none)$/i.test(trimmed)) {
      return {
        verified: false,
        isAggregatorOrStaffing: false,
        reason: 'Missing or undisclosed employer name',
      };
    }

    for (const pat of THIRD_PARTY_AGGREGATOR_COMPANY_PATTERNS) {
      if (pat.test(trimmed)) {
        return {
          verified: false,
          isAggregatorOrStaffing: true,
          reason: `Third-party job aggregator detected: "${trimmed}"`,
        };
      }
    }

    for (const pat of STAFFING_AGENCY_COMPANY_PATTERNS) {
      if (pat.test(trimmed)) {
        return {
          verified: false,
          isAggregatorOrStaffing: true,
          reason: `Third-party staffing/recruitment agency detected: "${trimmed}"`,
        };
      }
    }

    for (const pat of UNDISCLOSED_EMPLOYER_DESCRIPTION_PATTERNS) {
      if (pat.test(cleanDescription || '')) {
        return {
          verified: false,
          isAggregatorOrStaffing: true,
          reason: 'Description indicates listing on behalf of an undisclosed partner/client',
        };
      }
    }

    return { verified: true, isAggregatorOrStaffing: false };
  }

  /**
   * Stage F: Validate HTTPS application URL structure without assuming
   * HTTP 200 alone proves a listing is genuine.
   */
  static validateApplicationUrl(applyUrl?: string | null): UrlValidationResult {
    if (!applyUrl || typeof applyUrl !== 'string' || !applyUrl.trim()) {
      return { valid: false, reason: 'Missing application URL' };
    }

    let parsed: URL;
    try {
      parsed = new URL(applyUrl.trim());
    } catch {
      return { valid: false, reason: 'Malformed application URL' };
    }

    if (parsed.protocol !== 'https:') {
      return { valid: false, reason: `Non-HTTPS application URL rejected (${parsed.protocol})` };
    }

    const host = parsed.hostname.toLowerCase();
    if (!host || SUSPICIOUS_URL_HOSTS.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
      return { valid: false, reason: `Suspicious or non-routable application host (${host})` };
    }

    if (/^(javascript|data):/i.test(applyUrl.trim())) {
      return { valid: false, reason: 'Unsafe application URL scheme' };
    }

    return { valid: true };
  }

  /**
   * Normalize company/title/city keys for careful cross-provider duplicate detection.
   * Never merges unrelated jobs solely because titles are similar.
   */
  static normalizeIdentityPart(value?: string | null): string {
    return (value || '')
      .toLowerCase()
      .replace(/\b(private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|inc\.?|llc|corp\.?|corporation|india)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  /**
   * Stage G: Detect exact cross-provider duplicates using normalized (company + title + city).
   */
  static findCrossProviderDuplicate(
    raw: RawJobPayload,
    resolvedCompanyName: string,
    city: string | null,
    candidates: DuplicateCandidate[]
  ): DuplicateCandidate | null {
    const normCompany = this.normalizeIdentityPart(resolvedCompanyName);
    const normTitle = this.normalizeIdentityPart(raw.title);
    const normCity = this.normalizeIdentityPart(city);

    if (!normCompany || !normTitle) return null;

    for (const cand of candidates) {
      if (cand.source === raw.source && cand.externalId === raw.externalId) {
        continue;
      }

      const candCompany = this.normalizeIdentityPart(cand.company);
      const candTitle = this.normalizeIdentityPart(cand.title);
      const candCity = this.normalizeIdentityPart(cand.city);

      if (candCompany === normCompany && candTitle === normTitle) {
        if (normCity && candCity && normCity !== candCity) {
          continue;
        }
        return cand;
      }
    }

    return null;
  }

  /**
   * Evaluate Stages A–G into one deterministic automated pipeline decision:
   * AUTO_PUBLISH | SUPPRESS_AND_RETRY | REJECT.
   */
  static evaluate(input: AutomatedVerificationInput): AutomatedVerificationDecision {
    const { raw, resolvedCompanyName, cleanDescription, eligibility, taxonomy } = input;
    const reasonCodes: SuppressionReasonCode[] = [];

    const urlCheck = input.skipUrlCheck ? { valid: true } : this.validateApplicationUrl(raw.applyUrl);
    const employerCheck = this.verifyEmployer(resolvedCompanyName, cleanDescription);
    const hasValidPubDate =
      raw.postedAt instanceof Date &&
      !Number.isNaN(raw.postedAt.getTime()) &&
      raw.postedAt.getTime() <= Date.now() + 60_000;

    // 1. Hard Rejections (Stage A INELIGIBLE, Stage B LOW_CONFIDENCE, or invalid/missing URL)
    if (eligibility.outcome === 'INELIGIBLE') {
      return {
        outcome: 'REJECT',
        classificationOutcome: 'REJECTED',
        targetStatus: 'CLOSED',
        jobVerified: false,
        reasonCodes: [],
        rejectionReason: eligibility.exclusionReason || 'STAGE_A_INELIGIBLE',
        evidence: {
          technologyVerified: taxonomy.status === 'AUTO_CLASSIFIED',
          employerVerified: employerCheck.verified,
          indiaEligible: false,
          freshnessValid: false,
          applyUrlValid: urlCheck.valid,
          duplicateDetected: false,
          confidence: taxonomy.confidence,
          primaryCategory: taxonomy.primaryCategory,
          primarySpecialization: taxonomy.primarySpecialization,
          explanation: eligibility.evidence || 'Stage A ineligible',
        },
      };
    }

    if (!urlCheck.valid) {
      return {
        outcome: 'REJECT',
        classificationOutcome: 'REJECTED',
        targetStatus: 'CLOSED',
        jobVerified: false,
        reasonCodes: ['INVALID_APPLICATION_DESTINATION'],
        rejectionReason: urlCheck.reason || 'INVALID_APPLICATION_DESTINATION',
        evidence: {
          technologyVerified: taxonomy.status === 'AUTO_CLASSIFIED',
          employerVerified: employerCheck.verified,
          indiaEligible: eligibility.outcome === 'ELIGIBLE',
          freshnessValid: hasValidPubDate,
          applyUrlValid: false,
          duplicateDetected: false,
          confidence: taxonomy.confidence,
          primaryCategory: taxonomy.primaryCategory,
          primarySpecialization: taxonomy.primarySpecialization,
          explanation: urlCheck.reason || 'Invalid application URL',
        },
      };
    }

    if (taxonomy.status === 'LOW_CONFIDENCE') {
      return {
        outcome: 'REJECT',
        classificationOutcome: 'REJECTED',
        targetStatus: 'CLOSED',
        jobVerified: false,
        reasonCodes: [],
        rejectionReason: 'LOW_CONFIDENCE_NON_TECH',
        evidence: {
          technologyVerified: false,
          employerVerified: employerCheck.verified,
          indiaEligible: eligibility.outcome === 'ELIGIBLE',
          freshnessValid: hasValidPubDate,
          applyUrlValid: true,
          duplicateDetected: false,
          confidence: taxonomy.confidence,
          primaryCategory: null,
          primarySpecialization: null,
          explanation: taxonomy.explanation,
        },
      };
    }

    // 2. Suppress & Retry Checks (Insufficient/ambiguous evidence)
    const completeness: DescriptionCompleteness = assessDescriptionCompleteness(
      cleanDescription,
      raw.source
    );
    if (!cleanDescription || cleanDescription.trim().length < 40 || completeness === 'UNKNOWN') {
      reasonCodes.push('MISSING_DESCRIPTION');
    } else if (completeness === 'PARTIAL' && taxonomy.status !== 'AUTO_CLASSIFIED') {
      reasonCodes.push('DESCRIPTION_INCOMPLETE');
    }

    if (eligibility.outcome === 'NEEDS_HUMAN_REVIEW') {
      if (eligibility.reviewReason === 'AMBIGUOUS_EMPLOYER') {
        reasonCodes.push('EMPLOYER_UNVERIFIED');
      } else {
        reasonCodes.push('LOCATION_UNVERIFIED');
      }
    }

    if (!employerCheck.verified) {
      reasonCodes.push('EMPLOYER_UNVERIFIED');
    }

    if (!hasValidPubDate) {
      reasonCodes.push('LOCATION_UNVERIFIED'); // Missing original date cannot auto-publish
    }

    if (taxonomy.status === 'NEEDS_HUMAN_REVIEW') {
      if (taxonomy.explanation.includes('NEAR_TIE_AMBIGUITY')) {
        reasonCodes.push('AMBIGUOUS_RESPONSIBILITIES');
      } else {
        reasonCodes.push('LOW_CLASSIFICATION_CONFIDENCE');
      }
    }

    const dup = this.findCrossProviderDuplicate(
      raw,
      resolvedCompanyName,
      eligibility.geoData?.city || null,
      input.existingActiveCandidates || []
    );
    if (dup) {
      reasonCodes.push('POSSIBLE_DUPLICATE');
    }

    const uniqueReasons = Array.from(new Set(reasonCodes));

    if (uniqueReasons.length > 0) {
      return {
        outcome: 'SUPPRESS_AND_RETRY',
        classificationOutcome: 'SUPPRESSED_RETRY',
        targetStatus: 'SUPPRESSED',
        jobVerified: false,
        reasonCodes: uniqueReasons,
        duplicateOfId: dup?.id,
        evidence: {
          technologyVerified: taxonomy.status === 'AUTO_CLASSIFIED',
          employerVerified: employerCheck.verified,
          indiaEligible: eligibility.outcome === 'ELIGIBLE',
          freshnessValid: hasValidPubDate,
          applyUrlValid: true,
          duplicateDetected: Boolean(dup),
          confidence: taxonomy.confidence,
          primaryCategory: taxonomy.primaryCategory,
          primarySpecialization: taxonomy.primarySpecialization,
          explanation: dup
            ? `Possible duplicate of ${dup.source}:${dup.id} (${dup.title} @ ${dup.company})`
            : employerCheck.reason || taxonomy.explanation,
        },
      };
    }

    // 3. AUTO_PUBLISH: All Stages A–G verified
    return {
      outcome: 'AUTO_PUBLISH',
      classificationOutcome: 'AUTO_CLASSIFIED',
      targetStatus: 'PUBLISHED',
      jobVerified: true,
      reasonCodes: [],
      evidence: {
        technologyVerified: true,
        employerVerified: true,
        indiaEligible: true,
        freshnessValid: true,
        applyUrlValid: true,
        duplicateDetected: false,
        confidence: taxonomy.confidence,
        primaryCategory: taxonomy.primaryCategory,
        primarySpecialization: taxonomy.primarySpecialization,
        explanation: taxonomy.explanation,
      },
    };
  }

  /**
   * Re-evaluate a previously suppressed listing during automated retry.
   * Escalates to permanent REJECT once maxAttempts is reached.
   */
  static evaluateRetry(
    input: AutomatedVerificationInput,
    currentAttempt: number,
    maxAttempts: number = DEFAULT_MAX_RETRY_ATTEMPTS,
    now: Date = new Date()
  ): RetryEvaluationResult {
    const decision = this.evaluate(input);

    if (decision.outcome === 'AUTO_PUBLISH') {
      return {
        action: 'AUTO_PUBLISH',
        attempt: currentAttempt,
        nextRetryAt: null,
        decision,
      };
    }

    if (decision.outcome === 'REJECT') {
      return {
        action: 'REJECT',
        attempt: currentAttempt,
        nextRetryAt: null,
        decision,
      };
    }

    if (currentAttempt >= maxAttempts) {
      const exhaustedDecision: AutomatedVerificationDecision = {
        ...decision,
        outcome: 'REJECT',
        classificationOutcome: 'REJECTED',
        targetStatus: 'CLOSED',
        jobVerified: false,
        reasonCodes: Array.from(
          new Set<SuppressionReasonCode>([...decision.reasonCodes, 'MAX_RETRY_ATTEMPTS_EXHAUSTED'])
        ),
        rejectionReason: 'MAX_RETRY_ATTEMPTS_EXHAUSTED',
      };
      return {
        action: 'REJECT',
        attempt: currentAttempt,
        nextRetryAt: null,
        decision: exhaustedDecision,
      };
    }

    const nextAttempt = currentAttempt + 1;
    return {
      action: 'RESCHEDULE',
      attempt: nextAttempt,
      nextRetryAt: this.computeNextRetryAt(nextAttempt, now),
      decision,
    };
  }
}
