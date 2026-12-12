import assert from 'node:assert/strict';
import { db } from '../db/client';
import { JobSearchService } from '../services/jobSearchService';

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
    dbUrl.includes('test_pathway_jobs_p51_pagination'),
    `Refusing to run unless TEST_DATABASE_URL/DATABASE_URL targets isolated test_pathway_jobs_p51_pagination (got: ${dbUrl})`
  );

  console.log('\n🧪 Starting Phase 5.1 Pagination Scale Test (>200 and >1,000 records)...\n');

  const now = Date.now();
  const totalCount = 1050;
  const tag = `p51scale_${now}`;
  const payload = Array.from({ length: totalCount }, (_, i) => ({
    title: `Systems Engineer ${tag} #${i}`,
    company: 'Contunity Scale Test',
    location: 'Bengaluru, India',
    workMode: 'Hybrid',
    employmentType: 'Full-time',
    experienceLevel: 'Mid Level',
    description: 'Isolated pagination scale test beyond 200 and 1000 records',
    skills: ['TypeScript'],
    status: 'PUBLISHED' as const,
    source: 'DIRECT',
    publishedAt: new Date(now - i * 1000),
  }));

  try {
    await db.job.createMany({ data: payload });

    const p1 = await JobSearchService.searchJobs({ q: tag, sort: 'relevance', page: 1, limit: 20 });
    check(
      p1.total === 1050 && p1.totalPages === 53 && p1.items.length === 20,
      `Relevance page 1 returns 20 items (total=${p1.total}, totalPages=${p1.totalPages})`
    );

    const p11 = await JobSearchService.searchJobs({ q: tag, sort: 'relevance', page: 11, limit: 20 });
    check(
      p11.total === 1050 && p11.totalPages === 53 && p11.items.length === 20,
      `Relevance page 11 (beyond 200) returns 20 items (got ${p11.items.length})`
    );

    const p51 = await JobSearchService.searchJobs({ q: tag, sort: 'relevance', page: 51, limit: 20 });
    check(
      p51.total === 1050 && p51.totalPages === 53 && p51.items.length === 20,
      `Relevance page 51 (beyond 1,000) returns 20 items (got ${p51.items.length})`
    );

    const p53 = await JobSearchService.searchJobs({ q: tag, sort: 'relevance', page: 53, limit: 20 });
    check(
      p53.total === 1050 && p53.totalPages === 53 && p53.items.length === 10,
      `Relevance page 53 (tail beyond 1,040) returns 10 items (got ${p53.items.length})`
    );

    const p54 = await JobSearchService.searchJobs({ q: tag, sort: 'relevance', page: 54, limit: 20 });
    check(
      p54.total === 1050 && p54.totalPages === 53 && p54.items.length === 0,
      `Relevance page 54 (past end) returns 0 items (got ${p54.items.length})`
    );

    const newest51 = await JobSearchService.searchJobs({ q: tag, sort: 'newest', page: 51, limit: 20 });
    check(
      newest51.total === 1050 && newest51.items.length === 20,
      `Newest page 51 (beyond 1,000) returns 20 items (got ${newest51.items.length})`
    );

    console.log(`\n📊 Pagination Scale Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.job.deleteMany({ where: { title: { contains: tag } } });
    await db.$runCommandRaw({ dropDatabase: 1 }).catch(() => {});
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('Pagination scale test error:', err);
  process.exit(1);
});
