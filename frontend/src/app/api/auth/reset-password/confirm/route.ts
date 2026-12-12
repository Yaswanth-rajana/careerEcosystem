import { NextResponse } from 'next/server';
import { ResetPasswordSchema } from '@backend/validations/schemas';
import { PasswordResetService } from '@backend/services/passwordResetService';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/auth/reset-password/confirm?token=...
 * Checks token validity before rendering the password reset form.
 */
export async function GET(request: Request) {
  try {
    const clientIp = RateLimitService.extractClientIp(request);
    await RateLimitService.enforceLimit('auth:reset:verify', clientIp, 20, 15 * 60 * 1000);

    const url = new URL(request.url);
    const token = url.searchParams.get('token') || '';
    const verification = await PasswordResetService.verifyResetToken(token);

    if (!verification.valid) {
      return NextResponse.json(
        { valid: false, error: verification.error || 'Invalid or expired reset link.' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      valid: true,
      email: verification.user?.email,
    });
  } catch (error: any) {
    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      return NextResponse.json({ valid: false, error: error.message }, { status: 429 });
    }
    console.error('[ResetPasswordConfirmAPI] Verify error:', error);
    return NextResponse.json(
      { valid: false, error: 'Unable to verify password reset link.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/auth/reset-password/confirm
 * Consumes single-use token, updates user password, and revokes existing sessions.
 */
export async function POST(request: Request) {
  try {
    const clientIp = RateLimitService.extractClientIp(request);
    await RateLimitService.enforceLimit('auth:reset:confirm', clientIp, 10, 15 * 60 * 1000);

    const body = await request.json();
    const parsed = ResetPasswordSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.errors[0]?.message || 'Invalid password reset submission.' },
        { status: 400 }
      );
    }

    try {
      await PasswordResetService.resetPasswordWithToken(parsed.data.token, parsed.data.newPassword);
    } catch (resetErr: any) {
      return NextResponse.json(
        { error: resetErr.message || 'Unable to reset password with this link.' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Your password has been updated. You can now sign in with your new password.',
    });
  } catch (error: any) {
    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      const retryAfterSec = error.resetMs ? Math.max(1, Math.ceil(error.resetMs / 1000)) : 60;
      return NextResponse.json(
        { error: error.message || 'Too many attempts. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(retryAfterSec) } }
      );
    }
    console.error('[ResetPasswordConfirmAPI] Reset error:', error);
    return NextResponse.json(
      { error: 'An unexpected error occurred while resetting your password.' },
      { status: 500 }
    );
  }
}
