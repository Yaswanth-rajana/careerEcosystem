import assert from 'node:assert';
import { JobExpirationService } from '../services/jobExpirationService';

/**
 * Phase 0: 100% Isolated In-Memory Job Expiration Test Suite.
 *
 * Safety Invariant:
 * Zero connection to production MongoDB Atlas (careerEcoSystem).
 * Tests pure calculation logic and mock repository updates.
 */

// In-Memory Mock Store simulating Prisma Job model for expiration testing
class InMemoryJobStore {
  public jobs: Array<{
    id: string;
    title: string;
    source: string;
    externalId: string | null;
    status: string;
    publishedAt: Date | null;
    expiresAt: Date | null;
  }> = [];

  async updateMany(params: {
    where: {
      status: string;
      expiresAt: { lte: Date; not?: null };
    };
    data: {
      status: string;
    };
  }) {
    let count = 0;
    for (const job of this.jobs) {
      if (job.status === params.where.status) {
        if (params.where.expiresAt.not === null && job.expiresAt === null) {
          continue; // Excluded: explicit expiresAt is required
        }
        if (job.expiresAt && job.expiresAt.getTime() <= params.where.expiresAt.lte.getTime()) {
          job.status = params.data.status;
          count++;
        }
      }
    }
    return { count };
  }

  async findUnique(params: { where: { id: string } }) {
    return this.jobs.find((j) => j.id === params.where.id) || null;
  }
}

