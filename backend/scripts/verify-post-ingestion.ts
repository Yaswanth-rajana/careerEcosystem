#!/usr/bin/env node
/**
 * PATHWAY.ECO — Phase 3: Post-Ingestion Verification Script (Parts A & B)
 *
 * Strictly READ-ONLY. Performs:
 * - Part A: MongoDB index inspection on Job collection and duplicate key aggregation.
 * - Part B: Job record integrity, external URL verification, audit log linkage, taxonomy validation.
 */

import { db } from '../src/db/client';

async function main() {
  console.log('================================================================================');
  console.log('PATHWAY.ECO — Phase 3: Post-Ingestion Verification (Parts A & B)');
  console.log('================================================================================\n');

  // ==============================================================================
  // PART A: VERIFY MONGODB INDEXES (READ-ONLY)
  // ==============================================================================
  console.log('--- PART A: MongoDB Index Inspection on Job Collection ---');

  // 1. Run listIndexes via raw MongoDB command on Job collection
  const listIndexesRes: any = await (db as any).$runCommandRaw({
    listIndexes: 'Job',
  });

  const indexes = listIndexesRes?.cursor?.firstBatch || [];
  console.log(`Total Indexes on "Job" Collection: ${indexes.length}\n`);

  let foundPartialUniqueIndex = false;

  for (let i = 0; i < indexes.length; i++) {
    const idx = indexes[i];
    console.log(`[Index ${i + 1}] "${idx.name}"`);
    console.log(`  Key:                     ${JSON.stringify(idx.key)}`);
    console.log(`  Unique:                  ${Boolean(idx.unique)}`);
    console.log(`  Sparse:                  ${Boolean(idx.sparse)}`);
    if (idx.partialFilterExpression) {
      console.log(`  PartialFilterExpression: ${JSON.stringify(idx.partialFilterExpression)}`);
    } else {
      console.log(`  PartialFilterExpression: None`);
    }

    if (idx.name === 'uniq_job_source_externalId_string') {
      foundPartialUniqueIndex = true;
    }
  }

  console.log('\n--- Specific Index Existence Check ---');
  console.log(`  "uniq_job_source_externalId_string" exists: ${foundPartialUniqueIndex}`);

  // 2. Read-only aggregation to detect duplicate (source, externalId) pairs
  console.log('\n--- Duplicate (source, externalId) Aggregation ---');
  const duplicateAggregation = await db.job.aggregateRaw({
    pipeline: [
      {
        $match: {
          externalId: { $exists: true, $ne: null, $type: 'string' },
        },
      },
      {
        $group: {
          _id: { source: '$source', externalId: '$externalId' },
          count: { $sum: 1 },
          jobIds: { $push: '$_id' },
          titles: { $push: '$title' },
        },
      },
      {
        $match: {
          count: { $gt: 1 },
        },
      },
    ],
  });

  const duplicates = (duplicateAggregation as any[]) || [];
  console.log(`  Duplicate (source, externalId) count: ${duplicates.length}`);
  if (duplicates.length > 0) {
    console.error('  DUPLICATES FOUND:', JSON.stringify(duplicates, null, 2));
  } else {
    console.log('  VERIFIED: Zero duplicate (source, externalId) pairs found in Job collection.');
  }

  // ==============================================================================
  // PART B: VERIFY PERSISTED JOB DATA (READ-ONLY)
  // ==============================================================================
  console.log('\n================================================================================');
  console.log('--- PART B: Verify Persisted Job Data ---');
  console.log('================================================================================');

  const allJobs = await db.job.findMany({
    orderBy: { createdAt: 'desc' },
  });

  console.log(`Total Job Records in DB: ${allJobs.length}`);

  // Counts by status
  const byStatus: Record<string, number> = {};
  for (const j of allJobs) byStatus[j.status] = (byStatus[j.status] || 0) + 1;
  console.log(`  By Status:                 ${JSON.stringify(byStatus)}`);

  // Counts by source
  const bySource: Record<string, number> = {};
  for (const j of allJobs) bySource[j.source] = (bySource[j.source] || 0) + 1;
  console.log(`  By Source:                 ${JSON.stringify(bySource)}`);

  // Counts by classification outcome
  const byOutcome: Record<string, number> = {};
  for (const j of allJobs) {
    const out = j.classificationOutcome || 'NONE';
    byOutcome[out] = (byOutcome[out] || 0) + 1;
  }
  console.log(`  By Classification Outcome: ${JSON.stringify(byOutcome)}`);

  // 1. Check all PUBLISHED jobs (Expected: 14)
  const publishedJobs = allJobs.filter((j) => j.status === 'PUBLISHED');
  console.log(`\n--- Verification of 14 PUBLISHED Jobs ---`);
  console.log(`  Published Job Count: ${publishedJobs.length} (Expected: 14)`);

  let invalidApplyUrlCount = 0;
  let missingFieldCount = 0;
  let badClassificationCount = 0;

  for (const [idx, job] of publishedJobs.entries()) {
    let hasInvalidUrl = false;
    let urlError = '';

    if (!job.applyUrl || !job.applyUrl.trim()) {
      hasInvalidUrl = true;
      urlError = 'Missing URL';
    } else {
      try {
        const u = new URL(job.applyUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          hasInvalidUrl = true;
          urlError = `Invalid protocol "${u.protocol}"`;
        }
      } catch (err: any) {
        hasInvalidUrl = true;
        urlError = `Malformed URL: ${err.message}`;
      }
    }

    if (hasInvalidUrl) {
      invalidApplyUrlCount++;
      console.error(`  [!] Job ${idx + 1} "${job.title}" has invalid applyUrl: ${urlError} (${job.applyUrl})`);
    }

    // Check critical fields
    if (!job.source || !job.externalId || !job.primaryCategory || !job.primarySpecialization) {
      missingFieldCount++;
      console.error(`  [!] Job ${idx + 1} "${job.title}" is missing key fields: source=${job.source}, externalId=${job.externalId}, category=${job.primaryCategory}, spec=${job.primarySpecialization}`);
    }

    // Check classification outcome
    if (job.classificationOutcome === 'LOW_CONFIDENCE' || job.classificationOutcome === 'INELIGIBLE') {
      badClassificationCount++;
      console.error(`  [!] Job ${idx + 1} "${job.title}" has forbidden published outcome: ${job.classificationOutcome}`);
    }
  }

  console.log(`  Invalid Apply URLs:        ${invalidApplyUrlCount} (Expected: 0)`);
  console.log(`  Missing Core Fields:       ${missingFieldCount} (Expected: 0)`);
  console.log(`  Forbidden Classifications: ${badClassificationCount} (Expected: 0)`);

  // 2. Check PENDING_REVIEW jobs (Expected: 2)
  console.log(`\n--- Verification of PENDING_REVIEW Jobs & Audit Records ---`);
  const reviewJobs = allJobs.filter((j) => j.status === 'PENDING_REVIEW');
  console.log(`  PENDING_REVIEW Job Count:  ${reviewJobs.length} (Expected: 2)`);

  for (const rj of reviewJobs) {
    console.log(`  • Review Job: "${rj.title}" (ID: ${rj.id})`);
    console.log(`      Source:         ${rj.source} (External ID: ${rj.externalId})`);
    console.log(`      Status:         ${rj.status}`);
    console.log(`      Outcome:        ${rj.classificationOutcome || 'NONE (Stage A Review)'}`);
    console.log(`      Published At:   ${rj.publishedAt}`);

    // Fetch corresponding AuditLog record
    const audit = await db.auditLog.findFirst({
      where: {
        resourceType: 'JOB',
        resourceId: rj.id,
      },
    });

    if (audit) {
      console.log(`      AuditLog Found: action="${audit.action}", actor="${audit.actorName}", details=${JSON.stringify(audit.details)}`);
    } else {
      console.error(`      [!] Missing AuditLog record for review job ${rj.id}!`);
    }
  }

  console.log('\n================================================================================');
  console.log('PARTS A & B VERIFICATION FINISHED.');
  console.log('================================================================================');

  await db.$disconnect();
}

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
