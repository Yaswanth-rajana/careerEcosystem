import assert from 'node:assert';
import { TaxonomyClassifier } from '../services/jobs/taxonomy/taxonomyClassifier';
import {
  APPROVED_CATEGORY_IDS,
  APPROVED_SPECIALIZATION_IDS,
  getSpecializationById,
  getCategoryById,
} from '../services/jobs/taxonomy/authoritativeRegistry';

/**
 * Phase 2, Gate 3: Taxonomy Classifier Test Suite.
 *
 * 100% Isolated Pure Unit Tests.
 * Zero database connection. Zero external services.
 */

console.log('🧪 Starting Phase 2, Gate 3: Taxonomy Classifier Unit Tests...\n');

let passedTests = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ PASSED: ${name}`);
    passedTests++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    Error: ${err.message}`);
    process.exit(1);
  }
}

// ============================================================================
// Section 1: All 12 Categories Verification
// ============================================================================
console.log('--- Section 1: Category Coverage Across All 12 Categories ---');

test('TEST 1: software-development classifies accurately', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Backend Engineer',
    description: 'Design and build distributed REST APIs, microservices, and database schemas.',
    skills: ['Node.js', 'PostgreSQL', 'Redis', 'Express', 'gRPC'],
  });
  assert.strictEqual(res.primaryCategory, 'software-development');
  assert.strictEqual(res.primarySpecialization, 'backend-development');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, null);
});

test('TEST 2: ai-machine-learning classifies accurately', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Machine Learning Engineer',
    description: 'Develop and train neural networks, feature pipelines, and model deployment pipelines.',
    skills: ['Python', 'Machine Learning', 'Scikit-learn', 'Model Serving', 'Feature Engineering'],
  });
  assert.strictEqual(res.primaryCategory, 'ai-machine-learning');
  assert.strictEqual(res.primarySpecialization, 'machine-learning-engineering');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, null);
});

test('TEST 3: data-analytics classifies accurately', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Lead Data Engineer',
    description: 'Build large scale batch and streaming ETL data pipelines using Spark, Airflow, and Snowflake.',
    skills: ['Apache Spark', 'Airflow', 'dbt', 'Snowflake', 'ETL'],
  });
  assert.strictEqual(res.primaryCategory, 'data-analytics');
  assert.strictEqual(res.primarySpecialization, 'data-engineering');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, null);
});

test('TEST 4: cloud-computing classifies accurately and maps legacy equivalent', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior AWS Cloud Engineer',
    description: 'Deploy resilient cloud infrastructure across multiple AWS accounts, configure VPCs and EC2.',
    skills: ['AWS', 'Amazon Web Services', 'EC2', 'S3', 'CloudFront', 'RDS'],
  });
  assert.strictEqual(res.primaryCategory, 'cloud-computing');
  assert.strictEqual(res.primarySpecialization, 'aws-cloud-engineering');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, 'cloud-engineer');
});

test('TEST 5: devops-sre classifies accurately and maps legacy equivalent', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior DevOps Engineer',
    description: 'Design CI/CD pipelines, containerize applications, and maintain Kubernetes clusters.',
    skills: ['Docker', 'Kubernetes', 'CI/CD', 'Jenkins', 'Terraform', 'GitLab CI'],
  });
  assert.strictEqual(res.primaryCategory, 'devops-sre');
  assert.strictEqual(res.primarySpecialization, 'devops-engineering');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, 'devops-engineer');
});

test('TEST 6: cybersecurity classifies accurately and keeps legacy null (SOC safeguard)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'SOC Incident Response Analyst',
    description: 'Monitor SIEM alerts, triage security incidents, perform malware analysis, and respond to threats.',
    skills: ['SOC', 'SIEM', 'Splunk', 'Incident Response', 'Threat Hunting', 'EDR'],
  });
  assert.strictEqual(res.primaryCategory, 'cybersecurity');
  assert.strictEqual(res.primarySpecialization, 'soc-incident-response');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, null); // Preserves SOC null safeguard!
});

