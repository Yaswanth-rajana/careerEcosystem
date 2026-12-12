import assert from 'node:assert';
import {
  ApplicationService,
  AggregatedJobApplicationError,
  isValidApplyUrl,
  sanitizeApplyUrl,
} from '../services/applicationService';
import { StorageFactory } from '../services/tools/storage-provider';

console.log('🧪 Starting Remediation Gate R3: Aggregated Job Application Flow Protection Verification Suite...\n');

let passed = 0;
let failed = 0;

async function it(description: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error('   ', err);
    failed++;
  }
}

// ============================================================================
// Mock DB & Storage Generator Helpers
// ============================================================================

interface MockDbOptions {
  job: any;
  user?: any;
  candidateProfile?: any;
  existingApplication?: any;
  resume?: any;
}

function createMockDb(options: MockDbOptions) {
  const state = {
    createdApplications: [] as any[],
    updatedJobs: [] as any[],
    deletedResumes: [] as string[],
    auditLogs: [] as any[],
  };

  const resumeRecord = options.resume
    ? {
        id: options.resume.id,
        filename: options.resume.filename || 'resume.pdf',
        fileSize: options.resume.fileSize || 1024,
        fileType: options.resume.fileType || 'application/pdf',
        fileUrl: options.resume.fileUrl || 'https://storage.local/resumes/resume.pdf',
        status: options.resume.status || 'READY',
        createdAt: options.resume.createdAt || new Date(),
        profile: options.resume.profile || {
          userId: options.resume.candidateId || (options.user ? options.user.id : undefined),
        },
      }
    : null;

  const mockDb: any = {
    _state: state,
    job: {
      findUnique: async ({ where, select }: any) => {
        if (!options.job || (where.id && options.job.id !== where.id)) {
          return null;
        }
        if (select) {
          const result: any = {};
          for (const key of Object.keys(select)) {
            if (select[key]) {
              result[key] = options.job[key];
            }
          }
          return result;
        }
        return options.job;
      },
      update: async (args: any) => {
        state.updatedJobs.push(args);
        return { ...options.job, ...args.data };
      },
    },
    user: {
      findUnique: async ({ where }: any) => {
        if (!options.user || (where.id && options.user.id !== where.id)) {
          return null;
        }
        return options.user;
      },
    },
    candidateProfile: {
      findUnique: async ({ where, include }: any) => {
        if (!options.candidateProfile || (where.userId && options.candidateProfile.userId !== where.userId)) {
          return null;
        }
        const profile = { ...options.candidateProfile };
        if (include?.resumes) {
          profile.resumes = resumeRecord ? [resumeRecord] : [];
        }
        return profile;
      },
      findFirst: async ({ where }: any) => {
        if (!options.candidateProfile || (where.userId && options.candidateProfile.userId !== where.userId)) {
          return null;
        }
        return options.candidateProfile;
      },
    },
    jobApplication: {
      findUnique: async ({ where }: any) => {
        if (!options.existingApplication) return null;
        if (where.id && options.existingApplication.id === where.id) {
          return options.existingApplication;
        }
        if (
          where.candidateId_jobId &&
          options.existingApplication.candidateId === where.candidateId_jobId.candidateId &&
          options.existingApplication.jobId === where.candidateId_jobId.jobId
        ) {
          return options.existingApplication;
        }
        return null;
      },
      findFirst: async ({ where }: any) => {
        if (!options.existingApplication) return null;
        if (
          options.existingApplication.jobId === where.jobId &&
          options.existingApplication.candidateId === where.candidateId
        ) {
          return options.existingApplication;
        }
        return null;
      },
      create: async (args: any) => {
        const app = {
          id: `app_mock_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          ...args.data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        state.createdApplications.push(app);
        return app;
      },
      update: async (args: any) => {
        const found =
          state.createdApplications.find((a) => a.id === args.where?.id) ||
          (options.existingApplication && options.existingApplication.id === args.where?.id
            ? options.existingApplication
            : null) ||
          { createdAt: new Date(), status: 'APPLIED' };
        const updated = { ...found, ...args.data, updatedAt: new Date() };
        return updated;
      },
    },
    recruiterProfile: {
      findMany: async () => [],
    },
    resume: {
      findUnique: async ({ where }: any) => {
        if (resumeRecord && where.id === resumeRecord.id) {
          return resumeRecord;
        }
        return null;
      },
      findFirst: async () => {
        return resumeRecord;
      },
      deleteMany: async ({ where }: any) => {
        if (where.id) {
          state.deletedResumes.push(where.id);
        }
        return { count: 1 };
      },
      delete: async ({ where }: any) => {
        state.deletedResumes.push(where.id);
        return { id: where.id };
      },
    },
    candidateResume: {
      findUnique: async ({ where }: any) => {
        if (resumeRecord && where.id === resumeRecord.id) {
          return resumeRecord;
        }
        return null;
      },
      findFirst: async () => {
        return resumeRecord;
      },
      deleteMany: async ({ where }: any) => {
        if (where.id) {
          state.deletedResumes.push(where.id);
        }
        return { count: 1 };
      },
      delete: async ({ where }: any) => {
        state.deletedResumes.push(where.id);
        return { id: where.id };
      },
    },
    candidateNotification: {
      create: async () => ({ id: 'notif_mock_1' }),
    },
    jobApplicationHistory: {
      create: async (args: any) => {
        state.auditLogs.push(args.data);
        return { id: 'audit_mock_1', ...args.data };
      },
    },
  };

  return mockDb;
}

// ============================================================================
// Test Suite Execution
// ============================================================================

async function runTests() {
  try {
    // ------------------------------------------------------------------------
    // SECTION 1: AggregatedJobApplicationError Structure & Contract
    // ------------------------------------------------------------------------
    console.log('--- Section 1: AggregatedJobApplicationError Structure & Contract ---');

    await it('1.1 Instantiates AggregatedJobApplicationError with required properties', () => {
      const err = new AggregatedJobApplicationError(
        'job_123',
        'GREENHOUSE',
        'https://boards.greenhouse.io/acme/jobs/123'
      );

      assert.strictEqual(err.name, 'AggregatedJobApplicationError');
      assert.strictEqual(err.statusCode, 400);
      assert.strictEqual(err.code, 'AGGREGATED_JOB_EXTERNAL_APPLICATION_REQUIRED');
      assert.strictEqual(err.jobId, 'job_123');
      assert.strictEqual(err.source, 'GREENHOUSE');
      assert.strictEqual(err.applyUrl, 'https://boards.greenhouse.io/acme/jobs/123');
      assert(err instanceof Error, 'Must be instance of Error');
      assert(err.message.includes('GREENHOUSE'), 'Message must mention source');
      assert(err.message.includes('https://boards.greenhouse.io/acme/jobs/123'), 'Message must mention applyUrl');
    });

    await it('1.2 Handles missing or null applyUrl in error message gracefully', () => {
      const err = new AggregatedJobApplicationError('job_456', 'LEVER', null);

      assert.strictEqual(err.statusCode, 400);
      assert.strictEqual(err.code, 'AGGREGATED_JOB_EXTERNAL_APPLICATION_REQUIRED');
      assert.strictEqual(err.source, 'LEVER');
      assert.strictEqual(err.applyUrl, null);
      assert(
        err.message.includes('currently unavailable'),
        'Must explain link unavailable'
      );
    });

    // ------------------------------------------------------------------------
    // SECTION 2: DIRECT Job Application Flow (Internal Application Permitted)
    // ------------------------------------------------------------------------
    console.log('\n--- Section 2: DIRECT Job Application Flow (Internal Application Permitted) ---');

    await it('2.1 Allows internal application for job with source: "DIRECT"', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_direct_1',
          title: 'Senior Backend Engineer',
          status: 'PUBLISHED',
          companyId: 'company_1',
          source: 'DIRECT',
          applyUrl: null,
          location: 'Bengaluru',
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: '3-5 years',
          company: { name: 'Direct Employer Inc.' },
        },
        user: { id: 'user_1', name: 'John Doe', email: 'john@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_1',
          userId: 'user_1',
          name: 'John Doe',
          email: 'john@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'resume_1',
          candidateId: 'user_1',
          filename: 'resume.pdf',
          fileSize: 1024,
          fileType: 'application/pdf',
          profile: { userId: 'user_1' },
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        const result = await ApplicationService.applyToJob(
          'user_1',
          'job_direct_1',
          {
            coverNote: 'Excited about this direct role!',
            resumeId: 'resume_1',
          }
        );

        assert(result, 'Application must be created');
        assert.strictEqual(result.jobId, 'job_direct_1');
        assert.strictEqual(result.status, 'APPLIED');
        assert.strictEqual(mockDb._state.createdApplications.length, 1, 'Exactly 1 JobApplication in DB');
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    await it('2.2 Allows internal application for job with default/omitted source (legacy DIRECT)', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_direct_legacy',
          title: 'Fullstack Developer',
          status: 'PUBLISHED',
          companyId: 'company_2',
          source: null, // Unset or null defaults to DIRECT
          applyUrl: null,
          location: 'Mumbai',
          workMode: 'Remote',
          employmentType: 'Full-time',
          experienceLevel: '1-3 years',
          company: { name: 'Legacy Direct Inc.' },
        },
        user: { id: 'user_2', name: 'Jane Doe', email: 'jane@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_2',
          userId: 'user_2',
          name: 'Jane Doe',
          email: 'jane@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'resume_2',
          candidateId: 'user_2',
          filename: 'resume2.pdf',
          fileSize: 2048,
          fileType: 'application/pdf',
          profile: { userId: 'user_2' },
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        const result = await ApplicationService.applyToJob('user_2', 'job_direct_legacy', {
          resumeId: 'resume_2',
        });

        assert(result, 'Application must be created for default DIRECT job');
        assert.strictEqual(mockDb._state.createdApplications.length, 1);
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    // ------------------------------------------------------------------------
    // SECTION 3: Aggregated Job Application Flow Rejections
    // ------------------------------------------------------------------------
    console.log('\n--- Section 3: Aggregated Job Application Flow Rejections ---');

    await it('3.1 Rejects internal application for GREENHOUSE job and returns external URL', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_greenhouse_1',
          title: 'Frontend Engineer',
          status: 'PUBLISHED',
          companyId: 'company_ats_1',
          source: 'GREENHOUSE',
          applyUrl: 'https://boards.greenhouse.io/techcorp/jobs/98765',
          company: { name: 'TechCorp Greenhouse' },
        },
        user: { id: 'user_3', name: 'Alice Smith', email: 'alice@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_3',
          userId: 'user_3',
          name: 'Alice Smith',
          email: 'alice@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'resume_3',
          candidateId: 'user_3',
          profile: { userId: 'user_3' },
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_3', 'job_greenhouse_1', {
            resumeId: 'resume_3',
          });
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError, 'Must throw AggregatedJobApplicationError');
          assert.strictEqual(err.statusCode, 400);
          assert.strictEqual(err.code, 'AGGREGATED_JOB_EXTERNAL_APPLICATION_REQUIRED');
          assert.strictEqual(err.source, 'GREENHOUSE');
          assert.strictEqual(err.applyUrl, 'https://boards.greenhouse.io/techcorp/jobs/98765');
          assert.strictEqual(err.jobId, 'job_greenhouse_1');
        }

        assert(threw, 'Must throw when attempting internal apply on GREENHOUSE job');
        assert.strictEqual(
          mockDb._state.createdApplications.length,
          0,
          'Zero JobApplication records may be created in DB'
        );
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    await it('3.2 Rejects internal application for LEVER job and returns external URL', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_lever_1',
          title: 'DevOps Lead',
          status: 'PUBLISHED',
          companyId: 'company_ats_2',
          source: 'LEVER',
          applyUrl: 'https://jobs.lever.co/cloudco/112233',
          company: { name: 'CloudCo Lever' },
        },
        user: { id: 'user_4', name: 'Bob Jones', email: 'bob@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_4',
          userId: 'user_4',
          name: 'Bob Jones',
          email: 'bob@example.com',
          status: 'ACTIVE',
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_4', 'job_lever_1');
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
          assert.strictEqual(err.source, 'LEVER');
          assert.strictEqual(err.applyUrl, 'https://jobs.lever.co/cloudco/112233');
        }

        assert(threw);
        assert.strictEqual(mockDb._state.createdApplications.length, 0);
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    await it('3.3 Rejects internal application for ADZUNA and JOOBLE aggregated jobs', async () => {
      for (const atsSource of ['ADZUNA', 'JOOBLE']) {
        const mockDb = createMockDb({
          job: {
            id: `job_${atsSource.toLowerCase()}_1`,
            title: 'Data Analyst',
            status: 'PUBLISHED',
            companyId: 'company_ats_3',
            source: atsSource,
            applyUrl: `https://${atsSource.toLowerCase()}.com/view/4455`,
            company: { name: 'Analytics Partner' },
          },
          user: { id: 'user_5', name: 'Charlie', email: 'charlie@example.com', status: 'ACTIVE' },
          candidateProfile: {
            id: 'cand_5',
            userId: 'user_5',
            name: 'Charlie',
            email: 'charlie@example.com',
            status: 'ACTIVE',
          },
        });

        ApplicationService.setDbClientForTesting(mockDb);

        try {
          let threw = false;
          try {
            await ApplicationService.applyToJob('user_5', `job_${atsSource.toLowerCase()}_1`);
          } catch (err: any) {
            threw = true;
            assert(err instanceof AggregatedJobApplicationError);
            assert.strictEqual(err.source, atsSource);
          }

          assert(threw, `Must reject application for ${atsSource}`);
          assert.strictEqual(mockDb._state.createdApplications.length, 0);
        } finally {
          ApplicationService.restoreDbClient();
        }
      }
    });

    await it('3.4 Correctly handles case-insensitive source values (e.g., "greenhouse")', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_case_test',
          title: 'QA Engineer',
          status: 'PUBLISHED',
          companyId: 'company_ats_4',
          source: 'greenhouse', // lower case
          applyUrl: 'https://boards.greenhouse.io/case/1',
          company: { name: 'Case Test Co' },
        },
        user: { id: 'user_6', name: 'Dave', email: 'dave@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_6',
          userId: 'user_6',
          name: 'Dave',
          email: 'dave@example.com',
          status: 'ACTIVE',
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_6', 'job_case_test');
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
        }
        assert(threw, 'Must reject lowercase "greenhouse"');
        assert.strictEqual(mockDb._state.createdApplications.length, 0);
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    // ------------------------------------------------------------------------
    // SECTION 4: Missing or Null external applyUrl Safe Handling
    // ------------------------------------------------------------------------
    console.log('\n--- Section 4: Missing or Null external applyUrl Safe Handling ---');

    await it('4.1 Aggregated job with null applyUrl is rejected safely (never silently created)', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_no_url',
          title: 'Staff Architect',
          status: 'PUBLISHED',
          companyId: 'company_ats_5',
          source: 'GREENHOUSE',
          applyUrl: null, // external link unavailable
          company: { name: 'Mystery ATS Co' },
        },
        user: { id: 'user_7', name: 'Eve', email: 'eve@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_7',
          userId: 'user_7',
          name: 'Eve',
          email: 'eve@example.com',
          status: 'ACTIVE',
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_7', 'job_no_url');
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
          assert.strictEqual(err.applyUrl, null);
          assert.strictEqual(err.source, 'GREENHOUSE');
          assert(
            err.message.includes('currently unavailable'),
            'Must provide informative message about unavailable link'
          );
        }

        assert(threw, 'Must reject aggregated job even when applyUrl is null');
        assert.strictEqual(mockDb._state.createdApplications.length, 0, 'No application may be created');
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    await it('4.2 External URL validation helpers strictly allow HTTP/HTTPS and reject unsafe schemes', () => {
      // Valid HTTP / HTTPS URLs
      assert.strictEqual(isValidApplyUrl('https://boards.greenhouse.io/corp/jobs/101'), true);
      assert.strictEqual(isValidApplyUrl('http://jobs.lever.co/corp/202'), true);
      assert.strictEqual(isValidApplyUrl('  https://example.com/apply  '), true);

      // Unsafe schemes (XSS / privilege escalation vectors)
      assert.strictEqual(isValidApplyUrl('javascript:alert(1)'), false);
      assert.strictEqual(isValidApplyUrl('data:text/html,<script>alert(1)</script>'), false);
      assert.strictEqual(isValidApplyUrl('file:///etc/passwd'), false);
      assert.strictEqual(isValidApplyUrl('vbscript:msgbox(1)'), false);
      assert.strictEqual(isValidApplyUrl('blob:https://example.com/uuid'), false);

      // Malformed / Non-URLs
      assert.strictEqual(isValidApplyUrl('not-a-url'), false);
      assert.strictEqual(isValidApplyUrl(''), false);
      assert.strictEqual(isValidApplyUrl('   '), false);
      assert.strictEqual(isValidApplyUrl(null), false);
      assert.strictEqual(isValidApplyUrl(undefined), false);

      // sanitizeApplyUrl behavior
      assert.strictEqual(sanitizeApplyUrl('https://boards.greenhouse.io/job/1'), 'https://boards.greenhouse.io/job/1');
      assert.strictEqual(sanitizeApplyUrl('javascript:alert(1)'), null);
      assert.strictEqual(sanitizeApplyUrl(''), null);
      assert.strictEqual(sanitizeApplyUrl(null), null);
    });

    await it('4.3 Rejects aggregated job with unsafe javascript: URL, sanitizes applyUrl to null, and creates zero applications', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_unsafe_url',
          title: 'Vulnerable Title',
          status: 'PUBLISHED',
          companyId: 'company_ats_unsafe',
          source: 'GREENHOUSE',
          applyUrl: 'javascript:alert(document.cookie)', // malicious XSS scheme
          company: { name: 'Unsafe Co' },
        },
        user: { id: 'user_unsafe', name: 'Eve', email: 'eve@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_unsafe',
          userId: 'user_unsafe',
          name: 'Eve',
          email: 'eve@example.com',
          status: 'ACTIVE',
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_unsafe', 'job_unsafe_url');
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
          assert.strictEqual(err.applyUrl, null, 'Unsafe scheme must be sanitized to null');
          assert.strictEqual(err.source, 'GREENHOUSE');
          assert(!err.message.includes('javascript:'), 'Error message must NEVER echo javascript: scheme');
          assert(err.message.includes('currently unavailable'), 'Must indicate link unavailable');
        }

        assert(threw, 'Must reject aggregated job with unsafe URL scheme');
        assert.strictEqual(mockDb._state.createdApplications.length, 0, 'No application may be created');
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    await it('4.4 Rejects aggregated job with malformed applyUrl string, sanitizes applyUrl to null, and creates zero applications', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_malformed_url',
          title: 'Malformed URL Role',
          status: 'PUBLISHED',
          companyId: 'company_ats_malformed',
          source: 'LEVER',
          applyUrl: 'htt ps:// invalid url format',
          company: { name: 'Malformed Co' },
        },
        user: { id: 'user_malformed', name: 'Frank', email: 'frank@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_malformed',
          userId: 'user_malformed',
          name: 'Frank',
          email: 'frank@example.com',
          status: 'ACTIVE',
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_malformed', 'job_malformed_url');
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
          assert.strictEqual(err.applyUrl, null);
        }

        assert(threw);
        assert.strictEqual(mockDb._state.createdApplications.length, 0);
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    // ------------------------------------------------------------------------
    // SECTION 5: Resume Cleanup on Rejected Aggregated Applications
    // ------------------------------------------------------------------------
    console.log('\n--- Section 5: Resume Cleanup on Rejected Aggregated Applications ---');

    await it('5.1 Permutation 0: Both storage and database deletion succeed cleanly', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_ats_upload',
          title: 'Product Designer',
          status: 'PUBLISHED',
          companyId: 'company_ats_6',
          source: 'LEVER',
          applyUrl: 'https://jobs.lever.co/design/1',
          company: { name: 'Design Studio' },
        },
        user: { id: 'user_8', name: 'Frank', email: 'frank@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_8',
          userId: 'user_8',
          name: 'Frank',
          email: 'frank@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'new_resume_99',
          candidateId: 'user_8',
          filename: 'new_resume_99.pdf',
          profile: { userId: 'user_8' },
        },
      });

      const deletedStorageKeys: string[] = [];
      const trackingStorageProvider: any = {
        exists: async () => true,
        delete: async (key: string) => {
          deletedStorageKeys.push(key);
        },
      };
      StorageFactory.setProvider(trackingStorageProvider);
      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_8', 'job_ats_upload', {
            resumeId: 'new_resume_99',
            isNewUpload: true, // Marked as freshly uploaded for this attempt
          });
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
        }

        assert(threw);
        assert.strictEqual(mockDb._state.createdApplications.length, 0, 'Zero applications created');
        assert(
          mockDb._state.deletedResumes.includes('new_resume_99'),
          'Newly uploaded resume must be deleted from DB on rejection'
        );
        assert.strictEqual(deletedStorageKeys.length, 1, 'Newly uploaded resume must be deleted from storage');
        assert(deletedStorageKeys[0].includes('new_resume_99'));
      } finally {
        StorageFactory.setProvider(null);
        ApplicationService.restoreDbClient();
      }
    });

    await it('5.2 Preserves pre-existing saved resume without invoking cleanup or deletion', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_ats_saved_resume',
          title: 'Product Manager',
          status: 'PUBLISHED',
          companyId: 'company_ats_7',
          source: 'GREENHOUSE',
          applyUrl: 'https://boards.greenhouse.io/pm/2',
          company: { name: 'PM Co' },
        },
        user: { id: 'user_9', name: 'Grace', email: 'grace@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_9',
          userId: 'user_9',
          name: 'Grace',
          email: 'grace@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'saved_resume_42',
          candidateId: 'user_9',
          profile: { userId: 'user_9' },
        },
      });

      const deletedStorageKeys: string[] = [];
      const trackingStorageProvider: any = {
        exists: async () => true,
        delete: async (key: string) => {
          deletedStorageKeys.push(key);
        },
      };
      StorageFactory.setProvider(trackingStorageProvider);
      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_9', 'job_ats_saved_resume', {
            resumeId: 'saved_resume_42',
            isNewUpload: false, // User picked existing saved resume
          });
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
        }

        assert(threw);
        assert.strictEqual(
          mockDb._state.deletedResumes.length,
          0,
          'Pre-existing saved resume must NOT be deleted from DB'
        );
        assert.strictEqual(
          deletedStorageKeys.length,
          0,
          'Pre-existing saved resume must NOT be deleted from storage'
        );
      } finally {
        StorageFactory.setProvider(null);
        ApplicationService.restoreDbClient();
      }
    });

    await it('5.3 Permutation 1: Storage deletion fails, Database deletion succeeds', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_fail_storage',
          title: 'Storage Failure Role',
          status: 'PUBLISHED',
          companyId: 'company_ats_8',
          source: 'GREENHOUSE',
          applyUrl: 'https://boards.greenhouse.io/fail/storage',
          company: { name: 'Storage Fail Co' },
        },
        user: { id: 'user_fs', name: 'Sam', email: 'sam@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_fs',
          userId: 'user_fs',
          name: 'Sam',
          email: 'sam@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'resume_fs',
          filename: 'new_upload.pdf',
          profile: { userId: 'user_fs' },
        },
      });

      let storageDeleteAttempted = false;
      const failingStorageProvider: any = {
        exists: async () => true,
        delete: async () => {
          storageDeleteAttempted = true;
          throw new Error('Simulated S3 Storage Outage (503 Service Unavailable)');
        },
      };
      StorageFactory.setProvider(failingStorageProvider);
      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_fs', 'job_fail_storage', {
            resumeId: 'resume_fs',
            isNewUpload: true,
          });
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError, 'Must still throw AggregatedJobApplicationError');
          assert.strictEqual(err.statusCode, 400);
          assert.strictEqual(err.source, 'GREENHOUSE');
        }

        assert(threw, 'Must reject application even if storage cleanup fails');
        assert.strictEqual(storageDeleteAttempted, true, 'Storage deletion was attempted');
        assert(
          mockDb._state.deletedResumes.includes('resume_fs'),
          'Database record MUST be deleted even when storage deletion throws an error'
        );
        assert.strictEqual(mockDb._state.createdApplications.length, 0, 'Zero applications created in DB');
      } finally {
        StorageFactory.setProvider(null);
        ApplicationService.restoreDbClient();
      }
    });

    await it('5.4 Permutation 2: Storage deletion succeeds, Database deletion fails', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_fail_db',
          title: 'DB Failure Role',
          status: 'PUBLISHED',
          companyId: 'company_ats_9',
          source: 'LEVER',
          applyUrl: 'https://jobs.lever.co/fail/db',
          company: { name: 'DB Fail Co' },
        },
        user: { id: 'user_fdb', name: 'Dan', email: 'dan@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_fdb',
          userId: 'user_fdb',
          name: 'Dan',
          email: 'dan@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'resume_fdb',
          filename: 'resume_fdb.pdf',
          profile: { userId: 'user_fdb' },
        },
      });

      const deletedStorageKeys: string[] = [];
      const successfulStorageProvider: any = {
        exists: async () => true,
        delete: async (key: string) => {
          deletedStorageKeys.push(key);
        },
      };
      StorageFactory.setProvider(successfulStorageProvider);

      let dbDeleteAttempted = false;
      mockDb.resume.deleteMany = async () => {
        dbDeleteAttempted = true;
        throw new Error('Simulated MongoDB Network Reset (Connection Lost)');
      };

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_fdb', 'job_fail_db', {
            resumeId: 'resume_fdb',
            isNewUpload: true,
          });
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
          assert.strictEqual(err.statusCode, 400);
          assert.strictEqual(err.source, 'LEVER');
        }

        assert(threw, 'Must reject application even if DB cleanup fails');
        assert.strictEqual(deletedStorageKeys.length, 1, 'Storage file MUST be deleted even when DB deletion fails');
        assert.strictEqual(dbDeleteAttempted, true, 'Database deletion was attempted');
        assert.strictEqual(mockDb._state.createdApplications.length, 0, 'Zero applications created in DB');
      } finally {
        StorageFactory.setProvider(null);
        ApplicationService.restoreDbClient();
      }
    });

    await it('5.5 Permutation 3: Both storage and DB deletion fail independently', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_fail_both',
          title: 'Dual Failure Role',
          status: 'PUBLISHED',
          companyId: 'company_ats_10',
          source: 'ADZUNA',
          applyUrl: 'https://adzuna.com/dual-fail',
          company: { name: 'Dual Fail Co' },
        },
        user: { id: 'user_fb', name: 'Tina', email: 'tina@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_fb',
          userId: 'user_fb',
          name: 'Tina',
          email: 'tina@example.com',
          status: 'ACTIVE',
        },
        resume: {
          id: 'resume_fb',
          filename: 'resume_fb.pdf',
          profile: { userId: 'user_fb' },
        },
      });

      let storageAttempted = false;
      const failingStorageProvider: any = {
        exists: async () => true,
        delete: async () => {
          storageAttempted = true;
          throw new Error('Simulated S3 Storage Outage');
        },
      };
      StorageFactory.setProvider(failingStorageProvider);

      let dbAttempted = false;
      mockDb.resume.deleteMany = async () => {
        dbAttempted = true;
        throw new Error('Simulated MongoDB Timeout');
      };

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_fb', 'job_fail_both', {
            resumeId: 'resume_fb',
            isNewUpload: true,
          });
        } catch (err: any) {
          threw = true;
          assert(err instanceof AggregatedJobApplicationError);
        }

        assert(threw);
        assert.strictEqual(storageAttempted, true, 'Storage deletion attempted');
        assert.strictEqual(dbAttempted, true, 'Database deletion attempted despite storage failure');
        assert.strictEqual(mockDb._state.createdApplications.length, 0, 'Zero applications created in DB');
      } finally {
        StorageFactory.setProvider(null);
        ApplicationService.restoreDbClient();
      }
    });

    // ------------------------------------------------------------------------
    // SECTION 6: Preservation of Existing Authorization and Safety Invariants
    // ------------------------------------------------------------------------
    console.log('\n--- Section 6: Preservation of Existing Authorization and Safety Invariants ---');

    await it('6.1 Prevents duplicate applications on DIRECT jobs', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_direct_dup',
          title: 'Systems Engineer',
          status: 'PUBLISHED',
          companyId: 'company_dup',
          source: 'DIRECT',
        },
        user: { id: 'user_10', name: 'Hank', email: 'hank@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_10',
          userId: 'user_10',
          name: 'Hank',
          email: 'hank@example.com',
          status: 'ACTIVE',
        },
        existingApplication: {
          id: 'existing_app_1',
          jobId: 'job_direct_dup',
          candidateId: 'user_10',
          status: 'APPLIED',
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_10', 'job_direct_dup', {
            resumeUrl: 'https://storage.local/resumes/dup.pdf',
          });
        } catch (err: any) {
          threw = true;
          assert(err.message.includes('already submitted an application'));
        }

        assert(threw, 'Must reject duplicate internal application');
        assert.strictEqual(mockDb._state.createdApplications.length, 0);
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    await it('6.2 Fails closed when candidate account is inactive or missing', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_direct_inact',
          title: 'Security Analyst',
          status: 'PUBLISHED',
          companyId: 'company_sec',
          source: 'DIRECT',
        },
        user: { id: 'user_11', name: 'Ian', email: 'ian@example.com', status: 'INACTIVE' },
        candidateProfile: null,
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_11', 'job_direct_inact');
        } catch (err: any) {
          threw = true;
          assert(err.message.includes('Candidate account is inactive or not found'));
        }

        assert(threw);
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    await it('6.3 Fails closed when job is closed or not published', async () => {
      const mockDb = createMockDb({
        job: {
          id: 'job_closed_1',
          title: 'Closed Position',
          status: 'CLOSED',
          companyId: 'company_closed',
          source: 'DIRECT',
        },
        user: { id: 'user_12', name: 'Judy', email: 'judy@example.com', status: 'ACTIVE' },
        candidateProfile: {
          id: 'cand_12',
          userId: 'user_12',
          name: 'Judy',
          email: 'judy@example.com',
          status: 'ACTIVE',
        },
      });

      ApplicationService.setDbClientForTesting(mockDb);

      try {
        let threw = false;
        try {
          await ApplicationService.applyToJob('user_12', 'job_closed_1');
        } catch (err: any) {
          threw = true;
          assert(err.message.includes('no longer accepting applications'));
        }

        assert(threw);
      } finally {
        ApplicationService.restoreDbClient();
      }
    });

    // ------------------------------------------------------------------------
    // SECTION 7: API Route Handler Response Serialization Contract
    // ------------------------------------------------------------------------
    console.log('\n--- Section 7: API Route Handler Response Serialization Contract ---');

    await it('7.1 Route handler serializes AggregatedJobApplicationError to structured HTTP 400', () => {
      // Simulating the error handling logic in frontend/src/app/api/jobs/[id]/apply/route.ts
      const error: any = new AggregatedJobApplicationError(
        'job_route_test',
        'GREENHOUSE',
        'https://boards.greenhouse.io/corp/apply'
      );

      const status = error.statusCode || 500;
      const responsePayload = {
        success: false,
        error: error.message || 'Failed to submit application',
        code: error.code || undefined,
        jobId: error.jobId || undefined,
        source: error.source || undefined,
        applyUrl: error.applyUrl !== undefined ? error.applyUrl : undefined,
      };

      assert.strictEqual(status, 400);
      assert.strictEqual(responsePayload.success, false);
      assert.strictEqual(responsePayload.code, 'AGGREGATED_JOB_EXTERNAL_APPLICATION_REQUIRED');
      assert.strictEqual(responsePayload.source, 'GREENHOUSE');
      assert.strictEqual(responsePayload.applyUrl, 'https://boards.greenhouse.io/corp/apply');
    });

    // ------------------------------------------------------------------------
    // SUMMARY
    // ------------------------------------------------------------------------
    console.log(`\n======================================================`);
    console.log(`Test Suite Summary:`);
    console.log(`Total Passed: ${passed}`);
    console.log(`Total Failed: ${failed}`);
    console.log(`======================================================\n`);

    if (failed > 0) {
      throw new Error(`Test suite failed with ${failed} failing tests.`);
    }
  } catch (err) {
    console.error('Fatal error during test suite execution:', err);
    process.exit(1);
  }
}

runTests();
