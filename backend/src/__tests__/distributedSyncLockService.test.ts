import assert from 'node:assert';
import {
  DistributedSyncLockService,
  SyncConflictError,
} from '../services/jobs/distributedSyncLockService';

console.log('🧪 Starting Remediation Gate R1: Distributed Lock Fail-Closed Hardening Verification Suite...\n');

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
    // SECTION 1: Production Mode — Successful MongoDB Lock Acquisition
    // =========================================================================
    console.log('--- Section 1: Production Mode Shared Database Lock Acquisition ---');

    await it('1.1 Acquires shared MongoDB lock via atomic findAndModify in production', async () => {
      process.env.NODE_ENV = 'production';
      let capturedCommand: any = null;

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async (cmd: any) => {
          capturedCommand = cmd;
          return {
            value: {
              _id: 'GLOBAL_SYNC',
              locked: true,
              holder: 'worker-primary',
            },
          };
        },
      });

      const acquired = await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 300000, 'worker-primary');

      assert.strictEqual(acquired, true, 'Lock should be acquired successfully');
      assert.strictEqual(capturedCommand?.findAndModify, 'job_sync_locks');
      assert.strictEqual(capturedCommand?.query?._id, 'GLOBAL_SYNC');
      assert.strictEqual(capturedCommand?.upsert, true);
      assert.strictEqual(capturedCommand?.new, true);
      assert.strictEqual(capturedCommand?.update?.$set?.locked, true);
      assert.strictEqual(capturedCommand?.update?.$set?.holder, 'worker-primary');
      assert.ok(capturedCommand?.update?.$set?.expiresAt instanceof Date);

      restoreEnv();
    });

    await it('1.2 Rejects acquisition when lock is actively held by another runner in MongoDB', async () => {
      process.env.NODE_ENV = 'production';

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          // MongoDB returns null when query {_id, $or: [{locked: false}, {expiresAt < now}]} matches nothing
          return { value: null };
        },
      });

      const acquired = await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 300000, 'worker-secondary');
      assert.strictEqual(acquired, false, 'Should return false when lock is actively held');

      restoreEnv();
    });

    // =========================================================================
    // SECTION 2: Production Fail-Closed — Concurrency Collision (E11000)
    // =========================================================================
    console.log('\n--- Section 2: Production Fail-Closed on E11000 Duplicate Key Collision ---');

    await it('2.1 E11000 upsert collision fails closed (returns false) and NEVER falls through to in-memory lock', async () => {
      process.env.NODE_ENV = 'production';

      let dbCalls = 0;
      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          dbCalls++;
          const err: any = new Error(
            'E11000 duplicate key error collection: careerEcoSystem.job_sync_locks index: _id_ dup key: { _id: "GLOBAL_SYNC" }'
          );
          err.code = 11000;
          throw err;
        },
      });

      const acquired = await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 300000, 'worker-racing');

      assert.strictEqual(acquired, false, 'E11000 race collision must return false');
      assert.strictEqual(dbCalls, 1, 'Should have invoked MongoDB findAndModify exactly once');

      restoreEnv();
    });

    await it('2.2 withLock throws 409 SyncConflictError on E11000 collision without executing protected action', async () => {
      process.env.NODE_ENV = 'production';

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          const err: any = new Error('E11000 duplicate key error');
          err.code = 11000;
          throw err;
        },
      });

      let actionExecuted = false;
      let caughtError: any = null;

      try {
        await DistributedSyncLockService.withLock('GLOBAL_SYNC', 300000, async () => {
          actionExecuted = true;
          return 'result';
        });
      } catch (err: any) {
        caughtError = err;
      }

      assert.strictEqual(actionExecuted, false, 'Action must NOT execute when lock acquisition fails on E11000');
      assert.ok(caughtError instanceof SyncConflictError, 'Should throw SyncConflictError');
      assert.strictEqual(caughtError.statusCode, 409);
      assert.ok(caughtError.message.includes('Synchronization already in progress'));

      restoreEnv();
    });

    // =========================================================================
    // SECTION 3: Production Fail-Closed — Connection & Command Failures
    // =========================================================================
    console.log('\n--- Section 3: Production Fail-Closed on Connection & Command Errors ---');

    await it('3.1 Database connection error fails closed (returns false) without in-memory fallback', async () => {
      process.env.NODE_ENV = 'production';

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          throw new Error('Error in connector: Error creating a database connection. DNS resolution error.');
        },
      });

      const acquired = await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 300000, 'worker-1');
      assert.strictEqual(acquired, false, 'Connection error must fail closed and return false');

      restoreEnv();
    });

    await it('3.2 Database command timeout fails closed (returns false) without in-memory fallback', async () => {
      process.env.NODE_ENV = 'production';

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          throw new Error('MongoServerSelectionError: Server selection timed out after 30000 ms');
        },
      });

      const acquired = await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 300000, 'worker-1');
      assert.strictEqual(acquired, false, 'Command timeout must fail closed and return false');

      restoreEnv();
    });

    await it('3.3 Missing or non-functional MongoDB client in production fails closed', async () => {
      process.env.NODE_ENV = 'production';

      DistributedSyncLockService.setDbClientForTesting({
        // No $runCommandRaw function
      });

      const acquired = await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 300000, 'worker-1');
      assert.strictEqual(acquired, false, 'Unavailable client must fail closed');

      restoreEnv();
    });

    await it('3.4 withLock prevents ingestion when database connection fails in production', async () => {
      process.env.NODE_ENV = 'production';

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          throw new Error('Connection refused: 127.0.0.1:27017');
        },
      });

      let ingestionStarted = false;
      let errorThrown: any = null;

      try {
        await DistributedSyncLockService.withLock('GLOBAL_SYNC', 600000, async () => {
          ingestionStarted = true;
        });
      } catch (err: any) {
        errorThrown = err;
      }

      assert.strictEqual(ingestionStarted, false, 'Ingestion must NOT run when DB connection fails');
      assert.ok(errorThrown instanceof SyncConflictError);
      assert.strictEqual(errorThrown.statusCode, 409);

      restoreEnv();
    });

    // =========================================================================
    // SECTION 4: Lock Release & Lifecycle Behavior in Production
    // =========================================================================
    console.log('\n--- Section 4: Lock Release and Recovery in Production ---');

    await it('4.1 Releases lock in MongoDB by setting locked: false with matching holder', async () => {
      process.env.NODE_ENV = 'production';
      let releaseCommand: any = null;

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async (cmd: any) => {
          releaseCommand = cmd;
          return { value: { _id: 'GLOBAL_SYNC', locked: false } };
        },
      });

      const released = await DistributedSyncLockService.releaseLock('GLOBAL_SYNC', 'worker-owner');
      assert.strictEqual(released, true);
      assert.strictEqual(releaseCommand?.findAndModify, 'job_sync_locks');
      assert.strictEqual(releaseCommand?.query?._id, 'GLOBAL_SYNC');
      assert.strictEqual(releaseCommand?.query?.holder, 'worker-owner');
      assert.strictEqual(releaseCommand?.update?.$set?.locked, false);
      assert.ok(releaseCommand?.update?.$set?.releasedAt instanceof Date);

      restoreEnv();
    });

    await it('4.2 Query explicitly supports automatic recovery of expired locks via TTL comparison', async () => {
      process.env.NODE_ENV = 'production';
      let acquisitionQuery: any = null;

      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async (cmd: any) => {
          acquisitionQuery = cmd.query;
          return { value: { _id: 'GLOBAL_SYNC', locked: true } };
        },
      });

      await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 300000, 'worker-recoverer');

      assert.ok(acquisitionQuery.$or, 'Query must have $or condition for recovery');
      const hasLockedFalse = acquisitionQuery.$or.some((c: any) => c.locked === false);
      const hasExpiryCheck = acquisitionQuery.$or.some((c: any) => c.expiresAt && c.expiresAt.$lt instanceof Date);

      assert.strictEqual(hasLockedFalse, true, 'Query must match unlocked records');
      assert.strictEqual(hasExpiryCheck, true, 'Query must match expired records for automatic dead-worker recovery');

      restoreEnv();
    });

    // =========================================================================
    // SECTION 5: Isolated Test-Mode In-Memory Locking (Non-Production)
    // =========================================================================
    console.log('\n--- Section 5: Isolated Test-Mode In-Memory Locking ---');

    await it('5.1 In NODE_ENV=test without DB lock, in-memory locking provides process-local mutual exclusion', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = `TEST_ISOLATED_${Date.now()}`;
      const workerA = 'test-worker-a';
      const workerB = 'test-worker-b';

      const acquiredA = await DistributedSyncLockService.acquireLock(lockKey, 5000, workerA);
      assert.strictEqual(acquiredA, true, 'Worker A should acquire fresh in-memory lock');

      const acquiredB = await DistributedSyncLockService.acquireLock(lockKey, 5000, workerB);
      assert.strictEqual(acquiredB, false, 'Worker B must be rejected while lock is held in-memory');

      const releasedA = await DistributedSyncLockService.releaseLock(lockKey, workerA);
      assert.strictEqual(releasedA, true, 'Worker A should release lock');

      const acquiredB2 = await DistributedSyncLockService.acquireLock(lockKey, 5000, workerB);
      assert.strictEqual(acquiredB2, true, 'Worker B should acquire lock after release');

      await DistributedSyncLockService.releaseLock(lockKey, workerB);
      restoreEnv();
    });

    await it('5.2 In-memory locks recover automatically after TTL expiration in test mode', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = `TEST_TTL_${Date.now()}`;
      const workerA = 'worker-a';
      const workerB = 'worker-b';

      await DistributedSyncLockService.acquireLock(lockKey, 50, workerA);

      // Wait for 70ms to allow TTL to lapse
      await new Promise((r) => setTimeout(r, 70));

      const acquiredB = await DistributedSyncLockService.acquireLock(lockKey, 5000, workerB);
      assert.strictEqual(acquiredB, true, 'Worker B should acquire lock after TTL expiration');

      await DistributedSyncLockService.releaseLock(lockKey, workerB);
      restoreEnv();
    });

    await it('5.3 In-memory locks cannot release someone else\'s lock', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;

      const lockKey = `TEST_RELEASE_${Date.now()}`;
      const owner = 'owner-worker';
      const intruder = 'intruder-worker';

      await DistributedSyncLockService.acquireLock(lockKey, 5000, owner);

      const releaseAttempt = await DistributedSyncLockService.releaseLock(lockKey, intruder);
      assert.strictEqual(releaseAttempt, false, 'Intruder cannot release owner lock');

      // Owner can still release
      const ownerRelease = await DistributedSyncLockService.releaseLock(lockKey, owner);
      assert.strictEqual(ownerRelease, true, 'Owner releases successfully');

      restoreEnv();
    });

    // =========================================================================
    // SECTION 6: Explicit Isolation Boundary (No Cross-Contamination)
    // =========================================================================
    console.log('\n--- Section 6: Explicit Isolation Boundary Verification ---');

    await it('6.1 Production mode guarantees inMemoryLocks is never populated on any DB failure', async () => {
      process.env.NODE_ENV = 'production';

      // Simulate a broken DB that throws on everything
      DistributedSyncLockService.setDbClientForTesting({
        $runCommandRaw: async () => {
          throw new Error('Database connection completely unavailable');
        },
      });

      const lockKey = `PROD_SAFETY_${Date.now()}`;
      const acquired = await DistributedSyncLockService.acquireLock(lockKey, 5000, 'worker-prod');

      assert.strictEqual(acquired, false, 'Lock must be denied in production');

      // Now verify in-memory map has zero records for this key
      process.env.NODE_ENV = 'test';
      delete process.env.USE_DATABASE_LOCK;
      // In test mode, if it had fallen back to inMemoryLocks, another worker would see it as held.
      // But because it failed closed without populating inMemoryLocks, a test worker can acquire it cleanly:
      const testAcquire = await DistributedSyncLockService.acquireLock(lockKey, 5000, 'worker-test-clean');
      assert.strictEqual(testAcquire, true, 'In-memory locks had no stale entry from production DB failure');

      await DistributedSyncLockService.releaseLock(lockKey, 'worker-test-clean');
      restoreEnv();
    });
  } finally {
    restoreEnv();
  }

  console.log('\n======================================================================');
  console.log(`Remediation Gate R1 Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
