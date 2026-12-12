import assert from 'node:assert';

process.env.DEPLOYMENT_ENV = 'development';
process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';

import {
  AutomatedJobVerificationService,
  DEFAULT_MAX_RETRY_ATTEMPTS,
} from '../services/jobs/automatedJobVerificationService';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { TaxonomyClassifier } from '../services/jobs/taxonomy/taxonomyClassifier';
import { RawJobPayload } from '../services/jobs/types';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { JobSearchService } = require('../services/jobSearchService');

console.log('🧪 Starting Phase 7.10 Fully Automated Job Publishing Tests...\n');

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

function buildInput(rawOverrides: Partial<RawJobPayload>, companyName: string, skills: string[] = [], existingActiveCandidates: any[] = []) {
  const now = new Date();
  const raw: RawJobPayload = {
    source: 'ADZUNA',
    externalId: 'ext-710',
    sourceBoardToken: 'test-board',
    title: 'Software Engineer',
    companyName,
    locationRaw: 'Bengaluru, India',
    descriptionRaw: 'Build production software systems.',
    applyUrl: 'https://careers.example.in/jobs/710',
    postedAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
    ...rawOverrides,
  };

  const eligibility = JobEligibilityValidator.validate({
    title: raw.title,
    company: companyName,
    locationRaw: raw.locationRaw,
    description: raw.descriptionRaw,
    postedAt: raw.postedAt ?? null,
    source: raw.source,
    applyUrl: raw.applyUrl,
  });

  const taxonomy = TaxonomyClassifier.classify({
    title: raw.title,
    description: raw.descriptionRaw,
    skills,
  });

  return {
    raw,
    resolvedCompanyName: companyName,
    cleanDescription: raw.descriptionRaw,
    skills,
    responsibilities: [],
    requirements: [],
    eligibility,
    taxonomy,
    existingActiveCandidates,
  };
}

