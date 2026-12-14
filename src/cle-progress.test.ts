import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashCacheOwner } from "./cache-owner";
import { EMPTY_CLE_DATA, fetchAllResults, fetchCourseMaterials, getCachedCourseMaterials, refreshCle, visibleCleData, type CleData, type CleMaterial, type CleMaterialList } from "./cle";
import { CLE_CACHE_KEY, CLE_MATERIALS_CACHE_KEY, loadCleMaterialsCache, saveCleCache, saveCleMaterialsCache } from "./storage";

let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const envelope = (payload: unknown, status = 200) => ({ ok: true, response: { ok: status === 200, status, text: JSON.stringify(payload) } });
const material = (id: string): CleMaterial => ({ id, contentId: id, attachmentId: id, title: "合成資料", fileName: `${id}.pdf`,
  mimeType: "application/pdf", size: 1, addedAt: "2026-11-01T00:00:00Z", folderPath: [], downloadUrl: `https://example.invalid/${id}.pdf` });

async function materialFixture(switchOwner = false) {
  const oldOwner = (await hashCacheOwner("cle", "synthetic-alpha"))!;
  const owner = switchOwner ? (await hashCacheOwner("cle", "synthetic-beta"))! : oldOwner;
  saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: owner });
  saveCleMaterialsCache({ "course-1": { courseId: "course-1", ownerHash: oldOwner, materials: [material("obsolete")], updatedAt: new Date().toISOString() } });
  const model = { failFolder: true, empty: false, cycle: false, rootPaged: false, failRootPage: false };
  const requests: string[] = [];
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async (message: any) => {
    if (!message.request) return { ok: true, files: [], heads: [] };
    expect(message.request.options.method).toBe("GET");
    const url = new URL(message.request.url), path = url.pathname;
    requests.push(path + url.search);
    const file = (id: string) => ({ id, title: "合成資料", contentHandler: { id: "resource/x-bb-file" } });
    if (path.endsWith("/contents")) {
      const second = url.searchParams.has("offset");
      if (second && model.failRootPage) return envelope({}, 403);
      const rows = model.empty ? [] : second ? [file("file-2")] : [file("file-1"),
        ...(!model.rootPaged ? [{ id: "folder-1", title: "合成フォルダ", hasChildren: true }] : [])];
      return envelope({ results: rows, paging: { nextPage: model.rootPaged && !second
        ? "/learn/api/public/v1/courses/course-1/contents?limit=100&offset=100" : "" } });
    }
    if (path.endsWith("/children")) {
      if (model.failFolder) return envelope({}, 403);
      return envelope({ results: model.cycle ? [{ id: "folder-1", hasChildren: true }] : [file("file-2")], paging: { nextPage: "" } });
    }
    if (path.endsWith("/attachments")) {
      const id = path.includes("file-1") ? "attachment-1" : "attachment-2";
      return envelope({ results: [{ id, fileName: `${id}.pdf`, mimeType: "application/pdf" }], paging: { nextPage: "" } });
    }
    throw new Error("unexpected synthetic request");
  }) } });
  return { model, requests, owner, oldOwner };
}

