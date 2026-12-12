import { JobProviderAdapter, RawJobPayload, AdapterFetchMetrics } from '../types';
import { RateLimitInfo, HttpProviderError, parseRetryAfterHeader } from './adapterHttpUtils';

/**
 * Canonical targeted search keywords for all 10 CONTUNITY.COM career directions.
 * Maps 1-to-1 with canonical slugs to avoid overly broad queries.
 */
export const JOBVETTA_CAREER_DIRECTION_KEYWORDS: Record<string, string> = {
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

export interface JobvettaFetchOptions {
  q?: string;
  location?: string;
  days?: number; // 1 to 365, default 60
  limit?: number; // 1 to 25 (free tier max 25)
  offset?: number; // 0 to 100
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface JobvettaQuotaState {
  currentUtcDate: string;
  requestsMadeToday: number;
  maxDailyRequests: number;
  quotaRemaining: number;
}

/**
 * Quota and Concurrency Manager for Jobvetta API.
 * Enforces the free-tier quota of 25 requests per UTC day with configurable safety margin.
 * Prevents concurrent workers from exceeding the allocated request budget.
 */
export class JobvettaQuotaManager {
  private static maxDailyRequests: number = 20; // Default budget leaving a 5-request safety buffer below 25
  private static requestsToday: number = 0;
  private static currentUtcDay: string = new Date().toISOString().slice(0, 10);
  private static isLocked: boolean = false;

  static setMaxDailyRequests(budget: number): void {
    this.maxDailyRequests = Math.max(1, Math.min(25, budget));
  }

  static getMaxDailyRequests(): number {
    return this.maxDailyRequests;
  }

  /**
   * Scheduled batch daily request budget (default 10: 1 request per career direction,
   * reserving the remaining 15 requests below the 25/day hard ceiling for retries/ops).
   */
  static getScheduledDailyBudget(): number {
    const parsed = Number.parseInt(process.env.JOBVETTA_SCHEDULED_DAILY_BUDGET || '', 10);
    const desired = Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
    return Math.min(desired, this.maxDailyRequests);
  }

  static async getPersistentQuotaState(options?: {
    docIdPrefix?: string;
    dbClient?: any;
  }): Promise<JobvettaQuotaState> {
    this.checkAndResetUtcDay();
    const isProd = process.env.NODE_ENV === 'production';
    if (!isProd && (process.env.NODE_ENV === 'test' || process.env.DISABLE_PERSISTENT_QUOTA === 'true') && !options?.dbClient) {
      return this.getQuotaState();
    }

    try {
      const dbClient = options?.dbClient || require('../../../db/client').db;
      const prefix = options?.docIdPrefix || 'jobvetta';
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

  static getQuotaState(): JobvettaQuotaState {
    this.checkAndResetUtcDay();
    return {
      currentUtcDate: this.currentUtcDay,
      requestsMadeToday: this.requestsToday,
      maxDailyRequests: this.maxDailyRequests,
      quotaRemaining: Math.max(0, this.maxDailyRequests - this.requestsToday),
    };
  }

  static canMakeRequest(): boolean {
    this.checkAndResetUtcDay();
    return this.requestsToday < this.maxDailyRequests;
  }

  static recordRequest(): void {
    this.checkAndResetUtcDay();
    this.requestsToday++;
  }

  /**
   * Attempts atomic persistent quota reservation in MongoDB (`provider_quotas` collection)
   * so daily UTC limits survive serverless cold starts. Falls back to in-memory tracking
   * when running offline or without a live database connection.
   */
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
      const prefix = options?.docIdPrefix || 'jobvetta';
      const docId = `${prefix}:${this.currentUtcDay}`;

      // 1. Ensure day document exists without racing on upsert+increment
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

      // 2. Atomic conditional increment (upsert: false prevents E11000 when count >= max)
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
    } catch (err: any) {
      // Production MUST fail closed if quota persistence is unreachable (never bypass via offline fallback)
      if (isProd) {
        return { allowed: false, count: this.requestsToday, max: this.maxDailyRequests, reason: 'PERSISTENCE_UNAVAILABLE_FAIL_CLOSED' };
      }
      // Non-production offline fallback
      this.requestsToday++;
      return { allowed: true, count: this.requestsToday, max: this.maxDailyRequests };
    }
  }

  static acquireLock(): boolean {
    if (this.isLocked) return false;
    this.isLocked = true;
    return true;
  }

  static releaseLock(): void {
    this.isLocked = false;
  }

  static resetForTesting(): void {
    this.requestsToday = 0;
    this.currentUtcDay = new Date().toISOString().slice(0, 10);
    this.maxDailyRequests = 20;
    this.isLocked = false;
  }

  private static checkAndResetUtcDay(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.currentUtcDay) {
      this.currentUtcDay = today;
      this.requestsToday = 0;
    }
  }
}

/**
 * Validates whether an application URL provided by Jobvetta is syntactically valid
 * and uses a secure protocol (HTTPS mandatory in production).
 */
export function isValidJobvettaApplyUrl(
  url?: string | null,
  isProduction: boolean = process.env.NODE_ENV === 'production'
): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (isProduction) {
      if (parsed.protocol !== 'https:') return false;
    } else {
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    }
    return Boolean(parsed.hostname && parsed.hostname.length > 3);
  } catch {
    return false;
  }
}

