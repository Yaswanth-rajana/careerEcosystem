import { db } from '../../db/client';
import { GreenhouseAdapter } from './adapters/greenhouseAdapter';
import { LeverAdapter } from './adapters/leverAdapter';
import { AdzunaAdapter, AdzunaQuotaManager } from './adapters/adzunaAdapter';
import { JobvettaAdapter, JobvettaQuotaManager } from './adapters/jobvettaAdapter';
import { getAllScheduledSyncTargets, getEmployerById } from './employerRegistry';
import { IndiaGeoValidator } from './indiaGeoValidator';
import { JobEligibilityValidator } from './jobEligibilityValidator';
import { TaxonomyClassifier } from './taxonomy/taxonomyClassifier';
import { ExperienceLevelClassifier } from './experienceLevelClassifier';
import { JobExpirationService } from '../jobExpirationService';
import { DistributedSyncLockService, SyncConflictError, AmbiguousWriteInFlightError } from './distributedSyncLockService';
import { AuditService, SYSTEM_AUDIT_ACTOR } from '../auditService';
import { RawJobPayload, VerifiedEmployerConfig } from './types';
import { IngestionTelemetryService, EmployerSyncTelemetry } from './telemetry/ingestionTelemetryService';
import {
  normalizeJobDescription,
  stripHtmlToPlainText,
  assessDescriptionCompleteness,
  shouldReplaceStoredDescription,
} from './jobDescriptionNormalizer';
import { AutomatedJobVerificationService, DuplicateCandidate } from './automatedJobVerificationService';
import { AdminJobReviewService } from './adminJobReviewService';

export interface IngestionEmployerResult {
  employerId: string;
  employerName: string;
  provider: string;
  boardToken: string;
  success: boolean;
  totalFetched: number;
  addedCount: number;
  updatedCount: number;
  staleCount: number;
  closedCount: number;
  discardedNonIndia: number;
  discardedUnclassified: number;
  error?: string;
  telemetry?: EmployerSyncTelemetry;
}

export interface IngestionSyncSummary {
  timestamp: string;
  durationMs: number;
  employersSynced: number;
  totalJobsFetched: number;
  totalJobsAdded: number;
  totalJobsUpdated: number;
  totalJobsStale: number;
  totalJobsClosed: number;
  totalDiscardedNonIndia: number;
  totalDiscardedUnclassified: number;
  results: IngestionEmployerResult[];
}

export interface IngestionExecutionContext {
  runDeadline?: number;
  globalLockKey?: string;
  globalWorkerId?: string;
  employerLockKey?: string;
  employerWorkerId?: string;
}

export class JobIngestionService {
  private static greenhouse = new GreenhouseAdapter();
  private static lever = new LeverAdapter();
  private static adzuna = new AdzunaAdapter();
  private static jobvetta = new JobvettaAdapter();

  static readonly DEFAULT_GLOBAL_SYNC_TIMEOUT_MS = 240000; // 4 minutes (safely within 300s serverless limit and 600s lock lease)
  static readonly SAFETY_BUFFER_MS = 30000; // 30 seconds buffer
  static readonly DEFAULT_EMPLOYER_FETCH_TIMEOUT_MS = 60000; // 60 seconds adapter fetch timeout
  static readonly MAX_STANDALONE_EMPLOYER_TIMEOUT_MS = 240000; // 4 minutes maximum standalone timeout (strictly caps effective budget at 210s)
  static readonly DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS = 240000; // 4 minutes standalone employer lifecycle timeout (safely within 300s lock lease)
  static readonly DEFAULT_EMPLOYER_SYNC_TIMEOUT_MS = 60000; // Backwards-compatible alias for adapter fetch timeout
  static readonly MIN_EMPLOYER_BUDGET_MS = 15000; // 15 seconds minimum required to begin employer sync
  private static inMemoryProviderRuns = new Map<string, number>();

  static isProviderSyncEnabled(provider: VerifiedEmployerConfig['provider']): boolean {
    const raw = process.env[`${provider}_SYNC_ENABLED`];
    if (raw !== undefined && raw.trim().toLowerCase() === 'false') {
      return false;
    }
    return true;
  }

