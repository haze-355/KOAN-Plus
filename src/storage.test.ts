import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TASK_FIRST_SEEN_KEY,
  loadTaskFirstSeen,
  saveTaskFirstSeen,
  CLE_CACHE_KEY,
  CLE_OWNER_HASH_KEY,
  clearCleCache,
  loadCleOwnerHash,
  saveCleCache,
  CLE_MATERIALS_CACHE_KEY,
  GRADES_CACHE_KEY,
  KOAN_CACHE_KEY,
  ONBOARDING_KEY,
  THEME_KEY,
  clearAllStoredData,
  clearCacheStorage, clearCacheGroups,
  clearStorageDiagnostics,
  exportCacheJson,
  getStorageDiagnostics,
  getStorageUsage,
  listManagedStorageKeys,
  loadCache,
  loadGradesCache,
  saveCache,
  saveGradesCache,
  saveOnboardingRecordResult,
} from "./storage";
import { EMPTY_CLE_DATA } from "./cle";
import { groupCredits } from "./grades";
import type { GradeData } from "./koan";

function stubLocalStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  let setFailure: unknown = null;
  const storage = {
    get length() {
      return values.size;
    },
    key(index: number) {
      return [...values.keys()][index] || null;
    },
    getItem(key: string) {
      return values.has(key) ? values.get(key)! : null;
    },
    setItem(key: string, value: string) {
      if (setFailure) throw setFailure;
      values.set(key, String(value));
    },
    removeItem(key: string) {
      values.delete(key);
    },
  } as Storage;
  vi.stubGlobal("localStorage", storage);
  return {
    values,
    failWrites(error: unknown) {
      setFailure = error;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearStorageDiagnostics();
});

