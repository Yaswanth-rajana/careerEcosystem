import { VerifiedEmployerConfig } from './types';
import { ALL_ADZUNA_SEARCH_KEYWORDS } from './adapters/adzunaAdapter';
import { JOBVETTA_CAREER_DIRECTION_KEYWORDS } from './adapters/jobvettaAdapter';

/**
 * Verified Indian Employers Registry for PATHWAY.ECO.
 *
 * Rules:
 * 1. Only verified employers with verified, working public ATS boards are active.
 * 2. If a board cannot be verified or does not return valid postings, isActive remains false.
 */
export const VERIFIED_EMPLOYERS_REGISTRY: VerifiedEmployerConfig[] = [
  {
    id: 'razorpay',
    name: 'Razorpay',
    provider: 'GREENHOUSE',
    boardToken: 'razorpaysoftwareprivatelimited',
    website: 'https://razorpay.com',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io (returns active jobs).',
  },
  {
    id: 'thoughtworks',
    name: 'Thoughtworks',
    provider: 'GREENHOUSE',
    boardToken: 'thoughtworks',
    website: 'https://thoughtworks.com',
    indianHQs: ['Bengaluru', 'Pune', 'Gurugram', 'Hyderabad', 'Chennai', 'Coimbatore'],
    isActive: false,
    verificationNotes: 'Deactivated in Phase 7.13: boards-api.greenhouse.io/v1/boards/thoughtworks/jobs returned HTTP 404 Not Found.',
  },
  {
    id: 'cred',
    name: 'CRED',
    provider: 'LEVER',
    boardToken: 'cred',
    website: 'https://cred.club',
    indianHQs: ['Bengaluru', 'Hyderabad', 'Mumbai'],
    isActive: true,
    verificationNotes: 'Verified via api.lever.co (returns active India jobs).',
  },
  {
    id: 'meesho',
    name: 'Meesho',
    provider: 'LEVER',
    boardToken: 'meesho',
    website: 'https://meesho.io',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via api.lever.co (returns active India jobs).',
  },
  {
    id: 'hackerrank',
    name: 'HackerRank',
    provider: 'GREENHOUSE',
    boardToken: 'hackerrank',
    website: 'https://hackerrank.com',
    indianHQs: ['Bengaluru'],
    isActive: false,
    verificationNotes: 'Excluded from approved Phase 1 Revision 9 source panel; board remains inactive.',
  },
  {
    id: 'inmobi',
    name: 'InMobi',
    provider: 'GREENHOUSE',
    boardToken: 'inmobi',
    website: 'https://inmobi.com',
    indianHQs: ['Bengaluru', 'Lucknow'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io (returns active jobs).',
  },
  {
    id: 'postman',
    name: 'Postman',
    provider: 'GREENHOUSE',
    boardToken: 'postman',
    website: 'https://postman.com',
    indianHQs: ['Bengaluru'],
    isActive: false,
    verificationNotes: 'Public Greenhouse API board unavailable (employer utilizes Workday careers portal).',
  },
  {
    id: 'browserstack',
    name: 'BrowserStack',
    provider: 'GREENHOUSE',
    boardToken: 'browserstack',
    website: 'https://browserstack.com',
    indianHQs: ['Mumbai', 'Bengaluru'],
    isActive: false,
    verificationNotes: 'Public Greenhouse API board unavailable (employer utilizes Workday careers portal).',
  },
  {
    id: 'chargebee',
    name: 'Chargebee',
    provider: 'GREENHOUSE',
    boardToken: 'chargebee',
    website: 'https://chargebee.com',
    indianHQs: ['Chennai', 'Bengaluru'],
    isActive: false,
    verificationNotes: 'Public Greenhouse/Lever API board unavailable (employer utilizes proprietary careers portal).',
  },
  // Phase 7.13 Verified Public Greenhouse Boards with India Openings
  {
    id: 'mongodb',
    name: 'MongoDB',
    provider: 'GREENHOUSE',
    boardToken: 'mongodb',
    website: 'https://mongodb.com',
    indianHQs: ['Gurugram', 'Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/mongodb/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    provider: 'GREENHOUSE',
    boardToken: 'stripe',
    website: 'https://stripe.com',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/stripe/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'databricks',
    name: 'Databricks',
    provider: 'GREENHOUSE',
    boardToken: 'databricks',
    website: 'https://databricks.com',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/databricks/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'rubrik',
    name: 'Rubrik',
    provider: 'GREENHOUSE',
    boardToken: 'rubrik',
    website: 'https://rubrik.com',
    indianHQs: ['Bengaluru', 'Pune'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/rubrik/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    provider: 'GREENHOUSE',
    boardToken: 'gitlab',
    website: 'https://gitlab.com',
    indianHQs: ['India'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/gitlab/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'groww',
    name: 'Groww',
    provider: 'GREENHOUSE',
    boardToken: 'groww',
    website: 'https://groww.in',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/groww/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'elastic',
    name: 'Elastic',
    provider: 'GREENHOUSE',
    boardToken: 'elastic',
    website: 'https://elastic.co',
    indianHQs: ['Bengaluru', 'India'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/elastic/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'twilio',
    name: 'Twilio',
    provider: 'GREENHOUSE',
    boardToken: 'twilio',
    website: 'https://twilio.com',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/twilio/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'coinbase',
    name: 'Coinbase',
    provider: 'GREENHOUSE',
    boardToken: 'coinbase',
    website: 'https://coinbase.com',
    indianHQs: ['India'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/coinbase/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'datadog',
    name: 'Datadog',
    provider: 'GREENHOUSE',
    boardToken: 'datadog',
    website: 'https://datadoghq.com',
    indianHQs: ['Bengaluru', 'Mumbai'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/datadog/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'druva',
    name: 'Druva',
    provider: 'GREENHOUSE',
    boardToken: 'druva',
    website: 'https://druva.com',
    indianHQs: ['Pune'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/druva/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'figma',
    name: 'Figma',
    provider: 'GREENHOUSE',
    boardToken: 'figma',
    website: 'https://figma.com',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/figma/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'adyen',
    name: 'Adyen',
    provider: 'GREENHOUSE',
    boardToken: 'adyen',
    website: 'https://adyen.com',
    indianHQs: ['Bengaluru'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/adyen/jobs (HTTP 200 OK, active India roles).',
  },
  {
    id: 'coursera',
    name: 'Coursera',
    provider: 'GREENHOUSE',
    boardToken: 'coursera',
    website: 'https://coursera.org',
    indianHQs: ['Gurugram'],
    isActive: true,
    verificationNotes: 'Verified via boards-api.greenhouse.io/v1/boards/coursera/jobs (HTTP 200 OK, active India roles).',
  },
];

export function getActiveVerifiedEmployers(): VerifiedEmployerConfig[] {
  return VERIFIED_EMPLOYERS_REGISTRY.filter((emp) => emp.isActive);
}

export function getScheduledAdzunaTargets(): VerifiedEmployerConfig[] {
  return Object.entries(ALL_ADZUNA_SEARCH_KEYWORDS).map(([slug, label]) => ({
    id: `adzuna:${slug}`,
    name: `Adzuna (${label})`,
    provider: 'ADZUNA',
    boardToken: slug,
    website: 'https://www.adzuna.in',
    indianHQs: ['India'],
    isActive: true,
    verificationNotes: `Aggregated India search for ${label} (25-day freshness rule).`,
  }));
}

export function getScheduledJobvettaTargets(): VerifiedEmployerConfig[] {
  return Object.entries(JOBVETTA_CAREER_DIRECTION_KEYWORDS).map(([slug, label]) => ({
    id: `jobvetta:${slug}`,
    name: `Jobvetta (${label})`,
    provider: 'JOBVETTA',
    boardToken: slug,
    website: 'https://jobvetta.com',
    indianHQs: ['India'],
    isActive: true,
    verificationNotes: `Aggregated India search for ${label} (60-day freshness rule, 25/day UTC cap).`,
  }));
}

export function getAllScheduledSyncTargets(): VerifiedEmployerConfig[] {
  return [
    ...getActiveVerifiedEmployers(),
    ...getScheduledAdzunaTargets(),
    ...getScheduledJobvettaTargets(),
  ];
}

export function getEmployerById(id: string): VerifiedEmployerConfig | undefined {
  return (
    VERIFIED_EMPLOYERS_REGISTRY.find((emp) => emp.id === id) ||
    getScheduledAdzunaTargets().find((emp) => emp.id === id) ||
    getScheduledJobvettaTargets().find((emp) => emp.id === id)
  );
}
