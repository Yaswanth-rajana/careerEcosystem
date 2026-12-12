/**
 * PATHWAY.ECO Jobs — Phase 3, Gate 2: Taxonomy Persistence Validation Schemas
 *
 * Grounded in the Authoritative Taxonomy Registry (authoritativeRegistry.ts).
 * Validates the 5 persisted taxonomy fields on the Job model:
 *   - primaryCategory: string | null
 *   - primarySpecialization: string | null
 *   - secondarySpecializations: string[]
 *   - confidence: number | null
 *   - classificationOutcome: 'AUTO_CLASSIFIED' | 'NEEDS_HUMAN_REVIEW' | 'LOW_CONFIDENCE' | null
 *
 * Enforces relational integrity, uniqueness, array bounds (<= 2),
 * and primary-to-secondary non-identity guards without hardcoding category
 * or specialization dictionaries.
 */

import { z } from 'zod';
import {
  APPROVED_CATEGORY_IDS,
  getCategoryById,
  getSpecializationById,
} from '../services/jobs/taxonomy/authoritativeRegistry';
import { ClassificationOutcome } from '../types/jobs';

// ============================================================================
// 1. Classification Outcome Schema
// ============================================================================

export const CLASSIFICATION_OUTCOMES: readonly [ClassificationOutcome, ...ClassificationOutcome[]] = [
  'AUTO_CLASSIFIED',
  'NEEDS_HUMAN_REVIEW',
  'LOW_CONFIDENCE',
];

export const ClassificationOutcomeSchema = z.enum(CLASSIFICATION_OUTCOMES);

// ============================================================================
// 2. Individual Field Schemas Grounded in Registry
// ============================================================================

/**
 * Validates a category ID against the 12 approved categories in the registry, or allows null.
 */
export const PrimaryCategorySchema = z
  .string()
  .refine((id) => getCategoryById(id) !== null, {
    message: 'Invalid primaryCategory: ID must exist in the authoritative taxonomy category registry.',
  })
  .nullable();

/**
 * Validates a specialization ID against the 74 approved specializations in the registry, or allows null.
 */
export const PrimarySpecializationSchema = z
  .string()
  .refine((id) => getSpecializationById(id) !== null, {
    message: 'Invalid primarySpecialization: ID must exist in the authoritative taxonomy specialization registry.',
  })
  .nullable();

/**
 * Validates a single secondary specialization ID against the 74 approved specializations.
 */
export const SecondarySpecializationItemSchema = z
  .string()
  .refine((id) => getSpecializationById(id) !== null, {
    message: 'Invalid secondarySpecialization item: ID must exist in the authoritative taxonomy specialization registry.',
  });

/**
 * Validates confidence as a finite number in [0.0, 1.0], or allows null.
 */
export const ConfidenceSchema = z
  .number()
  .finite('Confidence must be a finite number.')
  .min(0, 'Confidence cannot be less than 0.0.')
  .max(1, 'Confidence cannot exceed 1.0.')
  .nullable();

// ============================================================================
// 3. Base Taxonomy Schema (Unrefined Object Structure)
// ============================================================================

export const JobTaxonomyBaseSchema = z.object({
  primaryCategory: PrimaryCategorySchema,
  primarySpecialization: PrimarySpecializationSchema,
  secondarySpecializations: z
    .array(SecondarySpecializationItemSchema)
    .max(2, 'Maximum of 2 secondary specializations are permitted.')
    .default([]),
  confidence: ConfidenceSchema,
  classificationOutcome: ClassificationOutcomeSchema.nullable(),
});

// ============================================================================
// 4. Complete Taxonomy Persistence Record Schema (With Relational Refinements)
// ============================================================================

