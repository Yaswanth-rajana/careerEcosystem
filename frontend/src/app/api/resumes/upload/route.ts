import { NextResponse } from 'next/server';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { db } from '@backend/db/client';
import { StorageFactory } from '@backend/services/tools/storage-provider';
import { FileValidationService } from '@backend/services/tools/file-validation-service';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB limit

export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized session' }, { status: 401 });
    }

    await RateLimitService.enforceLimit('resume:upload', user.id, 10, 15 * 60 * 1000);

    const formData = await request.formData();
    const file = (formData.get('file') || formData.get('resume')) as File | null;

    if (!file) {
      return NextResponse.json(
        { success: false, error: 'Please select a resume file to upload (PDF, DOCX, or TXT).' },
        { status: 400 }
      );
    }

    FileValidationService.validateResumeFileSize(file.size, MAX_FILE_SIZE);

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const validated = FileValidationService.validateResumeUpload(
      file.name,
      file.type,
      buffer,
      MAX_FILE_SIZE
    );

    // Ensure candidate profile exists
    let profile = await db.profile.findUnique({
      where: { userId: user.id },
    });

    if (!profile) {
      profile = await db.profile.create({
        data: {
          userId: user.id,
          candidateType: 'STUDENT',
        },
      });
    }

    // Create DB Resume record
    const resume = await db.resume.create({
      data: {
        profileId: profile.id,
        filename: validated.sanitizedFilename,
        fileType: validated.mimeType,
        fileSize: buffer.length,
        status: 'READY',
      },
    });

    // Save to server storage provider (Cloudflare R2 in production, LocalStorageProvider in local dev)
    try {
      const storage = StorageFactory.getProvider();
      const storageKey = `resumes/${resume.id}/${validated.sanitizedFilename}`;
      await storage.upload(storageKey, buffer, validated.mimeType);
    } catch (storageErr: any) {
      // Clean up failed db record
      await db.resume.delete({ where: { id: resume.id } }).catch(() => {});
      console.error('[Resume Upload] Storage save failed:', storageErr);
      return NextResponse.json(
        { success: false, error: 'Failed to securely store the resume file. Please try again.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      resume: {
        id: resume.id,
        filename: resume.filename,
        fileSize: resume.fileSize,
        fileType: resume.fileType,
        createdAt: resume.createdAt.toISOString(),
        isLatest: true,
        applicationsCount: 0,
        lastUsedAt: null,
        lastUsedJobTitle: null,
        lastUsedCompany: null,
      },
    });
  } catch (error: any) {
    console.error('[Resume Upload API] Error:', error);
    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      return NextResponse.json(
        { success: false, error: error.message || 'Too many upload requests. Please try again later.' },
        { status: 429 }
      );
    }
    if (error.statusCode === 400) {
      return NextResponse.json(
        { success: false, error: error.message || 'Invalid resume file.' },
        { status: 400 }
      );
    }
    return NextResponse.json(
      { success: false, error: 'An error occurred while uploading your resume.' },
      { status: 500 }
    );
  }
}
