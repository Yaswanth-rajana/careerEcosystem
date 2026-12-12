import assert from 'node:assert';
import {
  APPROVED_CATEGORY_IDS,
  APPROVED_SPECIALIZATION_IDS,
  AUTHORITATIVE_CATEGORIES,
  AUTHORITATIVE_SPECIALIZATIONS,
  LEGACY_CAREER_DIRECTIONS,
  getCategoryById,
  getSpecializationById,
  getSpecializationsByCategory,
  getSpecializationsForLegacyDirection,
  getLegacyEquivalent,
  validateTaxonomyRegistryIntegrity,
} from '../services/jobs/taxonomy/authoritativeRegistry';

/**
 * Phase 2, Gate 1: Authoritative Taxonomy Registry Test Suite.
 *
 * 100% Isolated Pure Unit Tests.
 * Zero database connection. Zero Prisma dependencies.
 */

console.log('🧪 Starting Phase 2, Gate 1: Taxonomy Registry Unit Tests...\n');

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
// Section 1: Categories Validation
// ============================================================================
console.log('--- Section 1: Categories Structure and Helpers ---');

test('TEST 1: Exactly 15 categories are approved and registered', () => {
  assert.strictEqual(APPROVED_CATEGORY_IDS.length, 15);
  assert.strictEqual(Object.keys(AUTHORITATIVE_CATEGORIES).length, 15);
});

test('TEST 2: Category IDs match the approved 15 taxonomy baseline', () => {
  const expectedCategoryIds = [
    'software-development',
    'ai-machine-learning',
    'data-analytics',
    'cloud-computing',
    'devops-sre',
    'cybersecurity',
    'networking-infrastructure',
    'database-storage',
    'quality-assurance-testing',
    'mobile-development',
    'ui-ux-design',
    'tech-support-it-ops',
  ];

  for (const expectedId of expectedCategoryIds) {
    assert.ok(
      APPROVED_CATEGORY_IDS.includes(expectedId as any),
      `Missing category in APPROVED_CATEGORY_IDS: ${expectedId}`
    );
    const cat = AUTHORITATIVE_CATEGORIES[expectedId as any];
    assert.ok(cat, `Missing category in AUTHORITATIVE_CATEGORIES: ${expectedId}`);
    assert.strictEqual(cat.id, expectedId);
    assert.ok(cat.displayName && cat.displayName.length > 0);
    assert.ok(cat.description && cat.description.length > 0);
  }
});

test('TEST 3: getCategoryById() retrieves valid category and returns null for invalid input', () => {
  const softDev = getCategoryById('software-development');
  assert.ok(softDev);
  assert.strictEqual(softDev.displayName, 'Software Development');

  const cloud = getCategoryById('cloud-computing');
  assert.ok(cloud);
  assert.strictEqual(cloud.displayName, 'Cloud Computing');

  // Negative / edge cases
  assert.strictEqual(getCategoryById('non-existent-category'), null);
  assert.strictEqual(getCategoryById(''), null);
  assert.strictEqual(getCategoryById(null as any), null);
  assert.strictEqual(getCategoryById(undefined as any), null);
});

// ============================================================================
// Section 2: Specializations Validation
// ============================================================================
console.log('\n--- Section 2: Specializations Structure and Helpers ---');

test('TEST 4: Exactly 80 specializations are approved and registered', () => {
  assert.strictEqual(APPROVED_SPECIALIZATION_IDS.length, 80);
  assert.strictEqual(Object.keys(AUTHORITATIVE_SPECIALIZATIONS).length, 80);
});

test('TEST 5: All 74 specialization IDs are unique and strictly kebab-case', () => {
  const seenIds = new Set<string>();
  const kebabRegex = /^[a-z0-9]+(-[a-z0-9]+)*$/;

  for (const [key, spec] of Object.entries(AUTHORITATIVE_SPECIALIZATIONS)) {
    assert.strictEqual(key, spec.id, `Key "${key}" does not match spec.id "${spec.id}"`);
    assert.ok(!seenIds.has(spec.id), `Duplicate specialization ID: ${spec.id}`);
    seenIds.add(spec.id);
    assert.ok(kebabRegex.test(spec.id), `Specialization ID "${spec.id}" is not valid kebab-case`);
    assert.ok(spec.displayName && spec.displayName.length > 0);
  }
});

