import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { UserService } from '@backend/services/userService';
import { SignUpSchema } from '@backend/validations/schemas';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS } from '@backend/auth/security';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const clientIp = RateLimitService.extractClientIp(request);
    await RateLimitService.enforceLimit('auth:register:ip', clientIp, 10, 15 * 60 * 1000);

    const body = await request.json();

    let validated;
    try {
      validated = SignUpSchema.parse(body);
    } catch (validationErr: any) {
      const message = validationErr?.errors?.[0]?.message || 'Invalid registration details provided.';
      return NextResponse.json({ error: message }, { status: 400 });
    }

    let result;
    try {
      result = await UserService.registerUser(validated);
    } catch (err: any) {
      const isExpectedError =
        err.message?.includes('already exists') || err.message?.includes('Invalid');
      return NextResponse.json(
        { error: isExpectedError ? err.message : 'Unable to register account. Please try again.' },
        { status: 400 }
      );
    }

    const { user, token } = result;

    const cookieStore = cookies();
    cookieStore.set(SESSION_COOKIE_NAME, token, SESSION_COOKIE_OPTIONS);

    return NextResponse.json({ user });
  } catch (error: any) {
    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      const retryAfterSec = error.resetMs ? Math.max(1, Math.ceil(error.resetMs / 1000)) : 60;
      return NextResponse.json(
        { error: error.message || 'Too many registration attempts. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
      );
    }
    console.error('[RegisterAPI] Unexpected error:', error);
    return NextResponse.json({ error: 'Unable to create account right now.' }, { status: 500 });
  }
}
