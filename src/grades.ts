import type { CreditCourse, CreditGroup, GradeData, TermGpa } from "./koan";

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

export type GpaTrendPoint = TermGpa & {
  key: string;
  semester: number;
  value: number | null;
};

function termPosition(label: string) {
  const term = typeof label === "string" ? label.normalize("NFKC") : "";
  if (/前期|春.*夏|spring.*summer|first semester/i.test(term)) return { half: 0, priority: 3 };
  if (/後期|秋.*冬|(?:fall|autumn).*winter|second semester/i.test(term)) return { half: 1, priority: 3 };
  if (/夏|2Q|summer/i.test(term)) return { half: 0, priority: 2 };
  if (/冬|4Q|winter/i.test(term)) return { half: 1, priority: 2 };
  if (/春|1Q|spring/i.test(term)) return { half: 0, priority: 1 };
  if (/秋|3Q|fall|autumn/i.test(term)) return { half: 1, priority: 1 };
  return null;
}

function yearNumber(year: string) {
  const raw = typeof year === "string" ? year.normalize("NFKC").trim() : "";
  return /^\d{4}(?:年(?:度)?)?$/.test(raw) ? Number.parseInt(raw, 10) : null;
}

export function sortTermGpaRows(termGpas: TermGpa[]) {
  const order = (term: string) => {
    const position = termPosition(term);
    return position ? position.half * 3 + position.priority : 7;
  };
  return termGpas.map((item, index) => ({
    ...item,
    gpa: typeof item.gpa === "string" ? item.gpa : "",
    key: `${item.year}-${item.term}-${index}`,
  })).sort((left, right) => {
    const a = yearNumber(left.year) ?? Number.MAX_SAFE_INTEGER;
    const b = yearNumber(right.year) ?? Number.MAX_SAFE_INTEGER;
    return a - b || order(left.term) - order(right.term);
  });
}

export function buildGpaTrendPoints(termGpas: TermGpa[]): GpaTrendPoint[] {
  const halves = new Map<number, { point: GpaTrendPoint; priority: number }>();
  for (const item of termGpas) {
    const year = yearNumber(item.year);
    const position = termPosition(item.term);
    if (year === null || !position) continue;

    const semester = year * 2 + position.half;
    const raw = typeof item.gpa === "string" ? item.gpa.normalize("NFKC").trim() : "";
    const gpa = Number(raw);
    // KOAN also uses 0.00 for uncalculated rows. The cached record does not
    // say which meaning applies, so the table retains the value verbatim.
    const value = /^\d+(?:\.\d+)?$/.test(raw) && gpa > 0 && gpa <= 4 ? gpa : null;
    const previous = halves.get(semester);
    if (previous) {
      const previousHasValue = previous.point.value !== null;
      if (value === null && previousHasValue) continue;
      if (previousHasValue === (value !== null) && previous.priority > position.priority) continue;
    }
    halves.set(semester, {
      priority: position.priority,
      point: {
        ...item,
        key: String(semester),
        year: String(year),
        term: position.half === 0 ? "春・夏" : "秋・冬",
        semester,
        value,
      },
    });
  }
  return [...halves.values()].map(({ point }) => point).sort((a, b) => a.semester - b.semester);
}
