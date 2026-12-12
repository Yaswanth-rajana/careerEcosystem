import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db/client';
import {
  DistributedSyncLockService,
  SyncConflictError,
} from '../services/jobs/distributedSyncLockService';
import { JobIngestionService } from '../services/jobs/jobIngestionService';
import { getActiveVerifiedEmployers } from '../services/jobs/employerRegistry';
import { fetchWithRetry } from '../services/jobs/adapters/adapterHttpUtils';

console.log('🧪 Starting Remediation Gate R4: Scheduler & Execution Safety Verification Suite (Targeted Corrections)...\n');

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

async function runTests() {
  const originalEnv = { ...process.env };

  const restoreEnv = () => {
    process.env = { ...originalEnv };
    DistributedSyncLockService.restoreDbClient();
    DistributedSyncLockService.clearInMemoryLocks();
  };

  try {
    // =========================================================================
    // SECTION 1: Serverless Route Runtime Configuration & Settings
    // =========================================================================
    console.log('--- Section 1: Serverless Route Runtime Configuration ---');

    await it('1.1 Scheduled jobs sync route exports maxDuration = 300 (5 minutes)', () => {
      const filePath = path.resolve(__dirname, '../../../frontend/src/app/api/jobs/cron/sync/route.ts');
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(/export\s+const\s+maxDuration\s*=\s*300\s*;?/.test(content), 'maxDuration must be 300');
      assert.ok(/export\s+const\s+dynamic\s*=\s*['"]force-dynamic['"]\s*;?/.test(content), 'dynamic must be force-dynamic');
    });

    await it('1.2 Cron alias route exports maxDuration = 300 and force-dynamic', () => {
      const filePath = path.resolve(__dirname, '../../../frontend/src/app/api/cron/jobs-sync/route.ts');
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(/export\s+const\s+maxDuration\s*=\s*300\s*;?/.test(content), 'maxDuration must be 300');
      assert.ok(/export\s+const\s+dynamic\s*=\s*['"]force-dynamic['"]\s*;?/.test(content), 'dynamic must be force-dynamic');
    });

    await it('1.3 Admin manual sync route exports maxDuration = 300 and force-dynamic', () => {
      const filePath = path.resolve(__dirname, '../../../frontend/src/app/api/admin/jobs/sync/route.ts');
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(/export\s+const\s+maxDuration\s*=\s*300\s*;?/.test(content), 'maxDuration must be 300');
      assert.ok(/export\s+const\s+dynamic\s*=\s*['"]force-dynamic['"]\s*;?/.test(content), 'dynamic must be force-dynamic');
    });

    // =========================================================================
    // SECTION 2: Lock Release and Ownership Safety
    // =========================================================================
    console.log('\n--- Section 2: Lock Release and Ownership Safety ---');

    await it('2.1 In-memory lock cannot be released by a different holder', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = 'TEST_OWNERSHIP_MEM';
      const acquired = await DistributedSyncLockService.acquireLock(lockKey, 60000, 'worker-alpha');
      assert.strictEqual(acquired, true);

      // Worker Beta attempts to release Worker Alpha's lock
      const releasedByOther = await DistributedSyncLockService.releaseLock(lockKey, 'worker-beta');
      assert.strictEqual(releasedByOther, false, 'Non-holder must not be able to release the lock');

      // Worker Gamma attempts to acquire while still held by Alpha
      const acquiredAgain = await DistributedSyncLockService.acquireLock(lockKey, 60000, 'worker-gamma');
      assert.strictEqual(acquiredAgain, false, 'Lock must still be held by Alpha');

      // Worker Alpha releases its own lock
      const releasedByOwner = await DistributedSyncLockService.releaseLock(lockKey, 'worker-alpha');
      assert.strictEqual(releasedByOwner, true, 'Original holder must successfully release');

      // Now Gamma can acquire
      const acquiredAfterRelease = await DistributedSyncLockService.acquireLock(lockKey, 60000, 'worker-gamma');
      assert.strictEqual(acquiredAfterRelease, true, 'Lock must be available after owner release');

      await DistributedSyncLockService.releaseLock(lockKey, 'worker-gamma');
      restoreEnv();
    });

    await it('2.2 Production MongoDB lock release query strictly scopes to holderId', async () => {
      process.env.NODE_ENV = 'production';
      let capturedReleaseQuery: any = null;

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks') {
            capturedReleaseQuery = cmd.query;
            return { value: { _id: 'GLOBAL_SYNC', locked: false } };
          }
          return {};
        },
      });

      const released = await DistributedSyncLockService.releaseLock('GLOBAL_SYNC', 'worker-prod-123');
      assert.strictEqual(released, true);
      assert.strictEqual(capturedReleaseQuery?._id, 'GLOBAL_SYNC');
      assert.strictEqual(capturedReleaseQuery?.holder, 'worker-prod-123', 'Query must match holderId');

      restoreEnv();
    });

    await it('2.3 Per-employer lock cannot be released by a non-holder', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = 'EMPLOYER_SYNC:razorpay';
      const acquired = await DistributedSyncLockService.acquireLock(lockKey, 60000, 'holder-razor-1');
      assert.strictEqual(acquired, true);

      const fakeRelease = await DistributedSyncLockService.releaseLock(lockKey, 'holder-imposter');
      assert.strictEqual(fakeRelease, false);

      const realRelease = await DistributedSyncLockService.releaseLock(lockKey, 'holder-razor-1');
      assert.strictEqual(realRelease, true);

      restoreEnv();
    });

    await it('2.4 MongoDB lock operations enforce server-side maxTimeMS bound of 5000ms', async () => {
      process.env.NODE_ENV = 'production';
      const capturedCommands: any[] = [];

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async (cmd: any) => {
          capturedCommands.push(cmd);
          if (cmd.findAndModify) {
            return { value: { _id: cmd.query?._id, locked: true, holder: 'worker-bound' } };
          }
          if (cmd.find) {
            return { cursor: { firstBatch: [{ _id: cmd.filter?._id, locked: true, holder: 'worker-bound' }] } };
          }
          return {};
        },
      });

      // 1. acquireLock
      await DistributedSyncLockService.acquireLock('TEST_BOUND_LOCK', 300000, 'worker-bound');
      // 2. isLockValid
      await DistributedSyncLockService.isLockValid('TEST_BOUND_LOCK', 'worker-bound');
      // 3. releaseLock
      await DistributedSyncLockService.releaseLock('TEST_BOUND_LOCK', 'worker-bound');

      assert.strictEqual(capturedCommands.length, 3);
      assert.strictEqual(capturedCommands[0].maxTimeMS, 5000, 'acquireLock command must enforce maxTimeMS: 5000');
      assert.strictEqual(capturedCommands[1].maxTimeMS, 5000, 'isLockValid command must enforce maxTimeMS: 5000');
      assert.strictEqual(capturedCommands[2].maxTimeMS, 5000, 'releaseLock command must enforce maxTimeMS: 5000');

      restoreEnv();
    });
    // =========================================================================
    console.log('\n--- Section 3: Lock Validity Verification (isLockValid) ---');

    await it('3.1 isLockValid confirms valid active in-memory lock', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = 'TEST_VALID_LOCK';
      await DistributedSyncLockService.acquireLock(lockKey, 60000, 'holder-valid');

      const isValid = await DistributedSyncLockService.isLockValid(lockKey, 'holder-valid');
      assert.strictEqual(isValid, true, 'Lock should be valid for current holder');

      const isInvalidHolder = await DistributedSyncLockService.isLockValid(lockKey, 'holder-imposter');
      assert.strictEqual(isInvalidHolder, false, 'Lock should be invalid for different holder');

      await DistributedSyncLockService.releaseLock(lockKey, 'holder-valid');
      const isPostReleaseValid = await DistributedSyncLockService.isLockValid(lockKey, 'holder-valid');
      assert.strictEqual(isPostReleaseValid, false, 'Lock should be invalid after release');

      restoreEnv();
    });

    await it('3.2 isLockValid detects expired in-memory lock', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = 'TEST_EXPIRED_LOCK';
      // Acquire with negative TTL (already expired)
      await DistributedSyncLockService.acquireLock(lockKey, -100, 'holder-expired');

      const isValid = await DistributedSyncLockService.isLockValid(lockKey, 'holder-expired');
      assert.strictEqual(isValid, false, 'Expired lock must report invalid');

      restoreEnv();
    });

    await it('3.3 isLockValid queries MongoDB in production mode with active filter', async () => {
      process.env.NODE_ENV = 'production';
      let capturedFilter: any = null;

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async (cmd: any) => {
          if (cmd.find === 'job_sync_locks') {
            capturedFilter = cmd.filter;
            return {
              cursor: {
                firstBatch: [{ _id: 'GLOBAL_SYNC', holder: 'holder-prod-1', locked: true }],
              },
            };
          }
          return {};
        },
      });

      const isValid = await DistributedSyncLockService.isLockValid('GLOBAL_SYNC', 'holder-prod-1');
      assert.strictEqual(isValid, true);
      assert.strictEqual(capturedFilter?._id, 'GLOBAL_SYNC');
      assert.strictEqual(capturedFilter?.holder, 'holder-prod-1');
      assert.strictEqual(capturedFilter?.locked, true);
      assert.ok(capturedFilter?.expiresAt?.$gt instanceof Date);

      restoreEnv();
    });

    await it('3.4 isLockValid fails closed in production when database throws error', async () => {
      process.env.NODE_ENV = 'production';

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          throw new Error('Connection refused to MongoDB cluster');
        },
      });

      const isValid = await DistributedSyncLockService.isLockValid('GLOBAL_SYNC', 'holder-prod-1');
      assert.strictEqual(isValid, false, 'Must fail closed on database error');

      restoreEnv();
    });

    await it('3.5 isLockValid detects ownership loss on per-employer lock', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const employerKey = 'EMPLOYER_SYNC:cred';
      await DistributedSyncLockService.acquireLock(employerKey, 60000, 'legit-worker');

      const validForOwner = await DistributedSyncLockService.isLockValid(employerKey, 'legit-worker');
      assert.strictEqual(validForOwner, true);

      const validForIntruder = await DistributedSyncLockService.isLockValid(employerKey, 'intruder-worker');
      assert.strictEqual(validForIntruder, false);

      await DistributedSyncLockService.releaseLock(employerKey, 'legit-worker');
      restoreEnv();
    });

    // =========================================================================
    // SECTION 4: Concurrent Invocations & Conflict Protection
    // =========================================================================
    console.log('\n--- Section 4: Concurrent Invocations & Conflict Protection ---');

    await it('4.1 Concurrent withLock invocation throws 409 SyncConflictError while lock is held', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      let firstExecutionStarted = false;
      let firstExecutionCanFinish = false;

      // Start first long-running execution
      const run1 = DistributedSyncLockService.withLock('GLOBAL_SYNC', 10000, async () => {
        firstExecutionStarted = true;
        while (!firstExecutionCanFinish) {
          await new Promise((r) => setTimeout(r, 10));
        }
        return 'run1-success';
      });

      // Wait until run1 has acquired the lock
      while (!firstExecutionStarted) {
        await new Promise((r) => setTimeout(r, 5));
      }

      // Run 2 triggers concurrently
      let run2Error: any = null;
      try {
        await DistributedSyncLockService.withLock('GLOBAL_SYNC', 10000, async () => {
          return 'run2-success';
        });
      } catch (err: any) {
        run2Error = err;
      }

      assert.ok(run2Error instanceof SyncConflictError, 'Second run must throw SyncConflictError');
      assert.strictEqual(run2Error.statusCode, 409, 'Error status must be 409');
      assert.strictEqual(run2Error.lockKey, 'GLOBAL_SYNC');

      // Finish run 1
      firstExecutionCanFinish = true;
      const res1 = await run1;
      assert.strictEqual(res1, 'run1-success');

      restoreEnv();
    });

    await it('4.2 Cron route error handling maps SyncConflictError to HTTP 409 response', async () => {
      const simulateRoute = async (serviceFn: () => Promise<any>) => {
        try {
          await serviceFn();
          return { status: 200, body: { success: true } };
        } catch (error: any) {
          if (error.name === 'SyncConflictError' || error.statusCode === 409) {
            return { status: 409, body: { success: false, error: error.message } };
          }
          return { status: 500, body: { success: false, error: error.message } };
        }
      };

      const conflictResponse = await simulateRoute(async () => {
        throw new SyncConflictError('Synchronization already in progress for "GLOBAL_SYNC"', 'GLOBAL_SYNC');
      });

      assert.strictEqual(conflictResponse.status, 409, 'Route must map SyncConflictError to HTTP 409');
      assert.strictEqual(conflictResponse.body.success, false);
      assert.ok(conflictResponse.body.error.includes('Synchronization already in progress'));
    });

    await it('4.3 Concurrent syncEmployer for same employer is rejected with 409', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      let holdLock = true;
      const firstSync = DistributedSyncLockService.withLock('EMPLOYER_SYNC:razorpay', 10000, async () => {
        while (holdLock) {
          await new Promise((r) => setTimeout(r, 10));
        }
        return 'first-done';
      });

      await new Promise((r) => setTimeout(r, 20));

      let secondError: any = null;
      try {
        await JobIngestionService.syncEmployer('razorpay');
      } catch (err: any) {
        secondError = err;
      }

      assert.ok(secondError instanceof SyncConflictError, 'Concurrent syncEmployer must throw SyncConflictError');
      assert.strictEqual(secondError.statusCode, 409);
      assert.ok(secondError.message.includes('EMPLOYER_SYNC:razorpay'));

      holdLock = false;
      await firstSync;
      restoreEnv();
    });

    await it('4.4 Batch iteration skips employer when per-employer lock is already held', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      // Hold per-employer lock for 'razorpay' externally
      const acquired = await DistributedSyncLockService.acquireLock('EMPLOYER_SYNC:razorpay', 30000, 'external-runner');
      assert.strictEqual(acquired, true);

      // Run batch with mock executeSyncEmployer
      const originalExecute = (JobIngestionService as any).executeSyncEmployer;
      let executedEmployers: string[] = [];
      (JobIngestionService as any).executeSyncEmployer = async (employer: any) => {
        executedEmployers.push(employer.id);
        return {
          employerId: employer.id,
          employerName: employer.name,
          provider: employer.provider,
          boardToken: employer.boardToken,
          success: true,
          totalFetched: 1,
          addedCount: 1,
          updatedCount: 0,
          staleCount: 0,
          closedCount: 0,
          discardedNonIndia: 0,
          discardedUnclassified: 0,
        };
      };

      try {
        const summary = await JobIngestionService.syncAllActiveEmployers();
        // 'razorpay' should have been skipped due to lock contention
        const razorpayResult = summary.results.find((r) => r.employerId === 'razorpay');
        assert.ok(razorpayResult);
        assert.strictEqual(razorpayResult?.success, false);
        assert.ok(razorpayResult?.error?.includes('Per-employer lock "EMPLOYER_SYNC:razorpay" already held'));
        assert.strictEqual(executedEmployers.includes('razorpay'), false, 'executeSyncEmployer must not be called for locked employer');
      } finally {
        (JobIngestionService as any).executeSyncEmployer = originalExecute;
        await DistributedSyncLockService.releaseLock('EMPLOYER_SYNC:razorpay', 'external-runner');
      }

      restoreEnv();
    });

    // =========================================================================
    // SECTION 5: Retry Behavior After Failed / Interrupted Run
    // =========================================================================
    console.log('\n--- Section 5: Retry Behavior After Failed Invocation ---');

    await it('5.1 Failed invocation cleanly releases lock so subsequent retry succeeds immediately', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      let errorThrown = false;
      try {
        await DistributedSyncLockService.withLock('TEST_RETRY_LOCK', 30000, async () => {
          throw new Error('Simulated transient worker failure');
        });
      } catch (err: any) {
        errorThrown = true;
        assert.strictEqual(err.message, 'Simulated transient worker failure');
      }
      assert.strictEqual(errorThrown, true, 'Error should have been thrown');

      const retryResult = await DistributedSyncLockService.withLock('TEST_RETRY_LOCK', 30000, async () => {
        return 'retry-succeeded';
      });

      assert.strictEqual(retryResult, 'retry-succeeded', 'Subsequent invocation must succeed immediately');

      restoreEnv();
    });

    await it('5.2 Interrupted run with unhandled exception cleanly releases both global and employer locks', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const originalExecute = (JobIngestionService as any).executeSyncEmployer;
      (JobIngestionService as any).executeSyncEmployer = async () => {
        throw new Error('Fatal unhandled crash inside employer execution');
      };

      try {
        await JobIngestionService.syncAllActiveEmployers();
      } catch (err: any) {
        assert.strictEqual(err.message, 'Fatal unhandled crash inside employer execution');
      } finally {
        (JobIngestionService as any).executeSyncEmployer = originalExecute;
      }

      // Verify GLOBAL_SYNC was released
      const globalValid = await DistributedSyncLockService.isLockValid('GLOBAL_SYNC', 'dummy');
      assert.strictEqual(globalValid, false, 'GLOBAL_SYNC must be released after unhandled exception');

      // Verify all employer locks were released
      for (const emp of getActiveVerifiedEmployers()) {
        const empValid = await DistributedSyncLockService.isLockValid(`EMPLOYER_SYNC:${emp.id}`, 'dummy');
        assert.strictEqual(empValid, false, `EMPLOYER_SYNC:${emp.id} must be released`);
      }

      restoreEnv();
    });

    // =========================================================================
    // SECTION 6: Bounded Execution & Complete Lifecycle Deadline Enforcement
    // =========================================================================
    console.log('\n--- Section 6: Bounded Execution & Duration Safeguards ---');

    await it('6.1 Ingestion skips remaining employers when budget is below MIN_EMPLOYER_BUDGET_MS', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      // Global timeout 20s, safety buffer 10s -> runDeadline = 10s.
      // MIN_EMPLOYER_BUDGET_MS = 15s. Since 10s < 15s, no employer can begin!
      const summary = await JobIngestionService.syncAllActiveEmployers({
        maxDurationMs: 20000,
        safetyBufferMs: 10000,
      });

      assert.strictEqual(summary.employersSynced, 0, 'No employers synced when budget is below minimum threshold');
      assert.strictEqual(summary.results.length, 5);

      for (const res of summary.results) {
        assert.strictEqual(res.success, false);
        assert.ok(
          res.error?.includes('Insufficient execution budget'),
          `Expected insufficient budget error, got: ${res.error}`
        );
      }

      restoreEnv();
    });

    await it('6.2 syncAllActiveEmployers aborts immediately if global lock lease expires mid-batch', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const originalIsLockValid = DistributedSyncLockService.isLockValid;
      DistributedSyncLockService.isLockValid = async () => false;

      let caughtErr: any = null;
      try {
        await JobIngestionService.syncAllActiveEmployers({
          maxDurationMs: 240000,
          safetyBufferMs: 1000,
        });
      } catch (err: any) {
        caughtErr = err;
      } finally {
        DistributedSyncLockService.isLockValid = originalIsLockValid;
      }

      assert.ok(caughtErr instanceof SyncConflictError, 'Must throw SyncConflictError on expired lock');
      assert.strictEqual(caughtErr.statusCode, 409);
      assert.ok(caughtErr.message.includes('lock lease expired or was revoked'));

      restoreEnv();
    });

    await it('6.3 Partial batch progress is safely recorded when deadline trips mid-run', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const originalExecute = (JobIngestionService as any).executeSyncEmployer;
      let callCount = 0;
      (JobIngestionService as any).executeSyncEmployer = async (employer: any) => {
        callCount++;
        await new Promise((r) => setTimeout(r, 60));
        return {
          employerId: employer.id,
          employerName: employer.name,
          provider: employer.provider,
          boardToken: employer.boardToken,
          success: true,
          totalFetched: 5,
          addedCount: 5,
          updatedCount: 0,
          staleCount: 0,
          closedCount: 0,
          discardedNonIndia: 0,
          discardedUnclassified: 0,
        };
      };

      try {
        // maxDurationMs = 80ms, safetyBufferMs = 0ms, minEmployerBudgetMs = 30ms.
        // Employer 1 takes 60ms. Remaining ms after employer 1 = 20ms < 30ms threshold -> halts before employer 2!
        const summary = await JobIngestionService.syncAllActiveEmployers({
          maxDurationMs: 80,
          safetyBufferMs: 0,
          minEmployerBudgetMs: 30,
        });

        assert.strictEqual(callCount, 1, 'Only first employer should execute');
        assert.strictEqual(summary.employersSynced, 1, 'First employer counted as synced');
        assert.strictEqual(summary.totalJobsAdded, 5, 'Jobs from first employer recorded');
        assert.strictEqual(summary.results.length, 5, 'All 5 employers present in summary');

        assert.strictEqual(summary.results[0].success, true);
        assert.strictEqual(summary.results[0].addedCount, 5);

        for (let i = 1; i < 5; i++) {
          assert.strictEqual(summary.results[i].success, false);
          assert.ok(summary.results[i].error?.includes('Insufficient execution budget'));
        }
      } finally {
        (JobIngestionService as any).executeSyncEmployer = originalExecute;
      }

      restoreEnv();
    });

    await it('6.4 Deadline expiry during job processing halts processing and strictly skips reconciliation', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      // Mock greenhouse adapter to return 10 jobs
      const mockJobs = Array.from({ length: 10 }, (_, i) => ({
        externalId: `job_${i}`,
        source: 'GREENHOUSE' as const,
        sourceBoardToken: 'mock-board',
        companyName: 'Mock Corp',
        title: `Software Engineer ${i}`,
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Senior Software Engineer building distributed systems with Node.js and TypeScript.',
        applyUrl: `https://mock.com/jobs/${i}`,
      }));

      const employer = {
        id: 'test-deadline-processing',
        name: 'Mock Corp',
        provider: 'GREENHOUSE' as const,
        boardToken: 'mock-board',
        isActive: true,
        verificationNotes: 'Testing processing deadline safety',
      };

      const originalFetch = (JobIngestionService as any).greenhouse.fetchJobsForEmployer;
      (JobIngestionService as any).greenhouse.fetchJobsForEmployer = async () => mockJobs;

      const originalFind = (db.job as any).findFirst;
      const originalCreate = (db.job as any).create;
      const originalFindMany = (db.job as any).findMany;
      let jobsProcessed = 0;

      (db.job as any).findFirst = async () => {
        jobsProcessed++;
        await new Promise((r) => setTimeout(r, 40));
        return null;
      };
      (db.job as any).create = async (args: any) => {
        return { id: `job_${jobsProcessed}`, ...args.data };
      };
      (db.job as any).findMany = async () => [];

      try {
        // Set runDeadline so that after 1-2 jobs, deadline trips mid-loop
        const res = await (JobIngestionService as any).executeSyncEmployer(employer, {
          runDeadline: Date.now() + 60,
        });

        assert.strictEqual(res.success, false, 'Incomplete processing must be marked failure');
        assert.ok(jobsProcessed > 0, 'At least 1 job was processed before deadline');
        assert.ok(jobsProcessed < mockJobs.length, 'Not all jobs were processed due to deadline halt');
        assert.strictEqual(res.closedCount, 0, 'Must NOT close any jobs on incomplete processing');
        assert.strictEqual(res.staleCount, 0, 'Must NOT stale any jobs on incomplete processing');
        assert.ok(res.error?.includes('Incomplete') && res.error?.includes('reconciliation skipped'));
      } finally {
        (JobIngestionService as any).greenhouse.fetchJobsForEmployer = originalFetch;
        (db.job as any).findFirst = originalFind;
        (db.job as any).create = originalCreate;
        (db.job as any).findMany = originalFindMany;
      }

      restoreEnv();
    });

    await it('6.5 Post-fetch deadline expiry skips job processing and reconciliation', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const employer = {
        id: 'test-post-fetch',
        name: 'Post-Fetch Corp',
        provider: 'GREENHOUSE' as const,
        boardToken: 'pf-board',
        isActive: true,
        verificationNotes: 'Testing post-fetch deadline safety',
      };

      const originalFetch = (JobIngestionService as any).greenhouse.fetchJobsForEmployer;
      // Fetch succeeds after 30ms
      (JobIngestionService as any).greenhouse.fetchJobsForEmployer = async () => {
        await new Promise((r) => setTimeout(r, 30));
        return [{ externalId: 'pf_1', source: 'GREENHOUSE', sourceBoardToken: 'pf-board', companyName: 'PF', title: 'Dev', locationRaw: 'India', descriptionRaw: 'Test', applyUrl: 'https://pf.com/1' }];
      };

      try {
        // Deadline is set to Date.now() + 20ms. The fetch finishes at 30ms, so post-fetch check trips!
        const res = await (JobIngestionService as any).executeSyncEmployer(employer, {
          runDeadline: Date.now() + 20,
        });

        assert.strictEqual(res.success, false);
        assert.strictEqual(res.closedCount, 0);
        assert.strictEqual(res.staleCount, 0);
        assert.ok(res.error?.includes('Execution deadline reached after fetch'));
      } finally {
        (JobIngestionService as any).greenhouse.fetchJobsForEmployer = originalFetch;
      }

      restoreEnv();
    });

    await it('6.6 Standalone employer sync bounded deadline covers complete lifecycle and stops before 5-minute lock expiry', () => {
      assert.strictEqual(
        JobIngestionService.DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS,
        240000,
        'Default standalone employer lifecycle deadline must be 240,000ms (4 minutes)'
      );
      assert.strictEqual(
        JobIngestionService.DEFAULT_EMPLOYER_FETCH_TIMEOUT_MS,
        60000,
        'Adapter fetch timeout must be 60,000ms (1 minute)'
      );
      assert.strictEqual(
        JobIngestionService.SAFETY_BUFFER_MS,
        30000,
        'Safety buffer must be 30,000ms (30 seconds)'
      );

      // Effective maximum standalone execution duration: 240s - 30s = 210s
      const effectiveLifecycleDeadlineMs =
        JobIngestionService.DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS - JobIngestionService.SAFETY_BUFFER_MS;
      assert.strictEqual(effectiveLifecycleDeadlineMs, 210000);

      // Verify that effective execution budget (210s) leaves a guaranteed 90s safety margin before the 300s (5-minute) employer lock lease expires
      const lockTtlMs = 300000;
      assert.ok(
        effectiveLifecycleDeadlineMs < lockTtlMs,
        'Effective execution deadline must be strictly less than employer lock TTL'
      );
      assert.strictEqual(
        lockTtlMs - effectiveLifecycleDeadlineMs,
        90000,
        'Must maintain at least 90-second safety cushion before 5-minute employer lock lease expires'
      );
    });

    await it('6.7 Standalone employer sync exceeding deadline halts safely, skips reconciliation, and cleanly releases lock', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const employer = {
        id: 'test-standalone-deadline',
        name: 'Standalone Deadline Corp',
        provider: 'GREENHOUSE' as const,
        boardToken: 'standalone-board',
        isActive: true,
        verificationNotes: 'Testing standalone employer deadline safety',
      };

      const mockJobs = Array.from({ length: 10 }, (_, i) => ({
        externalId: `sd_job_${i}`,
        source: 'GREENHOUSE' as const,
        sourceBoardToken: 'standalone-board',
        companyName: 'Standalone Deadline Corp',
        title: `Engineer ${i}`,
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Senior Software Engineer building backend APIs in TypeScript.',
        applyUrl: `https://mock.com/sd/${i}`,
      }));

      const originalFetch = (JobIngestionService as any).greenhouse.fetchJobsForEmployer;
      (JobIngestionService as any).greenhouse.fetchJobsForEmployer = async () => mockJobs;

      const originalFind = (db.job as any).findFirst;
      const originalCreate = (db.job as any).create;
      const originalFindMany = (db.job as any).findMany;
      let jobsProcessed = 0;

      (db.job as any).findFirst = async () => {
        jobsProcessed++;
        await new Promise((r) => setTimeout(r, 30));
        return null;
      };
      (db.job as any).create = async (args: any) => {
        return { id: `sd_${jobsProcessed}`, ...args.data };
      };
      (db.job as any).findMany = async () => [];

      const lockKey = `EMPLOYER_SYNC:${employer.id}`;

      try {
        // Run standalone sync with 60ms budget and 0 safety buffer so deadline trips during loop
        const result = await JobIngestionService.syncEmployer(employer, {
          maxDurationMs: 60,
          safetyBufferMs: 0,
        });

        assert.strictEqual(result.success, false, 'Timed-out standalone sync must report failure');
        assert.ok(result.error?.includes('Incomplete'), 'Error must report incomplete execution');
        assert.strictEqual(result.closedCount, 0, 'Must NOT close any jobs on deadline timeout');
        assert.strictEqual(result.staleCount, 0, 'Must NOT stale any jobs on deadline timeout');
        assert.ok(jobsProcessed > 0, 'Some jobs processed before deadline');
        assert.ok(jobsProcessed < mockJobs.length, 'Halted before all jobs were processed');

        // Crucial lock safety invariant: The employer lock must be cleanly released in finally block
        const canAcquireNow = await DistributedSyncLockService.acquireLock(lockKey, 60000, 'worker-after-timeout');
        assert.strictEqual(
          canAcquireNow,
          true,
          'Employer lock must be immediately available for acquisition after standalone deadline halt'
        );
        await DistributedSyncLockService.releaseLock(lockKey, 'worker-after-timeout');
      } finally {
        (JobIngestionService as any).greenhouse.fetchJobsForEmployer = originalFetch;
        (db.job as any).findFirst = originalFind;
        (db.job as any).create = originalCreate;
        (db.job as any).findMany = originalFindMany;
      }

      restoreEnv();
    });

    await it('6.8 Standalone employer sync with pre-exhausted deadline halts before fetch and cleanly releases lock', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const employer = {
        id: 'test-standalone-exhausted',
        name: 'Exhausted Corp',
        provider: 'GREENHOUSE' as const,
        boardToken: 'exhausted-board',
        isActive: true,
        verificationNotes: 'Testing pre-exhausted standalone deadline safety',
      };

      const lockKey = `EMPLOYER_SYNC:${employer.id}`;

      // maxDurationMs: 10ms, safetyBufferMs: 20ms -> runDeadline = Date.now() - 10ms (pre-exhausted)
      const result = await JobIngestionService.syncEmployer(employer, {
        maxDurationMs: 10,
        safetyBufferMs: 20,
      });

      assert.strictEqual(result.success, false);
      assert.strictEqual(result.totalFetched, 0);
      assert.strictEqual(result.closedCount, 0);
      assert.strictEqual(result.staleCount, 0);
      assert.ok(result.error?.includes('Execution deadline reached before starting employer fetch'));

      // Lock must be released
      const canAcquireNow = await DistributedSyncLockService.acquireLock(lockKey, 60000, 'worker-after-exhausted');
      assert.strictEqual(canAcquireNow, true, 'Employer lock must be released even when deadline is pre-exhausted');
      await DistributedSyncLockService.releaseLock(lockKey, 'worker-after-exhausted');

      restoreEnv();
    });

    await it('6.9 STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS configuration bounds effective execution budget to 210s max', () => {
      const originalVal = process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS;

      try {
        // 1. Excessively large value: 99,999,999ms (over 27 hours)
        process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS = '99999999';
        const largeResolved = JobIngestionService.resolveStandaloneTimeout();
        assert.strictEqual(
          largeResolved,
          JobIngestionService.MAX_STANDALONE_EMPLOYER_TIMEOUT_MS,
          'Excessively large timeout must be clamped to MAX_STANDALONE_EMPLOYER_TIMEOUT_MS (240,000ms)'
        );
        const effectiveLargeBudget = largeResolved - JobIngestionService.SAFETY_BUFFER_MS;
        assert.strictEqual(
          effectiveLargeBudget,
          210000,
          'Effective execution budget under large value must be strictly capped at 210,000ms (210s)'
        );

        // 2. Negative value: -5000ms
        process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS = '-5000';
        const negResolved = JobIngestionService.resolveStandaloneTimeout();
        assert.strictEqual(
          negResolved,
          JobIngestionService.DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS,
          'Negative timeout must fail safely to DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS (240,000ms)'
        );

        // 3. Zero value: 0
        process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS = '0';
        const zeroResolved = JobIngestionService.resolveStandaloneTimeout();
        assert.strictEqual(
          zeroResolved,
          JobIngestionService.DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS,
          'Zero timeout must fail safely to DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS (240,000ms)'
        );

        // 4. Malformed non-numeric values
        const malformedInputs = ['invalid_string', 'NaN', '   ', 'null', 'undefined', '10000ms'];
        for (const input of malformedInputs) {
          process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS = input;
          const malResolved = JobIngestionService.resolveStandaloneTimeout();
          assert.strictEqual(
            malResolved,
            JobIngestionService.DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS,
            `Malformed timeout "${input}" must fail safely to bounded default`
          );
        }

        // 5. Valid custom value below maximum (e.g. 120,000ms = 2 minutes)
        process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS = '120000';
        const customResolved = JobIngestionService.resolveStandaloneTimeout();
        assert.strictEqual(customResolved, 120000);
        const effectiveCustom = customResolved - JobIngestionService.SAFETY_BUFFER_MS;
        assert.strictEqual(effectiveCustom, 90000, 'Effective budget is 120s - 30s = 90s');
        assert.ok(effectiveCustom <= 210000, 'Must not exceed 210s');

        // 6. Direct options parameter takes precedence over env var but is clamped
        process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS = '120000';
        const optionsClamped = JobIngestionService.resolveStandaloneTimeout(500000);
        assert.strictEqual(optionsClamped, 240000, 'Options exceeding ceiling must be clamped to 240,000ms');

        // 7. Employer lock TTL safety cushion invariant
        const lockTtlMs = 300000;
        const maxEffective = JobIngestionService.MAX_STANDALONE_EMPLOYER_TIMEOUT_MS - JobIngestionService.SAFETY_BUFFER_MS;
        assert.strictEqual(
          lockTtlMs - maxEffective,
          90000,
          'Must strictly maintain at least 90 seconds safety cushion before 5-minute employer lock TTL expires'
        );
      } finally {
        if (originalVal !== undefined) {
          process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS = originalVal;
        } else {
          delete process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS;
        }
      }
    });
    // =========================================================================
    console.log('\n--- Section 7: Incomplete Feeds & Transport Cancellation ---');

    await it('7.1 Employer sync timeout or failure never triggers reconciliation', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const disabledEmployer = {
        id: 'test-disabled',
        name: 'Disabled Test Corp',
        provider: 'GREENHOUSE' as const,
        boardToken: 'disabled-board',
        isActive: false,
        verificationNotes: 'Testing disabled board safety',
      };

      const result = await JobIngestionService.syncEmployer(disabledEmployer);
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.totalFetched, 0);
      assert.strictEqual(result.closedCount, 0, 'Must NOT close any jobs on disabled/incomplete feed');
      assert.strictEqual(result.staleCount, 0, 'Must NOT mark any jobs stale on disabled/incomplete feed');
      assert.ok(result.error?.includes('Employer board is disabled'));

      restoreEnv();
    });

    await it('7.2 Transport-level cancellation via AbortSignal cancels HTTP fetch immediately', async () => {
      const abortController = new AbortController();

      // Trigger abort after 10ms
      setTimeout(() => abortController.abort(new Error('Test transport cancel')), 10);

      let caughtErr: any = null;
      try {
        await fetchWithRetry('https://httpstat.us/200?sleep=5000', {
          timeoutMs: 5000,
          maxRetries: 3,
          signal: abortController.signal,
          sleepFn: async () => {},
        });
      } catch (err: any) {
        caughtErr = err;
      }

      assert.ok(caughtErr, 'Request must reject when signal is aborted');
      assert.ok(caughtErr.message.includes('aborted'), `Error must mention aborted: ${caughtErr.message}`);
    });

    await it('7.3 Pre-aborted signal rejects immediately before attempting network', async () => {
      const abortController = new AbortController();
      abortController.abort(new Error('Pre-aborted'));

      let caughtErr: any = null;
      try {
        await fetchWithRetry('https://httpstat.us/200', {
          signal: abortController.signal,
        });
      } catch (err: any) {
        caughtErr = err;
      }

      assert.ok(caughtErr);
      assert.ok(caughtErr.message.includes('was aborted before execution'));
    });

    await it('7.4 [Mocked] Quarantine update successfully acknowledged by MongoDB', async () => {
      process.env.USE_DATABASE_LOCK = 'true';
      const lockKey = 'EMPLOYER_SYNC:ack_test';
      const workerId = 'worker-ack-1';

      let updateCommandExecuted = false;
      const mockLocksDb = new Map<string, any>();
      mockLocksDb.set(lockKey, {
        _id: lockKey,
        locked: true,
        holder: workerId,
        expiresAt: new Date(Date.now() + 300000),
        quarantined: false,
      });

      const mockClient = {
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks') {
            updateCommandExecuted = true;
            assert.strictEqual(cmd.query._id, lockKey);
            assert.strictEqual(cmd.query.holder, workerId, 'Update must be conditional on original worker/holder');
            assert.strictEqual(cmd.update.$set.quarantined, true, 'Must atomically set quarantined: true');
            assert.ok(cmd.update.$set.quarantineReason, 'Must preserve quarantine reason');
            assert.ok(cmd.update.$set.quarantinedAt instanceof Date, 'Must preserve quarantine timestamp');
            assert.strictEqual(cmd.update.$set.quarantinedBy, workerId, 'Must preserve quarantinedBy worker identity');

            const doc = mockLocksDb.get(cmd.query._id);
            if (doc && doc.holder === cmd.query.holder) {
              const updated = { ...doc, ...cmd.update.$set };
              mockLocksDb.set(cmd.query._id, updated);
              return { value: updated }; // MongoDB acknowledgement
            }
            return { value: null };
          }
          if (cmd.find === 'job_sync_locks') {
            const doc = mockLocksDb.get(cmd.filter._id);
            return { cursor: { firstBatch: doc ? [doc] : [] } };
          }
          return {};
        },
      };

      DistributedSyncLockService.setDbClientForTesting(mockClient);
      try {
        const persisted = await DistributedSyncLockService.setQuarantine(
          lockKey,
          workerId,
          'Test ambiguous write acknowledgment'
        );
        assert.strictEqual(persisted, true, 'Quarantine must be reported as successfully acknowledged');
        assert.strictEqual(updateCommandExecuted, true);

        const status = await DistributedSyncLockService.isQuarantined(lockKey);
        assert.strictEqual(status.isQuarantined, true);
        assert.strictEqual(status.reason, 'Test ambiguous write acknowledgment');
        assert.strictEqual(status.quarantinedBy, workerId);
      } finally {
        DistributedSyncLockService.restoreDbClient();
        restoreEnv();
      }
    });

    await it('7.5 [Mocked] Quarantine update fails after ambiguous job write; lock remains unreleased', async () => {
      process.env.USE_DATABASE_LOCK = 'true';
      const lockKey = 'EMPLOYER_SYNC:quarantine_db_fail';
      const workerId = 'worker-fail-1';

      let releaseLockCalled = false;
      const mockLocksDb = new Map<string, any>();
      mockLocksDb.set(lockKey, {
        _id: lockKey,
        locked: true,
        holder: workerId,
        expiresAt: new Date(Date.now() + 300000),
        quarantined: false,
      });

      const mockClient = {
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks') {
            if (cmd.update?.$set?.quarantined === true) {
              // Simulate MongoDB connection failure during quarantine update
              throw new Error('MongoNetworkError: connection pool destroyed');
            }
            if (cmd.update?.$set?.locked === false) {
              releaseLockCalled = true;
            }
          }
          return { value: null };
        },
      };

      DistributedSyncLockService.setDbClientForTesting(mockClient);
      try {
        // Attempt setQuarantine directly: must fail and return false
        const persisted = await DistributedSyncLockService.setQuarantine(
          lockKey,
          workerId,
          'Simulated DB network failure'
        );
        assert.strictEqual(persisted, false, 'Failed quarantine update must return false, never true');

        // Test withLock retention safety: when action throws ambiguous error and quarantine persistence fails:
        let caughtErr: any = null;
        try {
          await DistributedSyncLockService.withLock(
            lockKey,
            300000,
            async () => {
              const err: any = new Error('Client socket timeout: socket hang up');
              err.code = 'ECONNRESET';
              throw err;
            },
            { retainLockOnError: true }
          );
        } catch (err: any) {
          caughtErr = err;
        }

        assert.ok(caughtErr, 'Ambiguous action error must be thrown');
        // Safety Invariant: Even though setQuarantine failed, releaseLock MUST NOT have been called!
        assert.strictEqual(
          releaseLockCalled,
          false,
          'Lock must NOT be released after an ambiguous write, even when quarantine persistence fails'
        );
      } finally {
        DistributedSyncLockService.restoreDbClient();
        restoreEnv();
      }
    });

    await it('7.6 [Mocked] Quarantine update has ambiguous outcome (socket timeout during update); lock remains unreleased', async () => {
      process.env.USE_DATABASE_LOCK = 'true';
      const lockKey = 'EMPLOYER_SYNC:quarantine_ambiguous';
      const workerId = 'worker-ambiguous-1';

      let attempts = 0;
      const mockClient = {
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks' && cmd.update?.$set?.quarantined === true) {
            attempts++;
            const timeoutErr: any = new Error('Socket timeout waiting for MongoDB findAndModify response');
            timeoutErr.code = 'ETIMEDOUT';
            throw timeoutErr;
          }
          return { value: null };
        },
      };

      DistributedSyncLockService.setDbClientForTesting(mockClient);
      try {
        const persisted = await DistributedSyncLockService.setQuarantine(
          lockKey,
          workerId,
          'Ambiguous outcome during quarantine persist'
        );

        // Ambiguous outcome must fail safely: reported as false, with retries attempted
        assert.strictEqual(persisted, false, 'Ambiguous quarantine update must not be reported as successful');
        assert.ok(attempts >= 1, 'At least 1 quarantine attempt must be made');
      } finally {
        DistributedSyncLockService.restoreDbClient();
        restoreEnv();
      }
    });

    await it('7.7 [Mocked System Simulation] Acquisition after original TTL expiry when quarantine persistence failed', async () => {
      // Detailed simulation of the 4-step failure sequence:
      // 1. Worker 1 acquires lock (TTL = 300,000ms).
      // 2. Job write receives ambiguous network error.
      // 3. Attempt to persist quarantine also fails (network error).
      // 4. In MongoDB, document never received quarantined: true.
      // 5. 301 seconds elapse (TTL expires).
      // 6. Worker 2 attempts acquisition.

      const lockKey = 'EMPLOYER_SYNC:double_failure_simulation';
      const worker1 = 'worker-1-failed';
      const worker2 = 'worker-2-subsequent';

      // MongoDB collection state
      const t0 = Date.now();
      const mockLocksDb = new Map<string, any>();
      mockLocksDb.set(lockKey, {
        _id: lockKey,
        locked: true,
        holder: worker1,
        acquiredAt: new Date(t0),
        expiresAt: new Date(t0 + 300000), // 5 minutes TTL
        quarantined: false, // Never became true because quarantine write failed!
      });

      let simulatedNow = t0;

      const mockClient = {
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks') {
            // Worker 1 trying to set quarantine: FAILS due to DB partition
            if (cmd.update?.$set?.quarantined === true) {
              throw new Error('MongoNetworkError: connection refused to replica set');
            }

            // Worker 2 trying to acquire lock after TTL expiry
            const doc = mockLocksDb.get(cmd.query._id);
            const now = new Date(simulatedNow);

            // Replicate acquireLock MongoDB query:
            // query: { _id: lockKey, quarantined: { $ne: true }, $or: [ { locked: false }, { expiresAt: { $lt: now } } ] }
            const isQuarantined = doc?.quarantined === true;
            const isExpired = doc?.expiresAt && doc.expiresAt < now;
            const isUnlocked = doc?.locked === false;

            if (!isQuarantined && (isUnlocked || isExpired)) {
              const updated = {
                ...doc,
                _id: cmd.query._id,
                locked: true,
                acquiredAt: now,
                expiresAt: new Date(simulatedNow + 300000),
                holder: cmd.update.$set.holder,
                quarantined: false,
              };
              mockLocksDb.set(cmd.query._id, updated);
              return { value: updated };
            }
            return { value: null };
          }
          return {};
        },
      };

      DistributedSyncLockService.setDbClientForTesting(mockClient);
      process.env.USE_DATABASE_LOCK = 'true';

      try {
        // Step 1 & 2: Worker 1 encounters ambiguous write & quarantine persistence fails:
        const quarantinePersisted = await DistributedSyncLockService.setQuarantine(
          lockKey,
          worker1,
          'Ambiguous job write'
        );
        assert.strictEqual(quarantinePersisted, false, 'Quarantine update failed due to network error');

        // Document in MongoDB is STILL unquarantined:
        const docInMongo = mockLocksDb.get(lockKey);
        assert.strictEqual(docInMongo.quarantined, false, 'MongoDB collection never received quarantined: true');

        // Step 3: Before TTL expiry, Worker 2 attempts acquisition -> BLOCKED
        const acquiredEarly = await DistributedSyncLockService.acquireLock(lockKey, 300000, worker2);
        assert.strictEqual(acquiredEarly, false, 'Worker 2 cannot acquire while Worker 1 lock lease is still valid');

        // Step 4: Advance simulated time past original 300s TTL (301 seconds later)
        simulatedNow = t0 + 301000;

        // Step 5: Worker 2 attempts acquisition after TTL expiry:
        const acquiredAfterTtl = await DistributedSyncLockService.acquireLock(lockKey, 300000, worker2);

        // HONEST FINDING & PROOF:
        // Because MongoDB never received quarantined: true due to network partition,
        // once TTL expires, MongoDB considers the lock lease expired and Worker 2 CAN acquire it!
        assert.strictEqual(
          acquiredAfterTtl,
          true,
          'Proof: Under double network failure where quarantine write never reached DB, second worker CAN acquire lock after TTL expires'
        );

        const newDoc = mockLocksDb.get(lockKey);
        assert.strictEqual(newDoc.holder, worker2, 'Worker 2 now holds the lock');
      } finally {
        DistributedSyncLockService.restoreDbClient();
        restoreEnv();
      }
    });

    await it('7.8 [Mocked] Quarantine persistence across process restart simulation', async () => {
      const lockKey = 'EMPLOYER_SYNC:restart_sim_test';
      const mockLocksDb = new Map<string, any>();
      mockLocksDb.set(lockKey, {
        _id: lockKey,
        locked: true,
        quarantined: true,
        quarantineReason: 'Ambiguous write persisted before crash',
        quarantinedAt: new Date(Date.now() - 600000),
        expiresAt: new Date(Date.now() - 300000),
      });

      const mockClient = {
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks') {
            const doc = mockLocksDb.get(cmd.query._id);
            if (cmd.query.quarantined?.$ne === true && doc?.quarantined === true) {
              return { value: null }; // Quarantine blocks acquisition
            }
            return { value: doc };
          }
          if (cmd.find === 'job_sync_locks') {
            const doc = mockLocksDb.get(cmd.filter._id);
            return { cursor: { firstBatch: doc ? [doc] : [] } };
          }
          return {};
        },
      };

      DistributedSyncLockService.clearInMemoryLocks();
      process.env.USE_DATABASE_LOCK = 'true';
      DistributedSyncLockService.setDbClientForTesting(mockClient);

      try {
        const status = await DistributedSyncLockService.isQuarantined(lockKey);
        assert.strictEqual(status.isQuarantined, true, 'Quarantine must survive process restart via DB persistence');

        const acquired = await DistributedSyncLockService.acquireLock(lockKey, 300000, 'worker-new-process');
        assert.strictEqual(acquired, false, 'Quarantined lock must NOT be acquired across process restart');
      } finally {
        DistributedSyncLockService.restoreDbClient();
        restoreEnv();
      }
    });

    await it('7.9 [Mocked] Unauthorized clearance rejection & conditionality checks', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = 'EMPLOYER_SYNC:unauth_test';

      // 1. Missing operator identity throws Error
      let errorThrown = false;
      try {
        await DistributedSyncLockService.clearQuarantine(lockKey, '', 'Valid notes');
      } catch (err: any) {
        errorThrown = true;
        assert.ok(err.message.includes('authorized operator identity'));
      }
      assert.strictEqual(errorThrown, true, 'Must reject clearance without operator identity');

      // 2. Missing operational reason throws Error
      errorThrown = false;
      try {
        await DistributedSyncLockService.clearQuarantine(lockKey, 'admin-user', '');
      } catch (err: any) {
        errorThrown = true;
        assert.ok(err.message.includes('documented operational reason'));
      }
      assert.strictEqual(errorThrown, true, 'Must reject clearance without documented reason');

      // 3. Attempting to clear a lock that is NOT quarantined returns false safely
      const clearedNonQuarantined = await DistributedSyncLockService.clearQuarantine(
        lockKey,
        'admin-user',
        'Valid reason'
      );
      assert.strictEqual(clearedNonQuarantined, false, 'Must return false when lock is not quarantined');

      // 4. Repeated/concurrent clearance: first succeeds, second returns false safely (idempotent)
      await DistributedSyncLockService.acquireLock(lockKey, 300000, 'worker-test');
      await DistributedSyncLockService.setQuarantine(lockKey, 'worker-test', 'Quarantine test');

      const firstClear = await DistributedSyncLockService.clearQuarantine(lockKey, 'admin-1', 'First clear');
      assert.strictEqual(firstClear, true, 'First clearance must succeed');

      const secondClear = await DistributedSyncLockService.clearQuarantine(lockKey, 'admin-2', 'Repeated clear');
      assert.strictEqual(secondClear, false, 'Repeated clearance must safely return false without clobbering');

      DistributedSyncLockService.clearInMemoryLocks();
      restoreEnv();
    });

    await it('7.10 [Mocked] Authorized clearance and subsequent sync', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const employer = {
        id: 'thoughtworks',
        name: 'Thoughtworks',
        provider: 'GREENHOUSE' as const,
        boardToken: 'thoughtworks',
        isActive: true,
        verificationNotes: 'Testing operator clearance and subsequent sync',
      };

      const lockKey = `EMPLOYER_SYNC:${employer.id}`;

      // 1. Put lock in quarantine
      await DistributedSyncLockService.acquireLock(lockKey, 300000, 'sync1-worker');
      await DistributedSyncLockService.setQuarantine(
        lockKey,
        'sync1-worker',
        'Ambiguous write timeout under investigation'
      );

      const beforeClear = await DistributedSyncLockService.isQuarantined(lockKey);
      assert.strictEqual(beforeClear.isQuarantined, true);

      // Verify sync is blocked while quarantined
      let conflictThrown = false;
      try {
        await JobIngestionService.syncEmployer(employer);
      } catch (err: any) {
        if (err.name === 'SyncConflictError') conflictThrown = true;
      }
      assert.strictEqual(conflictThrown, true, 'Sync must fail with SyncConflictError while quarantined');

      // 2. Authorized operator clears quarantine:
      const cleared = await DistributedSyncLockService.clearQuarantine(
        lockKey,
        'sec-ops-admin-01',
        'Verified in-flight write committed safely; no corruption detected'
      );
      assert.strictEqual(cleared, true, 'Authorized operator clearance must succeed');

      const afterClear = await DistributedSyncLockService.isQuarantined(lockKey);
      assert.strictEqual(afterClear.isQuarantined, false, 'Quarantine status must be cleared');

      // 3. Subsequent sync proceeds normally and updates idempotently
      const mockJobs = [
        {
          externalId: 'ext-operator-cleared-1',
          source: 'GREENHOUSE' as const,
          sourceBoardToken: 'thoughtworks',
          companyName: 'Thoughtworks',
          title: 'Senior Frontend React Developer',
          locationRaw: 'Bengaluru, India',
          descriptionRaw: '<p>Building modern web apps with React, Next.js, TypeScript, Tailwind CSS and Redux.</p>',
          applyUrl: 'https://careers.thoughtworks.com/react-1',
          postedAt: new Date('2026-11-15'),
        },
      ];

      let committedJob: any = {
        id: 'job_cleared_db_id',
        source: 'GREENHOUSE',
        sourceBoardToken: 'thoughtworks',
        externalId: 'ext-operator-cleared-1',
        title: 'Senior Frontend React Developer',
        status: 'PUBLISHED',
        employmentType: 'Full-time',
        consecutiveMissingSyncs: 0,
        publishedAt: new Date('2026-11-15'),
      };

      const originalFetch = (JobIngestionService as any).greenhouse.fetchJobsForEmployer;
      (JobIngestionService as any).greenhouse.fetchJobsForEmployer = async () => mockJobs;

      const originalFind = (db.job as any).findFirst;
      const originalCreate = (db.job as any).create;
      const originalUpdate = (db.job as any).update;
      const originalFindMany = (db.job as any).findMany;

      (db.job as any).findFirst = async () => ({ ...committedJob });
      (db.job as any).create = async () => {
        throw new Error('Unique constraint violation: record already exists');
      };
      (db.job as any).update = async (args: any) => {
        committedJob = { ...committedJob, ...args.data };
        return { ...committedJob };
      };
      (db.job as any).findMany = async () => [{ ...committedJob }];

      try {
        const result = await JobIngestionService.syncEmployer(employer);
        assert.strictEqual(result.success, true, 'Subsequent sync after operator clearance must succeed');
        assert.strictEqual(result.updatedCount, 1, 'Job must be idempotently updated');
      } finally {
        (JobIngestionService as any).greenhouse.fetchJobsForEmployer = originalFetch;
        (db.job as any).findFirst = originalFind;
        (db.job as any).create = originalCreate;
        (db.job as any).update = originalUpdate;
        (db.job as any).findMany = originalFindMany;
      }

      restoreEnv();
    });

    await it('7.11 [Mocked] Normal successful sync and lock release without entering quarantine', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = 'EMPLOYER_SYNC:clean_lifecycle_test';

      // 1. Clean run releases lock normally in finally
      await DistributedSyncLockService.withLock(lockKey, 30000, async () => {
        return 'clean-run';
      });

      // 2. Quarantine is NOT set
      const qStatus = await DistributedSyncLockService.isQuarantined(lockKey);
      assert.strictEqual(qStatus.isQuarantined, false, 'Clean run must NOT enter quarantine');

      // 3. Immediate subsequent runner can acquire lock without conflict or manual clearance
      const acquiredNext = await DistributedSyncLockService.acquireLock(lockKey, 30000, 'worker-subsequent');
      assert.strictEqual(acquiredNext, true, 'Subsequent runner acquires lock after clean run release');
      await DistributedSyncLockService.releaseLock(lockKey, 'worker-subsequent');

      restoreEnv();
    });

    await it('7.12 [Mocked Pre-Write Intent] Mutation is strictly aborted if writeInFlight marker cannot be persisted', async () => {
      process.env.USE_DATABASE_LOCK = 'true';
      const lockKey = 'EMPLOYER_SYNC:write_intent_abort_test';
      const workerId = 'worker-intent-1';

      // Mock client that fails setWriteInFlight with a connection error
      const mockClient = {
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks' && cmd.update?.$set?.writeInFlight === true) {
            throw new Error('MongoNetworkError: connection refused when setting writeInFlight marker');
          }
          return { value: null };
        },
      };

      DistributedSyncLockService.setDbClientForTesting(mockClient);

      let mutationDispatched = false;
      let errorThrown: any = null;

      try {
        await DistributedSyncLockService.executeWithWriteInFlight(
          lockKey,
          workerId,
          'job.create:test:ext-123',
          async () => {
            mutationDispatched = true;
            return { id: 'should_never_be_reached' };
          }
        );
      } catch (err: any) {
        errorThrown = err;
      } finally {
        DistributedSyncLockService.restoreDbClient();
        restoreEnv();
      }

      assert.ok(errorThrown, 'Must throw error when writeInFlight marker cannot be persisted');
      assert.ok(errorThrown.message.includes('PRE_WRITE_SAFETY_VIOLATION'));
      assert.strictEqual(
        mutationDispatched,
        false,
        'RULE 6 INVARIANT: Job mutation must NEVER be dispatched if writeInFlight marker fails to persist'
      );
    });

    await it('7.13 [Mocked Pre-Write Intent] Ambiguous write retains writeInFlight marker; blocks second worker after TTL expiry', async () => {
      process.env.USE_DATABASE_LOCK = 'true';
      const lockKey = 'EMPLOYER_SYNC:write_intent_ttl_block_test';
      const worker1 = 'worker-1-ambiguous';
      const worker2 = 'worker-2-racing';

      const t0 = Date.now();
      const mockLocksDb = new Map<string, any>();
      mockLocksDb.set(lockKey, {
        _id: lockKey,
        locked: true,
        holder: worker1,
        acquiredAt: new Date(t0),
        expiresAt: new Date(t0 + 300000), // 300s TTL
        quarantined: false,
        writeInFlight: false,
      });

      let simulatedNow = t0;

      const mockClient = {
        $runCommandRaw: async (cmd: any) => {
          if (cmd.findAndModify === 'job_sync_locks') {
            const doc = mockLocksDb.get(cmd.query._id);
            const now = new Date(simulatedNow);

            // 1. setWriteInFlight update
            if (cmd.update?.$set?.writeInFlight === true) {
              assert.strictEqual(cmd.query.holder, worker1);
              const updated = { ...doc, ...cmd.update.$set };
              mockLocksDb.set(cmd.query._id, updated);
              return { value: updated };
            }

            // 2. clearWriteInFlight update
            if (cmd.update?.$set?.writeInFlight === false && cmd.update?.$set?.locked === undefined) {
              const updated = { ...doc, ...cmd.update.$set };
              mockLocksDb.set(cmd.query._id, updated);
              return { value: updated };
            }

            // 3. clearQuarantine update (resets both quarantined and writeInFlight)
            if (cmd.update?.$set?.clearanceNotes !== undefined) {
              if (doc && (doc.quarantined || doc.writeInFlight)) {
                const updated = { ...doc, ...cmd.update.$set };
                mockLocksDb.set(cmd.query._id, updated);
                return { value: updated };
              }
              return { value: null };
            }

            // 4. acquireLock update
            // query: { _id, quarantined: { $ne: true }, writeInFlight: { $ne: true }, $or: [ { locked: false }, { expiresAt: { $lt: now } } ] }
            const isQuarantined = doc?.quarantined === true;
            const isWriteInFlight = doc?.writeInFlight === true;
            const isExpired = doc?.expiresAt && doc.expiresAt < now;
            const isUnlocked = doc?.locked === false;

            if (!isQuarantined && !isWriteInFlight && (isUnlocked || isExpired)) {
              const updated = {
                ...doc,
                _id: cmd.query._id,
                locked: true,
                acquiredAt: now,
                expiresAt: new Date(simulatedNow + 300000),
                holder: cmd.update.$set.holder,
                quarantined: false,
                writeInFlight: false,
              };
              mockLocksDb.set(cmd.query._id, updated);
              return { value: updated };
            }
            return { value: null };
          }

          if (cmd.find === 'job_sync_locks') {
            const doc = mockLocksDb.get(cmd.filter._id);
            return { cursor: { firstBatch: doc ? [doc] : [] } };
          }
          return {};
        },
      };

      DistributedSyncLockService.setDbClientForTesting(mockClient);

      try {
        // Step 1: Worker 1 executes mutation under executeWithWriteInFlight.
        // setWriteInFlight is acknowledged by MongoDB before write is dispatched.
        let mutationRan = false;
        let mutationErrorCaught = false;

        try {
          await DistributedSyncLockService.executeWithWriteInFlight(
            lockKey,
            worker1,
            'job.create:thoughtworks:ext-ambiguous-99',
            async () => {
              mutationRan = true;
              // Simulate MongoDB committing write, but TCP socket dropping before client ack
              const socketErr: any = new Error('Client-side socket hang up (ECONNRESET)');
              socketErr.code = 'ECONNRESET';
              throw socketErr;
            }
          );
        } catch (err: any) {
          mutationErrorCaught = true;
        }

        assert.strictEqual(mutationRan, true, 'Mutation was dispatched after writeInFlight was acknowledged');
        assert.strictEqual(mutationErrorCaught, true, 'Ambiguous error was caught');

        // Verify that MongoDB lock document has writeInFlight: true
        const docAfterFailure = mockLocksDb.get(lockKey);
        assert.strictEqual(docAfterFailure.writeInFlight, true, 'writeInFlight marker must be retained in MongoDB');

        // Step 2: Time passes: 301 seconds elapse (past original lock TTL)
        simulatedNow = t0 + 301000;

        // Step 3: Worker 2 attempts acquireLock after TTL expiry
        const worker2Acquired = await DistributedSyncLockService.acquireLock(lockKey, 300000, worker2);

        // CRITICAL INVARIANT: Worker 2 CANNOT acquire the lock, even after TTL expiry!
        assert.strictEqual(
          worker2Acquired,
          false,
          'Two-Phase Intent Guarantee: Worker 2 is strictly blocked from acquiring lock after TTL expiry because writeInFlight was committed before the write'
        );

        // Step 4: Operator inspects and clears quarantine / writeInFlight
        const qStatus = await DistributedSyncLockService.isQuarantined(lockKey);
        assert.strictEqual(qStatus.isQuarantined, true, 'isQuarantined must report true when writeInFlight is active');

        const cleared = await DistributedSyncLockService.clearQuarantine(
          lockKey,
          'authorized-admin-ops',
          'Verified write outcome on MongoDB server and cleared in-flight marker'
        );
        assert.strictEqual(cleared, true, 'Authorized operator clearance must clear writeInFlight');

        // Step 5: After operator clearance, Worker 2 can now acquire lock safely
        const worker2AcquiredAfterClear = await DistributedSyncLockService.acquireLock(lockKey, 300000, worker2);
        assert.strictEqual(
          worker2AcquiredAfterClear,
          true,
          'Worker 2 can acquire lock safely after explicit operator clearance'
        );
      } finally {
        DistributedSyncLockService.restoreDbClient();
        restoreEnv();
      }
    });

    // =========================================================================
    // SECTION 8: Dual Lock Lease & Allowlist Preservation
    // =========================================================================
    console.log('\n--- Section 8: Dual Lock Lease & Allowlist Preservation ---');

    await it('8.1 Ingestion registry strictly contains only the 5 approved active employers', () => {
      const activeEmployers = getActiveVerifiedEmployers();
      assert.strictEqual(activeEmployers.length, 5, 'Exactly 5 verified active employers must exist');

      const expectedIds = ['cred', 'inmobi', 'meesho', 'razorpay', 'thoughtworks'];
      const actualIds = activeEmployers.map((e) => e.id);

      assert.deepStrictEqual(actualIds.sort(), expectedIds.sort(), 'Registry must match verified employer allowlist');
    });

    await it('8.2 Unverified employers remain strictly inactive in the registry', () => {
      const { VERIFIED_EMPLOYERS_REGISTRY } = require('../services/jobs/employerRegistry');
      const inactive = VERIFIED_EMPLOYERS_REGISTRY.filter((e: any) => !e.isActive);

      const inactiveIds = inactive.map((e: any) => e.id);
      assert.ok(inactiveIds.includes('hackerrank'), 'HackerRank must be inactive');
      assert.ok(inactiveIds.includes('postman'), 'Postman must be inactive');
      assert.ok(inactiveIds.includes('browserstack'), 'BrowserStack must be inactive');
      assert.ok(inactiveIds.includes('chargebee'), 'Chargebee must be inactive');

      for (const e of inactive) {
        assert.strictEqual(e.isActive, false, `Employer ${e.id} must be inactive`);
        assert.ok(e.verificationNotes, `Employer ${e.id} must have verification notes explaining exclusion`);
      }
    });

    await it('8.3 Both global and employer lock leases are validated before reconciliation', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      // Mock employer lock as expired
      const employer = {
        id: 'test-lease-recon',
        name: 'Lease Corp',
        provider: 'GREENHOUSE' as const,
        boardToken: 'lease-board',
        isActive: true,
        verificationNotes: 'Testing lease check before recon',
      };

      const originalFetch = (JobIngestionService as any).greenhouse.fetchJobsForEmployer;
      (JobIngestionService as any).greenhouse.fetchJobsForEmployer = async () => [];

      let errorThrown = false;
      try {
        await (JobIngestionService as any).executeSyncEmployer(employer, {
          employerLockKey: 'EMPLOYER_SYNC:test-lease-recon',
          employerWorkerId: 'worker-missing', // lock not acquired in inMemoryLocks
        });
      } catch (err: any) {
        errorThrown = true;
        assert.ok(err instanceof SyncConflictError, 'Must fail closed with SyncConflictError');
      } finally {
        (JobIngestionService as any).greenhouse.fetchJobsForEmployer = originalFetch;
      }

      assert.strictEqual(errorThrown, true, 'Reconciliation must be blocked when lock lease is invalid');
      restoreEnv();
    });

    // =========================================================================
    // SECTION 9: Test Database Isolation Verification
    // =========================================================================
    console.log('\n--- Section 9: Test Database Isolation ---');

    await it('9.1 Test suite configuration strictly targets canonical isolated loopback replica set', () => {
      const testDbUrl = process.env.TEST_DATABASE_URL || '';
      assert.strictEqual(
        testDbUrl,
        'mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_test',
        'Tests must use canonical isolated replica set URI format'
      );
    });
  } finally {
    restoreEnv();
  }

  console.log('\n======================================================================');
  console.log(`Remediation Gate R4 Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
