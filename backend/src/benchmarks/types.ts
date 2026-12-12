/**
 * PATHWAY.ECO Jobs — Phase 2, Gate 4A: Classifier Benchmark Types & Schemas
 *
 * Defines strongly typed interfaces, discriminated unions, and metadata contracts
 * for the two-stage benchmark dataset evaluation pipeline.
 *
 * Single Source of Truth: Imports approved categories and specializations directly
 * from authoritativeRegistry.ts. Does not redefine or duplicate taxonomy structures.
 */

import {
  APPROVED_CATEGORY_IDS,
  ApprovedCategoryId,
  APPROVED_SPECIALIZATION_IDS,
  AUTHORITATIVE_CATEGORIES,
  AUTHORITATIVE_SPECIALIZATIONS,
  CategoryDefinition,
  SpecializationDefinition,
  getCategoryById,
  getSpecializationById,
} from '../services/jobs/taxonomy/authoritativeRegistry';

// Re-export core registry types to preserve single source of truth
export {
  APPROVED_CATEGORY_IDS,
  APPROVED_SPECIALIZATION_IDS,
  AUTHORITATIVE_CATEGORIES,
  AUTHORITATIVE_SPECIALIZATIONS,
  getCategoryById,
  getSpecializationById,
};
export type {
  ApprovedCategoryId,
  CategoryDefinition,
  SpecializationDefinition,
};

/**
 * Approved Specialization identifier.
 * Backed by the 74 specializations defined in authoritativeRegistry.ts.
 */
export type ApprovedSpecializationId = SpecializationDefinition['id'];

// ============================================================================
// 1. Raw Benchmark Job Payload & Source Provenance
// ============================================================================

export type BenchmarkSourceProvider =
  | 'GREENHOUSE'
  | 'LEVER'
  | 'SMARTRECRUITERS'
  | 'CUSTOM_PORTAL'
  | 'GOV_PUBLIC_BULLETIN';

export interface BenchmarkRawJobPayload {
  /** Unique benchmark record identifier (e.g. "JOB-2026-0001", "CTRL-2026-0001") */
  recordId: string;
  /** Approved ATS provider or public source */
  source: BenchmarkSourceProvider;
  /** Board identifier, company token, or publishing authority slug */
  sourceBoardToken: string;
  /** Exact HTTP/HTTPS URL from which the payload was retrieved */
  sourceEndpoint: string;
  /** Verified legal or trading name of the hiring entity */
  employer: string;
  /** Original external job identifier from the ATS */
  externalId: string;
  /** Verbatim job title as advertised */
  title: string;
  /** Verbatim raw job description content (HTML or plain text) */
  descriptionRaw: string;
  /** Verbatim raw location string from ATS */
  locationRaw: string;
  /** Optional workplace type hint ('remote', 'hybrid', 'on-site') */
  workplaceTypeRaw?: string;
  /** Optional employment commitment hint ('full-time', 'contract', etc.) */
  employmentTypeRaw?: string;
  /** Optional department or business unit name */
  departmentRaw?: string;
  /** Direct candidate application URL */
  applyUrl: string;
  /** ISO 8601 UTC timestamp of retrieval */
  collectionTimestamp: string;
  /**
   * Verified original creation or publication timestamp ONLY.
   * Strictly null if ATS only supplies updated_at or modification date,
   * or if no verified original publication timestamp exists.
   * RULE: Never treat updated_at as original publication date.
   */
  originalPublishedAt: string | null;
  /** ISO 8601 UTC timestamp of latest confirmation that job was active */
  lastSeenAt: string;
  /** SHA-256 cryptographic hexadecimal hash of verbatim raw payload */
  rawPayloadHash: string;
  /** Optional verbatim raw JSON object for audit provenance */
  rawJson?: unknown;
}

// ============================================================================
// 2. Stage A — Job Eligibility Annotation Contracts
// ============================================================================

export type StageAEligibilityOutcome =
  | 'ELIGIBLE'
  | 'INELIGIBLE'
  | 'NEEDS_HUMAN_REVIEW';

/**
 * Exactly 4 approved Stage A exclusion reason codes (strictly for INELIGIBLE records).
 */
export const STAGE_A_EXCLUSION_REASONS = [
  'NON_TECHNICAL',
  'FOREIGN_LOCATION',
  'REMOTE_EXCLUDES_INDIA',
  'GOV_PSU_RECRUITMENT',
] as const;

export type StageAExclusionReason = (typeof STAGE_A_EXCLUSION_REASONS)[number];

/**
 * Structured human review reason codes (strictly for NEEDS_HUMAN_REVIEW records).
 * Kept separate from exclusion reason codes.
 */
