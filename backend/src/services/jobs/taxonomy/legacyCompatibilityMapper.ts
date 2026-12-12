/**
 * PATHWAY.ECO Jobs — Phase 2: Legacy Compatibility Mapper
 *
 * Provides bidirectional translation and validation between legacy `careerDirection`
 * values and the modern 12-category, 74-specialization technical taxonomy.
 *
 * Single Source of Truth: Leverages `authoritativeRegistry.ts` exclusively.
 * Zero duplicate mapping dictionaries. Zero database dependencies.
 */

import {
  LEGACY_CAREER_DIRECTIONS,
  AUTHORITATIVE_SPECIALIZATIONS,
  getSpecializationById,
  getSpecializationsForLegacyDirection,
  getLegacyEquivalent,
  SpecializationDefinition,
  LegacyCareerDirectionSlug,
} from './authoritativeRegistry';

// ============================================================================
// Types and Interfaces
// ============================================================================

export interface CategorySpecializationPair {
  category: string;
  specialization: string;
}

export interface TargetCategoryGroup {
  category: string;
  specializations: string[];
}

export interface LegacyQueryMapping {
  legacyDirection: string;
  canonicalSlug: string | null;
  isValidLegacyDirection: boolean;
  targetPairs: CategorySpecializationPair[];
  targetGroups: TargetCategoryGroup[];
}

export interface LegacyMappingResult {
  specializationId: string;
  isValidSpecialization: boolean;
  legacyEquivalent: string | null;
  status: 'MAPPED' | 'UNMAPPED_NEW_TRACK' | 'INVALID_SPECIALIZATION';
}

export interface LegacyValidationResult {
  input: string;
  isValid: boolean;
  canonicalSlug: string | null;
  hasMatchingSpecializations: boolean;
  reason?: string;
}

export interface AmbiguousDirectionDisambiguation {
  legacySlug: string;
  isAmbiguous: boolean;
  disciplines: string[];
  approvedSpecializations: string[];
  architecturalGuidance: string;
}

export interface LegacyJobRecord {
  id?: string;
  careerDirection?: string | null;
  careerCategory?: string | null;
  specialization?: string | null;
  secondarySpecializations?: string[] | null;
}

export interface ResolvedLegacyRecord {
  careerCategory: string | null;
  specialization: string | null;
  secondarySpecializations: string[];
  careerDirection: string | null;
  isLegacyOnly: boolean;
  isModernTaxonomy: boolean;
  isCompatible: boolean;
}

export interface LegacyQueryClause {
  OR: Array<
    | { careerDirection: string }
    | { careerCategory: string; specialization: { in: string[] } }
  >;
}

// Canonical display titles for legacy directions to support title-to-slug resolution
const LEGACY_DIRECTION_TITLES: Record<string, LegacyCareerDirectionSlug> = {
  'cloud engineer': 'cloud-engineer',
  'devops engineer': 'devops-engineer',
  'site reliability engineer': 'site-reliability-engineer',
  'virtualization engineer': 'virtualization-engineer',
  'server engineer': 'server-engineer',
  'network & security engineer': 'network-security-engineer',
  'network and security engineer': 'network-security-engineer',
  'backup & storage engineer': 'backup-storage-engineer',
  'backup and storage engineer': 'backup-storage-engineer',
  'it infrastructure engineer': 'it-infrastructure-engineer',
  'microsoft administrator': 'microsoft-administrator',
  'it service management': 'it-service-management',
};

// ============================================================================
// Core Compatibility Functions
// ============================================================================

/**
 * Validates any legacy direction input (slug or title variation).
 * Returns canonical slug if valid, or a descriptive invalid reason.
 * Does NOT convert unknown legacy values into a default category.
 */
