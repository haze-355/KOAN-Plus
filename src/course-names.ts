function courseName(value: string) {
  const withoutNotes = value.replace(deliveryNote, "").trim() || value;
  const original = withoutNotes.replace(/^[A-Za-z0-9_-]+:\s*\d+\s*/, "").trim().replace(/\s+/g, " ");
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(original)) return balanced(original) ? normalizeCompactText(original) || value : original;
  const cleaned = original.split(/\s+[/／]\s*(?=[A-Za-z])/)[0]
    .replace(/^[0-9０-９]{2}\s+/, "")
    .replace(/\s*【\s*旧\s*[→⇒：:][^【】]*】/gu, "")
    .replace(/\s*【\s*(?:(?:旧\s*、\s*)?新\s*[→⇒][^【】]+|新\s*、\s*[0-9０-９]{4}\s*[～〜~]\s*)】/gu, "")
    .replace(/\s+(?:[月火水木金土日][0-9０-９]+)+\s*$/, "")
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\s+([0-9０-９]+)$/u, "$1$2")
    .trim() || original;

  const normalized = normalizeCompactText(cleaned);
  if (!balanced(cleaned) || !balanced(normalized)) return cleaned;
  return normalized
    .replace(/^(?:(?:【(?:専攻科目|人文|社会|自然|総合)】|\((?:学共-(?:地域系|方法論|特設)|高度教養)\))\s*)+/u, "")
    .replace(/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]) +\(/gu, "(")
    .trim() || cleaned;
}

function normalizeCompactText(value: string) {
  return value.replace(/[！-～]/gu, c => c.normalize("NFKC")).split(/\s+/u).join(" ").trim();
}

const pairs = new Map([
  ["(", ")"], ["（", "）"], ["[", "]"], ["【", "】"], ["「", "」"], ["『", "』"],
]);
const closing = new Set(pairs.values());
const delivery = /(?:英語|日本語|豊中|吹田|箕面)開講/u;
const deliveryNote = new RegExp(`【${delivery.source}】`, "gu");
const deliveryOnly = new RegExp(`^${delivery.source}$`, "u");

function outerGroups(title: string) {
  const expected: string[] = [];
  const ranges: { start: number; end: number }[] = [];
  let start = 0;
  for (let i = 0; i < title.length; i++) {
    const next = pairs.get(title[i]);
    if (next) {
      if (!expected.length) start = i;
      expected.push(next);
    } else if (closing.has(title[i])) {
      if (expected.pop() !== title[i]) return null;
      if (!expected.length) ranges.push({ start, end: i + 1 });
    }
  }
  return expected.length ? null : ranges;
}

function balanced(title: string) {
  return outerGroups(title) !== null;
}

function compactCourseName(title: string, level: "standard" | "minimal") {
  const parts = outerGroups(title);
  if (!parts?.length) return title;
  const { start, end } = parts[0];
  const category = ["特殊講義", "特別講義", "実践講義", "専門セミナー"].find(word => title.startsWith(word));
  if (category) {
    if (title.slice(0, start).trimEnd() !== category || title[start] !== "(") return title;
    const topic = title.slice(start + 1, end - 1).trim();
    if (level === "standard") return end === title.length && topic ? topic : title;
    if (deliveryOnly.test(topic) || !/[\p{N}\p{L}]/u.test(topic) || /^(?:[IVX]+|[0-9①-⑳Ⅰ-Ⅻⅰ-ⅻ]+)$/iu.test(topic)) return title;
    let cursor = end;
    for (const group of parts.slice(1)) {
      if (title.slice(cursor, group.start).trim() || !"(【".includes(title[group.start])) return title;
      if (!deliveryOnly.test(title.slice(group.start + 1, group.end - 1).trim())) return title;
      cursor = group.end;
    }
    return title.slice(cursor).trim() ? title : topic;
  }
  if (level === "standard" || /^研究セミナー\s*\(/u.test(title)) return title;
  const pieces: string[] = [];
  let cursor = 0;
  for (const part of parts) {
    if (title[part.start] !== "(") continue;
    pieces.push(title.slice(cursor, part.start));
    cursor = part.end;
  }
  return (pieces.join("") + title.slice(cursor)).trim().replace(/\s+/gu, " ") || title;
}

export function buildCourseNames(values: string[]) {
  // A missing delivery note can be an alias, but conflicting notes may identify different classes.
  const notes = new Map<string, Set<string>>();
  const originals = new Map([...new Set(values)].map(value => {
    const note = value.match(deliveryNote)?.join("");
    const name = courseName(value);
    if (note) {
      const variants = notes.get(name) ?? new Set<string>();
      variants.add(note);
      notes.set(name, variants);
    }
    return [value, name] as const;
  }));
  for (const [value, name] of originals) {
    if ((notes.get(name)?.size ?? 0) > 1) originals.set(value, name + (value.match(deliveryNote)?.join("") ?? ""));
  }
  const names = [...new Set(originals.values())];
  const labels = new Map(names.map(name => [name, compactCourseName(name, "minimal")]));
  const expanded = new Set<string>();
  for (;;) {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const label of labels.values()) {
      if (seen.has(label)) duplicates.add(label);
      seen.add(label);
    }
    if (!duplicates.size) break;
    for (const [name, label] of labels) {
      if (!duplicates.has(label)) continue;
      labels.set(name, expanded.has(name) ? name : compactCourseName(name, "standard"));
      expanded.add(name);
    }
  }
  return (value: string) => {
    const original = originals.get(value) ?? courseName(value);
    return labels.get(original) ?? compactCourseName(original, "minimal");
  };
}
