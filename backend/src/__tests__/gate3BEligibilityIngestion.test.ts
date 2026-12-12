import assert from 'node:assert';
import { db } from '../db/client';
import { JobIngestionService } from '../services/jobs/jobIngestionService';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { AuditService, SYSTEM_AUDIT_ACTOR } from '../services/auditService';
import { AdminJobService } from '../services/adminJobService';
import { JobSearchService } from '../services/jobSearchService';
import { JobService } from '../services/jobService';
import { RawJobPayload, VerifiedEmployerConfig } from '../services/jobs/types';

/**
 * PATHWAY.ECO — Phase 3, Gate 3B: Ingestion Pipeline Stage A Integration Tests
 *
 * Verifies:
 * 1. Stage A INELIGIBLE jobs are discarded and never proceed to classification.
 * 2. Existing published jobs re-evaluated as INELIGIBLE are immediately closed.
 * 3. Stage A NEEDS_HUMAN_REVIEW jobs are saved as PENDING_REVIEW (never PUBLISHED).
 * 4. Mandatory AuditLog entry created with SYSTEM_AUDIT_ACTOR.
 * 5. Mandatory AuditLog failure handling: job is reverted/closed, never published.
 * 6. Admin review evidence visibility: AdminJobService.getJobDetail retrieves reviewDetails.
 * 7. Candidate search isolation: PENDING_REVIEW jobs are completely invisible in candidate search.
 * 8. Empty / failed feed reconciliation safeguard.
 * 9. DIRECT recruiter job isolation.
 */

console.log('🧪 Starting Sub-Gate 3B: Ingestion Pipeline Stage A Integration Tests...\n');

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
    const id = `job_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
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
    const id = `audit_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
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

const verifiedEmployer: VerifiedEmployerConfig = {
  id: 'thoughtworks',
  name: 'Thoughtworks',
  provider: 'GREENHOUSE',
  boardToken: 'thoughtworks',
  website: 'https://thoughtworks.com',
  indianHQs: ['Bengaluru', 'Pune'],
  isActive: true,
};

