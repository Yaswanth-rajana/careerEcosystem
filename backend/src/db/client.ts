// 1. envLoader MUST execute before @prisma/client is loaded so that
// .env.local takes strict precedence before Prisma Client's internal dotenv can load base .env
import './envLoader';
import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';

export {
  findRepositoryRoot,
  parseEnvFile,
  loadEnvironmentVariables,
  PROTECTED_DEPLOYMENT_KEYS,
} from './envLoader';

/**
 * Extracts and normalizes the target MongoDB database name from a connection URI.
 * Handles mongodb:// and mongodb+srv:// formats cleanly without exposing credentials.
 */
export function extractDatabaseName(url?: string): string | null {
  if (!url || typeof url !== 'string' || !url.trim()) return null;
  const trimmed = url.trim();

  try {
    const sanitized = trimmed.replace(/^(mongodb(?:\+srv)?):\/\//i, 'http://');
    const parsed = new URL(sanitized);
    const dbPath = parsed.pathname.replace(/^\//, '').trim();
    if (!dbPath) return null;
    return decodeURIComponent(dbPath);
  } catch {
    const match = trimmed.match(/(?:mongodb(?:\+srv)?:\/\/[^/]+\/)([^?&/]+)/i);
    return match ? decodeURIComponent(match[1].trim()) : null;
  }
}

/**
 * Extracts host (with port if present) from a connection URI without credentials.
 */
export function extractSanitizedHost(url?: string): string | null {
  if (!url || typeof url !== 'string' || !url.trim()) return null;
  const trimmed = url.trim();

  try {
    const sanitized = trimmed.replace(/^(mongodb(?:\+srv)?):\/\//i, 'http://');
    const parsed = new URL(sanitized);
    return parsed.host || null;
  } catch {
    const match = trimmed.match(/(?:mongodb(?:\+srv)?:\/\/)(?:[^@]+@)?([^/?]+)/i);
    return match ? match[1] : null;
  }
}

/**
 * Extracts normalized hostname (without port) from a connection URI.
 */
export function extractHostname(url?: string): string | null {
  if (!url || typeof url !== 'string' || !url.trim()) return null;
  const trimmed = url.trim();

  try {
    const sanitized = trimmed.replace(/^(mongodb(?:\+srv)?):\/\//i, 'http://');
    const parsed = new URL(sanitized);
    return parsed.hostname || null;
  } catch {
    const host = extractSanitizedHost(url);
    if (!host) return null;
    return host.split(':')[0] || null;
  }
}

/**
 * Extracts replicaSet parameter from a connection URI query string.
 */
export function extractReplicaSet(url?: string): string | null {
  if (!url || typeof url !== 'string' || !url.trim()) return null;
  const trimmed = url.trim();

  try {
    const sanitized = trimmed.replace(/^(mongodb(?:\+srv)?):\/\//i, 'http://');
    const parsed = new URL(sanitized);
    return parsed.searchParams.get('replicaSet');
  } catch {
    const match = trimmed.match(/[?&]replicaSet=([^&#]+)/i);
    return match ? decodeURIComponent(match[1]) : null;
  }
}

/**
 * Production and Development Database Isolation Guard.
 *
 * Invariants:
 * 1. Priority routing: In test mode, TEST_DATABASE_URL strictly takes precedence over DATABASE_URL.
 * 2. Works independently: A valid TEST_DATABASE_URL works even when DATABASE_URL is completely unset.
 * 3. Fails fast: Missing or malformed test database configuration fails safely with an informative error.
 * 4. Production database targets are always rejected during tests.
 * 5. Development Isolation:
 *    - In development mode (NODE_ENV !== 'production' && NODE_ENV !== 'test'),
 *      or when REQUIRE_ISOLATED_DEV_DB === 'true':
 *      - Host must be 127.0.0.1 or localhost.
 *      - Database name must be 'pathway_jobs_dev'.
 *      - Replica set must be 'rs_dev'.
 *      - Remote MongoDB Atlas or remote hosts are strictly rejected.
 *      - Fallback to 'careerEcoSystem' is strictly rejected.
 * 6. Production execution preserves standard production database connectivity.
 * 7. Security: Never logs credentials, tokens, or raw connection strings with secrets.
 */
export function validateDatabaseTarget(candidateUrl?: string): string {
  const deploymentEnv = process.env.DEPLOYMENT_ENV?.trim().toLowerCase();
  const isStaging = deploymentEnv === 'staging';
  if (isStaging) {
    // Staging strictly requires an explicit DATABASE_URL targeting contunity_staging.
    // Never falls back to TEST_DATABASE_URL, PROD_URL, or .env production credentials.
    const stagingUrl = (candidateUrl || process.env.DATABASE_URL || '').trim();
    if (!stagingUrl) {
      throw new Error(
        'CRITICAL SAFETY VIOLATION: DATABASE_URL is required when DEPLOYMENT_ENV=staging. ' +
        'Staging cannot fall back to TEST_DATABASE_URL or implicit .env files.'
      );
    }
    if (!/^mongodb(?:\+srv)?:\/\//i.test(stagingUrl)) {
      throw new Error('CRITICAL SAFETY VIOLATION: Staging DATABASE_URL is not a valid MongoDB URI.');
    }
    const stagingDbName = extractDatabaseName(stagingUrl);
    if (!stagingDbName || stagingDbName !== 'contunity_staging') {
      throw new Error(
        `CRITICAL SAFETY VIOLATION: Staging target database "${stagingDbName || 'missing'}" is invalid. ` +
        'Expected "contunity_staging" (production and all other databases are blocked).'
      );
    }
    return stagingUrl;
  }

  if (deploymentEnv === 'production') {
    // Production strictly requires PROD_URL targeting contunity_production.
    // Never silently falls back to DATABASE_URL or legacy careerEcoSystem.
    const prodUrl = (candidateUrl || process.env.PROD_URL || '').trim();
    if (!prodUrl) {
      throw new Error(
        'CRITICAL SAFETY VIOLATION: PROD_URL is required when DEPLOYMENT_ENV=production. ' +
        'Production cannot fall back to DATABASE_URL.'
      );
    }
    if (!/^mongodb(?:\+srv)?:\/\//i.test(prodUrl)) {
      throw new Error('CRITICAL SAFETY VIOLATION: PROD_URL is not a valid MongoDB URI.');
    }
    const prodDbName = extractDatabaseName(prodUrl);
    if (!prodDbName || prodDbName !== 'contunity_production') {
      throw new Error(
        `CRITICAL SAFETY VIOLATION: Production target database "${prodDbName || 'missing'}" is invalid. ` +
        'Expected "contunity_production" (legacy "careerEcoSystem", staging, and all other databases are blocked).'
      );
    }
    return prodUrl;
  }

  const isTest = process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test';

  if (isTest) {
    // 1. In test mode, TEST_DATABASE_URL takes strict precedence over DATABASE_URL
    const envTestUrl = process.env.TEST_DATABASE_URL?.trim();
    if (envTestUrl && envTestUrl.length > 0) {
      const testDbName = extractDatabaseName(envTestUrl);

      if (!testDbName) {
        throw new Error(
          'CRITICAL SAFETY VIOLATION: TEST_DATABASE_URL is malformed or does not specify a valid database name. Automated tests are blocked.'
        );
      }

      if (testDbName.toLowerCase() === 'careerecosystem' || testDbName.toLowerCase() === 'contunity_production') {
        throw new Error(
          `CRITICAL SAFETY VIOLATION: TEST_DATABASE_URL resolves to the production database "${testDbName}". Automated tests are strictly forbidden from connecting to production.`
        );
      }

      return envTestUrl;
    }

    // 2. If TEST_DATABASE_URL is not set, inspect candidateUrl or process.env.DATABASE_URL
    const effectiveCandidate = (candidateUrl || process.env.DATABASE_URL || '').trim();

    if (!effectiveCandidate) {
      throw new Error(
        'CRITICAL SAFETY VIOLATION: Test database configuration is missing or invalid. Automated tests are blocked.'
      );
    }

    const candidateDbName = extractDatabaseName(effectiveCandidate);

    if (!candidateDbName) {
      throw new Error(
        'CRITICAL SAFETY VIOLATION: Test database configuration is malformed or does not specify a valid database name. Automated tests are blocked.'
      );
    }

    if (candidateDbName.toLowerCase() === 'careerecosystem' || candidateDbName.toLowerCase() === 'contunity_production') {
      throw new Error(
        `CRITICAL SAFETY VIOLATION: Automated tests cannot connect to the production database "${candidateDbName}". ` +
        'Configure an isolated TEST_DATABASE_URL or use mocked in-memory stores.'
      );
    }

    return effectiveCandidate;
  }

  const nodeEnv = process.env.NODE_ENV?.trim().toLowerCase();
  const appEnv = process.env.APP_ENV?.trim().toLowerCase();

  // Trusted deployment-level production designation
  // Cannot be in development or test mode, and requires explicit production flag
  const isProduction =
    (nodeEnv === 'production' || appEnv === 'production') &&
    nodeEnv !== 'development' &&
    nodeEnv !== 'test';
  const requireIsolatedDevDb = process.env.REQUIRE_ISOLATED_DEV_DB === 'true';

  // Production environment execution (when development isolation is not forced)
  if (isProduction && !requireIsolatedDevDb) {
    const targetUrl = (candidateUrl || process.env.DATABASE_URL || '').trim();
    if (!targetUrl) {
      throw new Error('DATABASE_URL environment variable is required.');
    }
    if (!/^mongodb(?:\+srv)?:\/\//i.test(targetUrl)) {
      throw new Error('CRITICAL SAFETY VIOLATION: DATABASE_URL is not a valid MongoDB URI.');
    }
    return targetUrl;
  }

  // Development environment isolation guard
  // Active when NODE_ENV !== 'production' and NODE_ENV !== 'test', or when REQUIRE_ISOLATED_DEV_DB === 'true'
  const targetUrl = (candidateUrl || process.env.DATABASE_URL || '').trim();

  // 1. Missing DATABASE_URL
  if (!targetUrl) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: DATABASE_URL is missing or empty. ' +
      'In development mode, an isolated local replica set is required (mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev).'
    );
  }

  // 2. Invalid MongoDB URI
  if (!/^mongodb(?:\+srv)?:\/\//i.test(targetUrl)) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: DATABASE_URL is not a valid MongoDB URI. Expected scheme mongodb://'
    );
  }

  // 3. Remote MongoDB Atlas / SRV protocol
  if (/^mongodb\+srv:\/\//i.test(targetUrl) || /mongodb\.net/i.test(targetUrl)) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: Remote MongoDB Atlas URI is strictly forbidden in development mode. ' +
      'An isolated local replica set is required (mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev).'
    );
  }

  // 4. Remote MongoDB hosts
  const hostname = extractHostname(targetUrl)?.toLowerCase();
  if (!hostname) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: DATABASE_URL does not contain a valid host. ' +
      'An isolated local replica set is required (mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev).'
    );
  }

  const isLocalHost = hostname === '127.0.0.1' || hostname === 'localhost';
  if (!isLocalHost) {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: Remote MongoDB host "${hostname}" is strictly forbidden in development mode. ` +
      'Only local host ("127.0.0.1" or "localhost") is permitted.'
    );
  }

  // 5. Fallback to production database careerEcoSystem or contunity_production
  const dbName = extractDatabaseName(targetUrl);
  if (dbName && (dbName.toLowerCase() === 'careerecosystem' || dbName.toLowerCase() === 'contunity_production')) {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: Production database "${dbName}" is strictly forbidden in development mode. ` +
      'Expected isolated database "pathway_jobs_dev".'
    );
  }

  // 6. Wrong database name
  if (!dbName) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: DATABASE_URL does not specify a database name. ' +
      'Expected isolated database "pathway_jobs_dev".'
    );
  }

  if (dbName !== 'pathway_jobs_dev') {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: Target database "${dbName}" is invalid for development mode. ` +
      'Expected isolated database "pathway_jobs_dev".'
    );
  }

  // 7. Wrong replica-set name or missing replica set
  const replicaSet = extractReplicaSet(targetUrl);
  if (!replicaSet) {
    throw new Error(
      'CRITICAL SAFETY VIOLATION: Missing "replicaSet" parameter in DATABASE_URL. ' +
      'Prisma MongoDB development requires an isolated replica set (expected "?replicaSet=rs_dev").'
    );
  }

  if (replicaSet !== 'rs_dev') {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: Invalid replicaSet "${replicaSet}". ` +
      'Expected isolated development replica set "rs_dev".'
    );
  }

  // 8. Ambiguous configuration
  if (dbName.includes('/') || dbName.includes('?') || dbName.includes('&')) {
    throw new Error(
      `CRITICAL SAFETY VIOLATION: Ambiguous database name in DATABASE_URL: "${dbName}".`
    );
  }

  return targetUrl;
}

