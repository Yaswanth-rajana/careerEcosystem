import assert from 'node:assert';
import {
  validateLegacyDirection,
  mapLegacyDirectionToTaxonomy,
  mapSpecializationToLegacy,
  isAmbiguousLegacyDirection,
  getAmbiguityDisambiguation,
  resolveLegacyRecordTaxonomy,
  buildLegacyQueryWhereClause,
} from '../services/jobs/taxonomy/legacyCompatibilityMapper';
import {
  LEGACY_CAREER_DIRECTIONS,
  AUTHORITATIVE_SPECIALIZATIONS,
  getSpecializationsForLegacyDirection,
} from '../services/jobs/taxonomy/authoritativeRegistry';

/**
 * Phase 2, Gate 2: Legacy Compatibility Mapper Unit Tests.
 *
 * 100% Isolated Pure Unit Tests.
 * Zero database connection. Zero external services.
 */

console.log('🧪 Starting Phase 2, Gate 2: Legacy Compatibility Mapper Unit Tests...\n');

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
// Section 1: Legacy Validation Tests
// ============================================================================
console.log('--- Section 1: Legacy Direction Validation ---');

test('TEST 1: All 10 canonical legacy career directions validate successfully', () => {
  for (const legacySlug of LEGACY_CAREER_DIRECTIONS) {
    const res = validateLegacyDirection(legacySlug);
    assert.strictEqual(res.isValid, true, `Expected ${legacySlug} to be valid`);
    assert.strictEqual(res.canonicalSlug, legacySlug);
    assert.strictEqual(res.hasMatchingSpecializations, true);
  }
});

test('TEST 2: Title and case variations normalize to canonical slugs', () => {
  const variations: Array<[string, string]> = [
    ['Cloud Engineer', 'cloud-engineer'],
    ['CLOUD-ENGINEER', 'cloud-engineer'],
    ['  DevOps Engineer  ', 'devops-engineer'],
    ['Site Reliability Engineer', 'site-reliability-engineer'],
    ['Network & Security Engineer', 'network-security-engineer'],
    ['Network and Security Engineer', 'network-security-engineer'],
    ['network-security-engineer', 'network-security-engineer'],
    ['Backup & Storage Engineer', 'backup-storage-engineer'],
    ['IT Infrastructure Engineer', 'it-infrastructure-engineer'],
    ['Microsoft Administrator', 'microsoft-administrator'],
    ['IT Service Management', 'it-service-management'],
  ];

  for (const [input, expectedSlug] of variations) {
    const res = validateLegacyDirection(input);
    assert.strictEqual(res.isValid, true, `Input "${input}" should be valid`);
    assert.strictEqual(res.canonicalSlug, expectedSlug, `Input "${input}" should resolve to "${expectedSlug}"`);
  }
});

test('TEST 3: Unknown or unsupported legacy values are rejected safely', () => {
  const invalidInputs = [
    'full-stack-engineer',
    'software-engineer',
    'backend-developer',
    'random-junk-slug',
    'devops', // Partial keyword without exact slug match
    'cloud',
    'it-admin',
  ];

  for (const invalid of invalidInputs) {
    const res = validateLegacyDirection(invalid);
    assert.strictEqual(res.isValid, false, `"${invalid}" must be rejected as invalid`);
    assert.strictEqual(res.canonicalSlug, null);
    assert.strictEqual(res.hasMatchingSpecializations, false);
    assert.ok(res.reason && res.reason.includes('UNKNOWN_LEGACY_CAREER_DIRECTION'));
  }
});

test('TEST 4: Non-string, null, undefined, and empty inputs fail safely', () => {
  assert.strictEqual(validateLegacyDirection('').isValid, false);
  assert.strictEqual(validateLegacyDirection('   ').isValid, false);
  assert.strictEqual(validateLegacyDirection(null).isValid, false);
  assert.strictEqual(validateLegacyDirection(undefined).isValid, false);
  assert.strictEqual(validateLegacyDirection(123 as any).isValid, false);
  assert.strictEqual(validateLegacyDirection({} as any).isValid, false);
});

