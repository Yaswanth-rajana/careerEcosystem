import assert from 'node:assert/strict';
import { db } from '../db/client';
import { JobvettaAdapter, JobvettaQuotaManager } from '../services/jobs/adapters/jobvettaAdapter';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { JobExpirationService } from '../services/jobExpirationService';
import { JobIngestionService } from '../services/jobs/jobIngestionService';
import { RawJobPayload, VerifiedEmployerConfig } from '../services/jobs/types';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string) {
  if (condition) {
    console.log(`  ✓ PASSED: ${label}`);
    passed++;
  } else {
    console.error(`  ❌ FAILED: ${label}`);
    failed++;
  }
}

function makePayload(
  source: RawJobPayload['source'],
  postedAt: any,
  suffix: string = '1'
): RawJobPayload {
  return {
    externalId: `${source.toLowerCase()}_${suffix}`,
    source,
    sourceBoardToken: 'test-board',
    companyName: 'Contunity Test Corp',
    title: 'Senior Cloud Engineer',
    locationRaw: 'Bengaluru, Karnataka, India',
    descriptionRaw: 'Build AWS, Kubernetes, Terraform, and CI/CD pipelines.',
    applyUrl:
      source === 'ADZUNA'
        ? 'https://www.adzuna.in/details/12345'
        : source === 'JOBVETTA'
        ? 'https://www.jobvetta.com/jobs/12345'
        : source === 'LEVER'
        ? 'https://jobs.lever.co/test/12345'
        : 'https://boards.greenhouse.io/test/jobs/12345',
    postedAt,
  };
}

