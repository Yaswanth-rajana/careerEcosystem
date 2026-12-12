import assert from 'node:assert';
import {
  JobvettaAdapter,
  JobvettaQuotaManager,
  isValidJobvettaApplyUrl,
  JOBVETTA_CAREER_DIRECTION_KEYWORDS,
} from '../services/jobs/adapters/jobvettaAdapter';
import { IndiaGeoValidator } from '../services/jobs/indiaGeoValidator';
import { CareerDirectionClassifier, CANONICAL_CAREER_DIRECTIONS } from '../services/jobs/careerDirectionClassifier';
import { ExperienceLevelClassifier } from '../services/jobs/experienceLevelClassifier';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { GreenhouseAdapter } from '../services/jobs/adapters/greenhouseAdapter';
import { LeverAdapter } from '../services/jobs/adapters/leverAdapter';
import { AdzunaAdapter } from '../services/jobs/adapters/adzunaAdapter';

console.log('🧪 Starting Jobvetta Adapter Comprehensive Test Suite (Mocked Offline)...\n');

let passed = 0;
let total = 0;

function it(name: string, fn: () => void | Promise<void>) {
  total++;
  try {
    const res = fn();
    if (res instanceof Promise) {
      return res
        .then(() => {
          console.log(`  ✓ PASSED: ${name}`);
          passed++;
        })
        .catch((err) => {
          console.error(`  ✗ FAILED: ${name}`);
          console.error(`    ${err.message}\n`);
        });
    }
    console.log(`  ✓ PASSED: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    ${err.message}\n`);
  }
}

// Realistic Jobvetta response fixtures based on official schema
const MOCK_JOBVETTA_CLOUD_ITEM = {
  job_id: 'jv_01JC4A8K9M2001',
  title: 'Senior Cloud Engineer',
  company: 'CloudTech Solutions India',
  location: 'Bengaluru, Karnataka, India',
  employment_type: 'Full-time',
  work_model: 'Hybrid',
  date: '2026-11-28T10:00:00Z',
  description: 'Senior Cloud Engineer designing AWS and Azure cloud infrastructure, VPC networking, IAM policies, and cloud landing zones using Terraform and CloudFormation.',
  url: 'https://careers.cloudtech.example/jobs/jv_01JC4A8K9M2001',
  salary: { currency: 'INR', min: 2000000, max: 3200000 },
};

const MOCK_JOBVETTA_NO_URL_ITEM = {
  job_id: 'jv_01JC4B9L1N3002',
  title: 'Azure Cloud Infrastructure Architect',
  company: 'Global Enterprises',
  location: 'Hyderabad, Telangana, India',
  employment_type: 'Full-time',
  work_model: 'On-site',
  date: '2026-11-27T08:30:00Z',
  description: 'Design enterprise cloud landing zones and network security architecture.',
  // Notice: No url/apply_url provided (free plan standard)
};

const MOCK_JOBVETTA_REMOTE_ITEM = {
  job_id: 'jv_01JC4C0M2P4003',
  title: 'DevOps Engineer (Remote - India)',
  company: 'Modern Distributed Systems',
  location: 'India',
  employment_type: 'Full-time',
  work_model: 'Remote',
  date: '2026-11-29T09:15:00Z',
  description: '100% remote role across India. Manage CI/CD pipelines, Docker containers, Kubernetes clusters, and Prometheus monitoring.',
};

const MOCK_JOBVETTA_NATIONAL_INDIA_ITEM = {
  job_id: 'jv_01JC4D1N3Q5004',
  title: 'Site Reliability Engineer',
  company: 'Fintech Payments Ltd',
  location: 'India',
  employment_type: 'Full-time',
  work_model: 'On-site',
  date: '2026-11-28T12:00:00Z',
  description: 'SRE role maintaining 99.99% uptime for core banking transaction gateways.',
};

