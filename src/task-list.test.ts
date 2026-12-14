import { expect, it, vi } from "vitest";
import type { CleTask } from "./cle";
import { prepareTaskList, filterTaskList, homeTasks, isNewGrade, type TaskStatusFilter, updateFirstSeen, isNewUndated, selectTasks, taskStatus } from "./task-list";

function taskList(tasks: CleTask[], options: Parameters<typeof prepareTaskList>[1] & {
  status: TaskStatusFilter; courseId: string | null;
}, displayName: (name: string) => string) {
  return filterTaskList(prepareTaskList(tasks, options, displayName), options.status, options.courseId);
}

const now = Date.parse("2026-10-19T10:00:00+09:00");
const entry = (title: string, status: CleTask["status"], dueAt: string | null, statusUpdatedAt?: string): CleTask => ({
  id: title, title, courseId: "course", courseName: "データ分析 Ａ", status, dueAt, statusUpdatedAt,
});
const dated = (day: number) => `2026-10-${day}T23:59:00+09:00`;
const tasks = [
  entry("期限なし", "一時保存", null),
  entry("無効な日時", "状態不明", "invalid"),
  entry("提出済み", "提出済み", dated(17)),
  entry("締切済み", "期限切れ", dated(18)),
  entry("可視化演習", "一時保存", dated(20)),
  entry("基礎演習", "状態不明", dated(19)),
];

it("keeps due dates and submission evidence independent", () => {
  expect(taskStatus(tasks[3])).toBe("状態不明");
  expect(taskStatus(entry("照会済み", "期限切れ", dated(18), dated(19)))).toBe("未着手");
  const list = taskList(tasks, { now, status: "all", courseId: null, query: "", seen: {} }, String);
  expect(list.sections.map(section => section.rows)).toEqual([[tasks[5], tasks[4]], [tasks[0], tasks[1]]]);
  expect(list.summary.next).toBe(Date.parse(dated(19)));
  expect(list.summary.recent).toBe(Date.parse(dated(18)));
});

it("keeps normalized search results in group order with the nearest upcoming deadline first", () => {
  expect(selectTasks(tasks, { now, query: "a 演習" })).toEqual([tasks[5], tasks[4]]);
  expect(selectTasks(tasks, { now })).toEqual([tasks[5], tasks[4], tasks[3], tasks[0], tasks[1], tasks[2]]);
});

it("shows recent overdue and completed deadlines first, with undated completions last", () => {
  const old = entry("過去の課題", "未着手", dated(12));
  const graded = entry("採点済み", "採点済み", dated(18));
  const undated = entry("期限なし提出", "提出済み", null);
  expect(selectTasks([undated, old, tasks[2], tasks[3], graded], { now }))
    .toEqual([tasks[3], old, graded, tasks[2], undated]);
});

it("prioritizes new undated tasks while preserving ties and omitting empty sections", () => {
  const fresh = entry("新着", "未着手", null);
  const rows = [tasks[0], tasks[1], fresh];
  const seen = { "course:新着": now, "course:期限なし": now - 8 * 86400000 };
  const list = taskList(rows, { now, status: "all", courseId: null, query: "", seen }, String);
  expect(list.sections).toEqual([{ group: "undated", rows: [fresh, tasks[0], tasks[1]] }]);
  expect(selectTasks(rows, { now })).toEqual(rows);
});

it("orders courses by next deadline, overdue, undated and completed, retaining zero matches", () => {
  const rows = tasks.map((task, i) => ({ ...task, courseId: String(i), courseName: "FEDCBA"[i] }));
  const options = { now, courseId: "2", status: "all" as const, query: "", seen: {} };
  const list = taskList(rows, options, String);
  expect(list.courses.map(item => item.name)).toEqual(["A", "B", "E", "F", "C", "D"]);
  expect(list.sections).toEqual([]);
  expect(list.results).toEqual([]);
  expect(taskList(rows, { ...options, status: "done" }, String).sections).toEqual([{ group: null, rows: [rows[2]] }]);
  const search = taskList(rows, { ...options, query: "基礎" }, String);
  expect(search.courses.map(item => item.count)).toEqual([1, 0, 0, 0, 0, 0]);
  expect(search.results).toEqual([]);
});

it("combines course and status while counting all search matches in each scope", () => {
  const other = tasks.map(task => ({ ...task, courseId: "other" }));
  const rows = [...tasks, ...other];
  const options = { now, courseId: "course", query: "", seen: { "other:期限なし": now } };
  const list = taskList(rows, { ...options, status: "all" }, String);
  expect(list.allSummary).toMatchObject({ count: 8, fresh: 1 });
  expect(list.summary).toBe(list.course);
  expect(list.summary).toMatchObject({ count: 4, fresh: 0 });
  expect(list.sections.map(section => section.group)).toEqual(["upcoming", "undated"]);
  expect(list.results).toEqual([tasks[5], tasks[4], tasks[0], tasks[1]]);
  for (const status of ["upcoming", "overdue", "undated", "done"] as const) {
    const filtered = taskList(rows, { ...options, status }, String);
    expect(filtered.sections).toEqual([{ group: null, rows: list.summary.groups[status] }]);
    expect(filtered.summary.count).toBe(4);
  }
  const search = taskList(rows, { ...options, query: "演習", status: "upcoming" }, String);
  expect(search.allSummary.count).toBe(4);
  expect(search.summary.count).toBe(2);
  expect(search.results).toEqual([tasks[5], tasks[4]]);
});