export function validateLegacyDirection(input: unknown): LegacyValidationResult {
  if (input === null || input === undefined || typeof input !== 'string') {
    return {
      input: String(input),
      isValid: false,
      canonicalSlug: null,
      hasMatchingSpecializations: false,
      reason: 'MISSING_OR_NON_STRING_INPUT',
    };
  }

  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return {
      input,
      isValid: false,
      canonicalSlug: null,
      hasMatchingSpecializations: false,
      reason: 'EMPTY_STRING_INPUT',
    };
  }

  const lower = trimmed.toLowerCase();

  // 1. Direct canonical slug match
  if ((LEGACY_CAREER_DIRECTIONS as readonly string[]).includes(lower)) {
    const matchingSpecs = getSpecializationsForLegacyDirection(lower);
    return {
      input,
      isValid: true,
      canonicalSlug: lower,
      hasMatchingSpecializations: matchingSpecs.length > 0,
    };
  }

  // 2. Canonical title variation match
  if (LEGACY_DIRECTION_TITLES[lower]) {
    const canonical = LEGACY_DIRECTION_TITLES[lower];
    const matchingSpecs = getSpecializationsForLegacyDirection(canonical);
    return {
      input,
      isValid: true,
      canonicalSlug: canonical,
      hasMatchingSpecializations: matchingSpecs.length > 0,
    };
  }

  // 3. Normalized slug variation (replace & with and, spaces with hyphens)
  const normalizedSlug = lower.replace(/&/g, 'and').replace(/\s+/g, '-');
  if ((LEGACY_CAREER_DIRECTIONS as readonly string[]).includes(normalizedSlug)) {
    const matchingSpecs = getSpecializationsForLegacyDirection(normalizedSlug);
    return {
      input,
      isValid: true,
      canonicalSlug: normalizedSlug,
      hasMatchingSpecializations: matchingSpecs.length > 0,
    };
  }

  return {
    input,
    isValid: false,
    canonicalSlug: null,
    hasMatchingSpecializations: false,
    reason: `UNKNOWN_LEGACY_CAREER_DIRECTION: "${input}" is not an approved legacy direction.`,
  };
}

/**
 * Maps a legacy careerDirection to its exact approved category-specialization combinations.
 * Derived dynamically from the authoritative registry.
 * Returns empty target arrays if the legacy direction is unknown or invalid.
 */
export function mapLegacyDirectionToTaxonomy(legacyDirection: string): LegacyQueryMapping {
  const validation = validateLegacyDirection(legacyDirection);

  if (!validation.isValid || !validation.canonicalSlug) {
    return {
      legacyDirection,
      canonicalSlug: null,
      isValidLegacyDirection: false,
      targetPairs: [],
      targetGroups: [],
    };
  }

  const canonicalSlug = validation.canonicalSlug;
  const matchingSpecs = getSpecializationsForLegacyDirection(canonicalSlug);

  const targetPairs: CategorySpecializationPair[] = matchingSpecs.map((spec) => ({
    category: spec.category,
    specialization: spec.id,
  }));

  // Group specializations by parent category
  const groupsMap = new Map<string, string[]>();
  for (const pair of targetPairs) {
    const list = groupsMap.get(pair.category) ?? [];
    list.push(pair.specialization);
    groupsMap.set(pair.category, list);
  }

  const targetGroups: TargetCategoryGroup[] = Array.from(groupsMap.entries()).map(
    ([category, specializations]) => ({
      category,
      specializations: specializations.sort(),
    })
  );

  return {
    legacyDirection,
    canonicalSlug,
    isValidLegacyDirection: true,
    targetPairs,
    targetGroups,
  };
}

/**
 * Maps a modern specialization ID to its genuine legacy equivalent slug, or null.
 * Strictly distinguishes valid unmapped specializations from invalid specialization IDs.
 */
export function mapSpecializationToLegacy(specializationId: string): LegacyMappingResult {
  const spec = getSpecializationById(specializationId);

  if (!spec) {
    return {
      specializationId,
      isValidSpecialization: false,
      legacyEquivalent: null,
      status: 'INVALID_SPECIALIZATION',
    };
  }

  if (spec.legacyEquivalent !== null) {
    return {
      specializationId,
      isValidSpecialization: true,
      legacyEquivalent: spec.legacyEquivalent,
      status: 'MAPPED',
    };
  }

  return {
    specializationId,
    isValidSpecialization: true,
    legacyEquivalent: null,
    status: 'UNMAPPED_NEW_TRACK',
  };
}

// ============================================================================
// Ambiguity Handling & Disambiguation Metadata
// ============================================================================

