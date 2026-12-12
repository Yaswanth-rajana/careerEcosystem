import { NextResponse } from 'next/server';
import { PasswordSetupTokenService } from '@backend/services/passwordSetupTokenService';
import { SESSION_COOKIE_OPTIONS } from '@backend/auth/security';
import { RECRUITER_COOKIE_NAME } from '@/lib/serverAuth';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { ToolError } from '@backend/services/tools/errors';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const clientIp = RateLimitService.extractClientIp(request);
    await RateLimitService.enforceLimit('auth:recruiter:setup_password:ip', clientIp, 10, 15 * 60 * 1000);

    const body = await request.json();
    const { token, password } = body;

    if (!token || !password) {
      return NextResponse.json({ error: 'Token and password are required.' }, { status: 400 });
    }

    if (password.length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters.' }, { status: 400 });
    }

    const result = await PasswordSetupTokenService.consumeSetupToken(token, password);

    const response = NextResponse.json({
      success: true,
      user: result.user,
    });

    response.cookies.set(RECRUITER_COOKIE_NAME, result.sessionToken, SESSION_COOKIE_OPTIONS);

    return response;
  } catch (err: any) {
    if (err instanceof ToolError && err.code === 'RATE_LIMITED') {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    return NextResponse.json(
      { error: err.message || 'Failed to setup password.' },
      { status: 400 }
    );
  }
}
