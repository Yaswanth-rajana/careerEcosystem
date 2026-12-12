import { db } from '../../db/client';
import crypto from 'crypto';

export class SyncConflictError extends Error {
  statusCode: number = 409;
  lockKey: string;
  holder?: string;

  constructor(message: string, lockKey: string, holder?: string) {
    super(message);
    this.name = 'SyncConflictError';
    this.lockKey = lockKey;
    this.holder = holder;
  }
}

export class AmbiguousWriteInFlightError extends Error {
  statusCode: number = 500;
  lockKey: string;
  opId: string;

  constructor(message: string, lockKey: string, opId: string) {
    super(message);
    this.name = 'AmbiguousWriteInFlightError';
    this.lockKey = lockKey;
    this.opId = opId;
  }
}

export interface WithLockOptions {
  /**
   * If true or function evaluates to true, do not release the lock early on failure.
   * This retains the lock TTL as a settling quarantine window for ambiguous database writes.
   */
  retainLockOnError?: boolean | ((err: any) => boolean);
}

/**
 * Production-grade distributed database-backed sync lock.
 *
 * Safety Invariants:
 * 1. Mutual exclusion across multiple instances / serverless lambdas backed by MongoDB.
 * 2. Automatic TTL expiry recovery if a runner crashes ungracefully.
 * 3. FAIL-CLOSED concurrency: Database lock acquisition failures (including E11000
 *    duplicate key collisions during upsert, connection errors, and timeouts) NEVER
 *    fall through to an in-memory lock in production.
 * 4. In production mode, ingestion may proceed ONLY after successful acquisition of
 *    the shared MongoDB lock.
 * 5. In-memory locks are strictly isolated to offline test/development environments.
 */
export class DistributedSyncLockService {
  private static inMemoryLocks = new Map<
    string,
    {
      holder: string;
      expiresAt: number;
      quarantined?: boolean;
      quarantineReason?: string;
      quarantinedAt?: Date;
      quarantinedBy?: string;
      writeInFlight?: boolean;
      writeInFlightAt?: Date;
      writeInFlightOp?: string;
      writeInFlightOpId?: string;
    }
  >();
  private static dbClient: any = db;

  /**
   * For testing purposes only: allows injecting a mock or isolated Prisma/DB client.
   */
  static setDbClientForTesting(client: any): void {
    this.dbClient = client;
  }

  /**
   * Resets the DB client to the production singleton.
   */
  static restoreDbClient(): void {
    this.dbClient = db;
  }

  /**
   * Clears process-local in-memory locks (for test isolation).
   */
  static clearInMemoryLocks(): void {
    this.inMemoryLocks.clear();
  }

