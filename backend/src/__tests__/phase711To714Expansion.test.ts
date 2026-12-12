import assert from 'node:assert';

process.env.DEPLOYMENT_ENV = 'development';
process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';

import {
  AdzunaQuotaManager,
  ALL_ADZUNA_SEARCH_KEYWORDS,
  ADZUNA_CAREER_DIRECTION_KEYWORDS,
} from '../services/jobs/adapters/adzunaAdapter';
import {
  VERIFIED_EMPLOYERS_REGISTRY,
  getScheduledAdzunaTargets,
} from '../services/jobs/employerRegistry';

console.log('🧪 Starting Phase 7.11–7.14 Expansion & Quota Rotation Tests...\n');

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ PASSED: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    Error: ${err.message}`);
    process.exit(1);
  }
}

test('1. Adzuna broad tech targets preserve all 10 legacy directions and expand across broad tech', () => {
  for (const legacySlug of Object.keys(ADZUNA_CAREER_DIRECTION_KEYWORDS)) {
    assert.ok(ALL_ADZUNA_SEARCH_KEYWORDS[legacySlug], `Missing legacy slug ${legacySlug}`);
  }
  assert.ok(Object.keys(ALL_ADZUNA_SEARCH_KEYWORDS).length >= 50, 'Expected >= 50 broad tech targets');
  const scheduled = getScheduledAdzunaTargets();
  assert.strictEqual(scheduled.length, Object.keys(ALL_ADZUNA_SEARCH_KEYWORDS).length);
});

test('2. Quota-aware rotation reserves retry headroom and prioritizes least-recently-fetched categories', () => {
  const slugs = ['react-developer', 'python-developer', 'data-engineer', 'ai-engineer', 'sdet'];
  const history = {
    'react-developer': { lastFetchedAt: '2026-12-12T04:00:00.000Z' },
    'python-developer': { lastFetchedAt: '2026-12-12T01:00:00.000Z' },
    'data-engineer': { lastFetchedAt: null },
  };
  const selected = AdzunaQuotaManager.selectRotatedTargets(slugs, 8, history, {
    maxPerRun: 10,
    reserveForRetries: 4,
  });
  // 8 remaining - 4 reserved = 4 allowed
  assert.strictEqual(selected.length, 4);
  // Never-fetched ('ai-engineer', 'data-engineer', 'sdet') come before fetched ones, then 'python-developer' (01:00) before 'react-developer' (04:00)
  assert.ok(!selected.includes('react-developer'), 'Most recently fetched category should be rotated out');
});

test('3. Employer registry deactivated 404 thoughtworks board and enabled verified Greenhouse boards', () => {
  const tw = VERIFIED_EMPLOYERS_REGISTRY.find((e) => e.id === 'thoughtworks');
  assert.ok(tw && tw.isActive === false, 'thoughtworks must be inactive after 404 verification');

  for (const verifiedId of ['razorpay', 'inmobi', 'cred', 'meesho', 'mongodb', 'stripe', 'databricks', 'rubrik', 'gitlab', 'groww']) {
    const emp = VERIFIED_EMPLOYERS_REGISTRY.find((e) => e.id === verifiedId);
    assert.ok(emp && emp.isActive === true, `Verified employer ${verifiedId} must be active`);
  }
});

console.log(`\n========================================`);
console.log(`Phase 7.11–7.14 Expansion Tests: ${passed} Passed, 0 Failed`);
console.log(`========================================\n`);