describe("durable material folders", () => {
  it.each([true, false])("compares additions only across complete scans (known owner %s)", async known => {
    if (known) saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: (await hashCacheOwner("cle", "fixture"))! });
    let ids: string[] = ["old"];
    let modified = "2020-01-01T00:00:00Z";
    vi.stubGlobal("chrome", { runtime: { sendMessage: async ({ request }: { request: { url: string } }) =>
      envelope({ results: new URL(request.url).pathname.endsWith("/contents")
        ? ids.map(id => ({ id, title: id, modified, contentHandler: "resource/x-bb-file" }))
        : [{ id: "attachment", fileName: "file.pdf" }] })
    } });
    const scan = async () => (await fetchCourseMaterials("changes", undefined, true)).materials
      .filter(item => item.isNew).map(item => item.contentId);
    expect(await scan()).toEqual([]);
    ids = ["old", "added"];
    modified = "2021-01-01T00:00:00Z";
    expect(await scan()).toEqual(["added"]);
    expect(getCachedCourseMaterials("changes")?.materials.filter(item => item.isUpdated).map(item => item.contentId)).toEqual(["old"]);
    expect(getCachedCourseMaterials("changes")?.materials.filter(item => item.isNew).map(item => item.contentId)).toEqual(["added"]);
    expect(await scan()).toEqual([]);
  });

  it.each([true, false])("shows named files while another attachment is pending (owner known %s)", async known => {
    if (known) saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: (await hashCacheOwner("cle", "fixture"))! });
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const preview = vi.fn();
    const sendMessage = vi.fn(async ({ request }: { request: { url: string; options: { method: string } } }) => {
      expect(request.options.method).toBe("GET");
      const path = new URL(request.url).pathname;
      if (path.endsWith("/contents")) return envelope({ results: ["first", "slow"].map(id => ({
        id, title: id, contentHandler: "resource/x-bb-file",
      })) });
      if (path.endsWith("/slow/attachments")) await blocked;
      return envelope({ results: [{ id: "attachment", fileName: path.includes("/slow/") ? "slow.pdf" : "first.pdf" }] });
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const finished = vi.fn();
    const request = fetchCourseMaterials("preview", undefined, false, preview).then(result => {
      finished();
      return result;
    });
    try {
      await vi.waitFor(() => expect(preview).toHaveBeenCalledWith([expect.objectContaining({ fileName: "first.pdf" })]));
      expect(finished).not.toHaveBeenCalled();
      expect(getCachedCourseMaterials("preview")?.complete).not.toBe(true);
    } finally { release(); }
    const result = await request;
    expect(result.complete).toBe(true);
    expect(result.materials).toHaveLength(2);
    expect(sendMessage).toHaveBeenCalledTimes(3);
    const cachedPreview = vi.fn();
    await fetchCourseMaterials("preview", undefined, true, cachedPreview);
    expect(cachedPreview).not.toHaveBeenCalled();
  });

  it("coalesces fast page and folder checkpoints into the final write", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: (await hashCacheOwner("cle", "fixture"))! });
    const writes = vi.spyOn(localStorage, "setItem");
    const results = Array.from({ length: 80 }, (_, n) => ({ id: String(n), title: "Link", contentHandler: "resource/x-bb-link" }));
    const sendMessage = vi.fn(async () => envelope({ results }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const result = await fetchCourseMaterials("links");
    expect(result.complete).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(writes.mock.calls.filter(([key]) => key === CLE_MATERIALS_CACHE_KEY)).toHaveLength(1);
  });

  it("reads only the owner index during preview, final publication and cached display", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const reads = vi.spyOn(localStorage, "getItem");
    const writes = vi.spyOn(localStorage, "setItem");
    const preview = vi.fn();
    const files = Array.from({ length: 40 }, (_, i) => ({ id: String(i), title: "file", contentHandler: "resource/x-bb-file" }));
    vi.stubGlobal("chrome", { runtime: { sendMessage: async ({ request }: { request: { url: string } }) =>
      envelope({ results: new URL(request.url).pathname.endsWith("/contents") ? files : [{ id: "attachment", fileName: "file.pdf" }] })
    } });
    await fetchCourseMaterials("indexed", undefined, false, preview);
    expect(preview).toHaveBeenCalled();
    expect(getCachedCourseMaterials("indexed")?.materials).toHaveLength(40);
    expect(reads.mock.calls.some(([key]) => key === CLE_CACHE_KEY)).toBe(false);
    expect(writes.mock.calls.filter(([key]) => key === CLE_MATERIALS_CACHE_KEY)).toHaveLength(1);
  });

  it("preserves a concurrently saved course and flushes slow progress before completion", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const now = vi.spyOn(Date, "now");
    const start = Date.now();
    const writes = vi.spyOn(localStorage, "setItem");
    const snapshots: number[] = [];
    vi.stubGlobal("chrome", { runtime: { sendMessage: async ({ request }: { request: { url: string } }) => {
      if (new URL(request.url).pathname.endsWith("/contents")) {
        saveCleMaterialsCache({ other: { courseId: "other", updatedAt: new Date().toISOString(), materials: [] } });
        now.mockReturnValue(start + 1600);
        return envelope({ results: [{ id: "leaf", title: "file", contentHandler: "resource/x-bb-file" }] });
      }
      snapshots.push(Object.keys(getCachedCourseMaterials("slow")?.crawl?.pages || {}).length);
      return envelope({ results: [{ id: "a", fileName: "file.pdf" }] });
    } } });
    try {
      expect((await fetchCourseMaterials("slow")).complete).toBe(true);
      expect(snapshots).toEqual([1]);
      expect(getCachedCourseMaterials("other")?.materials).toEqual([]);
      expect(writes.mock.calls.filter(([key]) => key === CLE_MATERIALS_CACHE_KEY)).toHaveLength(3);
    } finally { now.mockRestore(); }
  });

  it("keeps finished units, resumes the failed folder, and deletes only after stable completion", async () => {
    const f = await materialFixture();
    const first = await fetchCourseMaterials("course-1", undefined, true);
    expect(first.complete).toBe(false);
    expect(first.materials.map(item => item.id)).toContain("obsolete");
    expect(first.materials.map(item => item.contentId)).toContain("file-1");
    expect(first.crawl?.doneFolders).toContain("root");
    expect(first.materials.some(item => item.isNew)).toBe(false);
    expect(f.requests).toHaveLength(4);
    f.model.failFolder = false;
    f.requests.length = 0;
    vi.resetModules();
    const restored = await import("./cle");
    const resumed = await restored.fetchCourseMaterials("course-1", undefined, true);
    expect(resumed.complete).toBe(true);
    expect(resumed.materials.map(item => item.contentId).sort()).toEqual(["file-1", "file-2"]);
    expect(resumed.materials.filter(item => item.isNew)).toHaveLength(2);
    expect(resumed.crawl).toBeUndefined();
    expect(f.requests).toHaveLength(2);
    expect(f.requests.every(path => !path.includes("file-1") && !path.endsWith("/contents?limit=100"))).toBe(true);
  });

  it("retains a page inside an unfinished folder listing across reconstruction", async () => {
    const f = await materialFixture();
    f.model.rootPaged = true;
    f.model.failRootPage = true;
    const first = await fetchCourseMaterials("course-1", undefined, true);
    expect(first.complete).toBe(false);
    expect(Object.values(first.crawl!.pages)[0].rows).toHaveLength(1);
    expect(f.requests).toHaveLength(2);
    f.model.failRootPage = false;
    f.requests.length = 0;
    const resumed = await fetchCourseMaterials("course-1", undefined, true);
    expect(resumed.complete).toBe(true);
    expect(resumed.materials).toHaveLength(2);
    expect(f.requests).toHaveLength(4);
  });

  it("preserves foreign cached files while displaying only the new owner's partial files", async () => {
    const f = await materialFixture(true);
    expect(getCachedCourseMaterials("course-1")).toBeNull();
    const first = await fetchCourseMaterials("course-1", undefined, true);
    expect(first.complete).toBe(false);
    expect(first.materials.map(item => item.id)).not.toContain("obsolete");
    const stored = loadCleMaterialsCache<Record<string, CleMaterialList>>()!["course-1"];
    expect(stored.materials.map(item => item.id)).toContain("obsolete");
    expect(getCachedCourseMaterials("course-1")!.materials.map(item => item.contentId)).toEqual(["file-1"]);
    f.model.failFolder = false;
    const complete = await fetchCourseMaterials("course-1", undefined, true);
    expect(complete.ownerHash).toBe(f.owner);
    expect(complete.materials.some(item => item.isNew)).toBe(false);
    expect(complete.materials.map(item => item.id)).not.toContain("obsolete");
  });

  it("treats additions after a complete empty list as new", async () => {
    const { model } = await materialFixture();
    model.empty = true;
    expect((await fetchCourseMaterials("course-1", undefined, true)).materials).toEqual([]);
    model.empty = false;
    model.failFolder = false;
    const result = await fetchCourseMaterials("course-1", undefined, true);
    expect(result.materials.filter(item => item.isNew)).toHaveLength(2);
  });

  it("confirms zero only with a stable listing and known owner", async () => {
    const f = await materialFixture();
    f.model.empty = true;
    expect((await fetchCourseMaterials("course-1", undefined, true)).materials).toEqual([]);
    saveCleCache(EMPTY_CLE_DATA);
    saveCleMaterialsCache({ "course-1": { courseId: "course-1", materials: [material("legacy")], updatedAt: new Date().toISOString() } });
    expect((await fetchCourseMaterials("course-1", undefined, true)).materials.map(item => item.id)).toContain("legacy");
  });

  it("keeps unidentified material progress separately from an already identified cache", async () => {
    await materialFixture();
    saveCleCache(EMPTY_CLE_DATA);
    const result = await fetchCourseMaterials("course-1", undefined, true);
    const stored = loadCleMaterialsCache<Record<string, CleMaterialList>>()!["course-1"];
    expect(result.materials.map(item => item.id)).toContain("obsolete");
    expect(stored.materials.map(item => item.id)).toEqual(["obsolete"]);
    expect(stored.unownedCrawl?.materials.map(item => item.contentId)).toContain("file-1");
  });

  it("retains and resumes an earlier owner's pending folder after an intervening account", async () => {
    const f = await materialFixture(true);
    await fetchCourseMaterials("course-1", undefined, true);
    const third = (await hashCacheOwner("cle", "synthetic-third"))!;
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: third });
    await fetchCourseMaterials("course-1", undefined, true);
    const stored = loadCleMaterialsCache<Record<string, CleMaterialList>>()!["course-1"];
    expect(stored.retainedResources?.materials?.some(entry => entry.ownerHash === f.owner)).toBe(true);
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: f.owner });
    f.model.failFolder = false;
    f.requests.length = 0;
    const resumed = await fetchCourseMaterials("course-1", undefined, true);
    expect(resumed.complete).toBe(true);
    expect(f.requests).toHaveLength(2);
    expect(resumed.retainedResources?.materials).toBeUndefined();
  });

  it("does not confirm deletion on a cyclic folder", async () => {
    const f = await materialFixture();
    f.model.failFolder = false;
    f.model.cycle = true;
    const result = await fetchCourseMaterials("course-1", undefined, true);
    expect(result.complete).toBe(false);
    expect(result.materials.map(item => item.id)).toContain("obsolete");
    expect(f.requests).toHaveLength(3);
  });

  it("stops on write failure, keeps old storage, and never exposes foreign fallback files", async () => {
    await materialFixture(true);
    const old = values.get(CLE_MATERIALS_CACHE_KEY);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === CLE_MATERIALS_CACHE_KEY) throw new Error("synthetic quota");
        values.set(key, value);
      },
    });
    const result = await fetchCourseMaterials("course-1", undefined, true);
    expect(values.get(CLE_MATERIALS_CACHE_KEY)).toBe(old);
    expect(result.complete).toBe(false);
    expect(result.materials).toEqual([]);
  });
});

