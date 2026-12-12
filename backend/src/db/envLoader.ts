import fs from 'fs';
import path from 'path';

/**
 * Environment tier designations are strictly trusted deployment-level constructs
 * that can ONLY originate from the OS, shell, or container runtime, never from .env files.
 */
export const PROTECTED_DEPLOYMENT_KEYS = new Set(['NODE_ENV', 'APP_ENV', 'DEPLOYMENT_ENV']);

/**
 * Resolves repository root directory reliably from current module or start directory,
 * inspecting ancestors for a package.json containing workspaces.
 */
export function findRepositoryRoot(startDir: string = __dirname): string {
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
  return path.resolve(__dirname, '../../..');
}

/**
 * Parses simple KEY=VALUE declarations from an env file without overriding process.env.
 */
export function parseEnvFile(filePath: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!fs.existsSync(filePath)) return result;

  try {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const match = trimmed.match(/^([\w.-]+)\s*=\s*(.*)?$/);
      if (match) {
        let val = (match[2] || '').trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        result[match[1]] = val;
      }
    }
  } catch {}

  return result;
}

/**
 * Unified environment variable loader for monorepo workspaces.
 * Precedence rules:
 * 1. Explicit shell process.env variables always take top precedence.
 * 2. .env.local overrides base .env files.
 * 3. Candidate files are checked in strict priority:
 *    - <repoRoot>/.env.local
 *    - <repoRoot>/backend/.env.local
 *    - <repoRoot>/.env
 *    - <repoRoot>/backend/.env
 * 4. Protected deployment tier keys (NODE_ENV, APP_ENV) are strictly ignored from files.
 */
export function loadEnvironmentVariables(repoRoot: string = findRepositoryRoot()): void {
  if (process.env.DEPLOYMENT_ENV?.trim().toLowerCase() === 'staging') {
    return;
  }

  const isTest = process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test';
  if (isTest && process.env.TEST_DATABASE_URL) {
    return;
  }

  const candidateEnvPaths = Array.from(
    new Set([
      path.join(repoRoot, '.env.local'),
      path.join(repoRoot, 'backend/.env.local'),
      path.join(repoRoot, '.env'),
      path.join(repoRoot, 'backend/.env'),
    ])
  );

  for (const envPath of candidateEnvPaths) {
    if (fs.existsSync(envPath)) {
      const vars = parseEnvFile(envPath);
      for (const [key, val] of Object.entries(vars)) {
        if (PROTECTED_DEPLOYMENT_KEYS.has(key)) {
          continue; // Strictly ignore file-based attempts to elevate environment tier
        }
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

// Execute environment loader immediately upon module evaluation,
// strictly BEFORE @prisma/client is loaded by consumer modules.
const isStagingEnv = process.env.DEPLOYMENT_ENV?.trim().toLowerCase() === 'staging';
const isProductionEnv = process.env.DEPLOYMENT_ENV?.trim().toLowerCase() === 'production';
const isTestEnv = process.env.NODE_ENV === 'test' || process.env.APP_ENV === 'test';
if (
  !isStagingEnv &&
  (!process.env.DATABASE_URL || (isProductionEnv && !process.env.PROD_URL)) &&
  (!isTestEnv || !process.env.TEST_DATABASE_URL)
) {
  loadEnvironmentVariables();
}
