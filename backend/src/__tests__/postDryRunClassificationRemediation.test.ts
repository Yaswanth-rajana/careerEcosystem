import assert from 'node:assert';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { TaxonomyClassifier } from '../services/jobs/taxonomy/taxonomyClassifier';
import { RawJobPayload } from '../services/jobs/types';

console.log('🧪 Starting Post-Dry-Run Classification Remediation Test Suite...\n');

let passed = 0;
let total = 0;

function it(description: string, fn: () => void) {
  total++;
  try {
    fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${description}`);
    console.error(`    Error: ${err.message}`);
    console.error(err.stack);
    process.exit(1);
  }
}

function makeRaw(title: string, desc = '', loc = 'Bengaluru, India'): RawJobPayload {
  return {
    externalId: 'test-id',
    source: 'GREENHOUSE',
    sourceBoardToken: 'test-token',
    companyName: 'Test Tech Corp',
    title,
    locationRaw: loc,
    descriptionRaw: desc,
    applyUrl: 'https://example.com/apply',
    postedAt: new Date(),
  };
}

// ============================================================================
// Section 1: Stage A — Non-Technical Exclusions Identified in Audit
// ============================================================================
console.log('--- Section 1: Stage A Non-Technical Exclusions ---');

it('1.1 Excludes Collections and Debt Recovery roles', () => {
  const titles = [
    'area collections manager chennai- flows',
    'area collections manager, pune (recoveries)',
    'Senior Debt Recovery Officer',
    'Collections Team Lead',
  ];
  for (const t of titles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'INELIGIBLE', `Expected "${t}" to be INELIGIBLE`);
    assert.strictEqual(res.exclusionReason, 'NON_TECHNICAL');
  }
});

it('1.2 Excludes Banking Alliances and Business Partnerships', () => {
  const titles = [
    'Analyst, Banking Alliances',
    'Strategic Alliances Manager',
    'Senior Manager - Partner Alliances',
    'Business Partnerships Lead',
  ];
  for (const t of titles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'INELIGIBLE', `Expected "${t}" to be INELIGIBLE`);
    assert.strictEqual(res.exclusionReason, 'NON_TECHNICAL');
  }
});

it('1.3 Excludes Business Finance and Corporate Finance', () => {
  const titles = [
    'Assistant Manager - Business Finance | CA pass -out 2026',
    'Corporate Finance Lead',
    'Manager - FP&A and Commercial Finance',
    'Statutory Audit Specialist',
  ];
  for (const t of titles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'INELIGIBLE', `Expected "${t}" to be INELIGIBLE`);
    assert.strictEqual(res.exclusionReason, 'NON_TECHNICAL');
  }
});

it('1.4 Excludes Credit Risk and Operational Risk (non-engineering)', () => {
  const titles = [
    'Associate Director, Risk Management',
    'Senior Credit Risk Manager',
    'Operational Risk Lead',
    'Senior Underwriter - Retail Lending',
  ];
  for (const t of titles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'INELIGIBLE', `Expected "${t}" to be INELIGIBLE`);
    assert.strictEqual(res.exclusionReason, 'NON_TECHNICAL');
  }
});

it('1.5 Excludes Nontechnical Business Operations', () => {
  const titles = [
    'Operations Lead',
    'Associate Manager, AEO',
    'Business Operations Associate',
    'Revenue Operations Manager',
    'Commercial Operations Lead',
  ];
  for (const t of titles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'INELIGIBLE', `Expected "${t}" to be INELIGIBLE`);
    assert.strictEqual(res.exclusionReason, 'NON_TECHNICAL');
  }
});

it('1.6 Excludes Performance Marketing and Business Account Management', () => {
  const titles = [
    'Account Manager - Performance Marketing - Search Ads',
    'Ad Operations Lead',
    'Media Buyer - Google Ads',
    'Performance Marketing Specialist',
  ];
  for (const t of titles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'INELIGIBLE', `Expected "${t}" to be INELIGIBLE`);
    assert.strictEqual(res.exclusionReason, 'NON_TECHNICAL');
  }
});

// ============================================================================
// Section 2: Stage A — Technical Safeguards & Overrides Preserved
// ============================================================================
console.log('\n--- Section 2: Stage A Technical Safeguards & Overrides ---');

it('2.1 Preserves Technical Analysts (Data, Security, Systems, QA)', () => {
  const technicalAnalysts = [
    'Security Analyst',
    'SOC Analyst (Tier 2)',
    'Cybersecurity Threat Analyst',
    'Data Analyst - Product Metrics',
    'Business Intelligence Analyst',
    'Systems Analyst',
    'IT Application Analyst',
    'QA Analyst (Automation)',
  ];
  for (const t of technicalAnalysts) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'ELIGIBLE', `Technical analyst "${t}" must be ELIGIBLE`);
  }
});

it('2.2 Preserves Risk and Fraud Engineering roles', () => {
  const riskEngineers = [
    'Risk Engineer',
    'Fraud Systems Engineer',
    'Credit Risk Software Engineer',
    'Risk Modeling Data Scientist',
  ];
  for (const t of riskEngineers) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'ELIGIBLE', `Risk engineer "${t}" must be ELIGIBLE`);
  }
});

it('2.3 Preserves DevOps, SecOps, SysOps, ITOps, and Infrastructure Operations', () => {
  const opsRoles = [
    'DevOps Engineer',
    'SecOps Lead',
    'ITOps Administrator',
    'SysOps Engineer',
    'MLOps Engineer',
    'FinOps Cloud Architect',
    'Infrastructure Operations Engineer',
    'Cloud Operations Specialist',
    'Network Operations Center (NOC) Engineer',
  ];
  for (const t of opsRoles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'ELIGIBLE', `Technical ops role "${t}" must be ELIGIBLE`);
  }
});

it('2.4 Preserves Technical Account Managers (TAM) and Solutions Engineers', () => {
  const customerTech = [
    'Technical Account Manager',
    'Enterprise TAM',
    'Solutions Engineer',
    'Customer Solutions Engineer',
    'Sales Engineer - Cloud Security',
  ];
  for (const t of customerTech) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'ELIGIBLE', `Role "${t}" must be ELIGIBLE`);
  }
});

it('2.5 Preserves Software Engineers in business domains (e.g. Risk, Billing, Collections)', () => {
  const sweInBizDomains = [
    'Software Engineer - Risk & Compliance',
    'Backend Engineer - Collections & Billing',
    'Frontend Developer - Marketing Tools',
    'Data Engineer - Alliances Analytics',
  ];
  for (const t of sweInBizDomains) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(res.outcome, 'ELIGIBLE', `Software role "${t}" must be ELIGIBLE`);
  }
});

it('2.6 Routes Ambiguous Hybrid roles to NEEDS_HUMAN_REVIEW', () => {
  const hybridRoles = [
    'AM/ Manager - Risk & Decision Science',
    'AM/M - Risk Analytics - User Lending',
    'Credit Analytics Specialist',
    'Product Operations Manager',
    'Growth Analytics Lead',
  ];
  for (const t of hybridRoles) {
    const res = JobEligibilityValidator.validate(makeRaw(t));
    assert.strictEqual(
      res.outcome,
      'NEEDS_HUMAN_REVIEW',
      `Ambiguous hybrid role "${t}" must route to NEEDS_HUMAN_REVIEW`
    );
    assert.strictEqual(res.reviewReason, 'INSUFFICIENT_METADATA');
  }
});

// ============================================================================
// Section 3: Stage B — Generic Engineering Title Remediation
// ============================================================================
console.log('\n--- Section 3: Stage B Generic Engineering Title Classification ---');

it('3.1 "Software Engineer" with strong backend skills achieves AUTO_CLASSIFIED', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Software Engineer',
    description: 'Design and build distributed backend microservices, REST APIs, and database schemas with high throughput.',
    skills: ['Node.js', 'Express', 'PostgreSQL', 'Redis', 'Microservices', 'REST API'],
    responsibilities: ['Architect scalable server-side systems', 'Optimize database performance and caching'],
    requirements: ['Solid experience in backend engineering with Node.js and SQL'],
  });

  assert.strictEqual(res.primaryCategory, 'software-development');
  assert.strictEqual(res.primarySpecialization, 'backend-development');
  assert.ok(res.confidence >= 0.70, `Expected confidence >= 0.70, got ${res.confidence}`);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
});

it('3.2 "Senior Software Engineer" with strong frontend skills achieves AUTO_CLASSIFIED', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Software Engineer',
    description: 'Build cutting edge web user interfaces with React, Next.js, TypeScript, and Redux using responsive design and reusable ui components.',
    skills: ['React', 'Next.js', 'TypeScript', 'Redux', 'Tailwind', 'HTML5', 'CSS3'],
    responsibilities: ['Develop single page application features and design systems', 'Optimize browser performance'],
    requirements: ['5+ years building modern client-side frontend web applications'],
  });

  assert.strictEqual(res.primaryCategory, 'software-development');
  assert.strictEqual(res.primarySpecialization, 'frontend-development');
  assert.ok(res.confidence >= 0.70, `Expected confidence >= 0.70, got ${res.confidence}`);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
});

it('3.3 "SDE II" with strong fullstack skills achieves AUTO_CLASSIFIED', () => {
  const res = TaxonomyClassifier.classify({
    title: 'SDE II',
    description: 'Full stack development across client and server. Build React user interfaces and Node.js backend services.',
    skills: ['React', 'Node.js', 'TypeScript', 'PostgreSQL', 'Express', 'MongoDB'],
    responsibilities: ['Own end-to-end web features from client UI to database', 'Build full lifecycle full stack applications'],
  });

  assert.strictEqual(res.primaryCategory, 'software-development');
  assert.strictEqual(res.primarySpecialization, 'fullstack-development');
  assert.ok(res.confidence >= 0.70, `Expected confidence >= 0.70, got ${res.confidence}`);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
});

it('3.4 Cross-category: "Member of Technical Staff" with DevOps/Cloud skills achieves AUTO_CLASSIFIED', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Member of Technical Staff',
    description: 'Manage cloud infrastructure, containerization, and pipeline automation across Kubernetes and Docker on AWS.',
    skills: ['Kubernetes', 'Docker', 'Terraform', 'AWS', 'CI/CD', 'Ansible', 'Linux'],
    responsibilities: ['Automate continuous delivery pipelines', 'Maintain containerization and cluster deployments'],
  });

  assert.strictEqual(res.primaryCategory, 'devops-sre');
  assert.strictEqual(res.primarySpecialization, 'devops-engineering');
  assert.ok(res.confidence >= 0.70, `Expected confidence >= 0.70, got ${res.confidence}`);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
});

it('3.5 Cross-category: "Software Engineer" with Data Engineering skills achieves AUTO_CLASSIFIED', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Software Engineer',
    description: 'Build big data ingestion pipelines, ETL processes, and batch processing using Apache Spark, Airflow, and Snowflake.',
    skills: ['Apache Spark', 'Airflow', 'Snowflake', 'Python', 'Kafka', 'SQL'],
    responsibilities: ['Design and maintain data lake pipelines', 'Ensure data warehouse and pipeline orchestration integrity'],
  });

  assert.strictEqual(res.primaryCategory, 'data-analytics');
  assert.strictEqual(res.primarySpecialization, 'data-engineering');
  assert.ok(res.confidence >= 0.70, `Expected confidence >= 0.70, got ${res.confidence}`);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
});

it('3.6 Cross-category: "Software Engineer" with AI / Machine Learning skills achieves AUTO_CLASSIFIED', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Software Engineer',
    description: 'Develop and fine-tune generative AI models, LLM agents, embeddings search, and retrieval-augmented generation pipelines.',
    skills: ['Generative AI', 'LLM', 'LangChain', 'LlamaIndex', 'RAG', 'Vector Database', 'Python'],
    responsibilities: ['Build AI agent workflows and prompt engineering architectures', 'Implement retrieval-augmented context window management'],
  });

  assert.strictEqual(res.primaryCategory, 'ai-machine-learning');
  assert.strictEqual(res.primarySpecialization, 'genai-llm-engineering');
  assert.ok(res.confidence >= 0.70, `Expected confidence >= 0.70, got ${res.confidence}`);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
});

it('3.7 Cross-category: "Senior Software Engineer" with Application Security skills achieves AUTO_CLASSIFIED', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Software Engineer',
    description: 'Perform web application security assessments, penetration testing, threat modeling, and secure coding practices for owasp top 10.',
    skills: ['AppSec', 'Penetration Testing', 'OWASP', 'Burp Suite', 'SAST', 'DAST', 'Python'],
    responsibilities: ['Vulnerability remediation across microservices', 'Promote secure coding practices and software composition analysis'],
  });

  assert.strictEqual(res.primaryCategory, 'cybersecurity');
  assert.strictEqual(res.primarySpecialization, 'application-security');
  assert.ok(res.confidence >= 0.70, `Expected confidence >= 0.70, got ${res.confidence}`);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
});

it('3.8 Moderate engineering description routes to NEEDS_HUMAN_REVIEW (0.50 <= conf < 0.70)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Software Developer',
    description: 'Develop async python backend features with Python and FastAPI.',
    skills: ['Python', 'FastAPI', 'Asyncio'],
    responsibilities: ['Write clean code and contribute to API endpoints'],
  });

  assert.strictEqual(res.status, 'NEEDS_HUMAN_REVIEW');
  assert.ok(res.confidence >= 0.50 && res.confidence < 0.70, `Expected [0.50, 0.70), got ${res.confidence}`);
  assert.strictEqual(res.primarySpecialization, 'python-development');
});

it('3.9 Low-information generic description fails safely to LOW_CONFIDENCE (< 0.50)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Software Engineer',
    description: 'Collaborate with team members to deliver business objectives and attend sprint ceremonies.',
    skills: [],
    responsibilities: ['Attend agile standups'],
  });

  assert.strictEqual(res.status, 'LOW_CONFIDENCE');
  assert.ok(res.confidence < 0.50, `Expected < 0.50, got ${res.confidence}`);
  assert.strictEqual(res.primaryCategory, null);
  assert.strictEqual(res.primarySpecialization, null);
});

it('3.10 Near-tie safeguard is preserved on generic engineering titles with balanced dual skillsets', () => {
  // Title generic SWE, with balanced frontend (React, Tailwind) and backend (Spring Boot, Hibernate, Java) skills
  const res = TaxonomyClassifier.classify({
    title: 'Software Engineer',
    description: 'Develop user interface components with React and write backend microservices in Java Spring Boot.',
    skills: ['React', 'Tailwind', 'Spring Boot', 'Java', 'Hibernate'],
  });

  // When frontend and backend are near-tied (delta < 0.10), status must be NEEDS_HUMAN_REVIEW
  assert.strictEqual(res.status, 'NEEDS_HUMAN_REVIEW');
  assert.ok(res.confidence >= 0.50);
});

it('3.11 Secondary specializations are preserved and capped at 2', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Staff Fullstack Engineer',
    description: 'Lead full stack web architecture with React, Node.js, and DevOps cloud deployments on AWS with Docker.',
    skills: ['React', 'Node.js', 'TypeScript', 'Docker', 'AWS', 'PostgreSQL', 'Express'],
  });

  assert.ok(res.secondarySpecializations.length <= 2, 'Must not exceed 2 secondaries');
  assert.ok(!res.secondarySpecializations.includes(res.primarySpecialization!));
});

console.log(`\n======================================================================`);
console.log(`Remediation Tests Finished: ${passed} PASSED, 0 FAILED (Total: ${total})`);
console.log(`======================================================================\n`);