export const JobTaxonomyPersistenceSchema = JobTaxonomyBaseSchema.superRefine((data, ctx) => {
  // Rule 1: A non-null primary specialization requires a non-null primary category
  if (data.primarySpecialization !== null) {
    if (data.primaryCategory === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['primaryCategory'],
        message: 'primaryCategory cannot be null when primarySpecialization is defined.',
      });
    } else {
      // Rule 2: Primary specialization must belong to the selected primary category
      const specDef = getSpecializationById(data.primarySpecialization);
      if (specDef && specDef.category !== data.primaryCategory) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['primarySpecialization'],
          message: `primarySpecialization "${data.primarySpecialization}" belongs to category "${specDef.category}", but primaryCategory is set to "${data.primaryCategory}".`,
        });
      }
    }
  }

  // Rule 3: Secondary specializations must be mutually unique (no duplicates)
  const secondaries = data.secondarySpecializations;
  const uniqueSecondaries = new Set(secondaries);
  if (uniqueSecondaries.size !== secondaries.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['secondarySpecializations'],
      message: 'secondarySpecializations must not contain duplicate specializations.',
    });
  }

  // Rule 4: Secondary specializations must not duplicate the primary specialization
  if (data.primarySpecialization !== null && secondaries.includes(data.primarySpecialization)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['secondarySpecializations'],
      message: `secondarySpecializations cannot duplicate the primarySpecialization "${data.primarySpecialization}".`,
    });
  }
});

/**
 * Raw input type accepted by schema (secondarySpecializations is optional before default is applied).
 */
export type JobTaxonomyPersistenceInput = z.input<typeof JobTaxonomyPersistenceSchema>;

/**
 * Parsed output type produced by schema (secondarySpecializations is guaranteed string[]).
 */
export type JobTaxonomyPersistenceOutput = z.infer<typeof JobTaxonomyPersistenceSchema>;

// ============================================================================
// 5. Sparse Update Schema (Guarded for Partial Updates)
// ============================================================================

export const JobTaxonomyUpdateSchema = JobTaxonomyBaseSchema.partial().superRefine((data, ctx) => {
  // Guard 1: Only check category ownership if both fields are provided in the sparse update
  if (data.primarySpecialization !== undefined && data.primarySpecialization !== null) {
    if (data.primaryCategory !== undefined && data.primaryCategory !== null) {
      const specDef = getSpecializationById(data.primarySpecialization);
      if (specDef && specDef.category !== data.primaryCategory) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['primarySpecialization'],
          message: `primarySpecialization "${data.primarySpecialization}" belongs to category "${specDef.category}", but primaryCategory is set to "${data.primaryCategory}".`,
        });
      }
    }
  }

  // Guard 2: Only check secondary uniqueness and disjointness if secondaries are supplied
  if (data.secondarySpecializations !== undefined) {
    const secondaries = data.secondarySpecializations;
    const uniqueSecondaries = new Set(secondaries);
    if (uniqueSecondaries.size !== secondaries.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['secondarySpecializations'],
        message: 'secondarySpecializations must not contain duplicate specializations.',
      });
    }

    if (
      data.primarySpecialization !== undefined &&
      data.primarySpecialization !== null &&
      secondaries.includes(data.primarySpecialization)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['secondarySpecializations'],
        message: `secondarySpecializations cannot duplicate the primarySpecialization "${data.primarySpecialization}".`,
      });
    }
  }
});

export type JobTaxonomyUpdateInput = z.input<typeof JobTaxonomyUpdateSchema>;
export type JobTaxonomyUpdateOutput = z.infer<typeof JobTaxonomyUpdateSchema>;

// ============================================================================
// 6. Helper Functions
// ============================================================================

/**
 * Safely validates a complete taxonomy persistence payload.
 */
export function validateJobTaxonomyPersistence(
  data: unknown
): z.SafeParseReturnType<unknown, JobTaxonomyPersistenceOutput> {
  return JobTaxonomyPersistenceSchema.safeParse(data);
}

/**
 * Safely validates a sparse taxonomy update payload.
 */
export function validateJobTaxonomyUpdate(
  data: unknown
): z.SafeParseReturnType<unknown, JobTaxonomyUpdateOutput> {
  return JobTaxonomyUpdateSchema.safeParse(data);
}
