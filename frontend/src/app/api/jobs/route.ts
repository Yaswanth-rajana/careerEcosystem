import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { db } from '@backend/db/client';
import { JobSearchService } from '@backend/services/jobSearchService';
import { JobSearchQuerySchema } from '@backend/validations/jobSchemas';

export const dynamic = 'force-dynamic';

async function getLatestSyncTimestamp(): Promise<string | null> {
  try {
    const res: any = await db.$runCommandRaw({
      find: 'provider_schedule_state',
      sort: { lastRunAt: -1 },
      limit: 1,
      maxTimeMS: 1000,
    });
    const doc = res?.cursor?.firstBatch?.[0];
    if (doc?.lastRunAt) {
      const parsed = new Date(doc.lastRunAt);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString();
      }
    }
  } catch {
    // Non-fatal: sync metadata is optional
  }
  return null;
}

export async function GET(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    const { searchParams } = new URL(request.url);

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

    return NextResponse.json({
      success: true,
      ...result,
      lastSyncedAt,
    });
  } catch (error: any) {
    console.error('Job search API error:', error);
    const isValidationError =
      error instanceof ZodError ||
      String(error?.message || '').includes('Invalid category filter') ||
      String(error?.message || '').includes('Invalid specialization filter') ||
      String(error?.message || '').includes('belongs to category');

    return NextResponse.json(
      { success: false, error: error.message || 'Failed to search jobs' },
      { status: isValidationError ? 400 : 500 }
    );
  }
}
