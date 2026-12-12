import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { db } from '@backend/db/client';
import { StorageFactory } from '@backend/services/tools/storage-provider';
import { FileValidationService } from '@backend/services/tools/file-validation-service';
import { RateLimitService } from '@backend/services/tools/rate-limit-service';
import { EXTENSION_MIME_MAP } from '@backend/services/tools/constants';

export const dynamic = 'force-dynamic';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

const RequestSignedUploadSchema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(150),
  fileSize: z.number().int().positive().max(MAX_FILE_SIZE),
});

const CompleteSignedUploadSchema = z.object({
  resumeId: z.string().min(1),
});

/**
 * POST /api/resumes/signed-upload
 * Issues a short-lived Cloudflare R2 presigned PUT URL for private direct resume upload.
 */
export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized session' }, { status: 401 });
    }

    await RateLimitService.enforceLimit('resume:signed-upload', user.id, 10, 15 * 60 * 1000);

    const body = await request.json();
    const parsed = RequestSignedUploadSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.errors[0]?.message || 'Invalid upload metadata.' },
        { status: 400 }
      );
    }

    const cleanFilename = FileValidationService.sanitizeFilename(parsed.data.filename);
    const extension = FileValidationService.getExtension(cleanFilename);
    const normalizedMime = parsed.data.contentType.split(';')[0].trim().toLowerCase();

    if (!['pdf', 'docx', 'txt'].includes(extension)) {
      return NextResponse.json(
        { success: false, error: 'Invalid file format. Only PDF, DOCX, and TXT files are supported.' },
        { status: 400 }
      );
    }

    const allowedMimes = EXTENSION_MIME_MAP[extension] || [];
    if (!allowedMimes.includes(normalizedMime)) {
      return NextResponse.json(
        { success: false, error: `MIME type "${normalizedMime}" does not match .${extension}.` },
        { status: 400 }
      );
    }

    const storage = StorageFactory.getProvider();
    if (typeof storage.getSignedUploadUrl !== 'function') {
      return NextResponse.json(
        {
          success: false,
          error: 'Direct signed uploads require durable Cloudflare R2 object storage. Use /api/resumes/upload instead.',
        },
        { status: 501 }
      );
    }

    let profile = await db.profile.findUnique({ where: { userId: user.id } });
    if (!profile) {
      profile = await db.profile.create({
        data: { userId: user.id, candidateType: 'STUDENT' },
      });
    }

    const resume = await db.resume.create({
      data: {
        profileId: profile.id,
        filename: cleanFilename,
        fileType: normalizedMime,
        fileSize: parsed.data.fileSize,
        status: 'UPLOADED',
      },
    });

    const storageKey = `resumes/${resume.id}/${cleanFilename}`;
    try {
      const signed = await storage.getSignedUploadUrl(storageKey, normalizedMime, 300);
      if (!signed) {
        await db.resume.delete({ where: { id: resume.id } }).catch(() => {});
        return NextResponse.json(
          { success: false, error: 'Signed upload URL generation is unavailable.' },
          { status: 501 }
        );
      }

      return NextResponse.json({
        success: true,
        resumeId: resume.id,
        upload: signed,
      });
    } catch (err) {
      await db.resume.delete({ where: { id: resume.id } }).catch(() => {});
      throw err;
    }
  } catch (error: any) {
    if (error.code === 'RATE_LIMITED' || error.statusCode === 429) {
      return NextResponse.json({ success: false, error: error.message }, { status: 429 });
    }
    console.error('[Signed Resume Upload] Request error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to prepare signed resume upload.' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/resumes/signed-upload
 * Verifies uploaded object presence and magic-byte signature before marking Resume as READY.
 */
export async function PUT(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) {
      return NextResponse.json({ success: false, error: 'Unauthorized session' }, { status: 401 });
    }

    const body = await request.json();
    const parsed = CompleteSignedUploadSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: 'Invalid resumeId' }, { status: 400 });
    }

    const resume = await db.resume.findUnique({
      where: { id: parsed.data.resumeId },
      include: { profile: { select: { userId: true } } },
    });

    if (!resume || resume.profile.userId !== user.id) {
      return NextResponse.json({ success: false, error: 'Resume not found' }, { status: 404 });
    }

    const storage = StorageFactory.getProvider();
    const storageKey = `resumes/${resume.id}/${resume.filename}`;
    const exists = await storage.exists(storageKey);

    if (!exists) {
      return NextResponse.json(
        { success: false, error: 'Uploaded file was not found in private storage.' },
        { status: 400 }
      );
    }

    const fileBuffer = await storage.download(storageKey);
    try {
      FileValidationService.validateResumeUpload(
        resume.filename,
        resume.fileType,
        fileBuffer,
        MAX_FILE_SIZE
      );
    } catch (valErr: any) {
      await storage.delete(storageKey).catch(() => {});
      await db.resume.delete({ where: { id: resume.id } }).catch(() => {});
      return NextResponse.json(
        { success: false, error: valErr.message || 'Uploaded file failed signature verification.' },
        { status: 400 }
      );
    }

    const updated = await db.resume.update({
      where: { id: resume.id },
      data: {
        status: 'READY',
        fileSize: fileBuffer.length,
      },
    });

    return NextResponse.json({
      success: true,
      resume: {
        id: updated.id,
        filename: updated.filename,
        fileSize: updated.fileSize,
        fileType: updated.fileType,
        status: updated.status,
      },
    });
  } catch (error: any) {
    console.error('[Signed Resume Upload] Verification error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to verify uploaded resume.' },
      { status: 500 }
    );
  }
}
