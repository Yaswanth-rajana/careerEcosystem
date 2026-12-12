import { NextResponse } from 'next/server';
import { CleanupService } from '@backend/services/tools/cleanup-service';
import { verifyCronAuthorization } from '@backend/auth/cronAuth';

export const dynamic = 'force-dynamic';

async function handleCleanup(request: Request) {
  try {
    const auth = verifyCronAuthorization(request);
    if (!auth.authorized) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }

    const result = await CleanupService.runCleanupCycle();

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('[ToolCleanupAPI] Cleanup cycle error:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'Cleanup cycle failed',
      },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  return handleCleanup(request);
}

export async function POST(request: Request) {
  return handleCleanup(request);
}
