export type SyncTarget = "dashboard" | "reference" | "grades";
export const SYNC_STATE_KEY = "koan-plus-sync-state-v1";
export const MANUAL_REFRESH_TTL_MS = 60 * 1000;
export const GRADES_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;

type Attempt = { retryAt: number; failures: number; updatedAt?: number };
type SyncState = Partial<Record<SyncTarget, Attempt>> & { dashboardSources?: unknown };
let memory: SyncState = {};
const runningLocks = new Set<string>();
const failedWrites = new Set<SyncTarget>();

export function isSyncFresh(value: string | null | undefined, ttl: number, now = Date.now()) {
  const timestamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && timestamp <= now && now - timestamp < ttl;
}

function attemptTime(attempt: Attempt) {
  if (typeof attempt.updatedAt === "number" && Number.isFinite(attempt.updatedAt)) return attempt.updatedAt;
  return attempt.retryAt - MANUAL_REFRESH_TTL_MS * 2 ** Math.min(attempt.failures || 0, 6);
}

function readState(): SyncState | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(SYNC_STATE_KEY);
  } catch {
    return undefined;
  }

  let state: SyncState = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) state = parsed;
    } catch { /* Treat invalid JSON as an empty shared state. */ }
  }
  for (const target of failedWrites) {
    const local = memory[target]!;
    const shared = state[target];
    if (!shared || !Number.isFinite(shared.retryAt) || attemptTime(local) > attemptTime(shared)) {
      state[target] = local;
    } else {
      failedWrites.delete(target);
    }
  }
  memory = state;
  return state;
}

function readAttempt(target: SyncTarget): Attempt {
  const value = (readState() ?? memory)[target];
  const { retryAt = 0, failures = 0 } = value ?? {};
  return {
    retryAt: Number.isFinite(retryAt) ? retryAt : 0,
    failures: Number.isFinite(failures) ? Math.max(0, failures) : 0,
  };
}

export function syncRetryAt(target: SyncTarget, explicitRetry = false) {
  const { retryAt, failures } = readAttempt(target);
  // A deliberate retry can resume after one minute; unattended retries still
  // back off exponentially. Keep a minimum interval even before resource I/O.
  if (explicitRetry && failures > 0) {
    return retryAt - MANUAL_REFRESH_TTL_MS * 2 ** Math.min(failures, 6) + MANUAL_REFRESH_TTL_MS;
  }
  return retryAt;
}

function writeAttempt(target: SyncTarget, value: Attempt) {
  const shared = readState();
  const state = shared ?? memory;
  const updatedAt = Math.max(Date.now(), (state[target]?.updatedAt || 0) + 1);
  memory = { ...state, [target]: { ...value, updatedAt } };
  if (!shared) {
    // A failed read cannot tell us what other targets just saved.
    failedWrites.add(target);
    return;
  }
  try {
    localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(memory));
    failedWrites.clear();
  } catch { failedWrites.add(target); }
}

export function startSyncAttempt(target: SyncTarget) {
  writeAttempt(target, { ...readAttempt(target), retryAt: Date.now() + MANUAL_REFRESH_TTL_MS });
}

export function finishSyncAttempt(target: SyncTarget, succeeded: boolean) {
  const failures = succeeded ? 0 : readAttempt(target).failures + 1;
  const delay = MANUAL_REFRESH_TTL_MS * 2 ** Math.min(failures, 6);
  writeAttempt(target, { failures, retryAt: Date.now() + delay });
}

/** Serialize only the read-modify-write of a shared record across targets. */
export async function withStorageLock<T>(key: string, write: () => T): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(key, write);
  }
  return write();
}

/** One writer per lock across extension tabs. Never queue stale closures behind a long crawl.
 * The losing tab reads shared cache and retries from its current state later.
 * Existing resource leases remain the fallback where Web Locks are unavailable.
 */
export async function coordinateSync(task: () => Promise<void>, target?: SyncTarget): Promise<boolean> {
  const lockName = target === undefined ? "koan-plus-sync" : `koan-plus-sync:${target}`;
  if (runningLocks.has(lockName)) return false;
  runningLocks.add(lockName);
  try {
    if (typeof navigator !== "undefined" && navigator.locks) {
      return await navigator.locks.request(lockName, { ifAvailable: true }, async (lock) => {
        if (!lock) return false;
        await task();
        return true;
      });
    }
    await task();
    return true;
  } finally {
    runningLocks.delete(lockName);
  }
}
