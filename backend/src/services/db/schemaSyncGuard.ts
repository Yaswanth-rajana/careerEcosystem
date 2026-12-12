/**
 * Production MongoDB Index Protection & Schema Sync Guard
 *
 * Safety Invariants:
 * 1. Live Production Index Protection:
 *    The production collection `careerEcoSystem.Job` contains the partial unique index:
 *      Index Name: "uniq_job_source_externalId_string"
 *      Keys:       { source: 1, externalId: 1 }
 *      Options:    { unique: true, partialFilterExpression: { externalId: { $type: "string" } } }
 *
 * 2. Prisma Schema Divergence:
 *    `backend/prisma/schema.prisma` declares `@@index([source, externalId])`.
 *    Prisma Schema Language (PSL) has no syntax or support for MongoDB partialFilterExpressions.
 *    Consequently, running `prisma db push` against production will drop or weaken the
 *    partial unique index, destroying external job deduplication.
 *
 * 3. Fail-Closed Enforcement:
 *    Schema synchronization (`prisma db push`) MUST fail closed and be permanently blocked
 *    whenever the target database is production (`careerEcoSystem`), an Atlas cluster (`*.mongodb.net`),
 *    or when running under any production deployment environment variable.
 *
 * 4. Multi-Source Environment Variable Resolution:
 *    Consistently resolves target database from Prisma datasource configuration (`DATABASE_URL`,
 *    `PRISMA_DATABASE_URL`, `MONGODB_URI`, `--url` CLI argument, and candidate `.env` files).
 *
 * 5. Multi-Platform Production Environment Detection:
 *    Recognizes `NODE_ENV`, `APP_ENV`, `ENVIRONMENT`, `VERCEL_ENV`, `RENDER_ENV`, and `DEPLOY_ENV`.
 *
 * 6. Local Development Usability:
 *    Local isolated databases (e.g. `test_isolated`, `localhost`, `127.0.0.1`) are permitted.
 */

import fs from 'fs';
import path from 'path';

export const PROTECTED_INDEX_SPECIFICATION = {
  collection: 'Job',
  database: 'careerEcoSystem',
  indexName: 'uniq_job_source_externalId_string',
  keys: { source: 1, externalId: 1 },
  options: {
    unique: true,
    partialFilterExpression: { externalId: { $type: 'string' } },
  },
  description:
    'Partial unique index on { source: 1, externalId: 1 } where externalId is a string. ' +
    'Guarantees mutual exclusion for external ingestion jobs while permitting DIRECT jobs with null externalId.',
};

export const PRISMA_SCHEMA_INDEX_SPECIFICATION = {
  model: 'Job',
  declaration: '@@index([source, externalId])',
  schemaPath: 'backend/prisma/schema.prisma',
  keys: { source: 1, externalId: 1 },
  options: {
    unique: false,
    partialFilterExpression: null,
  },
  hasPartialFilterSupportInPrisma: false,
};

export interface TargetEvaluationResult {
  isProduction: boolean;
  isSafe: boolean;
  reasons: string[];
  dbName: string | null;
  sanitizedHost: string | null;
  effectiveUrlSource: string;
}

export interface SchemaSyncValidationResult {
  allowed: boolean;
  exitCode: number;
  message: string;
  evaluation: TargetEvaluationResult;
}

/**
 * Extracts command line `--url` argument if present.
 */
