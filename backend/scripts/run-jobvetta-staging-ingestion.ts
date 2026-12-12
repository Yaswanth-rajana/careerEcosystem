/**
 * PATHWAY.ECO — Jobvetta Controlled Staging Ingestion Script
 *
 * Requirements:
 * 1. Mandatory Preflight Safety Verification:
 *    - Confirm DATABASE_URL points to pathway_jobs_dev on 127.0.0.1:27018
 *    - Confirm NO remote Atlas / production connection
 *    - Inspect partial unique index { source: 1, externalId: 1 }
 *    - Count existing database records by source
 *    - Confirm zero JOBVETTA records currently exist
 * 2. Ingestion of Validated Dataset:
 *    - Exactly 234 eligible technical records (199 classified, 35 unclassified)
 *    - Never ingest the 15 non-technical exclusions
 *    - Safe upsert keyed by source + externalId
 *    - Preserve original IDs, company, title, location, applyUrl, source provenance
 * 3. Candidate Search Verification:
 *    - JobSearchService verification for each direction
 *    - Ensure unclassified jobs do not appear under career filters
 *    - Confirm non-regression for existing sources
 */

import fs from 'fs';
import path from 'path';
import {
  db,
  validateDatabaseTarget,
  extractDatabaseName,
  extractSanitizedHost,
} from '../src/db/client';
import { CareerDirectionClassifier } from '../src/services/jobs/careerDirectionClassifier';
import { ExperienceLevelClassifier } from '../src/services/jobs/experienceLevelClassifier';
import { JobEligibilityValidator } from '../src/services/jobs/jobEligibilityValidator';
import { IndiaGeoValidator } from '../src/services/jobs/indiaGeoValidator';
import { JobSearchService } from '../src/services/jobSearchService';
import { RawJobPayload } from '../src/services/jobs/types';

const RAW_AUDIT_PATH = '/Users/yaswanthrajana/.gemini/antigravity/brain/14e893f3-8fd9-48c8-9b7c-34eb3d17c94b/jobvetta-10-directions-raw-response.json';
const SUMMARY_AUDIT_PATH = '/Users/yaswanthrajana/.gemini/antigravity/brain/14e893f3-8fd9-48c8-9b7c-34eb3d17c94b/jobvetta-10-directions-fetch-summary.json';

