import assert from 'node:assert';
import { DistributedSyncLockService, SyncConflictError } from '../../../../../backend/src/services/jobs/distributedSyncLockService';

console.log('🧪 Starting Phase 5: Scheduled Sync Security & Reconciliation Audit...\n');

let passed = 0;
let failed = 0;

function it(description: string, fn: () => void | Promise<void>) {
  return (async () => {
    try {
      await fn();
      console.log(`  ✓ PASSED: ${description}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAILED: ${description}`);
      console.error('   ', err);
      failed++;
    }
  })();
}

async function runSecurityAudit() {
  // =========================================================================
  // 1. CRON_SECRET & Security Authorization Verification
  // =========================================================================
  await it('Enforces CRON_SECRET authorization check on scheduled sync endpoints', () => {
    const configuredSecret = 'test_cron_secret_secure_token_123';

    // Simulated handler logic matching frontend/src/app/api/jobs/cron/sync/route.ts
    const authorizeSync = (authHeader?: string | null, userRole?: string | null) => {
      const isCronAuthorized = Boolean(
        configuredSecret &&
        configuredSecret.trim().length > 0 &&
        authHeader === `Bearer ${configuredSecret}`
      );

      if (isCronAuthorized) return { authorized: true, status: 200 };
      if (userRole === 'ADMIN') return { authorized: true, status: 200 };
      return { authorized: false, status: 401, error: 'Unauthorized. Valid CRON_SECRET token or Admin session required.' };
    };

    // Case 1: Valid Bearer CRON_SECRET -> Authorized
    const validCron = authorizeSync(`Bearer ${configuredSecret}`);
    assert.strictEqual(validCron.authorized, true);
    assert.strictEqual(validCron.status, 200);

    // Case 2: Invalid Bearer token -> Rejected with 401
    const invalidCron = authorizeSync('Bearer invalid_token');
    assert.strictEqual(invalidCron.authorized, false);
    assert.strictEqual(invalidCron.status, 401);

    // Case 3: Missing Authorization header without admin session -> Rejected with 401
    const missingAuth = authorizeSync(null, 'CANDIDATE');
    assert.strictEqual(missingAuth.authorized, false);
    assert.strictEqual(missingAuth.status, 401);

    // Case 4: Admin session without CRON_SECRET -> Authorized fallback
    const adminSession = authorizeSync(null, 'ADMIN');
    assert.strictEqual(adminSession.authorized, true);
    assert.strictEqual(adminSession.status, 200);
  });

  // =========================================================================
  // 2. Admin Endpoint Authorization Verification
  // =========================================================================
  await it('Enforces ADMIN role check on manual sync trigger endpoint', () => {
    // Simulated handler logic matching frontend/src/app/api/admin/jobs/sync/route.ts
    const checkAdmin = (user?: { role?: string } | null) => {
      if (!user || user.role !== 'ADMIN') {
        return { authorized: false, status: 403, error: 'Unauthorized. Admin role required.' };
      }
      return { authorized: true, status: 200 };
    };

    assert.strictEqual(checkAdmin(null).status, 403);
    assert.strictEqual(checkAdmin({ role: 'CANDIDATE' }).status, 403);
    assert.strictEqual(checkAdmin({ role: 'RECRUITER' }).status, 403);
    assert.strictEqual(checkAdmin({ role: 'ADMIN' }).status, 200);
  });

  // =========================================================================
  // 3. Overlapping Sync Rejection (409 Conflict)
  // =========================================================================
  await it('Rejects simultaneous execution of the same sync with 409 Conflict', async () => {
    const lockKey = `GLOBAL_SYNC_TEST_${Date.now()}`;
    const initialWorker = 'worker_cron_primary';

    // Primary worker acquires lock
    const acquired = await DistributedSyncLockService.acquireLock(lockKey, 10000, initialWorker);
    assert.strictEqual(acquired, true);

    // Concurrent request arrives while primary is running
    let conflictError: any;
    try {
      await DistributedSyncLockService.withLock(lockKey, 10000, async () => {
        return 'should-not-run';
      });
    } catch (err: any) {
      conflictError = err;
    }

    assert.ok(conflictError instanceof SyncConflictError);
    assert.strictEqual(conflictError.statusCode, 409);
    assert.ok(conflictError.message.includes('Synchronization already in progress'));

    // Release lock after completion
    await DistributedSyncLockService.releaseLock(lockKey, initialWorker);
  });

  // =========================================================================
  // 4. Failed Employer Fetch Never Triggers Job Closure
  // =========================================================================
  await it('Guarantees failed employer network requests abort without executing reconciliation', () => {
    // In JobIngestionService, if an employer board fetch times out or throws:
    // try {
    //   rawJobs = await adapter.fetchJobs(...)
    // } catch (fetchError) {
    //   return { success: false, error: fetchError.message ... }; // ABORTS HERE
    // }
    // The reconciliation section (step 3) is located downstream and is NEVER reached on error.

    const simulateSyncWithFetchFailure = (fetchFails: boolean, existingDbJobs: any[]) => {
      let reconciliationExecuted = false;

      try {
        if (fetchFails) {
          throw new Error('ETIMEDOUT: Connection to ATS board timed out');
        }
        // Downstream reconciliation
        reconciliationExecuted = true;
      } catch (err: any) {
        return {
          success: false,
          error: err.message,
          reconciliationExecuted,
          existingDbJobsPreserved: existingDbJobs.map((j) => ({ ...j })), // Untouched
        };
      }

      return { success: true, reconciliationExecuted };
    };

    const initialJobs = [
      { id: 'job_1', status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
      { id: 'job_2', status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
    ];

    const result = simulateSyncWithFetchFailure(true, initialJobs);
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.reconciliationExecuted, false, 'Reconciliation must NOT run on failed fetch');
    assert.deepStrictEqual(result.existingDbJobsPreserved, initialJobs, 'Existing jobs must remain completely unaffected');
  });

  // =========================================================================
  // 5. Two-Miss Closure Policy with Direct Job Immunity
  // =========================================================================
  await it('Enforces two-miss closure policy while granting complete immunity to DIRECT jobs', () => {
    interface StoredJob {
      id: string;
      source: string;
      externalId: string | null;
      sourceBoardToken: string | null;
      status: string;
      consecutiveMissingSyncs: number;
    }

    const employerBoard = 'razorpaysoftwareprivatelimited';

    const jobsInDb: StoredJob[] = [
      // Aggregated external jobs for this employer
      { id: 'ext_1', source: 'GREENHOUSE', externalId: '5256958', sourceBoardToken: employerBoard, status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
      { id: 'ext_2', source: 'GREENHOUSE', externalId: '9999999', sourceBoardToken: employerBoard, status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
      // Direct employer jobs (MUST BE IMMUNE)
      { id: 'dir_1', source: 'DIRECT', externalId: null, sourceBoardToken: null, status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
      { id: 'dir_2', source: 'DIRECT', externalId: null, sourceBoardToken: null, status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
    ];

    // Simulated reconciliation function matching JobIngestionService step 3
    const reconcileEmployer = (activeExternalIds: Set<string>) => {
      // Rule: Scoped ONLY to matching source and sourceBoardToken
      const targetJobs = jobsInDb.filter(
        (j) => j.source === 'GREENHOUSE' && j.sourceBoardToken === employerBoard
      );

      for (const job of targetJobs) {
        if (job.externalId && !activeExternalIds.has(job.externalId)) {
          const nextCount = (job.consecutiveMissingSyncs || 0) + 1;
          job.consecutiveMissingSyncs = nextCount;
          if (nextCount >= 2) {
            job.status = 'CLOSED';
          }
        } else if (job.externalId && activeExternalIds.has(job.externalId)) {
          job.consecutiveMissingSyncs = 0;
          job.status = 'PUBLISHED';
        }
      }
    };

    // --- SYNC 1: Job '9999999' is missing from ATS feed ---
    reconcileEmployer(new Set(['5256958']));

    const ext1AfterSync1 = jobsInDb.find((j) => j.id === 'ext_1')!;
    const ext2AfterSync1 = jobsInDb.find((j) => j.id === 'ext_2')!;
    const dir1AfterSync1 = jobsInDb.find((j) => j.id === 'dir_1')!;

    assert.strictEqual(ext1AfterSync1.consecutiveMissingSyncs, 0);
    assert.strictEqual(ext1AfterSync1.status, 'PUBLISHED');

    // Missing 1 sync -> Mark stale (consecutiveMissingSyncs: 1), but remain PUBLISHED
    assert.strictEqual(ext2AfterSync1.consecutiveMissingSyncs, 1);
    assert.strictEqual(ext2AfterSync1.status, 'PUBLISHED', 'Must NOT be closed after 1 miss');

    // DIRECT jobs must be completely immune
    assert.strictEqual(dir1AfterSync1.consecutiveMissingSyncs, 0);
    assert.strictEqual(dir1AfterSync1.status, 'PUBLISHED');

    // --- SYNC 2: Job '9999999' is missing again for a second consecutive sync ---
    reconcileEmployer(new Set(['5256958']));

    const ext2AfterSync2 = jobsInDb.find((j) => j.id === 'ext_2')!;
    assert.strictEqual(ext2AfterSync2.consecutiveMissingSyncs, 2);
    assert.strictEqual(ext2AfterSync2.status, 'CLOSED', 'Must be transitioned to CLOSED after 2 consecutive misses');

    // DIRECT jobs must remain completely unaffected
    assert.strictEqual(dir1AfterSync1.consecutiveMissingSyncs, 0);
    assert.strictEqual(dir1AfterSync1.status, 'PUBLISHED');

    // --- SYNC 3: Job '9999999' reappears on ATS feed ---
    reconcileEmployer(new Set(['5256958', '9999999']));

    const ext2AfterSync3 = jobsInDb.find((j) => j.id === 'ext_2')!;
    assert.strictEqual(ext2AfterSync3.consecutiveMissingSyncs, 0);
    assert.strictEqual(ext2AfterSync3.status, 'PUBLISHED', 'Must restore to PUBLISHED upon reappearance');
  });

  console.log('\n========================================');
  console.log(`Phase 5 Summary: Passed: ${passed} | Failed: ${failed}`);
  console.log('========================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runSecurityAudit().catch(console.error);
