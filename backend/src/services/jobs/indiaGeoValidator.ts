/**
 * Strict India Geographic Validator for PATHWAY.ECO.
 *
 * Enforces business rules:
 * 1. Jobs physically located in an Indian city/state are eligible.
 * 2. Remote jobs explicitly accepting candidates working from India are eligible.
 * 3. Foreign jobs and ambiguous remote jobs are strictly excluded.
 */

export interface IndiaValidationResult {
  isValid: boolean;
  city?: string;
  state?: string;
  country: 'India';
  isRemoteIndia: boolean;
  workMode: 'Remote' | 'Hybrid' | 'On-site';
  normalizedLocation: string;
  rejectionReason?: string;
}

// Canonical Indian Cities and Tech Hubs mapped to their standard names & states
export interface IndianCityMeta {
  canonicalName: string;
  state: string;
  aliases: string[];
}

export const INDIAN_CITIES_REGISTRY: Record<string, IndianCityMeta> = {
  bengaluru: {
    canonicalName: 'Bengaluru',
    state: 'Karnataka',
    aliases: ['bengaluru', 'bangalore', 'blr', 'whitefield', 'electronic city', 'koramangala', 'bellandur'],
  },
  hyderabad: {
    canonicalName: 'Hyderabad',
    state: 'Telangana',
    aliases: ['hyderabad', 'secunderabad', 'hitec city', 'gachibowli', 'madhapur', 'kondapur'],
  },
  pune: {
    canonicalName: 'Pune',
    state: 'Maharashtra',
    aliases: ['pune', 'hinjewadi', 'magarpatta', 'hadapsar', 'kharadi', 'viman nagar', 'wakad'],
  },
  mumbai: {
    canonicalName: 'Mumbai',
    state: 'Maharashtra',
    aliases: ['mumbai', 'navi mumbai', 'thane', 'bombay', 'bkc', 'andheri', 'powai', 'goregaon'],
  },
  delhi_ncr: {
    canonicalName: 'Delhi NCR',
    state: 'Delhi NCR',
    aliases: ['delhi', 'new delhi', 'delhi ncr', 'ncr'],
  },
  gurugram: {
    canonicalName: 'Gurugram',
    state: 'Haryana',
    aliases: ['gurugram', 'gurgaon', 'cyber city', 'golf course road', 'sohna road', 'udyog vihar'],
  },
  noida: {
    canonicalName: 'Noida',
    state: 'Uttar Pradesh',
    aliases: ['noida', 'greater noida'],
  },
  chennai: {
    canonicalName: 'Chennai',
    state: 'Tamil Nadu',
    aliases: ['chennai', 'madras', 'omr', 'sholinganallur', 'guindy', 'taramani', 'perungudi'],
  },
  kolkata: {
    canonicalName: 'Kolkata',
    state: 'West Bengal',
    aliases: ['kolkata', 'calcutta', 'salt lake', 'new town'],
  },
  ahmedabad: {
    canonicalName: 'Ahmedabad',
    state: 'Gujarat',
    aliases: ['ahmedabad', 'gandhinagar', 'gift city'],
  },
  kochi: {
    canonicalName: 'Kochi',
    state: 'Kerala',
    aliases: ['kochi', 'cochin', 'infopark', 'kakkanad', 'ernakulam'],
  },
  thiruvananthapuram: {
    canonicalName: 'Thiruvananthapuram',
    state: 'Kerala',
    aliases: ['thiruvananthapuram', 'trivandrum', 'technopark'],
  },
  chandigarh: {
    canonicalName: 'Chandigarh',
    state: 'Punjab',
    aliases: ['chandigarh', 'mohali', 'panchkula'],
  },
  jaipur: {
    canonicalName: 'Jaipur',
    state: 'Rajasthan',
    aliases: ['jaipur'],
  },
  indore: {
    canonicalName: 'Indore',
    state: 'Madhya Pradesh',
    aliases: ['indore'],
  },
  coimbatore: {
    canonicalName: 'Coimbatore',
    state: 'Tamil Nadu',
    aliases: ['coimbatore'],
  },
  bhubaneswar: {
    canonicalName: 'Bhubaneswar',
    state: 'Odisha',
    aliases: ['bhubaneswar'],
  },
  visakhapatnam: {
    canonicalName: 'Visakhapatnam',
    state: 'Andhra Pradesh',
    aliases: ['visakhapatnam', 'vizag'],
  },
  mysore: {
    canonicalName: 'Mysore',
    state: 'Karnataka',
    aliases: ['mysore', 'mysuru'],
  },
  nagpur: {
    canonicalName: 'Nagpur',
    state: 'Maharashtra',
    aliases: ['nagpur'],
  },
  lucknow: {
    canonicalName: 'Lucknow',
    state: 'Uttar Pradesh',
    aliases: ['lucknow'],
  },
  goa: {
    canonicalName: 'Goa',
    state: 'Goa',
    aliases: ['goa', 'panaji'],
  },
};

