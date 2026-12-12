import { db } from '../db/client';
import {
  JobSearchParams,
  JobCardDTO,
  PaginatedResult,
  formatSalary,
  ApplicationStatus,
  ClassificationOutcome,
} from '../types/jobs';
import { JobExpirationService } from './jobExpirationService';
import { CareerDirectionClassifier } from './jobs/careerDirectionClassifier';
import {
  getCategoryById,
  getSpecializationById,
} from './jobs/taxonomy/authoritativeRegistry';

export class JobSearchService {
  /**
   * Expands metropolitan clusters (e.g. "Delhi NCR" -> Gurugram, Noida, Delhi, New Delhi).
   */
  static expandCityQuery(cities: string[]): string[] {
    const result = new Set<string>();

    for (const city of cities) {
      if (!city || typeof city !== 'string') continue;
      const lower = city.toLowerCase().trim();
      if (
        lower === 'delhi ncr' ||
        lower === 'delhi / ncr' ||
        lower === 'delhi' ||
        lower === 'new delhi' ||
        lower === 'ncr' ||
        lower === 'gurugram' ||
        lower === 'gurgaon' ||
        lower === 'noida'
      ) {
        // Expand entire Delhi NCR cluster
        ['Delhi NCR', 'Delhi', 'New Delhi', 'Gurugram', 'Gurgaon', 'Noida', 'Greater Noida', 'Faridabad', 'Ghaziabad'].forEach((c) => result.add(c));
      } else if (lower === 'bengaluru' || lower === 'bangalore') {
        result.add('Bengaluru');
        result.add('Bangalore');
      } else if (lower === 'mumbai' || lower === 'bombay') {
        result.add('Mumbai');
        result.add('Navi Mumbai');
        result.add('Thane');
      } else if (lower === 'hyderabad' || lower === 'secunderabad') {
        result.add('Hyderabad');
        result.add('Secunderabad');
      } else {
        result.add(city.trim());
      }
    }

    return Array.from(result);
  }

  /**
   * Performs server-side search, filtering, sorting, and pagination.
   * Only returns active PUBLISHED jobs for candidate discovery (strictly within the 30-day window).
   * Projection strictly excludes heavy text fields (description, requirements, responsibilities).
   */
  /**
   * Canonical active candidate-discovery filter shared across Search, Matching, and Saved Jobs.
   * - Excludes CLOSED, EXPIRED, ARCHIVED, DRAFT, PAUSED, PENDING_REVIEW
   * - Excludes NEEDS_HUMAN_REVIEW and LOW_CONFIDENCE taxonomy outcomes
   * - Excludes suspended companies (companyRef.status !== 'ACTIVE')
   * - Enforces provider-specific freshness:
   *   * ADZUNA: valid non-future publishedAt within 25 days
   *   * GREENHOUSE, LEVER, JOBVETTA: valid non-future publishedAt within 60 days
   *   * DIRECT: preserves existing lifecycle (expiresAt null or > now)
   */
  static buildActiveDiscoveryWhere(now: Date = new Date(), postedWithinClause?: any): any {
    const adzuna25DayCutoff = new Date(now.getTime() - 25 * 24 * 60 * 60 * 1000);
    const external60DayCutoff = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);

    const notExpiredClause = {
      OR: [
        { expiresAt: null },
        { expiresAt: { isSet: false } },
        { expiresAt: { gt: now } },
      ],
    };

    const directJobCondition: any = {
      OR: [
        { source: 'DIRECT' },
        { externalId: null },
        { externalId: { isSet: false } },
      ],
      AND: [
        notExpiredClause,
        ...(postedWithinClause ? [postedWithinClause] : []),
      ],
    };

    const external60DayCondition: any = {
      source: { in: ['GREENHOUSE', 'LEVER', 'JOBVETTA'] },
      externalId: { isSet: true },
      publishedAt: {
        not: null,
        gte: external60DayCutoff,
        lte: now,
      },
      AND: [
        notExpiredClause,
        ...(postedWithinClause ? [postedWithinClause] : []),
      ],
    };

    const adzunaJobCondition: any = {
      source: 'ADZUNA',
      externalId: { isSet: true },
      publishedAt: {
        not: null,
        gte: adzuna25DayCutoff,
        lte: now,
      },
      AND: [
        notExpiredClause,
        ...(postedWithinClause ? [postedWithinClause] : []),
      ],
    };

