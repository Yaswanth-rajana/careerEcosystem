import assert from 'node:assert/strict';
import { db } from '../db/client';
import { AdzunaAdapter, AdzunaQuotaManager } from '../services/jobs/adapters/adzunaAdapter';
import { JobvettaQuotaManager } from '../services/jobs/adapters/jobvettaAdapter';
import { JobIngestionService } from '../services/jobs/jobIngestionService';
import { DistributedSyncLockService } from '../services/jobs/distributedSyncLockService';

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
    dbUrl.includes('test_phase55_quota_audit'),
    `Refusing to run unless TEST_DATABASE_URL targets isolated test_phase55_quota_audit (got: ${dbUrl})`
  );

  console.log('\n🧪 Starting Phase 5.5 Quota & Reliability Audit Tests...\n');

  const envSnapshot = { ...process.env };
  const origFetch = globalThis.fetch;
  const restoreEnv = () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in envSnapshot)) delete process.env[key];
    }
    Object.assign(process.env, envSnapshot);
  };

  try {
    process.env.ADZUNA_APP_ID = 'mock-adz-id';
    process.env.ADZUNA_APP_KEY = 'mock-adz-key';
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';

    // 1. Adzuna retry quota accounting: 2x HTTP 500 + 1x HTTP 200 = 3 quota slots consumed
    AdzunaQuotaManager.resetForTesting();
    AdzunaQuotaManager.setMaxDailyRequests(5);
    let outboundCount = 0;
    globalThis.fetch = async () => {
      outboundCount++;
      if (outboundCount < 3) {
        return new Response('Transient Error', { status: 500 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              id: 'adz-retry-1',
              title: 'Cloud Engineer',
              company: { display_name: 'Real Employer Ltd' },
              location: { display_name: 'Bengaluru, India' },
              created: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
              redirect_url: 'https://www.adzuna.in/details/999',
              description: 'AWS Kubernetes Terraform',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const adapter = new AdzunaAdapter({ sleepFn: async () => {} });
    const jobs = await adapter.fetchJobsForCareerDirection('cloud-engineer');
    check(
      outboundCount === 3 && AdzunaQuotaManager.getQuotaState().requestsMadeToday === 3 && jobs.length === 1,
      `Adzuna counts all 3 outbound HTTP attempts (retries included) against daily quota (outbound=${outboundCount}, counted=${AdzunaQuotaManager.getQuotaState().requestsMadeToday})`
    );

    // 2. Adzuna halts retry BEFORE sending outbound HTTP request when budget exhausted
    AdzunaQuotaManager.resetForTesting();
    AdzunaQuotaManager.setMaxDailyRequests(2);
    let boundedOutbound = 0;
    globalThis.fetch = async () => {
      boundedOutbound++;
      return new Response('Transient Error', { status: 500 });
    };

    let threwQuotaLimit = false;
    try {
      await adapter.fetchJobsForCareerDirection('cloud-engineer');
    } catch (err: any) {
      threwQuotaLimit = err?.statusCode === 429 && String(err?.message || '').includes('Daily UTC request budget reached');
    }
    check(
      threwQuotaLimit && boundedOutbound === 2,
      `Adzuna halts retries before 3rd outbound call when daily budget=2 (outbound=${boundedOutbound})`
    );

    // 3. Adzuna persistent concurrency & UTC day rollover
    delete process.env.DISABLE_PERSISTENT_QUOTA;
    const adzPrefix = `p55_adz_${Date.now()}`;
    AdzunaQuotaManager.resetForTesting();
    AdzunaQuotaManager.setMaxDailyRequests(3);
    const adzConc = await Promise.all(
      Array.from({ length: 5 }, () =>
        AdzunaQuotaManager.tryAcquirePersistentSlot({ docIdPrefix: adzPrefix, dbClient: db })
      )
    );
    const adzOk = adzConc.filter((r) => r.allowed).length;
    const adzBlocked = adzConc.filter((r) => !r.allowed).length;
    check(
      adzOk === 3 && adzBlocked === 2,
      `Adzuna persistent quota enforces limit 3 under concurrency (${adzOk} ok, ${adzBlocked} blocked)`
    );

    (AdzunaQuotaManager as any).currentUtcDay = '2020-01-01';
    (AdzunaQuotaManager as any).requestsToday = 3;
    const adzRollover = await AdzunaQuotaManager.tryAcquirePersistentSlot({
      docIdPrefix: `${adzPrefix}_roll`,
      dbClient: db,
    });
    check(adzRollover.allowed && adzRollover.count === 1, 'Adzuna UTC day rollover resets counter to 1');

    // 4. Jobvetta hard 25-request cap check
    JobvettaQuotaManager.resetForTesting();
    JobvettaQuotaManager.setMaxDailyRequests(100);
    check(
      JobvettaQuotaManager.getMaxDailyRequests() === 25,
      `JobvettaQuotaManager clamps maxDailyRequests to <= 25 (got ${JobvettaQuotaManager.getMaxDailyRequests()})`
    );

    // 5. Failed provider does NOT advance cooldown in provider_schedule_state
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';
    AdzunaQuotaManager.resetForTesting();
    (JobIngestionService as any).inMemoryProviderRuns.clear();
    globalThis.fetch = async () => new Response('Server Error', { status: 500 });

    await JobIngestionService.syncAllVerifiedEmployers({ providers: ['ADZUNA'], ignoreCooldown: true });
    const adzGate = await (JobIngestionService as any).isProviderDueForSync('ADZUNA', new Date(), false);
    check(adzGate.due === true, 'Failed Adzuna batch does not advance cooldown schedule');

    // 6. Expired distributed lock recovery
    const lockKey = `P55_EXPIRED_LOCK_${Date.now()}`;
    await DistributedSyncLockService.acquireLock(lockKey, 10, 'dead-worker');
    await new Promise((r) => setTimeout(r, 30));
    const recovered = await DistributedSyncLockService.acquireLock(lockKey, 60000, 'healthy-worker');
    check(recovered === true, 'Expired distributed lock is recovered by healthy worker');
    await DistributedSyncLockService.releaseLock(lockKey, 'healthy-worker');

    console.log(`\n📊 Phase 5.5 Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    globalThis.fetch = origFetch;
    restoreEnv();
    await db.$runCommandRaw({ dropDatabase: 1 }).catch(() => {});
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('Phase 5.5 test error:', err);
  process.exit(1);
});
