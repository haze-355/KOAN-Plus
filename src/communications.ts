import type { CleAnnouncement, CleData } from "./cle";
import { noticeKey, type Notice } from "./koan";
import { isUniversityImportant } from "./dashboard";

const NOTICE_DATE = /(\d{4})[\/年.-](\d{1,2})[\/月.-](\d{1,2})/;

export type CommunicationItem = (
  | { kind: "notice"; notice: Notice }
  | { kind: "announcement"; announcement: CleAnnouncement }
  | { kind: "message"; message: CleData["messages"][number] }
) & { key: string; unreadCount: number; timestamp: number };

export function noticeTimestamp(notice: Notice) {
  const match = notice.period.match(NOTICE_DATE);
  if (!match) return 0;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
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

/** Source labels never determine priority. Message timestamps are unavailable. */
export function communicationItems(
  notices: Notice[], announcements: CleAnnouncement[], messages: CleData["messages"],
): CommunicationItem[] {
  const items: CommunicationItem[] = [
    ...notices.map(noticeItem),
    ...announcements.map(announcementItem),
    ...unreadMessageItems(messages),
  ];
  return items.sort((a, b) => Number(b.unreadCount > 0) - Number(a.unreadCount > 0) || b.timestamp - a.timestamp);
}

export function homeCommunicationFeed(
  notices: Notice[], announcements: CleAnnouncement[], messages: CleData["messages"],
) {
  const chronological = [...notices.map(noticeItem), ...announcements.map(announcementItem)]
    .sort((left, right) => right.timestamp - left.timestamp || right.unreadCount - left.unreadCount);
  const unread = unreadMessageItems(messages);
  const important = chronological.find((item) => item.kind === "notice" && isUniversityImportant(item.notice));
  // Reserve a place for each available kind before adding the remaining unread messages.
  const leading = unread.length ? [
    unread[0],
    important ?? chronological.find((item) => item.kind === "notice"),
    chronological.find((item) => item.kind === "announcement"),
  ] : [important];
  const byKey = new Map<string, CommunicationItem>();
  for (const item of [...leading, ...unread, ...chronological]) {
    if (item && !byKey.has(item.key)) byKey.set(item.key, item);
  }
  const items = [...byKey.values()];
  const preview = items.slice(0, 3);
  if (!unread.length && preview.length === 3) {
    const onlyNotices = preview.every((item) => item.kind === "notice");
    const onlyCle = preview.every((item) => item.kind !== "notice");
    const other = (onlyNotices || onlyCle) && items.find((item) => (item.kind === "notice") === onlyCle);
    if (other) preview[2] = other;
  }
  return { items, preview };
}