it("saves long listings at intervals and completion, preserving intervening updates", async () => {
  saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  const writes = vi.spyOn(localStorage, "setItem");
  const root = "https://www.cle.osaka-u.ac.jp/learn/api/v1/fixture?limit=1";
  vi.stubGlobal("chrome", { runtime: { sendMessage: async ({ request }: { request: { url: string } }) => {
    const offset = Number(new URL(request.url).searchParams.get("offset"));
    now.mockReturnValue(start + offset * 500);
    if (offset === 5) {
      const latest = JSON.parse(values.get(CLE_CACHE_KEY)!);
      expect(Object.values(latest.listCrawls)).toMatchObject([{ rows: [{ id: "0" }, { id: "1" }, { id: "2" }, { id: "3" }] }]);
      values.set(CLE_CACHE_KEY, JSON.stringify({ ...latest, warnings: ["fixture"] }));
    }
    return envelope({ results: [{ id: String(offset) }], paging: { nextPage: offset < 6 ? root + "&offset=" + (offset + 1) : null } });
  } } });
  try {
    const rows = await fetchAllResults(root, undefined, "合成一覧", { deadlineAt: start + 10000, persistLists: true });
    expect(rows).toHaveLength(7);
    expect(writes.mock.calls.filter(([key]) => key === CLE_CACHE_KEY)).toHaveLength(2);
    expect(JSON.parse(values.get(CLE_CACHE_KEY)!).warnings).toEqual(["fixture"]);
  } finally { now.mockRestore(); }
});

