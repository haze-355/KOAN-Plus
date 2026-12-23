import type { CleAnnouncement, CleData } from "./cle";
import { courseSlots, sameSubject } from "./course-display";
import { noticeKey, type CourseRegistration, type Notice } from "./koan";
import { isUniversityImportant } from "./dashboard";

const NOTICE_DATE = /(\d{4})[\/年.-](\d{1,2})[\/月.-](\d{1,2})/;

export type CommunicationItem = (
  | { kind: "notice"; notice: Notice; unmatchedCourse?: boolean }
  | { kind: "announcement"; announcement: CleAnnouncement }
  | { kind: "message"; message: CleData["messages"][number] }
) & { key: string; unreadCount: number; timestamp: number };

export function noticeCategory(genre: string) {
  switch (genre.trim()) {
    case "個別連絡": return "personal";
    case "授業": return "course";
    default: return "board";
  }
}

export function courseNoticeTargets<T extends { koan: Pick<CourseRegistration, "title" | "day" | "period"> }>(
  notice: Notice, findSummaries: (value: string) => T[],
): T[] {
  const course = notice.course?.trim();
  if (!course) return findSummaries(notice.title);
  const exact = findSummaries(course).filter(summary => sameSubject(summary.koan.title, course));
  if (exact.length <= 1) return exact;
  const slots = courseSlots({ day: "", period: notice.slot ?? "" });
  const matches = exact.filter(summary => courseSlots(summary.koan).some(slot =>
    slots.some(target => target.day === slot.day && target.period === slot.period)));
  return matches.length === 1 ? matches : [];
}

export function isPersonalContact(item: CommunicationItem) {
  return item.kind === "notice" && noticeCategory(item.notice.genre) === "personal";
}

const day = 86400000;
const jst = 9 * 3600000;

function midnight(year: number, month: number, date: number) {
  const utc = new Date(Date.UTC(year, month - 1, date));
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date
    ? utc.getTime() - jst : 0;
}

export function noticeTimestamp(notice: Notice) {
  const match = notice.period.match(NOTICE_DATE);
  return match ? midnight(+match[1], +match[2], +match[3]) : 0;
}

function expired(item: CommunicationItem, now: number) {
  if (item.kind === "message") return false;
  if (item.kind === "notice") {
    const [start, end, ...extra] = item.notice.period.trim().split(/[～~〜]/).map(part => part.trim());
    if (extra.length) return false;
    const from = start.match(NOTICE_DATE);
    if (end) {
      const until = end.match(/^(?:(\d{4})[\/年.-])?(\d{1,2})[\/月.-](\d{1,2})日?$/);
      if (!until || (!until[1] && (!from || !item.timestamp))) return false;
      const rollover = from && (+until[2] < +from[2] || (+until[2] === +from[2] && +until[3] < +from[3]));
      const year = until[1] ? +until[1] : Number(from?.[1]) + Number(rollover);
      const last = midnight(year, +until[2], +until[3]);
      return !!last && last >= item.timestamp && now >= last + day;
    }
    if (!from || start.replace(NOTICE_DATE, "").replace("日", "").trim()) return false;
  }
  // Compare JST calendar days, including day 30.
  return !!item.timestamp && Math.floor((now + jst) / day) - Math.floor((item.timestamp + jst) / day) > 30;
}

function noticeItem(notice: Notice): CommunicationItem {
  return { kind: "notice", notice, key: `koan:${noticeKey(notice)}`,
    unreadCount: notice.unread ? 1 : 0, timestamp: noticeTimestamp(notice) };
}

function announcementItem(announcement: CleAnnouncement): CommunicationItem {
  return { kind: "announcement", announcement, key: `cle:${announcement.courseId}:${announcement.id}`,
    unreadCount: 0, timestamp: Date.parse(announcement.created) || 0 };
}

function unreadMessageItems(messages: CleData["messages"]) {
  return messages.flatMap((message): CommunicationItem[] => message.unreadCount > 0
    ? [{ kind: "message", message, key: `message:${message.courseId}`, unreadCount: message.unreadCount, timestamp: 0 }]
    : []);
}

function isClassChange(item: CommunicationItem) {
  return item.kind === "notice" && item.notice.unread && /休講|補講|教室変更|時間変更/.test(item.notice.title);
}

/** Source labels never determine priority. Message timestamps are unavailable. */
export function communicationItems(
  notices: Notice[], announcements: CleAnnouncement[], messages: CleData["messages"],
): CommunicationItem[] {
  const items: CommunicationItem[] = [
    ...notices.map(noticeItem),
    ...announcements.map(announcementItem),
    ...unreadMessageItems(messages),
  ];
  return items.sort((a, b) => Number(b.unreadCount > 0) - Number(a.unreadCount > 0) || Number(isClassChange(b)) - Number(isClassChange(a)) || b.timestamp - a.timestamp);
}

export function homeCommunicationFeed(
  notices: Notice[], announcements: CleAnnouncement[], messages: CleData["messages"],
  related: ReadonlySet<Notice> = new Set(),
) {
  const contacts = notices.flatMap((notice): CommunicationItem[] => {
    const category = noticeCategory(notice.genre);
    if (category === "board") return [];
    const item = noticeItem(notice);
    if (item.kind === "notice" && category === "course" && !related.has(notice)) item.unmatchedCourse = true;
    return [item];
  });
  const chronological = [...contacts, ...announcements.map(announcementItem)]
    .sort((left, right) => right.timestamp - left.timestamp || right.unreadCount - left.unreadCount);
  const unique = new Map<string, CommunicationItem>();
  for (const item of [...unreadMessageItems(messages), ...chronological]) {
    if (!unique.has(item.key)) unique.set(item.key, item);
  }
  return [...unique.values()];
}

export function communicationPreview(items: CommunicationItem[], now: number) {
  let expiredUnread = 0;
  const recent = items.filter(item => {
    if (!expired(item, now)) return true;
    if (item.unreadCount) expiredUnread++;
    return false;
  });
  const unread = recent.filter(item => item.kind === "message");
  const chronological = recent.filter(item => item.kind !== "message");
  const personal = chronological.find(item => item.unreadCount && isPersonalContact(item));
  const change = chronological.find(isClassChange);
  const important = chronological.find((item) => item.kind === "notice" && item.unreadCount && isUniversityImportant(item.notice));
  // Reserve a place for each available kind before adding the remaining unread messages.
  const leading = unread.length ? [
    unread[0],
    personal ?? important ?? change ?? chronological.find((item) => item.kind === "notice"),
    chronological.find((item) => item.kind === "announcement"),
  ] : [personal, change, important];
  const byKey = new Map<string, CommunicationItem>();
  for (const item of [...leading, change, important, ...chronological, ...unread]) {
    if (item && !byKey.has(item.key)) byKey.set(item.key, item);
  }
  const ordered = [...byKey.values()];
  const preview = ordered.slice(0, 3);
  if (!unread.length && preview.length === 3) {
    const onlyNotices = preview.every((item) => item.kind === "notice");
    const onlyCle = preview.every((item) => item.kind !== "notice");
    const other = (onlyNotices || onlyCle) && ordered.find((item) => (item.kind === "notice") === onlyCle);
    if (other) preview[2] = other;
  }
  return { expiredUnread, rows: [...preview, ...ordered.filter(item => !preview.includes(item))] };
}