/**
 * Production-ready Jobvetta API Adapter for CONTUNITY.COM.
 *
 * Implements:
 * 1. Bearer token authentication (`Authorization: Bearer <JOBVETTA_API_KEY>`).
 * 2. Strict daily request budget management (<= 25 requests per UTC day).
 * 3. 401 Unauthorized and 429 Too Many Requests handling with Retry-After support without uncontrolled retries.
 * 4. Deterministic mapping to CONTUNITY.COM RawJobPayload (`source: 'JOBVETTA'`).
 * 5. String-safe job ID preservation (`job_id` -> `externalId`).
 * 6. Application URL handling: never generates synthetic URLs from ID. If not supplied, sets empty string.
 * 7. India geographic and taxonomy compatibility.
 */
export class JobvettaAdapter implements JobProviderAdapter {
  readonly providerId = 'JOBVETTA';
  private lastRateLimitInfo: RateLimitInfo | null = null;
  private lastFetchMetrics: AdapterFetchMetrics | null = null;
  private sleepFn?: (ms: number) => Promise<void>;
  private customFetch?: typeof fetch;

  constructor(options?: {
    sleepFn?: (ms: number) => Promise<void>;
    customFetch?: typeof fetch;
  }) {
    this.sleepFn = options?.sleepFn;
    this.customFetch = options?.customFetch;
  }

  isConfigured(): boolean {
    const key = process.env.JOBVETTA_API_KEY;
    return Boolean(key && key.trim().length > 0);
  }

  getRateLimitInfo(): RateLimitInfo | null {
    return this.lastRateLimitInfo;
  }

  getLastFetchMetrics(): AdapterFetchMetrics | null {
    return this.lastFetchMetrics;
  }

  getQuotaState(): JobvettaQuotaState {
    return JobvettaQuotaManager.getQuotaState();
  }

  /**
   * Deterministically maps a raw Jobvetta payload to CONTUNITY.COM RawJobPayload.
   */
  static mapRawJob(
    item: any,
    boardToken: string,
    referenceNow: Date = new Date()
  ): RawJobPayload {
    const rawId = item.job_id !== undefined && item.job_id !== null ? item.job_id : item.id;
    const externalId = String(rawId || '').trim();

    const title = String(item.title || 'Untitled Position').trim();
    const fallbackCompany = boardToken ? boardToken.replace(/[-_]/g, ' ') : 'Unknown Company';
    const companyName = String(item.company || item.company_name || fallbackCompany).trim();
    const locationRaw = String(item.location || 'India').trim();

    // Determine workplace model
    const workModel = String(item.work_model || item.workplace_type || '').toLowerCase();
    const isExplicitRemote =
      workModel.includes('remote') ||
      item.remote === true ||
      /\b(remote|work from home|wfh)\b/i.test(title);
    const isExplicitHybrid =
      workModel.includes('hybrid') ||
      /\bhybrid\b/i.test(title);

    const workplaceTypeRaw = isExplicitRemote ? 'remote' : isExplicitHybrid ? 'hybrid' : undefined;

    // Publication date normalization: NEVER substitute current date when missing or future-dated
    let postedAt: Date | null = null;
    let isFutureDated = false;
    let originalCreatedStr: string | null = null;

    const rawDate = item.date || item.posted_at || item.created_at || item.created;
    if (rawDate) {
      originalCreatedStr = String(rawDate);
      const parsed = new Date(rawDate);
      if (!isNaN(parsed.getTime())) {
        if (parsed.getTime() > referenceNow.getTime()) {
          isFutureDated = true;
        }
        postedAt = parsed;
      }
    }

    // Application URL handling
    // Check if supplier provided direct URL (url, source_url, apply_url)
    const rawUrl = item.url || item.source_url || item.apply_url || item.job_url || null;
    const hasValidApplyUrl = isValidJobvettaApplyUrl(rawUrl);
    const applyUrl = hasValidApplyUrl && typeof rawUrl === 'string' ? rawUrl.trim() : '';

    const auditRawJson = {
      ...item,
      _pathwayMetadata: {
        source: 'JOBVETTA',
        isFutureDated,
        originalCreated: originalCreatedStr,
        effectivePostedAt: postedAt ? postedAt.toISOString() : null,
        normalizedAt: referenceNow.toISOString(),
        hasValidApplyUrl,
      },
    };

    return {
      externalId,
      source: 'JOBVETTA',
      sourceBoardToken: boardToken,
      companyName,
      title,
      locationRaw,
      workplaceTypeRaw,
      employmentTypeRaw: item.employment_type || item.contract_type || undefined,
      descriptionRaw: String(item.description || item.snippet || ''),
      applyUrl,
      postedAt,
      rawJson: auditRawJson,
    };
  }

