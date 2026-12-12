import assert from 'node:assert/strict';
import { db } from '../db/client';
import { JobIngestionService } from '../services/jobs/jobIngestionService';
import { getAllScheduledSyncTargets, getScheduledAdzunaTargets, getScheduledJobvettaTargets } from '../services/jobs/employerRegistry';
import { AdzunaQuotaManager } from '../services/jobs/adapters/adzunaAdapter';
import { JobvettaQuotaManager } from '../services/jobs/adapters/jobvettaAdapter';
import { DistributedSyncLockService, SyncConflictError } from '../services/jobs/distributedSyncLockService';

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

async function main() {
  const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  assert.ok(
    dbUrl.includes('test_phase54_four_provider_sync'),
    `Refusing to run unless TEST_DATABASE_URL targets isolated test_phase54_four_provider_sync (got: ${dbUrl})`
  );

  console.log('\n🧪 Starting Phase 5.4 Four-Provider Scheduled Sync Test Suite (Offline Mocked)...\n');

  const envSnapshot = { ...process.env };
  const origFetch = globalThis.fetch;
  const restoreEnv = () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in envSnapshot)) delete process.env[key];
    }
    Object.assign(process.env, envSnapshot);
  };

  try {
    // ------------------------------------------------------------------
    // 1. Registry targets for all 4 providers (5 ATS + 10 Adzuna + 10 Jobvetta)
    // ------------------------------------------------------------------
    const adzTargets = getScheduledAdzunaTargets();
    const jvTargets = getScheduledJobvettaTargets();
    const allTargets = getAllScheduledSyncTargets();
    check(adzTargets.length === 10, `Adzuna scheduled targets cover all 10 career directions (${adzTargets.length})`);
    check(jvTargets.length === 10, `Jobvetta scheduled targets cover all 10 career directions (${jvTargets.length})`);
    check(
      allTargets.some((t) => t.provider === 'GREENHOUSE') &&
        allTargets.some((t) => t.provider === 'LEVER') &&
        allTargets.some((t) => t.provider === 'ADZUNA') &&
        allTargets.some((t) => t.provider === 'JOBVETTA'),
      'getAllScheduledSyncTargets includes all 4 providers'
    );

    // ------------------------------------------------------------------
    // 2. All 4 providers execute in syncAllVerifiedEmployers (mocked fetch)
    // ------------------------------------------------------------------
    process.env.ADZUNA_APP_ID = 'mock-adzuna-id';
    process.env.ADZUNA_APP_KEY = 'mock-adzuna-key';
    process.env.JOBVETTA_API_KEY = 'mock-jobvetta-key';
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';
    AdzunaQuotaManager.resetForTesting();
    JobvettaQuotaManager.resetForTesting();
    (JobIngestionService as any).inMemoryProviderRuns.clear();

    const nowIso = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    let adzCalls = 0;
    let jvCalls = 0;
    let ghCalls = 0;
    let leverCalls = 0;

    globalThis.fetch = async (url: any) => {
      const u = String(url);
      if (u.includes('boards-api.greenhouse.io')) {
        ghCalls++;
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 9001,
                title: 'Senior Cloud Engineer (Mock)',
                location: { name: 'Bengaluru, India' },
                updated_at: nowIso,
                absolute_url: 'https://boards.greenhouse.io/razorpay/jobs/9001',
                content: 'Manage Kubernetes and Terraform on AWS cloud infrastructure.',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('api.lever.co')) {
        leverCalls++;
        return new Response(
          JSON.stringify([
            {
              id: 'lever-mock-9001',
              text: 'Site Reliability Engineer (Mock)',
              categories: { location: 'Bengaluru, India', commitment: 'Full-time' },
              createdAt: Date.now() - 2 * 24 * 60 * 60 * 1000,
              hostedUrl: 'https://jobs.lever.co/cred/lever-mock-9001',
              descriptionPlain: 'SRE role with Prometheus, Grafana, and incident response.',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('api.adzuna.com')) {
        adzCalls++;
        return new Response(
          JSON.stringify({
            results: [
              {
                id: `adz-mock-${adzCalls}`,
                title: 'DevOps Engineer (Mock)',
                company: { display_name: 'Mock India Tech' },
                location: { display_name: 'Bengaluru, Karnataka, India' },
                created: nowIso,
                redirect_url: 'https://www.adzuna.in/details/12345',
                description: 'CI/CD pipelines, Docker, Kubernetes, AWS.',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes('api.jobvetta.com')) {
        jvCalls++;
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: `jv-mock-${jvCalls}`,
                title: 'Cloud Infrastructure Engineer (Mock)',
                company: 'Mock Cloud India',
                location: 'Hyderabad, India',
                published_at: nowIso,
                apply_url: 'https://jobvetta.com/jobs/jv-mock-1',
                description: 'AWS, Azure, Terraform, Linux administration.',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const summary = await JobIngestionService.syncAllVerifiedEmployers({ ignoreCooldown: true });
    check(ghCalls === 3, `Greenhouse synced 3 active boards (got ${ghCalls})`);
    check(leverCalls === 2, `Lever synced 2 active boards (got ${leverCalls})`);
    check(adzCalls === 10, `Adzuna synced 10 career directions (got ${adzCalls})`);
    check(jvCalls === 10, `Jobvetta synced 10 career directions within 10/day scheduled budget (got ${jvCalls})`);
    check(summary.employersSynced === 25, `All 25 scheduled targets succeeded (got ${summary.employersSynced})`);

    // ------------------------------------------------------------------
    // 3. Repeated invocation within cooldown skips Jobvetta (24h interval)
    // ------------------------------------------------------------------
    const jvCallsBeforeCooldown = jvCalls;
    const summaryCooldown = await JobIngestionService.syncAllVerifiedEmployers({
      providers: ['JOBVETTA'],
      ignoreCooldown: false,
    });
    check(
      jvCalls === jvCallsBeforeCooldown && summaryCooldown.employersSynced === 0,
      'Repeated invocation within 24h cooldown skips Jobvetta without wasting quota'
    );

    // ------------------------------------------------------------------
    // 4. Jobvetta persistent quota concurrency & exhaustion + UTC rollover
    // ------------------------------------------------------------------
    delete process.env.DISABLE_PERSISTENT_QUOTA;
    const prefix = `p54_jv_${Date.now()}`;
    JobvettaQuotaManager.resetForTesting();
    JobvettaQuotaManager.setMaxDailyRequests(3);

    const concurrentSlots = await Promise.all(
      Array.from({ length: 5 }, () =>
        JobvettaQuotaManager.tryAcquirePersistentSlot({ docIdPrefix: prefix, dbClient: db })
      )
    );
    const allowedSlots = concurrentSlots.filter((s) => s.allowed).length;
    const blockedSlots = concurrentSlots.filter((s) => !s.allowed).length;
    check(
      allowedSlots === 3 && blockedSlots === 2,
      `Jobvetta persistent quota allows 3 and blocks 2 under concurrency (${allowedSlots} ok, ${blockedSlots} blocked)`
    );

    // UTC day rollover check (yesterday exhausted at 3/3, today rolls over to 1/3)
    const rolloverPrefix = `p54_jv_rollover_${Date.now()}`;
    await db.$runCommandRaw({
      update: 'provider_quotas',
      updates: [
        {
          q: { _id: `${rolloverPrefix}:2020-01-01` },
          u: { $set: { count: 3, utcDate: '2020-01-01', max: 3 } },
          upsert: true,
        },
      ],
    });
    (JobvettaQuotaManager as any).currentUtcDay = '2020-01-01';
    (JobvettaQuotaManager as any).requestsToday = 3;
    const rolloverSlot = await JobvettaQuotaManager.tryAcquirePersistentSlot({ docIdPrefix: rolloverPrefix, dbClient: db });
    check(rolloverSlot.allowed && rolloverSlot.count === 1, 'Jobvetta UTC day rollover resets counter to 1');

    // ------------------------------------------------------------------
    // 5. Adzuna persistent quota budget enforcement
    // ------------------------------------------------------------------
    const adzPrefix = `p54_adz_${Date.now()}`;
    AdzunaQuotaManager.resetForTesting();
    AdzunaQuotaManager.setMaxDailyRequests(2);
    const adz1 = await AdzunaQuotaManager.tryAcquirePersistentSlot({ docIdPrefix: adzPrefix, dbClient: db });
    const adz2 = await AdzunaQuotaManager.tryAcquirePersistentSlot({ docIdPrefix: adzPrefix, dbClient: db });
    const adz3 = await AdzunaQuotaManager.tryAcquirePersistentSlot({ docIdPrefix: adzPrefix, dbClient: db });
    check(adz1.allowed && adz2.allowed && !adz3.allowed, 'Adzuna persistent quota enforces configured budget');

    // ------------------------------------------------------------------
    // 6. Partial provider failure isolation & reconciliation protection
    // ------------------------------------------------------------------
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';
    AdzunaQuotaManager.resetForTesting();
    JobvettaQuotaManager.resetForTesting();
    (JobIngestionService as any).inMemoryProviderRuns.clear();

    // Create a DIRECT job that must remain completely untouched
    const directJob = await db.job.create({
      data: {
        title: 'Direct Protected Engineer',
        company: 'Contunity Direct',
        location: 'Bengaluru, India',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Mid Level',
        description: 'Direct job protected during provider syncs',
        status: 'PUBLISHED',
        source: 'DIRECT',
        publishedAt: new Date(),
      },
    });

    // Inject HTTP 500 for Adzuna while Greenhouse succeeds
    globalThis.fetch = async (url: any) => {
      const u = String(url);
      if (u.includes('api.adzuna.com')) {
        return new Response('Internal Server Error', { status: 500 });
      }
      if (u.includes('boards-api.greenhouse.io')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 9001,
                title: 'Senior Cloud Engineer (Mock)',
                location: { name: 'Bengaluru, India' },
                updated_at: nowIso,
                absolute_url: 'https://boards.greenhouse.io/razorpay/jobs/9001',
                content: 'Manage Kubernetes and Terraform on AWS cloud infrastructure.',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    };

    const partialRes = await JobIngestionService.syncAllVerifiedEmployers({
      providers: ['GREENHOUSE', 'ADZUNA'],
      ignoreCooldown: true,
    });
    const ghSucceeded = partialRes.results.some((r) => r.provider === 'GREENHOUSE' && r.success);
    const adzFailed = partialRes.results.some((r) => r.provider === 'ADZUNA' && !r.success);
    const adzJobsAfterFailure = await db.job.findMany({
      where: { source: 'ADZUNA', status: 'PUBLISHED' },
      select: { consecutiveMissingSyncs: true },
    });
    const directAfter = await db.job.findUnique({ where: { id: directJob.id }, select: { status: true } });

    check(ghSucceeded && adzFailed, 'Adzuna failure does not prevent Greenhouse from succeeding');
    check(
      adzJobsAfterFailure.length === 10 && adzJobsAfterFailure.every((j) => j.consecutiveMissingSyncs === 0),
      'Failed Adzuna sync does not increment consecutiveMissingSyncs on existing Adzuna jobs'
    );
    check(directAfter?.status === 'PUBLISHED', 'DIRECT job remains PUBLISHED and protected');

    // ------------------------------------------------------------------
    // 7. Distributed lock blocks overlapping GLOBAL_SYNC invocation
    // ------------------------------------------------------------------
    const held = await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 60000, 'test-holder');
    assert.ok(held);
    let threwConflict = false;
    try {
      await JobIngestionService.syncAllVerifiedEmployers({ providers: ['GREENHOUSE'] });
    } catch (err: any) {
      threwConflict = err instanceof SyncConflictError || err?.name === 'SyncConflictError';
    } finally {
      await DistributedSyncLockService.releaseLock('GLOBAL_SYNC', 'test-holder');
    }
    check(threwConflict, 'Overlapping syncAllVerifiedEmployers throws SyncConflictError under GLOBAL_SYNC lock');

    console.log(`\n📊 Phase 5.4 Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    globalThis.fetch = origFetch;
    restoreEnv();
    // Clean up all mock records and drop isolated test database so zero mock jobs remain
    await db.$runCommandRaw({ dropDatabase: 1 }).catch(() => {});
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('Phase 5.4 test error:', err);
  process.exit(1);
});
