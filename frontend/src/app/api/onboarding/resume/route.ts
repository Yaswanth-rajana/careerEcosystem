import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { UserService } from '@backend/services/userService';
import { OnboardingService } from '@backend/services/onboardingService';
import { FileValidationService } from '@backend/services/tools/file-validation-service';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { SESSION_COOKIE_NAME } from '@backend/auth/security';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

export async function POST(request: Request) {
  try {
    const cookieStore = cookies();
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

    if (!token) {
      console.warn('[Resume Upload] Rejected: unauthorized session (no cookie token)');
      return NextResponse.json({ error: 'Unauthorized session' }, { status: 401 });
    }

    const user = await UserService.getSession(token);
    if (!user) {
      console.warn('[Resume Upload] Rejected: unauthorized session (invalid token)');
      return NextResponse.json({ error: 'Unauthorized session' }, { status: 401 });
    }

    await RateLimitService.enforceLimit('resume:onboarding', user.id, 10, 15 * 60 * 1000);

    const formData = await request.formData();
    const file = formData.get('resume') as File | null;

    if (!file) {
      console.warn('[Resume Upload] Rejected: missing resume file in request formData');
      return NextResponse.json({ error: 'Please upload a resume file (PDF, DOCX, or TXT).' }, { status: 400 });
    }

    console.log(`[Resume Upload] file received: name="${file.name}", size=${file.size} bytes, type="${file.type}"`);
    FileValidationService.validateResumeFileSize(file.size, MAX_FILE_SIZE);

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const validated = FileValidationService.validateResumeUpload(
      file.name,
      file.type,
      buffer,
      MAX_FILE_SIZE
    );

    console.log('[Resume Upload] onboarding processing started');
    const result = await OnboardingService.processResumeUpload(
      user.id,
      buffer,
      validated.sanitizedFilename,
      validated.mimeType
    );
    console.log(`[Resume Upload] completed: created resume record ${result.resumeId}`);

    return NextResponse.json(result);
  } catch (error: any) {
    console.error('[Resume Upload] Processing error:', error.message || error);

    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      return NextResponse.json(
        { error: error.message || 'Too many resume uploads. Please try again later.' },
        { status: 429 }
      );
    }

    const isClientError =
      error.statusCode === 400 ||
      error.message?.includes('Please upload') ||
      error.message?.includes('No readable text') ||
      error.message?.includes('Unable to read') ||
      error.message?.includes('supported') ||
      error.message?.includes('password') ||
      error.message?.includes('corrupted');

    const status = isClientError ? 400 : 500;
    const clientMessage = isClientError
      ? error.message
      : 'Failed to process resume upload. Please verify the file and try again.';

    return NextResponse.json({ error: clientMessage }, { status });
  }
}
