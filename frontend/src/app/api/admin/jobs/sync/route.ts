import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { JobIngestionService } from '@backend/services/jobs/jobIngestionService';
import {
  VERIFIED_EMPLOYERS_REGISTRY,
  getActiveVerifiedEmployers,
} from '@backend/services/jobs/employerRegistry';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Admin API endpoint for manual ATS job synchronization and registry status inspection.
 * Requires an authenticated user with ADMIN role.
 */

export async function GET() {
  try {
    const user = await getAuthenticatedUser();
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Admin role required.' },
        { status: 403 }
      );
    }

    const activeEmployers = getActiveVerifiedEmployers();

    return NextResponse.json({
      success: true,
      totalRegistered: VERIFIED_EMPLOYERS_REGISTRY.length,
      activeCount: activeEmployers.length,
      inactiveCount: VERIFIED_EMPLOYERS_REGISTRY.length - activeEmployers.length,
      employers: VERIFIED_EMPLOYERS_REGISTRY.map((e) => ({
        id: e.id,
        name: e.name,
        provider: e.provider,
        boardToken: e.boardToken,
        isActive: e.isActive,
        verificationNotes: e.verificationNotes || null,
      })),
    });
  } catch (error: any) {
    console.error('[AdminJobSyncAPI] GET error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch registry status' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser();
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. Admin role required.' },
        { status: 403 }
      );
    }

    let employerId: string | undefined;
    try {
      const body = await request.json();
      employerId = body?.employerId;
    } catch {
      // Body may be empty if syncing all employers
    }

    const startTime = Date.now();

    if (employerId && employerId.trim()) {
      const syncResult = await JobIngestionService.syncEmployer(employerId.trim());
      return NextResponse.json({
        success: true,
        employerId,
        durationMs: Date.now() - startTime,
        result: syncResult,
      });
    }

    const overallResult = await JobIngestionService.syncAllVerifiedEmployers();

    return NextResponse.json({
      success: true,
      message: 'Triggered full synchronization for all active verified employers.',
      ...overallResult,
    });
  } catch (error: any) {
    if (error.name === 'SyncConflictError' || error.statusCode === 409) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 409 }
      );
    }
    console.error('[AdminJobSyncAPI] POST error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to trigger synchronization' },
      { status: 500 }
    );
  }
}