// ============================================================================
// Section 2: Forward Mapping (Legacy -> Exact Category/Specialization Pairs)
// ============================================================================
console.log('\n--- Section 2: Legacy to Taxonomy Mapping ---');

test('TEST 5: cloud-engineer maps to exactly 5 cloud-computing specializations', () => {
  const mapping = mapLegacyDirectionToTaxonomy('cloud-engineer');
  assert.strictEqual(mapping.isValidLegacyDirection, true);
  assert.strictEqual(mapping.canonicalSlug, 'cloud-engineer');
  assert.strictEqual(mapping.targetPairs.length, 5);

  const specIds = mapping.targetPairs.map((p) => p.specialization).sort();
  const expected = [
    'aws-cloud-engineering',
    'azure-cloud-engineering',
    'cloud-architecture',
    'cloud-infrastructure',
    'gcp-cloud-engineering',
  ].sort();
  assert.deepStrictEqual(specIds, expected);

  // Group check
  assert.strictEqual(mapping.targetGroups.length, 1);
  assert.strictEqual(mapping.targetGroups[0].category, 'cloud-computing');
  assert.deepStrictEqual(mapping.targetGroups[0].specializations, expected);

  // Prohibit cloud-governance leakage
  assert.ok(!specIds.includes('cloud-governance'), 'cloud-governance must NOT be mapped to cloud-engineer');
});

test('TEST 6: devops-engineer maps to exactly 4 devops-sre specializations', () => {
  const mapping = mapLegacyDirectionToTaxonomy('devops-engineer');
  assert.strictEqual(mapping.targetPairs.length, 4);

  const specIds = mapping.targetPairs.map((p) => p.specialization).sort();
  const expected = [
    'build-release-engineering',
    'devops-engineering',
    'devsecops-engineering',
    'platform-engineering',
  ].sort();
  assert.deepStrictEqual(specIds, expected);

  // Prohibit SRE/Observability leakage
  assert.ok(!specIds.includes('site-reliability-engineering'));
  assert.ok(!specIds.includes('observability-engineering'));
});

test('TEST 7: site-reliability-engineer maps to exactly 2 devops-sre specializations', () => {
  const mapping = mapLegacyDirectionToTaxonomy('site-reliability-engineer');
  assert.strictEqual(mapping.targetPairs.length, 2);

  const specIds = mapping.targetPairs.map((p) => p.specialization).sort();
  const expected = ['observability-engineering', 'site-reliability-engineering'].sort();
  assert.deepStrictEqual(specIds, expected);
});

test('TEST 8: server-engineer maps to linux and windows sysadmins under networking-infrastructure', () => {
  const mapping = mapLegacyDirectionToTaxonomy('server-engineer');
  assert.strictEqual(mapping.targetPairs.length, 2);

  const specIds = mapping.targetPairs.map((p) => p.specialization).sort();
  const expected = ['linux-systems-administration', 'windows-administration'].sort();
  assert.deepStrictEqual(specIds, expected);
  assert.strictEqual(mapping.targetPairs[0].category, 'networking-infrastructure');
  assert.strictEqual(mapping.targetPairs[1].category, 'networking-infrastructure');

  // Must not include virtualization or perimeter firewalls
  assert.ok(!specIds.includes('virtualization-engineering'));
  assert.ok(!specIds.includes('network-security'));
});

test('TEST 9: network-security-engineer maps to network-engineering and network-security only', () => {
  const mapping = mapLegacyDirectionToTaxonomy('network-security-engineer');
  assert.strictEqual(mapping.targetPairs.length, 2);

  const specIds = mapping.targetPairs.map((p) => p.specialization).sort();
  const expected = ['network-engineering', 'network-security'].sort();
  assert.deepStrictEqual(specIds, expected);

  // Safeguard: SOC incident response must NOT map here
  assert.ok(!specIds.includes('soc-incident-response'), 'soc-incident-response must NOT be mapped to network-security-engineer');
});

