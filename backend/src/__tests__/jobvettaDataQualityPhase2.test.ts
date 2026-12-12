import assert from 'assert';
import { CareerDirectionClassifier } from '../services/jobs/careerDirectionClassifier';
import { ExperienceLevelClassifier } from '../services/jobs/experienceLevelClassifier';
import { JobEligibilityValidator } from '../services/jobs/jobEligibilityValidator';
import { RawJobPayload } from '../services/jobs/types';

let passed = 0;
let failed = 0;

function it(name: string, fn: () => void | Promise<void>) {
  try {
    const res = fn();
    if (res && typeof (res as any).then === 'function') {
      return (res as any)
        .then(() => {
          console.log(`  ✓ PASSED: ${name}`);
          passed++;
        })
        .catch((err: any) => {
          console.error(`  ✗ FAILED: ${name}`);
          console.error(`    ${err.message}\n`);
          failed++;
        });
    }
    console.log(`  ✓ PASSED: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    ${err.message}\n`);
    failed++;
  }
}

async function runTests() {
  console.log('🧪 Starting Jobvetta Data Quality Phase 2 Regression Test Suite...\n');

  // =========================================================================
  // TEST GROUP 1: Career Direction Reclassification on Previously Unclassified Roles
  // =========================================================================
  console.log('--- Test Group 1: Career Direction Classifier Enhancements ---');

  it('1.1 Microsoft 365 Administrator titles classify as microsoft-administrator', () => {
    const titles = [
      'Senior Administrator - Microsoft 365 Administration',
      'Microsoft 365 Administrator',
      'Network & Microsoft 365 Administrator',
      'Administrator, Microsoft 365 Cybersecurity',
      'Microsoft Windows System Administrator or IT Administrator',
      'Microsoft Fabric Platform Administrator',
      'Digital Workplace Administrator',
    ];

    for (const t of titles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.ok(res !== null, `Expected "${t}" to be classified`);
      assert.strictEqual(res?.careerDirection, 'microsoft-administrator', `Failed for "${t}"`);
      assert.ok(res!.confidence >= 0.60);
    }
  });

  it('1.2 VMware and Citrix Virtual Desktop titles classify as virtualization-engineer', () => {
    const titles = [
      'Track Lead - Vmware vSphere & vCenter,VMware vSAN',
      'Engineer - Citrix Virtual Desktops Essentials',
      'Azure Virtual Desktop Customer Engineer',
      'Azure Virtual Desktop L2 Engineer',
      'Senior Engineer, Virtualization',
    ];

    for (const t of titles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.ok(res !== null, `Expected "${t}" to be classified`);
      assert.strictEqual(res?.careerDirection, 'virtualization-engineer', `Failed for "${t}"`);
    }
  });

  it('1.3 Storage Engineering titles classify as backup-storage-engineer', () => {
    const titles = [
      'Senior Systems Engineer - Storage',
      'Storage AI Engineer',
      'Staff Software Engineer - Storage',
      'Senior Storage & Automation Engineer',
      'Storage L3 Engineer',
      'Storage and System Engineer',
      'Senior Development Engineer - Storage',
      'Mainframe Storage System Engineer',
    ];

    for (const t of titles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.ok(res !== null, `Expected "${t}" to be classified`);
      assert.strictEqual(res?.careerDirection, 'backup-storage-engineer', `Failed for "${t}"`);
    }
  });

  it('1.4 Server Operations and RDS titles classify as server-engineer', () => {
    const titles = [
      'Enterprise Server Operations Engineer – Level II',
      'Server Operations Engineer',
      'Mission Critical Servers Hardware Engineer',
      'Exchange Server Customer Engineer',
      'NOC L3 Engineer - Server',
      'Website & Server Support Engineer',
      'Engineer - Microsoft Windows, Microsoft Servers RDS',
    ];

    for (const t of titles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.ok(res !== null, `Expected "${t}" to be classified`);
      assert.strictEqual(res?.careerDirection, 'server-engineer', `Failed for "${t}"`);
    }
  });

  it('1.5 Network Security automation and policy roles classify as network-security-engineer', () => {
    const titles = [
      'Network Security Automation Engineer',
      'Network Security Policy Engineer',
      'Staff Engineer - Software Development (Cloud Networking & Network Security)',
      'Sr. Network Ops Engineer',
    ];

    for (const t of titles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.ok(res !== null, `Expected "${t}" to be classified`);
      assert.strictEqual(res?.careerDirection, 'network-security-engineer', `Failed for "${t}"`);
    }
  });

  it('1.6 Cloud backend and AI software titles classify as cloud-engineer', () => {
    const titles = [
      'Enterprise Cloud Software Engineer (Cloud Development, Azure/AWS, Ai Engineering)',
      'Staff Engineer - Cloud Backend Engineering',
      'Cloud AI Engineer, Technical Onboarding Center, Google Cloud',
    ];

    for (const t of titles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.ok(res !== null, `Expected "${t}" to be classified`);
      assert.strictEqual(res?.careerDirection, 'cloud-engineer', `Failed for "${t}"`);
    }
  });

  it('1.7 ITSM Service Delivery Manager roles classify as it-service-management', () => {
    const titles = [
      'Service Delivery Manager',
      'Track Manager - Release Management, ServiceNow',
      'IT&D Manager - Service Management - Knowledge & Service Catalogue',
    ];

    for (const t of titles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.ok(res !== null, `Expected "${t}" to be classified`);
      assert.strictEqual(res?.careerDirection, 'it-service-management', `Failed for "${t}"`);
    }
  });

  it('1.8 Insufficient or generic titles remain safely unclassified (confidence < 0.60)', () => {
    const ambiguousTitles = [
      'Sr Subject Matter Expert (Support&Ops)',
      'Systems Engineer 2',
      'Analyst',
      'Sr Analyst',
      'Administrator (Support & Operations)',
      'Delivery Manager',
    ];

    for (const t of ambiguousTitles) {
      const res = CareerDirectionClassifier.classify(t);
      assert.strictEqual(res, null, `Expected "${t}" to remain unclassified without description evidence`);
    }
  });

  // =========================================================================
  // TEST GROUP 2: Stage A Non-Technical Business Exclusions
  // =========================================================================
  console.log('\n--- Test Group 2: Stage A Non-Technical Exclusions ---');

  it('2.1 Excludes Bajaj Finance retail debt management and operations roles as NON_TECHNICAL', () => {
    const nonTechTitles = [
      'Cluster Manager - Debt Management Services - SME',
      'National Manager - Debt Management Services - SME',
      'Zonal Manager - Debt Management Services - SME',
      'Unit Manager - Debt Management Services - Compliance',
      'Unit Manager - Operations and Service',
      'Zonal Service Manager-General Manager-Service Department-Distribution and Aftermarket Business Unit',
    ];

    for (const title of nonTechTitles) {
      const dummyPayload: RawJobPayload = {
        externalId: 'test_nontech_1',
        source: 'JOBVETTA',
        sourceBoardToken: 'jobvetta-in',
        companyName: 'Bajaj Finance',
        title,
        locationRaw: 'Bengaluru, India',
        descriptionRaw: 'Retail finance and loan collection operations.',
        applyUrl: 'https://www.jobvetta.com/jobs/123',
        postedAt: new Date(),
        rawJson: {},
      };

      const result = JobEligibilityValidator.validate(dummyPayload);
      assert.strictEqual(result.outcome, 'INELIGIBLE', `Expected "${title}" to be INELIGIBLE`);
      assert.strictEqual(result.exclusionReason, 'NON_TECHNICAL');
    }
  });

  // =========================================================================
  // TEST GROUP 3: Experience Coverage & Entry-Level Classification
  // =========================================================================
  console.log('\n--- Test Group 3: Experience Level Classifier Enhancements ---');

  it('3.1 Classifies Jr. Server Engineer as Junior', () => {
    const level = ExperienceLevelClassifier.classify('Jr. Server Engineer');
    assert.strictEqual(level, 'Junior');
  });

  it('3.2 Classifies Assistant DevOps Engineer as Associate', () => {
    const level = ExperienceLevelClassifier.classify('Assistant DevOps Engineer');
    assert.strictEqual(level, 'Associate');
  });

  it('3.3 Preserves Senior classification for Senior Associate roles', () => {
    const level = ExperienceLevelClassifier.classify('Senior Associate Site Reliability Engineer');
    assert.strictEqual(level, 'Senior');
  });

  it('3.4 Preserves Trainee classification for Trainee roles', () => {
    const level = ExperienceLevelClassifier.classify('Trainee - Network Security Engineer');
    assert.strictEqual(level, 'Trainee');
  });

  console.log('\n======================================================================');
  console.log(`Phase 2 Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('======================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests();