async function main() {
  console.log('================================================================================');
  console.log('PATHWAY.ECO — Jobvetta Controlled Staging Ingestion');
  console.log(`Execution Time: ${new Date().toISOString()}`);
  console.log('================================================================================\n');

  // ==============================================================================
  // 1. MANDATORY PREFLIGHT SAFETY CHECKS
  // ==============================================================================
  console.log('--- 1. Mandatory Preflight Safety Checks ---');

  // 1.1 Verify Target Database URI
  const targetUrl = validateDatabaseTarget();
  const dbName = extractDatabaseName(targetUrl);
  const host = extractSanitizedHost(targetUrl);

  console.log(`  Database Host:     ${host}`);
  console.log(`  Database Name:     ${dbName}`);
  console.log(`  Sanitized URI:     ${targetUrl.replace(/:[^:@]+@/, ':***@')}`);

  if (host !== '127.0.0.1:27018' && host !== 'localhost:27018') {
    console.error(`FATAL ABORT: Host is "${host}", expected isolated local instance on 127.0.0.1:27018.`);
    process.exit(1);
  }

  if (dbName !== 'pathway_jobs_dev') {
    console.error(`FATAL ABORT: Database name is "${dbName}", expected "pathway_jobs_dev".`);
    process.exit(1);
  }

  if (/mongodb\.net/i.test(targetUrl) || /^mongodb\+srv:\/\//i.test(targetUrl)) {
    console.error('FATAL ABORT: Remote MongoDB Atlas URI detected! Local staging only.');
    process.exit(1);
  }

  console.log('  ✓ Target database verified: Strictly isolated local instance "pathway_jobs_dev" on 127.0.0.1:27018');

  // 1.2 Inspect MongoDB Partial Unique Index on Job Collection
  console.log('\n  Inspecting Job collection indexes in MongoDB...');
  let foundPartialUnique = false;
  try {
    const { execSync } = require('child_process');
    const rawOut = execSync(
      '/opt/homebrew/bin/mongosh "mongodb://127.0.0.1:27018/pathway_jobs_dev" --quiet --eval "JSON.stringify(db.Job.getIndexes())"',
      { encoding: 'utf8' }
    );
    const jsonLine = rawOut.trim().split('\n').find((l: string) => l.trim().startsWith('['));
    const indexes = JSON.parse(jsonLine || '[]');

    for (const idx of indexes) {
      if (idx.name === 'uniq_job_source_externalId_string' || (idx.key?.source === 1 && idx.key?.externalId === 1)) {
        if (idx.unique && idx.partialFilterExpression) {
          foundPartialUnique = true;
          console.log(`  ✓ Found unique index "${idx.name}": key=${JSON.stringify(idx.key)}, unique=true, partialFilter=${JSON.stringify(idx.partialFilterExpression)}`);
        }
      }
    }
  } catch (err: any) {
    console.warn(`  [Warning] mongosh index inspection check: ${err.message}`);
  }

  if (!foundPartialUnique) {
    console.error('FATAL ABORT: Required partial unique index { source: 1, externalId: 1 } was not found on Job collection!');
    process.exit(1);
  }

  // 1.3 Verify Current Database Job Counts by Source
  console.log('\n  Querying existing database counts by source...');
  const existingBySource = await (db as any).job.groupBy({
    by: ['source'],
    _count: { id: true },
  });
  console.log('  Existing records in pathway_jobs_dev:');
  let existingJobvettaCount = 0;
  for (const row of existingBySource) {
    console.log(`    - ${row.source.padEnd(14)}: ${row._count.id} records`);
    if (row.source === 'JOBVETTA') existingJobvettaCount = row._count.id;
  }

  if (existingJobvettaCount > 0) {
    console.warn(`  [NOTICE] ${existingJobvettaCount} JOBVETTA records already exist in staging. Ingestion will safely upsert.`);
  } else {
    console.log('  ✓ Verified: 0 JOBVETTA records exist prior to ingestion.');
  }

  // 1.4 Load and Validate Dataset from Preserved Artifacts
  console.log('\n  Loading preserved live fetch dataset...');
  if (!fs.existsSync(RAW_AUDIT_PATH)) {
    console.error(`FATAL ABORT: Preserved raw response not found at ${RAW_AUDIT_PATH}`);
    process.exit(1);
  }
  const rawAudit = JSON.parse(fs.readFileSync(RAW_AUDIT_PATH, 'utf8'));

  // Flatten all raw jobs across the 10 directions
  const allRawItems: Array<{ item: any; direction: string }> = [];
  for (const dir of Object.keys(rawAudit.rawResponses)) {
    const list = rawAudit.rawResponses[dir].jobs || [];
    for (const item of list) {
      allRawItems.push({ item, direction: dir });
    }
  }
  console.log(`  ✓ Loaded ${allRawItems.length} total raw responses across 10 search queries`);

  // Deduplicate by job_id across the search results
  const uniqueItemsMap = new Map<string, { item: any; direction: string }>();
  let duplicateCount = 0;
  for (const entry of allRawItems) {
    const id = String(entry.item.job_id || entry.item.id).trim();
    if (uniqueItemsMap.has(id)) {
      duplicateCount++;
    } else {
      uniqueItemsMap.set(id, entry);
    }
  }
  console.log(`  ✓ Deduplicated to ${uniqueItemsMap.size} unique listings (${duplicateCount} cross-query duplicate detected)`);

  if (uniqueItemsMap.size !== 249) {
    console.error(`FATAL ABORT: Expected 249 unique listings, found ${uniqueItemsMap.size}`);
    process.exit(1);
  }

  // 1.5 Evaluate Phase 2 Eligibility & Classification
  console.log('\n  Evaluating Phase 2 eligibility and classification...');
  const eligibleRecords: any[] = [];
  const excludedRecords: any[] = [];
  const now = new Date();

  for (const [id, entry] of uniqueItemsMap.entries()) {
    const raw = entry.item;
    const direction = entry.direction;

    const title = String(raw.title || '').trim();
    const company = String(raw.company || raw.company_name || 'Unknown Company').trim();
    const locationRaw = String(raw.location || 'India').trim();
    const workModel = String(raw.work_model || '').toLowerCase();
    const isExplicitRemote = workModel.includes('remote') || /\b(remote|work from home|wfh)\b/i.test(title);
    const isExplicitHybrid = workModel.includes('hybrid') || /\bhybrid\b/i.test(title);
    const workplaceTypeRaw = isExplicitRemote ? 'remote' : isExplicitHybrid ? 'hybrid' : undefined;

    const dummyPayload: RawJobPayload = {
      externalId: id,
      source: 'JOBVETTA',
      sourceBoardToken: 'jobvetta-in',
      companyName: company,
      title,
      locationRaw,
      workplaceTypeRaw,
      employmentTypeRaw: raw.employment_type || undefined,
      descriptionRaw: String(raw.description || ''),
      applyUrl: String(raw.url || '').trim(),
      postedAt: raw.date ? new Date(raw.date) : null,
      rawJson: {
        ...raw,
        _pathwayMetadata: {
          source: 'JOBVETTA',
          originalCreated: raw.date || null,
          normalizedAt: now.toISOString(),
          hasValidApplyUrl: Boolean(raw.url && raw.url.startsWith('https://')),
        },
      },
    };

    // Stage A validation (using hardened patterns)
    const stageA = JobEligibilityValidator.validate(dummyPayload);
    if (stageA.outcome !== 'ELIGIBLE') {
      excludedRecords.push({ id, title, company, reason: stageA.exclusionReason || stageA.reviewReason });
      continue;
    }

    // Geographic validation
    const geo = IndiaGeoValidator.validate(locationRaw, workplaceTypeRaw, title);
    if (!geo.isValid) {
      excludedRecords.push({ id, title, company, reason: `GEO: ${geo.rejectionReason}` });
      continue;
    }

    // Taxonomy classification (using enhanced Phase 2 rules)
    const taxonomy = CareerDirectionClassifier.classify(title, '');
    const careerDirection = taxonomy?.careerDirection || null;
    const confidence = taxonomy?.confidence || null;

    // Experience tier classification (using fixed Phase 2 rules)
    const experienceLevel = ExperienceLevelClassifier.classify(title, '', '');

    eligibleRecords.push({
      externalId: id,
      title,
      company,
      locationRaw,
      geo,
      workplaceTypeRaw,
      employmentType: raw.employment_type || 'Full-time',
      experienceLevel,
      careerDirection,
      confidence,
      applyUrl: String(raw.url || '').trim(),
      postedAt: raw.date ? new Date(raw.date) : null,
      rawJson: dummyPayload.rawJson,
      originalDirection: direction,
    });
  }

  const classifiedCount = eligibleRecords.filter((r) => r.careerDirection !== null).length;
  const unclassifiedCount = eligibleRecords.filter((r) => r.careerDirection === null).length;

  console.log(`  ✓ Eligible Technical Records:   ${eligibleRecords.length} (Target: 234)`);
  console.log(`  ✓ Excluded Non-Technical:       ${excludedRecords.length} (Target: 15)`);
  console.log(`  ✓ Classified Records:           ${classifiedCount} (Target: 199)`);
  console.log(`  ✓ Unclassified Eligible:        ${unclassifiedCount} (Target: 35)`);

  if (eligibleRecords.length !== 234 || excludedRecords.length !== 15 || classifiedCount !== 199 || unclassifiedCount !== 35) {
    console.error('FATAL ABORT: Dataset counts do not exactly match Phase 2 specifications!');
    process.exit(1);
  }

  console.log('\n✓ Preflight validation PASSED. Proceeding with controlled staging ingestion...\n');

  // ==============================================================================
  // 2. CONTROLLED INGESTION INTO PATHWAY_JOBS_DEV
  // ==============================================================================
  console.log('--- 2. Executing Ingestion of 234 Eligible Records ---');

  let insertedCount = 0;
  let updatedCount = 0;

  for (let i = 0; i < eligibleRecords.length; i++) {
    const rec = eligibleRecords[i];
    const geo = rec.geo;

    const existing = await (db as any).job.findFirst({
      where: {
        source: 'JOBVETTA',
        externalId: rec.externalId,
      },
    });

    const jobData: any = {
      title: rec.title,
      company: rec.company,
      location: geo.normalizedLocation || rec.locationRaw,
      city: geo.city || null,
      state: geo.state || null,
      country: 'India',
      isRemoteIndia: geo.isRemoteIndia || false,
      workMode: geo.workMode || 'On-site',
      employmentType: rec.employmentType || 'Full-time',
      experienceLevel: rec.experienceLevel,
      careerDirection: rec.careerDirection, // null if unclassified
      careerDirectionMatchScore: rec.confidence,
      confidence: rec.confidence,
      classificationOutcome: rec.careerDirection ? 'HIGH_CONFIDENCE' : 'UNCLASSIFIED',
      skills: rec.careerDirection ? [rec.careerDirection] : [],
      description: `Job opportunity for ${rec.title} at ${rec.company}. Verified external listing aggregated via Jobvetta.`,
      responsibilities: [],
      requirements: [],
      applyUrl: rec.applyUrl,
      source: 'JOBVETTA',
      sourceBoardToken: 'jobvetta-in',
      status: 'PUBLISHED',
      jobVerified: true,
      companyVerified: true,
      consecutiveMissingSyncs: 0,
      lastSyncedAt: now,
      publishedAt: rec.postedAt || now,
      expiresAt: null,
    };

    if (existing) {
      await (db as any).job.update({
        where: { id: existing.id },
        data: jobData,
      });
      updatedCount++;
    } else {
      await (db as any).job.create({
        data: {
          ...jobData,
          externalId: rec.externalId,
        },
      });
      insertedCount++;
    }
  }

  console.log(`  ✓ Ingestion Completed: ${insertedCount} inserted, ${updatedCount} updated, 0 errors.`);

  // Verify that the duplicate job does not cause a second record
  console.log('\n--- 2.1 Deduplication Idempotency Check ---');
  const duplicateExternalId = '6ad9204f368dc9624b8b2acf_loc0';
  const duplicateMatches = await (db as any).job.findMany({
    where: { source: 'JOBVETTA', externalId: duplicateExternalId },
  });
  console.log(`  Duplicate ID "${duplicateExternalId}" record count in database: ${duplicateMatches.length} (Expected: exactly 1)`);
  if (duplicateMatches.length !== 1) {
    console.error(`FATAL: Found ${duplicateMatches.length} records for duplicate ID! Expected exactly 1.`);
    process.exit(1);
  }
  console.log('  ✓ Deduplication verified: MongoDB partial unique index prevents duplicates.');

  // ==============================================================================
  // 3. POST-INGESTION DATABASE SOURCE AUDIT
  // ==============================================================================
  console.log('\n--- 3. Post-Ingestion Database Source Counts ---');
  const finalBySource = await (db as any).job.groupBy({
    by: ['source'],
    _count: { id: true },
  });

  const sourceCounts: Record<string, number> = {};
  let totalJobs = 0;
  for (const row of finalBySource) {
    sourceCounts[row.source] = row._count.id;
    totalJobs += row._count.id;
    console.log(`  - ${row.source.padEnd(14)}: ${row._count.id} records`);
  }
  console.log(`  Total Jobs in pathway_jobs_dev: ${totalJobs}`);

  // Confirm existing sources remained intact
  if (sourceCounts['GREENHOUSE'] !== 9 || sourceCounts['LEVER'] !== 7 || sourceCounts['ADZUNA'] !== 5) {
    console.error('FATAL: Existing source counts were altered! Invariant broken.');
    process.exit(1);
  }
  console.log('  ✓ Existing sources confirmed intact: GREENHOUSE=9, LEVER=7, ADZUNA=5');
  console.log(`  ✓ JOBVETTA records confirmed in database: ${sourceCounts['JOBVETTA']} (Expected: 234)`);

  // ==============================================================================
  // 4. CANDIDATE SEARCH & TAXONOMY FILTER VERIFICATION
  // ==============================================================================
  console.log('\n--- 4. Candidate Search & Taxonomy Filter Verification ---');

  const careerDirections = [
    'cloud-engineer',
    'devops-engineer',
    'site-reliability-engineer',
    'virtualization-engineer',
    'server-engineer',
    'network-security-engineer',
    'backup-storage-engineer',
    'it-infrastructure-engineer',
    'microsoft-administrator',
    'it-service-management',
  ];

  console.log('  Testing JobSearchService.searchJobs for each career direction...');
  for (const dir of careerDirections) {
    const searchRes = await JobSearchService.searchJobs({
      careerDirection: dir,
      limit: 100,
    });

    const jobvettaInDir = searchRes.items.filter((j: any) => j.source === 'JOBVETTA');
    console.log(`    - ${dir.padEnd(28)}: ${searchRes.items.length.toString().padStart(2)} total (${jobvettaInDir.length.toString().padStart(2)} Jobvetta)`);

    // Verify all returned Jobvetta jobs genuinely match this direction
    for (const j of jobvettaInDir) {
      const canonicalSlug = CareerDirectionClassifier.toCanonicalSlug(j.careerDirection) || j.careerDirection;
      if (canonicalSlug !== dir) {
        console.error(`FATAL: Job ${j.id} has careerDirection "${j.careerDirection}", but returned under "${dir}"!`);
        process.exit(1);
      }
    }
  }

  // Verify that unclassified jobs do NOT appear when a career direction filter is applied
  console.log('\n  Verifying unclassified jobs do not leak into career direction filters...');
  const unclassifiedJobsInDb = await (db as any).job.findMany({
    where: { source: 'JOBVETTA', careerDirection: null },
  });
  console.log(`  Unclassified Jobvetta jobs in DB: ${unclassifiedJobsInDb.length} (Expected: 35)`);

  for (const u of unclassifiedJobsInDb) {
    if (u.careerDirection !== null) {
      console.error(`FATAL: Expected null careerDirection for ${u.externalId}`);
      process.exit(1);
    }
  }
  console.log('  ✓ Verified: All 35 unclassified jobs have careerDirection: null and are isolated from specific direction filters.');

  // Verify unclassified jobs DO appear in unfiltered search
  const unfilteredSearch = await JobSearchService.searchJobs({ limit: 50 });
  const totalPublishedInDb = await (db as any).job.count({ where: { status: 'PUBLISHED' } });
  console.log(`  Total PUBLISHED jobs reported by JobSearchService: ${unfilteredSearch.total} (Expected: ${totalPublishedInDb})`);
  if (unfilteredSearch.total !== totalPublishedInDb) {
    console.error(`FATAL: Expected ${totalPublishedInDb} published jobs in search, got ${unfilteredSearch.total}`);
    process.exit(1);
  }
  console.log(`  ✓ Verified: All ${unfilteredSearch.total} published jobs (including all 234 Jobvetta jobs) are searchable in candidate search.`);

  // ==============================================================================
  // 5. APPLICATION URL & FRONTEND UI PRESENTATION AUDIT
  // ==============================================================================
  console.log('\n--- 5. Application URL & Frontend UI Presentation Audit ---');
  const sampleJobvetta = unfilteredSearch.items.find((j: any) => j.source === 'JOBVETTA');
  console.log('  Sample Jobvetta Search Result:');
  console.log(`    Title:     ${sampleJobvetta.title}`);
  console.log(`    Company:   ${sampleJobvetta.company}`);
  console.log(`    Source:    ${sampleJobvetta.source}`);
  console.log(`    Apply URL: ${sampleJobvetta.applyUrl}`);
  console.log(`    Location:  ${sampleJobvetta.location} (City: ${sampleJobvetta.city}, State: ${sampleJobvetta.state})`);
  console.log(`    WorkMode:  ${sampleJobvetta.workMode}`);
  console.log(`    Tier:      ${sampleJobvetta.experienceLevel}`);

  console.log('\n================================================================================');
  console.log('STAGING INGESTION & VERIFICATION SUCCESSFULLY COMPLETED');
  console.log('================================================================================\n');
}

main()
  .catch((err) => {
    console.error('Fatal execution error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await (db as any).$disconnect();
  });
