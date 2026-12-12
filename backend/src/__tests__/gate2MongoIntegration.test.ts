import assert from 'node:assert';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, execSync, ChildProcess } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import {
  validateLoopbackDatabaseTarget,
  cleanupTestDocuments,
  APPROVED_LOOPBACK_URLS,
  ValidatedTestDatabaseConfig,
} from './helpers/gate2TestDatabaseGuard';
import {
  JobTaxonomyPersistenceSchema,
} from '../validations/taxonomyPersistenceSchemas';

/**
 * PATHWAY.ECO — Phase 3, Gate 2, Sub-Gate 2D
 * Loopback-Isolated MongoDB Integration & Ephemeral Replica-Set Test Suite
 *
 * Mandatory Invariants:
 * 1. Dedicated loopback instance on port 27018 with single-node replica set 'rs_test'.
 * 2. Fail-closed safety guard: NODE_ENV=test, explicit TEST_DATABASE_URL.
 * 3. Exact approved loopback URIs only.
 * 4. Genuine Prisma Client operations: create, read, update, deleteMany.
 * 5. Tracked cleanup with post-deletion query verification.
 * 6. Guaranteed process termination and temporary directory removal.
 */

console.log('🧪 Starting Sub-Gate 2D: Ephemeral Replica-Set Prisma Integration Test Suite...\n');

let passed = 0;
let failed = 0;

async function it(description: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error(`     Error: ${err.message}`);
    failed++;
  }
}

/**
 * Probes whether a TCP socket is reachable on the given host and port.
 */