it("resumes the verified owner's messages at the saved offset and retains earlier unread rows", async () => {
  const ownerHash = (await hashCacheOwner("cle", "fixture"))!;
  const previous = { ...EMPTY_CLE_DATA, ownerHash, messagesComplete: false, messagesPendingCount: 1,
    messagesNextPage: "/learn/api/v1/messages/summary?offset=100&limit=100",
    messages: [{ courseId: "earlier", courseName: "合成", unreadCount: 1 }] };
  saveCleCache(previous);
  const offsets: string[] = [];
  vi.stubGlobal("chrome", { runtime: { sendMessage: async ({ request }: { request: { url: string } }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/users/me/courses")) return envelope({ results: [{ userId: "fixture", courseId: "course", course: { name: "合成" } }] });
    if (url.pathname.endsWith("/messages/summary")) {
      offsets.push(url.searchParams.get("offset")!);
      return envelope({ results: [{ courseId: "later", numUnreadMessages: 1 }], paging: { nextPage: null } });
    }
    return envelope({ results: [] });
  } } });
  const result = await refreshCle(previous, undefined, undefined, true);
  expect(offsets).toEqual(["100"]);
  expect(result.messages.map(row => row.courseId).sort()).toEqual(["earlier", "later"]);
  expect(result.messagesComplete).toBe(true);
});