describe("safe cache persistence", () => {
  it("reads only the owner index, falls back to legacy caches and clears both keys", () => {
    const data = { ...EMPTY_CLE_DATA, ownerHash: "synthetic-a" };
    const { values } = stubLocalStorage({ [CLE_CACHE_KEY]: JSON.stringify(data) });
    expect(loadCleOwnerHash()).toBe(data.ownerHash);
    expect(saveCleCache(data).ok).toBe(true);
    const read = vi.spyOn(localStorage, "getItem");
    expect(loadCleOwnerHash()).toBe(data.ownerHash);
    expect(read.mock.calls).toEqual([[CLE_OWNER_HASH_KEY]]);
    expect(saveCleCache({ ...data, ownerHash: "synthetic-b" }).ok).toBe(true);
    expect(loadCleOwnerHash()).toBe("synthetic-b");
    expect(saveCleCache(EMPTY_CLE_DATA).ok).toBe(true);
    expect(loadCleOwnerHash()).toBeNull();
    saveCleCache(data);
    expect(clearCleCache().ok).toBe(true);
    expect(values.size).toBe(0);
    saveCleCache(data);
    clearCacheStorage();
    expect(loadCleOwnerHash()).toBeNull();
  });

  it("never exposes a stale owner if the index exceeds quota", () => {
    stubLocalStorage();
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "synthetic-a" });
    const set = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key === CLE_OWNER_HASH_KEY) throw Object.assign(new Error(), { name: "QuotaExceededError" });
      set(key, value);
    });
    expect(saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "synthetic-b" }).ok).toBe(true);
    expect(loadCleOwnerHash()).toBe("synthetic-b");
  });

  it("skips native rereads on changed writes but verifies a repeated value after direct edits", () => {
    class AtomicStorage {
      value: string | null = null;
      getItem = vi.fn(() => this.value);
      setItem(_key: string, value: string) { this.value = value; }
    }
    const storage = new AtomicStorage();
    vi.stubGlobal("Storage", AtomicStorage);
    vi.stubGlobal("localStorage", storage);
    saveCache(1);
    saveCache(2);
    expect(storage.getItem).toHaveBeenCalledOnce();
    storage.setItem(KOAN_CACHE_KEY, "3");
    saveCache(2);
    expect(storage.value).toBe("2");
  });

  it("restores the latest external value when a non-atomic backend mutates before throwing", () => {
    const { values } = stubLocalStorage();
    saveCache(1);
    localStorage.setItem(KOAN_CACHE_KEY, "2");
    vi.spyOn(localStorage, "setItem").mockImplementationOnce((key, value) => {
      values.set(key, value);
      throw Object.assign(new Error(), { name: "QuotaExceededError" });
    });
    expect(saveCache(3)).toMatchObject({ ok: false, error: { kind: "quota" } });
    expect(values.get(KOAN_CACHE_KEY)).toBe("2");
  });

  it("counts bytes without TextEncoder on older hosts", () => {
    stubLocalStorage();
    vi.stubGlobal("TextEncoder", undefined);
    expect(saveCache("合😀")).toMatchObject({ ok: true, bytes: 9 });
  });

  it("stores grade courses once, returns the exact raw write and restores groups", () => {
    const fake = stubLocalStorage();
    const courses = [{ course: "合成科目", minorCategory: "架空区分", majorCategory: "合成区分", credits: 2, year: "2026", term: "秋", grade: "A", pass: "合" }];
    const data: GradeData = {
      creditsTotal: 2, cumulativeGpa: "", termGpas: [], history: [],
      updatedAt: "2026-09-05T00:00:00.000Z", courses, groups: groupCredits(courses),
    };
    const write = saveGradesCache(data);
    const raw = fake.values.get(GRADES_CACHE_KEY)!;
    expect(write).toMatchObject({ ok: true, serialized: raw });
    expect(JSON.parse(raw)).not.toHaveProperty("groups");
    expect(loadGradesCache()).toEqual(data);

    const legacy = { ...data, courses: [] };
    fake.values.set(GRADES_CACHE_KEY, JSON.stringify(legacy));
    expect(loadGradesCache()).toEqual(legacy);
    expect(saveGradesCache(legacy).ok).toBe(true);
    expect(loadGradesCache()).toEqual(legacy);

    fake.values.set(GRADES_CACHE_KEY, JSON.stringify({ ...data, courses: [null], groups: null }));
    expect(loadGradesCache()).toBeNull();
  });

  it("counts UTF-8 bytes like TextEncoder, including malformed surrogate pairs", () => {
    const values = ["ASCII", "日本語", "😀🐙", "\ud83dA\udc00", "\ud800\ud83d\ude00", ""];
    stubLocalStorage(Object.fromEntries(values.map((value, i) => [`utf8-${i}`, value])));
    const encoder = new TextEncoder();
    expect(getStorageUsage().entries.sort((a, b) => a.key.localeCompare(b.key)).map((entry) => entry.utf8Bytes))
      .toEqual(values.map((value) => encoder.encode(value).byteLength));
    for (const value of values) {
      expect(saveCache(value)).toMatchObject({ ok: true, bytes: encoder.encode(JSON.stringify(value)).byteLength });
    }
  });

  it("skips an identical write even when the storage quota is exhausted", () => {
    const fake = stubLocalStorage({ [KOAN_CACHE_KEY]: '{"same":true}' });
    fake.failWrites(Object.assign(new Error("quota"), { name: "QuotaExceededError" }));
    expect(saveCache({ same: true })).toEqual({ ok: true, key: KOAN_CACHE_KEY, bytes: 13, serialized: '{"same":true}' });
    expect(getStorageDiagnostics()).toEqual([]);
  });

  it("returns null and records a diagnostic for malformed JSON", () => {
    stubLocalStorage({ [KOAN_CACHE_KEY]: "{broken" });

    expect(loadCache()).toBeNull();
    const recorded = getStorageDiagnostics();
    expect(recorded[recorded.length - 1]).toMatchObject({
      key: KOAN_CACHE_KEY,
      kind: "parse",
    });
  });

  it("keeps the previous value when JSON serialization fails", () => {
    const { values } = stubLocalStorage({ [KOAN_CACHE_KEY]: '{"old":true}' });
    const circular: { self?: unknown } = {};
    circular.self = circular;

    const result = saveCache(circular);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("serialize");
    expect(values.get(KOAN_CACHE_KEY)).toBe('{"old":true}');
  });

  it("keeps the previous value and exposes quota failures", () => {
    const fake = stubLocalStorage({ [KOAN_CACHE_KEY]: '{"old":true}' });
    const quotaError = Object.assign(new Error("storage full"), {
      name: "QuotaExceededError",
    });
    fake.failWrites(quotaError);

    const result = saveCache({ replacement: true });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("quota");
    expect(fake.values.get(KOAN_CACHE_KEY)).toBe('{"old":true}');
  });

  it("returns a failed onboarding result instead of claiming consent was saved", () => {
    const fake = stubLocalStorage();
    fake.failWrites(Object.assign(new Error("storage blocked"), { name: "SecurityError" }));

    const result = saveOnboardingRecordResult();

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("write");
  });
});

