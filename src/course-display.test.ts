import { expect, it } from "vitest";
import { indexChanges, changeMatchesDate, courseTeacherRoom, matchesScheduleChange, courseSlots } from "./course-display";

const course = { title: "合成演習", code: "X", year: "", departmentCode: "", syllabusUrl: "", day: "", period: "", teacherAndRoom: "オンライン" };
const change = { type: "休講", date: "2026/12/13", course: course.title, period: "２限" };

it("keeps empty teacher and room columns separate, including older online records", () => {
  expect(courseTeacherRoom(course)).toEqual({ teacher: "未取得", room: "オンライン" });
  expect(courseTeacherRoom({ ...course, teacher: "", room: "A101" })).toEqual({ teacher: "未取得", room: "A101" });
  expect(courseTeacherRoom({ ...course, teacher: "担当A / 担当B", room: "" })).toEqual({ teacher: "担当A / 担当B", room: "未取得" });
});

it("matches dates with a year, localized dates and normalized periods without partial course matches", () => {
  const entry = { date: "2026-12-13", period: "2", title: "合成 演習 / Synthetic", room: "" };
  expect(matchesScheduleChange(entry, change)).toBe(true);
  expect(changeMatchesDate({ ...change, date: "１２月１３日（日）" }, entry.date)).toBe(true);
  expect(changeMatchesDate(change, "2025-12-13")).toBe(false);
  expect(changeMatchesDate({ ...change, date: "今週" }, entry.date)).toBe(false);
  expect(matchesScheduleChange({ ...entry, title: "合成演習Ⅱ" }, change)).toBe(false);
  expect(matchesScheduleChange({ ...entry, kind: "holiday" }, change)).toBe(false);
  expect(courseSlots({ day: "", period: "月曜１限、日曜７限" })).toEqual([{ day: "月", period: "1" }, { day: "日", period: "7" }]);
});

it("preserves the order of mixed dated and yearless changes across a year boundary", () => {
  const changes = ["１２月１３日（日）", "2026/12/13", "12/13", "今週", "2027年1月2日", "2027-12-13"]
    .map(date => ({ ...change, date }));
  const changesOn = indexChanges(changes);
  for (const date of ["2026-12-13", "2027-12-13", "2027-01-02", "2026-01-02", "2027-01-03"]) {
    expect(changesOn(date)).toEqual(changes.filter(item => changeMatchesDate(item, date)));
  }
});
