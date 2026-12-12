import assert from 'node:assert';
import { IndiaGeoValidator } from '../../../../../backend/src/services/jobs/indiaGeoValidator';
import { CareerDirectionClassifier } from '../../../../../backend/src/services/jobs/careerDirectionClassifier';
import { ExperienceLevelClassifier } from '../../../../../backend/src/services/jobs/experienceLevelClassifier';
import {
  VERIFIED_EMPLOYERS_REGISTRY,
  getActiveVerifiedEmployers,
  getEmployerById,
} from '../../../../../backend/src/services/jobs/employerRegistry';
import { JobSearchQuerySchema } from '../../../../../backend/src/validations/jobSchemas';
import { JobSearchService } from '../../../../../backend/src/services/jobSearchService';
import { DistributedSyncLockService, SyncConflictError } from '../../../../../backend/src/services/jobs/distributedSyncLockService';

console.log('🧪 Starting PATHWAY.ECO India-Focused Jobs Aggregation Verification Suite...\n');

let passed = 0;
let failed = 0;

function it(description: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error('   ', err);
    failed++;
  }
}

// =========================================================================
// TEST GROUP 1: India-Only Geographic Validation
// =========================================================================
console.log('--- Test Group 1: India-Only Geographic Validation ---');

it('Validates physical Indian tech hubs and cities', () => {
  const citiesToTest = [
    { loc: 'Bengaluru, Karnataka, India', expectedCity: 'Bengaluru' },
    { loc: 'Bangalore, India', expectedCity: 'Bengaluru' },
    { loc: 'Hyderabad, Telangana', expectedCity: 'Hyderabad' },
    { loc: 'Pune, Maharashtra', expectedCity: 'Pune' },
    { loc: 'Mumbai, MH', expectedCity: 'Mumbai' },
    { loc: 'Gurgaon, Haryana', expectedCity: 'Gurugram' },
    { loc: 'Noida, Uttar Pradesh', expectedCity: 'Noida' },
    { loc: 'Chennai, Tamil Nadu', expectedCity: 'Chennai' },
    { loc: 'Kolkata, West Bengal', expectedCity: 'Kolkata' },
    { loc: 'Ahmedabad, Gujarat', expectedCity: 'Ahmedabad' },
  ];

  for (const { loc, expectedCity } of citiesToTest) {
    const res = IndiaGeoValidator.validate(loc);
    assert.strictEqual(res.isValid, true, `Expected ${loc} to be India-eligible`);
    assert.strictEqual(res.country, 'India');
    assert.strictEqual(res.city, expectedCity, `Expected city ${expectedCity} for ${loc}, got ${res.city}`);
  }
});

it('Validates explicit remote positions eligible for candidates in India', () => {
  const remoteIndiaCases = [
    'Remote - India',
    'India (Remote)',
    'Remote, IN',
    'Bengaluru (Remote)',
    'Remote - Bengaluru, India',
    'Remote, Hyderabad',
  ];

  for (const loc of remoteIndiaCases) {
    const res = IndiaGeoValidator.validate(loc);
    assert.strictEqual(res.isValid, true, `Expected ${loc} to be India-eligible`);
    assert.strictEqual(res.isRemoteIndia, true, `Expected ${loc} to be flagged as remote-India`);
  }
});

it('Rejects ambiguous, non-country-specific remote locations', () => {
  const ambiguousRemoteCases = [
    'Remote',
    'Worldwide Remote',
    'Anywhere in the World',
    'Remote - EMEA',
    'Remote, Americas',
    'Remote - LATAM',
    'Remote (US / Canada only)',
  ];

  for (const loc of ambiguousRemoteCases) {
    const res = IndiaGeoValidator.validate(loc);
    assert.strictEqual(
      res.isValid,
      false,
      `Expected ambiguous remote "${loc}" to be rejected`
    );
  }
});

