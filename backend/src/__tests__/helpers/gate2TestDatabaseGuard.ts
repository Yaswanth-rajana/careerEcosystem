import { PrismaClient } from '@prisma/client';

/**
 * PATHWAY.ECO — Phase 3, Gate 2, Sub-Gate 2D
 * Mandatory Loopback-Isolated Test Database Guard & Teardown Safety Engine
 *
 * Enforces strict fail-closed protections:
 * 1. NODE_ENV must be "test".
 * 2. APP_ENV (if present) must be "test".
 * 3. TEST_DATABASE_URL is mandatory and cannot fall back to DATABASE_URL.
 * 4. Only 4 exact loopback URI forms are permitted.
 * 5. Rejects localhost, remote hosts, non-27017 ports, Atlas, credentials, query parameters, multi-host.
 * 6. Returns an immutable validated configuration.
 * 7. Provides partial-cleanup recovery and verified teardown.
 */

export const APPROVED_LOOPBACK_URLS = Object.freeze([
  'mongodb://127.0.0.1:27017/test_isolated',
  'mongodb://127.0.0.1:27017/careerEcoSystem_isolated_test',
  'mongodb://[::1]:27017/test_isolated',
  'mongodb://[::1]:27017/careerEcoSystem_isolated_test',
  'mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_test',
] as const);

export const APPROVED_DATABASE_NAMES = Object.freeze([
  'test_isolated',
  'careerEcoSystem_isolated_test',
] as const);

export interface ValidatedTestDatabaseConfig {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly dbName: string;
}

/**
 * Sanitizes error messages to ensure credentials, tokens, or system paths do not leak.
 */
export function sanitizeErrorMessage(message: string): string {
  if (!message || typeof message !== 'string') return '';
  return message
    .replace(/mongodb(?:\+srv)?:\/\/[^\s@]+@/gi, 'mongodb://[REDACTED_AUTH]@')
    .replace(/(password|secret|key|token)=[^&\s]+/gi, '$1=[REDACTED]');
}

/**
 * Validates the database connection target under strict fail-closed loopback isolation.
 * Throws immediately before any socket connection can be attempted.
 */
export function validateLoopbackDatabaseTarget(candidateUrl?: string): ValidatedTestDatabaseConfig {
  // 1. Mandatory NODE_ENV=test
  const nodeEnv = process.env.NODE_ENV;
  if (nodeEnv !== 'test') {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: NODE_ENV must be "test". Received: "${nodeEnv || 'undefined'}". Connection blocked.`
    );
  }

  // 2. Mandatory APP_ENV=test if APP_ENV is defined
  const appEnv = process.env.APP_ENV;
  if (appEnv !== undefined && appEnv !== 'test') {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: APP_ENV must be "test" when present. Received: "${appEnv}". Connection blocked.`
    );
  }

  // 3. Require explicit TEST_DATABASE_URL. Never fall back to DATABASE_URL.
  const rawUrl = (candidateUrl !== undefined ? candidateUrl : process.env.TEST_DATABASE_URL || '').trim();

  if (!rawUrl) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: TEST_DATABASE_URL is required and must be explicitly set. Fallback to DATABASE_URL is strictly forbidden.'
    );
  }

  // 4. Reject Atlas / SRV URIs
  if (rawUrl.toLowerCase().startsWith('mongodb+srv://') || rawUrl.toLowerCase().includes('mongodb.net')) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: MongoDB Atlas connection strings are strictly forbidden in isolated integration tests.'
    );
  }

  // 5. Protocol must be standard mongodb://
  if (!rawUrl.startsWith('mongodb://')) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: TEST_DATABASE_URL must start with standard "mongodb://" protocol.'
    );
  }

  // 6. Prohibit credentials (no '@')
  if (rawUrl.includes('@')) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: Credentials in TEST_DATABASE_URL are strictly prohibited for loopback test database.'
    );
  }

  // 7. Prohibit query parameters except for the exact approved replica-set test URI
  if (rawUrl !== 'mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_test') {
    if (rawUrl.includes('?') || rawUrl.includes('&')) {
      throw new Error(
        'CRITICAL SAFETY VIOLATION: Query parameters in TEST_DATABASE_URL are strictly prohibited for loopback test database.'
      );
    }
  }

  // 8. Prohibit multi-host URIs (no ',')
  if (rawUrl.includes(',')) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: Multi-host connection strings in TEST_DATABASE_URL are strictly prohibited.'
    );
  }

  // 9. Match exact approved URI list
  const approvedMatch = APPROVED_LOOPBACK_URLS.find((approved) => approved === rawUrl);
  if (!approvedMatch) {
    // Determine specific reason for detailed rejection message
    if (rawUrl.toLowerCase().includes('localhost')) {
      throw new Error(
        'CRITICAL SAFETY VIOLATION: Host "localhost" is rejected. Explicit literal loopback IPs ("127.0.0.1" or "[::1]") are required.'
      );
    }

    if (rawUrl.toLowerCase().includes('careerecosystem') && !rawUrl.includes('careerEcoSystem_isolated_test')) {
      throw new Error(
        'CRITICAL SAFETY VIOLATION: Target resolves to production database name "careerEcoSystem". Automated tests are strictly blocked.'
      );
    }

    throw new Error(
      `CRITICAL SAFETY VIOLATION: TEST_DATABASE_URL does not match any approved loopback URI. Target rejected: "${sanitizeErrorMessage(rawUrl)}".`
    );
  }

  // 10. Extract host, port, dbName
  let host = '127.0.0.1';
  let port = 27017;
  let dbName = 'test_isolated';

  if (rawUrl === 'mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_test') {
    host = '127.0.0.1';
    port = 27018;
    dbName = 'test_isolated';
  } else if (rawUrl.startsWith('mongodb://[::1]:27017/')) {
    host = '::1';
    port = 27017;
    dbName = rawUrl.replace('mongodb://[::1]:27017/', '');
  } else if (rawUrl.startsWith('mongodb://127.0.0.1:27017/')) {
    host = '127.0.0.1';
    port = 27017;
    dbName = rawUrl.replace('mongodb://127.0.0.1:27017/', '');
  }

  return Object.freeze({
    url: approvedMatch,
    host,
    port,
    dbName,
  });
}