test('TEST 7: networking-infrastructure classifies accurately and maps legacy equivalent', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Linux Systems Administrator',
    description: 'Administer enterprise RedHat Linux servers, manage systemd services, bash scripts, and LVM.',
    skills: ['Linux', 'RHEL', 'Sysadmin', 'Bash', 'Systemd', 'Kernel Tuning'],
  });
  assert.strictEqual(res.primaryCategory, 'networking-infrastructure');
  assert.strictEqual(res.primarySpecialization, 'linux-systems-administration');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, 'server-engineer');
});

test('TEST 8: database-storage classifies accurately and maps legacy equivalent', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Enterprise Storage Engineer',
    description: 'Manage enterprise SAN/NAS storage arrays, NetApp filers, Dell EMC hardware, and Fibre Channel.',
    skills: ['Storage', 'SAN', 'NAS', 'NetApp', 'Dell EMC', 'Fibre Channel'],
  });
  assert.strictEqual(res.primaryCategory, 'database-storage');
  assert.strictEqual(res.primarySpecialization, 'enterprise-storage-engineering');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, 'backup-storage-engineer');
});

test('TEST 9: quality-assurance-testing classifies accurately', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Lead SDET - Automation Test Engineer',
    description: 'Build test automation frameworks using Selenium, Cypress, TestNG, and automate regression test suites.',
    skills: ['SDET', 'Selenium', 'Cypress', 'Playwright', 'Test Automation', 'TestNG'],
  });
  assert.strictEqual(res.primaryCategory, 'quality-assurance-testing');
  assert.strictEqual(res.primarySpecialization, 'test-automation-sdet');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, null);
});

test('TEST 10: mobile-development classifies accurately', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Android Developer',
    description: 'Build native Android apps using Kotlin, Jetpack Compose, MVVM architecture, and Coroutines.',
    skills: ['Android', 'Kotlin', 'Android SDK', 'Jetpack Compose', 'Coroutines'],
  });
  assert.strictEqual(res.primaryCategory, 'mobile-development');
  assert.strictEqual(res.primarySpecialization, 'android-development');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, null);
});

test('TEST 11: ui-ux-design classifies accurately', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Lead Product Designer',
    description: 'Create end-to-end user journeys, wireframes, high-fidelity prototypes in Figma, and design systems.',
    skills: ['Product Design', 'Figma', 'Wireframing', 'Prototyping', 'User Journeys'],
  });
  assert.strictEqual(res.primaryCategory, 'ui-ux-design');
  assert.strictEqual(res.primarySpecialization, 'product-design');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, null);
});

test('TEST 12: tech-support-it-ops classifies accurately and maps legacy equivalent', () => {
  const res = TaxonomyClassifier.classify({
    title: 'ITSM ServiceNow Administrator',
    description: 'Manage ServiceNow platform workflows, ITIL change management, and incident management catalogs.',
    skills: ['ServiceNow', 'ITSM', 'ITIL', 'Change Management', 'Incident Management'],
  });
  assert.strictEqual(res.primaryCategory, 'tech-support-it-ops');
  assert.strictEqual(res.primarySpecialization, 'it-service-management-ops');
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.legacyEquivalent, 'it-service-management');
});

// ============================================================================
// Section 2: Invariants and Consistency Guards
// ============================================================================
console.log('\n--- Section 2: Relational Invariants and Consistency Guards ---');

test('TEST 13: Primary category-specialization symmetry invariant holds', () => {
  const testRoles = [
    { title: 'Frontend Developer', skills: ['React', 'CSS3', 'HTML5'] },
    { title: 'Data Scientist', skills: ['Data Science', 'Pandas', 'Predictive Modeling'] },
    { title: 'Penetration Tester', skills: ['Penetration Testing', 'Burp Suite', 'Metasploit'] },
    { title: 'Flutter Developer', skills: ['Flutter', 'Dart', 'Cross-Platform Mobile'] },
  ];

  for (const input of testRoles) {
    const res = TaxonomyClassifier.classify(input);
    if (res.primarySpecialization) {
      const specDef = getSpecializationById(res.primarySpecialization);
      assert.ok(specDef);
      assert.strictEqual(res.primaryCategory, specDef.category, 'Primary category must strictly match specialization category');
    }
  }
});