  /**
   * Returns true if running in production mode.
   * In production mode, MongoDB is the sole lock authority and in-memory locks are strictly forbidden.
   */
  static isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
  }

  /**
   * Determines whether database-backed locking is required or attempted.
   * Production mode ALWAYS requires database locking.
   * Non-production environments use database locking if explicitly requested or when db client is active
   * and offline test mode is not selected.
   */
  private static shouldUseDatabaseLock(): boolean {
    if (this.isProduction()) {
      return true;
    }
    // Explicit override to test or use database lock
    if (process.env.USE_DATABASE_LOCK === 'true') {
      return true;
    }
    // In test mode, use isolated in-memory locks by default for fast, offline unit testing
    if (process.env.NODE_ENV === 'test') {
      return false;
    }
    // In development or other environments, if explicitly enabled or fallback allowed:
    if (process.env.ALLOW_IN_MEMORY_LOCK === 'true') {
      return false;
    }
    return typeof this.dbClient?.$runCommandRaw === 'function';
  }

  /**
   * Checks whether an error is a MongoDB E11000 duplicate key error.
   */
  private static isDuplicateKeyError(err: any): boolean {
    if (!err) return false;
    return (
      err.code === 11000 ||
      err.codeName === 'DuplicateKey' ||
      (typeof err.message === 'string' &&
        (/E11000/i.test(err.message) || /duplicate key/i.test(err.message)))
    );
  }

  /**
   * Generates a unique worker / runner instance identifier.
   */
  static generateWorkerId(prefix: string = 'worker'): string {
    const randomHex = crypto.randomBytes(4).toString('hex');
    const pid = typeof process !== 'undefined' ? process.pid : '0';
    return `${prefix}:${pid}:${Date.now()}:${randomHex}`;
  }

  /**
   * Attempts to acquire a distributed lock.
   *
   * @param lockKey Target lock identifier (e.g. "GLOBAL_SYNC", "SYNC_EMPLOYER:razorpay")
   * @param ttlMs Time to live in milliseconds (default 5 minutes = 300,000ms)
   * @param holderId Instance ID holding the lock
   * @returns true if lock was acquired, false if lock is held or acquisition failed (fail-closed)
   */
  static async acquireLock(
    lockKey: string,
    ttlMs: number = 300000,
    holderId: string = this.generateWorkerId()
  ): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    const client = this.dbClient;

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        console.error(
          `[DistributedSyncLockService] CRITICAL: MongoDB command runner is unavailable for lock "${lockKey}". Fail-closed: lock denied.`
        );
        return false;
      }

      try {
        const result: any = await client.$runCommandRaw({
          findAndModify: 'job_sync_locks',
          query: {
            _id: lockKey,
            quarantined: { $ne: true },
            writeInFlight: { $ne: true }, // FAIL CLOSED: In-flight write was never cleared
            $or: [
              { locked: false },
              { expiresAt: { $lt: now } }, // Expired lock recovery
            ],
          },
          update: {
            $set: {
              locked: true,
              acquiredAt: now,
              expiresAt,
              holder: holderId,
              quarantined: false,
              writeInFlight: false,
            },
          },
          upsert: true,
          new: true,
          maxTimeMS: 5000,
        });

        if (result && (result.value || result.lastErrorObject?.upserted)) {
          return true;
        }

        // Lock is active, unexpired, quarantined, or writeInFlight
        return false;
      } catch (err: any) {
        if (this.isDuplicateKeyError(err)) {
          // Concurrent upsert collision on _id: another runner inserted the lock document milliseconds ago.
          // Lock acquisition failed due to contention.
          // FAIL CLOSED: Return false without falling back to in-memory lock!
          return false;
        }

        // Database connection error, timeout, command failure, network failure, etc.
        // FAIL CLOSED: Never fall through to an in-memory lock!
        console.error(
          `[DistributedSyncLockService] Fail-closed: database error during lock acquisition for "${lockKey}":`,
          err?.message || err
        );
        return false;
      }
    }

    // Isolated offline in-memory lock (for test-mode and offline local development)
    // STRICT SAFETY INVARIANT: Production mode can NEVER reach this path.
    if (this.isProduction()) {
      console.error(
        `[DistributedSyncLockService] CRITICAL: In-memory lock fallback was reached in production for "${lockKey}". Fail-closed: lock denied.`
      );
      return false;
    }

    const active = this.inMemoryLocks.get(lockKey);
    const nowMs = Date.now();

    if (active) {
      if (active.quarantined || active.writeInFlight) {
        // Strictly fail-closed: lock is quarantined or has an unacknowledged write-in-flight
        return false;
      }
      if (active.expiresAt > nowMs) {
        return false; // Active lock held
      }
    }

    this.inMemoryLocks.set(lockKey, {
      holder: holderId,
      expiresAt: nowMs + ttlMs,
      quarantined: false,
      writeInFlight: false,
    });
    return true;
  }

  /**
   * Verifies that an acquired lock is still validly held by the specified holder and has not expired.
   * Fails closed: returns false on database error, unowned lock, or expired TTL.
   */
  static async isLockValid(lockKey: string, holderId: string): Promise<boolean> {
    const client = this.dbClient;
    const now = new Date();

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        if (this.isProduction()) {
          console.error(
            `[DistributedSyncLockService] CRITICAL: MongoDB command runner is unavailable for validating lock "${lockKey}". Fail-closed: invalid.`
          );
        }
        return false;
      }

      try {
        const result: any = await client.$runCommandRaw({
          find: 'job_sync_locks',
          filter: {
            _id: lockKey,
            holder: holderId,
            locked: true,
            expiresAt: { $gt: now },
          },
          limit: 1,
          maxTimeMS: 5000,
        });

        const docs = result?.cursor?.firstBatch;
        return Array.isArray(docs) && docs.length > 0;
      } catch (err: any) {
        console.error(
          `[DistributedSyncLockService] Database error checking validity of lock "${lockKey}":`,
          err?.message || err
        );
        return false;
      }
    }

    // Isolated offline in-memory check
    const mem = this.inMemoryLocks.get(lockKey);
    return Boolean(mem && mem.holder === holderId && mem.expiresAt > Date.now());
  }

  /**
   * Releases an acquired lock.
   */
  static async releaseLock(lockKey: string, holderId: string): Promise<boolean> {
    const client = this.dbClient;

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        if (this.isProduction()) {
          console.error(
            `[DistributedSyncLockService] CRITICAL: MongoDB command runner is unavailable for releasing lock "${lockKey}".`
          );
        }
        return false;
      }

      try {
        await client.$runCommandRaw({
          findAndModify: 'job_sync_locks',
          query: {
            _id: lockKey,
            holder: holderId,
          },
          update: {
            $set: {
              locked: false,
              releasedAt: new Date(),
            },
          },
          new: true,
          maxTimeMS: 5000,
        });
        return true;
      } catch (err: any) {
        console.error(
          `[DistributedSyncLockService] Database error during release of lock "${lockKey}":`,
          err?.message || err
        );
        return false;
      }
    }

    // Isolated offline in-memory release
    const mem = this.inMemoryLocks.get(lockKey);
    if (mem && mem.holder === holderId) {
      this.inMemoryLocks.delete(lockKey);
      return true;
    }

    return false;
  }

  /**
   * Places a distributed lock into a persistent fail-closed quarantine state.
   *
   * Safety Invariants:
   * 1. Target: Performs update against existing lock document held by workerId.
   * 2. Atomic: Atomically sets quarantined: true, reason, timestamp, and worker identity.
   * 3. Acknowledged: Returns true ONLY when MongoDB acknowledges the update with an updated document.
   * 4. Retried: Bounded retries (up to 3) protect against transient connection drops.
   * 5. Unreleased: A failed quarantine update NEVER releases the underlying lock.
   */
  static async setQuarantine(
    lockKey: string,
    workerId: string,
    reason: string
  ): Promise<boolean> {
    const client = this.dbClient;
    const now = new Date();

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        console.error(
          `[DistributedSyncLockService] CRITICAL: MongoDB command runner is unavailable to set quarantine for "${lockKey}".`
        );
        return false;
      }

      const maxRetries = 3;
      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          const result: any = await client.$runCommandRaw({
            findAndModify: 'job_sync_locks',
            query: { _id: lockKey, holder: workerId },
            update: {
              $set: {
                locked: true,
                quarantined: true,
                quarantineReason: reason,
                quarantinedAt: now,
                quarantinedBy: workerId,
              },
            },
            upsert: false,
            new: true,
            maxTimeMS: 5000,
          });

          if (result && result.value) {
            return true;
          }

          // Document not found or holder mismatched
          console.warn(
            `[DistributedSyncLockService] Lock "${lockKey}" held by "${workerId}" not found or holder mismatched during quarantine update.`
          );
          return false;
        } catch (err: any) {
          console.error(
            `[DistributedSyncLockService] Database error setting quarantine for "${lockKey}" (attempt ${attempt}/${maxRetries}):`,
            err?.message || err
          );
          if (attempt < maxRetries) {
            await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
          }
        }
      }
      return false;
    }

    const mem = this.inMemoryLocks.get(lockKey);
    if (!mem || mem.holder !== workerId) {
      return false;
    }
    mem.quarantined = true;
    mem.quarantineReason = reason;
    mem.quarantinedAt = now;
    mem.quarantinedBy = workerId;
    return true;
  }

  /**
   * Two-Phase Write-Intent Protocol:
   * Atomically persists a durable `writeInFlight` marker on the lock document in MongoDB
   * BEFORE any database mutation is dispatched.
   *
   * Safety Invariants:
   * 1. The marker is written and positively acknowledged by MongoDB before dispatching the write.
   * 2. Write concern: explicitly enforces majority write concern ({ w: 'majority', j: true }) where supported.
   * 3. Operation Identity: uniquely identifies each mutation with a generated opId.
   * 4. Pre-condition: rejects marker acquisition if a previous unresolved marker already exists.
   * 5. If MongoDB is unreachable, the marker cannot be persisted, and the mutation is aborted.
   * 6. If the mutation subsequently fails with an ambiguous outcome (or client disconnects),
   *    the marker remains durably set in MongoDB, blocking all future workers even after TTL expiry.
   */
  static async setWriteInFlight(
    lockKey: string,
    workerId: string,
    opId: string,
    operationSummary: string
  ): Promise<boolean> {
    const client = this.dbClient;
    const now = new Date();

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        console.error(
          `[DistributedSyncLockService] CRITICAL: MongoDB command runner is unavailable to set writeInFlight for "${lockKey}".`
        );
        return false;
      }

      try {
        const result: any = await client.$runCommandRaw({
          findAndModify: 'job_sync_locks',
          query: {
            _id: lockKey,
            holder: workerId,
            quarantined: { $ne: true },
            writeInFlight: { $ne: true },
          },
          update: {
            $set: {
              writeInFlight: true,
              writeInFlightOpId: opId,
              writeInFlightOp: operationSummary,
              writeInFlightAt: now,
            },
          },
          upsert: false,
          new: true,
          writeConcern: { w: 'majority', j: true },
          maxTimeMS: 5000,
        });

        return Boolean(result && result.value);
      } catch (err: any) {
        console.error(
          `[DistributedSyncLockService] Database error setting writeInFlight for "${lockKey}":`,
          err?.message || err
        );
        return false;
      }
    }

    const mem = this.inMemoryLocks.get(lockKey);
    if (!mem || mem.holder !== workerId || mem.writeInFlight === true) {
      return false;
    }
    mem.writeInFlight = true;
    mem.writeInFlightOpId = opId;
    mem.writeInFlightAt = now;
    mem.writeInFlightOp = operationSummary;
    return true;
  }

  /**
   * Atomically clears the `writeInFlight` marker after a database mutation is positively acknowledged.
   * Strictly conditional on matching the exact operation identity (opId) and workerId.
   */
  static async clearWriteInFlight(
    lockKey: string,
    workerId: string,
    opId: string
  ): Promise<boolean> {
    const client = this.dbClient;
    const now = new Date();

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        return false;
      }

      try {
        const result: any = await client.$runCommandRaw({
          findAndModify: 'job_sync_locks',
          query: {
            _id: lockKey,
            holder: workerId,
            writeInFlightOpId: opId,
          },
          update: {
            $set: {
              writeInFlight: false,
              clearedInFlightAt: now,
              clearedInFlightOpId: opId,
            },
            $unset: {
              writeInFlightOpId: '',
            },
          },
          new: true,
          writeConcern: { w: 'majority', j: true },
          maxTimeMS: 5000,
        });

        return Boolean(result && result.value);
      } catch (err: any) {
        console.error(
          `[DistributedSyncLockService] Database error clearing writeInFlight for "${lockKey}":`,
          err?.message || err
        );
        return false;
      }
    }

    const mem = this.inMemoryLocks.get(lockKey);
    if (mem && mem.holder === workerId && mem.writeInFlightOpId === opId) {
      mem.writeInFlight = false;
      delete mem.writeInFlightOpId;
      return true;
    }
    return false;
  }

  /**
   * Executes a database mutation within the Two-Phase Write-Intent safety envelope.
   *
   * Sequence:
   * 1. Generates a unique operation ID (opId).
   * 2. Persists writeInFlight marker in MongoDB against lock document with acknowledged majority durability.
   * 3. If marker persistence fails -> ABORTS mutation before dispatching.
   * 4. Dispatches mutation.
   * 5. If mutation succeeds -> clears writeInFlight marker conditionally matching opId.
   * 6. If mutation fails ambiguously -> retains writeInFlight marker, blocking subsequent syncs indefinitely.
   */
  static async executeWithWriteInFlight<T>(
    lockKey: string | undefined,
    workerId: string | undefined,
    operationSummary: string,
    mutation: () => Promise<T>,
    isAmbiguousError?: (err: any) => boolean
  ): Promise<T> {
    if (!lockKey || !workerId) {
      return mutation();
    }

    const randomSuffix = crypto.randomBytes(4).toString('hex');
    const opId = `${workerId}:${Date.now()}:${randomSuffix}`;

    const markerPersisted = await this.setWriteInFlight(lockKey, workerId, opId, operationSummary);
    if (!markerPersisted) {
      const abortError = new Error(
        `PRE_WRITE_SAFETY_VIOLATION: Durable writeInFlight marker could not be persisted to database for "${lockKey}" (op: ${operationSummary}). Aborting mutation to prevent ambiguous unpersisted write hazard.`
      );
      (abortError as any).code = 'PRE_WRITE_MARKER_FAILED';
      throw abortError;
    }

    try {
      const result = await mutation();
      await this.clearWriteInFlight(lockKey, workerId, opId);
      return result;
    } catch (mutationErr: any) {
      const isAmbiguous = isAmbiguousError
        ? isAmbiguousError(mutationErr)
        : (mutationErr?.code === 'ECONNRESET' ||
           mutationErr?.code === 'ETIMEDOUT' ||
           /socket hang up|timeout/i.test(mutationErr?.message || ''));

      if (isAmbiguous) {
        console.error(
          `[DistributedSyncLockService] CRITICAL: Ambiguous database mutation encountered for "${lockKey}" (opId: ${opId}). Durable writeInFlight marker RETAINED to block all future workers.`
        );
        throw new AmbiguousWriteInFlightError(
          `Ambiguous database write timeout/network failure during ${operationSummary}: ${mutationErr?.message || mutationErr}`,
          lockKey,
          opId
        );
      } else {
        await this.clearWriteInFlight(lockKey, workerId, opId);
      }
      throw mutationErr;
    }
  }

  /**
   * Checks whether a lock is currently held in persistent fail-closed quarantine or write-in-flight.
   */
  static async isQuarantined(
    lockKey: string
  ): Promise<{
    isQuarantined: boolean;
    reason?: string;
    quarantinedAt?: Date;
    quarantinedBy?: string;
  }> {
    const client = this.dbClient;

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        return { isQuarantined: false };
      }

      try {
        const result: any = await client.$runCommandRaw({
          find: 'job_sync_locks',
          filter: { _id: lockKey },
          limit: 1,
          maxTimeMS: 5000,
        });
        const doc = result?.cursor?.firstBatch?.[0];
        if (doc && (doc.quarantined === true || doc.writeInFlight === true)) {
          return {
            isQuarantined: true,
            reason: doc.quarantineReason || doc.writeInFlightOp || 'writeInFlight marker active',
            quarantinedAt: doc.quarantinedAt || doc.writeInFlightAt,
            quarantinedBy: doc.quarantinedBy || doc.holder,
          };
        }
        return { isQuarantined: false };
      } catch (err: any) {
        console.error(
          `[DistributedSyncLockService] Database error querying quarantine status for "${lockKey}":`,
          err?.message || err
        );
        return { isQuarantined: true, reason: 'Database error querying quarantine status' };
      }
    }

    const mem = this.inMemoryLocks.get(lockKey);
    if (mem && (mem.quarantined === true || mem.writeInFlight === true)) {
      return {
        isQuarantined: true,
        reason: mem.quarantineReason || mem.writeInFlightOp || 'writeInFlight marker active',
        quarantinedAt: mem.quarantinedAt || mem.writeInFlightAt,
        quarantinedBy: mem.quarantinedBy || mem.holder,
      };
    }
    return { isQuarantined: false };
  }

  /**
   * Explicit operator clearance of a quarantined or writeInFlight lock.
   *
   * Safety Invariants:
   * 1. Requires explicit non-empty operator identity (clearedBy) and documented reason (notes).
   * 2. Atomic and conditional: operates ONLY on locks that are currently quarantined or have writeInFlight set.
   * 3. Idempotent: repeated or concurrent clearance attempts safely return false without clobbering.
   */
  static async clearQuarantine(
    lockKey: string,
    clearedBy: string,
    notes?: string
  ): Promise<boolean> {
    if (!clearedBy || typeof clearedBy !== 'string' || clearedBy.trim() === '') {
      throw new Error('clearQuarantine requires an authorized operator identity (clearedBy).');
    }
    if (!notes || typeof notes !== 'string' || notes.trim() === '') {
      throw new Error('clearQuarantine requires a documented operational reason/notes.');
    }

    const client = this.dbClient;
    const now = new Date();

    if (this.shouldUseDatabaseLock()) {
      if (typeof client?.$runCommandRaw !== 'function') {
        return false;
      }

      try {
        const result: any = await client.$runCommandRaw({
          findAndModify: 'job_sync_locks',
          query: {
            _id: lockKey,
            $or: [{ quarantined: true }, { writeInFlight: true }],
          },
          update: {
            $set: {
              locked: false,
              quarantined: false,
              writeInFlight: false,
              clearedAt: now,
              clearedBy: clearedBy.trim(),
              clearanceNotes: notes.trim(),
            },
          },
          new: true,
          maxTimeMS: 5000,
        });

        // Returns true ONLY if a quarantined/writeInFlight lock document was matched and updated
        return Boolean(result && result.value);
      } catch (err: any) {
        console.error(
          `[DistributedSyncLockService] Database error clearing quarantine for "${lockKey}":`,
          err?.message || err
        );
        return false;
      }
    }

    const mem = this.inMemoryLocks.get(lockKey);
    if (!mem || (!mem.quarantined && !mem.writeInFlight)) {
      return false;
    }

    mem.quarantined = false;
    mem.writeInFlight = false;
    mem.expiresAt = 0;
    return true;
  }

  /**
   * Helper that executes an async function within an automatically managed distributed lock.
   */
  static async withLock<T>(
    lockKey: string,
    ttlMs: number,
    action: (workerId: string) => Promise<T>,
    options?: WithLockOptions
  ): Promise<T> {
    const workerId = this.generateWorkerId();
    const acquired = await this.acquireLock(lockKey, ttlMs, workerId);

    if (!acquired) {
      throw new SyncConflictError(
        `Synchronization already in progress for "${lockKey}". Try again after current run completes.`,
        lockKey
      );
    }

    let didFail = false;
    let actionError: any = null;

    try {
      return await action(workerId);
    } catch (err: any) {
      didFail = true;
      actionError = err;
      throw err;
    } finally {
      const shouldRetain =
        didFail &&
        options?.retainLockOnError &&
        (typeof options.retainLockOnError === 'function'
          ? options.retainLockOnError(actionError)
          : options.retainLockOnError === true);

      if (shouldRetain) {
        console.warn(
          `[DistributedSyncLockService] Lock "${lockKey}" held by "${workerId}" will enter PERSISTENT QUARANTINE to protect against ambiguous in-flight writes. Operator clearance required.`
        );
        const persisted = await this.setQuarantine(
          lockKey,
          workerId,
          `Ambiguous database write timeout/network failure: ${actionError?.message || actionError}`
        );
        if (!persisted) {
          console.error(
            `[DistributedSyncLockService] CRITICAL SAFETY HAZARD: Failed to persist quarantine for "${lockKey}" to database! Lock will NOT be released, but persistent quarantine could not be confirmed in MongoDB.`
          );
        }
      } else {
        await this.releaseLock(lockKey, workerId);
      }
    }
  }
}
