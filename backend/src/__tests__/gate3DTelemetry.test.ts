import assert from 'node:assert';
import { db } from '../db/client';
import { JobIngestionService } from '../services/jobs/jobIngestionService';
import {
  IngestionTelemetryService,
  getConfidenceBucket,
  EmployerSyncTelemetry,
} from '../services/jobs/telemetry/ingestionTelemetryService';
import { AuditService } from '../services/auditService';
import { RawJobPayload, VerifiedEmployerConfig } from '../services/jobs/types';

/**
 * PATHWAY.ECO — Phase 3, Sub-Gate 3D: Ingestion Telemetry & Operational Monitoring
 *
 * Verifies:
 * 1. End-to-End Successful Employer Sync Telemetry across all 5 dimensions.
 * 2. Failed Ingestion & Empty Feed Telemetry handling.
 * 3. Stage A Eligibility Telemetry Breakdown (4 exclusion reasons, 4 review reasons).
 * 4. Stage B Taxonomy Telemetry Breakdown (outcomes, distributions, confidence buckets).
 * 5. Adapter Resilience, Retry & Pagination Telemetry (Lever pagination, Greenhouse retries).
 * 6. Operational Error & Fault Telemetry (Audit failure, Emergency close failure, Race recovery).
 * 7. Data Quality Screening Telemetry (missing fields, invalid URLs, pagination failure).
 * 8. Telemetry Resilience, Multi-Employer Isolation & Privacy Safeguards.
 */

console.log('🧪 Starting Sub-Gate 3D: Ingestion Telemetry & Operational Monitoring Tests...\n');

let passed = 0;
let failed = 0;

async function it(description: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error(`     Error: ${err.message}`);
    console.error(err.stack);
    failed++;
  }
}

// In-Memory Mock Store for DB operations
interface MockStore {
  jobs: Map<string, any>;
  auditLogs: any[];
}

const mockStore: MockStore = {
  jobs: new Map(),
  auditLogs: [],
};

function resetMockStore() {
  mockStore.jobs.clear();
  mockStore.auditLogs = [];
}

// Intercept Prisma Client methods on db
const originalJobFindFirst = db.job.findFirst;
const originalJobFindUnique = db.job.findUnique;
const originalJobFindMany = db.job.findMany;
const originalJobCreate = db.job.create;
const originalJobUpdate = db.job.update;
const originalJobCount = db.job.count;
const originalAuditCreate = db.auditLog.create;
const originalAuditFindFirst = db.auditLog.findFirst;

function installDbMocks() {
  (db.job as any).findFirst = async (args: any) => {
    for (const job of mockStore.jobs.values()) {
      let match = true;
      if (args.where?.source && job.source !== args.where.source) match = false;
      if (args.where?.externalId && job.externalId !== args.where.externalId) match = false;
      if (args.where?.id && job.id !== args.where.id) match = false;
      if (match) return { ...job };
    }
    return null;
  };

  (db.job as any).findUnique = async (args: any) => {
    const job = mockStore.jobs.get(args.where.id);
    if (!job) return null;
    return { ...job, _count: { applications: 0 } };
  };

  (db.job as any).findMany = async (args: any) => {
    let result = Array.from(mockStore.jobs.values());
    if (args.where?.status?.in) {
      result = result.filter((j) => args.where.status.in.includes(j.status));
    } else if (args.where?.status) {
      result = result.filter((j) => j.status === args.where.status);
    }
    if (args.where?.source) {
      if (typeof args.where.source === 'string') {
        result = result.filter((j) => j.source === args.where.source);
      } else if (args.where.source.in) {
        result = result.filter((j) => args.where.source.in.includes(j.source));
      }
    }
    if (args.where?.sourceBoardToken) {
      result = result.filter((j) => j.sourceBoardToken === args.where.sourceBoardToken);
    }
    return result.map((j) => ({ ...j, _count: { applications: 0 } }));
  };

  (db.job as any).create = async (args: any) => {
    const id = `job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const record = {
      id,
      ...args.data,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockStore.jobs.set(id, record);
    return { ...record };
  };

  (db.job as any).update = async (args: any) => {
    const existing = mockStore.jobs.get(args.where.id);
    if (!existing) throw new Error(`Job not found: ${args.where.id}`);
    const updated = {
      ...existing,
      ...args.data,
      updatedAt: new Date(),
    };
    mockStore.jobs.set(args.where.id, updated);
    return { ...updated };
  };

  (db.job as any).count = async (args: any) => {
    const records = await (db.job as any).findMany(args);
    return records.length;
  };

  (db.auditLog as any).create = async (args: any) => {
    const id = `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const record = {
      id,
      ...args.data,
      createdAt: new Date(),
    };
    mockStore.auditLogs.push(record);
    return { ...record };
  };

  (db.auditLog as any).findFirst = async (args: any) => {
    const matches = mockStore.auditLogs.filter((log) => {
      let match = true;
      if (args.where?.resourceType && log.resourceType !== args.where.resourceType) match = false;
      if (args.where?.resourceId && log.resourceId !== args.where.resourceId) match = false;
      if (args.where?.action && log.action !== args.where.action) match = false;
      return match;
    });
    if (matches.length === 0) return null;
    return { ...matches[matches.length - 1] };
  };
}

function restoreDbMocks() {
  (db.job as any).findFirst = originalJobFindFirst;
  (db.job as any).findUnique = originalJobFindUnique;
  (db.job as any).findMany = originalJobFindMany;
  (db.job as any).create = originalJobCreate;
  (db.job as any).update = originalJobUpdate;
  (db.job as any).count = originalJobCount;
  (db.auditLog as any).create = originalAuditCreate;
  (db.auditLog as any).findFirst = originalAuditFindFirst;
}