const globalForPrisma = global as unknown as { prisma: PrismaClient };

// Invalidate stale in-memory cached Prisma client if newly generated models are missing
if (
  globalForPrisma.prisma &&
  (!(globalForPrisma.prisma as any).companyInvitation || !(globalForPrisma.prisma as any).offer)
) {
  try {
    (globalForPrisma.prisma as any).$disconnect?.();
  } catch { }
  delete (globalForPrisma as any).prisma;
}

/**
 * Ensures connection URI includes operational bounds (socketTimeoutMS, connectTimeoutMS, serverSelectionTimeoutMS)
 * preventing database client sockets from hanging indefinitely during network anomalies.
 */
export function ensureConnectionTimeoutBounds(url: string): string {
  if (!url || typeof url !== 'string' || !url.trim()) return url;
  const trimmed = url.trim();
  const hasSocketTimeout = /[?&]socketTimeoutMS=/i.test(trimmed);
  const hasConnectTimeout = /[?&]connectTimeoutMS=/i.test(trimmed);
  const hasServerSelectionTimeout = /[?&]serverSelectionTimeoutMS=/i.test(trimmed);
  const hasMaxPoolSize = /[?&]maxPoolSize=/i.test(trimmed);

  if (hasSocketTimeout && hasConnectTimeout && hasServerSelectionTimeout && hasMaxPoolSize) {
    return trimmed;
  }

  const parsedPool = Number.parseInt(process.env.MONGODB_MAX_POOL_SIZE || '', 10);
  const maxPoolSize = Number.isFinite(parsedPool) && parsedPool > 0 ? parsedPool : 10;

  const separator = trimmed.includes('?') ? '&' : '?';
  const additions: string[] = [];
  if (!hasSocketTimeout) additions.push('socketTimeoutMS=20000');
  if (!hasConnectTimeout) additions.push('connectTimeoutMS=10000');
  if (!hasServerSelectionTimeout) additions.push('serverSelectionTimeoutMS=10000');
  if (!hasMaxPoolSize) additions.push(`maxPoolSize=${maxPoolSize}`);

  return `${trimmed}${separator}${additions.join('&')}`;
}

const effectiveDbUrl = ensureConnectionTimeoutBounds(validateDatabaseTarget());

export const db =
  globalForPrisma.prisma ||
  new PrismaClient({
    datasources: {
      db: { url: effectiveDbUrl },
    },
    log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
  });

globalForPrisma.prisma = db;