test('TEST 10: backup-storage-engineer maps to storage and backup/DR under database-storage', () => {
  const mapping = mapLegacyDirectionToTaxonomy('backup-storage-engineer');
  assert.strictEqual(mapping.targetPairs.length, 2);

  const specIds = mapping.targetPairs.map((p) => p.specialization).sort();
  const expected = ['backup-disaster-recovery', 'enterprise-storage-engineering'].sort();
  assert.deepStrictEqual(specIds, expected);

  // Must not include relational DBAs or DBREs
  assert.ok(!specIds.includes('sql-database-administration'));
  assert.ok(!specIds.includes('database-reliability-engineering'));
});

test('TEST 11: Single-specialization legacy directions map cleanly', () => {
  // virtualization-engineer -> virtualization-engineering
  const virt = mapLegacyDirectionToTaxonomy('virtualization-engineer');
  assert.strictEqual(virt.targetPairs.length, 1);
  assert.strictEqual(virt.targetPairs[0].specialization, 'virtualization-engineering');

  // it-infrastructure-engineer -> datacenter-operations
  const infra = mapLegacyDirectionToTaxonomy('it-infrastructure-engineer');
  assert.strictEqual(infra.targetPairs.length, 1);
  assert.strictEqual(infra.targetPairs[0].specialization, 'datacenter-operations');

  // microsoft-administrator -> enterprise-workplace-admin
  const msft = mapLegacyDirectionToTaxonomy('microsoft-administrator');
  assert.strictEqual(msft.targetPairs.length, 1);
  assert.strictEqual(msft.targetPairs[0].specialization, 'enterprise-workplace-admin');
  assert.strictEqual(msft.targetPairs[0].category, 'tech-support-it-ops');

  // it-service-management -> it-service-management-ops
  const itsm = mapLegacyDirectionToTaxonomy('it-service-management');
  assert.strictEqual(itsm.targetPairs.length, 1);
  assert.strictEqual(itsm.targetPairs[0].specialization, 'it-service-management-ops');
});

test('TEST 12: Unknown legacy direction maps to empty arrays without default fallback', () => {
  const mapping = mapLegacyDirectionToTaxonomy('unknown-legacy-role');
  assert.strictEqual(mapping.isValidLegacyDirection, false);
  assert.strictEqual(mapping.canonicalSlug, null);
  assert.deepStrictEqual(mapping.targetPairs, []);
  assert.deepStrictEqual(mapping.targetGroups, []);
});

// ============================================================================
// Section 3: Reverse Mapping (Specialization -> Legacy Equivalent)
// ============================================================================
console.log('\n--- Section 3: Specialization to Legacy Mapping ---');

test('TEST 13: Mapped specializations return MAPPED and exact legacy slug', () => {
  const aws = mapSpecializationToLegacy('aws-cloud-engineering');
  assert.strictEqual(aws.status, 'MAPPED');
  assert.strictEqual(aws.legacyEquivalent, 'cloud-engineer');

  const linux = mapSpecializationToLegacy('linux-systems-administration');
  assert.strictEqual(linux.status, 'MAPPED');
  assert.strictEqual(linux.legacyEquivalent, 'server-engineer');

  const m365 = mapSpecializationToLegacy('enterprise-workplace-admin');
  assert.strictEqual(m365.status, 'MAPPED');
  assert.strictEqual(m365.legacyEquivalent, 'microsoft-administrator');
});