it("baselines existing tasks, expires new undated work and prunes removed keys", () => {
  const initial = updateFirstSeen(tasks, null, now);
  expect(isNewUndated(tasks[0], initial, now)).toBe(false);
  const added = { ...tasks[0], courseId: "another" };
  const seen = updateFirstSeen([added], initial, now);
  expect(seen).toEqual({ "another:期限なし": now, "@grades": 1 });
  const week = 7 * 86400000;
  expect(isNewUndated(added, updateFirstSeen([added], seen, now + week), now + week)).toBe(true);
  expect(isNewUndated(added, seen, now + week + 1)).toBe(false);
  expect(isNewUndated({ ...added, status: "採点済み" }, seen, now)).toBe(false);
  expect(isNewUndated({ ...added, dueAt: dated(20) }, seen, now)).toBe(false);
  expect(updateFirstSeen([added], {}, now)).toEqual(seen);
});

it("parses task timestamps once across filters and invalidates changed fields", () => {
  const task = entry("演習", "期限切れ", dated(20), dated(18));
  const parse = vi.spyOn(Date, "parse");
  try {
    for (const query of ["演", "演習"]) {
      taskList([task], { now, query, status: "all", courseId: null, seen: {} }, String);
    }
    expect(parse).toHaveBeenCalledTimes(2);
    expect(parse).toHaveBeenCalledWith(dated(18));
    expect(parse).toHaveBeenCalledWith(dated(20));
    task.statusUpdatedAt = "invalid";
    expect(taskStatus(task)).toBe("状態不明");
    task.dueAt = dated(17);
    expect(taskList([task], { now, query: "", status: "all", courseId: null, seen: {} }, String)
      .summary.groups.overdue).toEqual([task]);
    expect(parse).toHaveBeenCalledTimes(4);
  } finally {
    parse.mockRestore();
  }
});

it("reuses normalized task text across queries and refreshes it when the title changes", () => {
  const task = entry("ＡＢＣ", "未着手", null);
  const normalize = vi.spyOn(String.prototype, "normalize");
  try {
    const first = selectTasks([task], { now, query: "a" });
    const second = selectTasks([task], { now, query: "ab" });
    const calls = normalize.mock.calls.length;
    task.title = "ＤＥＦ";
    const third = selectTasks([task], { now, query: "ab" });
    expect(calls).toBe(3); // Two queries and one shared target.
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(third).toHaveLength(0);
  } finally {
    normalize.mockRestore();
  }
});

it("distinguishes unchecked future tasks and preserves verified submission evidence", () => {
  const task = entry("架空課題", "状態不明", dated(20));
  expect(taskStatus(task, now)).toBe("未確認");
  expect(taskStatus({ ...task, statusFailureCount: 1 }, now)).toBe("状態不明");
  expect(taskStatus({ ...task, statusSource: "unknown" }, now)).toBe("状態不明");
  expect(taskStatus({ ...task, status: "提出済み", statusReadIssue: "permission" }, now)).toBe("提出済み");
});

it("keeps the home preview stable across ties, closed tasks and unseen rows beyond the limit", () => {
  const closed = { ...tasks[5], release: { checkedAt: dated(17), end: now } };
  const rows = [closed, ...Array.from({ length: 50 }, (_, i) => entry(String(i), "未着手", null)), ...tasks.slice(0, 5)];
  const seen = { "course:49": now };
  const sorted = selectTasks(rows.filter(task => task !== tasks[2] && task !== tasks[3] && task !== closed), { now, seen });
  for (const limit of [0, 1, 3, 6, 100]) {
    expect(homeTasks(rows, now, seen, limit)).toEqual({
      pendingTasks: sorted.slice(0, limit), undated: 52, fresh: 1, count: 53, blocked: 1, overdue: 0, uncertain: 1,
    });
  }
  expect(homeTasks(rows, now - 1, seen, 1).pendingTasks).toEqual([closed]);
});

it("keeps expired unknowns searchable without counting them as pending", () => {
  const past = entry("過去", "状態不明", dated(18));
  const old = entry("過去の未着手", "未着手", new Date(now - 31 * 86400000).toISOString());
  const draft = entry("下書き", "一時保存", dated(18));
  const rows = [past, draft, old];
  expect(homeTasks(rows, now, {}, 6).pendingTasks).toEqual([draft]);
  const options = { now, courseId: null, query: "過去", seen: {} };
  const list = taskList(rows, { ...options, status: "overdue" }, String);
  expect(list.results).toEqual([past, old]);
  expect(list.summary.count).toBe(0);
  expect(list.courses[0].count).toBe(0);
});

it("flags a newly observed grade for one week without marking imported grades as new", () => {
  const graded = { ...tasks[2], status: "採点済み" as const };
  expect(isNewGrade(graded, updateFirstSeen([graded], null, now), now)).toBe(false);
  const baseline = updateFirstSeen([tasks[2]], null, now);
  const next = updateFirstSeen([graded], baseline, now);
  expect(isNewGrade(graded, next, now)).toBe(true);
  expect(isNewGrade(graded, updateFirstSeen([graded], next, now + 1), now + 7 * 86400000 + 1)).toBe(false);
});

it("keeps closed, restricted and scheduled tasks accessible outside pending totals", () => {
  const rows = [
    ...[{ start: now + 1 }, { end: now }, { restricted: true }].map((release, index) =>
      ({ ...tasks[5], id: String(index), release: { ...release, checkedAt: dated(17) } })),
    tasks[4], tasks[5],
  ];
  const options = { now, courseId: null, query: "", seen: {} };
  const list = taskList(rows, { ...options, status: "blocked" }, String);
  expect(list.results).toEqual(rows.slice(0, 3));
  expect(list.summary).toMatchObject({ count: 2, uncertain: 1 });
  expect(homeTasks(rows, now, {}, 1)).toMatchObject({ pendingTasks: [tasks[5]], count: 2, blocked: 3, uncertain: 1 });
});
