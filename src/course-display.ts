import type { CourseRegistration, ScheduleItem, ChangeItem } from "./koan";

export function courseTeacherRoom({ teacher, room, teacherAndRoom: value }: CourseRegistration) {
  if (typeof teacher === "string" || typeof room === "string") {
    return { teacher: teacher || "未取得", room: room || "未取得" };
  }
  const normalized = value.replace(/\s*\/\s*/g, " / ").replace(/\s+/g, " ").trim();
  if (!normalized) return { teacher: "未取得", room: "未取得" };
  const slashParts = normalized.split(" / ").map((part) => part.trim()).filter(Boolean);
  if (slashParts.length >= 2) {
    return { teacher: slashParts[0], room: slashParts.slice(1).join(" / ") };
  }
  const roomKeyword = /(法経|講義室|教室|研究室|演習室|セミナー室|レバレジーズ|オンライン|未定|豊中|吹田|箕面)/;
  const keywordIndex = normalized.search(roomKeyword);
  if (/^(オンライン|未定|講義室|教室|演習室|セミナー室)/.test(normalized)) {
    return { teacher: "未取得", room: normalized };
  }
  if (keywordIndex > 0) {
    return {
      teacher: normalized.slice(0, keywordIndex).trim(),
      room: normalized.slice(keywordIndex).trim(),
    };
  }
  return { teacher: normalized, room: "未取得" };
}

const COURSE_CODE_PREFIX = /^[^:]+:\s*\d+\s*/;
const COURSE_NAME_SEPARATOR = /\s*\/\s*/;
const COURSE_NAME_ANNOTATION = /\s*【[^】]*】/g;
const COURSE_NAME_SLOT = /\s+[月火水木金土日]\d+\s*$/;
const CANCELLED_PREFIX = /^【取消】/;
const COURSE_NAME_SPACES = /[ 　]+/g;


function courseTitleForMatching(value: string) {
  const withoutCode = value.replace(COURSE_CODE_PREFIX, "");
  const japanese = withoutCode.split(COURSE_NAME_SEPARATOR)[0];
  return japanese
    .replace(COURSE_NAME_ANNOTATION, "")
    .replace(COURSE_NAME_SLOT, "")
    .trim() || value;
}

export function normalizeCourseTitle(value: string) {
  return courseTitleForMatching(value.normalize("NFKC"))
    .replace(CANCELLED_PREFIX, "")
    .replace(COURSE_NAME_ANNOTATION, "")
    .replace(COURSE_NAME_SPACES, "")
    .toLowerCase();
}

export function sameSubject(left: string, right: string) {
  const title = normalizeCourseTitle(left);
  return !!title && title === normalizeCourseTitle(right);
}

export function periodNumber(value: string) {
  return value.normalize("NFKC").match(/\d+/)?.[0] || "";
}

export function courseSlots(course: Pick<CourseRegistration, "day" | "period">) {
  const slots = [...course.period.normalize("NFKC").matchAll(/([月火水木金土日])(?:曜日|曜)?[\s・:]*第?\s*(\d+)/g)]
    .map((match) => ({ day: match[1], period: match[2] }));
  if (slots.length) return slots;
  const period = periodNumber(course.period);
  return course.day && period ? [{ day: course.day, period }] : [];
}

export function weekdayForChange(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;
  return "日月火水木金土"[new Date(date).getUTCDay()];
}

export function changeMatchesDate(change: ChangeItem, date: string) {
  const match = change.date.normalize("NFKC").trim().match(/^(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})日?(?:\s*\([日月火水木金土]\))?$/);
  if (!match || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [year, month, day] = date.split("-");
  return (!match[1] || year === match[1]) && Number(month) === Number(match[2]) && Number(day) === Number(match[3]);
}

export function matchesScheduleChange(schedule: ScheduleItem, change: ChangeItem) {
  if (schedule.kind && schedule.kind !== "course") return false;
  if (schedule.date && !changeMatchesDate(change, schedule.date)) return false;
  const period = periodNumber(schedule.period);
  return !!period && periodNumber(change.period) === period && sameSubject(schedule.title, change.course);
}
