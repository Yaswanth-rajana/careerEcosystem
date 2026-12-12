import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { db } from '../db/client';
import { DistributedSyncLockService } from '../services/jobs/distributedSyncLockService';
import { JobSearchService } from '../services/jobSearchService';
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

async function main() {
  const dbUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
  assert.ok(
    dbUrl.includes('test_phase63_job_reliability'),
    `Refusing to run unless TEST_DATABASE_URL targets isolated test_phase63_job_reliability (got: ${dbUrl})`
  );

  console.log('\n🧪 Starting Phase 6.3 Job Reliability Pre-Deployment Validation...\n');

  const sucraseBin = './node_modules/.bin/sucrase-node';
  const runnerScript = 'backend/scripts/cron-runner.ts';
  const childEnv = {
    ...process.env,
    NODE_ENV: 'test',
    TEST_DATABASE_URL: dbUrl,
    DATABASE_URL: dbUrl,
  };

  try {
    // ------------------------------------------------------------------
    // 1. Seed isolated fixtures for expire + title non-merging + DIRECT protection
    // ------------------------------------------------------------------
    const now = new Date();
    const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);

    const adzExpired = await db.job.create({
      data: {
        title: 'Cloud Engineer',
        company: 'Alpha Cloud',
        location: 'Bengaluru, India',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Mid Level',
        description: 'AWS Kubernetes Terraform',
        status: 'PUBLISHED',
        source: 'ADZUNA',
        externalId: 'p63_adz_26d',
        applyUrl: 'https://www.adzuna.in/details/26',
        publishedAt: daysAgo(26),
      },
    });

    const jvExpired = await db.job.create({
      data: {
        title: 'Cloud Engineer',
        company: 'Beta Cloud',
        location: 'Hyderabad, India',
        workMode: 'Remote',
        isRemoteIndia: true,
        employmentType: 'Full-time',
        experienceLevel: 'Mid Level',
        description: 'Azure DevOps',
        status: 'PUBLISHED',
        source: 'JOBVETTA',
        externalId: 'p63_jv_61d',
        applyUrl: 'https://jobvetta.com/jobs/61',
        publishedAt: daysAgo(61),
      },
    });

    const directOld = await db.job.create({
      data: {
        title: 'Cloud Engineer',
        company: 'Contunity Direct Co',
        location: 'Pune, India',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Mid Level',
        description: 'Direct employer listing',
        status: 'PUBLISHED',
        source: 'DIRECT',
        publishedAt: daysAgo(90),
      },
    });

    // ------------------------------------------------------------------
    // 2. Same-title unrelated jobs must NOT be merged
    // ------------------------------------------------------------------
    const origFetch = globalThis.fetch;
    const freshIso = daysAgo(1).toISOString();
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          jobs: [
            {
              id: 7001,
              title: 'Senior Cloud Engineer',
              location: { name: 'Bengaluru, India' },
              first_published: freshIso,
              updated_at: freshIso,
              absolute_url: 'https://boards.greenhouse.io/razorpay/jobs/7001',
              content:
                'Design and operate AWS cloud infrastructure, VPC networking, IAM security policies, Kubernetes EKS clusters, Terraform modules, CI/CD automation, and multi-region observability.',
            },
            {
              id: 7002,
              title: 'Senior Cloud Engineer',
              location: { name: 'Mumbai, India' },
              first_published: freshIso,
              updated_at: freshIso,
              absolute_url: 'https://boards.greenhouse.io/razorpay/jobs/7002',
              content:
                'Architect and maintain GCP cloud infrastructure, GKE Kubernetes clusters, Terraform IaC pipelines, IAM governance, and production cloud reliability engineering.',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    try {
      await JobIngestionService.syncEmployer('razorpay');
      // Re-run duplicate ingestion to confirm idempotency without removing legitimate jobs
      await JobIngestionService.syncEmployer('razorpay');
    } finally {
      globalThis.fetch = origFetch;
    }

    const ghSameTitle = await db.job.findMany({
      where: { source: 'GREENHOUSE', title: 'Senior Cloud Engineer' },
    });
    check(
      ghSameTitle.length === 2,
      `Unrelated same-title jobs are not merged & duplicate sync preserves both (count=${ghSameTitle.length})`
    );

    // ------------------------------------------------------------------
    // 3. Cron-runner actual subprocess tests: expire, reminders, cleanup
    // ------------------------------------------------------------------
    const expireOut = execFileSync(sucraseBin, [runnerScript, 'expire'], {
      env: childEnv,
      encoding: 'utf8',
    });
    check(expireOut.includes('[cron-runner:expire] Completed'), 'cron-runner expire exits 0 cleanly');

    const [adzAfter, jvAfter, directAfter] = await Promise.all([
      db.job.findUnique({ where: { id: adzExpired.id }, select: { status: true } }),
      db.job.findUnique({ where: { id: jvExpired.id }, select: { status: true } }),
      db.job.findUnique({ where: { id: directOld.id }, select: { status: true } }),
    ]);
    check(adzAfter?.status === 'EXPIRED', 'cron-runner expire marks 26-day Adzuna job EXPIRED');
    check(jvAfter?.status === 'EXPIRED', 'cron-runner expire marks 61-day Jobvetta job EXPIRED');
    check(directAfter?.status === 'PUBLISHED', 'cron-runner expire preserves 90-day DIRECT job PUBLISHED');

    const remindersOut = execFileSync(sucraseBin, [runnerScript, 'reminders'], {
      env: childEnv,
      encoding: 'utf8',
    });
    check(remindersOut.includes('[cron-runner:reminders] Completed'), 'cron-runner reminders exits 0 cleanly');

    const cleanupOut = execFileSync(sucraseBin, [runnerScript, 'cleanup'], {
      env: childEnv,
      encoding: 'utf8',
    });
    check(cleanupOut.includes('[cron-runner:cleanup] Completed'), 'cron-runner cleanup exits 0 cleanly');

    // ------------------------------------------------------------------
    // 4. Overlapping cron-runner sync exits gracefully under GLOBAL_SYNC lock
    // ------------------------------------------------------------------
    const prevUseDbLock = process.env.USE_DATABASE_LOCK;
    process.env.USE_DATABASE_LOCK = 'true';
    await DistributedSyncLockService.acquireLock('GLOBAL_SYNC', 60000, 'p63-active-runner');
    let overlapOut = '';
    let overlapCode = 0;
    try {
      const sp = spawnSync(sucraseBin, [runnerScript, 'sync'], {
        env: { ...childEnv, USE_DATABASE_LOCK: 'true' },
        encoding: 'utf8',
      });
      overlapCode = sp.status ?? 1;
      overlapOut = String(sp.stdout || '') + String(sp.stderr || '');
    } finally {
      await DistributedSyncLockService.releaseLock('GLOBAL_SYNC', 'p63-active-runner');
      if (prevUseDbLock === undefined) delete process.env.USE_DATABASE_LOCK;
      else process.env.USE_DATABASE_LOCK = prevUseDbLock;
    }
    check(
      overlapCode === 0 && overlapOut.includes('Skipped due to active distributed lock'),
      'Overlapping cron-runner sync skips gracefully with exit 0 under GLOBAL_SYNC lock'
    );

    const adzFresh = await db.job.create({
      data: {
        title: 'Cloud Engineer',
        company: 'Gamma Cloud India',
        location: 'Bengaluru, India',
        workMode: 'Hybrid',
        employmentType: 'Full-time',
        experienceLevel: 'Mid Level',
        description: 'AWS Cloud Infrastructure Engineer',
        status: 'PUBLISHED',
        source: 'ADZUNA',
        externalId: 'p63_adz_2d',
        applyUrl: 'https://www.adzuna.in/details/2',
        publishedAt: daysAgo(2),
        classificationOutcome: 'AUTO_CLASSIFIED',
        confidence: 0.9,
      },
    });

    // ------------------------------------------------------------------
    // 5. Candidate discovery reflects only fresh, auto-classified/DIRECT eligible jobs
    // ------------------------------------------------------------------
    const searchRes = await JobSearchService.searchJobs({ q: 'Cloud Engineer', page: 1, limit: 20 });
    const returnedIds = new Set(searchRes.items.map((j) => j.id));
    check(
      !returnedIds.has(adzExpired.id) &&
        !returnedIds.has(jvExpired.id) &&
        ghSameTitle.every((j) => !returnedIds.has(j.id)) &&
        returnedIds.has(directOld.id) &&
        returnedIds.has(adzFresh.id),
      'Candidate search excludes expired & NEEDS_HUMAN_REVIEW jobs and includes fresh AUTO_CLASSIFIED + DIRECT jobs'
    );

    console.log(`\n📊 Phase 6.3 Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$runCommandRaw({ dropDatabase: 1 }).catch(() => {});
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('Phase 6.3 test error:', err);
  process.exit(1);
});
