#!/usr/bin/env node
/**
 * PATHWAY.ECO — Phase 3: Search & Filter Diagnostic Script
 *
 * Strictly READ-ONLY. Runs comprehensive diagnostics on:
 * 1. Keyword search (q vs query, valid keywords, nonexistent keywords)
 * 2. Category and specialization filters (DB direct counts vs API totals)
 * 3. Combined filters (intersection verification)
 */

import { db } from '../src/db/client';

async function main() {
  console.log('================================================================================');
  console.log('PATHWAY.ECO — Search & Filter Diagnostic');
  console.log('================================================================================\n');

  const base = 'http://localhost:3000';

  // ==============================================================================
  // 1. KEYWORD SEARCH VERIFICATION
  // ==============================================================================
  console.log('--- 1. Keyword Search Verification ---');

  const testKeywords = ['Engineer', 'Data', 'Security', 'Manager', 'NONEXISTENT_KEYWORD_XYZ_999'];

  // Test both with ?q= (the actual schema parameter) and ?query= (the mismatched parameter)
  console.log('\n[A] Testing with correct parameter "?q=<term>":');
  for (const kw of testKeywords) {
    const url = `${base}/api/jobs?q=${encodeURIComponent(kw)}`;
    const res = await fetch(url);
    const data = await res.json();
    console.log(`\n  URL: ${url}`);
    console.log(`  HTTP Status:     ${res.status}`);
    console.log(`  Returned Total:  ${data.total}`);
    console.log(`  Items Count:     ${data.items?.length || 0}`);
    const titles = (data.items || []).map((j: any) => `"${j.title}" (${j.company})`);
    console.log(`  Returned Titles: ${titles.length > 0 ? titles.join(', ') : 'None'}`);
  }

  console.log('\n[B] Testing with mismatched parameter "?query=<term>" (to demonstrate root cause):');
  for (const kw of testKeywords) {
    const url = `${base}/api/jobs?query=${encodeURIComponent(kw)}`;
    const res = await fetch(url);
    const data = await res.json();
    console.log(`\n  URL: ${url}`);
    console.log(`  HTTP Status:     ${res.status}`);
    console.log(`  Returned Total:  ${data.total}`);
    console.log(`  Items Count:     ${data.items?.length || 0}`);
  }

  // ==============================================================================
  // 2. CATEGORY AND SPECIALIZATION FILTERS: DB vs API COMPARISON
  // ==============================================================================
  console.log('\n================================================================================');
  console.log('--- 2. Category & Specialization Filter Diagnostics ---');
  console.log('================================================================================');

  // Fetch all 14 published jobs directly from MongoDB
  const publishedJobs = await db.job.findMany({
    where: { status: 'PUBLISHED' },
    select: {
      id: true,
      title: true,
      company: true,
      primaryCategory: true,
      primarySpecialization: true,
      confidence: true,
      classificationOutcome: true,
    },
  });

  console.log(`Total Published Records in MongoDB: ${publishedJobs.length}\n`);

  // Distinct Categories represented
  const categoriesInDb = Array.from(
    new Set(publishedJobs.map((j) => j.primaryCategory).filter(Boolean))
  ) as string[];

  console.log('--- CATEGORY DIAGNOSTICS ---');
  console.log(`Distinct Categories in DB (${categoriesInDb.length}): ${categoriesInDb.join(', ')}\n`);

  for (const cat of categoriesInDb) {
    // DB Direct Count (all published in this category)
    const dbTotal = publishedJobs.filter((j) => j.primaryCategory === cat);
    const dbAuto = dbTotal.filter((j) => j.classificationOutcome === 'AUTO_CLASSIFIED');
    const dbReview = dbTotal.filter((j) => j.classificationOutcome === 'NEEDS_HUMAN_REVIEW');

    // Call API with ?category=<cat>
    const url = `${base}/api/jobs?category=${encodeURIComponent(cat)}`;
    const res = await fetch(url);
    const apiData = await res.json();

    console.log(`▶ Category: "${cat}"`);
    console.log(`  DB Total Published:              ${dbTotal.length}`);
    console.log(`    - DB AUTO_CLASSIFIED:          ${dbAuto.length}`);
    console.log(`    - DB NEEDS_HUMAN_REVIEW:       ${dbReview.length}`);
    console.log(`  API Request URL:                 ${url}`);
    console.log(`  API HTTP Status:                 ${res.status}`);
    console.log(`  API Returned Total:              ${apiData.total}`);
    console.log(`  Count Match (API == DB Total):   ${apiData.total === dbTotal.length ? 'YES' : 'NO (MISMATCH)'}`);
    console.log(`  Count Match (API == DB Auto):    ${apiData.total === dbAuto.length ? 'YES (matches AUTO_CLASSIFIED gating)' : 'NO'}`);

    console.log('  DB Records:');
    for (const j of dbTotal) {
      console.log(`    • ID: ${j.id} | "${j.title}" (${j.company}) | Outcome: ${j.classificationOutcome} | Conf: ${j.confidence}`);
    }

    console.log('  API Returned Records:');
    for (const j of apiData.items || []) {
      console.log(`    • ID: ${j.id} | "${j.title}" (${j.company}) | Outcome: ${j.classificationOutcome} | Conf: ${j.confidence}`);
    }
    console.log('');
  }

  // Distinct Specializations represented
  const specializationsInDb = Array.from(
    new Set(publishedJobs.map((j) => j.primarySpecialization).filter(Boolean))
  ) as string[];

  console.log('--- SPECIALIZATION DIAGNOSTICS ---');
  console.log(`Distinct Specializations in DB (${specializationsInDb.length}): ${specializationsInDb.join(', ')}\n`);

  for (const spec of specializationsInDb) {
    const dbTotal = publishedJobs.filter((j) => j.primarySpecialization === spec);
    const dbAuto = dbTotal.filter((j) => j.classificationOutcome === 'AUTO_CLASSIFIED');
    const dbReview = dbTotal.filter((j) => j.classificationOutcome === 'NEEDS_HUMAN_REVIEW');

    const url = `${base}/api/jobs?specialization=${encodeURIComponent(spec)}`;
    const res = await fetch(url);
    const apiData = await res.json();

    console.log(`▶ Specialization: "${spec}"`);
    console.log(`  DB Total Published:              ${dbTotal.length}`);
    console.log(`    - DB AUTO_CLASSIFIED:          ${dbAuto.length}`);
    console.log(`    - DB NEEDS_HUMAN_REVIEW:       ${dbReview.length}`);
    console.log(`  API Request URL:                 ${url}`);
    console.log(`  API HTTP Status:                 ${res.status}`);
    console.log(`  API Returned Total:              ${apiData.total}`);
    console.log(`  Count Match (API == DB Total):   ${apiData.total === dbTotal.length ? 'YES' : 'NO (MISMATCH)'}`);
    console.log(`  Count Match (API == DB Auto):    ${apiData.total === dbAuto.length ? 'YES (matches AUTO_CLASSIFIED gating)' : 'NO'}`);
    console.log('');
  }

  // ==============================================================================
  // 3. COMBINED FILTERS
  // ==============================================================================
  console.log('================================================================================');
  console.log('--- 3. Combined Filter Diagnostics ---');
  console.log('================================================================================');

  // Test 3.1: Keyword + Category
  {
    const url = `${base}/api/jobs?q=Engineer&category=data-analytics`;
    const res = await fetch(url);
    const data = await res.json();
    console.log('\n[3.1] Keyword + Category:');
    console.log(`  URL:             ${url}`);
    console.log(`  HTTP Status:     ${res.status}`);
    console.log(`  Returned Total:  ${data.total}`);
    for (const j of data.items || []) {
      console.log(`    • "${j.title}" (${j.company}) | Category: ${j.primaryCategory} | Outcome: ${j.classificationOutcome}`);
    }
  }

  // Test 3.2: Category + Specialization
  {
    const url = `${base}/api/jobs?category=data-analytics&specialization=data-engineering`;
    const res = await fetch(url);
    const data = await res.json();
    console.log('\n[3.2] Category + Specialization:');
    console.log(`  URL:             ${url}`);
    console.log(`  HTTP Status:     ${res.status}`);
    console.log(`  Returned Total:  ${data.total}`);
    for (const j of data.items || []) {
      console.log(`    • "${j.title}" (${j.company}) | Spec: ${j.primarySpecialization} | Outcome: ${j.classificationOutcome}`);
    }
  }

  // Test 3.3: Category + Pagination
  {
    const url = `${base}/api/jobs?category=data-analytics&limit=1&page=1`;
    const res = await fetch(url);
    const data = await res.json();
    console.log('\n[3.3] Category + Pagination:');
    console.log(`  URL:             ${url}`);
    console.log(`  HTTP Status:     ${res.status}`);
    console.log(`  Returned Total:  ${data.total}`);
    console.log(`  Page:            ${data.page}, TotalPages: ${data.totalPages}, Items: ${data.items?.length}`);
  }

  // Test 3.4: Keyword + Sorting
  {
    const urlDesc = `${base}/api/jobs?q=Engineer&sort=newest`;
    const resDesc = await fetch(urlDesc);
    const dataDesc = await resDesc.json();

    console.log('\n[3.4] Keyword + Sorting (sort=newest):');
    console.log(`  URL:             ${urlDesc}`);
    console.log(`  HTTP Status:     ${resDesc.status}`);
    console.log(`  Returned Total:  ${dataDesc.total}`);
    for (const j of (dataDesc.items || []).slice(0, 3)) {
      console.log(`    • "${j.title}" (${j.company}) | Published: ${j.postedAt}`);
    }
  }

  // Test 3.5: Legacy UI careerDirection Filter Check
  {
    console.log('\n[3.5] Legacy UI filter parameter (careerDirection):');
    const url = `${base}/api/jobs?careerDirection=Cloud%20Engineer`;
    const res = await fetch(url);
    const data = await res.json();
    console.log(`  URL:             ${url}`);
    console.log(`  HTTP Status:     ${res.status}`);
    console.log(`  Returned Total:  ${data.total}`);
    for (const j of data.items || []) {
      console.log(`    • "${j.title}" (${j.company}) | CareerDirection: ${j.careerDirection}`);
    }
  }

  console.log('\n================================================================================');
  console.log('DIAGNOSTICS COMPLETED.');
  console.log('================================================================================');

  await db.$disconnect();
}

main().catch((err) => {
  console.error('Fatal diagnostic error:', err);
  process.exit(1);
});