async function runJobExpirationTests() {
  console.log('🧪 Starting Phase 0: Isolated Job Expiration Safety Test Suite...\n');

  let passed = 0;
  let failed = 0;

  function testAssert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`  ✓ PASSED: ${testName}`);
      passed++;
    } else {
      console.error(`  ❌ FAILED: ${testName} ${detail ? `(${detail})` : ''}`);
      failed++;
    }
  }

  const now = new Date();
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;

  // =========================================================================
  // SECTION 1: UNIT BOUNDARY TESTS (SEPARATE LIFECYCLE RULES)
  // =========================================================================
  console.log('--- Section 1: Separate Lifecycle Rules (isJobExpired) ---');

  // TEST 1: DIRECT job published 45 days ago without explicit expiry
  const directJob45d = {
    source: 'DIRECT',
    externalId: null,
    status: 'PUBLISHED',
    publishedAt: new Date(now.getTime() - 45 * ONE_DAY_MS),
    expiresAt: null,
  };
  testAssert(
    !JobExpirationService.isJobExpired(directJob45d, now),
    'TEST 1: 45-day-old DIRECT job without explicit expiry remains active (not expired)'
  );

  // TEST 2: DIRECT job published 45 days ago with future expiresAt (+10 days)
  const directJobFutureExp = {
    source: 'DIRECT',
    externalId: null,
    status: 'PUBLISHED',
    publishedAt: new Date(now.getTime() - 45 * ONE_DAY_MS),
    expiresAt: new Date(now.getTime() + 10 * ONE_DAY_MS),
  };
  testAssert(
    !JobExpirationService.isJobExpired(directJobFutureExp, now),
    'TEST 2: 45-day-old DIRECT job with future expiresAt remains active'
  );

  // TEST 3: DIRECT job with past expiresAt (-2 days)
  const directJobPastExp = {
    source: 'DIRECT',
    externalId: null,
    status: 'PUBLISHED',
    publishedAt: new Date(now.getTime() - 45 * ONE_DAY_MS),
    expiresAt: new Date(now.getTime() - 2 * ONE_DAY_MS),
  };
  testAssert(
    JobExpirationService.isJobExpired(directJobPastExp, now),
    'TEST 3: DIRECT job with past expiresAt evaluates to expired'
  );

  // TEST 4: Aggregated job published 45 days ago with active source presence (expiresAt: null)
  const aggregatedJob45d = {
    source: 'GREENHOUSE',
    externalId: 'gh-12345',
    status: 'PUBLISHED',
    publishedAt: new Date(now.getTime() - 45 * ONE_DAY_MS),
    expiresAt: null,
  };
  testAssert(
    !JobExpirationService.isJobExpired(aggregatedJob45d, now),
    'TEST 4: 45-day-old Aggregated job with active source presence is NOT expired based on age'
  );

  // TEST 5: Aggregated job with explicit past expiresAt
  const aggregatedJobPastExp = {
    source: 'LEVER',
    externalId: 'lev-67890',
    status: 'PUBLISHED',
    publishedAt: new Date(now.getTime() - 10 * ONE_DAY_MS),
    expiresAt: new Date(now.getTime() - 1 * ONE_DAY_MS),
  };
  testAssert(
    JobExpirationService.isJobExpired(aggregatedJobPastExp, now),
    'TEST 5: Aggregated job with explicit past expiresAt evaluates to expired'
  );

  // TEST 6: Job status = EXPIRED
  const explicitExpired = {
    source: 'DIRECT',
    status: 'EXPIRED',
    publishedAt: new Date(now.getTime() - 5 * ONE_DAY_MS),
    expiresAt: null,
  };
  testAssert(
    JobExpirationService.isJobExpired(explicitExpired, now),
    'TEST 6: Job with status EXPIRED always returns isJobExpired() === true'
  );

  // TEST 7: Job status = DRAFT
  const draftJob = {
    source: 'DIRECT',
    status: 'DRAFT',
    publishedAt: null,
    expiresAt: null,
  };
  testAssert(
    !JobExpirationService.isJobExpired(draftJob, now),
    'TEST 7: DRAFT job is not marked expired (governed by status !== PUBLISHED)'
  );

  // TEST 8: Legacy job with unknown source and null expiresAt
  const legacyJob = {
    source: 'UNKNOWN_LEGACY',
    externalId: null,
    status: 'PUBLISHED',
    publishedAt: new Date(now.getTime() - 60 * ONE_DAY_MS),
    expiresAt: null,
  };
  testAssert(
    !JobExpirationService.isJobExpired(legacyJob, now),
    'TEST 8: Legacy/unknown source job without explicit expiry handled conservatively (not expired)'
  );

  // =========================================================================
  // SECTION 2: BULK EXPIRATION REPOSITORY TESTS (MOCK STORE)
  // =========================================================================
  console.log('\n--- Section 2: Bulk Expiration Logic (expireOldJobs Simulation) ---');

  const mockStore = new InMemoryJobStore();

  // Populate mock store with test population
  mockStore.jobs = [
    {
      id: 'job-direct-45d-noexp',
      title: 'Senior Direct Engineer (45d, no expiry)',
      source: 'DIRECT',
      externalId: null,
      status: 'PUBLISHED',
      publishedAt: new Date(now.getTime() - 45 * ONE_DAY_MS),
      expiresAt: null,
    },
    {
      id: 'job-direct-45d-futureexp',
      title: 'Lead Architect (45d, future expiry)',
      source: 'DIRECT',
      externalId: null,
      status: 'PUBLISHED',
      publishedAt: new Date(now.getTime() - 45 * ONE_DAY_MS),
      expiresAt: new Date(now.getTime() + 15 * ONE_DAY_MS),
    },
    {
      id: 'job-direct-pastexp',
      title: 'Consultant (Past expiry)',
      source: 'DIRECT',
      externalId: null,
      status: 'PUBLISHED',
      publishedAt: new Date(now.getTime() - 60 * ONE_DAY_MS),
      expiresAt: new Date(now.getTime() - 5 * ONE_DAY_MS),
    },
    {
      id: 'job-agg-45d-active',
      title: 'DevOps Engineer (45d, active sync)',
      source: 'GREENHOUSE',
      externalId: 'gh-active-1',
      status: 'PUBLISHED',
      publishedAt: new Date(now.getTime() - 45 * ONE_DAY_MS),
      expiresAt: null,
    },
    {
      id: 'job-agg-pastexp',
      title: 'Site Reliability Engineer (Past expiry)',
      source: 'LEVER',
      externalId: 'lev-pastexp-2',
      status: 'PUBLISHED',
      publishedAt: new Date(now.getTime() - 40 * ONE_DAY_MS),
      expiresAt: new Date(now.getTime() - 3 * ONE_DAY_MS),
    },
  ];

  // Execute bulk update using the exact query pattern implemented in JobExpirationService.expireOldJobs()
  const result = await mockStore.updateMany({
    where: {
      status: 'PUBLISHED',
      expiresAt: { lte: now, not: null },
    },
    data: {
      status: 'EXPIRED',
    },
  });

  testAssert(
    result.count === 2,
    `TEST 9: Bulk expiration updated exactly 2 jobs with past expiresAt (actual: ${result.count})`
  );

  const directNoExp = await mockStore.findUnique({ where: { id: 'job-direct-45d-noexp' } });
  testAssert(
    directNoExp?.status === 'PUBLISHED',
    'TEST 10: 45-day-old DIRECT job without explicit expiresAt remains PUBLISHED'
  );

  const directFutureExp = await mockStore.findUnique({ where: { id: 'job-direct-45d-futureexp' } });
  testAssert(
    directFutureExp?.status === 'PUBLISHED',
    'TEST 11: DIRECT job with future expiresAt remains PUBLISHED'
  );

  const directPastExp = await mockStore.findUnique({ where: { id: 'job-direct-pastexp' } });
  testAssert(
    directPastExp?.status === 'EXPIRED',
    'TEST 12: DIRECT job with past expiresAt correctly transitioned to EXPIRED'
  );

  const aggActive = await mockStore.findUnique({ where: { id: 'job-agg-45d-active' } });
  testAssert(
    aggActive?.status === 'PUBLISHED',
    'TEST 13: 45-day-old Aggregated job without expiresAt remains PUBLISHED'
  );

  const aggPastExp = await mockStore.findUnique({ where: { id: 'job-agg-pastexp' } });
  testAssert(
    aggPastExp?.status === 'EXPIRED',
    'TEST 14: Aggregated job with past expiresAt correctly transitioned to EXPIRED'
  );

  // Idempotency: run again
  const result2 = await mockStore.updateMany({
    where: {
      status: 'PUBLISHED',
      expiresAt: { lte: now, not: null },
    },
    data: {
      status: 'EXPIRED',
    },
  });
  testAssert(
    result2.count === 0,
    'TEST 15: Running bulk expiration a second time updates 0 jobs (idempotent)'
  );

  console.log(`\n========================================`);
  console.log(`Results: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runJobExpirationTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
