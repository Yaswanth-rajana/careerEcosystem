import assert from 'node:assert';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROTECTED_INDEX_SPECIFICATION,
  PRISMA_SCHEMA_INDEX_SPECIFICATION,
  evaluateDatabaseTarget,
  validateSchemaSync,
  formatFailureMessage,
  extractDatabaseName,
  extractSanitizedHost,
  redactConnectionString,
  detectProductionEnvironment,
  extractUrlFromArgs,
  resolveEffectiveUrl,
} from '../services/db/schemaSyncGuard';

console.log('🧪 Starting Remediation Gate R2: Production MongoDB Index Protection Verification Suite (Comprehensive)...\n');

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
  try {
    // =========================================================================
    // SECTION 1: Detection of Protected Partial Unique Index Requirement
    // =========================================================================
    console.log('--- Section 1: Detection of Protected Partial Unique Index Requirement ---');

    await it('1.1 Verifies the protected production index specification on Job collection', () => {
      assert.strictEqual(PROTECTED_INDEX_SPECIFICATION.collection, 'Job');
      assert.strictEqual(PROTECTED_INDEX_SPECIFICATION.database, 'careerEcoSystem');
      assert.strictEqual(PROTECTED_INDEX_SPECIFICATION.indexName, 'uniq_job_source_externalId_string');
      assert.deepStrictEqual(PROTECTED_INDEX_SPECIFICATION.keys, { source: 1, externalId: 1 });
      assert.strictEqual(PROTECTED_INDEX_SPECIFICATION.options.unique, true);
      assert.deepStrictEqual(PROTECTED_INDEX_SPECIFICATION.options.partialFilterExpression, {
        externalId: { $type: 'string' },
      });
    });

    await it('1.2 Verifies the divergent Prisma schema declaration on Job model', () => {
      assert.strictEqual(PRISMA_SCHEMA_INDEX_SPECIFICATION.model, 'Job');
      assert.strictEqual(PRISMA_SCHEMA_INDEX_SPECIFICATION.declaration, '@@index([source, externalId])');
      assert.strictEqual(PRISMA_SCHEMA_INDEX_SPECIFICATION.options.unique, false);
      assert.strictEqual(PRISMA_SCHEMA_INDEX_SPECIFICATION.options.partialFilterExpression, null);
      assert.strictEqual(PRISMA_SCHEMA_INDEX_SPECIFICATION.hasPartialFilterSupportInPrisma, false);
    });

    await it('1.3 Confirms actual Prisma schema file contains the declared non-unique index without partialFilterExpression', () => {
      const schemaFilePath = path.resolve(__dirname, '../../prisma/schema.prisma');
      const schemaContent = fs.readFileSync(schemaFilePath, 'utf8');

      assert.ok(
        schemaContent.includes('@@index([source, externalId])'),
        'schema.prisma must declare @@index([source, externalId])'
      );
      assert.ok(
        !schemaContent.includes('partialFilterExpression'),
        'schema.prisma cannot declare partialFilterExpression (unsupported in PSL)'
      );
    });

    // =========================================================================
    // SECTION 2: Production Schema Synchronization Blocked (Fail-Closed)
    // =========================================================================
    console.log('\n--- Section 2: Production Schema Synchronization Blocked (Fail-Closed) ---');

    await it('2.1 Blocks schema sync when DATABASE_URL targets database name "careerEcoSystem"', () => {
      const targetUrl = 'mongodb://127.0.0.1:27017/careerEcoSystem';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'test' });

      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.exitCode, 1);
      assert.ok(result.evaluation.reasons.some((r) => r.includes('matches the protected production database "careerEcoSystem"')));
    });

    await it('2.2 Blocks schema sync when database name matches "careerecosystem" case-insensitively', () => {
      const targetUrl = 'mongodb://127.0.0.1:27017/careerecosystem';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'test' });

      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.exitCode, 1);
    });

    await it('2.3 Blocks schema sync when target host is a remote MongoDB Atlas cluster (*.mongodb.net)', () => {
      const targetUrl = 'mongodb+srv://admin:secretPass@cluster0.52cflca.mongodb.net/dev_isolated?retryWrites=true';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'test' });

      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.exitCode, 1);
      assert.ok(result.evaluation.reasons.some((r) => r.includes('matches remote MongoDB Atlas production cluster')));
    });

    await it('2.4 Blocks schema sync when NODE_ENV is set to "production"', () => {
      const targetUrl = 'mongodb://127.0.0.1:27017/test_db';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'production' });

      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.exitCode, 1);
      assert.ok(result.evaluation.reasons.some((r) => r.includes('NODE_ENV="production"')));
    });

    await it('2.5 Blocks schema sync across all supported production environment variables (APP_ENV, VERCEL_ENV, RENDER_ENV, DEPLOY_ENV)', () => {
      const targetUrl = 'mongodb://127.0.0.1:27017/test_db';

      for (const envVar of ['APP_ENV', 'ENVIRONMENT', 'VERCEL_ENV', 'RENDER_ENV', 'DEPLOY_ENV']) {
        const result = validateSchemaSync(targetUrl, { [envVar]: 'production' });
        assert.strictEqual(result.allowed, false, `Must block when ${envVar}=production`);
        assert.strictEqual(result.exitCode, 1);
      }
    });

    await it('2.6 Blocks schema sync when DATABASE_URL is empty or undefined (fail-closed)', () => {
      const result = validateSchemaSync('', { NODE_ENV: 'development', DATABASE_URL: '' });

      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.exitCode, 1);
      assert.ok(result.evaluation.reasons.some((r) => r.includes('DATABASE_URL is missing or empty')));
    });

    await it('2.7 Blocks schema sync when target is supplied via CLI argument --url', () => {
      const cliArgs = ['node', 'guard-schema-sync.js', '--url=mongodb+srv://admin:pass@cluster0.52cflca.mongodb.net/careerEcoSystem'];
      const result = validateSchemaSync(undefined, { NODE_ENV: 'test' }, cliArgs);

      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.exitCode, 1);
      assert.strictEqual(result.evaluation.effectiveUrlSource, 'cli_flag_url');
    });

    await it('2.8 Blocks schema sync when target is supplied via PRISMA_DATABASE_URL or MONGODB_URI', () => {
      const resultPrisma = validateSchemaSync(undefined, {
        PRISMA_DATABASE_URL: 'mongodb+srv://admin:pass@cluster0.52cflca.mongodb.net/careerEcoSystem',
        NODE_ENV: 'test',
      });
      assert.strictEqual(resultPrisma.allowed, false);
      assert.strictEqual(resultPrisma.evaluation.effectiveUrlSource, 'env_PRISMA_DATABASE_URL');

      const resultMongo = validateSchemaSync(undefined, {
        MONGODB_URI: 'mongodb+srv://admin:pass@cluster0.52cflca.mongodb.net/careerEcoSystem',
        NODE_ENV: 'test',
      });
      assert.strictEqual(resultMongo.allowed, false);
      assert.strictEqual(resultMongo.evaluation.effectiveUrlSource, 'env_MONGODB_URI');
    });

    await it('2.9 Captures all simultaneous triggers when target is live Atlas production with NODE_ENV=production', () => {
      const targetUrl = 'mongodb+srv://app_user:pwd123@cluster0.52cflca.mongodb.net/careerEcoSystem?retryWrites=true';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'production' });

      assert.strictEqual(result.allowed, false);
      assert.strictEqual(result.exitCode, 1);
      assert.strictEqual(result.evaluation.reasons.length, 3, 'Should trigger all 3 distinct safeguards');
    });

    // =========================================================================
    // SECTION 3: Safe Local / Test Behavior
    // =========================================================================
    console.log('\n--- Section 3: Safe Local / Test Behavior ---');

    await it('3.1 Permits schema sync on local isolated test database "test_isolated"', () => {
      const targetUrl = 'mongodb://127.0.0.1:27017/test_isolated';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'test' });

      assert.strictEqual(result.allowed, true);
      assert.strictEqual(result.exitCode, 0);
      assert.strictEqual(result.evaluation.dbName, 'test_isolated');
      assert.ok(result.message.includes('Schema synchronization PERMITTED'));
    });

    await it('3.2 Permits schema sync on local development database "careerEcoSystem_dev"', () => {
      const targetUrl = 'mongodb://localhost:27017/careerEcoSystem_dev';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'development' });

      assert.strictEqual(result.allowed, true);
      assert.strictEqual(result.exitCode, 0);
      assert.strictEqual(result.evaluation.dbName, 'careerEcoSystem_dev');
    });

    await it('3.3 Permits schema sync on replica-set port 27018 with test db', () => {
      const targetUrl = 'mongodb://127.0.0.1:27018/test_isolated?replicaSet=rs_test';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'test' });

      assert.strictEqual(result.allowed, true);
      assert.strictEqual(result.exitCode, 0);
    });

    // =========================================================================
    // SECTION 4: Clear Failure Messages & Credential Redaction
    // =========================================================================
    console.log('\n--- Section 4: Clear Failure Messages & Credential Redaction ---');

    await it('4.1 Failure message names the exact protected index and schema divergence', () => {
      const targetUrl = 'mongodb+srv://admin:superSecret@cluster0.52cflca.mongodb.net/careerEcoSystem';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'production' });

      assert.ok(result.message.includes('uniq_job_source_externalId_string'), 'Must name protected index');
      assert.ok(result.message.includes('@@index([source, externalId])'), 'Must name schema declaration');
      assert.ok(result.message.includes('DROP or OVERWRITE'), 'Must warn of index dropping');
      assert.ok(result.message.includes('BLOCKED OPERATION: "prisma db push" is strictly forbidden against production.'));
    });

    await it('4.2 Connection string credentials are completely redacted in output', () => {
      const targetUrl = 'mongodb+srv://secretUser:ultraSecretPassword123@cluster0.52cflca.mongodb.net/careerEcoSystem';
      const result = validateSchemaSync(targetUrl, { NODE_ENV: 'production' });

      assert.ok(!result.message.includes('ultraSecretPassword123'), 'Must never leak password in message');
      assert.ok(!result.message.includes('secretUser:'), 'Must never leak username in message');

      const redacted = redactConnectionString(targetUrl);
      assert.ok(redacted.includes('***:***@'), 'Credentials must be replaced with ***:***@');
    });

    // =========================================================================
    // SECTION 5: All Repository-Managed Entry Points & Guard Integration
    // =========================================================================
    console.log('\n--- Section 5: All Repository-Managed Entry Points & Guard Integration ---');

    await it('5.1 backend/package.json wires guard in both "db:push" and "prisma" scripts', () => {
      const backendPkgPath = path.resolve(__dirname, '../../package.json');
      const backendPkg = JSON.parse(fs.readFileSync(backendPkgPath, 'utf8'));

      assert.strictEqual(
        backendPkg.scripts['db:push'],
        'node scripts/guard-schema-sync.js && prisma db push',
        'backend db:push must invoke guard script'
      );
      assert.ok(
        backendPkg.scripts['prisma'].includes('node scripts/guard-schema-sync.js --cli-wrapper'),
        'backend prisma script must wrap prisma CLI'
      );
    });

    await it('5.2 Root package.json wires guard in "db:push", "prisma", and "build" scripts', () => {
      const rootPkgPath = path.resolve(__dirname, '../../../package.json');
      const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));

      assert.strictEqual(
        rootPkg.scripts['db:push'],
        'npm --prefix backend run db:push',
        'Root db:push must delegate to backend db:push'
      );
      assert.ok(
        rootPkg.scripts['prisma'].includes('node backend/scripts/guard-schema-sync.js --cli-wrapper'),
        'Root prisma script must wrap prisma CLI'
      );
      assert.ok(
        rootPkg.scripts['build'].includes('npm run db:push'),
        'Root build script must invoke npm run db:push'
      );
    });

    await it('5.3 All monorepo workspaces (frontend, admin, mentor, recruiter) wire guard in "db:push"', () => {
      const workspaces = ['frontend', 'admin', 'mentor', 'recruiter'];

      for (const ws of workspaces) {
        const pkgPath = path.resolve(__dirname, `../../../${ws}/package.json`);
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

        assert.ok(
          pkg.scripts['db:push'],
          `${ws}/package.json must declare "db:push" script`
        );
        assert.strictEqual(
          pkg.scripts['db:push'],
          'node ../backend/scripts/guard-schema-sync.js && prisma db push',
          `${ws} db:push must invoke guard script`
        );
      }
    });

    await it('5.4 CLI guard script returns exit code 1 when executed directly with production target', () => {
      const cliScriptPath = path.resolve(__dirname, '../../scripts/guard-schema-sync.js');
      assert.ok(fs.existsSync(cliScriptPath), 'CLI script must exist at backend/scripts/guard-schema-sync.js');

      let exitCode = 0;
      try {
        execSync(`node "${cliScriptPath}"`, {
          env: {
            ...process.env,
            DATABASE_URL: 'mongodb+srv://admin:pass@cluster0.52cflca.mongodb.net/careerEcoSystem',
            NODE_ENV: 'production',
          },
          stdio: 'pipe',
        });
      } catch (err: any) {
        exitCode = err.status;
      }

      assert.strictEqual(exitCode, 1, 'CLI guard script must exit with code 1 for production target');
    });

    await it('5.5 CLI guard script returns exit code 0 when executed with local test target', () => {
      const cliScriptPath = path.resolve(__dirname, '../../scripts/guard-schema-sync.js');

      let exitCode = 0;
      try {
        execSync(`node "${cliScriptPath}"`, {
          env: {
            ...process.env,
            DATABASE_URL: 'mongodb://127.0.0.1:27017/test_isolated',
            NODE_ENV: 'test',
          },
          stdio: 'pipe',
        });
      } catch (err: any) {
        exitCode = err.status;
      }

      assert.strictEqual(exitCode, 0, 'CLI guard script must exit with code 0 for local test target');
    });

    await it('5.6 CLI wrapper mode (--cli-wrapper) blocks "prisma db push" on production target', () => {
      const cliScriptPath = path.resolve(__dirname, '../../scripts/guard-schema-sync.js');

      let exitCode = 0;
      try {
        execSync(`node "${cliScriptPath}" --cli-wrapper prisma db push`, {
          env: {
            ...process.env,
            DATABASE_URL: 'mongodb+srv://admin:pass@cluster0.52cflca.mongodb.net/careerEcoSystem',
            NODE_ENV: 'production',
          },
          stdio: 'pipe',
        });
      } catch (err: any) {
        exitCode = err.status;
      }

      assert.strictEqual(exitCode, 1, 'CLI wrapper must block prisma db push on production target');
    });

    await it('5.7 CLI wrapper mode permits safe commands (like "prisma --version") without running db push guard', () => {
      const cliScriptPath = path.resolve(__dirname, '../../scripts/guard-schema-sync.js');

      let output = '';
      try {
        output = execSync(`node "${cliScriptPath}" --cli-wrapper ./node_modules/.bin/prisma --version`, {
          env: {
            ...process.env,
            DATABASE_URL: 'mongodb+srv://admin:pass@cluster0.52cflca.mongodb.net/careerEcoSystem',
            NODE_ENV: 'production',
          },
          stdio: 'pipe',
        }).toString();
      } catch (err: any) {
        assert.fail(`Safe non-push command should succeed: ${err.message}`);
      }

      assert.ok(output.includes('prisma') || output.includes('5.'), 'Prisma version output should be returned');
    });
  } catch (err) {
    console.error('Fatal test error:', err);
    process.exit(1);
  }

  console.log('\n======================================================================');
  console.log(`Remediation Gate R2 Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal execution error:', err);
  process.exit(1);
});
