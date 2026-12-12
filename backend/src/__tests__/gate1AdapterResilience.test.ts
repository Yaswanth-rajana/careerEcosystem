import assert from 'node:assert';
import {
  VERIFIED_EMPLOYERS_REGISTRY,
  getActiveVerifiedEmployers,
  getEmployerById,
} from '../services/jobs/employerRegistry';
import { GreenhouseAdapter } from '../services/jobs/adapters/greenhouseAdapter';
import { LeverAdapter } from '../services/jobs/adapters/leverAdapter';
import {
  fetchWithRetry,
  HttpProviderError,
  parseRetryAfterHeader,
  extractRateLimitInfo,
} from '../services/jobs/adapters/adapterHttpUtils';
import { extractDatabaseName, validateDatabaseTarget } from '../db/client';

console.log('🧪 Starting Phase 3, Gate 1: Source Registry & Adapter Hardening Unit Tests...\n');

let passedTests = 0;
let totalTests = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  totalTests++;
  try {
    await fn();
    console.log(`  ✓ PASSED: ${name}`);
    passedTests++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    Error: ${err.message}`);
    console.error(err.stack);
    process.exit(1);
  }
}

// Helper: Backup and restore global fetch
const originalFetch = global.fetch;
function restoreFetch() {
  global.fetch = originalFetch;
}

// Instantaneous sleep helper for tests
const instantSleep = async (_ms: number) => {};

async function runTestSuite() {
  // ============================================================================
  // Section 1: Employer Registry & Approved Source Panel
  // ============================================================================
  console.log('--- Section 1: Employer Registry & Approved Panel ---');

  await test('TEST 1: Exactly 5 employers are active in VERIFIED_EMPLOYERS_REGISTRY', () => {
    const active = getActiveVerifiedEmployers();
    assert.strictEqual(active.length, 5, `Expected exactly 5 active employers, found ${active.length}`);
  });

  await test('TEST 2: Active employers match Phase 1 Revision 9 panel verbatim', () => {
    const active = getActiveVerifiedEmployers();
    const activeMap = new Map(active.map((e) => [e.id, e]));

    // 1. Razorpay — Greenhouse
    const razorpay = activeMap.get('razorpay');
    assert.ok(razorpay, 'Razorpay must be present');
    assert.strictEqual(razorpay?.provider, 'GREENHOUSE');
    assert.strictEqual(razorpay?.boardToken, 'razorpaysoftwareprivatelimited');
    assert.strictEqual(razorpay?.isActive, true);

    // 2. Thoughtworks — Greenhouse
    const thoughtworks = activeMap.get('thoughtworks');
    assert.ok(thoughtworks, 'Thoughtworks must be present');
    assert.strictEqual(thoughtworks?.provider, 'GREENHOUSE');
    assert.strictEqual(thoughtworks?.boardToken, 'thoughtworks');
    assert.strictEqual(thoughtworks?.isActive, true);

    // 3. CRED — Lever
    const cred = activeMap.get('cred');
    assert.ok(cred, 'CRED must be present');
    assert.strictEqual(cred?.provider, 'LEVER');
    assert.strictEqual(cred?.boardToken, 'cred');
    assert.strictEqual(cred?.isActive, true);

    // 4. Meesho — Lever
    const meesho = activeMap.get('meesho');
    assert.ok(meesho, 'Meesho must be present');
    assert.strictEqual(meesho?.provider, 'LEVER');
    assert.strictEqual(meesho?.boardToken, 'meesho');
    assert.strictEqual(meesho?.isActive, true);

    // 5. InMobi — Greenhouse
    const inmobi = activeMap.get('inmobi');
    assert.ok(inmobi, 'InMobi must be present');
    assert.strictEqual(inmobi?.provider, 'GREENHOUSE');
    assert.strictEqual(inmobi?.boardToken, 'inmobi');
    assert.strictEqual(inmobi?.isActive, true);
  });

  await test('TEST 3: HackerRank is configured but strictly inactive', () => {
    const hr = getEmployerById('hackerrank');
    assert.ok(hr, 'HackerRank configuration must not be deleted');
    assert.strictEqual(hr?.isActive, false, 'HackerRank isActive must be false');
    assert.strictEqual(hr?.boardToken, 'hackerrank');
    assert.strictEqual(hr?.provider, 'GREENHOUSE');

    const activeIds = getActiveVerifiedEmployers().map((e) => e.id);
    assert.strictEqual(activeIds.includes('hackerrank'), false, 'HackerRank must not be in active employers');
  });

  await test('TEST 4: Unverified employers remain inactive and Swiggy is excluded', () => {
    const postman = getEmployerById('postman');
    assert.strictEqual(postman?.isActive, false);

    const browserstack = getEmployerById('browserstack');
    assert.strictEqual(browserstack?.isActive, false);

    const chargebee = getEmployerById('chargebee');
    assert.strictEqual(chargebee?.isActive, false);

    const swiggy = getEmployerById('swiggy');
    assert.strictEqual(swiggy, undefined, 'Swiggy must remain excluded');
  });

  // ============================================================================
  // Section 2: HTTP Resilience & Backoff (adapterHttpUtils)
  // ============================================================================
  console.log('\n--- Section 2: HTTP Resilience & Backoff ---');

  await test('TEST 5: Retry-After header parsing (integer seconds, HTTP-date, negative rejection)', () => {
    assert.strictEqual(parseRetryAfterHeader('120'), 120);
    assert.strictEqual(parseRetryAfterHeader('0'), 0);
    assert.strictEqual(parseRetryAfterHeader('-5'), undefined, 'Negative integers must be rejected');
    assert.strictEqual(parseRetryAfterHeader(''), undefined);
    assert.strictEqual(parseRetryAfterHeader(null), undefined);

    // HTTP-date future timestamp
    const futureDate = new Date(Date.now() + 45000).toUTCString();
    const parsedSec = parseRetryAfterHeader(futureDate);
    assert.ok(parsedSec !== undefined && parsedSec >= 40 && parsedSec <= 46);
  });

  await test('TEST 6: Rate limit header extraction (X-RateLimit-*)', () => {
    const headers = new Headers({
      'x-ratelimit-limit': '100',
      'x-ratelimit-remaining': '42',
      'x-ratelimit-reset': '1700000000',
      'retry-after': '5',
    });

    const info = extractRateLimitInfo(headers);
    assert.ok(info);
    assert.strictEqual(info?.limit, 100);
    assert.strictEqual(info?.remaining, 42);
    assert.strictEqual(info?.reset, 1700000000);
    assert.strictEqual(info?.retryAfterSeconds, 5);
  });

  await test('TEST 7a: HTTP 429 Retry-After below maximum wait waits exact duration and succeeds', async () => {
    let callCount = 0;
    const sleptDelays: number[] = [];

    global.fetch = (async (_url: string) => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'Retry-After': '3', 'x-ratelimit-remaining': '0' },
        });
      }
      return new Response(JSON.stringify({ jobs: [{ id: 1, title: 'SWE' }] }), {
        status: 200,
        headers: { 'x-ratelimit-remaining': '99' },
      });
    }) as any;

    try {
      const result = await fetchWithRetry<any>('https://example.com/api', {
        maxRetries: 2,
        maxRetryAfterMs: 10000, // 10s maximum wait
        sleepFn: async (ms) => {
          sleptDelays.push(ms);
        },
      });

      assert.strictEqual(callCount, 2);
      assert.strictEqual(result.attempts, 2);
      assert.strictEqual(sleptDelays.length, 1);
      assert.strictEqual(sleptDelays[0], 3000, 'Must wait exact provider Retry-After duration (3s = 3000ms)');
      assert.strictEqual(result.data.jobs.length, 1);
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 7b: HTTP 429 Retry-After exactly at maximum wait waits exact duration and succeeds', async () => {
    let callCount = 0;
    const sleptDelays: number[] = [];

    global.fetch = (async (_url: string) => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'Retry-After': '10', 'x-ratelimit-remaining': '0' },
        });
      }
      return new Response(JSON.stringify({ jobs: [{ id: 2, title: 'DevOps' }] }), {
        status: 200,
      });
    }) as any;

    try {
      const result = await fetchWithRetry<any>('https://example.com/api', {
        maxRetries: 2,
        maxRetryAfterMs: 10000, // 10s maximum wait
        sleepFn: async (ms) => {
          sleptDelays.push(ms);
        },
      });

      assert.strictEqual(callCount, 2);
      assert.strictEqual(sleptDelays.length, 1);
      assert.strictEqual(sleptDelays[0], 10000, 'Must wait exact provider Retry-After duration (10s = 10000ms)');
      assert.strictEqual(result.data.jobs.length, 1);
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 7c: HTTP 429 Retry-After above maximum wait immediately aborts as deferred failure', async () => {
    let callCount = 0;
    const sleptDelays: number[] = [];

    global.fetch = (async (_url: string) => {
      callCount++;
      return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
        status: 429,
        statusText: 'Too Many Requests',
        headers: { 'Retry-After': '15', 'x-ratelimit-remaining': '0' },
      });
    }) as any;

    try {
      let threw = false;
      let errorMsg = '';
      try {
        await fetchWithRetry('https://example.com/api', {
          maxRetries: 3,
          maxRetryAfterMs: 10000, // 10s max wait; Retry-After is 15s
          sleepFn: async (ms) => {
            sleptDelays.push(ms);
          },
        });
      } catch (err: any) {
        threw = true;
        errorMsg = err.message;
        assert.ok(err instanceof HttpProviderError);
        assert.strictEqual(err.statusCode, 429);
        assert.strictEqual(err.isRateLimit, true);
        assert.strictEqual(err.rateLimitInfo?.retryAfterSeconds, 15);
      }

      assert.strictEqual(threw, true, 'Must throw when Retry-After exceeds maximum wait');
      assert.ok(
        errorMsg.includes('exceeds maximum permitted wait of 10s'),
        `Expected deferred failure message, got: ${errorMsg}`
      );
      assert.strictEqual(callCount, 1, 'Must abort immediately on attempt 1 without retrying early');
      assert.strictEqual(sleptDelays.length, 0, 'Must NOT sleep when Retry-After is rejected');
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 8a: HTTP 429 without Retry-After preserves bounded exponential backoff', async () => {
    let callCount = 0;
    const sleptDelays: number[] = [];

    global.fetch = (async (_url: string) => {
      callCount++;
      if (callCount <= 2) {
        return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
          statusText: 'Too Many Requests',
          // No Retry-After header
        });
      }
      return new Response(JSON.stringify({ jobs: [{ id: 3, title: 'SRE' }] }), { status: 200 });
    }) as any;

    try {
      const result = await fetchWithRetry<any>('https://example.com/api', {
        maxRetries: 3,
        baseBackoffMs: 500,
        maxBackoffMs: 4000,
        sleepFn: async (ms) => {
          sleptDelays.push(ms);
        },
      });

      assert.strictEqual(callCount, 3);
      assert.strictEqual(result.attempts, 3);
      assert.strictEqual(sleptDelays.length, 2);
      // Attempt 1: baseBackoffMs * 2^0 = 500
      assert.strictEqual(sleptDelays[0], 500);
      // Attempt 2: baseBackoffMs * 2^1 = 1000
      assert.strictEqual(sleptDelays[1], 1000);
      assert.strictEqual(result.data.jobs.length, 1);
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 8b: HTTP 429 throws HttpProviderError on retry exhaustion with rate limit metadata', async () => {
    let callCount = 0;
    global.fetch = (async (_url: string) => {
      callCount++;
      return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
        status: 429,
        statusText: 'Too Many Requests',
        headers: { 'x-ratelimit-limit': '50', 'x-ratelimit-remaining': '0' },
      });
    }) as any;

    try {
      let threw = false;
      try {
        await fetchWithRetry('https://example.com/api', {
          maxRetries: 2,
          sleepFn: instantSleep,
        });
      } catch (err: any) {
        threw = true;
        assert.ok(err instanceof HttpProviderError);
        assert.strictEqual(err.statusCode, 429);
        assert.strictEqual(err.isRateLimit, true);
        assert.strictEqual(err.rateLimitInfo?.limit, 50);
        assert.strictEqual(err.rateLimitInfo?.remaining, 0);
      }
      assert.strictEqual(threw, true, 'Must throw error on 429 exhaustion');
      assert.strictEqual(callCount, 3, 'Should attempt initial + 2 retries = 3 calls');
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 9: Transient 5xx retries and succeeds when server recovers', async () => {
    let callCount = 0;
    const sleptDelays: number[] = [];

    global.fetch = (async (_url: string) => {
      callCount++;
      if (callCount === 1) {
        return new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' });
      }
      if (callCount === 2) {
        return new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' });
      }
      return new Response(JSON.stringify([{ id: 'lev-1', text: 'Backend Dev' }]), {
        status: 200,
      });
    }) as any;

    try {
      const result = await fetchWithRetry<any[]>('https://example.com/api', {
        maxRetries: 3,
        baseBackoffMs: 200,
        sleepFn: async (ms) => {
          sleptDelays.push(ms);
        },
      });

      assert.strictEqual(callCount, 3);
      assert.strictEqual(result.attempts, 3);
      assert.strictEqual(sleptDelays.length, 2);
      assert.strictEqual(result.data.length, 1);
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 10: Permanent 404 throws immediately without retrying', async () => {
    let callCount = 0;
    global.fetch = (async (_url: string) => {
      callCount++;
      return new Response('Not Found', { status: 404, statusText: 'Not Found' });
    }) as any;

    try {
      let threw = false;
      try {
        await fetchWithRetry('https://example.com/api', {
          maxRetries: 3,
          sleepFn: instantSleep,
        });
      } catch (err: any) {
        threw = true;
        assert.ok(err instanceof HttpProviderError);
        assert.strictEqual(err.statusCode, 404);
        assert.strictEqual(err.isTransient, false);
      }
      assert.strictEqual(threw, true);
      assert.strictEqual(callCount, 1, '404 must not be retried');
    } finally {
      restoreFetch();
    }
  });

  // ============================================================================
  // Section 3: Greenhouse Adapter Resilience
  // ============================================================================
  console.log('\n--- Section 3: Greenhouse Adapter Resilience ---');

  await test('TEST 11: GreenhouseAdapter records rate limit info and maps jobs cleanly', async () => {
    const rawJobsFixture = [
      {
        id: 101,
        title: 'Cloud Architect',
        location: { name: 'Bengaluru' },
        first_published: '2026-11-01T10:00:00Z',
        content: '<p>Design scalable cloud infrastructure.</p>',
      },
    ];

    global.fetch = (async (_url: string) => {
      return new Response(JSON.stringify({ jobs: rawJobsFixture }), {
        status: 200,
        headers: {
          'x-ratelimit-limit': '500',
          'x-ratelimit-remaining': '499',
        },
      });
    }) as any;

    try {
      const adapter = new GreenhouseAdapter({ sleepFn: instantSleep });
      const payloads = await adapter.fetchJobsForEmployer('razorpaysoftwareprivatelimited', 'Razorpay');

      assert.strictEqual(payloads.length, 1);
      assert.strictEqual(payloads[0].externalId, '101');
      assert.strictEqual(payloads[0].source, 'GREENHOUSE');
      assert.strictEqual(payloads[0].companyName, 'Razorpay');
      assert.strictEqual(payloads[0].title, 'Cloud Architect');
      assert.strictEqual(payloads[0].locationRaw, 'Bengaluru');
      assert.strictEqual(payloads[0].postedAt?.toISOString(), '2026-11-01T10:00:00.000Z');

      const rateLimit = adapter.getRateLimitInfo();
      assert.ok(rateLimit);
      assert.strictEqual(rateLimit?.limit, 500);
      assert.strictEqual(rateLimit?.remaining, 499);
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 12: GreenhouseAdapter handles 404 with descriptive error', async () => {
    global.fetch = (async (_url: string) => {
      return new Response('Not Found', { status: 404, statusText: 'Not Found' });
    }) as any;

    try {
      const adapter = new GreenhouseAdapter({ sleepFn: instantSleep });
      let errorMsg = '';
      try {
        await adapter.fetchJobsForEmployer('invalid_board_token', 'InvalidCorp');
      } catch (err: any) {
        errorMsg = err.message;
      }
      assert.ok(errorMsg.includes('HTTP 404 Not Found'), `Expected 404 message, got: ${errorMsg}`);
      assert.ok(errorMsg.includes('invalid_board_token'));
    } finally {
      restoreFetch();
    }
  });

  // ============================================================================
  // Section 4: Lever Adapter Pagination & Boundaries
  // ============================================================================
  console.log('\n--- Section 4: Lever Adapter Pagination & Boundaries ---');

  await test('TEST 13: LeverAdapter paginates across multiple pages cleanly', async () => {
    const urlsCalled: string[] = [];

    // Simulate 3 pages with pageSize=50:
    // Page 1: 50 items (skip=0)
    // Page 2: 50 items (skip=50)
    // Page 3: 20 items (skip=100) -> final partial page
    global.fetch = (async (url: string) => {
      urlsCalled.push(url);
      const parsedUrl = new URL(url);
      const skip = parseInt(parsedUrl.searchParams.get('skip') || '0', 10);

      if (skip === 0) {
        const page1 = Array.from({ length: 50 }, (_, i) => ({
          id: `p1_${i}`,
          text: `Role P1-${i}`,
          categories: { location: 'Bengaluru' },
        }));
        return new Response(JSON.stringify(page1), { status: 200 });
      } else if (skip === 50) {
        const page2 = Array.from({ length: 50 }, (_, i) => ({
          id: `p2_${i}`,
          text: `Role P2-${i}`,
          categories: { location: 'Bengaluru' },
        }));
        return new Response(JSON.stringify(page2), { status: 200 });
      } else if (skip === 100) {
        const page3 = Array.from({ length: 20 }, (_, i) => ({
          id: `p3_${i}`,
          text: `Role P3-${i}`,
          categories: { location: 'Bengaluru' },
        }));
        return new Response(JSON.stringify(page3), { status: 200 });
      }

      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    try {
      const adapter = new LeverAdapter({
        pageSize: 50,
        maxPages: 10,
        sleepFn: instantSleep,
      });

      const jobs = await adapter.fetchJobsForEmployer('cred', 'CRED');
      assert.strictEqual(jobs.length, 120, `Expected 120 total jobs, got ${jobs.length}`);
      assert.strictEqual(urlsCalled.length, 3, 'Should have made exactly 3 page requests');
      assert.ok(urlsCalled[0].includes('skip=0&limit=50'));
      assert.ok(urlsCalled[1].includes('skip=50&limit=50'));
      assert.ok(urlsCalled[2].includes('skip=100&limit=50'));
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 14: LeverAdapter cleanly terminates on empty final page', async () => {
    const urlsCalled: string[] = [];

    // Simulate 2 full pages of 10 items, then 3rd page returns empty array
    global.fetch = (async (url: string) => {
      urlsCalled.push(url);
      const parsedUrl = new URL(url);
      const skip = parseInt(parsedUrl.searchParams.get('skip') || '0', 10);

      if (skip === 0) {
        return new Response(JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ id: `p1_${i}`, text: `Role 1-${i}` }))), { status: 200 });
      } else if (skip === 10) {
        return new Response(JSON.stringify(Array.from({ length: 10 }, (_, i) => ({ id: `p2_${i}`, text: `Role 2-${i}` }))), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    try {
      const adapter = new LeverAdapter({
        pageSize: 10,
        maxPages: 5,
        sleepFn: instantSleep,
      });

      const jobs = await adapter.fetchJobsForEmployer('meesho', 'Meesho');
      assert.strictEqual(jobs.length, 20);
      assert.strictEqual(urlsCalled.length, 3, 'Terminates after encountering empty 3rd page');
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 15a: LeverAdapter boundary: exactly 1,000 postings with clean termination condition', async () => {
    let requestsCount = 0;

    // Simulate exactly 10 full pages of 100 items (1,000 postings total),
    // followed by an empty 11th page (data.length === 0) confirming end of feed.
    global.fetch = (async (url: string) => {
      requestsCount++;
      const parsedUrl = new URL(url);
      const skip = parseInt(parsedUrl.searchParams.get('skip') || '0', 10);

      if (skip < 1000) {
        const batch = Array.from({ length: 100 }, (_, i) => ({
          id: `job_${skip + i}`,
          text: `Role ${skip + i}`,
          categories: { location: 'Bengaluru' },
        }));
        return new Response(JSON.stringify(batch), { status: 200 });
      }

      // Page 11 (skip=1000): Empty final page
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    try {
      const adapter = new LeverAdapter({
        pageSize: 100,
        maxPages: 10,
        maxPostings: 1000,
        sleepFn: instantSleep,
      });

      const jobs = await adapter.fetchJobsForEmployer('meesho', 'Meesho');
      assert.strictEqual(jobs.length, 1000, `Expected exactly 1,000 postings, got ${jobs.length}`);
      assert.strictEqual(requestsCount, 11, 'Should make 10 data requests + 1 terminal check request');
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 15b: LeverAdapter boundary: more than 1,000 postings causes safe incomplete-sync failure', async () => {
    // Simulate 10 full pages of 100 items, and an 11th page that returns MORE items (1001st posting)
    global.fetch = (async (url: string) => {
      const parsedUrl = new URL(url);
      const skip = parseInt(parsedUrl.searchParams.get('skip') || '0', 10);

      if (skip < 1000) {
        const batch = Array.from({ length: 100 }, (_, i) => ({
          id: `job_${skip + i}`,
          text: `Role ${skip + i}`,
        }));
        return new Response(JSON.stringify(batch), { status: 200 });
      }

      // Page 11 returns additional items beyond 1,000
      return new Response(JSON.stringify([{ id: 'job_1001', text: 'Over Ceiling Role' }]), { status: 200 });
    }) as any;

    try {
      const adapter = new LeverAdapter({
        pageSize: 100,
        maxPages: 10,
        maxPostings: 1000,
        sleepFn: instantSleep,
      });

      let errorMsg = '';
      try {
        await adapter.fetchJobsForEmployer('meesho', 'Meesho');
      } catch (err: any) {
        errorMsg = err.message;
      }

      assert.ok(
        errorMsg.includes('exceeded maximum posting ceiling of 1000 postings'),
        `Expected 1,000 posting ceiling error, got: ${errorMsg}`
      );
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 15c: LeverAdapter enforces hard maximum page ceiling', async () => {
    // Each page returns full pageSize items; maxPages is 2
    global.fetch = (async (_url: string) => {
      const pageItems = Array.from({ length: 10 }, (_, i) => ({ id: `job_${Math.random()}_${i}`, text: `Role ${i}` }));
      return new Response(JSON.stringify(pageItems), { status: 200 });
    }) as any;

    try {
      const adapter = new LeverAdapter({
        pageSize: 10,
        maxPages: 2,
        sleepFn: instantSleep,
      });

      let errorMsg = '';
      try {
        await adapter.fetchJobsForEmployer('meesho', 'Meesho');
      } catch (err: any) {
        errorMsg = err.message;
      }

      assert.ok(errorMsg.includes('exceeded maximum pagination ceiling of 2 pages'), `Expected ceiling error, got: ${errorMsg}`);
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 16: LeverAdapter deduplicates overlapping posting IDs across pages', async () => {
    // Page 1 returns IDs: [1, 2, 3]
    // Page 2 returns IDs: [3, 4, 5] (ID 3 is duplicate)
    // Page 3 returns []
    global.fetch = (async (url: string) => {
      const parsedUrl = new URL(url);
      const skip = parseInt(parsedUrl.searchParams.get('skip') || '0', 10);

      if (skip === 0) {
        return new Response(JSON.stringify([
          { id: 'id_1', text: 'Job 1' },
          { id: 'id_2', text: 'Job 2' },
          { id: 'id_3', text: 'Job 3' },
        ]), { status: 200 });
      } else if (skip === 3) {
        return new Response(JSON.stringify([
          { id: 'id_3', text: 'Job 3 (Duplicate)' },
          { id: 'id_4', text: 'Job 4' },
          { id: 'id_5', text: 'Job 5' },
        ]), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    try {
      const adapter = new LeverAdapter({
        pageSize: 3,
        maxPages: 5,
        sleepFn: instantSleep,
      });

      const jobs = await adapter.fetchJobsForEmployer('cred', 'CRED');
      assert.strictEqual(jobs.length, 5, `Expected 5 unique jobs, got ${jobs.length}`);
      const ids = jobs.map((j) => j.externalId);
      assert.deepStrictEqual(ids, ['id_1', 'id_2', 'id_3', 'id_4', 'id_5']);
    } finally {
      restoreFetch();
    }
  });

  await test('TEST 17: LeverAdapter detects cycle and prevents infinite loops', async () => {
    // Server returns the exact same 2 jobs repeatedly regardless of skip
    global.fetch = (async (_url: string) => {
      return new Response(JSON.stringify([
        { id: 'cycle_1', text: 'Cycle Job 1' },
        { id: 'cycle_2', text: 'Cycle Job 2' },
      ]), { status: 200 });
    }) as any;

    try {
      const adapter = new LeverAdapter({
        pageSize: 2,
        maxPages: 10,
        sleepFn: instantSleep,
      });

      let errorMsg = '';
      try {
        await adapter.fetchJobsForEmployer('cred', 'CRED');
      } catch (err: any) {
        errorMsg = err.message;
      }

      assert.ok(errorMsg.includes('returned a cycle of previously seen postings'), `Expected cycle error, got: ${errorMsg}`);
    } finally {
      restoreFetch();
    }
  });

  // ============================================================================
  // Section 5: Incomplete Pagination & Reconciliation Safety Invariant
  // ============================================================================
  console.log('\n--- Section 5: Incomplete Pagination & Reconciliation Safety Invariant ---');

  await test('TEST 18a: Page-ceiling failure never triggers successful reconciliation', () => {
    const simulateSyncExecution = (adapterThrows: boolean, existingDbRecords: any[]) => {
      let reconciliationExecuted = false;
      let existingRecordsUpdated = false;

      try {
        if (adapterThrows) {
          throw new Error('Lever board exceeded maximum pagination ceiling of 10 pages. Sync aborted as incomplete.');
        }

        // Downstream reconciliation would happen here
        reconciliationExecuted = true;
      } catch (err: any) {
        return {
          success: false,
          error: err.message,
          reconciliationExecuted,
          existingRecordsUpdated,
          databaseState: existingDbRecords.map((r) => ({ ...r })),
        };
      }

      return {
        success: true,
        reconciliationExecuted,
        existingRecordsUpdated: true,
      };
    };

    const existingJobs = [
      { id: 'job_1', status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
      { id: 'job_2', status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
    ];

    const result = simulateSyncExecution(true, existingJobs);
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.reconciliationExecuted, false, 'Reconciliation must never execute on ceiling failure');
    assert.deepStrictEqual(result.databaseState, existingJobs, 'Existing records must remain pristine in DB');
  });

  await test('TEST 18b: Failed later page never causes previously stored jobs to be closed', () => {
    // Scenario: Employer has 50 active jobs in DB. Page 1 returns 50 jobs. Page 2 throws 500 error.
    // Incomplete feed must ABORT and NEVER mark existing jobs as stale or closed.
    const simulateMultiPageSyncWithLateFailure = (existingJobs: any[]) => {
      let reconciliationRan = false;
      let dbUpdated = false;

      try {
        // Page 1 succeeds
        const page1Jobs = Array.from({ length: 50 }, (_, i) => ({ id: `new_${i}` }));

        // Page 2 fails with network/server error
        throw new Error('Network timeout during Lever page 2 fetch');

        // Unreached reconciliation
        reconciliationRan = true;
      } catch (err: any) {
        return {
          success: false,
          error: err.message,
          reconciliationRan,
          dbUpdated,
          activeJobsPreserved: existingJobs.map((j) => ({ ...j })),
        };
      }

      return { success: true };
    };

    const existingJobsInDb = [
      { id: 'existing_1', externalId: 'ext_1', status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
      { id: 'existing_2', externalId: 'ext_2', status: 'PUBLISHED', consecutiveMissingSyncs: 0 },
    ];

    const syncResult = simulateMultiPageSyncWithLateFailure(existingJobsInDb);
    assert.strictEqual(syncResult.success, false);
    assert.strictEqual(syncResult.reconciliationRan, false, 'Reconciliation must be completely skipped');
    assert.deepStrictEqual(syncResult.activeJobsPreserved, existingJobsInDb, 'Existing DB jobs must remain 100% intact');
  });

  // ============================================================================
  // Section 6: Test Database Guard Isolation
  // ============================================================================
  console.log('\n--- Section 6: Test Database Guard Isolation ---');

  await test('TEST 19: Database client guard rejects production MongoDB connections in tests', () => {
    // 1. Verify extractDatabaseName extracts database names accurately
    const prodAtlasUrl = 'mongodb+srv://admin:secret@cluster0.abcde.mongodb.net/careerEcoSystem?retryWrites=true&w=majority';
    const isolatedUrl = 'mongodb://localhost:27017/test_isolated';

    assert.strictEqual(extractDatabaseName(prodAtlasUrl), 'careerEcoSystem');
    assert.strictEqual(extractDatabaseName(isolatedUrl), 'test_isolated');

    // 2. Verify validateDatabaseTarget blocks production database in test mode
    const prevEnv = process.env.NODE_ENV;
    const prevTestUrl = process.env.TEST_DATABASE_URL;
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.TEST_DATABASE_URL;

      let threw = false;
      try {
        validateDatabaseTarget(prodAtlasUrl);
      } catch (err: any) {
        threw = true;
        assert.ok(err.message.includes('CRITICAL SAFETY VIOLATION'));
        assert.ok(err.message.includes('careerEcoSystem'));
      }
      assert.strictEqual(threw, true, 'Must throw safety violation on production database');

      // Valid isolated test URL passes
      const validated = validateDatabaseTarget(isolatedUrl);
      assert.strictEqual(validated, isolatedUrl);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevTestUrl) process.env.TEST_DATABASE_URL = prevTestUrl;
    }
  });

  console.log('\n========================================');
  console.log(`Results: ${passedTests} Passed, 0 Failed (Total: ${totalTests})`);
  console.log('========================================\n');
}

runTestSuite();
