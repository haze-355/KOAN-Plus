export type TaskRelease = {
  checkedAt: string;
  start?: number;
  end?: number;
  restricted?: boolean;
};

function bound(value: unknown) {
  if (value == null || value === "") return undefined;
  return typeof value === "string" && /T.*(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? Date.parse(value) : NaN;
}

// Multiple rules can be alternatives. A single date range is the only
// case where we can infer both boundaries without evaluating other rules.
export function taskRelease(row: Record<string, unknown> | undefined, checkedAt: string): TaskRelease {
  const unknown = { checkedAt };
  if (!row || (row.visibility !== "VISIBLE" && row.visibility !== "PARTIALLY_VISIBLE")) return unknown;
  const restricted = row.visibility === "PARTIALLY_VISIBLE";
  const rules = (row.adaptiveReleaseRules as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(rules) || rules.length !== 1) return { checkedAt, restricted };
  const criteria = rules[0]?.criteria;
  if (!Array.isArray(criteria) || criteria.length !== 1) return { checkedAt, restricted };
  const range = criteria[0];
  if (range?.type !== "Date_Range" || (range.negate != null && range.negate !== false)) return { checkedAt, restricted };
  const start = bound(range.start);
  const end = bound(range.end);
  if (Number.isNaN(start) || Number.isNaN(end) || (start != null && end != null && start >= end)) return unknown;
  if (start == null && end == null) return unknown;
  const now = Date.parse(checkedAt);
  if (restricted && (start == null || start <= now) && (end == null || end > now)) return { checkedAt, restricted };
  if (!restricted && ((start != null && start > now) || (end != null && end <= now))) return unknown;
  return { checkedAt, start, end };
}
