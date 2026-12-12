#!/usr/bin/env node
/**
 * Production MongoDB Index Protection & Schema Sync CLI Guard
 *
 * Pre-execution validation for `prisma db push` across all repository workflows.
 * Prevents accidental dropping of the production partial unique index:
 *   "uniq_job_source_externalId_string" on "careerEcoSystem.Job"
 *
 * Multi-layer safeguards:
 * - Checks --url CLI argument
 * - Checks DATABASE_URL, PRISMA_DATABASE_URL, and MONGODB_URI
 * - Checks candidate .env files when unset in shell environment
 * - Checks NODE_ENV, APP_ENV, ENVIRONMENT, VERCEL_ENV, RENDER_ENV, and DEPLOY_ENV
 * - Inspects target database name (blocks "careerEcoSystem" case-insensitively)
 * - Inspects target host (blocks remote MongoDB Atlas *.mongodb.net clusters)
 * - Supports both pre-hook invocation and CLI wrapper mode (`--cli-wrapper`)
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PROTECTED_INDEX = {
  collection: 'Job',
  database: 'careerEcoSystem',
  indexName: 'uniq_job_source_externalId_string',
  keys: { source: 1, externalId: 1 },
  options: {
    unique: true,
    partialFilterExpression: { externalId: { $type: 'string' } },
  },
};

const SCHEMA_INDEX = {
  declaration: '@@index([source, externalId])',
  schemaPath: 'backend/prisma/schema.prisma',
};

function extractUrlFromArgs(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--url=')) {
      return arg.slice(6);
    }
    if (arg === '--url' && i + 1 < args.length) {
      return args[i + 1];
    }
  }
  return null;
}

function findRepoRoot(startDir = process.cwd()) {
  let cur = path.resolve(startDir);
  while (cur !== path.dirname(cur)) {
    const pkgPath = path.join(cur, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg && pkg.workspaces) {
          return cur;
        }
      } catch {}
    }
    cur = path.dirname(cur);
  }
  return path.resolve(__dirname, '../..');
}

function loadCandidateEnvFiles(cwd = process.cwd()) {
  const repoRoot = findRepoRoot(cwd);
  const candidateEnvPaths = [
    path.resolve(repoRoot, '.env.local'),
    path.resolve(repoRoot, 'backend/.env.local'),
    path.resolve(repoRoot, '.env'),
    path.resolve(repoRoot, 'backend/.env'),
  ];

  const loaded = {};

  for (const envPath of candidateEnvPaths) {
    if (fs.existsSync(envPath)) {
      try {
        const content = fs.readFileSync(envPath, 'utf8');
        for (const line of content.split('\n')) {
          const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
          if (match) {
            let val = (match[2] || '').trim();
            if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
            if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
            if (!loaded[match[1]]) {
              loaded[match[1]] = val;
            }
          }
        }
      } catch {}
    }
  }

  return loaded;
}

function resolveEffectiveUrl(explicitUrl, env = process.env, args = process.argv, loadFiles = true) {
  if (explicitUrl && explicitUrl.trim()) {
    return { url: explicitUrl.trim(), source: 'explicit_argument' };
  }

  const cliUrl = extractUrlFromArgs(args);
  if (cliUrl && cliUrl.trim()) {
    return { url: cliUrl.trim(), source: 'cli_flag_url' };
  }

  if (env.DATABASE_URL && env.DATABASE_URL.trim()) {
    return { url: env.DATABASE_URL.trim(), source: 'env_DATABASE_URL' };
  }
  if (env.PRISMA_DATABASE_URL && env.PRISMA_DATABASE_URL.trim()) {
    return { url: env.PRISMA_DATABASE_URL.trim(), source: 'env_PRISMA_DATABASE_URL' };
  }
  if (env.MONGODB_URI && env.MONGODB_URI.trim()) {
    return { url: env.MONGODB_URI.trim(), source: 'env_MONGODB_URI' };
  }

  if (loadFiles) {
    const fileEnvs = loadCandidateEnvFiles();
    if (fileEnvs.DATABASE_URL && fileEnvs.DATABASE_URL.trim()) {
      return { url: fileEnvs.DATABASE_URL.trim(), source: 'dot_env_DATABASE_URL' };
    }
    if (fileEnvs.PRISMA_DATABASE_URL && fileEnvs.PRISMA_DATABASE_URL.trim()) {
      return { url: fileEnvs.PRISMA_DATABASE_URL.trim(), source: 'dot_env_PRISMA_DATABASE_URL' };
    }
    if (fileEnvs.MONGODB_URI && fileEnvs.MONGODB_URI.trim()) {
      return { url: fileEnvs.MONGODB_URI.trim(), source: 'dot_env_MONGODB_URI' };
    }
  }

  return { url: '', source: 'none' };
}

function detectProductionEnvironment(env = process.env) {
  const prodKeywords = ['production', 'prod'];
  const candidates = [
    { name: 'NODE_ENV', val: env.NODE_ENV },
    { name: 'APP_ENV', val: env.APP_ENV },
    { name: 'ENVIRONMENT', val: env.ENVIRONMENT },
    { name: 'VERCEL_ENV', val: env.VERCEL_ENV },
    { name: 'RENDER_ENV', val: env.RENDER_ENV },
    { name: 'DEPLOY_ENV', val: env.DEPLOY_ENV },
  ];

  for (const c of candidates) {
    if (c.val && prodKeywords.includes(c.val.toLowerCase().trim())) {
      return { isProduction: true, variable: c.name, value: c.val };
    }
  }

  return { isProduction: false };
}

function extractDatabaseName(url) {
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

function extractSanitizedHost(url) {
  if (!url || typeof url !== 'string' || !url.trim()) return null;
  const trimmed = url.trim();

  try {
    const sanitized = trimmed.replace(/^(mongodb(?:\+srv)?):\/\//i, 'http://');
    const parsed = new URL(sanitized);
    return parsed.host || null;
  } catch {
    const match = trimmed.match(/@([^/?]+)/);
    return match ? match[1] : null;
  }
}

function evaluateTarget(url, env = process.env, args = process.argv, loadFiles = false) {
  const { url: effectiveUrl, source: effectiveUrlSource } = resolveEffectiveUrl(url, env, args, loadFiles);
  const dbName = extractDatabaseName(effectiveUrl);
  const sanitizedHost = extractSanitizedHost(effectiveUrl);
  const reasons = [];

  if (!effectiveUrl) {
    reasons.push('DATABASE_URL is missing or empty.');
    return { isSafe: false, reasons, dbName, sanitizedHost, effectiveUrl, effectiveUrlSource };
  }

  const prodEnv = detectProductionEnvironment(env);
  if (prodEnv.isProduction) {
    reasons.push(`Environment is explicitly configured for production (${prodEnv.variable}="${prodEnv.value}").`);
  }

  if (dbName && (dbName.toLowerCase() === 'careerecosystem' || dbName.toLowerCase() === 'contunity_production')) {
    reasons.push(`Target database name "${dbName}" matches a protected production database.`);
  }

  if (sanitizedHost && /mongodb\.net/i.test(sanitizedHost)) {
    reasons.push(`Target host "${sanitizedHost}" matches remote MongoDB Atlas production cluster (*.mongodb.net).`);
  }

  return {
    isSafe: reasons.length === 0,
    reasons,
    dbName,
    sanitizedHost,
    effectiveUrl,
    effectiveUrlSource,
  };
}

function formatErrorMessage(evaluation) {
  const reasonsFormatted = evaluation.reasons.map((r) => `  - ${r}`).join('\n');

  return (
    `\n================================================================================\n` +
    `CRITICAL PRODUCTION SAFETY GUARD: SCHEMA SYNCHRONIZATION BLOCKED\n` +
    `================================================================================\n` +
    `Target Host:     ${evaluation.sanitizedHost || 'UNKNOWN'}\n` +
    `Target Database: ${evaluation.dbName || 'UNKNOWN'}\n` +
    `Resolved Via:    ${evaluation.effectiveUrlSource}\n` +
    `Detection Triggers:\n${reasonsFormatted}\n\n` +
    `BLOCKED OPERATION: "prisma db push" is strictly forbidden against production.\n\n` +
    `PROTECTED PRODUCTION INDEX:\n` +
    `  Collection:  ${PROTECTED_INDEX.collection}\n` +
    `  Index Name:  ${PROTECTED_INDEX.indexName}\n` +
    `  Keys:        ${JSON.stringify(PROTECTED_INDEX.keys)}\n` +
    `  Options:     ${JSON.stringify(PROTECTED_INDEX.options)}\n\n` +
    `SCHEMA DIVERGENCE DETAIL:\n` +
    `  Prisma schema (${SCHEMA_INDEX.schemaPath}) declares:\n` +
    `    ${SCHEMA_INDEX.declaration}\n` +
    `  Prisma Schema Language (PSL) does NOT support MongoDB partialFilterExpressions.\n` +
    `  Executing "prisma db push" against production compares schema declarations with\n` +
    `  live MongoDB indexes and will DROP or OVERWRITE "${PROTECTED_INDEX.indexName}",\n` +
    `  permanently destroying job deduplication guarantees on aggregated jobs.\n\n` +
    `SAFEGUARD DIRECTIVES:\n` +
    `  1. Schema pushes against production are permanently blocked in all workflows.\n` +
    `  2. Production index changes must be executed via controlled administrative scripts.\n` +
    `  3. For local development or testing, use an isolated database (e.g. "test_isolated").\n` +
    `================================================================================\n`
  );
}

function runGuard() {
  const args = process.argv.slice(2);
  const isWrapperMode = args.includes('--cli-wrapper');

  if (isWrapperMode) {
    // Strip --cli-wrapper and inspect the underlying command
    const remainingArgs = args.filter((a) => a !== '--cli-wrapper');
    const isPushCommand = remainingArgs.some((a) => a === 'db') && remainingArgs.some((a) => a === 'push');

    const evaluation = evaluateTarget(undefined, process.env, process.argv, true);

    if (isPushCommand) {
      if (!evaluation.isSafe) {
        console.error(formatErrorMessage(evaluation));
        process.exit(1);
      }
    }

    // Safe command or non-push command: delegate to target binary with propagated DATABASE_URL
    const childEnv = { ...process.env };
    if (evaluation.effectiveUrl && !childEnv.DATABASE_URL) {
      childEnv.DATABASE_URL = evaluation.effectiveUrl;
    }

    const binary = remainingArgs[0] || 'prisma';
    const binaryArgs = remainingArgs.slice(1);
    const result = spawnSync(binary, binaryArgs, { stdio: 'inherit', env: childEnv });
    process.exit(result.status || 0);
  }

  // Pre-hook guard mode (default)
  const evaluation = evaluateTarget(undefined, process.env, process.argv, true);

  if (!evaluation.isSafe) {
    console.error(formatErrorMessage(evaluation));
    process.exit(1);
  }

  if (evaluation.effectiveUrl && !process.env.DATABASE_URL) {
    process.env.DATABASE_URL = evaluation.effectiveUrl;
  }

  console.log(
    `[SchemaSyncGuard] Schema synchronization PERMITTED.\n` +
    `  Target Database: "${evaluation.dbName || 'unnamed'}"\n` +
    `  Target Host:     "${evaluation.sanitizedHost || 'local'}"\n` +
    `  Resolved Via:    ${evaluation.effectiveUrlSource}\n` +
    `  Status: Safe non-production/isolated development target.\n`
  );

  process.exit(0);
}

// Only execute when invoked directly via CLI
if (require.main === module) {
  runGuard();
}

module.exports = {
  PROTECTED_INDEX,
  SCHEMA_INDEX,
  findRepoRoot,
  extractDatabaseName,
  extractSanitizedHost,
  extractUrlFromArgs,
  loadCandidateEnvFiles,
  resolveEffectiveUrl,
  detectProductionEnvironment,
  evaluateTarget,
  formatErrorMessage,
};
