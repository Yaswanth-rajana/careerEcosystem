/**
 * Types and interfaces for PATHWAY.ECO India Job Aggregation System.
 */

export interface RawJobPayload {
  externalId: string;
  source: 'GREENHOUSE' | 'LEVER' | 'ADZUNA' | 'JOOBLE' | 'JOBVETTA';
  sourceBoardToken: string;
  companyName: string;
  companyLogo?: string | null;
  title: string;
  locationRaw: string;
  workplaceTypeRaw?: string;
  employmentTypeRaw?: string;
  descriptionRaw: string;
  applyUrl: string;
  postedAt: Date | null;
  rawJson?: any;
}

export interface NormalizedJob {
  source: 'GREENHOUSE' | 'LEVER' | 'ADZUNA' | 'JOOBLE' | 'DIRECT' | 'JOBVETTA';
  externalId: string;
  sourceBoardToken: string;
  company: string;
  companyLogo?: string | null;
  title: string;
  location: string;
  city?: string;
  state?: string;
  country: 'India';
  isRemoteIndia: boolean;
  workMode: 'Remote' | 'Hybrid' | 'On-site';
  employmentType: string;
  experienceLevel: string;
  careerDirection: string | null;
  careerDirectionMatchScore: number | null;
  primaryCategory?: string | null;
  primarySpecialization?: string | null;
  secondarySpecializations?: string[];
  confidence?: number | null;
  classificationOutcome?: 'AUTO_CLASSIFIED' | 'SUPPRESSED_RETRY' | 'REJECTED' | 'NEEDS_HUMAN_REVIEW' | 'LOW_CONFIDENCE' | null;
  skills: string[];
  description: string;
  responsibilities: string[];
  requirements: string[];
  applyUrl: string;
  postedAt?: Date | null;
}

export interface AdapterFetchMetrics {
  pagesFetched: number;
  paginationCompleted: boolean;
  paginationFailed: boolean;
  failureReason?: string;
  retryCount: number;
  rateLimitEvents: number;
  lastRateLimitReset?: number;
}

export interface JobProviderAdapter {
  readonly providerId: string;
  isConfigured(): boolean;
  fetchJobsForEmployer(boardToken: string, companyName: string): Promise<RawJobPayload[]>;
  getLastFetchMetrics?(): AdapterFetchMetrics | null;
}

export interface VerifiedEmployerConfig {
  id: string;
  name: string;
  provider: 'GREENHOUSE' | 'LEVER' | 'ADZUNA' | 'JOBVETTA';
  boardToken: string;
  website: string;
  logoUrl?: string;
  indianHQs: string[];
  isActive: boolean;
  verificationNotes?: string;
}