describe("cache maintenance", () => {
  it("keeps the new task baseline local to its owner", () => {
    stubLocalStorage();
    const tasks = { "course:task": 123 };
    saveTaskFirstSeen(tasks, "owner-a");
    expect(loadTaskFirstSeen("owner-a")).toEqual(tasks);
    expect(loadTaskFirstSeen("owner-b")).toBeNull();
    expect(loadTaskFirstSeen()).toBeNull();
  });

  it("lists and clears legacy and dynamic notice-attempt keys", () => {
    const fake = stubLocalStorage({
      [KOAN_CACHE_KEY]: "{}",
      [TASK_FIRST_SEEN_KEY]: "{}",
      "koan-plus-cache-v2": "{}",
      "koan-plus-notice-resolve-attempt-v1:/notice?id=1": "1",
      [THEME_KEY]: "dark",
      [ONBOARDING_KEY]: "{}",
      unrelated: "keep",
    });

    expect(listManagedStorageKeys()).toEqual(expect.arrayContaining([
      KOAN_CACHE_KEY,
      "koan-plus-cache-v2",
      "koan-plus-notice-resolve-attempt-v1:/notice?id=1",
      THEME_KEY,
      ONBOARDING_KEY,
    ]));

    const result = clearCacheStorage();

    expect(result.ok).toBe(true);
    expect(fake.values.has(KOAN_CACHE_KEY)).toBe(false);
    expect(fake.values.has(TASK_FIRST_SEEN_KEY)).toBe(false);
    expect(fake.values.has("koan-plus-cache-v2")).toBe(false);
    expect(fake.values.has("koan-plus-notice-resolve-attempt-v1:/notice?id=1")).toBe(false);
    expect(fake.values.get(THEME_KEY)).toBe("dark");
    expect(fake.values.get(ONBOARDING_KEY)).toBe("{}");
    expect(fake.values.get("unrelated")).toBe("keep");

    clearAllStoredData();
    expect(fake.values.has(THEME_KEY)).toBe(false);
    expect(fake.values.has(ONBOARDING_KEY)).toBe(false);
  });

  it("reports per-key and total storage size without writing", () => {
    stubLocalStorage({
      [THEME_KEY]: "light",
      [KOAN_CACHE_KEY]: "あいう",
      [CLE_CACHE_KEY]: JSON.stringify({ tasks: [] }),
      [CLE_MATERIALS_CACHE_KEY]: "{}",
    });

    const usage = getStorageUsage();

    expect(usage.ok).toBe(true);
    expect(usage.totalCharacters).toBeGreaterThan(0);
    expect(usage.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: KOAN_CACHE_KEY, managed: true, cache: true }),
      expect.objectContaining({ key: THEME_KEY, managed: true, cache: false }),
      expect.objectContaining({ key: CLE_CACHE_KEY, managed: true }),
    ]));
  });

  it("exports current JSON caches without exporting preferences", () => {
    stubLocalStorage({
      [KOAN_CACHE_KEY]: JSON.stringify({ notices: [] }),
      [TASK_FIRST_SEEN_KEY]: JSON.stringify({ ownerHash: "owner-a", tasks: { "course:task": null } }),
      [THEME_KEY]: "dark",
    });

    const result = exportCacheJson();

    expect(result.ok).toBe(true);
    if (result.ok) {
      const payload = JSON.parse(result.json) as {
        entries: Record<string, unknown>;
      };
      expect(payload.entries[KOAN_CACHE_KEY]).toEqual({ notices: [] });
      expect(payload.entries[TASK_FIRST_SEEN_KEY]).toEqual({ tasks: { "course:task": null } });
      expect(payload.entries[THEME_KEY]).toBeUndefined();
      expect(result.bytes).toBeGreaterThan(0);
    }
  });
});

