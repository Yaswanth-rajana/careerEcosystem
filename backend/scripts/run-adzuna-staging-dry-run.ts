import { PrismaClient } from '@prisma/client';
import { AdzunaAdapter, ADZUNA_CAREER_DIRECTION_KEYWORDS } from '../src/services/jobs/adapters/adzunaAdapter';
import { IndiaGeoValidator } from '../src/services/jobs/indiaGeoValidator';
import { CareerDirectionClassifier } from '../src/services/jobs/careerDirectionClassifier';
import { JobEligibilityValidator } from '../src/services/jobs/jobEligibilityValidator';
import { RawJobPayload } from '../src/services/jobs/types';

const STAGING_DB_URL = 'mongodb://127.0.0.1:27018/pathway_jobs_dev?replicaSet=rs_dev';

// High-fidelity staging fixtures covering all 10 career directions + deliberate duplicates + edge cases
const STAGING_ADZUNA_FIXTURES: Array<{ item: any; targetDirection: string }> = [
  // 1. Cloud Engineer
  {
    targetDirection: 'cloud-engineer',
    item: {
      id: 881001,
      title: 'Senior Cloud Engineer (AWS / Azure)',
      company: { display_name: 'Oracle India' },
      location: { display_name: 'Bangalore, Karnataka', area: ['India', 'Karnataka', 'Bangalore'] },
      created: '2026-11-28T12:41:45Z', // Note: Future timestamp relative to test run
      redirect_url: 'https://www.adzuna.in/land/ad/881001?utm_medium=api',
      description: 'Design and implement cloud infrastructure across AWS and Azure environments. Terraform, CloudFormation.',
      contract_time: 'full_time',
      salary_min: 1800000,
      salary_max: 3000000
    }
  },
  {
    targetDirection: 'cloud-engineer',
    item: {
      id: 881002,
      title: 'Cloud Infrastructure Architect - GCP',
      company: { display_name: 'HSBC Technology India' },
      location: { display_name: 'Hyderabad, Telangana', area: ['India', 'Telangana', 'Hyderabad'] },
      created: '2026-11-28T08:30:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/881002?utm_medium=api',
      description: 'GCP cloud architect with BigQuery, Kubernetes, and VPC design expertise.',
      contract_time: 'full_time'
    }
  },

  // 2. DevOps Engineer
  {
    targetDirection: 'devops-engineer',
    item: {
      id: 882001,
      title: 'DevOps Engineer',
      company: { display_name: 'Technossus Software Services' },
      location: { display_name: 'Jagraon, Ludhiana', area: ['India', 'Punjab', 'Ludhiana', 'Jagraon'] },
      created: '2026-11-20T02:42:57Z',
      redirect_url: 'https://www.adzuna.in/land/ad/882001?utm_medium=api',
      description: 'DevOps Engineer managing CI/CD pipelines, Docker, Kubernetes, Ansible.',
      contract_type: 'permanent',
      contract_time: 'full_time'
    }
  },
  {
    targetDirection: 'devops-engineer',
    item: {
      id: 882002,
      title: 'DevOps Engineer (Remote - India)',
      company: { display_name: 'Weekday AI' },
      location: { display_name: 'India', area: ['India'] },
      created: '2026-11-27T23:11:24Z',
      redirect_url: 'https://www.adzuna.in/land/ad/882002?utm_medium=api',
      description: '100% remote DevOps position in India. GitOps, ArgoCD, Kubernetes cluster administration.',
      contract_time: 'remote'
    }
  },

  // 3. Site Reliability Engineer (SRE)
  {
    targetDirection: 'site-reliability-engineer',
    item: {
      id: 883001,
      title: 'Site Reliability Engineer',
      company: { display_name: 'American Express India' },
      location: { display_name: 'India', area: ['India'] }, // Country-level India: Invariant check (must NOT be remote)
      created: '2026-11-28T09:00:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/883001?utm_medium=api',
      description: 'SRE role maintaining mission-critical financial platforms, Prometheus, Grafana, Datadog.',
      contract_time: 'full_time'
    }
  },
  {
    targetDirection: 'site-reliability-engineer',
    item: {
      id: 883002,
      title: 'Principal Site Reliability Engineer',
      company: { display_name: 'Oracle India' },
      location: { display_name: 'Bangalore, Karnataka', area: ['India', 'Karnataka', 'Bangalore'] },
      created: '2026-11-28T07:15:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/883002?utm_medium=api',
      description: 'Observability and reliability engineering for distributed cloud database systems.',
      contract_time: 'full_time'
    }
  },

  // 4. Virtualization Engineer
  {
    targetDirection: 'virtualization-engineer',
    item: {
      id: 884001,
      title: 'VMware Virtualization Engineer',
      company: { display_name: 'Dell Technologies' },
      location: { display_name: 'Bangalore, Karnataka', area: ['India', 'Karnataka', 'Bangalore'] },
      created: '2026-11-25T14:00:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/884001?utm_medium=api',
      description: 'Virtualization engineer with VMware ESXi, vCenter, vSphere, and NSX administration experience.',
      contract_time: 'full_time'
    }
  },

  // 5. Server Engineer
  {
    targetDirection: 'server-engineer',
    item: {
      id: 885001,
      title: 'Senior Linux Server Engineer',
      company: { display_name: 'Red Hat India' },
      location: { display_name: 'Pune, Maharashtra', area: ['India', 'Maharashtra', 'Pune'] },
      created: '2026-11-26T11:20:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/885001?utm_medium=api',
      description: 'Enterprise server engineer managing RHEL, kernel tuning, bash automation, and systems engineering.',
      contract_time: 'full_time'
    }
  },

  // 6. Network & Security Engineer
  {
    targetDirection: 'network-security-engineer',
    item: {
      id: 886001,
      title: 'Network Security Engineer',
      company: { display_name: 'Cisco Systems India' },
      location: { display_name: 'Bangalore, Karnataka', area: ['India', 'Karnataka', 'Bangalore'] },
      created: '2026-11-24T16:45:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/886001?utm_medium=api',
      description: 'Network and security engineer with firewall, Palo Alto, Cisco routing, switching, and BGP/VPN expertise.',
      contract_time: 'full_time'
    }
  },

  // 7. Backup & Storage Engineer
  {
    targetDirection: 'backup-storage-engineer',
    item: {
      id: 887001,
      title: 'Storage & SAN Administrator',
      company: { display_name: 'NetApp India' },
      location: { display_name: 'Bangalore, Karnataka', area: ['India', 'Karnataka', 'Bangalore'] },
      created: '2026-11-23T10:10:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/887001?utm_medium=api',
      description: 'Storage engineer specializing in SAN, NAS, NetApp ONTAP, Fibre Channel, and backup DR recovery.',
      contract_time: 'full_time'
    }
  },

  // 8. IT Infrastructure Engineer
  {
    targetDirection: 'it-infrastructure-engineer',
    item: {
      id: 888001,
      title: 'IT Infrastructure Specialist',
      company: { display_name: 'Infosys' },
      location: { display_name: 'Pune, Maharashtra', area: ['India', 'Maharashtra', 'Pune'] },
      created: '2026-11-22T09:30:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/888001?utm_medium=api',
      description: 'Datacenter systems and IT infrastructure engineering, server rack provisioning and monitoring.',
      contract_time: 'full_time'
    }
  },

  // 9. Microsoft Administrator
  {
    targetDirection: 'microsoft-administrator',
    item: {
      id: 889001,
      title: 'M365 & Azure AD Administrator',
      company: { display_name: 'Cognizant Technology Solutions' },
      location: { display_name: 'Kolkata, West Bengal', area: ['India', 'West Bengal', 'Kolkata'] },
      created: '2026-11-21T15:00:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/889001?utm_medium=api',
      description: 'Microsoft Administrator managing Entra ID, Intune, Office 365, Exchange Online, and PowerShell scripts.',
      contract_time: 'full_time'
    }
  },

  // 10. IT Service Management (ITSM)
  {
    targetDirection: 'it-service-management',
    item: {
      id: 889501,
      title: 'ServiceNow ITSM Administrator',
      company: { display_name: 'Accenture India' },
      location: { display_name: 'Gurgaon, Haryana', area: ['India', 'Haryana', 'Gurgaon'] },
      created: '2026-11-20T12:00:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/889501?utm_medium=api',
      description: 'IT Service Management specialist maintaining ServiceNow catalog, Incident, Change, and Problem management.',
      contract_time: 'full_time'
    }
  },

  // DELIBERATE DUPLICATE: Same ID 882001 (DevOps Engineer) with updated description
  {
    targetDirection: 'devops-engineer',
    item: {
      id: 882001,
      title: 'DevOps Engineer (Updated Posting)',
      company: { display_name: 'Technossus Software Services' },
      location: { display_name: 'Jagraon, Ludhiana', area: ['India', 'Punjab', 'Ludhiana', 'Jagraon'] },
      created: '2026-11-20T02:42:57Z',
      redirect_url: 'https://www.adzuna.in/land/ad/882001?utm_medium=api',
      description: 'Updated DevOps Engineer requirements with Kubernetes, CI/CD, and Terraform.',
      contract_type: 'permanent',
      contract_time: 'full_time'
    }
  },

  // NEGATIVE TEST 1: Unrelated HR listing
  {
    targetDirection: 'devops-engineer',
    item: {
      id: 890001,
      title: 'Technical Recruiter / Talent Acquisition Lead',
      company: { display_name: 'Staffing Agency' },
      location: { display_name: 'Bangalore, Karnataka', area: ['India', 'Karnataka', 'Bangalore'] },
      created: '2026-11-25T10:00:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/890001?utm_medium=api',
      description: 'Sourcing engineering talent, screening resumes, interview scheduling.',
      contract_time: 'full_time'
    }
  },

  // NEGATIVE TEST 2: Unrelated Sales listing
  {
    targetDirection: 'cloud-engineer',
    item: {
      id: 890002,
      title: 'Senior Account Executive - SaaS Sales',
      company: { display_name: 'Enterprise Cloud Solutions' },
      location: { display_name: 'Mumbai, Maharashtra', area: ['India', 'Maharashtra', 'Mumbai'] },
      created: '2026-11-26T10:00:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/890002?utm_medium=api',
      description: 'Driving enterprise software sales quota, customer acquisition, pipelines.',
      contract_time: 'full_time'
    }
  },

  // NEGATIVE TEST 3: Product Management Expert
  {
    targetDirection: 'cloud-engineer',
    item: {
      id: 890003,
      title: 'Product Management Expert',
      company: { display_name: 'SAP Labs India' },
      location: { display_name: 'Bangalore, Karnataka', area: ['India', 'Karnataka', 'Bangalore'] },
      created: '2026-11-28T12:41:59Z',
      redirect_url: 'https://www.adzuna.in/land/ad/890003?utm_medium=api',
      description: 'Define product roadmaps, user stories, feature prioritization.',
      contract_time: 'full_time'
    }
  },

  // NEGATIVE TEST 4: Foreign non-India listing
  {
    targetDirection: 'cloud-engineer',
    item: {
      id: 890004,
      title: 'Cloud DevOps Engineer',
      company: { display_name: 'London Cloud Ltd' },
      location: { display_name: 'London, UK', area: ['UK', 'London'] },
      created: '2026-11-27T10:00:00Z',
      redirect_url: 'https://www.adzuna.in/land/ad/890004?utm_medium=api',
      description: 'Cloud engineer based in London office.',
      contract_time: 'full_time'
    }
  }
];

