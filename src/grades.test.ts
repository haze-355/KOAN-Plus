import { latestSemester } from "./grades";
import { describe, expect, it } from "vitest";
import { buildGpaTrendPoints, groupCredits, hydrateGradeGroups, serializeGradeData, sortTermGpaRows } from "./grades";
import type { CreditCourse, GradeData } from "./koan";

function creditCourse(course: string, minorCategory: string, credits: number): CreditCourse {
  return { course, minorCategory, credits, majorCategory: "合成区分", year: "2026", term: "秋", grade: "A", pass: "合" };
}

function gradeData(courses: CreditCourse[]): GradeData {
  return {
    creditsTotal: 42, cumulativeGpa: "3.25", termGpas: [], history: [],
    updatedAt: "2026-09-05T00:00:00.000Z", courses, groups: groupCredits(courses),
  };
}

describe("grade cache groups", () => {
  it("rebuilds groups with the same credit totals, order and course references", () => {
    const first = creditCourse("合成科目1", "B", 1.5);
    const second = creditCourse("合成科目2", "B", 0.5);
    const tie = creditCourse("合成科目3", "A", 2);
    const data = gradeData([first, tie, second]);
    expect(data.groups).toEqual([
      { name: "A", credits: 2, courses: [tie] },
      { name: "B", credits: 2, courses: [first, second] },
    ]);
    const serialized = JSON.stringify(serializeGradeData(data));
    expect(serialized).not.toContain('"groups"');
    expect(serialized.match(/合成科目1/g)).toHaveLength(1);
    const hydrated = hydrateGradeGroups(JSON.parse(serialized)) as GradeData;
    expect(hydrated).toEqual(data);
    expect(hydrated.groups[1].courses[1]).toBe(hydrated.courses[2]);
  });

  it("preserves existing legacy groups even when they differ from the flat course list", () => {
    const data = gradeData([creditCourse("合成科目1", "現行", 2)]);
    data.groups = groupCredits([creditCourse("合成科目2", "旧区分", 1)]);
    expect(hydrateGradeGroups(data)).toBe(data);
    const groupOnly = { ...data, courses: [] };
    expect(serializeGradeData(groupOnly)).toBe(groupOnly);
    expect(hydrateGradeGroups(JSON.parse(JSON.stringify(serializeGradeData(groupOnly))))).toEqual(groupOnly);
  });

  it.each([
    { groups: null },
    { groups: {} },
    { groups: [{ name: "旧区分", credits: 2, courses: [null] }] },
    { groups: [{ name: {}, credits: 2, courses: [] }] },
  ])(
    "restores malformed groups from a complete course array ($groups)", ({ groups }) => {
      const data = gradeData([creditCourse("合成科目", "現行", 2)]);
      const damaged = { ...data, groups };
      expect(hydrateGradeGroups(damaged)).toEqual(data);
      expect(damaged.groups).toBe(groups);
    },
  );

  it("restores empty groups and rejects a partially malformed course list", () => {
    const { groups: _groups, ...empty } = gradeData([]);
    expect(hydrateGradeGroups(empty)).toEqual({ ...empty, groups: [] });
    const course = creditCourse("合成科目", "現行", 2);
    expect(hydrateGradeGroups({ ...empty, courses: [course, { ...course, credits: "3" }] })).toBeNull();
    expect(hydrateGradeGroups({ ...empty, courses: [course, null], groups: [null] })).toBeNull();
    expect(hydrateGradeGroups(null)).toBeNull();
  });
});

describe("buildGpaTrendPoints", () => {
  it("retains the established KOAN quarter-to-semester selection", () => {
    const points = buildGpaTrendPoints([
      { year: "2024", term: "春学期", gpa: "4.00" },
      { year: "2024", term: "夏学期", gpa: "3.39" },
      { year: "2024", term: "秋学期", gpa: "0.00" },
      { year: "2024", term: "冬学期", gpa: "3.27" },
      { year: "2025", term: "春学期", gpa: "0.00" },
      { year: "2025", term: "夏学期", gpa: "3.35" },
      { year: "2025", term: "秋学期", gpa: "2.50" },
      { year: "2025", term: "冬学期", gpa: "3.22" },
      { year: "2026", term: "春学期", gpa: "0.00" },
      { year: "2026", term: "夏学期", gpa: "3.00" },
    ]);

    expect(points.map(({ year, term, value }) => [year, term, value])).toEqual([
      ["2024", "春・夏", 3.39], ["2024", "秋・冬", 3.27],
      ["2025", "春・夏", 3.35], ["2025", "秋・冬", 3.22],
      ["2026", "春・夏", 3],
    ]);
  });

  it("prefers the explicit semester, falls back to the available positive quarter, and leaves missing halves blank", () => {
    const points = buildGpaTrendPoints([
      { year: "2025", term: "春・夏学期", gpa: "3.60" },
      { year: "2025", term: "２Ｑ", gpa: "3.80" },
      { year: "2025", term: "3Q", gpa: "2.8" },
      { year: "2025", term: "4Q", gpa: "4.1" },
      { year: "2026", term: "前期", gpa: "0.00" },
      { year: "2026", term: "後期", gpa: "" },
      { year: "2026", term: "4Q", gpa: "2.8未確定" },
    ]);
    expect(points.map(({ value }) => value)).toEqual([3.6, 2.8, null, null]);
    expect(buildGpaTrendPoints([])).toEqual([]);
  });
});

it("preserves every official GPA cell in the table, including ambiguous zeros and unrecognized terms", () => {
  const input = [
    { year: "2025", term: "研究期", gpa: "不明" },
    { year: "2025", term: "後期", gpa: "0.00" },
    { year: "2025", term: "4Q", gpa: "3.390" },
    { year: "2025", term: "前期", gpa: "" },
  ];
  expect(sortTermGpaRows(input).map(({ gpa }) => gpa)).toEqual(["", "3.390", "0.00", "不明"]);
  expect(buildGpaTrendPoints(input).map(({ value }) => value)).toEqual([null, 3.39]);
});

it("groups English KOAN semesters using the same GPA periods as Japanese", () => {
  const rows = [
    { year: "2026", term: "Fall / Winter", gpa: "3.30" },
    { year: "2026", term: "Spring / Summer", gpa: "3.10" },
    { year: "2026", term: "Spring", gpa: "2.80" },
  ];
  expect(buildGpaTrendPoints(rows)).toMatchObject([
    { term: "春・夏", value: 3.1 }, { term: "秋・冬", value: 3.3 },
  ]);
});

it("includes both quarters of the last known semester and skips ambiguous dates", () => {
  const rows = [{ year: "2026", term: "夏" }, { year: "2026", term: "春" },
    { year: "2025", term: "秋・冬" }, { year: "2027", term: "不明" }];
  expect(latestSemester(rows)).toEqual(rows.slice(0, 2));
});
