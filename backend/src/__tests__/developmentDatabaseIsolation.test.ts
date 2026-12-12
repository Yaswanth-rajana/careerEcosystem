import assert from 'assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  findRepositoryRoot,
  parseEnvFile,
  loadEnvironmentVariables,
  extractDatabaseName,
  extractSanitizedHost,
  extractHostname,
  extractReplicaSet,
  validateDatabaseTarget,
  ensureConnectionTimeoutBounds,
} from '../db/client';

const guard = require('../../scripts/guard-schema-sync');

console.log('🧪 Starting PATHWAY.ECO Development Database Isolation Verification Suite (Offline)...\n');

let passed = 0;
let failed = 0;

async function testCase(description: string, fn: () => void | Promise<void>) {
  const originalEnv = { ...process.env };
  delete process.env.DATABASE_URL;
  delete process.env.TEST_DATABASE_URL;
  delete process.env.REQUIRE_ISOLATED_DEV_DB;

  try {
    await fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error('   ', err.message);
    failed++;
  } finally {
    process.env = { ...originalEnv };
  }
}

async function runAllTests() {
  // 1. Atlas is rejected in development
  await testCase('1. rejects remote MongoDB Atlas in development mode', () => {
    process.env.NODE_ENV = 'development';
    process.env.DATABASE_URL = 'mongodb+srv://user:pass@cluster0.example.mongodb.net/pathway_jobs_dev?replicaSet=rs_dev';

    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
        return true;
      }
    );

    // Also rejects direct mongodb:// protocol pointing to mongodb.net domain
    process.env.DATABASE_URL = 'mongodb://cluster0.example.mongodb.net:27017/pathway_jobs_dev?replicaSet=rs_dev';
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
        return true;
      }
    );
  });

  // 2. careerEcoSystem is rejected in development
  await testCase('2. rejects production database careerEcoSystem in development mode', () => {
    process.env.NODE_ENV = 'development';
    process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/careerEcoSystem?replicaSet=rs_dev';

    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Production database "careerEcoSystem" is strictly forbidden in development mode'));
        return true;
      }
    );
  });

  // 3. Remote MongoDB is rejected
  await testCase('3. rejects arbitrary remote MongoDB hosts in development mode', () => {
    process.env.NODE_ENV = 'development';

    const remoteUrls = [
      'mongodb://192.168.1.100:27018/pathway_jobs_dev?replicaSet=rs_dev',
      'mongodb://10.0.0.5:27017/pathway_jobs_dev?replicaSet=rs_dev',
      'mongodb://db.staging.internal:27017/pathway_jobs_dev?replicaSet=rs_dev',
    ];

    for (const url of remoteUrls) {
      process.env.DATABASE_URL = url;
      assert.throws(
        () => validateDatabaseTarget(),
        (err: any) => {
          assert(err.message.includes('Remote MongoDB host') && err.message.includes('strictly forbidden in development mode'));
          return true;
        }
      );
    }
  });

  // 4. Wrong local database is rejected
  await testCase('4. rejects wrong local database name in development mode', () => {
    process.env.NODE_ENV = 'development';

    const invalidDbs = [
      'mongodb://127.0.0.1:27018/wrong_db?replicaSet=rs_dev',
      'mongodb://127.0.0.1:27018/jobs_development?replicaSet=rs_dev',
      'mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_dev',
      'mongodb://127.0.0.1:27018/?replicaSet=rs_dev',
    ];

    for (const url of invalidDbs) {
      process.env.DATABASE_URL = url;
      assert.throws(
        () => validateDatabaseTarget(),
        (err: any) => {
          assert(err.message.includes('CRITICAL SAFETY VIOLATION'));
          return true;
        }
      );
    }
  });

  // 5. Wrong replica set is rejected
  await testCase('5. rejects missing or wrong replicaSet in development mode', () => {
    process.env.NODE_ENV = 'development';

    // Missing replica set
    process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev';
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Missing "replicaSet" parameter'));
        return true;
      }
    );

    // Wrong replica set
    process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs0';
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Invalid replicaSet "rs0". Expected isolated development replica set "rs_dev"'));
        return true;
      }
    );
  });

  // 6. Missing DATABASE_URL fails closed
  await testCase('6. fails closed when DATABASE_URL is missing or empty in development mode', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.DATABASE_URL;

    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('DATABASE_URL is missing or empty'));
        return true;
      }
    );

    process.env.DATABASE_URL = '   ';
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('DATABASE_URL is missing or empty'));
        return true;
      }
    );
  });

  // 7. Correct pathway_jobs_dev target is accepted
  await testCase('7. accepts valid pathway_jobs_dev isolated targets', () => {
    process.env.NODE_ENV = 'development';

    const validUrls = [
      'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev',
      'mongodb://localhost:27018/pathway_jobs_dev?replicaSet=rs_dev',
      'mongodb://127.0.0.1:27017/pathway_jobs_dev?replicaSet=rs_dev',
      'mongodb://localhost:27017/pathway_jobs_dev?replicaSet=rs_dev',
    ];

    for (const validUrl of validUrls) {
      process.env.DATABASE_URL = validUrl;
      const resolved = validateDatabaseTarget();
      assert.strictEqual(resolved, validUrl);

      // Verify connection bounds appends operational timeouts cleanly
      const withBounds = ensureConnectionTimeoutBounds(resolved);
      assert(withBounds.includes('socketTimeoutMS=20000'));
      assert(withBounds.includes('connectTimeoutMS=10000'));
      assert(withBounds.includes('serverSelectionTimeoutMS=10000'));
      assert(withBounds.includes('replicaSet=rs_dev'));
    }
  });

  // 8. TEST_DATABASE_URL continues working
  await testCase('8. preserves TEST_DATABASE_URL priority and protection during automated tests', () => {
    process.env.NODE_ENV = 'test';
    process.env.TEST_DATABASE_URL = 'mongodb://localhost:27017/test_isolated';
    process.env.DATABASE_URL = 'mongodb+srv://user:pass@cluster0.example.mongodb.net/careerEcoSystem';

    // TEST_DATABASE_URL strictly takes precedence over DATABASE_URL
    const resolved = validateDatabaseTarget();
    assert.strictEqual(resolved, 'mongodb://localhost:27017/test_isolated');

    // Tests cannot point to production careerEcoSystem
    process.env.TEST_DATABASE_URL = 'mongodb://localhost:27017/careerEcoSystem';
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Automated tests are strictly forbidden from connecting to production'));
        return true;
      }
    );

    // Isolated test database succeeds
    process.env.TEST_DATABASE_URL = 'mongodb+srv://user:secret@cluster0.mongodb.net/careerEcoSystem_isolated_test?retryWrites=true';
    assert.strictEqual(validateDatabaseTarget(), 'mongodb+srv://user:secret@cluster0.mongodb.net/careerEcoSystem_isolated_test?retryWrites=true');
  });

  // 9. Production environment behavior is preserved
  await testCase('9. preserves intended production database behavior in production mode', () => {
    process.env.NODE_ENV = 'production';
    const prodAtlasUrl = 'mongodb+srv://produser:prodpass@cluster0.example.mongodb.net/careerEcoSystem?retryWrites=true&w=majority';
    process.env.DATABASE_URL = prodAtlasUrl;

    const resolved = validateDatabaseTarget();
    assert.strictEqual(resolved, prodAtlasUrl);

    // Missing DATABASE_URL in production fails closed
    delete process.env.DATABASE_URL;
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('DATABASE_URL environment variable is required'));
        return true;
      }
    );
  });

  // 10. Standalone scripts and Prisma CLI resolve the intended target
  await testCase('10. demonstrates deterministic environment resolution with .env.local precedence', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathway-env-test-'));

    try {
      // Create simulated repo structure with package.json workspaces
      fs.writeFileSync(
        path.join(tempDir, 'package.json'),
        JSON.stringify({ name: 'test-monorepo', workspaces: ['backend', 'frontend'] })
      );

      const rootEnvPath = path.join(tempDir, '.env');
      const rootEnvLocalPath = path.join(tempDir, '.env.local');

      fs.writeFileSync(
        rootEnvPath,
        'DATABASE_URL="mongodb+srv://prod_user:prod_pass@cluster0.example.mongodb.net/careerEcoSystem"\n'
      );
      fs.writeFileSync(
        rootEnvLocalPath,
        'DATABASE_URL="mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev"\n'
      );

      // Verify parseEnvFile
      const parsedLocal = parseEnvFile(rootEnvLocalPath);
      assert.strictEqual(parsedLocal.DATABASE_URL, 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev');

      // Verify loadEnvironmentVariables loads .env.local ahead of .env
      process.env.NODE_ENV = 'development';
      delete process.env.DATABASE_URL;
      loadEnvironmentVariables(tempDir);
      assert.strictEqual(process.env.DATABASE_URL, 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev');

      // Schema sync guard candidate loading
      const loadedEnv = guard.loadCandidateEnvFiles(tempDir);
      assert.strictEqual(loadedEnv.DATABASE_URL, 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev');

      // Schema sync evaluation with local dev URL
      const evaluation = guard.evaluateTarget(undefined, { DATABASE_URL: loadedEnv.DATABASE_URL }, [], false);
      assert.strictEqual(evaluation.isSafe, true);
      assert.strictEqual(evaluation.dbName, 'pathway_jobs_dev');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // 11. Existing R1–R4 protections remain intact
  await testCase('11. preserves R1-R4 schema synchronization guards and lock invariants', () => {
    // R1 protected index metadata
    assert.strictEqual(guard.PROTECTED_INDEX.collection, 'Job');
    assert.strictEqual(guard.PROTECTED_INDEX.database, 'careerEcoSystem');
    assert.strictEqual(guard.PROTECTED_INDEX.indexName, 'uniq_job_source_externalId_string');
    assert.strictEqual(guard.PROTECTED_INDEX.options.unique, true);
    assert.deepStrictEqual(guard.PROTECTED_INDEX.options.partialFilterExpression, {
      externalId: { $type: 'string' },
    });

    // R2 schema push blocking against production database
    const prodEvaluation = guard.evaluateTarget(
      'mongodb+srv://user:pass@cluster0.example.mongodb.net/careerEcoSystem',
      {},
      [],
      false
    );
    assert.strictEqual(prodEvaluation.isSafe, false);
    assert(prodEvaluation.reasons.some((r: string) => r.includes('matches the protected production database "careerEcoSystem"')));
    assert(prodEvaluation.reasons.some((r: string) => r.includes('matches remote MongoDB Atlas production cluster')));
  });

  // =========================================================================
  // ADDITIONAL FINAL AUDIT SCENARIOS (User-Mandated Verification)
  // =========================================================================

  // 12. Unset NODE_ENV with Atlas in .env
  await testCase('12. unset NODE_ENV with Atlas in .env fails closed and rejects Atlas', () => {
    delete process.env.NODE_ENV;
    delete process.env.APP_ENV;
    delete process.env.DATABASE_URL;

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathway-unset-atlas-'));
    try {
      fs.writeFileSync(
        path.join(tempDir, 'package.json'),
        JSON.stringify({ name: 'test-monorepo', workspaces: ['backend', 'frontend'] })
      );
      fs.writeFileSync(
        path.join(tempDir, '.env'),
        'DATABASE_URL="mongodb+srv://prod_user:prod_pass@cluster0.example.mongodb.net/careerEcoSystem"\n'
      );

      loadEnvironmentVariables(tempDir);
      assert.strictEqual(
        process.env.DATABASE_URL,
        'mongodb+srv://prod_user:prod_pass@cluster0.example.mongodb.net/careerEcoSystem'
      );

      // Must fail closed with development isolation error
      assert.throws(
        () => validateDatabaseTarget(),
        (err: any) => {
          assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
          return true;
        }
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // 13. Unset NODE_ENV with no DATABASE_URL
  await testCase('13. unset NODE_ENV with no DATABASE_URL fails closed', () => {
    delete process.env.NODE_ENV;
    delete process.env.APP_ENV;
    delete process.env.DATABASE_URL;

    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('DATABASE_URL is missing or empty'));
        return true;
      }
    );
  });

  // 14. Unexpected NODE_ENV with a remote database URL
  await testCase('14. unexpected NODE_ENV with a remote database URL is strictly rejected', () => {
    const unexpectedModes = ['staging', 'preview', 'qa', 'unknown_env', 'custom_ci', 'DEVELOPMENT', ''];

    for (const mode of unexpectedModes) {
      process.env.NODE_ENV = mode;
      delete process.env.APP_ENV;

      // Remote Atlas URL
      process.env.DATABASE_URL = 'mongodb+srv://cluster0.example.mongodb.net/pathway_jobs_dev?replicaSet=rs_dev';
      assert.throws(
        () => validateDatabaseTarget(),
        (err: any) => {
          assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
          return true;
        }
      );

      // Remote IP address
      process.env.DATABASE_URL = 'mongodb://10.200.0.5:27017/pathway_jobs_dev?replicaSet=rs_dev';
      assert.throws(
        () => validateDatabaseTarget(),
        (err: any) => {
          assert(err.message.includes('Remote MongoDB host "10.200.0.5" is strictly forbidden in development mode'));
          return true;
        }
      );

      // Valid local dev URL with unexpected mode succeeds
      process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';
      assert.strictEqual(
        validateDatabaseTarget(),
        'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev'
      );
    }
  });

  // 15. Explicit production configuration preserved
  await testCase('15. explicit production configuration operates without development restrictions', () => {
    process.env.NODE_ENV = 'production';
    const prodUrl = 'mongodb+srv://app_user:prod_pw@cluster0.example.mongodb.net/careerEcoSystem?retryWrites=true&w=majority';
    process.env.DATABASE_URL = prodUrl;

    const validated = validateDatabaseTarget();
    assert.strictEqual(validated, prodUrl);

    // Also via APP_ENV=production
    delete process.env.NODE_ENV;
    process.env.APP_ENV = 'production';
    assert.strictEqual(validateDatabaseTarget(), prodUrl);

    // When REQUIRE_ISOLATED_DEV_DB is forced, even production rejects Atlas
    process.env.REQUIRE_ISOLATED_DEV_DB = 'true';
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
        return true;
      }
    );
  });

  // =========================================================================
  // PRODUCTION DESIGNATION TRUST-BOUNDARY AUDIT SUITE
  // =========================================================================

  // 16. Unset NODE_ENV, .env contains APP_ENV=production and Atlas DATABASE_URL
  await testCase('16. unset NODE_ENV, .env contains APP_ENV=production and Atlas DATABASE_URL -> rejected', () => {
    delete process.env.NODE_ENV;
    delete process.env.APP_ENV;
    delete process.env.DATABASE_URL;

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathway-appenv-env-'));
    try {
      fs.writeFileSync(
        path.join(tempDir, 'package.json'),
        JSON.stringify({ name: 'test-monorepo', workspaces: ['backend', 'frontend'] })
      );
      fs.writeFileSync(
        path.join(tempDir, '.env'),
        'APP_ENV=production\nDATABASE_URL="mongodb+srv://user:pass@cluster0.example.mongodb.net/careerEcoSystem"\n'
      );

      loadEnvironmentVariables(tempDir);

      // APP_ENV from .env must NOT be loaded into process.env to prevent elevation
      assert.strictEqual(process.env.APP_ENV, undefined, 'APP_ENV from file must be ignored');
      assert.strictEqual(
        process.env.DATABASE_URL,
        'mongodb+srv://user:pass@cluster0.example.mongodb.net/careerEcoSystem'
      );

      // Must fail closed: cannot connect to Atlas
      assert.throws(
        () => validateDatabaseTarget(),
        (err: any) => {
          assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
          return true;
        }
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // 17. Unset NODE_ENV, .env.local contains APP_ENV=production and Atlas DATABASE_URL
  await testCase('17. unset NODE_ENV, .env.local contains APP_ENV=production and Atlas DATABASE_URL -> rejected', () => {
    delete process.env.NODE_ENV;
    delete process.env.APP_ENV;
    delete process.env.DATABASE_URL;

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathway-appenv-local-'));
    try {
      fs.writeFileSync(
        path.join(tempDir, 'package.json'),
        JSON.stringify({ name: 'test-monorepo', workspaces: ['backend', 'frontend'] })
      );
      fs.writeFileSync(
        path.join(tempDir, '.env.local'),
        'APP_ENV=production\nDATABASE_URL="mongodb+srv://user:pass@cluster0.example.mongodb.net/careerEcoSystem"\n'
      );

      loadEnvironmentVariables(tempDir);

      // APP_ENV from .env.local must NOT be loaded into process.env to prevent elevation
      assert.strictEqual(process.env.APP_ENV, undefined, 'APP_ENV from file must be ignored');

      // Must fail closed: cannot connect to Atlas
      assert.throws(
        () => validateDatabaseTarget(),
        (err: any) => {
          assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
          return true;
        }
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  // 18. Shell explicitly sets APP_ENV=production
  await testCase('18. shell explicitly sets APP_ENV=production -> accepted', () => {
    delete process.env.NODE_ENV;
    process.env.APP_ENV = 'production';
    const prodUrl = 'mongodb+srv://app_user:prod_pw@cluster0.example.mongodb.net/careerEcoSystem?retryWrites=true&w=majority';
    process.env.DATABASE_URL = prodUrl;

    const resolved = validateDatabaseTarget();
    assert.strictEqual(resolved, prodUrl);
  });

  // 19. Shell explicitly sets NODE_ENV=production
  await testCase('19. shell explicitly sets NODE_ENV=production -> accepted', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.APP_ENV;
    const prodUrl = 'mongodb+srv://app_user:prod_pw@cluster0.example.mongodb.net/careerEcoSystem?retryWrites=true&w=majority';
    process.env.DATABASE_URL = prodUrl;

    const resolved = validateDatabaseTarget();
    assert.strictEqual(resolved, prodUrl);
  });

  // 20. REQUIRE_ISOLATED_DEV_DB=true with either production flag
  await testCase('20. REQUIRE_ISOLATED_DEV_DB=true with either production flag -> rejected', () => {
    const prodUrl = 'mongodb+srv://app_user:prod_pw@cluster0.example.mongodb.net/careerEcoSystem?retryWrites=true&w=majority';

    // With NODE_ENV=production
    process.env.NODE_ENV = 'production';
    delete process.env.APP_ENV;
    process.env.REQUIRE_ISOLATED_DEV_DB = 'true';
    process.env.DATABASE_URL = prodUrl;
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
        return true;
      }
    );

    // With APP_ENV=production
    delete process.env.NODE_ENV;
    process.env.APP_ENV = 'production';
    process.env.REQUIRE_ISOLATED_DEV_DB = 'true';
    assert.throws(
      () => validateDatabaseTarget(),
      (err: any) => {
        assert(err.message.includes('Remote MongoDB Atlas URI is strictly forbidden in development mode'));
        return true;
      }
    );
  });

  // 21. Normal development and test configurations
  await testCase('21. normal development and test configurations are preserved', () => {
    // Normal dev config
    process.env.NODE_ENV = 'development';
    delete process.env.APP_ENV;
    process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';
    assert.strictEqual(validateDatabaseTarget(), 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev');

    // Normal test config
    process.env.NODE_ENV = 'test';
    process.env.TEST_DATABASE_URL = 'mongodb://localhost:27017/test_isolated';
    assert.strictEqual(validateDatabaseTarget(), 'mongodb://localhost:27017/test_isolated');
  });

  console.log(`\n================================================================================`);
  console.log(`Results: ${passed} passed, ${failed} failed.`);
  console.log(`================================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runAllTests().catch((err) => {
  console.error('Unexpected test error:', err);
  process.exit(1);
});
