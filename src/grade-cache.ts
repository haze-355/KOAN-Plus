import type { CreditCourse, CreditGroup, GradeData } from "./koan";

const jaCollator = new Intl.Collator("ja");

export function groupCredits(courses: CreditCourse[]): CreditGroup[] {
  const groups = new Map<string, CreditGroup>();
  for (const course of courses) {
    let group = groups.get(course.minorCategory);
    if (!group) {
      group = { name: course.minorCategory, credits: 0, courses: [] };
      groups.set(course.minorCategory, group);
    }
    group.courses.push(course);
    group.credits += course.credits;
  }
  return [...groups.values()]
    .sort((a, b) => b.credits - a.credits || jaCollator.compare(a.name, b.name));
}

export function serializeGradeData(data: GradeData): Omit<GradeData, "groups"> & { groups?: CreditGroup[] } {
  // Older records can carry credits solely in groups. Only omit groups when
  // the flat list supplies the data needed to rebuild them.
  if (!data.courses.length) return data;
  const { groups: _groups, ...stored } = data;
  return stored;
}

function isCreditCourse(value: unknown): value is CreditCourse {
  if (!value || typeof value !== "object") return false;
  const course = value as Partial<CreditCourse>;
  return typeof course.minorCategory === "string" &&
    typeof course.majorCategory === "string" &&
    typeof course.course === "string" &&
    typeof course.credits === "number" && Number.isFinite(course.credits) &&
    typeof course.year === "string" && typeof course.term === "string" &&
    typeof course.grade === "string" && typeof course.pass === "string";
}

function isCreditGroup(value: unknown): value is CreditGroup {
  if (!value || typeof value !== "object") return false;
  const group = value as Partial<CreditGroup>;
  return typeof group.name === "string" &&
    typeof group.credits === "number" && Number.isFinite(group.credits) &&
    Array.isArray(group.courses) && group.courses.every(isCreditCourse);
}

/** Restore the duplicated field before the caller validates the whole grade record. */
export function hydrateGradeGroups(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { groups, courses } = data as { groups?: unknown; courses?: unknown };
  if (Array.isArray(groups) && groups.every(isCreditGroup)) return data;
  // A partial course list cannot supply accurate credit totals.
  if (!Array.isArray(courses) || !courses.every(isCreditCourse)) return null;
  return { ...data, groups: groupCredits(courses) };
}