it("detects an owner from an existing membership response without an identity request", async () => {
  const oldOwner = (await hashCacheOwner("cle", "synthetic-alpha"))!;
  const expected = await hashCacheOwner("cle", "synthetic-beta");
  const previous: CleData = { ...EMPTY_CLE_DATA, ownerHash: oldOwner,
    courses: [{ courseId: "old-course", displayId: "old-course", timetableCode: "", name: "合成旧科目" }],
    messages: [{ courseId: "old-course", courseName: "合成旧科目", unreadCount: 1 }], messagesComplete: false,
    messagesNextPage: "/learn/api/v1/messages/summary?offset=100&limit=100", messagesPendingCount: 1 };
  saveCleCache(previous);
  const paths: string[] = [];
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async (message: any) => {
    const url = new URL(message.request.url);
    paths.push(url.pathname + url.search);
    if (url.pathname.endsWith("/users/me/courses")) return envelope({ results: [{ id: "synthetic-beta-membership", userId: "synthetic-beta", courseId: "new-course",
      course: { id: "new-course", name: "合成新科目" } }], paging: { nextPage: "" } });
    return envelope({ results: [], paging: { nextPage: "" } });
  }) } });
  const onPreview = vi.fn();
  const result = await refreshCle(previous, undefined, undefined, true, { onPreview });
  expect(onPreview).not.toHaveBeenCalled();
  expect(result.ownerHash).toBe(expected);
  expect(visibleCleData(result).courses.map(item => item.courseId)).toEqual(["new-course"]);
  expect(visibleCleData(result).messages).toEqual([]);
  expect(paths.filter(path => path.includes("/users/me"))).toHaveLength(1);
  expect(paths.find(path => path.includes("/messages/summary"))).not.toContain("offset=100");
  expect([...values.values()].join(" ")).not.toContain("synthetic-beta");
  expect(paths).toHaveLength(3);
  expect(values.has(CLE_CACHE_KEY)).toBe(true);
});

