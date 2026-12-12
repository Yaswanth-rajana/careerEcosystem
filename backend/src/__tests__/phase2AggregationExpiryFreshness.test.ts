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

async function runPhase2Tests() {
  console.log('\n🧪 Starting Phase 2 Verification Suite (Aggregation, Expiry, Freshness & Reconciliation)...\n');

  const now = new Date('2026-12-06T10:00:00.000Z');
  const createdJobIds: string[] = [];

  try {
    // ------------------------------------------------------------------
    // Section 1: Jobvetta Missing-Date & Future-Date Integrity
    // ------------------------------------------------------------------
    console.log('--- Section 1: Jobvetta Missing-Date & Future-Date Integrity ---');

    const missingDateRaw = JobvettaAdapter.mapRawJob(
      {
        job_id: 'jv_missing_date_001',
        title: 'Cloud Infrastructure Engineer',
        company: 'Contunity Test Corp',
        location: 'Bengaluru, India',
        url: 'https://www.jobvetta.com/jobs/jv_missing_date_001',
      },
      'cloud-engineer',
      now
    );

    check(missingDateRaw.postedAt === null, '1.1 Jobvetta missing date preserves postedAt === null (never substitutes now)');
    check(
      (missingDateRaw.rawJson as any)?._pathwayMetadata?.effectivePostedAt === null,
      '1.2 Jobvetta metadata records effectivePostedAt === null'
    );

    const futureDateStr = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
    const futureDateRaw = JobvettaAdapter.mapRawJob(
      {
        job_id: 'jv_future_date_001',
        title: 'DevOps Engineer',
        company: 'Contunity Test Corp',
        location: 'Hyderabad, India',
        date: futureDateStr,
        url: 'https://www.jobvetta.com/jobs/jv_future_date_001',
      },
      'devops-engineer',
      now
    );

    check(
      futureDateRaw.postedAt instanceof Date && futureDateRaw.postedAt.toISOString() === futureDateStr,
      '1.3 Jobvetta future date is preserved without clamping to current time'
    );
    check(
      (futureDateRaw.rawJson as any)?._pathwayMetadata?.isFutureDated === true,
      '1.4 Jobvetta metadata flags isFutureDated = true'
    );

    const missingDateElig = JobEligibilityValidator.validate(missingDateRaw, undefined, now);
    check(
      missingDateElig.outcome === 'ELIGIBLE',
      '1.5 Stage A allows missing-date Jobvetta persistence (excluded from candidate search until date verified)'
    );

    const futureDateElig = JobEligibilityValidator.validate(futureDateRaw, undefined, now);
    check(
      futureDateElig.outcome === 'INELIGIBLE' && futureDateElig.exclusionReason === 'FUTURE_DATED_REJECTED',
      '1.6 Stage A rejects future-dated Jobvetta listing'
    );

    check(
      JobExpirationService.isJobExpired({ source: 'JOBVETTA', status: 'PUBLISHED', publishedAt: null }, now) === true,
      '1.7 JobExpirationService excludes Jobvetta listing with missing publishedAt'
    );
    check(
      JobExpirationService.isJobExpired(
        { source: 'JOBVETTA', status: 'PUBLISHED', publishedAt: new Date(now.getTime() - 10 * 86400000) },
        now
      ) === false,
      '1.8 JobExpirationService allows Jobvetta listing with verified recent publishedAt'
    );

    // ------------------------------------------------------------------
    // Section 2: Adzuna 25-Day & Greenhouse/Lever 60-Day Policies
    // ------------------------------------------------------------------
    console.log('\n--- Section 2: Adzuna 25-Day & GH/Lever 60-Day Freshness ---');

    const basePayload = (source: RawJobPayload['source'], postedAt: Date | null): RawJobPayload => ({
      externalId: `${source.toLowerCase()}_${Date.now()}`,
      source,
      sourceBoardToken: 'test-board',
      companyName: 'Contunity Test Corp',
      title: 'Senior Cloud Engineer',
      locationRaw: 'Bengaluru, Karnataka, India',
      descriptionRaw: 'Build Kubernetes, AWS, Terraform, and CI/CD pipelines.',
      applyUrl: 'https://boards.greenhouse.io/test/jobs/1',
      postedAt,
    });

    const adzuna26d = JobEligibilityValidator.validate(
      basePayload('ADZUNA', new Date(now.getTime() - 26 * 86400000)),
      undefined,
      now
    );
    check(
      adzuna26d.outcome === 'INELIGIBLE' && adzuna26d.exclusionReason === 'EXCEEDS_25_DAY_LIMIT',
      '2.1 Adzuna > 25 days rejected by Stage A'
    );

    const gh61d = JobEligibilityValidator.validate(
      basePayload('GREENHOUSE', new Date(now.getTime() - 61 * 86400000)),
      undefined,
      now
    );
    check(
      gh61d.outcome === 'INELIGIBLE' && gh61d.exclusionReason === 'EXCEEDS_60_DAY_LIMIT',
      '2.2 Greenhouse > 60 days rejected by Stage A'
    );

    const lever45d = JobEligibilityValidator.validate(
      basePayload('LEVER', new Date(now.getTime() - 45 * 86400000)),
      undefined,
      now
    );
    check(lever45d.outcome === 'ELIGIBLE', '2.3 Lever 45 days accepted by Stage A');

    check(
      JobExpirationService.isJobExpired(
        { source: 'GREENHOUSE', status: 'PUBLISHED', publishedAt: new Date(now.getTime() - 61 * 86400000) },
        now
      ) === true,
      '2.4 isJobExpired marks Greenhouse > 60 days as expired'
    );
    check(
      JobExpirationService.isJobExpired(
        { source: 'LEVER', status: 'PUBLISHED', publishedAt: new Date(now.getTime() - 45 * 86400000) },
        now
      ) === false,
      '2.5 isJobExpired keeps Lever <= 60 days active'
    );
    check(
      JobExpirationService.isJobExpired(
        { source: 'DIRECT', status: 'PUBLISHED', publishedAt: new Date(now.getTime() - 120 * 86400000), expiresAt: null },
        now
      ) === false,
      '2.6 DIRECT job without explicit expiresAt is NEVER expired by age'
    );

    // ------------------------------------------------------------------
    // Section 3: Quota Manager Offline Guard
    // ------------------------------------------------------------------
    console.log('\n--- Section 3: Jobvetta Quota Guard ---');
    const prevQuotaMode = process.env.DISABLE_PERSISTENT_QUOTA;
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';
    JobvettaQuotaManager.resetForTesting();
    JobvettaQuotaManager.setMaxDailyRequests(2);
    const slot1 = await JobvettaQuotaManager.tryAcquirePersistentSlot();
    const slot2 = await JobvettaQuotaManager.tryAcquirePersistentSlot();
    const slot3 = await JobvettaQuotaManager.tryAcquirePersistentSlot();
    check(slot1.allowed && slot2.allowed && !slot3.allowed, '3.1 JobvettaQuotaManager blocks requests at configured daily budget');
    JobvettaQuotaManager.resetForTesting();
    if (prevQuotaMode === undefined) delete process.env.DISABLE_PERSISTENT_QUOTA;
    else process.env.DISABLE_PERSISTENT_QUOTA = prevQuotaMode;

    // ------------------------------------------------------------------
    // Section 4: Isolated DB Verification (expireOldJobs + Stage B Review)
    // ------------------------------------------------------------------
    console.log('\n--- Section 4: pathway_jobs_dev Lifecycle & Stage B Review Routing ---');

    const suffix = Date.now();
    const directOld = await db.job.create({
      data: {
        source: 'DIRECT',
        title: `Phase2 Direct Old ${suffix}`,
        company: 'Contunity Test Corp',
        location: 'Bengaluru, India',
        country: 'India',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Mid-level',
        description: 'Direct job test fixture.',
        status: 'PUBLISHED',
        publishedAt: new Date(now.getTime() - 90 * 86400000),
        expiresAt: null,
      },
    });
    createdJobIds.push(directOld.id);

    const adzunaOldDate = new Date(now.getTime() - 26 * 86400000);
    const adzunaOld = await db.job.create({
      data: {
        source: 'ADZUNA',
        externalId: `phase2_adzuna_old_${suffix}`,
        title: `Phase2 Adzuna Old ${suffix}`,
        company: 'Contunity Test Corp',
        location: 'Bengaluru, India',
        country: 'India',
        workMode: 'On-site',
        employmentType: 'Full-time',
        experienceLevel: 'Mid-level',
        description: 'Adzuna over-age fixture.',
        applyUrl: 'https://www.adzuna.in/jobs/details/123',
        status: 'PUBLISHED',
        publishedAt: adzunaOldDate,
        expiresAt: null,
      },
    });
    createdJobIds.push(adzunaOld.id);

    const ghOld = await db.job.create({
      data: {
        source: 'GREENHOUSE',
        externalId: `phase2_gh_old_${suffix}`,
        sourceBoardToken: 'test-gh',
        title: `Phase2 GH Old ${suffix}`,
        company: 'Contunity Test Corp',
        location: 'Bengaluru, India',
        country: 'India',
        workMode: 'On-site',
        employmentType: 'Full-time',
        experienceLevel: 'Mid-level',
        description: 'Greenhouse over-age fixture.',
        applyUrl: 'https://boards.greenhouse.io/test/jobs/1',
        status: 'PUBLISHED',
        publishedAt: new Date(now.getTime() - 65 * 86400000),
        expiresAt: null,
      },
    });
    createdJobIds.push(ghOld.id);

    const leverRecent = await db.job.create({
      data: {
        source: 'LEVER',
        externalId: `phase2_lever_recent_${suffix}`,
        sourceBoardToken: 'test-lever',
        title: `Phase2 Lever Recent ${suffix}`,
        company: 'Contunity Test Corp',
        location: 'Pune, India',
        country: 'India',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Mid-level',
        description: 'Lever recent fixture.',
        applyUrl: 'https://jobs.lever.co/test/1',
        status: 'PUBLISHED',
        publishedAt: new Date(now.getTime() - 20 * 86400000),
        expiresAt: null,
      },
    });
    createdJobIds.push(leverRecent.id);

    const jvUnknownDate = await db.job.create({
      data: {
        source: 'JOBVETTA',
        externalId: `phase2_jv_unknown_${suffix}`,
        title: `Phase2 Jobvetta Unknown Date ${suffix}`,
        company: 'Contunity Test Corp',
        location: 'Bengaluru, India',
        country: 'India',
        workMode: 'On-site',
        employmentType: 'Full-time',
        experienceLevel: 'Mid-level',
        description: 'Jobvetta missing date fixture.',
        applyUrl: 'https://www.jobvetta.com/jobs/unknown',
        status: 'PUBLISHED',
        publishedAt: null,
        expiresAt: null,
      },
    });
    createdJobIds.push(jvUnknownDate.id);

    await JobExpirationService.expireOldJobs(now);

    const [directAfter, adzunaAfter, ghAfter, leverAfter, jvAfter] = await Promise.all([
      db.job.findUnique({ where: { id: directOld.id } }),
      db.job.findUnique({ where: { id: adzunaOld.id } }),
      db.job.findUnique({ where: { id: ghOld.id } }),
      db.job.findUnique({ where: { id: leverRecent.id } }),
      db.job.findUnique({ where: { id: jvUnknownDate.id } }),
    ]);

    check(directAfter?.status === 'PUBLISHED', '4.1 expireOldJobs preserves 90-day-old DIRECT job as PUBLISHED');
    check(
      adzunaAfter?.status === 'EXPIRED' &&
        adzunaAfter?.publishedAt?.toISOString() === adzunaOldDate.toISOString(),
      '4.2 expireOldJobs marks >25d Adzuna job EXPIRED and preserves original publishedAt'
    );
    check(ghAfter?.status === 'EXPIRED', '4.3 expireOldJobs marks >60d Greenhouse job EXPIRED');
    check(leverAfter?.status === 'PUBLISHED', '4.4 expireOldJobs keeps <=60d Lever job PUBLISHED');
    check(
      jvAfter?.publishedAt === null && JobExpirationService.isJobExpired(jvAfter, now) === true,
      '4.5 Jobvetta missing-date job retains publishedAt === null and is excluded by isJobExpired'
    );

    // Stage B NEEDS_HUMAN_REVIEW routing verification via JobIngestionService
    const reviewExtId = `phase2_stage_b_review_${suffix}`;
    const mockEmployer: VerifiedEmployerConfig = {
      id: 'phase2-test-employer',
      name: 'Contunity Test Corp',
      provider: 'GREENHOUSE',
      boardToken: `phase2-board-${suffix}`,
      website: 'https://contunity.com',
      indianHQs: ['Bengaluru, Karnataka'],
      isActive: true,
    };

    const { TaxonomyClassifier } = require('../services/jobs/taxonomy/taxonomyClassifier');
    const origGreenhouse = (JobIngestionService as any).greenhouse;
    const origClassify = TaxonomyClassifier.classify;
    try {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: reviewExtId,
            source: 'GREENHOUSE',
            sourceBoardToken: mockEmployer.boardToken,
            companyName: mockEmployer.name,
            title: 'Cloud Infrastructure Engineer',
            locationRaw: 'Bengaluru, Karnataka, India',
            descriptionRaw: 'Manage AWS EC2, Kubernetes clusters, Terraform modules, and CI/CD pipelines.',
            applyUrl: 'https://boards.greenhouse.io/test/jobs/review',
            postedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
          },
        ],
        getLastFetchMetrics: () => ({
          pagesFetched: 1,
          paginationCompleted: true,
          paginationFailed: false,
          retryCount: 0,
          rateLimitEvents: 0,
        }),
      };
      TaxonomyClassifier.classify = () => ({
        status: 'NEEDS_HUMAN_REVIEW',
        primaryCategory: 'infrastructure-cloud',
        primarySpecialization: null,
        secondarySpecializations: [],
        confidence: 0.55,
        legacyEquivalent: null,
        reasons: ['Borderline technical taxonomy match'],
      });

      await JobIngestionService.syncEmployer(mockEmployer);
    } finally {
      (JobIngestionService as any).greenhouse = origGreenhouse;
      TaxonomyClassifier.classify = origClassify;
    }

    const syncedReviewJob = await db.job.findFirst({
      where: { source: 'GREENHOUSE', externalId: reviewExtId },
    });
    if (syncedReviewJob) createdJobIds.push(syncedReviewJob.id);

    check(
      Boolean(syncedReviewJob) &&
        syncedReviewJob!.classificationOutcome === 'NEEDS_HUMAN_REVIEW' &&
        syncedReviewJob!.status === 'PUBLISHED',
      '4.6 Stage B NEEDS_HUMAN_REVIEW preserves classificationOutcome for search-gating'
    );
  } finally {
    if (createdJobIds.length > 0) {
      await db.job.deleteMany({ where: { id: { in: createdJobIds } } }).catch(() => {});
    }
    await db.$disconnect().catch(() => {});
  }

  console.log(`\n======================================================================`);
  console.log(`Phase 2 Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log(`======================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runPhase2Tests().catch((err) => {
  console.error('Fatal error in Phase 2 suite:', err);
  process.exit(1);
});
