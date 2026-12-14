import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_CLE_DATA,
  gradebookColumnsToTasks,
  selectTaskStatusTargets,
  refreshCle,
  resolveTaskStatusEvidence,
  type CleData,
  type CleTask,
} from "./cle";
import { cleTaskDisplayStatus } from "./cle-status";
import { CLE_CACHE_KEY, loadCleCache } from "./storage";

const NOW = "2026-11-13T00:00:00.000Z";
const DUE = "2026-11-14T00:00:00.000Z";
const task = (overrides: Partial<CleTask> = {}): CleTask => ({
  id: "assignment-1",
  courseId: "course-1",
  courseName: "合成科目",
  title: "合成課題",
  dueAt: DUE,
  status: "状態不明",
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function evidence(grade: unknown, attempts: unknown = null) {
  return resolveTaskStatusEvidence({
    attemptsResponse: attempts,
    attemptsSucceeded: attempts !== null,
    dueAt: DUE,
    gradeResponse: grade,
    gradeSucceeded: true,
  });
}

describe("published grade and submission evidence", () => {
  it.each([0, 20, "20"])("uses a published score including zero: %s", (score) => {
    expect(evidence({ status: "Graded", score })).toMatchObject({
      status: "採点済み", score: Number(score), source: "published-grade", verified: true,
    });
  });

  it.each(["Graded", "Completed", "Posted"])("does not confirm grading from status alone: %s", (status) => {
    expect(evidence({ status })).toMatchObject({ status: "状態不明", score: null, source: "unknown" });
  });

  it.each([null, "", "NaN", "Infinity", true, {}])("does not treat a missing or invalid grade score as published", (score) => {
    expect(evidence({ status: "Graded", score })).toMatchObject({ status: "状態不明", score: null });
  });

  it("does not confirm grading from a malformed grade status", () => {
    expect(evidence({ status: 42, score: 20 })).toMatchObject({ status: "状態不明", score: null });
  });

  it("keeps unpublished attempt scores out of the display value", () => {
    expect(evidence({}, { results: [{ status: "Completed", score: 19 }] })).toMatchObject({
      status: "提出済み", score: null, source: "attempt",
    });
    expect(evidence({}, { results: [{ score: 19 }] })).toMatchObject({
      status: "状態不明", score: null,
    });
  });

  it.each([
    ["InProgress", "一時保存"],
    ["NeedsGrading", "状態不明"],
    ["NotAttempted", "未着手"],
  ])("prefers current grade status over a previous score: %s", (status, expected) => {
    expect(evidence({ status, score: 20 })).toMatchObject({ status: expected, score: null });
  });

  it("requires an actual submission and recognizes a resumed draft by last modification", () => {
    expect(evidence({ status: "NeedsGrading" }, { results: [] }).status).toBe("状態不明");
    expect(evidence({ status: "Submitted" }, { results: [
      { status: "IN_PROGRESS_AGAIN", created: "2026-11-01", modified: "2026-11-12" },
      { status: "Completed", created: "2026-11-07" },
    ] })).toMatchObject({ status: "一時保存", score: null });
    expect(evidence({}, { results: [{ status: "NeedsGradingAgain" }] }).status).toBe("提出済み");
  });

  it("uses the newest attempt rather than an older graded submission during resubmission", () => {
    expect(evidence({ status: "Graded", score: 20 }, { results: [
      { status: "Completed", score: 20, created: "2026-11-01T00:00:00Z" },
      { status: "InProgress", created: "2026-11-12T00:00:00Z" },
    ] })).toMatchObject({ status: "一時保存", score: null });
    expect(evidence({}, { results: [
      { status: "NeedsGrading", created: "2026-11-12T00:00:00Z" },
      { status: "Completed", score: 20, created: "2026-11-01T00:00:00Z" },
    ] })).toMatchObject({ status: "提出済み", score: null });
  });

  it("can confirm a later completed submission after an older draft", () => {
    expect(evidence({ score: 18 }, { results: [
      { status: "InProgress", created: "2026-11-01T00:00:00Z" },
      { status: "Completed", created: "2026-11-12T00:00:00Z" },
    ] })).toMatchObject({ status: "採点済み", score: 18 });
  });

  it.each([
    {},
    { results: [{ status: "Unexpected", score: 20 }] },
    { results: [{ status: "Completed" }], paging: { nextPage: "/synthetic-next" } },
    { results: [], paging: { nextPage: 42 } },
    { results: [], paging: "invalid" },
    { results: Array.from({ length: 10 }, () => ({ status: "Completed" })) },
  ])("keeps malformed or incomplete history unknown", (attempts) => {
    expect(evidence({}, attempts)).toMatchObject({ status: "状態不明", score: null });
  });

  it("distinguishes a qualified empty history from missing evidence", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    expect(evidence({}, { results: [] })).toMatchObject({ status: "未着手", score: null });
    expect(evidence({}, {})).toMatchObject({ status: "状態不明", score: null });
    expect(resolveTaskStatusEvidence({
      attemptsResponse: { results: [] }, attemptsSucceeded: true,
      gradeResponse: {}, gradeSucceeded: true, dueAt: "2026-11-01T00:00:00Z",
    })).toMatchObject({ status: "期限切れ" });
  });

  it("does not initialize an overdue listing as an unsubmitted task", () => {
    const [listed] = gradebookColumnsToTasks({ courseId: "course-1", name: "合成科目" }, [{
      id: "assignment-1", contentId: "content-1", name: "合成課題", grading: { due: "2020-01-01T00:00:00Z" },
    }]);
    expect(listed.status).toBe("状態不明");
    expect(cleTaskDisplayStatus(listed)).toBe("状態不明");
  });
});

function stubStatusRefresh(previousTask: CleTask, grade: unknown, attempts: unknown, failed: "grade" | "attempts" | null = null) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  vi.stubGlobal("window", globalThis);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
  });
  const sendMessage = vi.fn(async (message: any) => {
    const url = new URL(message.request.url);
    const isAttempts = url.pathname.endsWith("/attempts");
    expect(message.request.options.method).toBe("GET");
    expect(url.pathname).toContain("/gradebook/columns/assignment-1/");
    if (failed === (isAttempts ? "attempts" : "grade")) {
      return { ok: true, response: { ok: false, status: 403, text: "" } };
    }
    return { ok: true, response: { ok: true, status: 200, text: JSON.stringify(isAttempts ? attempts : grade) } };
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const previous: CleData = {
    ...EMPTY_CLE_DATA,
    coursesUpdatedAt: NOW, tasksUpdatedAt: NOW, messagesUpdatedAt: NOW,
    tasks: [previousTask],
  };
  return { previous, sendMessage, values };
}

describe("task status cache rechecks", () => {
  it("excludes unreleased tasks from both reads and remaining work", async () => {
    const { previous, sendMessage } = stubStatusRefresh(task({ release: { checkedAt: NOW, start: Date.parse(DUE) } }), {}, {});
    const result = await refreshCle(previous);
    expect(result.taskStatusPendingCount).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(["grade", "attempts"] as const)("preserves a valid cached state after a failed %s request", async (failed) => {
    const previousTask = task({
      status: "採点済み", score: 18, statusSource: "published-grade",
      statusUpdatedAt: "2026-11-01T00:00:00Z",
    });
    const { previous, sendMessage } = stubStatusRefresh(previousTask, {}, { results: [{ status: "Completed", score: 18 }] }, failed);
    const result = await refreshCle(previous, undefined, undefined, false, { bypassBackoff: true });
    expect(result.tasks).toMatchObject([{ ...previousTask, statusFailureCount: 1 }]);
    expect(result.taskStatusPendingCount).toBe(1);
    expect(sendMessage).toHaveBeenCalledTimes(failed === "grade" ? 1 : 2);
    expect(sendMessage.mock.calls[0][0].request.url).toContain("/users/me");
  });

  it.each(["Submitted", "NeedsGrading"])("checks for a newer draft before trusting %s", async status => {
    const { previous } = stubStatusRefresh(task({ status: "提出済み" }), { status }, {
      results: [{ status: "IN_PROGRESS" }],
    });
    const result = await refreshCle(previous, undefined, undefined, false, { bypassBackoff: true });
    expect(result.tasks[0]).toMatchObject({ status: "一時保存", statusSource: "attempt" });
  });

  it("trusts a fully paged attempt history longer than the legacy ten-row limit", async () => {
    const { previous, sendMessage } = stubStatusRefresh(task(), {}, {
      results: Array.from({ length: 12 }, (_, i) => ({ id: String(i), status: "Completed" })),
      paging: { nextPage: null },
    });
    const result = await refreshCle(previous, undefined, undefined, false, { bypassBackoff: true });
    expect(result.tasks[0].status).toBe("提出済み");
    expect(new URL(sendMessage.mock.calls[1][0].request.url).searchParams.get("limit")).toBe("100");
  });

  it("replaces a legacy graded value with submitted and removes the unpublished score after a successful recheck", async () => {
    const { previous, sendMessage } = stubStatusRefresh(
      task({ status: "採点済み", score: 19 }), {}, { results: [{ status: "Completed", score: 19 }] },
    );
    const result = await refreshCle(previous, undefined, undefined, false, { bypassBackoff: true });
    expect(result.tasks[0]).toMatchObject({ status: "提出済み", statusSource: "attempt", statusUpdatedAt: NOW });
    expect(result.tasks[0].score).toBeUndefined();
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ status: "Graded", score: 0 }, "採点済み", 0],
    [{ status: "Graded" }, "状態不明", undefined],
    [{ status: "InProgress", score: 20 }, "一時保存", undefined],
  ] as const)("does not add an attempts request for a grade status response", async (grade, status, score) => {
    const { previous, sendMessage } = stubStatusRefresh(task({ status: "採点済み", score: 20 }), grade, { results: [] });
    const result = await refreshCle(previous, undefined, undefined, false, { bypassBackoff: true });
    expect(result.tasks[0].status).toBe(status);
    expect(result.tasks[0].score).toBe(score);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("rechecks cached summary-only submissions without invalidating verified attempts", () => {
    const stale = task({ status: "提出済み", statusSource: "grade-status", statusUpdatedAt: NOW });
    const verified = task({ id: "verified", status: "提出済み", statusSource: "attempt", statusUpdatedAt: NOW });
    const loaded = loadCleCache(JSON.stringify({ ...EMPTY_CLE_DATA, tasks: [stale, verified], taskStatusesUpdatedAt: NOW }))!;
    expect(loaded.tasks[0].status).toBe("状態不明");
    expect(loaded.tasks[1]).toEqual(verified);
    expect(selectTaskStatusTargets(loaded.tasks, { force: false }).targets).toEqual([loaded.tasks[0]]);
    expect(loadCleCache(JSON.stringify(loaded))?.taskStatusPendingCount).toBe(1);
  });

  it.each(["採点済み", "提出済み", "未着手", "一時保存", "期限切れ", "状態不明"] as const)("keeps old cache state readable without promoting its evidence: %s", async (status) => {
    const legacy = task({ status, score: 18, statusUpdatedAt: NOW });
    const { previous, values, sendMessage } = stubStatusRefresh(legacy, {}, {});
    values.set(CLE_CACHE_KEY, JSON.stringify(previous));
    const loaded = loadCleCache()!;
    expect(loaded.tasks[0]).toEqual(legacy);
    expect(loaded.tasks[0].statusSource).toBeUndefined();
    expect(cleTaskDisplayStatus(loaded.tasks[0])).toBe(status);
    const result = await refreshCle(loaded);
    expect(result.tasks[0]).toEqual(legacy);
    expect(result.tasks[0].statusSource).toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

it("manual checks bypass failures and reuse fresh graded and confirmed expired results", () => {
  const future = Date.now() + 60_000;
  const tasks = [
    task({ id: "graded", status: "採点済み", statusUpdatedAt: NOW }),
    task({ id: "expired", status: "期限切れ", statusUpdatedAt: NOW }),
    task({ id: "unchecked", status: "期限切れ" }),
    task({ id: "failed", status: "採点済み", statusUpdatedAt: NOW, statusNextRetryAt: future }),
    task({ id: "open", status: "未着手", statusUpdatedAt: NOW }),
    task({ id: "unknown", statusUpdatedAt: NOW }),
    task({ id: "past", dueAt: "2026-01-01" }),
    task({ id: "future", dueAt: "2027-01-01" }),
  ];
  const select = (manual: boolean) => selectTaskStatusTargets(tasks, { force: false, manual }).targets.map(t => t.id).sort();
  expect(select(false)).toEqual(["unchecked"]);
  expect(select(true)).toEqual(["failed", "open", "unchecked", "unknown"]);
});
