import { describe, expect, it } from "vitest";
import type { Notice } from "./koan";
import { changeTimestamp, upcomingChanges, isUniversityImportant, noticeAttentionReason } from "./dashboard";

describe("notice provenance", () => {
  const notice: Notice = {
    title: "試験の日程変更について", priority: "", unread: true, href: "", genre: "教務",
    department: "", author: "", period: "", live: true,
  };
  it("never infers the university's importance flag from the title", () => {
    expect(isUniversityImportant(notice)).toBe(false);
    expect(noticeAttentionReason(notice)).toBe("未読・件名に「試験」を含む");
    expect(isUniversityImportant({ ...notice, priority: "○" })).toBe(true);
    expect(noticeAttentionReason({ ...notice, priority: "○" })).toContain("大学の重要指定");
  });
});


describe("near-term course changes", () => {
  const now = new Date(2026, 11, 30, 12).getTime();
  it("resolves yearless dates across New Year and rejects invalid dates", () => {
    expect(changeTimestamp("1/2(金)", now)).toBe(new Date(2027, 0, 2).getTime());
    expect(changeTimestamp("12月29日", now)).toBe(new Date(2026, 11, 29).getTime());
    expect(changeTimestamp("2026/2/30", now)).toBeNull();
    expect(changeTimestamp("未定", now)).toBeNull();
  });
  it("keeps today's changes, sorts the next seven days, and excludes past/history", () => {
    const dates = ["1/6", "2026/12/29", "1/2", "12/30", "今週", "未定"];
    expect(upcomingChanges(dates.map(date => ({ date })), now).map(x => x.date))
      .toEqual(["12/30", "今週", "1/2"]);
  });
  it("retains distinct changes on the same day in their source order", () => {
    const changes = [
      { date: "1/2", id: "short" }, { date: "12/31", id: "earlier" }, { date: "2027/1/2", id: "full" },
    ];
    expect(upcomingChanges(changes, now).map((change) => change.id)).toEqual(["earlier", "short", "full"]);
  });
});
