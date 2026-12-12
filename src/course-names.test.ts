import { expect, it } from "vitest";
import { buildCourseNames } from "./course-names";

it.each([
  ["2026-01-123456-TEST: 24特殊講義（合成演習）", "合成演習"],
  ["特殊講義: 2026 年の合成研究", "特殊講義: 2026 年の合成研究"],
  ["24 【社会】実践講義（合成研究） 火4 / Sample Studies", "合成研究"],
  ["合成演習 ２ 【旧→旧演習】 月1木1", "合成演習2"],
  ["特殊講義（合成研究（応用））【英語開講】", "合成研究(応用)"],
  ["研究セミナー（合成テーマ）", "研究セミナー(合成テーマ)"],
  ["専門セミナーⅡ（合成研究）", "専門セミナーⅡ(合成研究)"],
  ["合成演習（前半）③", "合成演習③"],
  ["合成演習（未完", "合成演習（未完"],
  ["特別講義（合成演習）（豊中開講）", "合成演習"],
  ["特別講義（合成演習）（別テーマ）", "特別講義(合成演習)(別テーマ)"],
  ["実践講義（Ⅰ）", "実践講義(Ⅰ)"],
  ["専門セミナー（合成【研究】）", "合成【研究】"],
  ["合成演習（補足【未完）", "合成演習（補足【未完）"],
  ["情報科学 A/B", "情報科学 A/B"],
  ["English Communication 2", "English Communication 2"],
])("formats %s for display", (title, expected) => {
  expect(buildCourseNames([title])(title)).toBe(expected);
});

it.each(["特殊講義", "特別講義", "実践講義", "専門セミナー"])("shares a short title across %s variants", category => {
  const title = category + "（合成研究）";
  const titles = [
    title, title + " 【旧、新→合成各論】", title + "【新⇒合成各論】",
    title + "【旧、 新 → 合成各論】", "【社会】" + title, "（高度教養）" + title,
    category + "(合成研究)", category + " （合成研究）", title + "【英語開講】",
    "【英語開講】【社会】（高度教養）" + category + " (合成研究) 【旧、 新→合成各論】",
  ];
  expect(titles.map(buildCourseNames(titles))).toEqual(titles.map(() => "合成研究"));
});

it("keeps series, class numbers and unknown qualifiers distinct across variants", () => {
  const titles = ["Ⅰ", "Ⅱ", "①", "②", "1", "2", "【甲】", "【乙】"].map(s => "特殊講義（合成研究）" + s);
  const variants = titles.map(title => "【自然】" + title);
  const display = buildCourseNames([...titles, ...variants]);
  expect(variants.map(display)).toEqual(titles.map(display));
  expect(new Set(titles.map(display)).size).toBe(titles.length);
});

it("keeps distinct classes distinguishable and ignores repeated occurrences", () => {
  const titles = ["合成演習（甲）", "合成演習（乙）", "合成演習", "特殊講義（合成演習）"];
  const display = buildCourseNames(titles);
  expect(new Set(titles.map(display)).size).toBe(titles.length);
  expect(buildCourseNames([titles[0], titles[0]])(titles[0])).toBe("合成演習");
});

it("retains conflicting delivery notes while shortening an unambiguous alias", () => {
  const title = "特殊講義（合成研究）";
  const titles = [title, title + "【英語開講】", title + "【日本語開講】"];
  expect(new Set(titles.map(buildCourseNames(titles))).size).toBe(3);
  expect(buildCourseNames([])(titles[1])).toBe("合成研究");
});
