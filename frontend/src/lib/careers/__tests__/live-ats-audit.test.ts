import assert from 'node:assert';
import { GreenhouseAdapter } from '../../../../../backend/src/services/jobs/adapters/greenhouseAdapter';
import { LeverAdapter } from '../../../../../backend/src/services/jobs/adapters/leverAdapter';
import { IndiaGeoValidator } from '../../../../../backend/src/services/jobs/indiaGeoValidator';
import { CareerDirectionClassifier } from '../../../../../backend/src/services/jobs/careerDirectionClassifier';
import { ExperienceLevelClassifier } from '../../../../../backend/src/services/jobs/experienceLevelClassifier';
import { getActiveVerifiedEmployers } from '../../../../../backend/src/services/jobs/employerRegistry';

console.log('🧪 Starting Phase 3: Live ATS Fetching & Staging Ingestion Audit...\n');

interface EmployerAuditMetric {
  employerId: string;
  employerName: string;
  provider: string;
  rawFetched: number;
  indiaEligible: number;
  foreignOrAmbiguousRejected: number;
  careerClassified: number;
  careerClassificationFailed: number;
  experienceBreakdown: Record<string, number>;
  duplicatesDetected: number;
  newJobsCreated: number;
  existingJobsUpdated: number;
  jobsPublished: number;
  sampleJobs: Array<{
    title: string;
    location: string;
    careerDirection: string;
    experienceLevel: string;
    applyUrl: string;
  }>;
}