async function switchedFixture() {
  const oldOwner = (await hashCacheOwner("cle", "synthetic-alpha"))!;
  const newOwner = (await hashCacheOwner("cle", "synthetic-beta"))!;
  const previous: CleData = { ...EMPTY_CLE_DATA, ownerHash: oldOwner,
    courses: [{ courseId: "old-course", displayId: "old-course", timetableCode: "", name: "合成旧科目" }],
    tasks: [{ id: "old-task", courseId: "old-course", courseName: "合成旧科目", title: "合成旧課題", dueAt: null, status: "提出済み" }],
    messages: [{ courseId: "old-course", courseName: "合成旧科目", unreadCount: 1 }], unreadMessages: 1,
    messagesComplete: false, messagesNextPage: "/learn/api/v1/messages/summary?limit=100&offset=100", messagesPendingCount: 1 };
  saveCleCache(previous);
  const model = { unidentified: false, partialCourses: false, failedLists: false, failSecond: true };
  const paths: string[] = [];
  vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async (message: any) => {
    const url = new URL(message.request.url);
    paths.push(url.pathname + url.search);
    if (url.pathname.endsWith("/users/me/courses")) {
      const second = url.searchParams.has("offset");
      if (second && model.failSecond) return envelope({}, 403);
      return envelope({ results: [{ ...(model.unidentified ? {} : { userId: "synthetic-beta" }), courseId: second ? "new-course-2" : "new-course-1",
        course: { name: "合成新科目" } }], paging: { nextPage: model.partialCourses && !second
          ? "/learn/api/public/v1/users/me/courses?limit=100&expand=course&offset=100" : "" } });
    }
    if (model.failedLists) return envelope({}, 403);
    return envelope({ results: [], paging: { nextPage: "" } });
  }) } });
  return { previous, model, paths, newOwner };
}

it("preserves failed resources on a switch and does not enrich the previous owner's tasks", async () => {
  const f = await switchedFixture();
  f.model.failedLists = true;
  const result = await refreshCle(f.previous, undefined, undefined, true);
  expect(result.ownerHash).toBe(f.newOwner);
  expect(result.tasks).toEqual(f.previous.tasks);
  expect(result.messages).toEqual(f.previous.messages);
  expect(visibleCleData(result).tasks).toEqual([]);
  expect(visibleCleData(result).messages).toEqual([]);
  expect(visibleCleData(result).courses[0].courseId).toBe("new-course-1");
  expect(f.paths).toHaveLength(3);
  expect(f.paths.some(path => path.includes("old-task"))).toBe(false);
});

it("persists a foreign partial course list and replaces it only after a stable resumed end", async () => {
  const f = await switchedFixture();
  f.model.partialCourses = true;
  const partial = await refreshCle(f.previous, undefined, undefined, true);
  saveCleCache(partial);
  expect(partial.courses).toEqual(f.previous.courses);
  expect(visibleCleData(partial).courses.map(course => course.courseId)).toEqual(["new-course-1"]);
  expect(Object.values(partial.listCrawls || {}).some(state => state.state === "failed" && state.rows.length === 1)).toBe(true);
  f.model.failSecond = false;
  f.paths.length = 0;
  const complete = await refreshCle(partial, undefined, undefined, true);
  expect(complete.courses.map(course => course.courseId).sort()).toEqual(["new-course-1", "new-course-2"]);
  expect(complete.pendingResources?.courses).toBeUndefined();
  expect(f.paths.filter(path => path.includes("/users/me/courses"))).toHaveLength(2);
});

it("does not delete identified data when fresh list responses contain no owner identifier", async () => {
  const f = await switchedFixture();
  f.model.unidentified = true;
  const result = await refreshCle(f.previous, undefined, undefined, true);
  expect(result.ownerHash).toBe(f.previous.ownerHash);
  expect(result.courses).toEqual(f.previous.courses);
  expect(result.tasks).toEqual(f.previous.tasks);
  expect(result.messages).toEqual(f.previous.messages);
  expect(result.warnings?.join(" ")).toContain("利用者を確認できない");
});

