import assert from 'node:assert/strict';
import { db } from '../db/client';
import { JobSearchService } from '../services/jobSearchService';
import { JobMatchingService } from '../services/jobMatchingService';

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
    dbUrl.includes('test_jobs_page_phase1'),
    `Refusing to run unless TEST_DATABASE_URL targets isolated test_jobs_page_phase1 (got: ${dbUrl})`
  );

  console.log('\n🧪 Starting Jobs Page Phase 1 Verification Suite...\n');

  const now = Date.now();
  const daysAgo = (d: number) => new Date(now - d * 24 * 60 * 60 * 1000);

  try {
    const tiers = ['Internship', 'Fresher', 'Trainee', 'Entry-level', 'Junior', 'Associate', 'Mid-level', 'Senior'];
    for (let i = 0; i < tiers.length; i++) {
      await db.job.create({
        data: {
          title: i === 0 ? 'Cloud Infrastructure Engineer' : `Platform Engineer ${tiers[i]}`,
          company: i === 0 ? 'Acme India Cloud' : 'Contunity Tech',
          location: i === 1 ? 'Hyderabad, Telangana, India' : 'Bengaluru, Karnataka, India',
          city: i === 1 ? 'Hyderabad' : 'Bengaluru',
          state: i === 1 ? 'Telangana' : 'Karnataka',
          country: 'India',
          workMode: i === 2 ? 'Remote' : 'Hybrid',
          isRemoteIndia: i === 2,
          employmentType: i === 0 ? 'Internship' : 'Full-time',
          experienceLevel: tiers[i],
          skills: i === 0 ? ['TypeScript', 'AWS', 'Kubernetes'] : ['Linux', 'Docker'],
          careerDirection: 'cloud-engineer',
          primaryCategory: 'cloud-computing',
          primarySpecialization: 'cloud-infrastructure',
          classificationOutcome: 'AUTO_CLASSIFIED',
          confidence: 0.9,
          description: 'Verified India job listing for Phase 1 UX tests',
          status: 'PUBLISHED',
          source: 'DIRECT',
          publishedAt: daysAgo(i + 1),
        },
      });
    }

    // 1. All Jobs with no filters & Most Recent sorting (publishedAt desc)
    const allRes = await JobSearchService.searchJobs({ sort: 'newest', page: 1, limit: 20 });
    check(allRes.total === 8 && allRes.items.length === 8, `All Jobs returns all 8 eligible jobs (got ${allRes.total})`);
    check(
      allRes.items[0].title === 'Cloud Infrastructure Engineer' && allRes.items[1].title === 'Platform Engineer Fresher',
      'Most Recent sorting orders by original publishedAt descending'
    );

    // 2. Search by title, case-insensitive skill, and company
    const byTitle = await JobSearchService.searchJobs({ q: 'Cloud Infrastructure' });
    const bySkill = await JobSearchService.searchJobs({ q: 'typescript' });
    const byCompany = await JobSearchService.searchJobs({ q: 'Acme India Cloud' });
    check(byTitle.total === 1 && bySkill.total === 1 && byCompany.total === 1, 'Search matches title, case-insensitive skill, and company');

    // 3. Location filtering (city, state, Remote India)
    const byCity = await JobSearchService.searchJobs({ location: 'Hyderabad' });
    const byState = await JobSearchService.searchJobs({ location: 'Karnataka' });
    const byRemote = await JobSearchService.searchJobs({ location: 'Remote' });
    check(byCity.total === 1 && byState.total === 7 && byRemote.total === 1, `Location filters city (${byCity.total}), state (${byState.total}), and Remote (${byRemote.total})`);

    // 4. Career Direction, Category/Specialization, and all 8 Experience levels
    const byDirection = await JobSearchService.searchJobs({ careerDirection: 'Cloud Engineer' });
    const byTaxonomy = await JobSearchService.searchJobs({ category: 'cloud-computing', specialization: 'cloud-infrastructure' });
    const byAllExp = await JobSearchService.searchJobs({ experienceLevel: tiers });
    check(byDirection.total === 8 && byTaxonomy.total === 8 && byAllExp.total === 8, 'Career Direction, Category+Specialization, and all 8 Experience tiers filter accurately');

    // 5. Combined filters + genuine empty result + clearing filters
    const combinedEmpty = await JobSearchService.searchJobs({ q: 'NonExistentSkillXYZ', location: 'Bengaluru', experienceLevel: ['Senior'] });
    const clearedRes = await JobSearchService.searchJobs({ page: 1, limit: 20 });
    check(combinedEmpty.total === 0 && clearedRes.total === 8, 'Combined no-match returns 0 and clearing filters restores all 8');

    // 6. Pagination does not lose or duplicate results
    const page1 = await JobSearchService.searchJobs({ page: 1, limit: 5 });
    const page2 = await JobSearchService.searchJobs({ page: 2, limit: 5 });
    const ids = new Set([...page1.items.map((i) => i.id), ...page2.items.map((i) => i.id)]);
    check(page1.items.length === 5 && page2.items.length === 3 && ids.size === 8, 'Pagination splits 8 items into 5 + 3 without duplicates');

    // 7. For You without profile (fallback) & with profile
    const recAnon = await JobMatchingService.getRecommendedJobs(null, 3);
    check(recAnon.length === 3, `For You fallback returns 3 jobs without profile (got ${recAnon.length})`);

    const user = await db.user.create({
      data: { email: `p1ux_${now}@example.com`, name: 'UX Test', role: 'CANDIDATE', status: 'ACTIVE' },
    });
    const skill = await db.skill.upsert({
      where: { name: 'TypeScript' },
      update: {},
      create: { name: 'TypeScript', category: 'Programming' },
    });
    const profile = await db.profile.create({
      data: {
        userId: user.id,
        careerGoal: { create: { targetRole: 'Cloud Infrastructure Engineer', careerField: 'Cloud' } },
        userSkills: { create: [{ skillId: skill.id, level: 'INTERMEDIATE', source: 'USER' }] },
      },
    });
    const recAuth = await JobMatchingService.getRecommendedJobs(user.id, 3);
    check(recAuth.length >= 1 && recAuth[0].title === 'Cloud Infrastructure Engineer', 'For You ranks matching profile job first');
    void profile;

    console.log(`\n📊 Jobs Page Phase 1 Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$runCommandRaw({ dropDatabase: 1 }).catch(() => {});
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('Jobs Page Phase 1 test error:', err);
  process.exit(1);
});
