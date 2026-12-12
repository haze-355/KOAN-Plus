import type { CleTask } from "./cle";
import { matchesSearch, searchTerms } from "./search";

const jaCollator = new Intl.Collator("ja");

export const taskGroups = ["upcoming", "overdue", "undated", "done"] as const;
type TaskGroup = typeof taskGroups[number];
export type TaskStatusFilter = "all" | TaskGroup;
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
  const status = taskStatus(task, now);
  if (status === "採点済み" || status === "提出済み") return "done";
  const deadline = taskDeadline(task);
  if (deadline === null) return "undated";
  return deadline <= now ? "overdue" : "upcoming";
}

export const taskKey = (task: CleTask) => `${task.courseId}:${task.id}`;

// A missing record means first installation. An empty record means a known empty list.
export function updateFirstSeen(tasks: CleTask[], previous: FirstSeen | null, now: number): FirstSeen {
  return Object.fromEntries(tasks.map((task) => {
    const key = taskKey(task);
    const seen = previous?.[key];
    return [key, !previous ? null : seen === undefined ? now : Number.isFinite(seen) ? seen : null];
  }));
}

export function isNewUndated(task: CleTask, seen: FirstSeen, now: number) {
  const first = seen[taskKey(task)];
  return first != null && first <= now && now - first <= 7 * 86400000 && taskGroup(task, now) === "undated";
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
    .map((task) => {
      const group = taskGroup(task, now);
      const deadline = taskDeadline(task);
      let sortKey = Infinity;
      if (group === "undated") {
        sortKey = seen && isNewUndated(task, seen, now) ? 0 : 1;
      } else if (deadline !== null) {
        sortKey = group === "upcoming" ? deadline : -deadline;
      }
      return { task, rank: taskGroups.indexOf(group), sortKey };
    })
    .sort((a, b) => a.rank - b.rank || a.sortKey - b.sortKey)
    .map(({ task }) => task);
}

// Keep closed items available without displacing work in the limited home preview.
export function homeTasks(tasks: CleTask[], now: number, seen: FirstSeen) {
  const pending: CleTask[] = [];
  const closed: CleTask[] = [];
  for (const task of selectTasks(tasks, { now, seen })) {
    if (taskGroup(task, now) === "done") continue;
    if (taskStatus(task, now) === "受付終了") closed.push(task);
    else pending.push(task);
  }
  return pending.concat(closed);
}

function summarize(tasks: CleTask[], seen: FirstSeen, now: number) {
  const groups: Record<TaskGroup, CleTask[]> = { upcoming: [], overdue: [], undated: [], done: [] };
  let next = Infinity;
  let recent = -Infinity;
  for (const task of tasks) {
    const group = taskGroup(task, now);
    groups[group].push(task);
    if (group === "upcoming") next = Math.min(next, taskDeadline(task)!);
    if (group === "overdue") recent = Math.max(recent, taskDeadline(task)!);
  }
  const count = tasks.length - groups.done.length;
  const fresh = groups.undated.filter(task => isNewUndated(task, seen, now)).length;
  const rank = groups.upcoming.length ? 0 : groups.overdue.length ? 1 : count ? 2 : 3;
  return { groups, next, recent, count, fresh, rank };
}

export function taskList(tasks: CleTask[], options: {
  query: string; status: TaskStatusFilter; courseId: string | null; now: number; seen: FirstSeen;
}, displayName: (name: string) => string) {
  const { status, courseId, now, seen } = options;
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
  const course = courses.find(item => item.courseId === courseId);
  const summary = course ?? allSummary;
  const results = status === "all"
    ? (course?.tasks ?? matches).filter(task => taskGroup(task, now) !== "done")
    : summary.groups[status];
  const sections = status === "all"
    ? taskGroups.filter(group => group !== "done")
      .map(group => ({ group, rows: summary.groups[group] }))
      .filter(section => section.rows.length)
    : [{ group: null, rows: results }];
  return { allSummary, courses, course, summary, results, sections };
}
