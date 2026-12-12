import { JobProviderAdapter, RawJobPayload, AdapterFetchMetrics } from '../types';
import { fetchWithRetry, RateLimitInfo, HttpProviderError } from './adapterHttpUtils';

/**
 * Canonical targeted search keywords for all 10 CONTUNITY.COM career directions.
 * Avoids overly broad queries that pull unrelated non-technical or generic business listings.
 */
export const ADZUNA_CAREER_DIRECTION_KEYWORDS: Record<string, string> = {
  'cloud-engineer': 'Cloud Engineer',
  'devops-engineer': 'DevOps Engineer',
  'site-reliability-engineer': 'Site Reliability Engineer',
  'virtualization-engineer': 'Virtualization Engineer',
  'server-engineer': 'Server Engineer',
  'network-security-engineer': 'Network Security Engineer',
  'backup-storage-engineer': 'Storage Engineer',
  'it-infrastructure-engineer': 'IT Infrastructure Engineer',
  'microsoft-administrator': 'Microsoft Administrator',
  'it-service-management': 'IT Service Management',
};

/**
 * Broad technology & software search catalog for Adzuna India.
 * Preserves the 10 legacy directions above while expanding across all 15 technology categories.
 */
export const ADZUNA_BROAD_TECH_KEYWORDS: Record<string, string> = {
  // Software Engineering
  'frontend-developer': 'Frontend Developer',
  'react-developer': 'React Developer',
  'angular-developer': 'Angular Developer',
  'backend-developer': 'Backend Developer',
  'nodejs-developer': 'Node.js Developer',
  'java-developer': 'Java Developer',
  'python-developer': 'Python Developer',
  'full-stack-developer': 'Full Stack Developer',
  'mobile-application-developer': 'Mobile Application Developer',
  'software-engineer': 'Software Engineer',
  // AI & Machine Learning
  'ai-engineer': 'AI Engineer',
  'machine-learning-engineer': 'Machine Learning Engineer',
  'generative-ai-engineer': 'Generative AI Engineer',
  'llm-engineer': 'LLM Engineer',
  'nlp-engineer': 'NLP Engineer',
  'computer-vision-engineer': 'Computer Vision Engineer',
  // Data
  'data-engineer': 'Data Engineer',
  'data-scientist': 'Data Scientist',
  'data-analyst': 'Data Analyst',
  'analytics-engineer': 'Analytics Engineer',
  'big-data-engineer': 'Big Data Engineer',
  'business-intelligence-developer': 'Business Intelligence Developer',
  // Cybersecurity
  'cybersecurity-analyst': 'Cybersecurity Analyst',
  'security-engineer': 'Security Engineer',
  'soc-analyst': 'SOC Analyst',
  'application-security-engineer': 'Application Security Engineer',
  'penetration-testing-engineer': 'Penetration Testing Engineer',
  'iam-engineer': 'IAM Engineer',
  // QA & Testing
  'qa-engineer': 'QA Engineer',
  'automation-test-engineer': 'Automation Test Engineer',
  'sdet': 'SDET',
  'performance-test-engineer': 'Performance Test Engineer',
  // Cloud & Infrastructure additions
  'platform-engineer': 'Platform Engineer',
  'kubernetes-engineer': 'Kubernetes Engineer',
  'database-administrator': 'Database Administrator',
  'network-engineer': 'Network Engineer',
  // Enterprise & Emerging Technologies
  'sap-technical-consultant': 'SAP Technical Consultant',
  'salesforce-developer': 'Salesforce Developer',
  'erp-developer': 'ERP Developer',
  'blockchain-developer': 'Blockchain Developer',
  'iot-engineer': 'IoT Engineer',
  'robotics-software-engineer': 'Robotics Software Engineer',
  'solutions-architect': 'Solutions Architect',
  'technical-product-manager': 'Technical Product Manager',
};

export const ALL_ADZUNA_SEARCH_KEYWORDS: Record<string, string> = {
  ...ADZUNA_CAREER_DIRECTION_KEYWORDS,
  ...ADZUNA_BROAD_TECH_KEYWORDS,
};

export interface AdzunaQuotaState {
  currentUtcDate: string;
  requestsMadeToday: number;
  maxDailyRequests: number;
  quotaRemaining: number;
}

/**
 * Quota Manager for Adzuna API.
 * Tracks daily UTC request usage persistently in MongoDB (`provider_quotas`)
 * with configurable daily budget (`ADZUNA_DAILY_BUDGET`, default 40).
 */
