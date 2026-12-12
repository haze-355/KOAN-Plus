// 大阪大学 2026年度学生便覧「授業時間帯」では3〜6限が通常より30分遅い。
const regular = [
  ["08:50", "10:20"], ["10:30", "12:00"], ["13:00", "14:30"],
  ["14:40", "16:10"], ["16:20", "17:50"], ["18:00", "19:30"],
];
const academic2026 = [
  regular[0], regular[1], ["13:30", "15:00"], ["15:10", "16:40"],
  ["16:50", "18:20"], ["18:30", "20:00"],
];

export function periodTimes(period: string, date: string) {
  const slot = period.normalize("NFKC").trim().match(/^(?:第)?([1-6])(?:時限|限)?$/);
  const timetable = date >= "2026-04-01" && date < "2027-04-01" ? academic2026 : regular;
  return slot ? timetable[Number(slot[1]) - 1] : undefined;
}

// Keep the first three of each feed, then share spare rows, up to six per feed.
export function previewCounts(height: number, tasks: number, contacts: number) {
  const capacity = Math.max(6, Math.min(9, Math.floor((height - 160) / 63)));
  let taskCount = Math.min(3, tasks);
  let contactCount = Math.min(3, contacts);
  while (taskCount + contactCount < capacity) {
    const moreTasks = taskCount < Math.min(tasks, 6);
    const moreContacts = contactCount < Math.min(contacts, 6);
    if (moreTasks && (!moreContacts || taskCount <= contactCount)) taskCount++;
    else if (moreContacts) contactCount++;
    else break;
  }
  return { taskCount, contactCount };
}
