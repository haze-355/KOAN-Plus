import type { CleTask } from "./cle";
import { matchesSearch, searchTerms } from "./search";

export type TaskOrder = "priority" | "earliest" | "latest";
export const taskGroups = ["upcoming", "overdue", "undated", "done"] as const;
type TaskGroup = typeof taskGroups[number];
export type TaskFilter = "all" | TaskGroup | { courseId: string };
export type FirstSeen = Record<string, number | null>;

export function taskStatus(task: CleTask) {
  // Older caches also wrote this value for calendar entries with no submission data.
  if (task.status !== "期限切れ") return task.status;
  return Number.isFinite(Date.parse(task.statusUpdatedAt || "")) ? "未着手" : "状態不明";
}

export function taskDeadline(task: CleTask) {
  const timestamp = task.dueAt ? Date.parse(task.dueAt) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function taskGroup(task: CleTask, now: number): TaskGroup {
  const status = taskStatus(task);
  if (status === "採点済み" || status === "提出済み") return "done";
  const deadline = taskDeadline(task);
  if (deadline === null) return "undated";
  return deadline < now ? "overdue" : "upcoming";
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
  { query = "", order = "priority", now = Date.now() }: {
    query?: string;
    order?: TaskOrder;
    now?: number;
  } = {},
) {
  const terms = searchTerms(query);
  return tasks
    .filter(task => matchesSearch(terms, task.title, task.courseName))
    .map((task) => {
      const deadline = taskDeadline(task);
      return { task, deadline, rank: order === "priority" ? taskGroups.indexOf(taskGroup(task, now)) : 0 };
    })
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.deadline === null || b.deadline === null) {
        return Number(a.deadline === null) - Number(b.deadline === null);
      }
      return order === "latest" ? b.deadline - a.deadline : a.deadline - b.deadline;
    })
    .map(({ task }) => task);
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
  query: string; order: TaskOrder; filter: TaskFilter; now: number; seen: FirstSeen;
}, displayName: (name: string) => string) {
  const { filter, order, now, seen } = options;
  const matches = selectTasks(tasks, options);
  const byCourse = new Map<string, { name: string; tasks: CleTask[] }>();
  for (const { courseId, courseName } of tasks) {
    if (!byCourse.has(courseId)) byCourse.set(courseId, { name: displayName(courseName), tasks: [] });
  }
  for (const task of matches) byCourse.get(task.courseId)!.tasks.push(task);
  const courses = Array.from(byCourse, ([courseId, course]) => ({
    ...course, courseId, ...summarize(course.tasks, seen, now),
  })).sort((a, b) => a.rank - b.rank || a.next - b.next || a.name.localeCompare(b.name, "ja"));
  const summary = summarize(matches, seen, now);
  const course = typeof filter === "object" ? courses.find(item => item.courseId === filter.courseId) : undefined;
  const selected = typeof filter === "string" ? filter : "all";
  const results = course?.tasks ?? (selected === "all"
    ? matches.filter(task => taskGroup(task, now) !== "done") : summary.groups[selected]);
  const sections = order === "priority" && selected === "all"
    ? taskGroups.filter(group => course || group !== "done")
      .map(group => ({ group, rows: (course ?? summary).groups[group] }))
      .filter(section => section.rows.length)
    : [{ group: null, rows: results }];
  return { summary, courses, course, selected, results, sections };
}