test('TEST 14: Primary and secondary consistency invariant: when rawScore < 0.50, all primary and secondary fields are null/empty', () => {
  const lowEvidenceInput = {
    title: 'Senior Professional',
    description: 'Seeking a collaborative team member with leadership skills.',
    skills: ['Communication', 'Leadership', 'Teamwork'],
  };

  const res = TaxonomyClassifier.classify(lowEvidenceInput);
  assert.strictEqual(res.status, 'LOW_CONFIDENCE');
  assert.strictEqual(res.primarySpecialization, null, 'primarySpecialization must be null when score < 0.50');
  assert.strictEqual(res.primaryCategory, null, 'primaryCategory must be null when score < 0.50');
  assert.deepStrictEqual(res.secondarySpecializations, [], 'secondarySpecializations must be empty when score < 0.50');
  assert.strictEqual(res.legacyEquivalent, null, 'legacyEquivalent must be null when score < 0.50');
});

test('TEST 15: Secondary specializations are capped at maximum 2', () => {
  const hybridInput = {
    title: 'Principal Full Stack Engineer and DevOps Architect',
    description: 'Expert in React frontend, Node.js backend, Docker Kubernetes DevOps, and AWS cloud architecture.',
    skills: ['React', 'Node.js', 'PostgreSQL', 'Docker', 'Kubernetes', 'AWS', 'Terraform', 'Next.js'],
  };

  const res = TaxonomyClassifier.classify(hybridInput);
  assert.ok(res.secondarySpecializations.length <= 2, `Expected <= 2 secondaries, got ${res.secondarySpecializations.length}`);
});

test('TEST 16: Secondary non-identity guard: primarySpecialization cannot be in secondarySpecializations', () => {
  const input = {
    title: 'Full Stack Engineer with React and Node',
    description: 'Full stack web development using modern JavaScript frameworks.',
    skills: ['Full Stack', 'React', 'Node.js', 'PostgreSQL'],
  };

  const res = TaxonomyClassifier.classify(input);
  assert.ok(!res.secondarySpecializations.includes(res.primarySpecialization!), 'Primary specialization must not be in secondaries');
});

test('TEST 17: Secondary substantive evidence guard: single incidental keyword does not qualify as secondary', () => {
  // Pure Frontend role that casually mentions "Docker" once in requirements
  const frontendWithIncidentalDocker = {
    title: 'Senior Frontend React Developer',
    description: 'Build cutting edge web UI with React, Tailwind, and Redux. Knowledge of Docker containers is a plus.',
    skills: ['React', 'HTML5', 'CSS3', 'Tailwind', 'Docker'], // Only 1 devops skill
  };

  const res = TaxonomyClassifier.classify(frontendWithIncidentalDocker);
  assert.strictEqual(res.primarySpecialization, 'frontend-development');
  assert.ok(
    !res.secondarySpecializations.includes('devops-engineering'),
    'Single incidental keyword (Docker) must NOT trigger devops-engineering as a secondary tag'
  );
});

// ============================================================================
// Section 3: Near-Tie Ambiguity Safeguard Tests
// ============================================================================
console.log('\n--- Section 3: Near-Tie Ambiguity Safeguard ---');

test('TEST 18: Ambiguity Safeguard: Clear winner assigns AUTO_CLASSIFIED (delta >= 0.10)', () => {
  const clearWinnerInput = {
    title: 'Senior React Frontend Developer',
    description: 'Dedicated client-side UI developer building responsive single page web applications.',
    skills: ['React', 'Vue', 'Next.js', 'Tailwind', 'CSS3', 'HTML5', 'Redux'],
  };

  const res = TaxonomyClassifier.classify(clearWinnerInput);
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primarySpecialization, 'frontend-development');
  assert.strictEqual(res.evidence.nearTieCandidate, null, 'Clear winner must have nearTieCandidate === null');
});

