/**
 * PATHWAY.ECO — Jobvetta All 10 Career Directions Controlled Live Fetch
 *
 * Rules:
 * - Read JOBVETTA_API_KEY from backend/.env without exposing it.
 * - Exactly one request per career direction (10 requests total maximum).
 * - Location: India, Days: 60, Limit: 25, Offset: 0.
 * - Zero database writes (in-memory processing only).
 * - No automatic retries that consume additional quota.
 * - Saves redacted raw response for audit verification.
 */

import fs from 'fs';
import path from 'path';
import {
  JobvettaAdapter,
  JobvettaQuotaManager,
  JOBVETTA_CAREER_DIRECTION_KEYWORDS,
} from '../src/services/jobs/adapters/jobvettaAdapter';
import { IndiaGeoValidator } from '../src/services/jobs/indiaGeoValidator';
import { JobEligibilityValidator } from '../src/services/jobs/jobEligibilityValidator';
import { CareerDirectionClassifier } from '../src/services/jobs/careerDirectionClassifier';
import { ExperienceLevelClassifier } from '../src/services/jobs/experienceLevelClassifier';
import { RawJobPayload } from '../src/services/jobs/types';

// Load backend/.env safely without logging secrets
function loadEnv() {
  const envPath = path.resolve(__dirname, '../.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

loadEnv();

const CAREER_DIRECTIONS = [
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
] as const;

interface DirectionFetchResult {
  directionSlug: string;
  keyword: string;
  httpStatus?: number;
  totalReportedByApi?: number;
  resultsCount: number;
  durationMs: number;
  error?: string;
}

interface EvaluatedJob {
  externalId: string;
  originalDirection: string;
  company: string;
  title: string;
  locationRaw: string;
  workplaceTypeRaw?: string;
  postedAt: string | null;
  ageDays: number | null;
  hasGenuineApplyUrl: boolean;
  applyUrl: string;
  isDuplicate: boolean;
  duplicateOfDirection?: string;
  geoValidation: {
    isValid: boolean;
    country?: string;
    city?: string;
    state?: string;
    isRemoteIndia?: boolean;
    workMode?: string;
    rejectionReason?: string;
  };
  eligibility: {
    outcome: string;
    exclusionReason?: string;
    reviewReason?: string;
  };
  classification: {
    matchedDirection: string | null;
    confidence: number;
    matchedKeywords: string[];
  };
  experienceTier: string;
  finalDecision: 'ELIGIBLE' | 'REJECTED';
  rejectionReasons: string[];
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runLiveFetch() {
  console.log('================================================================================');
  console.log('PATHWAY.ECO — Jobvetta All 10 Career Directions Controlled Live Fetch');
  console.log(`Execution Time: ${new Date().toISOString()}`);
  console.log('================================================================================\n');

  const apiKey = process.env.JOBVETTA_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    console.error('FATAL: JOBVETTA_API_KEY is not defined in backend/.env!');
    process.exit(1);
  }
  console.log(`✓ JOBVETTA_API_KEY detected (Length: ${apiKey.length} characters, redacted for safety)`);

  // Quota configuration: Strictly maximum 10 requests for this run
  JobvettaQuotaManager.resetForTesting();
  JobvettaQuotaManager.setMaxDailyRequests(10);
  console.log('✓ Quota manager initialized: Daily budget capped at 10 requests for this run');
  console.log('✓ Safety check: No database writes will be executed (in-memory evaluation only)\n');

  const adapter = new JobvettaAdapter();
  const rawResponsesAudit: Record<string, any> = {};
  const directionSummaries: DirectionFetchResult[] = [];
  const allEvaluatedJobs: EvaluatedJob[] = [];
  const seenJobIds = new Map<string, string>(); // externalId -> first directionSlug seen

  let requestsConsumed = 0;
  const now = new Date();

  for (let i = 0; i < CAREER_DIRECTIONS.length; i++) {
    const slug = CAREER_DIRECTIONS[i];
    const keyword = JOBVETTA_CAREER_DIRECTION_KEYWORDS[slug];
    const directionNum = i + 1;

    console.log(`[Request ${directionNum}/10] Fetching for "${slug}" (Keyword: "${keyword}")...`);

    if (requestsConsumed >= 10) {
      console.warn(`[SAFETY] Maximum request budget (10) reached. Halting loop.`);
      break;
    }

    const startTime = Date.now();
    try {
      // Direct raw fetch to also capture the untouched JSON response body
      const searchUrl = adapter.buildSearchUrl(keyword, {
        location: 'India',
        days: 60,
        limit: 25,
        offset: 0,
      });

      // Record request with quota manager
      if (!JobvettaQuotaManager.canMakeRequest()) {
        console.warn(`[QUOTA] Quota manager blocked request for ${slug}. Stopping.`);
        break;
      }

      requestsConsumed++;
      JobvettaQuotaManager.recordRequest();

      const response = await fetch(searchUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'User-Agent': 'PATHWAY.ECO-Live-Fetch/1.0',
        },
      });

      const durationMs = Date.now() - startTime;
      const status = response.status;

      if (!response.ok) {
        console.error(`  ✗ HTTP Error: ${status} ${response.statusText}`);
        directionSummaries.push({
          directionSlug: slug,
          keyword,
          httpStatus: status,
          resultsCount: 0,
          durationMs,
          error: `HTTP ${status} ${response.statusText}`,
        });
        rawResponsesAudit[slug] = {
          status,
          statusText: response.statusText,
          error: true,
        };
        // Stop on 401 or 429
        if (status === 401 || status === 429) {
          console.error(`  [HALT] Critical HTTP status ${status}. Halting remaining fetches.`);
          break;
        }
        continue;
      }

      const rawJson: any = await response.json();
      const rawJobs = Array.isArray(rawJson?.jobs) ? rawJson.jobs : Array.isArray(rawJson) ? rawJson : [];
      const totalReported = typeof rawJson?.total === 'number' ? rawJson.total : rawJobs.length;

      console.log(`  ✓ HTTP ${status} OK (${durationMs}ms) — Returned ${rawJobs.length} jobs (API Total: ${totalReported})`);

      directionSummaries.push({
        directionSlug: slug,
        keyword,
        httpStatus: status,
        totalReportedByApi: totalReported,
        resultsCount: rawJobs.length,
        durationMs,
      });

      // Save redacted raw JSON (omitting any auth headers, storing query and payload)
      rawResponsesAudit[slug] = {
        keyword,
        queryUrlRedacted: searchUrl,
        httpStatus: status,
        durationMs,
        totalReported,
        returnedCount: rawJobs.length,
        jobs: rawJobs,
      };

      // Process and evaluate each returned job
      for (const item of rawJobs) {
        const mapped = JobvettaAdapter.mapRawJob(item, slug, now);
        const externalId = mapped.externalId;

        // Duplicate check across queries
        const isDuplicate = seenJobIds.has(externalId);
        const duplicateOfDirection = seenJobIds.get(externalId);
        if (!isDuplicate) {
          seenJobIds.set(externalId, slug);
        }

        // Posting age calculation
        let ageDays: number | null = null;
        if (mapped.postedAt) {
          ageDays = Math.floor((now.getTime() - mapped.postedAt.getTime()) / (1000 * 60 * 60 * 24));
        }

        // Apply URL check
        const hasGenuineApplyUrl = Boolean(mapped.applyUrl && mapped.applyUrl.trim().length > 0);

        // 1. Geographic validation
        const geo = IndiaGeoValidator.validate(mapped.locationRaw, mapped.workplaceTypeRaw, mapped.title);

        // 2. Stage A Technical Eligibility validation
        const eligibility = JobEligibilityValidator.validate(mapped);

        // 3. Taxonomy Classification
        const classification = CareerDirectionClassifier.classify(mapped.title, mapped.descriptionRaw);

        // 4. Experience Tier Classification
        const experienceTier = ExperienceLevelClassifier.classify(mapped.title, '', mapped.descriptionRaw);

        // Decision logic
        const rejectionReasons: string[] = [];
        if (!geo.isValid) {
          rejectionReasons.push(`GEO_INVALID: ${geo.rejectionReason || 'Non-India or ambiguous location'}`);
        }
        if (eligibility.outcome !== 'ELIGIBLE') {
          rejectionReasons.push(`ELIGIBILITY: ${eligibility.exclusionReason || eligibility.reviewReason || 'Not eligible'}`);
        }
        if (ageDays !== null && ageDays > 60) {
          rejectionReasons.push(`EXPIRED: ${ageDays} days old (>60 days)`);
        }

        const isEligible = rejectionReasons.length === 0;

        allEvaluatedJobs.push({
          externalId,
          originalDirection: slug,
          company: mapped.companyName,
          title: mapped.title,
          locationRaw: mapped.locationRaw,
          workplaceTypeRaw: mapped.workplaceTypeRaw,
          postedAt: mapped.postedAt ? mapped.postedAt.toISOString() : null,
          ageDays,
          hasGenuineApplyUrl,
          applyUrl: mapped.applyUrl,
          isDuplicate,
          duplicateOfDirection,
          geoValidation: {
            isValid: geo.isValid,
            country: geo.country,
            city: geo.city,
            state: geo.state,
            isRemoteIndia: geo.isRemoteIndia,
            workMode: geo.workMode,
            rejectionReason: geo.rejectionReason,
          },
          eligibility: {
            outcome: eligibility.outcome,
            exclusionReason: eligibility.exclusionReason,
            reviewReason: eligibility.reviewReason,
          },
          classification: {
            matchedDirection: classification?.careerDirection || null,
            confidence: classification?.confidence || 0,
            matchedKeywords: classification?.matchedKeywords || [],
          },
          experienceTier,
          finalDecision: isEligible ? 'ELIGIBLE' : 'REJECTED',
          rejectionReasons,
        });
      }

      // Gentle politeness delay between requests (750ms)
      if (i < CAREER_DIRECTIONS.length - 1) {
        await sleep(750);
      }
    } catch (err: any) {
      console.error(`  ✗ Request Exception: ${err.message}`);
      directionSummaries.push({
        directionSlug: slug,
        keyword,
        resultsCount: 0,
        durationMs: Date.now() - startTime,
        error: err.message,
      });
      break;
    }
  }

  console.log('\n================================================================================');
  console.log('LIVE FETCH COMPLETED: METRICS SUMMARY');
  console.log('================================================================================\n');

  console.log(`1. Total API Requests Consumed: ${requestsConsumed} / 10`);
  console.log('\n2. Results Returned Per Career Direction:');
  for (const sum of directionSummaries) {
    console.log(`   - ${sum.directionSlug.padEnd(28)} | Keyword: "${sum.keyword}" | Results: ${sum.resultsCount} (API Total: ${sum.totalReportedByApi ?? 'N/A'}) | Status: ${sum.httpStatus || sum.error}`);
  }

  const totalRawJobs = allEvaluatedJobs.length;
  const uniqueJobMap = new Map<string, EvaluatedJob>();
  let duplicateCount = 0;

  for (const job of allEvaluatedJobs) {
    if (uniqueJobMap.has(job.externalId)) {
      duplicateCount++;
    } else {
      uniqueJobMap.set(job.externalId, job);
    }
  }

  const uniqueJobs = Array.from(uniqueJobMap.values());
  const totalUnique = uniqueJobs.length;

  console.log(`\n3. Total Jobs Returned: ${totalRawJobs}`);
  console.log(`   Total Unique Jobs:   ${totalUnique}`);
  console.log(`   Duplicate Count:     ${duplicateCount}`);

  // Eligible vs Rejected
  const eligibleUniqueJobs = uniqueJobs.filter((j) => j.finalDecision === 'ELIGIBLE');
  const rejectedUniqueJobs = uniqueJobs.filter((j) => j.finalDecision === 'REJECTED');

  console.log(`\n4. Eligible Indian Jobs: ${eligibleUniqueJobs.length}`);
  console.log(`5. Rejected Unique Jobs: ${rejectedUniqueJobs.length}`);

  // Tally rejection reasons
  const rejectionReasonCounts: Record<string, number> = {};
  for (const r of rejectedUniqueJobs) {
    for (const reason of r.rejectionReasons) {
      const category = reason.split(':')[0];
      rejectionReasonCounts[category] = (rejectionReasonCounts[category] || 0) + 1;
    }
  }
  console.log('   Rejection Reason Breakdown:');
  for (const [k, v] of Object.entries(rejectionReasonCounts)) {
    console.log(`     - ${k}: ${v}`);
  }

  // Application URL availability
  const withApplyUrl = uniqueJobs.filter((j) => j.hasGenuineApplyUrl);
  const withoutApplyUrl = uniqueJobs.filter((j) => !j.hasGenuineApplyUrl);
  console.log(`\n6. Application URLs on Free Tier:`);
  console.log(`   - Jobs with genuine applyUrl:    ${withApplyUrl.length}`);
  console.log(`   - Jobs WITHOUT applyUrl (empty): ${withoutApplyUrl.length}`);

  // Career Direction distribution of eligible jobs
  const directionDistribution: Record<string, number> = {};
  for (const j of eligibleUniqueJobs) {
    const dir = j.classification.matchedDirection || 'unclassified';
    directionDistribution[dir] = (directionDistribution[dir] || 0) + 1;
  }
  console.log('\n7. Career Direction Classification of Eligible Jobs:');
  for (const [dir, count] of Object.entries(directionDistribution)) {
    console.log(`   - ${dir.padEnd(28)}: ${count}`);
  }

  // Experience-tier distribution
  const tierDistribution: Record<string, number> = {};
  for (const j of eligibleUniqueJobs) {
    tierDistribution[j.experienceTier] = (tierDistribution[j.experienceTier] || 0) + 1;
  }
  console.log('\n8. Experience-Tier Distribution of Eligible Jobs:');
  for (const [tier, count] of Object.entries(tierDistribution)) {
    console.log(`   - ${tier.padEnd(20)}: ${count}`);
  }

  // Representative samples from each direction
  console.log('\n9. Representative Samples From Each Direction:');
  for (const dir of CAREER_DIRECTIONS) {
    const sample = allEvaluatedJobs.find((j) => j.originalDirection === dir);
    if (sample) {
      console.log(`   [${dir}]`);
      console.log(`     ID:       ${sample.externalId}`);
      console.log(`     Title:    ${sample.title}`);
      console.log(`     Company:  ${sample.company}`);
      console.log(`     Location: ${sample.locationRaw} (WorkMode: ${sample.geoValidation.workMode || 'N/A'})`);
      console.log(`     URL:      ${sample.hasGenuineApplyUrl ? sample.applyUrl : '[None provided on free plan]'}`);
      console.log(`     Decision: ${sample.finalDecision} ${sample.rejectionReasons.length ? `(${sample.rejectionReasons.join('; ')})` : ''}`);
      console.log(`     Tier:     ${sample.experienceTier}`);
    } else {
      console.log(`   [${dir}] No jobs returned by API search query.`);
    }
  }

  // Save redacted audit raw responses to artifact directory
  const artifactDir = '/Users/yaswanthrajana/.gemini/antigravity/brain/14e893f3-8fd9-48c8-9b7c-34eb3d17c94b';
  const rawResponsePath = path.join(artifactDir, 'jobvetta-10-directions-raw-response.json');
  const summaryPath = path.join(artifactDir, 'jobvetta-10-directions-fetch-summary.json');

  const auditOutput = {
    fetchTimestamp: now.toISOString(),
    requestsConsumed,
    maxBudget: 10,
    directions: directionSummaries,
    rawResponses: rawResponsesAudit,
  };

  const summaryOutput = {
    fetchTimestamp: now.toISOString(),
    requestsConsumed,
    totalRawJobs,
    totalUnique,
    duplicateCount,
    eligibleIndianJobs: eligibleUniqueJobs.length,
    rejectedUniqueJobs: rejectedUniqueJobs.length,
    rejectionReasonCounts,
    withApplyUrlCount: withApplyUrl.length,
    withoutApplyUrlCount: withoutApplyUrl.length,
    directionDistribution,
    tierDistribution,
    allEvaluatedJobs,
  };

  fs.writeFileSync(rawResponsePath, JSON.stringify(auditOutput, null, 2), 'utf8');
  fs.writeFileSync(summaryPath, JSON.stringify(summaryOutput, null, 2), 'utf8');
  console.log(`\n✓ Redacted raw response saved to: ${rawResponsePath}`);
  console.log(`✓ Detailed summary saved to:         ${summaryPath}`);
}

runLiveFetch().catch((err) => {
  console.error('Fatal execution error:', err);
  process.exit(1);
});