test('TEST 6: Every specialization belongs to a registered category', () => {
  for (const spec of Object.values(AUTHORITATIVE_SPECIALIZATIONS)) {
    const parentCategory = getCategoryById(spec.category);
    assert.ok(
      parentCategory !== null,
      `Specialization "${spec.id}" belongs to unregistered category "${spec.category}"`
    );
  }
});

test('TEST 7: getSpecializationById() retrieves valid specialization and handles invalid input', () => {
  const backendSpec = getSpecializationById('backend-development');
  assert.ok(backendSpec);
  assert.strictEqual(backendSpec.displayName, 'Backend Development');
  assert.strictEqual(backendSpec.category, 'software-development');
  assert.strictEqual(backendSpec.legacyEquivalent, null);

  const awsSpec = getSpecializationById('aws-cloud-engineering');
  assert.ok(awsSpec);
  assert.strictEqual(awsSpec.category, 'cloud-computing');
  assert.strictEqual(awsSpec.legacyEquivalent, 'cloud-engineer');

  // Negative / edge cases
  assert.strictEqual(getSpecializationById('fake-spec'), null);
  assert.strictEqual(getSpecializationById(''), null);
  assert.strictEqual(getSpecializationById(null as any), null);
});

// ============================================================================
// Section 3: Category-to-Specialization Distribution
// ============================================================================
console.log('\n--- Section 3: Category-to-Specialization Distribution ---');

test('TEST 8: Specialization counts per category match the exact approved distribution', () => {
  const expectedDistribution: Record<string, number> = {
    'software-development': 10,
    'ai-machine-learning': 7,
    'data-analytics': 7,
    'cloud-computing': 6,
    'devops-sre': 6,
    'cybersecurity': 6,
    'networking-infrastructure': 6,
    'database-storage': 5,
    'quality-assurance-testing': 6,
    'mobile-development': 5,
    'ui-ux-design': 5,
    'tech-support-it-ops': 5,
    'enterprise-technology': 2,
    'emerging-technologies': 2,
    'product-architecture-consulting': 2,
  };

  let totalCount = 0;
  for (const [catId, expectedCount] of Object.entries(expectedDistribution)) {
    const specs = getSpecializationsByCategory(catId);
    assert.strictEqual(
      specs.length,
      expectedCount,
      `Category "${catId}" has ${specs.length} specializations, expected ${expectedCount}`
    );
    totalCount += specs.length;

    // Verify all returned specs actually report this category
    for (const spec of specs) {
      assert.strictEqual(spec.category, catId);
    }
  }

  assert.strictEqual(totalCount, 80, `Total specializations sum to ${totalCount}, expected 80`);
});

test('TEST 9: getSpecializationsByCategory() returns empty array for invalid category', () => {
  assert.deepStrictEqual(getSpecializationsByCategory('invalid-cat'), []);
  assert.deepStrictEqual(getSpecializationsByCategory(''), []);
  assert.deepStrictEqual(getSpecializationsByCategory(null as any), []);
});

// ============================================================================
// Section 4: Legacy Equivalents & Bidirectional Compatibility
// ============================================================================
console.log('\n--- Section 4: Legacy Compatibility & Bidirectional Mappings ---');

test('TEST 10: All 10 canonical legacy career directions are present', () => {
  assert.strictEqual(LEGACY_CAREER_DIRECTIONS.length, 10);
  const expectedLegacy = [
    'cloud-engineer',
    'devops-engineer',
    'site-reliability-engineer',
    'virtualization-engineer',
    'server-engineer',
    'network-security-engineer',
    'backup-storage-engineer',
    'it-infrastructure-engineer',
    'microsoft-administrator',
    'it-service-management',
  ];

  for (const leg of expectedLegacy) {
    assert.ok(LEGACY_CAREER_DIRECTIONS.includes(leg as any), `Missing legacy direction: ${leg}`);
  }
});

