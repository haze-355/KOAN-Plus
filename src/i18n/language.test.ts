import { describe, expect, it } from "vitest";
import { resolveLanguage } from "./index";
import { messages } from "./format";
import { en } from "./en";
import { zhHans } from "./zh-Hans";
import { zhHant } from "./zh-Hant";
import { ko } from "./ko";

describe("display language", () => {
  it("honors explicit choices before browser preferences", () => {
    expect(resolveLanguage("ja", ["en-US"])).toBe("ja");
    expect(resolveLanguage("en", ["ja-JP"])).toBe("en");
  });

  it("uses the first supported language, including regional tags", () => {
    expect(resolveLanguage(undefined, ["fr", "EN-gb", "ja"])).toBe("en");
    expect(resolveLanguage("invalid", ["ja-JP", "en"])).toBe("ja");
    expect(resolveLanguage("constructor", ["en"])).toBe("en");
    expect(resolveLanguage(null, ["fr"])).toBe("ja");
    expect(resolveLanguage(undefined, [])).toBe("ja");
  });

  it("provides nonempty translations and handles English counts", () => {
    expect(Object.values(en).every(value => value.trim())).toBe(true);
    expect(messages.en.courses(1)).toBe("1 course");
    expect(messages.en.courses(2)).toBe("2 courses");
  });
});

describe("Chinese and Korean", () => {
  it.each([
    ["zh-TW", "zh-Hant"], ["ZH-hK", "zh-Hant"], ["zh-MO", "zh-Hant"],
    ["zh-Hant", "zh-Hant"], ["zh-HANT-CN", "zh-Hant"], ["zh", "zh-Hans"],
    ["zh-CN", "zh-Hans"], ["zh-SG", "zh-Hans"], ["zh-Hans", "zh-Hans"],
    ["zh-Hans-TW", "zh-Hans"], ["ko", "ko"], ["KO-kr", "ko"],
  ])("resolves %s and honors saved choices", (tag, code) => {
    expect(resolveLanguage("invalid", ["fr", tag, "en"])).toBe(code);
    expect(resolveLanguage(code, ["ja"])).toBe(code);
  });

  it.each([
    ["zh-Hans", zhHans, "周一第2节", "2门课程"],
    ["zh-Hant", zhHant, "週一第2節", "2門課程"],
    ["ko", ko, "월 2교시", "2과목"],
  ] as const)("checks all translations and counters for %s", (code, catalog, slot, count) => {
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
    expect(Object.values(catalog).every(value => value.trim())).toBe(true);
    expect(messages[code].slot(catalog["月"], "2")).toBe(slot);
    expect(messages[code].courses(2)).toBe(count);
  });
});

it("localizes known term labels without rewriting other values", () => {
  expect(messages.ja.term("春・夏学期")).toBe("春・夏学期");
  expect(messages.en.term("秋・冬")).toBe("Fall/Win");
  expect(messages["zh-Hans"].term("春・夏")).toBe("春夏");
  expect(messages["zh-Hant"].term("春・夏学期")).toBe("春、夏");
  expect(messages.ko.term("秋学期")).toBe("가을");
  expect(messages.ko.term("特別学期")).toBe("特別学期");
});
