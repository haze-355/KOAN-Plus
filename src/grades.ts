import type { TermGpa } from "./koan";
export { groupCredits, hydrateGradeGroups, serializeGradeData } from "./grade-cache";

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

export function latestSemester<T extends { year: string; term: string }>(courses: T[]) {
  let latest = -Infinity;
  const rows: T[] = [];
  for (const course of courses) {
    const year = yearNumber(course.year);
    const position = termPosition(course.term);
    if (year === null || !position) continue;
    const semester = year * 2 + position.half;
    if (semester > latest) {
      rows.length = 0;
      latest = semester;
    }
    if (semester === latest) rows.push(course);
  }
  return rows;
}

export function sortTermGpaRows(termGpas: TermGpa[]) {
  const order = (term: string) => {
    const position = termPosition(term);
    return position ? position.half * 3 + position.priority : 7;
  };
  return termGpas.map((item, index) => ({
    year: yearNumber(item.year) ?? Number.MAX_SAFE_INTEGER,
    term: order(item.term),
    row: {
      ...item,
      gpa: typeof item.gpa === "string" ? item.gpa : "",
      key: `${item.year}-${item.term}-${index}`,
    },
  })).sort((a, b) => a.year - b.year || a.term - b.term).map(({ row }) => row);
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
