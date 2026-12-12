import { NextResponse } from 'next/server';
import { ForgotPasswordSchema } from '@backend/validations/schemas';
import { PasswordResetService } from '@backend/services/passwordResetService';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const clientIp = RateLimitService.extractClientIp(request);
    await RateLimitService.enforceLimit('auth:reset:ip', clientIp, 5, 15 * 60 * 1000);

    const body = await request.json();
    const parsed = ForgotPasswordSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors[0]?.message || 'Please enter a valid email address.' },
        { status: 400 }
      );
    }

    const normalizedEmail = parsed.data.email.toLowerCase().trim();
    await RateLimitService.enforceLimit('auth:reset:email', normalizedEmail, 5, 15 * 60 * 1000);

    const result = await PasswordResetService.requestPasswordReset(normalizedEmail);

    return NextResponse.json({
      success: result.success,
      message: result.message,
    });
  } catch (error: any) {
    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      const retryAfterSec = error.resetMs ? Math.max(1, Math.ceil(error.resetMs / 1000)) : 60;
      return NextResponse.json(
        { error: error.message || 'Too many password reset requests. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
      );
    }
    console.error('[ResetPasswordAPI] Request error:', error);
    return NextResponse.json(
      { error: 'Unable to process password reset request right now.' },
      { status: 500 }
    );
  }
}