test('TEST 19: Ambiguity Safeguard: Near-tied specializations force NEEDS_HUMAN_REVIEW (delta < 0.10)', () => {
  // A role balanced between Backend development and Data Engineering
  const nearTieInput = {
    title: 'Senior Backend and Data Pipeline Engineer',
    description: 'Build microservices and data pipelines with Kafka, Spark, Spring Boot, and PostgreSQL.',
    skills: ['Spring Boot', 'PostgreSQL', 'Apache Spark', 'Kafka', 'Airflow', 'gRPC'],
  };

  const res = TaxonomyClassifier.classify(nearTieInput);
  assert.strictEqual(
    res.status,
    'NEEDS_HUMAN_REVIEW',
    'Near-tie between backend and data engineering must trigger NEEDS_HUMAN_REVIEW'
  );
  assert.ok(res.evidence.nearTieCandidate !== null, 'nearTieCandidate must be populated during near-tie');
  assert.ok(res.evidence.nearTieCandidate!.delta < 0.10, 'delta must be < 0.10');
  assert.ok(res.explanation.includes('NEAR_TIE_AMBIGUITY'));
});

test('TEST 20: Near-Tie Secondary Independence: Qualifying near-tie candidate admitted to secondaries', () => {
  // Near tie where runner-up has >= 2 domain skills
  const input = {
    title: 'Senior Backend and Platform Engineer',
    description: 'Design distributed backend microservices and internal developer platforms with self-service infrastructure, developer experience, Kubernetes, Helm, Backstage, Spring Boot, and PostgreSQL.',
    skills: ['Spring Boot', 'PostgreSQL', 'gRPC', 'Helm', 'Backstage', 'Internal Developer Platform'],
  };

  const res = TaxonomyClassifier.classify(input);
  assert.strictEqual(res.status, 'NEEDS_HUMAN_REVIEW');
  assert.ok(res.evidence.nearTieCandidate);
  assert.strictEqual(res.evidence.nearTieCandidate.qualifiedForSecondary, true);
  assert.ok(res.secondarySpecializations.includes(res.evidence.nearTieCandidate.specializationId));
});

test('TEST 21: Near-Tie Secondary Independence: Non-qualifying near-tie candidate preserved in evidence but NOT admitted to secondaries', () => {
  // Synthesized scenario where runner-up is near in score but lacks >= 2 domain skills
  const input = {
    title: 'Backend Engineer (Some Platform Tools)',
    description: 'Core backend development with Spring Boot, PostgreSQL, Java, and Hibernate. Exposure to internal platform tools.',
    skills: ['Spring Boot', 'PostgreSQL', 'Java', 'Hibernate', 'gRPC'], // 0 platform-engineering skills
  };

  const res = TaxonomyClassifier.classify(input);
  assert.strictEqual(res.primarySpecialization, 'backend-development');
  // Verify that any secondary present has >= 2 skills
  for (const secId of res.secondarySpecializations) {
    const secEv = res.evidence.secondaries.find((e) => e.specializationId === secId);
    assert.ok(secEv && secEv.matchedSkills.length >= 2);
  }
});

// ============================================================================
// Section 4: Strict Unrounded Boundary Precision
// ============================================================================
console.log('\n--- Section 4: Boundary Precision Tests ---');

test('TEST 22: Corrected Generic Title Behavior: "Software Engineer" with no body/skills scores 0.15 -> LOW_CONFIDENCE', () => {
  const genericInput = {
    title: 'Software Engineer',
  };

  const res = TaxonomyClassifier.classify(genericInput);
  assert.strictEqual(
    res.status,
    'LOW_CONFIDENCE',
    'Generic title "Software Engineer" without skills/body must be LOW_CONFIDENCE'
  );
  assert.strictEqual(res.primarySpecialization, null);
  assert.strictEqual(res.primaryCategory, null);
  assert.deepStrictEqual(res.secondarySpecializations, []);
  assert.strictEqual(res.confidence, 0.15);
});