  /**
   * Builds the fully qualified, parameter-encoded Jobvetta search URL.
   */
  buildSearchUrl(q: string, options?: JobvettaFetchOptions): string {
    const baseUrl = 'https://api.jobvetta.com/v1/jobs';
    const params = new URLSearchParams();

    params.set('q', q);
    params.set('location', options?.location || 'India');

    const days = options?.days !== undefined ? options.days : 60;
    params.set('days', String(Math.max(1, Math.min(365, days))));

    const limit = options?.limit !== undefined ? options.limit : 25;
    params.set('limit', String(Math.max(1, Math.min(25, limit))));

    const offset = options?.offset !== undefined ? options.offset : 0;
    params.set('offset', String(Math.max(0, Math.min(100, offset))));

    return `${baseUrl}?${params.toString()}`;
  }

  /**
   * Fetches jobs for one of the 10 CONTUNITY.COM career directions.
   */
  async fetchJobsForCareerDirection(
    careerDirectionSlug: string,
    options?: JobvettaFetchOptions
  ): Promise<RawJobPayload[]> {
    if (!this.isConfigured()) {
      return [];
    }

    const keyword = JOBVETTA_CAREER_DIRECTION_KEYWORDS[careerDirectionSlug];
    if (!keyword) {
      throw new Error(
        `[JobvettaAdapter] Unsupported CONTUNITY.COM career direction: "${careerDirectionSlug}". Must be one of: ${Object.keys(
          JOBVETTA_CAREER_DIRECTION_KEYWORDS
        ).join(', ')}`
      );
    }

    const url = this.buildSearchUrl(keyword, options);
    return this.executeSearch(url, careerDirectionSlug, keyword, options);
  }

  /**
   * Fetches jobs for a specific company or employer keyword.
   */
  async fetchJobsForEmployer(
    boardToken: string,
    companyName: string,
    options?: JobvettaFetchOptions
  ): Promise<RawJobPayload[]> {
    if (!this.isConfigured()) {
      return [];
    }

    const query = companyName || boardToken;
    const url = this.buildSearchUrl(query, options);
    return this.executeSearch(url, boardToken, companyName, options);
  }

