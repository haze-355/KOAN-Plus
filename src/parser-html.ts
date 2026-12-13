const rawTextEnds = new Map(["script", "style", "title", "textarea"].map(name =>
  [name, new RegExp(`</${name}\\s*>`, "gi")] as const));
// HTML also accepts missing whitespace after a quoted attribute.
const possibleHandler = /[\s/"']on[a-z]|data-kp-click/i;

// Chromium checks inline handlers against extension CSP even in detached documents.
// This only prepares input for parsing. Displayed HTML still requires DOMPurify.
export function withoutInlineHandlers(html: string, options?: { keepKoanClicks: boolean }) {
  if (!possibleHandler.test(html)) return html;

  // Match complete tags so quoted values (including '>' and JSON) stay intact.
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][\w:.-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/g;
  let output = "";
  let start = 0;
  for (let tag; (tag = tags.exec(html));) {
    const [, name, attrs] = tag;
    if (!name) continue; // Comment
    const clean = !attrs || !possibleHandler.test(attrs) ? attrs : attrs.replace(attributes, (attribute, key: string) => {
      // Ignore any supplied copy of the private attribute before recording a click.
      if (/^data-kp-click$/i.test(key)) return "";
      if (!/^on[a-z]/i.test(key)) return attribute;
      if (options?.keepKoanClicks && /^a$/i.test(name) && /^onclick$/i.test(key)) {
        return "data-kp-click" + attribute.slice(key.length);
      }
      return "";
    });
    if (clean !== attrs) {
      output += html.slice(start, tag.index) + `<${name}${clean}>`;
      start = tags.lastIndex;
    }
    // Skip text that looks like markup inside raw text and RCDATA elements.
    const end = rawTextEnds.get(name.toLowerCase());
    if (end) {
      end.lastIndex = tags.lastIndex;
      if (!end.exec(html)) break;
      tags.lastIndex = end.lastIndex;
    }
  }
  return output + html.slice(start);
}
