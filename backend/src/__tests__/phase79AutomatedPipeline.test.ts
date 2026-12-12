import assert from 'node:assert';

process.env.DEPLOYMENT_ENV = 'development';
process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';

import { AutomatedJobVerificationService } from '../services/jobs/automatedJobVerificationService';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { TaxonomyClassifier } from '../services/jobs/taxonomy/taxonomyClassifier';
import { RawJobPayload } from '../services/jobs/types';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { JobSearchService } = require('../services/jobSearchService');

console.log('🧪 Starting Phase 7.9 Automated Job Verification & Publishing Pipeline Tests...\n');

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

function runPipeline(
  rawOverrides: Partial<RawJobPayload>,
  companyName: string,
  skills: string[] = [],
  existingActiveCandidates: any[] = []
) {
  const now = new Date();
  const raw: RawJobPayload = {
    source: 'ADZUNA',
    externalId: 'ext-100',
    sourceBoardToken: 'test-board',
    title: 'Software Engineer',
    companyName,
    locationRaw: 'Bengaluru, India',
    descriptionRaw: 'Build production software systems.',
    applyUrl: 'https://careers.example.in/jobs/100',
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

  return AutomatedJobVerificationService.evaluate({
    raw,
    resolvedCompanyName: companyName,
    cleanDescription: raw.descriptionRaw,
    skills,
    responsibilities: [],
    requirements: [],
    eligibility,
    taxonomy,
    existingActiveCandidates,
  });
}

test('1. Valid React Developer automatically publishes (AUTO_PUBLISH)', () => {
  const res = runPipeline(
    {
      title: 'Senior React Developer',
      descriptionRaw: 'Build responsive single page web applications and reusable UI components using React, TypeScript, and Next.js.',
      locationRaw: 'Pune, India',
    },
    'Fulcrum Digital'
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
  assert.strictEqual(res.classificationOutcome, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.jobVerified, true);
});

test('2. Valid Python Backend Developer automatically publishes (AUTO_PUBLISH)', () => {
  const res = runPipeline(
    {
      title: 'Python Backend Developer',
      descriptionRaw: 'Design and build scalable backend services and REST APIs using Python, FastAPI, Django, and PostgreSQL.',
    },
    'Acme Tech'
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('3. Valid Data Engineer automatically publishes (AUTO_PUBLISH)', () => {
  const res = runPipeline(
    {
      title: 'Senior Data Engineer',
      descriptionRaw: 'Build ETL pipelines and lakehouse data platforms using Apache Spark, Airflow, Databricks, and Snowflake.',
    },
    'Acme Data'
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('4. Valid AI/ML Engineer automatically publishes (AUTO_PUBLISH)', () => {
  const res = runPipeline(
    {
      title: 'AI/ML Engineer',
      descriptionRaw: 'Develop production ML models and feature engineering pipelines using Scikit-Learn, PyTorch, and XGBoost.',
    },
    'Acme AI'
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('5. Valid QA Automation Engineer automatically publishes (AUTO_PUBLISH)', () => {
  const res = runPipeline(
    {
      title: 'QA Automation Engineer',
      descriptionRaw: 'Build end-to-end automated tests and CI/CD test framework integration with Playwright, Cypress, and Selenium.',
    },
    'Acme QA'
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('6. Valid Cybersecurity Analyst automatically publishes (AUTO_PUBLISH)', () => {
  const res = runPipeline(
    {
      title: 'Cybersecurity Analyst',
      descriptionRaw: 'Perform security monitoring, SIEM alert triage, threat detection, and incident response using Splunk and EDR.',
    },
    'UBQ Group'
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('7. Valid Cloud Engineer automatically publishes (AUTO_PUBLISH)', () => {
  const res = runPipeline(
    {
      title: 'Cloud Engineer',
      descriptionRaw: 'Manage multi-cloud AWS and Azure infrastructure with Terraform, VPC, IAM, and high availability.',
    },
    'Acme Cloud'
  );
  assert.strictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('8. Finance Manager mentioning AWS is NOT automatically published', () => {
  const res = runPipeline(
    {
      title: 'Finance Business Partner - AWS Spend',
      descriptionRaw: 'Manage OPEX budgets, vendor invoicing, and cloud cost forecasting for AWS and Azure accounts.',
    },
    'Global Corp',
    ['Financial Modeling', 'FP&A']
  );
  assert.notStrictEqual(res.outcome, 'AUTO_PUBLISH');
  assert.strictEqual(res.jobVerified, false);
});

test('9. Mechanical Engineer mentioning software tools is NOT automatically published', () => {
  const res = runPipeline(
    {
      title: 'Senior Mechanical Engineer - Gas Turbine Systems',
      descriptionRaw: 'Perform thermal stress analysis, CAD modeling, and simulation software scripts for turbine packages.',
    },
    'Baker Hughes',
    ['SolidWorks', 'CAD']
  );
  assert.notStrictEqual(res.outcome, 'AUTO_PUBLISH');
  assert.strictEqual(res.jobVerified, false);
});

test('10. Missing original publication date is NOT automatically published', () => {
  const res = runPipeline(
    {
      source: 'JOBVETTA',
      title: 'Senior DevOps Engineer',
      descriptionRaw: 'Manage AWS Kubernetes Terraform and CI/CD pipelines across production clusters.',
      postedAt: null,
    },
    'Acme DevOps'
  );
  assert.notStrictEqual(res.outcome, 'AUTO_PUBLISH');
});

test('11. Remote without India eligibility is NOT automatically published (REJECT)', () => {
  const res = runPipeline(
    {
      title: 'Senior DevOps Engineer',
      descriptionRaw: 'Manage AWS Kubernetes Terraform and CI/CD pipelines. Must be authorized to work in the United States.',
      locationRaw: 'Remote - US Only',
    },
    'US Corp'
  );
  assert.strictEqual(res.outcome, 'REJECT');
});

test('12. Broken or non-HTTPS application URL is rejected (INVALID_APPLICATION_DESTINATION)', () => {
  const httpRes = runPipeline(
    {
      title: 'Senior React Developer',
      descriptionRaw: 'Build responsive single page web applications using React, TypeScript, and Next.js.',
      applyUrl: 'http://insecure.company.com/apply',
    },
    'Acme Web'
  );
  assert.strictEqual(httpRes.outcome, 'REJECT');
  assert.ok(httpRes.reasonCodes.includes('INVALID_APPLICATION_DESTINATION'));

  const localhostRes = runPipeline(
    {
      title: 'Senior React Developer',
      descriptionRaw: 'Build responsive single page web applications using React, TypeScript, and Next.js.',
      applyUrl: 'https://localhost:3000/apply',
    },
    'Acme Web'
  );
  assert.strictEqual(localhostRes.outcome, 'REJECT');
});

test('13. Third-party aggregator and staffing agency held in HUMAN_REVIEW (EMPLOYER_UNVERIFIED)', () => {
  const aggRes = runPipeline(
    {
      title: 'Sr Cloud Engineer (AWS)',
      descriptionRaw: 'This position is listed on behalf of a partner company. Manage AWS VPC Terraform and IAM.',
    },
    'Jobgether'
  );
  assert.strictEqual(aggRes.outcome, 'HUMAN_REVIEW');
  assert.ok(aggRes.reasonCodes.includes('EMPLOYER_UNVERIFIED'));

  const staffingRes = runPipeline(
    {
      title: 'SRE Engineer',
      descriptionRaw: 'Manage Kubernetes, Prometheus, Grafana, and production SRE incident response.',
    },
    'viraaj hr solutions'
  );
  assert.strictEqual(staffingRes.outcome, 'HUMAN_REVIEW');
  assert.ok(staffingRes.reasonCodes.includes('EMPLOYER_UNVERIFIED'));
});

test('14. Duplicate detection is idempotent for same source+externalId and flags cross-provider duplicates', () => {
  const existing = [
    {
      id: 'job-1',
      source: 'ADZUNA',
      externalId: 'ext-100',
      title: 'Sr Network Security Engineer',
      company: 'Wabtec Corporation',
      city: 'Bengaluru',
    },
  ];

  // Same source + externalId -> idempotent AUTO_PUBLISH
  const sameRecord = runPipeline(
    {
      source: 'ADZUNA',
      externalId: 'ext-100',
      title: 'Sr Network Security Engineer',
      descriptionRaw: 'Own enterprise network security, Palo Alto firewall policies, VPN tunnels, and zero trust.',
      locationRaw: 'Bengaluru, India',
    },
    'Wabtec Corporation',
    [],
    existing
  );
  assert.strictEqual(sameRecord.outcome, 'AUTO_PUBLISH');

  // Different externalId / provider, same company + title + city -> HUMAN_REVIEW (POSSIBLE_DUPLICATE)
  const crossDup = runPipeline(
    {
      source: 'GREENHOUSE',
      externalId: 'gh-999',
      title: 'Sr Network Security Engineer',
      descriptionRaw: 'Own enterprise network security, Palo Alto firewall policies, VPN tunnels, and zero trust.',
      locationRaw: 'Bengaluru, India',
    },
    'Wabtec',
    [],
    existing
  );
  assert.strictEqual(crossDup.outcome, 'HUMAN_REVIEW');
  assert.ok(crossDup.reasonCodes.includes('POSSIBLE_DUPLICATE'));

  // Different company with same title -> NOT merged as duplicate
  const diffCompany = runPipeline(
    {
      source: 'GREENHOUSE',
      externalId: 'gh-888',
      title: 'Sr Network Security Engineer',
      descriptionRaw: 'Own enterprise network security, Palo Alto firewall policies, VPN tunnels, and zero trust.',
      locationRaw: 'Bengaluru, India',
    },
    'IDFC FIRST Bank',
    [],
    existing
  );
  assert.strictEqual(diffCompany.outcome, 'AUTO_PUBLISH');
});

test('15. Candidate search query gate excludes HUMAN_REVIEW/LOW_CONFIDENCE and preserves DIRECT jobs', () => {
  const where = JobSearchService.buildActiveDiscoveryWhere(new Date('2026-12-12T12:00:00Z'));
  const serialized = JSON.stringify(where);
  assert.ok(serialized.includes('"NEEDS_HUMAN_REVIEW"'), 'Must exclude NEEDS_HUMAN_REVIEW');
  assert.ok(serialized.includes('"LOW_CONFIDENCE"'), 'Must exclude LOW_CONFIDENCE');
  assert.ok(serialized.includes('"DIRECT"'), 'Must preserve DIRECT jobs lifecycle');
  assert.ok(serialized.includes('"PUBLISHED"'), 'Must require PUBLISHED status');
});

console.log(`\n========================================`);
console.log(`Phase 7.9 Pipeline Tests: ${passed} Passed, 0 Failed`);
console.log(`========================================\n`);