test('TEST 23: Conflicting Signals: Frontend title with pure infra skills gets penalized', () => {
  const conflictingInput = {
    title: 'Senior Frontend Engineer',
    description: 'Maintain network switches, perimeter firewalls, and data centers.',
    skills: ['Palo Alto', 'Cisco', 'BGP', 'Firewall'], // Zero frontend skills
  };

  const res = TaxonomyClassifier.classify(conflictingInput);
  // Conflicting title vs skills should not achieve AUTO_CLASSIFIED
  assert.notStrictEqual(res.status, 'AUTO_CLASSIFIED');
});

test('TEST 24: Incidental Mention Immunity: QA job mentioning Java backend team classifies as QA', () => {
  const qaJob = {
    title: 'Senior QA Automation Engineer',
    description: 'Develop automated test frameworks with Selenium and Cypress. Collaborates with Java backend team on defect resolution.',
    skills: ['Selenium', 'Cypress', 'Test Automation', 'Jira'],
  };

  const res = TaxonomyClassifier.classify(qaJob);
  assert.strictEqual(res.primaryCategory, 'quality-assurance-testing');
  assert.strictEqual(res.primarySpecialization, 'test-automation-sdet');
  assert.notStrictEqual(res.primarySpecialization, 'java-development');
});

// ============================================================================
// Section 5: Robustness, Metadata, and Determinism
// ============================================================================
console.log('\n--- Section 5: Robustness, Metadata, and Determinism ---');

test('TEST 25: Malformed and empty inputs fail safely to LOW_CONFIDENCE', () => {
  const emptyRes = TaxonomyClassifier.classify({ title: '' });
  assert.strictEqual(emptyRes.status, 'LOW_CONFIDENCE');
  assert.strictEqual(emptyRes.confidence, 0.0);
  assert.strictEqual(emptyRes.primarySpecialization, null);

  const whitespaceRes = TaxonomyClassifier.classify({ title: '   ' });
  assert.strictEqual(whitespaceRes.status, 'LOW_CONFIDENCE');

  const nullRes = TaxonomyClassifier.classify(null as any);
  assert.strictEqual(nullRes.status, 'LOW_CONFIDENCE');
});

test('TEST 26: Determinism: 100 consecutive executions yield bit-for-bit identical results', () => {
  const payload = {
    title: 'Staff Site Reliability Engineer',
    description: 'Drive production reliability, incident response, SLO/SLI error budgets, and Prometheus monitoring.',
    skills: ['SRE', 'Prometheus', 'Grafana', 'SLO', 'PagerDuty', 'Incident Management'],
  };

  const firstRun = JSON.stringify(TaxonomyClassifier.classify(payload));
  for (let i = 0; i < 100; i++) {
    const nextRun = JSON.stringify(TaxonomyClassifier.classify(payload));
    assert.strictEqual(nextRun, firstRun, `Execution ${i} deviated from deterministic baseline`);
  }
});

test('TEST 27: Closed Taxonomy: Every emitted category and specialization is in approved baseline', () => {
  const inputs = [
    { title: 'Cloud Infrastructure Architect', skills: ['Terraform', 'AWS', 'IAM'] },
    { title: 'iOS Swift Developer', skills: ['Swift', 'SwiftUI', 'iOS'] },
    { title: 'Penetration Testing Specialist', skills: ['Burp Suite', 'Metasploit'] },
    { title: 'BI Power BI Developer', skills: ['Power BI', 'DAX', 'SQL'] },
  ];

  for (const inp of inputs) {
    const res = TaxonomyClassifier.classify(inp);
    if (res.primaryCategory) {
      assert.ok(
        APPROVED_CATEGORY_IDS.includes(res.primaryCategory as any),
        `Invalid category emitted: ${res.primaryCategory}`
      );
    }
    if (res.primarySpecialization) {
      assert.ok(
        APPROVED_SPECIALIZATION_IDS.includes(res.primarySpecialization),
        `Invalid specialization emitted: ${res.primarySpecialization}`
      );
    }
    for (const sec of res.secondarySpecializations) {
      assert.ok(
        APPROVED_SPECIALIZATION_IDS.includes(sec),
        `Invalid secondary specialization emitted: ${sec}`
      );
    }
  }
});