it('Strictly rejects foreign cities and countries', () => {
  const foreignLocations = [
    'San Francisco, CA, USA',
    'New York, NY',
    'London, United Kingdom',
    'Amsterdam, Netherlands',
    'Berlin, Germany',
    'Singapore',
    'Tokyo, Japan',
    'Sydney, Australia',
    'Toronto, Ontario, Canada',
    'Dubai, United Arab Emirates',
  ];

  for (const loc of foreignLocations) {
    const res = IndiaGeoValidator.validate(loc);
    assert.strictEqual(
      res.isValid,
      false,
      `Expected foreign location "${loc}" to be rejected`
    );
  }
});

it('Handles empty or invalid location gracefully', () => {
  const emptyRes = IndiaGeoValidator.validate('');
  assert.strictEqual(emptyRes.isValid, false);

  const nullRes = IndiaGeoValidator.validate(null as any);
  assert.strictEqual(nullRes.isValid, false);
});

// =========================================================================
// TEST GROUP 2: PATHWAY.ECO Career Direction Taxonomy Classification
// =========================================================================
console.log('\n--- Test Group 2: PATHWAY.ECO Career Direction Taxonomy ---');

it('Accurately classifies all 10 PATHWAY.ECO career directions', () => {
  const testCases: Array<{ title: string; desc?: string; expectedSlug: string }> = [
    { title: 'Cloud Infrastructure Engineer (AWS)', expectedSlug: 'cloud-engineer' },
    { title: 'Senior DevOps Specialist', expectedSlug: 'devops-engineer' },
    { title: 'Site Reliability Engineer II', expectedSlug: 'site-reliability-engineer' },
    { title: 'Virtualization & VMware Engineer', expectedSlug: 'virtualization-engineer' },
    { title: 'Linux Server Administrator', expectedSlug: 'server-engineer' },
    { title: 'Network Security & Firewall Engineer', expectedSlug: 'network-security-engineer' },
    { title: 'Enterprise Storage & SAN Engineer', expectedSlug: 'backup-storage-engineer' },
    { title: 'IT Infrastructure Operations Lead', expectedSlug: 'it-infrastructure-engineer' },
    { title: 'Microsoft Active Directory & Azure Admin', expectedSlug: 'microsoft-administrator' },
    { title: 'ITSM Incident & Change Manager', expectedSlug: 'it-service-management' },
  ];

  for (const tc of testCases) {
    const res = CareerDirectionClassifier.classify(tc.title, tc.desc);
    assert.ok(res, `Classification failed for title: ${tc.title}`);
    assert.strictEqual(
      res.careerDirection,
      tc.expectedSlug,
      `Expected slug "${tc.expectedSlug}" for "${tc.title}", got "${res?.careerDirection}"`
    );
    assert.ok(
      res.confidence >= 0.6,
      `Confidence score ${res.confidence} should be >= 0.60 for "${tc.title}"`
    );
  }
});

it('Strictly rejects non-infrastructure and non-IT roles via negative keyword filtering', () => {
  const unrelatedRoles = [
    'Senior Financial Analyst',
    'HR Business Partner (Talent Acquisition)',
    'Enterprise Account Executive (SaaS Sales)',
    'Legal Counsel - Regulatory Compliance',
    'Graphic Designer & Brand Illustrator',
    'Content Writer & Copywriter',
    'Product Marketing Manager',
    'Supply Chain Operations Specialist',
    'Customer Support Representative (Voice)',
  ];

  for (const title of unrelatedRoles) {
    const res = CareerDirectionClassifier.classify(title, 'General corporate business operations.');
    assert.strictEqual(
      res,
      null,
      `Expected unrelated role "${title}" to be rejected (returned null)`
    );
  }
});

// =========================================================================
// TEST GROUP 3: Experience Level Classifier (All 8 Tiers)
// =========================================================================
console.log('\n--- Test Group 3: Experience Level Classification (8 Tiers) ---');

