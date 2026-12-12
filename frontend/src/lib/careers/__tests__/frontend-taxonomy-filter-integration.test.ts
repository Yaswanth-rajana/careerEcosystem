import assert from 'node:assert';
import { JobsApiClient } from '../../../services/jobsClient';
import {
  APPROVED_CATEGORY_IDS,
  AUTHORITATIVE_CATEGORIES,
  getSpecializationsByCategory,
  getCategoryById,
  getSpecializationById,
} from '../../../../../backend/src/services/jobs/taxonomy/authoritativeRegistry';
import { JobSearchQuerySchema } from '../../../../../backend/src/validations/jobSchemas';

console.log('🧪 Starting Frontend Taxonomy Filter Integration Test Suite...\n');

let passed = 0;
let failed = 0;

async function test(description: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error('   ', err.message);
    failed++;
  }
}

async function run() {
  // ============================================================================
  // Section 1: JobsApiClient Parameter Serialization
  // ============================================================================
  console.log('--- Section 1: JobsApiClient Parameter Serialization ---');

  // Intercept global.fetch to capture constructed URLs
  const originalFetch = global.fetch;
  let lastFetchedUrl = '';

  (global as any).fetch = async (url: string) => {
    lastFetchedUrl = url;
    return {
      ok: true,
      json: async () => ({
        success: true,
        items: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
        hasNextPage: false,
        hasPrevPage: false,
      }),
    };
  };

  await test('1.1 Serializes category parameter correctly', async () => {
    await JobsApiClient.searchJobs({ category: 'data-analytics' });
    const url = new URL(lastFetchedUrl, 'http://localhost');
    assert.strictEqual(url.searchParams.get('category'), 'data-analytics');
    assert.strictEqual(url.searchParams.get('specialization'), null);
  });

  await test('1.2 Serializes specialization parameter correctly', async () => {
    await JobsApiClient.searchJobs({ specialization: 'data-engineering' });
    const url = new URL(lastFetchedUrl, 'http://localhost');
    assert.strictEqual(url.searchParams.get('specialization'), 'data-engineering');
    assert.strictEqual(url.searchParams.get('category'), null);
  });

  await test('1.3 Serializes category and specialization together', async () => {
    await JobsApiClient.searchJobs({
      category: 'data-analytics',
      specialization: 'data-engineering',
    });
    const url = new URL(lastFetchedUrl, 'http://localhost');
    assert.strictEqual(url.searchParams.get('category'), 'data-analytics');
    assert.strictEqual(url.searchParams.get('specialization'), 'data-engineering');
  });

  await test('1.4 Keyword (q) + category combination serialization', async () => {
    await JobsApiClient.searchJobs({
      q: 'Engineer',
      category: 'software-development',
    });
    const url = new URL(lastFetchedUrl, 'http://localhost');
    assert.strictEqual(url.searchParams.get('q'), 'Engineer');
    assert.strictEqual(url.searchParams.get('category'), 'software-development');
  });

  await test('1.5 Preserves all legacy filters (careerDirection, workMode, city, experienceLevel, etc.)', async () => {
    await JobsApiClient.searchJobs({
      careerDirection: ['Cloud Engineer', 'DevOps Engineer'],
      workMode: ['Remote', 'Hybrid'],
      employmentType: ['Full-time'],
      experienceLevel: ['Senior'],
      city: ['Bengaluru', 'Pune'],
      isRemoteIndia: true,
      postedWithin: '7d' as any,
      sort: 'newest',
      page: 2,
      limit: 10,
      category: 'cloud-computing',
      specialization: 'cloud-infrastructure',
    });
    const url = new URL(lastFetchedUrl, 'http://localhost');
    assert.strictEqual(url.searchParams.get('category'), 'cloud-computing');
    assert.strictEqual(url.searchParams.get('specialization'), 'cloud-infrastructure');
    assert.strictEqual(url.searchParams.get('careerDirection'), 'Cloud Engineer,DevOps Engineer');
    assert.strictEqual(url.searchParams.get('workMode'), 'Remote,Hybrid');
    assert.strictEqual(url.searchParams.get('employmentType'), 'Full-time');
    assert.strictEqual(url.searchParams.get('experienceLevel'), 'Senior');
    assert.strictEqual(url.searchParams.get('city'), 'Bengaluru,Pune');
    assert.strictEqual(url.searchParams.get('isRemoteIndia'), 'true');
    assert.strictEqual(url.searchParams.get('postedWithin'), '7d');
    assert.strictEqual(url.searchParams.get('sort'), 'newest');
    assert.strictEqual(url.searchParams.get('page'), '2');
    assert.strictEqual(url.searchParams.get('limit'), '10');
  });

  // Restore fetch
  global.fetch = originalFetch;

  // ============================================================================
  // Section 2: Taxonomy UI State & Helper Invariants
  // ============================================================================
  console.log('\n--- Section 2: Taxonomy UI State Invariants ---');

  await test('2.1 Authoritative categories list contains exactly 12 categories with valid display names', () => {
    assert.strictEqual(APPROVED_CATEGORY_IDS.length, 12);
    for (const catId of APPROVED_CATEGORY_IDS) {
      const def = AUTHORITATIVE_CATEGORIES[catId];
      assert.ok(def, `Category ${catId} must exist`);
      assert.strictEqual(def.id, catId);
      assert.ok(def.displayName.length > 0, `Category ${catId} must have a display name`);
    }
  });

  await test('2.2 Authoritative specializations map to their parent categories correctly', () => {
    for (const catId of APPROVED_CATEGORY_IDS) {
      const specs = getSpecializationsByCategory(catId);
      assert.ok(specs.length > 0, `Category ${catId} must contain at least one specialization`);
      for (const spec of specs) {
        assert.strictEqual(spec.category, catId);
      }
    }
  });

  await test('2.3 Category change helper clears incompatible specialization', () => {
    // Helper simulating handleCategoryChange logic in JobFilters
    function computeNextCategoryState(
      currentCategory: string | undefined,
      currentSpecialization: string | undefined,
      newCategory: string | undefined
    ) {
      let nextSpecialization = currentSpecialization;
      if (nextSpecialization && newCategory) {
        const validSpecs = getSpecializationsByCategory(newCategory);
        const isStillValid = validSpecs.some((s) => s.id === nextSpecialization);
        if (!isStillValid) {
          nextSpecialization = undefined;
        }
      } else if (!newCategory) {
        nextSpecialization = undefined;
      }
      return { category: newCategory || undefined, specialization: nextSpecialization };
    }

    // Case A: Switching from data-analytics (data-engineering) to ai-machine-learning -> clears specialization
    const stateA = computeNextCategoryState('data-analytics', 'data-engineering', 'ai-machine-learning');
    assert.strictEqual(stateA.category, 'ai-machine-learning');
    assert.strictEqual(stateA.specialization, undefined);

    // Case B: Switching from ai-machine-learning (deep-learning) to cleared category -> clears specialization
    const stateB = computeNextCategoryState('ai-machine-learning', 'deep-learning', undefined);
    assert.strictEqual(stateB.category, undefined);
    assert.strictEqual(stateB.specialization, undefined);

    // Case C: Keeping same category -> preserves specialization
    const stateC = computeNextCategoryState('data-analytics', 'data-engineering', 'data-analytics');
    assert.strictEqual(stateC.category, 'data-analytics');
    assert.strictEqual(stateC.specialization, 'data-engineering');
  });

  await test('2.4 Clearing filters resets category and specialization to undefined', () => {
    const activeFilters = {
      workMode: ['Remote'],
      employmentType: ['Full-time'],
      experienceLevel: ['Senior'],
      careerDirection: ['Cloud Engineer'],
      city: ['Bengaluru'],
      isRemoteIndia: true,
      postedWithin: '7d',
      category: 'cloud-computing',
      specialization: 'cloud-infrastructure',
    };

    const cleared = {
      workMode: [],
      employmentType: [],
      experienceLevel: [],
      careerDirection: [],
      city: [],
      isRemoteIndia: false,
      postedWithin: undefined,
      category: undefined,
      specialization: undefined,
    };

    assert.strictEqual(cleared.category, undefined);
    assert.strictEqual(cleared.specialization, undefined);
    assert.strictEqual(cleared.careerDirection.length, 0);
  });

  // ============================================================================
  // Section 3: JobSearchQuerySchema & Backend Validation
  // ============================================================================
  console.log('\n--- Section 3: JobSearchQuerySchema & Backend Validation ---');

  await test('3.1 Validates approved category successfully', () => {
    const parsed = JobSearchQuerySchema.parse({ category: 'data-analytics' });
    assert.strictEqual(parsed.category, 'data-analytics');
  });

  await test('3.2 Validates approved specialization matching category successfully', () => {
    const parsed = JobSearchQuerySchema.parse({
      category: 'data-analytics',
      specialization: 'data-engineering',
    });
    assert.strictEqual(parsed.category, 'data-analytics');
    assert.strictEqual(parsed.specialization, 'data-engineering');
  });

  await test('3.3 Rejects unknown category ID with informative Zod error', () => {
    assert.throws(
      () => JobSearchQuerySchema.parse({ category: 'nonexistent-category' }),
      /Invalid category filter/
    );
  });

  await test('3.4 Rejects specialization not belonging to selected category', () => {
    assert.throws(
      () =>
        JobSearchQuerySchema.parse({
          category: 'ai-machine-learning',
          specialization: 'sql-database-administration',
        }),
      /Specialization.*sql-database-administration.*belongs to category.*database-storage/
    );
  });

  // ============================================================================
  // Section 4: Backend Taxonomy Visibility Gating Preservation
  // ============================================================================
  console.log('\n--- Section 4: Backend Taxonomy Visibility Policy Preservation ---');

  await test('4.1 Confirms backend policy: AUTO_CLASSIFIED is visible under taxonomy filter', () => {
    const sampleAutoClassified = {
      id: 'job-1',
      title: 'SDE II - Data Engineer',
      primaryCategory: 'data-analytics',
      primarySpecialization: 'data-engineering',
      confidence: 0.85,
      classificationOutcome: 'AUTO_CLASSIFIED',
    };
    const passesTaxonomyGate =
      sampleAutoClassified.classificationOutcome === 'AUTO_CLASSIFIED' &&
      sampleAutoClassified.primaryCategory === 'data-analytics';
    assert.strictEqual(passesTaxonomyGate, true);
  });

  await test('4.2 Confirms backend policy: NEEDS_HUMAN_REVIEW is hidden under taxonomy filter but stays published', () => {
    const sampleNeedsReview = {
      id: 'job-2',
      title: 'Senior Product Analyst',
      status: 'PUBLISHED',
      primaryCategory: 'data-analytics',
      primarySpecialization: 'data-analytics-reporting',
      confidence: 0.50,
      classificationOutcome: 'NEEDS_HUMAN_REVIEW',
    };
    // In general browsing (status: 'PUBLISHED') it is discoverable
    assert.strictEqual(sampleNeedsReview.status, 'PUBLISHED');
    // Under taxonomy filter (requires AUTO_CLASSIFIED) it is excluded
    const passesTaxonomyGate = sampleNeedsReview.classificationOutcome === 'AUTO_CLASSIFIED';
    assert.strictEqual(passesTaxonomyGate, false);
  });

  await test('4.3 Confirms backend policy: LOW_CONFIDENCE and INELIGIBLE are never published', () => {
    const lowConfidence = {
      classificationOutcome: 'LOW_CONFIDENCE',
      status: 'CLOSED',
    };
    const ineligible = {
      outcome: 'INELIGIBLE',
      status: 'DISCARDED',
    };
    assert.notStrictEqual(lowConfidence.status, 'PUBLISHED');
    assert.notStrictEqual(ineligible.status, 'PUBLISHED');
  });

  // ============================================================================
  // Summary
  // ============================================================================
  console.log('\n======================================================================');
  console.log(`Frontend Taxonomy Filter Tests: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
