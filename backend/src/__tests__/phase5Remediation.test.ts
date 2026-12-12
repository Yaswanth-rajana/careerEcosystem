import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { db, ensureConnectionTimeoutBounds } from '../db/client';
import { StorageFactory, LocalStorageProvider, R2StorageProvider } from '../services/tools/storage-provider';
import { verifyCronAuthorization } from '../auth/cronAuth';
import { RateLimitService, MongoRateLimitProvider } from '../services/tools/rate-limit-service';
import { ZeptoMailProvider } from '../services/email/zeptoMailProvider';
import { JobExpirationService } from '../services/jobExpirationService';
import { JobSearchService } from '../services/jobSearchService';
import { PasswordSetupTokenService } from '../services/passwordSetupTokenService';
import { JobIngestionService } from '../services/jobs/jobIngestionService';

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

async function runPhase5Tests() {
  console.log('\n🧪 Starting Phase 5 Pre-Launch Remediation Verification Suite...\n');

  const envSnapshot = { ...process.env };
  const restoreEnv = () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in envSnapshot)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, envSnapshot);
  };

  try {
    // ------------------------------------------------------------------
    // 1. StorageFactory fail-closed in production vs dev/test
    // ------------------------------------------------------------------
    console.log('1. Testing StorageFactory fail-closed behavior...');
    (process.env as any).NODE_ENV = 'production';
    delete process.env.STORAGE_PROVIDER;
    delete process.env.R2_ENDPOINT;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    delete process.env.R2_BUCKET_NAME;

    let threwUnsetProd = false;
    try {
      StorageFactory.getProvider();
    } catch {
      threwUnsetProd = true;
    }
    check(threwUnsetProd, 'StorageFactory throws in production when STORAGE_PROVIDER is unset');

    process.env.STORAGE_PROVIDER = 'local';
    let threwLocalProd = false;
    try {
      StorageFactory.getProvider();
    } catch {
      threwLocalProd = true;
    }
    check(threwLocalProd, 'StorageFactory throws in production when STORAGE_PROVIDER=local');

    process.env.STORAGE_PROVIDER = 'r2';
    let threwMissingR2Creds = false;
    try {
      StorageFactory.getProvider();
    } catch {
      threwMissingR2Creds = true;
    }
    check(threwMissingR2Creds, 'StorageFactory throws in production when R2 credentials are missing');

    process.env.R2_ENDPOINT = 'https://example-account.r2.cloudflarestorage.com';
    process.env.R2_ACCESS_KEY_ID = 'test-access-key';
    process.env.R2_SECRET_ACCESS_KEY = 'test-secret-key';
    process.env.R2_BUCKET_NAME = 'test-bucket';
    (StorageFactory as any).instance = null;
    const prodR2 = StorageFactory.getProvider();
    check(prodR2 instanceof R2StorageProvider, 'StorageFactory returns R2StorageProvider in production when configured');

    (process.env as any).NODE_ENV = 'development';
    delete process.env.STORAGE_PROVIDER;
    (StorageFactory as any).instance = null;
    const devLocal = StorageFactory.getProvider();
    check(devLocal instanceof LocalStorageProvider, 'StorageFactory returns LocalStorageProvider in development');

    (process.env as any).NODE_ENV = 'test';
    (StorageFactory as any).instance = null;
    const testLocal = StorageFactory.getProvider();
    check(testLocal instanceof LocalStorageProvider, 'StorageFactory returns LocalStorageProvider in test');
    (StorageFactory as any).instance = null;
    restoreEnv();

    // ------------------------------------------------------------------
    // 2. Cron authorization fail-closed & timing-safe comparison
    // ------------------------------------------------------------------
    console.log('\n2. Testing verifyCronAuthorization...');
    delete process.env.CRON_SECRET;
    const missingSecretRes = verifyCronAuthorization(
      new Request('http://localhost/api/jobs/cron/sync', {
        headers: { authorization: 'Bearer anything' },
      })
    );
    check(!missingSecretRes.authorized && missingSecretRes.status === 500, 'Missing CRON_SECRET fails closed with 500');

    process.env.CRON_SECRET = 'super-secret-cron-token-phase5';
    const noHeaderRes = verifyCronAuthorization(new Request('http://localhost/api/jobs/cron/sync'));
    check(!noHeaderRes.authorized && noHeaderRes.status === 401, 'Missing Authorization header fails with 401');

    const wrongSecretRes = verifyCronAuthorization(
      new Request('http://localhost/api/jobs/cron/sync', {
        headers: { authorization: 'Bearer wrong-token' },
      })
    );
    check(!wrongSecretRes.authorized && wrongSecretRes.status === 401, 'Wrong CRON_SECRET fails with 401');

    const validSecretRes = verifyCronAuthorization(
      new Request('http://localhost/api/jobs/cron/sync', {
        headers: { authorization: 'Bearer super-secret-cron-token-phase5' },
      })
    );
    check(validSecretRes.authorized === true, 'Valid CRON_SECRET succeeds');
    restoreEnv();

    // ------------------------------------------------------------------
    // 3. RateLimitService concurrency + production fail-closed
    // ------------------------------------------------------------------
    console.log('\n3. Testing RateLimitService concurrency & prod fail-closed...');
    const rlKey = `phase5_concurrent_${Date.now()}`;
    const rlOutcomes = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        RateLimitService.enforceLimit('phase5_test', rlKey, 3, 60_000)
      )
    );
    const rlSuccessCount = rlOutcomes.filter((o) => o.status === 'fulfilled').length;
    const rlRejectedCount = rlOutcomes.filter((o) => o.status === 'rejected').length;
    check(rlSuccessCount === 3 && rlRejectedCount === 3, `RateLimitService enforces exact limit under concurrency (${rlSuccessCount} ok, ${rlRejectedCount} limited)`);

    // Production MongoRateLimitProvider fail-closed when collection command fails
    (process.env as any).NODE_ENV = 'production';
    const brokenProvider = new MongoRateLimitProvider();
    const originalRunCommand = (db as any).$runCommandRaw;
    (db as any).$runCommandRaw = async () => {
      throw new Error('Simulated Mongo outage');
    };
    let mongoFailedClosed = false;
    try {
      await brokenProvider.checkRateLimit('prod_outage_key', 5, 60_000);
    } catch (err: any) {
      mongoFailedClosed = err?.code === 'RATE_LIMITED';
    } finally {
      (db as any).$runCommandRaw = originalRunCommand;
      restoreEnv();
    }
    check(mongoFailedClosed, 'MongoRateLimitProvider fails closed in production when DB fails');

    // ------------------------------------------------------------------
    // 4. ZeptoMailProvider production fail-closed vs dev simulation
    // ------------------------------------------------------------------
    console.log('\n4. Testing ZeptoMailProvider production fail-closed...');
    delete process.env.ZEPTOMAIL_SEND_MAIL_TOKEN;
    delete process.env.ZEPTOMAIL_API_KEY;
    delete process.env.ZEPTO_API_KEY;

    (process.env as any).NODE_ENV = 'production';
    const prodMailer = new ZeptoMailProvider();
    const prodMailRes = await prodMailer.sendEmail({
      to: 'test@example.com',
      subject: 'Test',
      htmlBody: '<p>Hi</p>',
    });
    check(prodMailRes.success === false && !prodMailRes.simulated, 'ZeptoMailProvider fails closed in production when API key missing');

    (process.env as any).NODE_ENV = 'development';
    const devMailer = new ZeptoMailProvider();
    const devMailRes = await devMailer.sendEmail({
      to: 'test@example.com',
      subject: 'Test',
      htmlBody: '<p>Hi</p>',
    });
    check(devMailRes.success === true && devMailRes.simulated === true, 'ZeptoMailProvider uses simulated mode in development when API key missing');
    restoreEnv();

    // ------------------------------------------------------------------
    // 5. Mentor auth & security header static checks
    // ------------------------------------------------------------------
    console.log('\n5. Testing Mentor auth & portal security headers...');
    const rootDir = path.resolve(__dirname, '../../..');
    const mentorLoginSrc = fs.readFileSync(path.join(rootDir, 'mentor/src/app/api/mentor/auth/login/route.ts'), 'utf8');
    const mentorMwSrc = fs.readFileSync(path.join(rootDir, 'mentor/src/middleware.ts'), 'utf8');
    const mentorServerAuthSrc = fs.readFileSync(path.join(rootDir, 'mentor/src/lib/serverAuth.ts'), 'utf8');

    check(
      mentorLoginSrc.includes("authUser.role !== 'SUPER_ADMIN'") &&
        mentorLoginSrc.includes('RateLimitService.enforceLimit'),
      'Mentor login preserves SUPER_ADMIN role and enforces rate limiting'
    );
    check(
      !mentorMwSrc.includes('CANDIDATE_COOKIE_NAME') && !mentorServerAuthSrc.includes('CANDIDATE_COOKIE_NAME'),
      'Mentor middleware and serverAuth do not fall back to CANDIDATE_COOKIE_NAME'
    );

    for (const appDir of ['frontend', 'recruiter', 'mentor', 'admin']) {
      const cfg = fs.readFileSync(path.join(rootDir, appDir, 'next.config.js'), 'utf8');
      const hasAllHeaders =
        cfg.includes('Strict-Transport-Security') &&
        cfg.includes('X-Frame-Options') &&
        cfg.includes('X-Content-Type-Options') &&
        cfg.includes('Referrer-Policy') &&
        cfg.includes('Permissions-Policy') &&
        cfg.includes('Content-Security-Policy');
      check(hasAllHeaders, `${appDir}/next.config.js defines all required security headers`);
    }

    // ------------------------------------------------------------------
    // 6. DB pool & timeout bounds check
    // ------------------------------------------------------------------
    console.log('\n6. Testing DB connection pool & timeout bounds...');
    const boundedUrl = ensureConnectionTimeoutBounds('mongodb://127.0.0.1:27018/pathway_jobs_dev');
    check(
      boundedUrl.includes('maxPoolSize=10') &&
        boundedUrl.includes('socketTimeoutMS=20000') &&
        boundedUrl.includes('connectTimeoutMS=10000') &&
        boundedUrl.includes('serverSelectionTimeoutMS=10000'),
      'ensureConnectionTimeoutBounds sets maxPoolSize=10 and timeout bounds'
    );

    // ------------------------------------------------------------------
    // 7. JobIngestionService 4-provider dispatch (offline mock)
    // ------------------------------------------------------------------
    console.log('\n7. Testing 4-provider dispatch in JobIngestionService (offline)...');
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url: any) => {
      const urlStr = String(url);
      if (urlStr.includes('adzuna.com')) {
        return new Response(JSON.stringify({ results: [], count: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (urlStr.includes('jobvetta')) {
        return new Response(JSON.stringify({ data: [], jobs: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ jobs: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    process.env.ADZUNA_APP_ID = 'offline-mock-app-id';
    process.env.ADZUNA_APP_KEY = 'offline-mock-app-key';
    process.env.JOBVETTA_API_KEY = 'offline-mock-jobvetta-key';

    let adzunaDispatchOk = false;
    let jobvettaDispatchOk = false;
    try {
      const adzRes = await JobIngestionService.executeSyncEmployer({
        name: 'Offline Adzuna Mock',
        provider: 'ADZUNA',
        boardToken: 'software-engineering',
        companyId: 'offline-adzuna-co',
      } as any);
      adzunaDispatchOk = Boolean(adzRes) && !String(adzRes.error || '').includes('Unsupported provider');

      const jvRes = await JobIngestionService.executeSyncEmployer({
        name: 'Offline Jobvetta Mock',
        provider: 'JOBVETTA',
        boardToken: 'software-engineering',
        companyId: 'offline-jobvetta-co',
      } as any);
      jobvettaDispatchOk = Boolean(jvRes) && !String(jvRes.error || '').includes('Unsupported provider');
    } finally {
      globalThis.fetch = origFetch;
      restoreEnv();
    }
    check(adzunaDispatchOk, 'JobIngestionService dispatches ADZUNA provider without unsupported error');
    check(jobvettaDispatchOk, 'JobIngestionService dispatches JOBVETTA provider without unsupported error');

    // ------------------------------------------------------------------
    // 8. JobExpirationService: Jobvetta 60-day expiry + DIRECT preservation
    // ------------------------------------------------------------------
    console.log('\n8. Testing expireOldJobs() with Jobvetta 60-day policy...');
    const now = new Date();
    const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);
    const createdJobIds: string[] = [];

    try {
      const jvOld = await db.job.create({
        data: {
          title: 'Phase5 Expired Jobvetta Test',
          company: 'Phase5 Test Co',
          location: 'Bengaluru, India',
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: 'Mid Level',
          description: 'Test description',
          status: 'PUBLISHED',
          source: 'JOBVETTA',
          externalId: `p5_jv_old_${Date.now()}`,
          publishedAt: daysAgo(65),
        },
      });
      createdJobIds.push(jvOld.id);

      const jvFresh = await db.job.create({
        data: {
          title: 'Phase5 Fresh Jobvetta Test',
          company: 'Phase5 Test Co',
          location: 'Bengaluru, India',
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: 'Mid Level',
          description: 'Test description',
          status: 'PUBLISHED',
          source: 'JOBVETTA',
          externalId: `p5_jv_fresh_${Date.now()}`,
          publishedAt: daysAgo(10),
        },
      });
      createdJobIds.push(jvFresh.id);

      const directOld = await db.job.create({
        data: {
          title: 'Phase5 Direct Job Test',
          company: 'Phase5 Test Co',
          location: 'Bengaluru, India',
          workMode: 'Remote',
          employmentType: 'Full-time',
          experienceLevel: 'Mid Level',
          description: 'Test description',
          status: 'PUBLISHED',
          source: 'DIRECT',
          publishedAt: daysAgo(90),
        },
      });
      createdJobIds.push(directOld.id);

      await JobExpirationService.expireOldJobs();

      const [jvOldAfter, jvFreshAfter, directAfter] = await Promise.all([
        db.job.findUnique({ where: { id: jvOld.id }, select: { status: true } }),
        db.job.findUnique({ where: { id: jvFresh.id }, select: { status: true } }),
        db.job.findUnique({ where: { id: directOld.id }, select: { status: true } }),
      ]);

      check(jvOldAfter?.status === 'EXPIRED', '65-day old JOBVETTA job expires via expireOldJobs()');
      check(jvFreshAfter?.status === 'PUBLISHED', '10-day old JOBVETTA job remains PUBLISHED');
      check(directAfter?.status === 'PUBLISHED', '90-day old DIRECT job remains PUBLISHED');
    } finally {
      if (createdJobIds.length > 0) {
        await db.job.deleteMany({ where: { id: { in: createdJobIds } } });
      }
    }

    // ------------------------------------------------------------------
    // 9. Relevance pagination beyond 200 records
    // ------------------------------------------------------------------
    console.log('\n9. Testing JobSearchService relevance pagination beyond 200 records...');
    const relTag = `phase5rel_${Date.now()}`;
    const relJobsPayload = Array.from({ length: 210 }, (_, idx) => ({
      title: `Backend Engineer ${relTag} #${idx}`,
      company: 'Phase5 Scale Corp',
      location: 'Bengaluru, India',
      workMode: 'Hybrid',
      employmentType: 'Full-time',
      experienceLevel: 'Mid Level',
      description: 'Test relevance pagination beyond 200 records',
      skills: ['TypeScript'],
      status: 'PUBLISHED' as const,
      source: 'DIRECT',
      publishedAt: new Date(now.getTime() - idx * 60_000),
    }));

    try {
      await db.job.createMany({ data: relJobsPayload });
      const page11 = await JobSearchService.searchJobs({
        q: relTag,
        sort: 'relevance',
        page: 11,
        limit: 20,
      });

      check(
        page11.total === 210 && page11.totalPages === 11 && page11.items.length === 10,
        `Relevance pagination page 11 returns 10 items (total=${page11.total}, totalPages=${page11.totalPages})`
      );
    } finally {
      await db.job.deleteMany({ where: { title: { contains: relTag } } });
    }

    // ------------------------------------------------------------------
    // 10. Atomic PasswordSetupTokenService single-use race safety
    // ------------------------------------------------------------------
    console.log('\n10. Testing atomic PasswordSetupTokenService single-use enforcement...');
    const tempEmail = `phase5_token_${Date.now()}@example.com`;
    let tempUserId: string | null = null;
    try {
      const tempUser = await db.user.create({
        data: {
          email: tempEmail,
          name: 'Phase5 Token Test',
          role: 'MENTOR',
          status: 'ACTIVE',
          mustChangePassword: true,
        },
      });
      tempUserId = tempUser.id;

      const { rawToken } = await PasswordSetupTokenService.createSetupToken(tempUser.id);
      const consumeResults = await Promise.allSettled([
        PasswordSetupTokenService.consumeSetupToken(rawToken, 'StrongPass123!'),
        PasswordSetupTokenService.consumeSetupToken(rawToken, 'StrongPass123!'),
      ]);

      const successes = consumeResults.filter((r) => r.status === 'fulfilled').length;
      const failures = consumeResults.filter((r) => r.status === 'rejected').length;
      check(
        successes === 1 && failures === 1,
        `Concurrent consumeSetupToken allows exactly 1 success and 1 rejection (${successes} ok, ${failures} rejected)`
      );
    } finally {
      if (tempUserId) {
        await db.session.deleteMany({ where: { userId: tempUserId } });
        await db.passwordSetupToken.deleteMany({ where: { userId: tempUserId } });
        await db.auditLog.deleteMany({ where: { actorId: tempUserId } });
        await db.user.deleteMany({ where: { id: tempUserId } });
      }
    }

    console.log(`\n📊 Phase 5 Suite Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    restoreEnv();
    await db.$disconnect();
  }
}

runPhase5Tests().catch((err) => {
  console.error('Phase 5 test runner error:', err);
  process.exit(1);
});
