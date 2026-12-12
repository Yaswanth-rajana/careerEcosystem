import assert from 'assert';
import crypto from 'crypto';
import { db } from '../db/client';
import { UserService } from '../services/userService';
import { OnboardingService } from '../services/onboardingService';
import { PasswordResetService } from '../services/passwordResetService';
import {
  R2StorageProvider,
  StorageFactory,
  LocalStorageProvider,
} from '../services/tools/storage-provider';
import { FileValidationService } from '../services/tools/file-validation-service';
import { RateLimitService } from '../services/tools/rate-limit-service';
import { renderWelcomeEmail } from '../services/email/templates/registration/welcomeEmail';
import { renderProfileCompletedEmail } from '../services/email/templates/onboarding/completedEmail';
import { renderDynamicReminderEmail } from '../services/email/templates/onboarding/reminderEmail';
import { renderPasswordResetEmail } from '../services/email/templates/auth/passwordResetEmail';
import { hashPassword } from '../auth/security';

let total = 0;
let passed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  total++;
  try {
    await fn();
    console.log(`  ✓ PASSED: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗ FAILED: ${name}`);
    console.error(`    ${err?.message || err}\n`);
  }
}

async function runPhase1Tests() {
  console.log('🧪 Starting Phase 1 Verification Suite (Onboarding, Auth, R2, Password Reset, Branding)...\n');

  const suffix = Date.now();
  const activeEmail = `phase1_active_${suffix}@example.com`;
  const suspendedEmail = `phase1_suspended_${suffix}@example.com`;
  const googleEmail = `phase1_google_${suffix}@example.com`;
  const createdUserIds: string[] = [];

  try {
    // =========================================================================
    // Section 1: User.status Security Enforcement & Session Invalidation
    // =========================================================================
    console.log('--- Section 1: User.status Enforcement & Session Security ---');

    const pwHash = await hashPassword('InitialPass123!');
    const suspendedUser = await db.user.create({
      data: {
        email: suspendedEmail,
        passwordHash: pwHash,
        name: 'Suspended Candidate',
        role: 'CANDIDATE',
        status: 'SUSPENDED',
        isOnboarded: false,
      },
    });
    createdUserIds.push(suspendedUser.id);

    const activeUser = await db.user.create({
      data: {
        email: activeEmail,
        passwordHash: pwHash,
        name: 'Active Candidate',
        role: 'CANDIDATE',
        status: 'ACTIVE',
        isOnboarded: false,
      },
    });
    createdUserIds.push(activeUser.id);

    await test('1.1 Suspended user is rejected by UserService.authenticateUser', async () => {
      let rejected = false;
      try {
        await UserService.authenticateUser({ email: suspendedEmail, password: 'InitialPass123!' });
      } catch (err: any) {
        rejected = err.message.includes('suspended') || err.message.includes('deactivated');
      }
      assert.strictEqual(rejected, true, 'Must reject suspended account login');
    });

    await test('1.2 Existing session of a newly suspended user returns null and is revoked in getSession', async () => {
      const token = await UserService.createSession(suspendedUser.id);
      const sessionUser = await UserService.getSession(token);
      assert.strictEqual(sessionUser, null, 'Suspended session must return null');
      const remaining = await db.session.findUnique({ where: { token } });
      assert.strictEqual(remaining, null, 'Suspended session token must be purged');
    });

    await test('1.3 Suspended user is rejected by UserService.authenticateWithGoogle', async () => {
      let rejected = false;
      try {
        await UserService.authenticateWithGoogle({
          googleId: `g_susp_${suffix}`,
          email: suspendedEmail,
          emailVerified: true,
          name: 'Suspended Candidate',
        });
      } catch (err: any) {
        rejected = err.message.includes('suspended') || err.message.includes('deactivated');
      }
      assert.strictEqual(rejected, true, 'Must reject suspended Google login');
    });

    // =========================================================================
    // Section 2: Atomic Onboarding Completion & Case-Safe Skills Sync
    // =========================================================================
    console.log('\n--- Section 2: Atomic Onboarding Completion & Case-Safe Skills ---');

    await test('2.1 Failed completeOnboarding validation rolls back partial profile updates atomically', async () => {
      let failedValidation = false;
      try {
        // Passes personal & skills, but omits education & careerDirection for STUDENT -> must roll back!
        await OnboardingService.completeOnboarding(activeUser.id, {
          aboutYou: {
            name: 'Updated Name Should Rollback',
            phone: '+91 98765 43210',
            location: 'Bengaluru, Karnataka',
            candidateType: 'STUDENT',
          },
          skills: [{ name: 'Kubernetes', level: 'INTERMEDIATE', source: 'USER', verified: false }],
        });
      } catch (err: any) {
        failedValidation = Boolean(err.missingRequirements?.length);
      }
      assert.strictEqual(failedValidation, true);

      const userAfterRollback = await db.user.findUnique({
        where: { id: activeUser.id },
        include: { profile: { include: { userSkills: true } } },
      });
      assert.strictEqual(userAfterRollback?.name, 'Active Candidate', 'User.name mutation must roll back cleanly');
      assert.strictEqual(userAfterRollback?.isOnboarded, false);
      assert.strictEqual(
        userAfterRollback?.profile?.userSkills?.length || 0,
        0,
        'Skill insertion must roll back cleanly when completion validation fails'
      );
    });

    await test('2.2 Case-variant duplicate skills (React + react) sync cleanly without P2002 collision', async () => {
      const step4 = await OnboardingService.saveStepData(activeUser.id, 4, {
        skills: [
          { name: 'React', level: 'ADVANCED', source: 'USER', verified: true },
          { name: 'react', level: 'BEGINNER', source: 'USER', verified: false },
          { name: 'Node.js', level: 'INTERMEDIATE', source: 'USER', verified: false },
        ],
      });
      assert.strictEqual(step4.success, true);
      assert.strictEqual(step4.progress.totalSteps, 8);
      assert.strictEqual(step4.profile.userSkills.length, 2, 'Duplicate case skills must deduplicate to 2 entries');
    });

    // =========================================================================
    // Section 3: Token-Based Password Reset (ZeptoMail, Expiry, Single-Use, Rate Limit)
    // =========================================================================
    console.log('\n--- Section 3: Token-Based Password Reset & Rate Limiting ---');

    let capturedResetUrl = '';
    const originalProvider = (await import('../services/email/emailService')).EmailService;
    let capturedEmailSubject = '';
    let capturedEmailHtml = '';
    originalProvider.setProvider({
      async sendEmail(opts) {
        capturedEmailSubject = opts.subject;
        capturedEmailHtml = opts.htmlBody || '';
        const match = (opts.textBody || '').match(/https?:\/\/[^\s]+\/reset-password\?token=[^\s]+/);
        if (match) capturedResetUrl = match[0];
        return { success: true, messageId: `mock_${Date.now()}`, simulated: true };
      },
    });

    await test('3.1 Unknown email request returns generic success without creating tokens or sending email', async () => {
      capturedResetUrl = '';
      const res = await PasswordResetService.requestPasswordReset('nobody_nonexistent_xyz@example.com');
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.emailDispatched, false);
      assert.strictEqual(capturedResetUrl, '');
    });

    await test('3.2 Active user reset request stores SHA-256 hash only and sends CONTUNITY.COM reset link', async () => {
      const res = await PasswordResetService.requestPasswordReset(activeEmail, {
        appUrl: 'https://contunity.com',
      });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.emailDispatched, true);
      assert.ok(capturedResetUrl.startsWith('https://contunity.com/reset-password?token='));
      assert.ok(capturedEmailSubject.includes('CONTUNITY.COM'));
      assert.ok(capturedEmailHtml.includes('CONTUNITY'));

      const rawToken = decodeURIComponent(capturedResetUrl.split('token=')[1]);
      const tokenHash = PasswordResetService.hashToken(rawToken);
      assert.notStrictEqual(rawToken, tokenHash);

      const dbToken = await db.passwordSetupToken.findUnique({ where: { tokenHash } });
      assert.ok(dbToken, 'Token hash record must exist in DB');
      assert.strictEqual(dbToken?.usedAt, null);
    });

    await test('3.3 Expired reset token is rejected cleanly', async () => {
      const rawToken = decodeURIComponent(capturedResetUrl.split('token=')[1]);
      const futureNow = new Date(Date.now() + 31 * 60 * 1000); // +31 mins (> 30m TTL)
      const check = await PasswordResetService.verifyResetToken(rawToken, futureNow);
      assert.strictEqual(check.valid, false);
      assert.ok(check.error?.includes('expired'));
    });

    await test('3.4 Valid reset token updates password, revokes old sessions, and rejects replay', async () => {
      const oldSession = await UserService.createSession(activeUser.id);
      const rawToken = decodeURIComponent(capturedResetUrl.split('token=')[1]);

      const resetRes = await PasswordResetService.resetPasswordWithToken(rawToken, 'BrandNewPass99!');
      assert.strictEqual(resetRes.success, true);

      // Existing sessions invalidated
      const oldSessionCheck = await UserService.getSession(oldSession);
      assert.strictEqual(oldSessionCheck, null, 'Existing sessions must be invalidated on password reset');

      // Login works with new password & fails with old password
      const loginOk = await UserService.authenticateUser({ email: activeEmail, password: 'BrandNewPass99!' });
      assert.strictEqual(loginOk.user.id, activeUser.id);

      let oldPwRejected = false;
      try {
        await UserService.authenticateUser({ email: activeEmail, password: 'InitialPass123!' });
      } catch {
        oldPwRejected = true;
      }
      assert.strictEqual(oldPwRejected, true, 'Old password must no longer work');

      // Single-use replay rejected
      let replayBlocked = false;
      try {
        await PasswordResetService.resetPasswordWithToken(rawToken, 'AnotherPass99!');
      } catch (err: any) {
        replayBlocked = err.message.includes('already been used');
      }
      assert.strictEqual(replayBlocked, true, 'Reset token must strictly be single-use');
    });

    await test('3.5 RateLimitService blocks excess attempts within fixed window', async () => {
      RateLimitService.reset();
      const key = `test_${suffix}`;
      await RateLimitService.enforceLimit('auth:reset:test', key, 2, 60_000);
      await RateLimitService.enforceLimit('auth:reset:test', key, 2, 60_000);

      let blocked = false;
      try {
        await RateLimitService.enforceLimit('auth:reset:test', key, 2, 60_000);
      } catch (err: any) {
        blocked = err.code === 'RATE_LIMITED' || err.statusCode === 429;
      }
      assert.strictEqual(blocked, true, '3rd request above limit=2 must throw RATE_LIMITED');
    });

    // =========================================================================
    // Section 4: Cloudflare R2 Object Storage & Resume Validation Security
    // =========================================================================
    console.log('\n--- Section 4: Cloudflare R2 Private Object Storage & Resume Validation ---');

    await test('4.1 FileValidationService.validateResumeUpload blocks spoofed extension+MIME combinations', () => {
      const htmlBuf = Buffer.from('<script>alert(1)</script>', 'utf-8');
      let htmlBlocked = false;
      try {
        FileValidationService.validateResumeUpload('evil.html', 'application/pdf', htmlBuf);
      } catch {
        htmlBlocked = true;
      }
      assert.strictEqual(htmlBlocked, true, 'Must reject .html even with application/pdf MIME');

      let mismatchedMimeBlocked = false;
      try {
        FileValidationService.validateResumeUpload('resume.pdf', 'text/html', Buffer.from('%PDF-1.4\n...'));
      } catch {
        mismatchedMimeBlocked = true;
      }
      assert.strictEqual(mismatchedMimeBlocked, true, 'Must reject text/html MIME on .pdf file');

      let unsupportedSigBlocked = false;
      try {
        FileValidationService.validateFileSignature(Buffer.from('abc'), 'exe');
      } catch {
        unsupportedSigBlocked = true;
      }
      assert.strictEqual(unsupportedSigBlocked, true, 'validateFileSignature must fail closed on unknown extension');
    });

    await test('4.2 FileValidationService.validateResumeUpload accepts authentic PDF & sanitizes filename', () => {
      const pdfBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n', 'utf-8');
      const res = FileValidationService.validateResumeUpload(
        '../../John Doe Resume (Final).pdf',
        'application/pdf',
        pdfBuf
      );
      assert.strictEqual(res.extension, 'pdf');
      assert.strictEqual(res.sanitizedFilename, 'John_Doe_Resume__Final_.pdf');
    });

    await test('4.3 R2StorageProvider generates SigV4 presigned PUT/GET URLs and performs mocked CRUD offline', async () => {
      const mockObjects = new Map<string, { body: Buffer; contentType: string }>();
      const capturedRequests: Array<{ url: string; method: string; auth?: string }> = [];

      const r2 = new R2StorageProvider(
        {
          endpoint: 'https://testacct123.r2.cloudflarestorage.com',
          bucket: 'contunity-resumes-private',
          accessKeyId: 'AKIA_TEST_KEY',
          secretAccessKey: 'SECRET_TEST_KEY_123456',
          region: 'auto',
        },
        {
          nowFn: () => new Date('2026-12-06T10:00:00.000Z'),
          customFetch: async (url: any, init?: RequestInit) => {
            const urlStr = String(url);
            const method = init?.method || 'GET';
            const headers = (init?.headers || {}) as Record<string, string>;
            capturedRequests.push({ url: urlStr, method, auth: headers.Authorization });
            const key = urlStr.split('/contunity-resumes-private/')[1];

            if (method === 'PUT') {
              const bytes = Buffer.from(init?.body as Uint8Array);
              mockObjects.set(key, {
                body: bytes,
                contentType: headers['Content-Type'] || 'application/octet-stream',
              });
              return new Response(null, { status: 200 });
            }
            if (method === 'HEAD') {
              const obj = mockObjects.get(key);
              if (!obj) return new Response(null, { status: 404 });
              return new Response(null, {
                status: 200,
                headers: {
                  'content-length': String(obj.body.length),
                  'content-type': obj.contentType,
                },
              });
            }
            if (method === 'GET') {
              const obj = mockObjects.get(key);
              if (!obj) return new Response(null, { status: 404 });
              return new Response(new Uint8Array(obj.body), { status: 200 });
            }
            if (method === 'DELETE') {
              mockObjects.delete(key);
              return new Response(null, { status: 204 });
            }
            return new Response(null, { status: 405 });
          },
        }
      );

      const sampleKey = 'resumes/res123/alice_cv.pdf';
      const sampleBuf = Buffer.from('%PDF-1.4 sample payload', 'utf-8');

      await r2.upload(sampleKey, sampleBuf, 'application/pdf');
      assert.strictEqual(await r2.exists(sampleKey), true);
      assert.ok(capturedRequests[0].auth?.startsWith('AWS4-HMAC-SHA256 Credential=AKIA_TEST_KEY/20261206/auto/s3/aws4_request'));

      const downloaded = await r2.download(sampleKey);
      assert.strictEqual(downloaded.toString('utf-8'), '%PDF-1.4 sample payload');

      const meta = await r2.getMetadata(sampleKey);
      assert.strictEqual(meta?.size, sampleBuf.length);

      const signedUpload = await r2.getSignedUploadUrl(sampleKey, 'application/pdf', 300);
      assert.ok(signedUpload.url.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
      assert.ok(signedUpload.url.includes('X-Amz-Expires=300'));
      assert.ok(signedUpload.url.includes('X-Amz-Signature='));

      const signedDownload = await r2.getSignedDownloadUrl(sampleKey, 180);
      assert.ok(signedDownload.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
      assert.ok(signedDownload.includes('X-Amz-Expires=180'));

      await r2.delete(sampleKey);
      assert.strictEqual(await r2.exists(sampleKey), false);
    });

    await test('4.4 StorageFactory fails closed when R2/object storage selected without credentials', () => {
      const origProvider = process.env.STORAGE_PROVIDER;
      const origAccount = process.env.R2_ACCOUNT_ID;
      StorageFactory.setProvider(null);
      process.env.STORAGE_PROVIDER = 'r2';
      delete process.env.R2_ACCOUNT_ID;

      let threw = false;
      try {
        StorageFactory.getProvider();
      } catch (err: any) {
        threw = err.code === 'STORAGE_ERROR';
      } finally {
        process.env.STORAGE_PROVIDER = origProvider;
        if (origAccount !== undefined) process.env.R2_ACCOUNT_ID = origAccount;
        StorageFactory.setProvider(null);
      }
      assert.strictEqual(threw, true, 'Must fail closed instead of falling back to /tmp when R2 is missing');
      assert.ok(StorageFactory.getProvider() instanceof LocalStorageProvider);
    });

    // =========================================================================
    // Section 5: CONTUNITY.COM Branding in Public Templates & Emails
    // =========================================================================
    console.log('\n--- Section 5: CONTUNITY.COM Email Branding Verification ---');

    await test('5.1 Auth, Welcome, Reminder, and Completion emails consistently use CONTUNITY.COM branding', () => {
      const welcome = renderWelcomeEmail({ firstName: 'Aarav', email: 'a@example.com' });
      assert.ok(welcome.subject.includes('CONTUNITY.COM'));
      assert.ok(welcome.html.includes('CONTUNITY<span'));
      assert.ok(!welcome.html.includes('PATHWAY.ECO'));

      const completed = renderProfileCompletedEmail({ firstName: 'Aarav', email: 'a@example.com' });
      assert.ok(completed.subject.includes('CONTUNITY.COM'));
      assert.ok(!completed.html.includes('PATHWAY.ECO'));

      const reminder = renderDynamicReminderEmail({
        firstName: 'Aarav',
        email: 'a@example.com',
        reminderNumber: 1,
        currentStepNumber: 2,
        currentStepName: 'Education',
        completedSteps: [1],
        completedStepNames: ['Personal Profile'],
      });
      assert.ok(reminder.subject.includes('CONTUNITY.COM'));
      assert.ok(!reminder.html.includes('PATHWAY.ECO'));

      const resetMail = renderPasswordResetEmail({
        firstName: 'Aarav',
        resetUrl: 'https://contunity.com/reset-password?token=abc123',
        expiresInMinutes: 30,
      });
      assert.ok(resetMail.subject.includes('CONTUNITY.COM'));
      assert.ok(resetMail.html.includes('30 minutes'));
      assert.ok(!resetMail.html.includes('PATHWAY.ECO'));
    });
  } finally {
    // Cleanup temporary test users and related records
    await (db as any).emailDelivery
      .deleteMany({ where: { recipient: { in: [activeEmail, suspendedEmail, googleEmail] } } })
      .catch(() => {});
    await db.user
      .deleteMany({ where: { id: { in: createdUserIds } } })
      .catch(() => {});
  }

  console.log('\n======================================================================');
  console.log(`Phase 1 Tests Finished: ${passed} PASSED, ${total - passed} FAILED (Total: ${total})`);
  console.log('======================================================================\n');

  if (passed !== total) {
    process.exit(1);
  }
}

runPhase1Tests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal test error:', err);
    process.exit(1);
  });
