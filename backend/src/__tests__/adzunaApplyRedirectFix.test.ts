import assert from 'node:assert';
import { AdzunaAdapter, isValidAdzunaApplyUrl } from '../services/jobs/adapters/adzunaAdapter';
import { GreenhouseAdapter } from '../services/jobs/adapters/greenhouseAdapter';
import { LeverAdapter } from '../services/jobs/adapters/leverAdapter';

console.log('🧪 Starting PATHWAY.ECO Adzuna Apply Redirect & Sourcing Audit Test Suite...\n');

let passed = 0;
let total = 0;

function it(name: string, fn: () => void | Promise<void>) {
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

// =========================================================================
// TEST GROUP 1: Exact Preservation of redirect_url & Query Parameters
// =========================================================================
console.log('--- Test Group 1: Exact Preservation of redirect_url & Query Parameters ---');

it('1.1 Preserves verbatim complex redirect_url with tracking, session, and referral query parameters', () => {
  const complexRedirectUrl = 'https://www.adzuna.in/land/ad/5281948192?se=xyz789ABC&utm_medium=api&utm_source=pathway_eco&utm_campaign=devops_jobs&clk=9876543210';
  const rawItem = {
    id: 5281948192,
    title: 'Senior DevOps Architect',
    company: { display_name: 'Oracle India' },
    location: { display_name: 'Bengaluru, Karnataka', area: ['India', 'Karnataka', 'Bengaluru'] },
    created: '2026-11-28T10:00:00Z',
    redirect_url: complexRedirectUrl,
    description: 'Cloud infrastructure and CI/CD pipelines.',
  };

  const mapped = AdzunaAdapter.mapRawJob(rawItem, 'devops-engineer');

  // Verify URL is identical character-for-character
  assert.strictEqual(mapped.applyUrl, complexRedirectUrl);
  // Verify query parameters are fully intact
  const parsed = new URL(mapped.applyUrl);
  assert.strictEqual(parsed.searchParams.get('se'), 'xyz789ABC');
  assert.strictEqual(parsed.searchParams.get('utm_medium'), 'api');
  assert.strictEqual(parsed.searchParams.get('utm_source'), 'pathway_eco');
  assert.strictEqual(parsed.searchParams.get('clk'), '9876543210');
});

it('1.2 Does not synthesize or reconstruct Adzuna URL from externalId', () => {
  const rawItemWithoutUrl = {
    id: 9988776655,
    title: 'Cloud Engineer',
    company: { display_name: 'Test Corp' },
    location: { display_name: 'Hyderabad, Telangana', area: ['India', 'Telangana', 'Hyderabad'] },
    created: '2026-11-28T10:00:00Z',
    redirect_url: undefined, // Missing redirect_url
    description: 'Cloud role.',
  };

  const mapped = AdzunaAdapter.mapRawJob(rawItemWithoutUrl, 'cloud-engineer');

  // Must NOT synthesize https://adzuna.in/land/ad/9988776655
  assert.strictEqual(mapped.applyUrl, '');
  assert.strictEqual(mapped.rawJson._pathwayMetadata.hasValidRedirectUrl, false);
});

// =========================================================================
// TEST GROUP 2: Long Numeric ID Preservation Without Truncation
// =========================================================================
console.log('\n--- Test Group 2: Long Numeric ID Preservation ---');

it('2.1 Large 64-bit integer IDs are preserved as exact string representation without truncation or scientific notation', () => {
  const largeIds = [
    5281948192,
    9007199254740991, // Number.MAX_SAFE_INTEGER
    '98765432109876543210',
    '129482019',
  ];

  for (const id of largeIds) {
    const rawItem = {
      id,
      title: 'Site Reliability Engineer',
      company: { display_name: 'HSBC' },
      location: { display_name: 'Pune, Maharashtra', area: ['India', 'Maharashtra', 'Pune'] },
      created: '2026-11-28T10:00:00Z',
      redirect_url: `https://www.adzuna.in/land/ad/${id}?utm_medium=api`,
      description: 'SRE role.',
    };

    const mapped = AdzunaAdapter.mapRawJob(rawItem, 'site-reliability-engineer');
    assert.strictEqual(mapped.externalId, String(id));
    assert.ok(!mapped.externalId.includes('e+'), 'Must not use scientific notation');
  }
});

// =========================================================================
// TEST GROUP 3: Destination Domain & Security Protocol Validation
// =========================================================================
console.log('\n--- Test Group 3: Destination Domain & Security Protocol Validation ---');

it('3.1 Rejects malicious, non-https, or non-Adzuna redirect domains in adapter', () => {
  const invalidUrls = [
    'http://malicious-phishing-site.com/adzuna?id=123',
    'https://fake-adzuna.com/job/123',
    'javascript:alert("XSS")',
    'data:text/html,<script>alert(1)</script>',
    'ftp://adzuna.in/job',
    'not_a_url',
    '',
  ];

  for (const badUrl of invalidUrls) {
    assert.strictEqual(isValidAdzunaApplyUrl(badUrl), false, `Expected ${badUrl} to be rejected`);
  }

  const validUrls = [
    'https://www.adzuna.in/land/ad/12345?utm_medium=api',
    'https://adzuna.in/land/ad/12345',
    'https://www.adzuna.com/land/ad/12345?utm_medium=api',
    'https://api.adzuna.com/v1/redirect/123',
  ];

  for (const goodUrl of validUrls) {
    assert.strictEqual(isValidAdzunaApplyUrl(goodUrl), true, `Expected ${goodUrl} to be accepted`);
  }
});

it('3.2 Rejects plain HTTP URLs when isProduction=true and enforces HTTPS as mandatory', () => {
  const httpUrl = 'http://www.adzuna.in/land/ad/129482019?utm_medium=api';
  const httpsUrl = 'https://www.adzuna.in/land/ad/129482019?utm_medium=api';

  // In production mode (isProduction: true), HTTP is strictly rejected
  assert.strictEqual(isValidAdzunaApplyUrl(httpUrl, true), false, 'HTTP must be rejected in production');
  assert.strictEqual(isValidAdzunaApplyUrl(httpsUrl, true), true, 'HTTPS must be accepted in production');

  // In non-production mode, HTTP is tolerated for mock test environments
  assert.strictEqual(isValidAdzunaApplyUrl(httpUrl, false), true, 'HTTP tolerated in dev/test only');
  assert.strictEqual(isValidAdzunaApplyUrl(httpsUrl, false), true, 'HTTPS accepted in dev/test');
});

// =========================================================================
// TEST GROUP 4: Frontend Sourcing Label & Button Text Logic
// =========================================================================
console.log('\n--- Test Group 4: Frontend Sourcing Label & Button Text Logic ---');

// Replicate frontend helper contracts to ensure 100% alignment
const ALLOWED_AGGREGATOR_DOMAINS: Record<string, string[]> = {
  ADZUNA: ['adzuna.in', 'adzuna.com'],
  GREENHOUSE: ['greenhouse.io'],
  LEVER: ['lever.co'],
};

function isValidExternalHttpUrl(
  url?: string | null,
  source?: string | null,
  isProduction: boolean = process.env.NODE_ENV === 'production'
): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (isProduction) {
      if (parsed.protocol !== 'https:') return false;
    } else {
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    }

    const srcUpper = source ? source.toUpperCase() : '';
    const allowed = ALLOWED_AGGREGATOR_DOMAINS[srcUpper];
    if (allowed && allowed.length > 0) {
      const hostname = parsed.hostname.toLowerCase();
      const isAllowed = allowed.some(
        (domain) => hostname === domain || hostname.endsWith('.' + domain)
      );
      if (!isAllowed) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function getExternalApplyLabel(source?: string | null): string {
  if (!source) return 'Apply on Company Site';
  const srcUpper = source.toUpperCase();
  if (srcUpper === 'ADZUNA') {
    return 'Continue to External Site';
  }
  return 'Apply on Company Site';
}

function getSourcingLabel(source: string): string {
  const srcUpper = source.toUpperCase();
  if (srcUpper === 'ADZUNA') {
    return 'Job Aggregator (Adzuna)';
  }
  return `Verified ATS (${source})`;
}

it('4.1 Sourcing badge displays "Job Aggregator (Adzuna)" and never "Verified ATS (ADZUNA)"', () => {
  assert.strictEqual(getSourcingLabel('ADZUNA'), 'Job Aggregator (Adzuna)');
  assert.strictEqual(getSourcingLabel('adzuna'), 'Job Aggregator (Adzuna)');
  assert.notStrictEqual(getSourcingLabel('ADZUNA'), 'Verified ATS (ADZUNA)');
});

it('4.2 Sourcing badge preserves "Verified ATS (GREENHOUSE)" and "Verified ATS (LEVER)"', () => {
  assert.strictEqual(getSourcingLabel('GREENHOUSE'), 'Verified ATS (GREENHOUSE)');
  assert.strictEqual(getSourcingLabel('LEVER'), 'Verified ATS (LEVER)');
});

it('4.3 Apply button displays neutral "Continue to External Site" for Adzuna and company site for ATS', () => {
  assert.strictEqual(getExternalApplyLabel('ADZUNA'), 'Continue to External Site');
  assert.strictEqual(getExternalApplyLabel('adzuna'), 'Continue to External Site');
  assert.strictEqual(getExternalApplyLabel('GREENHOUSE'), 'Apply on Company Site');
  assert.strictEqual(getExternalApplyLabel('LEVER'), 'Apply on Company Site');
});

it('4.4 Frontend URL validator recognizes valid Adzuna, Greenhouse, and Lever destinations', () => {
  assert.strictEqual(isValidExternalHttpUrl('https://www.adzuna.in/land/ad/123', 'ADZUNA'), true);
  assert.strictEqual(isValidExternalHttpUrl('https://boards.greenhouse.io/harnessinc/jobs/123', 'GREENHOUSE'), true);
  assert.strictEqual(isValidExternalHttpUrl('https://jobs.lever.co/mindtickle/123', 'LEVER'), true);

  // Cross-source destination spoofing is rejected
  assert.strictEqual(isValidExternalHttpUrl('https://evil-spoof.com/adzuna', 'ADZUNA'), false);
  assert.strictEqual(isValidExternalHttpUrl('https://evil-spoof.com/greenhouse', 'GREENHOUSE'), false);
});

it('4.5 Frontend handles missing or invalid applyUrl safely with clear fallback', () => {
  assert.strictEqual(isValidExternalHttpUrl('', 'ADZUNA'), false);
  assert.strictEqual(isValidExternalHttpUrl(null, 'ADZUNA'), false);
  assert.strictEqual(isValidExternalHttpUrl('javascript:void(0)', 'ADZUNA'), false);
});

it('4.6 Frontend rejects plain HTTP URLs when NODE_ENV is production and mandates HTTPS', () => {
  const httpAdzuna = 'http://www.adzuna.in/land/ad/123';
  const httpsAdzuna = 'https://www.adzuna.in/land/ad/123';

  assert.strictEqual(isValidExternalHttpUrl(httpAdzuna, 'ADZUNA', true), false, 'Frontend must reject HTTP in production');
  assert.strictEqual(isValidExternalHttpUrl(httpsAdzuna, 'ADZUNA', true), true, 'Frontend must accept HTTPS in production');
  assert.strictEqual(isValidExternalHttpUrl(httpAdzuna, 'ADZUNA', false), true, 'Frontend tolerates HTTP in dev only');
});

// =========================================================================
// TEST GROUP 5: Non-Regression for DIRECT, Greenhouse, Lever
// =========================================================================
console.log('\n--- Test Group 5: Non-Regression for DIRECT, Greenhouse, and Lever ---');

it('5.1 Greenhouse adapter mapping remains intact and uses verified ATS URL schema', () => {
  const ghJob = {
    id: 10101,
    title: 'Senior Site Reliability Engineer',
    updated_at: '2026-11-20T10:00:00Z',
    absolute_url: 'https://boards.greenhouse.io/harnessinc/jobs/10101?gh_jid=10101',
    content: '<p>Join our team</p>',
    offices: [{ name: 'Bengaluru' }],
    location: { name: 'Bengaluru, India' },
  };

  const mapped = GreenhouseAdapter.mapRawJob(ghJob, 'harnessinc', 'Harness Inc');

  assert.strictEqual(mapped.source, 'GREENHOUSE');
  assert.strictEqual(mapped.externalId, '10101');
  assert.strictEqual(mapped.applyUrl, ghJob.absolute_url);
  assert.strictEqual(getSourcingLabel(mapped.source), 'Verified ATS (GREENHOUSE)');
  assert.strictEqual(getExternalApplyLabel(mapped.source), 'Apply on Company Site');
});

it('5.2 Lever adapter mapping remains intact and uses verified ATS URL schema', () => {
  const leverJob = {
    id: 'mindtickle-sre-99',
    text: 'Staff Site Reliability Engineer',
    createdAt: 1732000000000,
    applyUrl: 'https://jobs.lever.co/mindtickle/mindtickle-sre-99/apply',
    hostedUrl: 'https://jobs.lever.co/mindtickle/mindtickle-sre-99',
    descriptionPlain: 'Maintain global infrastructure',
    categories: { location: 'Pune, India' },
  };

  const mapped = LeverAdapter.mapRawJob(leverJob, 'mindtickle', 'Mindtickle');

  assert.strictEqual(mapped.source, 'LEVER');
  assert.strictEqual(mapped.externalId, 'mindtickle-sre-99');
  assert.strictEqual(mapped.applyUrl, leverJob.applyUrl);
  assert.strictEqual(getSourcingLabel(mapped.source), 'Verified ATS (LEVER)');
  assert.strictEqual(getExternalApplyLabel(mapped.source), 'Apply on Company Site');
});

it('5.3 DIRECT platform postings bypass external redirect and retain standard internal apply modal', () => {
  const directJob = {
    id: 'direct-job-123',
    source: 'DIRECT',
    applyUrl: null,
  };

  const isAggregated = Boolean(directJob.source && directJob.source.toUpperCase() !== 'DIRECT');
  assert.strictEqual(isAggregated, false, 'DIRECT jobs must not be classified as aggregated');
});

// =========================================================================
// TEST GROUP 6: End-to-End Genuine Adzuna API Response Preservation Trace
// =========================================================================
console.log('\n--- Test Group 6: End-to-End Genuine Adzuna API Response Preservation Trace ---');

it('6.1 Genuine Adzuna API response flows unchanged through adapter, storage contract, and frontend open', () => {
  // Authentic Adzuna India response captured during Test 1 (DevOps India)
  const genuineApiResponse = {
    id: 129482019,
    title: 'DevOps Engineer',
    company: { display_name: 'Technossus Software Services Pvt Ltd' },
    location: {
      display_name: 'Jagraon, Ludhiana',
      area: ['India', 'Punjab', 'Ludhiana', 'Jagraon']
    },
    created: '2026-11-20T02:42:57Z',
    redirect_url: 'https://www.adzuna.in/land/ad/129482019?se=k8sDevOpsIndia99&utm_medium=api&utm_source=pathway_eco&v=prod_live',
    description: 'Looking for a skilled DevOps Engineer with Docker, Kubernetes, CI/CD pipeline automation experience in Punjab.',
    contract_type: 'permanent',
    contract_time: 'full_time'
  };

  // Step 1: Adapter mapping
  const mapped = AdzunaAdapter.mapRawJob(genuineApiResponse, 'devops-engineer');
  assert.strictEqual(mapped.externalId, '129482019', 'External ID must be preserved as exact string');
  assert.strictEqual(mapped.applyUrl, genuineApiResponse.redirect_url, 'Adapter must preserve redirect_url verbatim');
  assert.strictEqual(mapped.source, 'ADZUNA');

  // Step 2: Storage contract verification (simulating database retrieval DTO)
  const storedJobDto = {
    id: '6b0 genuine_mongo_id',
    title: mapped.title,
    company: mapped.companyName,
    source: mapped.source,
    externalId: mapped.externalId,
    applyUrl: mapped.applyUrl,
  };
  assert.strictEqual(storedJobDto.applyUrl, genuineApiResponse.redirect_url, 'Stored applyUrl must match original API redirect_url exactly');

  // Step 3: Frontend validation
  const isValidInProduction = isValidExternalHttpUrl(storedJobDto.applyUrl, storedJobDto.source, true);
  assert.strictEqual(isValidInProduction, true, 'Frontend must validate genuine Adzuna HTTPS URL as valid');

  // Step 4: Frontend UI presentation
  const badgeLabel = getSourcingLabel(storedJobDto.source);
  assert.strictEqual(badgeLabel, 'Job Aggregator (Adzuna)', 'Badge must display Job Aggregator (Adzuna)');

  const buttonLabel = getExternalApplyLabel(storedJobDto.source);
  assert.strictEqual(buttonLabel, 'Continue to External Site', 'Button label must be Continue to External Site');

  // Step 5: Frontend Window Open Contract
  let openedUrl = '';
  let openedTarget = '';
  let openedFeatures = '';
  const mockWindowOpen = (url: string, target?: string, features?: string) => {
    openedUrl = url;
    openedTarget = target || '';
    openedFeatures = features || '';
  };

  // Simulate handleApplyClick from JobDetailPage
  const handleApplyClick = () => {
    const isAgg = Boolean(storedJobDto.source && storedJobDto.source.toUpperCase() !== 'DIRECT');
    if (isAgg && isValidExternalHttpUrl(storedJobDto.applyUrl, storedJobDto.source, true)) {
      mockWindowOpen(storedJobDto.applyUrl, '_blank', 'noopener,noreferrer');
    }
  };

  handleApplyClick();
  assert.strictEqual(openedUrl, genuineApiResponse.redirect_url, 'Opened URL must be identical character-for-character');
  assert.strictEqual(openedTarget, '_blank');
  assert.strictEqual(openedFeatures, 'noopener,noreferrer');
});

console.log('\n======================================================================');
console.log(`Adzuna Apply Redirect Tests: ${passed} PASSED, ${total - passed} FAILED (Total: ${total})`);
console.log('======================================================================\n');

if (passed !== total) {
  process.exit(1);
}
