'use client';

import React, { useState, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AuthHeader } from '@/components/auth/AuthHeader';
import { AuthInput } from '@/components/auth/AuthInput';
import {
  resetPasswordRequest,
  verifyResetPasswordToken,
  confirmPasswordReset,
} from '@/lib/auth';
import { ArrowLeft, ArrowRight, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { ForgotPasswordSchema, ResetPasswordSchema } from '@backend/validations/schemas';

function ResetPasswordContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get('token');

  const [email, setEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [isVerifyingToken, setIsVerifyingToken] = useState(Boolean(token));
  const [tokenValid, setTokenValid] = useState(false);
  const [tokenEmail, setTokenEmail] = useState<string | undefined>(undefined);
  const [resetDone, setResetDone] = useState(false);

  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    if (!token) {
      setIsVerifyingToken(false);
      return;
    }

    setIsVerifyingToken(true);
    setError('');
    verifyResetPasswordToken(token).then((res) => {
      if (!active) return;
      if (res.valid) {
        setTokenValid(true);
        setTokenEmail(res.email);
      } else {
        setTokenValid(false);
        setError(res.error || 'This password reset link is invalid or has expired.');
      }
      setIsVerifyingToken(false);
    });

    return () => {
      active = false;
    };
  }, [token]);

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMessage('');

    const validation = ForgotPasswordSchema.safeParse({ email });
    if (!validation.success) {
      setError(validation.error.errors[0]?.message || 'Please enter a valid email address.');
      return;
    }

    setIsSubmitting(true);
    const res = await resetPasswordRequest(email);

    if (res.error) {
      setError(res.error);
    } else {
      setSuccessMessage(
        res.message ||
          'If an active account exists with that email address, password reset instructions have been sent.'
      );
    }
    setIsSubmitting(false);
  };

  const handleConfirmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMessage('');

    if (!token) {
      setError('Reset token is missing.');
      return;
    }

    const validation = ResetPasswordSchema.safeParse({ token, newPassword });
    if (!validation.success) {
      setError(validation.error.errors[0]?.message || 'Password must be at least 8 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    const res = await confirmPasswordReset(token, newPassword);

    if (res.error) {
      setError(res.error);
    } else {
      setResetDone(true);
      setSuccessMessage(
        res.message || 'Your password has been updated. You can now sign in with your new password.'
      );
    }
    setIsSubmitting(false);
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[#F7F8FC] text-slate-900 font-sans antialiased">
      <AuthHeader />

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 flex items-center justify-center">
        <div className="w-full max-w-[540px] p-8 sm:p-12 rounded-[28px] border border-slate-200 bg-white shadow-xl space-y-6">
          {/* Header */}
          <div className="space-y-2 text-left">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#6366F1]">
              CONTUNITY.COM
            </span>
            <h1 className="text-2xl sm:text-3xl font-bold font-display tracking-tight text-[#0F172A]">
              {token ? 'Set a new password.' : 'Reset your password.'}
            </h1>
            <p className="text-sm text-slate-600">
              {token
                ? tokenEmail
                  ? `Updating password for ${tokenEmail}.`
                  : 'Choose a strong password of at least 8 characters.'
                : 'Enter your email and we’ll send you a secure, single-use reset link.'}
            </p>
          </div>

          {/* Error Banner */}
          {error && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Success Banner */}
          {successMessage && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 mt-0.5" />
              <span>{successMessage}</span>
            </div>
          )}

          {token ? (
            isVerifyingToken ? (
              <div className="py-8 flex items-center justify-center gap-2 text-sm text-slate-600">
                <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                <span>Verifying reset link…</span>
              </div>
            ) : tokenValid && !resetDone ? (
              <form onSubmit={handleConfirmSubmit} className="space-y-5 text-left" noValidate>
                <AuthInput
                  id="reset-new-password"
                  label="New password"
                  type="password"
                  placeholder="At least 8 characters"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  disabled={isSubmitting}
                />
                <AuthInput
                  id="reset-confirm-password"
                  label="Confirm new password"
                  type="password"
                  placeholder="Re-enter your new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={isSubmitting}
                />
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full h-[52px] rounded-[14px] bg-blue-600 hover:bg-black text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-blue-500/20 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 disabled:pointer-events-none"
                >
                  {isSubmitting ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <>
                      <span>Update Password</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>
            ) : !resetDone ? (
              <div className="pt-2">
                <Link
                  href="/reset-password"
                  className="w-full h-[48px] rounded-[14px] border border-slate-200 hover:border-slate-300 text-slate-800 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
                >
                  <span>Request a New Reset Link</span>
                </Link>
              </div>
            ) : null
          ) : (
            <form onSubmit={handleRequestSubmit} className="space-y-5 text-left" noValidate>
              <AuthInput
                id="reset-email"
                label="Email address"
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                error={error}
                disabled={isSubmitting}
              />

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full h-[52px] rounded-[14px] bg-blue-600 hover:bg-black text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-lg shadow-blue-500/20 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-60 disabled:pointer-events-none"
              >
                {isSubmitting ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <>
                    <span>Send Reset Link</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          )}

          {/* Footer Navigation */}
          <div className="pt-2 text-center">
            <Link
              href="/login"
              className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Sign In</span>
            </Link>
          </div>
        </div>
      </main>

      <footer className="w-full py-6 text-center text-xs text-slate-500 border-t border-slate-200/80">
        © {new Date().getFullYear()} CONTUNITY.COM. All rights reserved.
      </footer>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#F7F8FC] text-slate-600 text-sm">
          Loading…
        </div>
      }
    >
      <ResetPasswordContent />
    </Suspense>
  );
}