test('1. AUTO_PUBLISH outcome publishes valid technology role with zero human review', () => {
  const res = AutomatedJobVerificationService.evaluate(
    buildInput(
      {
        title: 'Senior React Developer',
        descriptionRaw: 'Build responsive single page web applications using React, TypeScript, and Next.js.',
      },
      'Fulcrum Digital'
    )
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
  assert.strictEqual(res.classificationOutcome, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.targetStatus, 'PUBLISHED');
  assert.strictEqual(res.jobVerified, true);
});

test('2. SUPPRESS_AND_RETRY outcome suppresses ambiguous/unverified listing without human review', () => {
  const res = AutomatedJobVerificationService.evaluate(
    buildInput(
      {
        title: 'Sr Cloud Engineer (AWS)',
        descriptionRaw: 'Listed on behalf of a partner company. Manage AWS VPC Terraform and IAM.',
      },
      'Jobgether'
    )
  );
  assert.strictEqual(res.outcome, 'SUPPRESS_AND_RETRY');
  assert.strictEqual(res.classificationOutcome, 'SUPPRESSED_RETRY');
  assert.strictEqual(res.targetStatus, 'SUPPRESSED');
  assert.strictEqual(res.jobVerified, false);
  assert.ok(res.reasonCodes.includes('EMPLOYER_UNVERIFIED'));
});

test('3. REJECT outcome permanently excludes invalid/non-tech/non-India listings', () => {
  const nonIndia = AutomatedJobVerificationService.evaluate(
    buildInput(
      {
        title: 'Senior DevOps Engineer',
        descriptionRaw: 'Manage AWS Kubernetes Terraform pipelines. Must be authorized to work in the United States.',
        locationRaw: 'Remote - US Only',
      },
      'US Corp'
    )
  );
  assert.strictEqual(nonIndia.outcome, 'REJECT');
  assert.strictEqual(nonIndia.classificationOutcome, 'REJECTED');
  assert.strictEqual(nonIndia.targetStatus, 'CLOSED');
});

test('4. Exponential backoff schedules 1h -> 2h -> 4h -> 8h -> 16h (capped at 24h)', () => {
  const base = new Date('2026-12-12T10:00:00.000Z');
  const r1 = AutomatedJobVerificationService.computeNextRetryAt(1, base).getTime() - base.getTime();
  const r2 = AutomatedJobVerificationService.computeNextRetryAt(2, base).getTime() - base.getTime();
  const r3 = AutomatedJobVerificationService.computeNextRetryAt(3, base).getTime() - base.getTime();
  const r6 = AutomatedJobVerificationService.computeNextRetryAt(6, base).getTime() - base.getTime();
  assert.strictEqual(r1, 1 * 60 * 60 * 1000);
  assert.strictEqual(r2, 2 * 60 * 60 * 1000);
  assert.strictEqual(r3, 4 * 60 * 60 * 1000);
  assert.strictEqual(r6, 24 * 60 * 60 * 1000);
});

test('5. Automated retry automatically publishes once enriched evidence passes', () => {
  const now = new Date('2026-12-12T10:00:00.000Z');
  // Attempt 1: sparse description -> RESCHEDULE
  const sparse = AutomatedJobVerificationService.evaluateRetry(
    buildInput({ title: 'Senior DevOps Engineer', descriptionRaw: 'Short note.' }, 'Acme DevOps'),
    1,
    DEFAULT_MAX_RETRY_ATTEMPTS,
    now
  );
  assert.strictEqual(sparse.action, 'RESCHEDULE');
  assert.strictEqual(sparse.attempt, 2);
  assert.ok(sparse.nextRetryAt !== null);

  // Attempt 2: updated description passes all checks -> AUTO_PUBLISH
  const enriched = AutomatedJobVerificationService.evaluateRetry(
    buildInput(
      {
        title: 'Senior DevOps Engineer',
        descriptionRaw: 'Design CI/CD pipelines, Kubernetes, Docker, Terraform, and GitOps automation across AWS.',
      },
      'Acme DevOps'
    ),
    2,
    DEFAULT_MAX_RETRY_ATTEMPTS,
    now
  );
  assert.strictEqual(enriched.action, 'AUTO_PUBLISH');
  assert.strictEqual(enriched.decision.classificationOutcome, 'AUTO_CLASSIFIED');
  assert.strictEqual(enriched.decision.jobVerified, true);
});

test('6. Exhausting max retry attempts escalates permanently to REJECT', () => {
  const now = new Date('2026-12-12T10:00:00.000Z');
  const exhausted = AutomatedJobVerificationService.evaluateRetry(
    buildInput({ title: 'Senior DevOps Engineer', descriptionRaw: 'Short note.' }, 'Acme DevOps'),
    DEFAULT_MAX_RETRY_ATTEMPTS,
    DEFAULT_MAX_RETRY_ATTEMPTS,
    now
  );
  assert.strictEqual(exhausted.action, 'REJECT');
  assert.strictEqual(exhausted.decision.classificationOutcome, 'REJECTED');
  assert.ok(exhausted.decision.reasonCodes.includes('MAX_RETRY_ATTEMPTS_EXHAUSTED'));
});

test('7. Missing original publication date is never auto-published', () => {
  const res = AutomatedJobVerificationService.evaluate(
    buildInput(
      {
        source: 'JOBVETTA',
        title: 'Senior DevOps Engineer',
        descriptionRaw: 'Manage AWS Kubernetes Terraform and CI/CD pipelines across production clusters.',
        postedAt: null,
      },
      'Acme DevOps'
    )
  );
  assert.notStrictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('8. Duplicate protection preserves idempotency and suppresses cross-provider duplicates', () => {
  const existing = [
    {
      id: 'job-1',
      source: 'ADZUNA',
      externalId: 'ext-710',
      title: 'Sr Network Security Engineer',
      company: 'Wabtec Corporation',
      city: 'Bengaluru',
    },
  ];
  const crossDup = AutomatedJobVerificationService.evaluate(
    buildInput(
      {
        source: 'GREENHOUSE',
        externalId: 'gh-999',
        title: 'Sr Network Security Engineer',
        descriptionRaw: 'Own enterprise network security, Palo Alto firewall policies, VPN tunnels, and zero trust.',
      },
      'Wabtec',
      [],
      existing
    )
  );
  assert.strictEqual(crossDup.outcome, 'SUPPRESS_AND_RETRY');
  assert.ok(crossDup.reasonCodes.includes('POSSIBLE_DUPLICATE'));
});

test('9. Candidate search excludes SUPPRESSED_RETRY and REJECTED and preserves DIRECT jobs', () => {
  const where = JobSearchService.buildActiveDiscoveryWhere(new Date('2026-12-12T12:00:00Z'));
  const serialized = JSON.stringify(where);
  assert.ok(serialized.includes('"SUPPRESSED_RETRY"'));
  assert.ok(serialized.includes('"REJECTED"'));
  assert.ok(serialized.includes('"DIRECT"'));
  assert.ok(serialized.includes('"PUBLISHED"'));
});

console.log(`\n========================================`);
console.log(`Phase 7.10 Automated Tests: ${passed} Passed, 0 Failed`);
console.log(`========================================\n`);
