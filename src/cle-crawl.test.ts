import { describe, expect, it } from "vitest";
import { crawlCleList, type CleListCrawl } from "./cle-crawl";

const origin = "https://example.invalid";
const url = (page: number) => `${origin}/list?limit=1&offset=${page - 1}`;
function fixture(rows = [["one"], ["two"], ["three"], ["four"], ["five"], ["six"]]) {
  let saved: CleListCrawl | undefined;
  const requests: number[] = [];
  const model = { rows, failAt: 0, cycle: false, malformed: false, rejectSave: false };
  const run = (maxPages = 4, ownerHash = "synthetic-owner") => crawlCleList(url(1), {
    ownerHash, previous: saved, maxPages, label: "合成一覧", check: () => {},
    normalize: (value, current) => {
      const parsed = new URL(value, current);
      if (parsed.origin !== origin) throw new Error("synthetic invalid origin");
      parsed.searchParams.sort();
      return parsed.href;
    },
    fetch: async value => {
      const page = Number(new URL(value).searchParams.get("offset")) + 1;
      requests.push(page);
      if (page === model.failAt) throw new Error("synthetic offline");
      if (model.malformed) return { unexpected: [] };
      return { results: (model.rows[page - 1] || []).map(id => ({ id, userId: "synthetic-raw-account" })),
        paging: { nextPage: model.cycle ? url(1) : page < model.rows.length ? url(page + 1) : "" } };
    },
    save: state => {
      if (model.rejectSave) return false;
      saved = JSON.parse(JSON.stringify(state));
      return true;
    },
  });
  return { model, run, requests, saved: () => saved };
}

describe("durable CLE list pages", () => {
  it("resumes saved pages after reconstruction with no more requests than restarting", async () => {
    const f = fixture();
    await expect(f.run()).rejects.toMatchObject({ results: [{ id: "one" }, { id: "two" }, { id: "three" }, { id: "four" }] });
    expect(f.requests).toEqual([1, 2, 3, 4]);
    expect(JSON.stringify(f.saved())).not.toContain("synthetic-raw-account");
    f.requests.length = 0;
    expect(await f.run()).toHaveLength(6);
    expect(f.requests).toEqual([1, 4, 5, 6]);
    expect(f.requests.length).toBeLessThanOrEqual(f.model.rows.length);
    expect(f.saved()?.complete).toBe(true);
  });

  it("restarts at the already-read head after new rows shift the listing", async () => {
    const f = fixture();
    await expect(f.run()).rejects.toThrow("上限");
    f.model.rows.unshift(["new"]);
    f.requests.length = 0;
    await expect(f.run()).rejects.toThrow("上限");
    expect(f.requests).toEqual([1, 2, 3, 4]);
    expect(f.saved()?.rows[0].id).toBe("new");
    expect(f.saved()?.complete).toBe(false);
    expect(await f.run(10)).toHaveLength(7);
  });

  it("reuses a changed boundary while restarting instead of requesting it twice", async () => {
    const f = fixture();
    await expect(f.run()).rejects.toThrow();
    f.model.rows[3] = ["changed"];
    f.requests.length = 0;
    expect(await f.run(10)).toHaveLength(6);
    expect(f.requests).toEqual([1, 4, 2, 3, 5, 6]);
  });

  it("keeps acquired pages and the failed position for the next attempt", async () => {
    const f = fixture([["one"], ["two"], ["three"]]);
    f.model.failAt = 3;
    await expect(f.run()).rejects.toMatchObject({ results: [{ id: "one" }, { id: "two" }] });
    expect(f.saved()?.nextUrl).toContain("offset=2");
    f.model.failAt = 0;
    f.requests.length = 0;
    expect(await f.run()).toHaveLength(3);
    expect(f.requests).toEqual([1, 2, 3]);
  });

  it("does not reuse a foreign continuation", async () => {
    const f = fixture();
    await expect(f.run()).rejects.toThrow();
    f.requests.length = 0;
    await expect(f.run(4, "synthetic-other-owner")).rejects.toThrow();
    expect(f.requests).toEqual([1, 2, 3, 4]);
  });

  it("stops a cycle and makes it ineligible to confirm deletion", async () => {
    const f = fixture();
    f.model.cycle = true;
    await expect(f.run()).rejects.toThrow("循環");
    expect(f.saved()).toMatchObject({ complete: false, stable: false, restart: true });
    expect(f.requests).toHaveLength(1);
  });

  it("retains overlapping rows as partial rather than authorizing deletion", async () => {
    const f = fixture([["same"], ["same", "other"]]);
    await expect(f.run()).rejects.toThrow("不安定");
    expect(f.saved()?.rows).toEqual([{ id: "same" }, { id: "other" }]);
    expect(f.saved()?.complete).toBe(false);
  });

  it("recognizes a valid zero and recovers a completed uncommitted checkpoint without another request", async () => {
    const f = fixture([]);
    expect(await f.run()).toEqual([]);
    expect(f.saved()).toMatchObject({ complete: true, stable: true });
    expect(await f.run()).toEqual([]);
    expect(f.requests).toEqual([1]);
  });

  it("preserves the last checkpoint when a later read or write fails", async () => {
    const f = fixture();
    await expect(f.run(1)).rejects.toThrow();
    const prior = JSON.stringify(f.saved());
    f.model.rejectSave = true;
    await expect(f.run()).rejects.toThrow("途中保存");
    expect(JSON.stringify(f.saved())).toBe(prior);
    f.model.rejectSave = false;
    f.model.malformed = true;
    await expect(f.run()).rejects.toThrow("応答形式");
    expect(f.saved()?.rows).toEqual([{ id: "one" }]);
  });
});
