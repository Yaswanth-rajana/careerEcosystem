import assert from 'node:assert';

console.log('🧪 Starting Concurrency & Deduplication Stress Verification Suite...\n');

let passed = 0;
let failed = 0;

function it(description: string, fn: () => void | Promise<void>) {
  return (async () => {
    try {
      await fn();
      console.log(`  ✓ PASSED: ${description}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAILED: ${description}`);
      console.error('   ', err);
      failed++;
    }
  })();
}

// In-Memory Repository Mock simulating MongoDB partial unique index behavior
class IsolatedMockJobStore {
  private jobs = new Map<string, any>();
  // Partial unique index on { source: 1, externalId: 1 } where externalId is string
  private externalIndex = new Map<string, string>(); // `${source}:${externalId}` -> id

  async findFirst(where: { source?: string; externalId?: string | null }) {
    // Artificial jitter to simulate asynchronous database I/O latency
    await new Promise((r) => setTimeout(r, Math.random() * 20));

    if (where.source && where.externalId) {
      const id = this.externalIndex.get(`${where.source}:${where.externalId}`);
      if (id) {
        return this.jobs.get(id);
      }
    }
    return null;
  }

  async create(data: { source: string; externalId?: string | null; title: string }) {
    await new Promise((r) => setTimeout(r, Math.random() * 20));

    // MongoDB partial unique index enforcement:
    // If externalId is of type "string", verify uniqueness on (source, externalId)
    if (typeof data.externalId === 'string') {
      const key = `${data.source}:${data.externalId}`;
      if (this.externalIndex.has(key)) {
        const err: any = new Error(
          `E11000 duplicate key error collection: careerEcoSystem.Job index: Job_source_externalId_partial dup key: { source: "${data.source}", externalId: "${data.externalId}" }`
        );
        err.code = 'P2002';
        throw err;
      }
      const id = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const doc = { id, ...data };
      this.jobs.set(id, doc);
      this.externalIndex.set(key, id);
      return doc;
    }

    // DIRECT jobs (externalId: null or missing) -> Bypasses partial index completely!
    const id = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const doc = { id, ...data };
    this.jobs.set(id, doc);
    return doc;
  }

  async update(where: { id: string }, data: any) {
    await new Promise((r) => setTimeout(r, Math.random() * 15));
    const existing = this.jobs.get(where.id);
    if (!existing) throw new Error(`Document ${where.id} not found`);
    const updated = { ...existing, ...data };
    this.jobs.set(where.id, updated);
    return updated;
  }

  getAll() {
    return Array.from(this.jobs.values());
  }

  count() {
    return this.jobs.size;
  }
}

async function runSuite() {
  await it('Simultaneous ingestion of the exact same external posting creates exactly 1 record and 9 updates', async () => {
    const store = new IsolatedMockJobStore();
    const externalPosting = {
      source: 'GREENHOUSE',
      externalId: 'CONCURRENCY-5256958',
      title: 'DevOps Specialist',
    };

    let creations = 0;
    let updates = 0;
    let collisionsHandled = 0;

    // Simulate 10 simultaneous ingestion attempts that arrive concurrently before initial creation
    const parallelIngestions = Array.from({ length: 10 }).map(async (_, idx) => {
      // Simulate real-world TOCTOU race condition:
      // Multiple workers look up concurrently and all find null before the first write commits
      const existing = await store.findFirst({
        source: externalPosting.source,
        externalId: externalPosting.externalId,
      });

      if (existing) {
        await store.update({ id: existing.id }, { title: `${externalPosting.title} (Updated ${idx})` });
        updates++;
      } else {
        try {
          await store.create({
            source: externalPosting.source,
            externalId: externalPosting.externalId,
            title: `${externalPosting.title} (Created ${idx})`,
          });
          creations++;
        } catch (createErr: any) {
          if (createErr.code === 'P2002' || createErr.message?.includes('11000')) {
            collisionsHandled++;
            // Concurrency collision recovery: race winner established, update record
            const raceWinner = await store.findFirst({
              source: externalPosting.source,
              externalId: externalPosting.externalId,
            });
            if (raceWinner) {
              await store.update({ id: raceWinner.id }, { title: `${externalPosting.title} (Recovered ${idx})` });
              updates++;
            }
          } else {
            throw createErr;
          }
        }
      }
    });

    await Promise.all(parallelIngestions);

    // Assertions:
    assert.strictEqual(store.count(), 1, 'Store must contain exactly 1 document for the externalId');
    assert.strictEqual(creations, 1, 'Exactly one concurrent thread must succeed at initial creation');
    assert.strictEqual(updates, 9, 'All 9 remaining threads must resolve as clean updates');
    assert.ok(updates >= 9, 'All remaining threads must update the existing record without duplicating');
  });

  await it('Multiple concurrent DIRECT jobs with null externalId succeed without collision', async () => {
    const store = new IsolatedMockJobStore();

    // 10 concurrent direct employer job postings
    const directJobs = Array.from({ length: 10 }).map(async (_, idx) => {
      return store.create({
        source: 'DIRECT',
        externalId: null,
        title: `Internal Software Engineer ${idx}`,
      });
    });

    const results = await Promise.all(directJobs);

    assert.strictEqual(results.length, 10, 'All 10 direct jobs must be created');
    assert.strictEqual(store.count(), 10, 'Store must contain all 10 direct jobs');

    // Confirm that every direct job has externalId: null
    for (const job of store.getAll()) {
      assert.strictEqual(job.source, 'DIRECT');
      assert.strictEqual(job.externalId, null);
    }
  });

  await it('Direct job with undefined externalId also succeeds without index collision', async () => {
    const store = new IsolatedMockJobStore();

    const job1 = await store.create({ source: 'DIRECT', externalId: undefined, title: 'Job 1' });
    const job2 = await store.create({ source: 'DIRECT', externalId: undefined, title: 'Job 2' });

    assert.ok(job1.id);
    assert.ok(job2.id);
    assert.notStrictEqual(job1.id, job2.id);
    assert.strictEqual(store.count(), 2);
  });

  console.log('\n========================================');
  console.log(`Concurrency Test Summary: Passed: ${passed} | Failed: ${failed}`);
  console.log('========================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch(console.error);
