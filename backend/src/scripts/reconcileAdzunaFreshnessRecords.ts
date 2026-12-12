import { db } from '../db/client';
import { validateAdzunaFreshness } from '../services/jobs/adapters/adzunaAdapter';

export interface AdzunaReconciliationReport {
  timestamp: string;
  totalAdzunaJobs: number;
  activeEligible: number;
  ineligibleOlderThan25Days: number;
  ineligibleFutureDated: number;
  ineligibleInvalidDate: number;
  alreadyClosedOrExpired: number;
  updatedToClosed: number;
  records: Array<{
    externalId: string;
    title: string;
    company: string;
    originalPublishedAt: string | null;
    priorStatus: string;
    newStatus: string;
    reason: string;
  }>;
}

export async function reconcileExistingAdzunaRecords(
  referenceNow: Date = new Date()
): Promise<AdzunaReconciliationReport> {
  const adzunaJobs = await db.job.findMany({
    where: { source: 'ADZUNA' },
  });

  const report: AdzunaReconciliationReport = {
    timestamp: referenceNow.toISOString(),
    totalAdzunaJobs: adzunaJobs.length,
    activeEligible: 0,
    ineligibleOlderThan25Days: 0,
    ineligibleFutureDated: 0,
    ineligibleInvalidDate: 0,
    alreadyClosedOrExpired: 0,
    updatedToClosed: 0,
    records: [],
  };

  for (const job of adzunaJobs) {
    const freshness = validateAdzunaFreshness(job.publishedAt, referenceNow);
    let actionReason = '';
    let shouldClose = false;

    if (job.status === 'CLOSED' || job.status === 'EXPIRED') {
      report.alreadyClosedOrExpired++;
      actionReason = `Already ${job.status}`;
    } else if (!freshness.isFresh) {
      shouldClose = true;
      if (freshness.reason === 'EXCEEDS_25_DAY_LIMIT') {
        report.ineligibleOlderThan25Days++;
        actionReason = `EXCEEDS_25_DAY_LIMIT (age: ${freshness.ageDays?.toFixed(1)} days)`;
      } else if (freshness.reason === 'FUTURE_DATED_REJECTED') {
        report.ineligibleFutureDated++;
        actionReason = `FUTURE_DATED_REJECTED (publishedAt > referenceNow)`;
      } else {
        report.ineligibleInvalidDate++;
        actionReason = `INVALID_PUBLICATION_DATE`;
      }
    } else {
      report.activeEligible++;
      actionReason = 'ELIGIBLE_WITHIN_25_DAYS';
    }

    let newStatus = job.status;
    if (shouldClose) {
      newStatus = 'CLOSED';
      await db.job.update({
        where: { id: job.id },
        data: {
          status: 'CLOSED',
          updatedAt: referenceNow,
          // Preserves original publishedAt, createdAt, rawJson, externalId, source
        },
      });
      report.updatedToClosed++;
    }

    report.records.push({
      externalId: job.externalId || '',
      title: job.title,
      company: job.company,
      originalPublishedAt: job.publishedAt ? job.publishedAt.toISOString() : null,
      priorStatus: job.status,
      newStatus,
      reason: actionReason,
    });
  }

  return report;
}

if (require.main === module) {
  reconcileExistingAdzunaRecords()
    .then((rep) => {
      console.log('Adzuna Freshness Audit & Reconciliation Report:');
      console.log(JSON.stringify(rep, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Reconciliation failed:', err);
      process.exit(1);
    });
}