async function runCorrectiveVerification() {
  console.log('\n🧪 Starting Phase 2 Corrective Verification Suite...\n');

  const now = new Date('2026-12-06T10:00:00.000Z');
  const createdJobIds: string[] = [];
  const quotaPrefix = `jobvetta_test_${Date.now()}`;
  const quotaDocId = `${quotaPrefix}:${new Date().toISOString().slice(0, 10)}`;

  try {
    // =========================================================================
    // 1. Missing-Date, Invalid, Future, & Boundary Enforcement Across Providers
    // =========================================================================
    console.log('--- Section 1: Missing/Invalid/Future/Boundary Date Enforcement ---');

    // ADZUNA
    check(
      JobEligibilityValidator.validate(makePayload('ADZUNA', null), undefined, now).exclusionReason === 'INVALID_PUBLICATION_DATE' &&
        JobExpirationService.isJobExpired({ source: 'ADZUNA', status: 'PUBLISHED', publishedAt: null, createdAt: now }, now) === true,
      '1.1 ADZUNA missing date rejected in Stage A and excluded by isJobExpired (createdAt=now does not bypass)'
    );
    check(
      JobEligibilityValidator.validate(makePayload('ADZUNA', new Date('invalid')), undefined, now).exclusionReason === 'INVALID_PUBLICATION_DATE' &&
        JobExpirationService.isJobExpired({ source: 'ADZUNA', status: 'PUBLISHED', publishedAt: 'invalid-date' }, now) === true,
      '1.2 ADZUNA invalid date rejected in Stage A and excluded by isJobExpired'
    );
    check(
      JobEligibilityValidator.validate(makePayload('ADZUNA', new Date(now.getTime() + 3600_000)), undefined, now).exclusionReason === 'FUTURE_DATED_REJECTED' &&
        JobExpirationService.isJobExpired({ source: 'ADZUNA', status: 'PUBLISHED', publishedAt: new Date(now.getTime() + 3600_000) }, now) === true,
      '1.3 ADZUNA future date rejected in Stage A and excluded by isJobExpired'
    );
    const adzunaExact25d = new Date(now.getTime() - 25 * 86400_000);
    check(
      JobEligibilityValidator.validate(makePayload('ADZUNA', adzunaExact25d), undefined, now).outcome === 'ELIGIBLE' &&
        JobExpirationService.isJobExpired({ source: 'ADZUNA', status: 'PUBLISHED', publishedAt: adzunaExact25d }, now) === false,
      '1.4 ADZUNA exact 25-day boundary is ELIGIBLE and visible'
    );
    const adzunaOver25d = new Date(now.getTime() - (25 * 86400_000 + 60_000));
    check(
      JobEligibilityValidator.validate(makePayload('ADZUNA', adzunaOver25d), undefined, now).exclusionReason === 'EXCEEDS_25_DAY_LIMIT' &&
        JobExpirationService.isJobExpired({ source: 'ADZUNA', status: 'PUBLISHED', publishedAt: adzunaOver25d }, now) === true,
      '1.5 ADZUNA > 25 days is INELIGIBLE and excluded by isJobExpired'
    );

    // GREENHOUSE & LEVER
    for (const src of ['GREENHOUSE', 'LEVER'] as const) {
      check(
        JobEligibilityValidator.validate(makePayload(src, null), undefined, now).exclusionReason === 'INVALID_PUBLICATION_DATE' &&
          JobExpirationService.isJobExpired({ source: src, status: 'PUBLISHED', publishedAt: null, createdAt: now }, now) === true,
        `1.6 ${src} missing date rejected in Stage A and excluded by isJobExpired`
      );
      check(
        JobEligibilityValidator.validate(makePayload(src, new Date('invalid')), undefined, now).exclusionReason === 'INVALID_PUBLICATION_DATE' &&
          JobExpirationService.isJobExpired({ source: src, status: 'PUBLISHED', publishedAt: 'not-a-date' }, now) === true,
        `1.7 ${src} invalid date rejected in Stage A and excluded by isJobExpired`
      );
      check(
        JobEligibilityValidator.validate(makePayload(src, new Date(now.getTime() + 86400_000)), undefined, now).exclusionReason === 'FUTURE_DATED_REJECTED' &&
          JobExpirationService.isJobExpired({ source: src, status: 'PUBLISHED', publishedAt: new Date(now.getTime() + 86400_000) }, now) === true,
        `1.8 ${src} future date rejected in Stage A and excluded by isJobExpired`
      );
      const exact60d = new Date(now.getTime() - 60 * 86400_000);
      check(
        JobEligibilityValidator.validate(makePayload(src, exact60d), undefined, now).outcome === 'ELIGIBLE' &&
          JobExpirationService.isJobExpired({ source: src, status: 'PUBLISHED', publishedAt: exact60d }, now) === false,
        `1.9 ${src} exact 60-day boundary is ELIGIBLE and visible`
      );
      const over60d = new Date(now.getTime() - (60 * 86400_000 + 60_000));
      check(
        JobEligibilityValidator.validate(makePayload(src, over60d), undefined, now).exclusionReason === 'EXCEEDS_60_DAY_LIMIT' &&
          JobExpirationService.isJobExpired({ source: src, status: 'PUBLISHED', publishedAt: over60d }, now) === true,
        `1.10 ${src} > 60 days is INELIGIBLE and excluded by isJobExpired`
      );
    }

    // JOBVETTA
    const jvMissing = JobvettaAdapter.mapRawJob(
      { job_id: 'jv_1', title: 'Cloud Engineer', company: 'Test', location: 'Bengaluru, India', url: 'https://www.jobvetta.com/jobs/1' },
      'cloud-engineer',
      now
    );
    check(
      jvMissing.postedAt === null &&
        JobEligibilityValidator.validate(jvMissing, undefined, now).outcome === 'ELIGIBLE' &&
        JobExpirationService.isJobExpired({ source: 'JOBVETTA', status: 'PUBLISHED', publishedAt: null, createdAt: now }, now) === true,
      '1.11 JOBVETTA missing date preserves postedAt=null and is excluded from candidate visibility'
    );
    check(
      JobEligibilityValidator.validate(makePayload('JOBVETTA', new Date('invalid')), undefined, now).exclusionReason === 'INVALID_PUBLICATION_DATE' &&
        JobExpirationService.isJobExpired({ source: 'JOBVETTA', status: 'PUBLISHED', publishedAt: 'bad' }, now) === true,
      '1.12 JOBVETTA invalid date rejected and excluded from candidate visibility'
    );
    check(
      JobEligibilityValidator.validate(makePayload('JOBVETTA', new Date(now.getTime() + 86400_000)), undefined, now).exclusionReason === 'FUTURE_DATED_REJECTED' &&
        JobExpirationService.isJobExpired({ source: 'JOBVETTA', status: 'PUBLISHED', publishedAt: new Date(now.getTime() + 86400_000) }, now) === true,
      '1.13 JOBVETTA future date rejected and excluded from candidate visibility'
    );
    check(
      JobEligibilityValidator.validate(makePayload('JOBVETTA', new Date(now.getTime() - 61 * 86400_000)), undefined, now).exclusionReason === 'EXCEEDS_60_DAY_LIMIT' &&
        JobExpirationService.isJobExpired({ source: 'JOBVETTA', status: 'PUBLISHED', publishedAt: new Date(now.getTime() - 61 * 86400_000) }, now) === true,
      '1.14 JOBVETTA > 60 days rejected and excluded from candidate visibility'
    );

    // =========================================================================
    // 2. Persistent Atomic Quota Reservation & Fail-Closed Production Guard
    // =========================================================================
    console.log('\n--- Section 2: Atomic MongoDB Quota & Fail-Closed Production Guard ---');

    JobvettaQuotaManager.resetForTesting();
    JobvettaQuotaManager.setMaxDailyRequests(3);

    // Simulate 8 concurrent requests from independent serverless workers (each resetting local memory state before DB check)
    const concurrentResults = await Promise.all(
      Array.from({ length: 8 }, async () => {
        // Simulate separate worker memory
        (JobvettaQuotaManager as any).requestsToday = 0;
        return JobvettaQuotaManager.tryAcquirePersistentSlot({ docIdPrefix: quotaPrefix, dbClient: db });
      })
    );
    const allowedCount = concurrentResults.filter((r) => r.allowed).length;
    const blockedCount = concurrentResults.filter((r) => !r.allowed).length;
    check(
      allowedCount === 3 && blockedCount === 5,
      `2.1 Concurrent MongoDB quota reservation strictly caps at 3/3 (allowed=${allowedCount}, blocked=${blockedCount})`
    );

    // Verify production fail-closed when DB is unreachable
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      (process.env as any).NODE_ENV = 'production';
      (JobvettaQuotaManager as any).requestsToday = 0;
      const prodFailClosed = await JobvettaQuotaManager.tryAcquirePersistentSlot({
        docIdPrefix: quotaPrefix,
        dbClient: {
          $runCommandRaw: async () => {
            throw new Error('MongoNetworkError: connection refused');
          },
        },
      });
      check(
        prodFailClosed.allowed === false && prodFailClosed.reason === 'PERSISTENCE_UNAVAILABLE_FAIL_CLOSED',
        '2.2 Production quota fails closed when MongoDB is unreachable (offline fallback cannot bypass)'
      );
    } finally {
      (process.env as any).NODE_ENV = prevNodeEnv;
      JobvettaQuotaManager.resetForTesting();
    }

    // =========================================================================
    // 3. Reconciliation & DIRECT Job Protection
    // =========================================================================
    console.log('\n--- Section 3: Reconciliation & DIRECT Protection ---');

    const suffix = Date.now();
    const boardToken = `phase2-reconcile-board-${suffix}`;
    const employer: VerifiedEmployerConfig = {
      id: `phase2-reconcile-${suffix}`,
      name: 'Contunity Reconciliation Corp',
      provider: 'GREENHOUSE',
      boardToken,
      website: 'https://contunity.com',
      indianHQs: ['Bengaluru, Karnataka'],
      isActive: true,
    };

    const recentDate = new Date(Date.now() - 2 * 86400_000);
    const jobAExt = `rec_a_${suffix}`;
    const jobBExt = `rec_b_${suffix}`;

    // Create a DIRECT job that must NEVER be touched by ATS reconciliation
    const directJob = await db.job.create({
      data: {
        source: 'DIRECT',
        title: `Direct Protected Job ${suffix}`,
        company: 'Contunity Direct Corp',
        location: 'Bengaluru, India',
        country: 'India',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Mid-level',
        description: 'Direct employer listing.',
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - 10 * 86400_000),
      },
    });
    createdJobIds.push(directJob.id);

    const origGreenhouse = (JobIngestionService as any).greenhouse;
    try {
      const makeJob = (extId: string): RawJobPayload => ({
        externalId: extId,
        source: 'GREENHOUSE',
        sourceBoardToken: boardToken,
        companyName: employer.name,
        title: 'Senior Cloud Engineer',
        locationRaw: 'Bengaluru, Karnataka, India',
        descriptionRaw: 'Build AWS, Kubernetes, Terraform, and CI/CD pipelines.',
        applyUrl: `https://boards.greenhouse.io/${boardToken}/jobs/${extId}`,
        postedAt: recentDate,
      });

      const metrics = {
        pagesFetched: 1,
        paginationCompleted: true,
        paginationFailed: false,
        retryCount: 0,
        rateLimitEvents: 0,
      };

      // Sync 0: Seed both A and B
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [makeJob(jobAExt), makeJob(jobBExt)],
        getLastFetchMetrics: () => metrics,
      };
      await JobIngestionService.syncEmployer(employer);

      const seededA = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobAExt } });
      const seededB = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobBExt } });
      if (seededA) createdJobIds.push(seededA.id);
      if (seededB) createdJobIds.push(seededB.id);

      // Sync 1: A disappears (1st missing sync), B remains -> A must stay PUBLISHED with consecutiveMissingSyncs=1
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [makeJob(jobBExt)],
        getLastFetchMetrics: () => metrics,
      };
      await JobIngestionService.syncEmployer(employer);
      const afterMiss1A = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobAExt } });
      check(
        afterMiss1A?.status === 'PUBLISHED' && afterMiss1A?.consecutiveMissingSyncs === 1,
        '3.1 One missing sync keeps job PUBLISHED and sets consecutiveMissingSyncs = 1'
      );

      // Failed sync: adapter throws -> must NOT increment missing counter for A (stays 1)
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => {
          throw new Error('Simulated 503 upstream outage');
        },
        getLastFetchMetrics: () => ({ ...metrics, paginationFailed: true }),
      };
      const failedSyncRes = await JobIngestionService.syncEmployer(employer);
      const afterFailedA = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobAExt } });
      check(
        failedSyncRes.success === false &&
          afterFailedA?.status === 'PUBLISHED' &&
          afterFailedA?.consecutiveMissingSyncs === 1,
        '3.2 Failed sync does not increment consecutiveMissingSyncs'
      );

      // Partial/empty sync: returns 0 jobs -> safeguard skips reconciliation, A stays at 1
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [],
        getLastFetchMetrics: () => metrics,
      };
      await JobIngestionService.syncEmployer(employer);
      const afterEmptyA = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobAExt } });
      check(
        afterEmptyA?.status === 'PUBLISHED' && afterEmptyA?.consecutiveMissingSyncs === 1,
        '3.3 Empty/0-job sync skips reconciliation and does not increment consecutiveMissingSyncs'
      );

      // Reappearing job: B misses once (count=1), then reappears -> resets B to 0; meanwhile A misses 2nd time -> CLOSED!
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [makeJob(jobAExt)], // B missing 1st time, A reappears!
        getLastFetchMetrics: () => metrics,
      };
      await JobIngestionService.syncEmployer(employer);
      const afterReappearA = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobAExt } });
      const afterMiss1B = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobBExt } });
      check(
        afterReappearA?.status === 'PUBLISHED' && afterReappearA?.consecutiveMissingSyncs === 0,
        '3.4 Reappearing job resets consecutiveMissingSyncs to 0'
      );
      check(
        afterMiss1B?.status === 'PUBLISHED' && afterMiss1B?.consecutiveMissingSyncs === 1,
        '3.5 Job B after 1st miss is at consecutiveMissingSyncs = 1 and still PUBLISHED'
      );

      // 2nd consecutive miss for B -> CLOSED!
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [makeJob(jobAExt)], // B missing 2nd consecutive time
        getLastFetchMetrics: () => metrics,
      };
      await JobIngestionService.syncEmployer(employer);
      const afterMiss2B = await db.job.findFirst({ where: { source: 'GREENHOUSE', externalId: jobBExt } });
      check(
        afterMiss2B?.status === 'CLOSED' && afterMiss2B?.consecutiveMissingSyncs === 2,
        '3.6 Two consecutive missing syncs close job (status=CLOSED, consecutiveMissingSyncs=2)'
      );

      // Verify DIRECT job remained completely untouched
      const directAfter = await db.job.findUnique({ where: { id: directJob.id } });
      check(
        directAfter?.status === 'PUBLISHED' && directAfter?.consecutiveMissingSyncs === 0,
        '3.7 DIRECT job remains completely protected during ATS reconciliation'
      );
    } finally {
      (JobIngestionService as any).greenhouse = origGreenhouse;
    }
  } finally {
    if (createdJobIds.length > 0) {
      await db.job.deleteMany({ where: { id: { in: createdJobIds } } }).catch(() => {});
    }
    await db.$runCommandRaw({ delete: 'provider_quotas', deletes: [{ q: { _id: quotaDocId }, limit: 1 }] }).catch(() => {});
    await db.$disconnect().catch(() => {});
  }

  console.log(`\n======================================================================`);
  console.log(`Phase 2 Corrective Verification: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log(`======================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runCorrectiveVerification().catch((err) => {
  console.error('Fatal error in corrective verification:', err);
  process.exit(1);
});