  static getProviderSyncIntervalHours(provider: VerifiedEmployerConfig['provider']): number {
    const raw = process.env[`${provider}_SYNC_INTERVAL_HOURS`];
    if (raw !== undefined && raw.trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return parsed;
      }
    }
    return provider === 'JOBVETTA' ? 24 : 6;
  }

  private static async isProviderDueForSync(
    provider: VerifiedEmployerConfig['provider'],
    now: Date,
    ignoreCooldown: boolean = false
  ): Promise<{ due: boolean; reason?: string }> {
    if (!this.isProviderSyncEnabled(provider)) {
      return { due: false, reason: `Provider ${provider} disabled via ${provider}_SYNC_ENABLED=false` };
    }
    if (provider === 'ADZUNA' && !this.adzuna.isConfigured()) {
      return { due: false, reason: 'Adzuna API credentials not configured' };
    }
    if (provider === 'JOBVETTA' && !this.jobvetta.isConfigured()) {
      return { due: false, reason: 'Jobvetta API key not configured' };
    }

    if (ignoreCooldown) {
      return { due: true };
    }

    const intervalHours = this.getProviderSyncIntervalHours(provider);
    if (intervalHours <= 0) {
      return { due: true };
    }

    // 5-minute jitter tolerance so 6h/24h cron triggers firing slightly early are not skipped
    const minIntervalMs = Math.max(0, intervalHours * 3600_000 - 5 * 60_000);
    let lastRunMs = this.inMemoryProviderRuns.get(provider) || 0;

    if (process.env.NODE_ENV !== 'test' && process.env.DISABLE_PERSISTENT_QUOTA !== 'true') {
      try {
        const res: any = await db.$runCommandRaw({
          find: 'provider_schedule_state',
          filter: { _id: `provider:${provider}` },
          limit: 1,
          maxTimeMS: 2000,
        });
        const doc = res?.cursor?.firstBatch?.[0];
        if (doc?.lastRunAt) {
          const parsedMs = new Date(doc.lastRunAt).getTime();
          if (Number.isFinite(parsedMs)) {
            lastRunMs = Math.max(lastRunMs, parsedMs);
          }
        }
      } catch {
        // Non-fatal: fall back to in-memory timestamp
      }
    }

    if (lastRunMs > 0 && now.getTime() - lastRunMs < minIntervalMs) {
      return {
        due: false,
        reason: `Provider ${provider} synced recently (interval=${intervalHours}h)`,
      };
    }

    return { due: true };
  }

  private static async recordProviderSyncRun(
    provider: VerifiedEmployerConfig['provider'],
    now: Date
  ): Promise<void> {
    this.inMemoryProviderRuns.set(provider, now.getTime());
    if (process.env.NODE_ENV === 'test' || process.env.DISABLE_PERSISTENT_QUOTA === 'true') {
      return;
    }
    try {
      await db.$runCommandRaw({
        update: 'provider_schedule_state',
        updates: [
          {
            q: { _id: `provider:${provider}` },
            u: { $set: { lastRunAt: now, utcDate: now.toISOString().slice(0, 10) } },
            upsert: true,
          },
        ],
        maxTimeMS: 2000,
      });
    } catch {
      // Non-fatal schedule telemetry write
    }
  }

  /**
   * Cleans HTML markup into readable text and extracts sections.
   * Delegates to authoritative stripHtmlToPlainText for safe single-pass entity decoding
   * and clean tag stripping.
   */
  static cleanHtml(html: string): string {
    return stripHtmlToPlainText(html);
  }

  /**
   * Extracts bullet points from job description content for responsibilities and requirements.
   */
  static extractBulletPoints(text: string, headerPattern: RegExp): string[] {
    const lines = text.split('\n');
    const bullets: string[] = [];
    let capturing = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (headerPattern.test(trimmed)) {
        capturing = true;
        continue;
      }

      if (capturing) {
        if (/^[A-Z][a-zA-Z\s]{3,30}:$/.test(trimmed) && !headerPattern.test(trimmed)) {
          break; // Next section began
        }
        if (trimmed.startsWith('•') || trimmed.startsWith('-') || trimmed.startsWith('*')) {
          const item = trimmed.replace(/^[•\-\*]\s*/, '').trim();
          if (item.length > 5) {
            bullets.push(item);
          }
        }
      }
    }

    return bullets.slice(0, 10);
  }

  /**
   * Synchronizes all active verified employers sequentially with rate-limit protection.
   * Protected by distributed database-backed lock, lease validity checks, and bounded execution timeout.
   */
  static async syncAllActiveEmployers(options?: {
    maxDurationMs?: number;
    safetyBufferMs?: number;
    minEmployerBudgetMs?: number;
    providers?: Array<VerifiedEmployerConfig['provider']>;
    ignoreCooldown?: boolean;
  }): Promise<IngestionSyncSummary> {
    const globalTimeout =
      options?.maxDurationMs ||
      Number(process.env.INGESTION_MAX_EXECUTION_DURATION_MS) ||
      this.DEFAULT_GLOBAL_SYNC_TIMEOUT_MS;
    const safetyBuffer = options?.safetyBufferMs ?? this.SAFETY_BUFFER_MS;
    const minEmployerBudget = options?.minEmployerBudgetMs ?? this.MIN_EMPLOYER_BUDGET_MS;

    return DistributedSyncLockService.withLock('GLOBAL_SYNC', 600000, async (globalWorkerId) => {
      const startTime = Date.now();
      const runDeadline = startTime + globalTimeout - safetyBuffer;
      const activeEmployers = getAllScheduledSyncTargets().filter(
        (emp) => !options?.providers || options.providers.includes(emp.provider)
      );
      const results: IngestionEmployerResult[] = [];

      // Pre-evaluate provider-level schedule gates (enabled, configured, cooldown interval)
      const providerGateCache = new Map<string, { due: boolean; reason?: string }>();
      const providersSucceeded = new Set<VerifiedEmployerConfig['provider']>();
      const nowDate = new Date();
      for (const emp of activeEmployers) {
        if (!providerGateCache.has(emp.provider)) {
          providerGateCache.set(
            emp.provider,
            await this.isProviderDueForSync(emp.provider, nowDate, Boolean(options?.ignoreCooldown))
          );
        }
      }

      for (let i = 0; i < activeEmployers.length; i++) {
        const employer = activeEmployers[i];

        const gate = providerGateCache.get(employer.provider);
        if (gate && !gate.due) {
          console.log(`[JobIngestionService] Skipping ${employer.provider} target "${employer.boardToken}": ${gate.reason}`);
          results.push({
            employerId: employer.id,
            employerName: employer.name,
            provider: employer.provider,
            boardToken: employer.boardToken,
            success: false,
            totalFetched: 0,
            addedCount: 0,
            updatedCount: 0,
            staleCount: 0,
            closedCount: 0,
            discardedNonIndia: 0,
            discardedUnclassified: 0,
            error: `Skipped: ${gate.reason}`,
          });
          continue;
        }

        // Enforce provider-specific daily request budgets before acquiring locks or fetching
        if (employer.provider === 'JOBVETTA') {
          const jvState = await JobvettaQuotaManager.getPersistentQuotaState();
          const scheduledBudget = JobvettaQuotaManager.getScheduledDailyBudget();
          if (jvState.requestsMadeToday >= scheduledBudget || jvState.quotaRemaining <= 0) {
            const msg = `Jobvetta daily scheduled budget reached (${jvState.requestsMadeToday}/${scheduledBudget}; hard cap 25/day UTC)`;
            console.warn(`[JobIngestionService] Skipping "${employer.boardToken}": ${msg}`);
            results.push({
              employerId: employer.id,
              employerName: employer.name,
              provider: employer.provider,
              boardToken: employer.boardToken,
              success: false,
              totalFetched: 0,
              addedCount: 0,
              updatedCount: 0,
              staleCount: 0,
              closedCount: 0,
              discardedNonIndia: 0,
              discardedUnclassified: 0,
              error: `Skipped: ${msg}`,
            });
            continue;
          }
        } else if (employer.provider === 'ADZUNA') {
          const adzState = await AdzunaQuotaManager.getPersistentQuotaState();
          if (adzState.quotaRemaining <= 0) {
            const msg = `Adzuna daily UTC budget reached (${adzState.requestsMadeToday}/${adzState.maxDailyRequests})`;
            console.warn(`[JobIngestionService] Skipping "${employer.boardToken}": ${msg}`);
            results.push({
              employerId: employer.id,
              employerName: employer.name,
              provider: employer.provider,
              boardToken: employer.boardToken,
              success: false,
              totalFetched: 0,
              addedCount: 0,
              updatedCount: 0,
              staleCount: 0,
              closedCount: 0,
              discardedNonIndia: 0,
              discardedUnclassified: 0,
              error: `Skipped: ${msg}`,
            });
            continue;
          }
        }

        // 1. Verify global lock lease is still valid and unexpired before processing next employer
        const globalLockValid = await DistributedSyncLockService.isLockValid('GLOBAL_SYNC', globalWorkerId);
        if (!globalLockValid) {
          console.error(
            `[JobIngestionService] CRITICAL: GLOBAL_SYNC lock lease expired or was revoked. Halting ingestion to prevent concurrent writes.`
          );
          throw new SyncConflictError(
            'GLOBAL_SYNC lock lease expired or was revoked during execution. Halting ingestion to prevent concurrent writes.',
            'GLOBAL_SYNC',
            globalWorkerId
          );
        }

        // 2. Execution Deadline Guard:
        // Ensure remaining time budget is sufficient for bounded work (at least minEmployerBudget)
        const remainingMs = runDeadline - Date.now();
        if (remainingMs < minEmployerBudget) {
          console.warn(
            `[JobIngestionService] Insufficient execution budget remaining (${remainingMs}ms < ${minEmployerBudget}ms threshold). Halting batch to preserve lock lease and serverless execution safety.`
          );
          for (let j = i; j < activeEmployers.length; j++) {
            const skipped = activeEmployers[j];
            results.push({
              employerId: skipped.id,
              employerName: skipped.name,
              provider: skipped.provider,
              boardToken: skipped.boardToken,
              success: false,
              totalFetched: 0,
              addedCount: 0,
              updatedCount: 0,
              staleCount: 0,
              closedCount: 0,
              discardedNonIndia: 0,
              discardedUnclassified: 0,
              error: 'Skipped: Insufficient execution budget to start employer sync',
            });
          }
          break;
        }

        // Polite delay between employer boards to prevent rate limits
        if (i > 0) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }

        // 3. Acquire per-employer lock to guarantee mutual exclusion against concurrent single-employer triggers
        const employerLockKey = `EMPLOYER_SYNC:${employer.id}`;
        const employerWorkerId = DistributedSyncLockService.generateWorkerId('batch');
        const employerLockAcquired = await DistributedSyncLockService.acquireLock(
          employerLockKey,
          300000,
          employerWorkerId
        );

        if (!employerLockAcquired) {
          console.warn(
            `[JobIngestionService] Skipping employer "${employer.name}": per-employer lock "${employerLockKey}" already held by another runner.`
          );
          results.push({
            employerId: employer.id,
            employerName: employer.name,
            provider: employer.provider,
            boardToken: employer.boardToken,
            success: false,
            totalFetched: 0,
            addedCount: 0,
            updatedCount: 0,
            staleCount: 0,
            closedCount: 0,
            discardedNonIndia: 0,
            discardedUnclassified: 0,
            error: `Skipped: Per-employer lock "${employerLockKey}" already held by another runner`,
          });
          continue;
        }

        let batchEmployerError: any = null;
        try {
          const res = await this.executeSyncEmployer(employer, {
            runDeadline,
            globalLockKey: 'GLOBAL_SYNC',
            globalWorkerId,
            employerLockKey,
            employerWorkerId,
          });
          results.push(res);
          if (res.success) {
            providersSucceeded.add(employer.provider);
          }
        } catch (err: any) {
          batchEmployerError = err;
          if (err instanceof SyncConflictError || err instanceof AmbiguousWriteInFlightError) {
            throw err;
          }
          console.error(`[JobIngestionService] Batch error syncing employer "${employer.name}":`, err?.message || err);
          results.push({
            employerId: employer.id,
            employerName: employer.name,
            provider: employer.provider,
            boardToken: employer.boardToken,
            success: false,
            totalFetched: 0,
            addedCount: 0,
            updatedCount: 0,
            staleCount: 0,
            closedCount: 0,
            discardedNonIndia: 0,
            discardedUnclassified: 0,
            error: err?.message || 'Unexpected employer sync failure',
          });
        } finally {
          if (batchEmployerError && this.isAmbiguousDatabaseWriteError(batchEmployerError)) {
            console.warn(
              `[JobIngestionService] Entering PERSISTENT QUARANTINE for employer lock "${employerLockKey}" due to ambiguous write in batch.`
            );
            await DistributedSyncLockService.setQuarantine(
              employerLockKey,
              employerWorkerId,
              `Ambiguous database write in batch sync: ${batchEmployerError?.message || batchEmployerError}`
            );
          } else {
            await DistributedSyncLockService.releaseLock(employerLockKey, employerWorkerId);
          }
        }
      }

      for (const provider of Array.from(providersSucceeded)) {
        await this.recordProviderSyncRun(provider, new Date());
      }

      const durationMs = Date.now() - startTime;

      return {
        timestamp: new Date().toISOString(),
        durationMs,
        employersSynced: results.filter((r) => r.success).length,
        totalJobsFetched: results.reduce((acc, r) => acc + r.totalFetched, 0),
        totalJobsAdded: results.reduce((acc, r) => acc + r.addedCount, 0),
        totalJobsUpdated: results.reduce((acc, r) => acc + r.updatedCount, 0),
        totalJobsStale: results.reduce((acc, r) => acc + r.staleCount, 0),
        totalJobsClosed: results.reduce((acc, r) => acc + r.closedCount, 0),
        totalDiscardedNonIndia: results.reduce((acc, r) => acc + r.discardedNonIndia, 0),
        totalDiscardedUnclassified: results.reduce((acc, r) => acc + r.discardedUnclassified, 0),
        results,
      };
    });
  }

  /**
   * Alias for syncAllActiveEmployers
   */
  static async syncAllVerifiedEmployers(options?: {
    maxDurationMs?: number;
    safetyBufferMs?: number;
  }): Promise<IngestionSyncSummary> {
    return this.syncAllActiveEmployers(options);
  }

  /**
   * Resolves and bounds the standalone employer execution timeout.
   * Guaranteed safety bounds:
   * - Cannot exceed MAX_STANDALONE_EMPLOYER_TIMEOUT_MS (240,000ms), ensuring effective execution budget
   *   (timeout - safetyBuffer) is strictly capped at 210 seconds (210,000ms).
   * - Preserves a mandatory 90-second safety margin prior to the 5-minute (300,000ms) employer lock TTL.
   * - Non-numeric, NaN, negative, zero, or malformed inputs fail safely to DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS (240,000ms).
   */
  static resolveStandaloneTimeout(optionsTimeout?: number): number {
    let candidate: number | undefined = optionsTimeout;

    if (candidate === undefined) {
      const rawEnv = process.env.STANDALONE_EMPLOYER_SYNC_TIMEOUT_MS;
      if (rawEnv !== undefined && typeof rawEnv === 'string' && rawEnv.trim() !== '') {
        const parsed = Number(rawEnv);
        if (Number.isFinite(parsed)) {
          candidate = parsed;
        }
      }
    }

    // Fail-safe default if candidate is missing, NaN, non-finite, zero, or negative
    if (candidate === undefined || !Number.isFinite(candidate) || candidate <= 0) {
      return this.DEFAULT_STANDALONE_EMPLOYER_TIMEOUT_MS;
    }

    // Upper bound cap: cannot exceed 240,000ms
    return Math.min(candidate, this.MAX_STANDALONE_EMPLOYER_TIMEOUT_MS);
  }

  /**
   * Identifies ambiguous database write errors where an in-flight command was dispatched
   * over the TCP socket, but connection dropped or timed out before server acknowledgement.
   */
  static isAmbiguousDatabaseWriteError(err: any): boolean {
    if (!err) return false;
    const msg = (err.message || '').toLowerCase();
    const name = (err.name || '').toLowerCase();
    const code = String(err.code || '');

    return (
      code === 'ECONNRESET' ||
      code === 'ETIMEDOUT' ||
      code === 'EPIPE' ||
      msg.includes('socket timeout') ||
      msg.includes('socket hang up') ||
      msg.includes('connection lost') ||
      msg.includes('econnreset') ||
      msg.includes('server selection timeout') ||
      name.includes('prismaclientinitializationerror') ||
      (name.includes('prismaclientknownrequesterror') && (code === 'P2010' || code === 'P2024'))
    );
  }

  /**
   * Synchronizes jobs for a single employer by ID or config.
   * Protected by per-employer distributed database-backed lock.
   */
  static async syncEmployer(
    employerOrId: string | VerifiedEmployerConfig,
    options?: { maxDurationMs?: number; safetyBufferMs?: number }
  ): Promise<IngestionEmployerResult> {
    const employerId = typeof employerOrId === 'string' ? employerOrId : employerOrId.id;
    const employerLockKey = `EMPLOYER_SYNC:${employerId}`;
    const timeoutMs = this.resolveStandaloneTimeout(options?.maxDurationMs);
    const safetyBuffer =
      options?.safetyBufferMs !== undefined && Number.isFinite(options.safetyBufferMs) && options.safetyBufferMs >= 0
        ? options.safetyBufferMs
        : this.SAFETY_BUFFER_MS;
    // Guaranteed hard cap: effective budget can NEVER exceed 210,000ms (210 seconds)
    const effectiveBudget = Math.min(210000, Math.max(0, timeoutMs - safetyBuffer));
    const runDeadline = Date.now() + effectiveBudget;

    return DistributedSyncLockService.withLock(
      employerLockKey,
      300000,
      async (employerWorkerId) => {
        return this.executeSyncEmployer(employerOrId, {
          runDeadline,
          employerLockKey,
          employerWorkerId,
        });
      },
      {
        retainLockOnError: (err) => this.isAmbiguousDatabaseWriteError(err),
      }
    );
  }

  /**
   * Helper that executes a database mutation within the Two-Phase Write-Intent safety envelope.
   * Ensures that a durable writeInFlight marker is persisted in MongoDB BEFORE the Prisma mutation is sent.
   */
  private static async executeGuardedMutation<T>(
    context: IngestionExecutionContext | undefined,
    opSummary: string,
    mutation: () => Promise<T>
  ): Promise<T> {
    return DistributedSyncLockService.executeWithWriteInFlight(
      context?.employerLockKey,
      context?.employerWorkerId,
      opSummary,
      mutation,
      (err) => this.isAmbiguousDatabaseWriteError(err)
    );
  }

  /**
   * Internal execution of employer sync.
   */
  private static async executeSyncEmployer(
    employerOrId: string | VerifiedEmployerConfig,
    context?: IngestionExecutionContext
  ): Promise<IngestionEmployerResult> {
    const employer = typeof employerOrId === 'string'
      ? getEmployerById(employerOrId)
      : employerOrId;

    if (!employer) {
      return {
        employerId: typeof employerOrId === 'string' ? employerOrId : 'unknown',
        employerName: 'Unknown',
        provider: 'UNKNOWN',
        boardToken: 'unknown',
        success: false,
        totalFetched: 0,
        addedCount: 0,
        updatedCount: 0,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia: 0,
        discardedUnclassified: 0,
        error: 'Employer not found in registry',
      };
    }

    if (!employer.isActive) {
      return {
        employerId: employer.id,
        employerName: employer.name,
        provider: employer.provider,
        boardToken: employer.boardToken,
        success: false,
        totalFetched: 0,
        addedCount: 0,
        updatedCount: 0,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia: 0,
        discardedUnclassified: 0,
        error: `Employer board is disabled: ${employer.verificationNotes || 'Unverified ATS identifier'}`,
      };
    }

    const isDeadlineExceeded = (): boolean => {
      if (!context?.runDeadline) return false;
      return Date.now() >= context.runDeadline;
    };

    const verifyLockLeases = async (): Promise<boolean> => {
      if (context?.globalLockKey && context?.globalWorkerId) {
        const valid = await DistributedSyncLockService.isLockValid(context.globalLockKey, context.globalWorkerId);
        if (!valid) return false;
      }
      if (context?.employerLockKey && context?.employerWorkerId) {
        const valid = await DistributedSyncLockService.isLockValid(context.employerLockKey, context.employerWorkerId);
        if (!valid) return false;
      }
      return true;
    };

    // Safe Boundary 1: Check deadline & lock validity before starting fetch
    if (isDeadlineExceeded()) {
      return {
        employerId: employer.id,
        employerName: employer.name,
        provider: employer.provider,
        boardToken: employer.boardToken,
        success: false,
        totalFetched: 0,
        addedCount: 0,
        updatedCount: 0,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia: 0,
        discardedUnclassified: 0,
        error: 'Skipped: Execution deadline reached before starting employer fetch',
      };
    }

    if (!(await verifyLockLeases())) {
      throw new SyncConflictError(
        'Lock lease expired or was revoked before starting employer fetch.',
        context?.globalLockKey || context?.employerLockKey || 'UNKNOWN_LOCK'
      );
    }

    let rawJobs: RawJobPayload[] = [];
    const collector = IngestionTelemetryService.createCollector(employer);
    const fetchTimeoutLimit =
      Number(process.env.EMPLOYER_FETCH_TIMEOUT_MS) ||
      Number(process.env.EMPLOYER_SYNC_TIMEOUT_MS) ||
      this.DEFAULT_EMPLOYER_FETCH_TIMEOUT_MS;

    const remainingBudgetMs = context?.runDeadline ? Math.max(0, context.runDeadline - Date.now()) : fetchTimeoutLimit;
    const effectiveFetchTimeoutMs = Math.min(fetchTimeoutLimit, remainingBudgetMs);

    // 1. Fetch raw jobs using the verified provider adapter with transport-level cancellation
    const abortController = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    if (effectiveFetchTimeoutMs > 0) {
      timer = setTimeout(() => {
        abortController.abort(new Error(`Employer fetch timed out after ${effectiveFetchTimeoutMs}ms`));
      }, effectiveFetchTimeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    } else {
      abortController.abort(new Error('Execution deadline already exhausted'));
    }

    try {
      if (employer.provider === 'GREENHOUSE') {
        rawJobs = await this.greenhouse.fetchJobsForEmployer(employer.boardToken, employer.name, {
          signal: abortController.signal,
          timeoutMs: effectiveFetchTimeoutMs,
        });
        collector.recordFetchResult(rawJobs, this.greenhouse.getLastFetchMetrics?.() || undefined);
      } else if (employer.provider === 'LEVER') {
        rawJobs = await this.lever.fetchJobsForEmployer(employer.boardToken, employer.name, {
          signal: abortController.signal,
          timeoutMs: effectiveFetchTimeoutMs,
        });
        collector.recordFetchResult(rawJobs, this.lever.getLastFetchMetrics?.() || undefined);
      } else if (employer.provider === 'ADZUNA') {
        if (!this.adzuna.isConfigured()) {
          throw new Error('Adzuna adapter is not configured in environment.');
        }
        rawJobs = await this.adzuna.fetchJobsForCareerDirection(employer.boardToken, {
          signal: abortController.signal,
          timeoutMs: effectiveFetchTimeoutMs,
        });
        collector.recordFetchResult(rawJobs, this.adzuna.getLastFetchMetrics?.() || undefined);
      } else if (employer.provider === 'JOBVETTA') {
        if (!this.jobvetta.isConfigured()) {
          throw new Error('Jobvetta adapter is not configured in environment.');
        }
        rawJobs = await this.jobvetta.fetchJobsForCareerDirection(employer.boardToken, {
          signal: abortController.signal,
          timeoutMs: effectiveFetchTimeoutMs,
        });
        collector.recordFetchResult(rawJobs, this.jobvetta.getLastFetchMetrics?.() || undefined);
      } else {
        throw new Error(`Unsupported provider: ${employer.provider}`);
      }
    } catch (fetchError: any) {
      const adapterMetrics =
        employer.provider === 'GREENHOUSE'
          ? this.greenhouse.getLastFetchMetrics?.() || undefined
          : employer.provider === 'LEVER'
          ? this.lever.getLastFetchMetrics?.() || undefined
          : employer.provider === 'ADZUNA'
          ? this.adzuna.getLastFetchMetrics?.() || undefined
          : this.jobvetta.getLastFetchMetrics?.() || undefined;
      collector.recordFetchFailure(fetchError.message, adapterMetrics);
      const telemetryRecord = collector.buildTelemetry(fetchError.message);
      try {
        IngestionTelemetryService.recordSync(telemetryRecord);
      } catch (telErr: any) {
        console.error('[JobIngestionService] Telemetry recording failed on fetch failure:', telErr);
      }

      // Rule: Failed, incomplete, or timed-out employer syncs must NEVER trigger reconciliation
      return {
        employerId: employer.id,
        employerName: employer.name,
        provider: employer.provider,
        boardToken: employer.boardToken,
        success: false,
        totalFetched: 0,
        addedCount: 0,
        updatedCount: 0,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia: 0,
        discardedUnclassified: 0,
        error: `Fetch failed: ${fetchError.message}`,
        telemetry: telemetryRecord,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }

    // Safe Boundary 2: Check deadline & lock validity after fetch (before processing jobs)
    if (isDeadlineExceeded()) {
      console.warn(
        `[JobIngestionService] Execution deadline reached after fetching employer "${employer.name}". Halting before job processing; skipping reconciliation.`
      );
      const postFetchTelemetry = collector.buildTelemetry('Execution deadline reached after fetch');
      try {
        IngestionTelemetryService.recordSync(postFetchTelemetry);
      } catch (telErr: any) {
        console.error('[JobIngestionService] Telemetry recording failed on post-fetch deadline:', telErr);
      }
      return {
        employerId: employer.id,
        employerName: employer.name,
        provider: employer.provider,
        boardToken: employer.boardToken,
        success: false,
        totalFetched: rawJobs.length,
        addedCount: 0,
        updatedCount: 0,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia: 0,
        discardedUnclassified: 0,
        error: 'Halted: Execution deadline reached after fetch; skipped job processing and reconciliation',
        telemetry: postFetchTelemetry,
      };
    }

    if (!(await verifyLockLeases())) {
      throw new SyncConflictError(
        'Lock lease expired or was revoked after employer fetch.',
        context?.globalLockKey || context?.employerLockKey || 'UNKNOWN_LOCK'
      );
    }

    let addedCount = 0;
    let updatedCount = 0;
    let staleCount = 0;
    let closedCount = 0;
    let discardedNonIndia = 0;
    let discardedUnclassified = 0;
    let normalizedCount = 0;
    let verifiedCount = 0;
    let autoPublishedCount = 0;
    let suppressedRetryCount = 0;
    let rejectedCount = 0;
    let duplicateCount = 0;

    // Load active published candidates once for O(1) in-memory cross-provider duplicate checks
    let existingActiveCandidates: DuplicateCandidate[] = [];
    try {
      existingActiveCandidates = await db.job.findMany({
        where: { status: 'PUBLISHED', classificationOutcome: 'AUTO_CLASSIFIED' },
        select: { id: true, source: true, externalId: true, title: true, company: true, city: true },
      });
    } catch {
      existingActiveCandidates = [];
    }
    const syncErrors: string[] = [];

    const activeExternalIds = new Set<string>();
    const now = new Date();
    let processingIncomplete = false;

    // 2. Process, validate, and upsert each job
    for (const raw of rawJobs) {
      if (isDeadlineExceeded()) {
        console.warn(
          `[JobIngestionService] Execution deadline reached during job processing for "${employer.name}". Halting job processing loop; skipping reconciliation.`
        );
        processingIncomplete = true;
        break;
      }
      collector.recordDataQuality(raw);

      // A. Stage A Job Eligibility Validation
      const eligibility = JobEligibilityValidator.validate(raw, employer);
      collector.recordStageA(raw, eligibility);

      // Handle Stage A INELIGIBLE
      if (eligibility.outcome === 'INELIGIBLE') {
        if (
          eligibility.exclusionReason === 'FOREIGN_LOCATION' ||
          eligibility.exclusionReason === 'REMOTE_EXCLUDES_INDIA'
        ) {
          discardedNonIndia++;
        } else {
          discardedUnclassified++;
        }

        // Immediate Delisting Invariant:
        // If an existing job in DB is re-evaluated as ineligible, close it immediately!
        const existingIneligible = await db.job.findFirst({
          where: { source: raw.source, externalId: raw.externalId },
          select: { id: true, status: true },
        });

        if (existingIneligible && existingIneligible.status !== 'CLOSED') {
          await this.executeGuardedMutation(
            context,
            `job.update:ineligible:${raw.source}:${raw.externalId}`,
            () =>
              db.job.update({
                where: { id: existingIneligible.id },
                data: {
                  status: 'CLOSED',
                  consecutiveMissingSyncs: 0,
                  lastSyncedAt: now,
                },
              })
          );
          closedCount++;
          collector.recordOutcome('closed');
        }
        continue;
      }

      // Handle Stage A NEEDS_HUMAN_REVIEW
      if (eligibility.outcome === 'NEEDS_HUMAN_REVIEW') {
        const cleanDesc = this.cleanHtml(raw.descriptionRaw);
        const normalizedDescription = normalizeJobDescription(raw.descriptionRaw);
        const titleLower = raw.title.toLowerCase();
        const skillsDetected = this.detectSkills(titleLower + ' ' + cleanDesc);
        const experienceLevel = ExperienceLevelClassifier.classify(
          raw.title,
          raw.employmentTypeRaw || '',
          cleanDesc.slice(0, 1000)
        );
        const responsibilities = this.extractBulletPoints(cleanDesc, /responsibilit|what you('ll| will) do|role overview|scope/i);
        const requirements = this.extractBulletPoints(cleanDesc, /requirement|what you('ll| will) need|qualifications|must have|skills/i);

        const geoNorm = eligibility.geoData?.normalizedLocation || raw.locationRaw || 'India';
        const isRemote = eligibility.geoData?.isRemoteIndia || false;
        const workMode = eligibility.geoData?.workMode || 'On-site';

        const existingReview = await db.job.findFirst({
          where: { source: raw.source, externalId: raw.externalId },
        });

        let savedJobId: string | null = null;
        let previousStatus = existingReview?.status;

        try {
          if (existingReview) {
            const updated = await this.executeGuardedMutation(
              context,
              `job.update:review:${raw.source}:${raw.externalId}`,
              () =>
                db.job.update({
                  where: { id: existingReview.id },
                  data: {
                    title: raw.title,
                    location: geoNorm,
                    city: eligibility.geoData?.city || null,
                    state: eligibility.geoData?.state || null,
                    isRemoteIndia: isRemote,
                    workMode,
                    employmentType: raw.employmentTypeRaw || existingReview.employmentType || 'Full-time',
                    experienceLevel,
                    skills: skillsDetected.length > 0 ? skillsDetected : existingReview.skills,
                    applyUrl: raw.applyUrl,
                    sourceBoardToken: raw.sourceBoardToken,
                    consecutiveMissingSyncs: 0,
                    lastSyncedAt: now,
                    status: 'SUPPRESSED',
                    classificationOutcome: 'SUPPRESSED_RETRY',
                    expiresAt: null,
                    jobVerified: false,
                    companyVerified: true,
                  },
                })
            );
            savedJobId = updated.id;
            collector.recordOutcome('updated');
            suppressedRetryCount++;
            try {
              await AdminJobReviewService.upsertRetryQueueItem({
                jobId: updated.id,
                source: raw.source,
                externalId: raw.externalId,
                title: raw.title,
                company: employer.name,
                location: geoNorm,
                publishedAt: raw.postedAt || null,
                applyUrl: raw.applyUrl,
                reasonCodes: [
                  eligibility.reviewReason === 'AMBIGUOUS_EMPLOYER'
                    ? 'EMPLOYER_UNVERIFIED'
                    : 'LOCATION_UNVERIFIED',
                ],
                evidence: { stageAEvidence: eligibility.evidence },
              });
            } catch { /* non-blocking retry queue persistence */ }
          } else {
            const created = await this.executeGuardedMutation(
              context,
              `job.create:review:${raw.source}:${raw.externalId}`,
              () =>
                db.job.create({
                  data: {
                    source: raw.source,
                    externalId: raw.externalId,
                    sourceBoardToken: raw.sourceBoardToken,
                    title: raw.title,
                    company: employer.name,
                    companyLogo: employer.logoUrl || null,
                    location: geoNorm,
                    city: eligibility.geoData?.city || null,
                    state: eligibility.geoData?.state || null,
                    country: 'India',
                    isRemoteIndia: isRemote,
                    workMode,
                    employmentType: raw.employmentTypeRaw || 'Full-time',
                    experienceLevel,
                    skills: skillsDetected,
                    description: normalizedDescription,
                    responsibilities,
                    requirements,
                    applyUrl: raw.applyUrl,
                    status: 'SUPPRESSED',
                    classificationOutcome: 'SUPPRESSED_RETRY',
                    jobVerified: false,
                    companyVerified: true,
                    consecutiveMissingSyncs: 0,
                    lastSyncedAt: now,
                    publishedAt: null,
                    expiresAt: null,
                  },
                })
            );
            savedJobId = created.id;
            collector.recordOutcome('added');
          }

          // Mandatory AuditLog write for Stage A review event
          await this.executeGuardedMutation(
            context,
            `audit.log:stage_a_review:${raw.source}:${raw.externalId}`,
            () =>
              AuditService.logMandatory({
                actorId: SYSTEM_AUDIT_ACTOR.actorId,
                actorEmail: SYSTEM_AUDIT_ACTOR.actorEmail,
                actorName: SYSTEM_AUDIT_ACTOR.actorName,
                action: 'STAGE_A_REVIEW_REQUIRED',
                resourceType: 'JOB',
                resourceId: savedJobId!,
                details: {
                  stage: 'STAGE_A',
                  reviewReason: eligibility.reviewReason,
                  evidence: eligibility.evidence,
                  detectedAt: now.toISOString(),
                  source: raw.source,
                  externalId: raw.externalId,
                },
              })
          );

          // Successfully persisted review job with mandatory audit log
          activeExternalIds.add(raw.externalId);
        } catch (auditErr: any) {
          if (auditErr instanceof AmbiguousWriteInFlightError) {
            throw auditErr;
          }
          collector.recordMandatoryAuditFailure(raw.externalId, auditErr);
          const auditErrMsg = auditErr?.message || String(auditErr);
          console.error(`[JobIngestionService] Mandatory AuditLog failed for review job ${raw.externalId}:`, auditErr);
          // Fail-closed guarantee:
          // A job flagged for review must NEVER remain or be restored to PUBLISHED without required audit evidence.
          // It MUST end up CLOSED.
          let closeFailureMsg = '';
          if (savedJobId) {
            try {
              await this.executeGuardedMutation(
                context,
                `job.update:emergency_close:${raw.source}:${raw.externalId}`,
                () =>
                  db.job.update({
                    where: { id: savedJobId! },
                    data: {
                      status: 'CLOSED',
                      publishedAt: null,
                      consecutiveMissingSyncs: 0,
                      lastSyncedAt: now,
                    },
                  })
              );
              closedCount++;
              collector.recordOutcome('closed');
            } catch (closeErr: any) {
              collector.recordEmergencyCloseFailure(raw.externalId, closeErr);
              closeFailureMsg = `; Emergency close update failed: ${closeErr?.message || String(closeErr)}`;
              console.error(
                `[JobIngestionService] Critical failure: unable to safely close review job ${raw.externalId} after audit failure:`,
                closeErr
              );
            }
          }
          syncErrors.push(
            `Mandatory audit persistence failed for job ${raw.externalId} (${raw.source}): ${auditErrMsg}${closeFailureMsg}`
          );
          // Do not add to activeExternalIds
        }

        continue;
      }

      // B. Stage A is ELIGIBLE! Run Stage B Taxonomy Classifier
      const geo = eligibility.geoData!;
      const cleanDesc = this.cleanHtml(raw.descriptionRaw);
      const normalizedDescription = normalizeJobDescription(raw.descriptionRaw);

      // Extract bullet points for responsibilities and requirements
      const responsibilities = this.extractBulletPoints(
        cleanDesc,
        /responsibilit|what you('ll| will) do|role overview|scope/i
      );
      const requirements = this.extractBulletPoints(
        cleanDesc,
        /requirement|what you('ll| will) need|qualifications|must have|skills/i
      );

      // Extract Skills
      const titleLower = raw.title.toLowerCase();
      const skillsDetected = this.detectSkills(titleLower + ' ' + cleanDesc);

      // Stage B Classification using authoritative TaxonomyClassifier
      normalizedCount++;
      const taxonomyResult = TaxonomyClassifier.classify({
        title: raw.title,
        description: cleanDesc,
        skills: skillsDetected,
        responsibilities,
        requirements,
      });
      collector.recordStageB(raw, taxonomyResult);

      const resolvedCompanyName =
        employer.provider === 'ADZUNA' || employer.provider === 'JOBVETTA'
          ? raw.companyName || employer.name
          : employer.name;

      // Stages C–G Automated Verification Gate (Employer, URL, Freshness, Duplicate, Taxonomy)
      const verification = AutomatedJobVerificationService.evaluate({
        raw,
        resolvedCompanyName,
        cleanDescription: cleanDesc,
        skills: skillsDetected,
        responsibilities,
        requirements,
        eligibility,
        taxonomy: taxonomyResult,
        existingActiveCandidates,
      });

      // REJECT: Discard new records or close existing aggregated records immediately.
      if (verification.outcome === 'REJECT') {
        discardedUnclassified++;
        rejectedCount++;
        // Immediate delisting and stale-field clearing if an existing job is now REJECT / LOW_CONFIDENCE
        const existingLowConf = await db.job.findFirst({
          where: { source: raw.source, externalId: raw.externalId },
          select: { id: true, status: true },
        });
        if (existingLowConf) {
          const wasActive = existingLowConf.status !== 'CLOSED';
          await this.executeGuardedMutation(
            context,
            `job.update:low_confidence:${raw.source}:${raw.externalId}`,
            () =>
              db.job.update({
                where: { id: existingLowConf.id },
                data: {
                  status: 'CLOSED',
                  jobVerified: false,
                  publishedAt: null,
                  careerDirection: null,
                  careerDirectionMatchScore: null,
                  primaryCategory: taxonomyResult.primaryCategory,
                  primarySpecialization: taxonomyResult.primarySpecialization,
                  secondarySpecializations: taxonomyResult.secondarySpecializations,
                  confidence: taxonomyResult.confidence,
                  classificationOutcome: 'REJECTED',
                  consecutiveMissingSyncs: 0,
                  lastSyncedAt: now,
                },
              })
          );
          if (wasActive) {
            closedCount++;
            collector.recordOutcome('closed');
          }
          try {
            await AdminJobReviewService.recordAutomatedAuditEvent({
              jobId: existingLowConf.id,
              source: raw.source,
              outcome: 'REJECT',
              reasonCodes: verification.reasonCodes,
              confidence: taxonomyResult.confidence,
              explanation: verification.rejectionReason || 'REJECTED',
            });
          } catch { /* non-blocking */ }
        }
        continue;
      }

      // C. Classify Experience Level
      const experienceLevel = ExperienceLevelClassifier.classify(
        raw.title,
        raw.employmentTypeRaw || '',
        cleanDesc.slice(0, 1000)
      );

      // Aggregated jobs do not have an arbitrary 30-day age expiration.
      // Active status is maintained by successful source presence and 2-miss reconciliation.
      // If the provider feed lacks a verified publication date, keep publishedAt null. Never invent dates.
      // Stage B NEEDS_HUMAN_REVIEW remains search-gated by classificationOutcome.
      const postedAt = raw.postedAt || null;
      const expiresAt = null;
      const targetStatus = verification.targetStatus;
      const targetOutcome = verification.classificationOutcome;
      const targetJobVerified = verification.jobVerified;
      const incomingCompleteness = assessDescriptionCompleteness(raw.descriptionRaw, raw.source);

      if (verification.outcome === 'AUTO_PUBLISH') {
        verifiedCount++;
        autoPublishedCount++;
      } else {
        suppressedRetryCount++;
        if (verification.duplicateOfId) {
          duplicateCount++;
        }
      }

      // D. Database Upsert with Dual-Writing (Taxonomy + Legacy Compatibility)
      const existing = await db.job.findFirst({
        where: {
          source: raw.source,
          externalId: raw.externalId,
        },
      });

      if (existing) {
        const replaceDescription = shouldReplaceStoredDescription({
          existingDescription: existing.description,
          existingCompleteness: (existing as any).descriptionCompleteness || null,
          incomingDescription: normalizedDescription,
          incomingCompleteness,
        });

        await this.executeGuardedMutation(
          context,
          `job.update:upsert:${raw.source}:${raw.externalId}`,
          () =>
            db.job.update({
              where: { id: existing.id },
              data: {
                title: raw.title,
                company: resolvedCompanyName,
                location: geo.normalizedLocation,
                city: geo.city || null,
                state: geo.state || null,
                isRemoteIndia: geo.isRemoteIndia,
                workMode: geo.workMode,
                employmentType: raw.employmentTypeRaw || existing.employmentType || 'Full-time',
                experienceLevel,
                careerDirection: taxonomyResult.legacyEquivalent,
                careerDirectionMatchScore: taxonomyResult.legacyEquivalent ? taxonomyResult.confidence : null,
                primaryCategory: taxonomyResult.primaryCategory,
                primarySpecialization: taxonomyResult.primarySpecialization,
                secondarySpecializations: taxonomyResult.secondarySpecializations,
                confidence: taxonomyResult.confidence,
                classificationOutcome: targetOutcome,
                skills: skillsDetected.length > 0 ? Array.from(new Set([...(existing.skills || []), ...skillsDetected])) : existing.skills,
                ...(replaceDescription
                  ? {
                      description: normalizedDescription,
                      descriptionHtml: normalizedDescription,
                      descriptionSource: raw.source,
                      descriptionFetchedAt: now,
                      descriptionCompleteness: incomingCompleteness,
                      descriptionLastUpdatedAt: now,
                      responsibilities: responsibilities.length > 0 ? responsibilities : existing.responsibilities,
                      requirements: requirements.length > 0 ? requirements : existing.requirements,
                    }
                  : {}),
                applyUrl: raw.applyUrl,
                sourceBoardToken: raw.sourceBoardToken,
                consecutiveMissingSyncs: 0,
                lastSyncedAt: now,
                status: targetStatus,
                publishedAt: existing.publishedAt || postedAt || null,
                expiresAt: null,
                jobVerified: targetJobVerified,
                companyVerified: verification.evidence.employerVerified,
              },
            })
        );
        updatedCount++;
        collector.recordOutcome('updated');
        if (verification.outcome === 'SUPPRESS_AND_RETRY') {
          try {
            await AdminJobReviewService.upsertRetryQueueItem({
              jobId: existing.id,
              source: raw.source,
              externalId: raw.externalId,
              title: raw.title,
              company: resolvedCompanyName,
              location: geo.normalizedLocation,
              publishedAt: existing.publishedAt || postedAt || null,
              applyUrl: raw.applyUrl,
              reasonCodes: verification.reasonCodes,
              evidence: verification.evidence,
              duplicateOfId: verification.duplicateOfId,
            });
          } catch { /* non-blocking retry queue persistence */ }
        }
      } else {
        try {
          const createdJob = await this.executeGuardedMutation(
            context,
            `job.create:${raw.source}:${raw.externalId}`,
            () =>
              db.job.create({
                data: {
                  source: raw.source,
                  externalId: raw.externalId,
                  sourceBoardToken: raw.sourceBoardToken,
                  title: raw.title,
                  company: resolvedCompanyName,
                  companyLogo: employer.logoUrl || null,
                  location: geo.normalizedLocation,
                  city: geo.city || null,
                  state: geo.state || null,
                  country: 'India',
                  isRemoteIndia: geo.isRemoteIndia,
                  workMode: geo.workMode,
                  employmentType: raw.employmentTypeRaw || 'Full-time',
                  experienceLevel,
                  careerDirection: taxonomyResult.legacyEquivalent,
                  careerDirectionMatchScore: taxonomyResult.legacyEquivalent ? taxonomyResult.confidence : null,
                  primaryCategory: taxonomyResult.primaryCategory,
                  primarySpecialization: taxonomyResult.primarySpecialization,
                  secondarySpecializations: taxonomyResult.secondarySpecializations,
                  confidence: taxonomyResult.confidence,
                  classificationOutcome: targetOutcome,
                  skills: skillsDetected,
                  description: normalizedDescription,
                  descriptionHtml: normalizedDescription,
                  descriptionSource: raw.source,
                  descriptionFetchedAt: now,
                  descriptionCompleteness: incomingCompleteness,
                  descriptionLastUpdatedAt: now,
                  responsibilities,
                  requirements,
                  applyUrl: raw.applyUrl,
                  status: targetStatus,
                  jobVerified: targetJobVerified,
                  companyVerified: verification.evidence.employerVerified,
                  consecutiveMissingSyncs: 0,
                  lastSyncedAt: now,
                  publishedAt: postedAt,
                  expiresAt: null,
                },
              })
          );
          addedCount++;
          collector.recordOutcome('added');
          if (verification.outcome === 'SUPPRESS_AND_RETRY') {
            try {
              await AdminJobReviewService.upsertRetryQueueItem({
                jobId: createdJob.id,
                source: raw.source,
                externalId: raw.externalId,
                title: raw.title,
                company: resolvedCompanyName,
                location: geo.normalizedLocation,
                publishedAt: postedAt,
                applyUrl: raw.applyUrl,
                reasonCodes: verification.reasonCodes,
                evidence: verification.evidence,
                duplicateOfId: verification.duplicateOfId,
              });
            } catch { /* non-blocking retry queue persistence */ }
          } else {
            existingActiveCandidates.push({
              id: createdJob.id,
              source: raw.source,
              externalId: raw.externalId,
              title: raw.title,
              company: resolvedCompanyName,
              city: geo.city || null,
            });
          }
        } catch (createErr: any) {
          // If a race collision occurred (concurrent sync inserted this record in the microsecond interval):
          if (
            createErr.code === 'P2002' ||
            (createErr.message && (createErr.message.includes('11000') || createErr.message.includes('Unique constraint')))
          ) {
            const raceWinner = await db.job.findFirst({
              where: { source: raw.source, externalId: raw.externalId },
            });
            if (raceWinner) {
              await this.executeGuardedMutation(
                context,
                `job.update:race_recovery:${raw.source}:${raw.externalId}`,
                () =>
                  db.job.update({
                    where: { id: raceWinner.id },
                    data: {
                      title: raw.title,
                      location: geo.normalizedLocation,
                      city: geo.city || null,
                      state: geo.state || null,
                      isRemoteIndia: geo.isRemoteIndia,
                      workMode: geo.workMode,
                      employmentType: raw.employmentTypeRaw || raceWinner.employmentType || 'Full-time',
                      experienceLevel,
                      careerDirection: taxonomyResult.legacyEquivalent,
                  careerDirectionMatchScore: taxonomyResult.legacyEquivalent ? taxonomyResult.confidence : null,
                  primaryCategory: taxonomyResult.primaryCategory,
                  primarySpecialization: taxonomyResult.primarySpecialization,
                  secondarySpecializations: taxonomyResult.secondarySpecializations,
                  confidence: taxonomyResult.confidence,
                  classificationOutcome: taxonomyResult.status,
                  skills: skillsDetected.length > 0 ? skillsDetected : raceWinner.skills,
                  applyUrl: raw.applyUrl,
                  sourceBoardToken: raw.sourceBoardToken,
                  consecutiveMissingSyncs: 0,
                  lastSyncedAt: now,
                  status: targetStatus,
                  publishedAt: raceWinner.publishedAt || postedAt || null,
                  expiresAt: null,
                  jobVerified: true,
                  companyVerified: true,
                },
              })
            );
            updatedCount++;
              collector.recordRaceCollisionRecovery(raw.externalId);
              collector.recordOutcome('updated');
            }
          } else {
            throw createErr;
          }
        }
      }

      activeExternalIds.add(raw.externalId);
    }

    // 3. Reconciliation Lifecycle (Only after a verified successful fetch and complete processing)
    // Safeguard 1: If job processing was incomplete due to deadline or error:
    if (processingIncomplete) {
      console.warn(
        `[JobIngestionService] Skipping reconciliation for "${employer.name}" because job processing was incomplete due to execution deadline.`
      );
      const incompleteTelemetry = collector.buildTelemetry('Job processing halted prematurely by execution deadline');
      try {
        IngestionTelemetryService.recordSync(incompleteTelemetry);
      } catch (telErr: any) {
        console.error('[JobIngestionService] Telemetry recording failed on incomplete run:', telErr);
      }
      return {
        employerId: employer.id,
        employerName: employer.name,
        provider: employer.provider,
        boardToken: employer.boardToken,
        success: false,
        totalFetched: rawJobs.length,
        addedCount,
        updatedCount,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia,
        discardedUnclassified,
        error: 'Incomplete: Execution deadline reached during job processing; reconciliation skipped',
        telemetry: incompleteTelemetry,
      };
    }

    // Safeguard 2: Check deadline immediately before reconciliation queries:
    if (isDeadlineExceeded()) {
      console.warn(
        `[JobIngestionService] Execution deadline reached before reconciliation for "${employer.name}". Skipping reconciliation to protect existing records.`
      );
      const deadlineTelemetry = collector.buildTelemetry('Execution deadline reached before reconciliation');
      try {
        IngestionTelemetryService.recordSync(deadlineTelemetry);
      } catch (telErr: any) {
        console.error('[JobIngestionService] Telemetry recording failed on deadline:', telErr);
      }
      return {
        employerId: employer.id,
        employerName: employer.name,
        provider: employer.provider,
        boardToken: employer.boardToken,
        success: false,
        totalFetched: rawJobs.length,
        addedCount,
        updatedCount,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia,
        discardedUnclassified,
        error: 'Incomplete: Execution deadline reached before reconciliation; reconciliation skipped',
        telemetry: deadlineTelemetry,
      };
    }

    // Safeguard 3: Verify both lock leases before reconciliation queries & updates:
    if (!(await verifyLockLeases())) {
      throw new SyncConflictError(
        'Lock lease expired or was revoked before reconciliation.',
        context?.globalLockKey || context?.employerLockKey || 'UNKNOWN_LOCK'
      );
    }

    // - Missing 1 sync: marked potentially stale (consecutiveMissingSyncs: 1), remains PUBLISHED.
    // - Missing 2 consecutive syncs: marked CLOSED.
    const existingEmployerJobs = await db.job.findMany({
      where: {
        source: employer.provider,
        sourceBoardToken: employer.boardToken,
        status: { in: ['PUBLISHED', 'PAUSED'] },
      },
      select: {
        id: true,
        externalId: true,
        consecutiveMissingSyncs: true,
      },
    });

    // Safeguard: If rawJobs returned 0 jobs but the employer has existing active jobs in DB,
    // this indicates an abnormal empty payload, network/filter anomaly, or unverified board state.
    // Do NOT increment missing-job counters or close existing jobs on an unverified empty response.
    if (rawJobs.length === 0 && existingEmployerJobs.length > 0) {
      console.warn(
        `[JobIngestionService] Employer "${employer.name}" returned 0 jobs but has ${existingEmployerJobs.length} active jobs in DB. Skipping reconciliation to protect existing records from mass-closure.`
      );
      const emptyPayloadTelemetry = collector.buildTelemetry();
      try {
        IngestionTelemetryService.recordSync(emptyPayloadTelemetry);
      } catch (telErr: any) {
        console.error('[JobIngestionService] Telemetry recording failed on empty payload:', telErr);
      }

      return {
        employerId: employer.id,
        employerName: employer.name,
        provider: employer.provider,
        boardToken: employer.boardToken,
        success: true,
        totalFetched: 0,
        addedCount: 0,
        updatedCount: 0,
        staleCount: 0,
        closedCount: 0,
        discardedNonIndia: 0,
        discardedUnclassified: 0,
        telemetry: emptyPayloadTelemetry,
      };
    }

    for (const existingJob of existingEmployerJobs) {
      if (existingJob.externalId && !activeExternalIds.has(existingJob.externalId)) {
        const nextMissingCount = (existingJob.consecutiveMissingSyncs || 0) + 1;

        if (nextMissingCount >= 2) {
          // Closed on 2nd consecutive missing sync
          await this.executeGuardedMutation(
            context,
            `job.reconciliation:close:${existingJob.id}`,
            () =>
              db.job.update({
                where: { id: existingJob.id },
                data: {
                  status: 'CLOSED',
                  consecutiveMissingSyncs: nextMissingCount,
                  lastSyncedAt: now,
                },
              })
          );
          closedCount++;
          collector.recordOutcome('closed');
        } else {
          // Stale warning on 1st missing sync
          await this.executeGuardedMutation(
            context,
            `job.reconciliation:stale:${existingJob.id}`,
            () =>
              db.job.update({
                where: { id: existingJob.id },
                data: {
                  consecutiveMissingSyncs: nextMissingCount,
                  lastSyncedAt: now,
                },
              })
          );
          staleCount++;
          collector.recordOutcome('stale');
        }
      }
    }

    const combinedError = syncErrors.length > 0 ? syncErrors.join(' | ') : undefined;
    const telemetryRecord = collector.buildTelemetry(combinedError);
    try {
      IngestionTelemetryService.recordSync(telemetryRecord);
    } catch (telErr: any) {
      console.error('[JobIngestionService] Telemetry recording failed on sync completion:', telErr);
    }

    // Record per-run pipeline observability metrics (zero secrets logged)
    try {
      let quotaUsage: { used: number; max: number; remaining: number } | null = null;
      if (employer.provider === 'ADZUNA') {
        const q = await AdzunaQuotaManager.getPersistentQuotaState();
        quotaUsage = { used: q.requestsMadeToday, max: q.maxDailyRequests, remaining: q.quotaRemaining };
      } else if (employer.provider === 'JOBVETTA') {
        const q = await JobvettaQuotaManager.getPersistentQuotaState();
        quotaUsage = { used: q.requestsMadeToday, max: q.maxDailyRequests, remaining: q.quotaRemaining };
      }
      await AdminJobReviewService.recordPipelineRunMetrics({
        runId: telemetryRecord.eventId,
        provider: employer.provider,
        categoryOrBoard: employer.boardToken,
        fetchedCount: rawJobs.length,
        normalizedCount,
        verifiedCount,
        autoPublishedCount,
        suppressedRetryCount,
        rejectedCount: rejectedCount + discardedNonIndia,
        duplicateCount,
        failureCount: combinedError ? 1 : 0,
        quotaUsage,
        durationMs: telemetryRecord.timing.durationMs,
        failureReasons: combinedError ? [combinedError] : [],
        recordedAt: new Date().toISOString(),
      });
    } catch {
      // Non-blocking pipeline metrics persistence
    }

    return {
      employerId: employer.id,
      employerName: employer.name,
      provider: employer.provider,
      boardToken: employer.boardToken,
      success: !combinedError,
      totalFetched: rawJobs.length,
      addedCount,
      updatedCount,
      staleCount,
      closedCount,
      discardedNonIndia,
      discardedUnclassified,
      ...(combinedError ? { error: combinedError } : {}),
      telemetry: telemetryRecord,
    };
  }

  /**
   * Fast skill extractor matching technology keywords from raw text.
   * Covers modern technical domains across all 12 approved categories.
   */
  static detectSkills(text: string): string[] {
    const knownSkills = [
      // Software Development & Web
      'React', 'Vue', 'Angular', 'Svelte', 'Next.js', 'Node.js', 'TypeScript',
      'JavaScript', 'HTML5', 'CSS3', 'Tailwind', 'Express', 'Spring Boot',
      'Django', 'FastAPI', 'NestJS', 'Java', 'C#', '.NET', 'Go', 'Rust',
      'GraphQL', 'REST API', 'Redux', 'Webpack', 'Vite',
      // AI / ML & Data Analytics
      'Machine Learning', 'Scikit-learn', 'XGBoost', 'PyTorch', 'TensorFlow',
      'Deep Learning', 'NLP', 'LLM', 'Spark', 'Hadoop', 'Airflow', 'dbt',
      'Snowflake', 'BigQuery', 'Pandas', 'NumPy',
      // Mobile Development
      'Swift', 'SwiftUI', 'Kotlin', 'Flutter', 'React Native', 'iOS', 'Android',
      // Quality Assurance & Testing
      'Selenium', 'Cypress', 'Playwright', 'Jest', 'Appium', 'JUnit', 'Postman',
      // UI / UX Design
      'Figma', 'Wireframing', 'Prototyping', 'Design Systems',
      // Cybersecurity
      'SIEM', 'SOC', 'Penetration Testing', 'AppSec', 'DevSecOps', 'Wireshark', 'Burp Suite',
      // Database & Storage
      'PostgreSQL', 'MongoDB', 'MySQL', 'Redis', 'Kafka', 'Cassandra',
      'Elasticsearch', 'DynamoDB', 'Oracle', 'SQL Server', 'SAN', 'NAS',
      // Cloud, DevOps & Infrastructure
      'AWS', 'Azure', 'GCP', 'Linux', 'Docker', 'Kubernetes', 'Terraform',
      'ARM', 'Bicep', 'Azure AD', 'RBAC', 'NSGs', 'NSG', 'Key Vault',
      'Azure Backup', 'Azure Site Recovery', 'Azure DevOps', 'GitHub Actions', 'GitLab CI',
      'Ansible', 'Git', 'CI/CD', 'Jenkins', 'Python', 'Bash', 'PowerShell',
      'VMware', 'Hyper-V', 'Active Directory', 'Windows Server', 'Prometheus',
      'Grafana', 'Datadog', 'ServiceNow', 'ITIL', 'Cisco', 'Firewall',
      'Networking', 'Veeam', 'Commvault', 'OpenShift', 'Helm', 'ArgoCD',
    ];

    const found: string[] = [];
    const lower = text.toLowerCase();

    for (const skill of knownSkills) {
      const regex = new RegExp(`\\b${skill.toLowerCase().replace('/', '\\/')}\\b`, 'i');
      if (regex.test(lower)) {
        found.push(skill);
      }
    }

    return Array.from(new Set(found)).slice(0, 25);
  }
}
