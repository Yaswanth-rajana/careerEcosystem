import { z } from 'zod';
import {
  getCategoryById,
  getSpecializationById,
} from '../services/jobs/taxonomy/authoritativeRegistry';

const stringOrArray = z.union([z.string(), z.array(z.string())]).optional().transform((val) => {
  if (!val) return undefined;
  if (Array.isArray(val)) return val.filter(Boolean);
  return val.split(',').map((s) => s.trim()).filter(Boolean);
});

export const JobSearchQuerySchema = z
  .object({
    q: z.string().optional(),
    location: z.string().optional(),
    workMode: stringOrArray,
    employmentType: stringOrArray,
    experienceLevel: stringOrArray,
    skills: stringOrArray,
    salaryMin: z.coerce.number().min(0).optional(),
    salaryMax: z.coerce.number().min(0).optional(),
    postedWithin: z.enum(['24h', '3d', '7d', '30d']).optional(),
    sort: z.enum(['newest', 'relevance']).default('newest'),
    page: z.preprocess((v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
    }, z.number().int().min(1).default(1)),
    limit: z.coerce.number().int().min(1).max(50).default(20),

    // India & Career Direction parameters
    careerDirection: stringOrArray,
    city: stringOrArray,
    state: stringOrArray,
    isRemoteIndia: z.union([z.boolean(), z.string().transform((v) => v === 'true' || v === '1')]).optional(),
    country: z.string().optional(),
    source: stringOrArray,

    // Phase 3 Gate 2: Candidate Taxonomy Search Filters
    category: z
      .string()
      .optional()
      .transform((val) => (val && val.trim() ? val.trim() : undefined)),
    specialization: z
      .string()
      .optional()
      .transform((val) => (val && val.trim() ? val.trim() : undefined)),
  })
  .superRefine((data, ctx) => {
    if (data.category) {
      const catDef = getCategoryById(data.category);
      if (!catDef) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['category'],
          message: `Invalid category filter "${data.category}": ID must exist in authoritative taxonomy registry.`,
        });
      }
    }

    if (data.specialization) {
      const specDef = getSpecializationById(data.specialization);
      if (!specDef) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['specialization'],
          message: `Invalid specialization filter "${data.specialization}": ID must exist in authoritative taxonomy registry.`,
        });
      } else if (data.category) {
        if (specDef.category !== data.category) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['specialization'],
            message: `Specialization "${data.specialization}" belongs to category "${specDef.category}", but category filter is set to "${data.category}".`,
          });
        }
      }
    }
  });

export const JobApplySchema = z.object({
  coverNote: z.string().max(2000, 'Cover note cannot exceed 2000 characters').optional(),
  answers: z.record(z.any()).optional(),
  resumeUrl: z.string().url('Invalid resume URL').optional().or(z.literal('')),
  resumeId: z.string().optional(),
  isNewUpload: z.boolean().optional(),
});

export const CreateJobSchema = z.object({
  title: z.string().min(2, 'Job title is required'),
  company: z.string().min(2, 'Company name is required'),
  companyLogo: z.string().url().optional(),
  location: z.string().min(2, 'Location is required'),
  workMode: z.enum(['Remote', 'Hybrid', 'On-site']),
  employmentType: z.enum(['Full-time', 'Part-time', 'Internship', 'Contract']),
  experienceLevel: z.string().min(1, 'Experience level is required'),
  skills: z.array(z.string()).min(1, 'At least one skill is required'),
  salaryMin: z.number().int().min(0).optional(),
  salaryMax: z.number().int().min(0).optional(),
  salaryCurrency: z.string().default('INR'),
  salaryPeriod: z.enum(['YEAR', 'MONTH', 'HOUR']).default('YEAR'),
  description: z.string().min(20, 'Job description must be at least 20 characters'),
  responsibilities: z.array(z.string()).default([]),
  requirements: z.array(z.string()).default([]),
  niceToHave: z.array(z.string()).default([]),
  benefits: z.array(z.string()).default([]),
  status: z.enum(['DRAFT', 'PUBLISHED', 'PAUSED', 'CLOSED', 'ARCHIVED', 'EXPIRED']).default('PUBLISHED'),
  jobVerified: z.boolean().default(false),
  companyVerified: z.boolean().default(false),
  featured: z.boolean().default(false),
});
