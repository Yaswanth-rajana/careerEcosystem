import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { validateDatabaseTarget } from '../db/client';
import { loadEnvironmentVariables } from '../db/envLoader';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string) {
  if (condition) {
    console.log(`  ✓ PASSED: ${label}`);
    passed++;
  } else {
    console.error(`  ❌ FAILED: ${label}`);
    failed++;
  }
}

function main() {
  console.log('\n🧪 Starting Phase 6.4B Staging Database Safety Hardening Tests (Offline / Zero DB)...\n');

  const envSnapshot = { ...process.env };
  const restoreEnv = () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in envSnapshot)) delete process.env[key];
    }
    Object.assign(process.env, envSnapshot);
  };

  try {
    // 1. Staging URI accepted only for contunity_staging (even with NODE_ENV=production)
    (process.env as any).NODE_ENV = 'production';
    process.env.DEPLOYMENT_ENV = 'staging';
    process.env.DATABASE_URL = 'mongodb+srv://contunity_staging_app:pass@cluster0.mongodb.net/contunity_staging?retryWrites=true';
    const validStaging = validateDatabaseTarget();
    check(validStaging.includes('/contunity_staging'), 'Staging URI accepted for contunity_staging');

    // 2. Production URI rejected in staging
    process.env.DATABASE_URL = 'mongodb+srv://prod_user:pass@cluster0.mongodb.net/careerEcoSystem?retryWrites=true';
    let rejectedProdInStaging = false;
    try {
      validateDatabaseTarget();
    } catch {
      rejectedProdInStaging = true;
    }
    check(rejectedProdInStaging, 'Production URI (careerEcoSystem) rejected when DEPLOYMENT_ENV=staging');

    // 3. Missing DATABASE_URL rejected in staging (and does NOT fall back to TEST_DATABASE_URL)
    delete process.env.DATABASE_URL;
    process.env.TEST_DATABASE_URL = 'mongodb://127.0.0.1:27018/contunity_staging?replicaSet=rs_dev';
    let rejectedMissingStaging = false;
    try {
      validateDatabaseTarget();
    } catch {
      rejectedMissingStaging = true;
    }
    check(rejectedMissingStaging, 'Missing DATABASE_URL rejected in staging without TEST_DATABASE_URL fallback');
    delete process.env.TEST_DATABASE_URL;

    // 4. Unexpected database name rejected in staging
    process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';
    let rejectedUnexpectedDb = false;
    try {
      validateDatabaseTarget();
    } catch {
      rejectedUnexpectedDb = true;
    }
    check(rejectedUnexpectedDb, 'Unexpected database name (pathway_jobs_dev) rejected in staging');

    // 5. Production startup still accepts its intended production database
    delete process.env.DEPLOYMENT_ENV;
    (process.env as any).NODE_ENV = 'production';
    process.env.DATABASE_URL = 'mongodb+srv://prod_user:pass@cluster0.mongodb.net/careerEcoSystem?retryWrites=true';
    const prodTarget = validateDatabaseTarget();
    check(prodTarget.includes('/careerEcoSystem'), 'Production startup accepts its intended production database');

    // 6. Test mode still requires intended non-production test database
    (process.env as any).NODE_ENV = 'test';
    process.env.TEST_DATABASE_URL = 'mongodb+srv://prod_user:pass@cluster0.mongodb.net/careerEcoSystem';
    let rejectedProdInTest = false;
    try {
      validateDatabaseTarget();
    } catch {
      rejectedProdInTest = true;
    }
    process.env.TEST_DATABASE_URL = 'mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_dev';
    const validTest = validateDatabaseTarget();
    check(rejectedProdInTest && validTest.includes('/test_isolated'), 'Test mode rejects careerEcoSystem and accepts isolated test DB');

    // 7. envLoader does NOT fall back to .env files when DEPLOYMENT_ENV=staging
    restoreEnv();
    process.env.DEPLOYMENT_ENV = 'staging';
    delete process.env.DATABASE_URL;
    loadEnvironmentVariables();
    check(!process.env.DATABASE_URL, 'envLoader does not silently load .env DATABASE_URL when DEPLOYMENT_ENV=staging');

    // 8. Script-level protection: cron-runner.ts & ensure-production-indexes.js reject careerEcoSystem in staging
    const cronRes = spawnSync('./node_modules/.bin/sucrase-node', ['backend/scripts/cron-runner.ts', 'expire'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DEPLOYMENT_ENV: 'staging',
        DATABASE_URL: 'mongodb+srv://prod_user:pass@cluster0.mongodb.net/careerEcoSystem',
      },
      encoding: 'utf8',
    });
    check(
      cronRes.status !== 0 && String(cronRes.stderr || '').includes('CRITICAL SAFETY VIOLATION'),
      'cron-runner.ts rejects careerEcoSystem when DEPLOYMENT_ENV=staging'
    );

    const cronSyncDisabled = spawnSync('./node_modules/.bin/sucrase-node', ['backend/scripts/cron-runner.ts', 'sync'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DEPLOYMENT_ENV: 'staging',
        DATABASE_URL: 'mongodb+srv://staging_user:pass@cluster0.mongodb.net/contunity_staging',
      },
      encoding: 'utf8',
    });
    check(
      cronSyncDisabled.status === 0 && String(cronSyncDisabled.stderr || '').includes('disabled in staging by default'),
      'cron-runner.ts sync is disabled in staging by default'
    );

    const idxRes = spawnSync('node', ['backend/scripts/ensure-production-indexes.js', '--dry-run'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DEPLOYMENT_ENV: 'staging',
        DATABASE_URL: 'mongodb+srv://prod_user:pass@cluster0.mongodb.net/careerEcoSystem',
      },
      encoding: 'utf8',
    });
    check(
      idxRes.status !== 0 && String(idxRes.stderr || '').includes('CRITICAL SAFETY VIOLATION'),
      'ensure-production-indexes.js rejects careerEcoSystem when DEPLOYMENT_ENV=staging'
    );

    console.log(`\n📊 Phase 6.4B Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    restoreEnv();
  }
}

main();
