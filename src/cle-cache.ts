import type { CleAnnouncement, CleData } from "./cle";

const jaCollator = new Intl.Collator("ja");

export function sortedAnnouncements(announcements: CleAnnouncement[]) {
  return announcements.sort((left, right) => jaCollator.compare(right.created, left.created));
}

export function restoreCleAnnouncements(data: CleData): CleData {
  if (data.announcements !== undefined) return data;
  const announcements = Object.values(data.announcementCourses || {}).flatMap((entry) =>
    Array.isArray(entry?.announcements)
      ? entry.announcements.filter((item) => item && typeof item.created === "string")
      : [],
  );
  return { ...data, announcements: sortedAnnouncements(announcements) };
}

export function compactCleCache(data: CleData): CleData {
  const { announcements, announcementCourses, ...rest } = data;
  const entries = Object.entries(announcementCourses || {});
  if (!entries.length || !announcements) return data;
  // Preserve legacy items until every flattened item is represented by its
  // course entry, including when course matching failed on this refresh.
  const byCourse = new Map(entries.map(([id, entry]) => [id, new Map(
    (Array.isArray(entry?.announcements) ? entry.announcements : []).filter(Boolean).map((item) => [item.id, item]),
  )]));
  if (announcements.length !== [...byCourse.values()].reduce((count, items) => count + items.size, 0) || announcements.some((item) => {
    if (!item) return true;
    const cached = byCourse.get(item.courseId)?.get(item.id);
    return !cached || cached.body !== item.body || cached.title !== item.title ||
      cached.created !== item.created || cached.courseName !== item.courseName;
  })) return data;
  return { ...rest, announcementCourses };
}