test('TEST 11: Exactly 21 specializations map to legacy directions and 59 remain null', () => {
  let mappedCount = 0;
  let nullCount = 0;

  for (const spec of Object.values(AUTHORITATIVE_SPECIALIZATIONS)) {
    if (spec.legacyEquivalent !== null) {
      mappedCount++;
      assert.ok(
        (LEGACY_CAREER_DIRECTIONS as readonly string[]).includes(spec.legacyEquivalent),
        `Specialization "${spec.id}" has invalid legacyEquivalent: "${spec.legacyEquivalent}"`
      );
    } else {
      nullCount++;
    }
  }

  assert.strictEqual(mappedCount, 21, `Expected 21 mapped specializations, got ${mappedCount}`);
  assert.strictEqual(nullCount, 59, `Expected 59 null legacy specializations, got ${nullCount}`);
  assert.strictEqual(mappedCount + nullCount, 80);
});

test('TEST 12: getSpecializationsForLegacyDirection() resolves exact specialization subsets', () => {
  const expectedMappings: Record<string, string[]> = {
    'cloud-engineer': [
      'cloud-infrastructure',
      'cloud-architecture',
      'aws-cloud-engineering',
      'azure-cloud-engineering',
      'gcp-cloud-engineering',
    ],
    'devops-engineer': [
      'devops-engineering',
      'platform-engineering',
      'build-release-engineering',
      'devsecops-engineering',
    ],
    'site-reliability-engineer': [
      'site-reliability-engineering',
      'observability-engineering',
    ],
    'virtualization-engineer': [
      'virtualization-engineering',
    ],
    'server-engineer': [
      'linux-systems-administration',
      'windows-administration',
    ],
    'network-security-engineer': [
      'network-engineering',
      'network-security',
    ],
    'backup-storage-engineer': [
      'enterprise-storage-engineering',
      'backup-disaster-recovery',
    ],
    'it-infrastructure-engineer': [
      'datacenter-operations',
    ],
    'microsoft-administrator': [
      'enterprise-workplace-admin',
    ],
    'it-service-management': [
      'it-service-management-ops',
    ],
  };

  for (const [legacySlug, expectedSpecIds] of Object.entries(expectedMappings)) {
    const resolvedSpecs = getSpecializationsForLegacyDirection(legacySlug);
    const resolvedIds = resolvedSpecs.map((s) => s.id).sort();
    const expectedSorted = [...expectedSpecIds].sort();

    assert.deepStrictEqual(
      resolvedIds,
      expectedSorted,
      `Legacy direction "${legacySlug}" mapping mismatch.\nExpected: ${expectedSorted.join(', ')}\nGot: ${resolvedIds.join(', ')}`
    );
  }
});

test('TEST 13: getSpecializationsForLegacyDirection() handles unknown legacy directions', () => {
  assert.deepStrictEqual(getSpecializationsForLegacyDirection('unknown-direction'), []);
  assert.deepStrictEqual(getSpecializationsForLegacyDirection(''), []);
  assert.deepStrictEqual(getSpecializationsForLegacyDirection(null as any), []);
});

test('TEST 14: getLegacyEquivalent() returns correct slug or null', () => {
  assert.strictEqual(getLegacyEquivalent('aws-cloud-engineering'), 'cloud-engineer');
  assert.strictEqual(getLegacyEquivalent('enterprise-workplace-admin'), 'microsoft-administrator');
  assert.strictEqual(getLegacyEquivalent('frontend-development'), null);
  assert.strictEqual(getLegacyEquivalent('soc-incident-response'), null);
  assert.strictEqual(getLegacyEquivalent('non-existent'), null);
});

// ============================================================================
// Section 5: Specific Architectural Safeguards & Disambiguation Rules
// ============================================================================
console.log('\n--- Section 5: Architectural Disambiguation Safeguards ---');

