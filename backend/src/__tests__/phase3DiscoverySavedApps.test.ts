import assert from 'node:assert/strict';
import { db } from '../db/client';
import { JobSearchService } from '../services/jobSearchService';
import { JobService } from '../services/jobService';
import { JobMatchingService } from '../services/jobMatchingService';
import { SavedJobService } from '../services/savedJobService';
import { ApplicationService } from '../services/applicationService';
import { JobSearchQuerySchema } from '../validations/jobSchemas';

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

async function runPhase3Tests() {
  console.log('\n🧪 Starting Phase 3 Verification Suite (Discovery, Matching, Saved Jobs & Applications)...\n');

  const suffix = Date.now();
  const tag = `p3_${suffix}`;
  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86400_000);
  const daysAhead = (d: number) => new Date(now.getTime() + d * 86400_000);

  const createdJobIds: string[] = [];
  const createdCompanyIds: string[] = [];
  const createdUserIds: string[] = [];

  try {
    // -------------------------------------------------------------------------
    // Setup Companies, Candidate, Profile, Resume
    // -------------------------------------------------------------------------
    const activeCompany = await db.company.create({
      data: {
        name: `Active Tech ${tag}`,
        slug: `active-tech-${tag}`,
        status: 'ACTIVE',
        verified: true,
        website: 'https://contunity.com',
        industry: 'Cloud Infrastructure',
        size: '50-100',
        location: 'Bengaluru, India',
      },
    });
    createdCompanyIds.push(activeCompany.id);

    const suspendedCompany = await db.company.create({
      data: {
        name: `Suspended Corp ${tag}`,
        slug: `suspended-corp-${tag}`,
        status: 'SUSPENDED',
        verified: true,
        website: 'https://suspended.example.com',
        industry: 'Cloud Infrastructure',
        size: '50-100',
        location: 'Bengaluru, India',
      },
    });
    createdCompanyIds.push(suspendedCompany.id);

    const candidate = await db.user.create({
      data: {
        email: `p3_cand_${suffix}@example.com`,
        name: 'Phase3 Candidate',
        role: 'CANDIDATE',
        status: 'ACTIVE',
        isOnboarded: true,
      },
    });
    createdUserIds.push(candidate.id);

    const profile = await db.profile.create({
      data: {
        userId: candidate.id,
        location: 'Bengaluru, India',
        candidateType: 'EXPERIENCED',
        careerGoal: {
          create: { targetRole: `Cloud Engineer ${tag}` },
        },
        jobPreference: {
          create: { workEnvironment: 'Hybrid', preferredLocation: 'Bengaluru' },
        },
      },
    });

    const resume = await db.resume.create({
      data: {
        profileId: profile.id,
        filename: `candidate_${suffix}.pdf`,
        fileType: 'application/pdf',
        fileSize: 1024,
        status: 'READY',
      },
    });

    // Seed matrix of jobs for discovery / freshness / status / sorting tests
    const makeJob = async (overrides: any) => {
      const j = await db.job.create({
        data: {
          title: `Cloud Engineer ${tag}`,
          company: `Contunity Co ${tag}`,
          location: 'Bengaluru, India',
          city: 'Bengaluru',
          state: 'Karnataka',
          country: 'India',
          workMode: 'Hybrid',
          employmentType: 'Full-time',
          experienceLevel: 'Mid-level',
          skills: ['AWS', 'Kubernetes'],
          description: 'Build cloud infrastructure.',
          status: 'PUBLISHED',
          publishedAt: daysAgo(5),
          source: 'DIRECT',
          ...overrides,
        },
      });
      createdJobIds.push(j.id);
      return j;
    };

    const jDirectOld = await makeJob({
      title: `Direct 90d ${tag}`,
      source: 'DIRECT',
      companyId: activeCompany.id,
      publishedAt: daysAgo(90),
    });
    const jDirectSuspended = await makeJob({
      title: `Suspended Co Job ${tag}`,
      source: 'DIRECT',
      companyId: suspendedCompany.id,
      publishedAt: daysAgo(2),
    });
    const jAdzunaFresh = await makeJob({
      title: `Adzuna Fresh ${tag}`,
      source: 'ADZUNA',
      externalId: `adz_fresh_${suffix}`,
      applyUrl: 'https://www.adzuna.in/details/1',
      publishedAt: daysAgo(10),
    });
    const jAdzunaStale = await makeJob({
      title: `Adzuna Stale 26d ${tag}`,
      source: 'ADZUNA',
      externalId: `adz_stale_${suffix}`,
      applyUrl: 'https://www.adzuna.in/details/2',
      publishedAt: daysAgo(26),
    });
    const jGhFresh = await makeJob({
      title: `GH Fresh 45d ${tag}`,
      source: 'GREENHOUSE',
      externalId: `gh_fresh_${suffix}`,
      applyUrl: 'https://boards.greenhouse.io/test/jobs/1',
      publishedAt: daysAgo(45),
      city: 'Gurugram',
      location: 'Gurugram, India',
    });
    const jGhStale = await makeJob({
      title: `GH Stale 61d ${tag}`,
      source: 'GREENHOUSE',
      externalId: `gh_stale_${suffix}`,
      applyUrl: 'https://boards.greenhouse.io/test/jobs/2',
      publishedAt: daysAgo(61),
    });
    const jLeverMissingDate = await makeJob({
      title: `Lever Missing Date ${tag}`,
      source: 'LEVER',
      externalId: `lev_missing_${suffix}`,
      applyUrl: 'https://jobs.lever.co/test/1',
      publishedAt: null,
    });
    const jJvVerified = await makeJob({
      title: `Jobvetta Verified ${tag}`,
      source: 'JOBVETTA',
      externalId: `jv_ver_${suffix}`,
      applyUrl: 'https://www.jobvetta.com/jobs/1',
      publishedAt: daysAgo(15),
    });
    const jJvMissingDate = await makeJob({
      title: `Jobvetta Missing Date ${tag}`,
      source: 'JOBVETTA',
      externalId: `jv_miss_${suffix}`,
      applyUrl: 'https://www.jobvetta.com/jobs/2',
      publishedAt: null,
    });
    const jFutureDated = await makeJob({
      title: `Future Dated ${tag}`,
      source: 'GREENHOUSE',
      externalId: `gh_future_${suffix}`,
      applyUrl: 'https://boards.greenhouse.io/test/jobs/3',
      publishedAt: daysAhead(2),
    });
    const jClosed = await makeJob({
      title: `Closed Job ${tag}`,
      status: 'CLOSED',
    });
    const jArchived = await makeJob({
      title: `Archived Job ${tag}`,
      status: 'ARCHIVED',
    });
    const jPendingReview = await makeJob({
      title: `Pending Review ${tag}`,
      status: 'PENDING_REVIEW',
    });
    const jStageBReview = await makeJob({
      title: `Stage B Review ${tag}`,
      status: 'PUBLISHED',
      classificationOutcome: 'NEEDS_HUMAN_REVIEW',
    });
    const jExactTitle = await makeJob({
      title: tag, // Exact query match for relevance sort
      source: 'DIRECT',
      publishedAt: daysAgo(20),
      skills: ['Terraform'],
    });

    // -------------------------------------------------------------------------
    // Section 1: Search Visibility, Freshness & Gating
    // -------------------------------------------------------------------------
    console.log('--- Section 1: Search Visibility, Freshness & Gating ---');
    const searchRes = await JobSearchService.searchJobs({ q: tag, limit: 50 }, candidate.id);
    const foundIds = new Set(searchRes.items.map((i) => i.id));

    check(foundIds.has(jDirectOld.id), '1.1 90-day DIRECT job remains visible in search');
    check(!foundIds.has(jDirectSuspended.id), '1.2 Suspended company job excluded from search');
    check(foundIds.has(jAdzunaFresh.id) && !foundIds.has(jAdzunaStale.id), '1.3 Adzuna 25-day freshness enforced in search');
    check(foundIds.has(jGhFresh.id) && !foundIds.has(jGhStale.id), '1.4 Greenhouse 60-day freshness enforced in search');
    check(!foundIds.has(jLeverMissingDate.id), '1.5 Lever missing-date job excluded from search');
    check(foundIds.has(jJvVerified.id) && !foundIds.has(jJvMissingDate.id), '1.6 Jobvetta verified-date included & missing-date excluded');
    check(!foundIds.has(jFutureDated.id), '1.7 Future-dated job excluded from search');
    check(
      !foundIds.has(jClosed.id) &&
        !foundIds.has(jArchived.id) &&
        !foundIds.has(jPendingReview.id) &&
        !foundIds.has(jStageBReview.id),
      '1.8 CLOSED, ARCHIVED, PENDING_REVIEW, and NEEDS_HUMAN_REVIEW excluded from search'
    );

    // -------------------------------------------------------------------------
    // Section 2: Filters, Pagination & Relevance Sorting
    // -------------------------------------------------------------------------
    console.log('\n--- Section 2: Filters, Pagination & Relevance Sorting ---');
    const skillRes = await JobSearchService.searchJobs({ q: tag, skills: ['kubernetes'], limit: 50 });
    check(skillRes.items.some((j) => j.id === jGhFresh.id), '2.1 Case-insensitive skills filter matches Kubernetes');

    const cityRes = await JobSearchService.searchJobs({ q: tag, city: ['Delhi NCR'], limit: 50 });
    check(cityRes.items.some((j) => j.id === jGhFresh.id), '2.2 City cluster Delhi NCR matches Gurugram');

    const sourceCountryRes = await JobSearchService.searchJobs({
      q: tag,
      source: 'GREENHOUSE',
      country: 'india',
      limit: 50,
    });
    check(
      sourceCountryRes.items.length === 1 && sourceCountryRes.items[0].id === jGhFresh.id,
      '2.3 Source and case-insensitive country filters work together'
    );

    const parsedInvalidPage = JobSearchQuerySchema.parse({ page: 'abc', q: tag });
    const badPageRes = await JobSearchService.searchJobs({ q: tag, page: -5 });
    check(parsedInvalidPage.page === 1 && badPageRes.page === 1, '2.4 Invalid/negative page values clamp safely to page 1');

    const relRes = await JobSearchService.searchJobs({ q: tag, sort: 'relevance', limit: 10 });
    check(relRes.items[0]?.id === jExactTitle.id, '2.5 Relevance sort ranks exact title match first');

    // -------------------------------------------------------------------------
    // Section 3: Job Details & Recommendations Parity
    // -------------------------------------------------------------------------
    console.log('\n--- Section 3: Job Details & Recommendations Parity ---');
    const [dOk, dSusp, dJvMiss, dReview, dClosed] = await Promise.all([
      JobService.getJobById(jDirectOld.id, candidate.id),
      JobService.getJobById(jDirectSuspended.id, candidate.id),
      JobService.getJobById(jJvMissingDate.id, candidate.id),
      JobService.getJobById(jStageBReview.id, candidate.id),
      JobService.getJobById(jClosed.id, candidate.id),
    ]);
    check(
      Boolean(dOk) && dOk!.expiresAt === null && !dSusp && !dJvMiss && !dReview && !dClosed,
      '3.1 getJobById enforces identical active/freshness/company/review rules and does not fabricate expiresAt'
    );

    const recs = await JobMatchingService.getRecommendedJobs(candidate.id, 4);
    const recIds = new Set(recs.map((r) => r.id));
    check(
      !recIds.has(jDirectSuspended.id) &&
        !recIds.has(jAdzunaStale.id) &&
        !recIds.has(jJvMissingDate.id) &&
        !recIds.has(jStageBReview.id),
      '3.2 getRecommendedJobs excludes suspended, stale, missing-date, and review-gated jobs'
    );
    check(
      recs.every((r) => Boolean(r.source) && r.postedAt !== undefined),
      '3.3 Recommended JobCardDTOs include source and postedAt'
    );

    // -------------------------------------------------------------------------
    // Section 4: Saved Jobs Integrity & Stale Handling
    // -------------------------------------------------------------------------
    console.log('\n--- Section 4: Saved Jobs Integrity ---');
    let rejectedClosedSave = false;
    try {
      await SavedJobService.saveJob(candidate.id, jClosed.id);
    } catch {
      rejectedClosedSave = true;
    }
    let rejectedSuspendedSave = false;
    try {
      await SavedJobService.saveJob(candidate.id, jDirectSuspended.id);
    } catch {
      rejectedSuspendedSave = true;
    }
    check(rejectedClosedSave && rejectedSuspendedSave, '4.1 saveJob rejects CLOSED and suspended-company jobs');

    // Save an eligible job, then close it to simulate stale saved job
    await SavedJobService.saveJob(candidate.id, jAdzunaFresh.id);
    await db.job.update({ where: { id: jAdzunaFresh.id }, data: { status: 'CLOSED' } });

    const savedAll = await SavedJobService.getSavedJobs(candidate.id, 1, 20);
    const savedActiveOnly = await SavedJobService.getSavedJobs(candidate.id, 1, 20, { onlyActive: true });
    const staleEntry = savedAll.items.find((i) => i.id === jAdzunaFresh.id);

    check(
      Boolean(staleEntry) && staleEntry!.isExpired === true && staleEntry!.status === 'CLOSED',
      '4.2 Stale saved job is marked isExpired=true and retains CLOSED status (never labeled active)'
    );
    check(
      !savedActiveOnly.items.some((i) => i.id === jAdzunaFresh.id),
      '4.3 getSavedJobs({ onlyActive: true }) excludes closed/stale saved jobs'
    );

    // -------------------------------------------------------------------------
    // Section 5: Application Resume Download URL
    // -------------------------------------------------------------------------
    console.log('\n--- Section 5: Application Resume Download URL ---');
    const appResult = await ApplicationService.applyToJob(candidate.id, jDirectOld.id, {
      resumeId: resume.id,
      coverNote: 'Phase 3 application test',
    });
    check(
      appResult.resumeUrl === `/api/applications/${appResult.id}/resume`,
      `5.1 Candidate application stores candidate resume endpoint (${appResult.resumeUrl})`
    );
  } finally {
    if (createdUserIds.length > 0) {
      await db.jobApplication.deleteMany({ where: { candidateId: { in: createdUserIds } } }).catch(() => {});
      await db.savedJob.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.careerGoal.deleteMany({ where: { profile: { userId: { in: createdUserIds } } } }).catch(() => {});
      await db.jobPreference.deleteMany({ where: { profile: { userId: { in: createdUserIds } } } }).catch(() => {});
      await db.resume.deleteMany({ where: { profile: { userId: { in: createdUserIds } } } }).catch(() => {});
      await db.profile.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
    if (createdJobIds.length > 0) {
      await db.job.deleteMany({ where: { id: { in: createdJobIds } } }).catch(() => {});
    }
    if (createdCompanyIds.length > 0) {
      await db.company.deleteMany({ where: { id: { in: createdCompanyIds } } }).catch(() => {});
    }
    await db.$disconnect().catch(() => {});
  }

  console.log(`\n======================================================================`);
  console.log(`Phase 3 Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log(`======================================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runPhase3Tests().catch((err) => {
  console.error('Fatal error in Phase 3 suite:', err);
  process.exit(1);
});