    return {
      status: 'PUBLISHED',
      AND: [
        {
          OR: [directJobCondition, external60DayCondition, adzunaJobCondition],
        },
        {
          OR: [
            { classificationOutcome: null },
            { classificationOutcome: { isSet: false } },
            { classificationOutcome: { notIn: ['SUPPRESSED_RETRY', 'REJECTED', 'NEEDS_HUMAN_REVIEW', 'LOW_CONFIDENCE'] } },
          ],
        },
        {
          OR: [
            { companyId: null },
            { companyId: { isSet: false } },
            { companyRef: { status: 'ACTIVE' } },
          ],
        },
      ],
    };
  }

  static async searchJobs(
    params: JobSearchParams,
    currentUserId?: string | null
  ): Promise<PaginatedResult<JobCardDTO>> {
    const parsedPage = Number(params.page);
    const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.floor(parsedPage) : 1;
    const parsedLimit = Number(params.limit);
    const limit = Number.isFinite(parsedLimit) ? Math.min(50, Math.max(1, Math.floor(parsedLimit))) : 20;
    const skip = (page - 1) * limit;

    const now = new Date();
    const expirationThreshold = JobExpirationService.getExpirationThreshold(now);

    // Posted-within user filter evaluation
    let postedWithinClause: any = null;

    if (params.postedWithin) {
      let threshold = new Date();
      if (params.postedWithin === '24h') {
        threshold.setHours(now.getHours() - 24);
      } else if (params.postedWithin === '3d') {
        threshold.setDate(now.getDate() - 3);
      } else if (params.postedWithin === '7d') {
        threshold.setDate(now.getDate() - 7);
      } else if (params.postedWithin === '30d') {
        threshold = expirationThreshold;
      }

      postedWithinClause = { publishedAt: { gt: threshold } };
    }

    const where: any = this.buildActiveDiscoveryWhere(now, postedWithinClause);

    // Filter by location (supports Indian cities, states, and explicit Remote India queries)
    if (params.location && params.location.trim()) {
      const locTrim = params.location.trim();
      const locLower = locTrim.toLowerCase();
      const locOr: any[] = [
        { location: { contains: locTrim, mode: 'insensitive' } },
        { city: { contains: locTrim, mode: 'insensitive' } },
        { state: { contains: locTrim, mode: 'insensitive' } },
      ];
      if (locLower === 'remote' || locLower === 'work from home' || locLower === 'wfh') {
        locOr.push({ isRemoteIndia: true });
        locOr.push({ workMode: { in: ['Remote', 'REMOTE', 'remote'] } });
      }
      where.AND.push({ OR: locOr });
    }

    // Filter by workMode (single or array)
    if (params.workMode) {
      if (Array.isArray(params.workMode) && params.workMode.length > 0) {
        where.workMode = { in: params.workMode };
      } else if (typeof params.workMode === 'string') {
        where.workMode = params.workMode;
      }
    }

    // Filter by employmentType
    if (params.employmentType) {
      if (Array.isArray(params.employmentType) && params.employmentType.length > 0) {
        where.employmentType = { in: params.employmentType };
      } else if (typeof params.employmentType === 'string') {
        where.employmentType = params.employmentType;
      }
    }

    // Filter by experienceLevel
    if (params.experienceLevel) {
      if (Array.isArray(params.experienceLevel) && params.experienceLevel.length > 0) {
        where.experienceLevel = { in: params.experienceLevel };
      } else if (typeof params.experienceLevel === 'string') {
        where.experienceLevel = params.experienceLevel;
      }
    }

    // Filter by skills (case-insensitive matching across common case forms)
    if (params.skills) {
      const skillsArray = (Array.isArray(params.skills) ? params.skills : [params.skills])
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean);
      if (skillsArray.length > 0) {
        const expandedSkills = new Set<string>();
        for (const s of skillsArray) {
          expandedSkills.add(s);
          expandedSkills.add(s.toLowerCase());
          expandedSkills.add(s.toUpperCase());
          expandedSkills.add(s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
        }
        where.AND.push({
          skills: { hasSome: Array.from(expandedSkills) },
        });
      }
    }

    // Filter by source (single or array)
    if (params.source) {
      const sources = (Array.isArray(params.source) ? params.source : [params.source])
        .map((s) => (typeof s === 'string' ? s.trim().toUpperCase() : ''))
        .filter(Boolean);
      if (sources.length === 1) {
        where.source = sources[0];
      } else if (sources.length > 1) {
        where.source = { in: sources };
      }
    }

    // Filter by country
    if (params.country && typeof params.country === 'string' && params.country.trim()) {
      where.country = { equals: params.country.trim(), mode: 'insensitive' };
    }

    // Filter by salary range
    if (params.salaryMin !== undefined && params.salaryMin > 0) {
      where.salaryMax = { gte: params.salaryMin };
    }
    if (params.salaryMax !== undefined && params.salaryMax > 0) {
      where.salaryMin = { lte: params.salaryMax };
    }

    // Filter by careerDirection (single or array): Normalize display titles and slugs to canonical DB slugs
    if (params.careerDirection) {
      const rawList = Array.isArray(params.careerDirection)
        ? params.careerDirection
        : [params.careerDirection];
      const canonicalSlugs = new Set<string>();

      for (const item of rawList) {
        if (!item || typeof item !== 'string') continue;
        const slug = CareerDirectionClassifier.toCanonicalSlug(item);
        if (slug) {
          canonicalSlugs.add(slug);
        } else {
          canonicalSlugs.add(item.trim());
        }
      }

      if (canonicalSlugs.size > 0) {
        where.careerDirection = { in: Array.from(canonicalSlugs) };
      }
    }

    // Filter by candidate taxonomy (primary category and primary specialization)
    const trimmedCategory = typeof params.category === 'string' && params.category.trim() ? params.category.trim() : undefined;
    const trimmedSpecialization = typeof params.specialization === 'string' && params.specialization.trim() ? params.specialization.trim() : undefined;

    if (trimmedCategory || trimmedSpecialization) {
      // 1. Validate category if supplied
      if (trimmedCategory) {
        const catDef = getCategoryById(trimmedCategory);
        if (!catDef) {
          throw new Error(
            `Invalid category filter "${trimmedCategory}": ID must exist in authoritative taxonomy registry.`
          );
        }
      }

      // 2. Validate specialization if supplied
      if (trimmedSpecialization) {
        const specDef = getSpecializationById(trimmedSpecialization);
        if (!specDef) {
          throw new Error(
            `Invalid specialization filter "${trimmedSpecialization}": ID must exist in authoritative taxonomy registry.`
          );
        }
        // If both supplied, ensure specialization belongs to selected category
        if (trimmedCategory && specDef.category !== trimmedCategory) {
          throw new Error(
            `Specialization filter "${trimmedSpecialization}" belongs to category "${specDef.category}", but category filter is set to "${trimmedCategory}".`
          );
        }
      }

      // 3. Taxonomy Search Visibility Gating:
      // Candidate taxonomy filters strictly require classificationOutcome = 'AUTO_CLASSIFIED'
      where.classificationOutcome = 'AUTO_CLASSIFIED';

      if (trimmedCategory) {
        where.primaryCategory = trimmedCategory;
      }

      if (trimmedSpecialization) {
        where.primarySpecialization = trimmedSpecialization;
      }
    }

    // Filter by city (single or array): Expand metropolitan clusters & support location fallback
    if (params.city) {
      const rawCities = Array.isArray(params.city) ? params.city : [params.city];
      const expanded = this.expandCityQuery(rawCities);

      if (expanded.length === 1 && typeof params.city === 'string' && !params.city.toLowerCase().includes('delhi')) {
        const trimmedCity = params.city.trim();
        where.AND.push({
          OR: [
            { city: { contains: trimmedCity, mode: 'insensitive' } },
            { location: { contains: trimmedCity, mode: 'insensitive' } },
          ],
        });
      } else if (expanded.length > 0) {
        where.AND.push({
          OR: [
            ...expanded.map((c) => ({ city: { equals: c, mode: 'insensitive' as const } })),
            ...expanded.map((c) => ({ location: { contains: c, mode: 'insensitive' as const } })),
          ],
        });
      }
    }

    // Filter by state (single or array)
    if (params.state) {
      if (Array.isArray(params.state) && params.state.length > 0) {
        where.state = { in: params.state };
      } else if (typeof params.state === 'string' && params.state.trim()) {
        where.state = { contains: params.state.trim(), mode: 'insensitive' };
      }
    }

    // Filter by remote India eligibility
    if (params.isRemoteIndia !== undefined) {
      if (params.isRemoteIndia === true || params.isRemoteIndia === 'true') {
        const verifiedIndianLocations = [
          'India', 'Bengaluru', 'Bangalore', 'Hyderabad', 'Pune', 'Mumbai',
          'Delhi', 'Gurugram', 'Gurgaon', 'Noida', 'Chennai', 'Kolkata', 'Ahmedabad',
          'Karnataka', 'Telangana', 'Maharashtra', 'Tamil Nadu', 'Haryana'
        ];

        where.AND.push({
          OR: [
            { isRemoteIndia: true },
            {
              AND: [
                {
                  OR: [
                    { source: 'DIRECT' },
                    { externalId: null },
                    { externalId: { isSet: false } },
                  ],
                },
                {
                  workMode: { in: ['Remote', 'REMOTE', 'remote'] },
                },
                {
                  OR: [
                    { country: { in: ['India', 'india', 'INDIA'] } },
                    ...verifiedIndianLocations.map((loc) => ({
                      location: { contains: loc, mode: 'insensitive' as const },
                    })),
                  ],
                },
              ],
            },
          ],
        });
      }
    }

    // Full-text / keyword search on query term (case-insensitive across title, company, location, and skills)
    if (params.q && params.q.trim()) {
      const term = params.q.trim();
      const canonicalSkillCases: Record<string, string> = {
        typescript: 'TypeScript',
        javascript: 'JavaScript',
        postgresql: 'PostgreSQL',
        mongodb: 'MongoDB',
        graphql: 'GraphQL',
        devops: 'DevOps',
        powershell: 'PowerShell',
        'node.js': 'Node.js',
        'next.js': 'Next.js',
      };
      const lowerTerm = term.toLowerCase();
      const skillVariants = Array.from(
        new Set([
          term,
          lowerTerm,
          term.toUpperCase(),
          term.charAt(0).toUpperCase() + lowerTerm.slice(1),
          ...(canonicalSkillCases[lowerTerm] ? [canonicalSkillCases[lowerTerm]] : []),
        ])
      );
      where.AND.push({
        OR: [
          { title: { contains: term, mode: 'insensitive' } },
          { company: { contains: term, mode: 'insensitive' } },
          { location: { contains: term, mode: 'insensitive' } },
          { skills: { hasSome: skillVariants } },
        ],
      });
    }

    // Sorting: Newest or Relevance
    const useRelevanceScoring =
      params.sort === 'relevance' &&
      (Boolean(params.q && params.q.trim()) || Boolean(params.skills));

    const orderBy: any = [{ publishedAt: 'desc' }, { createdAt: 'desc' }];

    const jobSelect = {
      id: true,
      title: true,
      company: true,
      companyLogo: true,
      location: true,
      workMode: true,
      employmentType: true,
      experienceLevel: true,
      skills: true,
      salaryMin: true,
      salaryMax: true,
      salaryCurrency: true,
      salaryPeriod: true,
      publishedAt: true,
      expiresAt: true,
      createdAt: true,
      status: true,
      jobVerified: true,
      companyVerified: true,
      featured: true,
      source: true,
      externalId: true,
      applyUrl: true,
      careerDirection: true,
      city: true,
      state: true,
      country: true,
      isRemoteIndia: true,
      primaryCategory: true,
      primarySpecialization: true,
      secondarySpecializations: true,
      confidence: true,
      classificationOutcome: true,
    };

    let total: number;
    let rawJobs: any[];

    if (useRelevanceScoring) {
      const RELEVANCE_POOL_LIMIT = 1000;
      const countRes = await db.job.count({ where });
      total = countRes;

      if (skip >= RELEVANCE_POOL_LIMIT) {
        // Beyond the in-memory relevance scoring window, fall back to DB-ordered pagination
        // so deep pages never return empty results while total/totalPages remain consistent.
        rawJobs = await db.job.findMany({
          where,
          select: jobSelect,
          orderBy,
          skip,
          take: limit,
        });
      } else {
        const pool = await db.job.findMany({
          where,
          select: jobSelect,
          orderBy,
          take: RELEVANCE_POOL_LIMIT,
        });

        const qLower = (params.q || '').trim().toLowerCase();
        const skillNeedles = (Array.isArray(params.skills) ? params.skills : params.skills ? [params.skills] : [])
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);

        const scored = pool.map((job) => {
          let score = 0;
          const titleLower = job.title.toLowerCase();
          const companyLower = job.company.toLowerCase();
          const jobSkillsLower = (job.skills || []).map((s: string) => s.toLowerCase());

          if (qLower) {
            if (titleLower === qLower) score += 100;
            else if (titleLower.includes(qLower)) score += 60;
            if (jobSkillsLower.some((s: string) => s.includes(qLower))) score += 25;
            if (companyLower.includes(qLower)) score += 15;
          }
          for (const sn of skillNeedles) {
            if (jobSkillsLower.some((s: string) => s === sn || s.includes(sn))) score += 20;
          }
          if (job.featured) score += 5;

          return { job, score };
        });

        scored.sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          const aTime = (a.job.publishedAt || a.job.createdAt).getTime();
          const bTime = (b.job.publishedAt || b.job.createdAt).getTime();
          return bTime - aTime;
        });

        rawJobs = scored.slice(skip, skip + limit).map((s) => s.job);
      }
    } else {
      const [countRes, pageJobs] = await Promise.all([
        db.job.count({ where }),
        db.job.findMany({
          where,
          select: jobSelect,
          orderBy,
          skip,
          take: limit,
        }),
      ]);
      total = countRes;
      rawJobs = pageJobs;
    }

    // Batch resolve saved state and application state for current user
    let savedJobIds = new Set<string>();
    let applicationsMap = new Map<string, ApplicationStatus>();

    if (currentUserId && rawJobs.length > 0) {
      const jobIds = rawJobs.map((j) => j.id);

      const [saved, apps] = await Promise.all([
        db.savedJob.findMany({
          where: {
            userId: currentUserId,
            jobId: { in: jobIds },
          },
          select: { jobId: true },
        }),
        db.jobApplication.findMany({
          where: {
            candidateId: currentUserId,
            jobId: { in: jobIds },
          },
          select: { jobId: true, status: true },
        }),
      ]);

      savedJobIds = new Set(saved.map((s) => s.jobId));
      apps.forEach((a) => applicationsMap.set(a.jobId, a.status as ApplicationStatus));
    }

    // Map to clean JobCardDTOs
    const items: JobCardDTO[] = rawJobs.map((job) => {
      const salaryFormatted = formatSalary(
        job.salaryMin,
        job.salaryMax,
        job.salaryCurrency || 'INR',
        job.salaryPeriod || 'YEAR'
      );

      const appStatus = applicationsMap.get(job.id) || null;

      return {
        id: job.id,
        title: job.title,
        company: job.company,
        companyLogo: job.companyLogo || null,
        location: job.location,
        workMode: job.workMode,
        employmentType: job.employmentType,
        experienceLevel: job.experienceLevel,
        skills: job.skills,
        salary: salaryFormatted
          ? {
              min: job.salaryMin,
              max: job.salaryMax,
              currency: job.salaryCurrency || 'INR',
              period: job.salaryPeriod || 'YEAR',
              formatted: salaryFormatted,
            }
          : null,
        postedAt: (job.publishedAt || job.createdAt).toISOString(),
        isSaved: savedJobIds.has(job.id),
        hasApplied: Boolean(appStatus),
        applicationStatus: appStatus,
        jobVerified: job.jobVerified,
        companyVerified: job.companyVerified,
        featured: job.featured,
        status: job.status,
        isExpired: false,
        expiresAt: job.expiresAt ? job.expiresAt.toISOString() : null,
        source: job.source || 'DIRECT',
        externalId: job.externalId || null,
        applyUrl: job.applyUrl || null,
        careerDirection: job.careerDirection ? CareerDirectionClassifier.toDisplayTitle(job.careerDirection) : null,
        city: job.city || null,
        state: job.state || null,
        country: job.country || null,
        isRemoteIndia: job.isRemoteIndia || false,
        // Phase 3 Gate 2: Taxonomy Persistence Fields
        primaryCategory: job.primaryCategory || null,
        primarySpecialization: job.primarySpecialization || null,
        secondarySpecializations: job.secondarySpecializations || [],
        confidence: job.confidence !== undefined && job.confidence !== null ? job.confidence : null,
        classificationOutcome:
          job.classificationOutcome === 'AUTO_CLASSIFIED' ||
          job.classificationOutcome === 'SUPPRESSED_RETRY' ||
          job.classificationOutcome === 'REJECTED' ||
          job.classificationOutcome === 'NEEDS_HUMAN_REVIEW' ||
          job.classificationOutcome === 'LOW_CONFIDENCE'
            ? job.classificationOutcome
            : null,
      };
    });

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      items,
      total,
      page,
      limit,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }
}