export const STAGE_A_REVIEW_REASONS = [
  'AMBIGUOUS_LOCATION',
  'AMBIGUOUS_EMPLOYER',
  'CONFLICTING_GEOGRAPHY',
  'INSUFFICIENT_METADATA',
] as const;

export type StageAReviewReason = (typeof STAGE_A_REVIEW_REASONS)[number];

export interface StageAEligibleAnnotation {
  recordId: string;
  annotatorId: string;
  annotatedAt: string;
  outcome: 'ELIGIBLE';
  exclusionReason?: null;
  reviewReason?: null;
  notes?: string;
}

export interface StageAIneligibleAnnotation {
  recordId: string;
  annotatorId: string;
  annotatedAt: string;
  outcome: 'INELIGIBLE';
  exclusionReason: StageAExclusionReason;
  reviewReason?: null;
  exclusionDetails?: string;
  notes?: string;
}

export interface StageANeedsReviewAnnotation {
  recordId: string;
  annotatorId: string;
  annotatedAt: string;
  outcome: 'NEEDS_HUMAN_REVIEW';
  exclusionReason?: null;
  reviewReason: StageAReviewReason;
  reviewRationale: string;
  notes?: string;
}

export type StageAAnnotation =
  | StageAEligibleAnnotation
  | StageAIneligibleAnnotation
  | StageANeedsReviewAnnotation;

// ============================================================================
// 3. Stage B — Technical Taxonomy Annotation Contracts
// ============================================================================

export type StageBTaxonomyOutcome = 'CLASSIFIED' | 'INSUFFICIENT_EVIDENCE';

export type AnnotationUncertaintyLevel =
  | 'CONFIDENT'
  | 'BORDERLINE'
  | 'INSUFFICIENT_EVIDENCE';

export interface StageBClassifiedAnnotation {
  recordId: string;
  annotatorId: string;
  annotatedAt: string;
  outcome: 'CLASSIFIED';
  /** Exactly one approved primary category from authoritativeRegistry.ts */
  primaryCategory: ApprovedCategoryId;
  /** Exactly one approved primary specialization belonging to primaryCategory */
  primarySpecialization: ApprovedSpecializationId;
  /**
   * Zero to two distinct secondary specializations (each != primarySpecialization).
   * Human annotation rule: Requires at least 2 explicit domain skills in the posting text.
   */
  secondarySpecializations: ApprovedSpecializationId[];
  uncertaintyLevel: 'CONFIDENT' | 'BORDERLINE';
  /** Mandatory human justification for primary and secondary selections */
  rationale: string;
  /** Substantive technical terms supporting primary classification */
  primaryEvidenceKeywords: string[];
  /** Substantive technical terms supporting secondary specializations (if any) */
  secondaryEvidenceKeywords?: string[];
}

export interface StageBInsufficientEvidenceAnnotation {
  recordId: string;
  annotatorId: string;
  annotatedAt: string;
  outcome: 'INSUFFICIENT_EVIDENCE';
  primaryCategory: null;
  primarySpecialization: null;
  secondarySpecializations: [];
  uncertaintyLevel: 'INSUFFICIENT_EVIDENCE';
  /** Mandatory technical justification explaining why evidence is insufficient */
  rationale: string;
  primaryEvidenceKeywords?: string[];
  secondaryEvidenceKeywords?: string[];
}

export type StageBTaxonomyAnnotation =
  | StageBClassifiedAnnotation
  | StageBInsufficientEvidenceAnnotation;

// ============================================================================
// 4. Secondary Specialization Policy Bridge Types
// ============================================================================

/**
 * Diagnostic categorization for discrepancies between Gate 3 classifier
 * secondary-specialization admission and human annotator ground truth.
 *
 * Policy Difference:
 * - Gate 3 Classifier: Admits secondary if rawScore >= 0.40 AND (matchedSkills.length >= 2 OR hasTitleAnchor).
 * - Human Annotator: Strictly requires matchedSkills.length >= 2 in text; does not admit purely via title anchor.
 */
export type SecondaryPolicyDiscrepancyType =
  | 'CONSENSUS_SECONDARY'        // Both classifier & human admitted (>= 2 skills present)
  | 'TITLE_ANCHOR_VARIANCE'      // Classifier admitted via title anchor; human rejected (< 2 skills)
  | 'TRUE_MODEL_FALSE_POSITIVE'  // Classifier admitted without title anchor or >= 2 skills
  | 'TRUE_MODEL_FALSE_NEGATIVE'; // Human annotated secondary (>= 2 skills), classifier failed to score/admit

