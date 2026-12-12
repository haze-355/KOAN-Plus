import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyCacheOwnership, documentCacheOwner, hashCacheOwner } from "./cache-owner";
import { CLE_OWNER_RESOURCES, EMPTY_CLE_DATA, visibleCleData, type CleData } from "./cle";
import { CLE_CACHE_KEY, exportCacheJson, getStorageDiagnostics, loadCleCache, saveCleCache } from "./storage";
import { mergeKoanLightUpdate, type KoanData, type Notice } from "./koan";

let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const course = (courseId: string) => ({ courseId, displayId: courseId, timetableCode: "", name: "合成科目" });
const cache = (): CleData => ({ ...EMPTY_CLE_DATA, courses: [course("old-course")], messages: [{ courseId: "old-course", courseName: "合成科目", unreadCount: 1 }], unreadMessages: 1 });
const next = (): CleData => ({ ...EMPTY_CLE_DATA, courses: [course("new-course")], messages: [{ courseId: "new-course", courseName: "合成科目", unreadCount: 2 }], unreadMessages: 2 });

it("records a salted service-specific owner without storing a raw identifier", async () => {
  const owner = await hashCacheOwner("cle", "synthetic-account-alpha");
  expect(owner).toMatch(/^owner-v1:[a-f0-9]{64}$/);
  expect(await hashCacheOwner("cle", "synthetic-account-alpha")).toBe(owner);
  expect(await hashCacheOwner("cle", "synthetic-account-beta")).not.toBe(owner);
  expect(await hashCacheOwner("koan", "synthetic-account-alpha")).not.toBe(owner);
  const owned = applyCacheOwnership(cache(), next(), owner, ["courses"], CLE_OWNER_RESOURCES);
  expect(saveCleCache(owned).ok).toBe(true);
  expect(loadCleCache()?.ownerHash).toBe(owner);
  expect([...values.values()].join(" ")).not.toContain("synthetic-account-alpha");
});

it("loads an ownerless legacy cache and adopts it only after a successful identified read", async () => {
  values.set(CLE_CACHE_KEY, JSON.stringify(cache()));
  const loaded = loadCleCache()!;
  expect(visibleCleData(loaded)).toEqual(cache());
  expect(loaded.ownerHash).toBeUndefined();
  const owner = await hashCacheOwner("cle", "synthetic-account-alpha");
  const owned = applyCacheOwnership(loaded, loaded, owner, ["courses"], CLE_OWNER_RESOURCES);
  expect(owned.messages).toEqual(loaded.messages);
  expect(owned.ownerHash).toBe(owner);
  expect(visibleCleData(owned).messages).toEqual(loaded.messages);
});

it("replaces only completed resources and hides the retained foreign resources", async () => {
  const oldOwner = await hashCacheOwner("cle", "synthetic-account-alpha");
  const newOwner = await hashCacheOwner("cle", "synthetic-account-beta");
  const old: CleData = { ...cache(), ownerHash: oldOwner! };
  const owned = applyCacheOwnership(old, next(), newOwner, ["courses"], CLE_OWNER_RESOURCES);
  expect(owned.courses).toEqual(next().courses);
  expect(owned.messages).toEqual(old.messages);
  expect(visibleCleData(owned).courses).toEqual(next().courses);
  expect(visibleCleData(owned).messages).toEqual([]);
  expect(visibleCleData(owned).messagesNextPage).toBeNull();
});

it("keeps a foreign partial result separately, resumes it, and replaces only at completion", async () => {
  const oldOwner = await hashCacheOwner("cle", "synthetic-account-alpha");
  const newOwner = await hashCacheOwner("cle", "synthetic-account-beta");
  const old: CleData = { ...cache(), ownerHash: oldOwner! };
  const partial = applyCacheOwnership(old, { ...next(), messagesComplete: false, messagesNextPage: "/synthetic-next" }, newOwner,
    ["courses"], CLE_OWNER_RESOURCES, ["messages"]);
  expect(partial.messages).toEqual(old.messages);
  expect(visibleCleData(partial).messages).toEqual(next().messages);
  expect(visibleCleData(partial).messagesNextPage).toBe("/synthetic-next");
  const failed = applyCacheOwnership(partial, EMPTY_CLE_DATA, newOwner, [], CLE_OWNER_RESOURCES);
  expect(failed.messages).toEqual(old.messages);
  expect(visibleCleData(failed).messages).toEqual(next().messages);
  const complete = applyCacheOwnership(failed, next(), newOwner, ["messages"], CLE_OWNER_RESOURCES);
  expect(complete.messages).toEqual(next().messages);
  expect(complete.pendingResources?.messages).toBeUndefined();
});

it("does not erase an identified cache when the current owner is unknown", () => {
  const old = { ...cache(), ownerHash: `owner-v1:${"1".repeat(64)}` };
  const owned = applyCacheOwnership(old, next(), null, ["courses", "messages"], CLE_OWNER_RESOURCES);
  expect(owned.courses).toEqual(old.courses);
  expect(owned.messages).toEqual(old.messages);
  expect(owned.ownerHash).toBe(old.ownerHash);
  expect(applyCacheOwnership(cache(), EMPTY_CLE_DATA, null, ["courses"], CLE_OWNER_RESOURCES).courses).toEqual(cache().courses);
});

