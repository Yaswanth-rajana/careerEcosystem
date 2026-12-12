import crypto from 'crypto';
import { db } from '../db/client';
import { hashPassword } from '../auth/security';
import { EmailService } from './email/emailService';
import { resolveAppUrl } from './email/templates/urlHelper';
import { AuditService } from './auditService';
import { ResetPasswordSchema } from '../validations/schemas';

export class PasswordResetService {
  static readonly EXPIRY_MINUTES = 30;
  private static readonly GENERIC_RESPONSE_MESSAGE =
    'If an active account exists with that email address, password reset instructions have been sent.';

  static hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  /**
   * Requests a password reset link for an active user.
   * Always returns an anti-enumeration response without revealing account existence.
   */
  static async requestPasswordReset(
    email: string,
    options?: { appUrl?: string; now?: Date }
  ): Promise<{
    success: boolean;
    message: string;
    emailDispatched: boolean;
    deliveryId?: string;
    expiresAt?: Date;
  }> {
    const normalizedEmail = (email || '').toLowerCase().trim();
    const now = options?.now || new Date();

    const user = await db.user.findUnique({
      where: { email: normalizedEmail },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
      },
    });

    if (!user || user.status !== 'ACTIVE') {
      return {
        success: true,
        message: this.GENERIC_RESPONSE_MESSAGE,
        emailDispatched: false,
      };
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(now.getTime() + this.EXPIRY_MINUTES * 60 * 1000);

    await db.$transaction(async (tx) => {
      // Invalidate any previously issued unconsumed tokens for this user
      await tx.passwordSetupToken.updateMany({
        where: { userId: user.id, usedAt: null },
        data: { usedAt: now },
      });

      await tx.passwordSetupToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
          usedAt: null,
        },
      });
    });

    const baseUrl = resolveAppUrl(options?.appUrl);
    const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

    const emailRes = await EmailService.sendPasswordResetEmail({
      userId: user.id,
      name: user.name,
      email: user.email,
      resetUrl,
      expiresInMinutes: this.EXPIRY_MINUTES,
    });

    await AuditService.log({
      actorId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: 'PASSWORD_RESET_REQUESTED',
      resourceType: 'USER',
      resourceId: user.id,
      details: { expiresAt: expiresAt.toISOString(), delivered: emailRes.success },
    }).catch(() => {});

    return {
      success: true,
      message: this.GENERIC_RESPONSE_MESSAGE,
      emailDispatched: emailRes.success,
      deliveryId: emailRes.deliveryId,
      expiresAt,
    };
  }

  /**
   * Verifies whether a password reset token exists, is unused, unexpired, and belongs to an ACTIVE user.
   */
  static async verifyResetToken(
    rawToken: string,
    now: Date = new Date()
  ): Promise<{
    valid: boolean;
    error?: string;
    user?: { id: string; email: string; name: string };
  }> {
    if (!rawToken || typeof rawToken !== 'string' || rawToken.trim().length < 16) {
      return { valid: false, error: 'Invalid or malformed password reset link.' };
    }

    const tokenHash = this.hashToken(rawToken.trim());
    const tokenRecord = await db.passwordSetupToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            status: true,
          },
        },
      },
    });

    if (!tokenRecord) {
      return { valid: false, error: 'Password reset link is invalid or has already been used.' };
    }

    if (tokenRecord.usedAt) {
      return { valid: false, error: 'This password reset link has already been used.' };
    }

    if (now > tokenRecord.expiresAt) {
      return { valid: false, error: 'This password reset link has expired. Please request a new link.' };
    }

    if (!tokenRecord.user || tokenRecord.user.status !== 'ACTIVE') {
      return { valid: false, error: 'This account is suspended or inactive.' };
    }

    return {
      valid: true,
      user: {
        id: tokenRecord.user.id,
        email: tokenRecord.user.email,
        name: tokenRecord.user.name,
      },
    };
  }

  /**
   * Atomically consumes a single-use reset token, updates passwordHash with bcrypt,
   * clears mustChangePassword, and invalidates all active sessions for that user.
   */
  static async resetPasswordWithToken(
    rawToken: string,
    newPassword: string,
    now: Date = new Date()
  ): Promise<{ success: boolean; userId: string }> {
    const validated = ResetPasswordSchema.parse({ token: rawToken, newPassword });
    const tokenHash = this.hashToken(validated.token.trim());
    const passwordHash = await hashPassword(validated.newPassword);

    let updatedUser: { id: string; email: string; name: string } | null = null;

    await db.$transaction(async (tx) => {
      const tokenRecord = await tx.passwordSetupToken.findUnique({
        where: { tokenHash },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              status: true,
            },
          },
        },
      });

      if (!tokenRecord) {
        throw new Error('Password reset link is invalid or has already been used.');
      }

      if (tokenRecord.usedAt) {
        throw new Error('This password reset link has already been used.');
      }

      if (now > tokenRecord.expiresAt) {
        throw new Error('This password reset link has expired. Please request a new link.');
      }

      if (!tokenRecord.user || tokenRecord.user.status !== 'ACTIVE') {
        throw new Error('This account is suspended or inactive.');
      }

      // Single-use atomic claim to prevent concurrent double-consumption
      const claimResult = await tx.passwordSetupToken.updateMany({
        where: {
          id: tokenRecord.id,
          usedAt: null,
        },
        data: {
          usedAt: now,
        },
      });

      if (claimResult.count !== 1) {
        throw new Error('This password reset link has already been used.');
      }

      await tx.user.update({
        where: { id: tokenRecord.user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
        },
      });

      // Invalidate all existing sessions after password reset
      await tx.session.deleteMany({
        where: { userId: tokenRecord.user.id },
      });

      updatedUser = {
        id: tokenRecord.user.id,
        email: tokenRecord.user.email,
        name: tokenRecord.user.name,
      };
    });

    if (!updatedUser) {
      throw new Error('Failed to reset password.');
    }

    const userInfo = updatedUser as { id: string; email: string; name: string };

    await AuditService.log({
      actorId: userInfo.id,
      actorEmail: userInfo.email,
      actorName: userInfo.name,
      action: 'PASSWORD_RESET_COMPLETED',
      resourceType: 'USER',
      resourceId: userInfo.id,
      details: { email: userInfo.email },
    }).catch(() => {});

    return {
      success: true,
      userId: userInfo.id,
    };
  }
}
