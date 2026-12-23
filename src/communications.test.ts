import { expect, it } from "vitest";
import { communicationPreview, communicationItems, courseNoticeTargets, homeCommunicationFeed as feed } from "./communications";
import type { Notice } from "./koan";

function homeCommunicationFeed(...args: Parameters<typeof feed>) {
  const items = feed(...args);
  return { items, preview: communicationPreview(items, Date.parse("2026-09-08T00:00+09:00")).rows.slice(0, 3) };
}

const notice: Notice = { title: "授業の連絡", href: "https://koan.osaka-u.ac.jp/notice?keijino=1", genre: "授業", priority: "", unread: false,
  department: "", author: "", period: "2026/09/05 ～ 2026/10/05", live: true };
const announcement = { id: "a", courseId: "c", courseName: "授業", title: "CLE連絡", body: "", created: "2026-09-06T09:00:00+09:00" };

it("merges sources chronologically without turning recent CLE announcements into unread items", () => {
  const items = communicationItems([notice], [announcement], []);
  expect(items.map(item => item.kind)).toEqual(["announcement", "notice"]);
  expect(items.map(item => item.unreadCount)).toEqual([0, 0]);
});

it("keeps known unread items first and retains messages whose timestamps are unavailable", () => {
  const items = communicationItems([{ ...notice, unread: true }], [announcement], [
    { courseId: "c", courseName: "授業", unreadCount: 2 },
    { courseId: "d", courseName: "既読", unreadCount: 0 },
  ]);
  expect(items.map(item => item.kind)).toEqual(["notice", "message", "announcement"]);
  expect(items.reduce((sum, item) => sum + item.unreadCount, 0)).toBe(3);
  expect(new Set(items.map(item => item.key)).size).toBe(3);
});

it("keeps undated records after dated records without dropping them", () => {
  const items = communicationItems([{ ...notice, period: "不明" }], [announcement], []);
  expect(items.map(item => item.kind)).toEqual(["announcement", "notice"]);
  expect(items[1].timestamp).toBe(0);
});

it("reserves preview slots for unread messages, important notices, and course announcements", () => {
  const old = Array.from({ length: 400 }, (_, i) => ({ ...notice, title: `募集のお知らせ ${i}`, href: `https://koan.osaka-u.ac.jp/notice?keijino=${i + 10}`, unread: true, period: "2025/01/01" }));
  const latest = { ...notice, title: "大学の新しいお知らせ", period: "2026/09/07" };
  const related = { ...notice, title: "基礎神経科学の資料について", href: "https://koan.osaka-u.ac.jp/notice?keijino=2", unread: true, priority: "○" };
  const firstMessage = { courseId: "c", courseName: "基礎神経科学", unreadCount: 2 };
  const messages = [
    firstMessage, firstMessage,
    { courseId: "d", courseName: "数学", unreadCount: 1 },
    { courseId: "e", courseName: "物理", unreadCount: 4 },
    { courseId: "f", courseName: "化学", unreadCount: 3 },
  ];
  const { items, preview } = homeCommunicationFeed(
    [...old, latest, related, related],
    [announcement, announcement, { ...announcement, id: "new", created: "2026-09-07T12:00:00+09:00" }],
    messages,
  );
  expect(communicationPreview(items, Date.parse("2026-09-08")).expiredUnread).toBe(400);
  expect(preview[0]).toMatchObject({ kind: "message", message: firstMessage, unreadCount: 2, timestamp: 0 });
  expect(preview[1]).toMatchObject({ notice: related });
  expect(preview[2]).toMatchObject({ kind: "announcement", announcement: { id: "new" }, unreadCount: 0 });
  expect(items.slice(1, 4).map((item) => item.key)).toEqual(["message:d", "message:e", "message:f"]);
  expect(items[5]).toMatchObject({ notice: latest });
  expect(items).toHaveLength(408);
  expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
});

it("keeps a KOAN preview slot even if three CLE announcements are newer", () => {
  const announcements = [announcement, { ...announcement, id: "b" }, { ...announcement, id: "c" }];
  const { items, preview } = homeCommunicationFeed([notice], announcements, [
    { courseId: "read", courseName: "既読の科目", unreadCount: 0 },
  ]);
  expect(items.map((item) => item.kind)).toEqual(["announcement", "announcement", "announcement", "notice"]);
  expect(preview.map((item) => item.kind)).toEqual(["announcement", "announcement", "notice"]);
});

it("uses remaining preview slots for unread subjects when other kinds are absent", () => {
  const messages = [
    { courseId: "first", courseName: "数学", unreadCount: 1 },
    { courseId: "second", courseName: "物理", unreadCount: 2 },
    { courseId: "third", courseName: "化学", unreadCount: 3 },
  ];
  const { items, preview } = homeCommunicationFeed([notice], [], messages);
  expect(preview).toMatchObject([
    { kind: "message", message: { courseId: "first" } },
    { kind: "notice", notice },
    { kind: "message", message: { courseId: "second" } },
  ]);
  expect(items.map((item) => item.kind)).toEqual(["message", "message", "message", "notice"]);
});