// Known foreign countries / territories to reject immediately
const EXPLICIT_FOREIGN_MARKERS = [
  'united states', 'usa', 'u.s.', 'us only', 'san francisco', 'new york', 'california',
  'indiana', 'indianapolis',
  'united kingdom', 'london', 'uk only', 'great britain', 'england', 'scotland',
  'canada', 'toronto', 'vancouver', 'montreal',
  'germany', 'berlin', 'munich', 'frankfurt',
  'singapore', 'australia', 'sydney', 'melbourne',
  'netherlands', 'amsterdam', 'chile', 'santiago', 'brazil', 'sao paulo',
  'egypt', 'cairo', 'thailand', 'bangkok', 'japan', 'tokyo',
  'france', 'paris', 'ireland', 'dublin', 'uae', 'dubai', 'abu dhabi',
  'emea', 'latam', 'north america', 'americas',
];

export class IndiaGeoValidator {
  /**
   * Validates whether a candidate posting is genuinely eligible for candidates in India.
   *
   * @param locationRaw Raw location string from ATS
   * @param workplaceTypeRaw Work mode hint from ATS (e.g. 'remote', 'hybrid', 'onsite')
   * @param jobTitleRaw Job title (sometimes contains location e.g. "DevOps Engineer - Bangalore")
   * @param descriptionRaw Optional job description snippet to detect remote eligibility
   */
  static validate(
    locationRaw?: string | null,
    workplaceTypeRaw?: string | null,
    jobTitleRaw?: string | null,
    descriptionRaw?: string | null
  ): IndiaValidationResult {
    const loc = (locationRaw || '').trim();
    const wp = (workplaceTypeRaw || '').toLowerCase().trim();
    const title = (jobTitleRaw || '').toLowerCase().trim();
    const fullText = `${loc} ${title} ${wp} ${(descriptionRaw || '').slice(0, 500)}`.toLowerCase();

    // 1. Explicit Rejection of Foreign Markers
    for (const marker of EXPLICIT_FOREIGN_MARKERS) {
      const regex = new RegExp(`\\b${marker}\\b`, 'i');
      if (regex.test(loc)) {
        // If it mentions both a foreign location and India (e.g. "US or India"), check if India is explicit
        if (!/\bindia\b/i.test(loc) && !/\bbangalore\b/i.test(loc) && !/\bbengaluru\b/i.test(loc)) {
          return {
            isValid: false,
            country: 'India',
            isRemoteIndia: false,
            workMode: 'On-site',
            normalizedLocation: loc,
            rejectionReason: `Foreign location detected: "${marker}" in "${loc}"`,
          };
        }
      }
    }

    // 2. Detect Work Mode
    const isExplicitRemote =
      wp.includes('remote') ||
      loc.toLowerCase().includes('remote') ||
      title.includes('(remote)') ||
      title.includes('remote');

    const isExplicitHybrid =
      wp.includes('hybrid') ||
      loc.toLowerCase().includes('hybrid') ||
      title.includes('hybrid');

    const workMode: 'Remote' | 'Hybrid' | 'On-site' = isExplicitRemote
      ? 'Remote'
      : isExplicitHybrid
      ? 'Hybrid'
      : 'On-site';

    // 3. Check for Explicit Remote India Eligibility
    const hasRemoteIndia =
      /\b(remote\s*[-–,:]?\s*india|india\s*\(?remote\)?|remote\s*in\s*india|anywhere\s*in\s*india)\b/i.test(fullText);

    // 4. Match against Indian Cities Registry
    let matchedCity: IndianCityMeta | undefined;

    for (const cityMeta of Object.values(INDIAN_CITIES_REGISTRY)) {
      for (const alias of cityMeta.aliases) {
        const regex = new RegExp(`\\b${alias}\\b`, 'i');
        if (regex.test(loc) || regex.test(title)) {
          matchedCity = cityMeta;
          break;
        }
      }
      if (matchedCity) break;
    }

    // 5. Match against Indian States if city wasn't found
    const indianStates = [
      'karnataka', 'telangana', 'maharashtra', 'tamil nadu', 'haryana',
      'uttar pradesh', 'kerala', 'gujarat', 'west bengal', 'punjab', 'rajasthan', 'andhra pradesh'
    ];
    let matchedState: string | undefined = matchedCity?.state;

    if (!matchedCity) {
      for (const state of indianStates) {
        if (new RegExp(`\\b${state}\\b`, 'i').test(loc)) {
          matchedState = state.charAt(0).toUpperCase() + state.slice(1);
          break;
        }
      }
    }

    // 6. Generic "India" location string (require explicit India or comma-IN code, not the English preposition 'in')
    const hasIndiaCountry = /\bindia\b/i.test(loc) || /\b,\s*in\b/i.test(loc) || loc.trim().toUpperCase() === 'IN' || loc.toLowerCase() === 'india';

    // === Evaluation Decisions ===

    // Case A: Physical Indian City or State found
    if (matchedCity) {
      const normalized = isExplicitRemote
        ? `${matchedCity.canonicalName} (Remote)`
        : isExplicitHybrid
        ? `${matchedCity.canonicalName} • Hybrid`
        : `${matchedCity.canonicalName}, India`;

      return {
        isValid: true,
        city: matchedCity.canonicalName,
        state: matchedCity.state,
        country: 'India',
        isRemoteIndia: isExplicitRemote,
        workMode,
        normalizedLocation: normalized,
      };
    }

    if (matchedState) {
      return {
        isValid: true,
        state: matchedState,
        country: 'India',
        isRemoteIndia: isExplicitRemote,
        workMode,
        normalizedLocation: isExplicitRemote ? `${matchedState} (Remote)` : `${matchedState}, India`,
      };
    }

    // Case B: Explicit Remote India
    if (hasRemoteIndia) {
      return {
        isValid: true,
        country: 'India',
        isRemoteIndia: true,
        workMode: 'Remote',
        normalizedLocation: 'Remote - India',
      };
    }

    // Case C: Explicit "India" country without specific city
    if (hasIndiaCountry) {
      return {
        isValid: true,
        country: 'India',
        isRemoteIndia: isExplicitRemote,
        workMode,
        normalizedLocation: isExplicitRemote ? 'Remote - India' : 'India',
      };
    }

    // Case D: Bare "Remote" without India confirmation -> REJECT (Ambiguous remote eligibility)
    if (isExplicitRemote) {
      return {
        isValid: false,
        country: 'India',
        isRemoteIndia: false,
        workMode: 'Remote',
        normalizedLocation: loc || 'Remote',
        rejectionReason: 'Ambiguous remote eligibility: does not explicitly specify India',
      };
    }

    // Case E: Unknown non-India location -> REJECT
    return {
      isValid: false,
      country: 'India',
      isRemoteIndia: false,
      workMode,
      normalizedLocation: loc || 'Unknown',
      rejectionReason: `Location "${loc}" does not match any verified Indian city or India remote rule`,
    };
  }
}
