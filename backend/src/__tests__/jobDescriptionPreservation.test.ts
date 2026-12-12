import assert from 'node:assert';

process.env.DEPLOYMENT_ENV = 'development';
process.env.DATABASE_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';

import {
  normalizeJobDescription,
  stripHtmlToPlainText,
  assessDescriptionCompleteness,
  shouldReplaceStoredDescription,
} from '../services/jobs/jobDescriptionNormalizer';
import { AutomatedJobVerificationService } from '../services/jobs/automatedJobVerificationService';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { TaxonomyClassifier } from '../services/jobs/taxonomy/taxonomyClassifier';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { JobIngestionService } = require('../services/jobs/jobIngestionService');

console.log('🧪 Starting Job Description Preservation & Skills Extraction Tests...\n');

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

test('1. Full Adzuna/ATS description > 500 chars and > 2000 chars preserved without truncation', () => {
  const longText = [
    'About the Role:',
    'Lead the architecture, deployment, and management of Microsoft Azure infrastructure solutions across global enterprise environments.',
    'Key Responsibilities:',
    '- Own Windows Server and Linux OS support in Azure including performance tuning and automation.',
    '- Design Infrastructure as Code (IaC) using Terraform, ARM, and Bicep templates.',
    '- Manage Azure AD, RBAC, NSGs, Key Vault, Azure Backup, and Azure Site Recovery.',
    '- Build CI/CD pipelines with Azure DevOps, GitHub Actions, and Jenkins.',
    '- Automate operations using PowerShell, Python, and Bash.',
    'Required Qualifications:',
    '- 6+ years of enterprise cloud infrastructure engineering experience.',
    '- Deep expertise in networking, security, disaster recovery, and multi-region high availability.',
    ...Array.from({ length: 20 }, (_, i) => `- Enterprise cloud governance and reliability practice item ${i + 1}: ensuring SLA compliance and observability.`),
  ].join('\n');

  assert.ok(longText.length > 2000, 'Test fixture must exceed 2000 chars');
  const normalized = normalizeJobDescription(longText);
  const plain = stripHtmlToPlainText(normalized);
  assert.ok(plain.length > 2000, `Normalized plain text should exceed 2000 chars, got ${plain.length}`);
  assert.ok(plain.includes('Enterprise cloud governance and reliability practice item 20'));
  assert.strictEqual(assessDescriptionCompleteness(longText, 'ADZUNA'), 'FULL');
});

test('2. HTML cleaning removes unsafe scripts/styles without losing legitimate content', () => {
  const dirtyHtml = '<div><h2>About the Role</h2><script>alert(1)</script><p>Manage <strong>Azure</strong> &amp; <em>Kubernetes</em>.</p><ul><li>Deploy Terraform modules</li><li>Configure Key Vault</li></ul></div>';
  const cleaned = normalizeJobDescription(dirtyHtml);
  assert.ok(!cleaned.includes('<script>'));
  assert.ok(cleaned.includes('<h2>About the Role</h2>'));
  assert.ok(cleaned.includes('<strong>Azure</strong>'));
  assert.ok(cleaned.includes('<ul><li>Deploy Terraform modules</li><li>Configure Key Vault</li></ul>'));
});

test('3. Bullet and paragraph structure preserved from plain text', () => {
  const plain = 'Role Overview:\nManage production cloud.\n\nResponsibilities:\n• Configure VPC and IAM\n• Automate deployments';
  const html = normalizeJobDescription(plain);
  assert.ok(html.includes('<ul>') && html.includes('<li>Configure VPC and IAM</li>'));
  assert.ok(html.includes('Manage production cloud.'));
});

