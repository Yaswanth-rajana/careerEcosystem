import assert from 'node:assert/strict';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string) {
  if (condition) {
    console.log(`  ✓ PASSED: ${label}`);
    passed++;
  } else {
    console.error(`  ❌ FAILED: ${label}`);
    failed++;
  }
}

interface LoaderState {
  isLoading: boolean;
  loadError: string | null;
  currentStep: number;
  completedSteps: number[];
  isAlreadyOnboarded: boolean;
  redirectedTo: string | null;
}

/**
 * Mirrors OnboardingShell's AbortController-based loadInitialState lifecycle
 * for deterministic Strict Mode (mount -> cleanup abort -> remount) verification.
 */
async function runLoadInitialState(
  fetchImpl: (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>,
  state: LoaderState,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) return;

  try {
    state.isLoading = true;
    state.loadError = null;
    const res = await fetchImpl('/api/onboarding', { signal });
    if (signal?.aborted) return;

    if (!res.ok) {
      if (res.status === 401) {
        state.redirectedTo = '/login';
        return;
      }
      throw new Error('Failed to load your saved onboarding progress.');
    }

    const data = await res.json();
    if (signal?.aborted) return;

    if (data) {
      const rawStep = data.progress?.currentStep || 1;
      const restoredStep = Math.min(Math.max(1, rawStep), 8);
      state.isAlreadyOnboarded = Boolean(data.isOnboarded);
      state.currentStep = data.isOnboarded ? 8 : restoredStep;
      state.completedSteps = Array.isArray(data.progress?.completedSteps) ? data.progress.completedSteps : [];
    }
  } catch (err: any) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      return;
    }
    state.loadError = err?.message || 'Unable to load your saved onboarding state.';
  } finally {
    if (!signal?.aborted) {
      state.isLoading = false;
    }
  }
}

async function main() {
  console.log('\n🧪 Starting OnboardingShell Strict Mode Lifecycle Tests...\n');

  // 1. Strict Mode: mount #1 -> abort cleanup -> mount #2 succeeds
  {
    const state: LoaderState = {
      isLoading: true,
      loadError: null,
      currentStep: 1,
      completedSteps: [],
      isAlreadyOnboarded: false,
      redirectedTo: null,
    };

    let callCount = 0;
    const mockFetch = async (_url: string, init?: RequestInit) => {
      callCount++;
      const myCall = callCount;
      await new Promise((r) => setTimeout(r, myCall === 1 ? 30 : 5));
      if (init?.signal?.aborted) {
        const err: any = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          isOnboarded: false,
          progress: { currentStep: 3, completedSteps: [1, 2] },
        }),
      };
    };

    const c1 = new AbortController();
    const p1 = runLoadInitialState(mockFetch, state, c1.signal);
    c1.abort(); // Strict Mode cleanup #1
    const c2 = new AbortController();
    const p2 = runLoadInitialState(mockFetch, state, c2.signal); // Strict Mode remount #2
    await Promise.all([p1, p2]);

    check(
      callCount === 2 && !state.isLoading && state.loadError === null && state.currentStep === 3,
      'Strict Mode setup -> abort cleanup -> setup resolves loading and restores step 3 without error'
    );
  }

  // 2. First-time user with empty profile & no progress
  {
    const state: LoaderState = {
      isLoading: true,
      loadError: null,
      currentStep: 1,
      completedSteps: [],
      isAlreadyOnboarded: false,
      redirectedTo: null,
    };

    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ isOnboarded: false, progress: null, profile: null }),
    });

    await runLoadInitialState(mockFetch, state, new AbortController().signal);
    check(
      !state.isLoading && state.currentStep === 1 && state.completedSteps.length === 0 && state.loadError === null,
      'First-time user with empty profile/progress lands on step 1 with loading resolved'
    );
  }

  // 3. Failed request sets recoverable error and retry succeeds
  {
    const state: LoaderState = {
      isLoading: true,
      loadError: null,
      currentStep: 1,
      completedSteps: [],
      isAlreadyOnboarded: false,
      redirectedTo: null,
    };

    let attempt = 0;
    const mockFetch = async () => {
      attempt++;
      if (attempt === 1) {
        return { ok: false, status: 500, json: async () => ({ error: 'DB timeout' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ isOnboarded: false, progress: { currentStep: 4, completedSteps: [1, 2, 3] } }),
      };
    };

    await runLoadInitialState(mockFetch, state, new AbortController().signal);
    const failedOk = !state.isLoading && Boolean(state.loadError);

    await runLoadInitialState(mockFetch, state, new AbortController().signal);
    const retryOk = !state.isLoading && state.loadError === null && state.currentStep === 4;

    check(failedOk && retryOk, 'Failed request surfaces recoverable error and retry restores onboarding state');
  }

  // 4. Component unmount during active request ignores obsolete error/response
  {
    const state: LoaderState = {
      isLoading: true,
      loadError: null,
      currentStep: 1,
      completedSteps: [],
      isAlreadyOnboarded: false,
      redirectedTo: null,
    };

    const c = new AbortController();
    const mockFetch = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { ok: false, status: 500, json: async () => ({}) };
    };
    const p = runLoadInitialState(mockFetch, state, c.signal);
    c.abort();
    await p;
    check(state.loadError === null && state.currentStep === 1, 'Unmount abort ignores obsolete response and sets no error');
  }

  // 5. Unauthenticated 401 redirects to /login
  {
    const state: LoaderState = {
      isLoading: true,
      loadError: null,
      currentStep: 1,
      completedSteps: [],
      isAlreadyOnboarded: false,
      redirectedTo: null,
    };
    const mockFetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
    await runLoadInitialState(mockFetch, state, new AbortController().signal);
    check(state.redirectedTo === '/login' && !state.isLoading, 'Unauthenticated 401 triggers /login redirect cleanly');
  }

  console.log(`\n📊 Onboarding Strict Mode Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