export class AdzunaQuotaManager {
  private static maxDailyRequests: number = (() => {
    const parsed = Number.parseInt(process.env.ADZUNA_DAILY_BUDGET || '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 40;
  })();
  private static requestsToday: number = 0;
  private static currentUtcDay: string = new Date().toISOString().slice(0, 10);

  static setMaxDailyRequests(budget: number): void {
    this.maxDailyRequests = Math.max(1, Math.floor(budget));
  }

  static getMaxDailyRequests(): number {
    return this.maxDailyRequests;
  }

  private static checkAndResetUtcDay(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.currentUtcDay) {
      this.currentUtcDay = today;
      this.requestsToday = 0;
    }
  }

  static getQuotaState(): AdzunaQuotaState {
    this.checkAndResetUtcDay();
    return {
      currentUtcDate: this.currentUtcDay,
      requestsMadeToday: this.requestsToday,
      maxDailyRequests: this.maxDailyRequests,
      quotaRemaining: Math.max(0, this.maxDailyRequests - this.requestsToday),
    };
  }

  static async getPersistentQuotaState(options?: {
    docIdPrefix?: string;
    dbClient?: any;
  }): Promise<AdzunaQuotaState> {
    this.checkAndResetUtcDay();
    const isProd = process.env.NODE_ENV === 'production';
    if (!isProd && (process.env.NODE_ENV === 'test' || process.env.DISABLE_PERSISTENT_QUOTA === 'true') && !options?.dbClient) {
      return this.getQuotaState();
    }

    try {
      const dbClient = options?.dbClient || require('../../../db/client').db;
      const prefix = options?.docIdPrefix || 'adzuna';
      const docId = `${prefix}:${this.currentUtcDay}`;
      const res: any = await dbClient.$runCommandRaw({
        find: 'provider_quotas',
        filter: { _id: docId },
        limit: 1,
        maxTimeMS: 2000,
      });
      const doc = res?.cursor?.firstBatch?.[0];
      const count = doc ? Number(doc.count || 0) : 0;
      this.requestsToday = Math.max(this.requestsToday, count);
      return {
        currentUtcDate: this.currentUtcDay,
        requestsMadeToday: count,
        maxDailyRequests: this.maxDailyRequests,
        quotaRemaining: Math.max(0, this.maxDailyRequests - count),
      };
    } catch {
      if (isProd) {
        return {
          currentUtcDate: this.currentUtcDay,
          requestsMadeToday: this.maxDailyRequests,
          maxDailyRequests: this.maxDailyRequests,
          quotaRemaining: 0,
        };
      }
      return this.getQuotaState();
    }
  }

  static async tryAcquirePersistentSlot(options?: {
    docIdPrefix?: string;
    dbClient?: any;
  }): Promise<{ allowed: boolean; count: number; max: number; reason?: string }> {
    this.checkAndResetUtcDay();
    if (this.requestsToday >= this.maxDailyRequests) {
      return { allowed: false, count: this.requestsToday, max: this.maxDailyRequests, reason: 'IN_MEMORY_LIMIT' };
    }

    const isProd = process.env.NODE_ENV === 'production';
    if (!isProd && (process.env.NODE_ENV === 'test' || process.env.DISABLE_PERSISTENT_QUOTA === 'true') && !options?.dbClient) {
      this.requestsToday++;
      return { allowed: true, count: this.requestsToday, max: this.maxDailyRequests };
    }

    try {
      const dbClient = options?.dbClient || require('../../../db/client').db;
      const prefix = options?.docIdPrefix || 'adzuna';
      const docId = `${prefix}:${this.currentUtcDay}`;

      try {
        await dbClient.$runCommandRaw({
          update: 'provider_quotas',
          updates: [
            {
              q: { _id: docId },
              u: { $setOnInsert: { count: 0, utcDate: this.currentUtcDay, max: this.maxDailyRequests } },
              upsert: true,
            },
          ],
          maxTimeMS: 2000,
        });
      } catch (initErr: any) {
        if (!(initErr?.code === 'P2010' && String(initErr?.message || '').includes('11000'))) {
          throw initErr;
        }
      }

      const res: any = await dbClient.$runCommandRaw({
        findAndModify: 'provider_quotas',
        query: { _id: docId, count: { $lt: this.maxDailyRequests } },
        update: { $inc: { count: 1 } },
        upsert: false,
        new: true,
        maxTimeMS: 2000,
      });

      if (!res?.value) {
        this.requestsToday = this.maxDailyRequests;
        return { allowed: false, count: this.maxDailyRequests, max: this.maxDailyRequests, reason: 'DB_QUOTA_EXHAUSTED' };
      }

      const newCount = Number(res.value.count);
      this.requestsToday = Math.max(this.requestsToday, newCount);
      return { allowed: newCount <= this.maxDailyRequests, count: newCount, max: this.maxDailyRequests };
    } catch {
      if (isProd) {
        return { allowed: false, count: this.requestsToday, max: this.maxDailyRequests, reason: 'PERSISTENCE_UNAVAILABLE_FAIL_CLOSED' };
      }
      this.requestsToday++;
      return { allowed: true, count: this.requestsToday, max: this.maxDailyRequests };
    }
  }

