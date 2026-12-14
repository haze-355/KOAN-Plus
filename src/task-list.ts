import type { CleTask } from "./cle";
import { matchesSearch, searchTerms } from "./search";

export const TASK_ARCHIVE_AGE_MS = 30 * 86400000;
const jaCollator = new Intl.Collator("ja");

export const taskGroups = ["upcoming", "overdue", "undated", "blocked", "done"] as const;
type TaskGroup = typeof taskGroups[number];
export const taskFilters = ["pending", "overdue", "uncertain", "undated", "done", "blocked"] as const;
export type TaskStatusFilter = typeof taskFilters[number];
export type FirstSeen = Record<string, number | null>;

function cachedTimestamp(field: "dueAt" | "statusUpdatedAt") {
  const cache = new WeakMap<CleTask, { raw: string; value: number }>();
  return (task: CleTask) => {
    const raw = task[field];
    if (!raw) return NaN;
    const previous = cache.get(task);
    if (previous?.raw === raw) return previous.value;
    const value = Date.parse(raw);
    cache.set(task, { raw, value });
    return value;
  };
}

const dueTime = cachedTimestamp("dueAt");
const statusTime = cachedTimestamp("statusUpdatedAt");

export function taskStatus(task: CleTask, now = Date.now()) {
  if (task.release && !["提出済み", "採点済み", "一時保存"].includes(task.status)) {
    const { start, end, restricted } = task.release;
    if (start != null && now < start) return "公開前";
    if (end != null && now >= end) return "受付終了";
    if (restricted) return "閲覧制限";
    if (start != null && task.status === "状態不明" && Date.parse(task.release.checkedAt) < start) return "未確認";
  }
  if (task.status === "状態不明") {
    if (task.statusReadIssue === "permission") return "閲覧制限";
    if (task.statusReadIssue === "unavailable") return "確認不可";
    if (!task.statusFailureCount && !task.statusSource && !task.statusUpdatedAt && dueTime(task) > now) return "未確認";
  }
  // Older caches also wrote this value for calendar entries with no submission data.
  if (task.status !== "期限切れ") return task.status;
  return Number.isFinite(statusTime(task)) ? "未着手" : "状態不明";
}

