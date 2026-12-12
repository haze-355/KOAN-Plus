import type { CleTask } from "./cle";
import { matchesSearch, searchTerms } from "./search";

export type TaskOrder = "priority" | "earliest" | "latest";
export type TaskFilter = "all" | "pending" | "done" | "unknown";

export function taskStatus(task: CleTask) {
  // Older caches also wrote this value for calendar entries with no submission data.
  if (task.status !== "期限切れ") return task.status;
  return Number.isFinite(Date.parse(task.statusUpdatedAt || "")) ? "未着手" : "状態不明";
}

export function taskDeadline(task: CleTask) {
  const timestamp = task.dueAt ? Date.parse(task.dueAt) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : null;
}

function submissionGroup(task: CleTask): Exclude<TaskFilter, "all"> {
  const status = taskStatus(task);
  if (status === "採点済み" || status === "提出済み") return "done";
  if (status === "未着手" || status === "一時保存") return "pending";
  return "unknown";
}

function priority(task: CleTask, deadline: number | null, now: number) {
  if (submissionGroup(task) === "done") return 3;
  if (deadline === null) return 2;
  return deadline < now ? 1 : 0;
}

export function selectTasks(
  tasks: CleTask[],
  { query = "", filter = "all", order = "priority", now = Date.now() }: {
    query?: string;
    filter?: TaskFilter;
    order?: TaskOrder;
    now?: number;
  } = {},
) {
  const terms = searchTerms(query);
  return tasks
    .filter((task) => {
      if (filter !== "all" && submissionGroup(task) !== filter) return false;
      return matchesSearch(terms, task.title, task.courseName);
    })
    .map((task) => {
      const deadline = taskDeadline(task);
      return { task, deadline, rank: order === "priority" ? priority(task, deadline, now) : 0 };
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
