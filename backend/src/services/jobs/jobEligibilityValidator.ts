/**
 * PATHWAY.ECO Jobs — Phase 3, Gate 3B: Stage A Job Eligibility Validator
 *
 * Implements Stage A Platform Eligibility Screening, strictly decoupled from
 * Stage B Technical Taxonomy Classification.
 *
 * Three Approved Outcomes:
 * 1. ELIGIBLE: Private-sector technical job suitable for India candidates.
 * 2. INELIGIBLE: Excluded by rule (NON_TECHNICAL, FOREIGN_LOCATION, REMOTE_EXCLUDES_INDIA, GOV_PSU_RECRUITMENT).
 * 3. NEEDS_HUMAN_REVIEW: Ambiguous geography or employer (AMBIGUOUS_LOCATION, AMBIGUOUS_EMPLOYER, CONFLICTING_GEOGRAPHY, INSUFFICIENT_METADATA).
 *
 * Critical Invariant: Government keywords, pay terminology, statutory phrases, or client mentions
 * alone must NEVER cause rejection of private-sector technical jobs.
 */

import { IndiaGeoValidator, IndiaValidationResult } from './indiaGeoValidator';
import { RawJobPayload, VerifiedEmployerConfig } from './types';
import { validateAdzunaFreshness } from './adapters/adzunaAdapter';

export type StageAEligibilityOutcome =
  | 'ELIGIBLE'
  | 'INELIGIBLE'
  | 'NEEDS_HUMAN_REVIEW';

export type StageAExclusionReason =
  | 'NON_TECHNICAL'
  | 'FOREIGN_LOCATION'
  | 'REMOTE_EXCLUDES_INDIA'
  | 'GOV_PSU_RECRUITMENT'
  | 'EXCEEDS_25_DAY_LIMIT'
  | 'EXCEEDS_60_DAY_LIMIT'
  | 'INVALID_PUBLICATION_DATE'
  | 'FUTURE_DATED_REJECTED';

export type StageAReviewReason =
  | 'AMBIGUOUS_LOCATION'
  | 'AMBIGUOUS_EMPLOYER'
  | 'CONFLICTING_GEOGRAPHY'
  | 'INSUFFICIENT_METADATA';

export interface StageAEligibilityResult {
  outcome: StageAEligibilityOutcome;
  exclusionReason?: StageAExclusionReason;
  reviewReason?: StageAReviewReason;
  evidence?: string;
  geoData?: IndiaValidationResult;
}

// Known Direct Government & Public Sector Undertaking (PSU) Entities
const KNOWN_DIRECT_GOV_ENTITIES = [
  'upsc',
  'ssc',
  'drdo',
  'isro',
  'ongc',
  'bhel',
  'ntpc',
  'iocl',
  'gail',
  'sail',
  'bpcl',
  'hpcl',
  'sbi',
  'state bank of india',
  'rbi',
  'reserve bank of india',
  'nabard',
  'indian railways',
  'railway recruitment board',
  'rrb',
  'nhai',
  'nic',
  'national informatics centre',
  'cdac',
  'barc',
  'hal',
  'bel',
  'coal india',
  'powergrid',
  'staff selection commission',
  'union public service commission',
];