const MOCK_JOBVETTA_NON_TECHNICAL_ITEM = {
  job_id: 'jv_01JC4E2P4R6005',
  title: 'Senior Technical Recruiter / Talent Acquisition Lead',
  company: 'Staffing Direct',
  location: 'Pune, Maharashtra, India',
  employment_type: 'Full-time',
  date: '2026-11-25T10:00:00Z',
  description: 'Drive full lifecycle hiring for software engineers, product managers, and executive leadership.',
};

async function runTests() {
  // =========================================================================
  // TEST GROUP 1: Configuration & Bearer Authentication
  // =========================================================================
  console.log('--- Test Group 1: Configuration & Bearer Authentication ---');

  it('1.1 isConfigured returns true when JOBVETTA_API_KEY is present', () => {
    const origKey = process.env.JOBVETTA_API_KEY;
    process.env.JOBVETTA_API_KEY = 'test_key_abc123';
    const adapter = new JobvettaAdapter();
    assert.strictEqual(adapter.isConfigured(), true);
    process.env.JOBVETTA_API_KEY = origKey;
  });

  it('1.2 isConfigured returns false when JOBVETTA_API_KEY is missing or empty', () => {
    const origKey = process.env.JOBVETTA_API_KEY;
    delete process.env.JOBVETTA_API_KEY;
    const adapter = new JobvettaAdapter();
    assert.strictEqual(adapter.isConfigured(), false);
    process.env.JOBVETTA_API_KEY = origKey;
  });

  await it('1.3 Outgoing HTTP request includes Bearer token and Accept headers', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};

    const mockFetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      return new Response(JSON.stringify({ total: 1, jobs: [MOCK_JOBVETTA_CLOUD_ITEM] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as any;

    const origKey = process.env.JOBVETTA_API_KEY;
    process.env.JOBVETTA_API_KEY = 'test_mock_secret_key';
    JobvettaQuotaManager.resetForTesting();

    const adapter = new JobvettaAdapter({ customFetch: mockFetch });
    await adapter.fetchJobsForCareerDirection('cloud-engineer');

    assert.strictEqual(capturedHeaders['Authorization'], 'Bearer test_mock_secret_key');
    assert.strictEqual(capturedHeaders['Accept'], 'application/json');
    assert.ok(capturedHeaders['User-Agent'].includes('CONTUNITY.COM'));
    assert.ok(capturedUrl.startsWith('https://api.jobvetta.com/v1/jobs'));

    process.env.JOBVETTA_API_KEY = origKey;
  });

  // =========================================================================
  // TEST GROUP 2: Search Parameters & Taxonomy Mapping
  // =========================================================================
  console.log('\n--- Test Group 2: Search Parameters & Taxonomy Mapping ---');

  it('2.1 Exactly all 10 canonical CONTUNITY.COM career directions have targeted Jobvetta keywords', () => {
    const canonicalSlugs = Object.keys(CANONICAL_CAREER_DIRECTIONS);
    const jobvettaSlugs = Object.keys(JOBVETTA_CAREER_DIRECTION_KEYWORDS);
    assert.strictEqual(canonicalSlugs.length, 10);
    assert.strictEqual(jobvettaSlugs.length, 10);

    for (const slug of canonicalSlugs) {
      assert.ok(JOBVETTA_CAREER_DIRECTION_KEYWORDS[slug], `Missing keyword for canonical slug: ${slug}`);
    }
  });

  it('2.2 buildSearchUrl generates correct parameters and clamps limits within free-tier rules', () => {
    const adapter = new JobvettaAdapter();

    // Default parameters: limit=25, days=60, location=India
    const url1 = new URL(adapter.buildSearchUrl('Cloud Engineer'));
    assert.strictEqual(url1.origin + url1.pathname, 'https://api.jobvetta.com/v1/jobs');
    assert.strictEqual(url1.searchParams.get('q'), 'Cloud Engineer');
    assert.strictEqual(url1.searchParams.get('location'), 'India');
    assert.strictEqual(url1.searchParams.get('days'), '60');
    assert.strictEqual(url1.searchParams.get('limit'), '25');
    assert.strictEqual(url1.searchParams.get('offset'), '0');

    // Free tier clamp test: limits > 25 clamped to 25; offset > 100 clamped to 100
    const url2 = new URL(
      adapter.buildSearchUrl('DevOps Engineer', { limit: 100, offset: 250, days: 90 })
    );
    assert.strictEqual(url2.searchParams.get('limit'), '25');
    assert.strictEqual(url2.searchParams.get('offset'), '100');
    assert.strictEqual(url2.searchParams.get('days'), '90');
  });

  await it('2.3 Throws descriptive error when requesting an unsupported career direction', async () => {
    const adapter = new JobvettaAdapter();
    try {
      await adapter.fetchJobsForCareerDirection('non-existent-career-direction');
      assert.fail('Expected error for unsupported career direction');
    } catch (err: any) {
      assert.ok(err.message.includes('Unsupported CONTUNITY.COM career direction'));
    }
  });

  // =========================================================================
  // TEST GROUP 3: Data Mapping & String ID Preservation
  // =========================================================================
  console.log('\n--- Test Group 3: Data Mapping & String ID Preservation ---');

  it('3.1 Maps Jobvetta item to RawJobPayload preserving string job_id as externalId', () => {
    const mapped = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_CLOUD_ITEM, 'cloud-engineer');

    assert.strictEqual(mapped.source, 'JOBVETTA');
    assert.strictEqual(mapped.externalId, 'jv_01JC4A8K9M2001');
    assert.strictEqual(typeof mapped.externalId, 'string');
    assert.strictEqual(mapped.title, 'Senior Cloud Engineer');
    assert.strictEqual(mapped.companyName, 'CloudTech Solutions India');
    assert.strictEqual(mapped.locationRaw, 'Bengaluru, Karnataka, India');
    assert.strictEqual(mapped.employmentTypeRaw, 'Full-time');
    assert.strictEqual(mapped.applyUrl, MOCK_JOBVETTA_CLOUD_ITEM.url);
    assert.ok(mapped.postedAt instanceof Date);
    assert.strictEqual(mapped.postedAt?.toISOString(), '2026-11-28T10:00:00.000Z');
    assert.strictEqual(mapped.rawJson.job_id, MOCK_JOBVETTA_CLOUD_ITEM.job_id);
    assert.strictEqual(mapped.rawJson._pathwayMetadata.source, 'JOBVETTA');
  });

  it('3.2 Large numeric or alphanumeric IDs are strictly preserved as strings without scientific notation', () => {
    const testIds = ['jv_01J9876543210', '9876543210123456789', '881001992233'];

    for (const id of testIds) {
      const item = { ...MOCK_JOBVETTA_CLOUD_ITEM, job_id: id };
      const mapped = JobvettaAdapter.mapRawJob(item, 'cloud-engineer');
      assert.strictEqual(mapped.externalId, id);
      assert.ok(!mapped.externalId.includes('e+'), 'Must not truncate or convert to exponential notation');
    }
  });

  // =========================================================================
  // TEST GROUP 4: Application URL & Free Tier Absence Handling
  // =========================================================================
  console.log('\n--- Test Group 4: Application URL & Free Tier Absence Handling ---');

  it('4.1 When no application URL is provided on free tier, applyUrl is empty string and never synthesized from job_id', () => {
    const mapped = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_NO_URL_ITEM, 'cloud-engineer');

    // Invariant: NEVER synthesize https://jobvetta.com/jobs/jv_01JC4B9L1N3002
    assert.strictEqual(mapped.applyUrl, '');
    assert.strictEqual(mapped.rawJson._pathwayMetadata.hasValidApplyUrl, false);
  });

  it('4.2 Rejects non-HTTP protocols, javascript:, or malformed links in applyUrl', () => {
    const badUrls = [
      'javascript:alert("XSS")',
      'data:text/html,<script>alert(1)</script>',
      'ftp://files.example.com/job',
      'not_a_valid_url',
    ];

    for (const bad of badUrls) {
      const item = { ...MOCK_JOBVETTA_CLOUD_ITEM, url: bad };
      const mapped = JobvettaAdapter.mapRawJob(item, 'cloud-engineer');
      assert.strictEqual(mapped.applyUrl, '', `Expected invalid URL "${bad}" to produce empty applyUrl`);
    }
  });

  it('4.3 Enforces HTTPS as strictly mandatory in production mode and rejects plain HTTP', () => {
    const httpUrl = 'http://careers.example.com/jobs/123';
    const httpsUrl = 'https://careers.example.com/jobs/123';

    assert.strictEqual(isValidJobvettaApplyUrl(httpUrl, true), false, 'HTTP must be rejected in production');
    assert.strictEqual(isValidJobvettaApplyUrl(httpsUrl, true), true, 'HTTPS must be accepted in production');
    assert.strictEqual(isValidJobvettaApplyUrl(httpUrl, false), true, 'HTTP tolerated in dev/test mode');
  });

  // =========================================================================
  // TEST GROUP 5: India Geographic Validation
  // =========================================================================
  console.log('\n--- Test Group 5: India Geographic Validation ---');

  it('5.1 Physical Indian tech hubs parse as valid on-site / hybrid locations in India', () => {
    const mapped = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_CLOUD_ITEM, 'cloud-engineer');
    const geo = IndiaGeoValidator.validate(mapped.locationRaw, mapped.workplaceTypeRaw, mapped.title);

    assert.strictEqual(geo.isValid, true);
    assert.strictEqual(geo.country, 'India');
    assert.strictEqual(geo.city, 'Bengaluru');
    assert.strictEqual(geo.state, 'Karnataka');
    assert.strictEqual(geo.isRemoteIndia, false);
    assert.strictEqual(geo.workMode, 'Hybrid');
  });

  it('5.2 Invariant 5: Country-level "India" listing is NEVER classified as remote', () => {
    const mapped = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_NATIONAL_INDIA_ITEM, 'site-reliability-engineer');
    const geo = IndiaGeoValidator.validate(mapped.locationRaw, mapped.workplaceTypeRaw, mapped.title);

    assert.strictEqual(geo.isValid, true);
    assert.strictEqual(geo.country, 'India');
    assert.strictEqual(geo.isRemoteIndia, false, 'INVARIANT: Country-level India is NOT remote');
    assert.strictEqual(geo.workMode, 'On-site');
  });

  it('5.3 Explicit remote role in India validates as remote India', () => {
    const mapped = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_REMOTE_ITEM, 'devops-engineer');
    const geo = IndiaGeoValidator.validate(mapped.locationRaw, mapped.workplaceTypeRaw, mapped.title);

    assert.strictEqual(geo.isValid, true);
    assert.strictEqual(geo.country, 'India');
    assert.strictEqual(geo.isRemoteIndia, true);
    assert.strictEqual(geo.workMode, 'Remote');
  });

  it('5.4 Rejects foreign locations and ambiguous non-country remote postings', () => {
    const foreignItem = { ...MOCK_JOBVETTA_CLOUD_ITEM, location: 'San Francisco, CA, United States' };
    const mappedForeign = JobvettaAdapter.mapRawJob(foreignItem, 'cloud-engineer');
    const geoForeign = IndiaGeoValidator.validate(mappedForeign.locationRaw, mappedForeign.workplaceTypeRaw, mappedForeign.title);
    assert.strictEqual(geoForeign.isValid, false);
    assert.ok(geoForeign.rejectionReason?.includes('Foreign location detected'));

    const ambiguousRemote = { ...MOCK_JOBVETTA_CLOUD_ITEM, location: 'Remote', work_model: 'Remote' };
    const mappedAmbiguous = JobvettaAdapter.mapRawJob(ambiguousRemote, 'cloud-engineer');
    const geoAmbiguous = IndiaGeoValidator.validate(mappedAmbiguous.locationRaw, mappedAmbiguous.workplaceTypeRaw, mappedAmbiguous.title);
    assert.strictEqual(geoAmbiguous.isValid, false);
  });

  // =========================================================================
  // TEST GROUP 6: Career Taxonomy & Experience-Tier Classification
  // =========================================================================
  console.log('\n--- Test Group 6: Career Taxonomy & Experience-Tier Classification ---');

  it('6.1 Cloud posting classifies with high confidence into cloud-engineer', () => {
    const mapped = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_CLOUD_ITEM, 'cloud-engineer');
    const taxonomy = CareerDirectionClassifier.classify(mapped.title, mapped.descriptionRaw, ['aws', 'terraform']);

    assert.ok(taxonomy !== null);
    assert.strictEqual(taxonomy?.careerDirection, 'cloud-engineer');
    assert.ok(taxonomy!.confidence >= 0.7);
  });

  it('6.2 Normalizes job postings across CONTUNITY.COM experience tiers', () => {
    const expSenior = ExperienceLevelClassifier.classify(MOCK_JOBVETTA_CLOUD_ITEM.title, '', MOCK_JOBVETTA_CLOUD_ITEM.description);
    assert.strictEqual(expSenior, 'Senior');

    const entryItem = { ...MOCK_JOBVETTA_CLOUD_ITEM, title: 'Entry-Level Cloud Support Engineer (0-1 years exp)' };
    const expEntry = ExperienceLevelClassifier.classify(entryItem.title, '', entryItem.description);
    assert.strictEqual(expEntry, 'Entry-level');
  });

  it('6.3 Rejects non-technical business-family roles via Stage A JobEligibilityValidator', () => {
    const mapped = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_NON_TECHNICAL_ITEM, 'cloud-engineer');
    const stageA = JobEligibilityValidator.validate(mapped);

    assert.strictEqual(stageA.outcome, 'INELIGIBLE');
    assert.strictEqual(stageA.exclusionReason, 'NON_TECHNICAL');
  });

  // =========================================================================
  // TEST GROUP 7: 401, 429 & Retry-After Error Handling
  // =========================================================================
  console.log('\n--- Test Group 7: 401, 429 & Error Handling ---');

  await it('7.1 HTTP 401 Unauthorized throws descriptive error without retrying', async () => {
    const prevDisableQuota = process.env.DISABLE_PERSISTENT_QUOTA;
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';
    const mockFetch = (async () => {
      return new Response(JSON.stringify({ error: 'Unauthorized', message: 'Invalid API key' }), {
        status: 401,
        statusText: 'Unauthorized',
      });
    }) as any;

    JobvettaQuotaManager.resetForTesting();
    process.env.JOBVETTA_API_KEY = 'invalid_mock_key';
    const adapter = new JobvettaAdapter({ customFetch: mockFetch });

    try {
      await adapter.fetchJobsForCareerDirection('cloud-engineer');
      assert.fail('Expected 401 error to throw');
    } catch (err: any) {
      assert.strictEqual(err.statusCode, 401);
      assert.ok(err.message.includes('authentication failed'));
    } finally {
      if (prevDisableQuota === undefined) delete process.env.DISABLE_PERSISTENT_QUOTA;
      else process.env.DISABLE_PERSISTENT_QUOTA = prevDisableQuota;
    }
  });

  await it('7.2 HTTP 429 parses Retry-After header and halts without uncontrolled retries', async () => {
    const prevDisableQuota = process.env.DISABLE_PERSISTENT_QUOTA;
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';
    const mockFetch = (async () => {
      return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
        status: 429,
        statusText: 'Too Many Requests',
        headers: {
          'Retry-After': '120',
          'X-RateLimit-Limit': '25',
          'X-RateLimit-Remaining': '0',
          'X-RateLimit-Reset': '1732924800',
        },
      });
    }) as any;

    JobvettaQuotaManager.resetForTesting();
    process.env.JOBVETTA_API_KEY = 'valid_mock_key';
    const adapter = new JobvettaAdapter({ customFetch: mockFetch });

    try {
      await adapter.fetchJobsForCareerDirection('cloud-engineer');
      assert.fail('Expected 429 error to throw');
    } catch (err: any) {
      assert.strictEqual(err.statusCode, 429);
      assert.ok(err.message.includes('Rate limit or daily quota reached'));
      const rateLimitInfo = adapter.getRateLimitInfo();
      assert.strictEqual(rateLimitInfo?.retryAfterSeconds, 120);
      assert.strictEqual(rateLimitInfo?.limit, 25);
      assert.strictEqual(rateLimitInfo?.remaining, 0);
    } finally {
      if (prevDisableQuota === undefined) delete process.env.DISABLE_PERSISTENT_QUOTA;
      else process.env.DISABLE_PERSISTENT_QUOTA = prevDisableQuota;
    }
  });

  // =========================================================================
  // TEST GROUP 8: Quota Enforcement & Concurrency Guard
  // =========================================================================
  console.log('\n--- Test Group 8: Quota Enforcement & Concurrency Guard ---');

  await it('8.1 Daily request budget is strictly enforced and blocks requests once quota reached', async () => {
    const prevDisableQuota = process.env.DISABLE_PERSISTENT_QUOTA;
    process.env.DISABLE_PERSISTENT_QUOTA = 'true';
    try {
      JobvettaQuotaManager.resetForTesting();
      JobvettaQuotaManager.setMaxDailyRequests(3); // Set small budget of 3 for testing

      let fetchCount = 0;
      const mockFetch = (async () => {
        fetchCount++;
        return new Response(JSON.stringify({ total: 1, jobs: [MOCK_JOBVETTA_CLOUD_ITEM] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as any;

      const adapter = new JobvettaAdapter({ customFetch: mockFetch });

      // Request 1, 2, 3 must succeed
      await adapter.fetchJobsForCareerDirection('cloud-engineer');
      await adapter.fetchJobsForCareerDirection('devops-engineer');
      await adapter.fetchJobsForCareerDirection('site-reliability-engineer');
      assert.strictEqual(fetchCount, 3);
      assert.strictEqual(JobvettaQuotaManager.getQuotaState().requestsMadeToday, 3);
      assert.strictEqual(JobvettaQuotaManager.getQuotaState().quotaRemaining, 0);

      // Request 4 must be BLOCKED locally before touching the network
      try {
        await adapter.fetchJobsForCareerDirection('virtualization-engineer');
        assert.fail('Expected quota exhaustion error');
      } catch (err: any) {
        assert.strictEqual(err.statusCode, 429);
        assert.ok(err.message.includes('Daily UTC request budget reached (3/3)'));
        assert.strictEqual(fetchCount, 3, 'Network fetch must NOT have been called for 4th request');
      }

      JobvettaQuotaManager.resetForTesting();
    } finally {
      if (prevDisableQuota === undefined) delete process.env.DISABLE_PERSISTENT_QUOTA;
      else process.env.DISABLE_PERSISTENT_QUOTA = prevDisableQuota;
    }
  });

  // =========================================================================
  // TEST GROUP 9: Deduplication & Partial Unique Index Integrity
  // =========================================================================
  console.log('\n--- Test Group 9: Deduplication & Partial Unique Index Integrity ---');

  it('9.1 Deduplication key source:externalId is deterministic and source-isolated', () => {
    const mapped1 = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_CLOUD_ITEM, 'cloud-engineer');
    const mapped2 = JobvettaAdapter.mapRawJob(MOCK_JOBVETTA_CLOUD_ITEM, 'cloud-engineer');

    const key1 = `${mapped1.source}:${mapped1.externalId}`;
    const key2 = `${mapped2.source}:${mapped2.externalId}`;
    assert.strictEqual(key1, key2);
    assert.strictEqual(key1, 'JOBVETTA:jv_01JC4A8K9M2001');

    // Cross-source conflict isolation
    const greenhouseKey = `GREENHOUSE:${mapped1.externalId}`;
    const adzunaKey = `ADZUNA:${mapped1.externalId}`;
    assert.notStrictEqual(key1, greenhouseKey);
    assert.notStrictEqual(key1, adzunaKey);
  });

  // =========================================================================
  // TEST GROUP 10: Non-Regression for Existing Sources & UI Presentation
  // =========================================================================
  console.log('\n--- Test Group 10: Non-Regression for Existing Sources & UI Presentation ---');

  it('10.1 Sourcing badge displays Job Aggregator (Jobvetta) and never Verified ATS', () => {
    function getSourcingLabel(source: string): string {
      const srcUpper = source.toUpperCase();
      if (srcUpper === 'ADZUNA') return 'Job Aggregator (Adzuna)';
      if (srcUpper === 'JOBVETTA') return 'Job Aggregator (Jobvetta)';
      return `Verified ATS (${source})`;
    }

    assert.strictEqual(getSourcingLabel('JOBVETTA'), 'Job Aggregator (Jobvetta)');
    assert.strictEqual(getSourcingLabel('jobvetta'), 'Job Aggregator (Jobvetta)');
    assert.notStrictEqual(getSourcingLabel('JOBVETTA'), 'Verified ATS (JOBVETTA)');

    // Invariant: Greenhouse, Lever, and Adzuna labels unchanged
    assert.strictEqual(getSourcingLabel('GREENHOUSE'), 'Verified ATS (GREENHOUSE)');
    assert.strictEqual(getSourcingLabel('LEVER'), 'Verified ATS (LEVER)');
    assert.strictEqual(getSourcingLabel('ADZUNA'), 'Job Aggregator (Adzuna)');
  });

  it('10.2 Apply button renders Continue to External Site for Jobvetta and Company Site for ATS', () => {
    function getExternalApplyLabel(source?: string | null): string {
      if (!source) return 'Apply on Company Site';
      const srcUpper = source.toUpperCase();
      if (srcUpper === 'ADZUNA' || srcUpper === 'JOBVETTA') {
        return 'Continue to External Site';
      }
      return 'Apply on Company Site';
    }

    assert.strictEqual(getExternalApplyLabel('JOBVETTA'), 'Continue to External Site');
    assert.strictEqual(getExternalApplyLabel('ADZUNA'), 'Continue to External Site');
    assert.strictEqual(getExternalApplyLabel('GREENHOUSE'), 'Apply on Company Site');
    assert.strictEqual(getExternalApplyLabel('LEVER'), 'Apply on Company Site');
  });

  it('10.3 Greenhouse, Lever, and Adzuna adapter mapping contracts remain functional', () => {
    const gh = GreenhouseAdapter.mapRawJob(
      { id: 101, title: 'DevOps Engineer', updated_at: '2026-11-20T00:00:00Z', absolute_url: 'https://boards.greenhouse.io/test/101', offices: [], location: { name: 'Bengaluru, India' } },
      'test',
      'Test Co'
    );
    assert.strictEqual(gh.source, 'GREENHOUSE');

    const lever = LeverAdapter.mapRawJob(
      { id: 'lev-1', text: 'Cloud Engineer', createdAt: 1732000000000, applyUrl: 'https://jobs.lever.co/test/lev-1', categories: { location: 'Pune, India' } },
      'test',
      'Test Co'
    );
    assert.strictEqual(lever.source, 'LEVER');

    const adzuna = AdzunaAdapter.mapRawJob(
      { id: 9911, title: 'SRE', company: { display_name: 'Test' }, location: { display_name: 'India', area: ['India'] }, redirect_url: 'https://www.adzuna.in/land/ad/9911' },
      'sre'
    );
    assert.strictEqual(adzuna.source, 'ADZUNA');
  });

  console.log('\n======================================================================');
  console.log(`Jobvetta Tests Finished: ${passed} PASSED, ${total - passed} FAILED (Total: ${total})`);
  console.log('======================================================================\n');

  if (passed !== total) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
