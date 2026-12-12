import { selectTaskStatusTargets } from "./cle";
import { expect, it } from "vitest";
import { taskRelease } from "./task-release";
import { taskStatus } from "./task-list";
import type { CleTask } from "./cle";

const checkedAt = "2026-01-01T00:00:00Z";
const start = "2026-01-02T00:00:00+09:00";
const date = { type: "Date_Range", start };
const now = Date.parse(checkedAt);
function release(criteria: unknown[], visibility = "PARTIALLY_VISIBLE") {
  return taskRelease({ visibility, adaptiveReleaseRules: { rules: [{ criteria }] } }, checkedAt);
}

it("does not infer a window from ambiguous, inverted or malformed criteria", () => {
  for (const criteria of [[date, { type: "Group" }], [{ ...date, negate: true }], [{ ...date, start: "bad" }],
    [{ ...date, end: checkedAt }], [{ ...date, start: "2026-01-02T00:00:00" }]]) {
    expect(release(criteria).start).toBeUndefined();
  }
  expect(release([date], "VISIBLE").start).toBeUndefined();
  expect(release([date, { type: "Group" }]).restricted).toBe(true);
});

it("keeps completed work and drafts, and stops showing pre-opening failures at the boundary", () => {
  const task: CleTask = {
    id: "example", title: "合成課題", courseId: "course", courseName: "合成科目",
    status: "状態不明", dueAt: null, statusReadIssue: "permission", release: release([date]),
  };
  expect(taskStatus(task, now)).toBe("公開前");
  expect(taskStatus(task, Date.parse(start))).toBe("未確認");
  for (const status of ["提出済み", "採点済み", "一時保存"] as const) {
    expect(taskStatus({ ...task, status }, now)).toBe(status);
  }
});

it("defers automatic retries only while an upcoming release is fresh", () => {
  const task: CleTask = {
    id: "example", title: "合成課題", courseId: "course", courseName: "合成科目",
    status: "状態不明", dueAt: null, release: release([date]),
  };
  const ready = (time: number, force = false) => selectTaskStatusTargets([task], { force, now: time }).targets;
  expect(ready(now)).toEqual([]);
  expect(ready(now, true)).toEqual([task]);
  expect(ready(now + 2 * 3600_000)).toEqual([task]);
  expect(ready(Date.parse(start))).toEqual([task]);
});
