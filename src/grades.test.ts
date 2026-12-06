import { describe, expect, it } from "vitest";
import { buildGpaTrendPoints, groupCredits, hydrateGradeGroups, serializeGradeData } from "./grades";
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
  it("aggregates terms into spring/summer and autumn/winter semesters with definitive GPA", () => {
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

    expect(points.map((point) => [point.label, point.gpa])).toEqual([
      ["2024 夏", 3.39],
      ["2024 冬", 3.27],
      ["2025 夏", 3.35],
      ["2025 冬", 3.22],
      ["2026 夏", 3.0],
    ]);
  });

  it("omits 0.00, malformed, and out-of-range GPA values", () => {
    const points = buildGpaTrendPoints([
      { year: "2025", term: "春学期", gpa: "0.00" },
      { year: "2025", term: "春学期", gpa: "不明" },
      { year: "2025", term: "夏学期", gpa: "4.1" },
      { year: "2025", term: "秋学期", gpa: "2.8" },
    ]);

    expect(points).toHaveLength(1);
    expect(points[0].gpa).toBe(2.8);
    expect(points[0].label).toBe("2025 秋");
  });
});
