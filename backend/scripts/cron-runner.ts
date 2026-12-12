#!/usr/bin/env node
/**
 * Direct Node.js Cron Runner for Hostinger Cloud Startup (CONTUNITY.COM)
 *
 * Bypasses Hostinger's 120-second HTTP request timeout by executing scheduled
 * jobs directly against backend services with distributed locks, persistent quotas,
 * and clean process exit.
 *
 * Usage:
 *   ./node_modules/.bin/sucrase-node backend/scripts/cron-runner.ts <sync|expire|reminders|cleanup> [--env-file /path/to/.env] [--dry-check]
 */

import fs from 'fs';
import path from 'path';

function loadEnvFile(envFilePath: string): void {
  const resolved = path.resolve(envFilePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Env file not found: ${resolved}`);
  }
  const content = fs.readFileSync(resolved, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  let task: string | undefined;
  let dryCheck = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-check') {
      dryCheck = true;
    } else if (arg === '--env-file' && args[i + 1]) {
      loadEnvFile(args[++i]);
    } else if (!arg.startsWith('-') && !task) {
      task = arg;
    }
  }

  if (!task || !['sync', 'expire', 'reminders', 'cleanup'].includes(task)) {
    console.error('Usage: cron-runner.ts <sync|expire|reminders|cleanup> [--env-file <path>] [--dry-check]');
    process.exit(1);
  }

  if (dryCheck) {
    console.log(`[cron-runner] Dry check OK for task="${task}" (NODE_ENV=${process.env.NODE_ENV || 'unset'}, DATABASE_URL=${process.env.DATABASE_URL ? 'configured' : 'missing'})`);
    process.exit(0);
  }

  if (!process.env.DATABASE_URL) {
    console.error('[cron-runner] FATAL: DATABASE_URL is not configured.');
    process.exit(1);
  }

  // Independent script-level database target validation before importing Prisma/db
  const dbUrl = process.env.DATABASE_URL.trim();
  const dbMatch = dbUrl.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^/?]+)/i);
  const dbName = dbMatch ? decodeURIComponent(dbMatch[1]).trim() : '';
  const deploymentEnv = (process.env.DEPLOYMENT_ENV || '').trim().toLowerCase();

  if (deploymentEnv === 'staging') {
    if (!dbName || dbName !== 'contunity_staging') {
      console.error(
        `[cron-runner] CRITICAL SAFETY VIOLATION: Staging target database "${dbName || 'missing'}" is invalid. Expected "contunity_staging".`
      );
      process.exit(1);
    }
    if (task === 'sync' && process.env.ALLOW_STAGING_PROVIDER_SYNC !== 'true') {
      console.warn(
        '[cron-runner:sync] Scheduled provider sync is disabled in staging by default (set ALLOW_STAGING_PROVIDER_SYNC=true to run explicitly).'
      );
      process.exit(0);
    }
  }

  const { db } = await import('../src/db/client');
  const startMs = Date.now();

  try {
    if (task === 'sync') {
      const { JobIngestionService } = await import('../src/services/jobs/jobIngestionService');
      const summary = await JobIngestionService.syncAllVerifiedEmployers();
      console.log(
        `[cron-runner:sync] Completed in ${Date.now() - startMs}ms | synced=${summary.employersSynced} fetched=${summary.totalJobsFetched} added=${summary.totalJobsAdded} updated=${summary.totalJobsUpdated} closed=${summary.totalJobsClosed}`
      );
    } else if (task === 'expire') {
      const { JobExpirationService } = await import('../src/services/jobExpirationService');
      const res = await JobExpirationService.expireOldJobs();
      console.log(`[cron-runner:expire] Completed in ${Date.now() - startMs}ms | expired=${res.updatedCount}`);
    } else if (task === 'reminders') {
      const { OnboardingLifecycleService } = await import('../src/services/onboardingLifecycleService');
      const { resolveAppUrl } = await import('../src/services/email/templates/urlHelper');
      const res = await OnboardingLifecycleService.processPendingReminders({ appUrl: resolveAppUrl() });
      console.log(`[cron-runner:reminders] Completed in ${Date.now() - startMs}ms | summary=${JSON.stringify(res)}`);
    } else if (task === 'cleanup') {
      const { CleanupService } = await import('../src/services/tools/cleanup-service');
      const res = await CleanupService.runCleanupCycle();
      console.log(`[cron-runner:cleanup] Completed in ${Date.now() - startMs}ms | result=${JSON.stringify(res)}`);
    }
  } catch (err: any) {
    if (err?.name === 'SyncConflictError' || err?.statusCode === 409) {
      console.warn(`[cron-runner:${task}] Skipped due to active distributed lock: ${err.message}`);
      process.exitCode = 0;
    } else {
      console.error(`[cron-runner:${task}] Failed:`, err?.message || err);
      process.exitCode = 1;
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('[cron-runner] Fatal unhandled error:', err);
  process.exit(1);
});
