/**
 * Shared HTTP resilience utilities for ATS provider adapters (Greenhouse & Lever).
 *
 * Implements:
 * 1. Bounded exponential backoff with configurable retries and delays.
 * 2. Retry-After header parsing (supports integer seconds and HTTP-date formats).
 * 3. Rate-limit header extraction and monitoring (X-RateLimit-*).
 * 4. Automatic retry on HTTP 429 and transient 5xx responses (500, 502, 503, 504).
 * 5. Immediate non-retry on permanent errors (404, 401, 403, etc.).
 * 6. Injectable sleep function for deterministic, instantaneous unit testing.
 */

export interface RateLimitInfo {
  limit?: number;
  remaining?: number;
  reset?: number; // epoch timestamp or seconds
  retryAfterSeconds?: number;
  recordedAt: Date;
}

export class HttpProviderError extends Error {
  readonly statusCode: number;
  readonly statusText: string;
  readonly isRateLimit: boolean;
  readonly isTransient: boolean;
  readonly rateLimitInfo?: RateLimitInfo;

  constructor(
    message: string,
    statusCode: number,
    statusText: string,
    rateLimitInfo?: RateLimitInfo
  ) {
    super(message);
    this.name = 'HttpProviderError';
    this.statusCode = statusCode;
    this.statusText = statusText;
    this.isRateLimit = statusCode === 429;
    this.isTransient = [429, 500, 502, 503, 504].includes(statusCode);
    this.rateLimitInfo = rateLimitInfo;
  }
}

export interface FetchWithRetryOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxRetryAfterMs?: number;
  headers?: Record<string, string>;
  sleepFn?: (ms: number) => Promise<void>;
  onRateLimit?: (info: RateLimitInfo) => void;
  beforeAttempt?: (attempt: number) => Promise<void> | void;
  signal?: AbortSignal;
}

export interface ResilientFetchResult<T = any> {
  data: T;
  rateLimitInfo?: RateLimitInfo;
  attempts: number;
}

/**
 * Parses the Retry-After header into seconds.
 * Supports both integer seconds ("120") and HTTP-date ("Wed, 21 Oct 2026 07:28:00 GMT").
 */
export function parseRetryAfterHeader(headerValue?: string | null): number | undefined {
  if (!headerValue || typeof headerValue !== 'string') return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  // Case 1: Non-negative integer seconds
  if (/^\d+$/.test(trimmed)) {
    const seconds = parseInt(trimmed, 10);
    return isNaN(seconds) || seconds < 0 ? undefined : seconds;
  }

  // Reject explicit negative numbers or non-date strings
  if (/^-\d+$/.test(trimmed)) {
    return undefined;
  }

  // Case 2: HTTP-date format (must contain alphabet day/month abbreviation, e.g. "GMT", "Oct", "Mon")
  if (/[a-zA-Z]{3}/.test(trimmed)) {
    const parsedDate = new Date(trimmed);
    if (!isNaN(parsedDate.getTime())) {
      const diffMs = parsedDate.getTime() - Date.now();
      const seconds = Math.ceil(diffMs / 1000);
      return Math.max(0, seconds);
    }
  }

  return undefined;
}

/**
 * Extracts rate-limit metadata from HTTP response headers.
 */
