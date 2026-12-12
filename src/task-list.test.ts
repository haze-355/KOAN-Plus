import { expect, it } from "vitest";
import type { CleTask } from "./cle";
import { taskList, updateFirstSeen, isNewUndated, selectTasks, taskStatus } from "./task-list";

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
  const list = taskList(tasks, { now, filter: "all", query: "", order: "priority", seen: {} }, String);
  expect(list.sections.map(section => section.rows)).toEqual([[tasks[5], tasks[4]], [tasks[3]], [tasks[0], tasks[1]]]);
  expect(list.summary.next).toBe(Date.parse(dated(19)));
  expect(list.summary.recent).toBe(Date.parse(dated(18)));
});

it("combines normalized free text and both deadline orders", () => {
  expect(selectTasks(tasks, { now, query: "a 演習", order: "latest" })).toEqual([tasks[4], tasks[5]]);
  expect(selectTasks(tasks, { now, order: "earliest" })).toEqual([tasks[2], tasks[3], tasks[5], tasks[4], tasks[0], tasks[1]]);
  expect(selectTasks(tasks, { now, order: "latest" })).toEqual([tasks[4], tasks[5], tasks[3], tasks[2], tasks[0], tasks[1]]);
  expect(selectTasks(tasks, { now })).toEqual([tasks[5], tasks[4], tasks[3], tasks[0], tasks[1], tasks[2]]);
});

it("orders courses by next deadline, overdue, undated and completed, retaining zero matches", () => {
  const rows = tasks.map((task, i) => ({ ...task, courseId: String(i), courseName: "FEDCBA"[i] }));
  const options = { now, filter: { courseId: "2" }, query: "", order: "priority" as const, seen: {} };
  const list = taskList(rows, options, String);
  expect(list.courses.map(item => item.name)).toEqual(["A", "B", "C", "E", "F", "D"]);
  expect(list.sections).toEqual([{ group: "done", rows: [rows[2]] }]);
  const search = taskList(rows, { ...options, query: "基礎" }, String);
  expect(search.courses.map(item => item.count)).toEqual([1, 0, 0, 0, 0, 0]);
  expect(search.results).toEqual([]);
  expect(taskList(rows, { ...options, filter: "all", order: "latest" }, String).sections).toHaveLength(1);
});

it("baselines existing tasks, expires new undated work and prunes removed keys", () => {
  const initial = updateFirstSeen(tasks, null, now);
  expect(isNewUndated(tasks[0], initial, now)).toBe(false);
  const added = { ...tasks[0], courseId: "another" };
  const seen = updateFirstSeen([added], initial, now);
  expect(seen).toEqual({ "another:期限なし": now });
  const week = 7 * 86400000;
  expect(isNewUndated(added, updateFirstSeen([added], seen, now + week), now + week)).toBe(true);
  expect(isNewUndated(added, seen, now + week + 1)).toBe(false);
  expect(isNewUndated({ ...added, status: "採点済み" }, seen, now)).toBe(false);
  expect(isNewUndated({ ...added, dueAt: dated(20) }, seen, now)).toBe(false);
  expect(updateFirstSeen([added], {}, now)).toEqual(seen);
});
