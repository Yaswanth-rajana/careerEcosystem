import assert from 'assert';
import { validateAdzunaFreshness, AdzunaAdapter } from '../services/jobs/adapters/adzunaAdapter';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { JobExpirationService } from '../services/jobExpirationService';
import { JobSearchService } from '../services/jobSearchService';
import { RawJobPayload } from '../services/jobs/types';
import { db } from '../db/client';

let total = 0;
let passed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  total++;
  try {
    await fn();
    console.log(`  ✓ PASSED: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    ${err.message}\n`);
  }
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

async function runAdzunaFreshnessPolicyTests() {
  console.log('🧪 Starting Adzuna 25-Day Freshness Policy & Non-Regression Suite...\n');

  const fixedNow = new Date('2026-11-29T10:00:00.000Z');

  // =========================================================================
  // Section 1: validateAdzunaFreshness Pure Function Verification
  // =========================================================================
  console.log('--- Section 1: validateAdzunaFreshness Pure Function Verification ---');

  await test('1.1 1-day-old job is eligible (age = 1.0 day)', () => {
    const postedAt = new Date(fixedNow.getTime() - 1 * ONE_DAY_MS);
    const result = validateAdzunaFreshness(postedAt, fixedNow);
    assert.strictEqual(result.isFresh, true);
    assert.strictEqual(Math.round(result.ageDays!), 1);
    assert.strictEqual(result.reason, undefined);
  });

  await test('1.2 Exact 25-day-old job is eligible boundary (age = 25.0 days)', () => {
    const postedAt = new Date(fixedNow.getTime() - 25 * ONE_DAY_MS);
    const result = validateAdzunaFreshness(postedAt, fixedNow);
    assert.strictEqual(result.isFresh, true);
    assert.strictEqual(Math.round(result.ageDays!), 25);
    assert.strictEqual(result.reason, undefined);
  });

  await test('1.3 26-day-old job is excluded with EXCEEDS_25_DAY_LIMIT (age = 26.0 days)', () => {
    const postedAt = new Date(fixedNow.getTime() - 26 * ONE_DAY_MS);
    const result = validateAdzunaFreshness(postedAt, fixedNow);
    assert.strictEqual(result.isFresh, false);
    assert.strictEqual(result.reason, 'EXCEEDS_25_DAY_LIMIT');
    assert.ok(result.ageDays! > 25);
  });

  await test('1.4 60-day-old job (previous default window) is strictly excluded with EXCEEDS_25_DAY_LIMIT', () => {
    const postedAt = new Date(fixedNow.getTime() - 60 * ONE_DAY_MS);
    const result = validateAdzunaFreshness(postedAt, fixedNow);
    assert.strictEqual(result.isFresh, false);
    assert.strictEqual(result.reason, 'EXCEEDS_25_DAY_LIMIT');
  });

  await test('1.5 Missing publication date is excluded with INVALID_PUBLICATION_DATE', () => {
    const resultNull = validateAdzunaFreshness(null, fixedNow);
    assert.strictEqual(resultNull.isFresh, false);
    assert.strictEqual(resultNull.reason, 'INVALID_PUBLICATION_DATE');

    const resultUndefined = validateAdzunaFreshness(undefined, fixedNow);
    assert.strictEqual(resultUndefined.isFresh, false);
    assert.strictEqual(resultUndefined.reason, 'INVALID_PUBLICATION_DATE');
  });

  await test('1.6 Invalid or unparseable publication date is excluded with INVALID_PUBLICATION_DATE', () => {
    const resultInvalid = validateAdzunaFreshness('not-a-valid-date-string', fixedNow);
    assert.strictEqual(resultInvalid.isFresh, false);
    assert.strictEqual(resultInvalid.reason, 'INVALID_PUBLICATION_DATE');
  });

  await test('1.7 Future-dated publication date (+2 hours) is rejected with FUTURE_DATED_REJECTED', () => {
    const futureDate = new Date(fixedNow.getTime() + 2 * 60 * 60 * 1000);
    const result = validateAdzunaFreshness(futureDate, fixedNow);
    assert.strictEqual(result.isFresh, false);
    assert.strictEqual(result.reason, 'FUTURE_DATED_REJECTED');
  });

  // =========================================================================
  // Section 2: Stage A JobEligibilityValidator Freshness Enforcement
  // =========================================================================
  console.log('\n--- Section 2: Stage A JobEligibilityValidator Freshness Enforcement ---');

  const baseRawJob: RawJobPayload = {
    externalId: 'adz-101',
    source: 'ADZUNA',
    sourceBoardToken: 'cloud-engineer',
    companyName: 'Infosys Limited',
    title: 'Cloud DevOps Engineer',
    locationRaw: 'Bengaluru, Karnataka',
    descriptionRaw: 'Senior Cloud Engineer working on AWS, Terraform, Docker, Kubernetes.',
    applyUrl: 'https://www.adzuna.in/land/ad/adz-101?utm_medium=api',
    postedAt: new Date(fixedNow.getTime() - 3 * ONE_DAY_MS),
  };

  await test('2.1 3-day-old technical Adzuna job passes Stage A as ELIGIBLE', () => {
    const eligibility = JobEligibilityValidator.validate(baseRawJob, undefined, fixedNow);
    assert.strictEqual(eligibility.outcome, 'ELIGIBLE');
    assert.strictEqual(eligibility.exclusionReason, undefined);
  });

  await test('2.2 25-day-old technical Adzuna job passes Stage A as ELIGIBLE', () => {
    const job25d = { ...baseRawJob, postedAt: new Date(fixedNow.getTime() - 25 * ONE_DAY_MS) };
    const eligibility = JobEligibilityValidator.validate(job25d, undefined, fixedNow);
    assert.strictEqual(eligibility.outcome, 'ELIGIBLE');
  });

  await test('2.3 26-day-old Adzuna job is rejected as INELIGIBLE with EXCEEDS_25_DAY_LIMIT', () => {
    const job26d = { ...baseRawJob, postedAt: new Date(fixedNow.getTime() - 26 * ONE_DAY_MS) };
    const eligibility = JobEligibilityValidator.validate(job26d, undefined, fixedNow);
    assert.strictEqual(eligibility.outcome, 'INELIGIBLE');
    assert.strictEqual(eligibility.exclusionReason, 'EXCEEDS_25_DAY_LIMIT');
  });

  await test('2.4 Future-dated Adzuna job is rejected as INELIGIBLE with FUTURE_DATED_REJECTED', () => {
    const futureJob = { ...baseRawJob, postedAt: new Date(fixedNow.getTime() + 1 * 60 * 60 * 1000) };
    const eligibility = JobEligibilityValidator.validate(futureJob, undefined, fixedNow);
    assert.strictEqual(eligibility.outcome, 'INELIGIBLE');
    assert.strictEqual(eligibility.exclusionReason, 'FUTURE_DATED_REJECTED');
  });

  await test('2.5 Missing publication date Adzuna job is rejected as INELIGIBLE with INVALID_PUBLICATION_DATE', () => {
    const missingDateJob = { ...baseRawJob, postedAt: null };
    const eligibility = JobEligibilityValidator.validate(missingDateJob, undefined, fixedNow);
    assert.strictEqual(eligibility.outcome, 'INELIGIBLE');
    assert.strictEqual(eligibility.exclusionReason, 'INVALID_PUBLICATION_DATE');
  });

  // =========================================================================
  // Section 3: JobExpirationService Evaluation for Adzuna Jobs
  // =========================================================================
  console.log('\n--- Section 3: JobExpirationService Evaluation for Adzuna Jobs ---');

  await test('3.1 1-day-old published Adzuna job is NOT expired', () => {
    const job = {
      source: 'ADZUNA',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 1 * ONE_DAY_MS),
      expiresAt: null,
    };
    assert.strictEqual(JobExpirationService.isJobExpired(job, fixedNow), false);
  });

  await test('3.2 25-day-old published Adzuna job is NOT expired', () => {
    const job = {
      source: 'ADZUNA',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 25 * ONE_DAY_MS),
      expiresAt: null,
    };
    assert.strictEqual(JobExpirationService.isJobExpired(job, fixedNow), false);
  });

  await test('3.3 26-day-old published Adzuna job evaluates as expired (age > 25)', () => {
    const job = {
      source: 'ADZUNA',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 26 * ONE_DAY_MS),
      expiresAt: null,
    };
    assert.strictEqual(JobExpirationService.isJobExpired(job, fixedNow), true);
  });

  await test('3.4 Expired job posted 2 days ago evaluates as expired', () => {
    // Case A: Explicit status = 'EXPIRED'
    const jobStatusExpired = {
      source: 'ADZUNA',
      status: 'EXPIRED',
      publishedAt: new Date(fixedNow.getTime() - 2 * ONE_DAY_MS),
    };
    assert.strictEqual(JobExpirationService.isJobExpired(jobStatusExpired, fixedNow), true);

    // Case B: Explicit expiresAt in the past
    const jobExpiresAtPast = {
      source: 'ADZUNA',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 2 * ONE_DAY_MS),
      expiresAt: new Date(fixedNow.getTime() - 1 * 60 * 60 * 1000), // 1 hour ago
    };
    assert.strictEqual(JobExpirationService.isJobExpired(jobExpiresAtPast, fixedNow), true);
  });

  await test('3.5 Missing or unparseable publication date evaluates as expired', () => {
    const jobNull = { source: 'ADZUNA', status: 'PUBLISHED', publishedAt: null };
    assert.strictEqual(JobExpirationService.isJobExpired(jobNull, fixedNow), true);

    const jobInvalid = { source: 'ADZUNA', status: 'PUBLISHED', publishedAt: 'garbage-date' };
    assert.strictEqual(JobExpirationService.isJobExpired(jobInvalid, fixedNow), true);
  });

  await test('3.6 Future-dated Adzuna job evaluates as expired / ineligible', () => {
    const jobFuture = {
      source: 'ADZUNA',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() + 3 * ONE_DAY_MS),
    };
    assert.strictEqual(JobExpirationService.isJobExpired(jobFuture, fixedNow), true);
  });

  // =========================================================================
  // Section 4: Existing Database Records Audit & Candidate Discovery Verification
  // =========================================================================
  console.log('\n--- Section 4: Existing Database Records Audit & Candidate Discovery Verification ---');

  await test('4.1 All 5 existing Adzuna records in database are confirmed CLOSED', async () => {
    const adzunaDbJobs = await db.job.findMany({
      where: { source: 'ADZUNA' },
      select: { externalId: true, title: true, status: true, publishedAt: true },
    });
    assert.strictEqual(adzunaDbJobs.length, 5, 'Must have exactly 5 Adzuna records');
    for (const job of adzunaDbJobs) {
      assert.strictEqual(job.status, 'CLOSED', `Job ${job.externalId} must have status CLOSED`);
      assert.ok(job.publishedAt instanceof Date, `Job ${job.externalId} original publishedAt must be preserved`);
    }
  });

  await test('4.2 Candidate search does NOT return any CLOSED or ineligible Adzuna records', async () => {
    const searchResult = await JobSearchService.searchJobs({
      q: 'Cloud',
      page: 1,
      limit: 50,
    });
    const adzunaFound = searchResult.items.filter((j) => j.source === 'ADZUNA');
    assert.strictEqual(adzunaFound.length, 0, 'Candidate search must return 0 Adzuna jobs since all are closed');
  });

  await test('4.3 Candidate search successfully returns an Adzuna job that is PUBLISHED and <= 25 days old', async () => {
    const tempTestId = 'test-fresh-adzuna-999';
    try {
      await db.job.create({
        data: {
          title: 'FreshAdzunaSpecialist Test Role',
          company: 'Acme Test Corp',
          location: 'Bengaluru, Karnataka',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: '1-3 years',
          description: 'Testing fresh Adzuna job visibility.',
          source: 'ADZUNA',
          externalId: tempTestId,
          applyUrl: 'https://www.adzuna.in/land/ad/test-fresh-adzuna-999?utm_medium=api',
          status: 'PUBLISHED',
          publishedAt: new Date(Date.now() - 2 * ONE_DAY_MS), // 2 days old (well within 25 days)
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      const searchResult = await JobSearchService.searchJobs({
        q: 'FreshAdzunaSpecialist',
        page: 1,
        limit: 10,
      });

      const matched = searchResult.items.find((j) => j.externalId === tempTestId);
      assert.ok(matched, 'Published 2-day-old Adzuna job must appear in search results');
      assert.strictEqual(matched?.source, 'ADZUNA');
      assert.strictEqual(matched?.applyUrl, 'https://www.adzuna.in/land/ad/test-fresh-adzuna-999?utm_medium=api');
    } finally {
      await db.job.deleteMany({ where: { externalId: tempTestId } });
    }
  });

  await test('4.4 Partial unique index { source: 1, externalId: 1 } remains intact on Job collection', async () => {
    const { execSync } = require('child_process');
    const out = execSync(
      `/opt/homebrew/bin/mongosh "mongodb://127.0.0.1:27018/pathway_jobs_dev" --quiet --eval "JSON.stringify(db.Job.getIndexes())"`
    ).toString();
    const indexes = JSON.parse(out);
    const partialUniqueIndex = indexes.find(
      (idx: any) =>
        idx.key &&
        idx.key.source === 1 &&
        idx.key.externalId === 1 &&
        idx.unique === true
    );
    assert.ok(partialUniqueIndex, 'Must find unique index with key { source: 1, externalId: 1 }');
    assert.strictEqual(partialUniqueIndex.unique, true, 'Index must have unique: true');
    assert.strictEqual(partialUniqueIndex.name, 'uniq_job_source_externalId_string');
    assert.deepStrictEqual(
      partialUniqueIndex.partialFilterExpression,
      { externalId: { $type: 'string' } },
      'Index must have partialFilterExpression: { externalId: { $type: "string" } }'
    );
  });

  // =========================================================================
  // Section 5: Non-Regression for Other Sources (DIRECT, GREENHOUSE, LEVER, JOBVETTA)
  // =========================================================================
  console.log('\n--- Section 5: Non-Regression for Other Sources ---');

  await test('5.1 DIRECT jobs 45 days old remain active and are NOT expired by age alone', () => {
    const directJob45d = {
      source: 'DIRECT',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 45 * ONE_DAY_MS),
      expiresAt: null,
    };
    assert.strictEqual(JobExpirationService.isJobExpired(directJob45d, fixedNow), false);
  });

  await test('5.2 GREENHOUSE jobs 45 days old remain active and are NOT subject to 25-day cutoff', () => {
    const ghJob45d = {
      source: 'GREENHOUSE',
      externalId: 'gh-9988',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 45 * ONE_DAY_MS),
      expiresAt: null,
    };
    assert.strictEqual(JobExpirationService.isJobExpired(ghJob45d, fixedNow), false);
  });

  await test('5.3 LEVER jobs 45 days old remain active and are NOT subject to 25-day cutoff', () => {
    const levJob45d = {
      source: 'LEVER',
      externalId: 'lev-3344',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 45 * ONE_DAY_MS),
      expiresAt: null,
    };
    assert.strictEqual(JobExpirationService.isJobExpired(levJob45d, fixedNow), false);
  });

  await test('5.4 JOBVETTA jobs 45 days old remain active and are NOT subject to 25-day cutoff', () => {
    const jobvetta45d = {
      source: 'JOBVETTA',
      externalId: 'jv-7766',
      status: 'PUBLISHED',
      publishedAt: new Date(fixedNow.getTime() - 45 * ONE_DAY_MS),
      expiresAt: null,
    };
    assert.strictEqual(JobExpirationService.isJobExpired(jobvetta45d, fixedNow), false);
  });

  await test('5.5 Other sources pass Stage A eligibility without Adzuna 25-day freshness check', () => {
    const directRaw: RawJobPayload = {
      ...baseRawJob,
      source: 'DIRECT',
      postedAt: new Date(fixedNow.getTime() - 50 * ONE_DAY_MS),
    };
    const directEligibility = JobEligibilityValidator.validate(directRaw, undefined, fixedNow);
    assert.strictEqual(directEligibility.outcome, 'ELIGIBLE');

    const jvRaw: RawJobPayload = {
      ...baseRawJob,
      source: 'JOBVETTA',
      postedAt: new Date(fixedNow.getTime() - 50 * ONE_DAY_MS),
    };
    const jvEligibility = JobEligibilityValidator.validate(jvRaw, undefined, fixedNow);
    assert.strictEqual(jvEligibility.outcome, 'ELIGIBLE');
  });

  console.log('\n======================================================================');
  console.log(`Adzuna Freshness Policy Tests: ${passed} PASSED, ${total - passed} FAILED (Total: ${total})`);
  console.log('======================================================================\n');

  if (passed !== total) {
    process.exit(1);
  }
}

runAdzunaFreshnessPolicyTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal test error:', err);
    process.exit(1);
  });