test('TEST 14: Modern unmapped specializations return UNMAPPED_NEW_TRACK and legacyEquivalent = null', () => {
  const tracksToVerify = [
    'frontend-development',
    'backend-development',
    'fullstack-development',
    'machine-learning-engineering',
    'data-engineering',
    'soc-incident-response',
    'cloud-governance',
    'sql-database-administration',
    'test-automation-sdet',
    'android-development',
    'product-design',
    'it-service-desk-support',
  ];

  for (const trackId of tracksToVerify) {
    const res = mapSpecializationToLegacy(trackId);
    assert.strictEqual(res.isValidSpecialization, true, `Track ${trackId} should be valid`);
    assert.strictEqual(res.status, 'UNMAPPED_NEW_TRACK', `Track ${trackId} must be UNMAPPED_NEW_TRACK`);
    assert.strictEqual(res.legacyEquivalent, null, `Track ${trackId} must have null legacyEquivalent`);
  }
});

test('TEST 15: Invalid specialization ID returns INVALID_SPECIALIZATION', () => {
  const res = mapSpecializationToLegacy('non-existent-specialization');
  assert.strictEqual(res.isValidSpecialization, false);
  assert.strictEqual(res.status, 'INVALID_SPECIALIZATION');
  assert.strictEqual(res.legacyEquivalent, null);
});

// ============================================================================
// Section 4: Ambiguous Direction Handling
// ============================================================================
console.log('\n--- Section 4: Ambiguity and Disambiguation Handling ---');

test('TEST 16: isAmbiguousLegacyDirection() correctly identifies ambiguous legacy roles', () => {
  assert.strictEqual(isAmbiguousLegacyDirection('server-engineer'), true);
  assert.strictEqual(isAmbiguousLegacyDirection('backup-storage-engineer'), true);
  assert.strictEqual(isAmbiguousLegacyDirection('network-security-engineer'), true);
  assert.strictEqual(isAmbiguousLegacyDirection('microsoft-administrator'), true);
  assert.strictEqual(isAmbiguousLegacyDirection('it-infrastructure-engineer'), true);

  // Non-ambiguous
  assert.strictEqual(isAmbiguousLegacyDirection('virtualization-engineer'), false);
  assert.strictEqual(isAmbiguousLegacyDirection('site-reliability-engineer'), false);
  assert.strictEqual(isAmbiguousLegacyDirection('invalid-direction'), false);
});

test('TEST 17: getAmbiguityDisambiguation() returns detailed guidance and disciplines', () => {
  const disambiguation = getAmbiguityDisambiguation('server-engineer');
  assert.ok(disambiguation);
  assert.strictEqual(disambiguation.isAmbiguous, true);
  assert.strictEqual(disambiguation.disciplines.length, 2);
  assert.ok(disambiguation.disciplines.includes('Linux Systems Administration'));
  assert.ok(disambiguation.disciplines.includes('Windows & Active Directory Administration'));
  assert.deepStrictEqual(
    disambiguation.approvedSpecializations.sort(),
    ['linux-systems-administration', 'windows-administration'].sort()
  );
  assert.ok(disambiguation.architecturalGuidance.length > 20);

  // Non-ambiguous returns null
  assert.strictEqual(getAmbiguityDisambiguation('virtualization-engineer'), null);
});

// ============================================================================
// Section 5: Legacy Job Document Resolution
// ============================================================================
console.log('\n--- Section 5: Legacy Job Document Resolution ---');

test('TEST 18: Resolves unbackfilled legacy-only record correctly', () => {
  const legacyDoc = {
    id: 'legacy-doc-001',
    careerDirection: 'cloud-engineer',
    careerCategory: null,
    specialization: null,
  };

  const resolved = resolveLegacyRecordTaxonomy(legacyDoc);
  assert.strictEqual(resolved.isLegacyOnly, true);
  assert.strictEqual(resolved.isModernTaxonomy, false);
  assert.strictEqual(resolved.isCompatible, true);
  assert.strictEqual(resolved.careerDirection, 'cloud-engineer');
  assert.strictEqual(resolved.careerCategory, null);
  assert.strictEqual(resolved.specialization, null);
});