  /**
   * Executes HTTP search request against Jobvetta API with quota safety and error handling.
   */
  private async executeSearch(
    url: string,
    boardToken: string,
    queryLabel: string,
    options?: JobvettaFetchOptions
  ): Promise<RawJobPayload[]> {
    // 1. Quota Check before sending request
    if (!JobvettaQuotaManager.canMakeRequest()) {
      const state = JobvettaQuotaManager.getQuotaState();
      throw new HttpProviderError(
        `[JobvettaAdapter] Daily UTC request budget reached (${state.requestsMadeToday}/${state.maxDailyRequests}). Requests halted until next UTC day to protect quota.`,
        429,
        'Daily Quota Reached'
      );
    }

    // 2. Concurrency Lock check
    if (!JobvettaQuotaManager.acquireLock()) {
      throw new Error('[JobvettaAdapter] A Jobvetta fetch is already in progress. Concurrent requests blocked to preserve quota.');
    }

    const apiKey = process.env.JOBVETTA_API_KEY!;
    const timeoutMs = options?.timeoutMs || 10000;
    const fetchFn = this.customFetch || globalThis.fetch;

    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      const slot = await JobvettaQuotaManager.tryAcquirePersistentSlot();
      if (!slot.allowed) {
        JobvettaQuotaManager.releaseLock();
        throw new HttpProviderError(
          `[JobvettaAdapter] Daily UTC request budget reached (${slot.count}/${slot.max}). Requests halted until next UTC day to protect quota.`,
          429,
          'Daily Quota Reached'
        );
      }

      response = await fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
          'User-Agent': 'CONTUNITY.COM-Jobvetta-Adapter/1.0',
        },
        signal: options?.signal || controller.signal,
      });
    } catch (err: any) {
      clearTimeout(timeoutTimer);
      JobvettaQuotaManager.releaseLock();
      this.lastFetchMetrics = {
        pagesFetched: 0,
        paginationCompleted: false,
        paginationFailed: true,
        failureReason: err.message,
        retryCount: 0,
        rateLimitEvents: 0,
      };
      if (err.name === 'AbortError') {
        throw new Error(`[JobvettaAdapter] Request timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timeoutTimer);
      JobvettaQuotaManager.releaseLock();
    }

    // 3. Rate Limit Header Extraction
    this.extractRateLimitHeaders(response);

    // 4. Handle HTTP Status
    if (!response.ok) {
      const status = response.status;
      const statusText = response.statusText;

      if (status === 401) {
        throw new HttpProviderError(
          '[JobvettaAdapter] Jobvetta API authentication failed: Invalid or missing JOBVETTA_API_KEY',
          401,
          statusText
        );
      }

      if (status === 429) {
        const retryAfter = this.lastRateLimitInfo?.retryAfterSeconds;
        throw new HttpProviderError(
          `[JobvettaAdapter] Rate limit or daily quota reached (HTTP 429).${retryAfter ? ` Retry-After: ${retryAfter}s.` : ''}`,
          429,
          statusText,
          this.lastRateLimitInfo || undefined
        );
      }

      if (status === 403) {
        throw new HttpProviderError(
          `[JobvettaAdapter] Access forbidden (HTTP 403). Check account tier or permissions.`,
          403,
          statusText
        );
      }

      throw new HttpProviderError(
        `[JobvettaAdapter] Jobvetta API error: HTTP ${status} ${statusText}`,
        status,
        statusText
      );
    }

    // 5. Parse Data & Map Jobs
    let data: any;
    try {
      data = await response.json();
    } catch (err: any) {
      throw new Error(`[JobvettaAdapter] Failed to parse JSON response: ${err.message}`);
    }

    const items = Array.isArray(data?.jobs) ? data.jobs : Array.isArray(data) ? data : [];
    const now = new Date();
    const mapped = items.map((j: any) => JobvettaAdapter.mapRawJob(j, boardToken, now));

    this.lastFetchMetrics = {
      pagesFetched: 1,
      paginationCompleted: true,
      paginationFailed: false,
      retryCount: 0,
      rateLimitEvents: 0,
    };

    return mapped;
  }

  /**
   * Extracts rate limit and retry headers from response.
   */
  private extractRateLimitHeaders(res: Response): void {
    const limitHeader = res.headers.get('x-ratelimit-limit') || res.headers.get('ratelimit-limit');
    const remainingHeader = res.headers.get('x-ratelimit-remaining') || res.headers.get('ratelimit-remaining');
    const resetHeader = res.headers.get('x-ratelimit-reset') || res.headers.get('ratelimit-reset');
    const retryAfterHeader = res.headers.get('retry-after');

    const limit = limitHeader ? parseInt(limitHeader, 10) : undefined;
    const remaining = remainingHeader ? parseInt(remainingHeader, 10) : undefined;
    const reset = resetHeader ? parseInt(resetHeader, 10) : undefined;
    const retryAfterSeconds = parseRetryAfterHeader(retryAfterHeader);

    this.lastRateLimitInfo = {
      limit: isNaN(limit!) ? undefined : limit,
      remaining: isNaN(remaining!) ? undefined : remaining,
      reset: isNaN(reset!) ? undefined : reset,
      retryAfterSeconds,
      recordedAt: new Date(),
    };
  }
}
