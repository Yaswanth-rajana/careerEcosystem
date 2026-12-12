import { NextResponse } from 'next/server';
import { OnboardingLifecycleService } from '@backend/services/onboardingLifecycleService';
import { verifyCronAuthorization } from '@backend/auth/cronAuth';
import { resolveAppUrl } from '@backend/services/email/templates/urlHelper';

export const dynamic = 'force-dynamic';

/**
 * Triggers or evaluates pending onboarding reminders across inactive candidates.
 * Secured strictly via CRON_SECRET bearer token (fail-closed, timing-safe).
 */
async function handleReminders(request: Request) {
  try {
    const auth = verifyCronAuthorization(request);
    if (!auth.authorized) {
      return NextResponse.json(
        { success: false, error: auth.error },
        { status: auth.status }
      );
    }

    const appUrl = resolveAppUrl();
    const summary = await OnboardingLifecycleService.processPendingReminders({
      appUrl,
    });

    return NextResponse.json({
      success: true,
      summary,
    });
  } catch (error: any) {
    console.error('[OnboardingRemindersAPI] Error processing reminders:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error while processing reminders' },
      { status: 500 }
    );
  }
}

export async function GET(request: Request) {
  return handleReminders(request);
}

export async function POST(request: Request) {
  return handleReminders(request);
}
