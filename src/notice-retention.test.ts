import { expect, it } from "vitest";
import { NOTICE_CACHE_MAX_ITEMS, retainNotices, selectRetainedNotices, type Notice } from "./koan";

function fixture(bits: number, index: number): Notice {
  return {
    title: "合成掲示", href: `https://example.invalid/${index}`, genre: "", department: "", author: "", period: "",
    unread: Boolean(bits & 8), live: Boolean(bits & 4), isNew: Boolean(bits & 2), priority: bits & 1 ? "○" : "",
  };
}

it("keeps the later notice on equal scores and preserves input order", () => {
  const earlier = fixture(4, 0);
  const unread = fixture(8, 1);
  const later = fixture(3, 2);
  expect(selectRetainedNotices([earlier, unread, later], 2)).toEqual([unread, later]);
});

function reference(rows: Notice[], limit: number) {
  return rows.map((row, index) => ({
    row, index, score: (row.unread ? 1000 : 0) + (row.live ? 500 : 0) +
      (row.isNew ? 300 : 0) + (row.priority === "○" || /重要|要確認|締切|期限|停止|休講|変更|試験/.test(row.title) ? 200 : 0),
  })).sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, limit).sort((a, b) => a.index - b.index).map(entry => entry.row);
}

it("exhaustively preserves retention membership and order through four notices", () => {
  let cases = 0;
  for (let length = 0; length <= 4; length++) {
    for (let code = 0; code < 16 ** length; code++) {
      const rows = Array.from({ length }, (_, i) => fixture((code >> (4 * i)) & 15, i));
      for (let limit = 0; limit <= length; limit++) {
        const expected = reference(rows, limit);
        const actual = selectRetainedNotices(rows.slice(), limit);
        if (actual.length !== expected.length || expected.some((row, i) => row !== actual[i])) {
          throw new Error(JSON.stringify({ length, code, limit, expected, actual }));
        }
        cases++;
      }
    }
  }
  expect(cases).toBe(344_865); // sum of (length + 1) * 16^length
});

it("matches the ranked reference at the actual cache boundary", () => {
  for (const extra of [-1, 0, 1, 5000]) {
    const rows = Array.from({ length: NOTICE_CACHE_MAX_ITEMS + extra }, (_, i) => ({
      ...fixture(i % 16, i), title: i % 7 ? "合成掲示" : "重要",
    }));
    const result = retainNotices(rows);
    const expected = reference(rows, NOTICE_CACHE_MAX_ITEMS);
    expect(result.notices.length).toBe(expected.length);
    expect(expected.every((row, i) => row === result.notices[i])).toBe(true);
    expect(result.dropped).toBe(Math.max(0, extra));
    expect(result.warnings).toHaveLength(extra > 0 ? 2 : 1);
  }
});
