import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { SavedJobService } from '@backend/services/savedJobService';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { ToolError } from '@backend/services/tools/errors';

export const dynamic = 'force-dynamic';

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: 'Please sign in to save opportunities' }, { status: 401 });
    }

    await RateLimitService.enforceLimit('jobs:save:user', user.id, 60, 15 * 60 * 1000);

    const result = await SavedJobService.saveJob(user.id, params.id);
    return NextResponse.json(result);
  } catch (error: any) {
    if (error instanceof ToolError && error.code === 'RATE_LIMITED') {
      return NextResponse.json({ success: false, error: error.message }, { status: 429 });
    }
    console.error('Save job API error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to save job' },
      { status: 400 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ error: 'Please sign in to manage saved opportunities' }, { status: 401 });
    }

    await RateLimitService.enforceLimit('jobs:save:user', user.id, 60, 15 * 60 * 1000);

    const result = await SavedJobService.unsaveJob(user.id, params.id);
    return NextResponse.json(result);
  } catch (error: any) {
    console.error('Unsave job API error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to remove saved job' },
      { status: 400 }
    );
  }
}