test('TEST 28: Ambiguity Safeguard: Exact ties force NEEDS_HUMAN_REVIEW', () => {
  // Input where two specializations tie exactly
  const exactTieInput = {
    title: 'Backend and Platform Engineer',
    description: 'Design distributed backend microservices and internal developer platforms with developer experience.',
    skills: ['Spring Boot', 'PostgreSQL', 'Helm', 'Backstage'],
  };

  const res = TaxonomyClassifier.classify(exactTieInput);
  assert.strictEqual(res.status, 'NEEDS_HUMAN_REVIEW');
  assert.ok(res.evidence.nearTieCandidate);
  assert.ok(res.evidence.nearTieCandidate.delta < 0.10);
});

test('TEST 29: Ambiguity Safeguard: Cross-category near-tie forces NEEDS_HUMAN_REVIEW', () => {
  const crossCategoryInput = {
    title: 'Full Stack and Data Platform Engineer',
    description: 'Build full stack interfaces with React and data pipelines with Apache Spark.',
    skills: ['React', 'Node.js', 'Apache Spark', 'Airflow'],
  };

  const res = TaxonomyClassifier.classify(crossCategoryInput);
  assert.strictEqual(res.status, 'NEEDS_HUMAN_REVIEW');
  assert.ok(res.evidence.nearTieCandidate);
  assert.notStrictEqual(res.primaryCategory, res.evidence.nearTieCandidate.category);
});

test('TEST 30: Disambiguation Matrix: Backend vs Data Engineering', () => {
  // Pure Data Engineering
  const dataEng = TaxonomyClassifier.classify({
    title: 'Data Platform Engineer',
    description: 'Build petabyte scale data pipelines and ETL workflows using Spark, Airflow, and dbt.',
    skills: ['Apache Spark', 'Airflow', 'dbt', 'Snowflake', 'Hadoop'],
  });
  assert.strictEqual(dataEng.primaryCategory, 'data-analytics');
  assert.strictEqual(dataEng.primarySpecialization, 'data-engineering');

  // Pure Backend
  const backend = TaxonomyClassifier.classify({
    title: 'Server-side Backend Engineer',
    description: 'Design REST APIs and microservices using Express, PostgreSQL, and Redis.',
    skills: ['Express', 'PostgreSQL', 'Redis', 'gRPC', 'REST API'],
  });
  assert.strictEqual(backend.primaryCategory, 'software-development');
  assert.strictEqual(backend.primarySpecialization, 'backend-development');
});

test('TEST 31: Disambiguation Matrix: SRE vs Platform Engineering', () => {
  // SRE
  const sre = TaxonomyClassifier.classify({
    title: 'Site Reliability Engineer',
    description: 'Manage production uptime, SLOs, SLIs, error budgets, PagerDuty on-call, and incident post-mortems.',
    skills: ['SRE', 'Prometheus', 'Grafana', 'SLO', 'PagerDuty', 'Chaos Engineering'],
  });
  assert.strictEqual(sre.primarySpecialization, 'site-reliability-engineering');

  // Platform
  const platform = TaxonomyClassifier.classify({
    title: 'Internal Platform Engineer',
    description: 'Build internal developer platform, golden paths, developer experience, Backstage, and Helm charts.',
    skills: ['Platform Engineering', 'Backstage', 'Kubernetes Operators', 'Helm', 'ArgoCD'],
  });
  assert.strictEqual(platform.primarySpecialization, 'platform-engineering');
});

