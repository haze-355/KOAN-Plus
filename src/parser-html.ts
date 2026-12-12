// Chromium checks inline handlers against extension CSP even in detached documents.
// This only prepares input for parsing. Displayed HTML still requires DOMPurify.
export function withoutInlineHandlers(html: string, options?: { keepKoanClicks: boolean }) {
  if (!/[\s/]on[a-z]|data-kp-click/i.test(html)) return html;

  // Match complete tags so quoted values (including '>' and JSON) stay intact.
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][\w:.-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/g;
  let output = "";
  let start = 0;
  for (let tag; (tag = tags.exec(html));) {
    const [, name, attrs] = tag;
    if (!name) continue; // Comment
    const clean = attrs.replace(attributes, (attribute, key: string) => {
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
    if (/^(script|style|title|textarea)$/i.test(name)) {
      const end = new RegExp(`</${name}\\s*>`, "gi");
      end.lastIndex = tags.lastIndex;
      if (!end.exec(html)) break;
      tags.lastIndex = end.lastIndex;
    }
  }
  return output + html.slice(start);
}
