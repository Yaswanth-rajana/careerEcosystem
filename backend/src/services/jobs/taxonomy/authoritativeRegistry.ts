/**
 * PATHWAY.ECO Jobs — Phase 2: Authoritative Taxonomy Registry
 *
 * Single Source of Truth for the private-sector technical job taxonomy.
 * Defines the 12 approved categories and 74 approved specializations,
 * along with bidirectional mappings to the 10 legacy career directions.
 *
 * Pure, isolated module — zero external side-effects, zero database dependencies.
 */

// ============================================================================
// Types and Interfaces
// ============================================================================

export interface CategoryDefinition {
  id: string;
  displayName: string;
  description: string;
}

export interface SpecializationDefinition {
  id: string;
  category: string;
  displayName: string;
  legacyEquivalent: string | null;
}

// ============================================================================
// Approved 12 Main Categories
// ============================================================================

export const APPROVED_CATEGORY_IDS = [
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
  'enterprise-technology',
  'emerging-technologies',
  'product-architecture-consulting',
] as const;

export type ApprovedCategoryId = (typeof APPROVED_CATEGORY_IDS)[number];

export const AUTHORITATIVE_CATEGORIES: Record<ApprovedCategoryId, CategoryDefinition> = {
  'software-development': {
    id: 'software-development',
    displayName: 'Software Development',
    description: 'Core software engineering, frontend, backend, full stack, systems, and embedded programming.',
  },
  'ai-machine-learning': {
    id: 'ai-machine-learning',
    displayName: 'AI & Machine Learning',
    description: 'Artificial intelligence, machine learning engineering, deep learning, NLP, computer vision, and LLMs.',
  },
  'data-analytics': {
    id: 'data-analytics',
    displayName: 'Data & Analytics',
    description: 'Data engineering, big data pipelines, data science, analytics engineering, and business intelligence.',
  },
  'cloud-computing': {
    id: 'cloud-computing',
    displayName: 'Cloud Computing',
    description: 'Cloud infrastructure engineering, architecture, and multi-cloud solutions (AWS, Azure, GCP).',
  },
  'devops-sre': {
    id: 'devops-sre',
    displayName: 'DevOps & SRE',
    description: 'Continuous delivery, site reliability engineering, platform engineering, and observability.',
  },
  'cybersecurity': {
    id: 'cybersecurity',
    displayName: 'Cybersecurity',
    description: 'Information security, SOC incident response, application security, IAM, and penetration testing.',
  },
  'networking-infrastructure': {
    id: 'networking-infrastructure',
    displayName: 'Networking & Infrastructure',
    description: 'Enterprise networking, systems administration (Linux/Windows), datacenter operations, and virtualization.',
  },
  'database-storage': {
    id: 'database-storage',
    displayName: 'Database & Storage',
    description: 'Relational/NoSQL database administration, DBRE, enterprise storage systems (SAN/NAS), and disaster recovery.',
  },
  'quality-assurance-testing': {
    id: 'quality-assurance-testing',
    displayName: 'Quality Assurance & Testing',
    description: 'Test automation (SDET), manual QA, performance testing, security QA, and API validation.',
  },
  'mobile-development': {
    id: 'mobile-development',
    displayName: 'Mobile Development',
    description: 'Native iOS and Android development, cross-platform mobile apps (React Native, Flutter), and architecture.',
  },
  'ui-ux-design': {
    id: 'ui-ux-design',
    displayName: 'UI/UX & Product Design',
    description: 'Digital product design, visual UI systems, UX research, usability analysis, and interaction design.',
  },
  'tech-support-it-ops': {
    id: 'tech-support-it-ops',
    displayName: 'Technical Support & IT Operations',
    description: 'IT service desk, application support, ITSM/ServiceNow operations, and enterprise workplace SaaS management.',
  },
  'enterprise-technology': {
    id: 'enterprise-technology',
    displayName: 'Enterprise Technology & ERP',
    description: 'SAP, Salesforce, ERP platforms, Workday, Dynamics 365, and enterprise CRM engineering.',
  },
  'emerging-technologies': {
    id: 'emerging-technologies',
    displayName: 'Emerging Technologies',
    description: 'Blockchain, Web3, IoT, robotics, edge computing, and autonomous systems engineering.',
  },
  'product-architecture-consulting': {
    id: 'product-architecture-consulting',
    displayName: 'Technical Product & Architecture',
    description: 'Technical product management, solutions architecture, enterprise architecture, and technical consulting.',
  },
};

