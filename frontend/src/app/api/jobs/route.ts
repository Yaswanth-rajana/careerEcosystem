import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { SESSION_COOKIE_NAME } from '@backend/auth/security';
import { db } from '@backend/db/client';
import { JobSearchService } from '@backend/services/jobSearchService';
import { JobSearchQuerySchema } from '@backend/validations/jobSchemas';

export const dynamic = 'force-dynamic';

const SYNC_TIMESTAMP_TTL_MS = 60_000;
let syncTimestampCache: { value: string | null; expiresAt: number } | null = null;

async function getLatestSyncTimestamp(): Promise<string | null> {
  const now = Date.now();
  if (syncTimestampCache && syncTimestampCache.expiresAt > now) {
    return syncTimestampCache.value;
  }

  try {
    const res: any = await db.$runCommandRaw({
      find: 'provider_schedule_state',
      sort: { lastRunAt: -1 },
      limit: 1,
      maxTimeMS: 1000,
    });
    const doc = res?.cursor?.firstBatch?.[0];
    let value: string | null = null;
    if (doc?.lastRunAt) {
      const parsed = new Date(doc.lastRunAt);
      if (!Number.isNaN(parsed.getTime())) {
        value = parsed.toISOString();
      }
    }
    syncTimestampCache = { value, expiresAt: now + SYNC_TIMESTAMP_TTL_MS };
    return value;
  } catch {
    // Non-fatal: do not cache failed DB reads
    return null;
  }
}

export async function GET(request: NextRequest) {
  try {
    const hasSessionCookie = request.cookies.has(SESSION_COOKIE_NAME);
    const hasAuthHeader = Boolean(request.headers.get('authorization'));
    const user = hasSessionCookie ? await getAuthenticatedUser() : null;

    const { searchParams } = new URL(request.url);
    const hasPersonalizedParam = searchParams.get('personalized') === '1';
    const isAnonymous = !user && !hasSessionCookie && !hasAuthHeader && !hasPersonalizedParam;

    // Extract search parameters into a plain object
    const rawParams: Record<string, any> = {};
    searchParams.forEach((val, key) => {
      if (rawParams[key]) {
        if (Array.isArray(rawParams[key])) {
          rawParams[key].push(val);
        } else {
          rawParams[key] = [rawParams[key], val];
        }
      } else {
        rawParams[key] = val;
      }
    });

    const parsedParams = JobSearchQuerySchema.parse(rawParams);
    const [result, lastSyncedAt] = await Promise.all([
      JobSearchService.searchJobs(parsedParams, user?.id || null),
      getLatestSyncTimestamp(),
    ]);

    const cacheControl = isAnonymous
      ? 'public, s-maxage=60, stale-while-revalidate=300'
      : 'private, no-store';

    return NextResponse.json(
      {
        success: true,
        ...result,
        lastSyncedAt,
      },
      {
        headers: {
          'Cache-Control': cacheControl,
        },
      }
    );
  } catch (error: any) {
    console.error('Job search API error:', error);
    const isValidationError =
      error instanceof ZodError ||
      String(error?.message || '').includes('Invalid category filter') ||
      String(error?.message || '').includes('Invalid specialization filter') ||
      String(error?.message || '').includes('belongs to category');

    return NextResponse.json(
      { success: false, error: error.message || 'Failed to search jobs' },
      {
        status: isValidationError ? 400 : 500,
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  }
}
