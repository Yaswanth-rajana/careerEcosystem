import crypto from 'crypto';

export type CronAuthResult =
  | { authorized: true }
  | { authorized: false; status: 401 | 500; error: string };

/**
 * Verifies bearer CRON_SECRET authentication for scheduled endpoints.
 * - Fails closed with HTTP 500 when CRON_SECRET is missing or blank.
 * - Uses constant-time comparison over SHA-256 digests.
 * - Never falls back to user/admin session cookies.
 */
export function verifyCronAuthorization(request: Request): CronAuthResult {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    return {
      authorized: false,
      status: 500,
      error: 'Cron service configuration error: CRON_SECRET is not configured.',
    };
  }

  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return {
      authorized: false,
      status: 401,
      error: 'Unauthorized cron request.',
    };
  }

  const provided = authHeader.slice('Bearer '.length).trim();
  if (!provided) {
    return {
      authorized: false,
      status: 401,
      error: 'Unauthorized cron request.',
    };
  }

  const expectedHash = crypto.createHash('sha256').update(cronSecret).digest();
  const providedHash = crypto.createHash('sha256').update(provided).digest();

  if (!crypto.timingSafeEqual(expectedHash, providedHash)) {
    return {
      authorized: false,
      status: 401,
      error: 'Unauthorized cron request.',
    };
  }

  return { authorized: true };
}