export function extractRateLimitInfo(headers: Headers): RateLimitInfo | undefined {
  const limitStr = headers.get('x-ratelimit-limit') || headers.get('ratelimit-limit');
  const remainingStr = headers.get('x-ratelimit-remaining') || headers.get('ratelimit-remaining');
  const resetStr = headers.get('x-ratelimit-reset') || headers.get('ratelimit-reset');
  const retryAfterStr = headers.get('retry-after');

  const limit = limitStr ? parseInt(limitStr, 10) : undefined;
  const remaining = remainingStr ? parseInt(remainingStr, 10) : undefined;
  const reset = resetStr ? parseInt(resetStr, 10) : undefined;
  const retryAfterSeconds = parseRetryAfterHeader(retryAfterStr);

  const hasAnyInfo =
    (limit !== undefined && !isNaN(limit)) ||
    (remaining !== undefined && !isNaN(remaining)) ||
    (reset !== undefined && !isNaN(reset)) ||
    retryAfterSeconds !== undefined;

  if (!hasAnyInfo) return undefined;

  return {
    limit: limit !== undefined && !isNaN(limit) ? limit : undefined,
    remaining: remaining !== undefined && !isNaN(remaining) ? remaining : undefined,
    reset: reset !== undefined && !isNaN(reset) ? reset : undefined,
    retryAfterSeconds,
    recordedAt: new Date(),
  };
}

/**
 * Executes an HTTP GET request with bounded exponential backoff, rate-limit awareness, and abort timeout.
 */
