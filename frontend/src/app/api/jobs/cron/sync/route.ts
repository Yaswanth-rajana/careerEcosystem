import { NextResponse } from 'next/server';
import { JobIngestionService } from '@backend/services/jobs/jobIngestionService';
import { verifyCronAuthorization } from '@backend/auth/cronAuth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Scheduled cron endpoint for automatic job aggregation.
 * Secured strictly via CRON_SECRET (fail-closed, timing-safe).
 */
async function handleSync(request: Request) {
  try {
    const auth = verifyCronAuthorization(request);
    if (!auth.authorized) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }

    const startTime = Date.now();
    console.log('[JobSyncCronAPI] Starting scheduled job synchronization cycle (maxDuration: 300s)...');

    const result = await JobIngestionService.syncAllVerifiedEmployers();

    const durationMs = Date.now() - startTime;
    console.log(`[JobSyncCronAPI] Completed scheduled job synchronization cycle in ${durationMs}ms`);

    return NextResponse.json({
      success: true,
      message: 'Successfully executed job synchronization from verified employer boards.',
      ...result,
    });
  } catch (error: any) {
    if (error.name === 'SyncConflictError' || error.statusCode === 409) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 409 }
      );
    }
    console.error('[JobSyncCronAPI] Error running job aggregation cycle:', error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || 'Internal server error during job aggregation cycle',
      },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  return handleSync(request);
}

export async function POST(request: Request) {
  return handleSync(request);
}
