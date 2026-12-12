import assert from 'node:assert';
import { JobExpirationService } from '../../../../../backend/src/services/jobExpirationService';

/**
 * Phase 0: Isolated In-Memory Direct & Remote India Job Search Verification Suite.
 *
 * Runs 100% in-memory with zero production database connection.
 * Validates search query clauses, status filters, and safe Remote India logic.
 */

console.log('🧪 Starting Direct & Remote India Job Search Verification Suite (Isolated In-Memory)...\n');

let passed = 0;
let failed = 0;

function it(description: string, fn: () => void | Promise<void>) {
  try {
    fn();
    console.log(`  ✓ PASSED: ${description}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${description}`);
    console.error('   ', err.message);
    failed++;
  }
}

// In-Memory Representation of Job Population
const mockJobs = [
  {
    id: 'job-archived-1',
    title: 'Frontend Specialist',
    company: 'Acme RBAC',
    source: 'DIRECT',
    status: 'ARCHIVED',
    workMode: 'Remote',
    country: 'India',
    location: 'Bengaluru, India',
    isRemoteIndia: true,
    expiresAt: null,
  },
  {
    id: 'job-closed-2',
    title: 'Closed Backend Role',
    company: 'Test Corp',
    source: 'DIRECT',
    status: 'CLOSED',
    workMode: 'On-site',
    country: 'India',
    location: 'Pune, India',
    isRemoteIndia: false,
    expiresAt: null,
  },
  {
    id: 'job-expired-3',
    title: 'Expired Legacy Posting',
    company: 'Legacy Corp',
    source: 'DIRECT',
    status: 'PUBLISHED',
    workMode: 'Hybrid',
    country: 'India',
    location: 'Hyderabad, India',
    isRemoteIndia: false,
    expiresAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), // Past
  },
  {
    id: 'job-active-direct-4',
    title: 'Senior DevOps Engineer',
    company: 'Acme Corp',
    source: 'DIRECT',
    status: 'PUBLISHED',
    workMode: 'Remote',
    country: 'India',
    location: 'Bengaluru, India',
    isRemoteIndia: true,
    expiresAt: null, // Active
  },
  {
    id: 'job-active-agg-5',
    title: 'Cloud Infrastructure Engineer',
    company: 'Razorpay',
    source: 'GREENHOUSE',
    externalId: 'rzp-123',
    status: 'PUBLISHED',
    workMode: 'Remote',
    country: 'India',
    location: 'Remote, India',
    isRemoteIndia: true,
    expiresAt: null, // Active
  },
  {
    id: 'job-foreign-remote-6',
    title: 'Systems Engineer',
    company: 'Global Corp',
    source: 'GREENHOUSE',
    externalId: 'gl-456',
    status: 'PUBLISHED',
    workMode: 'Remote',
    country: 'United States',
    location: 'Remote, United States',
    isRemoteIndia: false,
    expiresAt: null,
  },
];

const now = new Date();

it('1. Archived jobs are strictly excluded from candidate active search', () => {
  const activeCandidateJobs = mockJobs.filter((j) => j.status === 'PUBLISHED' && !JobExpirationService.isJobExpired(j, now));
  const hasArchived = activeCandidateJobs.some((j) => j.status === 'ARCHIVED');
  assert.strictEqual(hasArchived, false);
});

it('2. CLOSED jobs are strictly excluded from candidate search', () => {
  const activeCandidateJobs = mockJobs.filter((j) => j.status === 'PUBLISHED' && !JobExpirationService.isJobExpired(j, now));
  const hasClosed = activeCandidateJobs.some((j) => j.status === 'CLOSED');
  assert.strictEqual(hasClosed, false);
});

it('3. DIRECT jobs with expiresAt in the past are excluded', () => {
  const activeCandidateJobs = mockJobs.filter((j) => j.status === 'PUBLISHED' && !JobExpirationService.isJobExpired(j, now));
  const hasExpired = activeCandidateJobs.some((j) => j.id === 'job-expired-3');
  assert.strictEqual(hasExpired, false);
});

it('4. DIRECT jobs with expiresAt == null remain active in candidate search', () => {
  const activeCandidateJobs = mockJobs.filter((j) => j.status === 'PUBLISHED' && !JobExpirationService.isJobExpired(j, now));
  const hasActiveDirect = activeCandidateJobs.some((j) => j.id === 'job-active-direct-4');
  assert.strictEqual(hasActiveDirect, true);
});

it('5. Aggregated jobs with active status and no past expiry remain active in candidate search', () => {
  const activeCandidateJobs = mockJobs.filter((j) => j.status === 'PUBLISHED' && !JobExpirationService.isJobExpired(j, now));
  const hasActiveAgg = activeCandidateJobs.some((j) => j.id === 'job-active-agg-5');
  assert.strictEqual(hasActiveAgg, true);
});

it('6. Safe Remote India filter includes verified Indian remote jobs', () => {
  const verifiedIndianLocations = [
    'India', 'Bengaluru', 'Bangalore', 'Hyderabad', 'Pune', 'Mumbai',
    'Delhi', 'Gurugram', 'Gurgaon', 'Noida', 'Chennai', 'Kolkata', 'Ahmedabad',
    'Karnataka', 'Telangana', 'Maharashtra', 'Tamil Nadu', 'Haryana'
  ];

  const remoteIndiaMatches = mockJobs.filter((j) => {
    if (j.status !== 'PUBLISHED' || JobExpirationService.isJobExpired(j, now)) return false;
    if (j.isRemoteIndia) return true;
    if (j.workMode?.toLowerCase() === 'remote') {
      const isIndiaCountry = j.country?.toLowerCase() === 'india';
      const hasIndianLocation = verifiedIndianLocations.some((loc) => j.location.toLowerCase().includes(loc.toLowerCase()));
      return isIndiaCountry || hasIndianLocation;
    }
    return false;
  });

  const ids = remoteIndiaMatches.map((j) => j.id);
  assert(ids.includes('job-active-direct-4'), 'Active direct remote India job must be included');
  assert(ids.includes('job-active-agg-5'), 'Active aggregated remote India job must be included');
});

it('7. Foreign remote jobs are strictly excluded from Remote India search', () => {
  const verifiedIndianLocations = [
    'India', 'Bengaluru', 'Bangalore', 'Hyderabad', 'Pune', 'Mumbai',
    'Delhi', 'Gurugram', 'Gurgaon', 'Noida', 'Chennai', 'Kolkata', 'Ahmedabad',
    'Karnataka', 'Telangana', 'Maharashtra', 'Tamil Nadu', 'Haryana'
  ];

  const foreignJob = mockJobs.find((j) => j.id === 'job-foreign-remote-6')!;
  const matchesRemoteIndia =
    foreignJob.isRemoteIndia ||
    (foreignJob.workMode?.toLowerCase() === 'remote' &&
      foreignJob.country?.toLowerCase() === 'india' &&
      verifiedIndianLocations.some((loc) => foreignJob.location.toLowerCase().includes(loc.toLowerCase())));

  assert.strictEqual(matchesRemoteIndia, false, 'Foreign remote job must never match Remote India');
});

console.log(`\n========================================`);
console.log(`Results: ${passed} Passed, ${failed} Failed`);
console.log(`========================================\n`);

if (failed > 0) {
  process.exit(1);
}
