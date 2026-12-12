import assert from 'node:assert';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { RawJobPayload, VerifiedEmployerConfig } from '../services/jobs/types';

/**
 * PATHWAY.ECO — Phase 3, Gate 3B: Stage A Job Eligibility Validator Tests
 *
 * 100% In-Memory Unit Suite.
 * Zero database connections. Zero external calls.
 */

console.log('🧪 Starting Sub-Gate 3B: Stage A Job Eligibility Validator Test Suite...\n');

let passed = 0;
let failed = 0;

function it(description: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error(`     Error: ${err.message}`);
    failed++;
  }
}

const verifiedEmployer: VerifiedEmployerConfig = {
  id: 'thoughtworks',
  name: 'Thoughtworks',
  provider: 'GREENHOUSE',
  boardToken: 'thoughtworks',
  website: 'https://thoughtworks.com',
  indianHQs: ['Bengaluru', 'Pune'],
  isActive: true,
};

const createRawJob = (overrides: Partial<RawJobPayload> = {}): RawJobPayload => ({
  externalId: 'ext-101',
  source: 'GREENHOUSE',
  sourceBoardToken: 'thoughtworks',
  companyName: 'Thoughtworks',
  title: 'Senior Software Engineer',
  locationRaw: 'Bengaluru, Karnataka, India',
  workplaceTypeRaw: 'hybrid',
  descriptionRaw: '<p>Join our team building distributed systems using React, TypeScript, and Node.js.</p>',
  applyUrl: 'https://careers.thoughtworks.com/job/101',
  postedAt: new Date(),
  ...overrides,
});

// ============================================================================
// Section 1: Modern Technical Disciplines (All 12 Technical Categories)
// ============================================================================
console.log('--- Section 1: Modern Technical Disciplines Pass Stage A ---');

const technicalRoles = [
  'Frontend React Developer',
  'Full Stack Developer (MERN Stack)',
  'Backend Java Engineer',
  'AI / Machine Learning Engineer',
  'Data Scientist (NLP & Deep Learning)',
  'iOS Swift Developer',
  'Android Kotlin Engineer',
  'Cloud & DevOps Engineer',
  'Site Reliability Engineer (SRE)',
  'Cybersecurity Analyst',
  'QA Automation Engineer',
  'UI/UX Product Designer',
  'Database Administrator (PostgreSQL)',
  'IT Systems Administrator',
];

technicalRoles.forEach((title, idx) => {
  it(`1.${idx + 1} Passes Stage A as ELIGIBLE for technical discipline: "${title}"`, () => {
    const raw = createRawJob({ title });
    const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

    assert.strictEqual(result.outcome, 'ELIGIBLE');
    assert.strictEqual(result.exclusionReason, undefined);
    assert.strictEqual(result.reviewReason, undefined);
    assert.strictEqual(result.geoData?.isValid, true);
  });
});

// ============================================================================
// Section 2: Non-Technical Business-Family Exclusion (Negative Filter)
// ============================================================================
console.log('\n--- Section 2: Non-Technical Business-Family Exclusion ---');

const nonTechnicalRoles = [
  { title: 'Senior Account Executive', expected: 'Sales' },
  { title: 'Business Development Representative (BDR)', expected: 'Sales' },
  { title: 'Technical Recruiter', expected: 'HR' },
  { title: 'HR Business Partner (HRBP)', expected: 'HR' },
  { title: 'Chartered Accountant / Tax Manager', expected: 'Finance' },
  { title: 'Accounts Payable Specialist', expected: 'Finance' },
  { title: 'Legal Counsel & Contracts Manager', expected: 'Legal' },
  { title: 'Content Writer & Copywriter', expected: 'Marketing' },
  { title: 'Digital Marketing Lead', expected: 'Marketing' },
  { title: 'Executive Assistant to VP', expected: 'Admin' },
  { title: 'Warehouse Supervisor & Store Manager', expected: 'Logistics' },
  { title: 'Customer Service Representative (Homebody - Rent Reporting)', expected: 'Customer Service' },
  { title: 'Support Representative', expected: 'Customer Service' },
  { title: 'Functional Consultant', expected: 'Consulting' },
  { title: 'ERP Implementation Consultant', expected: 'Consulting' },
  { title: 'Business Implementation Consultant', expected: 'Consulting' },
  { title: 'Functional ERP Implementation Consultant', expected: 'Consulting' },
  { title: 'Design Implementation Consultant (AP)', expected: 'Consulting' },
  { title: 'Customer Experience & Retention Manager', expected: 'Retention' },
];