it("returns an empty preview and list with no notices, announcements, or unread messages", () => {
  expect(homeCommunicationFeed([], [], [])).toEqual({ items: [], preview: [] });
});

it("keeps unread KOAN notices first on the same day and messages in source order", () => {
  const notices = [
    { ...notice, title: "既読", href: notice.href + "&fixture=read" },
    { ...notice, title: "最初の未読", href: notice.href + "&fixture=first", unread: true },
    { ...notice, title: "次の未読", href: notice.href + "&fixture=next", unread: true },
  ];
  const messages = [
    { courseId: "one", courseName: "合成科目1", unreadCount: 1 },
    { courseId: "two", courseName: "合成科目2", unreadCount: 3 },
  ];
  const { items } = homeCommunicationFeed(notices, [], messages);
  expect(items.flatMap((item) => item.kind === "notice" ? [item.notice.title] : []))
    .toEqual(["最初の未読", "次の未読", "既読"]);
  expect(items.flatMap((item) => item.kind === "message" ? [item.key] : [])).toEqual(["message:one", "message:two"]);
});

const monday = { koan: { title: "合成演習Ａ", day: "月", period: "2" } };
const friday = { koan: { title: "合成演習Ａ", day: "", period: "月1,金2" } };
const other = { koan: { title: "合成演習Ａ応用", day: "金", period: "2" } };
const courseNotice = { ...notice, title: "演習", course: "合成演習A" };

it("matches the normalized course column exactly even for a short shared title", () => {
  expect(courseNoticeTargets(courseNotice, () => [monday, other])).toEqual([monday]);
});

it("requires a unique weekday and period match for duplicate names", () => {
  const find = () => [monday, friday, other];
  expect(courseNoticeTargets({ ...courseNotice, slot: "月曜日 第２時限" }, find)).toEqual([monday]);
  expect(courseNoticeTargets({ ...courseNotice, slot: "金2" }, find)).toEqual([friday]);
  expect(courseNoticeTargets({ ...courseNotice, slot: "水2" }, find)).toEqual([]);
  expect(courseNoticeTargets(courseNotice, find)).toEqual([]);
});

it("keeps unmatched course notices in contacts without falling back to their title", () => {
  const unmatched = { ...courseNotice, title: other.koan.title };
  expect(courseNoticeTargets(unmatched, () => [other])).toEqual([]);
  const board = { ...notice, genre: "全学" };
  const { items } = homeCommunicationFeed([board, unmatched], [], [], new Set());
  expect(items).toMatchObject([{ kind: "notice", notice: unmatched, unmatchedCourse: true }]);
  const matched = homeCommunicationFeed([unmatched], [], [], new Set([unmatched]));
  expect(matched.items[0]).not.toHaveProperty("unmatchedCourse");
});

it("uses the legacy title matcher for snapshots without course columns", () => {
  const legacy = { ...notice, title: "合成演習Ａの休講" };
  expect(courseNoticeTargets(legacy, value => value === legacy.title ? [monday, friday] : []))
    .toEqual([monday, friday]);
});

it.each([
  ["2026/09/05 ～ 2026/10/05", "2026-10-05"],
  ["2026/12/28~1/3", "2027-01-03"],
  ["2026/12/28 〜 2027/01/04", "2027-01-04"],
  ["2026/09/05", "2026-10-05"],
  ["2026/09/05 ～", "2026-10-05"],
])("keeps %s through the last JST day", (period, date) => {
  const items = feed([{ ...notice, period, unread: true, priority: "○" }], [], []);
  const last = Date.parse(date + "T23:59:59.999+09:00");
  expect(communicationPreview(items, last)).toEqual({ rows: items, expiredUnread: 0 });
  expect(communicationPreview(items, last + 1)).toEqual({ rows: [], expiredUnread: 1 });
});

it("keeps invalid dates and counts 30 calendar days from a CLE post in Japan", () => {
  const items = feed(["不明", "2024/02/30", "2024/01/01 ~ 不明"].map((period, i) =>
    ({ ...notice, period, href: notice.href + i })), [
    { ...announcement, created: "2026-09-05T15:00:00Z" }, { ...announcement, id: "unknown", created: "" },
  ], []);
  const next = Date.parse("2026-10-07T00:00:00+09:00");
  expect(communicationPreview(items, next - 1).rows).toHaveLength(5);
  const remaining = communicationPreview(items, next).rows;
  expect(remaining).toHaveLength(4);
  expect(remaining[2].key).toBe("cle:c:unknown");
  expect(new Set(remaining)).toEqual(new Set(items.filter(item => item.key !== "cle:c:a")));
});

it("pins only one message and leaves read important notices in chronological order", () => {
  const items = feed([{ ...notice, priority: "○" }, { ...notice, href: notice.href + "2", period: "2026/09/08" }],
    [], ["a", "b"].map(courseId => ({ courseId, courseName: "合成", unreadCount: 1 })));
  expect(communicationPreview(items, Date.parse("2026-09-09")).rows).toEqual([items[0], items[2], items[3], items[1]]);
});
