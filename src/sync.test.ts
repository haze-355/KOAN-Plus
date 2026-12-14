import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isKoanCacheFresh, type KoanData } from "./koan";
import { EMPTY_CLE_DATA, isCleCacheFresh } from "./cle";

beforeEach(() => {
  vi.resetModules();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("sync coordination", () => {
  it("parses each shared value once and sees both local and external writes", async () => {
    const { SYNC_STATE_KEY, syncRetryAt, startSyncAttempt } = await import("./sync");
    const raw = (retryAt: number) => JSON.stringify({ grades: { retryAt, failures: 1 } });
    localStorage.setItem(SYNC_STATE_KEY, raw(10));
    const parse = vi.spyOn(JSON, "parse");
    try {
      const first = syncRetryAt("grades");
      const repeated = syncRetryAt("grades");
      startSyncAttempt("grades");
      const local = syncRetryAt("grades");
      localStorage.setItem(SYNC_STATE_KEY, raw(20));
      const external = syncRetryAt("grades");
      expect(parse).toHaveBeenCalledTimes(2);
      expect([first, repeated, external]).toEqual([10, 10, 20]);
      expect(local).toBe(10);
    } finally {
      parse.mockRestore();
    }
  });

  it("does not run work when another tab owns the lock", async () => {
    vi.stubGlobal("navigator", { locks: { request: (_: string, __: unknown, callback: (lock: null) => unknown) => callback(null) } });
    const { coordinateSync } = await import("./sync");
    const work = vi.fn();
    expect(await coordinateSync(work)).toBe(false);
    expect(work).not.toHaveBeenCalled();
  });

  it("coalesces overlapping work and releases the gate after failures", async () => {
    vi.stubGlobal("navigator", {});
    const { coordinateSync } = await import("./sync");
    let release!: () => void;
    const first = coordinateSync(() => new Promise<void>((resolve) => { release = resolve; }));
    const work = vi.fn();
    expect(await coordinateSync(work)).toBe(false);
    expect(work).not.toHaveBeenCalled();
    release();
    expect(await first).toBe(true);
    await expect(coordinateSync(async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(await coordinateSync(work)).toBe(true);
  });

  it("allows concurrent writers for different targets and keeps the default lock name", async () => {
    const request = vi.fn(async (name: string, options: unknown, callback: (lock: { name: string }) => Promise<boolean>) =>
      callback({ name }));
    vi.stubGlobal("navigator", { locks: { request } });
    const { coordinateSync } = await import("./sync");
    let release!: () => void;
    const reference = coordinateSync(() => new Promise<void>((resolve) => { release = resolve; }), "reference");
    const work = vi.fn();
    expect(await coordinateSync(work, "reference")).toBe(false);
    expect(await coordinateSync(work, "dashboard")).toBe(true);
    expect(await coordinateSync(work, "grades")).toBe(true);
    expect(await coordinateSync(work)).toBe(true);
    expect(request.mock.calls.map(([name]) => name)).toEqual([
      "koan-plus-sync:reference", "koan-plus-sync:dashboard", "koan-plus-sync:grades", "koan-plus-sync",
    ]);
    expect(request.mock.calls.every(([, options]) => (options as { ifAvailable?: boolean }).ifAvailable)).toBe(true);
    release();
    expect(await reference).toBe(true);
    expect(await coordinateSync(work, "reference")).toBe(true);
  });

  it("backs off authentication failures across reloads, and resets after success", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T00:00:00Z"));
    const sync = await import("./sync");
    sync.startSyncAttempt("grades");
    sync.finishSyncAttempt("grades", false);
    expect(sync.syncRetryAt("grades") - Date.now()).toBe(120_000);
    vi.resetModules();
    const reloaded = await import("./sync");
    expect(reloaded.syncRetryAt("grades")).toBe(sync.syncRetryAt("grades"));
    reloaded.finishSyncAttempt("grades", false);
    expect(reloaded.syncRetryAt("grades") - Date.now()).toBe(240_000);
    reloaded.finishSyncAttempt("grades", true);
    expect(reloaded.syncRetryAt("grades")).toBe(Date.now() + 60_000);
    expect(reloaded.syncRetryAt("grades", true)).toBe(0);
  });

  it("reserves automatic starts across tabs and restarts the interval at completion", async () => {
    vi.useFakeTimers();
    const sync = await import("./sync");
    sync.startSyncAttempt("dashboard", false);
    vi.resetModules();
    const other = await import("./sync");
    expect(other.startSyncAttempt("dashboard", false)).toBe(false);
    expect(other.readSyncState()?.dashboard?.manualRuns).toEqual([]);
    vi.advanceTimersByTime(20_000);
    other.finishSyncAttempt("dashboard", true);
    expect(sync.syncRetryAt("dashboard")).toBe(Date.now() + 60_000);
    expect(sync.syncRetryAt("dashboard", true)).toBe(0);
    expect(sync.startSyncAttempt("dashboard", false)).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(sync.startSyncAttempt("dashboard", false)).not.toBe(false);
    expect(sync.readSyncState()?.dashboard?.manualRuns).toEqual([]);
  });

  it("retains the retry guard when storage reads work but writes fail", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("quota"); } });
    const sync = await import("./sync");
    sync.startSyncAttempt("grades");
    expect(sync.syncRetryAt("grades")).toBe(0);
    sync.finishSyncAttempt("grades", false);
    expect(sync.syncRetryAt("grades") - Date.now()).toBeGreaterThan(119_000);
  });

  it.each(["{", "null", "[]", "false", "123", '"invalid"'])(
    "repairs the shared sync state when stored as %s",
    async (raw) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-09-05T00:00:00Z"));
      const sync = await import("./sync");
      localStorage.setItem(sync.SYNC_STATE_KEY, raw);
      vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("quota"); });
      sync.finishSyncAttempt("reference", false);
      sync.startSyncAttempt("grades");

      vi.resetModules();
      const reloaded = await import("./sync");
      expect(reloaded.syncRetryAt("reference")).toBe(Date.now() + 120_000);
      expect(reloaded.syncRetryAt("grades")).toBe(0);
    },
  );

  it("reads newer state from other tabs after a transient write failure", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-09-05T00:00:00Z").getTime();
    vi.setSystemTime(now);
    let raw: string | null = null;
    const setItem = vi.fn((_key: string, value: string) => { raw = value; });
    vi.stubGlobal("localStorage", { getItem: () => raw, setItem });
    const sync = await import("./sync");
    sync.startSyncAttempt("grades");
    setItem.mockImplementationOnce(() => { throw new Error("transient quota"); });
    sync.finishSyncAttempt("grades", false);
    expect(sync.syncRetryAt("grades")).toBe(now + 120_000);

    // A newer successful attempt can have a shorter retry window.
    raw = JSON.stringify({
      grades: { failures: 0, retryAt: now + 60_005, updatedAt: now + 5 },
      dashboard: { failures: 0, retryAt: now + 60_010, updatedAt: now + 10 },
    });
    expect(sync.syncRetryAt("grades")).toBe(now + 60_005);
    expect(sync.syncRetryAt("dashboard")).toBe(now + 60_010);
    sync.startSyncAttempt("reference");
    expect(JSON.parse(raw)).toMatchObject({
      grades: { retryAt: now + 60_005 },
      dashboard: { retryAt: now + 60_010 },
      reference: { retryAt: 0, manualRuns: [now] },
    });
    raw = null;
    expect(sync.syncRetryAt("grades")).toBe(0);
  });

  it("preserves dashboardSources while merging failed attempts with another tab's writes", async () => {
    const { SYNC_STATE_KEY, finishSyncAttempt, startSyncAttempt, syncRetryAt } = await import("./sync");
    const original = { koan: { count: 1, failedAt: 1 } };
    const updated = { cle: { count: 2, failedAt: 2 } };
    const read = () => JSON.parse(localStorage.getItem(SYNC_STATE_KEY)!);
    localStorage.setItem(SYNC_STATE_KEY, JSON.stringify({ dashboardSources: original }));

    startSyncAttempt("reference");
    expect(read().dashboardSources).toEqual(original);
    const write = vi.spyOn(localStorage, "setItem");
    write.mockImplementationOnce(() => { throw new Error("transient quota"); });
    finishSyncAttempt("reference", false);
    expect(read().dashboardSources).toEqual(original);
    const pendingRetry = syncRetryAt("reference");

    localStorage.setItem(SYNC_STATE_KEY, JSON.stringify({ ...read(), dashboardSources: updated }));
    const readItem = vi.spyOn(localStorage, "getItem");
    readItem.mockImplementationOnce(() => { throw new Error("transient read"); });
    expect(syncRetryAt("reference")).toBe(pendingRetry);

    const updatedRaw = localStorage.getItem(SYNC_STATE_KEY);
    const failRead = () => { throw new Error("transient read"); };
    readItem.mockImplementationOnce(failRead).mockImplementationOnce(failRead);
    startSyncAttempt("grades");
    expect(localStorage.getItem(SYNC_STATE_KEY)).toBe(updatedRaw);
    const pendingGradesRetry = syncRetryAt("grades");
    expect(pendingGradesRetry).toBe(0);
    startSyncAttempt("dashboard");
    expect(read()).toMatchObject({
      dashboardSources: updated,
      reference: { failures: 1, retryAt: pendingRetry },
      grades: { failures: 0, retryAt: pendingGradesRetry },
    });
  });

  it("expires at the boundary and rejects future and invalid timestamps", async () => {
    const { isSyncFresh } = await import("./sync");
    const now = Date.now();
    expect(isSyncFresh(new Date(now - 59_999).toISOString(), 60_000, now)).toBe(true);
    expect(isSyncFresh(new Date(now - 60_000).toISOString(), 60_000, now)).toBe(false);
    expect(isSyncFresh(new Date(now + 1).toISOString(), 60_000, now)).toBe(false);
    expect(isSyncFresh("invalid", 60_000, now)).toBe(false);
  });
});

