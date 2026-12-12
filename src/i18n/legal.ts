import { languages, type Language } from "./index";

export function extractLegalSections(markdown: string) {
  const sections = new Map<string, string>();
  const headings = Array.from(markdown.matchAll(/^ {0,3}##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm));
  for (const [index, heading] of headings.entries()) {
    const body = markdown.slice(heading.index! + heading[0].length, headings[index + 1]?.index).trim();
    if (body) sections.set(heading[1].trim(), body);
  }
  return sections;
}

export function selectLegalText(
  sections: ReadonlyMap<string, string>,
  preferred: Language,
  document: "terms" | "privacy",
) {
  const order: Language[] = document === "terms" ? [preferred, "ja"] : [preferred, "en", "ja"];
  for (const language of order) {
    const body = sections.get(languages[language]);
    if (body) return { language, body };
  }
  throw new Error(`Missing legal text: ${document}`);
}