// Direct Public Sector Examination / Gazetted Recruitment Patterns in Job Titles
const DIRECT_GOV_EXAM_PATTERNS = [
  /\b(upsc|ssc\s*cgl|sarkari\s*naukri|advt\s*no\b|gazetted\s*officer|civil\s*services\s*exam)\b/i,
  /\b(scientist\s*['"]?[a-z]['"]?\s*recruitment|engineer\s*trainee\s*via\s*gate|specialist\s*cadre\s*officer\s*recruitment)\b/i,
  /\b(public\s*service\s*commission|staff\s*selection\s*commission)\b/i,
];

// Ambiguous Deputation / Off-Roll Public Sector Engagement Patterns
const AMBIGUOUS_GOV_AUTHORITY_PATTERNS = [
  /\b(on\s*contract\s*to\s*(the\s*)?govt|deputation\s*to\s*ministry|third[- ]party\s*payroll\s*for\s*psu|off[- ]roll\s*contractual\s*engagement\s*for\s*public|deputation\s*basis\s*in\s*government)\b/i,
];

// Non-Technical Business Families (Negative Exclusion Filter)
const NON_TECHNICAL_BUSINESS_PATTERNS: Array<{ family: string; pattern: RegExp }> = [
  {
    family: 'Sales & Business Development',
    pattern: /\b(account\s*executive|sales\s*manager|sales\s*representative|inside\s*sales|business\s*development\s*(rep|representative|lead|executive)|bdr\b|sdr\b|enterprise\s*sales|sales\s*director|vp\s*of\s*sales|area\s*sales|channel\s*sales|sales\s*associate)\b/i,
  },
  {
    family: 'Human Resources & Recruitment',
    pattern: /\b(talent\s*acquisition|technical\s*recruiter|hr\s*business\s*partner|hrbp\b|human\s*resources|people\s*operations|recruiter\b|head\s*of\s*people|payroll\s*specialist|talent\s*lead|hr\s*generalist|talent\s*partner)\b/i,
  },
  {
    family: 'Finance & Accounting',
    pattern: /\b(chartered\s*accountant|financial\s*analyst|controller\b|accounts\s*payable|accounts\s*receivable|statutory\s*auditor|tax\s*manager|cfo\b|finance\s*director|bookkeeper|billing\s*specialist|finance\s*manager)\b/i,
  },
  {
    family: 'Business Finance & Corporate Finance',
    pattern: /\b(business\s*finance|corporate\s*finance|commercial\s*finance|ca\s*pass\s*-?out|fp&a|financial\s*planning\s*(&|and)\s*analysis|statutory\s*audit|internal\s*audit(or)?|taxation\s*(manager|lead|specialist))\b/i,
  },
  {
    family: 'Collections & Debt Recovery',
    pattern: /\b(collections?\s*(team\s*)?(manager|lead|executive|officer|agent|associate|specialist|head|director)|area\s*collections|debt\s*(management|recovery)|recoveries|recovery\s*(officer|manager|lead|executive)|credit\s*collections?)\b/i,
  },
  {
    family: 'Banking Alliances & Business Partnerships',
    pattern: /\b(banking\s*alliances?|alliance\s*manager|strategic\s*alliances?|partner\s*alliances?|business\s*partnerships?|merchant\s*alliances?|alliances?\s*(&|and)?\s*partnerships?)\b/i,
  },
  {
    family: 'Credit Risk & Operational Risk',
    pattern: /\b(risk\s*management|credit\s*risk|operational\s*risk|underwriting|underwriter|credit\s*policy|credit\s*appraisal|risk\s*underwriter|portfolio\s*risk|fraud\s*risk\s*(operations|analyst|manager)|risk\s*operations)\b/i,
  },
  {
    family: 'Nontechnical Business Operations',
    pattern: /\b(business\s*operations|bizops|operations\s*(lead|executive|associate|manager|head|director)|revenue\s*operations|revops|commercial\s*operations|sales\s*operations|salesops|customer\s*operations|merchant\s*operations|catalog\s*operations|aeo\s*(manager|lead|associate)|(associate\s*)?manager[,\s]+aeo|operations\s*analyst|operations\s*and\s*service|aftermarket\s*business)\b/i,
  },
  {
    family: 'Performance Marketing & Business Account Management',
    pattern: /\b(performance\s*marketing|account\s*manager\s*-\s*performance|client\s*partner|campaign\s*manager|ad\s*operations|adops|media\s*buyer|media\s*planning|search\s*ads\s*manager|performance\s*ads|merchant\s*onboarding|account\s*manager\s*-\s*(microsoft|google|search|ads))\b/i,
  },
  {
    family: 'Legal & Compliance',
    pattern: /\b(legal\s*counsel|corporate\s*lawyer|paralegal|compliance\s*officer|general\s*counsel|contracts\s*manager|legal\s*advisor)\b/i,
  },
  {
    family: 'Marketing, PR & Content',
    pattern: /\b(content\s*writer|copywriter|social\s*media|pr\s*manager|public\s*relations|brand\s*marketing|seo\s*specialist|growth\s*marketer|digital\s*marketing|marketing\s*(manager|lead|specialist|head|associate|director)|creative\s*director)\b/i,
  },
  {
    family: 'Administrative & Office Support',
    pattern: /\b(executive\s*assistant|office\s*administrator|receptionist|office\s*manager|personal\s*assistant|facilities\s*coordinator|admin\s*assistant)\b/i,
  },
  {
    family: 'Physical Logistics & Store Operations',
    pattern: /\b(warehouse\s*supervisor|store\s*manager|fleet\s*manager|inventory\s*associate|logistics\s*coordinator|retail\s*store\s*lead)\b/i,
  },
  {
    family: 'Customer Service & Non-Technical Support',
    pattern: /\b(customer\s*service(\s*(rep|representative|agent|specialist|associate|executive|advisor|lead|manager))?|customer\s*support\s*(rep|representative|agent|specialist|associate|executive|advisor)|client\s*support\s*(rep|representative|agent|associate|executive)|support\s*representative|call\s*center|contact\s*center(\s*agent)?|helpdesk\s*(agent|specialist|technician|associate))\b/i,
  },
  {
    family: 'Non-Technical Business & Functional Consulting',
    pattern: /\b((functional|erp|business|management|strategy|sap|oracle|peoplesoft|workday|netsuite|implementation|process|operations)\s*consultant|design\s*implementation\s*consultant|consultant\s*-\s*(functional|erp|business|implementation|operations|strategy|change\s*management))\b/i,
  },
  {
    family: 'Customer Experience & Retention Management',
    pattern: /\b(customer\s*experience\s*(&|and)?\s*retention(\s*manager)?|customer\s*retention(\s*(manager|lead|specialist|associate|analyst|executive))?|customer\s*experience\s*(manager|associate|lead|executive))\b/i,
  },
];

// Technical Overrides for Titles Containing Business/Risk Terms
const TECHNICAL_OVERRIDE_PATTERNS = [
  // Core Engineering titles with business/client context
  /\b(software\s*engineer|software\s*developer|sde\b|programmer|tech\s*lead|systems?\s*engineer|platform\s*engineer)\b/i,
  /\b(backend\s*engineer|frontend\s*engineer|fullstack\s*engineer|data\s*engineer|devops\s*engineer|cloud\s*architect|security\s*engineer)\b/i,
  /\b(solutions?\s*engineer|sales\s*engineer|customer\s*solutions?\s*engineer)\b/i,
  /\b(technical\s*support\s*engineer|application\s*support\s*engineer|production\s*support\s*engineer|cloud\s*support\s*engineer|it\s*support\s*engineer|technical\s*consultant|solutions?\s*consultant)\b/i,
  /\b((senior\s+|sr\.?\s+|lead\s+|principal\s+|staff\s+)?(cloud|software|technical|systems?|infrastructure|data|devops)\s*implementation\s*consultant)\b/i,
  /\b(customer\s*solutions?\s*(engineer|architect)|client\s*solutions?\s*(engineer|architect))\b/i,
  /\b(technical\s*account\s*manager|tam\b|technical\s*program\s*manager|tpm\b)\b/i,
  /\b(analytics\s*engineer|marketing\s*technologist|martech\s*engineer)\b/i,
  /\b(fintech\s*(engineer|developer)|tax\s*software\s*engineer|accounting\s*systems\s*engineer)\b/i,
  /\b(legaltech\s*(engineer|developer)|compliance\s*automation\s*engineer)\b/i,
  /\b(hr\s*tech\s*engineer|people\s*analytics\s*engineer)\b/i,
  /\b(recruiting\s*systems\s*engineer|ats\s*engineer)\b/i,

  // Technical analysts (MUST NOT be rejected by general analyst/business rules)
  /\b(security\s*analyst|soc\s*analyst|cyber\s*security\s*analyst|infosec\s*analyst|information\s*security\s*analyst)\b/i,
  /\b(data\s*analyst|bi\s*analyst|business\s*intelligence\s*analyst|analytics\s*analyst)\b/i,
  /\b(systems?\s*analyst|technical\s*analyst|it\s*analyst|application\s*analyst|infrastructure\s*analyst)\b/i,
  /\b(qa\s*analyst|quality\s*analyst|test\s*analyst)\b/i,

  // Technical risk, fraud, and quantitative engineering roles
  /\b(risk\s*engineer(ing)?|fraud\s*engineer(ing)?|credit\s*risk\s*(software\s*)?engineer(ing)?|risk\s*systems?\s*engineer)\b/i,
  /\b(risk\s*model(l?ing)?\s*engineer|fraud\s*data\s*scientist|risk\s*data\s*scientist)\b/i,

  // Technical Operations (DevOps, SecOps, SysOps, ITOps, etc.)
  /\b(devops|secops|sysops|itops|mlops|dataops|netops|gitops|finops)\b/i,
  /\b(infrastructure\s*operations?|cloud\s*operations?|network\s*operations?|it\s*operations?|systems?\s*operations?)\b/i,
  /\b(noc\s*engineer|soc\s*engineer|noc\s*analyst)\b/i,
];

// Ambiguous Hybrid Role Screening Patterns (Route to NEEDS_HUMAN_REVIEW)
const AMBIGUOUS_HYBRID_PATTERNS = [
  /\b(risk\s*(&|and)?\s*decision\s*science|decision\s*science\s*(lead|manager|analyst)?)\b/i,
  /\b(risk\s*analytics|credit\s*analytics|lending\s*analytics|fraud\s*analytics)\b/i,
  /\b(product\s*operations?\s*(lead|manager|specialist|analyst))\b/i,
  /\b(growth\s*analytics|marketing\s*analytics)\b/i,
  /\b(business\s*analyst\s*-\s*(operations|finance|collections|sales|credit))\b/i,
];

export class JobEligibilityValidator {
  /**
   * Evaluates Stage A Platform Eligibility for a candidate job posting.
   *
   * @param raw Raw job payload fetched from ATS adapter
   * @param employer Optional verified employer configuration
   */
  static validate(
    raw: RawJobPayload,
    employer?: VerifiedEmployerConfig | { name: string; isActive?: boolean },
    referenceNow: Date = new Date()
  ): StageAEligibilityResult {
    // 0A. Source-Specific Freshness Policies
    // - ADZUNA: strictly enforce 0-25 day window (rejects missing/invalid/future dates)
    // - GREENHOUSE & LEVER: strictly enforce 0-60 day window (rejects missing/invalid/future dates)
    // - JOBVETTA: preserve missing dates as null (do not invent); reject invalid/future/>60d if date is present
    if (raw.source === 'ADZUNA') {
      const freshness = validateAdzunaFreshness(raw.postedAt, referenceNow);
      if (!freshness.isFresh) {
        return {
          outcome: 'INELIGIBLE',
          exclusionReason: freshness.reason,
          evidence: `Adzuna listing failed 25-day freshness policy: ${freshness.reason}${
            freshness.ageDays !== undefined ? ` (age: ${freshness.ageDays.toFixed(1)} days)` : ''
          }.`,
        };
      }
    } else if (raw.source === 'GREENHOUSE' || raw.source === 'LEVER' || (raw.source === 'JOBVETTA' && raw.postedAt != null)) {
      if (raw.postedAt == null) {
        return {
          outcome: 'INELIGIBLE',
          exclusionReason: 'INVALID_PUBLICATION_DATE',
          evidence: `${raw.source} listing is missing an original publication date.`,
        };
      }
      const parsed = raw.postedAt instanceof Date ? raw.postedAt : new Date(raw.postedAt);
      if (isNaN(parsed.getTime())) {
        return {
          outcome: 'INELIGIBLE',
          exclusionReason: 'INVALID_PUBLICATION_DATE',
          evidence: `${raw.source} listing has an invalid publication date.`,
        };
      }
      const skewGraceMs = 5 * 60 * 1000;
      if (parsed.getTime() > referenceNow.getTime() + skewGraceMs) {
        return {
          outcome: 'INELIGIBLE',
          exclusionReason: 'FUTURE_DATED_REJECTED',
          evidence: `${raw.source} listing is future-dated (${parsed.toISOString()}).`,
        };
      }
      const ageDays = (referenceNow.getTime() - parsed.getTime()) / (1000 * 60 * 60 * 24);
      if (ageDays > 60) {
        return {
          outcome: 'INELIGIBLE',
          exclusionReason: 'EXCEEDS_60_DAY_LIMIT',
          evidence: `${raw.source} listing exceeds 60-day freshness limit (age: ${ageDays.toFixed(1)} days).`,
        };
      }
    }

    const title = (raw.title || '').trim();
    const loc = (raw.locationRaw || '').trim();
    const desc = raw.descriptionRaw || '';

    // 0B. Metadata Sufficiency Check
    if (!title || title.length < 2) {
      return {
        outcome: 'NEEDS_HUMAN_REVIEW',
        reviewReason: 'INSUFFICIENT_METADATA',
        evidence: 'Job title is missing or less than 2 characters.',
      };
    }

    // ========================================================================
    // 1. Geographic Eligibility & Ambiguity Analysis
    // ========================================================================
    const geo = IndiaGeoValidator.validate(
      raw.locationRaw,
      raw.workplaceTypeRaw,
      raw.title,
      raw.descriptionRaw
    );

    // Check for Conflicting Multi-Region Geography (e.g. mentions both US/UK/Europe AND India)
    const locLower = loc.toLowerCase();
    const wpLower = (raw.workplaceTypeRaw || '').toLowerCase();
    const titleLower = title.toLowerCase();
    const isRemotePosting = wpLower.includes('remote') || locLower.includes('remote') || titleLower.includes('remote');

    const mentionsIndia = locLower.includes('india') || locLower.includes('bengaluru') || locLower.includes('bangalore') || locLower.includes('hyderabad') || locLower.includes('pune') || locLower.includes('delhi') || locLower.includes('noida') || locLower.includes('gurugram') || locLower.includes('mumbai') || locLower.includes('chennai');
    const mentionsForeign = /\b(united states|usa|u\.s\.|us only|uk only|london|united kingdom|canada|germany|singapore|australia|emea|latam|north america|san francisco|new york|california)\b/i.test(loc + ' ' + desc.slice(0, 500));

    if (mentionsIndia && mentionsForeign) {
      // Conflicting location hints: e.g. "San Francisco, CA or Bengaluru, India", "US Only (India remote)"
      if (/\b(us only|uk only|must be located in|reside in the us|must reside in)\b/i.test(loc + ' ' + desc.slice(0, 500))) {
        return {
          outcome: 'NEEDS_HUMAN_REVIEW',
          reviewReason: 'CONFLICTING_GEOGRAPHY',
          evidence: `Conflicting geographic constraints: Location "${loc}" mentions India but text specifies foreign residency restriction.`,
          geoData: geo,
        };
      }
    }

    if (!geo.isValid) {
      // Case A: Bare Remote without explicit India confirmation
      // User Invariant: Bare Remote must NOT automatically mean foreign or ineligible -> NEEDS_HUMAN_REVIEW
      if (geo.rejectionReason && geo.rejectionReason.includes('Ambiguous remote eligibility')) {
        return {
          outcome: 'NEEDS_HUMAN_REVIEW',
          reviewReason: 'AMBIGUOUS_LOCATION',
          evidence: `Ambiguous remote geography: Location "${loc}" is remote without explicit country confirmation.`,
          geoData: geo,
        };
      }

      // Case B: Explicitly excludes India (e.g. Remote US only, Remote EMEA only)
      const isRemoteExcludingIndia =
        isRemotePosting &&
        /\b(us only|u\.s\. only|usa only|uk only|emea only|north america only|americas only|latam only|canada only|europe only)\b/i.test(loc + ' ' + desc.slice(0, 500));

      if (isRemoteExcludingIndia) {
        return {
          outcome: 'INELIGIBLE',
          exclusionReason: 'REMOTE_EXCLUDES_INDIA',
          evidence: `Remote position explicitly restricts candidates to foreign regions: "${loc}".`,
          geoData: geo,
        };
      }

      // Case C: Foreign-only location
      if (geo.rejectionReason && geo.rejectionReason.includes('Foreign location detected')) {
        return {
          outcome: 'INELIGIBLE',
          exclusionReason: 'FOREIGN_LOCATION',
          evidence: geo.rejectionReason,
          geoData: geo,
        };
      }

      // Case D: Completely missing or empty location
      if (!loc) {
        return {
          outcome: 'NEEDS_HUMAN_REVIEW',
          reviewReason: 'INSUFFICIENT_METADATA',
          evidence: 'Raw location is empty.',
          geoData: geo,
        };
      }

      // Default Geographic Ineligibility
      return {
        outcome: 'INELIGIBLE',
        exclusionReason: 'FOREIGN_LOCATION',
        evidence: geo.rejectionReason || `Location "${loc}" does not match Indian tech hubs.`,
        geoData: geo,
      };
    }

    // ========================================================================
    // 2. Government and PSU Recruitment Authority Detection
    // ========================================================================
    const employerNameLower = (employer?.name || raw.companyName || '').toLowerCase().trim();

    // Check 2A: Direct Public Sector Entity as the Sourcing / Hiring Entity
    const isDirectGovEntity = KNOWN_DIRECT_GOV_ENTITIES.some((entity) =>
      employerNameLower === entity || employerNameLower.startsWith(entity + ' ') || employerNameLower.endsWith(' ' + entity)
    );

    if (isDirectGovEntity) {
      return {
        outcome: 'INELIGIBLE',
        exclusionReason: 'GOV_PSU_RECRUITMENT',
        evidence: `Direct Public Sector Undertaking / Government hiring entity: "${employer?.name || raw.companyName}".`,
        geoData: geo,
      };
    }

    // Check 2B: Direct Public Exam / Gazetted Recruitment Notice in Title
    const hasDirectGovExamTitle = DIRECT_GOV_EXAM_PATTERNS.some((pattern) => pattern.test(title));
    if (hasDirectGovExamTitle) {
      // If a verified private employer posted this, route to human review rather than automatic rejection
      // to avoid false positives (presumption of private safety)
      return {
        outcome: 'NEEDS_HUMAN_REVIEW',
        reviewReason: 'AMBIGUOUS_EMPLOYER',
        evidence: `Posting title "${title}" mentions statutory public recruitment/examination pattern under employer "${employer?.name || raw.companyName}".`,
        geoData: geo,
      };
    }

    // Check 2C: Ambiguous Deputation / Off-Roll Public Sector Engagement
    const fullTextSample = `${title} ${desc.slice(0, 1500)}`;
    const hasAmbiguousGovDeputation = AMBIGUOUS_GOV_AUTHORITY_PATTERNS.some((pattern) => pattern.test(fullTextSample));
    if (hasAmbiguousGovDeputation) {
      return {
        outcome: 'NEEDS_HUMAN_REVIEW',
        reviewReason: 'AMBIGUOUS_EMPLOYER',
        evidence: 'Job description indicates ambiguous government deputation or third-party public sector payroll.',
        geoData: geo,
      };
    }

    // Invariant: Private companies delivering government projects (GovTech, DPI, DigiLocker, UPI,
    // public sector client mentions, 7th CPC compliance modules) are FULLY ELIGIBLE and pass through.

    // ========================================================================
    // 3. Non-Technical Business-Family Exclusion (Negative Filter)
    // ========================================================================
    // Check if title has an explicit technical override (e.g. "Sales Engineer", "FinTech Developer")
    const hasTechnicalOverride = TECHNICAL_OVERRIDE_PATTERNS.some((pattern) => pattern.test(title));

    if (!hasTechnicalOverride) {
      // Ambiguous Hybrid Role Screening (Route to NEEDS_HUMAN_REVIEW)
      // Evaluated before broad exclusions so that roles like "Product Operations" or "Risk Analytics"
      // are routed to human review rather than prematurely rejected by generic "Operations" patterns.
      const isAmbiguousHybrid = AMBIGUOUS_HYBRID_PATTERNS.some((pattern) => pattern.test(title));
      if (isAmbiguousHybrid) {
        return {
          outcome: 'NEEDS_HUMAN_REVIEW',
          reviewReason: 'INSUFFICIENT_METADATA',
          evidence: `Job title "${title}" represents an ambiguous hybrid role combining domain operations/risk with analytics; requires human review to confirm technical scope.`,
          geoData: geo,
        };
      }

      for (const family of NON_TECHNICAL_BUSINESS_PATTERNS) {
        if (family.pattern.test(title)) {
          return {
            outcome: 'INELIGIBLE',
            exclusionReason: 'NON_TECHNICAL',
            evidence: `Job title "${title}" matches non-technical business family: ${family.family}.`,
            geoData: geo,
          };
        }
      }
    }

    // ========================================================================
    // 4. Eligible: Passes Stage A
    // ========================================================================
    return {
      outcome: 'ELIGIBLE',
      geoData: geo,
    };
  }
}