export async function fetchWithRetry<T = any>(
  url: string,
  options: FetchWithRetryOptions = {}
): Promise<ResilientFetchResult<T>> {
  const timeoutMs = options.timeoutMs ?? 12000;
  const maxRetries = options.maxRetries ?? 3;
  const baseBackoffMs = options.baseBackoffMs ?? 500;
  const maxBackoffMs = options.maxBackoffMs ?? 5000;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 30000;
  const sleep = options.sleepFn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const headers = options.headers ?? {};

  let lastRateLimitInfo: RateLimitInfo | undefined;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    // If caller's signal is already aborted, fail immediately without attempting network
    if (options.signal?.aborted) {
      throw new Error(`Request for "${url}" was aborted before execution: ${options.signal.reason || 'Operation aborted'}`);
    }

    if (options.beforeAttempt) {
      await options.beforeAttempt(attempt);
    }

    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);

    const onExternalAbort = () => controller.abort(options.signal?.reason);
    if (options.signal) {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      clearTimeout(timerId);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }

      // Extract rate-limit headers if supplied
      const rateLimitInfo = extractRateLimitInfo(response.headers);
      if (rateLimitInfo) {
        lastRateLimitInfo = rateLimitInfo;
        options.onRateLimit?.(rateLimitInfo);
      }

      // Success
      if (response.ok) {
        const data = (await response.json()) as T;
        return {
          data,
          rateLimitInfo: lastRateLimitInfo,
          attempts: attempt,
        };
      }

      // Permanent 404 (do not retry)
      if (response.status === 404) {
        throw new HttpProviderError(
          `Resource not found: HTTP 404 (${response.statusText || 'Not Found'})`,
          404,
          response.statusText,
          lastRateLimitInfo
        );
      }

      // Rate limit (HTTP 429)
      if (response.status === 429) {
        // Evaluate provider Retry-After instruction if supplied
        if (rateLimitInfo?.retryAfterSeconds !== undefined && rateLimitInfo.retryAfterSeconds > 0) {
          const retryAfterMs = rateLimitInfo.retryAfterSeconds * 1000;

          // Rule: If Retry-After exceeds the maximum permitted wait, abort immediately as deferred failure.
          // Never retry earlier than provider requested.
          if (retryAfterMs > maxRetryAfterMs) {
            throw new HttpProviderError(
              `Rate limit Retry-After of ${rateLimitInfo.retryAfterSeconds}s exceeds maximum permitted wait of ${maxRetryAfterMs / 1000}s for "${url}". Aborting attempt as deferred failure.`,
              429,
              response.statusText,
              lastRateLimitInfo
            );
          }

          if (attempt <= maxRetries) {
            console.warn(
              `[fetchWithRetry] HTTP 429 Rate Limit for "${url}". Attempt ${attempt}/${maxRetries + 1}. Waiting exact provider Retry-After duration (${retryAfterMs}ms)...`
            );
            await sleep(retryAfterMs);
            continue;
          }
        } else {
          // Rule: If Retry-After is absent, preserve bounded exponential backoff
          if (attempt <= maxRetries) {
            const delayMs = Math.min(baseBackoffMs * Math.pow(2, attempt - 1), maxBackoffMs);
            console.warn(
              `[fetchWithRetry] HTTP 429 Rate Limit (no Retry-After) for "${url}". Attempt ${attempt}/${maxRetries + 1}. Backing off for ${delayMs}ms...`
            );
            await sleep(delayMs);
            continue;
          }
        }

        throw new HttpProviderError(
          `HTTP 429 Rate Limit exceeded for "${url}" after ${attempt} attempts.`,
          429,
          response.statusText,
          lastRateLimitInfo
        );
      }

      // Transient 5xx server errors
      if ([500, 502, 503, 504].includes(response.status)) {
        if (response.status === 503 && rateLimitInfo?.retryAfterSeconds !== undefined && rateLimitInfo.retryAfterSeconds > 0) {
          const retryAfterMs = rateLimitInfo.retryAfterSeconds * 1000;

          if (retryAfterMs > maxRetryAfterMs) {
            throw new HttpProviderError(
              `HTTP 503 Retry-After of ${rateLimitInfo.retryAfterSeconds}s exceeds maximum permitted wait of ${maxRetryAfterMs / 1000}s for "${url}". Aborting attempt as deferred failure.`,
              response.status,
              response.statusText,
              lastRateLimitInfo
            );
          }

          if (attempt <= maxRetries) {
            console.warn(
              `[fetchWithRetry] HTTP 503 Service Unavailable for "${url}". Waiting exact Retry-After duration (${retryAfterMs}ms)...`
            );
            await sleep(retryAfterMs);
            continue;
          }
        } else {
          if (attempt <= maxRetries) {
            const delayMs = Math.min(baseBackoffMs * Math.pow(2, attempt - 1), maxBackoffMs);
            console.warn(
              `[fetchWithRetry] Transient HTTP ${response.status} for "${url}". Attempt ${attempt}/${maxRetries + 1}. Retrying in ${delayMs}ms...`
            );
            await sleep(delayMs);
            continue;
          }
        }

        throw new HttpProviderError(
          `Transient server error HTTP ${response.status} (${response.statusText}) for "${url}" after ${attempt} attempts.`,
          response.status,
          response.statusText,
          lastRateLimitInfo
        );
      }

      // Permanent client errors (400, 401, 403, etc.) - do not retry
      throw new HttpProviderError(
        `HTTP ${response.status} (${response.statusText}) for "${url}".`,
        response.status,
        response.statusText,
        lastRateLimitInfo
      );
    } catch (err: any) {
      clearTimeout(timerId);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }

      // If aborted by external signal, terminate immediately without attempting retry
      if (options.signal?.aborted || err.name === 'AbortError') {
        throw new Error(`Network request for "${url}" was aborted: ${err.message}`);
      }

      // Re-throw permanent HttpProviderErrors immediately
      if (err instanceof HttpProviderError && !err.isTransient) {
        throw err;
      }

      // Handle transient errors from within the loop (e.g., rate limit or 5xx that exhausted attempts)
      if (err instanceof HttpProviderError) {
        throw err;
      }

      // Handle network errors (AbortError, ETIMEDOUT, ECONNRESET)
      if (attempt <= maxRetries) {
        const delayMs = Math.min(baseBackoffMs * Math.pow(2, attempt - 1), maxBackoffMs);
        console.warn(
          `[fetchWithRetry] Network error "${err.message}" for "${url}". Attempt ${attempt}/${maxRetries + 1}. Retrying in ${delayMs}ms...`
        );
        await sleep(delayMs);
        continue;
      }

      throw new Error(`Network request failed for "${url}" after ${attempt} attempts: ${err.message}`);
    }
  }

  throw new Error(`Unexpected termination of fetchWithRetry loop for "${url}".`);
}
