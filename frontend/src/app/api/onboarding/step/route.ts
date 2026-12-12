import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { UserService } from '@backend/services/userService';
import { OnboardingService } from '@backend/services/onboardingService';
import { SESSION_COOKIE_NAME } from '@backend/auth/security';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { ToolError } from '@backend/services/tools/errors';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const cookieStore = cookies();
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

    if (!token) {
      return NextResponse.json({ error: 'Unauthorized session' }, { status: 401 });
    }

    const user = await UserService.getSession(token);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized session' }, { status: 401 });
    }

    await RateLimitService.enforceLimit('onboarding:step:user', user.id, 60, 15 * 60 * 1000);

    const body = await request.json();
    const { stepNumber, payload } = body;

    if (
      typeof stepNumber !== 'number' ||
      !Number.isInteger(stepNumber) ||
      stepNumber < 1 ||
      stepNumber > 8
    ) {
      return NextResponse.json({ error: 'Invalid step number (must be integer 1–8)' }, { status: 400 });
    }

    const updatedState = await OnboardingService.saveStepData(user.id, stepNumber, payload);
    return NextResponse.json(updatedState);
  } catch (error: any) {
    if (error instanceof ToolError && error.code === 'RATE_LIMITED') {
      return NextResponse.json({ success: false, error: error.message }, { status: 429 });
    }
    const isValidation = error.name === 'ZodError' || error.errors;
    const status = isValidation ? 400 : 500;
    return NextResponse.json(
      {
        success: false,
        error: isValidation ? error.message || 'Validation failed' : 'Unable to save onboarding step right now.',
        details: isValidation ? error.errors : undefined,
      },
      { status }
    );
  }
}