test('TEST 15: SOC Incident Response has legacyEquivalent = null (no network security proxy)', () => {
  const soc = getSpecializationById('soc-incident-response');
  assert.ok(soc);
  assert.strictEqual(soc.legacyEquivalent, null);
});

test('TEST 16: Cloud Governance has legacyEquivalent = null (FinOps/GRC is not cloud-engineer)', () => {
  const gov = getSpecializationById('cloud-governance');
  assert.ok(gov);
  assert.strictEqual(gov.legacyEquivalent, null);
});

test('TEST 17: All software-development specializations have legacyEquivalent = null', () => {
  const softDevSpecs = getSpecializationsByCategory('software-development');
  for (const spec of softDevSpecs) {
    assert.strictEqual(spec.legacyEquivalent, null, `${spec.id} must have null legacyEquivalent`);
  }
});

test('TEST 18: All ai-machine-learning specializations have legacyEquivalent = null', () => {
  const aiSpecs = getSpecializationsByCategory('ai-machine-learning');
  for (const spec of aiSpecs) {
    assert.strictEqual(spec.legacyEquivalent, null, `${spec.id} must have null legacyEquivalent`);
  }
});

test('TEST 19: All data-analytics specializations have legacyEquivalent = null', () => {
  const dataSpecs = getSpecializationsByCategory('data-analytics');
  for (const spec of dataSpecs) {
    assert.strictEqual(spec.legacyEquivalent, null, `${spec.id} must have null legacyEquivalent`);
  }
});

test('TEST 20: All mobile-development specializations have legacyEquivalent = null', () => {
  const mobileSpecs = getSpecializationsByCategory('mobile-development');
  for (const spec of mobileSpecs) {
    assert.strictEqual(spec.legacyEquivalent, null, `${spec.id} must have null legacyEquivalent`);
  }
});

test('TEST 21: All ui-ux-design specializations have legacyEquivalent = null', () => {
  const designSpecs = getSpecializationsByCategory('ui-ux-design');
  for (const spec of designSpecs) {
    assert.strictEqual(spec.legacyEquivalent, null, `${spec.id} must have null legacyEquivalent`);
  }
});

test('TEST 22: All quality-assurance-testing specializations have legacyEquivalent = null', () => {
  const qaSpecs = getSpecializationsByCategory('quality-assurance-testing');
  for (const spec of qaSpecs) {
    assert.strictEqual(spec.legacyEquivalent, null, `${spec.id} must have null legacyEquivalent`);
  }
});

test('TEST 23: Azure Cloud vs Microsoft Administrator boundary is strictly preserved', () => {
  const azure = getSpecializationById('azure-cloud-engineering');
  assert.ok(azure);
  assert.strictEqual(azure.category, 'cloud-computing');
  assert.strictEqual(azure.legacyEquivalent, 'cloud-engineer');

  const m365 = getSpecializationById('enterprise-workplace-admin');
  assert.ok(m365);
  assert.strictEqual(m365.category, 'tech-support-it-ops');
  assert.strictEqual(m365.legacyEquivalent, 'microsoft-administrator');
});

// ============================================================================
// Section 6: Comprehensive Registry Self-Validation
// ============================================================================
console.log('\n--- Section 6: Registry Self-Validation ---');

test('TEST 24: validateTaxonomyRegistryIntegrity() executes cleanly with zero errors', () => {
  const report = validateTaxonomyRegistryIntegrity();
  assert.strictEqual(report.isValid, true);
  assert.strictEqual(report.totalCategories, 15);
  assert.strictEqual(report.totalSpecializations, 80);
  assert.strictEqual(report.mappedSpecializationsCount, 21);
  assert.strictEqual(report.unmappedSpecializationsCount, 59);
  assert.deepStrictEqual(report.errors, []);
});

console.log('\n========================================');
console.log(`Results: ${passedTests} Passed, 0 Failed`);
console.log('========================================\n');
