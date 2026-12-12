import { JobProviderAdapter, RawJobPayload, AdapterFetchMetrics } from '../types';
import { fetchWithRetry, RateLimitInfo, HttpProviderError } from './adapterHttpUtils';

export class LeverAdapter implements JobProviderAdapter {
  readonly providerId = 'LEVER';

  static readonly DEFAULT_PAGE_SIZE = 100;
  static readonly DEFAULT_MAX_PAGES = 10; // Up to 1,000 postings ceiling
  static readonly DEFAULT_MAX_POSTINGS = 1000;

  private lastRateLimitInfo: RateLimitInfo | null = null;
  private lastFetchMetrics: AdapterFetchMetrics | null = null;
  private sleepFn?: (ms: number) => Promise<void>;
  private pageSize: number;
  private maxPages: number;
  private maxPostings: number;

  constructor(options?: {
    pageSize?: number;
    maxPages?: number;
    maxPostings?: number;
    sleepFn?: (ms: number) => Promise<void>;
  }) {
    this.pageSize = options?.pageSize ?? LeverAdapter.DEFAULT_PAGE_SIZE;
    this.maxPages = options?.maxPages ?? LeverAdapter.DEFAULT_MAX_PAGES;
    this.maxPostings = options?.maxPostings ?? LeverAdapter.DEFAULT_MAX_POSTINGS;
    this.sleepFn = options?.sleepFn;
  }

  isConfigured(): boolean {
    return true; // Public API, no key needed
  }

  getRateLimitInfo(): RateLimitInfo | null {
    return this.lastRateLimitInfo;
  }

  getLastFetchMetrics(): AdapterFetchMetrics | null {
    return this.lastFetchMetrics;
  }

  /**
   * Deterministically maps a raw Lever posting object to RawJobPayload.
   */
  static mapRawJob(p: any, boardToken: string, companyName: string): RawJobPayload {
    const cat = p.categories || {};
    const allLocs = Array.isArray(cat.allLocations) ? cat.allLocations.join(', ') : '';
    const primaryLoc = cat.location || '';
    const combinedLoc = [primaryLoc, allLocs].filter(Boolean).join(' | ');

    return {
      externalId: String(p.id),
      source: 'LEVER',
      sourceBoardToken: boardToken,
      companyName,
      title: String(p.text || '').trim(),
      locationRaw: combinedLoc || primaryLoc || 'India',
      workplaceTypeRaw: p.workplaceType || undefined,
      employmentTypeRaw: cat.commitment || undefined,
      descriptionRaw: p.description || p.descriptionPlain || '',
      applyUrl: p.applyUrl || p.hostedUrl || `https://jobs.lever.co/${boardToken}/${p.id}`,
      postedAt: p.createdAt ? new Date(p.createdAt) : null,
      rawJson: p,
    };
  }

  /**
   * Fetches all active postings for an employer from the public Lever Postings API.
   *
   * Implements safe offset pagination:
   * - Uses documented query parameters `skip` and `limit`.
   * - Traverses sequential pages until empty or partial page.
   * - Deduplicates across pages and detects infinite loop cycles.
   * - Enforces hard ceiling on max pages (default 10) and max postings (default 1000).
   * - Treats incomplete pagination as a hard failure (never partial success).
   */
  async fetchJobsForEmployer(
    boardToken: string,
    companyName: string,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<RawJobPayload[]> {
    const allPayloads: RawJobPayload[] = [];
    const seenExternalIds = new Set<string>();
    let skip = 0;
    let page = 0;
    let totalRetries = 0;
    let rateLimitEvents = 0;

    try {
      while (true) {
        page++;
        const url = `https://api.lever.co/v0/postings/${encodeURIComponent(boardToken)}?mode=json&skip=${skip}&limit=${this.pageSize}`;

        let data: any;
        try {
          const result = await fetchWithRetry<any>(url, {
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
          totalRetries += Math.max(0, result.attempts - 1);
          if (result.rateLimitInfo) {
            rateLimitEvents++;
          }
          data = result.data;
        } catch (err: any) {
          if (err instanceof HttpProviderError && err.statusCode === 404) {
            throw new Error(
              `Lever board "${boardToken}" for ${companyName} returned HTTP 404 Not Found. Board may be private or token is invalid.`
            );
          }
          console.error(
            `[LeverAdapter] Failed to fetch page ${page} (skip=${skip}) for "${boardToken}" (${companyName}):`,
            err.message
          );
          throw err;
        }

        if (!Array.isArray(data)) {
          throw new Error(
            `Lever board "${boardToken}" for ${companyName} returned invalid non-array response on page ${page}. Sync aborted.`
          );
        }

        // Termination Condition 1: Clean termination on empty final page
        if (data.length === 0) {
          break;
        }

        // Ceiling Enforcement:
        // If we already accumulated the maximum postings ceiling and the provider returns more items,
        // or if we exceeded the maximum page ceiling with more items returned, abort as incomplete sync.
        if (allPayloads.length >= this.maxPostings) {
          throw new Error(
            `Lever board "${boardToken}" for ${companyName} exceeded maximum posting ceiling of ${this.maxPostings} postings. Sync aborted as incomplete to protect against partial feed reconciliation.`
          );
        }

        if (page > this.maxPages) {
          throw new Error(
            `Lever board "${boardToken}" for ${companyName} exceeded maximum pagination ceiling of ${this.maxPages} pages. Sync aborted as incomplete to protect against partial feed reconciliation.`
          );
        }

        let newPostingsOnPage = 0;
        for (const posting of data) {
          const externalId = String(posting.id || '').trim();
          if (!externalId) continue;

          if (seenExternalIds.has(externalId)) {
            console.warn(
              `[LeverAdapter] Duplicate posting ID "${externalId}" detected on page ${page} for ${companyName}. Skipping duplicate.`
            );
            continue;
          }

          seenExternalIds.add(externalId);
          newPostingsOnPage++;
          allPayloads.push(LeverAdapter.mapRawJob(posting, boardToken, companyName));

          // If accumulating items on this page causes total to strictly exceed ceiling
          if (allPayloads.length > this.maxPostings) {
            throw new Error(
              `Lever board "${boardToken}" for ${companyName} exceeded maximum posting ceiling of ${this.maxPostings} postings. Sync aborted as incomplete to protect against partial feed reconciliation.`
            );
          }
        }

        // Cycle / Infinite Loop Detection:
        // If the API returned a full page of items, but EVERY SINGLE ITEM was already seen,
        // it indicates pagination is cycling or the skip parameter is being ignored by the server
        if (data.length > 0 && newPostingsOnPage === 0) {
          throw new Error(
            `Lever board "${boardToken}" for ${companyName} returned a cycle of previously seen postings on page ${page}. Infinite loop prevented.`
          );
        }

        // Termination condition: If this page returned fewer than pageSize items, we have reached the end.
        if (data.length < this.pageSize) {
          break;
        }

        skip += data.length;
      }

      this.lastFetchMetrics = {
        pagesFetched: page,
        paginationCompleted: true,
        paginationFailed: false,
        retryCount: totalRetries,
        rateLimitEvents,
        lastRateLimitReset: this.lastRateLimitInfo?.reset,
      };

      return allPayloads;
    } catch (err: any) {
      this.lastFetchMetrics = {
        pagesFetched: page,
        paginationCompleted: false,
        paginationFailed: true,
        failureReason: err.message,
        retryCount: totalRetries,
        rateLimitEvents,
        lastRateLimitReset: this.lastRateLimitInfo?.reset,
      };
      throw err;
    }
  }
}
