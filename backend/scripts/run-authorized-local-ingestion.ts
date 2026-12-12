#!/usr/bin/env node
/**
 * PATHWAY.ECO — Phase 3: First Authorized Local Development Ingestion Script
 *
 * Executes the first authorized ingestion into the isolated local development database:
 * mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev
 *
 * Implements:
 * 1. Mandatory preflight safety verification
 * 2. Execution of JobIngestionService.syncAllActiveEmployers()
 * 3. Deep post-ingestion verification of Job, AuditLog, and job_sync_locks
 * 4. JobSearchService verification for API and search functionality
 */

import {
  db,
  validateDatabaseTarget,
  extractDatabaseName,
  extractSanitizedHost,
  extractReplicaSet,
} from '../src/db/client';
import { evaluateTarget } from './guard-schema-sync';
import { JobIngestionService } from '../src/services/jobs/jobIngestionService';
import { JobSearchService } from '../src/services/jobSearchService';
import {
  VERIFIED_EMPLOYERS_REGISTRY,
  getActiveVerifiedEmployers,
} from '../src/services/jobs/employerRegistry';

async function main() {
  console.log('================================================================================');
  console.log('PATHWAY.ECO — Phase 3: First Authorized Local Development Ingestion');
  console.log('================================================================================\n');

  // ==============================================================================
  // 1. MANDATORY PREFLIGHT SAFETY VERIFICATION
  // ==============================================================================
  console.log('--- 1. Mandatory Preflight Safety Checks ---');

  // 1.1 Isolation guard evaluation
  const guardEval = evaluateTarget(undefined, process.env, process.argv, true);
  if (!guardEval.isSafe) {
    console.error('CRITICAL ABORT: Database target failed isolation guard safety check:');
    for (const r of guardEval.reasons) console.error(`  - ${r}`);
    process.exit(1);
  }

  // 1.2 Prisma client target resolution
  const validatedUrl = validateDatabaseTarget();
  const host = extractSanitizedHost(validatedUrl) || '';
  const dbName = extractDatabaseName(validatedUrl) || '';
  const replicaSet = extractReplicaSet(validatedUrl) || '';
  const isAtlas = /\.mongodb\.net/i.test(validatedUrl);
  const isLocal = host.startsWith('127.0.0.1') || host.startsWith('localhost');

  console.log(`  Guard Evaluation:       Safe (${guardEval.effectiveUrlSource})`);
  console.log(`  Target Host:            ${host}`);
  console.log(`  Target Database:        ${dbName}`);
  console.log(`  Target ReplicaSet:      ${replicaSet}`);
  console.log(`  Is Local:               ${isLocal}`);
  console.log(`  Is Remote Atlas:        ${isAtlas}`);

  if (dbName !== 'pathway_jobs_dev') {
    console.error(`CRITICAL ABORT: Database name must be exactly "pathway_jobs_dev", got "${dbName}".`);
    process.exit(1);
  }

  if (host !== '127.0.0.1:27018' && host !== 'localhost:27018') {
    console.error(`CRITICAL ABORT: Target host must be 127.0.0.1:27018, got "${host}".`);
    process.exit(1);
  }

  if (replicaSet !== 'rs_dev') {
    console.error(`CRITICAL ABORT: ReplicaSet must be exactly "rs_dev", got "${replicaSet}".`);
    process.exit(1);
  }

  if (isAtlas) {
    console.error('CRITICAL ABORT: Remote MongoDB Atlas is strictly forbidden!');
    process.exit(1);
  }

  // 1.3 Active Employer Panel Verification
  const activeEmployers = getActiveVerifiedEmployers();
  const activeIds = activeEmployers.map((e) => e.id).sort();
  const approvedIds = ['cred', 'inmobi', 'meesho', 'razorpay', 'thoughtworks'].sort();

  console.log(`  Active Employer Count:  ${activeEmployers.length}`);
  console.log(`  Active Employer IDs:    ${activeIds.join(', ')}`);

  if (JSON.stringify(activeIds) !== JSON.stringify(approvedIds)) {
    console.error(`CRITICAL ABORT: Active employers mismatch! Expected [${approvedIds.join(', ')}], got [${activeIds.join(', ')}].`);
    process.exit(1);
  }

  // 1.4 Inactive / Excluded Source Verification
  const forbiddenSources = ['adzuna', 'jooble', 'hackerrank', 'swiggy', 'postman', 'browserstack', 'chargebee'];
  for (const src of forbiddenSources) {
    const regEntry = VERIFIED_EMPLOYERS_REGISTRY.find((e) => e.id === src);
    if (regEntry && regEntry.isActive) {
      console.error(`CRITICAL ABORT: Prohibited source "${src}" is active in registry!`);
      process.exit(1);
    }
  }
  console.log('  Forbidden Sources:      All inactive / disabled (Adzuna, Jooble, HackerRank, Swiggy, etc.)');

  // 1.5 Initial Counts
  const initialJobCount = await db.job.count();
  const initialAuditLogCount = await db.auditLog.count();
  console.log(`  Initial Job Count:      ${initialJobCount}`);
  console.log(`  Initial AuditLog Count: ${initialAuditLogCount}`);
  console.log('  Preflight Status:       ALL CHECKS PASSED. Authorized to proceed.\n');

  // ==============================================================================
  // 2. EXECUTE THE FIRST ACTUAL INGESTION
  // ==============================================================================
  console.log('================================================================================');
  console.log('--- 2. Executing JobIngestionService.syncAllActiveEmployers() ---');
  console.log('================================================================================\n');

  const syncStartTime = Date.now();
  const syncSummary = await JobIngestionService.syncAllActiveEmployers({
    maxDurationMs: 300000, // 5 minute total execution budget
  });
  const syncDurationMs = Date.now() - syncStartTime;

  console.log('\n================================================================================');
  console.log('--- 3. Ingestion Execution Summary ---');
  console.log('================================================================================');
  console.log(`  Total Duration:         ${syncDurationMs}ms`);
  console.log(`  Employers Synced:       ${syncSummary.employersSynced}`);
  console.log(`  Total Jobs Fetched:     ${syncSummary.totalJobsFetched}`);
  console.log(`  Total Jobs Added:       ${syncSummary.totalJobsAdded}`);
  console.log(`  Total Jobs Updated:     ${syncSummary.totalJobsUpdated}`);
  console.log(`  Total Jobs Stale:       ${syncSummary.totalJobsStale}`);
  console.log(`  Total Jobs Closed:      ${syncSummary.totalJobsClosed}`);
  console.log(`  Discarded Non-India:    ${syncSummary.totalDiscardedNonIndia}`);
  console.log(`  Discarded Unclassified: ${syncSummary.totalDiscardedUnclassified}`);

  console.log('\n--- Per-Employer Results ---');
  for (const res of syncSummary.results) {
    console.log(`  • [${res.employerName}] (${res.employerId}):`);
    console.log(`      Success:               ${res.success}`);
    console.log(`      Fetched:               ${res.totalFetched}`);
    console.log(`      Added:                 ${res.addedCount}`);
    console.log(`      Updated:               ${res.updatedCount}`);
    console.log(`      Stale:                 ${res.staleCount}`);
    console.log(`      Closed:                ${res.closedCount}`);
    console.log(`      Discarded Non-India:   ${res.discardedNonIndia}`);
    console.log(`      Discarded Low-Conf:    ${res.discardedUnclassified}`);
    if (res.error) {
      console.log(`      Error:                 ${res.error}`);
    }
  }

  // ==============================================================================
  // 4. POST-INGESTION DEEP DATABASE VERIFICATION
  // ==============================================================================
  console.log('\n================================================================================');
  console.log('--- 4. Post-Ingestion Database Verification ---');
  console.log('================================================================================');

  const finalJobCount = await db.job.count();
  const finalAuditLogCount = await db.auditLog.count();

  console.log(`  Final Job Count:        ${finalJobCount} (Initial: ${initialJobCount})`);
  console.log(`  Final AuditLog Count:   ${finalAuditLogCount} (Initial: ${initialAuditLogCount})`);

  // Query all persisted jobs
  const allJobs = await db.job.findMany({
    orderBy: { createdAt: 'desc' },
  });

  // Group by Source
  const bySource: Record<string, number> = {};
  for (const j of allJobs) {
    bySource[j.source] = (bySource[j.source] || 0) + 1;
  }
  console.log(`\n  Jobs by Source:         ${JSON.stringify(bySource)}`);

  // Group by Status
  const byStatus: Record<string, number> = {};
  for (const j of allJobs) {
    byStatus[j.status] = (byStatus[j.status] || 0) + 1;
  }
  console.log(`  Jobs by Status:         ${JSON.stringify(byStatus)}`);

  // Group by Classification Outcome
  const byOutcome: Record<string, number> = {};
  for (const j of allJobs) {
    const outcome = j.classificationOutcome || 'NONE';
    byOutcome[outcome] = (byOutcome[outcome] || 0) + 1;
  }
  console.log(`  Jobs by Outcome:        ${JSON.stringify(byOutcome)}`);

  // Deduplication Invariant Check
  const seenKeys = new Set<string>();
  let duplicateCount = 0;
  for (const j of allJobs) {
    const key = `${j.source}:${j.externalId}`;
    if (seenKeys.has(key)) {
      duplicateCount++;
      console.error(`  DUPLICATE DETECTED: ${key}`);
    }
    seenKeys.add(key);
  }
  console.log(`  Duplicate External IDs: ${duplicateCount} (Expected: 0)`);

  // Published Jobs Detailed Listing
  const publishedJobs = allJobs.filter((j) => j.status === 'PUBLISHED');
  console.log(`\n  Total Published Jobs:   ${publishedJobs.length}`);
  console.log('  ------------------------------------------------------------------------------');
  for (let i = 0; i < publishedJobs.length; i++) {
    const j = publishedJobs[i];
    console.log(`  [${i + 1}] "${j.title}"`);
    console.log(`      Company:        ${j.company}`);
    console.log(`      Location:       ${j.location} (City: ${j.city || 'N/A'}, State: ${j.state || 'N/A'}, WorkMode: ${j.workMode})`);
    console.log(`      Category:       ${j.primaryCategory || 'N/A'}`);
    console.log(`      Specialization: ${j.primarySpecialization || 'N/A'}`);
    console.log(`      Confidence:     ${j.confidence !== null ? j.confidence.toFixed(2) : 'N/A'} (${j.classificationOutcome})`);
    console.log(`      Apply URL:      ${j.applyUrl}`);
    console.log(`      Published At:   ${j.publishedAt ? j.publishedAt.toISOString() : 'N/A'}`);
  }

  // AuditLog Inspection
  const auditLogs = await db.auditLog.findMany({
    orderBy: { createdAt: 'desc' },
  });
  console.log(`\n  AuditLog Records:       ${auditLogs.length}`);
  for (const log of auditLogs) {
    console.log(`  • Action: "${log.action}" on ${log.resourceType} ${log.resourceId} by ${log.actorName}`);
  }

  // Inspect job_sync_locks in MongoDB
  console.log('\n--- Lock & Quarantine Inspection in job_sync_locks ---');
  try {
    const locksRaw: any = await (db as any).$runCommandRaw({
      find: 'job_sync_locks',
    });
    const locks = locksRaw?.cursor?.firstBatch || [];
    console.log(`  Total Lock Documents:   ${locks.length}`);
    let unresolvedLocks = 0;
    for (const lock of locks) {
      console.log(`  • Lock ID: "${lock._id}" | Locked: ${lock.locked} | Quarantined: ${lock.quarantined} | InFlight: ${lock.writeInFlight}`);
      if (lock.locked || lock.quarantined || lock.writeInFlight) {
        unresolvedLocks++;
      }
    }
    console.log(`  Unresolved Lock State:  ${unresolvedLocks === 0 ? 'CLEAN (All locks released)' : `${unresolvedLocks} active/quarantined`}`);
  } catch (err: any) {
    console.warn(`  Could not inspect job_sync_locks collection directly: ${err.message}`);
  }

  // ==============================================================================
  // 5. SEARCH SERVICE VERIFICATION
  // ==============================================================================
  console.log('\n================================================================================');
  console.log('--- 5. Search API & Query Verification ---');
  console.log('================================================================================');

  // Test standard open search (empty query)
  const defaultSearch = await JobSearchService.searchJobs({}, null);
  console.log(`  Default Search Results: ${defaultSearch.total} jobs found (Page: ${defaultSearch.page}, TotalPages: ${defaultSearch.totalPages})`);

  // Test keyword search "Engineer"
  const keywordSearch = await JobSearchService.searchJobs({ query: 'Engineer' }, null);
  console.log(`  Keyword "Engineer":     ${keywordSearch.total} jobs found`);

  // Test verified jobs filter
  const verifiedSearch = await JobSearchService.searchJobs({ verifiedOnly: true }, null);
  console.log(`  Verified Only Filter:   ${verifiedSearch.total} jobs found`);

  console.log('\n================================================================================');
  console.log('INGESTION AND POST-INGESTION VERIFICATION COMPLETED SUCCESSFULLY.');
  console.log('================================================================================');

  await db.$disconnect();
}

main().catch((err) => {
  console.error('CRITICAL FATAL ERROR during authorized ingestion:', err);
  process.exit(1);
});
