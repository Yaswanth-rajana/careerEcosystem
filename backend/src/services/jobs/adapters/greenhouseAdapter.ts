import { JobProviderAdapter, RawJobPayload, AdapterFetchMetrics } from '../types';
import { fetchWithRetry, RateLimitInfo, HttpProviderError } from './adapterHttpUtils';

export class GreenhouseAdapter implements JobProviderAdapter {
  readonly providerId = 'GREENHOUSE';
  private lastRateLimitInfo: RateLimitInfo | null = null;
  private lastFetchMetrics: AdapterFetchMetrics | null = null;
  private sleepFn?: (ms: number) => Promise<void>;

  constructor(options?: { sleepFn?: (ms: number) => Promise<void> }) {
    this.sleepFn = options?.sleepFn;
  }

  isConfigured(): boolean {
    return true; // Public API, no API key needed
  }

  getRateLimitInfo(): RateLimitInfo | null {
    return this.lastRateLimitInfo;
  }

  getLastFetchMetrics(): AdapterFetchMetrics | null {
    return this.lastFetchMetrics;
  }

  /**
   * Deterministically maps a raw Greenhouse job fixture/object to RawJobPayload.
   *
   * Timestamp Rules:
   * 1. Verified original publication/creation fields:
   *    Checks `first_published`, `first_published_at`, `created_at`, or `published_at`.
   * 2. NEVER use `updated_at` as the original publication timestamp.
   *    `updated_at` reflects feed edits or refresh timestamps, not job creation.
   * 3. If no verified publication field exists, `postedAt` is strictly `null`.
   *    The Job schema allows `publishedAt` to be null/missing.
   * 4. `updated_at` is preserved in `rawJson` for provenance and auditing.
   * 5. `lastSyncedAt` is managed separately during ingestion sync.
   */
  static mapRawJob(j: any, boardToken: string, companyName: string): RawJobPayload {
    // Collect comprehensive location hints from primary location and offices
    const officeLocations = Array.isArray(j.offices)
      ? j.offices.map((o: any) => o.location || o.name).filter(Boolean).join(', ')
      : '';
    const primaryLocation = j.location?.name || '';
    const combinedLocation = [primaryLocation, officeLocations].filter(Boolean).join(' | ');

    // Check ONLY verified original publication/creation timestamps
    const rawPublication = j.first_published || j.first_published_at || j.created_at || j.published_at;
    let postedAt: Date | null = null;
    if (rawPublication) {
      const parsed = new Date(rawPublication);
      if (!isNaN(parsed.getTime())) {
        postedAt = parsed;
      }
    }

    return {
      externalId: String(j.id),
      source: 'GREENHOUSE',
      sourceBoardToken: boardToken,
      companyName,
      title: String(j.title || '').trim(),
      locationRaw: combinedLocation || primaryLocation || 'India',
      workplaceTypeRaw: combinedLocation.toLowerCase().includes('remote') ? 'remote' : undefined,
      employmentTypeRaw: j.employment_type || undefined,
      descriptionRaw: typeof j.content === 'string' ? j.content : '',
      applyUrl: j.absolute_url || `https://boards.greenhouse.io/${boardToken}/jobs/${j.id}`,
      postedAt,
      rawJson: j,
    };
  }

  async fetchJobsForEmployer(
    boardToken: string,
    companyName: string,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<RawJobPayload[]> {
    const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`;

    let rateLimitEvents = 0;
    try {
      const { data, attempts, rateLimitInfo } = await fetchWithRetry<any>(url, {
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'CONTUNITY.COM-JobAggregator/1.0 (+https://contunity.com)',
        },
        sleepFn: this.sleepFn,
        signal: options?.signal,
        timeoutMs: options?.timeoutMs,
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
        rateLimitEvents: rateLimitEvents || (rateLimitInfo ? 1 : 0),
        lastRateLimitReset: rateLimitInfo?.reset,
      };

      const rawJobs = Array.isArray(data?.jobs) ? data.jobs : [];
      return rawJobs.map((j: any) => GreenhouseAdapter.mapRawJob(j, boardToken, companyName));
    } catch (error: any) {
      this.lastFetchMetrics = {
        pagesFetched: 0,
        paginationCompleted: false,
        paginationFailed: false,
        failureReason: error.message,
        retryCount: 0,
        rateLimitEvents: error.isRateLimit ? 1 : rateLimitEvents,
        lastRateLimitReset: error.rateLimitInfo?.reset,
      };

      if (error instanceof HttpProviderError && error.statusCode === 404) {
        throw new Error(`Greenhouse board "${boardToken}" for ${companyName} returned HTTP 404 Not Found. Board may be private or token is invalid.`);
      }
      console.error(`[GreenhouseAdapter] Failed to fetch board "${boardToken}" for ${companyName}:`, error.message);
      throw error;
    }
  }
}