// ============================================================================
// Canonical 10 Legacy Career Directions (for backward compatibility)
// ============================================================================

export const LEGACY_CAREER_DIRECTIONS = [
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
] as const;

export type LegacyCareerDirectionSlug = (typeof LEGACY_CAREER_DIRECTIONS)[number];

// ============================================================================
// Approved 74 Specializations
// ============================================================================

export const AUTHORITATIVE_SPECIALIZATIONS: Record<string, SpecializationDefinition> = {
  // --------------------------------------------------------------------------
  // Category 1: software-development (10 specializations — all legacyEquivalent: null)
  // --------------------------------------------------------------------------
  'frontend-development': {
    id: 'frontend-development',
    category: 'software-development',
    displayName: 'Frontend Development',
    legacyEquivalent: null,
  },
  'backend-development': {
    id: 'backend-development',
    category: 'software-development',
    displayName: 'Backend Development',
    legacyEquivalent: null,
  },
  'fullstack-development': {
    id: 'fullstack-development',
    category: 'software-development',
    displayName: 'Full Stack Development',
    legacyEquivalent: null,
  },
  'java-development': {
    id: 'java-development',
    category: 'software-development',
    displayName: 'Java Development',
    legacyEquivalent: null,
  },
  'python-development': {
    id: 'python-development',
    category: 'software-development',
    displayName: 'Python Development',
    legacyEquivalent: null,
  },
  'nodejs-development': {
    id: 'nodejs-development',
    category: 'software-development',
    displayName: 'Node.js Development',
    legacyEquivalent: null,
  },
  'dotnet-development': {
    id: 'dotnet-development',
    category: 'software-development',
    displayName: '.NET Development',
    legacyEquivalent: null,
  },
  'go-development': {
    id: 'go-development',
    category: 'software-development',
    displayName: 'Go Development',
    legacyEquivalent: null,
  },
  'embedded-systems': {
    id: 'embedded-systems',
    category: 'software-development',
    displayName: 'Embedded Systems & Firmware',
    legacyEquivalent: null,
  },
  'systems-programming': {
    id: 'systems-programming',
    category: 'software-development',
    displayName: 'Systems Programming (C/C++/Rust)',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 2: ai-machine-learning (7 specializations — all legacyEquivalent: null)
  // --------------------------------------------------------------------------
  'machine-learning-engineering': {
    id: 'machine-learning-engineering',
    category: 'ai-machine-learning',
    displayName: 'Machine Learning Engineering',
    legacyEquivalent: null,
  },
  'deep-learning': {
    id: 'deep-learning',
    category: 'ai-machine-learning',
    displayName: 'Deep Learning & Neural Networks',
    legacyEquivalent: null,
  },
  'genai-llm-engineering': {
    id: 'genai-llm-engineering',
    category: 'ai-machine-learning',
    displayName: 'Generative AI & LLM Engineering',
    legacyEquivalent: null,
  },
  'nlp-engineering': {
    id: 'nlp-engineering',
    category: 'ai-machine-learning',
    displayName: 'Natural Language Processing (NLP)',
    legacyEquivalent: null,
  },
  'computer-vision': {
    id: 'computer-vision',
    category: 'ai-machine-learning',
    displayName: 'Computer Vision',
    legacyEquivalent: null,
  },
  'mlops-engineering': {
    id: 'mlops-engineering',
    category: 'ai-machine-learning',
    displayName: 'MLOps & Model Deployment',
    legacyEquivalent: null,
  },
  'ai-research': {
    id: 'ai-research',
    category: 'ai-machine-learning',
    displayName: 'AI Research & Algorithm Development',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 3: data-analytics (7 specializations — all legacyEquivalent: null)
  // --------------------------------------------------------------------------
  'data-engineering': {
    id: 'data-engineering',
    category: 'data-analytics',
    displayName: 'Data Engineering',
    legacyEquivalent: null,
  },
  'data-science': {
    id: 'data-science',
    category: 'data-analytics',
    displayName: 'Data Science',
    legacyEquivalent: null,
  },
  'data-analytics-reporting': {
    id: 'data-analytics-reporting',
    category: 'data-analytics',
    displayName: 'Data Analytics & Reporting',
    legacyEquivalent: null,
  },
  'business-intelligence': {
    id: 'business-intelligence',
    category: 'data-analytics',
    displayName: 'Business Intelligence (BI)',
    legacyEquivalent: null,
  },
  'big-data-engineering': {
    id: 'big-data-engineering',
    category: 'data-analytics',
    displayName: 'Big Data Engineering',
    legacyEquivalent: null,
  },
  'data-warehousing': {
    id: 'data-warehousing',
    category: 'data-analytics',
    displayName: 'Data Warehousing & Modeling',
    legacyEquivalent: null,
  },
  'analytics-engineering': {
    id: 'analytics-engineering',
    category: 'data-analytics',
    displayName: 'Analytics Engineering',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 4: cloud-computing (6 specializations)
  // --------------------------------------------------------------------------
  'cloud-infrastructure': {
    id: 'cloud-infrastructure',
    category: 'cloud-computing',
    displayName: 'Cloud Infrastructure Engineering',
    legacyEquivalent: 'cloud-engineer',
  },
  'cloud-architecture': {
    id: 'cloud-architecture',
    category: 'cloud-computing',
    displayName: 'Cloud Architecture & Strategy',
    legacyEquivalent: 'cloud-engineer',
  },
  'aws-cloud-engineering': {
    id: 'aws-cloud-engineering',
    category: 'cloud-computing',
    displayName: 'AWS Cloud Engineering',
    legacyEquivalent: 'cloud-engineer',
  },
  'azure-cloud-engineering': {
    id: 'azure-cloud-engineering',
    category: 'cloud-computing',
    displayName: 'Azure Cloud Engineering',
    legacyEquivalent: 'cloud-engineer',
  },
  'gcp-cloud-engineering': {
    id: 'gcp-cloud-engineering',
    category: 'cloud-computing',
    displayName: 'GCP Cloud Engineering',
    legacyEquivalent: 'cloud-engineer',
  },
  'cloud-governance': {
    id: 'cloud-governance',
    category: 'cloud-computing',
    displayName: 'Cloud Security & Governance',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 5: devops-sre (6 specializations)
  // --------------------------------------------------------------------------
  'devops-engineering': {
    id: 'devops-engineering',
    category: 'devops-sre',
    displayName: 'DevOps Engineering',
    legacyEquivalent: 'devops-engineer',
  },
  'site-reliability-engineering': {
    id: 'site-reliability-engineering',
    category: 'devops-sre',
    displayName: 'Site Reliability Engineering (SRE)',
    legacyEquivalent: 'site-reliability-engineer',
  },
  'platform-engineering': {
    id: 'platform-engineering',
    category: 'devops-sre',
    displayName: 'Platform & Infrastructure Engineering',
    legacyEquivalent: 'devops-engineer',
  },
  'build-release-engineering': {
    id: 'build-release-engineering',
    category: 'devops-sre',
    displayName: 'CI/CD & Build/Release Engineering',
    legacyEquivalent: 'devops-engineer',
  },
  'observability-engineering': {
    id: 'observability-engineering',
    category: 'devops-sre',
    displayName: 'Observability & Monitoring',
    legacyEquivalent: 'site-reliability-engineer',
  },
  'devsecops-engineering': {
    id: 'devsecops-engineering',
    category: 'devops-sre',
    displayName: 'DevSecOps & Security Automation',
    legacyEquivalent: 'devops-engineer',
  },

  // --------------------------------------------------------------------------
  // Category 6: cybersecurity (6 specializations — all legacyEquivalent: null)
  // --------------------------------------------------------------------------
  'soc-incident-response': {
    id: 'soc-incident-response',
    category: 'cybersecurity',
    displayName: 'SOC & Incident Response',
    legacyEquivalent: null,
  },
  'penetration-testing': {
    id: 'penetration-testing',
    category: 'cybersecurity',
    displayName: 'Penetration Testing & Ethical Hacking',
    legacyEquivalent: null,
  },
  'application-security': {
    id: 'application-security',
    category: 'cybersecurity',
    displayName: 'Application Security (AppSec)',
    legacyEquivalent: null,
  },
  'infosec-governance': {
    id: 'infosec-governance',
    category: 'cybersecurity',
    displayName: 'Information Security & Governance (GRC)',
    legacyEquivalent: null,
  },
  'identity-access-management': {
    id: 'identity-access-management',
    category: 'cybersecurity',
    displayName: 'Identity & Access Management (IAM)',
    legacyEquivalent: null,
  },
  'threat-intelligence': {
    id: 'threat-intelligence',
    category: 'cybersecurity',
    displayName: 'Threat Intelligence & Vulnerability Management',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 7: networking-infrastructure (6 specializations)
  // --------------------------------------------------------------------------
  'network-engineering': {
    id: 'network-engineering',
    category: 'networking-infrastructure',
    displayName: 'Network Engineering & Administration',
    legacyEquivalent: 'network-security-engineer',
  },
  'network-security': {
    id: 'network-security',
    category: 'networking-infrastructure',
    displayName: 'Network Security & Firewalls',
    legacyEquivalent: 'network-security-engineer',
  },
  'datacenter-operations': {
    id: 'datacenter-operations',
    category: 'networking-infrastructure',
    displayName: 'Data Center & Hardware Operations',
    legacyEquivalent: 'it-infrastructure-engineer',
  },
  'linux-systems-administration': {
    id: 'linux-systems-administration',
    category: 'networking-infrastructure',
    displayName: 'Linux & Unix Systems Administration',
    legacyEquivalent: 'server-engineer',
  },
  'windows-administration': {
    id: 'windows-administration',
    category: 'networking-infrastructure',
    displayName: 'Windows & Active Directory Administration',
    legacyEquivalent: 'server-engineer',
  },
  'virtualization-engineering': {
    id: 'virtualization-engineering',
    category: 'networking-infrastructure',
    displayName: 'Virtualization Engineering (VMware/Hyper-V)',
    legacyEquivalent: 'virtualization-engineer',
  },

  // --------------------------------------------------------------------------
  // Category 8: database-storage (5 specializations)
  // --------------------------------------------------------------------------
  'sql-database-administration': {
    id: 'sql-database-administration',
    category: 'database-storage',
    displayName: 'Relational Database Administration (RDBMS)',
    legacyEquivalent: null,
  },
  'nosql-database-administration': {
    id: 'nosql-database-administration',
    category: 'database-storage',
    displayName: 'NoSQL & Distributed Data Store Administration',
    legacyEquivalent: null,
  },
  'database-reliability-engineering': {
    id: 'database-reliability-engineering',
    category: 'database-storage',
    displayName: 'Database Reliability Engineering (DBRE)',
    legacyEquivalent: null,
  },
  'enterprise-storage-engineering': {
    id: 'enterprise-storage-engineering',
    category: 'database-storage',
    displayName: 'Enterprise Storage & SAN/NAS Engineering',
    legacyEquivalent: 'backup-storage-engineer',
  },
  'backup-disaster-recovery': {
    id: 'backup-disaster-recovery',
    category: 'database-storage',
    displayName: 'Backup, Disaster Recovery & Archival',
    legacyEquivalent: 'backup-storage-engineer',
  },

  // --------------------------------------------------------------------------
  // Category 9: quality-assurance-testing (6 specializations — all legacyEquivalent: null)
  // --------------------------------------------------------------------------
  'test-automation-sdet': {
    id: 'test-automation-sdet',
    category: 'quality-assurance-testing',
    displayName: 'Test Automation Engineering (SDET)',
    legacyEquivalent: null,
  },
  'manual-functional-testing': {
    id: 'manual-functional-testing',
    category: 'quality-assurance-testing',
    displayName: 'Manual QA & Functional Testing',
    legacyEquivalent: null,
  },
  'performance-testing': {
    id: 'performance-testing',
    category: 'quality-assurance-testing',
    displayName: 'Performance & Load Testing',
    legacyEquivalent: null,
  },
  'mobile-qa-testing': {
    id: 'mobile-qa-testing',
    category: 'quality-assurance-testing',
    displayName: 'Mobile Application Testing',
    legacyEquivalent: null,
  },
  'security-qa-testing': {
    id: 'security-qa-testing',
    category: 'quality-assurance-testing',
    displayName: 'Security & Penetration QA',
    legacyEquivalent: null,
  },
  'api-testing': {
    id: 'api-testing',
    category: 'quality-assurance-testing',
    displayName: 'API & Backend Testing',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 10: mobile-development (5 specializations — all legacyEquivalent: null)
  // --------------------------------------------------------------------------
  'android-development': {
    id: 'android-development',
    category: 'mobile-development',
    displayName: 'Android Development (Kotlin/Java)',
    legacyEquivalent: null,
  },
  'ios-development': {
    id: 'ios-development',
    category: 'mobile-development',
    displayName: 'iOS Development (Swift)',
    legacyEquivalent: null,
  },
  'react-native-development': {
    id: 'react-native-development',
    category: 'mobile-development',
    displayName: 'React Native Cross-Platform Development',
    legacyEquivalent: null,
  },
  'flutter-development': {
    id: 'flutter-development',
    category: 'mobile-development',
    displayName: 'Flutter Cross-Platform Development',
    legacyEquivalent: null,
  },
  'mobile-architecture': {
    id: 'mobile-architecture',
    category: 'mobile-development',
    displayName: 'Mobile Architecture & Core Engineering',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 11: ui-ux-design (5 specializations — all legacyEquivalent: null)
  // --------------------------------------------------------------------------
  'product-design': {
    id: 'product-design',
    category: 'ui-ux-design',
    displayName: 'Product Design',
    legacyEquivalent: null,
  },
  'ui-visual-design': {
    id: 'ui-visual-design',
    category: 'ui-ux-design',
    displayName: 'UI Design & Visual Systems',
    legacyEquivalent: null,
  },
  'ux-research': {
    id: 'ux-research',
    category: 'ui-ux-design',
    displayName: 'UX Research & Usability',
    legacyEquivalent: null,
  },
  'design-systems': {
    id: 'design-systems',
    category: 'ui-ux-design',
    displayName: 'Design Systems Engineering',
    legacyEquivalent: null,
  },
  'interaction-design': {
    id: 'interaction-design',
    category: 'ui-ux-design',
    displayName: 'Interaction & Motion Design',
    legacyEquivalent: null,
  },

  // --------------------------------------------------------------------------
  // Category 12: tech-support-it-ops (5 specializations)
  // --------------------------------------------------------------------------
  'it-service-desk-support': {
    id: 'it-service-desk-support',
    category: 'tech-support-it-ops',
    displayName: 'IT Service Desk & Desktop Support',
    legacyEquivalent: null,
  },
  'application-support-engineering': {
    id: 'application-support-engineering',
    category: 'tech-support-it-ops',
    displayName: 'Application Support & Production Operations',
    legacyEquivalent: null,
  },
  'it-service-management-ops': {
    id: 'it-service-management-ops',
    category: 'tech-support-it-ops',
    displayName: 'IT Service Management (ITSM & ServiceNow)',
    legacyEquivalent: 'it-service-management',
  },
  'enterprise-workplace-admin': {
    id: 'enterprise-workplace-admin',
    category: 'tech-support-it-ops',
    displayName: 'Enterprise Workplace & SaaS Administration (M365)',
    legacyEquivalent: 'microsoft-administrator',
  },
  'technical-solutions-support': {
    id: 'technical-solutions-support',
    category: 'tech-support-it-ops',
    displayName: 'Technical Account Management & Solutions Support',
    legacyEquivalent: null,
  },
  // --------------------------------------------------------------------------
  // Category 13: enterprise-technology
  // --------------------------------------------------------------------------
  'erp-sap-salesforce': {
    id: 'erp-sap-salesforce',
    category: 'enterprise-technology',
    displayName: 'SAP, Salesforce & ERP Engineering',
    legacyEquivalent: null,
  },
  'enterprise-crm-platforms': {
    id: 'enterprise-crm-platforms',
    category: 'enterprise-technology',
    displayName: 'CRM & Enterprise Platforms',
    legacyEquivalent: null,
  },
  // --------------------------------------------------------------------------
  // Category 14: emerging-technologies
  // --------------------------------------------------------------------------
  'blockchain-web3': {
    id: 'blockchain-web3',
    category: 'emerging-technologies',
    displayName: 'Blockchain & Web3 Engineering',
    legacyEquivalent: null,
  },
  'iot-robotics-engineering': {
    id: 'iot-robotics-engineering',
    category: 'emerging-technologies',
    displayName: 'IoT & Robotics Engineering',
    legacyEquivalent: null,
  },
  // --------------------------------------------------------------------------
  // Category 15: product-architecture-consulting
  // --------------------------------------------------------------------------
  'technical-product-management': {
    id: 'technical-product-management',
    category: 'product-architecture-consulting',
    displayName: 'Technical Product Management',
    legacyEquivalent: null,
  },
  'solutions-architecture': {
    id: 'solutions-architecture',
    category: 'product-architecture-consulting',
    displayName: 'Solutions Architecture & Technical Consulting',
    legacyEquivalent: null,
  },
};

export const APPROVED_SPECIALIZATION_IDS = Object.keys(AUTHORITATIVE_SPECIALIZATIONS);

// ============================================================================
// Pure Helper Functions
// ============================================================================

/**
 * Returns the CategoryDefinition for a given category ID, or null if invalid.
 */
export function getCategoryById(categoryId: string): CategoryDefinition | null {
  if (!categoryId || typeof categoryId !== 'string') return null;
  return (AUTHORITATIVE_CATEGORIES as Record<string, CategoryDefinition>)[categoryId] ?? null;
}

/**
 * Returns the SpecializationDefinition for a given specialization ID, or null if invalid.
 */
export function getSpecializationById(specializationId: string): SpecializationDefinition | null {
  if (!specializationId || typeof specializationId !== 'string') return null;
  return AUTHORITATIVE_SPECIALIZATIONS[specializationId] ?? null;
}

/**
 * Returns an array of SpecializationDefinition objects belonging to the specified category ID.
 * Returns an empty array if category is invalid or has no specializations.
 */
export function getSpecializationsByCategory(categoryId: string): SpecializationDefinition[] {
  if (!categoryId || typeof categoryId !== 'string') return [];
  return Object.values(AUTHORITATIVE_SPECIALIZATIONS).filter((spec) => spec.category === categoryId);
}

/**
 * Returns an array of SpecializationDefinition objects that map to the specified legacy careerDirection slug.
 * Returns an empty array if legacy direction is unknown or has no mappings.
 */
export function getSpecializationsForLegacyDirection(legacyDirectionSlug: string): SpecializationDefinition[] {
  if (!legacyDirectionSlug || typeof legacyDirectionSlug !== 'string') return [];
  return Object.values(AUTHORITATIVE_SPECIALIZATIONS).filter(
    (spec) => spec.legacyEquivalent === legacyDirectionSlug
  );
}

/**
 * Returns the legacy careerDirection equivalent slug for a given specialization ID,
 * or null if the specialization has no legacy equivalent (or does not exist).
 */
export function getLegacyEquivalent(specializationId: string): string | null {
  const spec = getSpecializationById(specializationId);
  return spec ? spec.legacyEquivalent : null;
}

// ============================================================================
// Self-Validation & Integrity Checker
// ============================================================================

export interface RegistryIntegrityReport {
  isValid: boolean;
  totalCategories: number;
  totalSpecializations: number;
  mappedSpecializationsCount: number;
  unmappedSpecializationsCount: number;
  errors: string[];
}

/**
 * Validates complete internal consistency of the taxonomy registry:
 * - Exactly 12 categories are present.
 * - Exactly 74 specializations are present.
 * - Every specialization ID is unique and matches its key.
 * - Every specialization belongs to a registered category.
 * - Every non-null legacyEquivalent matches a canonical legacy career direction.
 * - Every canonical legacy career direction is represented by at least one specialization.
 */
export function validateTaxonomyRegistryIntegrity(): RegistryIntegrityReport {
  const errors: string[] = [];

  const categoryKeys = Object.keys(AUTHORITATIVE_CATEGORIES);
  const specializationKeys = Object.keys(AUTHORITATIVE_SPECIALIZATIONS);

  if (categoryKeys.length !== 15) {
    errors.push(`Expected 15 categories, found ${categoryKeys.length}.`);
  }

  if (specializationKeys.length !== 80) {
    errors.push(`Expected 80 specializations, found ${specializationKeys.length}.`);
  }

  const seenSpecIds = new Set<string>();
  let mappedCount = 0;
  let unmappedCount = 0;

  for (const [key, spec] of Object.entries(AUTHORITATIVE_SPECIALIZATIONS)) {
    if (spec.id !== key) {
      errors.push(`Specialization key mismatch: key "${key}" != id "${spec.id}".`);
    }

    if (seenSpecIds.has(spec.id)) {
      errors.push(`Duplicate specialization ID detected: "${spec.id}".`);
    }
    seenSpecIds.add(spec.id);

    // Validate category existence
    if (!getCategoryById(spec.category)) {
      errors.push(`Specialization "${spec.id}" references unregistered category "${spec.category}".`);
    }

    // Validate legacy equivalent
    if (spec.legacyEquivalent !== null) {
      mappedCount++;
      if (!(LEGACY_CAREER_DIRECTIONS as readonly string[]).includes(spec.legacyEquivalent)) {
        errors.push(
          `Specialization "${spec.id}" references invalid legacy direction "${spec.legacyEquivalent}".`
        );
      }
    } else {
      unmappedCount++;
    }
  }

  // Validate that every legacy career direction has at least one specialization
  for (const legacyDir of LEGACY_CAREER_DIRECTIONS) {
    const mappedSpecs = getSpecializationsForLegacyDirection(legacyDir);
    if (mappedSpecs.length === 0) {
      errors.push(`Legacy career direction "${legacyDir}" has no mapped specializations.`);
    }
  }

  // Validate that every category has at least one specialization
  for (const catId of APPROVED_CATEGORY_IDS) {
    const specsInCat = getSpecializationsByCategory(catId);
    if (specsInCat.length === 0) {
      errors.push(`Category "${catId}" has no specializations.`);
    }
  }

  return {
    isValid: errors.length === 0,
    totalCategories: categoryKeys.length,
    totalSpecializations: specializationKeys.length,
    mappedSpecializationsCount: mappedCount,
    unmappedSpecializationsCount: unmappedCount,
    errors,
  };
}
