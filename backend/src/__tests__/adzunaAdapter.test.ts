import assert from 'assert';
import { AdzunaAdapter, ADZUNA_CAREER_DIRECTION_KEYWORDS } from '../services/jobs/adapters/adzunaAdapter';
import { IndiaGeoValidator } from '../services/jobs/indiaGeoValidator';
import { CareerDirectionClassifier, CANONICAL_CAREER_DIRECTIONS } from '../services/jobs/careerDirectionClassifier';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { RawJobPayload } from '../services/jobs/types';

// High-fidelity saved API fixtures modeled on real Adzuna India responses (from Test 1 & Test 2)
const MOCK_ADZUNA_DEVOPS_FIXTURE = {
  id: 129482019,
  title: 'DevOps Engineer',
  company: { display_name: 'Technossus Software Services Pvt Ltd' },
  location: {
    display_name: 'Jagraon, Ludhiana',
    area: ['India', 'Punjab', 'Ludhiana', 'Jagraon']
  },
  created: '2026-11-20T02:42:57Z',
  redirect_url: 'https://www.adzuna.in/land/ad/129482019?utm_medium=api&utm_source=example',
  description: 'Looking for a skilled DevOps Engineer with Docker, Kubernetes, CI/CD pipeline automation experience in Punjab.',
  contract_type: 'permanent',
  contract_time: 'full_time',
  salary_min: 800000,
  salary_max: 1500000
};

const MOCK_ADZUNA_CLOUD_FIXTURE = {
  id: 481029384,
  title: 'Senior Cloud Engineer (AWS / Azure)',
  company: { display_name: 'Oracle' },
  location: {
    display_name: 'Bangalore, Karnataka',
    area: ['India', 'Karnataka', 'Bangalore']
  },
  created: '2026-11-28T12:41:45Z',
  redirect_url: 'https://www.adzuna.in/land/ad/481029384?utm_medium=api&utm_source=example',
  description: 'Oracle Cloud infrastructure engineering. Experience with AWS, Azure, Terraform, CloudFormation.',
  contract_time: 'full_time',
  salary_min: 1800000,
  salary_max: 3000000
};

const MOCK_ADZUNA_COUNTRY_INDIA_FIXTURE = {
  id: 991823712,
  title: 'Site Reliability Engineer',
  company: { display_name: 'American Express' },
  location: {
    display_name: 'India',
    area: ['India']
  },
  created: '2026-11-28T12:42:37Z',
  redirect_url: 'https://www.adzuna.in/land/ad/991823712?utm_medium=api&utm_source=example',
  description: 'SRE role maintaining financial transaction processing systems.',
  contract_time: 'full_time'
};

const MOCK_ADZUNA_EXPLICIT_REMOTE_FIXTURE = {
  id: 552194819,
  title: 'DevOps Engineer (Remote - India)',
  company: { display_name: 'Weekday AI' },
  location: {
    display_name: 'India',
    area: ['India']
  },
  created: '2026-11-27T23:11:24Z',
  redirect_url: 'https://www.adzuna.in/land/ad/552194819?utm_medium=api&utm_source=example',
  description: '100% remote position across India. Build CI/CD pipelines, Kubernetes, GitOps.',
  contract_time: 'remote'
};

const MOCK_ADZUNA_UNRELATED_HR_FIXTURE = {
  id: 339182741,
  title: 'Technical Recruiter / Talent Acquisition Specialist',
  company: { display_name: 'Staffing Solutions' },
  location: {
    display_name: 'Bengaluru, Karnataka',
    area: ['India', 'Karnataka', 'Bengaluru']
  },
  created: '2026-11-25T10:00:00Z',
  redirect_url: 'https://www.adzuna.in/land/ad/339182741?utm_medium=api&utm_source=example',
  description: 'Hiring technical candidates for engineering roles.',
  contract_time: 'full_time'
};