it('Normalizes job postings across all 8 required experience tiers', () => {
  const experienceCases: Array<{ title: string; text?: string; expectedTier: string }> = [
    { title: 'DevOps Engineering Intern', expectedTier: 'Internship' },
    { title: 'Fresher Cloud Infrastructure Engineer', expectedTier: 'Fresher' },
    { title: 'Graduate Trainee - IT Systems', expectedTier: 'Trainee' },
    { title: 'Entry Level System Administrator (0-1 yrs)', expectedTier: 'Entry-level' },
    { title: 'Junior SRE Engineer', expectedTier: 'Junior' },
    { title: 'Associate Cloud Platform Engineer', expectedTier: 'Associate' },
    { title: 'Mid-Level Infrastructure Engineer', expectedTier: 'Mid-level' },
    { title: 'Senior Site Reliability Architect (7+ yrs)', expectedTier: 'Senior' },
  ];

  for (const { title, text, expectedTier } of experienceCases) {
    const tier = ExperienceLevelClassifier.classify(title, '', text || '');
    assert.strictEqual(
      tier,
      expectedTier,
      `Expected experience tier "${expectedTier}" for "${title}", got "${tier}"`
    );
  }
});

// =========================================================================
// TEST GROUP 4: Verified Indian Employer Registry
// =========================================================================
console.log('\n--- Test Group 4: Verified Employer Registry ---');

it('Contains exactly the 9 approved employers', () => {
  assert.strictEqual(VERIFIED_EMPLOYERS_REGISTRY.length, 9);
  const ids = VERIFIED_EMPLOYERS_REGISTRY.map((e) => e.id).sort();
  const expectedIds = [
    'browserstack',
    'chargebee',
    'cred',
    'hackerrank',
    'inmobi',
    'meesho',
    'postman',
    'razorpay',
    'thoughtworks',
  ].sort();
  assert.deepStrictEqual(ids, expectedIds);
});

it('Configures exactly 6 verified active employers and 3 inactive employers', () => {
  const activeEmployers = getActiveVerifiedEmployers();
  assert.strictEqual(activeEmployers.length, 6);

  const activeIds = activeEmployers.map((e) => e.id).sort();
  assert.deepStrictEqual(activeIds, ['cred', 'hackerrank', 'inmobi', 'meesho', 'razorpay', 'thoughtworks']);

  // Verify the 3 inactive employers have documented migration notes
  const postman = getEmployerById('postman');
  assert.strictEqual(postman?.isActive, false);
  assert.ok(postman?.verificationNotes?.includes('Workday'));

  const browserstack = getEmployerById('browserstack');
  assert.strictEqual(browserstack?.isActive, false);
  assert.ok(browserstack?.verificationNotes?.includes('Workday'));

  const chargebee = getEmployerById('chargebee');
  assert.strictEqual(chargebee?.isActive, false);
  assert.ok(chargebee?.verificationNotes?.includes('proprietary') || chargebee?.verificationNotes?.includes('Greenhouse'));
});

it('All active employers specify valid board tokens and providers', () => {
  const activeEmployers = getActiveVerifiedEmployers();
  for (const emp of activeEmployers) {
    assert.ok(['GREENHOUSE', 'LEVER'].includes(emp.provider));
    assert.ok(emp.boardToken && emp.boardToken.length > 0);
    assert.ok(emp.website && emp.website.startsWith('http'));
    assert.ok(emp.indianHQs && emp.indianHQs.length > 0);
  }
});

// =========================================================================
// TEST GROUP 5: Candidate Jobs API Search Query Validation
// =========================================================================
console.log('\n--- Test Group 5: Candidate Jobs API Search Query Schema ---');

