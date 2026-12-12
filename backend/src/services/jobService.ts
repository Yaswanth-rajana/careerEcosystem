import { db } from '../db/client';
import {
  JobDetailDTO,
  formatSalary,
  ApplicationStatus,
  ClassificationOutcome,
} from '../types/jobs';
import { CreateJobSchema } from '../validations/jobSchemas';
import { JobExpirationService } from './jobExpirationService';
import { CareerDirectionClassifier } from './jobs/careerDirectionClassifier';
import { normalizeJobDescription, assessDescriptionCompleteness } from './jobs/jobDescriptionNormalizer';

export class JobService {
  /**
   * Retrieves a single job by ID.
   * If viewed by a candidate, only active PUBLISHED jobs are accessible (must not be expired).
   * Returns complete JobDetailDTO with full description, responsibilities, requirements, and user application status.
   */
  static async getJobById(
    jobId: string,
    currentUserId?: string | null
  ): Promise<JobDetailDTO | null> {
    if (!jobId || typeof jobId !== 'string') return null;

    const job = await db.job.findUnique({
      where: { id: jobId },
      include: {
        companyRef: {
          select: { status: true },
        },
      },
    });

    if (!job) return null;

    // Candidates cannot see non-published, expired, unverified-review, or suspended-company jobs
    if (
      job.status !== 'PUBLISHED' ||
      JobExpirationService.isJobExpired(job) ||
      job.classificationOutcome === 'SUPPRESSED_RETRY' ||
      job.classificationOutcome === 'REJECTED' ||
      job.classificationOutcome === 'NEEDS_HUMAN_REVIEW' ||
      job.classificationOutcome === 'LOW_CONFIDENCE' ||
      (job.companyRef && job.companyRef.status !== 'ACTIVE')
    ) {
      return null;
    }

    let isSaved = false;
    let application: { id: string; status: string } | null = null;

    if (currentUserId) {
      const [saved, app] = await Promise.all([
        db.savedJob.findUnique({
          where: {
            userId_jobId: {
              userId: currentUserId,
              jobId: job.id,
            },
          },
          select: { id: true },
        }),
        db.jobApplication.findUnique({
          where: {
            candidateId_jobId: {
              candidateId: currentUserId,
              jobId: job.id,
            },
          },
          select: { id: true, status: true },
        }),
      ]);

      isSaved = Boolean(saved);
      application = app ? { id: app.id, status: app.status } : null;
    }

    const salaryFormatted = formatSalary(
      job.salaryMin,
      job.salaryMax,
      job.salaryCurrency || 'INR',
      job.salaryPeriod || 'YEAR'
    );

    return {
      id: job.id,
      title: job.title,
      company: job.company,
      companyLogo: job.companyLogo || null,
      companyId: job.companyId || null,
      location: job.location,
      workMode: job.workMode,
      employmentType: job.employmentType,
      experienceLevel: job.experienceLevel,
      skills: job.skills,
      salary: salaryFormatted
        ? {
            min: job.salaryMin,
            max: job.salaryMax,
            currency: job.salaryCurrency || 'INR',
            period: job.salaryPeriod || 'YEAR',
            formatted: salaryFormatted,
          }
        : null,
      postedAt: (job.publishedAt || job.createdAt).toISOString(),
      description: job.description ? normalizeJobDescription(job.description) : '',
      descriptionHtml: (job as any).descriptionHtml || (job.description ? normalizeJobDescription(job.description) : null),
      descriptionSource: (job as any).descriptionSource || job.source || 'DIRECT',
      descriptionFetchedAt: (job as any).descriptionFetchedAt ? new Date((job as any).descriptionFetchedAt).toISOString() : null,
      descriptionCompleteness:
        ((job as any).descriptionCompleteness as any) ||
        assessDescriptionCompleteness(job.description, job.source),
      descriptionLastUpdatedAt: (job as any).descriptionLastUpdatedAt
        ? new Date((job as any).descriptionLastUpdatedAt).toISOString()
        : null,
      responsibilities: job.responsibilities || [],
      requirements: job.requirements || [],
      niceToHave: job.niceToHave || [],
      benefits: job.benefits || [],
      isSaved,
      hasApplied: Boolean(application),
      applicationId: application?.id || null,
      applicationStatus: (application?.status as ApplicationStatus) || null,
      jobVerified: job.jobVerified,
      companyVerified: job.companyVerified,
      status: job.status,
      isExpired: false,
      expiresAt: job.expiresAt ? job.expiresAt.toISOString() : null,
      source: job.source || 'DIRECT',
      externalId: job.externalId || null,
      applyUrl: job.applyUrl || null,
      careerDirection: job.careerDirection ? CareerDirectionClassifier.toDisplayTitle(job.careerDirection) : null,
      city: job.city || null,
      state: job.state || null,
      country: job.country || null,
      isRemoteIndia: job.isRemoteIndia || false,
      // Phase 3 Gate 2: Taxonomy Persistence Fields
      primaryCategory: job.primaryCategory || null,
      primarySpecialization: job.primarySpecialization || null,
      secondarySpecializations: job.secondarySpecializations || [],
      confidence: job.confidence !== undefined && job.confidence !== null ? job.confidence : null,
      classificationOutcome:
        job.classificationOutcome === 'AUTO_CLASSIFIED' ||
        job.classificationOutcome === 'SUPPRESSED_RETRY' ||
        job.classificationOutcome === 'REJECTED' ||
        job.classificationOutcome === 'NEEDS_HUMAN_REVIEW' ||
        job.classificationOutcome === 'LOW_CONFIDENCE'
          ? (job.classificationOutcome as any)
          : null,
    };
  }

  /**
   * Creates a new job posting.
   */
  static async createJob(input: any): Promise<any> {
    const validated = CreateJobSchema.parse(input);

    const isPublished = validated.status === 'PUBLISHED';
    const now = new Date();
    const publishedAt = isPublished ? now : null;
    const expiresAt = isPublished ? JobExpirationService.calculateExpiresAt(now) : null;

    const created = await db.job.create({
      data: {
        title: validated.title,
        company: validated.company,
        companyLogo: validated.companyLogo,
        location: validated.location,
        workMode: validated.workMode,
        employmentType: validated.employmentType,
        experienceLevel: validated.experienceLevel,
        skills: validated.skills,
        salaryMin: validated.salaryMin,
        salaryMax: validated.salaryMax,
        salaryCurrency: validated.salaryCurrency,
        salaryPeriod: validated.salaryPeriod,
        description: validated.description,
        responsibilities: validated.responsibilities,
        requirements: validated.requirements,
        niceToHave: validated.niceToHave,
        benefits: validated.benefits,
        status: validated.status,
        jobVerified: validated.jobVerified,
        companyVerified: validated.companyVerified,
        featured: validated.featured,
        publishedAt,
        expiresAt,
      },
    });

    return created;
  }

  /**
   * Publishes a draft job.
   */
  static async publishJob(jobId: string): Promise<any> {
    const now = new Date();
    return await db.job.update({
      where: { id: jobId },
      data: {
        status: 'PUBLISHED',
        publishedAt: now,
        expiresAt: JobExpirationService.calculateExpiresAt(now),
      },
    });
  }
}