nonTechnicalRoles.forEach(({ title, expected }, idx) => {
  it(`2.${idx + 1} Excludes "${title}" as INELIGIBLE (NON_TECHNICAL)`, () => {
    const raw = createRawJob({ title });
    const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

    assert.strictEqual(result.outcome, 'INELIGIBLE');
    assert.strictEqual(result.exclusionReason, 'NON_TECHNICAL');
    assert(result.evidence?.includes('matches non-technical business family'));
  });
});

// ============================================================================
// Section 3: Technical Overrides on Business-Containing Titles
// ============================================================================
console.log('\n--- Section 3: Technical Overrides on Business Titles ---');

const overrideRoles = [
  'Solutions Engineer',
  'Sales Engineer',
  'Technical Account Manager',
  'Marketing Analytics Engineer',
  'FinTech Backend Developer',
  'Tax Software Systems Engineer',
  'People Analytics Data Engineer',
  'Technical Support Engineer',
  'Cloud Support Engineer',
  'Technical Consultant',
  'Solutions Consultant',
  'Customer Solutions Engineer',
  'Cloud Implementation Consultant',
  'Senior Cloud Implementation Consultant',
  'Software Implementation Consultant',
  'Technical Implementation Consultant',
  'Engineering Manager, Software Engineering',
];

overrideRoles.forEach((title, idx) => {
  it(`3.${idx + 1} Protects technical role containing business term: "${title}"`, () => {
    const raw = createRawJob({ title });
    const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

    assert.strictEqual(result.outcome, 'ELIGIBLE');
    assert.strictEqual(result.exclusionReason, undefined);
  });
});

// ============================================================================
// Section 4: Government/PSU Hiring Authority vs Private GovTech Delivery
// ============================================================================
console.log('\n--- Section 4: Government/PSU Authority vs Private Delivery ---');

const directPsuEmployers = ['BHEL', 'ISRO', 'DRDO', 'ONGC', 'State Bank of India', 'Indian Railways'];

directPsuEmployers.forEach((psuName, idx) => {
  it(`4.${idx + 1} Excludes direct Government / PSU entity as INELIGIBLE (GOV_PSU_RECRUITMENT): "${psuName}"`, () => {
    const raw = createRawJob({
      companyName: psuName,
      title: 'Senior Systems Engineer',
    });
    const result = JobEligibilityValidator.validate(raw, { name: psuName, isActive: true });

    assert.strictEqual(result.outcome, 'INELIGIBLE');
    assert.strictEqual(result.exclusionReason, 'GOV_PSU_RECRUITMENT');
    assert(result.evidence?.includes('Public Sector Undertaking'));
  });
});

it('4.7 Preserves private companies delivering government projects as ELIGIBLE', () => {
  const privateGovTechJobs = [
    {
      title: 'Thoughtworks - Lead Consultant (GovTech & Digital Public Infrastructure)',
      desc: 'Partnering with government bodies to scale digital public goods like DigiLocker, UPI, and ONDC. Standard full-time private employment.',
    },
    {
      title: 'Razorpay - Senior Backend Engineer (Government & Public Payments)',
      desc: 'Building high-throughput payment collection infrastructure for central and state government departments.',
    },
    {
      title: 'PwC India - Cloud Security Architect (Public Sector Advisory)',
      desc: 'Advising public sector enterprise clients on cloud migration. Standard private employment terms.',
    },
    {
      title: 'Infosys - Java Developer (MCA21 Project)',
      desc: 'Developing enterprise services for Ministry of Corporate Affairs portal. Standard private compensation.',
    },
  ];

  privateGovTechJobs.forEach(({ title, desc }) => {
    const raw = createRawJob({
      title,
      descriptionRaw: desc,
    });
    const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

    assert.strictEqual(result.outcome, 'ELIGIBLE');
    assert.strictEqual(result.exclusionReason, undefined);
  });
});