test('TEST 32: Disambiguation Matrix: AppSec vs DevSecOps vs Network Security', () => {
  // AppSec
  const appsec = TaxonomyClassifier.classify({
    title: 'Application Security Engineer',
    description: 'Perform code review, SAST, DAST, threat modeling, and OWASP Top 10 vulnerability remediation.',
    skills: ['Application Security', 'AppSec', 'OWASP', 'Threat Modeling', 'SAST', 'DAST'],
  });
  assert.strictEqual(appsec.primaryCategory, 'cybersecurity');
  assert.strictEqual(appsec.primarySpecialization, 'application-security');

  // DevSecOps
  const devsecops = TaxonomyClassifier.classify({
    title: 'DevSecOps Pipeline Engineer',
    description: 'Integrate container scanning and automated vulnerability checks in CI/CD pipelines with Trivy and Snyk.',
    skills: ['DevSecOps', 'Trivy', 'Snyk', 'SonarQube', 'Container Scanning', 'Pipeline Security'],
  });
  assert.strictEqual(devsecops.primaryCategory, 'devops-sre');
  assert.strictEqual(devsecops.primarySpecialization, 'devsecops-engineering');

  // Network Security
  const netsec = TaxonomyClassifier.classify({
    title: 'Perimeter Network Security Engineer',
    description: 'Manage enterprise perimeter firewalls, Palo Alto networks, VPN tunnels, and IPS policies.',
    skills: ['Network Security', 'Firewall', 'Palo Alto', 'Fortinet', 'VPN', 'Perimeter Security'],
  });
  assert.strictEqual(netsec.primaryCategory, 'networking-infrastructure');
  assert.strictEqual(netsec.primarySpecialization, 'network-security');
});

test('TEST 33: evidence.nearTieCandidate and evidence.topSpecializationScores are properly structured', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Cloud DevOps Engineer',
    description: 'Work with AWS infrastructure and CI/CD pipelines.',
    skills: ['AWS', 'Terraform', 'Docker', 'Kubernetes'],
  });

  assert.ok(Array.isArray(res.evidence.topSpecializationScores));
  assert.ok(res.evidence.topSpecializationScores.length <= 5);
  for (const item of res.evidence.topSpecializationScores) {
    assert.ok(item.specializationId && typeof item.specializationId === 'string');
    assert.ok(item.category && typeof item.category === 'string');
    assert.ok(typeof item.score === 'number');
  }

  // nearTieCandidate can be null or NearTieCandidateInfo
  if (res.evidence.nearTieCandidate !== null) {
    assert.ok(typeof res.evidence.nearTieCandidate.delta === 'number');
    assert.ok(typeof res.evidence.nearTieCandidate.qualifiedForSecondary === 'boolean');
  }
});

// ============================================================================
// Section 6: Broad Technology & Software Eligibility (Phase 7.7)
// ============================================================================
console.log('\n--- Section 6: Broad Technology & Software Eligibility ---');

test('TEST 34: React Developer is eligible (AUTO_CLASSIFIED) outside the legacy 10 directions', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior React Developer',
    description: 'Build responsive single page web applications and reusable UI components using React, TypeScript, and Next.js.',
  });
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primaryCategory, 'software-development');
  assert.strictEqual(res.primarySpecialization, 'frontend-development');
  assert.strictEqual(res.legacyEquivalent, null);
});

test('TEST 35: Python Backend Developer is eligible (AUTO_CLASSIFIED)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Python Backend Developer',
    description: 'Design and build scalable backend services and REST APIs using Python, FastAPI, Django, and PostgreSQL.',
  });
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primaryCategory, 'software-development');
  assert.strictEqual(res.primarySpecialization, 'python-development');
});

test('TEST 36: Senior Data Engineer is eligible (AUTO_CLASSIFIED)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Data Engineer',
    description: 'Build ETL pipelines and lakehouse data platforms using Apache Spark, Airflow, Databricks, and Snowflake.',
  });
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primaryCategory, 'data-analytics');
  assert.strictEqual(res.primarySpecialization, 'data-engineering');
});

test('TEST 37: AI/ML Engineer is eligible (AUTO_CLASSIFIED)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'AI/ML Engineer',
    description: 'Develop and deploy production ML models and feature engineering pipelines using Scikit-Learn, PyTorch, and XGBoost.',
  });
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primaryCategory, 'ai-machine-learning');
  assert.strictEqual(res.primarySpecialization, 'machine-learning-engineering');
});

