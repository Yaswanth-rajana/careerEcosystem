#!/usr/bin/env node
/**
 * Controlled MongoDB Index Preparation Script for CONTUNITY.COM
 *
 * Defaults to --dry-run (read-only inspection). Never drops or alters existing indexes,
 * and explicitly preserves the manual partial unique index `uniq_job_source_externalId_string`.
 *
 * Usage:
 *   node backend/scripts/ensure-production-indexes.js --dry-run
 *   node backend/scripts/ensure-production-indexes.js --apply --confirm-target
 */

const path = require('path');
const { execFileSync } = require('child_process');
const { PrismaClient } = require(require.resolve('@prisma/client', {
  paths: [path.resolve(__dirname, '..'), path.resolve(__dirname, '../..')],
}));

const PRESERVED_INDEX_NAME = 'uniq_job_source_externalId_string';

const DESIRED_INDEXES = [
  // Job discovery, freshness, expiry, and company isolation
  {
    collection: 'Job',
    name: 'idx_job_status_source_publishedAt',
    keys: { status: 1, source: 1, publishedAt: -1 },
    options: { background: true },
  },
  {
    collection: 'Job',
    name: 'idx_job_status_expiresAt',
    keys: { status: 1, expiresAt: 1 },
    options: { background: true },
  },
  {
    collection: 'Job',
    name: 'idx_job_companyId_status',
    keys: { companyId: 1, status: 1 },
    options: { background: true },
  },
  {
    collection: 'Job',
    name: 'idx_job_featured_publishedAt',
    keys: { featured: -1, publishedAt: -1 },
    options: { background: true },
  },
  // SavedJob candidate listing
  {
    collection: 'SavedJob',
    name: 'idx_savedjob_userId_createdAt',
    keys: { userId: 1, createdAt: -1 },
    options: { background: true },
  },
  // JobApplication candidate + recruiter queries
  {
    collection: 'JobApplication',
    name: 'idx_jobapplication_candidateId_createdAt',
    keys: { candidateId: 1, createdAt: -1 },
    options: { background: true },
  },
  {
    collection: 'JobApplication',
    name: 'idx_jobapplication_jobId_status',
    keys: { jobId: 1, status: 1 },
    options: { background: true },
  },
  // Session expiry cleanup
  {
    collection: 'Session',
    name: 'idx_session_expiresAt',
    keys: { expiresAt: 1 },
    options: { background: true },
  },
  // PasswordSetupToken lookup & expiry
  {
    collection: 'PasswordSetupToken',
    name: 'idx_passwordsetuptoken_userId_usedAt',
    keys: { userId: 1, usedAt: 1 },
    options: { background: true },
  },
  {
    collection: 'PasswordSetupToken',
    name: 'idx_passwordsetuptoken_expiresAt',
    keys: { expiresAt: 1 },
    options: { background: true },
  },
  // Distributed RateLimitService collection (uses _id + resetAt in MongoRateLimitProvider)
  {
    collection: 'rate_limits',
    name: 'ttl_ratelimits_resetAt',
    keys: { resetAt: 1 },
    options: { expireAfterSeconds: 0, background: true },
  },
];

// Core Prisma schema unique indexes + preserved partial unique index, used ONLY with --bootstrap-staging on contunity_staging
const STAGING_BOOTSTRAP_INDEXES = [
  {
    collection: 'Job',
    name: PRESERVED_INDEX_NAME,
    keys: { source: 1, externalId: 1 },
    options: { unique: true, partialFilterExpression: { externalId: { $type: 'string' } }, background: true },
  },
  {
    collection: 'User',
    name: 'User_email_key',
    keys: { email: 1 },
    options: { unique: true, background: true },
  },
  {
    collection: 'Session',
    name: 'Session_token_key',
    keys: { token: 1 },
    options: { unique: true, background: true },
  },
  {
    collection: 'PasswordSetupToken',
    name: 'PasswordSetupToken_tokenHash_key',
    keys: { tokenHash: 1 },
    options: { unique: true, background: true },
  },
  {
    collection: 'SavedJob',
    name: 'SavedJob_userId_jobId_key',
    keys: { userId: 1, jobId: 1 },
    options: { unique: true, background: true },
  },
  {
    collection: 'JobApplication',
    name: 'JobApplication_candidateId_jobId_key',
    keys: { candidateId: 1, jobId: 1 },
    options: { unique: true, background: true },
  },
  {
    collection: 'CompanyMember',
    name: 'CompanyMember_companyId_userId_key',
    keys: { companyId: 1, userId: 1 },
    options: { unique: true, background: true },
  },
];

function keysSignature(keyObj) {
  return JSON.stringify(
    Object.entries(keyObj || {}).map(([k, v]) => [k, v])
  );
}