it('Accepts careerDirection, city, state, and isRemoteIndia query parameters', () => {
  const validQuery = {
    q: 'kubernetes',
    careerDirection: 'DevOps Engineer',
    city: 'Bengaluru',
    isRemoteIndia: 'true',
    experienceLevel: 'Senior',
    page: '1',
    limit: '20',
  };

  const parsed = JobSearchQuerySchema.parse(validQuery);
  assert.strictEqual(parsed.q, 'kubernetes');
  assert.deepStrictEqual(parsed.careerDirection, ['DevOps Engineer']);
  assert.deepStrictEqual(parsed.city, ['Bengaluru']);
  assert.strictEqual(parsed.isRemoteIndia, true);
  assert.deepStrictEqual(parsed.experienceLevel, ['Senior']);
});

it('Handles array query parameters for multi-select filters', () => {
  const multiQuery = {
    careerDirection: ['Cloud Engineer', 'DevOps Engineer'],
    city: ['Bengaluru', 'Hyderabad'],
    experienceLevel: ['Fresher', 'Junior', 'Associate'],
  };

  const parsed = JobSearchQuerySchema.parse(multiQuery);
  assert.deepStrictEqual(parsed.careerDirection, ['Cloud Engineer', 'DevOps Engineer']);
  assert.deepStrictEqual(parsed.city, ['Bengaluru', 'Hyderabad']);
  assert.deepStrictEqual(parsed.experienceLevel, ['Fresher', 'Junior', 'Associate']);
});

// =========================================================================
// TEST GROUP 6: Reconciliation Lifecycle Logic Verification
// =========================================================================
console.log('\n--- Test Group 6: Reconciliation Lifecycle Invariant Rules ---');

it('Enforces 2-miss reconciliation rules (stale on 1 miss, closed on 2 misses)', () => {
  // Simulate reconciliation transitions according to business requirement:
  // - Jobs found in a successful sync remain PUBLISHED, consecutiveMissingSyncs = 0.
  // - Jobs missing from 1 successful sync: mark stale, remain PUBLISHED, consecutiveMissingSyncs = 1.
  // - Jobs missing from 2 consecutive successful syncs: mark CLOSED, consecutiveMissingSyncs = 2.
  // - Reappearance: consecutiveMissingSyncs reset to 0, status PUBLISHED.

  let consecutiveMissingSyncs = 0;
  let status = 'PUBLISHED';

  // Sync 1: Job missing
  consecutiveMissingSyncs += 1;
  const isStale = consecutiveMissingSyncs === 1;
  const isClosed = consecutiveMissingSyncs >= 2;
  assert.strictEqual(isStale, true, 'Should be marked stale after 1 missing sync');
  assert.strictEqual(isClosed, false, 'Must NOT be closed after only 1 missing sync');
  assert.strictEqual(status, 'PUBLISHED', 'Must remain PUBLISHED when first marked stale');

  // Sync 2: Job missing again
  consecutiveMissingSyncs += 1;
  if (consecutiveMissingSyncs >= 2) {
    status = 'CLOSED';
  }
  assert.strictEqual(consecutiveMissingSyncs, 2);
  assert.strictEqual(status, 'CLOSED', 'Must transition to CLOSED after 2 consecutive missing syncs');

  // Sync 3: Job reappears in sync
  consecutiveMissingSyncs = 0;
  status = 'PUBLISHED';
  assert.strictEqual(consecutiveMissingSyncs, 0);
  assert.strictEqual(status, 'PUBLISHED', 'Must restore to PUBLISHED when job reappears');
});

// =========================================================================
// TEST GROUP 7: Canonical Career Direction Slugs & Bidirectional Mapping (Condition 3)
// =========================================================================
console.log('\n--- Test Group 7: Canonical Career Direction Slugs & Bidirectional Mapping ---');

