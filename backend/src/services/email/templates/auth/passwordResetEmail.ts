export interface PasswordResetEmailParams {
  firstName: string;
  resetUrl: string;
  expiresInMinutes: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPasswordResetEmail(params: PasswordResetEmailParams): {
  subject: string;
  html: string;
  text: string;
} {
  const safeName = escapeHtml(params.firstName || 'there');
  const safeUrl = escapeHtml(params.resetUrl);
  const mins = params.expiresInMinutes;
  const subject = 'Reset your CONTUNITY.COM password';

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 32px 24px; color: #1e293b; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; line-height: 1.6;">
      <div style="margin-bottom: 24px;">
        <span style="font-size: 20px; font-weight: 800; color: #0f172a; letter-spacing: -0.5px;">CONTUNITY<span style="color: #2563eb;">.COM</span></span>
      </div>

      <h1 style="font-size: 20px; font-weight: 700; color: #0f172a; margin-top: 0; margin-bottom: 12px;">Password Reset Request</h1>

      <p style="font-size: 14px; color: #334155; margin-bottom: 16px;">Hi ${safeName},</p>

      <p style="font-size: 14px; color: #334155; margin-bottom: 20px;">
        We received a request to reset the password for your CONTUNITY.COM account. Click the button below to choose a new password.
      </p>

      <div style="text-align: center; margin: 28px 0;">
        <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 13px 28px; border-radius: 10px; text-decoration: none; font-weight: 700; font-size: 14px; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);">
          Reset Password
        </a>
      </div>

      <p style="font-size: 13px; color: #475569; text-align: center; margin-bottom: 20px;">
        This single-use link expires in <strong>${mins} minutes</strong>.
      </p>

      <p style="font-size: 12px; color: #64748b; line-height: 1.5; margin-bottom: 20px; word-break: break-all;">
        If the button above does not work, copy and paste this link into your browser:<br />
        <a href="${safeUrl}" style="color: #2563eb;">${safeUrl}</a>
      </p>

      <div style="padding: 14px 16px; background-color: #f8fafc; border-radius: 8px; border: 1px solid #e2e8f0; margin-bottom: 24px;">
        <p style="font-size: 12px; color: #475569; margin: 0;">
          If you did not request a password reset, you can safely ignore this email. Your existing password remains unchanged.
        </p>
      </div>

      <div style="border-top: 1px solid #e2e8f0; padding-top: 18px;">
        <p style="font-size: 14px; color: #0f172a; margin: 0 0 2px 0; font-weight: 700;">CONTUNITY.COM Team</p>
        <p style="font-size: 11px; color: #94a3b8; margin: 0;">Automated security notification from CONTUNITY.COM.</p>
      </div>
    </div>
  `;

  const text = `Hi ${params.firstName || 'there'},\n\nWe received a request to reset the password for your CONTUNITY.COM account.\n\nUse this single-use link within ${mins} minutes to set a new password:\n${params.resetUrl}\n\nIf you did not request a password reset, you can safely ignore this email.\n\nCONTUNITY.COM Team`;

  return { subject, html, text };
}
