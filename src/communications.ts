import type { CleAnnouncement, CleData } from "./cle";
import { noticeKey, type Notice } from "./koan";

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

/** Independent source previews keep CLE visible regardless of the number of KOAN notices. */
export function homeCommunicationGroups(
  notices: Notice[], announcements: CleAnnouncement[], messages: CleData["messages"],
) {
  return {
    messages: unreadMessageItems(messages),
    cle: announcements.map(announcementItem).sort((a, b) => b.timestamp - a.timestamp),
    koan: notices.map(noticeItem).sort((a, b) => b.timestamp - a.timestamp || b.unreadCount - a.unreadCount),
  };
}
