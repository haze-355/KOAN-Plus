import type { useLocale } from "./i18n";
import type { Notice } from "./koan";

const ATTENTION_KEYWORDS = /重要|要確認|締切|期限|停止|休講|変更|試験/;
const FULL_DATE = /(\d{4})[\/年.-](\d{1,2})[\/月.-](\d{1,2})/;
const SHORT_DATE = /(\d{1,2})[\/月.-](\d{1,2})/;

export function isUniversityImportant(notice: Notice) {
  return notice.priority === "○";
}

/** Explain the existing attention score without implying an official designation. */
export function noticeAttentionReason(notice: Notice, locale?: Pick<ReturnType<typeof useLocale>, "t" | "msg">) {
  const t = locale?.t ?? (key => key);
  const keyword = notice.title.match(ATTENTION_KEYWORDS)?.[0];
  const reasons = [
    notice.unread ? t("未読") : "",
    notice.isNew ? t("新着") : "",
    isUniversityImportant(notice) ? t("大学の重要指定") : "",
    keyword ? locale?.msg.keyword(keyword) ?? `件名に「${keyword}」を含む` : "",
    notice.genre === "個別連絡" ? t("個別連絡") : "",
  ];
  return locale ? locale.msg.slots(reasons.filter(Boolean)) : reasons.filter(Boolean).join("・");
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