export interface SecondaryDiscrepancyAuditRecord {
  recordId: string;
  specializationId: string;
  discrepancyType: SecondaryPolicyDiscrepancyType;
  classifierHasTitleAnchor: boolean;
  classifierMatchedSkillCount: number;
  classifierRawScore: number;
  humanIdentifiedSkills: string[];
}

// ============================================================================
// 5. Adjudicated Benchmark Records (Ground Truth)
// ============================================================================

export interface StageAAdjudicatedRecord {
  recordId: string;
  employer: string;
  title: string;
  sourceRawPayloadHash: string;
  consensusReached: boolean;
  adjudicatedOutcome: StageAEligibilityOutcome;
  adjudicatedExclusionReason: StageAExclusionReason | null;
  adjudicatedReviewReason: StageAReviewReason | null;
  adjudicatedReviewRationale: string | null;
  adjudicationNotes?: string;
  annotatorReviews: {
    annotator_1: StageAAnnotation;
    annotator_2: StageAAnnotation;
  };
}

export interface StageBAdjudicatedRecord {
  recordId: string;
  employer: string;
  title: string;
  sourceRawPayloadHash: string;
  consensusReached: boolean;
  adjudicatedOutcome: StageBTaxonomyOutcome;
  adjudicatedPrimaryCategory: ApprovedCategoryId | null;
  adjudicatedPrimarySpecialization: ApprovedSpecializationId | null;
  adjudicatedSecondarySpecializations: ApprovedSpecializationId[];
  adjudicationNotes?: string;
  annotatorReviews: {
    annotator_1: StageBTaxonomyAnnotation;
    annotator_2: StageBTaxonomyAnnotation;
  };
}

// ============================================================================
// 6. Dataset Manifest & Integrity Contracts
// ============================================================================

export interface BenchmarkFileManifestEntry {
  filePath: string;
  sha256: string;
  byteSize: number;
  recordCount: number;
  description: string;
}

export interface BenchmarkDatasetManifest {
  manifestVersion: string;
  generatedAt: string;
  temporalCutoffUtc: string;
  summary: {
    stageATotalRecords: number;
    stageAEligibleRecords: number;
    stageAIneligibleControls: number;
    stageBTotalRecords: number;
    categoriesRepresented: number;
    specializationsRepresented: number;
  };
  files: Record<string, BenchmarkFileManifestEntry>;
}

// ============================================================================
// 7. Pure Validation Helpers
// ============================================================================

export interface BenchmarkValidationResult {
  isValid: boolean;
  errors: string[];
}

/**
 * Validates a Stage A annotation against structural, exclusion, and review rules.
 */
export function validateStageAAnnotation(input: unknown): BenchmarkValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== 'object') {
    return { isValid: false, errors: ['Annotation must be a non-null object.'] };
  }

  const ann = input as Record<string, any>;

  if (!ann.recordId || typeof ann.recordId !== 'string') {
    errors.push('recordId is required.');
  }
  if (!ann.annotatorId || typeof ann.annotatorId !== 'string') {
    errors.push('annotatorId is required.');
  }
  if (!ann.annotatedAt || typeof ann.annotatedAt !== 'string') {
    errors.push('annotatedAt is required.');
  }

  const validOutcomes: StageAEligibilityOutcome[] = ['ELIGIBLE', 'INELIGIBLE', 'NEEDS_HUMAN_REVIEW'];
  if (!validOutcomes.includes(ann.outcome)) {
    errors.push(`outcome must be one of: ${validOutcomes.join(', ')}.`);
  }

  if (ann.outcome === 'ELIGIBLE') {
    if (ann.exclusionReason !== null && ann.exclusionReason !== undefined) {
      errors.push('exclusionReason must be null or undefined when outcome is ELIGIBLE.');
    }
    if (ann.reviewReason !== null && ann.reviewReason !== undefined) {
      errors.push('reviewReason must be null or undefined when outcome is ELIGIBLE.');
    }
  } else if (ann.outcome === 'INELIGIBLE') {
    if (!STAGE_A_EXCLUSION_REASONS.includes(ann.exclusionReason)) {
      errors.push(`exclusionReason must be one of the 4 approved codes: ${STAGE_A_EXCLUSION_REASONS.join(', ')}.`);
    }
    if (ann.reviewReason !== null && ann.reviewReason !== undefined) {
      errors.push('reviewReason must be null or undefined when outcome is INELIGIBLE.');
    }
  } else if (ann.outcome === 'NEEDS_HUMAN_REVIEW') {
    if (!STAGE_A_REVIEW_REASONS.includes(ann.reviewReason)) {
      errors.push(`reviewReason must be one of: ${STAGE_A_REVIEW_REASONS.join(', ')}.`);
    }
    if (typeof ann.reviewRationale !== 'string' || ann.reviewRationale.trim().length < 5) {
      errors.push('reviewRationale is required and must be at least 5 characters when outcome is NEEDS_HUMAN_REVIEW.');
    }
    if (ann.exclusionReason !== null && ann.exclusionReason !== undefined) {
      errors.push('exclusionReason must be null or undefined when outcome is NEEDS_HUMAN_REVIEW.');
    }
  }

  return { isValid: errors.length === 0, errors };
}

