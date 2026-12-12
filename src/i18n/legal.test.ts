import { describe, expect, it } from "vitest";
import terms from "../../TERMS.md?raw";
import markdown from "../../PRIVACY.md?raw";
import { languages, type Language } from "./index";
import { extractLegalSections, selectLegalText } from "./legal";

const sections = extractLegalSections(markdown);
const headings = (text: string) => text.match(/^### .+$/gm) ?? [];
const technicalNames = (text: string) => text.match(/`[^`]+`/g) ?? [];

describe("privacy policy", () => {
  it.each(Object.keys(languages) as Language[])("loads the complete %s section without fallback", language => {
    const { body, language: actual } = selectLegalText(sections, language, "privacy");
    expect(actual).toBe(language);
    expect(body.trim()).not.toBe("");
    expect(body).not.toMatch(/^## /m);
    const japanese = sections.get(languages.ja)!;
    expect(headings(japanese)).toHaveLength(6);
    expect(headings(body)).toHaveLength(headings(japanese).length);
    expect(technicalNames(body)).toEqual(technicalNames(japanese));
  });

  it("stops at any level-two heading and skips empty sections in fallback order", () => {
    const partial = extractLegalSections("## 한국어\r\n \r\n## 日本語\r\n概要\r\n## English  ##\r\nOverview\r\n### Details\r\n## Other\r\nMore");
    expect(selectLegalText(partial, "ko", "privacy")).toEqual({ language: "en", body: "Overview\r\n### Details" });
    partial.delete("English");
    expect(selectLegalText(partial, "zh-Hant", "privacy")).toEqual({ language: "ja", body: "概要" });
  });
});

describe("terms of use", () => {
  const sections = extractLegalSections(terms);
  const clauses = (text: string) => Array.from(text.matchAll(/^### (\d+)\. .+$/gm), match => Number(match[1]));

  it.each(Object.keys(languages) as Language[])("loads all eleven clauses in %s", language => {
    const { body, language: actual } = selectLegalText(sections, language, "terms");
    expect(actual).toBe(language);
    expect(body.trim()).not.toBe("");
    expect(clauses(body)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(clauses(body)).toEqual(clauses(sections.get(languages.ja)!));
    expect(body.split(/^### \d+\. .+$/gm).slice(1).every(part => part.trim())).toBe(true);
  });

  it("falls back directly to the Japanese original even when English exists", () => {
    const partial = extractLegalSections("## English\nEnglish text\n## 日本語\n原文\n## 한국어\n ");
    expect(selectLegalText(partial, "ko", "terms")).toEqual({ language: "ja", body: "原文" });
  });
});
