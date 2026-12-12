import { NextResponse } from 'next/server';
import { JobExpirationService } from '@backend/services/jobExpirationService';
import { verifyCronAuthorization } from '@backend/auth/cronAuth';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Scheduled cron endpoint for automatic job expiration.
 * Secured strictly via CRON_SECRET (fail-closed, timing-safe).
 */
async function handleExpiration(request: Request) {
  try {
    const auth = verifyCronAuthorization(request);
    if (!auth.authorized) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }

    const result = await JobExpirationService.expireOldJobs();

    return NextResponse.json({
      message: 'Successfully processed 30-day job expiration lifecycle.',
      ...result,
    });
  } catch (error: any) {
    console.error('[JobExpirationCronAPI] Error running job expiration cycle:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'Internal server error during job expiration cycle',
      },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  return handleExpiration(request);
}

export async function POST(request: Request) {
  return handleExpiration(request);
}