  static resetForTesting(): void {
    this.requestsToday = 0;
    this.currentUtcDay = new Date().toISOString().slice(0, 10);
    const parsed = Number.parseInt(process.env.ADZUNA_DAILY_BUDGET || '', 10);
    this.maxDailyRequests = Number.isFinite(parsed) && parsed > 0 ? parsed : 40;
  }

  /**
   * Pure quota-aware round-robin selector:
   * - Reserves `reserveForRetries` calls from remaining daily quota.
   * - Orders targets by oldest `lastFetchedAt` (never fetched first), then priority weight.
   */
  static selectRotatedTargets(
    targetSlugs: string[],
    quotaRemaining: number,
    historyBySlug: Record<string, { lastFetchedAt?: string | null; priorityWeight?: number }>,
    options: { maxPerRun?: number; reserveForRetries?: number } = {}
  ): string[] {
    const reserve = Math.max(0, options.reserveForRetries ?? 4);
    const available = Math.max(0, quotaRemaining - reserve);
    const cap = options.maxPerRun !== undefined ? Math.min(available, Math.max(0, options.maxPerRun)) : available;
    if (cap <= 0 || targetSlugs.length === 0) return [];

    const sorted = [...targetSlugs].sort((a, b) => {
      const ha = historyBySlug[a];
      const hb = historyBySlug[b];
      const ta = ha?.lastFetchedAt ? new Date(ha.lastFetchedAt).getTime() : 0;
      const tb = hb?.lastFetchedAt ? new Date(hb.lastFetchedAt).getTime() : 0;
      if (ta !== tb) return ta - tb; // Least recently fetched first
      const wa = ha?.priorityWeight ?? 1;
      const wb = hb?.priorityWeight ?? 1;
      if (wb !== wa) return wb - wa;
      return a.localeCompare(b);
    });

    return sorted.slice(0, cap);
  }

  /**
   * Load persistent per-category fetch history from `adzuna_category_history`.
   */
  static async getCategoryFetchHistory(): Promise<Record<string, { lastFetchedAt?: string | null }>> {
    try {
      const { db: dbClient } = require('../../../db/client');
      const res: any = await dbClient.$runCommandRaw({
        find: 'adzuna_category_history',
        filter: {},
        maxTimeMS: 3000,
      });
      const docs: any[] = res?.cursor?.firstBatch || [];
      const map: Record<string, { lastFetchedAt?: string | null }> = {};
      for (const d of docs) {
        if (d?._id) map[String(d._id)] = { lastFetchedAt: d.lastFetchedAt || null };
      }
      return map;
    } catch {
      return {};
    }
  }

  /**
   * Record a category fetch timestamp for fair round-robin rotation.
   */
  static async recordCategoryFetch(slug: string, fetchedCount: number): Promise<void> {
    try {
      const { db: dbClient } = require('../../../db/client');
      const nowIso = new Date().toISOString();
      await dbClient.$runCommandRaw({
        findAndModify: 'adzuna_category_history',
        query: { _id: slug },
        update: {
          $set: {
            slug,
            lastFetchedAt: nowIso,
            lastFetchedCount: fetchedCount,
            updatedAt: nowIso,
          },
          $inc: { totalRuns: 1 },
        },
        upsert: true,
        new: true,
        maxTimeMS: 3000,
      });
    } catch {
      // Non-blocking history persistence
    }
  }
}