const originalGreenhouse = (JobIngestionService as any).greenhouse;
const originalLever = (JobIngestionService as any).lever;

async function runAllTests() {
  installDbMocks();
  IngestionTelemetryService.clearHistory();

  // ==========================================================================
  // Section 1: End-to-End Successful Employer Sync Telemetry
  // ==========================================================================
  console.log('--- Section 1: End-to-End Successful Employer Sync Telemetry ---');

  await it('1.1 Ingestion emits comprehensive telemetry event with all 5 dimensions populated', async () => {
    resetMockStore();
    IngestionTelemetryService.clearHistory();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-gh-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Frontend React Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>React, TypeScript, Next.js, and Redux developer.</p>',
          applyUrl: 'https://careers.thoughtworks.com/react-1',
          postedAt: new Date('2026-11-15'),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);
    assert.ok(result.telemetry, 'Telemetry must be present on IngestionEmployerResult');

    const tel = result.telemetry!;

    // Event identification & naming
    assert.match(tel.eventId, /^sync_\d+_[a-z0-9]+$/);
    assert.strictEqual(tel.eventName, 'job_ingestion.employer_sync.completed');
    assert.ok(new Date(tel.timestamp).getTime() > 0);

    // Dimension A: Employer & Timing & Fetch
    assert.strictEqual(tel.employer.employerId, 'thoughtworks');
    assert.strictEqual(tel.employer.employerName, 'Thoughtworks');
    assert.strictEqual(tel.employer.provider, 'GREENHOUSE');
    assert.strictEqual(tel.employer.boardToken, 'thoughtworks');
    assert.ok(tel.timing.durationMs >= 0);
    assert.strictEqual(tel.fetch.success, true);
    assert.strictEqual(tel.fetch.totalFetched, 1);
    assert.strictEqual(tel.fetch.pagination.completed, true);
    assert.strictEqual(tel.fetch.pagination.failed, false);
    assert.strictEqual(tel.fetch.http.retryCount, 0);
    assert.strictEqual(tel.fetch.http.rateLimitEvents, 0);

    // Dimension B: Stage A
    assert.strictEqual(tel.stageA.totalEvaluated, 1);
    assert.strictEqual(tel.stageA.eligibleCount, 1);
    assert.strictEqual(tel.stageA.ineligibleCount, 0);
    assert.strictEqual(tel.stageA.needsHumanReviewCount, 0);

    // Dimension C: Stage B
    assert.strictEqual(tel.stageB.totalEvaluated, 1);
    assert.strictEqual(tel.stageB.autoClassifiedCount, 1);
    assert.strictEqual(tel.stageB.needsHumanReviewCount, 0);
    assert.strictEqual(tel.stageB.lowConfidenceCount, 0);
    assert.strictEqual(tel.stageB.byPrimaryCategory['software-development'], 1);
    assert.strictEqual(tel.stageB.byPrimarySpecialization['frontend-development'], 1);
    assert.strictEqual(tel.stageB.confidenceBuckets['0.80-0.89'], 1);

    // Dimension D: Outcomes
    assert.strictEqual(tel.outcomes.addedCount, 1);
    assert.strictEqual(tel.outcomes.updatedCount, 0);
    assert.strictEqual(tel.outcomes.closedCount, 0);
    assert.strictEqual(tel.outcomes.discardedCount, 0);
    assert.strictEqual(tel.outcomes.staleCount, 0);
    assert.strictEqual(tel.outcomes.mandatoryAuditFailures, 0);
    assert.strictEqual(tel.outcomes.emergencyCloseFailures, 0);
    assert.strictEqual(tel.outcomes.raceCollisionRecoveries, 0);

    // Dimension E: Data Quality
    assert.strictEqual(tel.dataQuality.missingPostedAtCount, 0);
    assert.strictEqual(tel.dataQuality.missingDescriptionCount, 0);
    assert.strictEqual(tel.dataQuality.invalidApplyUrlCount, 0);
    assert.strictEqual(tel.dataQuality.missingMetadataCount, 0);
    assert.strictEqual(tel.dataQuality.paginationFailureCount, 0);
  });

  await it('1.2 Telemetry event is recorded in IngestionTelemetryService in-memory history', async () => {
    const latest = IngestionTelemetryService.getLatestForEmployer('thoughtworks');
    assert.ok(latest, 'Must retrieve latest telemetry for thoughtworks');
    assert.strictEqual(latest?.employer.employerId, 'thoughtworks');
    assert.strictEqual(latest?.fetch.totalFetched, 1);

    const history = IngestionTelemetryService.getRecentHistory(10);
    assert.ok(history.length >= 1, 'History must contain at least 1 record');
    assert.strictEqual(history[0].eventId, latest?.eventId);
  });

  // ==========================================================================
  // Section 2: Failed Ingestion & Empty Feed Telemetry
  // ==========================================================================
  console.log('--- Section 2: Failed Ingestion & Empty Feed Telemetry ---');

  await it('2.1 Adapter fetch failure captures fetch.success: false, error message, zeroed totalFetched, and skips reconciliation', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => {
        throw new Error('ATS Greenhouse 503 Service Unavailable');
      },
      getLastFetchMetrics: () => ({
        pagesFetched: 0,
        paginationCompleted: false,
        paginationFailed: false,
        retryCount: 3,
        rateLimitEvents: 1,
      }),
    };

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, false);
    assert.ok(result.error?.includes('503'));
    assert.ok(result.telemetry);

    const tel = result.telemetry!;
    assert.strictEqual(tel.fetch.success, false);
    assert.strictEqual(tel.fetch.error, 'ATS Greenhouse 503 Service Unavailable');
    assert.strictEqual(tel.fetch.totalFetched, 0);
    assert.strictEqual(tel.fetch.http.retryCount, 3);
    assert.strictEqual(tel.fetch.http.rateLimitEvents, 1);

    // Invariant: Failed fetch evaluates 0 jobs and produces 0 outcomes
    assert.strictEqual(tel.stageA.totalEvaluated, 0);
    assert.strictEqual(tel.stageB.totalEvaluated, 0);
    assert.strictEqual(tel.outcomes.addedCount, 0);
    assert.strictEqual(tel.outcomes.closedCount, 0);
  });

  await it('2.2 Empty payload with existing active DB jobs skips reconciliation and emits zero-count telemetry', async () => {
    resetMockStore();

    // Pre-populate DB with an active job
    mockStore.jobs.set('job-active-1', {
      id: 'job-active-1',
      source: 'GREENHOUSE',
      sourceBoardToken: 'thoughtworks',
      externalId: 'ext-old-1',
      status: 'PUBLISHED',
      consecutiveMissingSyncs: 0,
    });

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [],
      getLastFetchMetrics: () => ({
        pagesFetched: 1,
        paginationCompleted: true,
        paginationFailed: false,
        retryCount: 0,
        rateLimitEvents: 0,
      }),
    };

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.totalFetched, 0);
    assert.strictEqual(result.closedCount, 0);

    const existingJob = mockStore.jobs.get('job-active-1');
    assert.strictEqual(existingJob.status, 'PUBLISHED', 'Existing job must remain PUBLISHED on empty payload');
    assert.strictEqual(existingJob.consecutiveMissingSyncs, 0);

    const tel = result.telemetry!;
    assert.strictEqual(tel.fetch.totalFetched, 0);
    assert.strictEqual(tel.outcomes.closedCount, 0);
    assert.strictEqual(tel.outcomes.staleCount, 0);
  });

  // ==========================================================================
  // Section 3: Stage A Eligibility Telemetry Breakdown
  // ==========================================================================
  console.log('--- Section 3: Stage A Eligibility Telemetry Breakdown ---');

  await it('3.1 Stage A ineligibility counts correctly split across all 4 approved exclusion reasons', async () => {
    resetMockStore();

    // Part A: Sync Thoughtworks with 3 exclusion categories
    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        // 1. FOREIGN_LOCATION
        {
          externalId: 'ext-foreign-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Software Engineer',
          locationRaw: 'London, United Kingdom',
          descriptionRaw: '<p>Backend engineering in our London office.</p>',
          applyUrl: 'https://careers.thoughtworks.com/lon-1',
          postedAt: new Date(),
        },
        // 2. REMOTE_EXCLUDES_INDIA
        {
          externalId: 'ext-remote-ex-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Full Stack Engineer',
          locationRaw: 'Remote (US Only)',
          descriptionRaw: '<p>Must be eligible to work in the United States without sponsorship.</p>',
          applyUrl: 'https://careers.thoughtworks.com/us-only-1',
          postedAt: new Date(),
        },
        // 3. NON_TECHNICAL
        {
          externalId: 'ext-nontech-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Executive Assistant to the VP',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Calendar management, travel planning, meeting agendas.</p>',
          applyUrl: 'https://careers.thoughtworks.com/ea-1',
          postedAt: new Date(),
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

    const resTW = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(resTW.success, true);
    assert.strictEqual(resTW.totalFetched, 3);

    const telTW = resTW.telemetry!;
    assert.strictEqual(telTW.stageA.totalEvaluated, 3);
    assert.strictEqual(telTW.stageA.eligibleCount, 0);
    assert.strictEqual(telTW.stageA.ineligibleCount, 3);
    assert.strictEqual(telTW.stageA.byExclusionReason.FOREIGN_LOCATION, 1);
    assert.strictEqual(telTW.stageA.byExclusionReason.REMOTE_EXCLUDES_INDIA, 1);
    assert.strictEqual(telTW.stageA.byExclusionReason.NON_TECHNICAL, 1);
    assert.strictEqual(telTW.stageA.byExclusionReason.GOV_PSU_RECRUITMENT, 0);
    assert.strictEqual(telTW.outcomes.discardedCount, 3);

    // Part B: Direct Government / PSU hiring authority exclusion (GOV_PSU_RECRUITMENT)
    const isroConfig: VerifiedEmployerConfig = {
      id: 'isro-recruitment',
      name: 'ISRO',
      provider: 'GREENHOUSE',
      boardToken: 'isro',
      website: 'https://isro.gov.in',
      indianHQs: ['Bengaluru'],
      isActive: true,
    };

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-isro-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'isro',
          companyName: 'ISRO',
          title: 'Scientist / Engineer SD',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Direct statutory recruitment for space research establishment.</p>',
          applyUrl: 'https://isro.gov.in/careers/sd-1',
          postedAt: new Date(),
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

    const resISRO = await JobIngestionService.executeSyncEmployer(isroConfig);
    assert.strictEqual(resISRO.success, true);
    assert.strictEqual(resISRO.totalFetched, 1);

    const telISRO = resISRO.telemetry!;
    assert.strictEqual(telISRO.stageA.totalEvaluated, 1);
    assert.strictEqual(telISRO.stageA.eligibleCount, 0);
    assert.strictEqual(telISRO.stageA.ineligibleCount, 1);
    assert.strictEqual(telISRO.stageA.byExclusionReason.GOV_PSU_RECRUITMENT, 1);
    assert.strictEqual(telISRO.outcomes.discardedCount, 1);
  });

  await it('3.2 Stage A review counts correctly split across all 4 approved review reasons', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        // 1. AMBIGUOUS_EMPLOYER (private employer mentioning exam / gazetted notice)
        {
          externalId: 'ext-rev-emp-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Software Engineer (Advt No 2026/01)',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Central public recruitment announcement under private delivery.</p>',
          applyUrl: 'https://careers.thoughtworks.com/dep-1',
          postedAt: new Date(),
        },
        // 2. AMBIGUOUS_LOCATION (bare remote with no country confirmation)
        {
          externalId: 'ext-rev-loc-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior DevOps Specialist',
          locationRaw: 'Remote',
          workplaceTypeRaw: 'remote',
          descriptionRaw: '<p>Working on AWS, Terraform, Docker in a fully distributed remote team.</p>',
          applyUrl: 'https://careers.thoughtworks.com/apac-1',
          postedAt: new Date(),
        },
        // 3. CONFLICTING_GEOGRAPHY
        {
          externalId: 'ext-rev-geo-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Cloud Infrastructure Architect',
          locationRaw: 'San Francisco, CA or Bengaluru, India',
          descriptionRaw: '<p>Applicants must reside in the US for regulatory purposes. (India remote unavailable).</p>',
          applyUrl: 'https://careers.thoughtworks.com/conf-1',
          postedAt: new Date(),
        },
        // 4. INSUFFICIENT_METADATA (empty location)
        {
          externalId: 'ext-rev-meta-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Lead Python Backend Engineer',
          locationRaw: '',
          descriptionRaw: '<p>Designing microservices using Python, FastAPI, Docker, and PostgreSQL.</p>',
          applyUrl: 'https://careers.thoughtworks.com/py-1',
          postedAt: new Date(),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.totalFetched, 4);

    const tel = result.telemetry!;
    assert.strictEqual(tel.stageA.totalEvaluated, 4);
    assert.strictEqual(tel.stageA.eligibleCount, 0);
    assert.strictEqual(tel.stageA.needsHumanReviewCount, 4);
    assert.strictEqual(tel.stageA.byReviewReason.AMBIGUOUS_EMPLOYER, 1);
    assert.strictEqual(tel.stageA.byReviewReason.AMBIGUOUS_LOCATION, 1);
    assert.strictEqual(tel.stageA.byReviewReason.CONFLICTING_GEOGRAPHY, 1);
    assert.strictEqual(tel.stageA.byReviewReason.INSUFFICIENT_METADATA, 1);

    // Each review job is saved as PENDING_REVIEW with mandatory AuditLog
    assert.strictEqual(mockStore.auditLogs.length, 4);
    assert.strictEqual(tel.outcomes.mandatoryAuditFailures, 0);
  });

  await it('3.3 Stage A total evaluated invariant holds: totalEvaluated === eligibleCount + ineligibleCount + needsHumanReviewCount', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        // 1. Eligible
        {
          externalId: 'ext-el-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Full Stack Java Engineer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Spring Boot, React, and AWS microservices.</p>',
          applyUrl: 'https://careers.thoughtworks.com/el-1',
          postedAt: new Date(),
        },
        // 2. Ineligible (Foreign)
        {
          externalId: 'ext-inel-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Java Developer',
          locationRaw: 'Berlin, Germany',
          descriptionRaw: '<p>Spring Boot in Berlin.</p>',
          applyUrl: 'https://careers.thoughtworks.com/inel-1',
          postedAt: new Date(),
        },
        // 3. Needs Review (Bare remote)
        {
          externalId: 'ext-rev-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Java Specialist',
          locationRaw: 'Remote',
          workplaceTypeRaw: 'remote',
          descriptionRaw: '<p>Spring Boot developer on distributed remote team.</p>',
          applyUrl: 'https://careers.thoughtworks.com/rev-1',
          postedAt: new Date(),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);

    const tel = result.telemetry!;
    assert.strictEqual(tel.stageA.totalEvaluated, 3);
    assert.strictEqual(tel.stageA.eligibleCount, 1);
    assert.strictEqual(tel.stageA.ineligibleCount, 1);
    assert.strictEqual(tel.stageA.needsHumanReviewCount, 1);
    assert.strictEqual(
      tel.stageA.totalEvaluated,
      tel.stageA.eligibleCount + tel.stageA.ineligibleCount + tel.stageA.needsHumanReviewCount
    );
  });

  // ==========================================================================
  // Section 4: Stage B Taxonomy Telemetry Breakdown
  // ==========================================================================
  console.log('--- Section 4: Stage B Taxonomy Telemetry Breakdown ---');

  await it('4.1 Stage B outcome counts for AUTO_CLASSIFIED, NEEDS_HUMAN_REVIEW, and LOW_CONFIDENCE', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        // 1. AUTO_CLASSIFIED (confidence >= 0.70)
        {
          externalId: 'ext-auto-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Frontend React Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>React, Next.js, TypeScript, Tailwind CSS and Redux web apps.</p>',
          applyUrl: 'https://careers.thoughtworks.com/auto-1',
          postedAt: new Date(),
        },
        // 2. NEEDS_HUMAN_REVIEW (moderate confidence in [0.50, 0.70))
        {
          externalId: 'ext-rev-b-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Cloud Engineer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>AWS and Kubernetes infrastructure engineer.</p>',
          applyUrl: 'https://careers.thoughtworks.com/rev-b-1',
          postedAt: new Date(),
        },
        // 3. LOW_CONFIDENCE (< 0.50)
        {
          externalId: 'ext-low-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Engineering Intern',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>General intern supporting technical team.</p>',
          applyUrl: 'https://careers.thoughtworks.com/low-1',
          postedAt: new Date(),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.totalFetched, 3);

    const tel = result.telemetry!;
    assert.strictEqual(tel.stageB.totalEvaluated, 3);
    assert.strictEqual(tel.stageB.autoClassifiedCount, 1);
    assert.strictEqual(tel.stageB.needsHumanReviewCount, 1);
    assert.strictEqual(tel.stageB.lowConfidenceCount, 1);
    assert.strictEqual(
      tel.stageB.totalEvaluated,
      tel.stageB.autoClassifiedCount + tel.stageB.needsHumanReviewCount + tel.stageB.lowConfidenceCount
    );

    // Outcome counts: auto (added: 1), review (added: 1), low-conf (discarded: 1)
    assert.strictEqual(tel.outcomes.addedCount, 2);
    assert.strictEqual(tel.outcomes.discardedCount, 1);
  });

  await it('4.2 Stage B category and specialization distributions track counts accurately across diverse technical domains', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        // Frontend Developer -> software-development / frontend-development
        {
          externalId: 'ext-dist-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Frontend React Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>React, Next.js, TypeScript, CSS, UI development.</p>',
          applyUrl: 'https://careers.thoughtworks.com/d1',
          postedAt: new Date(),
        },
        // Data Engineer -> data-analytics / data-engineering
        {
          externalId: 'ext-dist-2',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Data Engineer',
          locationRaw: 'Hyderabad, India',
          descriptionRaw: '<p>PySpark, Airflow, Snowflake, ETL pipeline engineering, BigQuery data warehouse.</p>',
          applyUrl: 'https://careers.thoughtworks.com/d2',
          postedAt: new Date(),
        },
        // DevOps Engineer -> devops-sre / devops-engineering
        {
          externalId: 'ext-dist-3',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior DevOps Platform Engineer',
          locationRaw: 'Pune, India',
          descriptionRaw: '<p>Kubernetes cluster management, Terraform, Docker, AWS platform CI/CD pipelines.</p>',
          applyUrl: 'https://careers.thoughtworks.com/d3',
          postedAt: new Date(),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);

    const tel = result.telemetry!;
    assert.strictEqual(tel.stageB.totalEvaluated, 3);

    // Categories
    assert.strictEqual(tel.stageB.byPrimaryCategory['software-development'], 1);
    assert.strictEqual(tel.stageB.byPrimaryCategory['data-analytics'], 1);
    assert.strictEqual(tel.stageB.byPrimaryCategory['devops-sre'], 1);

    // Specializations
    assert.strictEqual(tel.stageB.byPrimarySpecialization['frontend-development'], 1);
    assert.strictEqual(tel.stageB.byPrimarySpecialization['data-engineering'], 1);
    assert.strictEqual(tel.stageB.byPrimarySpecialization['devops-engineering'], 1);
  });

  await it('4.3 Numeric confidence buckets correctly incremented based on classifier confidence thresholds', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        // High confidence (e.g. 0.85) -> 0.80-0.89
        {
          externalId: 'ext-conf-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Frontend React Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>React, Next.js, TypeScript, Tailwind CSS.</p>',
          applyUrl: 'https://careers.thoughtworks.com/c1',
          postedAt: new Date(),
        },
        // Moderate confidence (e.g. 0.60) -> 0.50-0.69
        {
          externalId: 'ext-conf-2',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Cloud Engineer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>AWS and Kubernetes infrastructure engineer.</p>',
          applyUrl: 'https://careers.thoughtworks.com/c2',
          postedAt: new Date(),
        },
        // Low confidence (< 0.50) -> 0.00-0.49
        {
          externalId: 'ext-conf-3',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Engineering Intern',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>General intern supporting technical team.</p>',
          applyUrl: 'https://careers.thoughtworks.com/c3',
          postedAt: new Date(),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);

    const buckets = result.telemetry!.stageB.confidenceBuckets;
    assert.strictEqual(buckets['0.00-0.49'], 1);
    assert.strictEqual(buckets['0.50-0.69'], 1);
    assert.strictEqual(buckets['0.80-0.89'], 1);
  });

  await it('4.4 getConfidenceBucket helper classifies boundary values correctly across all 5 buckets', () => {
    // 0.00-0.49 (Low confidence / null / NaN)
    assert.strictEqual(getConfidenceBucket(null), '0.00-0.49');
    assert.strictEqual(getConfidenceBucket(undefined), '0.00-0.49');
    assert.strictEqual(getConfidenceBucket(NaN), '0.00-0.49');
    assert.strictEqual(getConfidenceBucket(0.0), '0.00-0.49');
    assert.strictEqual(getConfidenceBucket(0.49), '0.00-0.49');
    assert.strictEqual(getConfidenceBucket(0.4999), '0.00-0.49');

    // 0.50-0.69 (Moderate confidence / Stage B review)
    assert.strictEqual(getConfidenceBucket(0.50), '0.50-0.69');
    assert.strictEqual(getConfidenceBucket(0.55), '0.50-0.69');
    assert.strictEqual(getConfidenceBucket(0.69), '0.50-0.69');
    assert.strictEqual(getConfidenceBucket(0.6999), '0.50-0.69');

    // 0.70-0.79 (Good confidence)
    assert.strictEqual(getConfidenceBucket(0.70), '0.70-0.79');
    assert.strictEqual(getConfidenceBucket(0.75), '0.70-0.79');
    assert.strictEqual(getConfidenceBucket(0.7999), '0.70-0.79');

    // 0.80-0.89 (High confidence)
    assert.strictEqual(getConfidenceBucket(0.80), '0.80-0.89');
    assert.strictEqual(getConfidenceBucket(0.85), '0.80-0.89');
    assert.strictEqual(getConfidenceBucket(0.8999), '0.80-0.89');

    // 0.90-1.00 (Very high confidence)
    assert.strictEqual(getConfidenceBucket(0.90), '0.90-1.00');
    assert.strictEqual(getConfidenceBucket(0.95), '0.90-1.00');
    assert.strictEqual(getConfidenceBucket(1.00), '0.90-1.00');
  });

  // ==========================================================================
  // Section 5: Adapter Resilience, Retry & Pagination Telemetry
  // ==========================================================================
  console.log('--- Section 5: Adapter Resilience, Retry & Pagination Telemetry ---');

  await it('5.1 Lever adapter pagination metrics tracked accurately in telemetry', async () => {
    resetMockStore();

    (JobIngestionService as any).lever = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-lever-1',
          source: 'LEVER',
          sourceBoardToken: 'cred',
          companyName: 'CRED',
          title: 'Backend Engineer (Go, Distributed Systems)',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>High-throughput distributed systems with Go, Kafka, Redis, and PostgreSQL.</p>',
          applyUrl: 'https://jobs.lever.co/cred/lever-1',
          postedAt: new Date(),
        },
      ],
      getLastFetchMetrics: () => ({
        pagesFetched: 3,
        paginationCompleted: true,
        paginationFailed: false,
        retryCount: 2,
        rateLimitEvents: 1,
        lastRateLimitReset: 1700000000,
      }),
    };

    const result = await JobIngestionService.executeSyncEmployer('cred');
    assert.strictEqual(result.success, true);

    const tel = result.telemetry!;
    assert.strictEqual(tel.employer.provider, 'LEVER');
    assert.strictEqual(tel.fetch.pagination.isPaginated, true);
    assert.strictEqual(tel.fetch.pagination.pagesFetched, 3);
    assert.strictEqual(tel.fetch.pagination.completed, true);
    assert.strictEqual(tel.fetch.pagination.failed, false);
    assert.strictEqual(tel.fetch.http.retryCount, 2);
    assert.strictEqual(tel.fetch.http.rateLimitEvents, 1);
    assert.strictEqual(tel.fetch.http.lastRateLimitReset, 1700000000);
    assert.strictEqual(tel.dataQuality.paginationFailureCount, 0);
  });

  await it('5.2 Lever adapter pagination failure records paginationFailed: true, failureReason, and increments paginationFailureCount', async () => {
    resetMockStore();

    (JobIngestionService as any).lever = {
      fetchJobsForEmployer: async () => {
        throw new Error('Pagination error: Rate limit hit on page 4');
      },
      getLastFetchMetrics: () => ({
        pagesFetched: 4,
        paginationCompleted: false,
        paginationFailed: true,
        failureReason: 'Rate limit hit on page 4',
        retryCount: 3,
        rateLimitEvents: 2,
      }),
    };

    const result = await JobIngestionService.executeSyncEmployer('cred');
    assert.strictEqual(result.success, false);

    const tel = result.telemetry!;
    assert.strictEqual(tel.fetch.pagination.pagesFetched, 4);
    assert.strictEqual(tel.fetch.pagination.completed, false);
    assert.strictEqual(tel.fetch.pagination.failed, true);
    assert.strictEqual(tel.fetch.pagination.failureReason, 'Rate limit hit on page 4');
    assert.strictEqual(tel.fetch.http.retryCount, 3);
    assert.strictEqual(tel.fetch.http.rateLimitEvents, 2);
    assert.strictEqual(tel.dataQuality.paginationFailureCount, 1);
  });

  await it('5.3 Greenhouse adapter retry attempts and rate-limit tracking captured in telemetry', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-gh-retried',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Staff Software Architect',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Distributed systems and microservice architectures.</p>',
          applyUrl: 'https://careers.thoughtworks.com/staff-1',
          postedAt: new Date(),
        },
      ],
      getLastFetchMetrics: () => ({
        pagesFetched: 1,
        paginationCompleted: true,
        paginationFailed: false,
        retryCount: 2,
        rateLimitEvents: 1,
        lastRateLimitReset: 1700000060,
      }),
    };

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);

    const tel = result.telemetry!;
    assert.strictEqual(tel.fetch.pagination.isPaginated, false);
    assert.strictEqual(tel.fetch.http.retryCount, 2);
    assert.strictEqual(tel.fetch.http.rateLimitEvents, 1);
    assert.strictEqual(tel.fetch.http.lastRateLimitReset, 1700000060);
  });

  // ==========================================================================
  // Section 6: Operational Fault & Error Telemetry
  // ==========================================================================
  console.log('--- Section 6: Operational Fault & Error Telemetry ---');

  await it('6.1 Mandatory audit log failure increments mandatoryAuditFailures, triggers emergency close, and surfaces error', async () => {
    resetMockStore();

    // Force AuditService.logMandatory to throw
    const originalLogMandatory = AuditService.logMandatory;
    AuditService.logMandatory = async () => {
      throw new Error('Mandatory audit persistence failure: Disk full');
    };

    try {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          // Review job (bare remote triggers Stage A review)
          {
            externalId: 'ext-audit-fail-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Lead Software Architect',
            locationRaw: 'Remote',
            workplaceTypeRaw: 'remote',
            descriptionRaw: '<p>Distributed systems architect on remote team.</p>',
            applyUrl: 'https://careers.thoughtworks.com/dep-fail-1',
            postedAt: new Date(),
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

      const result = await JobIngestionService.executeSyncEmployer('thoughtworks');

      // Audit failure must fail the employer sync
      assert.strictEqual(result.success, false);
      assert.ok(result.error?.includes('Mandatory audit persistence failed'));

      const tel = result.telemetry!;
      assert.strictEqual(tel.outcomes.mandatoryAuditFailures, 1);
      assert.strictEqual(tel.outcomes.emergencyCloseFailures, 0);
      assert.strictEqual(tel.outcomes.closedCount, 1, 'Emergency closure should close the job');

      // Verify the record in DB ended up CLOSED (fail-closed guarantee)
      const savedJob = Array.from(mockStore.jobs.values())[0];
      assert.strictEqual(savedJob.status, 'CLOSED');
      assert.strictEqual(savedJob.publishedAt, null);
    } finally {
      AuditService.logMandatory = originalLogMandatory;
    }
  });

  await it('6.2 Dual failure (mandatory audit failure + emergency close update failure) increments both mandatoryAuditFailures and emergencyCloseFailures', async () => {
    resetMockStore();

    const originalLogMandatory = AuditService.logMandatory;
    AuditService.logMandatory = async () => {
      throw new Error('AuditLog database unavailable');
    };

    // Make db.job.update fail when closing the job
    const originalUpdate = (db.job as any).update;
    (db.job as any).update = async (args: any) => {
      if (args.data?.status === 'CLOSED') {
        throw new Error('Database write error during emergency close');
      }
      return originalUpdate(args);
    };

    try {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          // Review job (bare remote triggers Stage A review)
          {
            externalId: 'ext-dual-fail-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Lead Software Architect',
            locationRaw: 'Remote',
            workplaceTypeRaw: 'remote',
            descriptionRaw: '<p>Distributed systems architect on remote team.</p>',
            applyUrl: 'https://careers.thoughtworks.com/dual-1',
            postedAt: new Date(),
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

      const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
      assert.strictEqual(result.success, false);
      assert.ok(result.error?.includes('AuditLog database unavailable'));
      assert.ok(result.error?.includes('Emergency close update failed'));

      const tel = result.telemetry!;
      assert.strictEqual(tel.outcomes.mandatoryAuditFailures, 1);
      assert.strictEqual(tel.outcomes.emergencyCloseFailures, 1);
    } finally {
      AuditService.logMandatory = originalLogMandatory;
      (db.job as any).update = originalUpdate;
    }
  });

  await it('6.3 Concurrent P2002 race collision recovery increments raceCollisionRecoveries and successfully updates the winner', async () => {
    resetMockStore();

    let createAttempted = false;
    const originalCreate = (db.job as any).create;
    (db.job as any).create = async (args: any) => {
      if (!createAttempted) {
        createAttempted = true;
        // Simulate concurrent process inserting the same job
        const winnerId = 'job_race_winner_1';
        mockStore.jobs.set(winnerId, {
          id: winnerId,
          source: args.data.source,
          externalId: args.data.externalId,
          sourceBoardToken: args.data.sourceBoardToken,
          title: args.data.title,
          status: 'PUBLISHED',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        const p2002Err: any = new Error('Unique constraint failed on the fields: (`source`,`externalId`)');
        p2002Err.code = 'P2002';
        throw p2002Err;
      }
      return originalCreate(args);
    };

    try {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-race-telemetry-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior DevOps Platform Engineer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>Terraform, Kubernetes, Docker, AWS platform engineering.</p>',
            applyUrl: 'https://careers.thoughtworks.com/race-1',
            postedAt: new Date(),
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

      const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);
      assert.strictEqual(result.updatedCount, 1);

      const tel = result.telemetry!;
      assert.strictEqual(tel.outcomes.raceCollisionRecoveries, 1);
      assert.strictEqual(tel.outcomes.updatedCount, 1);
      assert.strictEqual(tel.outcomes.addedCount, 0);
    } finally {
      (db.job as any).create = originalCreate;
    }
  });

  // ==========================================================================
  // Section 7: Data Quality Screening Telemetry
  // ==========================================================================
  console.log('--- Section 7: Data Quality Screening Telemetry ---');

  await it('7.1 Data quality metrics record missing postedAt, missing description, invalid applyUrl, and missing metadata', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        // 1. Missing postedAt
        {
          externalId: 'ext-dq-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Frontend Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>React developer.</p>',
          applyUrl: 'https://careers.thoughtworks.com/dq1',
          postedAt: null, // missing postedAt!
        },
        // 2. Missing / empty description
        {
          externalId: 'ext-dq-2',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Backend Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '   ', // empty description!
          applyUrl: 'https://careers.thoughtworks.com/dq2',
          postedAt: new Date(),
        },
        // 3. Invalid apply URL (not http/https)
        {
          externalId: 'ext-dq-3',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Full Stack Engineer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Node and React.</p>',
          applyUrl: 'mailto:jobs@thoughtworks.com', // invalid apply URL!
          postedAt: new Date(),
        },
        // 4. Missing metadata (empty title)
        {
          externalId: 'ext-dq-4',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: '   ', // missing metadata!
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Some description.</p>',
          applyUrl: 'https://careers.thoughtworks.com/dq4',
          postedAt: new Date(),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    const dq = result.telemetry!.dataQuality;

    assert.strictEqual(dq.missingPostedAtCount, 1);
    assert.strictEqual(dq.missingDescriptionCount, 1);
    assert.strictEqual(dq.invalidApplyUrlCount, 1);
    assert.strictEqual(dq.missingMetadataCount, 1);
  });

  // ==========================================================================
  // Section 8: Telemetry Resilience, Isolation & Privacy Safeguards
  // ==========================================================================
  console.log('--- Section 8: Telemetry Resilience, Isolation & Privacy Safeguards ---');

  await it('8.1 Telemetry recording or logging failure does NOT interrupt or fail employer sync', async () => {
    resetMockStore();

    // Force IngestionTelemetryService.recordSync to throw
    const originalRecordSync = IngestionTelemetryService.recordSync;
    IngestionTelemetryService.recordSync = () => {
      throw new Error('Telemetry log shipper crashed or memory full');
    };

    try {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-resilience-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior Frontend Developer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>React, Next.js, and TypeScript frontend development.</p>',
            applyUrl: 'https://careers.thoughtworks.com/res1',
            postedAt: new Date(),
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

      // Employer sync MUST still succeed without throwing
      const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);
      assert.strictEqual(result.addedCount, 1);
      assert.strictEqual(mockStore.jobs.size, 1);
    } finally {
      IngestionTelemetryService.recordSync = originalRecordSync;
    }
  });

  await it('8.2 Strict privacy: Telemetry contains zero PII, candidate data, or raw job descriptions', async () => {
    resetMockStore();

    const confidentialTradeSecret = 'CONFIDENTIAL_SECRET_ALGORITHM_QUANTUM_LEAP_12345';

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-privacy-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Lead Software Architect',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: `<p>Full description with proprietary internal detail: ${confidentialTradeSecret}.</p>`,
          applyUrl: 'https://careers.thoughtworks.com/priv1',
          postedAt: new Date(),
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

    const result = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(result.success, true);

    const serializedTelemetry = JSON.stringify(result.telemetry);

    // Verify confidential text is NOT in telemetry
    assert.ok(
      !serializedTelemetry.includes(confidentialTradeSecret),
      'Telemetry MUST NEVER include raw job descriptions or sensitive proprietary text'
    );

    // Verify absence of candidate data / PII keys
    assert.ok(!serializedTelemetry.includes('"candidate"'));
    assert.ok(!serializedTelemetry.includes('"applicant"'));
    assert.ok(!serializedTelemetry.includes('"resume"'));
    assert.ok(!serializedTelemetry.includes('"email"'));
  });

  await it('8.3 Multi-employer isolation: Separate employer syncs produce isolated telemetry records with zero cross-leakage', async () => {
    resetMockStore();
    IngestionTelemetryService.clearHistory();

    // 1. Ingest Thoughtworks (2 jobs)
    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-iso-tw-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Frontend Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>React and TypeScript.</p>',
          applyUrl: 'https://careers.thoughtworks.com/tw1',
          postedAt: new Date(),
        },
        {
          externalId: 'ext-iso-tw-2',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Backend Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Java and Spring Boot.</p>',
          applyUrl: 'https://careers.thoughtworks.com/tw2',
          postedAt: new Date(),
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

    // 2. Ingest CRED (1 job)
    (JobIngestionService as any).lever = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-iso-cred-1',
          source: 'LEVER',
          sourceBoardToken: 'cred',
          companyName: 'CRED',
          title: 'Backend Engineer (Go)',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Distributed systems with Go and Kafka.</p>',
          applyUrl: 'https://jobs.lever.co/cred/cred1',
          postedAt: new Date(),
        },
      ],
      getLastFetchMetrics: () => ({
        pagesFetched: 2,
        paginationCompleted: true,
        paginationFailed: false,
        retryCount: 1,
        rateLimitEvents: 0,
      }),
    };

    const resTW = await JobIngestionService.executeSyncEmployer('thoughtworks');
    const resCRED = await JobIngestionService.executeSyncEmployer('cred');

    const telTW = resTW.telemetry!;
    const telCRED = resCRED.telemetry!;

    // Employer TW metrics
    assert.strictEqual(telTW.employer.employerId, 'thoughtworks');
    assert.strictEqual(telTW.fetch.totalFetched, 2);
    assert.strictEqual(telTW.outcomes.addedCount, 2);
    assert.strictEqual(telTW.fetch.pagination.pagesFetched, 1);

    // Employer CRED metrics
    assert.strictEqual(telCRED.employer.employerId, 'cred');
    assert.strictEqual(telCRED.fetch.totalFetched, 1);
    assert.strictEqual(telCRED.outcomes.addedCount, 1);
    assert.strictEqual(telCRED.fetch.pagination.pagesFetched, 2);

    // Isolation check in IngestionTelemetryService
    const latestTW = IngestionTelemetryService.getLatestForEmployer('thoughtworks');
    const latestCRED = IngestionTelemetryService.getLatestForEmployer('cred');

    assert.strictEqual(latestTW?.employer.employerId, 'thoughtworks');
    assert.strictEqual(latestTW?.fetch.totalFetched, 2);

    assert.strictEqual(latestCRED?.employer.employerId, 'cred');
    assert.strictEqual(latestCRED?.fetch.totalFetched, 1);
  });

  // Restore DB mocks and adapters
  restoreDbMocks();
  (JobIngestionService as any).greenhouse = originalGreenhouse;
  (JobIngestionService as any).lever = originalLever;

  console.log('\n======================================================================');
  console.log(`Integration Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runAllTests().catch((err) => {
  console.error('Fatal test runner failure:', err);
  process.exit(1);
});