it("keeps earlier partial owners when another account interrupts the replacement", () => {
  const a = `owner-v1:${"1".repeat(64)}`, b = `owner-v1:${"2".repeat(64)}`, c = `owner-v1:${"3".repeat(64)}`;
  const old: CleData = { ...cache(), ownerHash: a };
  const partialB = applyCacheOwnership(old, next(), b, ["courses"], CLE_OWNER_RESOURCES, ["messages"]);
  const messagesC = [{ courseId: "third-course", courseName: "合成科目", unreadCount: 3 }];
  const partialC = applyCacheOwnership(partialB, { ...next(), messages: messagesC }, c, ["courses"], CLE_OWNER_RESOURCES, ["messages"]);
  expect(partialC.messages).toEqual(old.messages);
  expect(visibleCleData(partialC).messages).toEqual(messagesC);
  expect(visibleCleData({ ...partialC, ownerHash: b }).messages).toEqual(next().messages);
  const complete = applyCacheOwnership(partialC, next(), b, ["messages"], CLE_OWNER_RESOURCES);
  expect(complete.retainedResources?.messages).toBeUndefined();
});

it("preserves the prior owner and data if an owner-switch write mutates and then fails", () => {
  const old = { ...cache(), ownerHash: `owner-v1:${"1".repeat(64)}` };
  saveCleCache(old);
  const prior = values.get(CLE_CACHE_KEY);
  let failed = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
      if (!failed) { failed = true; throw new Error(`synthetic write failure owner-v1:${"2".repeat(64)}`); }
    },
  });
  expect(saveCleCache({ ...next(), ownerHash: `owner-v1:${"2".repeat(64)}` }).ok).toBe(false);
  expect(values.get(CLE_CACHE_KEY)).toBe(prior);
  expect(JSON.stringify(getStorageDiagnostics())).not.toContain(`owner-v1:${"2".repeat(64)}`);
});

it("omits owner hashes and source identity fields from exports, including malformed entries", async () => {
  const owner = await hashCacheOwner("cle", "synthetic-account-alpha");
  values.set(CLE_CACHE_KEY, JSON.stringify({ ...cache(), ownerHash: owner, resourceOwners: { courses: owner }, listCrawls: { sample: { ownerHash: owner, rows: [{ userId: "synthetic-account-alpha", id: "row-1" }] } } }));
  const exported = exportCacheJson();
  expect(exported.ok).toBe(true);
  if (exported.ok) {
    expect(exported.json).not.toContain(owner!);
    expect(exported.json).not.toContain("synthetic-account-alpha");
  }
  values.set(CLE_CACHE_KEY, `{"ownerHash":"${owner}",`);
  const malformed = exportCacheJson();
  if (malformed.ok) expect(malformed.json).not.toContain(owner!);
});

it("treats absent and conflicting document identities as unknown", async () => {
  const doc = (ids: string[]) => ({ querySelectorAll: (selector: string) => selector.startsWith("meta")
    ? ids.map(id => ({ getAttribute: () => id })) : [] }) as unknown as Document;
  expect(await documentCacheOwner(doc([]))).toBeNull();
  expect(await documentCacheOwner(doc(["synthetic-alpha", "synthetic-beta"]))).toBeNull();
  expect(await documentCacheOwner(doc(["synthetic-alpha"]))).toMatch(/^owner-v1:/);
});

it("keeps ownership unknown when the installation salt cannot be persisted", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("synthetic quota"); }, removeItem: () => {} });
  expect(await hashCacheOwner("cle", "synthetic-alpha")).toBeNull();
  expect([...values.values()].join(" ")).not.toContain("synthetic-alpha");
});

it("does not clear credential-generation TOTP guards or server waits during a cache owner switch", async () => {
  const set = vi.fn();
  vi.stubGlobal("chrome", { storage: { local: { set, get: vi.fn() } } });
  const owner = await hashCacheOwner("cle", "synthetic-account-beta");
  saveCleCache(applyCacheOwnership({ ...cache(), ownerHash: `owner-v1:${"1".repeat(64)}` }, next(), owner, ["courses"], CLE_OWNER_RESOURCES));
  expect(set).not.toHaveBeenCalled();
});

it("keeps a concurrently completed snapshot from being undone by inherited light-cache rows", () => {
  const notice = (id: string): Notice => ({ title: `合成掲示 ${id}`, href: `https://example.invalid/${id}`, genre: "合成", priority: "", department: "", author: "", period: "", unread: false, live: false });
  const started: KoanData = { schedule: [], courses: [], changes: [], surveys: [], notices: [notice("obsolete")],
    lightUpdatedAt: null, snapshotUpdatedAt: null, scheduleUpdatedAt: null, futureScheduleUpdatedAt: null,
    coursesUpdatedAt: null, changesUpdatedAt: null, futureChangesUpdatedAt: null, surveysUpdatedAt: null, noticesUpdatedAt: null,
    ownerHash: `owner-v1:${"1".repeat(64)}`, snapshotComplete: false };
  const current = { ...started, notices: [notice("confirmed")], snapshotComplete: true, snapshotUpdatedAt: new Date().toISOString() };
  const next = mergeKoanLightUpdate(current, { ...started, notices: [notice("obsolete"), notice("new")], freshNotices: [notice("new")] }, started);
  expect(next.notices.map(item => item.title).sort()).toEqual(["合成掲示 confirmed", "合成掲示 new"]);
  expect(next.snapshotComplete).toBe(true);
  expect(next.snapshotUpdatedAt).toBe(current.snapshotUpdatedAt);
  expect("freshNotices" in next).toBe(false);
  expect(mergeKoanLightUpdate({ ...current, ownerHash: `owner-v1:${"2".repeat(64)}` }, started, started).ownerHash).not.toBe(started.ownerHash);
});
