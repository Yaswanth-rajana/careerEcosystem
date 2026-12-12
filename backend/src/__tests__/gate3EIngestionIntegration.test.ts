import assert from 'node:assert';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, execSync, ChildProcess } from 'node:child_process';
import { db } from '../db/client';
import { JobIngestionService } from '../services/jobs/jobIngestionService';
import { JobSearchService } from '../services/jobSearchService';
import { JobService } from '../services/jobService';
import { AdminJobService } from '../services/adminJobService';
import { AuditService } from '../services/auditService';
import { IngestionTelemetryService } from '../services/jobs/telemetry/ingestionTelemetryService';
import {
  validateLoopbackDatabaseTarget,
  ValidatedTestDatabaseConfig,
} from './helpers/gate2TestDatabaseGuard';

/**
 * PATHWAY.ECO — Phase 3, Sub-Gate 3E
 * Isolated MongoDB Replica-Set Integration Testing
 *
 * Mandatory Invariants:
 * 1. Dedicated loopback instance on port 27018 with single-node replica set 'rs_test'.
 * 2. Database name: 'test_isolated'.
 * 3. Exact approved connection string:
 *    mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_test
 * 4. Native Prisma Client operations for all database writes and reads.
 * 5. Full test of Stage A eligibility, Stage B taxonomy, 5-field persistence, audit handling,
 *    search visibility, reconciliation, telemetry, and DIRECT job isolation.
 * 6. Guaranteed teardown and temporary directory cleanup.
 */

console.log('🧪 Starting Sub-Gate 3E: Isolated MongoDB Replica-Set Integration Test Suite...\n');

let passed = 0;
let failed = 0;