it("does not promote old task data when a late grade response identifies a different owner", async () => {
  const f = await switchedFixture();
  const now = new Date().toISOString();
  const previous = { ...f.previous, coursesUpdatedAt: now, tasksUpdatedAt: now, messagesUpdatedAt: now,
    messagesComplete: true, messagesPendingCount: 0, messagesNextPage: null };
  saveCleCache(previous);
  const send = vi.fn(async () => envelope({ userId: "synthetic-beta", status: "Graded", score: 20 }));
  vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
  const result = await refreshCle(previous, undefined, undefined, false, { bypassBackoff: true });
  expect(result.ownerHash).toBe(f.newOwner);
  expect(result.tasks).toEqual(previous.tasks);
  expect(visibleCleData(result).tasks).toEqual([]);
  expect(visibleCleData(result).courses).toEqual([]);
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(["same", "unknown", "different"])("checks the session on a messages-only refresh with a cached course list (%s)", async mode => {
  const now = new Date().toISOString();
  const previous: CleData = {
    ...EMPTY_CLE_DATA, ownerHash: (await hashCacheOwner("cle", "synthetic-alpha"))!,
    coursesUpdatedAt: now, tasksUpdatedAt: now, taskStatusesUpdatedAt: now, announcementsUpdatedAt: now,
    messages: [{ courseId: "old", courseName: "合成旧科目", unreadCount: 1 }], unreadMessages: 1,
  };
  saveCleCache(previous);
  const requests: URL[] = [];
  vi.stubGlobal("chrome", { runtime: { sendMessage: async (message: any) => {
    const url = new URL(message.request.url);
    requests.push(url);
    if (url.pathname.endsWith("/users/me/courses")) {
      return envelope({ results: mode === "unknown" ? [] : [{ userId: mode === "same" ? "synthetic-alpha" : "synthetic-beta" }] });
    }
    return envelope({ results: [], paging: { nextPage: "" } });
  } } });
  const result = await refreshCle(previous);
  const probes = requests.filter(url => url.pathname.endsWith("/users/me/courses"));
  expect(probes.map(url => Object.fromEntries(url.searchParams))).toEqual([{ limit: "1", fields: "userId" }]);
  expect(requests.some(url => url.pathname.endsWith("/messages/summary"))).toBe(true);
  if (mode === "same") {
    expect(result.warnings).toEqual([]);
    expect(result.messages).toEqual([]);
    expect(result.messagesUpdatedAt).toBeTruthy();
    expect(result.coursesUpdatedAt).toBe(now);
  } else {
    expect(result.warnings?.length).toBeGreaterThan(0);
    expect(result.messages).toEqual(previous.messages);
    expect(result.messagesUpdatedAt).toBeNull();
    if (mode === "unknown") expect(result.updatedAt).toBe(previous.updatedAt);
    if (mode === "different") expect(visibleCleData(result).messages).toEqual([]);
  }
});

it("ignores old freshness after membership changes and fetches all announcements in one pass", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const ownerHash = (await hashCacheOwner("cle", "fixture-before"))!;
    const now = new Date().toISOString();
    const previous = { ...EMPTY_CLE_DATA, ownerHash, tasksUpdatedAt: now, messagesUpdatedAt: now, taskStatusesUpdatedAt: now };
    saveCleCache(previous);
    const paths: string[] = [];
    vi.stubGlobal("chrome", { runtime: { sendMessage: async (message: any) => {
      const path = new URL(message.request.url).pathname;
      paths.push(path);
      const ids = Array.from({ length: 13 }, (_, i) => "c" + i);
      if (path.endsWith("/users/me/courses")) return envelope({ results: ids.map(courseId => ({
        courseId, userId: "fixture-after", course: { name: courseId },
      })) });
      if (path.endsWith("/messages/summary")) return envelope({ results: ids.map(courseId => ({ courseId, numUnreadMessages: 1 })) });
      if (path.endsWith("/announcements")) {
        vi.setSystemTime(Date.now() + 10);
        return envelope({ results: [{ id: "fixture", title: "合成", created: now }] });
      }
      return envelope({ results: [] });
    } } });
    const result = await refreshCle(previous);
    expect(result.ownerHash).not.toBe(ownerHash);
    expect(paths.some(path => path.endsWith("/calendars/items"))).toBe(true);
    expect(paths.some(path => path.endsWith("/messages/summary"))).toBe(true);
    expect(visibleCleData(result).announcements).toHaveLength(13);
    expect(visibleCleData(result).announcementsPendingCount).toBe(0);
  } finally { vi.useRealTimers(); }
});