export interface AdzunaFetchOptions {
  page?: number;
  resultsPerPage?: number;
  maxDaysOld?: number;
  sortBy?: 'date' | 'relevance' | 'salary';
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface AdzunaFreshnessResult {
  isFresh: boolean;
  ageDays?: number;
  reason?: 'EXCEEDS_25_DAY_LIMIT' | 'INVALID_PUBLICATION_DATE' | 'FUTURE_DATED_REJECTED';
}

/**
 * Validates whether an Adzuna job meets the 25-day freshness policy.
 *
 * Rules:
 * - Age is calculated strictly using the original publication date (created / publishedAt).
 * - Never uses lastSyncedAt or synchronization timestamp to evaluate age.
 * - Eligible: age is between 0 and 25 days inclusive (0 <= age <= 25).
 * - Excluded (EXCEEDS_25_DAY_LIMIT): age > 25 days.
 * - Excluded (INVALID_PUBLICATION_DATE): missing, null, or unparseable publication date.
 * - Excluded (FUTURE_DATED_REJECTED): publication date is in the future relative to referenceNow.
 */
export function validateAdzunaFreshness(
  postedAt: Date | string | null | undefined,
  referenceNow: Date = new Date()
): AdzunaFreshnessResult {
  if (!postedAt) {
    return { isFresh: false, reason: 'INVALID_PUBLICATION_DATE' };
  }

  const parsed = postedAt instanceof Date ? postedAt : new Date(postedAt);
  if (isNaN(parsed.getTime())) {
    return { isFresh: false, reason: 'INVALID_PUBLICATION_DATE' };
  }

  const nowMs = referenceNow.getTime();
  const postedMs = parsed.getTime();

  // Reject future-dated postings
  if (postedMs > nowMs) {
    return { isFresh: false, reason: 'FUTURE_DATED_REJECTED' };
  }

  const diffMs = nowMs - postedMs;
  const ageDays = diffMs / (1000 * 60 * 60 * 24);

  // Policy: 0 to 25 days inclusive
  if (ageDays > 25) {
    return { isFresh: false, ageDays, reason: 'EXCEEDS_25_DAY_LIMIT' };
  }

  return { isFresh: true, ageDays };
}

/**
 * Validates whether an Adzuna apply/redirect URL is syntactically valid,
 * uses a secure protocol (HTTPS is strictly mandatory in production; HTTP allowed only in dev/test),
 * and points to an authorized Adzuna domain destination.
 */
export function isValidAdzunaApplyUrl(
  url?: string | null,
  isProduction: boolean = process.env.NODE_ENV === 'production'
): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (isProduction) {
      // In production, HTTPS is strictly mandatory
      if (parsed.protocol !== 'https:') {
        return false;
      }
    } else {
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return false;
      }
    }
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === 'adzuna.in' ||
      hostname.endsWith('.adzuna.in') ||
      hostname === 'adzuna.com' ||
      hostname.endsWith('.adzuna.com')
    );
  } catch {
    return false;
  }
}

/**
 * Production-ready Adzuna India API Adapter for CONTUNITY.COM.
 *
 * Implements:
 * 1. Targeted keyword searches across all 10 CONTUNITY.COM career directions.
 * 2. Standardized query defaults: where=India, max_days_old=60, sort_by=date.
 * 3. Strict India geographic preservation: separates physical cities/states from remote jobs.
 * 4. Country-level "India" listings are NEVER automatically classified as remote.
 * 5. Full preservation of original Adzuna IDs, timestamps, company names, and redirect URLs.
 * 6. Shared HTTP resilience: handles rate limits, backoff, and 429 Retry-After headers.
 * 7. Secure server-side credential isolation (ADZUNA_APP_ID & ADZUNA_APP_KEY).
 */
export class AdzunaAdapter implements JobProviderAdapter {
  readonly providerId = 'ADZUNA';
  private lastRateLimitInfo: RateLimitInfo | null = null;
  private lastFetchMetrics: AdapterFetchMetrics | null = null;
  private sleepFn?: (ms: number) => Promise<void>;

  constructor(options?: { sleepFn?: (ms: number) => Promise<void> }) {
    this.sleepFn = options?.sleepFn;
  }

  isConfigured(): boolean {
    const appId = process.env.ADZUNA_APP_ID;
    const appKey = process.env.ADZUNA_APP_KEY;
    return Boolean(appId && appKey && appId.trim().length > 0 && appKey.trim().length > 0);
  }

