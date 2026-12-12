const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

export function searchTerms(query: string) {
  return normalize(query).trim().split(/\s+/).filter(Boolean);
}

export function matchesSearch(terms: string[], ...fields: string[]) {
  if (!terms.length) return true;
  const text = normalize(fields.join(" "));
  return terms.every((term) => text.includes(term));
}
