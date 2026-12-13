import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPreviewBatch } from "./preview-batch";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type Preview = { courses: number; notices: number };

it("merges parallel patches on a fixed window from the first response", () => {
  const publish = vi.fn();
  const enqueue = createPreviewBatch<Preview>(publish).begin();
  enqueue({ courses: 1 });
  vi.advanceTimersByTime(100);
  enqueue({ notices: 2 });
  vi.advanceTimersByTime(59);
  enqueue({ courses: 3 });
  expect(publish).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(publish.mock.calls).toEqual([[{ courses: 3, notices: 2 }]]);
  enqueue({ notices: 4 });
  vi.advanceTimersByTime(160);
  expect(publish.mock.calls).toEqual([[{ courses: 3, notices: 2 }], [{ courses: 3, notices: 4 }]]);
});

it("flushes synchronously without a second timer delivery", () => {
  const publish = vi.fn();
  const batch = createPreviewBatch<Preview>(publish);
  batch.begin()({ courses: 1 });
  batch.flush();
  expect(publish).toHaveBeenCalledWith({ courses: 1 });
  expect(vi.getTimerCount()).toBe(0);
  batch.flush();
  expect(publish).toHaveBeenCalledTimes(1);
});

it("clears immediately and ignores late responses from before a retry", () => {
  const publish = vi.fn();
  const batch = createPreviewBatch<Preview>(publish);
  const old = batch.begin();
  old({ courses: 1 });
  batch.clear();
  expect(publish.mock.calls).toEqual([[null]]);
  expect(vi.getTimerCount()).toBe(0);
  batch.begin()({ notices: 2 });
  old({ courses: 3 });
  vi.runAllTimers();
  expect(publish.mock.calls).toEqual([[null], [{ notices: 2 }]]);
});

it("discards pending updates on unmount without publishing", () => {
  const publish = vi.fn();
  const batch = createPreviewBatch<Preview>(publish);
  const enqueue = batch.begin();
  enqueue({ courses: 1 });
  batch.discard();
  enqueue({ notices: 2 });
  vi.runAllTimers();
  expect(publish).not.toHaveBeenCalled();
});
