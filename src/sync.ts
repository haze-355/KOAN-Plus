export type SyncTarget = "dashboard" | "reference" | "grades";
export const SYNC_STATE_KEY = "koan-plus-sync-state-v1";
export const RETRY_BASE_MS = 60 * 1000;
export const GRADES_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;

export const EMERGENCY_WINDOW_MS = 5 * 60 * 1000;
export const EMERGENCY_MAX_RUNS = 10;

type Attempt = { manualRuns?: number[]; retryAt: number; failures: number; updatedAt?: number };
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
  return attempt.retryAt - RETRY_BASE_MS * 2 ** Math.min(attempt.failures || 0, 6);
}

let cachedRaw: string | null | undefined;
let cachedState: SyncState = {};

function parseSyncState(raw: string | null): SyncState {
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch { /* Treat invalid JSON as an empty shared state. */ }
  }
  return {};
}

export function readSyncState(): SyncState | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(SYNC_STATE_KEY);
  } catch {
    return undefined;
  }

  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedState = parseSyncState(raw);
  }
  const state = failedWrites.size ? { ...cachedState } : cachedState;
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

function readAttempt(target: SyncTarget, state = readSyncState() ?? memory): Attempt {
  const value = state[target];
  const { retryAt = 0, failures = 0 } = value ?? {};
  return {
    manualRuns: Array.isArray(value?.manualRuns) ? value.manualRuns : [],
    updatedAt: value?.updatedAt,
    retryAt: Number.isFinite(retryAt) ? retryAt : 0,
    failures: Number.isFinite(failures) ? Math.max(0, failures) : 0,
  };
}

function recentRuns(attempt: Attempt, now: number) {
  return (attempt.manualRuns ?? []).filter(time =>
    Number.isFinite(time) && time <= now && time > now - EMERGENCY_WINDOW_MS
  ).sort((a, b) => a - b).slice(-EMERGENCY_MAX_RUNS);
}

export function syncRetryAt(target: SyncTarget, explicitRetry = false, state = readSyncState() ?? memory) {
  const attempt = readAttempt(target, state);
  const runs = recentRuns(attempt, Date.now());
  const brake = runs.length >= EMERGENCY_MAX_RUNS ? runs[0] + EMERGENCY_WINDOW_MS : 0;
  return explicitRetry ? brake : Math.max(brake, attempt.retryAt);
}

// Dashboard failures have source-specific backoff. Both sources still share the minimum interval.
export function minimumSyncAt(target: SyncTarget, state = readSyncState() ?? memory) {
  const attempt = readAttempt(target, state);
  return target === "dashboard" && attempt.failures
    ? Math.min(attempt.retryAt, attemptTime(attempt) + RETRY_BASE_MS)
    : attempt.retryAt;
}

export function clearSyncState(storage: Storage, groups: readonly string[]) {
  const targets: SyncTarget[] = [];
  if (groups.includes("koan") || groups.includes("cle")) targets.push("dashboard");
  if (groups.includes("koan")) targets.push("reference");
  if (groups.includes("grades")) targets.push("grades");
  if (!targets.length) return;
  const raw = storage.getItem(SYNC_STATE_KEY);
  const state = parseSyncState(raw);
  for (const target of targets) delete state[target];
  const sources = state.dashboardSources;
  if (sources && typeof sources === "object") {
    for (const source of ["koan", "cle"]) {
      if (groups.includes(source)) delete (sources as Record<string, unknown>)[source];
    }
  }
  if (raw) storage.setItem(SYNC_STATE_KEY, JSON.stringify(state));
  cachedRaw = undefined;
  memory = { ...memory };
  for (const target of targets) {
    delete memory[target];
    failedWrites.delete(target);
  }
}

function writeAttempt(target: SyncTarget, value: Attempt) {
  const shared = readSyncState();
  const state = shared ?? memory;
  const updatedAt = Math.max(Date.now(), (state[target]?.updatedAt || 0) + 1);
  memory = { ...state, [target]: { ...value, updatedAt } };
  if (!shared) {
    // A failed read cannot tell us what other targets just saved.
    failedWrites.add(target);
    return;
  }
  try {
    const raw = JSON.stringify(memory);
    localStorage.setItem(SYNC_STATE_KEY, raw);
    cachedRaw = raw;
    cachedState = memory;
    failedWrites.clear();
  } catch { failedWrites.add(target); }
}

export function startSyncAttempt(target: SyncTarget, manual = true) {
  const state = readSyncState() ?? memory;
  const attempt = readAttempt(target, state);
  const now = Date.now();
  if (syncRetryAt(target, true, state) > now) return false;
  if (!manual) {
    if (minimumSyncAt(target, state) > now) return false;
    writeAttempt(target, { ...attempt, retryAt: now + RETRY_BASE_MS });
    return;
  }
  writeAttempt(target, { ...attempt, manualRuns: [...recentRuns(attempt, now), now] });
  // A login prompt may finish the action before the resource starts.
  return () => {
    const current = readAttempt(target);
    const runs = current.manualRuns ?? [];
    if (runs[runs.length - 1] === now) {
      writeAttempt(target, { ...current, manualRuns: runs.slice(0, -1) });
    }
  };
}

export function finishSyncAttempt(target: SyncTarget, succeeded: boolean) {
  const attempt = readAttempt(target);
  const failures = succeeded ? 0 : attempt.failures + 1;
  const delay = RETRY_BASE_MS * 2 ** Math.min(failures, 6);
  writeAttempt(target, { manualRuns: recentRuns(attempt, Date.now()), failures, retryAt: Date.now() + delay });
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
