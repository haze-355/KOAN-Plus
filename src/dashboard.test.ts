import { describe, expect, it } from "vitest";
import type { CleTask } from "./cle";
import type { KoanSurvey, Notice } from "./koan";
import { changeTimestamp, upcomingChanges, groupDeadlineActions, isUniversityImportant, noticeAttentionReason } from "./dashboard";

const task = (id: string, dueAt: string | null): CleTask => ({
  id, title: id, dueAt, courseId: "course", courseName: "授業", status: "未着手",
});
const survey = (title: string, endAt: string): KoanSurvey => ({
  title, endAt, courseName: "授業", slot: "", startAt: null, status: "回答受付中",
  responseStatus: "未回答", completed: false, kind: "course",
});
const at = (day: number, hour = 12) => new Date(2026, 8, day, hour).toISOString();

describe("deadline order", () => {
  it("orders both sources by deadline and keeps undated work last", () => {
    const groups = groupDeadlineActions([
      task("来週", at(14)), task("未設定", null), task("午後", at(7, 15)), task("金曜", at(11)),
    ], [survey("来月", at(30)), survey("午前", at(7, 10))], new Date(2026, 8, 7, 9).getTime());
    expect(groups.map((g) => g.label)).toEqual(["今日", "今週", "それ以降", "期限未設定"]);
    expect(groups.flatMap((g) => g.actions.map((a) => a.kind === "task" ? a.task.title : a.survey.title)))
      .toEqual(["午前", "午後", "金曜", "来週", "来月", "未設定"]);
  });

  it("starts a new week on Monday, including midnight boundaries", () => {
    const groups = groupDeadlineActions([task("日曜", at(6, 23)), task("月曜", at(7, 0))], [], new Date(2026, 8, 6, 9).getTime());
    expect(groups.map((g) => [g.label, g.actions.length])).toEqual([["今日", 1], ["それ以降", 1]]);
  });

  it("does not let malformed dates disrupt the chronological order", () => {
    const groups = groupDeadlineActions([task("不明", "invalid"), task("午後", at(7, 15)), task("午前", at(7, 10))], [], new Date(2026, 8, 7, 9).getTime());
    expect(groups[0].actions.map((a) => a.kind === "task" && a.task.id)).toEqual(["午前", "午後"]);
    expect(groups[1].label).toBe("期限未設定");
  });

  it("preserves ties across offsets and between undated entries", () => {
    const groups = groupDeadlineActions([
      task("first", "2026-09-07T10:00:00+09:00"),
      task("unknown", null),
      task("second", "2026-09-07T01:00:00Z"),
      task("invalid", "invalid"),
    ], [survey("survey", "2026-09-07T01:00:00Z")], new Date("2026-09-07T00:00:00Z").getTime());
    expect(groups.flatMap((group) => group.actions.map((action) =>
      action.kind === "task" ? action.task.id : action.survey.title,
    ))).toEqual(["first", "second", "survey", "unknown", "invalid"]);
  });
});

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
