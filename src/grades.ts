import type { CreditCourse, CreditGroup, GradeData, TermGpa } from "./koan";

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
    .sort((a, b) => b.credits - a.credits || a.name.localeCompare(b.name, "ja"));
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

export type GpaTrendPoint = {
  key: string;
  year: string;
  term: string;
  label: string;
  gpa: number;
};

type SemesterKind = "spring_summer" | "autumn_winter";

function parseSemester(term: string): { kind: SemesterKind; name: string; order: number } {
  if (/春|夏|前期|1Q|2Q/i.test(term)) {
    const isSummer = /夏|2Q/i.test(term);
    return { kind: "spring_summer", name: isSummer ? "夏" : "春", order: isSummer ? 2 : 1 };
  }
  if (/秋|冬|後期|3Q|4Q/i.test(term)) {
    const isWinter = /冬|4Q/i.test(term);
    return { kind: "autumn_winter", name: isWinter ? "冬" : "秋", order: isWinter ? 2 : 1 };
  }
  return { kind: "spring_summer", name: term, order: 0 };
}

export function buildGpaTrendPoints(termGpas: TermGpa[]): GpaTrendPoint[] {
  const validItems = termGpas
    .map((item, index) => ({
      gpa: Number.parseFloat(item.gpa),
      index,
      term: item.term,
      year: item.year,
      yearNumber: Number.parseInt(item.year, 10),
    }))
    .filter((item) => Number.isFinite(item.gpa) && item.gpa > 0 && item.gpa <= 4);

  type GroupedEntry = {
    year: string;
    yearNumber: number;
    semesterKind: SemesterKind;
    semesterName: string;
    order: number;
    gpa: number;
    originalIndex: number;
  };

  const groups = new Map<string, GroupedEntry>();

  for (const item of validItems) {
    const { kind, name, order } = parseSemester(item.term);
    const groupKey = `${item.year}-${kind}`;
    const existing = groups.get(groupKey);

    if (!existing || order > existing.order || (order === existing.order && item.index > existing.originalIndex)) {
      groups.set(groupKey, {
        year: item.year,
        yearNumber: item.yearNumber,
        semesterKind: kind,
        semesterName: name,
        order,
        gpa: item.gpa,
        originalIndex: item.index,
      });
    }
  }

  return Array.from(groups.values())
    .sort((left, right) => {
      const leftYear = Number.isFinite(left.yearNumber) ? left.yearNumber : Number.MAX_SAFE_INTEGER;
      const rightYear = Number.isFinite(right.yearNumber) ? right.yearNumber : Number.MAX_SAFE_INTEGER;
      if (leftYear !== rightYear) return leftYear - rightYear;

      const semesterOrder = (kind: SemesterKind) => (kind === "spring_summer" ? 0 : 1);
      return semesterOrder(left.semesterKind) - semesterOrder(right.semesterKind);
    })
    .map((entry) => ({
      key: `${entry.year}-${entry.semesterKind}`,
      year: entry.year,
      term: entry.semesterName,
      label: `${entry.year} ${entry.semesterName}`,
      gpa: entry.gpa,
    }));
}
