import { expect, it } from "vitest";
import type { CleTask } from "./cle";
import { selectTasks, taskStatus } from "./task-list";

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
  expect(selectTasks(tasks, { now, filter: "pending" }).map(({ title }) => title)).toEqual(["可視化演習", "期限なし"]);
  expect(selectTasks(tasks, { now, filter: "unknown" }).map(({ title }) => title)).toEqual(["基礎演習", "締切済み", "無効な日時"]);
});

it("combines normalized free text, explicit filters and both deadline orders", () => {
  expect(selectTasks(tasks, { now, query: "a 演習", filter: "pending", order: "latest" })).toEqual([tasks[4]]);
  expect(selectTasks(tasks, { now, order: "earliest" })).toEqual([tasks[2], tasks[3], tasks[5], tasks[4], tasks[0], tasks[1]]);
  expect(selectTasks(tasks, { now, order: "latest" })).toEqual([tasks[4], tasks[5], tasks[3], tasks[2], tasks[0], tasks[1]]);
  expect(selectTasks(tasks, { now })).toEqual([tasks[5], tasks[4], tasks[3], tasks[0], tasks[1], tasks[2]]);
});