  getRateLimitInfo(): RateLimitInfo | null {
    return this.lastRateLimitInfo;
  }

  getLastFetchMetrics(): AdapterFetchMetrics | null {
    return this.lastFetchMetrics;
  }

  /**
   * Deterministically maps a raw Adzuna job payload to CONTUNITY.COM RawJobPayload.
   *
   * Business Rules & Timestamp Normalization Policy:
   * 1. Preserves original Adzuna integer ID as string externalId.
   * 2. Preserves original company display name.
   * 3. Collects structured location: includes display_name and area hierarchy.
   * 4. Enforces invariant: Country-level "India" is NEVER defaulted to remote.
   *    Remote is ONLY asserted if title, description, or contract explicitly flags remote.
   * 5. Timestamp Normalization & Freshness Guardrails (25-Day Policy):
   *    - The raw provider timestamp is ALWAYS preserved verbatim in `rawJson.created` and `postedAt`.
   *    - If the parsed timestamp is ahead of current time (`parsed > referenceNow`),
   *      the job is flagged as `isFutureDated: true` in `rawJson` and rejected by freshness validation.
   *    - Candidate search strictly excludes future-dated jobs (`publishedAt <= now`).
   *    - Jobs with age > 25 days are marked `EXCEEDS_25_DAY_LIMIT` and excluded.
   *    - `lastSyncedAt` is managed independently during sync runs, keeping sync
   *      time strictly separate from publication time.
   * 6. Preserves official Adzuna click-out redirect URL (`redirect_url`).
   */
  static mapRawJob(
    item: any,
    boardToken: string,
    fallbackCompany: string = 'Unknown',
    referenceNow: Date = new Date()
  ): RawJobPayload {
    const displayName = (item.location?.display_name || '').trim();
    const areaHierarchy = Array.isArray(item.location?.area)
      ? item.location.area.filter(Boolean).join(', ')
      : '';
    const combinedLocation = [displayName, areaHierarchy].filter(Boolean).join(' | ') || displayName || 'India';

    const title = String(item.title || '').trim();
    const description = typeof item.description === 'string' ? item.description : '';
    const contractTime = String(item.contract_time || '').toLowerCase();
    const contractType = String(item.contract_type || '').toLowerCase();

    // Explicit remote detection (do not infer from bare country "India")
    const isExplicitRemote =
      title.toLowerCase().includes('remote') ||
      description.toLowerCase().includes('remote') ||
      contractTime === 'remote' ||
      contractType === 'remote';

    // Parse and normalize publication timestamp
    let postedAt: Date | null = null;
    let isFutureDated = false;
    let originalCreatedStr: string | null = null;

    if (item.created) {
      originalCreatedStr = String(item.created);
      const parsed = new Date(item.created);
      if (!isNaN(parsed.getTime())) {
        postedAt = parsed;
        if (parsed.getTime() > referenceNow.getTime()) {
          isFutureDated = true;
        }
      }
    }

    // Evaluate 25-day freshness policy defensively
    const freshness = validateAdzunaFreshness(postedAt, referenceNow);

    // Validate Adzuna redirect_url: must be a valid HTTPS URL to an allowed Adzuna destination.
    // Preserves query parameters and tracking tokens verbatim without reconstruction or truncation.
    const rawRedirectUrl = typeof item.redirect_url === 'string' ? item.redirect_url.trim() : '';
    const hasValidRedirectUrl = isValidAdzunaApplyUrl(rawRedirectUrl);
    const applyUrl = hasValidRedirectUrl ? rawRedirectUrl : '';

    // Clone item for rawJson and inject normalization audit metadata
    const auditRawJson = {
      ...item,
      _pathwayMetadata: {
        isFutureDated,
        originalCreated: originalCreatedStr,
        effectivePostedAt: postedAt ? postedAt.toISOString() : null,
        normalizedAt: referenceNow.toISOString(),
        hasValidRedirectUrl,
        freshness,
      },
    };

    return {
      externalId: String(item.id),
      source: 'ADZUNA',
      sourceBoardToken: boardToken,
      companyName: String(item.company?.display_name || fallbackCompany).trim(),
      title,
      locationRaw: combinedLocation,
      workplaceTypeRaw: isExplicitRemote ? 'remote' : undefined,
      employmentTypeRaw: item.contract_time || item.contract_type || undefined,
      descriptionRaw: description,
      applyUrl,
      postedAt,
      rawJson: auditRawJson,
    };
  }

