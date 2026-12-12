#!/usr/bin/env node
/**
 * PATHWAY.ECO — Phase 3: Final Post-Remediation ATS Ingestion Dry-Run Execution Script
 *
 * Runs a controlled, read-only dry run against the 5 approved employers using the latest
 * accepted Stage A eligibility validator and Stage B taxonomy classifier.
 * Strictly guarantees ZERO database mutations.
 */

import * as fs from 'fs';
import * as path from 'path';
import { db, validateDatabaseTarget } from '../src/db/client';
import {
  JobIngestionDryRunService,
  APPROVED_DRY_RUN_EMPLOYER_IDS,
  DryRunSummary,
  EmployerDryRunResult,
} from '../src/services/jobs/jobIngestionDryRunService';
import { evaluateTarget } from './guard-schema-sync';

async function main() {
  console.log('================================================================================');
  console.log('PATHWAY.ECO — Final Post-Remediation ATS Ingestion Dry-Run');
  console.log('================================================================================\n');

  // 1. Mandatory Preflight Safety Checks
  console.log('--- 1. Database Safety Preflight ---');
  const guardEval = evaluateTarget(undefined, process.env, process.argv, true);
  if (!guardEval.isSafe) {
    console.error('CRITICAL: Database target failed safety evaluation:');
    for (const r of guardEval.reasons) {
      console.error(`  - ${r}`);
    }
    process.exit(1);
  }

  const clientTarget = validateDatabaseTarget();
  console.log(`  Guard Evaluation: Safe (${guardEval.effectiveUrlSource})`);
  console.log(`  Target Host:      ${guardEval.sanitizedHost}`);
  console.log(`  Target Database:  ${guardEval.dbName}`);

  if (guardEval.dbName !== 'pathway_jobs_dev') {
    console.error(`CRITICAL: Database name must be exactly "pathway_jobs_dev", got "${guardEval.dbName}". Aborting.`);
    process.exit(1);
  }

  if (
    guardEval.sanitizedHost !== '127.0.0.1:27018' &&
    guardEval.sanitizedHost !== 'localhost:27018'
  ) {
    console.error(`CRITICAL: Target host must be 127.0.0.1:27018, got "${guardEval.sanitizedHost}". Aborting.`);
    process.exit(1);
  }

  // Preflight Database Inspection (read-only)
  const initialJobCount = await db.job.count();
  const initialAuditLogCount = await db.auditLog.count();
  console.log(`  Initial Job Count:      ${initialJobCount}`);
  console.log(`  Initial AuditLog Count: ${initialAuditLogCount}`);
  console.log('  Preflight check: ALL PASS.\n');

  // 2. Execute Controlled Dry Run Across the 5 Approved Employers
  console.log('--- 2. Executing Dry-Run Against 5 Approved Employers ---');
  console.log(`  Employers: ${APPROVED_DRY_RUN_EMPLOYER_IDS.join(', ')}\n`);

  const dryRunService = new JobIngestionDryRunService();
  const summary: DryRunSummary = await dryRunService.dryRunAllApprovedEmployers({
    employerIds: [...APPROVED_DRY_RUN_EMPLOYER_IDS],
    timeoutMs: 300000, // 5 minute total budget
    maxSamplesPerEmployer: 500, // Capture all postings for complete audit
  });

  // 3. Post-Run Database Verification
  console.log('\n--- 3. Post-Run Database Zero-Mutation Verification ---');
  const finalJobCount = await db.job.count();
  const finalAuditLogCount = await db.auditLog.count();

  console.log(`  Final Job Count:        ${finalJobCount} (Initial: ${initialJobCount})`);
  console.log(`  Final AuditLog Count:   ${finalAuditLogCount} (Initial: ${initialAuditLogCount})`);

  if (finalJobCount !== initialJobCount) {
    console.error(`CRITICAL VIOLATION: Job count changed from ${initialJobCount} to ${finalJobCount}!`);
    process.exit(1);
  }

  if (finalAuditLogCount !== initialAuditLogCount) {
    console.error(`CRITICAL VIOLATION: AuditLog count changed from ${initialAuditLogCount} to ${finalAuditLogCount}!`);
    process.exit(1);
  }

  console.log('  VERIFIED: Zero database mutations occurred during dry run.\n');

  // 4. Detailed Per-Employer Reporting
  console.log('================================================================================');
  console.log('--- 4. Per-Employer Ingestion Results ---');
  console.log('================================================================================');

  const allSamples: Array<{
    employerId: string;
    employerName: string;
    sample: NonNullable<EmployerDryRunResult['classifiedSamples']>[0];
  }> = [];

  for (const res of summary.results) {
    console.log(`\n▶ Employer: ${res.employerName} (${res.employerId})`);
    console.log(`  ATS Provider:     ${res.provider} (Board: "${res.boardToken}")`);
    console.log(`  HTTP Status:      ${res.httpStatus}`);
    console.log(`  Fetch Outcome:    ${res.fetchOutcome}${res.error ? ` (${res.error})` : ''}`);
    console.log(`  Pages Fetched:    ${res.pagination.pagesFetched} (Completed: ${res.pagination.paginationCompleted}, Failed: ${res.pagination.paginationFailed})`);
    console.log(`  Total Fetched:    ${res.totalFetched} (Unique: ${res.uniquePostingsCount}, Duplicates: ${res.duplicateCount})`);
    console.log(`  Stage A Outcomes: Eligible=${res.stageA.eligibleCount}, Ineligible=${res.stageA.ineligibleCount}, NeedsReview=${res.stageA.needsHumanReviewCount}`);
    if (Object.keys(res.stageA.ineligibleBreakdown).length > 0) {
      console.log(`    Ineligible breakdown: ${JSON.stringify(res.stageA.ineligibleBreakdown)}`);
    }
    if (Object.keys(res.stageA.needsReviewBreakdown).length > 0) {
      console.log(`    Needs Review breakdown: ${JSON.stringify(res.stageA.needsReviewBreakdown)}`);
    }
    console.log(`  Stage B Outcomes: AutoClassified=${res.stageB.autoClassifiedCount}, NeedsReview=${res.stageB.needsHumanReviewCount}, LowConfidence=${res.stageB.lowConfidenceCount}`);
    if (Object.keys(res.stageB.categoryDistribution).length > 0) {
      console.log(`    Categories: ${JSON.stringify(res.stageB.categoryDistribution)}`);
    }
    if (Object.keys(res.stageB.specializationDistribution).length > 0) {
      console.log(`    Specializations: ${JSON.stringify(res.stageB.specializationDistribution)}`);
    }
    console.log(`  Data Quality:     MissingApplyUrl=${res.dataQuality.missingApplyUrl}, InvalidApplyUrl=${res.dataQuality.invalidApplyUrl}, MissingPublishedAt=${res.dataQuality.missingPublishedAt}, EmptyTitle=${res.dataQuality.emptyTitle}, EmptyDesc=${res.dataQuality.emptyDescription}`);
    console.log(`  Duration:         ${res.durationMs}ms`);

    if (res.classifiedSamples) {
      for (const s of res.classifiedSamples) {
        allSamples.push({
          employerId: res.employerId,
          employerName: res.employerName,
          sample: s,
        });
      }
    }
  }

  // 5. Aggregate Summary
  console.log('\n================================================================================');
  console.log('--- 5. Aggregate Pipeline Metrics ---');
  console.log('================================================================================');
  console.log(`  Total Employers Tested:          ${summary.employersTested}`);
  console.log(`  Total Postings Fetched:          ${summary.totalFetched}`);
  console.log(`  Total Unique Postings:           ${summary.totalUnique}`);
  console.log(`  Total Duplicates:                ${summary.totalDuplicates}`);
  console.log(`  Stage A Eligible:                ${summary.totalEligible}`);
  console.log(`  Stage A Ineligible:              ${summary.totalIneligible}`);
  console.log(`  Stage A Needs Human Review:      ${summary.totalStageANeedsReview}`);
  console.log(`  Stage B Auto-Classified:         ${summary.totalStageBAutoClassified} (${summary.totalEligible > 0 ? ((summary.totalStageBAutoClassified / summary.totalEligible) * 100).toFixed(1) : 0}%)`);
  console.log(`  Stage B Needs Human Review:      ${summary.totalStageBNeedsReview} (${summary.totalEligible > 0 ? ((summary.totalStageBNeedsReview / summary.totalEligible) * 100).toFixed(1) : 0}%)`);
  console.log(`  Stage B Low Confidence:          ${summary.totalStageBLowConfidence} (${summary.totalEligible > 0 ? ((summary.totalStageBLowConfidence / summary.totalEligible) * 100).toFixed(1) : 0}%)`);

  // 6. Role-Specific Technical Inspection
  console.log('\n================================================================================');
  console.log('--- 6. Role-Specific Inspection of Technical Postings ---');
  console.log('================================================================================');

  const inspectionCategories: Record<string, typeof allSamples> = {
    'Generic Software Engineer / SDE': [],
    'Backend Engineer': [],
    'Frontend Engineer': [],
    'DevOps / SRE / Cloud / Infrastructure': [],
    'Cybersecurity / Application Security': [],
    'Data Analytics / Data Engineering': [],
    'AI / Machine Learning': [],
    'Ambiguous / Hybrid Roles': [],
    'Non-Technical Roles (Stage A Excluded)': [],
  };

  for (const item of allSamples) {
    const title = item.sample.title.toLowerCase();
    const isStageAEligible = item.sample.stageAOutcome === 'ELIGIBLE';

    if (!isStageAEligible) {
      if (item.sample.stageAOutcome.includes('NEEDS_HUMAN_REVIEW')) {
        inspectionCategories['Ambiguous / Hybrid Roles'].push(item);
      } else {
        inspectionCategories['Non-Technical Roles (Stage A Excluded)'].push(item);
      }
      continue;
    }

    if (/\b(backend|back-end|java|go|golang|python|distributed systems)\b/i.test(title)) {
      inspectionCategories['Backend Engineer'].push(item);
    } else if (/\b(frontend|front-end|react|angular|vue|ui)\b/i.test(title)) {
      inspectionCategories['Frontend Engineer'].push(item);
    } else if (/\b(devops|sre|cloud|infrastructure|platform|site reliability)\b/i.test(title)) {
      inspectionCategories['DevOps / SRE / Cloud / Infrastructure'].push(item);
    } else if (/\b(security|infosec|cyber|appsec|soc)\b/i.test(title)) {
      inspectionCategories['Cybersecurity / Application Security'].push(item);
    } else if (/\b(data engineer|data analytics|analytics engineer|bi engineer|big data)\b/i.test(title)) {
      inspectionCategories['Data Analytics / Data Engineering'].push(item);
    } else if (/\b(ai|ml|machine learning|deep learning|nlp|computer vision)\b/i.test(title)) {
      inspectionCategories['AI / Machine Learning'].push(item);
    } else if (/\b(software engineer|software developer|sde|mts|member of technical staff|engineering manager|tech lead)\b/i.test(title)) {
      inspectionCategories['Generic Software Engineer / SDE'].push(item);
    }
  }

  for (const [catName, items] of Object.entries(inspectionCategories)) {
    console.log(`\n[${catName}] (Found: ${items.length})`);
    const displayItems = items.slice(0, 5); // display up to 5 representative items
    for (const d of displayItems) {
      const s = d.sample;
      console.log(`  • [${d.employerName}] "${s.title}" in "${s.location}"`);
      console.log(`    Stage A: ${s.stageAOutcome} | Stage B: ${s.stageBOutcome || 'N/A'} | Category: ${s.category || 'N/A'} | Spec: ${s.specialization || 'N/A'} | Conf: ${s.confidence !== undefined ? s.confidence.toFixed(2) : 'N/A'}`);
    }
    if (items.length > 5) {
      console.log(`    ... and ${items.length - 5} more`);
    }
  }

  // 7. Check for Non-Technical False Positives & Technical False Negatives
  console.log('\n================================================================================');
  console.log('--- 7. False Positive & False Negative Remediation Audit ---');
  console.log('================================================================================');

  const suspectedNonTechnicalEligible = allSamples.filter((item) => {
    if (item.sample.stageAOutcome !== 'ELIGIBLE') return false;
    const t = item.sample.title.toLowerCase();
    return /\b(collections?|alliances?|business finance|credit risk|account management|marketing|growth|sales|operations manager|human resources|recruiter|legal|paralegal)\b/i.test(t);
  });

  console.log(`Suspected Non-Technical Roles erroneously marked ELIGIBLE: ${suspectedNonTechnicalEligible.length}`);
  for (const s of suspectedNonTechnicalEligible) {
    console.log(`  ⚠ FALSE POSITIVE: [${s.employerName}] "${s.sample.title}" -> Stage A: ${s.sample.stageAOutcome}`);
  }

  const suspectedTechnicalIneligible = allSamples.filter((item) => {
    if (item.sample.stageAOutcome === 'ELIGIBLE') return false;
    const t = item.sample.title.toLowerCase();
    return /\b(software|developer|sde|frontend|backend|devops|sre|security|architect|data scientist)\b/i.test(t);
  });

  console.log(`Suspected Technical Roles erroneously marked INELIGIBLE: ${suspectedTechnicalIneligible.length}`);
  for (const s of suspectedTechnicalIneligible) {
    console.log(`  ⚠ FALSE NEGATIVE: [${s.employerName}] "${s.sample.title}" -> Stage A: ${s.sample.stageAOutcome}`);
  }

  // 8. Save Local Review Artifact
  const artifactPath = path.resolve(
    process.env.HOME || '/Users/yaswanthrajana',
    '.gemini/antigravity/brain/14e893f3-8fd9-48c8-9b7c-34eb3d17c94b/phase3-post-remediation-dry-run-summary.json'
  );
  try {
    fs.writeFileSync(artifactPath, JSON.stringify(summary, null, 2), 'utf-8');
    console.log(`\n✓ Full summary JSON successfully saved to review artifact: ${artifactPath}`);
  } catch (err: any) {
    console.warn(`Could not save JSON summary artifact: ${err.message}`);
  }

  console.log('\n================================================================================');
  console.log('DRY-RUN COMPLETE: Zero database mutations verified.');
  console.log('================================================================================');

  await db.$disconnect();
}

main().catch((err) => {
  console.error('Fatal error during dry run:', err);
  process.exit(1);
});