test('TEST 19: Resolves modern classified record correctly', () => {
  const modernDoc = {
    id: 'modern-doc-001',
    careerDirection: 'devops-engineer',
    careerCategory: 'devops-sre',
    specialization: 'platform-engineering',
    secondarySpecializations: ['backend-development'],
  };

  const resolved = resolveLegacyRecordTaxonomy(modernDoc);
  assert.strictEqual(resolved.isLegacyOnly, false);
  assert.strictEqual(resolved.isModernTaxonomy, true);
  assert.strictEqual(resolved.isCompatible, true);
  assert.strictEqual(resolved.careerCategory, 'devops-sre');
  assert.strictEqual(resolved.specialization, 'platform-engineering');
  assert.deepStrictEqual(resolved.secondarySpecializations, ['backend-development']);
});

test('TEST 20: Handles unclassified or missing record safely', () => {
  const emptyDoc = {
    id: 'empty-doc-001',
    careerDirection: null,
    careerCategory: null,
    specialization: null,
  };

  const resolved = resolveLegacyRecordTaxonomy(emptyDoc);
  assert.strictEqual(resolved.isLegacyOnly, false);
  assert.strictEqual(resolved.isModernTaxonomy, false);
  assert.strictEqual(resolved.isCompatible, false);
  assert.strictEqual(resolved.careerDirection, null);
  assert.strictEqual(resolved.careerCategory, null);
  assert.strictEqual(resolved.specialization, null);
  assert.deepStrictEqual(resolved.secondarySpecializations, []);
});

test('TEST 21: Preserves existing careerDirection without modification', () => {
  const docWithCustomTitle = {
    id: 'doc-title-001',
    careerDirection: 'Cloud Engineer', // Display variation
    careerCategory: null,
    specialization: null,
  };

  const resolved = resolveLegacyRecordTaxonomy(docWithCustomTitle);
  assert.strictEqual(resolved.isLegacyOnly, true);
  assert.strictEqual(resolved.careerDirection, 'cloud-engineer'); // Normalized canonical slug
});

// ============================================================================
// Section 6: Search Query Clause Generation
// ============================================================================
console.log('\n--- Section 6: Search Query Clause Generation ---');

test('TEST 22: buildLegacyQueryWhereClause() generates exact dual-match OR clause', () => {
  const clause = buildLegacyQueryWhereClause('server-engineer');
  assert.ok(clause);
  assert.ok(Array.isArray(clause.OR));
  assert.strictEqual(clause.OR.length, 2);

  // Condition 1: Legacy string match
  assert.deepStrictEqual(clause.OR[0], { careerDirection: 'server-engineer' });

  // Condition 2: Modern category & specialization subset match
  assert.deepStrictEqual(clause.OR[1], {
    careerCategory: 'networking-infrastructure',
    specialization: {
      in: ['linux-systems-administration', 'windows-administration'],
    },
  });
});

test('TEST 23: buildLegacyQueryWhereClause() returns null for unknown legacy direction', () => {
  assert.strictEqual(buildLegacyQueryWhereClause('unknown-direction'), null);
  assert.strictEqual(buildLegacyQueryWhereClause(''), null);
  assert.strictEqual(buildLegacyQueryWhereClause(null as any), null);
});

// ============================================================================
// Section 7: Registry vs Mapper Consistency Check
// ============================================================================
console.log('\n--- Section 7: Registry vs Mapper Consistency ---');

test('TEST 24: Mapper target pairs match authoritativeRegistry queries for all 10 legacy directions', () => {
  for (const legacySlug of LEGACY_CAREER_DIRECTIONS) {
    const fromMapper = mapLegacyDirectionToTaxonomy(legacySlug);
    const fromRegistry = getSpecializationsForLegacyDirection(legacySlug);

    const mapperSpecIds = fromMapper.targetPairs.map((p) => p.specialization).sort();
    const registrySpecIds = fromRegistry.map((s) => s.id).sort();

    assert.deepStrictEqual(
      mapperSpecIds,
      registrySpecIds,
      `Drift detected between mapper and registry for legacy direction "${legacySlug}"`
    );
  }
});

console.log('\n========================================');
console.log(`Results: ${passedTests} Passed, 0 Failed`);
console.log('========================================\n');