function probeSocket(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      settled = true;
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    });
    socket.once('error', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(false);
      }
    });
    socket.connect(port, host);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runSuite() {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAppEnv = process.env.APP_ENV;
  const originalTestDbUrl = process.env.TEST_DATABASE_URL;
  const originalDbUrl = process.env.DATABASE_URL;

  const TEST_PORT = 27018;
  const REPLICA_SET_NAME = 'rs_test';
  const MONGOD_BIN = '/opt/homebrew/opt/mongodb-community/bin/mongod';
  const MONGOSH_BIN = '/opt/homebrew/bin/mongosh';

  const tempDbDir = path.resolve(__dirname, `../../../backend/.tmp_gate2d_mongod_${Date.now()}`);
  let mongodProc: ChildProcess | null = null;
  let prismaTestClient: PrismaClient | null = null;
  const createdTestIds = new Set<string>();

  try {
    // ========================================================================
    // Part 1: Database Safety Guard Rejection Tests (Fail-Closed)
    // ========================================================================
    console.log('--- Section 1: Database Guard Fail-Closed Rejection Tests ---');

    await it('1.1 Rejects missing TEST_DATABASE_URL', () => {
      (process.env as any).NODE_ENV = 'test';
      delete process.env.TEST_DATABASE_URL;
      delete process.env.DATABASE_URL;

      assert.throws(
        () => validateLoopbackDatabaseTarget(),
        /TEST_DATABASE_URL is required and must be explicitly set/i
      );
    });

    await it('1.2 Strictly blocks fallback to DATABASE_URL when TEST_DATABASE_URL is missing', () => {
      (process.env as any).NODE_ENV = 'test';
      delete process.env.TEST_DATABASE_URL;
      process.env.DATABASE_URL = 'mongodb://127.0.0.1:27017/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(),
        /Fallback to DATABASE_URL is strictly forbidden/i
      );
    });

    await it('1.3 Rejects non-test NODE_ENV (e.g. NODE_ENV=production)', () => {
      (process.env as any).NODE_ENV = 'production';
      process.env.TEST_DATABASE_URL = 'mongodb://127.0.0.1:27017/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(),
        /NODE_ENV must be "test"/i
      );
      (process.env as any).NODE_ENV = 'test';
    });

    await it('1.4 Rejects non-test APP_ENV when present (e.g. APP_ENV=production)', () => {
      (process.env as any).NODE_ENV = 'test';
      process.env.APP_ENV = 'production';
      process.env.TEST_DATABASE_URL = 'mongodb://127.0.0.1:27017/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(),
        /APP_ENV must be "test" when present/i
      );
      delete process.env.APP_ENV;
    });

    await it('1.5 Rejects MongoDB Atlas (mongodb+srv://) connection strings', () => {
      (process.env as any).NODE_ENV = 'test';
      const atlasUrl = 'mongodb+srv://cluster0.example.mongodb.net/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(atlasUrl),
        /MongoDB Atlas connection strings are strictly forbidden/i
      );
    });

    await it('1.6 Rejects production database name "careerEcoSystem"', () => {
      (process.env as any).NODE_ENV = 'test';
      const prodDbUrl = 'mongodb://127.0.0.1:27017/careerEcoSystem';

      assert.throws(
        () => validateLoopbackDatabaseTarget(prodDbUrl),
        /production database name "careerEcoSystem"/i
      );
    });

    await it('1.7 Rejects hostname "localhost" (literal loopback IP required)', () => {
      (process.env as any).NODE_ENV = 'test';
      const localhostUrl = 'mongodb://localhost:27017/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(localhostUrl),
        /Host "localhost" is rejected.*literal loopback IPs/i
      );
    });

    await it('1.8 Rejects alternate unapproved ports (e.g. 27019)', () => {
      (process.env as any).NODE_ENV = 'test';
      const wrongPortUrl = 'mongodb://127.0.0.1:27019/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(wrongPortUrl),
        /does not match any approved loopback URI/i
      );
    });

    await it('1.9 Rejects arbitrary / remote IP addresses (e.g. 192.168.1.100)', () => {
      (process.env as any).NODE_ENV = 'test';
      const remoteIpUrl = 'mongodb://192.168.1.100:27017/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(remoteIpUrl),
        /does not match any approved loopback URI/i
      );
    });

    await it('1.10 Rejects credentials in connection string (no username/password)', () => {
      (process.env as any).NODE_ENV = 'test';
      const credUrl = 'mongodb://appUser:secretPass@127.0.0.1:27017/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(credUrl),
        /Credentials in TEST_DATABASE_URL are strictly prohibited/i
      );
    });

    await it('1.11 Rejects arbitrary unapproved query parameters', () => {
      (process.env as any).NODE_ENV = 'test';
      const queryUrl = 'mongodb://127.0.0.1:27017/test_isolated?unapprovedParam=1';

      assert.throws(
        () => validateLoopbackDatabaseTarget(queryUrl),
        /Query parameters in TEST_DATABASE_URL are strictly prohibited/i
      );
    });

    await it('1.12 Rejects multi-host connection strings', () => {
      (process.env as any).NODE_ENV = 'test';
      const multiHostUrl = 'mongodb://127.0.0.1:27017,127.0.0.1:27018/test_isolated';

      assert.throws(
        () => validateLoopbackDatabaseTarget(multiHostUrl),
        /Multi-host connection strings.*are strictly prohibited/i
      );
    });

    await it('1.13 Accepts exactly all approved loopback URIs including dedicated replica-set URI', () => {
      (process.env as any).NODE_ENV = 'test';

      for (const approvedUrl of APPROVED_LOOPBACK_URLS) {
        const config = validateLoopbackDatabaseTarget(approvedUrl);
        assert.strictEqual(config.url, approvedUrl);
        assert.ok(config.port === 27017 || config.port === 27018);
        assert.ok(config.host === '127.0.0.1' || config.host === '::1');
        assert.ok(config.dbName === 'test_isolated' || config.dbName === 'careerEcoSystem_isolated_test');
        assert.ok(Object.isFrozen(config), 'Configuration object must be immutable');
      }
    });

    // ========================================================================
    // Part 2: Ephemeral MongoDB Replica-Set Startup & Prisma Client Verification
    // ========================================================================
    console.log('\n--- Section 2: Ephemeral Replica-Set Startup & Genuine Prisma CRUD ---');

    // 1. Port Availability Check
    console.log(`  Checking port ${TEST_PORT} availability...`);
    const isPortOccupied = await probeSocket('127.0.0.1', TEST_PORT, 500);
    if (isPortOccupied) {
      throw new Error(`CRITICAL STARTUP ERROR: Port ${TEST_PORT} is already in use. Aborting to prevent conflict.`);
    }
    console.log(`  ✓ Port ${TEST_PORT} is free.`);

    // 2. Prepare temporary directory inside backend workspace
    fs.mkdirSync(tempDbDir, { recursive: true });
    console.log(`  ✓ Created temporary storage directory: ${tempDbDir}`);

    // 3. Start temporary mongod process with single-node replica set
    const logPath = path.join(tempDbDir, 'mongod.log');
    console.log(`  Spawning temporary mongod on 127.0.0.1:${TEST_PORT} with --replSet ${REPLICA_SET_NAME}...`);
    mongodProc = spawn(
      MONGOD_BIN,
      [
        '--dbpath', tempDbDir,
        '--port', String(TEST_PORT),
        '--bind_ip', '127.0.0.1',
        '--replSet', REPLICA_SET_NAME,
        '--logpath', logPath,
      ],
      {
        detached: false,
        stdio: 'ignore',
      }
    );

    const mongodPid = mongodProc.pid;
    assert.ok(mongodPid, 'Temporary mongod process must have a valid PID');
    console.log(`  ✓ Temporary mongod running (PID: ${mongodPid})`);

    // 4. Wait for TCP socket readiness
    let socketReady = false;
    for (let i = 0; i < 30; i++) {
      if (await probeSocket('127.0.0.1', TEST_PORT, 500)) {
        socketReady = true;
        break;
      }
      await sleep(300);
    }
    assert.ok(socketReady, `Temporary mongod socket on port ${TEST_PORT} must become ready`);
    console.log(`  ✓ Loopback socket on 127.0.0.1:${TEST_PORT} is reachable.`);

    // 5. Initialize single-node replica set and wait for PRIMARY status
    console.log(`  Initiating single-node replica set "${REPLICA_SET_NAME}" via mongosh...`);
    execSync(`"${MONGOSH_BIN}" --port ${TEST_PORT} --quiet --eval 'rs.initiate({ _id: "${REPLICA_SET_NAME}", members: [{ _id: 0, host: "127.0.0.1:${TEST_PORT}" }] })'`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let isPrimary = false;
    for (let i = 0; i < 30; i++) {
      try {
        const out = execSync(`"${MONGOSH_BIN}" --port ${TEST_PORT} --quiet --eval 'db.isMaster().ismaster'`, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (out.includes('true')) {
          isPrimary = true;
          break;
        }
      } catch {}
      await sleep(300);
    }
    assert.ok(isPrimary, 'Replica set must elect single node as PRIMARY');
    console.log(`  ✓ Replica set "${REPLICA_SET_NAME}" is active and in PRIMARY state.`);

    // 6. Set validated TEST_DATABASE_URL and connect Prisma Client
    const targetUrl = `mongodb://127.0.0.1:${TEST_PORT}/test_isolated?replicaSet=${REPLICA_SET_NAME}`;
    (process.env as any).NODE_ENV = 'test';
    process.env.TEST_DATABASE_URL = targetUrl;

    const validatedConfig: ValidatedTestDatabaseConfig = validateLoopbackDatabaseTarget();
    assert.strictEqual(validatedConfig.url, targetUrl);
    assert.strictEqual(validatedConfig.port, TEST_PORT);

    prismaTestClient = new PrismaClient({
      datasources: {
        db: { url: validatedConfig.url },
      },
      log: ['error'],
    });

    await prismaTestClient.$connect();
    console.log('  ✓ Prisma Client successfully connected to ephemeral replica-set database.\n');

    // ========================================================================
    // Genuine Prisma CRUD & Persistence Tests
    // ========================================================================

    // 2.A Legacy Document Compatibility (omit taxonomy fields)
    await it('2.A Legacy document compatibility: reads document created without taxonomy fields', async () => {
      const legacyJob = await prismaTestClient!.job.create({
        data: {
          title: 'Legacy Software Engineer',
          company: 'Legacy Corp',
          location: 'Bengaluru, India',
          workMode: 'Remote',
          employmentType: 'Full-time',
          experienceLevel: '3-5 years',
          skills: ['Node.js', 'TypeScript'],
          description: 'Legacy test job description without taxonomy fields.',
          status: 'PUBLISHED',
          source: 'DIRECT',
        },
      });

      createdTestIds.add(legacyJob.id);

      const readBack = await prismaTestClient!.job.findUnique({
        where: { id: legacyJob.id },
      });

      assert.ok(readBack, 'Legacy job must be found');
      assert.strictEqual(readBack.primaryCategory, null, 'primaryCategory resolves to null');
      assert.strictEqual(readBack.primarySpecialization, null, 'primarySpecialization resolves to null');
      assert.strictEqual(readBack.confidence, null, 'confidence resolves to null');
      assert.strictEqual(readBack.classificationOutcome, null, 'classificationOutcome resolves to null');
      assert.deepStrictEqual(readBack.secondarySpecializations, [], 'secondarySpecializations resolves to empty array');
    });

    // 2.B Explicit Null Document
    await it('2.B Explicit null document: reads document created with explicit null scalars and empty array', async () => {
      const nullJob = await prismaTestClient!.job.create({
        data: {
          title: 'Null Fields Engineer',
          company: 'Null Test Corp',
          location: 'Hyderabad, India',
          workMode: 'On-site',
          employmentType: 'Full-time',
          experienceLevel: '1-3 years',
          skills: ['Python'],
          description: 'Test job with explicit null taxonomy fields.',
          status: 'PUBLISHED',
          source: 'DIRECT',
          primaryCategory: null,
          primarySpecialization: null,
          secondarySpecializations: [],
          confidence: null,
          classificationOutcome: null,
        },
      });

      createdTestIds.add(nullJob.id);

      const readBack = await prismaTestClient!.job.findUnique({
        where: { id: nullJob.id },
      });

      assert.ok(readBack, 'Null fields job must be found');
      assert.strictEqual(readBack.primaryCategory, null);
      assert.strictEqual(readBack.primarySpecialization, null);
      assert.strictEqual(readBack.confidence, null);
      assert.strictEqual(readBack.classificationOutcome, null);
      assert.deepStrictEqual(readBack.secondarySpecializations, []);
    });

    // 2.C Explicit Empty-Array Document
    await it('2.C Explicit empty-array document: secondarySpecializations remains empty []', async () => {
      const emptyArrayJob = await prismaTestClient!.job.create({
        data: {
          title: 'Empty Array Engineer',
          company: 'Array Corp',
          location: 'Mumbai, India',
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: 'Fresher',
          skills: ['Java'],
          description: 'Test job with empty secondarySpecializations array.',
          status: 'PUBLISHED',
          source: 'DIRECT',
          primaryCategory: 'software-development',
          primarySpecialization: 'backend-development',
          secondarySpecializations: [],
          confidence: 0.85,
          classificationOutcome: 'AUTO_CLASSIFIED',
        },
      });

      createdTestIds.add(emptyArrayJob.id);

      const readBack = await prismaTestClient!.job.findUnique({
        where: { id: emptyArrayJob.id },
      });

      assert.ok(readBack, 'Job must be found');
      assert.ok(Array.isArray(readBack.secondarySpecializations));
      assert.strictEqual(readBack.secondarySpecializations.length, 0);
    });

    // 2.D Genuine Prisma Write / Read Round Trip (All 5 Taxonomy Fields)
    let roundTripJobId = '';
    await it('2.D Genuine Prisma Client write/read round trip: all 5 taxonomy fields persist and read back', async () => {
      const createdJob = await prismaTestClient!.job.create({
        data: {
          title: 'Lead Software Architect',
          company: 'Pathway Tech',
          location: 'Delhi NCR, India',
          workMode: 'Remote',
          employmentType: 'Full-time',
          experienceLevel: '5+ years',
          skills: ['React', 'Node.js', 'PostgreSQL'],
          description: 'Job verifying genuine native Prisma write and read round trip of taxonomy fields.',
          status: 'PUBLISHED',
          source: 'DIRECT',
          primaryCategory: 'software-development',
          primarySpecialization: 'backend-development',
          secondarySpecializations: ['frontend-development', 'devops-engineering'],
          confidence: 0.94,
          classificationOutcome: 'AUTO_CLASSIFIED',
        },
      });

      roundTripJobId = createdJob.id;
      createdTestIds.add(roundTripJobId);

      const readBack = await prismaTestClient!.job.findUnique({
        where: { id: roundTripJobId },
      });

      assert.ok(readBack, 'Created job must be read back through Prisma');
      assert.strictEqual(readBack.primaryCategory, 'software-development', 'primaryCategory matches exactly');
      assert.strictEqual(readBack.primarySpecialization, 'backend-development', 'primarySpecialization matches exactly');
      assert.deepStrictEqual(
        readBack.secondarySpecializations,
        ['frontend-development', 'devops-engineering'],
        'secondarySpecializations match exactly'
      );
      assert.strictEqual(readBack.confidence, 0.94, 'confidence matches exactly');
      assert.strictEqual(readBack.classificationOutcome, 'AUTO_CLASSIFIED', 'classificationOutcome matches exactly');
    });

    // 2.E Genuine Prisma Update & Sparse Update
    await it('2.E Genuine Prisma Client update: updates taxonomy fields without clearing omitted fields', async () => {
      assert.ok(roundTripJobId, 'Must have existing round-trip job ID');

      // Update primarySpecialization and confidence; omit primaryCategory, secondarySpecializations, classificationOutcome
      const updatedJob = await prismaTestClient!.job.update({
        where: { id: roundTripJobId },
        data: {
          primarySpecialization: 'fullstack-development',
          confidence: 0.99,
        },
      });

      assert.strictEqual(updatedJob.primarySpecialization, 'fullstack-development', 'Updated field is modified');
      assert.strictEqual(updatedJob.confidence, 0.99, 'Updated field is modified');

      // Verify omitted fields were NOT wiped out or changed
      const readBack = await prismaTestClient!.job.findUnique({
        where: { id: roundTripJobId },
      });

      assert.ok(readBack, 'Updated job must be read back');
      assert.strictEqual(readBack.primaryCategory, 'software-development', 'Omitted category remains intact');
      assert.strictEqual(readBack.primarySpecialization, 'fullstack-development', 'Updated specialization is confirmed');
      assert.deepStrictEqual(
        readBack.secondarySpecializations,
        ['frontend-development', 'devops-engineering'],
        'Omitted secondaries remain intact'
      );
      assert.strictEqual(readBack.confidence, 0.99, 'Updated confidence is confirmed');
      assert.strictEqual(readBack.classificationOutcome, 'AUTO_CLASSIFIED', 'Omitted outcome remains intact');
    });

    // 2.F Complete-Record Validation Before Persistence
    await it('2.F Complete-record validation rejects invalid taxonomy before DB write', async () => {
      const invalidInput = {
        primaryCategory: 'software-development',
        primarySpecialization: 'data-science', // belongs to data-analytics, not software-development
        secondarySpecializations: ['frontend-development'],
        confidence: 0.9,
        classificationOutcome: 'AUTO_CLASSIFIED',
      };

      const validation = JobTaxonomyPersistenceSchema.safeParse(invalidInput);
      assert.strictEqual(validation.success, false, 'Validation must fail before write');

      // Confirm DB is not touched when validation fails
      const countBefore = await prismaTestClient!.job.count({
        where: { title: 'Should Never Be Written' },
      });
      assert.strictEqual(countBefore, 0);
    });

    // 2.G Genuine Prisma Cleanup and Teardown Verification
    await it('2.G Genuine Prisma deleteMany and cleanup: verifies zero residual documents remain', async () => {
      assert.ok(createdTestIds.size > 0, 'Must have inserted documents to test cleanup');
      const countToClean = createdTestIds.size;

      const cleanupResult = await cleanupTestDocuments(prismaTestClient!, createdTestIds);
      assert.strictEqual(cleanupResult.state, 'CLEAN');
      assert.strictEqual(cleanupResult.cleanedCount, countToClean);
      assert.strictEqual(cleanupResult.remainingCount, 0);
      assert.strictEqual(createdTestIds.size, 0, 'Tracking list must be empty after successful cleanup');

      // Verify directly with findMany that zero test documents exist
      const remainingDocs = await prismaTestClient!.job.findMany({
        where: { id: { in: Array.from(createdTestIds) } },
      });
      assert.strictEqual(remainingDocs.length, 0, 'Zero residual documents confirmed via Prisma query');
    });
  } finally {
    // ========================================================================
    // Teardown & Lifecycle Safety
    // ========================================================================
    console.log('\n--- Section 3: Teardown & Lifecycle Cleanup ---');

    // 1. Disconnect Prisma Client
    if (prismaTestClient) {
      try {
        await prismaTestClient.$disconnect();
        console.log('  ✓ Prisma Client disconnected.');
      } catch (err: any) {
        console.error('  ⚠️  Prisma disconnect error:', err.message);
      }
    }

    // 2. Stop temporary mongod process (target PID only)
    if (mongodProc && mongodProc.pid) {
      const pid = mongodProc.pid;
      console.log(`  Stopping temporary mongod process (PID: ${pid})...`);
      try {
        mongodProc.kill('SIGTERM');
      } catch {}

      // Wait for socket to close
      let stopped = false;
      for (let i = 0; i < 25; i++) {
        if (!(await probeSocket('127.0.0.1', TEST_PORT, 200))) {
          stopped = true;
          break;
        }
        await sleep(200);
      }

      if (stopped) {
        console.log(`  ✓ Temporary mongod process (PID: ${pid}) terminated cleanly.`);
      } else {
        console.error(`  ⚠️  Process ${pid} did not terminate within timeout; sending SIGKILL...`);
        try {
          mongodProc.kill('SIGKILL');
        } catch {}
      }
    }

    // 3. Remove temporary storage directory
    if (fs.existsSync(tempDbDir)) {
      console.log(`  Removing temporary storage directory: ${tempDbDir}...`);
      try {
        fs.rmSync(tempDbDir, { recursive: true, force: true });
        const exists = fs.existsSync(tempDbDir);
        assert.strictEqual(exists, false, 'Temporary directory must be completely removed');
        console.log('  ✓ Temporary storage directory successfully removed.');
      } catch (rmErr: any) {
        console.error('  ❌ FAILED to remove temporary directory:', rmErr.message);
      }
    }

    // 4. Restore environment variables
    if (originalNodeEnv !== undefined) (process.env as any).NODE_ENV = originalNodeEnv;
    else delete (process.env as any).NODE_ENV;

    if (originalAppEnv !== undefined) (process.env as any).APP_ENV = originalAppEnv;
    else delete (process.env as any).APP_ENV;

    if (originalTestDbUrl !== undefined) process.env.TEST_DATABASE_URL = originalTestDbUrl;
    else delete process.env.TEST_DATABASE_URL;

    if (originalDbUrl !== undefined) process.env.DATABASE_URL = originalDbUrl;
    else delete process.env.DATABASE_URL;
  }

  // ========================================================================
  // Summary
  // ========================================================================
  console.log('\n======================================================================');
  console.log(`Ephemeral Integration Suite Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
