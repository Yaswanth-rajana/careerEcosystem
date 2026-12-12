import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { UserService } from '@backend/services/userService';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS } from '@backend/auth/security';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const clientIp = RateLimitService.extractClientIp(request);
    await RateLimitService.enforceLimit('auth:login:ip', clientIp, 15, 15 * 60 * 1000);

    const body = await request.json();
    const { email, password } = body;

    if (!email || !password) {
      return NextResponse.json({ error: 'Email and password are required.' }, { status: 400 });
    }

    let authResult;
    try {
      authResult = await UserService.authenticateUser({ email, password });
    } catch (dbError: any) {
      const isAuthFailure =
        dbError.name === 'ZodError' ||
        (dbError.message &&
          (dbError.message.includes('Invalid') ||
            dbError.message.includes('account') ||
            dbError.message.includes('suspended') ||
            dbError.message.includes('deactivated')));
      return NextResponse.json(
        { error: isAuthFailure ? dbError.message : 'Authentication failed. Please check your credentials.' },
        { status: 400 }
      );
    }

    const { user, token } = authResult;

    const cookieStore = cookies();
    cookieStore.set(SESSION_COOKIE_NAME, token, SESSION_COOKIE_OPTIONS);

    return NextResponse.json({ user });
  } catch (error: any) {
    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      const retryAfterSec = error.resetMs ? Math.max(1, Math.ceil(error.resetMs / 1000)) : 60;
      return NextResponse.json(
        { error: error.message || 'Too many login attempts. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
      );
    }
    console.error('[LoginAPI] Unexpected error:', error);
    return NextResponse.json({ error: 'Unable to sign in right now. Please try again.' }, { status: 500 });
  }
}
