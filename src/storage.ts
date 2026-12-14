import { clearSyncState, RETRY_BASE_MS, SYNC_STATE_KEY } from "./sync";
import type { FirstSeen } from "./task-list";
import { compactCleCache, restoreCleAnnouncements } from "./cle-cache";
import type { CleData } from "./cle";
import { hydrateGradeGroups, serializeGradeData } from "./grade-cache";
import type { GradeData } from "./koan";

// The class-change date parser changed to trust KOAN's table headers. Do not
// reuse cached records produced by the previous date reconstruction logic.
export const KOAN_CACHE_KEY = "koan-plus-cache-v3";
export const GRADES_CACHE_KEY = "koan-plus-grades-v1";
export const TASK_FIRST_SEEN_KEY = "koan-plus-task-first-seen-v1";
export const CLE_OWNER_HASH_KEY = "koan-plus-cle-owner-hash-v1";
export const CLE_CACHE_KEY = "koan-plus-cle-v2";
export const CLE_MATERIALS_CACHE_KEY = "koan-plus-cle-materials-v14";
export const ONBOARDING_KEY = "koan-plus-onboarding-v1";
export const THEME_KEY = "koan-plus-theme";
const OWNER_SALT_KEY = "koan-plus-cache-owner-salt-v1";

/**
 * Keys that were used by versions that predate the current cache key names.
 * Keep this list explicit: localStorage has no namespace or migration
 * facility, so changing a key otherwise leaves the old value behind forever.
 */
export const LEGACY_STORAGE_KEYS = [
  "koan-plus-cache-v2",
  "koan-plus-cle-v1",
] as const;

const KOAN_COORDINATION_KEYS = [
  "koan-plus-light-refresh-lease-v1",
  "koan-plus-light-refresh-attempt-v1",
  "koan-plus-light-refresh-failure-v1",
  "koan-plus-snapshot-lease-v1",
  "koan-plus-snapshot-attempt-v1",
  "koan-plus-snapshot-completed-v2",
  "koan-plus-snapshot-failure-v1",
] as const;

const NOTICE_COORDINATION_KEYS = [
  "koan-plus-notice-resolve-lease-v1",
  "koan-plus-notice-resolve-failure-v1",
  "koan-plus-notice-url-cache-v1",
] as const;

const GRADES_COORDINATION_KEYS = [
  "koan-plus-grades-lease-v1",
  "koan-plus-grades-attempt-v1",
] as const;

const CLE_COORDINATION_KEYS = [
  "koan-plus-cle-refresh-lease-v1",
  "koan-plus-cle-refresh-attempt-v1",
  "koan-plus-cle-refresh-failure-v1",
  "koan-plus-cle-courses-failure-v1",
  "koan-plus-cle-tasks-failure-v1",
  "koan-plus-cle-messages-failure-v1",
] as const;

// The suffix is a notice key and therefore cannot be enumerated from a fixed
// list. It is intentionally matched by prefix during diagnostics and cleanup.
export const NOTICE_RESOLVE_ATTEMPT_PREFIX = "koan-plus-notice-resolve-attempt-v1:";
const NOTICE_RESOLVE_ATTEMPT_PREFIXES = [
  NOTICE_RESOLVE_ATTEMPT_PREFIX,
  "koan-plus-notice-resolve-attempt-",
] as const;

// Retain the legacy key only for cache cleanup.
const MATERIAL_HISTORY_KEY = "koan-plus-material-starts-v1";
const CACHE_KEYS = [
  KOAN_CACHE_KEY,
  GRADES_CACHE_KEY,
  CLE_CACHE_KEY,
  CLE_OWNER_HASH_KEY,
  TASK_FIRST_SEEN_KEY,
  CLE_MATERIALS_CACHE_KEY,
  ...LEGACY_STORAGE_KEYS,
] as const;

/** Current and legacy cache values that participate in export/cleanup. */
export const KNOWN_CACHE_KEYS = CACHE_KEYS;

const CLEARABLE_KEYS = new Set<string>([
  ...CACHE_KEYS,
  MATERIAL_HISTORY_KEY,
  ...KOAN_COORDINATION_KEYS,
  ...NOTICE_COORDINATION_KEYS,
  ...GRADES_COORDINATION_KEYS,
  ...CLE_COORDINATION_KEYS,
  SYNC_STATE_KEY,
]);

export const TERMS_VERSION = "2026-06-06";
export const PRIVACY_VERSION = "2026-09-05";

export type OnboardingRecord = {
  completed: true;
  termsVersion: string;
  privacyVersion: string;
  acceptedAt: string;
};