it('4.8 Routes apparent government exam notice from verified private employer to NEEDS_HUMAN_REVIEW (AMBIGUOUS_EMPLOYER)', () => {
  const raw = createRawJob({
    title: 'Scientist "SC" Recruitment via GATE 2026 - Advt No 01',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'NEEDS_HUMAN_REVIEW');
  assert.strictEqual(result.reviewReason, 'AMBIGUOUS_EMPLOYER');
});

it('4.9 Routes ambiguous deputation / third-party PSU payroll to NEEDS_HUMAN_REVIEW', () => {
  const raw = createRawJob({
    title: 'Senior Database Administrator',
    descriptionRaw: 'Selected resource will be deployed on direct deputation to Ministry on third-party payroll.',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'NEEDS_HUMAN_REVIEW');
  assert.strictEqual(result.reviewReason, 'AMBIGUOUS_EMPLOYER');
});

// ============================================================================
// Section 5: Geographic Eligibility, Bare Remote & Conflicting Geography
// ============================================================================
console.log('\n--- Section 5: Geographic Eligibility & Ambiguity Handling ---');

it('5.1 Marks foreign-only jobs as INELIGIBLE (FOREIGN_LOCATION)', () => {
  const raw = createRawJob({
    locationRaw: 'London, Greater London, United Kingdom',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'INELIGIBLE');
  assert.strictEqual(result.exclusionReason, 'FOREIGN_LOCATION');
});

it('5.2 Marks remote positions explicitly excluding India as INELIGIBLE (REMOTE_EXCLUDES_INDIA)', () => {
  const raw = createRawJob({
    locationRaw: 'Remote (US only)',
    workplaceTypeRaw: 'remote',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'INELIGIBLE');
  assert.strictEqual(result.exclusionReason, 'REMOTE_EXCLUDES_INDIA');
});

it('5.3 Marks verified Remote - India as ELIGIBLE', () => {
  const raw = createRawJob({
    locationRaw: 'Remote - India',
    workplaceTypeRaw: 'remote',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'ELIGIBLE');
  assert.strictEqual(result.geoData?.isRemoteIndia, true);
});

it('5.4 Routes bare "Remote" with no country to NEEDS_HUMAN_REVIEW (AMBIGUOUS_LOCATION), not foreign', () => {
  const raw = createRawJob({
    locationRaw: 'Remote',
    workplaceTypeRaw: 'remote',
    descriptionRaw: 'We are a fully distributed remote-first engineering team.',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'NEEDS_HUMAN_REVIEW');
  assert.strictEqual(result.reviewReason, 'AMBIGUOUS_LOCATION');
  assert.strictEqual(result.exclusionReason, undefined);
});

it('5.5 Routes conflicting geography to NEEDS_HUMAN_REVIEW (CONFLICTING_GEOGRAPHY)', () => {
  const raw = createRawJob({
    locationRaw: 'San Francisco, CA or Bengaluru, India',
    descriptionRaw: 'Applicants must reside in the US for regulatory purposes. (India remote unavailable).',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'NEEDS_HUMAN_REVIEW');
  assert.strictEqual(result.reviewReason, 'CONFLICTING_GEOGRAPHY');
});

it('5.6 Routes empty location to NEEDS_HUMAN_REVIEW (INSUFFICIENT_METADATA)', () => {
  const raw = createRawJob({
    locationRaw: '',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'NEEDS_HUMAN_REVIEW');
  assert.strictEqual(result.reviewReason, 'INSUFFICIENT_METADATA');
});

it('5.7 Routes missing / short title to NEEDS_HUMAN_REVIEW (INSUFFICIENT_METADATA)', () => {
  const raw = createRawJob({
    title: 'X',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'NEEDS_HUMAN_REVIEW');
  assert.strictEqual(result.reviewReason, 'INSUFFICIENT_METADATA');
});

it('5.8 Excludes "Indianapolis, Indiana, United States" as INELIGIBLE (FOREIGN_LOCATION) without false-matching India', () => {
  const raw = createRawJob({
    title: 'Senior Enterprise Account Executive',
    locationRaw: 'Indianapolis, Indiana, United States',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'INELIGIBLE');
  assert.strictEqual(result.exclusionReason, 'FOREIGN_LOCATION');
  assert(result.evidence?.includes('Foreign location detected'));
});

it('5.9 Preserves authentic Indian locations as ELIGIBLE', () => {
  const raw = createRawJob({
    title: 'Senior Software Engineer',
    locationRaw: 'Bengaluru, Karnataka, India',
  });
  const result = JobEligibilityValidator.validate(raw, verifiedEmployer);

  assert.strictEqual(result.outcome, 'ELIGIBLE');
  assert.strictEqual(result.exclusionReason, undefined);
  assert.strictEqual(result.geoData?.isValid, true);
  assert.strictEqual(result.geoData?.city, 'Bengaluru');
});

console.log('\n======================================================================');
console.log(`Unit Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
console.log('======================================================================\n');

if (failed > 0) {
  process.exit(1);
}