/**
 * Validates a Stage B taxonomy annotation against structural, registry, and invariant rules.
 */
export function validateStageBTaxonomyAnnotation(input: unknown): BenchmarkValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== 'object') {
    return { isValid: false, errors: ['Annotation must be a non-null object.'] };
  }

  const ann = input as Record<string, any>;

  if (!ann.recordId || typeof ann.recordId !== 'string') {
    errors.push('recordId is required.');
  }
  if (!ann.annotatorId || typeof ann.annotatorId !== 'string') {
    errors.push('annotatorId is required.');
  }
  if (!ann.annotatedAt || typeof ann.annotatedAt !== 'string') {
    errors.push('annotatedAt is required.');
  }
  if (typeof ann.rationale !== 'string' || ann.rationale.trim().length < 5) {
    errors.push('rationale is required and must be at least 5 characters.');
  }

  if (ann.outcome === 'CLASSIFIED') {
    // 1. Primary Category
    const catDef = getCategoryById(ann.primaryCategory);
    if (!catDef) {
      errors.push(`primaryCategory '${ann.primaryCategory}' is not an approved category.`);
    }

    // 2. Primary Specialization
    const specDef = getSpecializationById(ann.primarySpecialization);
    if (!specDef) {
      errors.push(`primarySpecialization '${ann.primarySpecialization}' is not an approved specialization.`);
    } else if (catDef && specDef.category !== ann.primaryCategory) {
      errors.push(`primarySpecialization '${specDef.id}' belongs to category '${specDef.category}', not '${ann.primaryCategory}'.`);
    }

    // 3. Secondary Specializations
    if (!Array.isArray(ann.secondarySpecializations)) {
      errors.push('secondarySpecializations must be an array.');
    } else {
      if (ann.secondarySpecializations.length > 2) {
        errors.push('secondarySpecializations cannot exceed 2 entries.');
      }

      const seen = new Set<string>();
      for (const sec of ann.secondarySpecializations) {
        if (!getSpecializationById(sec)) {
          errors.push(`secondarySpecialization '${sec}' is not an approved specialization.`);
        }
        if (sec === ann.primarySpecialization) {
          errors.push(`secondarySpecialization '${sec}' cannot be identical to primarySpecialization.`);
        }
        if (seen.has(sec)) {
          errors.push(`duplicate secondarySpecialization '${sec}' found.`);
        }
        seen.add(sec);
      }
    }

    // 4. Evidence keywords
    if (!Array.isArray(ann.primaryEvidenceKeywords) || ann.primaryEvidenceKeywords.length === 0) {
      errors.push('primaryEvidenceKeywords must be a non-empty array for CLASSIFIED outcome.');
    }

    if (ann.uncertaintyLevel !== 'CONFIDENT' && ann.uncertaintyLevel !== 'BORDERLINE') {
      errors.push('uncertaintyLevel must be CONFIDENT or BORDERLINE for CLASSIFIED outcome.');
    }
  } else if (ann.outcome === 'INSUFFICIENT_EVIDENCE') {
    if (ann.primaryCategory !== null) {
      errors.push('primaryCategory must be strictly null when outcome is INSUFFICIENT_EVIDENCE.');
    }
    if (ann.primarySpecialization !== null) {
      errors.push('primarySpecialization must be strictly null when outcome is INSUFFICIENT_EVIDENCE.');
    }
    if (!Array.isArray(ann.secondarySpecializations) || ann.secondarySpecializations.length !== 0) {
      errors.push('secondarySpecializations must be strictly empty array when outcome is INSUFFICIENT_EVIDENCE.');
    }
    if (ann.uncertaintyLevel !== 'INSUFFICIENT_EVIDENCE') {
      errors.push('uncertaintyLevel must be INSUFFICIENT_EVIDENCE when outcome is INSUFFICIENT_EVIDENCE.');
    }
  } else {
    errors.push("outcome must be either 'CLASSIFIED' or 'INSUFFICIENT_EVIDENCE'.");
  }

  return { isValid: errors.length === 0, errors };
}