export type StorageErrorKind =
  | "unavailable"
  | "read"
  | "parse"
  | "serialize"
  | "quota"
  | "write"
  | "remove"
  | "export";

export type StorageDiagnostic = {
  key: string;
  kind: StorageErrorKind;
  message: string;
  at: string;
  bytes?: number;
};

export type StorageWriteResult =
  | { ok: true; key: string; bytes: number; serialized: string }
  | { ok: false; key: string; error: StorageDiagnostic; bytes?: number };

export type StorageClearResult = {
  ok: boolean;
  removed: string[];
  failed: StorageDiagnostic[];
};

export type StorageUsageEntry = {
  key: string;
  characters: number;
  utf8Bytes: number;
  managed: boolean;
  cache: boolean;
};

export type StorageUsage = {
  ok: boolean;
  totalCharacters: number;
  totalUtf8Bytes: number;
  entries: StorageUsageEntry[];
  error?: StorageDiagnostic;
};

export type StorageExportResult =
  | {
    ok: true;
    json: string;
    bytes: number;
    keys: string[];
    rawKeys: string[];
  }
  | { ok: false; error: StorageDiagnostic };

const diagnostics: StorageDiagnostic[] = [];
const MAX_DIAGNOSTICS = 50;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isQuotaError(error: unknown) {
  return Boolean(
    error && typeof error === "object" &&
    ((error as { name?: unknown }).name === "QuotaExceededError" ||
      (error as { code?: unknown }).code === 22),
  );
}

function recordDiagnostic(
  key: string,
  kind: StorageErrorKind,
  error: unknown,
  bytes?: number,
) {
  const diagnostic: StorageDiagnostic = {
    key,
    kind,
    message: errorMessage(error).replace(/owner-v1:[a-f0-9]{64}/gi, "[owner omitted]"),
    at: new Date().toISOString(),
    ...(bytes === undefined ? {} : { bytes }),
  };
  diagnostics.push(diagnostic);
  if (diagnostics.length > MAX_DIAGNOSTICS) diagnostics.shift();
  return diagnostic;
}

/** Return a copy so callers cannot mutate the in-memory error history. */
export function getStorageDiagnostics() {
  return diagnostics.map((diagnostic) => ({ ...diagnostic }));
}

export function getLastStorageDiagnostic() {
  const diagnostic = diagnostics[diagnostics.length - 1];
  return diagnostic ? { ...diagnostic } : null;
}

/** Allow small preference helpers to report failures without importing a raw writer. */
export function recordStorageDiagnostic(
  key: string,
  kind: StorageErrorKind,
  error: unknown,
) {
  return recordDiagnostic(key, kind, error);
}

export function clearStorageDiagnostics() {
  diagnostics.length = 0;
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage;
  } catch (error) {
    recordDiagnostic("localStorage", "unavailable", error);
    return null;
  }
}

const utf8Encoder = typeof TextEncoder === "undefined" ? null : new TextEncoder();

function utf8Bytes(value: string) {
  if (utf8Encoder) return utf8Encoder.encode(value).byteLength;
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit < 0x80) {
      bytes += 1;
    } else if (unit < 0x800) {
      bytes += 2;
    } else {
      const next = value.charCodeAt(index + 1);
      if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        // TextEncoder replaces an unpaired surrogate with U+FFFD (three bytes).
        bytes += 3;
      }
    }
  }
  return bytes;
}

function readRaw(key: string): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch (error) {
    recordDiagnostic(key, "read", error);
    return null;
  }
}

function readJson<T>(key: string, value = readRaw(key)): T | null {
  if (value === null) return null;
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    recordDiagnostic(key, "parse", error, utf8Bytes(value));
    return null;
  }
}

const lastWrites = new WeakMap<Storage, Map<string, { serialized: string; bytes: number }>>();