async function it(description: string, fn: () => void | Promise<void>) {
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

function probeSocket(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      settled = true;
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    });
    socket.once('error', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    });
    socket.connect(port, host);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runSuite() {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAppEnv = process.env.APP_ENV;
  const originalTestDbUrl = process.env.TEST_DATABASE_URL;
  const originalDbUrl = process.env.DATABASE_URL;

  const TEST_PORT = 27018;
  const REPLICA_SET_NAME = 'rs_test';
  const MONGOD_BIN = '/opt/homebrew/bin/mongod';
  const MONGOSH_BIN = '/opt/homebrew/bin/mongosh';

  const tempDbDir = path.resolve(__dirname, `../../../backend/.tmp_gate3e_mongod_${Date.now()}`);
  let mongodProc: ChildProcess | null = null;

  const originalGreenhouse = (JobIngestionService as any).greenhouse;
  const originalLever = (JobIngestionService as any).lever;

  try {
    // ========================================================================
    // Section 1: Replica Set Startup & Health Check
    // ========================================================================
    console.log('--- Section 1: Ephemeral MongoDB Replica-Set Startup ---');

    console.log(`  Checking port ${TEST_PORT} availability...`);
    const isPortOccupied = await probeSocket('127.0.0.1', TEST_PORT, 500);
    if (isPortOccupied) {
      throw new Error(`CRITICAL STARTUP ERROR: Port ${TEST_PORT} is already in use. Aborting to prevent conflict.`);
    }
    console.log(`  ✓ Port ${TEST_PORT} is free.`);

    fs.mkdirSync(tempDbDir, { recursive: true });
    console.log(`  ✓ Created temporary storage directory: ${tempDbDir}`);

    const logPath = path.join(tempDbDir, 'mongod.log');
    console.log(`  Spawning temporary mongod on 127.0.0.1:${TEST_PORT} with --replSet ${REPLICA_SET_NAME}...`);
    mongodProc = spawn(
      MONGOD_BIN,
      [
        '--dbpath', tempDbDir,
        '--port', String(TEST_PORT),
        '--bind_ip', '127.0.0.1',
        '--replSet', REPLICA_SET_NAME,
        '--logpath', logPath,
      ],
      {
        detached: false,
        stdio: 'ignore',
      }
    );

    const mongodPid = mongodProc.pid;
    assert.ok(mongodPid, 'Temporary mongod process must have a valid PID');
    console.log(`  ✓ Temporary mongod running (PID: ${mongodPid})`);

    let socketReady = false;
    for (let i = 0; i < 30; i++) {
      if (await probeSocket('127.0.0.1', TEST_PORT, 500)) {
        socketReady = true;
        break;
      }
      await sleep(300);
    }
    assert.ok(socketReady, `Temporary mongod socket on port ${TEST_PORT} must become ready`);
    console.log(`  ✓ Loopback socket on 127.0.0.1:${TEST_PORT} is reachable.`);

    console.log(`  Initiating single-node replica set "${REPLICA_SET_NAME}" via mongosh...`);
    execSync(`"${MONGOSH_BIN}" --port ${TEST_PORT} --quiet --eval 'rs.initiate({ _id: "${REPLICA_SET_NAME}", members: [{ _id: 0, host: "127.0.0.1:${TEST_PORT}" }] })'`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let isPrimary = false;
    for (let i = 0; i < 30; i++) {
      try {
        const out = execSync(`"${MONGOSH_BIN}" --port ${TEST_PORT} --quiet --eval 'db.isMaster().ismaster'`, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (out.includes('true')) {
          isPrimary = true;
          break;
        }
      } catch {}
      await sleep(300);
    }
    assert.ok(isPrimary, 'Replica set must elect single node as PRIMARY');
    console.log(`  ✓ Replica set "${REPLICA_SET_NAME}" is active and in PRIMARY state.`);

    const targetUrl = `mongodb://127.0.0.1:${TEST_PORT}/test_isolated?replicaSet=${REPLICA_SET_NAME}`;
    (process.env as any).NODE_ENV = 'test';
    process.env.TEST_DATABASE_URL = targetUrl;

    const validatedConfig: ValidatedTestDatabaseConfig = validateLoopbackDatabaseTarget();
    assert.strictEqual(validatedConfig.url, targetUrl);
    assert.strictEqual(validatedConfig.port, TEST_PORT);
    assert.strictEqual(validatedConfig.dbName, 'test_isolated');

    await db.$connect();
    console.log('  ✓ Native Prisma Client successfully connected to ephemeral replica-set database.\n');

    // Clean any initial documents to ensure pristine state
    await db.job.deleteMany({});
    await db.auditLog.deleteMany({});

    // ========================================================================
    // Section 2: Five-Field Taxonomy Persistence (Item A)
    // ========================================================================
    console.log('--- Section 2: Five-Field Taxonomy Persistence (Item A) ---');

    let testJobIdA: string = '';

    await it('2.1 Creates job with all 5 approved taxonomy fields and reads back via native Prisma', async () => {
      const created = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          externalId: 'ext-tax-1',
          sourceBoardToken: 'thoughtworks',
          title: 'Senior Frontend React Developer',
          company: 'Thoughtworks',
          location: 'Bengaluru, Karnataka, India',
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'India',
          isRemoteIndia: false,
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: 'Senior',
          status: 'PUBLISHED',
          primaryCategory: 'software-development',
          primarySpecialization: 'frontend-development',
          secondarySpecializations: ['fullstack-development'],
          confidence: 0.88,
          classificationOutcome: 'AUTO_CLASSIFIED',
          skills: ['React', 'TypeScript', 'Next.js'],
          description: '<p>Frontend role description.</p>',
        },
      });

      testJobIdA = created.id;
      assert.ok(created.id);

      const readBack = await db.job.findUnique({ where: { id: created.id } });
      assert.ok(readBack);
      assert.strictEqual(readBack.primaryCategory, 'software-development');
      assert.strictEqual(readBack.primarySpecialization, 'frontend-development');
      assert.deepStrictEqual(readBack.secondarySpecializations, ['fullstack-development']);
      assert.strictEqual(readBack.confidence, 0.88);
      assert.strictEqual(readBack.classificationOutcome, 'AUTO_CLASSIFIED');
    });

    await it('2.2 Updates taxonomy fields via native Prisma update and reads back', async () => {
      const updated = await db.job.update({
        where: { id: testJobIdA },
        data: {
          primaryCategory: 'devops-sre',
          primarySpecialization: 'devops-engineering',
          secondarySpecializations: ['site-reliability-engineering', 'platform-engineering'],
          confidence: 0.92,
          classificationOutcome: 'AUTO_CLASSIFIED',
        },
      });

      assert.strictEqual(updated.primaryCategory, 'devops-sre');
      assert.strictEqual(updated.primarySpecialization, 'devops-engineering');
      assert.deepStrictEqual(updated.secondarySpecializations, [
        'site-reliability-engineering',
        'platform-engineering',
      ]);
      assert.strictEqual(updated.confidence, 0.92);
      assert.strictEqual(updated.classificationOutcome, 'AUTO_CLASSIFIED');

      const readBack = await db.job.findUnique({ where: { id: testJobIdA } });
      assert.strictEqual(readBack?.primarySpecialization, 'devops-engineering');
    });

    await it('2.3 Sparse update: preserves omitted taxonomy fields when updating title', async () => {
      await db.job.update({
        where: { id: testJobIdA },
        data: {
          title: 'Lead DevOps & Platform Architect',
        },
      });

      const readBack = await db.job.findUnique({ where: { id: testJobIdA } });
      assert.ok(readBack);
      assert.strictEqual(readBack.title, 'Lead DevOps & Platform Architect');
      assert.strictEqual(readBack.primaryCategory, 'devops-sre');
      assert.strictEqual(readBack.primarySpecialization, 'devops-engineering');
      assert.strictEqual(readBack.confidence, 0.92);
    });

    await it('2.4 Explicit null values: persists null scalars and reads back null', async () => {
      await db.job.update({
        where: { id: testJobIdA },
        data: {
          primaryCategory: null,
          primarySpecialization: null,
          secondarySpecializations: [],
          confidence: null,
          classificationOutcome: null,
        },
      });

      const readBack = await db.job.findUnique({ where: { id: testJobIdA } });
      assert.ok(readBack);
      assert.strictEqual(readBack.primaryCategory, null);
      assert.strictEqual(readBack.primarySpecialization, null);
      assert.deepStrictEqual(readBack.secondarySpecializations, []);
      assert.strictEqual(readBack.confidence, null);
      assert.strictEqual(readBack.classificationOutcome, null);
    });

    await it('2.5 Empty array: secondarySpecializations persists and reads back as []', async () => {
      const createdEmpty = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          externalId: 'ext-empty-sec',
          title: 'Junior QA Engineer',
          company: 'Thoughtworks',
          location: 'Pune, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: 'Entry',
          description: '<p>Junior QA test description.</p>',
          primaryCategory: 'quality-assurance-testing',
          primarySpecialization: 'automation-testing',
          secondarySpecializations: [],
          confidence: 0.75,
          classificationOutcome: 'AUTO_CLASSIFIED',
          skills: ['Selenium', 'Cypress'],
        },
      });

      const readBack = await db.job.findUnique({ where: { id: createdEmpty.id } });
      assert.ok(readBack);
      assert.deepStrictEqual(readBack.secondarySpecializations, []);
    });

    await it('2.6 Legacy document compatibility: reads document created without taxonomy fields', async () => {
      const legacy = await db.job.create({
        data: {
          title: 'Unclassified Legacy Role',
          company: 'Legacy Corp',
          location: 'Bengaluru, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: '3-5 years',
          status: 'PUBLISHED',
          description: '<p>Unclassified legacy job description.</p>',
          skills: ['Java'],
        },
      });

      const readBack = await db.job.findUnique({ where: { id: legacy.id } });
      assert.ok(readBack);
      assert.strictEqual(readBack.primaryCategory, null);
      assert.strictEqual(readBack.primarySpecialization, null);
      assert.deepStrictEqual(readBack.secondarySpecializations, []);
      assert.strictEqual(readBack.confidence, null);
      assert.strictEqual(readBack.classificationOutcome, null);
    });

    // ========================================================================
    // Section 3: Stage A Eligibility Integration (Item B)
    // ========================================================================
    console.log('\n--- Section 3: Stage A Eligibility Integration (Item B) ---');

    await it('3.1 ELIGIBLE: technical India role passes Stage A, proceeds to Stage B, and is saved as PUBLISHED', async () => {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-el-tw-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior Frontend React Developer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>React, Next.js, TypeScript, Tailwind CSS and Redux web apps.</p>',
            applyUrl: 'https://careers.thoughtworks.com/el-1',
            postedAt: new Date('2026-11-20'),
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);
      assert.strictEqual(result.addedCount, 1);

      const dbRecord = await db.job.findFirst({
        where: { source: 'GREENHOUSE', externalId: 'ext-el-tw-1' },
      });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.status, 'PUBLISHED');
      assert.strictEqual(dbRecord.jobVerified, true);
      assert.strictEqual(dbRecord.companyVerified, true);
      assert.strictEqual(dbRecord.primaryCategory, 'software-development');
      assert.strictEqual(dbRecord.primarySpecialization, 'frontend-development');
      assert.strictEqual(dbRecord.classificationOutcome, 'AUTO_CLASSIFIED');
    });

    await it('3.2 INELIGIBLE: non-technical job is discarded without database insertion', async () => {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-inel-ea-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Executive Assistant to the VP',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>Calendar and travel coordination.</p>',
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);
      assert.strictEqual(result.addedCount, 0);
      assert.strictEqual(result.discardedUnclassified, 1);

      const dbRecord = await db.job.findFirst({
        where: { source: 'GREENHOUSE', externalId: 'ext-inel-ea-1' },
      });
      assert.strictEqual(dbRecord, null, 'Ineligible job must never be saved to DB');
    });

    await it('3.3 Immediate delisting: existing published job re-evaluated as ineligible is closed immediately', async () => {
      const activeJob = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          externalId: 'ext-delist-target',
          title: 'Software Developer',
          company: 'Thoughtworks',
          location: 'Bengaluru, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: 'Mid',
          status: 'PUBLISHED',
          description: '<p>Software developer role for delisting test.</p>',
          skills: ['Java'],
        },
      });

      // Feed returns job but location changed to London, UK (ineligible foreign location)
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-delist-target',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Software Developer',
            locationRaw: 'London, United Kingdom',
            descriptionRaw: '<p>Relocated to London UK office.</p>',
            applyUrl: 'https://careers.thoughtworks.com/lon',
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);
      assert.ok(result.closedCount >= 1, 'At least 1 job closed');

      const dbRecord = await db.job.findUnique({ where: { id: activeJob.id } });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.status, 'CLOSED');
      assert.strictEqual(dbRecord.consecutiveMissingSyncs, 0);
    });

    let pendingReviewJobId: string = '';

    await it('3.4 NEEDS_HUMAN_REVIEW: ambiguous job receives PENDING_REVIEW and writes AuditLog in MongoDB', async () => {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-rev-bare-remote',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior DevOps Architect',
            locationRaw: 'Remote',
            workplaceTypeRaw: 'remote',
            descriptionRaw: '<p>Working on AWS, Terraform in a distributed remote team.</p>',
            applyUrl: 'https://careers.thoughtworks.com/bare-remote',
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);

      const dbRecord = await db.job.findFirst({
        where: { source: 'GREENHOUSE', externalId: 'ext-rev-bare-remote' },
      });
      assert.ok(dbRecord);
      pendingReviewJobId = dbRecord.id;

      assert.strictEqual(dbRecord.status, 'PENDING_REVIEW');
      assert.strictEqual(dbRecord.publishedAt, null);
      assert.strictEqual(dbRecord.jobVerified, false);

      // Verify AuditLog write in MongoDB
      const auditEntry = await db.auditLog.findFirst({
        where: {
          resourceType: 'JOB',
          resourceId: dbRecord.id,
          action: 'STAGE_A_REVIEW_REQUIRED',
        },
      });
      assert.ok(auditEntry, 'Mandatory AuditLog must exist in database');
      assert.ok(auditEntry.details?.includes('AMBIGUOUS_LOCATION'));
    });

    await it('3.5 PENDING_REVIEW job is excluded from candidate search and public by-ID retrieval', async () => {
      // 1. By-ID public retrieval
      const publicDetail = await JobService.getJobById(pendingReviewJobId);
      assert.strictEqual(publicDetail, null, 'Candidates must not be able to retrieve PENDING_REVIEW job');

      // 2. Candidate Search
      const searchRes = await JobSearchService.searchJobs({ query: 'DevOps' });
      const foundInSearch = searchRes.items.some((j) => j.id === pendingReviewJobId);
      assert.strictEqual(foundInSearch, false, 'Candidate search must exclude PENDING_REVIEW jobs');
    });

    await it('3.6 Admin moderation reads Stage A review rationale from MongoDB AuditLog', async () => {
      const adminDetail = await AdminJobService.getJobDetail(pendingReviewJobId);
      assert.ok(adminDetail);
      assert.strictEqual(adminDetail.status, 'PENDING_REVIEW');
      assert.ok(adminDetail.reviewDetails, 'Admin must see Stage A reviewDetails');
      assert.strictEqual(adminDetail.reviewDetails.reviewReason, 'AMBIGUOUS_LOCATION');
    });

    // ========================================================================
    // Section 4: Mandatory Audit and Emergency-Close Behavior (Item C)
    // ========================================================================
    console.log('\n--- Section 4: Mandatory Audit and Emergency-Close Behavior (Item C) ---');

    await it('4.1 Mandatory audit failure triggers emergency close (status = CLOSED, publishedAt = null) and surfaces error', async () => {
      const originalLogMandatory = AuditService.logMandatory;
      AuditService.logMandatory = async () => {
        throw new Error('Mandatory audit persistence rejected: Simulated DB error');
      };

      try {
        (JobIngestionService as any).greenhouse = {
          fetchJobsForEmployer: async () => [
            {
              externalId: 'ext-audit-crash-1',
              source: 'GREENHOUSE',
              sourceBoardToken: 'thoughtworks',
              companyName: 'Thoughtworks',
              title: 'Principal Software Architect',
              locationRaw: 'Remote',
              workplaceTypeRaw: 'remote',
              descriptionRaw: '<p>Remote architecture role.</p>',
              applyUrl: 'https://careers.thoughtworks.com/crash',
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

        const result = await JobIngestionService.syncEmployer('thoughtworks');
        assert.strictEqual(result.success, false, 'Sync must report failure on mandatory audit failure');
        assert.ok(result.error?.includes('Mandatory audit persistence failed'));

        const dbRecord = await db.job.findFirst({
          where: { source: 'GREENHOUSE', externalId: 'ext-audit-crash-1' },
        });
        assert.ok(dbRecord);
        assert.strictEqual(dbRecord.status, 'CLOSED', 'Emergency closure must close the record');
        assert.strictEqual(dbRecord.publishedAt, null);

        // Verify job is excluded from search
        const searchRes = await JobSearchService.searchJobs({ query: 'Principal Software Architect' });
        assert.strictEqual(searchRes.items.some((j) => j.id === dbRecord.id), false);
      } finally {
        AuditService.logMandatory = originalLogMandatory;
      }
    });

    await it('4.2 Dual failure: when both audit and emergency close fail, sync reports failure with both errors', async () => {
      const originalLogMandatory = AuditService.logMandatory;
      AuditService.logMandatory = async () => {
        throw new Error('AuditLog database connection timed out');
      };

      const originalUpdate = db.job.update;
      (db.job as any).update = async (args: any) => {
        if (args.data?.status === 'CLOSED') {
          throw new Error('Emergency close write failed due to lock contention');
        }
        return (originalUpdate as any).call(db.job, args);
      };

      try {
        (JobIngestionService as any).greenhouse = {
          fetchJobsForEmployer: async () => [
            {
              externalId: 'ext-dual-crash-1',
              source: 'GREENHOUSE',
              sourceBoardToken: 'thoughtworks',
              companyName: 'Thoughtworks',
              title: 'Staff Security Engineer',
              locationRaw: 'Remote',
              workplaceTypeRaw: 'remote',
              descriptionRaw: '<p>Security engineer role.</p>',
              applyUrl: 'https://careers.thoughtworks.com/dual',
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

        const result = await JobIngestionService.syncEmployer('thoughtworks');
        assert.strictEqual(result.success, false);
        assert.ok(result.error?.includes('AuditLog database connection timed out'));
        assert.ok(result.error?.includes('Emergency close write failed due to lock contention'));
      } finally {
        AuditService.logMandatory = originalLogMandatory;
        db.job.update = originalUpdate;
      }
    });

    // ========================================================================
    // Section 5: Stage B Taxonomy Integration (Item D)
    // ========================================================================
    console.log('\n--- Section 5: Stage B Taxonomy Integration (Item D) ---');

    await it('5.1 AUTO_CLASSIFIED: persists 5 taxonomy fields and maps legacy careerDirection when equivalent exists', async () => {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-devops-mapped-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior DevOps Engineer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>Design CI/CD pipelines, containerize applications, and maintain Kubernetes clusters with Docker and Terraform.</p>',
            applyUrl: 'https://careers.thoughtworks.com/devops-mapped',
            postedAt: new Date('2026-11-20'),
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);

      const dbRecord = await db.job.findFirst({
        where: { source: 'GREENHOUSE', externalId: 'ext-devops-mapped-1' },
      });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.primaryCategory, 'devops-sre');
      assert.strictEqual(dbRecord.primarySpecialization, 'devops-engineering');
      assert.strictEqual(dbRecord.classificationOutcome, 'AUTO_CLASSIFIED');
      assert.ok(dbRecord.confidence && dbRecord.confidence >= 0.70);

      // Legacy dual-writing
      assert.strictEqual(dbRecord.careerDirection, 'devops-engineer');
      assert.strictEqual(dbRecord.careerDirectionMatchScore, dbRecord.confidence);
    });

    await it('5.2 AUTO_CLASSIFIED: writes null for legacy fields when no legacy equivalent exists (e.g. software-development)', async () => {
      const dbRecord = await db.job.findFirst({
        where: { source: 'GREENHOUSE', externalId: 'ext-el-tw-1' },
      });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.primaryCategory, 'software-development');
      assert.strictEqual(dbRecord.primarySpecialization, 'frontend-development');
      assert.strictEqual(dbRecord.careerDirection, null);
      assert.strictEqual(dbRecord.careerDirectionMatchScore, null);
    });

    let needsReviewJobId: string = '';

    await it('5.3 NEEDS_HUMAN_REVIEW: persists classification outcome, is published, but excluded from taxonomy filters', async () => {
      // Bare "Cloud Engineer" with minimal description yields confidence in [0.50, 0.70)
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-cloud-review-db',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Cloud Engineer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>AWS and Kubernetes infrastructure engineer.</p>',
            applyUrl: 'https://careers.thoughtworks.com/cloud-rev',
            postedAt: new Date('2026-11-20'),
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);

      const dbRecord = await db.job.findFirst({
        where: { source: 'GREENHOUSE', externalId: 'ext-cloud-review-db' },
      });
      assert.ok(dbRecord);
      needsReviewJobId = dbRecord.id;

      assert.strictEqual(dbRecord.status, 'PUBLISHED');
      assert.strictEqual(dbRecord.classificationOutcome, 'NEEDS_HUMAN_REVIEW');
      assert.ok(dbRecord.confidence && dbRecord.confidence >= 0.50 && dbRecord.confidence < 0.70);

      // Taxonomy filter search must exclude this job
      const taxSearch = await JobSearchService.searchJobs({
        category: 'cloud-computing',
        specialization: 'cloud-infrastructure',
      });
      assert.strictEqual(taxSearch.items.some((j) => j.id === needsReviewJobId), false);

      // General keyword search without taxonomy filters must find it
      const generalSearch = await JobSearchService.searchJobs({ query: 'Cloud Engineer' });
      assert.strictEqual(generalSearch.items.some((j) => j.id === needsReviewJobId), true);
    });

    await it('5.4 LOW_CONFIDENCE: new job (< 0.50) is discarded without database insertion', async () => {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-low-conf-new',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Engineering Intern',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>General intern supporting technical team.</p>',
            applyUrl: 'https://careers.thoughtworks.com/intern',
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);
      assert.strictEqual(result.discardedUnclassified, 1);

      const dbRecord = await db.job.findFirst({
        where: { source: 'GREENHOUSE', externalId: 'ext-low-conf-new' },
      });
      assert.strictEqual(dbRecord, null);
    });

    await it('5.5 LOW_CONFIDENCE reclassification: closes existing job and clears stale taxonomy/legacy fields', async () => {
      const activeJob = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          externalId: 'ext-reclass-target',
          title: 'Senior DevOps Engineer',
          company: 'Thoughtworks',
          location: 'Bengaluru, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: 'Senior',
          status: 'PUBLISHED',
          description: '<p>Senior DevOps role for reclassification test.</p>',
          primaryCategory: 'devops-sre',
          primarySpecialization: 'devops-engineering',
          secondarySpecializations: ['platform-engineering'],
          confidence: 0.85,
          classificationOutcome: 'AUTO_CLASSIFIED',
          careerDirection: 'devops-engineer',
          careerDirectionMatchScore: 0.85,
          skills: ['Kubernetes', 'Docker'],
        },
      });

      // Updated feed gives vague intern description -> LOW_CONFIDENCE
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-reclass-target',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Engineering Intern',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>General intern supporting technical team.</p>',
            applyUrl: 'https://careers.thoughtworks.com/reclass',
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

      const result = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(result.success, true);
      assert.ok(result.closedCount >= 1, 'At least 1 job closed');

      const dbRecord = await db.job.findUnique({ where: { id: activeJob.id } });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.status, 'CLOSED');
      assert.strictEqual(dbRecord.publishedAt, null);
      assert.strictEqual(dbRecord.primaryCategory, null);
      assert.strictEqual(dbRecord.primarySpecialization, null);
      assert.deepStrictEqual(dbRecord.secondarySpecializations, []);
      assert.strictEqual(dbRecord.classificationOutcome, 'LOW_CONFIDENCE');
      assert.strictEqual(dbRecord.careerDirection, null);
      assert.strictEqual(dbRecord.careerDirectionMatchScore, null);
    });

    // ========================================================================
    // Section 6: Duplicate-Key Race Recovery (Item E)
    // ========================================================================
    console.log('\n--- Section 6: Duplicate-Key Race Recovery (Item E) ---');

    await it('6.1 Recovers from concurrent duplicate-key collision and updates winner record', async () => {
      let collisionTriggered = false;
      const originalCreate = db.job.create;

      (db.job as any).create = async (args: any) => {
        if (!collisionTriggered && args.data.externalId === 'ext-race-target-db') {
          collisionTriggered = true;
          // Simulate concurrent process inserting the same job in MongoDB first
          await (originalCreate as any).call(db.job, {
            data: {
              source: args.data.source,
              externalId: args.data.externalId,
              sourceBoardToken: args.data.sourceBoardToken,
              title: args.data.title,
              company: args.data.company,
              location: args.data.location,
              workMode: args.data.workMode,
              employmentType: args.data.employmentType,
              experienceLevel: args.data.experienceLevel,
              status: 'PUBLISHED',
              description: '<p>Concurrent insert description.</p>',
              skills: ['AWS'],
            },
          });

          // Throw Prisma unique collision error P2002
          const p2002Err: any = new Error('Unique constraint failed on the fields: (`source`,`externalId`)');
          p2002Err.code = 'P2002';
          throw p2002Err;
        }
        return (originalCreate as any).call(db.job, args);
      };

      try {
        (JobIngestionService as any).greenhouse = {
          fetchJobsForEmployer: async () => [
            {
              externalId: 'ext-race-target-db',
              source: 'GREENHOUSE',
              sourceBoardToken: 'thoughtworks',
              companyName: 'Thoughtworks',
              title: 'Senior DevOps Engineer',
              locationRaw: 'Bengaluru, India',
              descriptionRaw: '<p>Kubernetes, Terraform, AWS, Docker infrastructure.</p>',
              applyUrl: 'https://careers.thoughtworks.com/race-db',
              postedAt: new Date('2026-11-20'),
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

        const result = await JobIngestionService.syncEmployer('thoughtworks');
        assert.strictEqual(result.success, true);
        assert.strictEqual(result.updatedCount, 1);
        assert.strictEqual(result.telemetry?.outcomes.raceCollisionRecoveries, 1);

        const allWithExtId = await db.job.findMany({
          where: { source: 'GREENHOUSE', externalId: 'ext-race-target-db' },
        });
        assert.strictEqual(allWithExtId.length, 1, 'Exactly one winner record must exist');

        const winner = allWithExtId[0];
        assert.strictEqual(winner.primaryCategory, 'devops-sre');
        assert.strictEqual(winner.primarySpecialization, 'devops-engineering');
        assert.strictEqual(winner.classificationOutcome, 'AUTO_CLASSIFIED');
      } finally {
        db.job.create = originalCreate;
      }
    });

    // ========================================================================
    // Section 7: Candidate Search Visibility (Item F)
    // ========================================================================
    console.log('\n--- Section 7: Candidate Search Visibility (Item F) ---');

    let searchAutoJobId = '';
    let searchReviewJobId = '';

    await it('7.0 Setup: seeds dedicated PUBLISHED jobs for candidate search verification', async () => {
      const autoJob = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          externalId: 'ext-search-auto-1',
          sourceBoardToken: 'thoughtworks',
          title: 'Senior Frontend React Developer',
          company: 'Thoughtworks',
          location: 'Bengaluru, Karnataka, India',
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'India',
          isRemoteIndia: false,
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: 'Senior',
          status: 'PUBLISHED',
          primaryCategory: 'software-development',
          primarySpecialization: 'frontend-development',
          secondarySpecializations: ['fullstack-development'],
          confidence: 0.90,
          classificationOutcome: 'AUTO_CLASSIFIED',
          skills: ['React', 'TypeScript'],
          description: '<p>Frontend role for search testing.</p>',
          jobVerified: true,
          companyVerified: true,
        },
      });
      searchAutoJobId = autoJob.id;

      const reviewJob = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          externalId: 'ext-search-review-1',
          sourceBoardToken: 'thoughtworks',
          title: 'Cloud Infrastructure Associate',
          company: 'Thoughtworks',
          location: 'Bengaluru, Karnataka, India',
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: 'Mid',
          status: 'PUBLISHED',
          primaryCategory: 'cloud-computing',
          primarySpecialization: 'cloud-infrastructure',
          secondarySpecializations: [],
          confidence: 0.62,
          classificationOutcome: 'NEEDS_HUMAN_REVIEW',
          skills: ['AWS', 'Kubernetes'],
          description: '<p>Cloud infrastructure associate role for search testing.</p>',
          jobVerified: true,
          companyVerified: true,
        },
      });
      searchReviewJobId = reviewJob.id;

      assert.ok(searchAutoJobId);
      assert.ok(searchReviewJobId);
    });

    await it('7.1 Published AUTO_CLASSIFIED jobs appear in matching taxonomy searches', async () => {
      const searchCat = await JobSearchService.searchJobs({
        category: 'software-development',
      });
      assert.ok(searchCat.total >= 1);
      assert.ok(searchCat.items.some((j) => j.primaryCategory === 'software-development'));

      const searchSpec = await JobSearchService.searchJobs({
        category: 'software-development',
        specialization: 'frontend-development',
      });
      assert.ok(searchSpec.total >= 1);
      assert.ok(searchSpec.items.some((j) => j.primarySpecialization === 'frontend-development'));
    });

    await it('7.2 Published NEEDS_HUMAN_REVIEW jobs appear in general keyword search but are excluded by taxonomy filters', async () => {
      // 1. General search by keyword finds it
      const generalSearch = await JobSearchService.searchJobs({
        query: 'Cloud Infrastructure Associate',
      });
      const foundGeneral = generalSearch.items.some((j) => j.id === searchReviewJobId);
      assert.strictEqual(foundGeneral, true);

      // 2. Taxonomy filtered search strictly excludes it
      const taxSearch = await JobSearchService.searchJobs({
        category: 'cloud-computing',
        specialization: 'cloud-infrastructure',
      });
      const foundTax = taxSearch.items.some((j) => j.id === searchReviewJobId);
      assert.strictEqual(foundTax, false);
    });

    await it('7.3 PENDING_REVIEW and CLOSED jobs are excluded from all candidate searches', async () => {
      const allResults = await JobSearchService.searchJobs({ limit: 50 });
      for (const item of allResults.items) {
        assert.notStrictEqual(item.status, 'PENDING_REVIEW');
        assert.notStrictEqual(item.status, 'CLOSED');
      }
    });

    await it('7.4 Specialization-only filtering works without category parameter', async () => {
      const searchSpecOnly = await JobSearchService.searchJobs({
        specialization: 'frontend-development',
      });
      assert.ok(searchSpecOnly.total >= 1);
      assert.ok(searchSpecOnly.items.every((j) => j.primarySpecialization === 'frontend-development'));
    });

    await it('7.5 Category + Specialization filtering enforces category ownership', async () => {
      await assert.rejects(
        () =>
          JobSearchService.searchJobs({
            category: 'ai-machine-learning',
            specialization: 'frontend-development',
          }),
        /belongs to category "software-development", but category filter is set to "ai-machine-learning"/i
      );
    });

    // ========================================================================
    // Section 8: DIRECT Job Isolation (Item G)
    // ========================================================================
    console.log('\n--- Section 8: DIRECT Job Isolation (Item G) ---');

    let directJobId: string = '';

    await it('8.1 Ingestion never selects, modifies, or closes recruiter DIRECT jobs', async () => {
      const directJob = await db.job.create({
        data: {
          source: 'DIRECT',
          title: 'Direct Staff React Engineer',
          company: 'Acme Direct',
          location: 'Bengaluru, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: 'Staff',
          status: 'PUBLISHED',
          description: '<p>Direct recruiter posted job description.</p>',
          primaryCategory: 'software-development',
          primarySpecialization: 'frontend-development',
          confidence: 0.95,
          classificationOutcome: 'AUTO_CLASSIFIED',
          skills: ['React'],
        },
      });
      directJobId = directJob.id;

      // Ingest Thoughtworks and CRED feeds
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [],
        getLastFetchMetrics: () => ({ pagesFetched: 1, paginationCompleted: true, paginationFailed: false, retryCount: 0, rateLimitEvents: 0 }),
      };

      await JobIngestionService.syncEmployer('thoughtworks');

      // Assert DIRECT job was completely untouched
      const afterSync = await db.job.findUnique({ where: { id: directJobId } });
      assert.ok(afterSync);
      assert.strictEqual(afterSync.source, 'DIRECT');
      assert.strictEqual(afterSync.status, 'PUBLISHED');
      assert.strictEqual(afterSync.consecutiveMissingSyncs, 0);
      assert.strictEqual(afterSync.primarySpecialization, 'frontend-development');
    });

    // ========================================================================
    // Section 9: Feed Reconciliation Safeguards (Item H)
    // ========================================================================
    console.log('\n--- Section 9: Feed Reconciliation Safeguards (Item H) ---');

    let reconcilTargetId: string = '';

    await it('9.1 Successful feed sync updates existing active jobs (consecutiveMissingSyncs: 0)', async () => {
      const activeJob = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          externalId: 'ext-reconcil-test-1',
          title: 'Senior Java Backend Engineer',
          company: 'Thoughtworks',
          location: 'Bengaluru, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: 'Senior',
          status: 'PUBLISHED',
          description: '<p>Java backend engineer role for reconciliation test.</p>',
          consecutiveMissingSyncs: 1,
          skills: ['Java', 'Spring Boot'],
        },
      });
      reconcilTargetId = activeJob.id;

      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-reconcil-test-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior Java Backend Engineer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>Spring Boot and Java microservices.</p>',
            applyUrl: 'https://careers.thoughtworks.com/java',
            postedAt: new Date('2026-11-20'),
          },
        ],
        getLastFetchMetrics: () => ({ pagesFetched: 1, paginationCompleted: true, paginationFailed: false, retryCount: 0, rateLimitEvents: 0 }),
      };

      const res = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.updatedCount, 1);

      const dbRecord = await db.job.findUnique({ where: { id: reconcilTargetId } });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.consecutiveMissingSyncs, 0, 'Observed job missing count must reset to 0');
    });

    await it('9.2 Missing 1 sync marks job stale (consecutiveMissingSyncs: 1, remains PUBLISHED)', async () => {
      // Feed returns a different job, omitting ext-reconcil-test-1
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-other-job',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior Python Engineer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>Python and Django backend developer.</p>',
            applyUrl: 'https://careers.thoughtworks.com/py',
            postedAt: new Date('2026-11-20'),
          },
        ],
        getLastFetchMetrics: () => ({ pagesFetched: 1, paginationCompleted: true, paginationFailed: false, retryCount: 0, rateLimitEvents: 0 }),
      };

      const res = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.staleCount, 1);

      const dbRecord = await db.job.findUnique({ where: { id: reconcilTargetId } });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.consecutiveMissingSyncs, 1);
      assert.strictEqual(dbRecord.status, 'PUBLISHED', 'Job must remain PUBLISHED on 1st miss');
    });

    await it('9.3 Missing 2nd consecutive sync closes job (status: CLOSED, consecutiveMissingSyncs: 2)', async () => {
      // Feed still omits ext-reconcil-test-1
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-other-job',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior Python Engineer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>Python and Django backend developer.</p>',
            applyUrl: 'https://careers.thoughtworks.com/py',
            postedAt: new Date('2026-11-20'),
          },
        ],
        getLastFetchMetrics: () => ({ pagesFetched: 1, paginationCompleted: true, paginationFailed: false, retryCount: 0, rateLimitEvents: 0 }),
      };

      const res = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.closedCount, 1);

      const dbRecord = await db.job.findUnique({ where: { id: reconcilTargetId } });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.status, 'CLOSED');
      assert.strictEqual(dbRecord.consecutiveMissingSyncs, 2);
    });

    await it('9.4 Failed feed skips reconciliation; active jobs in MongoDB are preserved', async () => {
      const activeJob = await db.job.create({
        data: {
          source: 'GREENHOUSE',
          sourceBoardToken: 'thoughtworks',
          externalId: 'ext-preserve-fail-feed',
          title: 'Cloud Security Architect',
          company: 'Thoughtworks',
          location: 'Bengaluru, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: 'Senior',
          status: 'PUBLISHED',
          description: '<p>Cloud security architect role for fail-feed test.</p>',
          consecutiveMissingSyncs: 0,
          skills: ['Security'],
        },
      });

      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => {
          throw new Error('ATS Greenhouse 500 Internal Server Error');
        },
        getLastFetchMetrics: () => ({ pagesFetched: 0, paginationCompleted: false, paginationFailed: false, retryCount: 3, rateLimitEvents: 0 }),
      };

      const res = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(res.success, false);

      const dbRecord = await db.job.findUnique({ where: { id: activeJob.id } });
      assert.ok(dbRecord);
      assert.strictEqual(dbRecord.status, 'PUBLISHED', 'Failed feed must never close or alter active jobs');
      assert.strictEqual(dbRecord.consecutiveMissingSyncs, 0);
    });

    await it('9.5 Empty feed with existing active DB jobs skips reconciliation to prevent mass closure', async () => {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [],
        getLastFetchMetrics: () => ({ pagesFetched: 1, paginationCompleted: true, paginationFailed: false, retryCount: 0, rateLimitEvents: 0 }),
      };

      const res = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.totalFetched, 0);
      assert.strictEqual(res.closedCount, 0);
      assert.strictEqual(res.staleCount, 0);
    });

    // ========================================================================
    // Section 10: Telemetry with Real Database Operations (Item I)
    // ========================================================================
    console.log('\n--- Section 10: Telemetry with Real Database Operations (Item I) ---');

    await it('10.1 Ingestion produces full 5-dimension telemetry attached to sync result', async () => {
      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-tel-db-1',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior Frontend React Developer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>React, Next.js, TypeScript.</p>',
            applyUrl: 'https://careers.thoughtworks.com/tel-1',
            postedAt: new Date('2026-11-20'),
          },
        ],
        getLastFetchMetrics: () => ({ pagesFetched: 1, paginationCompleted: true, paginationFailed: false, retryCount: 0, rateLimitEvents: 0 }),
      };

      const res = await JobIngestionService.syncEmployer('thoughtworks');
      assert.strictEqual(res.success, true);
      assert.ok(res.telemetry);

      const tel = res.telemetry!;
      assert.strictEqual(tel.employer.employerId, 'thoughtworks');
      assert.strictEqual(tel.fetch.success, true);
      assert.strictEqual(tel.fetch.totalFetched, 1);
      assert.strictEqual(tel.stageA.totalEvaluated, 1);
      assert.strictEqual(tel.stageA.eligibleCount, 1);
      assert.strictEqual(tel.stageB.totalEvaluated, 1);
      assert.strictEqual(tel.stageB.autoClassifiedCount, 1);
      assert.strictEqual(tel.outcomes.addedCount, 1);
    });

    await it('10.2 Per-employer telemetry isolation: separate employer syncs do not leak counts', async () => {
      IngestionTelemetryService.clearHistory();

      (JobIngestionService as any).greenhouse = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-tel-tw-iso',
            source: 'GREENHOUSE',
            sourceBoardToken: 'thoughtworks',
            companyName: 'Thoughtworks',
            title: 'Senior Frontend Developer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>React, TypeScript.</p>',
            applyUrl: 'https://careers.thoughtworks.com/iso-tw',
            postedAt: new Date(),
          },
        ],
        getLastFetchMetrics: () => ({ pagesFetched: 1, paginationCompleted: true, paginationFailed: false, retryCount: 0, rateLimitEvents: 0 }),
      };

      (JobIngestionService as any).lever = {
        fetchJobsForEmployer: async () => [
          {
            externalId: 'ext-tel-cred-iso-1',
            source: 'LEVER',
            sourceBoardToken: 'cred',
            companyName: 'CRED',
            title: 'Backend Engineer (Go)',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>Go distributed microservices.</p>',
            applyUrl: 'https://jobs.lever.co/cred/iso-1',
            postedAt: new Date(),
          },
          {
            externalId: 'ext-tel-cred-iso-2',
            source: 'LEVER',
            sourceBoardToken: 'cred',
            companyName: 'CRED',
            title: 'Staff Data Engineer',
            locationRaw: 'Bengaluru, India',
            descriptionRaw: '<p>PySpark, Kafka, Snowflake ETL pipelines.</p>',
            applyUrl: 'https://jobs.lever.co/cred/iso-2',
            postedAt: new Date(),
          },
        ],
        getLastFetchMetrics: () => ({ pagesFetched: 2, paginationCompleted: true, paginationFailed: false, retryCount: 1, rateLimitEvents: 0 }),
      };

      const resTW = await JobIngestionService.syncEmployer('thoughtworks');
      const resCRED = await JobIngestionService.syncEmployer('cred');

      assert.strictEqual(resTW.telemetry?.employer.employerId, 'thoughtworks');
      assert.strictEqual(resTW.telemetry?.fetch.totalFetched, 1);
      assert.strictEqual(resTW.telemetry?.fetch.pagination.pagesFetched, 1);

      assert.strictEqual(resCRED.telemetry?.employer.employerId, 'cred');
      assert.strictEqual(resCRED.telemetry?.fetch.totalFetched, 2);
      assert.strictEqual(resCRED.telemetry?.fetch.pagination.pagesFetched, 2);

      const latestTW = IngestionTelemetryService.getLatestForEmployer('thoughtworks');
      const latestCRED = IngestionTelemetryService.getLatestForEmployer('cred');

      assert.strictEqual(latestTW?.employer.employerId, 'thoughtworks');
      assert.strictEqual(latestTW?.fetch.totalFetched, 1);

      assert.strictEqual(latestCRED?.employer.employerId, 'cred');
      assert.strictEqual(latestCRED?.fetch.totalFetched, 2);
    });

  } finally {
    // ========================================================================
    // Teardown & Lifecycle Cleanup
    // ========================================================================
    console.log('\n--- Section 11: Teardown & Lifecycle Cleanup ---');

    (JobIngestionService as any).greenhouse = originalGreenhouse;
    (JobIngestionService as any).lever = originalLever;

    // 1. Delete all test documents using native Prisma
    try {
      console.log('  Deleting test documents via native Prisma...');
      const delJobs = await db.job.deleteMany({});
      const delAudit = await db.auditLog.deleteMany({});
      console.log(`  ✓ Deleted ${delJobs.count} job records and ${delAudit.count} audit log records.`);

      // Verify zero documents remain
      const remainingJobs = await db.job.count();
      const remainingAudit = await db.auditLog.count();
      assert.strictEqual(remainingJobs, 0, 'Zero residual jobs must remain');
      assert.strictEqual(remainingAudit, 0, 'Zero residual audit logs must remain');
      console.log('  ✓ Verified 0 residual documents remain in test_isolated.');
    } catch (cleanErr: any) {
      console.error('  ⚠️  Error during Prisma document cleanup:', cleanErr.message);
    }

    // 2. Disconnect Prisma Client
    try {
      await db.$disconnect();
      console.log('  ✓ Prisma Client disconnected.');
    } catch {}

    // 3. Terminate temporary mongod process on port 27018
    if (mongodProc && mongodProc.pid) {
      const pid = mongodProc.pid;
      console.log(`  Stopping temporary mongod process (PID: ${pid})...`);
      try {
        mongodProc.kill('SIGTERM');
      } catch {}

      let stopped = false;
      for (let i = 0; i < 30; i++) {
        if (!(await probeSocket('127.0.0.1', TEST_PORT, 200))) {
          stopped = true;
          break;
        }
        await sleep(200);
      }

      if (stopped) {
        console.log(`  ✓ Temporary mongod process (PID: ${pid}) terminated cleanly.`);
      } else {
        console.error(`  ⚠️  Process ${pid} did not terminate within timeout; sending SIGKILL...`);
        try {
          mongodProc.kill('SIGKILL');
        } catch {}
      }
    }

    // 4. Confirm port 27018 is free
    const isPortStillOccupied = await probeSocket('127.0.0.1', TEST_PORT, 500);
    assert.strictEqual(isPortStillOccupied, false, `Port ${TEST_PORT} must be free after cleanup`);
    console.log(`  ✓ Port ${TEST_PORT} verified completely free.`);

    // 5. Remove temporary storage directory
    if (fs.existsSync(tempDbDir)) {
      console.log(`  Removing temporary storage directory: ${tempDbDir}...`);
      try {
        fs.rmSync(tempDbDir, { recursive: true, force: true });
        const exists = fs.existsSync(tempDbDir);
        assert.strictEqual(exists, false, 'Temporary directory must be completely removed');
        console.log('  ✓ Temporary storage directory successfully removed.');
      } catch (rmErr: any) {
        console.error('  ❌ FAILED to remove temporary directory:', rmErr.message);
      }
    }

    // 6. Restore original environment variables
    if (originalNodeEnv !== undefined) (process.env as any).NODE_ENV = originalNodeEnv;
    else delete (process.env as any).NODE_ENV;

    if (originalAppEnv !== undefined) (process.env as any).APP_ENV = originalAppEnv;
    else delete (process.env as any).APP_ENV;

    if (originalTestDbUrl !== undefined) process.env.TEST_DATABASE_URL = originalTestDbUrl;
    else delete process.env.TEST_DATABASE_URL;

    if (originalDbUrl !== undefined) process.env.DATABASE_URL = originalDbUrl;
    else delete process.env.DATABASE_URL;
  }

  // ========================================================================
  // Summary
  // ========================================================================
  console.log('\n======================================================================');
  console.log(`Sub-Gate 3E Integration Suite Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