it("manual refresh checks recent data without expiring long-lived course caches", () => {
  const recent = new Date(Date.now() - 120_000).toISOString();
  const koan: KoanData = {
    schedule: [], courses: [], changes: [], surveys: [], notices: [],
    lightUpdatedAt: recent, snapshotUpdatedAt: recent, scheduleUpdatedAt: recent,
    futureScheduleUpdatedAt: recent, coursesUpdatedAt: recent, changesUpdatedAt: recent,
    futureChangesUpdatedAt: recent, surveysUpdatedAt: recent, noticesUpdatedAt: recent,
  };
  expect(isKoanCacheFresh(koan)).toBe(true);
  expect(isKoanCacheFresh(koan, true)).toBe(false);
  expect(isKoanCacheFresh({ ...koan, changesUpdatedAt: new Date().toISOString(), noticesUpdatedAt: new Date().toISOString() }, true)).toBe(false);
  const cle = { ...EMPTY_CLE_DATA, taskScopeVersion: 3, coursesUpdatedAt: recent, tasksUpdatedAt: recent, messagesUpdatedAt: recent, taskStatusesUpdatedAt: recent };
  expect(isCleCacheFresh(cle)).toBe(true);
  expect(isCleCacheFresh(cle, true)).toBe(false);
});

it("allows immediate manual retries and applies the rolling brake across reloads", async () => {
  vi.useFakeTimers();
  const sync = await import("./sync");
  const now = Date.now();
  sync.finishSyncAttempt("grades", false);
  expect(sync.syncRetryAt("grades")).toBe(now + 120_000);
  for (let run = 0; run < 10; run++) {
    expect(sync.syncRetryAt("grades", true)).toBe(0);
    sync.startSyncAttempt("grades", true);
    sync.finishSyncAttempt("grades", true);
    vi.advanceTimersByTime(1000);
  }
  vi.resetModules();
  const shared = await import("./sync");
  expect(shared.syncRetryAt("grades", true)).toBe(now + 300_000);
  expect(shared.syncRetryAt("grades")).toBe(now + 300_000);
  expect(shared.syncRetryAt("reference")).toBe(0);
  vi.setSystemTime(now + 300_000);
  expect(shared.syncRetryAt("grades", true)).toBe(0);
  shared.startSyncAttempt("grades", false);
  expect(shared.syncRetryAt("grades")).toBe(now + 360_000);
  shared.startSyncAttempt("grades", true);
  expect(shared.syncRetryAt("grades", true)).toBe(now + 301_000);
  shared.clearSyncState(localStorage, ["grades"]);
  expect(shared.syncRetryAt("grades")).toBe(0);
});
