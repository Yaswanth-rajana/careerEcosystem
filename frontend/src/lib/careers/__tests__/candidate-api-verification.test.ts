import assert from 'node:assert';
import { JobSearchService } from '../../../../../backend/src/services/jobSearchService';
import { CareerDirectionClassifier, CANONICAL_CAREER_DIRECTIONS } from '../../../../../backend/src/services/jobs/careerDirectionClassifier';
import { JobExpirationService } from '../../../../../backend/src/services/jobExpirationService';
import { JobSearchQuerySchema, CreateJobSchema } from '../../../../../backend/src/validations/jobSchemas';

console.log('🧪 Starting Phase 4: Candidate API Verification & Existing Functionality Regression...\n');

let passed = 0;
let failed = 0;

function it(description: string, fn: () => void | Promise<void>) {
  return (async () => {
    try {
      await fn();
      console.log(`  ✓ PASSED: ${description}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAILED: ${description}`);
      console.error('   ', err);
      failed++;
    }
  })();
}

async function runCandidateApiVerification() {
  // =========================================================================
  // 1. Career Direction Query Normalization (All 10 Directions)
  // =========================================================================
  await it('Candidate API accepts and normalizes all 10 career directions in search queries', () => {
    const all10Directions = Object.values(CANONICAL_CAREER_DIRECTIONS);
    assert.strictEqual(all10Directions.length, 10);

    for (const { slug, title } of all10Directions) {
      // Test query schema parses both title and slug
      const parsedTitle = JobSearchQuerySchema.parse({ careerDirection: title });
      assert.deepStrictEqual(parsedTitle.careerDirection, [title]);

      const parsedSlug = JobSearchQuerySchema.parse({ careerDirection: slug });
      assert.deepStrictEqual(parsedSlug.careerDirection, [slug]);

      // Verify CareerDirectionClassifier normalizes both to the exact canonical slug
      assert.strictEqual(CareerDirectionClassifier.toCanonicalSlug(title), slug);
      assert.strictEqual(CareerDirectionClassifier.toCanonicalSlug(slug), slug);
    }
  });

  // =========================================================================
  // 2. Experience Level Filtering (All 8 Tiers)
  // =========================================================================
  await it('Candidate API supports all 8 experience tiers individually and multi-selected', () => {
    const tiers = ['Internship', 'Fresher', 'Trainee', 'Entry-level', 'Junior', 'Associate', 'Mid-level', 'Senior'];

    for (const tier of tiers) {
      const parsed = JobSearchQuerySchema.parse({ experienceLevel: tier });
      assert.deepStrictEqual(parsed.experienceLevel, [tier]);
    }

    const multi = JobSearchQuerySchema.parse({ experienceLevel: ['Internship', 'Fresher', 'Junior'] });
    assert.deepStrictEqual(multi.experienceLevel, ['Internship', 'Fresher', 'Junior']);
  });

  // =========================================================================
  // 3. Delhi NCR Cluster Query Expansion
  // =========================================================================
  await it('Candidate API city filter expands Delhi NCR to include Gurugram, Noida, Delhi and New Delhi', () => {
    const expanded = JobSearchService.expandCityQuery(['Delhi NCR']);
    assert.ok(expanded.includes('Delhi NCR'));
    assert.ok(expanded.includes('Delhi'));
    assert.ok(expanded.includes('New Delhi'));
    assert.ok(expanded.includes('Gurugram'));
    assert.ok(expanded.includes('Noida'));
    assert.ok(expanded.includes('Gurgaon'));
  });

  // =========================================================================
  // 4. Remote India Filter
  // =========================================================================
  await it('Candidate API correctly validates isRemoteIndia query flag', () => {
    const parsedTrue = JobSearchQuerySchema.parse({ isRemoteIndia: 'true' });
    assert.strictEqual(parsedTrue.isRemoteIndia, true);

    const parsedBool = JobSearchQuerySchema.parse({ isRemoteIndia: true });
    assert.strictEqual(parsedBool.isRemoteIndia, true);

    const parsedFalse = JobSearchQuerySchema.parse({ isRemoteIndia: 'false' });
    assert.strictEqual(parsedFalse.isRemoteIndia, false);
  });

  // =========================================================================
  // 5. 30-Day Expiry Defense
  // =========================================================================
  await it('Guarantees 30-day window threshold calculation excludes expired jobs', () => {
    const now = new Date('2026-11-15T10:00:00Z');
    const threshold = JobExpirationService.getExpirationThreshold(now);

    // Exactly 30 days prior
    const expected = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    assert.strictEqual(threshold.getTime(), expected.getTime());

    // A job posted 31 days ago is expired
    const oldJob = {
      status: 'PUBLISHED',
      publishedAt: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000),
      expiresAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
    };
    assert.strictEqual(JobExpirationService.isJobExpired(oldJob, now), true);

    // A job posted 5 days ago is active
    const activeJob = {
      status: 'PUBLISHED',
      publishedAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000),
      expiresAt: new Date(now.getTime() + 25 * 24 * 60 * 60 * 1000),
    };
    assert.strictEqual(JobExpirationService.isJobExpired(activeJob, now), false);
  });

  // =========================================================================
  // 6. Existing DIRECT Job Functionality Regression
  // =========================================================================
  await it('Existing DIRECT jobs schema validation preserves null externalId and DIRECT source', () => {
    const directJobInput = {
      title: 'Senior Software Engineer',
      company: 'Internal Direct Corp',
      location: 'Bengaluru, India',
      workMode: 'Hybrid',
      employmentType: 'Full-time',
      experienceLevel: 'Senior',
      skills: ['TypeScript', 'Node.js', 'PostgreSQL'],
      description: 'We are seeking an experienced software engineer to lead backend services.',
      responsibilities: ['Build robust APIs', 'Review code'],
      requirements: ['5+ years experience in Node.js'],
      status: 'PUBLISHED',
    };

    const validated = CreateJobSchema.parse(directJobInput);
    assert.strictEqual(validated.title, 'Senior Software Engineer');
    assert.strictEqual(validated.status, 'PUBLISHED');

    // Confirm that DIRECT jobs do not have external applyUrl or externalId
    assert.strictEqual((validated as any).applyUrl, undefined);
    assert.strictEqual((validated as any).externalId, undefined);
  });

  // =========================================================================
  // 7. Combined Query Parameters Validation
  // =========================================================================
  await it('Validates complex multi-dimensional query filters without syntax errors', () => {
    const complexQuery = {
      q: 'kubernetes',
      careerDirection: ['DevOps Engineer', 'Cloud Engineer'],
      city: ['Bengaluru', 'Delhi NCR'],
      experienceLevel: ['Senior', 'Mid-level'],
      workMode: ['Remote', 'Hybrid'],
      isRemoteIndia: 'true',
      sort: 'newest',
      page: '2',
      limit: '15',
    };

    const parsed = JobSearchQuerySchema.parse(complexQuery);
    assert.strictEqual(parsed.q, 'kubernetes');
    assert.deepStrictEqual(parsed.careerDirection, ['DevOps Engineer', 'Cloud Engineer']);
    assert.deepStrictEqual(parsed.city, ['Bengaluru', 'Delhi NCR']);
    assert.deepStrictEqual(parsed.experienceLevel, ['Senior', 'Mid-level']);
    assert.deepStrictEqual(parsed.workMode, ['Remote', 'Hybrid']);
    assert.strictEqual(parsed.isRemoteIndia, true);
    assert.strictEqual(parsed.sort, 'newest');
    assert.strictEqual(parsed.page, 2);
    assert.strictEqual(parsed.limit, 15);
  });

  console.log('\n========================================');
  console.log(`Phase 4 Summary: Passed: ${passed} | Failed: ${failed}`);
  console.log('========================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runCandidateApiVerification().catch(console.error);