async function runAllTests() {
  installDbMocks();

  // ==========================================================================
  // Section 1: Stage A INELIGIBLE Handling & Immediate Delisting
  // ==========================================================================
  console.log('--- Section 1: Stage A INELIGIBLE Handling & Immediate Delisting ---');

  await it('1.1 Discards new INELIGIBLE job without saving to database', async () => {
    resetMockStore();

    // Mock Greenhouse returning a Sales job (INELIGIBLE: NON_TECHNICAL)
    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-sales-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Account Executive',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Enterprise Sales role.</p>',
          applyUrl: 'https://careers.thoughtworks.com/1',
          postedAt: new Date(),
        },
      ],
    };

    const summary = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(summary.success, true);
    assert.strictEqual(summary.addedCount, 0);
    assert.strictEqual(summary.discardedUnclassified, 1);
    assert.strictEqual(mockStore.jobs.size, 0, 'Ineligible job must not be created');
  });

  await it('1.2 Immediately delists (CLOSED) an existing published job reevaluated as INELIGIBLE', async () => {
    resetMockStore();

    // Pre-populate database with an existing active published job
    const existingJob = {
      id: 'job-existing-1',
      source: 'GREENHOUSE',
      externalId: 'ext-reval-1',
      sourceBoardToken: 'thoughtworks',
      title: 'DevOps Engineer',
      status: 'PUBLISHED',
      company: 'Thoughtworks',
      location: 'Bengaluru, India',
      careerDirection: 'devops-engineer',
    };
    mockStore.jobs.set(existingJob.id, existingJob);

    // Employer feed updates the job: relocated to London, UK (INELIGIBLE: FOREIGN_LOCATION)
    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-reval-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'DevOps Engineer',
          locationRaw: 'London, Greater London, United Kingdom',
          descriptionRaw: '<p>Role moved to UK headquarters.</p>',
          applyUrl: 'https://careers.thoughtworks.com/reval',
          postedAt: new Date(),
        },
      ],
    };

    const summary = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(summary.success, true);
    assert.strictEqual(summary.discardedNonIndia, 1);

    const updatedJob = mockStore.jobs.get('job-existing-1');
    assert.strictEqual(updatedJob.status, 'CLOSED', 'Existing ineligible job must be closed immediately');
  });

  // ==========================================================================
  // Section 2: Stage A NEEDS_HUMAN_REVIEW (PENDING_REVIEW & Mandatory Audit)
  // ==========================================================================
  console.log('\n--- Section 2: Stage A NEEDS_HUMAN_REVIEW (PENDING_REVIEW & Audit) ---');

  await it('2.1 Saves bare Remote job as PENDING_REVIEW with mandatory AuditLog review evidence', async () => {
    resetMockStore();

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-remote-1',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Cloud Engineer',
          locationRaw: 'Remote',
          workplaceTypeRaw: 'remote',
          descriptionRaw: '<p>Remote-first cloud role with distributed team.</p>',
          applyUrl: 'https://careers.thoughtworks.com/remote',
          postedAt: new Date(),
        },
      ],
    };

    const summary = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(summary.success, true);

    // Find the saved job
    const savedJobs = Array.from(mockStore.jobs.values());
    assert.strictEqual(savedJobs.length, 1);
    const reviewJob = savedJobs[0];

    assert.strictEqual(reviewJob.status, 'PENDING_REVIEW', 'Review job must be PENDING_REVIEW');
    assert.strictEqual(reviewJob.publishedAt, null, 'Review job must have publishedAt null');
    assert.strictEqual(reviewJob.jobVerified, false);

    // Verify mandatory AuditLog
    assert.strictEqual(mockStore.auditLogs.length, 1);
    const audit = mockStore.auditLogs[0];
    assert.strictEqual(audit.actorId, SYSTEM_AUDIT_ACTOR.actorId);
    assert.strictEqual(audit.actorEmail, SYSTEM_AUDIT_ACTOR.actorEmail);
    assert.strictEqual(audit.action, 'STAGE_A_REVIEW_REQUIRED');
    assert.strictEqual(audit.resourceId, reviewJob.id);

    const details = JSON.parse(audit.details);
    assert.strictEqual(details.stage, 'STAGE_A');
    assert.strictEqual(details.reviewReason, 'AMBIGUOUS_LOCATION');
    assert(details.evidence?.includes('remote without explicit country confirmation'));
  });

  await it('2.2 Mandatory AuditLog failure surfaces in sync result and closes existing published job safely', async () => {
    resetMockStore();

    // Pre-populate database with an existing active published job
    mockStore.jobs.set('job-audit-fail-1', {
      id: 'job-audit-fail-1',
      source: 'GREENHOUSE',
      externalId: 'ext-fail-audit',
      sourceBoardToken: 'thoughtworks',
      title: 'Cloud Engineer',
      status: 'PUBLISHED',
      publishedAt: new Date(),
    });

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-fail-audit',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Cloud Engineer',
          locationRaw: 'Remote',
          workplaceTypeRaw: 'remote',
          descriptionRaw: '<p>Role with simulated audit failure.</p>',
          applyUrl: 'https://careers.thoughtworks.com/fail',
          postedAt: new Date(),
        },
      ],
    };

    // Temporarily simulate AuditLog write failure
    const originalAuditLogCreate = (db.auditLog as any).create;
    (db.auditLog as any).create = async () => {
      throw new Error('Database connection lost during audit write');
    };

    try {
      const summary = await JobIngestionService.executeSyncEmployer('thoughtworks');
      // Sync result must report failure even when emergency close succeeds
      assert.strictEqual(summary.success, false, 'Sync must report failure when mandatory audit fails');
      assert(summary.error?.includes('Mandatory audit persistence failed for job ext-fail-audit (GREENHOUSE)'));
      assert(summary.error?.includes('Database connection lost during audit write'));

      const savedJobs = Array.from(mockStore.jobs.values());
      const heldJob = savedJobs.find((j) => j.externalId === 'ext-fail-audit');

      // The job must NOT be restored to PUBLISHED, it must end up CLOSED
      assert(heldJob, 'Job record was processed');
      assert.strictEqual(heldJob.status, 'CLOSED', 'Failed audit write must close job, never restore to PUBLISHED');
      assert.strictEqual(heldJob.publishedAt, null);
    } finally {
      (db.auditLog as any).create = originalAuditLogCreate;
    }
  });

  await it('2.3 Surfaces both audit failure and close failure in sync result when emergency close fails', async () => {
    resetMockStore();

    mockStore.jobs.set('job-double-fail', {
      id: 'job-double-fail',
      source: 'GREENHOUSE',
      externalId: 'ext-double-fail',
      sourceBoardToken: 'thoughtworks',
      title: 'Cloud Engineer',
      status: 'PUBLISHED',
    });

    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-double-fail',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Cloud Engineer',
          locationRaw: 'Remote',
          workplaceTypeRaw: 'remote',
          descriptionRaw: '<p>Role with audit failure.</p>',
          applyUrl: 'https://careers.thoughtworks.com/dfail',
          postedAt: new Date(),
        },
      ],
    };

    const originalAuditLogCreate = (db.auditLog as any).create;
    const originalJobUpdate = (db.job as any).update;

    (db.auditLog as any).create = async () => {
      throw new Error('Audit service unavailable');
    };

    // Simulate failure during the closing rollback update
    let updateCalls = 0;
    (db.job as any).update = async (args: any) => {
      updateCalls++;
      if (updateCalls === 1) {
        // Initial update to PENDING_REVIEW succeeds
        return originalJobUpdate(args);
      }
      // Revert/close update fails
      throw new Error('Disk I/O error during emergency close');
    };

    try {
      const summary = await JobIngestionService.executeSyncEmployer('thoughtworks');
      assert.strictEqual(summary.success, false, 'Sync must fail if emergency closing update fails');
      assert(summary.error?.includes('Mandatory audit persistence failed for job ext-double-fail (GREENHOUSE)'));
      assert(summary.error?.includes('Audit service unavailable'));
      assert(summary.error?.includes('Emergency close update failed: Disk I/O error during emergency close'));
    } finally {
      (db.auditLog as any).create = originalAuditLogCreate;
      (db.job as any).update = originalJobUpdate;
    }
  });

  // ==========================================================================
  // Section 3: Admin Review Evidence Visibility & Candidate Search Defense
  // ==========================================================================
  console.log('\n--- Section 3: Admin Visibility & Candidate Search Defense ---');

  await it('3.1 AdminJobService.getJobDetail retrieves Stage A review details from AuditLog', async () => {
    resetMockStore();

    const jobId = 'job-admin-view-1';
    mockStore.jobs.set(jobId, {
      id: jobId,
      title: 'DevOps Lead',
      company: 'Thoughtworks',
      status: 'PENDING_REVIEW',
      location: 'Remote',
      workMode: 'Remote',
      employmentType: 'Full-time',
      experienceLevel: '5+ years',
      description: 'Pending review job',
      createdAt: new Date(),
    });

    mockStore.auditLogs.push({
      id: 'audit-1',
      actorId: SYSTEM_AUDIT_ACTOR.actorId,
      actorEmail: SYSTEM_AUDIT_ACTOR.actorEmail,
      actorName: SYSTEM_AUDIT_ACTOR.actorName,
      action: 'STAGE_A_REVIEW_REQUIRED',
      resourceType: 'JOB',
      resourceId: jobId,
      details: JSON.stringify({
        stage: 'STAGE_A',
        reviewReason: 'AMBIGUOUS_LOCATION',
        evidence: 'Bare Remote without country confirmation',
      }),
      createdAt: new Date(),
    });

    const adminDetail = await AdminJobService.getJobDetail(jobId);
    assert(adminDetail !== null);
    assert.strictEqual(adminDetail?.status, 'PENDING_REVIEW');
    assert(adminDetail?.reviewDetails !== null);
    assert.strictEqual(adminDetail?.reviewDetails?.reviewReason, 'AMBIGUOUS_LOCATION');
    assert.strictEqual(adminDetail?.reviewDetails?.evidence, 'Bare Remote without country confirmation');
  });

  await it('3.2 Candidate JobService.getJobById returns null for PENDING_REVIEW jobs', async () => {
    const candidateView = await JobService.getJobById('job-admin-view-1');
    assert.strictEqual(candidateView, null, 'Candidates must never see PENDING_REVIEW jobs');
  });

  await it('3.3 Candidate JobSearchService.searchJobs excludes PENDING_REVIEW jobs', async () => {
    const searchResult = await JobSearchService.searchJobs({ q: 'DevOps' });
    const found = searchResult.items.find((item) => item.id === 'job-admin-view-1');
    assert.strictEqual(found, undefined, 'Search query must never return PENDING_REVIEW jobs');
  });

  // ==========================================================================
  // Section 4: Feed Safeguards & DIRECT Recruiter Job Isolation
  // ==========================================================================
  console.log('\n--- Section 4: Feed Safeguards & Recruiter DIRECT Job Isolation ---');

  await it('4.1 Zero-jobs payload skips reconciliation to protect active DB jobs', async () => {
    resetMockStore();

    // Populate active job in DB
    mockStore.jobs.set('job-active-1', {
      id: 'job-active-1',
      source: 'GREENHOUSE',
      externalId: 'ext-active-1',
      sourceBoardToken: 'thoughtworks',
      title: 'Senior Systems Engineer',
      status: 'PUBLISHED',
      consecutiveMissingSyncs: 0,
    });

    // Employer returns 0 jobs (e.g. transient API/feed outage)
    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [],
    };

    const summary = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(summary.success, true);
    assert.strictEqual(summary.totalFetched, 0);

    // Active job must NOT be closed or marked missing
    const preservedJob = mockStore.jobs.get('job-active-1');
    assert.strictEqual(preservedJob.status, 'PUBLISHED');
    assert.strictEqual(preservedJob.consecutiveMissingSyncs, 0);
  });

  await it('4.2 Ingestion sync never touches, updates, or reclassifies DIRECT recruiter jobs', async () => {
    resetMockStore();

    // Recruiter-created DIRECT job in database
    const directJob = {
      id: 'direct-recruiter-job-99',
      source: 'DIRECT',
      externalId: null,
      sourceBoardToken: null,
      company: 'Thoughtworks',
      title: 'DIRECT Recruiter Posting',
      status: 'PUBLISHED',
      careerDirection: null,
      consecutiveMissingSyncs: 0,
    };
    mockStore.jobs.set(directJob.id, directJob);

    // Run ingestion sync for employer
    (JobIngestionService as any).greenhouse = {
      fetchJobsForEmployer: async () => [
        {
          externalId: 'ext-gh-101',
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Cloud Engineer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>AWS and Kubernetes infrastructure engineer.</p>',
          applyUrl: 'https://careers.thoughtworks.com/101',
          postedAt: new Date(),
        },
      ],
    };

    const summary = await JobIngestionService.executeSyncEmployer('thoughtworks');
    assert.strictEqual(summary.success, true);

    const preservedDirect = mockStore.jobs.get('direct-recruiter-job-99');
    assert.strictEqual(preservedDirect.source, 'DIRECT');
    assert.strictEqual(preservedDirect.status, 'PUBLISHED');
    assert.strictEqual(preservedDirect.consecutiveMissingSyncs, 0);
  });

  restoreDbMocks();

  console.log('\n======================================================================');
  console.log(`Integration Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runAllTests().catch((err) => {
  console.error('Fatal error in integration test runner:', err);
  process.exit(1);
});