it("clears only selected resources and preserves active request limits", () => {
  const attempt = "koan-plus-light-refresh-attempt-v1";
  const fake = stubLocalStorage({ [KOAN_CACHE_KEY]: "{}", [GRADES_CACHE_KEY]: "{}",
    [CLE_CACHE_KEY]: "{}", [CLE_MATERIALS_CACHE_KEY]: "{}", [CLE_OWNER_HASH_KEY]: '"owner"', [attempt]: "42" });
  const historyKey = "koan-plus-material-starts-v1";
  fake.values.set(historyKey, JSON.stringify(["fixture"]));
  expect(clearCacheGroups(["koan", "cle"]).ok).toBe(true);
  expect(fake.values.has(KOAN_CACHE_KEY)).toBe(false);
  expect(fake.values.has(CLE_CACHE_KEY)).toBe(false);
  expect(fake.values.get(attempt)).toBe("42");
  expect(fake.values.has(GRADES_CACHE_KEY)).toBe(true);
  expect(fake.values.has(CLE_MATERIALS_CACHE_KEY)).toBe(true);
  expect(loadCleOwnerHash()).toBe("owner");
  expect(fake.values.has(historyKey)).toBe(true);
  clearCacheGroups(["materials"]);
  expect(fake.values.has(historyKey)).toBe(false);
});

it("clears coordination and source failures only for the selected cache groups", () => {
  const state = "koan-plus-sync-state-v1";
  const attempt = { retryAt: Date.now() + 60_000, failures: 1 };
  const source = { count: 2, failedAt: Date.now() };
  const koan = ["light-refresh-attempt-v1", "light-refresh-lease-v1", "light-refresh-failure-v1",
    "snapshot-attempt-v1", "snapshot-lease-v1", "snapshot-failure-v1", "snapshot-completed-v2"];
  const cle = ["refresh-attempt", "refresh-lease", "refresh-failure", "courses-failure", "tasks-failure", "messages-failure"]
    .map(key => "cle-" + key + "-v1");
  const grades = ["grades-attempt-v1", "grades-lease-v1"];
  const { values } = stubLocalStorage({
    [state]: JSON.stringify({ dashboard: attempt, reference: attempt, grades: attempt, dashboardSources: { koan: source, cle: source } }),
    ...Object.fromEntries([...koan, ...cle, ...grades].map(key => ["koan-plus-" + key, String(Date.now())])),
  });
  const remaining = () => [...values.keys()].filter(key => key !== state).map(key => key.slice("koan-plus-".length));
  expect(clearCacheGroups(["koan"]).ok).toBe(true);
  expect(remaining()).toEqual([...cle, ...grades]);
  expect(JSON.parse(values.get(state)!)).toEqual({ grades: attempt, dashboardSources: { cle: source } });
  clearCacheGroups(["grades"]);
  expect(remaining()).toEqual(cle);
  expect(JSON.parse(values.get(state)!)).toEqual({ dashboardSources: { cle: source } });
  clearCacheGroups(["cle"]);
  expect(remaining()).toEqual([]);
  expect(JSON.parse(values.get(state)!)).toEqual({ dashboardSources: {} });
});
