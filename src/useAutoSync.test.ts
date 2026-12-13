import { expect, it, vi } from "vitest";
import { useAutoSync } from "./useAutoSync";

const cleanups: Array<() => void> = [];
vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => (() => void) | void) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  },
}));

it("coalesces wakes received during a pending tick and stops on cleanup", async () => {
  vi.useFakeTimers();
  try {
    const target = Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal("window", target);
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("navigator", { onLine: true });
    let finish!: () => void;
    const tick = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    useAutoSync(tick, "dashboard");
    for (let i = 0; i < 2; i++) {
      target.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(tick).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(2);
    cleanups.pop()!();
    finish();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(tick).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});