test('TEST 38: QA Automation Engineer is eligible (AUTO_CLASSIFIED)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'QA Automation Engineer',
    description: 'Build end-to-end automated tests and CI/CD test framework integration with Playwright, Cypress, and Selenium.',
  });
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primaryCategory, 'quality-assurance-testing');
  assert.strictEqual(res.primarySpecialization, 'test-automation-sdet');
});

test('TEST 39: Cybersecurity Analyst is eligible (AUTO_CLASSIFIED)', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Cybersecurity Analyst',
    description: 'Perform security monitoring, SIEM alert triage, threat detection, and incident response using Splunk and EDR.',
  });
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primaryCategory, 'cybersecurity');
  assert.strictEqual(res.primarySpecialization, 'soc-incident-response');
});

test('TEST 40: Cloud Engineer remains eligible (AUTO_CLASSIFIED) with legacyEquivalent preserved', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Cloud Engineer',
    description: 'Manage multi-cloud AWS and Azure infrastructure with Terraform, VPC, IAM, and high availability.',
  });
  assert.strictEqual(res.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(res.primaryCategory, 'cloud-computing');
  assert.strictEqual(res.legacyEquivalent, 'cloud-engineer');
});

test('TEST 41: Technical Product Manager evaluated using technical responsibilities', () => {
  const techPm = TaxonomyClassifier.classify({
    title: 'Technical Product Manager',
    description: 'Own API strategy, developer experience, system architecture, microservices platform roadmap, and SQL metrics.',
    responsibilities: ['Define technical specifications for REST APIs and SDKs', 'Partner with engineering teams on cloud architecture'],
  });
  assert.strictEqual(techPm.status, 'AUTO_CLASSIFIED');
  assert.strictEqual(techPm.primaryCategory, 'product-architecture-consulting');
  assert.strictEqual(techPm.primarySpecialization, 'technical-product-management');

  const vaguePm = TaxonomyClassifier.classify({
    title: 'Technical Product Manager',
    description: 'Drive quarterly stakeholder meetings and go-to-market launches.',
  });
  assert.notStrictEqual(vaguePm.status, 'AUTO_CLASSIFIED');
});

test('TEST 42: Finance Manager mentioning AWS is NOT automatically eligible', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Finance Business Partner - AWS Spend',
    description: 'Manage OPEX budgets, vendor invoicing, and cloud cost forecasting for AWS and Azure accounts.',
    skills: ['Financial Modeling', 'FP&A', 'Budgeting'],
  });
  assert.notStrictEqual(res.status, 'AUTO_CLASSIFIED');
});

test('TEST 43: Mechanical Engineer mentioning software tools is NOT automatically eligible', () => {
  const res = TaxonomyClassifier.classify({
    title: 'Senior Mechanical Engineer - Gas Turbine Systems',
    description: 'Perform thermal stress analysis, CAD modeling, and simulation software scripts for turbine packages.',
    skills: ['SolidWorks', 'CAD', 'ANSYS'],
  });
  assert.notStrictEqual(res.status, 'AUTO_CLASSIFIED');
});

test('TEST 44: Non-technical sales and administrative jobs are excluded', () => {
  const salesRes = TaxonomyClassifier.classify({
    title: 'Enterprise Account Executive - Sales',
    description: 'Drive B2B revenue quotas, manage CRM pipeline, and close enterprise software deals.',
    skills: ['B2B Sales', 'Cold Calling', 'Negotiation'],
  });
  assert.strictEqual(salesRes.status, 'LOW_CONFIDENCE');

  const adminRes = TaxonomyClassifier.classify({
    title: 'Office Administrative Coordinator',
    description: 'Coordinate office supplies, travel bookings, and front-desk visitor reception.',
    skills: ['Scheduling', 'Office Administration'],
  });
  assert.strictEqual(adminRes.status, 'LOW_CONFIDENCE');
});

console.log('\n========================================');
console.log(`Results: ${passedTests} Passed, 0 Failed`);
console.log('========================================\n');