test('4. Skills extraction uses complete description without inventing absent skills', () => {
  const snippet507 =
    'Lead Microsoft Azure infrastructure solutions. Own Linux OS support. Design IaC using Terraform, ARM, or Bicep. Drive security across Azure AD, RBAC, NSGs, Key Vault.';
  const snippetSkills = JobIngestionService.detectSkills(snippet507);
  for (const expected of ['Azure', 'Linux', 'Terraform', 'ARM', 'Bicep', 'Azure AD', 'RBAC', 'NSGs', 'Key Vault']) {
    assert.ok(snippetSkills.includes(expected), `Expected ${expected} from snippet`);
  }
  assert.ok(!snippetSkills.includes('Jenkins'), 'Must NOT invent Jenkins when absent from snippet');

  const fullJd =
    snippet507 +
    ' Implement Azure Backup and Azure Site Recovery. Automate with Azure DevOps, GitHub Actions, Jenkins, PowerShell, Python, and Bash.';
  const fullSkills = JobIngestionService.detectSkills(fullJd);
  for (const expected of ['Azure Backup', 'Azure Site Recovery', 'Azure DevOps', 'GitHub Actions', 'Jenkins', 'PowerShell', 'Python', 'Bash']) {
    assert.ok(fullSkills.includes(expected), `Expected ${expected} from full JD`);
  }
});

test('5. Partial Adzuna snippet is flagged PARTIAL and gets DESCRIPTION_INCOMPLETE if confidence < 0.70', () => {
  const partialDesc = '<p>What success looks like in this role: Lead enterprise engineering initiatives across cloud and platform teams in India. Collaborate with stakeholders on delivery...</p>';
  assert.strictEqual(assessDescriptionCompleteness(partialDesc, 'ADZUNA'), 'PARTIAL');

  const eligibility = JobEligibilityValidator.validate({
    title: 'Senior Site Reliability Engineer',
    company: 'Oracle',
    locationRaw: 'Bengaluru, India',
    description: partialDesc,
    postedAt: new Date(),
    source: 'ADZUNA',
    applyUrl: 'https://www.adzuna.in/details/123',
  });
  const taxonomy = TaxonomyClassifier.classify({
    title: 'Senior Site Reliability Engineer',
    description: partialDesc,
    skills: [],
  });
  const decision = AutomatedJobVerificationService.evaluate({
    raw: {
      source: 'ADZUNA',
      externalId: '123',
      sourceBoardToken: 'sre',
      title: 'Senior Site Reliability Engineer',
      companyName: 'Oracle',
      locationRaw: 'Bengaluru, India',
      descriptionRaw: partialDesc,
      applyUrl: 'https://www.adzuna.in/details/123',
      postedAt: new Date(),
    },
    resolvedCompanyName: 'Oracle',
    cleanDescription: partialDesc,
    skills: [],
    responsibilities: [],
    requirements: [],
    eligibility,
    taxonomy,
  });
  assert.strictEqual(decision.outcome, 'SUPPRESS_AND_RETRY');
  assert.ok(decision.reasonCodes.includes('DESCRIPTION_INCOMPLETE'));
});

test('6. Overwrite protection prevents shorter/partial snippet from replacing FULL description', () => {
  const fullDesc = '<p>' + 'A'.repeat(2500) + '</p>';
  const shortPartial = '<p>' + 'B'.repeat(450) + '...</p>';
  assert.strictEqual(
    shouldReplaceStoredDescription({
      existingDescription: fullDesc,
      existingCompleteness: 'FULL',
      incomingDescription: shortPartial,
      incomingCompleteness: 'PARTIAL',
    }),
    false
  );
  assert.strictEqual(
    shouldReplaceStoredDescription({
      existingDescription: shortPartial,
      existingCompleteness: 'PARTIAL',
      incomingDescription: fullDesc,
      incomingCompleteness: 'FULL',
    }),
    true
  );
});

test('7. Existing DIRECT job compatibility: full DIRECT description assessed as FULL', () => {
  const directDesc = '<p>Direct employer role at CONTUNITY partner company building distributed backend APIs in Bengaluru with Go, PostgreSQL, and Kubernetes.</p>';
  assert.strictEqual(assessDescriptionCompleteness(directDesc, 'DIRECT'), 'FULL');
});

console.log(`\n========================================`);
console.log(`Description Preservation Tests: ${passed} Passed, 0 Failed`);
console.log(`========================================\n`);