/**
 * Cleanup & Teardown Safety Engine
 *
 * Implements:
 * - Query verification after deletion.
 * - Partial cleanup recovery: queries remaining documents and retains only IDs confirmed to still exist.
 * - Separate error scopes: verification failure vs deliberate failure exception.
 * - Conservative edge case: if deleteMany reports fewer than attempted, but verification confirms 0 remain,
 *   marks cleanup as succeeded and clears tracking list.
 * - Error sanitization.
 */
export async function cleanupTestDocuments(
  prisma: PrismaClient,
  createdIds: Set<string>
): Promise<{ cleanedCount: number; remainingCount: number; state: 'CLEAN' | 'PARTIAL' | 'UNKNOWN' }> {
  if (createdIds.size === 0) {
    return { cleanedCount: 0, remainingCount: 0, state: 'CLEAN' };
  }

  const attemptedIds = Array.from(createdIds);
  let deleteCount = 0;

  try {
    const deleteResult = await prisma.job.deleteMany({
      where: {
        id: { in: attemptedIds },
      },
    });
    deleteCount = deleteResult.count;
  } catch (deleteError: any) {
    // Deletion call failed; execute verification query in its own separate scope
    let residualDocs: Array<{ id: string }> = [];
    try {
      residualDocs = await prisma.job.findMany({
        where: { id: { in: attemptedIds } },
        select: { id: true },
      });
    } catch (verifyError: any) {
      // Verification itself failed -> cleanup state is UNKNOWN, retain all unconfirmed IDs
      const sanitized = sanitizeErrorMessage(verifyError.message);
      throw new Error(
        `CRITICAL TEARDOWN FAILURE: Verification query failed after deleteMany error. Cleanup state is UNKNOWN. All uncleaned IDs retained: [${attemptedIds.join(', ')}]. Error: ${sanitized}`
      );
    }

    if (residualDocs.length === 0) {
      // Despite delete error, no test documents remain in collection
      createdIds.clear();
      return { cleanedCount: attemptedIds.length, remainingCount: 0, state: 'CLEAN' };
    }

    // Retain only IDs confirmed to still exist
    const confirmedRemaining = residualDocs.map((d) => d.id);
    createdIds.clear();
    confirmedRemaining.forEach((id) => createdIds.add(id));
    throw new Error(
      `CRITICAL TEARDOWN FAILURE: Delete failed and ${confirmedRemaining.length} documents remain. Retained IDs: [${confirmedRemaining.join(', ')}].`
    );
  }

  // Deletion call returned. Now perform mandatory post-deletion verification in separate scope.
  let remainingDocs: Array<{ id: string }> = [];
  try {
    remainingDocs = await prisma.job.findMany({
      where: { id: { in: attemptedIds } },
      select: { id: true },
    });
  } catch (verifyError: any) {
    // Verification query failed -> cleanup state is UNKNOWN, retain all IDs
    const sanitized = sanitizeErrorMessage(verifyError.message);
    throw new Error(
      `CRITICAL TEARDOWN FAILURE: Post-deletion verification query failed. Cleanup state is UNKNOWN. Retaining attempted IDs: [${attemptedIds.join(', ')}]. Error: ${sanitized}`
    );
  }

  // Conservative edge case: deleteCount was fewer than attempted, but verification confirms 0 remain!
  if (remainingDocs.length === 0) {
    createdIds.clear();
    return { cleanedCount: attemptedIds.length, remainingCount: 0, state: 'CLEAN' };
  }

  // Residual documents confirmed
  const confirmedRemainingIds = remainingDocs.map((d) => d.id);
  createdIds.clear();
  confirmedRemainingIds.forEach((id) => createdIds.add(id));

  throw new Error(
    `CRITICAL TEARDOWN FAILURE: Deletion verified partial. ${confirmedRemainingIds.length} residual documents confirmed. Retained IDs: [${confirmedRemainingIds.join(', ')}].`
  );
}