function writeJson<T>(key: string, value: T): StorageWriteResult {
  let serialized: string;
  try {
    const result = JSON.stringify(value);
    if (result === undefined) {
      throw new TypeError("JSON.stringify returned undefined");
    }
    serialized = result;
  } catch (error) {
    return {
      ok: false,
      key,
      error: recordDiagnostic(key, "serialize", error),
    };
  }

  const storage = getStorage();
  const last = storage && lastWrites.get(storage)?.get(key);
  const same = last?.serialized === serialized;
  const bytes = same ? last.bytes : utf8Bytes(serialized);
  if (!storage) {
    return {
      ok: false,
      key,
      bytes,
      error: recordDiagnostic(key, "unavailable", "localStorage is unavailable", bytes),
    };
  }

  // Native setItem is atomic. Snapshot nonstandard backends which can throw
  // after mutation. Verify equality against storage even after a local hit:
  // direct writes and other tabs can change the value without notifying us.
  let previous: string | null | undefined;
  const atomic = typeof Storage !== "undefined" && storage instanceof Storage &&
    storage.setItem === Storage.prototype.setItem;
  if (!atomic || !last || same) {
    try {
      previous = storage.getItem(key);
    } catch (error) {
      recordDiagnostic(key, "read", error);
    }
  }
  try {
    if (serialized !== previous) storage.setItem(key, serialized);
    if (!same) {
      let writes = lastWrites.get(storage);
      if (!writes) lastWrites.set(storage, writes = new Map());
      writes.set(key, { serialized, bytes });
    }
    return { ok: true, key, bytes, serialized };
  } catch (error) {
    const kind: StorageErrorKind = isQuotaError(error) ? "quota" : "write";
    const diagnostic = recordDiagnostic(key, kind, error, bytes);
    try {
      if (!atomic && previous !== undefined && storage.getItem(key) !== previous) {
        if (previous === null) storage.removeItem(key);
        else storage.setItem(key, previous);
      }
    } catch (restoreError) {
      recordDiagnostic(key, "write", restoreError, previous ? utf8Bytes(previous) : 0);
    }
    return { ok: false, key, bytes, error: diagnostic };
  }
}

function allStorageKeys() {
  const storage = getStorage();
  if (!storage) return null;
  const keys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null) keys.push(key);
    }
    return keys;
  } catch (error) {
    recordDiagnostic("localStorage", "read", error);
    return null;
  }
}