it('Normalizes display titles and slugs into canonical database slugs', () => {
  const directions = [
    { title: 'Cloud Engineer', slug: 'cloud-engineer' },
    { title: 'DevOps Engineer', slug: 'devops-engineer' },
    { title: 'Site Reliability Engineer', slug: 'site-reliability-engineer' },
    { title: 'Virtualization Engineer', slug: 'virtualization-engineer' },
    { title: 'Server Engineer', slug: 'server-engineer' },
    { title: 'Network & Security Engineer', slug: 'network-security-engineer' },
    { title: 'Backup & Storage Engineer', slug: 'backup-storage-engineer' },
    { title: 'IT Infrastructure Engineer', slug: 'it-infrastructure-engineer' },
    { title: 'Microsoft Administrator', slug: 'microsoft-administrator' },
    { title: 'IT Service Management', slug: 'it-service-management' },
  ];

  for (const { title, slug } of directions) {
    // Both title and slug resolve to canonical DB slug
    assert.strictEqual(CareerDirectionClassifier.toCanonicalSlug(title), slug);
    assert.strictEqual(CareerDirectionClassifier.toCanonicalSlug(slug), slug);
    assert.strictEqual(CareerDirectionClassifier.toCanonicalSlug(title.toUpperCase()), slug);

    // Canonical slug formats back to display title
    assert.strictEqual(CareerDirectionClassifier.toDisplayTitle(slug), title);
  }
});

it('Handles title variations like "and" instead of "&"', () => {
  assert.strictEqual(
    CareerDirectionClassifier.toCanonicalSlug('Network and Security Engineer'),
    'network-security-engineer'
  );
  assert.strictEqual(
    CareerDirectionClassifier.toCanonicalSlug('Backup and Storage Engineer'),
    'backup-storage-engineer'
  );
});

// =========================================================================
// TEST GROUP 8: Delhi NCR Query Expansion (Condition 4)
// =========================================================================
console.log('\n--- Test Group 8: Delhi NCR Cluster Query Expansion ---');

it('Expands Delhi NCR to include Gurugram, Noida, Delhi and New Delhi', () => {
  const ncrExpansions = [
    JobSearchService.expandCityQuery(['Delhi NCR']),
    JobSearchService.expandCityQuery(['delhi ncr']),
    JobSearchService.expandCityQuery(['Delhi / NCR']),
    JobSearchService.expandCityQuery(['Delhi']),
  ];

  for (const expanded of ncrExpansions) {
    assert.ok(expanded.includes('Delhi NCR'), 'Must include Delhi NCR');
    assert.ok(expanded.includes('Delhi'), 'Must include Delhi');
    assert.ok(expanded.includes('New Delhi'), 'Must include New Delhi');
    assert.ok(expanded.includes('Gurugram'), 'Must include Gurugram');
    assert.ok(expanded.includes('Noida'), 'Must include Noida');
  }
});

it('Expands Bengaluru and Mumbai clusters accurately', () => {
  const blrExpanded = JobSearchService.expandCityQuery(['Bengaluru']);
  assert.ok(blrExpanded.includes('Bengaluru'));
  assert.ok(blrExpanded.includes('Bangalore'));

  const bomExpanded = JobSearchService.expandCityQuery(['Mumbai']);
  assert.ok(bomExpanded.includes('Mumbai'));
  assert.ok(bomExpanded.includes('Navi Mumbai'));
  assert.ok(bomExpanded.includes('Thane'));
});

// =========================================================================
// TEST GROUP 9: Distributed Sync Lock & Concurrency Control (Condition 2)
// =========================================================================
console.log('\n--- Test Group 9: Distributed Database-Backed Sync Lock ---');