const AMBIGUOUS_DIRECTIONS: Record<string, { disciplines: string[]; guidance: string }> = {
  'server-engineer': {
    disciplines: ['Linux Systems Administration', 'Windows & Active Directory Administration'],
    guidance:
      'Legacy server-engineer combined both Linux and Windows sysadmins. Modern searches for server-engineer expand to linux-systems-administration and windows-administration under networking-infrastructure.',
  },
  'backup-storage-engineer': {
    disciplines: ['Enterprise Storage (SAN/NAS)', 'Backup & Disaster Recovery'],
    guidance:
      'Legacy backup-storage-engineer combined storage hardware with backup software. Modern searches expand to enterprise-storage-engineering and backup-disaster-recovery under database-storage.',
  },
  'network-security-engineer': {
    disciplines: ['Network Engineering & Routing', 'Network Security & Firewalls'],
    guidance:
      'Legacy network-security-engineer combined core network engineering with perimeter firewall management. Both belong to networking-infrastructure. Application security and SOC are excluded.',
  },
  'it-infrastructure-engineer': {
    disciplines: ['Data Center & Hardware Operations'],
    guidance:
      'Legacy it-infrastructure-engineer was a broad catch-all. In modern taxonomy, it specifically captures physical datacenter operations (datacenter-operations).',
  },
  'microsoft-administrator': {
    disciplines: ['Enterprise Workplace & SaaS Administration (M365)'],
    guidance:
      'Legacy microsoft-administrator manages M365/Entra ID under tech-support-it-ops. Azure cloud infrastructure is strictly segregated into azure-cloud-engineering under cloud-computing.',
  },
};

/**
 * Checks if a legacy direction is classified as structurally ambiguous (spanning multiple disciplines).
 */
export function isAmbiguousLegacyDirection(legacySlug: string): boolean {
  const val = validateLegacyDirection(legacySlug);
  if (!val.isValid || !val.canonicalSlug) return false;
  return Boolean(AMBIGUOUS_DIRECTIONS[val.canonicalSlug]);
}

/**
 * Returns detailed disambiguation metadata for an ambiguous legacy direction.
 */
export function getAmbiguityDisambiguation(legacySlug: string): AmbiguousDirectionDisambiguation | null {
  const val = validateLegacyDirection(legacySlug);
  if (!val.isValid || !val.canonicalSlug) return null;

  const entry = AMBIGUOUS_DIRECTIONS[val.canonicalSlug];
  if (!entry) return null;

  const mapping = mapLegacyDirectionToTaxonomy(val.canonicalSlug);
  return {
    legacySlug: val.canonicalSlug,
    isAmbiguous: true,
    disciplines: entry.disciplines,
    approvedSpecializations: mapping.targetPairs.map((p) => p.specialization),
    architecturalGuidance: entry.guidance,
  };
}

// ============================================================================
// Record Compatibility & Query Generation
// ============================================================================

/**
 * Resolves a job document's taxonomy state non-destructively:
 * - Detects legacy-only records (has careerDirection, missing modern fields).
 * - Detects modern taxonomy records (has careerCategory and specialization).
 * - Distinguishes unclassified/unsupported records.
 */
export function resolveLegacyRecordTaxonomy(record: LegacyJobRecord): ResolvedLegacyRecord {
  const hasCategory = Boolean(record.careerCategory && record.careerCategory.trim().length > 0);
  const hasSpec = Boolean(record.specialization && record.specialization.trim().length > 0);
  const hasModernTaxonomy = hasCategory && hasSpec;

  const rawDir = record.careerDirection ? record.careerDirection.trim() : null;
  const legacyVal = rawDir ? validateLegacyDirection(rawDir) : null;
  const hasLegacyDirection = Boolean(legacyVal && legacyVal.isValid);

  const isLegacyOnly = !hasModernTaxonomy && hasLegacyDirection;
  const isCompatible = hasModernTaxonomy || hasLegacyDirection;

  return {
    careerCategory: record.careerCategory ?? null,
    specialization: record.specialization ?? null,
    secondarySpecializations: Array.isArray(record.secondarySpecializations)
      ? record.secondarySpecializations
      : [],
    careerDirection: legacyVal?.canonicalSlug ?? rawDir,
    isLegacyOnly,
    isModernTaxonomy: hasModernTaxonomy,
    isCompatible,
  };
}

/**
 * Builds the exact Prisma/MongoDB OR query clause for legacy careerDirection search queries.
 * Matches both unbackfilled legacy records and newly classified modern records possessing
 * the approved specializations.
 *
 * Returns null if the legacy direction is invalid or unknown.
 */
export function buildLegacyQueryWhereClause(legacyDirection: string): LegacyQueryClause | null {
  const mapping = mapLegacyDirectionToTaxonomy(legacyDirection);
  if (!mapping.isValidLegacyDirection || !mapping.canonicalSlug || mapping.targetGroups.length === 0) {
    return null;
  }

  const orConditions: LegacyQueryClause['OR'] = [
    { careerDirection: mapping.canonicalSlug },
  ];

  for (const group of mapping.targetGroups) {
    orConditions.push({
      careerCategory: group.category,
      specialization: { in: group.specializations },
    });
  }

  return { OR: orConditions };
}