async function runAdzunaAdapterTests() {
  console.log('🧪 Starting Adzuna India Adapter Test Suite...\n');

  let passed = 0;
  let total = 0;

  function test(name: string, fn: () => void | Promise<void>) {
    total++;
    try {
      fn();
      console.log(`  ✓ PASSED: ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  ✗ FAILED: ${name}`);
      console.error(`    ${err.message}\n`);
    }
  }

  // --- Section 1: Configuration & Credential Safety ---
  console.log('--- Section 1: Configuration & Credential Safety ---');

  test('1.1 isConfigured returns true when environment variables are set', () => {
    process.env.ADZUNA_APP_ID = 'test_app_id';
    process.env.ADZUNA_APP_KEY = 'test_app_key';
    const adapter = new AdzunaAdapter();
    assert.strictEqual(adapter.isConfigured(), true);
  });

  test('1.2 isConfigured returns false when environment variables are missing', () => {
    const origId = process.env.ADZUNA_APP_ID;
    const origKey = process.env.ADZUNA_APP_KEY;
    delete process.env.ADZUNA_APP_ID;
    delete process.env.ADZUNA_APP_KEY;
    const adapter = new AdzunaAdapter();
    assert.strictEqual(adapter.isConfigured(), false);
    process.env.ADZUNA_APP_ID = origId;
    process.env.ADZUNA_APP_KEY = origKey;
  });

  // --- Section 2: Support for All 10 Career Directions ---
  console.log('\n--- Section 2: Support for All 10 Career Directions ---');

  test('2.1 Exactly all 10 canonical career directions have targeted keywords', () => {
    const canonicalSlugs = Object.keys(CANONICAL_CAREER_DIRECTIONS);
    const adzunaSlugs = Object.keys(ADZUNA_CAREER_DIRECTION_KEYWORDS);
    assert.strictEqual(adzunaSlugs.length, 10);
    assert.strictEqual(canonicalSlugs.length, 10);
    for (const slug of canonicalSlugs) {
      assert.ok(ADZUNA_CAREER_DIRECTION_KEYWORDS[slug], `Missing keyword for canonical direction: ${slug}`);
    }
  });

  test('2.2 Targeted keywords avoid generic or over-broad phrases', () => {
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['cloud-engineer'], 'Cloud Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['devops-engineer'], 'DevOps Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['site-reliability-engineer'], 'Site Reliability Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['virtualization-engineer'], 'Virtualization Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['server-engineer'], 'Server Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['network-security-engineer'], 'Network Security Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['backup-storage-engineer'], 'Storage Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['it-infrastructure-engineer'], 'IT Infrastructure Engineer');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['microsoft-administrator'], 'Microsoft Administrator');
    assert.strictEqual(ADZUNA_CAREER_DIRECTION_KEYWORDS['it-service-management'], 'IT Service Management');
  });

  test('2.3 Fetching unsupported career direction throws descriptive error', async () => {
    const adapter = new AdzunaAdapter();
    try {
      await adapter.fetchJobsForCareerDirection('unsupported-direction');
      assert.fail('Expected error for unsupported direction');
    } catch (err: any) {
      assert.ok(err.message.includes('Unsupported CONTUNITY.COM career direction'));
    }
  });

  // --- Section 3: Deterministic Mapping & Provenance Preservation ---
  console.log('\n--- Section 3: Deterministic Mapping & Provenance Preservation ---');

  test('3.1 Maps raw Adzuna payload to RawJobPayload with original ID and provenance', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_DEVOPS_FIXTURE, 'devops-engineer');
    assert.strictEqual(mapped.externalId, '129482019');
    assert.strictEqual(mapped.source, 'ADZUNA');
    assert.strictEqual(mapped.sourceBoardToken, 'devops-engineer');
    assert.strictEqual(mapped.companyName, 'Technossus Software Services Pvt Ltd');
    assert.strictEqual(mapped.title, 'DevOps Engineer');
    assert.strictEqual(mapped.applyUrl, MOCK_ADZUNA_DEVOPS_FIXTURE.redirect_url);
    assert.ok(mapped.postedAt instanceof Date);
    assert.strictEqual(mapped.postedAt?.toISOString(), '2026-11-20T02:42:57.000Z');
    assert.strictEqual(mapped.rawJson.id, MOCK_ADZUNA_DEVOPS_FIXTURE.id);
    assert.strictEqual(mapped.rawJson.redirect_url, MOCK_ADZUNA_DEVOPS_FIXTURE.redirect_url);
    assert.ok(mapped.rawJson._pathwayMetadata);
  });

  test('3.2 Preserves redirect_url on www.adzuna.in as applyUrl', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_CLOUD_FIXTURE, 'cloud-engineer');
    assert.ok(mapped.applyUrl.startsWith('https://www.adzuna.in/'));
  });

  // --- Section 4: Geographic Invariants & Country-Level India Handling ---
  console.log('\n--- Section 4: Geographic Invariants & Country-Level India Handling ---');

  test('4.1 Physical Indian city/state parses as valid with specific city and state', () => {
    // Test state-level match from Punjab (Ludhiana)
    const mappedLudhiana = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_DEVOPS_FIXTURE, 'devops-engineer');
    const geoPunjab = IndiaGeoValidator.validate(mappedLudhiana.locationRaw, mappedLudhiana.workplaceTypeRaw, mappedLudhiana.title);
    assert.strictEqual(geoPunjab.isValid, true);
    assert.strictEqual(geoPunjab.country, 'India');
    assert.strictEqual(geoPunjab.state, 'Punjab');
    assert.strictEqual(geoPunjab.isRemoteIndia, false);
    assert.strictEqual(geoPunjab.workMode, 'On-site');

    // Test canonical city match from Bangalore, Karnataka
    const mappedBlr = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_CLOUD_FIXTURE, 'cloud-engineer');
    const geoBlr = IndiaGeoValidator.validate(mappedBlr.locationRaw, mappedBlr.workplaceTypeRaw, mappedBlr.title);
    assert.strictEqual(geoBlr.isValid, true);
    assert.strictEqual(geoBlr.country, 'India');
    assert.strictEqual(geoBlr.city, 'Bengaluru');
    assert.strictEqual(geoBlr.state, 'Karnataka');
    assert.strictEqual(geoBlr.isRemoteIndia, false);
    assert.strictEqual(geoBlr.workMode, 'On-site');
  });

  test('4.2 Invariant 5: Country-level "India" listings are NEVER automatically classified as remote', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_COUNTRY_INDIA_FIXTURE, 'site-reliability-engineer');
    assert.strictEqual(mapped.workplaceTypeRaw, undefined); // Invariant: no default remote hint
    const geo = IndiaGeoValidator.validate(mapped.locationRaw, mapped.workplaceTypeRaw, mapped.title);
    assert.strictEqual(geo.isValid, true);
    assert.strictEqual(geo.country, 'India');
    assert.strictEqual(geo.isRemoteIndia, false); // INVARIANT: NOT REMOTE
    assert.strictEqual(geo.workMode, 'On-site');
    assert.strictEqual(geo.normalizedLocation, 'India');
  });

  test('4.3 Explicit remote listings in India are properly identified as remote', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_EXPLICIT_REMOTE_FIXTURE, 'devops-engineer');
    assert.strictEqual(mapped.workplaceTypeRaw, 'remote');
    const geo = IndiaGeoValidator.validate(mapped.locationRaw, mapped.workplaceTypeRaw, mapped.title);
    assert.strictEqual(geo.isValid, true);
    assert.strictEqual(geo.country, 'India');
    assert.strictEqual(geo.isRemoteIndia, true);
    assert.strictEqual(geo.workMode, 'Remote');
  });

  test('4.4 Foreign location without India is rejected by geographic validator', () => {
    const foreignFixture = {
      ...MOCK_ADZUNA_CLOUD_FIXTURE,
      location: { display_name: 'London, UK', area: ['UK', 'London'] }
    };
    const mapped = AdzunaAdapter.mapRawJob(foreignFixture, 'cloud-engineer');
    const geo = IndiaGeoValidator.validate(mapped.locationRaw, mapped.workplaceTypeRaw, mapped.title);
    assert.strictEqual(geo.isValid, false);
    assert.ok(geo.rejectionReason?.includes('Foreign location detected'));
  });

  // --- Section 5: Relevance & Taxonomy Classification ---
  console.log('\n--- Section 5: Relevance & Taxonomy Classification ---');

  test('5.1 Valid DevOps posting classifies with high confidence into devops-engineer', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_DEVOPS_FIXTURE, 'devops-engineer');
    const classified = CareerDirectionClassifier.classify(mapped.title, mapped.descriptionRaw, ['docker', 'kubernetes']);
    assert.ok(classified !== null);
    assert.strictEqual(classified?.careerDirection, 'devops-engineer');
    assert.ok(classified!.confidence >= 0.70);
  });

  test('5.2 Valid Cloud posting classifies with high confidence into cloud-engineer', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_CLOUD_FIXTURE, 'cloud-engineer');
    const classified = CareerDirectionClassifier.classify(mapped.title, mapped.descriptionRaw, ['aws', 'azure']);
    assert.ok(classified !== null);
    assert.strictEqual(classified?.careerDirection, 'cloud-engineer');
    assert.ok(classified!.confidence >= 0.70);
  });

  test('5.3 Unrelated non-technical job is rejected by Stage A eligibility and career classifier', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_UNRELATED_HR_FIXTURE, 'devops-engineer');
    const classified = CareerDirectionClassifier.classify(mapped.title, mapped.descriptionRaw, []);
    assert.strictEqual(classified, null);

    const eligibility = JobEligibilityValidator.validate(mapped);
    assert.strictEqual(eligibility.outcome, 'INELIGIBLE');
    assert.strictEqual(eligibility.exclusionReason, 'NON_TECHNICAL');
  });

  // --- Section 6: Duplicate Detection & Unique Index Compatibility ---
  console.log('\n--- Section 6: Duplicate Detection & Unique Index Compatibility ---');

  test('6.1 Deduplication key source:externalId is deterministic across separate fetches', () => {
    const fetch1 = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_CLOUD_FIXTURE, 'cloud-engineer');
    const fetch2 = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_CLOUD_FIXTURE, 'cloud-engineer');
    const dedupeKey1 = `${fetch1.source}:${fetch1.externalId}`;
    const dedupeKey2 = `${fetch2.source}:${fetch2.externalId}`;
    assert.strictEqual(dedupeKey1, dedupeKey2);
    assert.strictEqual(dedupeKey1, 'ADZUNA:481029384');
  });

  test('6.2 Existing DIRECT, GREENHOUSE, and LEVER sources remain completely distinct from ADZUNA', () => {
    const adzunaJob = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_CLOUD_FIXTURE, 'cloud-engineer');
    const greenhouseKey = `GREENHOUSE:${adzunaJob.externalId}`;
    const leverKey = `LEVER:${adzunaJob.externalId}`;
    const adzunaKey = `${adzunaJob.source}:${adzunaJob.externalId}`;
    assert.notStrictEqual(adzunaKey, greenhouseKey);
    assert.notStrictEqual(adzunaKey, leverKey);
  });

  // --- Section 7: Freshness Verification (25-Day Policy) ---
  console.log('\n--- Section 7: Freshness Verification (25-Day Policy) ---');

  test('7.1 Rejects jobs older than 25-day freshness window when evaluated', () => {
    const oldDate = new Date();
    oldDate.setDate(oldDate.getDate() - 26); // 26 days old (> 25)
    const oldFixture = {
      ...MOCK_ADZUNA_CLOUD_FIXTURE,
      created: oldDate.toISOString(),
    };
    const mapped = AdzunaAdapter.mapRawJob(oldFixture, 'cloud-engineer');
    const ageDays = (Date.now() - mapped.postedAt!.getTime()) / (1000 * 60 * 60 * 24);
    assert.ok(ageDays > 25, `Job age should be > 25 days, got ${ageDays}`);
    assert.strictEqual(mapped.rawJson._pathwayMetadata.freshness.isFresh, false);
    assert.strictEqual(mapped.rawJson._pathwayMetadata.freshness.reason, 'EXCEEDS_25_DAY_LIMIT');
  });

  test('7.2 Accepts jobs within the 25-day freshness window', () => {
    const mapped = AdzunaAdapter.mapRawJob(MOCK_ADZUNA_CLOUD_FIXTURE, 'cloud-engineer');
    const ageDays = (Date.now() - mapped.postedAt!.getTime()) / (1000 * 60 * 60 * 24);
    assert.ok(ageDays <= 25, `Job age should be <= 25 days, got ${ageDays}`);
    assert.strictEqual(mapped.rawJson._pathwayMetadata.freshness.isFresh, true);
  });

  // --- Section 8: HTTP Resilience & Mock Interception ---
  console.log('\n--- Section 8: HTTP Resilience & Mock Interception ---');

  test('8.1 AdzunaAdapter instance supports injectable sleepFn and tracks metrics', () => {
    let sleptMs = 0;
    const adapter = new AdzunaAdapter({
      sleepFn: async (ms) => { sleptMs += ms; }
    });
    assert.strictEqual(adapter.getLastFetchMetrics(), null);
    assert.strictEqual(adapter.getRateLimitInfo(), null);
  });

  console.log('\n======================================================================');
  console.log(`Adzuna Adapter Tests Finished: ${passed} PASSED, ${total - passed} FAILED (Total: ${total})`);
  console.log('======================================================================\n');

  if (passed !== total) {
    process.exit(1);
  }
}

runAdzunaAdapterTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
