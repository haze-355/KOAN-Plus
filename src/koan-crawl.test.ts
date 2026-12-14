import { afterEach, describe, expect, it, vi } from "vitest";
import { GENRES, BOARD_URL, refreshSnapshot, noticeKey, visibleKoanData, type KoanData, type Notice } from "./koan";
import { hashCacheOwner } from "./cache-owner";
import { KOAN_CACHE_KEY, loadCache } from "./storage";

const origin = "https://koan.osaka-u.ac.jp";
const genre = GENRES[0];
const nav = (name: string, page: number, opaque = false) => origin + "/campusweb/synthetic-list?genre=" + encodeURIComponent(name) + "&" + (opaque ? "position" : "page") + "=" + page;
const item = (id: string, name = genre): Notice => ({ title: "合成掲示 " + id,
  href: origin + "/campusweb/synthetic-notice?keijitype=fixture&genrecd=synthetic&seqNo=" + encodeURIComponent(id),
  genre: name, priority: "", department: "", author: "", period: "合成期間", unread: false, live: true });
type Model = { root?: boolean; owner?: string; genre?: string; ids?: string[]; next?: number; opaque?: boolean; malformed?: boolean; fallback?: boolean; flow?: string; badRow?: boolean };
function documentFor(model: Model): Document {
  const link = (textContent: string, href: string) => ({ textContent, getAttribute: () => href });
  const cell = (textContent: string, anchor?: ReturnType<typeof link>) => ({ textContent, querySelector: () => anchor || null });
  const row = (cells: ReturnType<typeof cell>[]) => ({ textContent: cells.map(value => value.textContent).join(" "), querySelectorAll: () => cells });
  const headers = row(["ジャンル", "表題", "重要度", "掲示期間"].map(value => cell(value)));
  const links = (model.ids || []).map((id, index) => link("合成掲示 " + id,
    model.badRow && index === 1 ? "https://example.invalid/synthetic-invalid"
      : model.fallback ? origin + "/campusweb/synthetic-notice?id=" + id + "&_flowExecutionKey=" + model.flow : item(id, model.genre).href));
  const rows = [headers, ...(model.ids || []).map((id, index) => row([
    cell(model.genre!), cell("合成掲示 " + id, links[index]), cell(""), cell("合成期間"),
  ]))];
  const table = { querySelectorAll: () => rows };
  const anchors = model.root ? GENRES.map(name => link(name, nav(name, 1, model.opaque)))
    : [...links, ...(model.next ? [link("次へ >>", nav(model.genre!, model.next, model.opaque))] : [])];
  return { body: { textContent: model.malformed ? "想定外の合成画面" : model.ids?.length ? rows.map(row => row.textContent).join(" ") : "掲示はありません" },
    querySelectorAll: (selector: string) => selector.startsWith('meta[name="current-user-id"]') && model.root
      ? [{ getAttribute: (name: string) => name === "content" ? model.owner || "synthetic-account" : null }]
      : selector === "a" ? anchors : selector === "table" && !model.root && !model.malformed ? [table] : [],
  } as unknown as Document;
}
function oldCache(notices: Notice[] = [], active = [genre]): KoanData {
  const stamp = new Date().toISOString();
  return { schedule: [], courses: [], changes: [], surveys: [], notices,
    lightUpdatedAt: null, snapshotUpdatedAt: null, scheduleUpdatedAt: null, futureScheduleUpdatedAt: null,
    coursesUpdatedAt: null, changesUpdatedAt: null, futureChangesUpdatedAt: null, surveysUpdatedAt: null, noticesUpdatedAt: null,
    snapshotComplete: false,
    snapshotGenreSyncAt: Object.fromEntries(GENRES.filter(name => !active.includes(name)).map(name => [name, stamp])),
    snapshotGenreVersions: Object.fromEntries(GENRES.filter(name => !active.includes(name)).map(name => [name, 2])),
  };
}
function fixture(rows: string[][], previous = oldCache()) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-13T00:00:00Z"));
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array) => bytes.fill(2),
    subtle: { digest: async (_algorithm: unknown, bytes: Uint8Array) => new Uint8Array(32).fill([...bytes].reduce((sum, byte) => sum + byte, 0) % 256).buffer },
  });
  // Refresh legacy genre timestamps after setting the fixture's clock.
  for (const name of Object.keys(previous.snapshotGenreSyncAt || {})) previous.snapshotGenreSyncAt![name] = new Date().toISOString();
  const values = new Map([[KOAN_CACHE_KEY, JSON.stringify(previous)]]);
  const writes: KoanData[] = [], requests: { genre: string; page: number }[] = [];
  const h = { rows, datasets: {} as Record<string, string[][]>, values, writes, requests, previous,
    failAt: 0, failGenre: "", failRoot: false, malformedAt: 0, cycle: false, repeat: false, opaque: false, latency: 0, quotaAt: 0,
    fallback: false, flow: "synthetic-first", badRow: false, account: "synthetic-account" };
  vi.stubGlobal("chrome", undefined);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("DOMParser", class { parseFromString(text: string) { return documentFor(JSON.parse(text)); } });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) || null,
    setItem: (key: string, value: string) => {
      if (key === KOAN_CACHE_KEY) {
        const next = JSON.parse(value) as KoanData;
        if (h.quotaAt && next.notices.filter(value => value.genre === genre).length >= h.quotaAt) throw new Error("synthetic quota failure");
        writes.push(next);
      }
      values.set(key, value);
    },
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("fetch", vi.fn(async (input: string, options?: RequestInit) => {
    expect(options?.method || "GET").toBe("GET");
    const url = new URL(input);
    if (input === BOARD_URL) {
      requests.push({ genre: "root", page: 0 });
      if (h.failRoot) throw new TypeError("synthetic offline");
      return { ok: true, status: 200, url: input, text: async () => JSON.stringify({ root: true, owner: h.account, opaque: h.opaque }) };
    }
    const name = url.searchParams.get("genre")!, page = Number(url.searchParams.get("page") || url.searchParams.get("position"));
    requests.push({ genre: name, page });
    if (h.failGenre === name || page === h.failAt) throw new TypeError("synthetic page failure");
    if (h.latency) vi.setSystemTime(Date.now() + h.latency);
    const data = name === genre ? h.rows : h.datasets[name] || [];
    const model: Model = { genre: name, ids: h.repeat ? data[0] || [] : data[page - 1] || [], opaque: h.opaque,
      fallback: h.fallback, flow: h.flow, badRow: h.badRow,
      ...(h.cycle ? { next: 1 } : page < data.length ? { next: page + 1 } : {}), malformed: page === h.malformedAt };
    return { ok: true, status: 200, url: input, text: async () => JSON.stringify(model) };
  }));
  return h;
}
async function run(h: ReturnType<typeof fixture>, previous = h.previous, read = refreshSnapshot) {
  const pending = read(previous).then(value => ({ value }), error => ({ error }));
  await vi.runAllTimersAsync();
  const result = await pending;
  if ("error" in result) throw result.error;
  return result.value;
}
async function interruptAfterTwelve(h: ReturnType<typeof fixture>) {
  h.latency = 15_000;
  const result = await run(h);
  h.latency = 0;
  return result;
}
async function resume(h: ReturnType<typeof fixture>, read = refreshSnapshot) {
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 1);
  h.requests.length = 0;
  return run(h, loadCache<KoanData>()!, read);
}
const pages = (count: number) => Array.from({ length: count }, (_, index) => ["synthetic-" + (index + 1)]);
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("bulletin page checkpoints", () => {
  it("batches fast pages and flushes on the interval and genre completion", async () => {
    const h = fixture(pages(9));
    h.latency = 500;
    const checkpoint = vi.fn();
    await refreshSnapshot(h.previous, undefined, checkpoint);
    expect(checkpoint.mock.calls.map(([data]) => data.notices.length)).toEqual([5, 9, 9]);
    expect(h.writes.map(data => data.notices.length)).toEqual([5, 9, 9]);
    expect(checkpoint.mock.calls[0][0].snapshotGenres[genre].cursor.nextPage).toBe(6);
  });

  it("rebases a checkpoint on concurrent light updates without importing unsafe URLs", async () => {
    const h = fixture(pages(4));
    h.latency = 2500;
    let step = 0;
    const result = await refreshSnapshot(h.previous, undefined, () => {
      const saved = loadCache<KoanData>()!;
      if (++step === 1) {
        saved.notices.push(item("light"));
        saved.lightUpdatedAt = "2026-11-13T00:00:02Z";
      } else if (step === 2) {
        saved.notices.push({ ...item("unsafe"), href: "https://koan.osaka-u.ac.jp.example.invalid/fixture" });
      } else return;
      h.values.set(KOAN_CACHE_KEY, JSON.stringify(saved));
    });
    expect(result.notices.map(n => n.title)).toContain("合成掲示 light");
    expect(result.notices).toHaveLength(5);
    expect(loadCache<KoanData>()!.lightUpdatedAt).toBe("2026-11-13T00:00:02Z");
    expect(h.writes.some(data => data.notices.some(n => n.title === "合成掲示 unsafe"))).toBe(false);
  });

  it("separates a new owner's partial scan and retains old rows until stable completion", async () => {
    const h = fixture(pages(3), oldCache([item("old-account-row")]));
    h.previous.ownerHash = (await hashCacheOwner("koan", h.account))!;
    h.values.set(KOAN_CACHE_KEY, JSON.stringify(h.previous));
    h.account = "synthetic-next-account";
    h.failAt = 2;
    const first = await run(h);
    const saved = loadCache<KoanData>()!;
    expect(first.ownerHash).not.toBe(h.previous.ownerHash);
    expect(saved.notices.map(notice => notice.title)).toContain("合成掲示 old-account-row");
    expect(visibleKoanData(saved).notices.map(notice => notice.title)).toEqual(["合成掲示 synthetic-1"]);
    h.failAt = 0;
    await resume(h);
    const complete = loadCache<KoanData>()!;
    expect(visibleKoanData(complete).notices).toHaveLength(3);
    expect(complete.notices.map(notice => notice.title)).not.toContain("合成掲示 old-account-row");
    expect(complete.pendingResources?.notices).toBeUndefined();
  });

  it("resumes a capped genre after module reconstruction without replaying its saved middle pages", async () => {
    const h = fixture(pages(14));
    const first = await interruptAfterTwelve(h);
    expect(first).toMatchObject({ snapshotComplete: false, snapshotState: "partial" });
    expect(h.requests).toHaveLength(13);
    expect(loadCache<KoanData>()!.snapshotGenres![genre].cursor?.nextPage).toBe(13);
    expect(loadCache<KoanData>()!.notices).toHaveLength(12);
    expect(JSON.stringify(first.snapshotGenres![genre].cursor)).not.toMatch(/https:|flowExecution/);
    vi.resetModules();
    const restored = await import("./koan");
    const second = await resume(h, restored.refreshSnapshot);
    expect(h.requests.map(value => value.page)).toEqual([0, 1, 12, 13, 14]);
    expect(second).toMatchObject({ snapshotComplete: true, snapshotState: "ready" });
    expect(second.notices).toHaveLength(14);
    expect(second.snapshotGenres![genre]).toMatchObject({ state: "ready", coverage: "all", count: 14 });
    expect(second.snapshotGenres![genre].cursor).toBeUndefined();
  });

  it("restarts from the already-read head after an insertion without increasing the requests of a fresh scan", async () => {
    const h = fixture(pages(14), oldCache([item("obsolete")]));
    await interruptAfterTwelve(h);
    expect(loadCache<KoanData>()!.notices.some(value => value.title.endsWith("obsolete"))).toBe(true);
    h.rows.unshift(["new-head"]);
    const result = await resume(h);
    expect(result.snapshotComplete).toBe(true);
    expect(result.notices).toHaveLength(15);
    expect(result.notices.some(value => value.title.endsWith("obsolete"))).toBe(false);
    expect(h.requests).toHaveLength(h.rows.length + 1);
    expect(h.requests.filter(value => value.page === 1)).toHaveLength(1);
  });

  it("reuses a shifted boundary when restarting the pass and confirms deletions only at the stable end", async () => {
    const h = fixture(pages(14), oldCache([item("obsolete")]));
    await interruptAfterTwelve(h);
    h.rows.splice(5, 0, ["inserted-middle"]);
    h.writes.length = 0;
    const result = await resume(h);
    expect(result.snapshotComplete).toBe(true);
    expect(h.requests.slice(0, 3).map(value => value.page)).toEqual([0, 1, 12]);
    expect(h.requests).toHaveLength(h.rows.length + 1);
    expect(h.requests.filter(value => value.page === 12)).toHaveLength(1);
    for (const checkpoint of h.writes.filter(value => value.snapshotGenres![genre].state !== "ready")) {
      expect(checkpoint.notices.some(value => value.title.endsWith("obsolete"))).toBe(true);
    }
    expect(result.notices.some(value => value.title.endsWith("inserted-middle"))).toBe(true);
    expect(result.notices.some(value => value.title.endsWith("obsolete"))).toBe(false);
  });

  it.each(["link", "content"])("stops cyclic %s while preserving cached and fetched rows", async mode => {
    const h = fixture(pages(4), oldCache([item("old")]));
    h.cycle = mode === "link"; h.repeat = mode === "content";
    const result = await run(h);
    expect(result).toMatchObject({ snapshotComplete: false, snapshotState: "failed" });
    expect(result.notices).toHaveLength(2);
    expect(result.snapshotGenres![genre]).toMatchObject({ state: "failed" });
    expect(result.snapshotGenres![genre].cursor).toBeUndefined();
    expect(h.requests.length).toBeLessThanOrEqual(3);
    expect(result.warnings?.join()).toContain("循環");
  });

  it.each(["network", "structure"])("keeps each successful page when the next page has a %s failure", async kind => {
    const h = fixture(pages(5), oldCache([item("old")]));
    h.latency = 2500;
    if (kind === "network") h.failAt = 3; else h.malformedAt = 3;
    const result = await run(h);
    expect(result.snapshotGenres![genre]).toMatchObject({ state: "failed", count: 2, cursor: { nextPage: 3 } });
    expect(loadCache<KoanData>()!.notices).toHaveLength(3);
    expect(h.writes.some(value => value.notices.length === 2 && value.snapshotGenres![genre].cursor?.nextPage === 2)).toBe(true);
    h.failAt = 0; h.malformedAt = 0;
    const recovered = await resume(h);
    expect(h.requests.map(value => value.page)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(recovered.snapshotComplete).toBe(true);
    expect(recovered.notices).toHaveLength(5);
  });

  it("saves the current page before a deadline and resumes without fetching an unused next page", async () => {
    const h = fixture(pages(4)); h.latency = 90_000;
    const first = await run(h);
    expect(h.requests.map(value => value.page)).toEqual([0, 1, 2]);
    expect(first.snapshotGenres![genre]).toMatchObject({ state: "partial", cursor: { nextPage: 3 } });
    expect(h.values.has("koan-plus-snapshot-failure-v1")).toBe(false);
    h.latency = 0;
    expect((await resume(h)).snapshotComplete).toBe(true);
    expect(h.requests.map(value => value.page)).toEqual([0, 1, 2, 3, 4]);
  });

  it("records a qualified empty list and removes only its fully checked genre", async () => {
    const h = fixture([], oldCache([item("gone"), item("other", GENRES[1])]));
    const result = await run(h);
    expect(result.snapshotGenres![genre]).toMatchObject({ state: "ready", count: 0, coverage: "all" });
    expect(result.notices.map(noticeKey)).toEqual([noticeKey(item("other", GENRES[1]))]);
  });

  it("does not treat an empty page with a next link as a confirmed empty list", async () => {
    const h = fixture([[], ["later"]], oldCache([item("old")]));
    const result = await run(h);
    expect(result.snapshotGenres![genre].state).toBe("failed");
    expect(result.notices).toHaveLength(1);
    expect(h.requests.map(value => value.page)).toEqual([0, 1]);
  });

  it("keeps old rows after the existing two-known-page stop instead of confirming deletion", async () => {
    const h = fixture(pages(4), oldCache([...pages(4).flat().map(id => item(id)), item("not-checked")]));
    h.previous.snapshotGenreVersions![genre] = 2;
    h.previous.snapshotGenreSyncAt![genre] = new Date(Date.now() - 7 * 60 * 60_000).toISOString();
    const result = await run(h);
    expect(result.snapshotGenres![genre]).toMatchObject({ state: "ready", coverage: "prefix" });
    expect(result.notices).toHaveLength(5);
    expect(h.requests).toHaveLength(3);
  });

  it("reads a legacy cache unchanged and preserves unrelated fields through page saves", async () => {
    const h = fixture([["fresh"]], oldCache([item("old")]));
    h.previous.schedule = [{ date: "2026-11-13", period: "1", title: "合成科目", room: "合成教室" }];
    h.values.set(KOAN_CACHE_KEY, JSON.stringify(h.previous));
    expect(loadCache<KoanData>()).toEqual(h.previous);
    expect(loadCache<KoanData>()!.snapshotGenres).toBeUndefined();
    await run(h, loadCache<KoanData>()!);
    expect(loadCache<KoanData>()!.schedule).toEqual(h.previous.schedule);
  });

  it("keeps partial cache rows even above the ordinary retention limit", async () => {
    const old = Array.from({ length: 5000 }, (_, index) => item("saved-" + index));
    const h = fixture(pages(14), oldCache(old));
    const result = await interruptAfterTwelve(h);
    expect(result.snapshotState).toBe("partial");
    expect(result.notices).toHaveLength(5012);
    expect(loadCache<KoanData>()!.notices).toHaveLength(5012);
  });

  it("leaves the last atomic data-and-cursor checkpoint intact when storage fills", async () => {
    const h = fixture(pages(4)); h.quotaAt = 2; h.latency = 2500;
    const result = await run(h);
    expect(result.snapshotState).toBe("failed");
    expect(loadCache<KoanData>()!.notices).toHaveLength(1);
    expect(loadCache<KoanData>()!.snapshotGenres![genre].cursor?.nextPage).toBe(2);
    expect(h.requests.map(value => value.page)).toEqual([0, 1, 2]);
    h.quotaAt = 0;
    expect((await resume(h)).notices).toHaveLength(4);
  });

  it("keeps root failure distinct from unvisited genres and a confirmed empty list", async () => {
    const h = fixture([], oldCache([item("old")])); h.failRoot = true;
    await expect(run(h)).rejects.toMatchObject({ kind: "network" });
    expect(loadCache<KoanData>()!).toMatchObject({ snapshotState: "failed", snapshotComplete: false });
    expect(loadCache<KoanData>()!.snapshotGenres![genre].state).toBe("unfetched");
    expect(loadCache<KoanData>()!.notices).toHaveLength(1);
  });

  it("charges opaque-link bridging to the same budget instead of adding validation requests", async () => {
    const h = fixture(pages(14)); h.opaque = true;
    await interruptAfterTwelve(h);
    const result = await resume(h);
    expect(result.snapshotComplete).toBe(true);
    expect(h.requests.map(value => value.page)).toEqual([0, ...Array.from({ length: 14 }, (_, index) => index + 1)]);
  });

  it("does not request page 101 at the traversal cap and later resumes its numeric position", async () => {
    const all = pages(101);
    const h = fixture(all, oldCache(all.flat().map(id => item(id))));
    const first = await run(h);
    expect(h.requests).toHaveLength(101);
    expect(first.snapshotGenres![genre].cursor?.nextPage).toBe(101);
    expect(h.requests.some(value => value.page === 101)).toBe(false);
    const result = await resume(h);
    expect(h.requests.map(value => value.page)).toEqual([0, 1, 100, 101]);
    expect(result.snapshotComplete).toBe(true);
  });

  it("keeps session keys out of fallback identities and resumes after a synthetic flow changes", async () => {
    const h = fixture(pages(14)); h.fallback = true;
    const first = await interruptAfterTwelve(h);
    expect(JSON.stringify(first.snapshotGenres![genre].cursor)).not.toMatch(/flowExecution|synthetic-first/);
    h.flow = "synthetic-second";
    const result = await resume(h);
    expect(h.requests.map(value => value.page)).toEqual([0, 1, 12, 13, 14]);
    expect(result.notices).toHaveLength(14);
  });

  it("preserves valid rows without confirming deletion when a sibling row cannot be parsed", async () => {
    const h = fixture([["valid", "invalid"]], oldCache([item("old")])); h.badRow = true;
    const result = await run(h);
    expect(result.snapshotState).toBe("failed");
    expect(result.notices.map(value => value.title)).toEqual(["合成掲示 old", "合成掲示 valid"]);
    expect(loadCache<KoanData>()!.notices).toHaveLength(2);
  });

  it("retains a completed genre when a later genre fails and skips it on continuation", async () => {
    const h = fixture([["first"]], oldCache([], [genre, GENRES[1]]));
    h.datasets[GENRES[1]] = [["second"]]; h.failGenre = GENRES[1];
    const first = await run(h);
    expect(first.snapshotGenres![genre]).toMatchObject({ state: "ready", coverage: "all" });
    expect(first.snapshotGenres![GENRES[1]].state).toBe("failed");
    expect(loadCache<KoanData>()!.notices).toHaveLength(1);
    h.failGenre = "";
    const result = await resume(h);
    expect(h.requests.map(value => value.genre)).toEqual(["root", GENRES[1]]);
    expect(result.notices).toHaveLength(2);
  });

  it("completes fourteen new pages when legacy completion metadata is absent", async () => {
    const h = fixture(pages(14));
    delete h.previous.snapshotComplete;
    const result = await run(h);
    expect(h.requests.filter(value => value.genre === genre)).toHaveLength(14);
    expect(result.snapshotGenres![genre]).toMatchObject({ state: "ready", count: 14 });
  });

  it("does not infer an empty list from a notice title containing an empty-result phrase", async () => {
    const h = fixture([["valid", "該当する掲示はありません"]], oldCache([item("old")])); h.badRow = true;
    const result = await run(h);
    expect(result.snapshotState).toBe("failed");
    expect(result.notices).toHaveLength(2);
    expect(result.notices.some(value => value.title.endsWith("old"))).toBe(true);
  });
});

it("preserves a concurrent light update when the first board request fails", async () => {
  const h = fixture([]);
  h.failRoot = true;
  const checkpoint = vi.fn();
  const failed = expect(refreshSnapshot(h.previous, undefined, checkpoint)).rejects.toMatchObject({ kind: "network" });
  h.values.set(KOAN_CACHE_KEY, JSON.stringify({ ...h.previous, notices: [item("new")], lightUpdatedAt: "fixture" }));
  await vi.runAllTimersAsync();
  await failed;
  expect(loadCache<KoanData>()).toMatchObject({ lightUpdatedAt: "fixture", notices: [item("new")], snapshotState: "failed" });
  expect(checkpoint.mock.calls[0][0]).not.toHaveProperty("lightUpdatedAt");
  expect(checkpoint.mock.calls[0][0]).not.toHaveProperty("notices");
});

it("stops bridging immediately if an opaque continuation shrinks during verification", async () => {
  const h = fixture(pages(14));
  h.opaque = true;
  await interruptAfterTwelve(h);
  h.rows = [["synthetic-1"], ["replacement"]];
  const result = await resume(h);
  expect(h.requests.map(request => request.page)).toEqual([0, 1, 2]);
  expect(result.snapshotComplete).toBe(true);
  expect(result.notices.map(notice => notice.title)).toContain("合成掲示 replacement");
});
