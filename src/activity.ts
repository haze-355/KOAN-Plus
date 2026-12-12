import { dates } from "./i18n/format";

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const jstDayNumber = (timestamp: number) =>
  Math.floor((timestamp + JST_OFFSET_MS) / DAY_MS);

export function activityDateLabel(value: string, now = Date.now(), format = dates.ja) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "";

  const days = jstDayNumber(now) - jstDayNumber(timestamp);
  if (days >= 0 && days < 7) return format.daysAgo(days);
  return format.activity.format(timestamp);
}