async function listIndexes(prisma, uri, collection) {
  try {
    const res = await prisma.$runCommandRaw({ listIndexes: collection, cursor: {} });
    return res?.cursor?.firstBatch || [];
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('Unknown tagged value')) {
      try {
        const out = execFileSync(
          'mongosh',
          [uri, '--quiet', '--eval', `JSON.stringify(db.getCollection(${JSON.stringify(collection)}).getIndexes())`],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
        const line = out.trim().split('\n').pop() || '[]';
        return JSON.parse(line);
      } catch (shellErr) {
        console.error(`[listIndexes:${collection}] mongosh fallback failed:`, String(shellErr?.message || shellErr));
        return [];
      }
    }
    if (!msg.includes('NamespaceNotFound') && !msg.includes('ns does not exist')) {
      console.error(`[listIndexes:${collection}] error:`, msg);
    }
    return [];
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const apply = args.has('--apply');
  const confirmed = args.has('--confirm-target');
  const stagingFlag = args.has('--staging');
  const bootstrapStaging = args.has('--bootstrap-staging');
  const bootstrapProduction = args.has('--bootstrap-production');
  const dryRun = !apply;

  if (apply && !confirmed) {
    console.error('Refusing to --apply without --confirm-target flag.');
    process.exit(1);
  }

  const deploymentEnv = (process.env.DEPLOYMENT_ENV || '').trim().toLowerCase();
  const isStagingMode = deploymentEnv === 'staging' || stagingFlag || bootstrapStaging;
  const isProductionMode = !isStagingMode && (deploymentEnv === 'production' || bootstrapProduction);

  const uri = isProductionMode
    ? process.env.PROD_URL
    : process.env.DATABASE_URL || process.env.MONGODB_URI;

  if (!uri) {
    console.error(
      isProductionMode
        ? 'PROD_URL must be set when DEPLOYMENT_ENV=production or --bootstrap-production is used (cannot fall back to DATABASE_URL).'
        : 'DATABASE_URL or MONGODB_URI must be set.'
    );
    process.exit(1);
  }

  const dbNameMatch = uri.match(/\/([^/?]+)(?:\?|$)/);
  const dbName = dbNameMatch ? decodeURIComponent(dbNameMatch[1]).trim() : '';

  if (isStagingMode) {
    if (!dbName || dbName !== 'contunity_staging') {
      console.error(
        `[ensure-production-indexes] CRITICAL SAFETY VIOLATION: Staging mode requires database "contunity_staging" (received "${dbName || 'missing'}"). Refusing to touch "${dbName || 'unknown'}".`
      );
      process.exit(1);
    }
  }

  if (isProductionMode) {
    if (!dbName || dbName !== 'contunity_production') {
      console.error(
        `[ensure-production-indexes] CRITICAL SAFETY VIOLATION: Production mode requires database "contunity_production" (received "${dbName || 'missing'}"). Refusing to touch "${dbName || 'unknown'}".`
      );
      process.exit(1);
    }
  }

  const prisma = new PrismaClient({
    datasources: { db: { url: uri } },
  });

  try {
    await prisma.$connect();
    console.log(`[ensure-production-indexes] Connected to database: "${dbName || '(from URI)'}" | mode: ${dryRun ? 'DRY-RUN' : 'APPLY'}${bootstrapStaging ? ' (STAGING-BOOTSTRAP)' : ''}`);

    // 1. Verify preserved manual partial unique index on Job
    const jobIndexes = await listIndexes(prisma, uri, 'Job');
    const preserved = jobIndexes.find((idx) => idx.name === PRESERVED_INDEX_NAME);
    if (preserved) {
      console.log(`[PRESERVED] Found ${PRESERVED_INDEX_NAME}: ${JSON.stringify(preserved.key)} partialFilter=${JSON.stringify(preserved.partialFilterExpression || null)}`);
    } else {
      console.warn(`[WARNING] Preserved index "${PRESERVED_INDEX_NAME}" was NOT found on Job collection.`);
    }

    // 2. Inspect existing indexes per collection & plan idempotent additions
    const targetSpecs =
      bootstrapStaging || bootstrapProduction
        ? [...STAGING_BOOTSTRAP_INDEXES, ...DESIRED_INDEXES]
        : DESIRED_INDEXES;
    const collections = Array.from(new Set(targetSpecs.map((i) => i.collection)));
    const existingByCol = new Map();
    for (const col of collections) {
      existingByCol.set(col, col === 'Job' ? jobIndexes : await listIndexes(prisma, uri, col));
    }

    const planned = [];
    const alreadyPresent = [];

    for (const spec of targetSpecs) {
      const existing = existingByCol.get(spec.collection) || [];
      const targetSig = keysSignature(spec.keys);
      const match = existing.find(
        (idx) => idx.name === spec.name || keysSignature(idx.key) === targetSig
      );
      if (match) {
        alreadyPresent.push({ spec, existingName: match.name });
      } else {
        planned.push(spec);
      }
    }

    console.log(`\nAlready present (${alreadyPresent.length}):`);
    for (const item of alreadyPresent) {
      console.log(`  - ${item.spec.collection}.${item.existingName} (${JSON.stringify(item.spec.keys)})`);
    }

    console.log(`\nMissing / planned (${planned.length}):`);
    for (const spec of planned) {
      console.log(`  + ${spec.collection}.${spec.name}: keys=${JSON.stringify(spec.keys)} options=${JSON.stringify(spec.options)}`);
      if (!dryRun) {
        await prisma.$runCommandRaw({
          createIndexes: spec.collection,
          indexes: [
            {
              key: spec.keys,
              name: spec.name,
              ...spec.options,
            },
          ],
        });
        console.log(`    -> Created: ${spec.name}`);
      }
    }

    console.log('\nRollback commands (if needed):');
    if (planned.length === 0) {
      console.log('  (none — no new indexes planned)');
    } else {
      for (const spec of planned) {
        console.log(`  db.getCollection("${spec.collection}").dropIndex("${spec.name}");`);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('[ensure-production-indexes] Fatal error:', err);
  process.exit(1);
});