function isNoticeAttemptKey(key: string) {
  return NOTICE_RESOLVE_ATTEMPT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isManagedKey(key: string) {
  return CLEARABLE_KEYS.has(key) || isNoticeAttemptKey(key) ||
    key === ONBOARDING_KEY || key === THEME_KEY;
}

function isClearableKey(key: string, includePreferences: boolean) {
  return CLEARABLE_KEYS.has(key) || isNoticeAttemptKey(key) ||
    (includePreferences && (key === ONBOARDING_KEY || key === THEME_KEY || key === OWNER_SALT_KEY));
}

/** Enumerate existing managed keys, including dynamic per-notice keys. */
export function listManagedStorageKeys() {
  const keys = allStorageKeys();
  if (!keys) return [];
  return keys.filter(isManagedKey).sort();
}

/**
 * Inspect localStorage without changing it. `utf8Bytes` is a portable lower
 * bound for quota diagnostics; browser quota accounting can differ.
 */
export function getStorageUsage(): StorageUsage {
  const keys = allStorageKeys();
  if (!keys) {
    return {
      ok: false,
      totalCharacters: 0,
      totalUtf8Bytes: 0,
      entries: [],
      error: getLastStorageDiagnostic() || recordDiagnostic(
        "localStorage",
        "unavailable",
        "localStorage is unavailable",
      ),
    };
  }
  const entries: StorageUsageEntry[] = [];
  for (const key of keys) {
    const value = readRaw(key);
    if (value === null) continue;
    entries.push({
      key,
      characters: value.length,
      utf8Bytes: utf8Bytes(value),
      managed: isManagedKey(key),
      cache: isClearableKey(key, false),
    });
  }
  return {
    ok: true,
    totalCharacters: entries.reduce((sum, entry) => sum + entry.characters, 0),
    totalUtf8Bytes: entries.reduce((sum, entry) => sum + entry.utf8Bytes, 0),
    entries: entries.sort((left, right) => right.utf8Bytes - left.utf8Bytes),
  };
}

// User-selected resets preserve active leases and request rate limits.
export const cacheGroups = ["koan", "cle", "grades", "materials"] as const;
export type CacheGroup = typeof cacheGroups[number];

const groupKeys: Record<CacheGroup, readonly string[]> = {
  koan: [KOAN_CACHE_KEY, LEGACY_STORAGE_KEYS[0], "koan-plus-notice-url-cache-v1"],
  cle: [CLE_CACHE_KEY, LEGACY_STORAGE_KEYS[1], TASK_FIRST_SEEN_KEY],
  grades: [GRADES_CACHE_KEY],
  materials: [CLE_MATERIALS_CACHE_KEY, MATERIAL_HISTORY_KEY],
};

export function selectedCacheKeys(groups: readonly CacheGroup[]) {
  const keys = groups.flatMap(group => groupKeys[group]);
  // A retained materials cache still needs its account index.
  if (groups.includes("cle") && groups.includes("materials")) keys.push(CLE_OWNER_HASH_KEY);
  return keys;
}

export function clearCacheGroups(groups: readonly CacheGroup[]): StorageClearResult {
  const storage = getStorage();
  if (!storage) return { ok: false, removed: [], failed: [
    recordDiagnostic("localStorage", "unavailable", "localStorage is unavailable"),
  ] };
  const keys = selectedCacheKeys(groups);
  if (groups.includes("koan")) {
    for (const key of KOAN_COORDINATION_KEYS) {
      if (key === "koan-plus-light-refresh-attempt-v1") {
        // Preserve expired attempt history, which cannot block a refresh.
        try {
          const timestamp = Number(storage.getItem(key));
          if (timestamp > 0 && timestamp <= Date.now() - RETRY_BASE_MS) continue;
        } catch { /* Still attempt removal. */ }
      }
      keys.push(key);
    }
  }
  if (groups.includes("cle")) keys.push(...CLE_COORDINATION_KEYS);
  if (groups.includes("grades")) keys.push(...GRADES_COORDINATION_KEYS);
  const result = removeKeys(storage, keys);
  try { clearSyncState(storage, groups); }
  catch (error) {
    result.ok = false;
    result.failed.push(recordDiagnostic(SYNC_STATE_KEY, "remove", error));
  }
  return result;
}

/**
 * Remove all cache, coordination, legacy and dynamic notice-attempt values.
 * Preferences/onboarding are intentionally retained unless explicitly asked
 * for, so a cache reset cannot silently reset the consent flow or theme.
 */
export function clearCacheStorage(options: { includePreferences?: boolean } = {}): StorageClearResult {
  const includePreferences = Boolean(options.includePreferences);
  const storage = getStorage();
  if (!storage) {
    const error = getLastStorageDiagnostic() || recordDiagnostic(
      "localStorage",
      "unavailable",
      "localStorage is unavailable",
    );
    return { ok: false, removed: [], failed: [error] };
  }
  const existing = allStorageKeys() || [];
  const keys = [...new Set([
    ...existing.filter((key) => isClearableKey(key, includePreferences)),
    ...[...CLEARABLE_KEYS].filter((key) => isClearableKey(key, includePreferences)),
  ])].sort();
  return removeKeys(storage, keys);
}

function removeKeys(storage: Storage, keys: string[]): StorageClearResult {
  const removed: string[] = [];
  const failed: StorageDiagnostic[] = [];
  for (const key of keys) {
    try {
      storage.removeItem(key);
      lastWrites.get(storage)?.delete(key);
      removed.push(key);
    } catch (error) {
      failed.push(recordDiagnostic(key, "remove", error));
    }
  }
  return { ok: failed.length === 0, removed, failed };
}

export function clearAllStoredData() {
  return clearCacheStorage({ includePreferences: true });
}

/**
 * Export only JSON cache values, never credentials or browser session data.
 * Malformed values are retained as raw strings so a user can still hand the
 * backup to a recovery tool instead of losing the evidence.
 */
export function exportCacheJson(): StorageExportResult {
  const entries: Record<string, unknown> = {};
  const rawEntries: Record<string, string> = {};
  const keys: string[] = [];
  const rawKeys: string[] = [];
  for (const key of CACHE_KEYS) {
    const raw = readRaw(key);
    if (raw === null) continue;
    try {
      entries[key] = stripOwnerFields(JSON.parse(raw));
      keys.push(key);
    } catch (error) {
      rawEntries[key] = raw.replace(/owner-v1:[a-f0-9]{64}/gi, "[owner omitted]");
      rawKeys.push(key);
      recordDiagnostic(key, "parse", error, utf8Bytes(raw));
    }
  }
  const payload = {
    format: "koan-plus-cache-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    entries,
    rawEntries,
  };
  try {
    const json = JSON.stringify(payload, null, 2);
    if (json === undefined) throw new TypeError("JSON.stringify returned undefined");
    return { ok: true, json, bytes: utf8Bytes(json), keys, rawKeys };
  } catch (error) {
    return {
      ok: false,
      error: recordDiagnostic("cache-export", "export", error),
    };
  }
}

export function loadOnboardingRecord(): OnboardingRecord | null {
  const record = readJson<Partial<OnboardingRecord>>(ONBOARDING_KEY);
  if (
    record?.completed !== true ||
    record.termsVersion !== TERMS_VERSION ||
    record.privacyVersion !== PRIVACY_VERSION ||
    typeof record.acceptedAt !== "string"
  ) {
    return null;
  }
  return record as OnboardingRecord;
}

function createOnboardingRecord(): OnboardingRecord {
  return {
    completed: true,
    termsVersion: TERMS_VERSION,
    privacyVersion: PRIVACY_VERSION,
    acceptedAt: new Date().toISOString(),
  };
}

export function saveOnboardingRecordResult(): StorageWriteResult {
  return writeJson(ONBOARDING_KEY, createOnboardingRecord());
}

export function loadCache<T>(raw?: string | null): T | null {
  return readJson<T>(KOAN_CACHE_KEY, raw);
}

export function loadOwnerSalt(): string | null {
  const value = readJson<unknown>(OWNER_SALT_KEY);
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

export function saveOwnerSalt(value: string): StorageWriteResult {
  return writeJson(OWNER_SALT_KEY, value);
}

export function stripOwnerFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripOwnerFields);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => ![
    "ownerHash", "resourceOwners", "ownerSalt", "currentUserId", "userId", "userName", "username", "loginId", "studentId",
  ].includes(key)).map(([key, item]) => [key, stripOwnerFields(item)]));
}

