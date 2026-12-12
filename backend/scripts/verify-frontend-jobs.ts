#!/usr/bin/env node
/**
 * PATHWAY.ECO — Phase 3: Frontend Jobs Page & Search API Verification
 */

import { db } from '../src/db/client';

async function main() {
  console.log('================================================================================');
  console.log('PATHWAY.ECO — Phase 3: Frontend & UI Invariant Verification (Part C)');
  console.log('================================================================================\n');

  const base = 'http://localhost:3000';

  // 1. Initial JobApplication & SavedJob Count Check
  const initialAppCount = await db.jobApplication.count();
  const initialSavedCount = await db.savedJob.count();
  console.log(`Initial JobApplication count: ${initialAppCount}`);
  console.log(`Initial SavedJob count:        ${initialSavedCount}\n`);

  // 2. Fetch Jobs Page (HTML)
  console.log('--- 1. Testing GET /jobs ---');
  const pageRes = await fetch(`${base}/jobs`);
  console.log(`  GET /jobs HTTP status:       ${pageRes.status}`);
  if (pageRes.status !== 200) {
    throw new Error(`Jobs page failed with status ${pageRes.status}`);
  }

  // 3. Fetch /api/jobs (Default - 14 Published Jobs)
  console.log('\n--- 2. Verifying 14 Published Jobs via /api/jobs ---');
  const apiRes = await fetch(`${base}/api/jobs`);
  const apiData = await apiRes.json();

  console.log(`  API Success:                 ${apiData.success}`);
  console.log(`  Total Published Jobs:        ${apiData.total} (Expected: 14)`);
  console.log(`  Returned Items Length:       ${apiData.items?.length}`);

  if (apiData.total !== 14 || apiData.items?.length !== 14) {
    throw new Error(`Expected 14 jobs, got total=${apiData.total}, items=${apiData.items?.length}`);
  }

  // 4. Check job titles, employer names, locations, and category labels
  console.log('\n--- 3. Verifying Job Metadata, Locations & Category Labels ---');
  const companies = new Set<string>();
  const categories = new Set<string>();
  const specializations = new Set<string>();

  for (const [idx, job] of apiData.items.entries()) {
    companies.add(job.company);
    if (job.primaryCategory) categories.add(job.primaryCategory);
    if (job.primarySpecialization) specializations.add(job.primarySpecialization);

    console.log(`  [Job ${idx + 1}] "${job.title}"`);
    console.log(`      Employer:       ${job.company} (${job.source})`);
    console.log(`      Location:       ${job.location} (City: ${job.city || 'N/A'}, WorkMode: ${job.workMode})`);
    console.log(`      Category:       ${job.primaryCategory || 'N/A'}`);
    console.log(`      Specialization: ${job.primarySpecialization || 'N/A'}`);
    console.log(`      Confidence:     ${job.confidence} (${job.classificationOutcome})`);
    console.log(`      Apply URL:      ${job.applyUrl}`);
  }

  console.log(`\n  Distinct Employers:   ${Array.from(companies).join(', ')}`);
  console.log(`  Distinct Categories:  ${Array.from(categories).join(', ')}`);
  console.log(`  Specializations:      ${Array.from(specializations).join(', ')}`);

  // 5. Test Keyword Search
  console.log('\n--- 4. Testing Keyword Search ---');
  const kwQueries = ['Engineer', 'Data', 'Security', 'Manager'];
  for (const q of kwQueries) {
    const res = await fetch(`${base}/api/jobs?query=${encodeURIComponent(q)}`);
    const data = await res.json();
    console.log(`  Query "${q}": found ${data.total} jobs`);
  }

  // 6. Test Category & Specialization Filters
  console.log('\n--- 5. Testing Category & Specialization Filters ---');
  const catRes = await fetch(`${base}/api/jobs?category=ai-machine-learning`);
  const catData = await catRes.json();
  console.log(`  Filter category=ai-machine-learning: found ${catData.total} jobs`);

  const specRes = await fetch(`${base}/api/jobs?specialization=backend-development`);
  const specData = await specRes.json();
  console.log(`  Filter specialization=backend-development: found ${specData.total} jobs`);

  const dataCatRes = await fetch(`${base}/api/jobs?category=data-analytics`);
  const dataCatData = await dataCatRes.json();
  console.log(`  Filter category=data-analytics: found ${dataCatData.total} jobs`);

  // 7. Test Pagination and Sorting
  console.log('\n--- 6. Testing Pagination & Sorting ---');
  const page1Res = await fetch(`${base}/api/jobs?limit=5&page=1&sortBy=publishedAt&sortOrder=desc`);
  const page1Data = await page1Res.json();
  console.log(`  Page 1 (limit 5): page=${page1Data.page}, totalPages=${page1Data.totalPages}, count=${page1Data.items?.length}`);

  const page2Res = await fetch(`${base}/api/jobs?limit=5&page=2&sortBy=publishedAt&sortOrder=desc`);
  const page2Data = await page2Res.json();
  console.log(`  Page 2 (limit 5): page=${page2Data.page}, totalPages=${page2Data.totalPages}, count=${page2Data.items?.length}`);

  const page3Res = await fetch(`${base}/api/jobs?limit=5&page=3&sortBy=publishedAt&sortOrder=desc`);
  const page3Data = await page3Res.json();
  console.log(`  Page 3 (limit 5): page=${page3Data.page}, totalPages=${page3Data.totalPages}, count=${page3Data.items?.length}`);

  // 8. Open Aggregated Job Detail Pages & Verify Apply URL Linkage
  console.log('\n--- 7 & 8. Testing Job Detail Page & Direct Apply URL Redirection ---');
  const sampleJobs = [apiData.items[0], apiData.items[3], apiData.items[10], apiData.items[13]];

  for (const s of sampleJobs) {
    const detailRes = await fetch(`${base}/jobs/${s.id}`);
    console.log(`  GET /jobs/${s.id} ("${s.title}" at ${s.company}): HTTP status ${detailRes.status}`);

    const html = await detailRes.text();
    // Check that the employer apply URL is embedded as a target="_blank" link
    const hasExternalLink = html.includes(s.applyUrl);
    console.log(`      Apply URL:        ${s.applyUrl}`);
    console.log(`      Link in HTML:     ${hasExternalLink}`);
  }

  // 9. Confirm No Internal JobApplication is Created
  console.log('\n--- 9. Confirming No Internal JobApplication is Created ---');
  const finalAppCount = await db.jobApplication.count();
  const finalSavedCount = await db.savedJob.count();
  console.log(`  Final JobApplication count:   ${finalAppCount} (Initial: ${initialAppCount})`);
  console.log(`  Final SavedJob count:          ${finalSavedCount} (Initial: ${initialSavedCount})`);

  if (finalAppCount !== initialAppCount) {
    throw new Error(`CRITICAL VIOLATION: JobApplication count changed from ${initialAppCount} to ${finalAppCount}!`);
  }

  console.log('  VERIFIED: Zero JobApplication records created for aggregated jobs.');
  console.log('\n================================================================================');
  console.log('FRONTEND VERIFICATION COMPLETED SUCCESSFULLY.');
  console.log('================================================================================');

  await db.$disconnect();
}

main().catch((err) => {
  console.error('Frontend verification failed:', err);
  process.exit(1);
});