  /**
   * Builds the fully qualified, parameter-encoded Adzuna search URL.
   */
  private buildSearchUrl(what: string, options?: AdzunaFetchOptions): string {
    const appId = process.env.ADZUNA_APP_ID!;
    const appKey = process.env.ADZUNA_APP_KEY!;
    const page = Math.max(1, options?.page || 1);
    const resultsPerPage = Math.min(50, Math.max(1, options?.resultsPerPage || 50));
    const maxDaysOld = options?.maxDaysOld !== undefined ? options?.maxDaysOld : 25;
    const sortBy = options?.sortBy || 'date';

    const params = new URLSearchParams({
      app_id: appId,
      app_key: appKey,
      what,
      where: 'India',
      results_per_page: String(resultsPerPage),
      max_days_old: String(maxDaysOld),
      sort_by: sortBy,
      'content-type': 'application/json',
    });

    return `https://api.adzuna.com/v1/api/jobs/in/search/${page}?${params.toString()}`;
  }

  /**
   * Fetches jobs for a specific company or employer keyword.
   * Satisfies the JobProviderAdapter interface.
   */
  async fetchJobsForEmployer(
    boardToken: string,
    companyName: string,
    options?: AdzunaFetchOptions
  ): Promise<RawJobPayload[]> {
    if (!this.isConfigured()) {
      return [];
    }

    const query = companyName || boardToken;
    const url = this.buildSearchUrl(query, options);

    return this.executeSearch(url, boardToken, companyName, options);
  }

  /**
   * Fetches jobs for one of the 10 CONTUNITY.COM career directions using targeted keywords.
   */
  async fetchJobsForCareerDirection(
    careerDirectionSlug: string,
    options?: AdzunaFetchOptions
  ): Promise<RawJobPayload[]> {
    if (!this.isConfigured()) {
      return [];
    }

    const targetedKeyword = ALL_ADZUNA_SEARCH_KEYWORDS[careerDirectionSlug];
    if (!targetedKeyword) {
      throw new Error(`Unsupported CONTUNITY.COM career direction: "${careerDirectionSlug}"`);
    }

    const url = this.buildSearchUrl(targetedKeyword, options);
    return this.executeSearch(url, careerDirectionSlug, targetedKeyword, options);
  }

  /**
   * Executes the HTTP request through fetchWithRetry with rate-limit tracking and error isolation.
   */
  private async executeSearch(
    url: string,
    boardToken: string,
    contextName: string,
    options?: AdzunaFetchOptions
  ): Promise<RawJobPayload[]> {
    let rateLimitEvents = 0;

    try {
      const { data, attempts, rateLimitInfo } = await fetchWithRetry<any>(url, {
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'CONTUNITY.COM-JobAggregator/1.0 (+https://contunity.com)',
        },
        sleepFn: this.sleepFn,
        signal: options?.signal,
        timeoutMs: options?.timeoutMs || 30000,
        beforeAttempt: async () => {
          const slot = await AdzunaQuotaManager.tryAcquirePersistentSlot();
          if (!slot.allowed) {
            throw new HttpProviderError(
              `[AdzunaAdapter] Daily UTC request budget reached (${slot.count}/${slot.max}). Requests halted until next UTC day.`,
              429,
              'Daily Quota Reached'
            );
          }
        },
        onRateLimit: (info) => {
          this.lastRateLimitInfo = info;
          rateLimitEvents++;
        },
      });

      this.lastFetchMetrics = {
        pagesFetched: 1,
        paginationCompleted: true,
        paginationFailed: false,
        retryCount: Math.max(0, attempts - 1),
        rateLimitEvents,
        lastRateLimitReset: rateLimitInfo?.reset,
      };

      const results = Array.isArray(data?.results) ? data.results : [];
      return results.map((item: any) => AdzunaAdapter.mapRawJob(item, boardToken, contextName));
    } catch (err: any) {
      this.lastFetchMetrics = {
        pagesFetched: 0,
        paginationCompleted: false,
        paginationFailed: true,
        failureReason: err?.message || String(err),
        retryCount: 0,
        rateLimitEvents,
      };

      if (err instanceof HttpProviderError) {
        throw err;
      }

      console.error(`[AdzunaAdapter] Search execution failed for "${contextName}":`, err.message);
      throw err;
    }
  }
}
