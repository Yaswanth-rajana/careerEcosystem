import { NextResponse } from 'next/server';
import { getAuthenticatedAdmin } from '@/lib/serverAuth';
import { AdminJobReviewService, RetryQueueStatus } from '@backend/services/jobs/adminJobReviewService';
import { Permission } from '@backend/types/rbac';

export const dynamic = 'force-dynamic';

/**
 * Read-only automated pipeline monitoring & suppressed/retry inspection endpoint.
 * Publishing is 100% automated; manual APPROVE/REJECT endpoints are intentionally absent.
 */
export async function GET(request: Request) {
  try {
    await getAuthenticatedAdmin(Permission.JOBS_READ);

    const { searchParams } = new URL(request.url);
    const status = (searchParams.get('status') as RetryQueueStatus | null) || 'AWAITING_RETRY';
    const page = parseInt(searchParams.get('page') || '1', 10);
    const limit = parseInt(searchParams.get('limit') || '25', 10);

    const [retryQueue, dashboard] = await Promise.all([
      AdminJobReviewService.listPipelineRecords({ status, page, limit }),
      AdminJobReviewService.getAutomatedDashboardMetrics(),
    ]);

    return NextResponse.json({
      success: true,
      mode: 'AUTOMATED_MONITORING_ONLY',
      retryQueue,
      dashboard,
    });
  } catch (err: any) {
    const status = err.statusCode || 500;
    return NextResponse.json({ error: err.message || 'Failed to load automated pipeline metrics' }, { status });
  }
}
