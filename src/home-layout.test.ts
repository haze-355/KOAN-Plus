import { expect, it } from "vitest";
import { periodTimes, previewCounts } from "./home-layout";

it("uses the academic year of the lesson and leaves ambiguous periods untimed", () => {
  expect(periodTimes("３限", "2026-03-31")).toEqual(["13:00", "14:30"]);
  expect(periodTimes("第3時限", "2026-04-01")).toEqual(["13:30", "15:00"]);
  expect(periodTimes("6", "2027-03-31")).toEqual(["18:30", "20:00"]);
  expect(periodTimes("6", "2027-04-01")).toEqual(["18:00", "19:30"]);
  expect(periodTimes("3〜4限", "2026-06-01")).toBeUndefined();
});

it("shares additional rows, retaining the priority items of both feeds", () => {
  expect(previewCounts(500, 8, 8)).toEqual({ taskCount: 3, contactCount: 3 });
  expect(previewCounts(840, 8, 8)).toEqual({ taskCount: 5, contactCount: 4 });
  expect(previewCounts(840, 1, 8)).toEqual({ taskCount: 1, contactCount: 6 });
  expect(previewCounts(840, 8, 2)).toEqual({ taskCount: 6, contactCount: 2 });
  expect(previewCounts(840, 0, 0)).toEqual({ taskCount: 0, contactCount: 0 });
});
