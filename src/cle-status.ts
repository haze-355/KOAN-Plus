import type { CleData, CleTask } from "./cle";

export const TASK_STATUS_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

export function lacksSubmissionEvidence(task: CleTask, checkedAt = Date.parse(task.statusUpdatedAt || "")) {
  return task.status === "状態不明" ||
    (task.status === "期限切れ" && !Number.isFinite(checkedAt));
}

export function cleTaskDisplayStatus(task: CleTask, now = Date.now()): CleTask["status"] {
  if (["提出済み", "採点済み", "状態不明"].includes(task.status)) return task.status;
  if (task.status === "期限切れ" || (task.dueAt && new Date(task.dueAt).getTime() <= now)) {
    return "期限切れ";
  }
  return task.status;
}

/** Use persisted resource evidence as well as the latest in-memory operation. */
export function cleCacheIssue(data: CleData) {
  const issues = [...(data.warnings || [])];
  const add = (prefix: string, message: string) => {
    if (!issues.some(issue => issue.startsWith(prefix))) issues.push(message);
  };
  if (data.messagesComplete === false || data.messagesPendingCount) add("メッセージ", "メッセージ: 続きの取得が必要です");
  if (data.taskStatusPendingCount) add("課題状態", `課題状態: 残り${data.taskStatusPendingCount}件`);
  if (data.announcementsPendingCount) add("連絡事項", `連絡事項: 残り${data.announcementsPendingCount}科目`);
  if (data.updatedAt && !data.tasksUpdatedAt) add("課題", "課題: 一覧はまだ確認できていません");
  return issues.length ? `一部未取得です: ${issues.join(" / ")}` : "";
}

/** A message pagination failure must not invalidate successfully fetched tasks. */
export function cleCollectionIssue(data: CleData, collection: "tasks" | "messages", operationIssue = "") {
  if (operationIssue) return operationIssue;
  const relevant = collection === "tasks" ? /^(課題|CLEカレンダー|コース)/ : /^(メッセージ|連絡事項|コース)/;
  const issues = (data.warnings || []).filter(issue => relevant.test(issue));
  // Preserve unfamiliar failures (for example storage errors) in both views.
  issues.push(...(data.warnings || []).filter(issue => !/^(課題|CLEカレンダー|コース|メッセージ|連絡事項)/.test(issue)));
  if (collection === "tasks" && data.taskStatusPendingCount) issues.push("課題の提出状況を確認中です");
  if (collection === "messages" && (data.messagesComplete === false || data.messagesPendingCount || data.announcementsPendingCount)) issues.push("一部の連絡を確認中です");
  return [...new Set(issues)].join(" / ");
}
