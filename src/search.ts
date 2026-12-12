const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

export function searchTerms(query: string) {
  return normalize(query).trim().split(/\s+/).filter(Boolean);
}

const normalizedFields = new WeakMap<object, { raw: string; text: string }>();

export function matchesSearch(terms: string[], ...fields: string[]): boolean;
export function matchesSearch(terms: string[], item: object, ...fields: string[]): boolean;
export function matchesSearch(terms: string[], item?: object | string, ...fields: string[]) {
  if (!terms.length) return true;
  if (typeof item !== "object") {
    const text = normalize([item, ...fields].join(" "));
    return terms.every(term => text.includes(term));
  }
  const raw = fields.join(" ");
  let cached = normalizedFields.get(item);
  if (cached?.raw !== raw) {
    cached = { raw, text: normalize(raw) };
    normalizedFields.set(item, cached);
  }
  const { text } = cached;
  return terms.every((term) => text.includes(term));
}