export function saveCache<T>(cache: T): StorageWriteResult {
  return writeJson(KOAN_CACHE_KEY, cache);
}

export function loadGradesCache(raw?: string | null): unknown {
  return hydrateGradeGroups(readJson<unknown>(GRADES_CACHE_KEY, raw));
}

export function saveGradesCache(cache: GradeData): StorageWriteResult {
  return writeJson(GRADES_CACHE_KEY, serializeGradeData(cache));
}

export function loadCleCache(raw?: string | null): CleData | null {
  const cache = readJson<CleData>(CLE_CACHE_KEY, raw);
  if (!cache || typeof cache !== "object" || Array.isArray(cache)) return null;
  const restored = restoreCleAnnouncements(cache);
  // Older builds accepted gradebook summaries without checking attempts.
  // Invalidate only those conclusions, preserving retry limits and other rows.
  let recheck = 0;
  if (Array.isArray(restored.tasks)) {
    for (const task of restored.tasks) {
      if (task?.status !== "提出済み" || task.statusSource !== "grade-status") continue;
      task.status = "状態不明";
      delete task.statusSource;
      delete task.statusUpdatedAt;
      delete task.score;
      recheck++;
    }
  }
  if (recheck) {
    restored.taskStatusesUpdatedAt = null;
    restored.taskStatusPendingCount = (restored.taskStatusPendingCount || 0) + recheck;
  }
  return restored;
}

export function saveCleCache(cache: CleData): StorageWriteResult {
  // Invalidate before switching owners. If the index write hits quota,
  // readers can still recover from the authoritative cache.
  const owner = cache.ownerHash || null;
  const indexed = readJson<unknown>(CLE_OWNER_HASH_KEY);
  if (indexed !== null && indexed !== owner) {
    const storage = getStorage();
    if (storage) {
      const result = removeKeys(storage, [CLE_OWNER_HASH_KEY]);
      if (!result.ok) return { ok: false, key: CLE_CACHE_KEY, error: result.failed[0] };
    }
  }
  const result = writeJson(CLE_CACHE_KEY, compactCleCache(cache));
  if (result.ok && owner && owner !== indexed) writeJson(CLE_OWNER_HASH_KEY, owner);
  return result;
}

export function loadCleOwnerHash(): string | null {
  const owner = readJson<unknown>(CLE_OWNER_HASH_KEY);
  if (typeof owner === "string" && owner) return owner;
  const legacy = loadCleCache()?.ownerHash;
  return typeof legacy === "string" && legacy ? legacy : null;
}

export function clearCleCache(): StorageClearResult {
  const storage = getStorage();
  if (!storage) return { ok: false, removed: [], failed: [
    recordDiagnostic(CLE_CACHE_KEY, "unavailable", "localStorage is unavailable"),
  ] };
  return removeKeys(storage, [CLE_OWNER_HASH_KEY, CLE_CACHE_KEY]);
}

export function loadCleMaterialsCache<T>(): T | null {
  return readJson<T>(CLE_MATERIALS_CACHE_KEY);
}

export function saveCleMaterialsCache<T>(cache: T): StorageWriteResult {
  return writeJson(CLE_MATERIALS_CACHE_KEY, cache);
}

export function loadTaskFirstSeen(ownerHash?: string): FirstSeen | null {
  const stored = readJson<{ ownerHash?: string; tasks?: FirstSeen }>(TASK_FIRST_SEEN_KEY);
  if (stored?.ownerHash !== ownerHash) return null;
  const value = stored?.tasks;
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

export function saveTaskFirstSeen(tasks: FirstSeen, ownerHash?: string) {
  return writeJson(TASK_FIRST_SEEN_KEY, { ownerHash, tasks });
}
