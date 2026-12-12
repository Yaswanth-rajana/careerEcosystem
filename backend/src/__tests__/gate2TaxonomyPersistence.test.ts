import assert from 'node:assert';
import {
  JobTaxonomyPersistenceSchema,
  JobTaxonomyUpdateSchema,
  JobTaxonomyPersistenceInput,
  JobTaxonomyPersistenceOutput,
} from '../validations/taxonomyPersistenceSchemas';
import {
  APPROVED_CATEGORY_IDS,
  APPROVED_SPECIALIZATION_IDS,
  getSpecializationsByCategory,
} from '../services/jobs/taxonomy/authoritativeRegistry';
import { ClassificationOutcome, JobTaxonomyData } from '../types/jobs';

/**
 * PATHWAY.ECO — Phase 3, Gate 2, Sub-Gate 2D
 * Unit Tests: Taxonomy Persistence Validation Schemas
 *
 * 100% In-Memory Unit Suite.
 * Zero database connections. Zero external calls.
 */

console.log('🧪 Starting Sub-Gate 2D: Taxonomy Persistence Unit Test Suite...\n');

let passed = 0;
let failed = 0;

function it(description: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error(`     Error: ${err.message}`);
    failed++;
  }
}

// ============================================================================
// 1. Authoritative Registry Validation
// ============================================================================
console.log('--- Section 1: Registry Validation ---');

it('1.1 Accepts valid primary category ID from authoritative registry', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: 0.95,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, true);
  if (result.success) {
    assert.strictEqual(result.data.primaryCategory, 'software-development');
  }
});

it('1.2 Rejects unapproved / invalid primary category ID', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'crypto-blockchain-hype',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
  if (!result.success) {
    const errorMsg = result.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /authoritative taxonomy category registry/i);
  }
});

it('1.3 Accepts valid primary specialization belonging to selected category', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'data-analytics',
    primarySpecialization: 'data-science',
    secondarySpecializations: [],
    confidence: 0.88,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, true);
});

it('1.4 Rejects invalid / unregistered primary specialization ID', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'quantum-hacker-spec',
    secondarySpecializations: [],
    confidence: 0.8,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
  if (!result.success) {
    const errorMsg = result.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /authoritative taxonomy specialization registry/i);
  }
});

it('1.5 Rejects primary specialization that does NOT belong to selected primary category', () => {
  // 'data-science' belongs to 'data-analytics', NOT 'software-development'
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'data-science',
    secondarySpecializations: [],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
  if (!result.success) {
    const errorMsg = result.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /belongs to category/i);
  }
});

it('1.6 Rejects primary specialization when primary category is null/omitted in complete record', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: null,
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: 0.85,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
  if (!result.success) {
    const errorMsg = result.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /primaryCategory cannot be null/i);
  }
});

it('1.7 Accepts complete unclassified / legacy document with all null scalars and empty array', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: null,
    primarySpecialization: null,
    secondarySpecializations: [],
    confidence: null,
    classificationOutcome: null,
  });
  assert.strictEqual(result.success, true);
  if (result.success) {
    assert.strictEqual(result.data.primaryCategory, null);
    assert.strictEqual(result.data.primarySpecialization, null);
    assert.deepStrictEqual(result.data.secondarySpecializations, []);
    assert.strictEqual(result.data.confidence, null);
    assert.strictEqual(result.data.classificationOutcome, null);
  }
});

// ============================================================================
// 2. Secondary Specializations Validation
// ============================================================================
console.log('\n--- Section 2: Secondary Specializations ---');

it('2.1 Accepts 0, 1, and 2 valid secondary specializations', () => {
  const zeroSec = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(zeroSec.success, true);

  const oneSec = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['frontend-development'],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(oneSec.success, true);

  const twoSec = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['frontend-development', 'fullstack-development'],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(twoSec.success, true);
});

it('2.2 Rejects more than 2 secondary specializations', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['frontend-development', 'fullstack-development', 'devops-engineering'],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
  if (!result.success) {
    const errorMsg = result.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /maximum of 2/i);
  }
});

it('2.3 Rejects duplicate values within secondary specializations', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['frontend-development', 'frontend-development'],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
  if (!result.success) {
    const errorMsg = result.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /duplicate specializations/i);
  }
});

it('2.4 Rejects secondary specialization that duplicates the primary specialization', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['backend-development'],
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
  if (!result.success) {
    const errorMsg = result.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /cannot duplicate the primarySpecialization/i);
  }
});

it('2.5 Accepts valid cross-category secondary specializations', () => {
  // 'devops-engineering' belongs to 'devops-sre', primary is 'software-development'
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['devops-engineering'],
    confidence: 0.85,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, true);
  if (result.success) {
    assert.deepStrictEqual(result.data.secondarySpecializations, ['devops-engineering']);
  }
});

it('2.6 Rejects unregistered secondary specialization ID', () => {
  const result = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['nonexistent-spec-id'],
    confidence: 0.85,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(result.success, false);
});

// ============================================================================
// 3. Confidence and Classification Outcomes
// ============================================================================
console.log('\n--- Section 3: Confidence and Outcomes ---');

it('3.1 Accepts boundary confidence values 0 and 1', () => {
  const zeroConf = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: 0,
    classificationOutcome: 'LOW_CONFIDENCE',
  });
  assert.strictEqual(zeroConf.success, true);
  if (zeroConf.success) assert.strictEqual(zeroConf.data.confidence, 0);

  const oneConf = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: 1,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(oneConf.success, true);
  if (oneConf.success) assert.strictEqual(oneConf.data.confidence, 1);
});

it('3.2 Rejects confidence values below 0 or above 1', () => {
  const belowZero = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: -0.01,
    classificationOutcome: 'LOW_CONFIDENCE',
  });
  assert.strictEqual(belowZero.success, false);

  const aboveOne = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: 1.05,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(aboveOne.success, false);
});