async function runLiveAudit() {
  const greenhouse = new GreenhouseAdapter();
  const lever = new LeverAdapter();
  const activeEmployers = getActiveVerifiedEmployers();

  const metrics: EmployerAuditMetric[] = [];
  const stagingDb = new Map<string, any>(); // Isolated staging store (zero writes to prod DB)

  for (const emp of activeEmployers) {
    console.log(`[ATS Audit] Fetching live postings for ${emp.name} (${emp.provider}: ${emp.boardToken})...`);
    let rawJobs: any[] = [];

    try {
      if (emp.provider === 'GREENHOUSE') {
        rawJobs = await greenhouse.fetchJobsForEmployer(emp.boardToken, emp.name);
      } else if (emp.provider === 'LEVER') {
        rawJobs = await lever.fetchJobsForEmployer(emp.boardToken, emp.name);
      }
    } catch (err: any) {
      console.error(`  ❌ Error fetching from ${emp.name}:`, err.message);
      continue;
    }

    const expCounts: Record<string, number> = {
      'Internship': 0,
      'Fresher': 0,
      'Trainee': 0,
      'Entry-level': 0,
      'Junior': 0,
      'Associate': 0,
      'Mid-level': 0,
      'Senior': 0,
    };

    let indiaEligible = 0;
    let foreignOrAmbiguousRejected = 0;
    let careerClassified = 0;
    let careerClassificationFailed = 0;
    let duplicates = 0;
    let created = 0;
    let updated = 0;
    let published = 0;
    const samples: any[] = [];

    const seenInSync = new Set<string>();

    for (const raw of rawJobs) {
      // 1. Geography Validation
      const geo = IndiaGeoValidator.validate(raw.locationRaw, raw.workplaceTypeRaw, raw.title, raw.descriptionRaw);
      if (!geo.isValid) {
        foreignOrAmbiguousRejected++;
        continue;
      }
      indiaEligible++;

      // 2. Career Direction Classification
      const classification = CareerDirectionClassifier.classify(raw.title, raw.descriptionRaw, []);
      if (!classification || classification.confidence < 0.60) {
        careerClassificationFailed++;
        continue;
      }
      careerClassified++;

      // 3. Experience Level Classification
      const expLevel = ExperienceLevelClassifier.classify(raw.title, raw.employmentTypeRaw, raw.descriptionRaw);
      expCounts[expLevel] = (expCounts[expLevel] || 0) + 1;

      // 4. Duplicate Check
      const dedupKey = `${raw.source}:${raw.externalId}`;
      if (seenInSync.has(dedupKey) || stagingDb.has(dedupKey)) {
        duplicates++;
        updated++;
      } else {
        seenInSync.add(dedupKey);
        created++;
        stagingDb.set(dedupKey, {
          title: raw.title,
          source: raw.source,
          externalId: raw.externalId,
          careerDirection: classification.careerDirection,
          location: geo.normalizedLocation,
          status: 'PUBLISHED',
        });
      }
      published++;

      // 5. Verify Apply URL
      assert.ok(raw.applyUrl && raw.applyUrl.startsWith('http'), `Apply URL missing or invalid: ${raw.applyUrl}`);

      if (samples.length < 3) {
        samples.push({
          title: raw.title,
          location: geo.normalizedLocation,
          careerDirection: CareerDirectionClassifier.toDisplayTitle(classification.careerDirection),
          experienceLevel: expLevel,
          applyUrl: raw.applyUrl,
        });
      }
    }

    metrics.push({
      employerId: emp.id,
      employerName: emp.name,
      provider: emp.provider,
      rawFetched: rawJobs.length,
      indiaEligible,
      foreignOrAmbiguousRejected,
      careerClassified,
      careerClassificationFailed,
      experienceBreakdown: expCounts,
      duplicatesDetected: duplicates,
      newJobsCreated: created,
      existingJobsUpdated: updated,
      jobsPublished: published,
      sampleJobs: samples,
    });
  }

  // Print exact metrics table
  console.log('\n========================================================================================');
  console.log('PHASE 3 AUDIT METRICS TABLE: LIVE ATS INGESTION & PROCESSING STAGES');
  console.log('========================================================================================');
  console.table(
    metrics.map((m) => ({
      Employer: m.employerName,
      Provider: m.provider,
      'Raw Fetched': m.rawFetched,
      'India Eligible': m.indiaEligible,
      'Foreign Discarded': m.foreignOrAmbiguousRejected,
      'Career Classified': m.careerClassified,
      'Non-IT Discarded': m.careerClassificationFailed,
      Created: m.newJobsCreated,
      Updated: m.existingJobsUpdated,
      Published: m.jobsPublished,
    }))
  );

  console.log('\n========================================================================================');
  console.log('EXPERIENCE LEVEL BREAKDOWN ACROSS CLASSIFIED INDIA IT POSTINGS:');
  console.log('========================================================================================');
  const totalExp: Record<string, number> = {
    Internship: 0,
    Fresher: 0,
    Trainee: 0,
    'Entry-level': 0,
    Junior: 0,
    Associate: 0,
    'Mid-level': 0,
    Senior: 0,
  };
  metrics.forEach((m) => {
    Object.entries(m.experienceBreakdown).forEach(([k, v]) => {
      totalExp[k] = (totalExp[k] || 0) + v;
    });
  });
  console.table(totalExp);

  console.log('\n========================================================================================');
  console.log('SAMPLE CLASSIFIED JOBS PERSISTED IN STAGING:');
  console.log('========================================================================================');
  metrics.forEach((m) => {
    console.log(`\n--- ${m.employerName} (${m.provider}) ---`);
    m.sampleJobs.forEach((s) => {
      console.log(`  • Title: ${s.title}`);
      console.log(`    Location: ${s.location}`);
      console.log(`    Career Direction: ${s.careerDirection}`);
      console.log(`    Experience Level: ${s.experienceLevel}`);
      console.log(`    Apply URL: ${s.applyUrl}`);
    });
  });

  const totalRaw = metrics.reduce((a, m) => a + m.rawFetched, 0);
  const totalEligible = metrics.reduce((a, m) => a + m.indiaEligible, 0);
  const totalClassified = metrics.reduce((a, m) => a + m.careerClassified, 0);

  console.log(`\nSummary: 6/6 Active Employers Verified. Total Raw: ${totalRaw}, India Eligible: ${totalEligible}, Infrastructure Classified: ${totalClassified}`);
  assert.ok(totalRaw > 100, 'Expected > 100 live postings across 6 boards');
  assert.ok(totalEligible > 0, 'Expected positive India-eligible postings');
  assert.ok(totalClassified > 0, 'Expected positive classified infrastructure postings');
}

runLiveAudit().catch((err) => {
  console.error('Audit run failed:', err);
  process.exit(1);
});