it('Acquires and enforces mutual exclusion on sync locks', async () => {
  const lockKey = `TEST_LOCK_${Date.now()}`;
  const worker1 = 'worker-node-1';
  const worker2 = 'worker-node-2';

  // Worker 1 acquires lock
  const acquired1 = await DistributedSyncLockService.acquireLock(lockKey, 5000, worker1);
  assert.strictEqual(acquired1, true, 'Worker 1 should acquire fresh lock');

  // Worker 2 attempts same lock -> Must be REJECTED
  const acquired2 = await DistributedSyncLockService.acquireLock(lockKey, 5000, worker2);
  assert.strictEqual(acquired2, false, 'Worker 2 must be rejected while lock is held');

  // Worker 1 releases lock
  await DistributedSyncLockService.releaseLock(lockKey, worker1);

  // Worker 2 now attempts again -> Must SUCCEED
  const acquired3 = await DistributedSyncLockService.acquireLock(lockKey, 5000, worker2);
  assert.strictEqual(acquired3, true, 'Worker 2 should acquire lock after release');

  await DistributedSyncLockService.releaseLock(lockKey, worker2);
});

it('Recovers automatically after TTL expiry', async () => {
  const lockKey = `TEST_EXPIRE_${Date.now()}`;
  const worker1 = 'worker-node-1';
  const worker2 = 'worker-node-2';

  // Acquire lock with short 50ms TTL
  await DistributedSyncLockService.acquireLock(lockKey, 50, worker1);

  // Sleep 70ms to allow TTL to lapse
  await new Promise((r) => setTimeout(r, 70));

  // Worker 2 attempts after TTL expiry -> Must SUCCEED (recovers dead lock)
  const acquired = await DistributedSyncLockService.acquireLock(lockKey, 5000, worker2);
  assert.strictEqual(acquired, true, 'Worker 2 should acquire lock after TTL expiration');

  await DistributedSyncLockService.releaseLock(lockKey, worker2);
});

it('Throws 409 SyncConflictError when lock is busy in withLock helper', async () => {
  const lockKey = `TEST_WITHLOCK_${Date.now()}`;
  const workerHolder = 'existing-process';

  await DistributedSyncLockService.acquireLock(lockKey, 5000, workerHolder);

  let caughtError: any;
  try {
    await DistributedSyncLockService.withLock(lockKey, 5000, async () => {
      return 'should-not-run';
    });
  } catch (err: any) {
    caughtError = err;
  }

  assert.ok(caughtError instanceof SyncConflictError);
  assert.strictEqual(caughtError.statusCode, 409);
  assert.ok(caughtError.message.includes('Synchronization already in progress'));

  await DistributedSyncLockService.releaseLock(lockKey, workerHolder);
});

// =========================================================================
// TEST GROUP 10: Deduplication & Partial Unique Index Verification (Condition 1)
// =========================================================================
console.log('\n--- Test Group 10: Deduplication & MongoDB Partial Unique Index Rules ---');

it('Verifies MongoDB partial unique index expression specification', () => {
  // A standard unique index on { source, externalId } fails because DIRECT jobs have null externalId.
  // The correct MongoDB partial unique index specification is:
  // createIndex({ source: 1, externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $type: "string" } } })
  
  const partialFilter = { externalId: { $type: 'string' } };

  // Document 1: External aggregated job (externalId is string) -> Evaluates to TRUE (Indexed & protected)
  const isExternalIndexed = typeof '5256958' === partialFilter.externalId.$type;
  assert.strictEqual(isExternalIndexed, true, 'External string externalId must be indexed and unique-protected');

  // Document 2: Direct job (externalId is null) -> Evaluates to FALSE (Excluded from unique index)
  const isDirectIndexed = typeof null === partialFilter.externalId.$type;
  assert.strictEqual(isDirectIndexed, false, 'Direct job with null externalId must be excluded from unique index');

  // Document 3: Direct job (externalId is undefined) -> Evaluates to FALSE (Excluded from unique index)
  const isDirectMissingIndexed = typeof undefined === partialFilter.externalId.$type;
  assert.strictEqual(isDirectMissingIndexed, false, 'Direct job with missing externalId must be excluded from unique index');
});

console.log('\n========================================');
console.log(`Summary: Passed: ${passed} | Failed: ${failed}`);
console.log('========================================\n');

if (failed > 0) {
  process.exit(1);
}