export function extractUrlFromArgs(args: string[] = process.argv): string | null {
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

/**
 * Loads environment variables from candidate `.env` files matching `backend/src/db/client.ts`.
 */
export function loadCandidateEnvFiles(cwd: string = process.cwd()): Record<string, string> {
  const candidateEnvPaths = [
    path.resolve(cwd, '.env'),
    path.resolve(cwd, 'backend/.env'),
    path.resolve(cwd, 'frontend/.env'),
    path.resolve(cwd, 'admin/.env'),
    path.resolve(cwd, 'mentor/.env'),
    path.resolve(cwd, 'recruiter/.env'),
    path.resolve(cwd, '../.env'),
    path.resolve(cwd, '../backend/.env'),
    path.resolve(__dirname, '../../../../.env'),
    path.resolve(__dirname, '../../../.env'),
    path.resolve(__dirname, '../../.env'),
  ];

  const loaded: Record<string, string> = {};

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

/**
 * Resolves the effective target database URL across CLI arguments, environment variables,
 * and candidate `.env` files.
 */
export function resolveEffectiveUrl(
  explicitUrl?: string,
  env: Record<string, string | undefined> = process.env,
  args: string[] = process.argv,
  loadFiles: boolean = true
): { url: string; source: string } {
  // 1. Explicitly provided argument in function call
  if (explicitUrl && explicitUrl.trim()) {
    return { url: explicitUrl.trim(), source: 'explicit_argument' };
  }

  // 2. Command-line argument --url=<value>
  const cliUrl = extractUrlFromArgs(args);
  if (cliUrl && cliUrl.trim()) {
    return { url: cliUrl.trim(), source: 'cli_flag_url' };
  }

  // 3. Direct environment variables
  if (env.DATABASE_URL && env.DATABASE_URL.trim()) {
    return { url: env.DATABASE_URL.trim(), source: 'env_DATABASE_URL' };
  }
  if (env.PRISMA_DATABASE_URL && env.PRISMA_DATABASE_URL.trim()) {
    return { url: env.PRISMA_DATABASE_URL.trim(), source: 'env_PRISMA_DATABASE_URL' };
  }
  if (env.MONGODB_URI && env.MONGODB_URI.trim()) {
    return { url: env.MONGODB_URI.trim(), source: 'env_MONGODB_URI' };
  }

  // 4. Candidate `.env` file fallback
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

/**
 * Checks for any supported deployment environment variable indicating a production environment.
 */
export function detectProductionEnvironment(
  env: Record<string, string | undefined> = process.env
): { isProduction: boolean; variable?: string; value?: string } {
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

/**
 * Extracts and normalizes database name from a MongoDB connection string.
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
 * Extracts a sanitized host string with credentials redacted.
 */
export function extractSanitizedHost(url?: string): string | null {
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

/**
 * Redacts credentials from a MongoDB connection string.
 */
export function redactConnectionString(url?: string): string {
  if (!url || typeof url !== 'string') return '';
  return url.replace(/(mongodb(?:\+srv)?:\/\/)([^:]+):([^@]+)@/i, '$1***:***@');
}

/**
 * Evaluates whether a database connection target and environment represent a production target
 * that must be protected against `prisma db push`.
 */
export function evaluateDatabaseTarget(
  targetUrl?: string,
  env: Record<string, string | undefined> = process.env,
  args: string[] = process.argv,
  loadFiles: boolean = false
): TargetEvaluationResult {
  const { url: effectiveUrl, source: effectiveUrlSource } = resolveEffectiveUrl(targetUrl, env, args, loadFiles);
  const dbName = extractDatabaseName(effectiveUrl);
  const sanitizedHost = extractSanitizedHost(effectiveUrl);
  const reasons: string[] = [];

  // 1. Missing URL check
  if (!effectiveUrl) {
    reasons.push('DATABASE_URL is missing or empty.');
    return {
      isProduction: false,
      isSafe: false,
      reasons,
      dbName: null,
      sanitizedHost: null,
      effectiveUrlSource,
    };
  }

  // 2. Production environment variables check
  const prodEnv = detectProductionEnvironment(env);
  if (prodEnv.isProduction) {
    reasons.push(
      `Environment is explicitly configured for production (${prodEnv.variable}="${prodEnv.value}").`
    );
  }

  // 3. Production database name check
  if (dbName && dbName.toLowerCase() === 'careerecosystem') {
    reasons.push(`Target database name "${dbName}" matches the protected production database "careerEcoSystem".`);
  }

  // 4. Remote MongoDB Atlas cluster check
  if (sanitizedHost && /mongodb\.net/i.test(sanitizedHost)) {
    reasons.push(`Target host "${sanitizedHost}" matches remote MongoDB Atlas production cluster (*.mongodb.net).`);
  }

  const isProduction = reasons.length > 0;
  const isSafe = !isProduction;

  return {
    isProduction,
    isSafe,
    reasons,
    dbName,
    sanitizedHost,
    effectiveUrlSource,
  };
}

/**
 * Formats a clear, unmistakable error message detailing why schema sync was blocked.
 */
export function formatFailureMessage(evaluation: TargetEvaluationResult): string {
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
    `  Collection:  ${PROTECTED_INDEX_SPECIFICATION.collection}\n` +
    `  Index Name:  ${PROTECTED_INDEX_SPECIFICATION.indexName}\n` +
    `  Keys:        ${JSON.stringify(PROTECTED_INDEX_SPECIFICATION.keys)}\n` +
    `  Options:     ${JSON.stringify(PROTECTED_INDEX_SPECIFICATION.options)}\n\n` +
    `SCHEMA DIVERGENCE DETAIL:\n` +
    `  Prisma schema (${PRISMA_SCHEMA_INDEX_SPECIFICATION.schemaPath}) declares:\n` +
    `    ${PRISMA_SCHEMA_INDEX_SPECIFICATION.declaration}\n` +
    `  Prisma Schema Language (PSL) does NOT support MongoDB partialFilterExpressions.\n` +
    `  Executing "prisma db push" against production compares schema declarations with\n` +
    `  live MongoDB indexes and will DROP or OVERWRITE "${PROTECTED_INDEX_SPECIFICATION.indexName}",\n` +
    `  permanently destroying job deduplication guarantees on aggregated jobs.\n\n` +
    `SAFEGUARD DIRECTIVES:\n` +
    `  1. Schema pushes against production are permanently blocked in all workflows.\n` +
    `  2. Production index changes must be executed via controlled administrative scripts.\n` +
    `  3. For local development or testing, use an isolated database (e.g. "test_isolated").\n` +
    `================================================================================\n`
  );
}

/**
 * Validates whether schema synchronization (`prisma db push`) is permitted for the target.
 * Fail-closed: blocks execution whenever a production target is detected.
 */
export function validateSchemaSync(
  targetUrl?: string,
  env: Record<string, string | undefined> = process.env,
  args: string[] = process.argv,
  loadFiles: boolean = false
): SchemaSyncValidationResult {
  const evaluation = evaluateDatabaseTarget(targetUrl, env, args, loadFiles);

  if (!evaluation.isSafe) {
    const message = formatFailureMessage(evaluation);
    return {
      allowed: false,
      exitCode: 1,
      message,
      evaluation,
    };
  }

  const message =
    `[SchemaSyncGuard] Schema synchronization PERMITTED.\n` +
    `  Target Database: "${evaluation.dbName || 'unnamed'}"\n` +
    `  Target Host:     "${evaluation.sanitizedHost || 'local'}"\n` +
    `  Resolved Via:    ${evaluation.effectiveUrlSource}\n` +
    `  Status: Safe non-production/isolated development target.`;

  return {
    allowed: true,
    exitCode: 0,
    message,
    evaluation,
  };
}

/**
 * CLI execution entry point for guard.
 */
export function runGuardCli(
  targetUrl?: string,
  env: Record<string, string | undefined> = process.env,
  args: string[] = process.argv,
  exitProcess: boolean = true
): boolean {
  const result = validateSchemaSync(targetUrl, env, args, true);

  if (!result.allowed) {
    console.error(result.message);
    if (exitProcess) {
      process.exit(result.exitCode);
    }
    return false;
  }

  console.log(result.message);
  if (exitProcess) {
    process.exit(0);
  }
  return true;
}