it('3.3 Rejects NaN and Infinity confidence values', () => {
  const nanConf = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: NaN,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(nanConf.success, false);

  const infConf = JobTaxonomyPersistenceSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: [],
    confidence: Infinity,
    classificationOutcome: 'AUTO_CLASSIFIED',
  });
  assert.strictEqual(infConf.success, false);
});

it('3.4 Accepts all three approved classification outcomes', () => {
  const outcomes: ClassificationOutcome[] = [
    'AUTO_CLASSIFIED',
    'NEEDS_HUMAN_REVIEW',
    'LOW_CONFIDENCE',
  ];

  for (const outcome of outcomes) {
    const result = JobTaxonomyPersistenceSchema.safeParse({
      primaryCategory: 'software-development',
      primarySpecialization: 'backend-development',
      secondarySpecializations: [],
      confidence: 0.8,
      classificationOutcome: outcome,
    });
    assert.strictEqual(result.success, true, `Outcome "${outcome}" should be accepted`);
    if (result.success) {
      assert.strictEqual(result.data.classificationOutcome, outcome);
    }
  }
});

it('3.5 Rejects unsupported classification outcomes', () => {
  const unsupported = ['APPROVED', 'REJECTED', 'PENDING', 'HUMAN_OVERRIDE', 'MANUAL'];

  for (const outcome of unsupported) {
    const result = JobTaxonomyPersistenceSchema.safeParse({
      primaryCategory: 'software-development',
      primarySpecialization: 'backend-development',
      secondarySpecializations: [],
      confidence: 0.8,
      classificationOutcome: outcome,
    });
    assert.strictEqual(result.success, false, `Outcome "${outcome}" must be rejected`);
  }
});

// ============================================================================
// 4. Input/Output Semantics & Sparse Updates
// ============================================================================
console.log('\n--- Section 4: Input/Output & Sparse Updates ---');

it('4.1 Complete-record parsing defaults omitted secondarySpecializations to []', () => {
  const rawInput: JobTaxonomyPersistenceInput = {
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    // secondarySpecializations omitted
    confidence: 0.9,
    classificationOutcome: 'AUTO_CLASSIFIED',
  };

  const parsed = JobTaxonomyPersistenceSchema.parse(rawInput);
  const output: JobTaxonomyPersistenceOutput = parsed;
  assert.deepStrictEqual(output.secondarySpecializations, []);
});

it('4.2 Preserves strict TypeScript types and JobTaxonomyData compliance', () => {
  const validData: JobTaxonomyData = {
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
    secondarySpecializations: ['devops-engineering'],
    confidence: 0.92,
    classificationOutcome: 'AUTO_CLASSIFIED',
  };

  const parsed = JobTaxonomyPersistenceSchema.parse(validData);
  assert.strictEqual(parsed.primaryCategory, validData.primaryCategory);
  assert.strictEqual(parsed.primarySpecialization, validData.primarySpecialization);
  assert.deepStrictEqual(parsed.secondarySpecializations, validData.secondarySpecializations);
  assert.strictEqual(parsed.confidence, validData.confidence);
  assert.strictEqual(parsed.classificationOutcome, validData.classificationOutcome);
});

it('4.3 Sparse update schema validates without runtime exceptions (.partial().superRefine)', () => {
  // Update only confidence
  const confUpdate = JobTaxonomyUpdateSchema.safeParse({ confidence: 0.99 });
  assert.strictEqual(confUpdate.success, true);
  if (confUpdate.success) {
    assert.strictEqual(confUpdate.data.confidence, 0.99);
    assert.strictEqual(confUpdate.data.primaryCategory, undefined);
  }

  // Update only outcome
  const outcomeUpdate = JobTaxonomyUpdateSchema.safeParse({ classificationOutcome: 'NEEDS_HUMAN_REVIEW' });
  assert.strictEqual(outcomeUpdate.success, true);

  // Update only secondary specializations
  const secUpdate = JobTaxonomyUpdateSchema.safeParse({ secondarySpecializations: ['devops-engineering'] });
  assert.strictEqual(secUpdate.success, true);
  if (secUpdate.success) {
    assert.deepStrictEqual(secUpdate.data.secondarySpecializations, ['devops-engineering']);
  }
});

it('4.4 Sparse update rejects invalid individual field values', () => {
  const invalidConf = JobTaxonomyUpdateSchema.safeParse({ confidence: 1.5 });
  assert.strictEqual(invalidConf.success, false);

  const invalidCat = JobTaxonomyUpdateSchema.safeParse({ primaryCategory: 'nonexistent-cat' });
  assert.strictEqual(invalidCat.success, false);

  const invalidOutcome = JobTaxonomyUpdateSchema.safeParse({ classificationOutcome: 'UNKNOWN' });
  assert.strictEqual(invalidOutcome.success, false);
});

it('4.5 Sparse update enforces relational constraints when both category and specialization are provided', () => {
  const mismatched = JobTaxonomyUpdateSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'data-science', // belongs to data-analytics
  });
  assert.strictEqual(mismatched.success, false);
  if (!mismatched.success) {
    const errorMsg = mismatched.error.errors.map((e) => e.message).join('; ');
    assert.match(errorMsg, /belongs to category/i);
  }

  const matched = JobTaxonomyUpdateSchema.safeParse({
    primaryCategory: 'software-development',
    primarySpecialization: 'backend-development',
  });
  assert.strictEqual(matched.success, true);
});

// ============================================================================
// Summary
// ============================================================================
console.log('\n======================================================================');
console.log(`Unit Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
console.log('======================================================================');

if (failed > 0) {
  process.exit(1);
}