export function taskDeadline(task: CleTask) {
  const timestamp = dueTime(task);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function taskGroup(task: CleTask, now: number): TaskGroup {
  return groupForStatus(task, taskStatus(task, now), now);
}

function groupForStatus(task: CleTask, status: ReturnType<typeof taskStatus>, now: number): TaskGroup {
  if (status === "採点済み" || status === "提出済み") return "done";
  if (status === "公開前" || status === "受付終了" || status === "閲覧制限") return "blocked";
  const deadline = taskDeadline(task);
  if (deadline === null) return "undated";
  return deadline <= now ? "overdue" : "upcoming";
}

export function isOldDeadline(task: CleTask, now: number) {
  const due = taskDeadline(task);
  return due !== null && due <= now - TASK_ARCHIVE_AGE_MS;
}

export const taskKey = (task: CleTask) => `${task.courseId}:${task.id}`;

// A missing record means first installation. An empty record means a known empty list.
export function updateFirstSeen(tasks: CleTask[], previous: FirstSeen | null, now: number): FirstSeen {
  const next: FirstSeen = {};
  const track = (key: string, baseline: boolean) => {
    const seen = previous?.[key];
    next[key] = baseline ? null : seen === undefined ? now : Number.isFinite(seen) ? seen : null;
  };
  for (const task of tasks) {
    track(taskKey(task), !previous);
    // A status refresh is not a grading date. Baseline existing grades on upgrade.
    if (task.status === "採点済み") track(gradeKey(task), !previous?.[gradeBaseline]);
  }
  if (tasks.length) next[gradeBaseline] = 1;
  return next;
}

const gradeBaseline = "@grades";
const gradeKey = (task: CleTask) => JSON.stringify(["grade", task.courseId, task.id]);
export function isNewGrade(task: CleTask, seen: FirstSeen, now: number) {
  const at = seen[gradeKey(task)];
  return task.status === "採点済み" && at != null && at <= now && now - at <= 7 * 86400000;
}

function uncertainStatus(status: ReturnType<typeof taskStatus>) {
  return status === "未確認" || status === "状態不明" || status === "確認不可";
}

function firstSeenRecently(task: CleTask, seen: FirstSeen, now: number) {
  const first = seen[taskKey(task)];
  return first != null && first <= now && now - first <= 7 * 86400000;
}

export function isNewUndated(task: CleTask, seen: FirstSeen, now: number) {
  return firstSeenRecently(task, seen, now) && taskGroup(task, now) === "undated";
}

export function selectTasks(
  tasks: CleTask[],
  { query = "", seen, now = Date.now() }: {
    query?: string;
    seen?: FirstSeen;
    now?: number;
  } = {},
) {
  const terms = searchTerms(query);
  return tasks
    .filter(task => matchesSearch(terms, task, task.title, task.courseName))
    .map(task => rankTask(task, taskGroup(task, now), now, seen))
    .sort(compareTasks)
    .map(({ task }) => task);
}

function rankTask(task: CleTask, group: TaskGroup, now: number, seen?: FirstSeen) {
  const deadline = taskDeadline(task);
  const fresh = group === "undated" && !!seen && firstSeenRecently(task, seen, now);
  let sortKey = Infinity;
  if (group === "undated") {
    sortKey = fresh ? 0 : 1;
  } else if (deadline !== null) {
    sortKey = group === "upcoming" ? deadline : -deadline;
  }
  return { task, rank: taskGroups.indexOf(group), fresh, sortKey };
}

type RankedTask = ReturnType<typeof rankTask>;

function compareTasks(a: RankedTask, b: RankedTask) {
  return a.rank - b.rank || a.sortKey - b.sortKey;
}

export type HomeTaskScope = "pending" | "overdue" | "uncertain";

export function taskFilter(task: CleTask, now: number): TaskStatusFilter {
  const status = taskStatus(task, now);
  const group = groupForStatus(task, status, now);
  if ((group === "upcoming" || group === "overdue") && uncertainStatus(status)) return "uncertain";
  return group === "upcoming" ? "pending" : group;
}

export function homeTasks(tasks: CleTask[], now: number, limit: number, selected: HomeTaskScope = "pending") {
  const preview: RankedTask[] = [];
  const counts = { pending: 0, overdue: 0, uncertain: 0 };
  for (const task of tasks) {
    const scope = taskFilter(task, now);
    if (scope !== "overdue" && scope !== "pending" && scope !== "uncertain") continue;
    if (isOldDeadline(task, now)) continue;
    counts[scope]++;
    if (scope !== selected) continue;
    const row = rankTask(task, taskGroup(task, now), now);
    let index = preview.length;
    while (index && compareTasks(row, preview[index - 1]) < 0) index--;
    if (index >= limit) continue;
    preview.splice(index, 0, row);
    if (preview.length > limit) preview.pop();
  }
  return { rows: preview.map(row => row.task), counts };
}

export function summarize(tasks: CleTask[], seen: FirstSeen, now: number) {
  const groups: Record<TaskStatusFilter, CleTask[]> = {
    pending: [], overdue: [], uncertain: [], undated: [], done: [], blocked: [],
  };
  let next = Infinity;
  let recentOverdue = 0;
  let upcoming = 0;
  for (const task of tasks) {
    const scope = taskFilter(task, now);
    groups[scope].push(task);
    if (scope === "pending" || scope === "uncertain" || scope === "overdue") {
      const due = taskDeadline(task)!;
      if (due > now) {
        upcoming++;
        next = Math.min(next, due);
      } else if (!isOldDeadline(task, now)) recentOverdue++;
    }
  }
  const count = upcoming + recentOverdue + groups.undated.length;
  const fresh = groups.undated.filter(task => firstSeenRecently(task, seen, now)).length;
  const newGrades = groups.done.filter(task => isNewGrade(task, seen, now)).length;
  const rank = next < Infinity ? 0 : recentOverdue ? 1 : count ? 2 : 3;
  return { groups, next, count, fresh, newGrades, rank };
}

export function prepareTaskList(tasks: CleTask[], options: {
  query: string; now: number; seen: FirstSeen;
}, displayName: (name: string) => string) {
  const { now, seen } = options;
  const matches = selectTasks(tasks, options);
  const byCourse = new Map<string, { name: string; tasks: CleTask[] }>();
  for (const { courseId, courseName } of tasks) {
    if (!byCourse.has(courseId)) byCourse.set(courseId, { name: displayName(courseName), tasks: [] });
  }
  for (const task of matches) byCourse.get(task.courseId)!.tasks.push(task);
  const courses = Array.from(byCourse, ([courseId, course]) => ({
    ...course, courseId, ...summarize(course.tasks, seen, now),
  })).sort((a, b) => a.rank - b.rank || a.next - b.next || jaCollator.compare(a.name, b.name));
  const allSummary = summarize(matches, seen, now);
  return { allSummary, courses };
}

export function filterTaskList(
  { allSummary, courses }: ReturnType<typeof prepareTaskList>,
  status: TaskStatusFilter,
  courseId: string | null,
) {
  const course = courses.find(item => item.courseId === courseId);
  const summary = course ?? allSummary;
  return { allSummary, courses, course, summary, results: summary.groups[status] };
}
