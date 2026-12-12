import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { ApplicationService } from '@backend/services/applicationService';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { ToolError } from '@backend/services/tools/errors';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: 'Please sign in to apply for this position' }, { status: 401 });
    }

    await RateLimitService.enforceLimit('jobs:apply:user', user.id, 20, 15 * 60 * 1000);

    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const application = await ApplicationService.applyToJob(user.id, params.id, body);

    return NextResponse.json({
      success: true,
      message: 'Application submitted successfully',
      application,
    });
  } catch (error: any) {
    if (error instanceof ToolError && error.code === 'RATE_LIMITED') {
      return NextResponse.json({ success: false, error: error.message }, { status: 429 });
    }
    console.error('Job application API error:', error);
    const statusCode = error.statusCode || 400;
    return NextResponse.json(
      {
        success: false,
        error: error.message || 'Failed to submit application',
        code: error.code || undefined,
        source: error.source || undefined,
        applyUrl: error.applyUrl !== undefined ? error.applyUrl : undefined,
      },
      { status: statusCode }
    );
  }
}
