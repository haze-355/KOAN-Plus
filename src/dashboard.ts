import type { CleTask } from "./cle";
import type { KoanSurvey, Notice } from "./koan";

const ATTENTION_KEYWORDS = /重要|要確認|締切|期限|停止|休講|変更|試験/;
const FULL_DATE = /(\d{4})[\/年.-](\d{1,2})[\/月.-](\d{1,2})/;
const SHORT_DATE = /(\d{1,2})[\/月.-](\d{1,2})/;

export type DeadlineAction =
  | { kind: "task"; task: CleTask; dueAt: string | null }
  | { kind: "survey"; survey: KoanSurvey; dueAt: string };

/** One ordering across both sources; a source must never outrank a deadline. */
export function groupDeadlineActions(tasks: CleTask[], surveys: KoanSurvey[], now: number) {
  const tomorrow = new Date(now);
  tomorrow.setHours(24, 0, 0, 0);
  const nextWeek = new Date(tomorrow);
  const weekday = new Date(now).getDay();
  nextWeek.setDate(nextWeek.getDate() + (7 - weekday) % 7);
  const tomorrowAt = tomorrow.getTime();
  const nextWeekAt = nextWeek.getTime();
  const actions: DeadlineAction[] = [
    ...tasks.map((task): DeadlineAction => ({ kind: "task", task, dueAt: task.dueAt })),
    ...surveys.filter((survey) => survey.endAt).map((survey): DeadlineAction => ({
      kind: "survey", survey, dueAt: survey.endAt!,
    })),
  ];
  const datedActions = actions.map((action) => {
    const at = action.dueAt ? Date.parse(action.dueAt) : NaN;
    return { action, at: Number.isFinite(at) ? at : Infinity };
  });
  const groups = ["今日", "今週", "それ以降", "期限未設定"].map((label) => ({ label, actions: [] as DeadlineAction[] }));
  for (const { action, at } of datedActions.sort((left, right) => left.at - right.at)) {
    const index = !Number.isFinite(at) ? 3 : at < tomorrowAt ? 0 : at < nextWeekAt ? 1 : 2;
    groups[index].actions.push(action);
  }
  return groups.filter((group) => group.actions.length);
}

export function isUniversityImportant(notice: Notice) {
  return notice.priority === "○";
}

/** Explain the existing attention score without implying an official designation. */
export function noticeAttentionReason(notice: Notice) {
  const keyword = notice.title.match(ATTENTION_KEYWORDS)?.[0];
  const reasons = [
    notice.unread ? "未読" : "",
    notice.isNew ? "新着" : "",
    isUniversityImportant(notice) ? "大学の重要指定" : "",
    keyword ? `件名に「${keyword}」を含む` : "",
    notice.genre === "個別連絡" ? "個別連絡" : "",
  ];
  return reasons.filter(Boolean).join("・");
}

/** Resolve yearless dates near today, including the December/January boundary. */
export function changeTimestamp(value: string, now = Date.now()) {
  const today = new Date(now);
  const year = today.getFullYear();
  return datedChangeTimestamp(value, now, today.setHours(0, 0, 0, 0), year);
}

function datedChangeTimestamp(value: string, now: number, startAt: number, year: number) {
  if (value === "今日" || value === "今週") return startAt;
  const full = value.match(FULL_DATE);
  const short = full ? null : value.match(SHORT_DATE);
  if (!full && !short) return null;
  const month = Number(full ? full[2] : short![1]);
  const day = Number(full ? full[3] : short![2]);
  const years = full ? [Number(full[1])] : [year - 1, year, year + 1];
  let best: number | null = null;
  for (const candidate of years) {
    const date = new Date(candidate, month - 1, day);
    if (date.getMonth() !== month - 1 || date.getDate() !== day) continue;
    const at = date.getTime();
    if (best === null || Math.abs(at - now) < Math.abs(best - now)) best = at;
  }
  return best;
}

export function upcomingChanges<T extends { date: string }>(changes: T[], now = Date.now()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 7);
  const startAt = start.getTime();
  const endAt = end.getTime();
  const year = start.getFullYear();
  const upcoming: { change: T; at: number }[] = [];
  for (const change of changes) {
    const at = datedChangeTimestamp(change.date, now, startAt, year);
    if (at !== null && at >= startAt && at < endAt) upcoming.push({ change, at });
  }
  return upcoming.sort((a, b) => a.at - b.at).map(({ change }) => change);
}
