import assert from 'node:assert';
import {
  JobIngestionDryRunService,
  APPROVED_DRY_RUN_EMPLOYER_IDS,
} from '../services/jobs/jobIngestionDryRunService';
import { GreenhouseAdapter } from '../services/jobs/adapters/greenhouseAdapter';
import { LeverAdapter } from '../services/jobs/adapters/leverAdapter';
import { getEmployerById, VERIFIED_EMPLOYERS_REGISTRY } from '../services/jobs/employerRegistry';
import { RawJobPayload } from '../services/jobs/types';
import { db } from '../db/client';

console.log('🧪 Starting PATHWAY.ECO Ingestion Dry-Run Verification Suite (Deterministic/Offline)...\n');

let passedTests = 0;
let totalTests = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  totalTests++;
  try {
    await fn();
    console.log(`  ✓ PASSED: ${name}`);
    passedTests++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    Error: ${err.message}`);
    console.error(err.stack);
    process.exit(1);
  }
}

// Instant sleep helper for tests
const instantSleep = async (_ms: number) => {};

async function runTestSuite() {
  // ============================================================================
  // Test 1: All five approved employer configurations
  // ============================================================================
  await test('1. All five approved employer configurations exist and are verified active', () => {
    assert.strictEqual(APPROVED_DRY_RUN_EMPLOYER_IDS.length, 5);
    const expected = ['razorpay', 'thoughtworks', 'inmobi', 'cred', 'meesho'];
    assert.deepStrictEqual([...APPROVED_DRY_RUN_EMPLOYER_IDS].sort(), expected.sort());

    for (const empId of APPROVED_DRY_RUN_EMPLOYER_IDS) {
      const emp = getEmployerById(empId);
      assert.ok(emp, `Employer ${empId} must exist in registry`);
      assert.strictEqual(emp.isActive, true, `Employer ${empId} must be active`);
      assert.ok(emp.boardToken, `Employer ${empId} must have a boardToken`);
    }

    // Verify unapproved employers are rejected
    assert.strictEqual(JobIngestionDryRunService.isApprovedEmployer('hackerrank'), false);
    assert.strictEqual(JobIngestionDryRunService.isApprovedEmployer('swiggy'), false);
    assert.strictEqual(JobIngestionDryRunService.isApprovedEmployer('postman'), false);
    assert.strictEqual(JobIngestionDryRunService.isApprovedEmployer('random_employer'), false);
  });

  // ============================================================================
  // Test 2: Greenhouse and Lever mock response handling
  // ============================================================================
  await test('2. Greenhouse and Lever response mapping and handling', async () => {
    // Mock Greenhouse payload
    const ghRaw = {
      id: 12345,
      title: 'Senior Frontend Engineer',
      location: { name: 'Bengaluru, India' },
      offices: [{ name: 'Bengaluru' }],
      content: '<p>Responsibilities:</p>• Build React web apps<p>Requirements:</p>• 5+ years React and TypeScript',
      first_published: '2026-01-15T10:00:00Z',
      absolute_url: 'https://boards.greenhouse.io/razorpaysoftwareprivatelimited/jobs/12345',
    };
    const mappedGh = GreenhouseAdapter.mapRawJob(ghRaw, 'razorpaysoftwareprivatelimited', 'Razorpay');
    assert.strictEqual(mappedGh.externalId, '12345');
    assert.strictEqual(mappedGh.source, 'GREENHOUSE');
    assert.strictEqual(mappedGh.title, 'Senior Frontend Engineer');
    assert.ok(mappedGh.locationRaw.includes('Bengaluru'));
    assert.strictEqual(mappedGh.applyUrl, 'https://boards.greenhouse.io/razorpaysoftwareprivatelimited/jobs/12345');
    assert.ok(mappedGh.postedAt instanceof Date);

    // Mock Lever payload
    const leverRaw = {
      id: 'lever-abc-123',
      text: 'Backend Engineer - Payments',
      categories: {
        location: 'Bengaluru',
        allLocations: ['Bengaluru'],
        commitment: 'Full-time',
      },
      description: '<p>Responsibilities:</p>• Design microservices with Go and Kafka<p>Requirements:</p>• Distributed systems',
      applyUrl: 'https://jobs.lever.co/cred/lever-abc-123/apply',
      createdAt: 1768471200000,
    };
    const mappedLever = LeverAdapter.mapRawJob(leverRaw, 'cred', 'CRED');
    assert.strictEqual(mappedLever.externalId, 'lever-abc-123');
    assert.strictEqual(mappedLever.source, 'LEVER');
    assert.strictEqual(mappedLever.title, 'Backend Engineer - Payments');
    assert.strictEqual(mappedLever.employmentTypeRaw, 'Full-time');
    assert.ok(mappedLever.postedAt instanceof Date);
  });

  // ============================================================================
  // Test 3: Pagination and duplicate detection
  // ============================================================================
  await test('3. Deduplication and pagination tracking in dry-run', async () => {
    const mockGreenhouse = new GreenhouseAdapter({ sleepFn: instantSleep });
    mockGreenhouse.fetchJobsForEmployer = async () => [
      {
        externalId: 'job-1',
        source: 'GREENHOUSE',
        sourceBoardToken: 'razorpaysoftwareprivatelimited',
        companyName: 'Razorpay',
        title: 'Backend Engineer',
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Build APIs with Node.js and PostgreSQL',
        applyUrl: 'https://boards.greenhouse.io/jobs/1',
        postedAt: new Date(),
      },
      {
        externalId: 'job-1', // Duplicate!
        source: 'GREENHOUSE',
        sourceBoardToken: 'razorpaysoftwareprivatelimited',
        companyName: 'Razorpay',
        title: 'Backend Engineer (Duplicate)',
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Duplicate posting',
        applyUrl: 'https://boards.greenhouse.io/jobs/1',
        postedAt: new Date(),
      },
      {
        externalId: 'job-2',
        source: 'GREENHOUSE',
        sourceBoardToken: 'razorpaysoftwareprivatelimited',
        companyName: 'Razorpay',
        title: 'Product Manager',
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Lead roadmaps and agile sprints',
        applyUrl: 'https://boards.greenhouse.io/jobs/2',
        postedAt: new Date(),
      },
    ];

    const dryRun = new JobIngestionDryRunService({ greenhouse: mockGreenhouse });
    const result = await dryRun.dryRunEmployer('razorpay');

    assert.strictEqual(result.totalFetched, 3);
    assert.strictEqual(result.duplicateCount, 1);
    assert.strictEqual(result.uniquePostingsCount, 2);
  });

  // ============================================================================
  // Test 4: Stage A eligibility outcomes
  // ============================================================================
  await test('4. Stage A eligibility outcomes in dry run', async () => {
    const mockLever = new LeverAdapter({ sleepFn: instantSleep });
    mockLever.fetchJobsForEmployer = async () => [
      {
        externalId: 'cred-in',
        source: 'LEVER',
        sourceBoardToken: 'cred',
        companyName: 'CRED',
        title: 'Senior Software Engineer',
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Java, Spring Boot microservices',
        applyUrl: 'https://jobs.lever.co/cred/cred-in',
        postedAt: new Date(),
      },
      {
        externalId: 'cred-us',
        source: 'LEVER',
        sourceBoardToken: 'cred',
        companyName: 'CRED',
        title: 'Software Engineer - US Operations',
        locationRaw: 'San Francisco, CA, USA', // Foreign location -> Ineligible
        descriptionRaw: 'Build US integrations',
        applyUrl: 'https://jobs.lever.co/cred/cred-us',
        postedAt: new Date(),
      },
      {
        externalId: 'cred-ambiguous',
        source: 'LEVER',
        sourceBoardToken: 'cred',
        companyName: 'CRED',
        title: 'Strategic Advisor',
        locationRaw: 'Remote', // Ambiguous remote without country specification -> Review or Ineligible
        descriptionRaw: 'General advisory',
        applyUrl: 'https://jobs.lever.co/cred/cred-ambiguous',
        postedAt: new Date(),
      },
    ];

    const dryRun = new JobIngestionDryRunService({ lever: mockLever });
    const result = await dryRun.dryRunEmployer('cred');

    assert.strictEqual(result.totalFetched, 3);
    assert.ok(result.stageA.eligibleCount >= 1, 'Must detect eligible India engineering job');
    assert.ok(result.stageA.ineligibleCount >= 1, 'Must detect ineligible foreign location job');
    assert.strictEqual(result.stageA.ineligibleBreakdown['FOREIGN_LOCATION'], 1);
  });

  // ============================================================================
  // Test 5: Stage B taxonomy outcomes
  // ============================================================================
  await test('5. Stage B taxonomy classification outcomes and distribution', async () => {
    const mockGreenhouse = new GreenhouseAdapter({ sleepFn: instantSleep });
    mockGreenhouse.fetchJobsForEmployer = async () => [
      {
        externalId: 'tw-cloud',
        source: 'GREENHOUSE',
        sourceBoardToken: 'thoughtworks',
        companyName: 'Thoughtworks',
        title: 'DevOps Engineer',
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Responsibilities: Design AWS, Kubernetes, Terraform CI/CD pipelines. Requirements: Docker, Ansible, Linux, DevOps.',
        applyUrl: 'https://boards.greenhouse.io/thoughtworks/jobs/tw-cloud',
        postedAt: new Date(),
      },
      {
        externalId: 'tw-data',
        source: 'GREENHOUSE',
        sourceBoardToken: 'thoughtworks',
        companyName: 'Thoughtworks',
        title: 'Data Engineer',
        locationRaw: 'Pune, India',
        descriptionRaw: 'Responsibilities: Build ETL pipelines with Apache Spark, Airflow, and Snowflake. Requirements: Python, SQL.',
        applyUrl: 'https://boards.greenhouse.io/thoughtworks/jobs/tw-data',
        postedAt: new Date(),
      },
    ];

    const dryRun = new JobIngestionDryRunService({ greenhouse: mockGreenhouse });
    const result = await dryRun.dryRunEmployer('thoughtworks');

    assert.strictEqual(result.stageA.eligibleCount, 2);
    assert.ok(result.stageB.autoClassifiedCount >= 1, 'Must auto-classify strong technical postings');
    assert.ok(
      Object.keys(result.stageB.categoryDistribution).length > 0,
      'Must record category distribution'
    );
    assert.ok(
      Object.keys(result.stageB.specializationDistribution).length > 0,
      'Must record specialization distribution'
    );
  });

  // ============================================================================
  // Test 6: Timeout and incomplete-feed behavior
  // ============================================================================
  await test('6. Handles timeouts and incomplete feeds safely without corrupting status', async () => {
    const mockGreenhouse = new GreenhouseAdapter({ sleepFn: instantSleep });
    mockGreenhouse.fetchJobsForEmployer = async () => {
      const err: any = new Error('Employer fetch timed out after 50ms');
      err.name = 'AbortError';
      throw err;
    };

    const dryRun = new JobIngestionDryRunService({ greenhouse: mockGreenhouse });
    const result = await dryRun.dryRunEmployer('inmobi', { timeoutMs: 50 });

    assert.strictEqual(result.fetchOutcome, 'TIMEOUT');
    assert.strictEqual(result.httpStatus, 'TIMEOUT');
    assert.strictEqual(result.totalFetched, 0);
    assert.strictEqual(result.pagination.paginationCompleted, false);
    assert.ok(result.error?.includes('timed out'));
  });

  // ============================================================================
  // Test 7: Missing publication dates and apply URLs
  // ============================================================================
  await test('7. Distinguishes missing vs invalid publication dates and apply URLs', () => {
    // Missing URL
    assert.strictEqual(JobIngestionDryRunService.validateUrl(''), 'MISSING');
    assert.strictEqual(JobIngestionDryRunService.validateUrl(undefined), 'MISSING');
    // Invalid URL
    assert.strictEqual(JobIngestionDryRunService.validateUrl('not-a-url'), 'INVALID');
    assert.strictEqual(JobIngestionDryRunService.validateUrl('ftp://invalid-proto'), 'INVALID');
    // Valid URL
    assert.strictEqual(JobIngestionDryRunService.validateUrl('https://boards.greenhouse.io/job/1'), 'VALID');
    assert.strictEqual(JobIngestionDryRunService.validateUrl('http://jobs.lever.co/job/2'), 'VALID');

    // Missing publication date
    const rawMissing: RawJobPayload = {
      externalId: '1',
      source: 'GREENHOUSE',
      sourceBoardToken: 'token',
      companyName: 'Company',
      title: 'Title',
      locationRaw: 'Loc',
      descriptionRaw: 'Desc',
      applyUrl: 'https://example.com',
      postedAt: null,
      rawJson: {},
    };
    assert.strictEqual(JobIngestionDryRunService.validatePublicationDate(rawMissing), 'MISSING');

    // Invalid publication date
    const rawInvalid: RawJobPayload = {
      ...rawMissing,
      rawJson: { first_published: 'not-a-date' },
    };
    assert.strictEqual(JobIngestionDryRunService.validatePublicationDate(rawInvalid), 'INVALID');

    // Valid publication date
    const rawValid: RawJobPayload = {
      ...rawMissing,
      postedAt: new Date('2026-02-01T00:00:00Z'),
      rawJson: { first_published: '2026-02-01T00:00:00Z' },
    };
    assert.strictEqual(JobIngestionDryRunService.validatePublicationDate(rawValid), 'VALID');
  });

  // ============================================================================
  // Test 8: Zero database mutation calls
  // ============================================================================
  await test('8. Confirms absolute zero database mutations occur during dry run', async () => {
    // Capture counts before
    const jobCountBefore = await db.job.count();
    const auditCountBefore = await db.auditLog.count();

    const mockGreenhouse = new GreenhouseAdapter({ sleepFn: instantSleep });
    mockGreenhouse.fetchJobsForEmployer = async () => [
      {
        externalId: 'mock-100',
        source: 'GREENHOUSE',
        sourceBoardToken: 'razorpaysoftwareprivatelimited',
        companyName: 'Razorpay',
        title: 'Staff Security Engineer',
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Responsibilities: AppSec, DevSecOps. Requirements: SIEM, Burp Suite, Python.',
        applyUrl: 'https://boards.greenhouse.io/job/100',
        postedAt: new Date(),
      },
    ];

    const dryRun = new JobIngestionDryRunService({ greenhouse: mockGreenhouse });
    const result = await dryRun.dryRunEmployer('razorpay');

    assert.strictEqual(result.totalFetched, 1);
    assert.strictEqual(result.stageA.eligibleCount, 1);

    // Verify counts after
    const jobCountAfter = await db.job.count();
    const auditCountAfter = await db.auditLog.count();

    assert.strictEqual(jobCountAfter, jobCountBefore, 'Job count must not change!');
    assert.strictEqual(auditCountAfter, auditCountBefore, 'AuditLog count must not change!');
  });

  // ============================================================================
  // Test 9: Failure of one source without corrupting other source results
  // ============================================================================
  await test('9. Failure of one employer board does not corrupt other employers in dry run', async () => {
    const mockGreenhouse = new GreenhouseAdapter({ sleepFn: instantSleep });
    mockGreenhouse.fetchJobsForEmployer = async (boardToken) => {
      if (boardToken === 'razorpaysoftwareprivatelimited') {
        throw new Error('HTTP 500 Internal Server Error from Greenhouse');
      }
      return [
        {
          externalId: 'tw-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Software Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: 'Full stack React and Node.js',
          applyUrl: 'https://boards.greenhouse.io/job/tw-1',
          postedAt: new Date(),
        },
      ];
    };

    const mockLever = new LeverAdapter({ sleepFn: instantSleep });
    mockLever.fetchJobsForEmployer = async () => [];

    const dryRun = new JobIngestionDryRunService({
      greenhouse: mockGreenhouse,
      lever: mockLever,
    });

    const summary = await dryRun.dryRunAllApprovedEmployers({
      employerIds: ['razorpay', 'thoughtworks'],
    });

    assert.strictEqual(summary.employersTested, 2);
    const rzResult = summary.results.find((r) => r.employerId === 'razorpay');
    const twResult = summary.results.find((r) => r.employerId === 'thoughtworks');

    assert.ok(rzResult);
    assert.strictEqual(rzResult.fetchOutcome, 'FAILURE');
    assert.ok(rzResult.error?.includes('500'));

    assert.ok(twResult);
    assert.strictEqual(twResult.fetchOutcome, 'SUCCESS');
    assert.strictEqual(twResult.totalFetched, 1);
    assert.strictEqual(twResult.stageA.eligibleCount, 1);
  });

  // ============================================================================
  // Test 10: Confirmation that original ingestion path remains unchanged
  // ============================================================================
  await test('10. Confirms production JobIngestionService methods and signatures remain intact', () => {
    const { JobIngestionService } = require('../services/jobs/jobIngestionService');
    assert.strictEqual(typeof JobIngestionService.syncEmployer, 'function');
    assert.strictEqual(typeof JobIngestionService.syncAllActiveEmployers, 'function');
    assert.strictEqual(typeof JobIngestionService.cleanHtml, 'function');
    assert.strictEqual(typeof JobIngestionService.extractBulletPoints, 'function');
    assert.strictEqual(typeof JobIngestionService.detectSkills, 'function');
  });

  console.log(`\n======================================================================`);
  console.log(`Ingestion Dry-Run Tests Finished: ${passedTests} PASSED, 0 FAILED (Total: ${totalTests})`);
  console.log(`======================================================================\n`);
}

runTestSuite().catch((err) => {
  console.error('Fatal error running test suite:', err);
  process.exit(1);
});