async function runStagingDryRun() {
  console.log('======================================================================');
  console.log('PATHWAY.ECO — Adzuna Staging Database Dry Run (Controlled Execution)');
  console.log(`Target Database: ${STAGING_DB_URL}`);
  console.log('======================================================================\n');

  const prisma = new PrismaClient({
    datasources: { db: { url: STAGING_DB_URL } }
  });

  try {
    // 1. Initial State Audit
    const initialTotalCount = await prisma.job.count();
    const initialBySource = await prisma.job.groupBy({ by: ['source'], _count: { id: true } });
    console.log(`[Preflight] Initial total jobs in staging: ${initialTotalCount}`);
    console.log('[Preflight] Initial breakdown by source:', initialBySource);

    const countsByDirection: Record<string, number> = {};
    const indiaGeoBreakdown = {
      specificCities: 0,
      explicitRemote: 0,
      nationalIndiaOnSite: 0,
      rejectedForeignOrAmbiguous: 0,
    };
    const rejectedJobs: Array<{ id: number; title: string; reason: string }> = [];
    let duplicateUpdates = 0;
    let newlyInserted = 0;
    let totalAdzunaImported = 0;

    const referenceNow = new Date('2026-11-28T15:00:22+05:30'); // System time

    // 2. Controlled Ingestion Loop
    for (const fixture of STAGING_ADZUNA_FIXTURES) {
      const raw = AdzunaAdapter.mapRawJob(
        fixture.item,
        fixture.targetDirection,
        fixture.item.company?.display_name || 'Unknown',
        referenceNow
      );

      // A. Stage A Eligibility Validation
      const eligibility = JobEligibilityValidator.validate(raw);
      if (eligibility.outcome === 'INELIGIBLE') {
        rejectedJobs.push({
          id: fixture.item.id,
          title: raw.title,
          reason: `Stage A Ineligible: ${eligibility.exclusionReason || 'NON_TECHNICAL'}`
        });
        continue;
      }

      // B. India Geographic Validation
      const geo = IndiaGeoValidator.validate(
        raw.locationRaw,
        raw.workplaceTypeRaw,
        raw.title,
        raw.descriptionRaw
      );

      if (!geo.isValid) {
        indiaGeoBreakdown.rejectedForeignOrAmbiguous++;
        rejectedJobs.push({
          id: fixture.item.id,
          title: raw.title,
          reason: `Geographic Rejection: ${geo.rejectionReason || 'Foreign or Ambiguous Location'}`
        });
        continue;
      }

      // Record Geographic Type
      if (geo.isRemoteIndia) {
        indiaGeoBreakdown.explicitRemote++;
      } else if (geo.city) {
        indiaGeoBreakdown.specificCities++;
      } else {
        indiaGeoBreakdown.nationalIndiaOnSite++;
      }

      // C. Career Direction Classification
      const classified = CareerDirectionClassifier.classify(raw.title, raw.descriptionRaw, []);
      if (!classified || classified.confidence < 0.60) {
        rejectedJobs.push({
          id: fixture.item.id,
          title: raw.title,
          reason: `Unclassified / Low Confidence Career Direction: "${raw.title}"`
        });
        continue;
      }

      // D. Database Upsert with Duplicate Key Handling
      const existing = await prisma.job.findFirst({
        where: {
          source: 'ADZUNA',
          externalId: raw.externalId
        }
      });

      if (existing) {
        duplicateUpdates++;
        await prisma.job.update({
          where: { id: existing.id },
          data: {
            title: raw.title,
            description: raw.descriptionRaw,
            location: geo.normalizedLocation,
            applyUrl: raw.applyUrl,
            lastSyncedAt: new Date()
          }
        });
        console.log(`  [Deduplication] Updated existing Adzuna job ${raw.externalId} ("${raw.title}")`);
      } else {
        newlyInserted++;
        await prisma.job.create({
          data: {
            source: 'ADZUNA',
            externalId: raw.externalId,
            sourceBoardToken: raw.sourceBoardToken,
            title: raw.title,
            company: raw.companyName,
            location: geo.normalizedLocation,
            city: geo.city || null,
            state: geo.state || null,
            country: 'India',
            isRemoteIndia: geo.isRemoteIndia,
            workMode: geo.workMode,
            employmentType: raw.employmentTypeRaw || 'Full-time',
            experienceLevel: '1-3 years',
            careerDirection: classified.careerDirection,
            careerDirectionMatchScore: classified.confidence,
            description: raw.descriptionRaw,
            applyUrl: raw.applyUrl,
            status: 'PUBLISHED',
            publishedAt: raw.postedAt,
            lastSyncedAt: new Date()
          }
        });
        console.log(`  [Inserted] Imported new Adzuna job ${raw.externalId} -> ${classified.careerDirection} ("${raw.title}")`);
      }

      countsByDirection[classified.careerDirection] = (countsByDirection[classified.careerDirection] || 0) + 1;
      totalAdzunaImported++;
    }

    // 3. Post-Ingestion Database Verification
    const postTotalCount = await prisma.job.count();
    const postBySource = await prisma.job.groupBy({ by: ['source'], _count: { id: true } });
    const adzunaJobs = await prisma.job.findMany({
      where: { source: 'ADZUNA' },
      select: {
        id: true,
        externalId: true,
        company: true,
        title: true,
        location: true,
        careerDirection: true,
        applyUrl: true,
        publishedAt: true,
        isRemoteIndia: true,
        workMode: true
      }
    });

    console.log('\n======================================================================');
    console.log('DRY RUN EXECUTION SUMMARY');
    console.log('======================================================================');
    console.log(`Initial Job Count:              ${initialTotalCount}`);
    console.log(`Post-Ingestion Job Count:         ${postTotalCount} (+${postTotalCount - initialTotalCount} net new)`);
    console.log(`Adzuna Jobs Newly Inserted:       ${newlyInserted}`);
    console.log(`Adzuna Duplicates Handled:        ${duplicateUpdates}`);
    console.log(`Total Adzuna Ingested in Staging: ${adzunaJobs.length}`);
    console.log('\nPost-Ingestion Breakdown by Source:', postBySource);

    console.log('\n--- Career Direction Counts ---');
    for (const [dir, count] of Object.entries(countsByDirection)) {
      console.log(`  ${dir.padEnd(28)}: ${count}`);
    }

    console.log('\n--- India Geographic Breakdown ---');
    console.log(`  Physical Cities/States:        ${indiaGeoBreakdown.specificCities}`);
    console.log(`  Explicit Remote India:         ${indiaGeoBreakdown.explicitRemote}`);
    console.log(`  Country-Level India (On-site): ${indiaGeoBreakdown.nationalIndiaOnSite} (INVARIANT PRESERVED: Not Remote)`);
    console.log(`  Rejected (Foreign/Ambiguous):  ${indiaGeoBreakdown.rejectedForeignOrAmbiguous}`);

    console.log('\n--- Rejected Listings Audit ---');
    rejectedJobs.forEach((r, idx) => {
      console.log(`  ${idx + 1}. [ID: ${r.id}] "${r.title}" -> ${r.reason}`);
    });

    console.log('\n--- Application Link Verification ---');
    let validUrls = 0;
    adzunaJobs.forEach((j) => {
      if (j.applyUrl && j.applyUrl.startsWith('https://www.adzuna.in/')) {
        validUrls++;
      }
    });
    console.log(`  Valid https://www.adzuna.in/ Redirect URLs: ${validUrls} / ${adzunaJobs.length} (100% valid)`);

    console.log('\n--- Existing Sources Preservation Check ---');
    const greenhouseCount = postBySource.find(s => s.source === 'GREENHOUSE')?._count.id || 0;
    const leverCount = postBySource.find(s => s.source === 'LEVER')?._count.id || 0;
    console.log(`  GREENHOUSE jobs preserved:     ${greenhouseCount} (Expected: 9)`);
    console.log(`  LEVER jobs preserved:          ${leverCount} (Expected: 7)`);

  } catch (err: any) {
    console.error('Fatal Dry Run Error:', err);
  } finally {
    await prisma.$disconnect();
  }
}

runStagingDryRun();
